import { randomBytes } from 'node:crypto';
import { open, rename, unlink } from 'node:fs/promises';
import { AppFailure } from '../app-error';

const RENAME_RETRY_DELAYS_MS = [50, 100, 200, 400, 800] as const;
const RETRYABLE_RENAME_CODES = new Set(['EPERM', 'EACCES', 'EBUSY']);

export interface AtomicWriteFileHandle {
  writeFile(data: Uint8Array): Promise<void>;
  sync(): Promise<void>;
  close(): Promise<void>;
}

export interface AtomicWriteFs {
  open(path: string, flags: string): Promise<AtomicWriteFileHandle>;
  rename(oldPath: string, newPath: string): Promise<void>;
  unlink(path: string): Promise<void>;
}

export interface AtomicWriteOptions {
  fs?: AtomicWriteFs;
  sleep?: (ms: number) => Promise<void>;
}

const defaultFs: AtomicWriteFs = {
  open: (path, flags) => open(path, flags),
  rename,
  unlink,
};

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

function getErrnoCode(err: unknown): string | undefined {
  if (typeof err === 'object' && err !== null && 'code' in err) {
    const code = (err as { code?: unknown }).code;
    return typeof code === 'string' ? code : undefined;
  }
  return undefined;
}

/**
 * 原子寫入：同目錄暫存檔 → fsync → rename 覆蓋。
 * Windows 上防毒或同步軟體可能短暫鎖檔，因此對 EPERM/EACCES/EBUSY 退避重試。
 */
export async function atomicWrite(
  targetPath: string,
  data: Buffer | Uint8Array,
  options?: AtomicWriteOptions,
): Promise<void> {
  const fsApi = options?.fs ?? defaultFs;
  const sleep = options?.sleep ?? defaultSleep;
  const tmpPath = `${targetPath}.${randomBytes(6).toString('hex')}.tmp`;

  let createdTmp = false;
  let handle: AtomicWriteFileHandle | null = null;

  try {
    handle = await fsApi.open(tmpPath, 'wx');
    createdTmp = true;
    await handle.writeFile(data);
    await handle.sync();
    await handle.close();
    handle = null;

    let attempt = 0;
    while (true) {
      try {
        await fsApi.rename(tmpPath, targetPath);
        createdTmp = false;
        return;
      } catch (err) {
        const code = getErrnoCode(err);
        const delay = RENAME_RETRY_DELAYS_MS[attempt];
        if (code !== undefined && RETRYABLE_RENAME_CODES.has(code) && delay !== undefined) {
          attempt += 1;
          await sleep(delay);
          continue;
        }
        throw err;
      }
    }
  } catch {
    if (handle !== null) {
      try {
        await handle.close();
      } catch {
        // ignore close failure on error path
      }
    }
    if (createdTmp) {
      try {
        await fsApi.unlink(tmpPath);
      } catch {
        // best-effort cleanup of temp file
      }
    }
    throw new AppFailure('IO_ERROR', 'Atomic write failed');
  }
}
