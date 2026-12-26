import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import {
  ENVELOPE_HEADER_BYTES,
  ENVELOPE_MAGIC,
  ENVELOPE_VERSION,
  GCM_IV_BYTES,
  GCM_TAG_BYTES,
  KEY_BYTES,
} from '@shared/constants';
import { AppFailure } from '../app-error';

export type EnvelopeKind = 'entry' | 'asset';

const KIND_TO_BYTE: Record<EnvelopeKind, number> = {
  entry: 0x01,
  asset: 0x02,
};

const MAGIC_BUFFER = Buffer.from(ENVELOPE_MAGIC, 'ascii');
const UUID_V4_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function uuidToBytes(id: string): Buffer {
  if (!UUID_V4_REGEX.test(id)) {
    throw new AppFailure('INVALID_INPUT', 'Invalid UUID v4');
  }
  return Buffer.from(id.replaceAll('-', ''), 'hex');
}

export interface SealEnvelopeInput {
  kind: EnvelopeKind;
  id: string;
  dek: Buffer;
  plaintext: Buffer | Uint8Array;
  /** 僅供固定測試向量注入；產品程式碼不得傳入。 */
  iv?: Buffer;
}

export function sealEnvelope(input: SealEnvelopeInput): Buffer {
  if (input.dek.length !== KEY_BYTES) {
    throw new AppFailure('INTERNAL', 'Invalid DEK length');
  }
  const iv = input.iv ?? randomBytes(GCM_IV_BYTES);
  if (iv.length !== GCM_IV_BYTES) {
    throw new AppFailure('INTERNAL', 'Invalid IV length');
  }

  const header = Buffer.allocUnsafe(ENVELOPE_HEADER_BYTES);
  MAGIC_BUFFER.copy(header, 0);
  header[4] = ENVELOPE_VERSION;
  header[5] = KIND_TO_BYTE[input.kind];
  header.writeUInt16BE(0, 6);
  uuidToBytes(input.id).copy(header, 8);
  iv.copy(header, 24);

  const cipher = createCipheriv('aes-256-gcm', input.dek, iv, {
    authTagLength: GCM_TAG_BYTES,
  });
  cipher.setAAD(header);
  const ciphertext = Buffer.concat([cipher.update(input.plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([header, ciphertext, tag]);
}

export interface OpenEnvelopeInput {
  kind: EnvelopeKind;
  id: string;
  dek: Buffer;
  file: Buffer | Uint8Array;
}

export function openEnvelope(input: OpenEnvelopeInput): Buffer {
  if (input.dek.length !== KEY_BYTES) {
    throw new AppFailure('INTERNAL', 'Invalid DEK length');
  }
  const expectedUuid = uuidToBytes(input.id);
  const buf = Buffer.isBuffer(input.file) ? input.file : Buffer.from(input.file);

  if (buf.length < ENVELOPE_HEADER_BYTES + GCM_TAG_BYTES) {
    throw new AppFailure('DECRYPT_FAILED', 'Envelope too short');
  }

  if (!buf.subarray(0, 4).equals(MAGIC_BUFFER)) {
    throw new AppFailure('DECRYPT_FAILED', 'Invalid envelope magic');
  }

  const version = buf[4]!;
  if (version > ENVELOPE_VERSION) {
    throw new AppFailure('UNSUPPORTED_VERSION', 'Unsupported envelope version');
  }
  if (version !== ENVELOPE_VERSION) {
    throw new AppFailure('DECRYPT_FAILED', 'Invalid envelope version');
  }

  const flags = buf.readUInt16BE(6);
  if (flags !== 0) {
    throw new AppFailure('UNSUPPORTED_VERSION', 'Unsupported envelope flags');
  }

  const kindByte = buf[5]!;
  if (kindByte !== KIND_TO_BYTE[input.kind]) {
    throw new AppFailure('DECRYPT_FAILED', 'Envelope kind mismatch');
  }

  if (!buf.subarray(8, 24).equals(expectedUuid)) {
    throw new AppFailure('DECRYPT_FAILED', 'Envelope UUID mismatch');
  }

  const header = buf.subarray(0, ENVELOPE_HEADER_BYTES);
  const iv = buf.subarray(24, ENVELOPE_HEADER_BYTES);
  const ciphertext = buf.subarray(ENVELOPE_HEADER_BYTES, buf.length - GCM_TAG_BYTES);
  const tag = buf.subarray(buf.length - GCM_TAG_BYTES);

  const decipher = createDecipheriv('aes-256-gcm', input.dek, iv, {
    authTagLength: GCM_TAG_BYTES,
  });
  decipher.setAAD(header);
  decipher.setAuthTag(tag);

  try {
    const part1 = decipher.update(ciphertext);
    const part2 = decipher.final();
    return Buffer.concat([part1, part2]);
  } catch {
    throw new AppFailure('DECRYPT_FAILED', 'Envelope authentication failed');
  }
}
