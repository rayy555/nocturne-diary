import { GMAIL_APP_PASSWORD_LENGTH } from '@shared/constants';
import type {
  EmailRecoveryStatus,
  EmailResetPasswordInput,
  EnableEmailRecoveryInput,
  GmailCredentialsInput,
} from '@shared/email-recovery';
import type { SessionState } from '@shared/session';
import { AppFailure } from '../app-error';
import { assertValidPassword } from '../crypto/keys';
import type { SessionManager } from '../session/session-manager';
import type { EmailRecoveryStore } from './email-recovery-store';
import type { GmailCredentials, MailSender } from './mail-sender';
import { OtpChallenge } from './otp-challenge';
import { buildResetMail } from './reset-mail';

const EMAIL_REGEX = /^[^\s@<>(),;:"\\[\]]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/;

export function normalizeCredentials(input: GmailCredentialsInput): GmailCredentials {
  const email = input.email.normalize('NFKC').trim();
  // Google 顯示時每 4 碼夾一個空格，使用者通常整段貼上
  const appPassword = input.appPassword.normalize('NFKC').replace(/\s/g, '');
  if (!EMAIL_REGEX.test(email) || email.length > 254) {
    throw new AppFailure('INVALID_INPUT', 'Invalid email address');
  }
  if (!/^[A-Za-z0-9]+$/.test(appPassword) || appPassword.length !== GMAIL_APP_PASSWORD_LENGTH) {
    throw new AppFailure('INVALID_INPUT', 'App password must be 16 characters');
  }
  return { email, appPassword };
}

export function maskEmail(email: string): string {
  const at = email.lastIndexOf('@');
  const local = Array.from(email.slice(0, at));
  return `${local.length > 1 ? local[0] : ''}***${email.slice(at)}`;
}

export interface EmailRecoveryServiceOptions {
  session: SessionManager;
  store: EmailRecoveryStore;
  sender: MailSender;
  otp?: OtpChallenge;
}

/** 啟用、停用與以 Gmail 驗證碼重設主密碼（CRYPTO_STORAGE §3.6）。 */
export class EmailRecoveryService {
  private readonly session: SessionManager;
  private readonly store: EmailRecoveryStore;
  private readonly sender: MailSender;
  private readonly otp: OtpChallenge;
  private mailInProgress = false;
  /** 每次清除驗證碼時遞增；寄信途中若已解鎖或換了日記庫，寄出的驗證碼不得生效。 */
  private generation = 0;

  constructor(options: EmailRecoveryServiceOptions) {
    this.session = options.session;
    this.store = options.store;
    this.sender = options.sender;
    this.otp = options.otp ?? new OtpChallenge();
  }

  async getStatus(): Promise<EmailRecoveryStatus> {
    const vaultId = await this.session.readVaultId();
    const loaded = await this.store.load(vaultId);
    const expiresInMs = this.otp.expiresInMs(vaultId);
    return {
      state: loaded.state,
      protectionAvailable: this.store.isProtectionAvailable(),
      maskedEmail: loaded.state === 'enabled' ? maskEmail(loaded.credentials.email) : null,
      codeExpiresInSeconds: expiresInMs === null ? null : Math.ceil(expiresInMs / 1000),
      resendInSeconds: Math.ceil(this.otp.resendInMs() / 1000),
    };
  }

  async sendTest(input: GmailCredentialsInput | { useSaved: true }): Promise<void> {
    this.assertUnlocked();
    const credentials =
      'useSaved' in input ? (await this.loadEnabled()).credentials : normalizeCredentials(input);
    await this.withMail(() =>
      this.sender.sendToSelf(credentials, {
        subject: 'Nocturne 測試信',
        text: [
          '這是 Nocturne 的測試信。',
          '',
          '收到這封信，代表這組 Gmail 與應用程式密碼可以用來寄送重設密碼的驗證碼。',
          '這封信由你自己的電腦直接寄出，不含任何日記內容。',
        ].join('\n'),
      }),
    );
  }

  /** 首次啟用與修改共用。先驗證主密碼，再實際登入 Gmail，兩者都通過才寫入磁碟。 */
  async enable(input: EnableEmailRecoveryInput): Promise<EmailRecoveryStatus> {
    this.assertUnlocked();
    const isSameUnlock = this.session.watchCurrentUnlock();
    const credentials = normalizeCredentials(input);
    if (!this.store.isProtectionAvailable()) {
      throw new AppFailure('EMAIL_RECOVERY_UNAVAILABLE', 'OS secret protection is unavailable');
    }
    await this.withMail(async () => {
      // 在持有 DEK 時就封存好，等待網路期間不占用 DEK，也不會拖住上鎖
      const record = await this.session.withVerifiedDek(
        input.currentPassword,
        async ({ vaultId, dek }) => this.store.seal(vaultId, dek, credentials),
      );
      await this.sender.verify(credentials);
      // 等待 Gmail 期間若已上鎖（即使又重新解鎖），使用者看不到結果，因此不留下設定
      if (!isSameUnlock()) {
        throw new AppFailure('LOCKED', 'Vault was locked while enabling email recovery');
      }
      await this.store.save(record);
    });
    return this.getStatus();
  }

  async disable(currentPassword: string): Promise<EmailRecoveryStatus> {
    this.assertUnlocked();
    if (this.mailInProgress) {
      throw new AppFailure('BUSY', 'Another mail operation is in progress');
    }
    await this.session.withVerifiedDek(currentPassword, ({ vaultId }) =>
      this.store.remove(vaultId),
    );
    return this.getStatus();
  }

  async requestCode(): Promise<EmailRecoveryStatus> {
    this.session.assertReadyForReset();
    const vaultId = await this.session.readVaultId();
    const { credentials } = await this.loadEnabled(vaultId);
    if (this.otp.resendInMs() > 0) {
      throw new AppFailure('OTP_COOLDOWN', 'Verification code was sent recently');
    }
    await this.withMail(async () => {
      const generation = this.generation;
      const code = this.otp.generate();
      await this.sender.sendToSelf(credentials, buildResetMail(code));
      if (generation !== this.generation) {
        throw new AppFailure('OTP_EXPIRED', 'Session changed while sending the code');
      }
      this.otp.activate(code, vaultId);
    });
    return this.getStatus();
  }

  async resetPassword(input: EmailResetPasswordInput): Promise<SessionState> {
    // 先確認其他條件都成立才核對驗證碼，避免因密碼太短而浪費一次性的驗證碼
    assertValidPassword(input.newPassword);
    this.session.assertReadyForReset();
    const vaultId = await this.session.readVaultId();
    const loaded = await this.loadEnabled(vaultId);
    this.session.assertReadyForReset();
    this.otp.verify(input.code, vaultId);
    return this.session.resetPasswordWithDek(input.newPassword, vaultId, () => loaded.unwrapDek());
  }

  /** 鎖定中，且目前的日記庫有等待輸入的驗證碼。 */
  async hasPendingCode(): Promise<boolean> {
    try {
      this.session.assertReadyForReset();
      return this.otp.expiresInMs(await this.session.readVaultId()) !== null;
    } catch {
      return false;
    }
  }

  /** 解鎖、切換日記庫或結束 App 時呼叫。 */
  clearChallenge(): void {
    this.generation += 1;
    this.otp.clear();
  }

  private assertUnlocked(): void {
    if (!this.session.isUnlocked()) {
      throw new AppFailure('LOCKED', 'Vault is locked');
    }
  }

  private async loadEnabled(knownVaultId?: string) {
    const loaded = await this.store.load(knownVaultId ?? (await this.session.readVaultId()));
    if (loaded.state === 'disabled') {
      throw new AppFailure('EMAIL_RECOVERY_NOT_CONFIGURED', 'Email recovery is not enabled');
    }
    if (loaded.state === 'unusable') {
      throw new AppFailure('EMAIL_RECOVERY_UNAVAILABLE', 'Email recovery cannot be used here');
    }
    return loaded;
  }

  /** 同一時間只處理一封信，避免連點寄出多封。 */
  private async withMail(run: () => Promise<void>): Promise<void> {
    if (this.mailInProgress) {
      throw new AppFailure('BUSY', 'Another mail operation is in progress');
    }
    this.mailInProgress = true;
    try {
      await run();
    } finally {
      this.mailInProgress = false;
    }
  }
}
