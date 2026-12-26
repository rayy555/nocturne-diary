import { describe, expect, it } from 'vitest';
import type { KeySlot } from '@shared/vault';
import vectors from '../fixtures/crypto-vectors.json';
import { openEnvelope, sealEnvelope } from '../../src/main/crypto/envelope';
import {
  buildKeySlotAad,
  createKeySlot,
  deriveKek,
  normalizePassword,
  unwrapDek,
} from '../../src/main/crypto/keys';
import { generateRecoveryKey, parseRecoveryKey } from '../../src/main/crypto/recovery-key';

describe('crypto-vectors.json 固定測試向量', () => {
  const dek = Buffer.from(vectors.dekHex, 'hex');

  it('密碼 NFKC 正規化符合向量', () => {
    expect(normalizePassword(vectors.password.input)).toBe(vectors.password.normalizedNfkc);
  });

  it('密碼槽：KEK、AAD、包裹與解開 DEK 雙向一致', async () => {
    const slot = vectors.password.slot as KeySlot;
    const aad = buildKeySlotAad(vectors.vaultId, 'password', slot.kdf);
    expect(aad.toString('utf8')).toBe(vectors.password.aad);

    const kek = await deriveKek(vectors.password.input, slot.kdf);
    expect(kek.toString('hex')).toBe(vectors.password.kekHex);
    kek.fill(0);

    const created = await createKeySlot({
      vaultId: vectors.vaultId,
      type: 'password',
      secret: vectors.password.input,
      dek,
      kdfParams: { N: slot.kdf.N, r: slot.kdf.r, p: slot.kdf.p },
      salt: Buffer.from(slot.kdf.salt, 'base64'),
      iv: Buffer.from(slot.wrappedDek.iv, 'base64'),
      now: new Date(slot.updatedAt),
    });
    expect(created).toEqual(slot);

    const unwrapped = await unwrapDek({
      vaultId: vectors.vaultId,
      slot,
      secret: vectors.password.input,
    });
    expect(unwrapped.equals(dek)).toBe(true);
    unwrapped.fill(0);
  });

  it('恢復金鑰槽：格式、解析、KEK、AAD、包裹與解開 DEK 雙向一致', async () => {
    const entropy = Buffer.from(vectors.recovery.entropyHex, 'hex');
    const generated = generateRecoveryKey(entropy);
    expect(generated.formatted).toBe(vectors.recovery.formatted);

    const parsed = parseRecoveryKey(vectors.recovery.formatted);
    expect(parsed.equals(entropy)).toBe(true);

    const slot = vectors.recovery.slot as KeySlot;
    const aad = buildKeySlotAad(vectors.vaultId, 'recovery', slot.kdf);
    expect(aad.toString('utf8')).toBe(vectors.recovery.aad);

    const kek = await deriveKek(entropy, slot.kdf);
    expect(kek.toString('hex')).toBe(vectors.recovery.kekHex);
    kek.fill(0);

    const created = await createKeySlot({
      vaultId: vectors.vaultId,
      type: 'recovery',
      secret: entropy,
      dek,
      kdfParams: { N: slot.kdf.N, r: slot.kdf.r, p: slot.kdf.p },
      salt: Buffer.from(slot.kdf.salt, 'base64'),
      iv: Buffer.from(slot.wrappedDek.iv, 'base64'),
      now: new Date(slot.updatedAt),
    });
    expect(created).toEqual(slot);

    const unwrapped = await unwrapDek({
      vaultId: vectors.vaultId,
      slot,
      secret: entropy,
    });
    expect(unwrapped.equals(dek)).toBe(true);
    unwrapped.fill(0);
  });

  it('日記信封封裝與解封與向量完全一致', () => {
    const plaintext = Buffer.from(vectors.entry.payloadUtf8, 'utf8');
    const iv = Buffer.from(vectors.entry.ivHex, 'hex');
    const sealed = sealEnvelope({
      kind: 'entry',
      id: vectors.entry.id,
      dek,
      plaintext,
      iv,
    });
    expect(sealed.toString('hex')).toBe(vectors.entry.fileHex);

    const opened = openEnvelope({
      kind: 'entry',
      id: vectors.entry.id,
      dek,
      file: Buffer.from(vectors.entry.fileHex, 'hex'),
    });
    expect(opened.toString('utf8')).toBe(vectors.entry.payloadUtf8);
  });

  it('圖片信封封裝與解封與向量完全一致', () => {
    const metaBytes = Buffer.from(vectors.asset.metaUtf8, 'utf8');
    const lenPrefix = Buffer.allocUnsafe(4);
    lenPrefix.writeUInt32BE(metaBytes.length, 0);
    const bodyBytes = Buffer.from(vectors.asset.bytesHex, 'hex');
    const plaintext = Buffer.concat([lenPrefix, metaBytes, bodyBytes]);
    const iv = Buffer.from(vectors.asset.ivHex, 'hex');

    const sealed = sealEnvelope({
      kind: 'asset',
      id: vectors.asset.id,
      dek,
      plaintext,
      iv,
    });
    expect(sealed.toString('hex')).toBe(vectors.asset.fileHex);

    const opened = openEnvelope({
      kind: 'asset',
      id: vectors.asset.id,
      dek,
      file: Buffer.from(vectors.asset.fileHex, 'hex'),
    });
    expect(opened.equals(plaintext)).toBe(true);
  });
});
