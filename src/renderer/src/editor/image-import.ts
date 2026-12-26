import {
  IMAGE_MAX_EDGE_PX,
  IMAGE_MAX_OUTPUT_BYTES,
  IMAGE_MAX_SOURCE_BYTES,
  IMAGE_WEBP_QUALITY,
} from '@shared/constants';
import type { ImportImageInput } from '@shared/entry';
import { getErrorMessage } from '../lib/error-messages';

export class ImageImportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ImageImportError';
  }
}

export function computeScaledDimensions(
  width: number,
  height: number,
  maxEdge = IMAGE_MAX_EDGE_PX,
): { width: number; height: number } {
  const longest = Math.max(width, height);
  if (longest <= maxEdge) {
    return { width, height };
  }
  const scale = maxEdge / longest;
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

/**
 * 依 CRYPTO_STORAGE §7 在 sandbox renderer 內解碼並重新編碼為 WebP：
 * - createImageBitmap 預設套用 EXIF 方向
 * - 長邊超過 2048px 等比縮小，不放大
 * - 透過 OffscreenCanvas 重新編碼像素，自動剝除 EXIF / GPS / XMP
 */
export async function encodeImageToWebp(blob: Blob): Promise<ImportImageInput> {
  if (blob.size === 0) {
    throw new ImageImportError('圖片檔案是空的');
  }
  if (blob.size > IMAGE_MAX_SOURCE_BYTES) {
    throw new ImageImportError('圖片檔案過大，請選擇 50 MB 以下的圖片');
  }

  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(blob);
  } catch {
    throw new ImageImportError(getErrorMessage('IMAGE_UNSUPPORTED'));
  }

  try {
    const { width, height } = computeScaledDimensions(bitmap.width, bitmap.height);
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new ImageImportError('無法處理圖片');
    }
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bitmap, 0, 0, width, height);

    const webpBlob = await canvas.convertToBlob({
      type: 'image/webp',
      quality: IMAGE_WEBP_QUALITY,
    });

    if (webpBlob.size === 0) {
      throw new ImageImportError('圖片編碼失敗');
    }
    if (webpBlob.size > IMAGE_MAX_OUTPUT_BYTES) {
      throw new ImageImportError('圖片檔案過大，無法匯入');
    }

    const webp = new Uint8Array(await webpBlob.arrayBuffer());
    return { webp, width, height };
  } finally {
    bitmap.close();
  }
}
