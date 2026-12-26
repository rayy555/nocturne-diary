import { randomUUID } from 'node:crypto';
import { LOCK_FLUSH_TIMEOUT_MS, SCRYPT_DEFAULT } from '@shared/constants';
import type {
  AssetId,
  CreateEntryInput,
  EntryDocument,
  EntryId,
  EntryList,
  ImportedImage,
  ImportImageInput,
  SaveEntryInput,
  SaveEntryResult,
} from '@shared/entry';
import type {
  ChangePasswordInput,
  FlushRequest,
  LockReason,
  ResetPasswordInput,
  SessionState,
} from '@shared/session';
import type { VaultMeta } from '@shared/vault';
import { AppFailure } from '../app-error';
import { assertValidPassword, createKeySlot, unwrapDek } from '../crypto/keys';
import { parseRecoveryKey } from '../crypto/recovery-key';
import type { SettingsStore } from '../settings/settings-store';
import { AssetRepository } from '../vault/asset-repository';
import { EntryRepository } from '../vault/entry-repository';
import { readMeta, repairPrimaryMeta, writeMeta } from '../vault/meta-store';
import { VaultFiles } from '../vault/vault-files';

type InternalSessionStatus =
  | 'no-vault'
  | 'vault-missing'
  | 'locked'
  | 'unlocking'
  | 'unlocked'
  | 'locking';

export interface SessionManagerOptions {
  settingsStore: SettingsStore;
  requestFlush: (request: FlushRequest) => void;
  reloadRenderer: () => void;
  now?: () => Date;
  flushTimeoutMs?: number;
  kdfParams?: { N: number; r: number; p: number };
  onUnlocked?: () => void;
  onLocked?: () => void;
}

/**
 * 唯一持有 DEK 的類別。管理 Vault 狀態機與上鎖順序（CRYPTO_STORAGE §6.1）。
 * 過渡狀態 `unlocking` 與 `locking` 不對 renderer 公開。
 */
export class SessionManager {
  private readonly settingsStore: SettingsStore;
  private readonly requestFlush: (request: FlushRequest) => void;
  private readonly reloadRenderer: () => void;
  private readonly now: () => Date;
  private readonly flushTimeoutMs: number;
  private readonly kdfParams: { N: number; r: number; p: number };
  private readonly onUnlocked?: () => void;
  private readonly onLocked?: () => void;

  private status: InternalSessionStatus = 'no-vault';
  private vaultPath: string | null = null;
  private lockReason: LockReason = 'startup';

  private dek: Buffer | null = null;
  private vaultFiles: VaultFiles | null = null;
  private entryRepo: EntryRepository | null = null;
  private assetRepo: AssetRepository | null = null;

  /** 所有狀態轉換（openExisting、enterUnlockedAfterCommit、unlock、resetPassword、changePassword）共用互斥鎖。 */
  private transitionInProgress = false;
  private acceptingContentOps = false;
  private inFlightOps = 0;
  private drainResolvers: Array<() => void> = [];

  private pendingFlushId: string | null = null;
  private pendingFlushResolve: (() => void) | null = null;
  private activeLockPromise: Promise<void> | null = null;

  constructor(options: SessionManagerOptions) {
    this.settingsStore = options.settingsStore;
    this.requestFlush = options.requestFlush;
    this.reloadRenderer = options.reloadRenderer;
    this.now = options.now ?? (() => new Date());
    this.flushTimeoutMs = options.flushTimeoutMs ?? LOCK_FLUSH_TIMEOUT_MS;
    this.kdfParams = options.kdfParams ?? SCRYPT_DEFAULT;
    this.onUnlocked = options.onUnlocked;
    this.onLocked = options.onLocked;
  }

  async initialize(): Promise<SessionState> {
    const savedPath = this.settingsStore.getVaultPath();
    if (savedPath === null) {
      this.status = 'no-vault';
      this.vaultPath = null;
      return this.getState();
    }

    this.vaultPath = savedPath;
    await this.probeVaultAvailability(savedPath);
    return this.getState();
  }

  /**
   * 供 `session:get-state` 呼叫：當狀態為 `vault-missing` 時重新檢查磁碟，
   * 讓外接硬碟重新接上後可透過重試回到 `locked`（B5）。
   */
  async refreshState(): Promise<SessionState> {
    if (this.status === 'vault-missing' && this.vaultPath !== null && !this.transitionInProgress) {
      await this.probeVaultAvailability(this.vaultPath);
    }
    return this.getState();
  }

  getState(): SessionState {
    switch (this.status) {
      case 'no-vault':
        return { status: 'no-vault' };
      case 'vault-missing':
        return { status: 'vault-missing', vaultPath: this.vaultPath! };
      case 'locked':
      case 'unlocking':
        return { status: 'locked', vaultPath: this.vaultPath!, reason: this.lockReason };
      case 'unlocked':
      case 'locking':
        return { status: 'unlocked', vaultPath: this.vaultPath! };
    }
  }

  isUnlocked(): boolean {
    return this.status === 'unlocked' || this.status === 'locking';
  }

  canSetupOrOpenVault(): boolean {
    return (
      !this.transitionInProgress &&
      (this.status === 'no-vault' || this.status === 'vault-missing' || this.status === 'locked')
    );
  }

  /** 切換或建立新 Vault 前，確保舊 Vault 沒有未落檔的密文佇列（A7）。 */
  async assertCanSwitchVault(targetVaultPath?: string): Promise<void> {
    if (this.vaultFiles === null || !this.vaultFiles.hasPendingWrites()) return;
    if (targetVaultPath !== undefined && this.vaultFiles.vaultDir === targetVaultPath) return;

    const flushed = await this.vaultFiles.flushPendingWrites();
    if (!flushed) {
      throw new AppFailure('BUSY', 'Current vault has pending writes waiting for disk');
    }
  }

  async openExisting(vaultPath: string): Promise<SessionState> {
    if (this.transitionInProgress || this.status === 'unlocking' || this.status === 'locking') {
      throw new AppFailure('BUSY', 'Session transition in progress');
    }
    if (this.status === 'unlocked') {
      throw new AppFailure('BUSY', 'Lock current vault before opening another');
    }

    this.transitionInProgress = true;
    try {
      await this.assertCanSwitchVault(vaultPath);
      await readMeta(vaultPath);
      await this.settingsStore.setVaultPath(vaultPath);
      this.vaultPath = vaultPath;
      this.status = 'locked';
      this.lockReason = 'startup';
      return this.getState();
    } finally {
      this.transitionInProgress = false;
    }
  }

  async enterUnlockedAfterCommit(vaultPath: string, dek: Buffer): Promise<SessionState> {
    if (
      this.transitionInProgress ||
      this.status === 'unlocking' ||
      this.status === 'locking' ||
      this.status === 'unlocked'
    ) {
      dek.fill(0);
      throw new AppFailure('BUSY', 'Session is not ready to enter unlocked state');
    }

    this.transitionInProgress = true;
    const prevStatus = this.status;
    const prevVaultPath = this.vaultPath;
    try {
      await this.assertCanSwitchVault(vaultPath);
      await this.settingsStore.setVaultPath(vaultPath);
      this.vaultPath = vaultPath;
      await this.activateVault(vaultPath, dek);
      this.status = 'unlocked';
      this.acceptingContentOps = true;
      this.onUnlocked?.();
      return this.getState();
    } catch (err) {
      dek.fill(0);
      this.clearSecretMemory();
      this.status = prevStatus;
      this.vaultPath = prevVaultPath;
      throw err;
    } finally {
      this.transitionInProgress = false;
    }
  }

  async unlock(password: string): Promise<SessionState> {
    if (this.transitionInProgress || this.status === 'unlocking' || this.status === 'locking') {
      throw new AppFailure('BUSY', 'Session transition in progress');
    }
    if (this.status !== 'locked' || this.vaultPath === null) {
      throw new AppFailure('INVALID_INPUT', 'Vault is not in locked state');
    }

    this.transitionInProgress = true;
    this.status = 'unlocking';
    let unwrappedDek: Buffer | null = null;
    try {
      const { meta, usedBackup } = await readMeta(this.vaultPath);
      unwrappedDek = await unwrapDek({
        vaultId: meta.vaultId,
        slot: meta.keySlots.password,
        secret: password,
      });

      if (usedBackup) {
        // 修復主檔為盡力而為，失敗不應阻擋解鎖（B2）
        try {
          await repairPrimaryMeta(this.vaultPath, meta);
        } catch {
          // ignore
        }
      }

      await this.activateVault(this.vaultPath, unwrappedDek);
      unwrappedDek = null; // 所有權已移交給 this.dek
      this.status = 'unlocked';
      this.acceptingContentOps = true;
      this.onUnlocked?.();
      return this.getState();
    } catch (err) {
      unwrappedDek?.fill(0);
      this.clearSecretMemory();
      this.status = 'locked';
      throw err;
    } finally {
      this.transitionInProgress = false;
    }
  }

  async lock(reason: 'manual' | 'idle'): Promise<void> {
    if (this.activeLockPromise !== null) {
      return this.activeLockPromise;
    }
    if (this.status !== 'unlocked') {
      return;
    }

    this.activeLockPromise = this.performLock(reason);
    try {
      await this.activeLockPromise;
    } finally {
      this.activeLockPromise = null;
    }
  }

  private async performLock(reason: 'manual' | 'idle'): Promise<void> {
    // 步驟 1：進入 locking，允許草稿 flush 寫入
    this.status = 'locking';
    this.acceptingContentOps = true;

    // 步驟 2：等待 renderer 回報 flush 完成，上限 3 秒
    await this.waitForFlush('lock');

    // 步驟 3：拒絕新內容操作，等待所有進行中操作（含改密碼）完成
    this.acceptingContentOps = false;
    await this.waitForInFlightDrain();

    // 步驟 4：清零 DEK 並捨棄所有解密索引參照（保留 VaultFiles 的密文佇列）
    this.clearSecretMemory();
    this.status = 'locked';
    this.lockReason = reason;
    this.onLocked?.();

    // 步驟 5：重新載入 renderer 以清除記憶體與圖片快取
    this.reloadRenderer();
  }

  async flushForQuit(): Promise<void> {
    if (this.status === 'locking' && this.activeLockPromise !== null) {
      await this.activeLockPromise;
      return;
    }
    if (this.status !== 'unlocked') return;

    await this.waitForFlush('quit');
    this.acceptingContentOps = false;
    await this.waitForInFlightDrain();
    // 恢復接受操作：若使用者在待寫佇列提示中選擇「繼續等待」，仍可正常編輯儲存（A6）
    if (this.status === 'unlocked' && this.dek !== null) {
      this.acceptingContentOps = true;
    }
  }

  flushComplete(requestId: string): void {
    if (this.pendingFlushId !== null && this.pendingFlushId === requestId) {
      const resolve = this.pendingFlushResolve;
      this.pendingFlushId = null;
      this.pendingFlushResolve = null;
      resolve?.();
    }
  }

  async changePassword(input: ChangePasswordInput): Promise<void> {
    if (this.transitionInProgress || this.status === 'unlocking' || this.status === 'locking') {
      throw new AppFailure('BUSY', 'Session transition in progress');
    }
    if (this.status !== 'unlocked' || !this.acceptingContentOps || this.dek === null || this.vaultPath === null) {
      throw new AppFailure('LOCKED', 'Vault is locked');
    }

    const vaultPath = this.vaultPath;
    // 納入 in-flight 計數並全程使用獨立 DEK 副本，確保改密碼途中上鎖會等它完成且絕不包裹全零金鑰（A1）
    this.transitionInProgress = true;
    this.inFlightOps += 1;
    const dekCopy = Buffer.from(this.dek);
    try {
      const normalizedNew = assertValidPassword(input.newPassword);
      const { meta } = await readMeta(vaultPath);

      // 即使已解鎖仍須驗證目前密碼（CRYPTO_STORAGE §3.5）
      const verifiedDek = await unwrapDek({
        vaultId: meta.vaultId,
        slot: meta.keySlots.password,
        secret: input.currentPassword,
      });
      try {
        if (!verifiedDek.equals(dekCopy)) {
          throw new AppFailure('WRONG_PASSWORD', 'Current password verification failed');
        }
      } finally {
        verifiedDek.fill(0);
      }

      const newPasswordSlot = await createKeySlot({
        vaultId: meta.vaultId,
        type: 'password',
        secret: normalizedNew,
        dek: dekCopy,
        kdfParams: this.kdfParams,
        now: this.now(),
      });

      const nextMeta: VaultMeta = {
        ...meta,
        keySlots: {
          ...meta.keySlots,
          password: newPasswordSlot,
        },
      };

      await writeMeta(vaultPath, nextMeta, async (readBack) => {
        const check = await unwrapDek({
          vaultId: readBack.vaultId,
          slot: readBack.keySlots.password,
          secret: normalizedNew,
        });
        try {
          if (!check.equals(dekCopy)) {
            throw new AppFailure('IO_ERROR', 'New password verification failed');
          }
        } finally {
          check.fill(0);
        }
      });
    } finally {
      dekCopy.fill(0);
      this.transitionInProgress = false;
      this.decrementInFlight();
    }
  }

  async resetPassword(input: ResetPasswordInput): Promise<SessionState> {
    if (this.transitionInProgress || this.status === 'unlocking' || this.status === 'locking') {
      throw new AppFailure('BUSY', 'Session transition in progress');
    }
    if (this.status !== 'locked' || this.vaultPath === null) {
      throw new AppFailure('INVALID_INPUT', 'Vault must be locked to reset password');
    }

    const recoveryEntropy = parseRecoveryKey(input.recoveryKey);
    let unwrappedDek: Buffer | null = null;
    this.transitionInProgress = true;
    this.status = 'unlocking';
    try {
      // 放進 try/finally 內，確保新密碼不合格時 recoveryEntropy 也會清零（C1）
      const normalizedNew = assertValidPassword(input.newPassword);
      const { meta } = await readMeta(this.vaultPath);
      unwrappedDek = await unwrapDek({
        vaultId: meta.vaultId,
        slot: meta.keySlots.recovery,
        secret: recoveryEntropy,
      });

      const newPasswordSlot = await createKeySlot({
        vaultId: meta.vaultId,
        type: 'password',
        secret: normalizedNew,
        dek: unwrappedDek,
        kdfParams: this.kdfParams,
        now: this.now(),
      });

      const nextMeta: VaultMeta = {
        ...meta,
        keySlots: {
          ...meta.keySlots,
          password: newPasswordSlot,
        },
      };

      const targetDek = unwrappedDek;
      await writeMeta(this.vaultPath, nextMeta, async (readBack) => {
        const check = await unwrapDek({
          vaultId: readBack.vaultId,
          slot: readBack.keySlots.password,
          secret: normalizedNew,
        });
        try {
          if (!check.equals(targetDek)) {
            throw new AppFailure('IO_ERROR', 'Reset password verification failed');
          }
        } finally {
          check.fill(0);
        }
      });

      await this.activateVault(this.vaultPath, unwrappedDek);
      unwrappedDek = null;
      this.status = 'unlocked';
      this.acceptingContentOps = true;
      this.onUnlocked?.();
      return this.getState();
    } catch (err) {
      unwrappedDek?.fill(0);
      this.clearSecretMemory();
      this.status = 'locked';
      throw err;
    } finally {
      recoveryEntropy.fill(0);
      this.transitionInProgress = false;
    }
  }

  async listEntries(): Promise<EntryList> {
    return this.withContentOp(async () => this.entryRepo!.list());
  }

  async getEntry(id: EntryId): Promise<EntryDocument> {
    return this.withContentOp(() => this.entryRepo!.get(id));
  }

  async createEntry(input: CreateEntryInput): Promise<SaveEntryResult> {
    return this.withContentOp(() => this.entryRepo!.create(input));
  }

  async saveEntry(input: SaveEntryInput): Promise<SaveEntryResult> {
    return this.withContentOp(() => this.entryRepo!.save(input));
  }

  async deleteEntry(id: EntryId): Promise<void> {
    return this.withContentOp(() => this.entryRepo!.delete(id));
  }

  async importImage(input: ImportImageInput): Promise<ImportedImage> {
    return this.withContentOp(() => this.assetRepo!.importImage(input));
  }

  async readAsset(id: AssetId): Promise<{ webp: Buffer }> {
    return this.withContentOp(async () => {
      const { webp } = await this.assetRepo!.read(id);
      return { webp };
    });
  }

  hasPendingWrites(): boolean {
    return this.vaultFiles?.hasPendingWrites() ?? false;
  }

  async flushPendingWrites(): Promise<boolean> {
    if (!this.vaultFiles) return true;
    return this.vaultFiles.flushPendingWrites();
  }

  dispose(): void {
    this.acceptingContentOps = false;
    this.clearSecretMemory();
    this.vaultFiles?.stopRetryTimer();
  }

  private async probeVaultAvailability(vaultPath: string): Promise<void> {
    const statusBefore = this.status;
    let nextStatus: 'locked' | 'vault-missing' = 'locked';
    try {
      await readMeta(vaultPath);
    } catch (err) {
      // meta 損毀或版本過高仍停留在 locked，讓使用者於解鎖時看到確切錯誤或另選日記庫
      if (err instanceof AppFailure && err.code === 'VAULT_NOT_FOUND') {
        nextStatus = 'vault-missing';
      }
    }

    // 網路磁碟可能很久才回應；期間若已開啟其他 Vault，不得以過期結果覆蓋狀態，否則會無法上鎖。
    if (this.transitionInProgress || this.status !== statusBefore || this.vaultPath !== vaultPath) return;
    this.status = nextStatus;
    if (nextStatus === 'locked') this.lockReason = 'startup';
  }

  private async activateVault(vaultPath: string, dek: Buffer): Promise<void> {
    if (this.vaultFiles === null || this.vaultFiles.vaultDir !== vaultPath) {
      this.vaultFiles?.stopRetryTimer();
      this.vaultFiles = new VaultFiles(vaultPath);
    }

    try {
      await this.vaultFiles.ensureDirectories();

      this.dek = dek;
      this.assetRepo = new AssetRepository({
        vaultFiles: this.vaultFiles,
        dek,
        now: this.now,
      });
      this.entryRepo = new EntryRepository({
        vaultFiles: this.vaultFiles,
        dek,
        deviceId: this.settingsStore.getDeviceId(),
        now: this.now,
        assetRepository: this.assetRepo,
      });

      const { unreadableCount } = await this.entryRepo.load();
      // 孤兒清理為盡力而為，失敗不應阻擋解鎖（B2）
      try {
        await this.assetRepo.removeUnreferenced(
          this.entryRepo.getAllReferencedAssetIds(),
          unreadableCount,
        );
      } catch {
        // ignore
      }
    } catch (err) {
      this.clearSecretMemory();
      throw err;
    }
  }

  private clearSecretMemory(): void {
    this.entryRepo?.dispose();
    this.entryRepo = null;
    this.assetRepo?.dispose();
    this.assetRepo = null;
    if (this.dek !== null) {
      this.dek.fill(0);
      this.dek = null;
    }
  }

  private decrementInFlight(): void {
    this.inFlightOps -= 1;
    if (this.inFlightOps === 0 && this.drainResolvers.length > 0) {
      const resolvers = this.drainResolvers;
      this.drainResolvers = [];
      for (const resolve of resolvers) {
        resolve();
      }
    }
  }

  private async withContentOp<T>(fn: () => Promise<T>): Promise<T> {
    if (!this.acceptingContentOps || this.entryRepo === null || this.assetRepo === null) {
      throw new AppFailure('LOCKED', 'Vault is locked');
    }
    this.inFlightOps += 1;
    try {
      return await fn();
    } finally {
      this.decrementInFlight();
    }
  }

  private waitForInFlightDrain(): Promise<void> {
    if (this.inFlightOps === 0) return Promise.resolve();
    return new Promise<void>((resolve) => {
      this.drainResolvers.push(resolve);
    });
  }

  private waitForFlush(reason: 'lock' | 'quit'): Promise<void> {
    const requestId = randomUUID();
    return new Promise<void>((resolve) => {
      let settled = false;
      const done = (): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (this.pendingFlushId === requestId) {
          this.pendingFlushId = null;
          this.pendingFlushResolve = null;
        }
        resolve();
      };

      this.pendingFlushId = requestId;
      this.pendingFlushResolve = done;

      const timer = setTimeout(done, this.flushTimeoutMs);
      timer.unref?.();

      try {
        this.requestFlush({ requestId, reason });
      } catch {
        done();
      }
    });
  }
}
