import { randomBytes, randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { AppFailure } from '../../src/main/app-error';
import { openEnvelope, sealEnvelope } from '../../src/main/crypto/envelope';
import {
  assertValidPassword,
  createKeySlot,
  deriveKek,
  unwrapDek,
} from '../../src/main/crypto/keys';
import { generateRecoveryKey, parseRecoveryKey } from '../../src/main/crypto/recovery-key';

describe('envelope 加密與完整性', () => {
  const dek = randomBytes(32);
  const id = randomUUID();
  const plaintext = Buffer.from('夜深了，寫下今天的想法。', 'utf8');

  it('逐一翻轉表頭、密文、tag 的每一個 byte 皆被拒絕', () => {
    const sealed = sealEnvelope({ kind: 'entry', id, dek, plaintext });
    for (let i = 0; i < sealed.length; i++) {
      const tampered = Buffer.from(sealed);
      tampered[i] = tampered[i]! ^ 0x01;
      expect(() => openEnvelope({ kind: 'entry', id, dek, file: tampered })).toThrow(AppFailure);
    }
  });

  it('空檔、截短、錯誤 kind、錯誤 id 皆被拒絕', () => {
    const sealed = sealEnvelope({ kind: 'entry', id, dek, plaintext });

    expect(() => openEnvelope({ kind: 'entry', id, dek, file: Buffer.alloc(0) })).toThrowError(
      expect.objectContaining({ code: 'DECRYPT_FAILED' }),
    );
    expect(() =>
      openEnvelope({ kind: 'entry', id, dek, file: sealed.subarray(0, 51) }),
    ).toThrowError(expect.objectContaining({ code: 'DECRYPT_FAILED' }));
    expect(() => openEnvelope({ kind: 'asset', id, dek, file: sealed })).toThrowError(
      expect.objectContaining({ code: 'DECRYPT_FAILED' }),
    );
    expect(() => openEnvelope({ kind: 'entry', id: randomUUID(), dek, file: sealed })).toThrowError(
      expect.objectContaining({ code: 'DECRYPT_FAILED' }),
    );
  });

  it('非零 flags 或較高版本回傳 UNSUPPORTED_VERSION', () => {
    const sealed = sealEnvelope({ kind: 'entry', id, dek, plaintext });

    const withFlags = Buffer.from(sealed);
    withFlags.writeUInt16BE(1, 6);
    expect(() => openEnvelope({ kind: 'entry', id, dek, file: withFlags })).toThrowError(
      expect.objectContaining({ code: 'UNSUPPORTED_VERSION' }),
    );

    const newerVersion = Buffer.from(sealed);
    newerVersion[4] = 2;
    expect(() => openEnvelope({ kind: 'entry', id, dek, file: newerVersion })).toThrowError(
      expect.objectContaining({ code: 'UNSUPPORTED_VERSION' }),
    );
  });

  it('同一內容加密兩次產生不同的 IV 與密文', () => {
    const first = sealEnvelope({ kind: 'entry', id, dek, plaintext });
    const second = sealEnvelope({ kind: 'entry', id, dek, plaintext });
    expect(first.subarray(24, 36).equals(second.subarray(24, 36))).toBe(false);
    expect(first.subarray(36).equals(second.subarray(36))).toBe(false);
  });
});

describe('keys 與 KDF 參數保護', () => {
  const validSalt = randomBytes(16).toString('base64');

  it('超出範圍的 KDF 參數在呼叫 scrypt 之前即快速拒絕', async () => {
    const start = Date.now();
    await expect(
      deriveKek('test-password', { name: 'scrypt', N: 2 ** 25, r: 8, p: 1, salt: validSalt }),
    ).rejects.toMatchObject({ code: 'VAULT_META_CORRUPT' });
    await expect(
      deriveKek('test-password', { name: 'scrypt', N: 2 ** 14, r: 8, p: 1, salt: validSalt }),
    ).rejects.toMatchObject({ code: 'VAULT_META_CORRUPT' });
    await expect(
      deriveKek('test-password', { name: 'scrypt', N: 3 * 2 ** 14, r: 8, p: 1, salt: validSalt }),
    ).rejects.toMatchObject({ code: 'VAULT_META_CORRUPT' });
    await expect(
      deriveKek('test-password', { name: 'scrypt', N: 2 ** 15, r: 16, p: 1, salt: validSalt }),
    ).rejects.toMatchObject({ code: 'VAULT_META_CORRUPT' });
    await expect(
      deriveKek('test-password', { name: 'scrypt', N: 2 ** 15, r: 8, p: 5, salt: validSalt }),
    ).rejects.toMatchObject({ code: 'VAULT_META_CORRUPT' });
    expect(Date.now() - start).toBeLessThan(200);
  });

  it('密碼長度檢查（8–1024 code points）', () => {
    expect(() => assertValidPassword('1234567')).toThrowError(
      expect.objectContaining({ code: 'WEAK_PASSWORD' }),
    );
    expect(assertValidPassword('12345678')).toBe('12345678');
    expect(() => assertValidPassword('a'.repeat(1025))).toThrowError(
      expect.objectContaining({ code: 'WEAK_PASSWORD' }),
    );
  });

  it('A1 最後防線：createKeySlot 拒絕包裹全零 DEK', async () => {
    await expect(
      createKeySlot({
        vaultId: randomUUID(),
        type: 'password',
        secret: 'valid-password-123',
        dek: Buffer.alloc(32, 0),
        kdfParams: { N: 2 ** 15, r: 8, p: 1 },
      }),
    ).rejects.toMatchObject({ code: 'INTERNAL' });
  });
});

describe('recovery-key 格式、容錯與區分錯誤', () => {
  it('支援小寫、空白與 O/I/L 容錯', () => {
    const { entropy, formatted } = generateRecoveryKey();
    const mutated = formatted
      .toLowerCase()
      .replaceAll('-', '  ')
      .replaceAll('0', 'o')
      .replaceAll('1', 'l');
    expect(parseRecoveryKey(mutated).equals(entropy)).toBe(true);

    const withI = formatted.replaceAll('1', 'I').replaceAll('-', '\n');
    expect(parseRecoveryKey(withI).equals(entropy)).toBe(true);
  });

  it('改動任一字元回傳 RECOVERY_KEY_MALFORMED', () => {
    const { formatted } = generateRecoveryKey();
    const alphabet = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
    for (let i = 0; i < formatted.length; i++) {
      if (formatted[i] === '-') continue;
      const current = formatted[i]!;
      const replacement = alphabet[(alphabet.indexOf(current) + 1) % alphabet.length]!;
      const broken = formatted.slice(0, i) + replacement + formatted.slice(i + 1);
      expect(() => parseRecoveryKey(broken)).toThrowError(
        expect.objectContaining({ code: 'RECOVERY_KEY_MALFORMED' }),
      );
    }
  });

  it('另一把合法金鑰解開槽時回傳 RECOVERY_KEY_MISMATCH', async () => {
    const vaultId = randomUUID();
    const dek = randomBytes(32);
    const key1 = generateRecoveryKey();
    const key2 = generateRecoveryKey();

    const slot = await createKeySlot({
      vaultId,
      type: 'recovery',
      secret: key1.entropy,
      dek,
      kdfParams: { N: 2 ** 15, r: 8, p: 1 },
    });

    await expect(
      unwrapDek({ vaultId, slot, secret: key2.entropy }),
    ).rejects.toMatchObject({ code: 'RECOVERY_KEY_MISMATCH' });
  });
});
