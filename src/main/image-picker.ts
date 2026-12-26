import { randomUUID } from 'node:crypto';
import { open, type FileHandle } from 'node:fs/promises';
import { basename } from 'node:path';
import { IMAGE_MAX_SOURCE_BYTES, IMAGE_PICK_MAX_FILES } from '@shared/constants';
import type { PickedImage } from '@shared/entry';
import { AppFailure } from './app-error';

export const IMAGE_PICK_EXTENSIONS = ['png', 'jpg', 'jpeg', 'jfif', 'webp', 'gif', 'bmp'] as const;

const SIGNATURE_BYTES = 12;

/** 以檔頭辨識圖片。對話框的副檔名篩選可以被繞過，不能當作依據。 */
export function hasImageSignature(head: Uint8Array): boolean {
  const text = Buffer.from(head).toString('latin1');
  return (
    text.startsWith('\x89PNG\r\n\x1a\n') ||
    text.startsWith('\xff\xd8\xff') ||
    text.startsWith('GIF87a') ||
    text.startsWith('GIF89a') ||
    text.startsWith('BM') ||
    (text.startsWith('RIFF') && text.slice(8, 12) === 'WEBP')
  );
}

async function readFully(handle: FileHandle, target: Uint8Array): Promise<void> {
  let offset = 0;
  while (offset < target.byteLength) {
    const { bytesRead } = await handle.read(target, offset, target.byteLength - offset, offset);
    if (bytesRead === 0) throw new AppFailure('IMAGE_UNREADABLE', 'File shrank while reading');
    offset += bytesRead;
  }
}

async function readImageFile(path: string): Promise<Uint8Array> {
  let handle: FileHandle | null = null;
  try {
    handle = await open(path, 'r');
    const info = await handle.stat();
    if (!info.isFile()) throw new AppFailure('IMAGE_UNSUPPORTED', 'Not a regular file');
    if (info.size > IMAGE_MAX_SOURCE_BYTES) {
      throw new AppFailure('IMAGE_TOO_LARGE', 'Source image exceeds size limit');
    }
    const head = new Uint8Array(Math.min(SIGNATURE_BYTES, info.size));
    await readFully(handle, head);
    if (!hasImageSignature(head)) {
      throw new AppFailure('IMAGE_UNSUPPORTED', 'File is not a supported image');
    }
    // 不可用 Buffer.allocUnsafe：跨行程複製時會連同共用記憶池一起送出
    const bytes = new Uint8Array(info.size);
    await readFully(handle, bytes);
    return bytes;
  } catch (err) {
    if (err instanceof AppFailure) throw err;
    throw new AppFailure('IMAGE_UNREADABLE', 'Cannot read the selected file');
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

export interface ImagePickerOptions {
  /** 開啟系統對話框並依選取順序回傳路徑；取消時為空陣列。 */
  showDialog(): Promise<string[]>;
  /** 見 SessionManager.watchCurrentUnlock：回傳的函式在上鎖後為 false，重新解鎖也不會恢復。 */
  watchUnlock(): () => boolean;
}

/**
 * 選圖對話框。路徑只留在這裡，renderer 只拿到一次性的代號，
 * 因此無法藉由 IPC 讀取使用者沒有在對話框中選取的檔案。
 */
export class ImagePicker {
  private readonly picked = new Map<string, string>();
  private dialogOpen = false;

  constructor(private readonly options: ImagePickerOptions) {}

  async pick(): Promise<PickedImage[]> {
    const stillUnlocked = this.requireUnlocked();
    if (this.dialogOpen) throw new AppFailure('BUSY', 'Image dialog is already open');

    let paths: string[];
    this.dialogOpen = true;
    try {
      paths = await this.options.showDialog();
    } finally {
      this.dialogOpen = false;
    }

    // 對話框開著時可能已閒置上鎖，那次的選取不得帶到下一次解鎖
    if (!stillUnlocked()) throw new AppFailure('LOCKED', 'Vault was locked while choosing images');
    if (paths.length > IMAGE_PICK_MAX_FILES) {
      throw new AppFailure('IMAGE_TOO_MANY', 'Too many images selected');
    }
    return paths.map((path) => {
      const pickId = randomUUID();
      this.picked.set(pickId, path);
      return { pickId, name: basename(path) };
    });
  }

  async read(pickId: string): Promise<Uint8Array> {
    const stillUnlocked = this.requireUnlocked();
    const path = this.picked.get(pickId);
    if (path === undefined) throw new AppFailure('NOT_FOUND', 'Unknown or used image handle');
    this.picked.delete(pickId);

    const bytes = await readImageFile(path);
    if (!stillUnlocked()) {
      bytes.fill(0);
      throw new AppFailure('LOCKED', 'Vault was locked while reading the image');
    }
    return bytes;
  }

  clear(): void {
    this.picked.clear();
  }

  private requireUnlocked(): () => boolean {
    const stillUnlocked = this.options.watchUnlock();
    if (!stillUnlocked()) throw new AppFailure('LOCKED', 'Vault is locked');
    return stillUnlocked;
  }
}
