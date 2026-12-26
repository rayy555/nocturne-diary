import { mkdir, readdir, readFile, stat, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import {
  ENCRYPTED_FILE_EXT,
  VAULT_ASSETS_DIR,
  VAULT_ENTRIES_DIR,
} from '@shared/constants';
import type { AssetId, EntryId } from '@shared/entry';
import { AppFailure } from '../app-error';
import { atomicWrite } from './atomic-write';

const ENC_UUID_FILENAME_REGEX =
  /^([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\.enc$/;
const DEFAULT_RETRY_INTERVAL_MS = 10_000;

function isEnoent(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    (err as { code?: unknown }).code === 'ENOENT'
  );
}

export interface VaultFilesOptions {
  retryIntervalMs?: number;
  writeFile?: (targetPath: string, data: Buffer) => Promise<void>;
  /** 等待寫入的日記有增減時呼叫，參數為目前仍在等待的 id。 */
  onPendingChange?: (pendingEntryIds: EntryId[]) => void;
}

/**
 * 管理 Vault 內 `entries/*.enc` 與 `assets/*.enc` 的檔案讀寫、同檔序列化、
 * 以及磁碟暫時無法寫入時的密文重試佇列（CRYPTO_STORAGE §5.1–§5.2）。
 */
export class VaultFiles {
  private readonly entriesDir: string;
  private readonly assetsDir: string;
  private readonly writeFileImpl: (targetPath: string, data: Buffer) => Promise<void>;
  private readonly retryIntervalMs: number;
  private readonly onPendingChange?: (pendingEntryIds: EntryId[]) => void;
  private readonly fileChains = new Map<string, Promise<void>>();
  /** key = 絕對路徑，value = 最新密文。上鎖後仍保留，無須 DEK 即可重試。 */
  private readonly pendingWrites = new Map<string, Buffer>();
  private readonly pendingEntryIds = new Set<EntryId>();
  private retryTimer: ReturnType<typeof setInterval> | null = null;
  private flushing = false;

  constructor(
    readonly vaultDir: string,
    options?: VaultFilesOptions,
  ) {
    this.entriesDir = join(vaultDir, VAULT_ENTRIES_DIR);
    this.assetsDir = join(vaultDir, VAULT_ASSETS_DIR);
    this.writeFileImpl = options?.writeFile ?? ((p, d) => atomicWrite(p, d));
    this.retryIntervalMs = options?.retryIntervalMs ?? DEFAULT_RETRY_INTERVAL_MS;
    this.onPendingChange = options?.onPendingChange;
  }

  async ensureDirectories(): Promise<void> {
    try {
      await mkdir(this.entriesDir, { recursive: true });
      await mkdir(this.assetsDir, { recursive: true });
    } catch {
      throw new AppFailure('IO_ERROR', 'Failed to create vault directories');
    }
  }

  entryPath(id: EntryId): string {
    return join(this.entriesDir, `${id}${ENCRYPTED_FILE_EXT}`);
  }

  assetPath(id: AssetId): string {
    return join(this.assetsDir, `${id}${ENCRYPTED_FILE_EXT}`);
  }

  private serialize<T>(key: string, task: () => Promise<T>): Promise<T> {
    const prev = this.fileChains.get(key) ?? Promise.resolve();
    const run = prev.then(task, task);
    const cleanup = run.then(
      () => undefined,
      () => undefined,
    );
    this.fileChains.set(key, cleanup);
    void cleanup.finally(() => {
      if (this.fileChains.get(key) === cleanup) {
        this.fileChains.delete(key);
      }
    });
    return run;
  }

  private async listEncryptedIds(dirPath: string): Promise<string[]> {
    let entries;
    try {
      entries = await readdir(dirPath, { withFileTypes: true });
    } catch (err) {
      if (isEnoent(err)) return [];
      throw new AppFailure('IO_ERROR', 'Failed to list vault directory');
    }
    const ids: string[] = [];
    for (const dirent of entries) {
      if (!dirent.isFile()) continue;
      const match = ENC_UUID_FILENAME_REGEX.exec(dirent.name);
      if (match?.[1] !== undefined) {
        ids.push(match[1]);
      }
    }
    return ids;
  }

  async listEntryIds(): Promise<EntryId[]> {
    const diskIds = await this.listEncryptedIds(this.entriesDir);
    if (this.pendingEntryIds.size === 0) return diskIds;
    const merged = new Set<EntryId>(diskIds);
    for (const id of this.pendingEntryIds) {
      merged.add(id);
    }
    return Array.from(merged);
  }

  async listAssetIds(): Promise<AssetId[]> {
    return this.listEncryptedIds(this.assetsDir);
  }

  async readEntry(id: EntryId): Promise<Buffer> {
    const filePath = this.entryPath(id);
    const pending = this.pendingWrites.get(filePath);
    if (pending !== undefined) {
      return Buffer.from(pending);
    }
    try {
      return await readFile(filePath);
    } catch (err) {
      if (isEnoent(err)) {
        throw new AppFailure('NOT_FOUND', 'Entry file not found');
      }
      throw new AppFailure('IO_ERROR', 'Failed to read entry file');
    }
  }

  async writeEntry(id: EntryId, ciphertext: Buffer): Promise<'disk' | 'pending'> {
    const filePath = this.entryPath(id);
    const copy = Buffer.from(ciphertext);
    return this.serialize(filePath, async () => {
      try {
        await this.writeFileImpl(filePath, copy);
        this.pendingWrites.delete(filePath);
        this.setEntryPending(id, false);
        this.maybeStopRetryTimer();
        return 'disk' as const;
      } catch {
        this.pendingWrites.set(filePath, copy);
        this.setEntryPending(id, true);
        this.ensureRetryTimer();
        return 'pending' as const;
      }
    });
  }

  async readAsset(id: AssetId): Promise<Buffer> {
    const filePath = this.assetPath(id);
    try {
      return await readFile(filePath);
    } catch (err) {
      if (isEnoent(err)) {
        throw new AppFailure('NOT_FOUND', 'Asset file not found');
      }
      throw new AppFailure('IO_ERROR', 'Failed to read asset file');
    }
  }

  async writeAsset(id: AssetId, ciphertext: Buffer): Promise<void> {
    const filePath = this.assetPath(id);
    const copy = Buffer.from(ciphertext);
    return this.serialize(filePath, async () => {
      await this.writeFileImpl(filePath, copy);
    });
  }

  async deleteAsset(id: AssetId): Promise<void> {
    const filePath = this.assetPath(id);
    return this.serialize(filePath, async () => {
      try {
        await unlink(filePath);
      } catch (err) {
        if (!isEnoent(err)) {
          throw new AppFailure('IO_ERROR', 'Failed to delete asset file');
        }
      }
    });
  }

  async statAssetMtimeMs(id: AssetId): Promise<number | null> {
    const filePath = this.assetPath(id);
    try {
      const info = await stat(filePath);
      return info.mtimeMs;
    } catch (err) {
      if (isEnoent(err)) return null;
      throw new AppFailure('IO_ERROR', 'Failed to stat asset file');
    }
  }

  getPendingEntryIds(): EntryId[] {
    return Array.from(this.pendingEntryIds);
  }

  hasPendingWrites(): boolean {
    return this.pendingWrites.size > 0;
  }

  pendingWriteCount(): number {
    return this.pendingWrites.size;
  }

  async flushPendingWrites(): Promise<boolean> {
    if (this.flushing) return this.pendingWrites.size === 0;
    this.flushing = true;
    try {
      const snapshot = Array.from(this.pendingWrites.entries());
      for (const [filePath, buffered] of snapshot) {
        await this.serialize(filePath, async () => {
          const latest = this.pendingWrites.get(filePath);
          if (latest === undefined || latest !== buffered) return;
          try {
            await this.writeFileImpl(filePath, latest);
            if (this.pendingWrites.get(filePath) === latest) {
              this.pendingWrites.delete(filePath);
              const name = filePath.slice(this.entriesDir.length + 1);
              const match = ENC_UUID_FILENAME_REGEX.exec(name);
              if (match?.[1] !== undefined) {
                this.setEntryPending(match[1], false);
              }
            }
          } catch {
            // 保留在佇列中，下次重試
          }
        });
      }
      this.maybeStopRetryTimer();
      return this.pendingWrites.size === 0;
    } finally {
      this.flushing = false;
    }
  }

  private setEntryPending(id: EntryId, pending: boolean): void {
    if (this.pendingEntryIds.has(id) === pending) return;
    if (pending) this.pendingEntryIds.add(id);
    else this.pendingEntryIds.delete(id);
    try {
      this.onPendingChange?.(this.getPendingEntryIds());
    } catch {
      // 通知失敗（例如視窗正在關閉）不得影響寫入結果
    }
  }

  stopRetryTimer(): void {
    if (this.retryTimer !== null) {
      clearInterval(this.retryTimer);
      this.retryTimer = null;
    }
  }

  private ensureRetryTimer(): void {
    if (this.retryTimer !== null) return;
    this.retryTimer = setInterval(() => {
      void this.flushPendingWrites();
    }, this.retryIntervalMs);
    this.retryTimer.unref?.();
  }

  private maybeStopRetryTimer(): void {
    if (this.pendingWrites.size === 0) {
      this.stopRetryTimer();
    }
  }
}
