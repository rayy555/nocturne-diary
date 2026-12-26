import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { mkdir, readFile, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { GCM_IV_BYTES, GCM_TAG_BYTES, KEY_BYTES } from '@shared/constants';
import { AppFailure } from '../app-error';
import { atomicWrite } from '../vault/atomic-write';
import type { GmailCredentials } from './mail-sender';

const FORMAT = 'nocturne-email-recovery';
const VERSION = 1;

/** Electron safeStorage 的最小介面。此模組不得 import electron，才能直接測試。 */
export interface SecretProtector {
  isAvailable(): boolean;
  protect(plaintext: string): Buffer;
  unprotect(ciphertext: Buffer): string;
}

const base64OfLength = (bytes: number) =>
  z.string().refine((value) => {
    const decoded = Buffer.from(value, 'base64');
    return decoded.length === bytes && decoded.toString('base64') === value;
  });

const fileSchema = z.strictObject({
  format: z.literal(FORMAT),
  version: z.literal(VERSION),
  vaultId: z.string(),
  wrappedDek: z.strictObject({
    iv: base64OfLength(GCM_IV_BYTES),
    ciphertext: base64OfLength(KEY_BYTES),
    tag: base64OfLength(GCM_TAG_BYTES),
  }),
  sealed: z.string().min(1),
  updatedAt: z.string().min(1),
});

const sealedSchema = z.strictObject({
  vaultId: z.string(),
  secret: base64OfLength(KEY_BYTES),
  email: z.string().min(1),
  appPassword: z.string().min(1),
});

export type EmailRecoveryRecord = z.infer<typeof fileSchema>;

export type LoadedEmailRecovery =
  | { state: 'disabled' }
  | { state: 'unusable' }
  | { state: 'enabled'; credentials: GmailCredentials; unwrapDek(): Buffer };

function buildAad(vaultId: string): Buffer {
  return Buffer.from(`${FORMAT}:${VERSION}:${vaultId}`, 'utf8');
}

function unwrap(record: EmailRecoveryRecord, secret: Buffer): Buffer {
  const { iv, ciphertext, tag } = record.wrappedDek;
  const decipher = createDecipheriv('aes-256-gcm', secret, Buffer.from(iv, 'base64'), {
    authTagLength: GCM_TAG_BYTES,
  });
  decipher.setAAD(buildAad(record.vaultId));
  decipher.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(ciphertext, 'base64')), decipher.final()]);
}

/**
 * 每個 Vault 一檔：`userData/email-recovery/<vaultId>.json`（CRYPTO_STORAGE §3.6）。
 * 不放在 Vault 內：Vault 可能被同步或複製到別處，而這份資料只在本機的 Windows 帳號下有意義；
 * 也因此 v1 與 v2 的 vault.meta.json 完全相同。
 */
export class EmailRecoveryStore {
  constructor(
    private readonly dir: string,
    private readonly protector: SecretProtector,
    private readonly now: () => Date = () => new Date(),
  ) {}

  isProtectionAvailable(): boolean {
    try {
      return this.protector.isAvailable();
    } catch {
      return false;
    }
  }

  /** 以新的隨機秘密包裹 DEK，並把秘密與 Gmail 憑證交給 DPAPI 加密。尚未寫入磁碟。 */
  seal(vaultId: string, dek: Buffer, credentials: GmailCredentials): EmailRecoveryRecord {
    if (!this.isProtectionAvailable()) {
      throw new AppFailure('EMAIL_RECOVERY_UNAVAILABLE', 'OS secret protection is unavailable');
    }
    if (dek.length !== KEY_BYTES || dek.every((b) => b === 0)) {
      throw new AppFailure('INTERNAL', 'Refusing to wrap invalid DEK');
    }
    const secret = randomBytes(KEY_BYTES);
    const iv = randomBytes(GCM_IV_BYTES);
    try {
      const cipher = createCipheriv('aes-256-gcm', secret, iv, { authTagLength: GCM_TAG_BYTES });
      cipher.setAAD(buildAad(vaultId));
      const ciphertext = Buffer.concat([cipher.update(dek), cipher.final()]);
      let sealed: Buffer;
      try {
        sealed = this.protector.protect(
          JSON.stringify({
            vaultId,
            secret: secret.toString('base64'),
            email: credentials.email,
            appPassword: credentials.appPassword,
          }),
        );
      } catch {
        throw new AppFailure('EMAIL_RECOVERY_UNAVAILABLE', 'OS secret protection failed');
      }
      return {
        format: FORMAT,
        version: VERSION,
        vaultId,
        wrappedDek: {
          iv: iv.toString('base64'),
          ciphertext: ciphertext.toString('base64'),
          tag: cipher.getAuthTag().toString('base64'),
        },
        sealed: sealed.toString('base64'),
        updatedAt: this.now().toISOString(),
      };
    } finally {
      secret.fill(0);
    }
  }

  async save(record: EmailRecoveryRecord): Promise<void> {
    try {
      await mkdir(this.dir, { recursive: true });
    } catch {
      throw new AppFailure('IO_ERROR', 'Failed to create email recovery directory');
    }
    await atomicWrite(
      this.filePath(record.vaultId),
      Buffer.from(`${JSON.stringify(record, null, 2)}\n`, 'utf8'),
    );
  }

  /** 檔案存在但無法使用時回傳 `unusable`，不拋例外也不刪除，由 UI 引導改用恢復金鑰。 */
  async load(vaultId: string): Promise<LoadedEmailRecovery> {
    let raw: string;
    try {
      raw = await readFile(this.filePath(vaultId), 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { state: 'disabled' };
      throw new AppFailure('IO_ERROR', 'Failed to read email recovery settings');
    }
    if (!this.isProtectionAvailable()) return { state: 'unusable' };

    try {
      const record = fileSchema.parse(JSON.parse(raw));
      const sealed = sealedSchema.parse(
        JSON.parse(this.protector.unprotect(Buffer.from(record.sealed, 'base64'))),
      );
      if (record.vaultId !== vaultId || sealed.vaultId !== vaultId) return { state: 'unusable' };

      const unwrapDek = (): Buffer => {
        const secret = Buffer.from(sealed.secret, 'base64');
        try {
          return unwrap(record, secret);
        } finally {
          secret.fill(0);
        }
      };
      // 先確認真的解得開，避免使用者收到驗證碼後才發現無法重設
      unwrapDek().fill(0);
      return {
        state: 'enabled',
        credentials: { email: sealed.email, appPassword: sealed.appPassword },
        unwrapDek,
      };
    } catch {
      return { state: 'unusable' };
    }
  }

  async remove(vaultId: string): Promise<void> {
    try {
      await unlink(this.filePath(vaultId));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw new AppFailure('IO_ERROR', 'Failed to remove email recovery settings');
    }
  }

  private filePath(vaultId: string): string {
    return join(this.dir, `${vaultId}.json`);
  }
}
