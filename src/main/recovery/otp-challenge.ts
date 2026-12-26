import { randomInt, timingSafeEqual } from 'node:crypto';
import {
  OTP_LENGTH,
  OTP_MAX_ATTEMPTS,
  OTP_RESEND_COOLDOWN_MS,
  OTP_TTL_MS,
} from '@shared/constants';
import { AppFailure } from '../app-error';

interface ActiveCode {
  code: Buffer;
  vaultId: string;
  issuedAt: number;
  attemptsLeft: number;
}

export interface OtpChallengeOptions {
  /** 單調時鐘（毫秒）。預設不使用 Date.now()，調整系統時間才不會延長效期或跳過冷卻。 */
  now?: () => number;
  randomInt?: (min: number, max: number) => number;
}

/**
 * 6 位數驗證碼的唯一存放處，只在主行程記憶體。
 * 10 分鐘有效、單次使用、輸錯 5 次作廢、成功寄出後 60 秒內不能重寄。
 */
export class OtpChallenge {
  private readonly now: () => number;
  private readonly randomInt: (min: number, max: number) => number;
  private active: ActiveCode | null = null;
  private lastSentAt: number | null = null;
  private expiryTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(options?: OtpChallengeOptions) {
    this.now = options?.now ?? (() => performance.now());
    this.randomInt = options?.randomInt ?? randomInt;
  }

  generate(): string {
    return String(this.randomInt(0, 10 ** OTP_LENGTH)).padStart(OTP_LENGTH, '0');
  }

  /** 信件確定寄出後才生效，並取代先前的驗證碼。 */
  activate(code: string, vaultId: string): void {
    this.clear();
    const issuedAt = this.now();
    this.active = {
      code: Buffer.from(code, 'ascii'),
      vaultId,
      issuedAt,
      attemptsLeft: OTP_MAX_ATTEMPTS,
    };
    this.lastSentAt = issuedAt;
    this.expiryTimer = setTimeout(() => this.clear(), OTP_TTL_MS);
    this.expiryTimer.unref?.();
  }

  /** 同步執行，因此並行的請求也不能超過嘗試次數。成功或作廢時立即清除。 */
  verify(input: string, vaultId: string): void {
    const active = this.active;
    if (active === null || active.vaultId !== vaultId || this.isExpired(active)) {
      if (active !== null && this.isExpired(active)) this.clear();
      throw new AppFailure('OTP_EXPIRED', 'No valid verification code');
    }
    const normalized = input.normalize('NFKC').replace(/\s/g, '');
    if (!/^\d+$/.test(normalized) || normalized.length !== OTP_LENGTH) {
      // 格式不符不可能是有效的猜測，不扣次數
      throw new AppFailure('INVALID_INPUT', 'Verification code must be 6 digits');
    }
    const candidate = Buffer.from(normalized, 'ascii');
    const matches = timingSafeEqual(candidate, active.code);
    candidate.fill(0);
    if (matches) {
      this.clear();
      return;
    }
    active.attemptsLeft -= 1;
    if (active.attemptsLeft <= 0) {
      this.clear();
      throw new AppFailure('OTP_LOCKED', 'Too many incorrect verification codes');
    }
    throw new AppFailure('OTP_INCORRECT', 'Incorrect verification code');
  }

  resendInMs(): number {
    if (this.lastSentAt === null) return 0;
    return Math.max(0, this.lastSentAt + OTP_RESEND_COOLDOWN_MS - this.now());
  }

  expiresInMs(vaultId: string): number | null {
    if (this.active === null || this.active.vaultId !== vaultId || this.isExpired(this.active)) {
      return null;
    }
    return this.active.issuedAt + OTP_TTL_MS - this.now();
  }

  /** 清除驗證碼；保留重寄冷卻，避免以作廢來繞過。 */
  clear(): void {
    if (this.expiryTimer !== null) {
      clearTimeout(this.expiryTimer);
      this.expiryTimer = null;
    }
    this.active?.code.fill(0);
    this.active = null;
  }

  private isExpired(active: ActiveCode): boolean {
    return this.now() - active.issuedAt >= OTP_TTL_MS;
  }
}
