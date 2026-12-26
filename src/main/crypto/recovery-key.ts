import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { RECOVERY_KEY_ENTROPY_BYTES, RECOVERY_KEY_GROUPS } from '@shared/constants';
import { AppFailure } from '../app-error';

const CROCKFORD_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const DECODE_MAP = new Map<string, number>();
for (let i = 0; i < CROCKFORD_ALPHABET.length; i++) {
  DECODE_MAP.set(CROCKFORD_ALPHABET[i]!, i);
}

const TOTAL_CHARS = RECOVERY_KEY_GROUPS * 4; // 36 chars = 180 bits (160 entropy + 20 checksum)

function computeChecksum20(entropy: Buffer): number {
  const hash = createHash('sha256').update(entropy).digest();
  // 前 20 bit（MSB 優先）
  return ((hash[0]! << 12) | (hash[1]! << 4) | (hash[2]! >> 4)) & 0xfffff;
}

function encodeBitsToCrockford(entropy: Buffer, checksum20: number): string {
  // 160 bit entropy + 20 bit checksum = 180 bit = 36 個 5-bit 符號
  const chars: string[] = [];
  let bitBuffer = 0;
  let bitCount = 0;

  for (let i = 0; i < entropy.length; i++) {
    bitBuffer = (bitBuffer << 8) | entropy[i]!;
    bitCount += 8;
    while (bitCount >= 5) {
      bitCount -= 5;
      chars.push(CROCKFORD_ALPHABET[(bitBuffer >> bitCount) & 0x1f]!);
    }
  }

  // bitCount 此時為 0（160 是 5 的倍數）
  for (let shift = 15; shift >= 0; shift -= 5) {
    chars.push(CROCKFORD_ALPHABET[(checksum20 >> shift) & 0x1f]!);
  }

  const groups: string[] = [];
  for (let i = 0; i < TOTAL_CHARS; i += 4) {
    groups.push(chars.slice(i, i + 4).join(''));
  }
  return groups.join('-');
}

export interface GeneratedRecoveryKey {
  entropy: Buffer;
  formatted: string;
}

export function generateRecoveryKey(entropy?: Buffer): GeneratedRecoveryKey {
  const bytes = entropy ? Buffer.from(entropy) : randomBytes(RECOVERY_KEY_ENTROPY_BYTES);
  if (bytes.length !== RECOVERY_KEY_ENTROPY_BYTES) {
    throw new AppFailure('INTERNAL', 'Invalid recovery key entropy length');
  }
  const checksum = computeChecksum20(bytes);
  return {
    entropy: bytes,
    formatted: encodeBitsToCrockford(bytes, checksum),
  };
}

export function normalizeRecoveryGroupInput(text: string): string {
  return text
    .replace(/[\s-]+/g, '')
    .toUpperCase()
    .replaceAll('O', '0')
    .replaceAll('I', '1')
    .replaceAll('L', '1');
}

export function parseRecoveryKey(text: string): Buffer {
  const normalized = normalizeRecoveryGroupInput(text);
  if (normalized.length !== TOTAL_CHARS) {
    throw new AppFailure('RECOVERY_KEY_MALFORMED', 'Recovery key length is invalid');
  }

  const values: number[] = new Array<number>(TOTAL_CHARS);
  for (let i = 0; i < TOTAL_CHARS; i++) {
    const val = DECODE_MAP.get(normalized[i]!);
    if (val === undefined) {
      throw new AppFailure('RECOVERY_KEY_MALFORMED', 'Recovery key contains invalid character');
    }
    values[i] = val;
  }

  const entropy = Buffer.allocUnsafe(RECOVERY_KEY_ENTROPY_BYTES);
  let bitBuffer = 0;
  let bitCount = 0;
  let byteIndex = 0;

  for (let i = 0; i < 32; i++) {
    bitBuffer = (bitBuffer << 5) | values[i]!;
    bitCount += 5;
    while (bitCount >= 8) {
      bitCount -= 8;
      entropy[byteIndex++] = (bitBuffer >> bitCount) & 0xff;
    }
  }

  const providedChecksum =
    (values[32]! << 15) | (values[33]! << 10) | (values[34]! << 5) | values[35]!;
  const expectedChecksum = computeChecksum20(entropy);

  const providedBuf = Buffer.allocUnsafe(4);
  const expectedBuf = Buffer.allocUnsafe(4);
  providedBuf.writeUInt32BE(providedChecksum, 0);
  expectedBuf.writeUInt32BE(expectedChecksum, 0);

  if (!timingSafeEqual(providedBuf, expectedBuf)) {
    entropy.fill(0);
    throw new AppFailure('RECOVERY_KEY_MALFORMED', 'Recovery key checksum mismatch');
  }

  return entropy;
}
