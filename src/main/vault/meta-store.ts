import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import {
  GCM_IV_BYTES,
  GCM_TAG_BYTES,
  KEY_BYTES,
  VAULT_FORMAT,
  VAULT_FORMAT_VERSION,
  VAULT_META_BACKUP_FILE,
  VAULT_META_FILE,
} from '@shared/constants';
import type { KeySlotType, VaultMeta } from '@shared/vault';
import { AppFailure } from '../app-error';
import { validateScryptParams } from '../crypto/keys';
import { atomicWrite, type AtomicWriteOptions } from './atomic-write';

const UUID_V4_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function isCanonicalBase64OfLength(value: string, expectedBytes: number): boolean {
  const buf = Buffer.from(value, 'base64');
  return buf.length === expectedBytes && buf.toString('base64') === value;
}

const scryptParamsSchema = z.strictObject({
  name: z.literal('scrypt'),
  N: z.number().int(),
  r: z.number().int(),
  p: z.number().int(),
  salt: z.string(),
});

const wrappedKeySchema = z.strictObject({
  iv: z.string().refine((s) => isCanonicalBase64OfLength(s, GCM_IV_BYTES)),
  ciphertext: z.string().refine((s) => isCanonicalBase64OfLength(s, KEY_BYTES)),
  tag: z.string().refine((s) => isCanonicalBase64OfLength(s, GCM_TAG_BYTES)),
});

function createKeySlotSchema(type: KeySlotType) {
  return z.strictObject({
    type: z.literal(type),
    kdf: scryptParamsSchema,
    wrappedDek: wrappedKeySchema,
    updatedAt: z.string().min(1),
  });
}

const vaultMetaSchema = z.strictObject({
  format: z.literal(VAULT_FORMAT),
  version: z.literal(VAULT_FORMAT_VERSION),
  vaultId: z.string().regex(UUID_V4_REGEX),
  createdAt: z.string().min(1),
  cipher: z.literal('aes-256-gcm'),
  keySlots: z.strictObject({
    password: createKeySlotSchema('password'),
    recovery: createKeySlotSchema('recovery'),
  }),
});

function isEnoent(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    (err as { code?: unknown }).code === 'ENOENT'
  );
}

export function parseVaultMeta(rawText: string): VaultMeta {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new AppFailure('VAULT_META_CORRUPT', 'Vault metadata is not valid JSON');
  }

  if (typeof parsed === 'object' && parsed !== null && 'version' in parsed) {
    const version = (parsed as { version?: unknown }).version;
    if (typeof version === 'number' && Number.isFinite(version) && version > VAULT_FORMAT_VERSION) {
      throw new AppFailure('UNSUPPORTED_VERSION', 'Vault format version is not supported');
    }
  }

  const result = vaultMetaSchema.safeParse(parsed);
  if (!result.success) {
    throw new AppFailure('VAULT_META_CORRUPT', 'Vault metadata schema validation failed');
  }

  // 在任何 KDF 執行前即驗證兩個槽的 scrypt 參數範圍
  validateScryptParams(result.data.keySlots.password.kdf);
  validateScryptParams(result.data.keySlots.recovery.kdf);

  return result.data;
}

export interface ReadMetaResult {
  meta: VaultMeta;
  usedBackup: boolean;
}

async function readSingleMetaFile(filePath: string): Promise<VaultMeta | 'missing'> {
  let text: string;
  try {
    text = await readFile(filePath, 'utf8');
  } catch (err) {
    if (isEnoent(err)) return 'missing';
    throw new AppFailure('IO_ERROR', 'Failed to read vault metadata');
  }
  return parseVaultMeta(text);
}

export async function readMeta(vaultDir: string): Promise<ReadMetaResult> {
  const primaryPath = join(vaultDir, VAULT_META_FILE);
  const backupPath = join(vaultDir, VAULT_META_BACKUP_FILE);

  let primaryCorrupt = false;
  try {
    const primary = await readSingleMetaFile(primaryPath);
    if (primary !== 'missing') {
      return { meta: primary, usedBackup: false };
    }
  } catch (err) {
    if (err instanceof AppFailure && err.code === 'UNSUPPORTED_VERSION') {
      // CRYPTO_STORAGE §3.4：UNSUPPORTED_VERSION 不得退回備份
      throw err;
    }
    if (err instanceof AppFailure && err.code === 'VAULT_META_CORRUPT') {
      primaryCorrupt = true;
    } else {
      throw err;
    }
  }

  const backup = await readSingleMetaFile(backupPath);
  if (backup === 'missing') {
    if (primaryCorrupt) {
      throw new AppFailure('VAULT_META_CORRUPT', 'Primary vault metadata is corrupt and backup is missing');
    }
    throw new AppFailure('VAULT_NOT_FOUND', 'Vault metadata not found');
  }

  return { meta: backup, usedBackup: true };
}

export async function repairPrimaryMeta(
  vaultDir: string,
  meta: VaultMeta,
  options?: AtomicWriteOptions,
): Promise<void> {
  const primaryPath = join(vaultDir, VAULT_META_FILE);
  const serialized = Buffer.from(`${JSON.stringify(meta, null, 2)}\n`, 'utf8');
  await atomicWrite(primaryPath, serialized, options);
}

/**
 * 依 CRYPTO_STORAGE §3.4 三步順序寫入：
 * 1. 原子寫入主檔
 * 2. 讀回主檔並以 verify 實際解開 DEK
 * 3. 驗證通過後才原子寫入備份檔
 */
export async function writeMeta(
  vaultDir: string,
  meta: VaultMeta,
  verify: (readBack: VaultMeta) => Promise<void>,
  options?: AtomicWriteOptions,
): Promise<void> {
  const primaryPath = join(vaultDir, VAULT_META_FILE);
  const backupPath = join(vaultDir, VAULT_META_BACKUP_FILE);
  const serialized = Buffer.from(`${JSON.stringify(meta, null, 2)}\n`, 'utf8');

  await atomicWrite(primaryPath, serialized, options);

  const readBackRaw = await readFile(primaryPath, 'utf8').catch(() => {
    throw new AppFailure('IO_ERROR', 'Failed to read back vault metadata');
  });
  const readBack = parseVaultMeta(readBackRaw);
  await verify(readBack);

  await atomicWrite(backupPath, serialized, options);
}
