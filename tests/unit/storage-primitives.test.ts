import { mkdtemp, open, readdir, readFile, rename, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { extractAssetIds, toExcerpt } from '@shared/markdown-text';
import { atomicWrite, type AtomicWriteFs } from '../../src/main/vault/atomic-write';
import { isValidLocalDate } from '../../src/main/vault/entry-repository';
import { inspectWebp } from '../../src/main/vault/webp-inspect';

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'nocturne-unit-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

function buildWebp(chunks: Array<{ fourCC: string; payload: Buffer }>): Buffer {
  const parts: Buffer[] = [Buffer.from('WEBP', 'ascii')];
  for (const chunk of chunks) {
    const header = Buffer.alloc(8);
    header.write(chunk.fourCC, 0, 4, 'ascii');
    header.writeUInt32LE(chunk.payload.length, 4);
    parts.push(header, chunk.payload);
    if (chunk.payload.length % 2 === 1) {
      parts.push(Buffer.from([0]));
    }
  }
  const body = Buffer.concat(parts);
  const riff = Buffer.alloc(8);
  riff.write('RIFF', 0, 4, 'ascii');
  riff.writeUInt32LE(body.length, 4);
  return Buffer.concat([riff, body]);
}

function makeVp8Payload(width: number, height: number): Buffer {
  const buf = Buffer.alloc(10);
  buf[0] = 0x00; // keyframe
  buf[3] = 0x9d;
  buf[4] = 0x01;
  buf[5] = 0x2a;
  buf.writeUInt16LE(width & 0x3fff, 6);
  buf.writeUInt16LE(height & 0x3fff, 8);
  return buf;
}

function makeVp8lPayload(width: number, height: number): Buffer {
  const buf = Buffer.alloc(5);
  buf[0] = 0x2f;
  const bits = ((width - 1) & 0x3fff) | (((height - 1) & 0x3fff) << 14);
  buf.writeUInt32LE(bits >>> 0, 1);
  return buf;
}

function makeVp8xPayload(width: number, height: number, flags = 0): Buffer {
  const buf = Buffer.alloc(10);
  buf[0] = flags;
  const w = width - 1;
  const h = height - 1;
  buf[4] = w & 0xff;
  buf[5] = (w >> 8) & 0xff;
  buf[6] = (w >> 16) & 0xff;
  buf[7] = h & 0xff;
  buf[8] = (h >> 8) & 0xff;
  buf[9] = (h >> 16) & 0xff;
  return buf;
}

describe('atomicWrite', () => {
  it('rename 前中斷時舊檔保持完好且不殘留 .tmp', async () => {
    const dir = await makeTempDir();
    const target = join(dir, 'data.enc');
    await writeFile(target, 'original-content', 'utf8');

    const fsMock: AtomicWriteFs = {
      open: (p, f) => open(p, f),
      rename: async () => {
        const e = new Error('disk full') as NodeJS.ErrnoException;
        e.code = 'ENOSPC';
        throw e;
      },
      unlink,
    };

    await expect(
      atomicWrite(target, Buffer.from('new-content'), { fs: fsMock, sleep: async () => {} }),
    ).rejects.toMatchObject({ code: 'IO_ERROR' });

    expect(await readFile(target, 'utf8')).toBe('original-content');
    const files = await readdir(dir);
    expect(files).toEqual(['data.enc']);
  });

  it('rename 遇 EPERM 兩次後第三次成功', async () => {
    const dir = await makeTempDir();
    const target = join(dir, 'retry.enc');
    let attempts = 0;
    const delays: number[] = [];

    const fsMock: AtomicWriteFs = {
      open: (p, f) => open(p, f),
      rename: async (oldPath, newPath) => {
        attempts += 1;
        if (attempts <= 2) {
          const e = new Error('locked by antivirus') as NodeJS.ErrnoException;
          e.code = 'EPERM';
          throw e;
        }
        await rename(oldPath, newPath);
      },
      unlink,
    };

    await atomicWrite(target, Buffer.from('ok-data'), {
      fs: fsMock,
      sleep: async (ms) => {
        delays.push(ms);
      },
    });

    expect(attempts).toBe(3);
    expect(delays).toEqual([50, 100]);
    expect(await readFile(target, 'utf8')).toBe('ok-data');
  });

  it('持續 EPERM 失敗時清理暫存檔並拋出 IO_ERROR', async () => {
    const dir = await makeTempDir();
    const target = join(dir, 'fail.enc');
    const delays: number[] = [];

    const fsMock: AtomicWriteFs = {
      open: (p, f) => open(p, f),
      rename: async () => {
        const e = new Error('still locked') as NodeJS.ErrnoException;
        e.code = 'EPERM';
        throw e;
      },
      unlink,
    };

    await expect(
      atomicWrite(target, Buffer.from('never'), {
        fs: fsMock,
        sleep: async (ms) => {
          delays.push(ms);
        },
      }),
    ).rejects.toMatchObject({ code: 'IO_ERROR' });

    expect(delays).toEqual([50, 100, 200, 400, 800]);
    expect(await readdir(dir)).toEqual([]);
  });
});

describe('webp-inspect', () => {
  it('支援 VP8、VP8L 與 VP8X+VP8L 尺寸解析', () => {
    const vp8 = buildWebp([{ fourCC: 'VP8 ', payload: makeVp8Payload(640, 480) }]);
    expect(inspectWebp(vp8)).toEqual({ width: 640, height: 480, hasExif: false, hasXmp: false });

    const vp8l = buildWebp([{ fourCC: 'VP8L', payload: makeVp8lPayload(1280, 720) }]);
    expect(inspectWebp(vp8l)).toEqual({ width: 1280, height: 720, hasExif: false, hasXmp: false });

    const vp8x = buildWebp([
      { fourCC: 'VP8X', payload: makeVp8xPayload(2048, 1024) },
      { fourCC: 'VP8L', payload: makeVp8lPayload(2048, 1024) },
    ]);
    expect(inspectWebp(vp8x)).toEqual({ width: 2048, height: 1024, hasExif: false, hasXmp: false });
  });

  it('偵測 EXIF 與 XMP chunk', () => {
    const withExif = buildWebp([
      { fourCC: 'VP8X', payload: makeVp8xPayload(800, 600, 0x08) },
      { fourCC: 'VP8L', payload: makeVp8lPayload(800, 600) },
      { fourCC: 'EXIF', payload: Buffer.from('ExifData') },
    ]);
    expect(inspectWebp(withExif).hasExif).toBe(true);

    const withXmp = buildWebp([
      { fourCC: 'VP8 ', payload: makeVp8Payload(800, 600) },
      { fourCC: 'XMP ', payload: Buffer.from('<xmp/>') },
    ]);
    expect(inspectWebp(withXmp).hasXmp).toBe(true);
  });

  it('B7：拒絕非 WebP、截短、RIFF 結尾多餘資料、無影像資料 VP8X、尺寸不符與動畫 WebP', () => {
    expect(() => inspectWebp(Buffer.from('not a webp'))).toThrowError(
      expect.objectContaining({ code: 'IMAGE_INVALID' }),
    );
    const vp8 = buildWebp([{ fourCC: 'VP8 ', payload: makeVp8Payload(100, 100) }]);
    expect(() => inspectWebp(vp8.subarray(0, vp8.length - 3))).toThrowError(
      expect.objectContaining({ code: 'IMAGE_INVALID' }),
    );
    // RIFF 結尾多餘資料
    expect(() => inspectWebp(Buffer.concat([vp8, Buffer.from('EXIFSECRET')]))).toThrowError(
      expect.objectContaining({ code: 'IMAGE_INVALID' }),
    );
    // 只有 VP8X 沒有影像位元流
    const bareVp8x = buildWebp([{ fourCC: 'VP8X', payload: makeVp8xPayload(100, 100) }]);
    expect(() => inspectWebp(bareVp8x)).toThrowError(
      expect.objectContaining({ code: 'IMAGE_INVALID' }),
    );
    // VP8X 畫布尺寸與 VP8L 不符
    const mismatch = buildWebp([
      { fourCC: 'VP8X', payload: makeVp8xPayload(200, 200) },
      { fourCC: 'VP8L', payload: makeVp8lPayload(100, 100) },
    ]);
    expect(() => inspectWebp(mismatch)).toThrowError(
      expect.objectContaining({ code: 'IMAGE_INVALID' }),
    );
    // 動畫 WebP（ANIM / ANMF / VP8X animation flag）
    const animChunk = buildWebp([
      { fourCC: 'VP8X', payload: makeVp8xPayload(100, 100, 0x02) },
      { fourCC: 'ANIM', payload: Buffer.alloc(6) },
    ]);
    expect(() => inspectWebp(animChunk)).toThrowError(
      expect.objectContaining({ code: 'IMAGE_INVALID' }),
    );
  });
});

describe('localDate 真實日曆驗證（C3）', () => {
  it('拒絕不存在的日期並接受合法日期（含閏年）', () => {
    expect(isValidLocalDate('2026-12-26')).toBe(true);
    expect(isValidLocalDate('2024-02-29')).toBe(true);
    expect(isValidLocalDate('2026-02-29')).toBe(false);
    expect(isValidLocalDate('2026-99-99')).toBe(false);
    expect(isValidLocalDate('2026-04-31')).toBe(false);
  });
});

describe('markdown-text', () => {
  it('toExcerpt 去除 Markdown 記號並限制 80 字', () => {
    const md = '# 冬夜\n\n> **很安靜**的[夜晚](https://example.com)，![圖](nocturne-asset://image/11111111-1111-4111-8111-111111111111)\n- [x] 完成';
    expect(toExcerpt(md)).toBe('冬夜 很安靜的夜晚， 完成');

    const long = '月'.repeat(120);
    expect(Array.from(toExcerpt(long)).length).toBe(80);
  });

  it('extractAssetIds 只擷取合法且不重複的圖片 UUID', () => {
    const id1 = '11111111-1111-4111-8111-111111111111';
    const id2 = '22222222-2222-4222-9222-222222222222';
    const md = `![a](nocturne-asset://image/${id1}) and ![](nocturne-asset://image/${id1}) and ![](nocturne-asset://image/${id2}) and ![](https://example.com/x.png)`;
    expect(extractAssetIds(md)).toEqual([id1, id2]);
  });
});
