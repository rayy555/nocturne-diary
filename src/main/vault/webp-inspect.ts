import { AppFailure } from '../app-error';

export interface WebpInfo {
  width: number;
  height: number;
  hasExif: boolean;
  hasXmp: boolean;
}

function readFourCC(buf: Buffer, offset: number): string {
  return buf.toString('ascii', offset, offset + 4);
}

/**
 * 解析 WebP（RIFF 容器）chunk，驗證結構完整性並回傳尺寸與是否含 EXIF / XMP。
 * 支援 VP8（有損）、VP8L（無損）與 VP8X（擴展）；拒絕尾端多餘位元組、無影像資料與動畫 WebP。
 */
export function inspectWebp(bytes: Uint8Array): WebpInfo {
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
  if (buf.length < 12) {
    throw new AppFailure('IMAGE_INVALID', 'WebP buffer too short');
  }
  if (readFourCC(buf, 0) !== 'RIFF' || readFourCC(buf, 8) !== 'WEBP') {
    throw new AppFailure('IMAGE_INVALID', 'Not a valid RIFF/WEBP file');
  }

  const riffSize = buf.readUInt32LE(4);
  const declaredEnd = riffSize + 8;
  // RIFF 結尾後不得有未宣告的多餘位元組（避免夾帶中繼資料）
  if (riffSize < 4 || declaredEnd !== buf.length) {
    throw new AppFailure('IMAGE_INVALID', 'Invalid RIFF container size');
  }

  let offset = 12;
  let vp8xWidth: number | null = null;
  let vp8xHeight: number | null = null;
  let imageWidth: number | null = null;
  let imageHeight: number | null = null;
  let hasExif = false;
  let hasXmp = false;

  while (offset < declaredEnd) {
    if (offset + 8 > declaredEnd) {
      throw new AppFailure('IMAGE_INVALID', 'Truncated RIFF chunk header');
    }
    const fourCC = readFourCC(buf, offset);
    const chunkSize = buf.readUInt32LE(offset + 4);
    const payloadStart = offset + 8;
    const payloadEnd = payloadStart + chunkSize;
    const paddedEnd = payloadEnd + (chunkSize & 1);
    if (payloadEnd > declaredEnd || paddedEnd > declaredEnd) {
      throw new AppFailure('IMAGE_INVALID', 'Truncated RIFF chunk payload');
    }

    if (fourCC === 'ANIM' || fourCC === 'ANMF') {
      throw new AppFailure('IMAGE_INVALID', 'Animated WebP is not supported');
    } else if (fourCC === 'EXIF') {
      hasExif = true;
    } else if (fourCC === 'XMP ') {
      hasXmp = true;
    } else if (fourCC === 'VP8X') {
      if (chunkSize !== 10 || vp8xWidth !== null) {
        throw new AppFailure('IMAGE_INVALID', 'Invalid VP8X chunk');
      }
      const flags = buf[payloadStart]!;
      // VP8X flags: bit 1 = Animation, bit 2 = XMP, bit 3 = EXIF
      if ((flags & 0x02) !== 0) {
        throw new AppFailure('IMAGE_INVALID', 'Animated WebP is not supported');
      }
      if ((flags & 0x08) !== 0) hasExif = true;
      if ((flags & 0x04) !== 0) hasXmp = true;
      vp8xWidth =
        1 + (buf[payloadStart + 4]! | (buf[payloadStart + 5]! << 8) | (buf[payloadStart + 6]! << 16));
      vp8xHeight =
        1 + (buf[payloadStart + 7]! | (buf[payloadStart + 8]! << 8) | (buf[payloadStart + 9]! << 16));
    } else if (fourCC === 'VP8 ') {
      if (chunkSize < 10 || imageWidth !== null) {
        throw new AppFailure('IMAGE_INVALID', 'Invalid VP8 chunk');
      }
      // bit 0 == 0 表示 keyframe
      if ((buf[payloadStart]! & 0x01) !== 0) {
        throw new AppFailure('IMAGE_INVALID', 'VP8 frame is not a keyframe');
      }
      if (
        buf[payloadStart + 3] !== 0x9d ||
        buf[payloadStart + 4] !== 0x01 ||
        buf[payloadStart + 5] !== 0x2a
      ) {
        throw new AppFailure('IMAGE_INVALID', 'Invalid VP8 start code');
      }
      imageWidth = buf.readUInt16LE(payloadStart + 6) & 0x3fff;
      imageHeight = buf.readUInt16LE(payloadStart + 8) & 0x3fff;
    } else if (fourCC === 'VP8L') {
      if (chunkSize < 5 || buf[payloadStart] !== 0x2f || imageWidth !== null) {
        throw new AppFailure('IMAGE_INVALID', 'Invalid VP8L chunk');
      }
      const bits = buf.readUInt32LE(payloadStart + 1);
      imageWidth = (bits & 0x3fff) + 1;
      imageHeight = ((bits >> 14) & 0x3fff) + 1;
    }

    offset = paddedEnd;
  }

  if (imageWidth === null || imageHeight === null || imageWidth <= 0 || imageHeight <= 0) {
    throw new AppFailure('IMAGE_INVALID', 'WebP missing image bitstream');
  }

  if (vp8xWidth !== null && vp8xHeight !== null) {
    if (vp8xWidth !== imageWidth || vp8xHeight !== imageHeight) {
      throw new AppFailure('IMAGE_INVALID', 'VP8X canvas dimensions do not match image bitstream');
    }
  }

  return { width: imageWidth, height: imageHeight, hasExif, hasXmp };
}
