import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import net from 'node:net';
import { hostname, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import dns from 'node:dns';
import tls from 'node:tls';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  EmailRecoveryService,
  maskEmail,
  normalizeCredentials,
} from '../../src/main/recovery/email-recovery-service';
import {
  EmailRecoveryStore,
  type SecretProtector,
} from '../../src/main/recovery/email-recovery-store';
import {
  GmailSender,
  type GmailCredentials,
  type MailMessage,
  type MailSender,
} from '../../src/main/recovery/mail-sender';
import { buildResetMail } from '../../src/main/recovery/reset-mail';
import { OtpChallenge } from '../../src/main/recovery/otp-challenge';
import { SessionManager } from '../../src/main/session/session-manager';
import { SettingsStore } from '../../src/main/settings/settings-store';
import { VaultFiles } from '../../src/main/vault/vault-files';
import fixture from '../fixtures/v1-vault.json';
import { extractCode, startFakeSmtp, type FakeSmtpServer } from '../helpers/fake-smtp';

const KDF = { N: 2 ** 15, r: 8, p: 1 };
const EMAIL = 'night.writer@gmail.com';
const APP_PASSWORD = 'abcd efgh ijkl mnop';

/** 以可辨識的方式模擬 DPAPI：不同「電腦」的 key 不同就解不開。 */
function fakeProtector(machine = 'pc-1'): SecretProtector & { available: boolean } {
  const xor = (buf: Buffer) => Buffer.from(buf.map((b, i) => b ^ (machine.charCodeAt(i % machine.length) + 17)));
  return {
    available: true,
    isAvailable() {
      return this.available;
    },
    protect: (plain) => xor(Buffer.from(plain, 'utf8')),
    unprotect: (cipher) => xor(cipher).toString('utf8'),
  };
}

class FakeSender implements MailSender {
  sent: Array<{ credentials: GmailCredentials; message: MailMessage }> = [];
  verified: GmailCredentials[] = [];
  gate: Promise<void> | null = null;
  fail: Error | null = null;
  async verify(credentials: GmailCredentials): Promise<void> {
    await this.gate;
    if (this.fail) throw this.fail;
    this.verified.push(credentials);
  }
  async sendToSelf(credentials: GmailCredentials, message: MailMessage): Promise<void> {
    await this.gate;
    if (this.fail) throw this.fail;
    this.sent.push({ credentials, message });
  }
  lastCode(): string {
    return extractCode(this.sent.at(-1)!.message.text);
  }
}

let root: string;
let vaultDir: string;
let clock: number;

/** 還原由 v1 程式碼產生的日記庫與設定檔。 */
async function restoreV1(): Promise<SettingsStore> {
  for (const [name, content] of Object.entries(fixture.files)) {
    const target = join(vaultDir, name);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, Buffer.from(content, 'base64'));
  }
  const settingsPath = join(root, 'settings.json');
  await writeFile(settingsPath, JSON.stringify({ ...fixture.settings, vaultPath: vaultDir }));
  const settings = new SettingsStore(settingsPath);
  await settings.load();
  return settings;
}

async function createContext(
  protector = fakeProtector(),
  sender: MailSender = new FakeSender(),
  hooks: { beforeFlush?: () => Promise<void>; onPending?: (ids: string[]) => void } = {},
) {
  const settingsStore = await restoreV1();
  let service: EmailRecoveryService | null = null;
  const session = new SessionManager({
    settingsStore,
    requestFlush: ({ requestId }) =>
      void Promise.resolve(hooks.beforeFlush?.()).then(() => session.flushComplete(requestId)),
    onPendingWritesChanged: hooks.onPending,
    reloadRenderer: () => undefined,
    kdfParams: KDF,
    onUnlocked: () => service?.clearChallenge(),
  });
  await session.initialize();
  const store = new EmailRecoveryStore(join(root, 'email-recovery'), protector);
  service = new EmailRecoveryService({
    session,
    store,
    sender,
    otp: new OtpChallenge({ now: () => clock }),
  });
  return { session, service, store, settingsStore, sender: sender as FakeSender };
}

const codeOf = (promise: Promise<unknown>): Promise<string> =>
  promise.then(
    () => 'OK',
    (err: { code?: string }) => err.code ?? String(err),
  );

async function readVaultFiles(): Promise<Record<string, string>> {
  const result: Record<string, string> = {};
  for (const name of Object.keys(fixture.files)) {
    result[name] = (await readFile(join(vaultDir, name))).toString('base64');
  }
  return result;
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'nocturne-v2-'));
  vaultDir = join(root, 'vault');
  clock = 1_000;
});

afterEach(async () => {
  vi.restoreAllMocks();
  await rm(root, { recursive: true, force: true, maxRetries: 3 });
});

describe('v1 日記庫向下相容', () => {
  it('v1 設定檔保留 Vault 路徑並補上外觀預設值；v1 Vault 直接解鎖，內容與檔案不變', async () => {
    const { session, settingsStore, service } = await createContext();
    expect(settingsStore.getVaultPath()).toBe(vaultDir);
    expect(settingsStore.getAppSettings()).toMatchObject({
      theme: 'dark',
      fontFamily: 'sans',
      fontSize: 'medium',
    });

    await session.unlock(fixture.password);
    const list = await session.listEntries();
    expect(list.unreadableCount).toBe(0);
    expect(list.entries.map((e) => e.title).sort()).toEqual(['', '平安夜']);
    expect((await session.searchEntries('臺北')).total).toBe(1);
    expect((await service.getStatus()).state).toBe('disabled');
    expect(await readVaultFiles()).toEqual(fixture.files);
  });

  it('v1 恢復金鑰仍可重設；啟用 Gmail 重設不更動 Vault 內任何檔案', async () => {
    const { session, service } = await createContext();
    await session.unlock(fixture.password);
    await service.enable({ currentPassword: fixture.password, email: EMAIL, appPassword: APP_PASSWORD });
    expect(await readVaultFiles()).toEqual(fixture.files);
    expect((await readdir(vaultDir)).sort()).toEqual(
      ['assets', 'entries', 'vault.meta.backup.json', 'vault.meta.json'].sort(),
    );

    await session.lock('manual');
    await session.resetPassword({ recoveryKey: fixture.recoveryKey, newPassword: 'after-recovery' });
    expect(session.getState().status).toBe('unlocked');
  });
});

describe('待寫佇列與重新解鎖', () => {
  it('寫入失敗後上鎖再解鎖，清單仍回報待寫的日記；磁碟恢復後清空並通知', async () => {
    const notified: string[][] = [];
    const { session } = await createContext(undefined, undefined, {
      onPending: (ids) => notified.push(ids),
    });
    await session.unlock(fixture.password);
    const { entries, pendingEntryIds } = await session.listEntries();
    expect(pendingEntryIds).toEqual([]);
    const target = entries.find((e) => e.title === '平安夜')!;

    // 以同名資料夾佔住目標檔，讓這一篇寫不進去，其餘讀寫正常
    const file = join(vaultDir, 'entries', `${target.id}.enc`);
    const original = await session.getEntry(target.id);
    await rm(file);
    await mkdir(join(file, 'blocked'), { recursive: true });
    const saved = await session.saveEntry({
      id: target.id,
      baseRevision: original.revision,
      title: '尚未落檔',
      body: original.body,
    });
    expect(saved.durability).toBe('pending');
    expect(notified).toEqual([[target.id]]);

    await session.lock('manual');
    await session.unlock(fixture.password);
    const relisted = await session.listEntries();
    expect(relisted.pendingEntryIds).toEqual([target.id]);
    expect(relisted.entries.find((e) => e.id === target.id)!.title).toBe('尚未落檔');

    await rm(file, { recursive: true });
    expect(await session.flushPendingWrites()).toBe(true);
    expect(notified.at(-1)).toEqual([]);
    expect((await session.listEntries()).pendingEntryIds).toEqual([]);
    session.dispose();
  });
});

describe('Gmail 驗證碼重設', () => {
  it('啟用須驗證主密碼並成功登入 SMTP；失敗時不寫入任何檔案', async () => {
    const { session, service, sender } = await createContext();
    const input = { currentPassword: fixture.password, email: EMAIL, appPassword: APP_PASSWORD };
    expect(await codeOf(service.enable(input))).toBe('LOCKED');

    await session.unlock(fixture.password);
    expect(await codeOf(service.enable({ ...input, currentPassword: 'wrong-password' }))).toBe('WRONG_PASSWORD');
    expect(sender.verified).toHaveLength(0);
    sender.fail = Object.assign(new Error('x'), { code: 'EMAIL_AUTH_FAILED' });
    expect(await codeOf(service.enable(input))).toBe('EMAIL_AUTH_FAILED');
    expect((await service.getStatus()).state).toBe('disabled');

    sender.fail = null;
    const status = await service.enable(input);
    expect(status).toMatchObject({ state: 'enabled', maskedEmail: 'n***@gmail.com' });
    expect(sender.verified[0]).toEqual({ email: EMAIL, appPassword: 'abcdefghijklmnop' });
  });

  it('等待 Gmail 登入期間上鎖（含上鎖中、上鎖後重新解鎖）時，遲到的結果不得寫入設定', async () => {
    let releaseFlush = (): void => undefined;
    const { session, service, sender } = await createContext(undefined, undefined, {
      beforeFlush: () => new Promise((resolve) => (releaseFlush = resolve)),
    });
    const input = { currentPassword: fixture.password, email: EMAIL, appPassword: APP_PASSWORD };
    const startEnable = async () => {
      let release = (): void => undefined;
      sender.gate = new Promise((resolve) => (release = resolve));
      const verify = vi.spyOn(sender, 'verify');
      const pending = codeOf(service.enable(input));
      await vi.waitFor(() => expect(verify).toHaveBeenCalled(), { timeout: 10_000 });
      verify.mockRestore();
      return { pending, release: () => release() };
    };

    // 1. Gmail 在 locking 期間才回應
    await session.unlock(fixture.password);
    const first = await startEnable();
    const locking = session.lock('manual');
    expect(session.isUnlocked()).toBe(true);
    first.release();
    expect(await first.pending).toBe('LOCKED');
    releaseFlush();
    await locking;
    expect((await service.getStatus()).state).toBe('disabled');

    // 2. 已上鎖又重新解鎖後才回應
    await session.unlock(fixture.password);
    const second = await startEnable();
    const locked = session.lock('manual');
    releaseFlush();
    await locked;
    await session.unlock(fixture.password);
    second.release();
    expect(await second.pending).toBe('LOCKED');
    expect((await service.getStatus()).state).toBe('disabled');

    // 3. 之後重新啟用不受影響
    sender.gate = null;
    expect((await service.enable(input)).state).toBe('enabled');
  });

  it('完整流程：寄送 → 重設 → 舊密碼失效；驗證碼單次使用；恢復金鑰仍有效', async () => {
    const { session, service, sender } = await createContext();
    await session.unlock(fixture.password);
    await service.enable({ currentPassword: fixture.password, email: EMAIL, appPassword: APP_PASSWORD });
    expect(await codeOf(service.requestCode())).toBe('INVALID_INPUT');
    await session.lock('manual');

    const status = await service.requestCode();
    expect(status).toMatchObject({ codeExpiresInSeconds: 600, resendInSeconds: 60 });
    const code = sender.lastCode();
    expect(JSON.stringify(status)).not.toContain(code);
    expect(sender.sent.at(-1)!.message.subject).not.toContain(code);

    // 新密碼不合格時不得消耗驗證碼
    expect(await codeOf(service.resetPassword({ code, newPassword: 'short' }))).toBe('WEAK_PASSWORD');
    await service.resetPassword({ code, newPassword: 'reset-by-gmail' });
    expect(session.getState().status).toBe('unlocked');
    expect((await session.listEntries()).entries).toHaveLength(2);

    await session.lock('manual');
    expect(await codeOf(service.resetPassword({ code, newPassword: 'reuse-the-code' }))).toBe('OTP_EXPIRED');
    expect(await codeOf(session.unlock(fixture.password))).toBe('WRONG_PASSWORD');
    await session.unlock('reset-by-gmail');
    await session.lock('manual');

    // 離線恢復金鑰與 Gmail 設定都繼續有效
    await session.resetPassword({ recoveryKey: fixture.recoveryKey, newPassword: 'by-recovery-key' });
    expect((await service.getStatus()).state).toBe('enabled');
  });

  it('hasPendingCode：只有鎖定、寄出後、未過期、未作廢期間為 true', async () => {
    const { session, service } = await createContext();
    await session.unlock(fixture.password);
    await service.enable({ currentPassword: fixture.password, email: EMAIL, appPassword: APP_PASSWORD });
    expect(await service.hasPendingCode()).toBe(false);
    await session.lock('manual');
    expect(await service.hasPendingCode()).toBe(false);
    await service.requestCode();
    expect(await service.hasPendingCode()).toBe(true);
    clock += 600_000;
    expect(await service.hasPendingCode()).toBe(false);
    await service.requestCode();
    expect(await service.hasPendingCode()).toBe(true);
    await session.unlock(fixture.password);
    expect(await service.hasPendingCode()).toBe(false);
    await session.lock('manual');
    expect(await service.hasPendingCode()).toBe(false);
  });

  it('輸錯 5 次作廢（並行也算）；冷卻 60 秒內不能重寄；過期失效', async () => {
    const { session, service, sender } = await createContext();
    await session.unlock(fixture.password);
    await service.enable({ currentPassword: fixture.password, email: EMAIL, appPassword: APP_PASSWORD });
    await session.lock('manual');
    await service.requestCode();
    const code = sender.lastCode();
    const wrong = code === '000000' ? '000001' : '000000';

    const results = await Promise.all(
      Array.from({ length: 8 }, () =>
        codeOf(service.resetPassword({ code: wrong, newPassword: 'attacker-pass' })),
      ),
    );
    expect(results.filter((r) => r === 'OTP_INCORRECT')).toHaveLength(4);
    expect(results.filter((r) => r === 'OTP_LOCKED')).toHaveLength(1);
    expect(await codeOf(service.resetPassword({ code, newPassword: 'attacker-pass' }))).toBe('OTP_EXPIRED');
    expect(session.getState().status).toBe('locked');

    expect(await codeOf(service.requestCode())).toBe('OTP_COOLDOWN');
    clock += 60_000;
    await service.requestCode();
    clock += 600_000;
    expect(
      await codeOf(service.resetPassword({ code: sender.lastCode(), newPassword: 'too-late-now' })),
    ).toBe('OTP_EXPIRED');
    await session.unlock(fixture.password);
  });

  it('寄信途中若已用密碼解鎖，寄出的驗證碼不生效；解鎖也會清除既有驗證碼', async () => {
    const { session, service, sender } = await createContext();
    await session.unlock(fixture.password);
    await service.enable({ currentPassword: fixture.password, email: EMAIL, appPassword: APP_PASSWORD });
    await session.lock('manual');

    let release!: () => void;
    sender.gate = new Promise((resolve) => (release = resolve));
    const send = vi.spyOn(sender, 'sendToSelf');
    const pending = codeOf(service.requestCode());
    // 先等第一封真的開始寄，否則第二次請求可能搶先寄出，卡在 gate 上
    await vi.waitFor(() => expect(send).toHaveBeenCalled(), { timeout: 10_000 });
    expect(await codeOf(service.requestCode())).toBe('BUSY');
    await session.unlock(fixture.password);
    release();
    expect(await pending).toBe('OTP_EXPIRED');
    await session.lock('manual');
    expect(
      await codeOf(service.resetPassword({ code: sender.lastCode(), newPassword: 'late-arrival' })),
    ).toBe('OTP_EXPIRED');
  });

  it('換電腦、DPAPI 不可用或檔案損毀時回報 unusable，不刪檔，且可重新啟用', async () => {
    const first = await createContext(fakeProtector('pc-1'));
    await first.session.unlock(fixture.password);
    const input = { currentPassword: fixture.password, email: EMAIL, appPassword: APP_PASSWORD };
    await first.service.enable(input);
    const file = join(root, 'email-recovery', (await readdir(join(root, 'email-recovery')))[0]!);
    const original = await readFile(file, 'utf8');

    const other = await createContext(fakeProtector('other-pc'));
    expect(await other.service.getStatus()).toMatchObject({ state: 'unusable', maskedEmail: null });
    expect(await codeOf(other.service.requestCode())).toBe('EMAIL_RECOVERY_UNAVAILABLE');
    expect(await readFile(file, 'utf8')).toBe(original);

    const noDpapi = fakeProtector('pc-1');
    noDpapi.available = false;
    const broken = await createContext(noDpapi);
    expect(await broken.service.getStatus()).toMatchObject({
      state: 'unusable',
      protectionAvailable: false,
    });
    await broken.session.unlock(fixture.password);
    expect(await codeOf(broken.service.enable(input))).toBe('EMAIL_RECOVERY_UNAVAILABLE');

    await writeFile(file, '{ not json');
    await other.session.unlock(fixture.password);
    expect((await other.service.getStatus()).state).toBe('unusable');
    expect((await other.service.enable(input)).state).toBe('enabled');
  });

  it('竄改包裹的 DEK 或換成別的 Vault 都無法使用', async () => {
    const { session, service, store } = await createContext();
    await session.unlock(fixture.password);
    await service.enable({ currentPassword: fixture.password, email: EMAIL, appPassword: APP_PASSWORD });
    const vaultId = await session.readVaultId();
    const file = join(root, 'email-recovery', `${vaultId}.json`);
    const record = JSON.parse(await readFile(file, 'utf8')) as {
      wrappedDek: { ciphertext: string };
    };
    const bytes = Buffer.from(record.wrappedDek.ciphertext, 'base64');
    bytes[0]! ^= 1;
    const tampered = { ...record, wrappedDek: { ...record.wrappedDek, ciphertext: bytes.toString('base64') } };
    await writeFile(file, JSON.stringify(tampered));
    expect((await store.load(vaultId)).state).toBe('unusable');

    const otherId = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
    await writeFile(join(root, 'email-recovery', `${otherId}.json`), JSON.stringify({ ...record, vaultId: otherId }));
    expect((await store.load(otherId)).state).toBe('unusable');
  });

  it('停用須驗證主密碼並移除檔案；設定檔不含明文帳號與應用程式密碼', async () => {
    const { session, service } = await createContext();
    await session.unlock(fixture.password);
    await service.enable({ currentPassword: fixture.password, email: EMAIL, appPassword: APP_PASSWORD });
    const dir = join(root, 'email-recovery');
    const content = await readFile(join(dir, (await readdir(dir))[0]!), 'utf8');
    expect(content).not.toContain(EMAIL);
    expect(content).not.toContain('abcdefghijklmnop');

    expect(await codeOf(service.disable('wrong-password'))).toBe('WRONG_PASSWORD');
    expect((await service.getStatus()).state).toBe('enabled');
    expect((await service.disable(fixture.password)).state).toBe('disabled');
    expect(await readdir(dir)).toEqual([]);
    await session.lock('manual');
    expect(await codeOf(service.requestCode())).toBe('EMAIL_RECOVERY_NOT_CONFIGURED');
  });

  it('帳號密碼的格式檢查與遮罩', () => {
    for (const email of ['', 'a', 'a@b', 'a b@gmail.com', 'a@gmail.com\r\nBCC: x@y.z', '<a@gmail.com>']) {
      expect(() => normalizeCredentials({ email, appPassword: APP_PASSWORD })).toThrow();
    }
    expect(() => normalizeCredentials({ email: EMAIL, appPassword: 'my-login-password' })).toThrow();
    expect(maskEmail('a@gmail.com')).toBe('***@gmail.com');
    expect(maskEmail('夜貓@example.com')).toBe('夜***@example.com');
  });
});

describe('GmailSender 經由真實 nodemailer 連到本機 SMTP', () => {
  let smtp: FakeSmtpServer;
  let requested: Array<{ host?: string; port?: number; rejectUnauthorized?: boolean }>;

  beforeEach(async () => {
    smtp = await startFakeSmtp();
    requested = [];
    vi.spyOn(dns.Resolver.prototype, 'resolve4').mockImplementation(((_h: string, cb: (e: null, a: string[]) => void) =>
      cb(null, ['127.0.0.1'])) as never);
    vi.spyOn(dns.Resolver.prototype, 'resolve6').mockImplementation(((_h: string, cb: (e: Error) => void) =>
      cb(Object.assign(new Error('none'), { code: 'ENODATA' }))) as never);
    // 正式程式固定連 smtp.gmail.com:465 並驗證 TLS；測試只替換底層連線
    vi.spyOn(tls, 'connect').mockImplementation(((options: tls.ConnectionOptions, cb: () => void) => {
      requested.push(options);
      return net.connect(smtp.port, '127.0.0.1', cb);
    }) as never);
  });
  afterEach(() => smtp.close());

  it('固定以 TLS 連到 Gmail，信件只寄給自己且不透露電腦名稱', async () => {
    const sender = new GmailSender();
    const credentials = { email: EMAIL, appPassword: 'abcdefghijklmnop' };
    await sender.verify(credentials);
    await sender.sendToSelf(credentials, { subject: '主旨測試', text: '內文\n\n012345\n' });
    expect(requested[0]).toMatchObject({ port: 465, minVersion: 'TLSv1.2', servername: 'smtp.gmail.com' });
    expect(requested[0]!.rejectUnauthorized).not.toBe(false);
    expect(smtp.logins[0]).toEqual({ user: EMAIL, pass: 'abcdefghijklmnop' });
    expect(extractCode(smtp.messages[0]!.text)).toBe('012345');
    expect(smtp.messages[0]!.raw).toMatch(new RegExp(`^To: ${EMAIL}`, 'm'));
    expect(smtp.messages[0]!.raw).not.toMatch(/x-mailer/i);
  });

  it('重設信以 multipart/alternative 寄出：純文字備援與 HTML 都完整，且不夾帶驗證碼以外的識別資訊', async () => {
    const sender = new GmailSender();
    await sender.sendToSelf({ email: EMAIL, appPassword: 'abcdefghijklmnop' }, buildResetMail('012345'));
    const { raw, text, html } = smtp.messages[0]!;
    expect(raw).toMatch(/^content-type: multipart\/alternative/im);
    // 純文字在前，不支援 HTML 的郵件程式才會選到它
    expect(raw.search(/content-type: text\/plain/i)).toBeLessThan(raw.search(/content-type: text\/html/i));
    expect(extractCode(text)).toBe('012345');
    expect(html).toContain('href="nocturne://reset-password?code=012345"');
    expect(html).toContain('點此重設主密碼');
    expect(raw).not.toContain(hostname());
  });

  it('登入被拒與無法連線回傳不同代碼，且不夾帶原始訊息', async () => {
    const sender = new GmailSender();
    const credentials = { email: EMAIL, appPassword: 'abcdefghijklmnop' };
    smtp.rejectAuth = true;
    const authError = await sender.verify(credentials).catch((e: Error & { code: string }) => e);
    expect(authError).toMatchObject({ code: 'EMAIL_AUTH_FAILED' });
    expect((authError as Error).message).not.toContain(EMAIL);
    vi.mocked(tls.connect).mockImplementation((() => net.connect(1, '127.0.0.1')) as never);
    expect(await codeOf(sender.verify(credentials))).toBe('EMAIL_SEND_FAILED');
  });
});

describe('搜尋索引與磁碟恢復通知', () => {
  it('新增、修改、刪除即時反映；上鎖後索引捨棄並回傳 LOCKED', async () => {
    const { session } = await createContext();
    await session.unlock(fixture.password);
    const created = await session.createEntry({ title: '海邊', body: '撿到一顆貝殼' });
    expect((await session.searchEntries('貝殼')).hits[0]).toMatchObject({ id: created.entry.id, title: '海邊' });
    await session.saveEntry({ id: created.entry.id, baseRevision: 1, title: '海邊', body: '撿到一片葉子' });
    expect((await session.searchEntries('貝殼')).total).toBe(0);
    expect((await session.searchEntries('葉子')).total).toBe(1);
    await session.deleteEntry(created.entry.id);
    expect((await session.searchEntries('葉子')).total).toBe(0);
    expect((await session.searchEntries('安靜')).hits[0]!.title).toBe('平安夜');
    await session.lock('manual');
    expect(await codeOf(session.searchEntries('安靜'))).toBe('LOCKED');
  });

  it('寫入失敗與背景重試成功各通知一次', async () => {
    const id = '11111111-1111-4111-8111-111111111111';
    const events: string[][] = [];
    let broken = true;
    const files = new VaultFiles(vaultDir, {
      retryIntervalMs: 60_000,
      writeFile: async () => {
        if (broken) throw new Error('unplugged');
      },
      onPendingChange: (ids) => events.push(ids),
    });
    await files.writeEntry(id, Buffer.from('1'));
    await files.writeEntry(id, Buffer.from('2'));
    broken = false;
    await files.flushPendingWrites();
    expect(events).toEqual([[id], []]);
    files.stopRetryTimer();
  });
});
