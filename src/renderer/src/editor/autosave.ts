import { AUTOSAVE_DEBOUNCE_MS, AUTOSAVE_MAX_WAIT_MS } from '@shared/constants';
import type {
  CreateEntryInput,
  EntryId,
  EntryMoment,
  LocalDate,
  SaveEntryInput,
  SaveEntryResult,
} from '@shared/entry';
import type { ErrorCode, Result } from '@shared/result';

export type AutosaveStatus =
  | 'idle'
  | 'dirty'
  | 'saving'
  | 'saved'
  | 'pending'
  | 'conflict'
  | 'error';

export interface DraftContent {
  title: string;
  body: string;
}

export interface AutosaveApi {
  create(input: CreateEntryInput): Promise<Result<SaveEntryResult>>;
  save(input: SaveEntryInput): Promise<Result<SaveEntryResult>>;
}

export interface AutosaveTimers {
  now(): number;
  setTimeout(fn: () => void, ms: number): ReturnType<typeof setTimeout>;
  clearTimeout(id: ReturnType<typeof setTimeout>): void;
}

export interface AutosaveControllerOptions {
  api: AutosaveApi;
  entryId: EntryId | null;
  revision: number;
  localDate?: LocalDate;
  initialContent: DraftContent;
  /** 磁碟上目前的珍藏狀態。 */
  initialStarred?: boolean;
  debounceMs?: number;
  maxWaitMs?: number;
  retryMs?: number;
  timers?: AutosaveTimers;
  onStatusChange?: (status: AutosaveStatus, errorCode?: ErrorCode) => void;
  onSaved?: (result: SaveEntryResult) => void;
}

const DEFAULT_RETRY_MS = 10_000;

const defaultTimers: AutosaveTimers = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeout: (id) => globalThis.clearTimeout(id),
};

function isBlankDraft(draft: DraftContent): boolean {
  return draft.title.trim().length === 0 && draft.body.trim().length === 0;
}

function sameContent(a: DraftContent, b: DraftContent): boolean {
  return a.title === b.title && a.body === b.body;
}

/**
 * 不依賴 React 或 CodeMirror 的自動儲存控制器（SPEC §6.3）。
 * - 800ms 防抖、連續輸入最長 5 秒存一次（組字中暫停所有計時，不自動送出）。
 * - 單線送出，以回傳的 revision 作為下一次 baseRevision。
 * - API 拋出例外轉為 error，flush() 絕不 reject。
 * - error（非 INVALID_INPUT）後每 10 秒自動重試。
 * - conflict 狀態持續記錄最新草稿；一般 flush 不送出，上鎖／關閉時由 flushForLockOrQuit 另存新篇一次。
 */
export class AutosaveController {
  private readonly api: AutosaveApi;
  private localDate?: LocalDate;
  private readonly debounceMs: number;
  private readonly maxWaitMs: number;
  private readonly retryMs: number;
  private readonly timers: AutosaveTimers;
  private readonly onStatusChange?: (status: AutosaveStatus, errorCode?: ErrorCode) => void;
  private readonly onSaved?: (result: SaveEntryResult) => void;

  private entryId: EntryId | null;
  private revision: number;
  private lastSaved: DraftContent;
  private latestDraft: DraftContent;
  private savedStarred: boolean;
  private latestStarred: boolean;
  /** 尚未存好的日期與時間；null 表示與磁碟相同。 */
  private latestMoment: EntryMoment | null = null;
  private status: AutosaveStatus = 'idle';
  private cancelled = false;
  private composing = false;
  private dirtySinceMs: number | null = null;
  private conflictFlushed = false;

  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private maxWaitTimer: ReturnType<typeof setTimeout> | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private inFlight: Promise<void> | null = null;

  constructor(options: AutosaveControllerOptions) {
    this.api = options.api;
    this.entryId = options.entryId;
    this.revision = options.revision;
    this.localDate = options.localDate;
    this.lastSaved = { ...options.initialContent };
    this.latestDraft = { ...options.initialContent };
    this.savedStarred = options.initialStarred ?? false;
    this.latestStarred = this.savedStarred;
    this.debounceMs = options.debounceMs ?? AUTOSAVE_DEBOUNCE_MS;
    this.maxWaitMs = options.maxWaitMs ?? AUTOSAVE_MAX_WAIT_MS;
    this.retryMs = options.retryMs ?? DEFAULT_RETRY_MS;
    this.timers = options.timers ?? defaultTimers;
    this.onStatusChange = options.onStatusChange;
    this.onSaved = options.onSaved;
  }

  getEntryId(): EntryId | null {
    return this.entryId;
  }

  getRevision(): number {
    return this.revision;
  }

  getStatus(): AutosaveStatus {
    return this.status;
  }

  getLatestDraft(): DraftContent {
    return { ...this.latestDraft };
  }

  getLastSaved(): DraftContent {
    return { ...this.lastSaved };
  }

  getSavedStarred(): boolean {
    return this.savedStarred;
  }

  /**
   * 珍藏與文字共用同一條儲存佇列：一起送出、沿用同一個 revision，因此不會與進行中的儲存衝突，
   * 也不會漏掉還沒存的文字。空白稿只先記住，等第一次有內容時隨 create 寫入。
   */
  setStarred(starred: boolean): void {
    this.latestStarred = starred;
    this.sendMetadata();
  }

  getPendingMoment(): EntryMoment | null {
    return this.latestMoment;
  }

  /** 修改日期或時間，與珍藏走同一條佇列；尚未存妥的文字會在同一次儲存中送出。 */
  setMoment(moment: EntryMoment): void {
    this.latestMoment = { ...moment };
    this.sendMetadata();
  }

  private sendMetadata(): void {
    if (this.cancelled) return;
    if (this.status === 'conflict') return;

    if (!this.hasPendingChanges()) {
      this.settleUnchanged();
      return;
    }
    if (this.dirtySinceMs === null) {
      this.dirtySinceMs = this.timers.now();
    }
    if (this.inFlight === null) {
      this.setStatus('dirty');
    }
    // 組字中不送出，由 compositionend 後的 schedule 一併處理
    if (!this.composing) {
      this.triggerSend();
    }
  }

  /** 主行程通知這篇已從記憶體佇列寫入磁碟。期間若有新輸入，狀態不是 pending，交由後續儲存決定。 */
  markDurable(): void {
    if (!this.cancelled && this.status === 'pending') {
      this.setStatus('saved');
    }
  }

  schedule(draft: DraftContent, isComposing = false): void {
    if (this.cancelled) return;

    this.latestDraft = { ...draft };
    this.composing = isComposing;

    // 衝突狀態下仍須更新 latestDraft（供上鎖／關閉另存新篇），但不自動送出（A3）
    if (this.status === 'conflict') {
      return;
    }

    if (!this.hasPendingChanges()) {
      this.settleUnchanged();
      return;
    }

    if (this.dirtySinceMs === null) {
      this.dirtySinceMs = this.timers.now();
    }

    if (this.inFlight === null) {
      this.setStatus('dirty');
    }

    // 組字中停止所有計時器（含 5 秒上限），待 compositionend 後再補送或重新計時（B1）
    if (isComposing) {
      this.clearTimers();
      return;
    }

    this.clearRetryTimer();
    const elapsed = this.timers.now() - this.dirtySinceMs;
    if (elapsed >= this.maxWaitMs) {
      this.triggerSend();
      return;
    }

    this.clearDebounceTimer();
    this.debounceTimer = this.timers.setTimeout(() => {
      this.debounceTimer = null;
      this.triggerSend();
    }, this.debounceMs);

    if (this.maxWaitTimer === null) {
      const remaining = Math.max(1, this.maxWaitMs - elapsed);
      this.maxWaitTimer = this.timers.setTimeout(() => {
        this.maxWaitTimer = null;
        this.triggerSend();
      }, remaining);
    }
  }

  /**
   * 立即儲存目前內容（組字中亦例外送出），並等待所有進行中與排隊的儲存完成。
   * 回傳是否已全部存妥（saved / pending / 無待存內容）；衝突或錯誤時回傳 false（A2）。
   */
  async flush(): Promise<boolean> {
    if (this.cancelled) return true;
    if (this.getStatus() === 'conflict') return false;

    this.clearTimers();
    this.composing = false;

    while (!this.cancelled && this.getStatus() !== 'conflict') {
      if (this.inFlight !== null) {
        await this.inFlight;
        continue;
      }
      if (!this.hasPendingChanges()) {
        break;
      }
      this.triggerSend();
      if (this.inFlight !== null) {
        await this.inFlight;
      } else {
        break;
      }
      const after = this.getStatus();
      if (after === 'error' || after === 'conflict') {
        break;
      }
    }

    const finalStatus = this.getStatus();
    if (finalStatus === 'conflict' || finalStatus === 'error') {
      return false;
    }
    return !this.hasPendingChanges();
  }

  /**
   * 專供上鎖或關閉 App 的 flush-requested 呼叫（A3）：
   * 若處於 conflict 且有未存內容，以 create 另存成新的一篇（僅建立一次），避免遺失。
   */
  async flushForLockOrQuit(): Promise<boolean> {
    const ok = await this.flush();
    if (ok || this.cancelled) return ok;

    if (
      this.getStatus() === 'conflict' &&
      !this.conflictFlushed &&
      !isBlankDraft(this.latestDraft) &&
      !sameContent(this.latestDraft, this.lastSaved)
    ) {
      this.conflictFlushed = true;
      const snapshot = { ...this.latestDraft };
      const snapshotStarred = this.latestStarred;
      try {
        const res = await this.api.create({
          ...(this.localDate !== undefined ? { localDate: this.localDate } : {}),
          ...(this.latestMoment ? { moment: this.latestMoment } : {}),
          title: snapshot.title,
          body: snapshot.body,
          ...(snapshotStarred ? { starred: true } : {}),
        });
        if (res.ok) {
          this.entryId = res.value.entry.id;
          this.revision = res.value.entry.revision;
          this.lastSaved = snapshot;
          this.savedStarred = snapshotStarred;
          this.latestMoment = null;
          this.onSaved?.(res.value);
          this.setStatus(res.value.durability === 'pending' ? 'pending' : 'saved');
          return true;
        }
      } catch {
        // 交由上層繼續完成 flushComplete
      }
    }
    return false;
  }

  /** 取消後續排程；若有進行中的儲存，回傳該 Promise 供刪除前等待。 */
  async cancelAndWait(): Promise<void> {
    this.cancelled = true;
    this.clearTimers();
    if (this.inFlight !== null) {
      await this.inFlight;
    }
  }

  cancel(): void {
    this.cancelled = true;
    this.clearTimers();
  }

  private hasPendingChanges(): boolean {
    if (this.entryId === null && isBlankDraft(this.latestDraft)) {
      return false;
    }
    return (
      this.latestMoment !== null ||
      this.latestStarred !== this.savedStarred ||
      !sameContent(this.latestDraft, this.lastSaved)
    );
  }

  /** 草稿已回到與磁碟相同：取消排程，並收掉「儲存中」或錯誤狀態。 */
  private settleUnchanged(): void {
    this.clearTimers();
    this.dirtySinceMs = null;
    if (this.inFlight === null && (this.status === 'dirty' || this.status === 'error')) {
      this.setStatus(this.entryId === null ? 'idle' : 'saved');
    }
  }

  private triggerSend(): void {
    if (this.cancelled || this.status === 'conflict' || this.inFlight !== null) {
      return;
    }
    if (!this.hasPendingChanges()) {
      this.clearTimers();
      this.dirtySinceMs = null;
      return;
    }

    this.clearTimers();
    const snapshot: DraftContent = { ...this.latestDraft };
    const snapshotStarred = this.latestStarred;
    const snapshotMoment = this.latestMoment;
    this.setStatus('saving');

    const run = async (): Promise<void> => {
      let res: Result<SaveEntryResult>;
      try {
        res =
          this.entryId === null
            ? await this.api.create({
                ...(this.localDate !== undefined ? { localDate: this.localDate } : {}),
                ...(snapshotMoment ? { moment: snapshotMoment } : {}),
                title: snapshot.title,
                body: snapshot.body,
                ...(snapshotStarred ? { starred: true } : {}),
              })
            : await this.api.save({
                id: this.entryId,
                baseRevision: this.revision,
                title: snapshot.title,
                body: snapshot.body,
                ...(snapshotStarred !== this.savedStarred ? { starred: snapshotStarred } : {}),
                ...(snapshotMoment ? { moment: snapshotMoment } : {}),
              });
      } catch {
        // API 例外轉為 error，不得讓狀態卡在 saving 或 flush reject（B2）
        if (!this.cancelled) {
          this.setStatus('error', 'INTERNAL');
          this.scheduleRetry();
        }
        return;
      }

      if (res.ok) {
        this.entryId = res.value.entry.id;
        this.revision = res.value.entry.revision;
        this.lastSaved = snapshot;
        this.savedStarred = snapshotStarred;
        this.localDate = res.value.entry.localDate;
        // 送出期間又改了一次時保留較新的
        if (this.latestMoment === snapshotMoment) this.latestMoment = null;
        this.onSaved?.(res.value);

        if (this.cancelled) return;

        if (!this.composing && this.hasPendingChanges()) {
          // 期間有新輸入：以最新 revision 繼續單線儲存
          this.dirtySinceMs = this.timers.now();
          this.inFlight = null;
          this.triggerSend();
          return;
        }
        if (!this.hasPendingChanges()) {
          this.dirtySinceMs = null;
        }
        this.setStatus(res.value.durability === 'pending' ? 'pending' : 'saved');
        return;
      }

      if (res.error.code === 'NOT_FOUND') {
        // 僅在已被明確 cancel（刪除）後才可靜默忽略；否則視為 error 並提示使用者（A1）
        if (this.cancelled) {
          this.clearTimers();
          return;
        }
        this.setStatus('error', 'NOT_FOUND');
        this.scheduleRetry();
        return;
      }

      if (res.error.code === 'REVISION_CONFLICT') {
        this.clearTimers();
        this.setStatus('conflict', 'REVISION_CONFLICT');
        return;
      }

      if (!this.cancelled) {
        this.setStatus('error', res.error.code);
        if (res.error.code !== 'INVALID_INPUT') {
          this.scheduleRetry();
        }
      }
    };

    const promise = run().finally(() => {
      if (this.inFlight === promise) {
        this.inFlight = null;
      }
    });
    this.inFlight = promise;
  }

  private scheduleRetry(): void {
    if (this.cancelled || this.status === 'conflict' || !this.hasPendingChanges()) return;
    this.clearRetryTimer();
    this.retryTimer = this.timers.setTimeout(() => {
      this.retryTimer = null;
      if (!this.composing) {
        this.triggerSend();
      }
    }, this.retryMs);
  }

  private setStatus(next: AutosaveStatus, errorCode?: ErrorCode): void {
    if (this.status === next && errorCode === undefined) return;
    this.status = next;
    this.onStatusChange?.(next, errorCode);
  }

  private clearDebounceTimer(): void {
    if (this.debounceTimer !== null) {
      this.timers.clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
  }

  private clearRetryTimer(): void {
    if (this.retryTimer !== null) {
      this.timers.clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
  }

  private clearTimers(): void {
    this.clearDebounceTimer();
    if (this.maxWaitTimer !== null) {
      this.timers.clearTimeout(this.maxWaitTimer);
      this.maxWaitTimer = null;
    }
    this.clearRetryTimer();
  }
}
