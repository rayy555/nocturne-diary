import { randomUUID } from 'node:crypto';
import { mkdir, open, readdir, rename, rm, stat, type FileHandle } from 'node:fs/promises';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { MEDIA_IMAGE_MAX_BYTES, MEDIA_VIDEO_MAX_BYTES } from '@shared/constants';
import type { AppearanceMedia, MediaSlot } from '@shared/session';
import { AppFailure } from './app-error';

export const MEDIA_FILE_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.(png|jpg|webp|mp4|webm)$/;
/** 複製到一半就中斷時留下的檔案。 */
const TEMP_FILE_REGEX = /^[0-9a-f-]{36}\.(?:png|jpg|webp|mp4|webm)\.tmp$/;

export const MEDIA_PICK_EXTENSIONS: Record<MediaSlot, readonly string[]> = {
  wallpaper: ['jpg', 'jpeg', 'png', 'webp', 'mp4', 'webm'],
  portrait: ['png', 'webp'],
};

const ACCEPTED: Record<MediaSlot, ReadonlySet<string>> = {
  wallpaper: new Set(['jpg', 'png', 'webp', 'mp4', 'webm']),
  portrait: new Set(['png', 'webp']),
};

const SIGNATURE_BYTES = 12;

/** 以檔頭決定格式，不採用原本的副檔名。 */
export function detectMediaExtension(head: Uint8Array): string | null {
  const text = Buffer.from(head).toString('latin1');
  if (text.startsWith('\x89PNG\r\n\x1a\n')) return 'png';
  if (text.startsWith('\xff\xd8\xff')) return 'jpg';
  if (text.startsWith('RIFF') && text.slice(8, 12) === 'WEBP') return 'webp';
  if (text.slice(4, 8) === 'ftyp') return 'mp4';
  if (text.startsWith('\x1a\x45\xdf\xa3')) return 'webm';
  return null;
}

function kindOf(extension: string): AppearanceMedia['kind'] {
  return extension === 'mp4' || extension === 'webm' ? 'video' : 'image';
}

export interface AppearanceSettings {
  getMedia(slot: MediaSlot): AppearanceMedia | null;
  setMedia(slot: MediaSlot, media: AppearanceMedia | null): Promise<void>;
}

export interface AppearanceStoreOptions {
  directory: string;
  settings: AppearanceSettings;
  /** 開啟系統選檔對話框；取消時為 null。 */
  showDialog(slot: MediaSlot): Promise<string | null>;
  /** 見 SessionManager.watchCurrentUnlock。 */
  watchUnlock(): () => boolean;
}

/**
 * 自訂背景與立繪。使用者選的檔案複製到 `userData/appearance/` 並改用隨機檔名，
 * 之後不再讀取原本的位置；renderer 不會看到任何路徑。
 */
export class AppearanceStore {
  private busy = false;

  constructor(private readonly options: AppearanceStoreOptions) {}

  /** 啟動時呼叫：檔案不見了就當作沒有設定，並清掉沒有被引用的檔案。失敗不影響啟動。 */
  async initialize(): Promise<void> {
    const { directory, settings } = this.options;
    try {
      const names = new Set(await readdir(directory).catch(() => [] as string[]));
      const used = new Set<string>();
      for (const slot of ['wallpaper', 'portrait'] as const) {
        const media = settings.getMedia(slot);
        if (media === null) continue;
        if (names.has(media.fileName)) used.add(media.fileName);
        else await settings.setMedia(slot, null);
      }
      for (const name of names) {
        // 只處理自己產生的檔名，其他檔案一律不動
        if (used.has(name) || !(MEDIA_FILE_REGEX.test(name) || TEMP_FILE_REGEX.test(name))) continue;
        await this.discard(name);
      }
    } catch {
      // 外觀檔案有問題不能擋住日記
    }
  }

  /** 檔名必須是目前使用中的項目，才會回傳實際路徑。 */
  resolve(fileName: string): string | null {
    const { directory, settings } = this.options;
    const inUse = [settings.getMedia('wallpaper'), settings.getMedia('portrait')].some(
      (media) => media?.fileName === fileName,
    );
    return inUse && MEDIA_FILE_REGEX.test(fileName) ? join(directory, fileName) : null;
  }

  /** 回傳 false 代表使用者取消。 */
  choose(slot: MediaSlot): Promise<boolean> {
    return this.exclusive(async (stillUnlocked) => {
      const source = await this.options.showDialog(slot);
      if (source === null) return false;
      // 對話框開著時可能已閒置上鎖
      this.assertUnlocked(stillUnlocked);
      const media = await this.copyIn(slot, source);
      try {
        this.assertUnlocked(stillUnlocked);
        await this.replace(slot, media);
      } catch (error) {
        if (this.options.settings.getMedia(slot)?.fileName !== media.fileName) {
          await this.discard(media.fileName);
        }
        throw error;
      }
      return true;
    });
  }

  remove(slot: MediaSlot): Promise<void> {
    return this.exclusive(() => this.replace(slot, null));
  }

  private async replace(slot: MediaSlot, media: AppearanceMedia | null): Promise<void> {
    const previous = this.options.settings.getMedia(slot);
    // 先記錄新的再刪舊的；中途失敗最多留下一個沒有引用的檔案，下次啟動時清掉
    await this.options.settings.setMedia(slot, media);
    if (previous !== null) await this.discard(previous.fileName);
  }

  private async copyIn(slot: MediaSlot, source: string): Promise<AppearanceMedia> {
    const { directory } = this.options;
    let input: FileHandle | null = null;
    try {
      let extension: string | null;
      let size: number;
      try {
        input = await open(source, 'r');
        const info = await input.stat();
        if (!info.isFile()) throw new AppFailure('MEDIA_UNSUPPORTED', 'Not a regular file');
        size = info.size;
        const head = new Uint8Array(SIGNATURE_BYTES);
        const { bytesRead } = await input.read(head, 0, SIGNATURE_BYTES, 0);
        extension = detectMediaExtension(head.subarray(0, bytesRead));
      } catch (error) {
        if (error instanceof AppFailure) throw error;
        throw new AppFailure('MEDIA_UNREADABLE', 'Cannot read the selected file');
      }
      if (extension === null || !ACCEPTED[slot].has(extension)) {
        throw new AppFailure('MEDIA_UNSUPPORTED', 'Unsupported media format');
      }
      const kind = kindOf(extension);
      const limit = kind === 'video' ? MEDIA_VIDEO_MAX_BYTES : MEDIA_IMAGE_MAX_BYTES;
      if (size > limit) throw new AppFailure('MEDIA_TOO_LARGE', 'Media exceeds size limit');

      const fileName = `${randomUUID()}.${extension}`;
      const target = join(directory, fileName);
      const temp = `${target}.tmp`;
      try {
        await mkdir(directory, { recursive: true });
        const output = await open(temp, 'wx');
        // 從檔頭重新讀起；end 避免來源在複製途中變大而超過上限
        await pipeline(
          input.createReadStream({ start: 0, end: size - 1, autoClose: false }),
          output.createWriteStream({ flush: true }),
        );
        if ((await stat(temp)).size !== size) throw new Error('Incomplete copy');
        await rename(temp, target);
      } catch {
        await rm(temp, { force: true }).catch(() => undefined);
        throw new AppFailure('IO_ERROR', 'Cannot store the selected media');
      }
      return { fileName, kind };
    } finally {
      await input?.close().catch(() => undefined);
    }
  }

  private async discard(name: string): Promise<void> {
    await rm(join(this.options.directory, name), { force: true, maxRetries: 3 }).catch(
      () => undefined,
    );
  }

  private assertUnlocked(stillUnlocked: () => boolean): void {
    if (!stillUnlocked()) throw new AppFailure('LOCKED', 'Vault is locked');
  }

  private async exclusive<T>(run: (stillUnlocked: () => boolean) => Promise<T>): Promise<T> {
    const stillUnlocked = this.options.watchUnlock();
    this.assertUnlocked(stillUnlocked);
    if (this.busy) throw new AppFailure('BUSY', 'Another appearance change is in progress');
    this.busy = true;
    try {
      return await run(stillUnlocked);
    } finally {
      this.busy = false;
    }
  }
}
