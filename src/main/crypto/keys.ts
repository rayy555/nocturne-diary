import { createCipheriv, createDecipheriv, randomBytes, scrypt } from 'node:crypto';
import {
  GCM_IV_BYTES,
  GCM_TAG_BYTES,
  KEY_BYTES,
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  SCRYPT_DEFAULT,
  SCRYPT_LIMITS,
  SCRYPT_SALT_BYTES,
  VAULT_FORMAT,
  VAULT_FORMAT_VERSION,
} from '@shared/constants';
import type { KeySlot, KeySlotType, ScryptParams } from '@shared/vault';
import { AppFailure } from '../app-error';

export function normalizePassword(password: string): string {
  return password.normalize('NFKC');
}

export function assertValidPassword(password: string): string {
  const normalized = normalizePassword(password);
  const codePointLength = Array.from(normalized).length;
  if (codePointLength < PASSWORD_MIN_LENGTH || codePointLength > PASSWORD_MAX_LENGTH) {
    throw new AppFailure(
      'WEAK_PASSWORD',
      `Password must be between ${PASSWORD_MIN_LENGTH} and ${PASSWORD_MAX_LENGTH} characters`,
    );
  }
  return normalized;
}

function isPowerOfTwo(n: number): boolean {
  return Number.isInteger(n) && n > 0 && (n & (n - 1)) === 0;
}

export function validateScryptParams(kdf: ScryptParams): Buffer {
  if (kdf.name !== 'scrypt') {
    throw new AppFailure('VAULT_META_CORRUPT', 'Unsupported KDF');
  }
  if (!isPowerOfTwo(kdf.N) || kdf.N < SCRYPT_LIMITS.minN || kdf.N > SCRYPT_LIMITS.maxN) {
    throw new AppFailure('VAULT_META_CORRUPT', 'scrypt N out of allowed range');
  }
  if (kdf.r !== SCRYPT_LIMITS.r) {
    throw new AppFailure('VAULT_META_CORRUPT', 'scrypt r out of allowed range');
  }
  if (!Number.isInteger(kdf.p) || kdf.p < 1 || kdf.p > SCRYPT_LIMITS.maxP) {
    throw new AppFailure('VAULT_META_CORRUPT', 'scrypt p out of allowed range');
  }

  const salt = Buffer.from(kdf.salt, 'base64');
  if (salt.length !== SCRYPT_SALT_BYTES || salt.toString('base64') !== kdf.salt) {
    throw new AppFailure('VAULT_META_CORRUPT', 'Invalid scrypt salt');
  }
  return salt;
}

export function buildKeySlotAad(vaultId: string, type: KeySlotType, kdf: ScryptParams): Buffer {
  return Buffer.from(
    `${VAULT_FORMAT}:${VAULT_FORMAT_VERSION}:${vaultId}:${type}:scrypt:${kdf.N}:${kdf.r}:${kdf.p}:${kdf.salt}`,
    'utf8',
  );
}

export async function deriveKek(secret: string | Buffer, kdf: ScryptParams): Promise<Buffer> {
  const salt = validateScryptParams(kdf);
  const secretBuf =
    typeof secret === 'string' ? Buffer.from(normalizePassword(secret), 'utf8') : secret;
  // Node 預設 maxmem 會拒絕 N=2^17；CRYPTO_STORAGE §3.1 規定設為 256 * N * r。
  const maxmem = 256 * kdf.N * kdf.r;

  try {
    return await new Promise<Buffer>((resolve, reject) => {
      scrypt(secretBuf, salt, KEY_BYTES, { N: kdf.N, r: kdf.r, p: kdf.p, maxmem }, (err, key) => {
        if (err) {
          reject(new AppFailure('INTERNAL', 'scrypt derivation failed'));
        } else {
          resolve(key);
        }
      });
    });
  } finally {
    if (typeof secret === 'string') {
      secretBuf.fill(0);
    }
  }
}

export interface CreateKeySlotInput {
  vaultId: string;
  type: KeySlotType;
  secret: string | Buffer;
  dek: Buffer;
  kdfParams?: { N: number; r: number; p: number };
  /** 僅供固定測試向量注入。 */
  salt?: Buffer;
  /** 僅供固定測試向量注入。 */
  iv?: Buffer;
  now?: Date;
}

export async function createKeySlot(input: CreateKeySlotInput): Promise<KeySlot> {
  if (input.dek.length !== KEY_BYTES) {
    throw new AppFailure('INTERNAL', 'Invalid DEK length');
  }
  if (input.dek.every((b) => b === 0)) {
    throw new AppFailure('INTERNAL', 'Refusing to wrap zeroed DEK');
  }
  const salt = input.salt ?? randomBytes(SCRYPT_SALT_BYTES);
  if (salt.length !== SCRYPT_SALT_BYTES) {
    throw new AppFailure('INTERNAL', 'Invalid salt length');
  }
  const iv = input.iv ?? randomBytes(GCM_IV_BYTES);
  if (iv.length !== GCM_IV_BYTES) {
    throw new AppFailure('INTERNAL', 'Invalid IV length');
  }

  const params = input.kdfParams ?? SCRYPT_DEFAULT;
  const kdf: ScryptParams = {
    name: 'scrypt',
    N: params.N,
    r: params.r,
    p: params.p,
    salt: salt.toString('base64'),
  };

  const kek = await deriveKek(input.secret, kdf);
  try {
    const aad = buildKeySlotAad(input.vaultId, input.type, kdf);
    const cipher = createCipheriv('aes-256-gcm', kek, iv, { authTagLength: GCM_TAG_BYTES });
    cipher.setAAD(aad);
    const ciphertext = Buffer.concat([cipher.update(input.dek), cipher.final()]);
    const tag = cipher.getAuthTag();

    return {
      type: input.type,
      kdf,
      wrappedDek: {
        iv: iv.toString('base64'),
        ciphertext: ciphertext.toString('base64'),
        tag: tag.toString('base64'),
      },
      updatedAt: (input.now ?? new Date()).toISOString(),
    };
  } finally {
    kek.fill(0);
  }
}

export interface UnwrapDekInput {
  vaultId: string;
  slot: KeySlot;
  secret: string | Buffer;
}

export async function unwrapDek(input: UnwrapDekInput): Promise<Buffer> {
  const { slot } = input;
  const iv = Buffer.from(slot.wrappedDek.iv, 'base64');
  const ciphertext = Buffer.from(slot.wrappedDek.ciphertext, 'base64');
  const tag = Buffer.from(slot.wrappedDek.tag, 'base64');

  if (iv.length !== GCM_IV_BYTES || ciphertext.length !== KEY_BYTES || tag.length !== GCM_TAG_BYTES) {
    throw new AppFailure('VAULT_META_CORRUPT', 'Invalid wrapped DEK field lengths');
  }

  const kek = await deriveKek(input.secret, slot.kdf);
  try {
    const aad = buildKeySlotAad(input.vaultId, slot.type, slot.kdf);
    const decipher = createDecipheriv('aes-256-gcm', kek, iv, { authTagLength: GCM_TAG_BYTES });
    decipher.setAAD(aad);
    decipher.setAuthTag(tag);
    const dek = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    if (dek.length !== KEY_BYTES) {
      dek.fill(0);
      throw new AppFailure('VAULT_META_CORRUPT', 'Unwrapped DEK has invalid length');
    }
    return dek;
  } catch (err) {
    if (err instanceof AppFailure) throw err;
    throw new AppFailure(
      slot.type === 'password' ? 'WRONG_PASSWORD' : 'RECOVERY_KEY_MISMATCH',
      slot.type === 'password' ? 'Incorrect password' : 'Recovery key does not match this vault',
    );
  } finally {
    kek.fill(0);
  }
}
