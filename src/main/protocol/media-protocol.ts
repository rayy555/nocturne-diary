import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { Readable } from 'node:stream';
import type { Session } from 'electron';
import { MEDIA_HOST, MEDIA_SCHEME } from '@shared/constants';

const CONTENT_TYPES: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  webp: 'image/webp',
  mp4: 'video/mp4',
  webm: 'video/webm',
};

const URL_REGEX = new RegExp(`^${MEDIA_SCHEME}://${MEDIA_HOST}/([0-9a-f-]{36}\\.([a-z0-9]{3,4}))$`);

export interface MediaProtocolDeps {
  isUnlocked(): boolean;
  /** 只有目前使用中的檔名會得到路徑，其餘為 null。 */
  resolve(fileName: string): string | null;
}

export type ByteRange = { start: number; end: number };

/** 只支援單一區段。`null` 代表沒有（或應忽略的）Range，`'invalid'` 對應 416。 */
export function parseRange(header: string | null, size: number): ByteRange | null | 'invalid' {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header?.trim() ?? '');
  if (match === null) return null;
  const [, first = '', last = ''] = match;
  if (first === '' && last === '') return null;
  if (first === '') {
    const length = Math.min(Number(last), size);
    return length === 0 ? 'invalid' : { start: size - length, end: size - 1 };
  }
  const start = Number(first);
  const end = last === '' ? size - 1 : Math.min(Number(last), size - 1);
  if (last !== '' && Number(last) < start) return null;
  return start >= size ? 'invalid' : { start, end };
}

/**
 * 處理 `nocturne-media://appearance/<uuid>.<ext>`，影片以 Range 分段讀取。
 * 鎖定時回傳 403；網址必須逐字符合，因此沒有路徑穿越的空間。
 */
export function createMediaProtocolHandler(
  deps: MediaProtocolDeps,
): (request: Request) => Promise<Response> {
  return async (request) => {
    if (!deps.isUnlocked()) return new Response(null, { status: 403 });
    const match = URL_REGEX.exec(request.url);
    const contentType = CONTENT_TYPES[match?.[2] ?? ''];
    const path = match ? deps.resolve(match[1]!) : null;
    if (path === null || contentType === undefined) return new Response(null, { status: 404 });

    let size: number;
    try {
      size = (await stat(path)).size;
    } catch {
      return new Response(null, { status: 404 });
    }
    // 檔案被外力截斷成空檔時沒有任何區段可讀；當作不存在，由畫面退回原本的外觀
    if (size === 0) return new Response(null, { status: 404 });

    const headers: Record<string, string> = {
      'Content-Type': contentType,
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    };
    const range = parseRange(request.headers.get('range'), size);
    if (range === 'invalid') {
      return new Response(null, {
        status: 416,
        headers: { ...headers, 'Content-Range': `bytes */${size}` },
      });
    }
    const { start, end } = range ?? { start: 0, end: size - 1 };
    const stream = createReadStream(path, { start, end });
    return new Response(Readable.toWeb(stream) as ReadableStream, {
      status: range ? 206 : 200,
      headers: {
        ...headers,
        'Content-Length': String(end - start + 1),
        ...(range ? { 'Content-Range': `bytes ${start}-${end}/${size}` } : {}),
      },
    });
  };
}

export function registerMediaProtocol(targetSession: Session, deps: MediaProtocolDeps): void {
  targetSession.protocol.handle(MEDIA_SCHEME, createMediaProtocolHandler(deps));
}
