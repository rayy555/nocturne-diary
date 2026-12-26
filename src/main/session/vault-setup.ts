import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import { access, mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  KEY_BYTES,
  RECOVERY_KEY_GROUPS,
  SCRYPT_DEFAULT,
  VAULT_FORMAT,
  VAULT_FORMAT_VERSION,
  VAULT_META_BACKUP_FILE,
  VAULT_META_FILE,
} from '@shared/constants';
import type {
  CommitVaultInput,
  PreparedVault,
  PrepareVaultInput,
  VaultMeta,
  VaultSelection,
} from '@shared/vault';
import { AppFailure } from '../app-error';
import { assertValidPassword, createKeySlot, unwrapDek } from '../crypto/keys';
import { generateRecoveryKey, normalizeRecoveryGroupInput } from '../crypto/recovery-key';
import { writeMeta } from '../vault/meta-store';
import { VaultFiles } from '../vault/vault-files';

const DEFAULT_TTL_MS = 10 * 60_000;
const DEFAULT_CLIPBOARD_CLEAR_MS = 60_000;
const DEFAULT_CLIPBOARD_CLEAR_TIMEOUT_MS = 500;

export interface ClipboardAdapter {
  readText(): string | Promise<string>;
  writeText(text: string): void | Promise<void>;
  clear(): void | Promise<void>;
}

interface StoredSelection {
  selection: VaultSelection;
  expiresAt: number;
}

interface PendingSetup {
  setupId: string;
  vaultPath: string;
  meta: VaultMeta;
  dek: Buffer;
  recoveryEntropy: Buffer;
  recoveryFormatted: string;
  confirmGroup: number;
  confirmGroupNormalized: string;
  passwordBuf: Buffer;
  expiresAt: number;
}

export interface VaultSetupOptions {
  clipboard?: ClipboardAdapter;
  now?: () => number;
  ttlMs?: number;
  clipboardClearMs?: number;
  kdfParams?: { N: number; r: number; p: number };
}

export interface CommittedVault {
  vaultPath: string;
  meta: VaultMeta;
  dek: Buffer;
}

function zeroSetupSecrets(setup: PendingSetup): void {
  setup.dek.fill(0);
  setup.recoveryEntropy.fill(0);
  setup.passwordBuf.fill(0);
}

async function fileExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

async function checkExistingMetaConflict(vaultPath: string, expectedVaultId: string): Promise<void> {
  for (const fileName of [VAULT_META_FILE, VAULT_META_BACKUP_FILE]) {
    const filePath = join(vaultPath, fileName);
    if (!(await fileExists(filePath))) continue;
    try {
      const parsed = JSON.parse(await readFile(filePath, 'utf8')) as { vaultId?: unknown };
      if (parsed.vaultId === expectedVaultId) {
        continue;
      }
    } catch {
      // 無法解析既有 meta 時也視為已有檔案，不得覆寫
    }
    throw new AppFailure('VAULT_ALREADY_EXISTS', 'Target directory already contains a vault');
  }
}

/**
 * 管理 Vault 建立流程（selectionId 映射、prepare 暫存狀態、剪貼簿 60 秒清除、commit 落檔）。
 * commit 之前不在磁碟建立任何檔案或目錄（CRYPTO_STORAGE §3.5）。
 */
export class VaultSetupService {
  private readonly clipboard?: ClipboardAdapter;
  private readonly now: () => number;
  private readonly ttlMs: number;
  private readonly clipboardClearMs: number;
  private readonly kdfParams: { N: number; r: number; p: number };
  private readonly selections = new Map<string, StoredSelection>();
  private pending: PendingSetup | null = null;
  private pendingExpireTimer: ReturnType<typeof setTimeout> | null = null;
  private clipboardTimer: ReturnType<typeof setTimeout> | null = null;
  private lastCopiedRecoveryKey: string | null = null;
  private preparing = false;
  private committing = false;
  private disposed = false;

  constructor(options?: VaultSetupOptions) {
    this.clipboard = options?.clipboard;
    this.now = options?.now ?? (() => Date.now());
    this.ttlMs = options?.ttlMs ?? DEFAULT_TTL_MS;
    this.clipboardClearMs = options?.clipboardClearMs ?? DEFAULT_CLIPBOARD_CLEAR_MS;
    this.kdfParams = options?.kdfParams ?? SCRYPT_DEFAULT;
  }

  registerSelection(input: Omit<VaultSelection, 'selectionId'>): VaultSelection {
    this.pruneExpiredSelections();
    const selection: VaultSelection = {
      selectionId: randomUUID(),
      vaultPath: input.vaultPath,
      kind: input.kind,
    };
    this.selections.set(selection.selectionId, {
      selection,
      expiresAt: this.now() + this.ttlMs,
    });
    return selection;
  }

  consumeSelection(selectionId: string): VaultSelection {
    this.pruneExpiredSelections();
    const stored = this.selections.get(selectionId);
    if (stored === undefined || stored.expiresAt <= this.now()) {
      this.selections.delete(selectionId);
      throw new AppFailure('SETUP_EXPIRED', 'Directory selection has expired');
    }
    this.selections.delete(selectionId);
    return stored.selection;
  }

  private peekSelection(selectionId: string): VaultSelection {
    this.pruneExpiredSelections();
    const stored = this.selections.get(selectionId);
    if (stored === undefined || stored.expiresAt <= this.now()) {
      this.selections.delete(selectionId);
      throw new AppFailure('SETUP_EXPIRED', 'Directory selection has expired');
    }
    return stored.selection;
  }

  async prepare(input: PrepareVaultInput): Promise<PreparedVault> {
    if (this.preparing || this.committing) {
      throw new AppFailure('BUSY', 'Vault setup is already in progress');
    }
    this.preparing = true;
    try {
      return await this.performPrepare(input);
    } finally {
      this.preparing = false;
    }
  }

  private async performPrepare(input: PrepareVaultInput): Promise<PreparedVault> {

    const normalizedPassword = assertValidPassword(input.password);
    const selection = this.peekSelection(input.selectionId);
    if (selection.kind === 'existing') {
      throw new AppFailure('VAULT_ALREADY_EXISTS', 'Selected folder already contains a vault');
    }

    // 新的 prepare 使前一次暫存狀態清零並失效
    this.clearPendingSetup();

    const vaultId = randomUUID();
    const dek = randomBytes(KEY_BYTES);
    const recovery = generateRecoveryKey();
    const nowDate = new Date(this.now());

    try {
      const [passwordSlot, recoverySlot] = await Promise.all([
        createKeySlot({
          vaultId,
          type: 'password',
          secret: normalizedPassword,
          dek,
          kdfParams: this.kdfParams,
          now: nowDate,
        }),
        createKeySlot({
          vaultId,
          type: 'recovery',
          secret: recovery.entropy,
          dek,
          kdfParams: this.kdfParams,
          now: nowDate,
        }),
      ]);

      if (this.committing || this.disposed) {
        dek.fill(0);
        recovery.entropy.fill(0);
        throw new AppFailure('BUSY', 'Vault setup interrupted');
      }

      const meta: VaultMeta = {
        format: VAULT_FORMAT,
        version: VAULT_FORMAT_VERSION,
        vaultId,
        createdAt: nowDate.toISOString(),
        cipher: 'aes-256-gcm',
        keySlots: {
          password: passwordSlot,
          recovery: recoverySlot,
        },
      };

      const groups = recovery.formatted.split('-');
      const confirmGroup = randomInt(1, RECOVERY_KEY_GROUPS + 1);
      const confirmGroupNormalized = normalizeRecoveryGroupInput(groups[confirmGroup - 1]!);
      const setupId = randomUUID();

      // prepare 成功後才消耗 selectionId，讓弱密碼可重試
      this.selections.delete(input.selectionId);

      this.pending = {
        setupId,
        vaultPath: selection.vaultPath,
        meta,
        dek,
        recoveryEntropy: recovery.entropy,
        recoveryFormatted: recovery.formatted,
        confirmGroup,
        confirmGroupNormalized,
        passwordBuf: Buffer.from(normalizedPassword, 'utf8'),
        expiresAt: this.now() + this.ttlMs,
      };
      this.schedulePendingExpiry();

      return {
        setupId,
        recoveryKey: recovery.formatted,
        confirmGroup,
      };
    } catch (err) {
      dek.fill(0);
      recovery.entropy.fill(0);
      throw err;
    }
  }

  async copyRecoveryKey(setupId: string): Promise<void> {
    const setup = this.requirePendingSetup(setupId);
    if (!this.clipboard) {
      throw new AppFailure('INTERNAL', 'Clipboard is unavailable');
    }
    try {
      await Promise.resolve(this.clipboard.writeText(setup.recoveryFormatted));
    } catch {
      throw new AppFailure('IO_ERROR', 'Failed to write recovery key to clipboard');
    }
    this.lastCopiedRecoveryKey = setup.recoveryFormatted;

    if (this.clipboardTimer !== null) {
      clearTimeout(this.clipboardTimer);
    }
    this.clipboardTimer = setTimeout(() => {
      this.clipboardTimer = null;
      void this.clearClipboardIfUnchanged();
    }, this.clipboardClearMs);
    this.clipboardTimer.unref?.();
  }

  hasPendingClipboardClear(): boolean {
    return this.lastCopiedRecoveryKey !== null;
  }

  async clearClipboardIfUnchanged(timeoutMs = DEFAULT_CLIPBOARD_CLEAR_TIMEOUT_MS): Promise<void> {
    if (this.clipboardTimer !== null) {
      clearTimeout(this.clipboardTimer);
      this.clipboardTimer = null;
    }
    const clipboard = this.clipboard;
    const expected = this.lastCopiedRecoveryKey;
    if (!clipboard || expected === null) return;
    this.lastCopiedRecoveryKey = null;

    const clearWork = (async () => {
      try {
        const current = await Promise.resolve(clipboard.readText());
        if (current === expected) {
          await Promise.resolve(clipboard.clear());
        }
      } catch {
        // 忽略清除剪貼簿時的非致命錯誤
      }
    })();

    await Promise.race([
      clearWork,
      new Promise<void>((resolve) => {
        const t = setTimeout(resolve, timeoutMs);
        t.unref?.();
      }),
    ]);
  }

  async commit(input: CommitVaultInput): Promise<CommittedVault> {
    if (this.preparing || this.committing) {
      throw new AppFailure('BUSY', 'Vault setup is already in progress');
    }
    const setup = this.requirePendingSetup(input.setupId);
    const normalizedInput = normalizeRecoveryGroupInput(input.confirmGroupValue);
    if (normalizedInput !== setup.confirmGroupNormalized) {
      // 確認組別錯誤不使其失效，使用者可重試（CRYPTO_STORAGE §3.5）
      throw new AppFailure('RECOVERY_KEY_MISMATCH', 'Recovery key confirmation group does not match');
    }

    // 立即接管 pending 所有權並停止逾時計時器，避免寫入期間被清零
    if (this.pendingExpireTimer !== null) {
      clearTimeout(this.pendingExpireTimer);
      this.pendingExpireTimer = null;
    }
    this.pending = null;
    this.committing = true;

    const dekCopy = Buffer.from(setup.dek);
    try {
      // 寫入前重新檢查目標目錄，避免覆寫於選取後才出現的既有 Vault（A2）
      await checkExistingMetaConflict(setup.vaultPath, setup.meta.vaultId);

      await mkdir(setup.vaultPath, { recursive: true });
      const files = new VaultFiles(setup.vaultPath);
      await files.ensureDirectories();

      await writeMeta(setup.vaultPath, setup.meta, async (readBack) => {
        const checkPw = await unwrapDek({
          vaultId: readBack.vaultId,
          slot: readBack.keySlots.password,
          secret: setup.passwordBuf,
        });
        try {
          if (!checkPw.equals(dekCopy)) {
            throw new AppFailure('IO_ERROR', 'Password slot verification failed');
          }
        } finally {
          checkPw.fill(0);
        }

        const checkRec = await unwrapDek({
          vaultId: readBack.vaultId,
          slot: readBack.keySlots.recovery,
          secret: setup.recoveryEntropy,
        });
        try {
          if (!checkRec.equals(dekCopy)) {
            throw new AppFailure('IO_ERROR', 'Recovery slot verification failed');
          }
        } finally {
          checkRec.fill(0);
        }
      });

      zeroSetupSecrets(setup);
      this.committing = false;
      return {
        vaultPath: setup.vaultPath,
        meta: setup.meta,
        dek: dekCopy,
      };
    } catch (err) {
      dekCopy.fill(0);
      this.committing = false;
      // 若為暫時性失敗且尚未逾時／銷毀，放回 pending 供同一個 setup 重試
      if (!this.disposed && setup.expiresAt > this.now()) {
        this.pending = setup;
        this.schedulePendingExpiry();
      } else {
        zeroSetupSecrets(setup);
      }
      if (err instanceof AppFailure) throw err;
      throw new AppFailure('IO_ERROR', 'Failed to commit vault');
    }
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    this.clearPendingSetup();
    this.selections.clear();
    await this.clearClipboardIfUnchanged();
  }

  private requirePendingSetup(setupId: string): PendingSetup {
    if (this.pending === null) {
      throw new AppFailure('SETUP_EXPIRED', 'Vault setup session has expired');
    }
    if (this.pending.expiresAt <= this.now()) {
      this.clearPendingSetup();
      throw new AppFailure('SETUP_EXPIRED', 'Vault setup session has expired');
    }
    if (this.pending.setupId !== setupId) {
      throw new AppFailure('SETUP_EXPIRED', 'Unknown vault setup session');
    }
    return this.pending;
  }

  private clearPendingSetup(): void {
    if (this.pendingExpireTimer !== null) {
      clearTimeout(this.pendingExpireTimer);
      this.pendingExpireTimer = null;
    }
    if (this.pending !== null) {
      zeroSetupSecrets(this.pending);
      this.pending = null;
    }
  }

  private schedulePendingExpiry(): void {
    if (this.pendingExpireTimer !== null) {
      clearTimeout(this.pendingExpireTimer);
    }
    const remainingMs = this.pending ? Math.max(0, this.pending.expiresAt - this.now()) : this.ttlMs;
    this.pendingExpireTimer = setTimeout(() => {
      this.pendingExpireTimer = null;
      this.clearPendingSetup();
    }, remainingMs);
    this.pendingExpireTimer.unref?.();
  }

  private pruneExpiredSelections(): void {
    const current = this.now();
    for (const [id, entry] of this.selections) {
      if (entry.expiresAt <= current) {
        this.selections.delete(id);
      }
    }
  }
}
