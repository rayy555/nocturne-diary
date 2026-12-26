import { create } from 'zustand';
import type { EntryDocument, EntryId, EntrySummary, LocalDate } from '@shared/entry';
import type { ErrorCode } from '@shared/result';
import type { AutosaveStatus } from '../editor/autosave';
import { getTodayLocalDate } from '../lib/dates';

export { getTodayLocalDate };

export interface ActiveEntryDraft {
  /** 每次切換篇目或新建空白稿時遞增，用於重建 CodeMirror EditorState。 */
  editorKey: string;
  id: EntryId | null;
  localDate: LocalDate;
  createdAt: string | null;
  tzOffsetMinutes: number;
  revision: number;
  title: string;
  body: string;
  starred: boolean;
}

export interface OpenEntryOptions {
  /** 讀取前等待該篇可能仍在背景寫回的圖片完成，避免拿到舊 revision。 */
  waitBeforeGet?: () => Promise<void>;
  /** 圖片寫回佇列的單調版本號：若 get() 或 flush 期間有新寫回，需重讀最新 revision（A4）。 */
  getLateImageVersion?: () => number;
  /** get() 返回後、切換 active 前再次 flush 舊篇，避免等待期間的新輸入遺失。 */
  flushBeforeApply?: () => Promise<boolean>;
}

export type OpenEntryOutcome =
  | { ok: true }
  | { ok: false; stale: true }
  | { ok: false; stale: false; errorCode?: ErrorCode };

interface JournalStoreState {
  entries: EntrySummary[];
  unreadableCount: number;
  loading: boolean;
  loadError: ErrorCode | null;
  active: ActiveEntryDraft | null;
  saveStatus: AutosaveStatus;
  saveErrorCode: ErrorCode | null;
  /** 已加密但仍在主行程等待寫入磁碟的日記。 */
  pendingEntryIds: readonly EntryId[];
  imageError: string | null;
  actionError: ErrorCode | null;

  loadInitial(): Promise<void>;
  openEntry(id: EntryId, options?: OpenEntryOptions): Promise<OpenEntryOutcome>;
  cancelPendingOpen(): void;
  openBlankDraft(localDate?: LocalDate): void;
  updateActiveDraft(
    patch: Partial<Pick<ActiveEntryDraft, 'title' | 'body' | 'starred' | 'localDate' | 'createdAt'>>,
  ): void;
  /**
   * 僅在 editorKey 與目前 active 相符時才更新 active 的 id 與中繼資料（A4）。
   * `keepMoment`：使用者又改了日期或時間、還沒存好，畫面不得退回剛存的舊值。
   */
  applySavedEntry(entry: EntrySummary, editorKey?: string, keepMoment?: boolean): void;
  removeEntryFromList(id: EntryId): void;
  setSaveStatus(status: AutosaveStatus, errorCode?: ErrorCode): void;
  setPendingEntryIds(ids: readonly EntryId[]): void;
  setImageError(message: string | null): void;
  setActionError(code: ErrorCode | null): void;
  reset(): void;
}

let keyCounter = 0;
function nextEditorKey(prefix: string): string {
  keyCounter += 1;
  return `${prefix}-${keyCounter}`;
}

/** 單調遞增的開篇請求編號：快速連點多篇時只套用最後一次請求。 */
let openRequestSeq = 0;

function docToActive(doc: EntryDocument): ActiveEntryDraft {
  return {
    editorKey: nextEditorKey(doc.id),
    id: doc.id,
    localDate: doc.localDate,
    createdAt: doc.createdAt,
    tzOffsetMinutes: doc.tzOffsetMinutes,
    revision: doc.revision,
    title: doc.title,
    body: doc.body,
    starred: doc.starred,
  };
}

function blankActive(localDate: LocalDate): ActiveEntryDraft {
  return {
    editorKey: nextEditorKey('blank'),
    id: null,
    localDate,
    createdAt: null,
    tzOffsetMinutes: -new Date().getTimezoneOffset(),
    revision: 0,
    title: '',
    body: '',
    starred: false,
  };
}

/** 每次收到待寫清單通知時遞增，用來判斷 list 的結果是否已過期。 */
let pendingVersion = 0;

export const useJournalStore = create<JournalStoreState>((set, get) => ({
  entries: [],
  unreadableCount: 0,
  loading: true,
  loadError: null,
  active: null,
  saveStatus: 'idle',
  saveErrorCode: null,
  pendingEntryIds: [],
  imageError: null,
  actionError: null,

  async loadInitial() {
    openRequestSeq += 1;
    const pendingVersionBefore = pendingVersion;
    set({ loading: true, loadError: null, imageError: null, actionError: null });
    const listRes = await window.nocturne.entries.list();
    if (!listRes.ok) {
      // 載入失敗時回報錯誤，不得假裝成空日記庫（B6）
      set({
        loading: false,
        loadError: listRes.error.code,
        entries: [],
        unreadableCount: 0,
        active: null,
      });
      return;
    }

    const { entries, unreadableCount } = listRes.value;
    // 載入途中若已收到更新的通知，以通知為準
    if (pendingVersion === pendingVersionBefore) {
      set({ pendingEntryIds: listRes.value.pendingEntryIds });
    }
    const today = getTodayLocalDate();
    const todayLatest = entries.find((e) => e.localDate === today);

    if (todayLatest) {
      const docRes = await window.nocturne.entries.get(todayLatest.id);
      if (!docRes.ok) {
        set({
          entries,
          unreadableCount,
          loading: false,
          loadError: docRes.error.code,
          active: null,
        });
        return;
      }
      set({
        entries,
        unreadableCount,
        loading: false,
        loadError: null,
        active: docToActive(docRes.value),
        saveStatus: get().pendingEntryIds.includes(todayLatest.id) ? 'pending' : 'saved',
        saveErrorCode: null,
      });
      return;
    }

    set({
      entries,
      unreadableCount,
      loading: false,
      loadError: null,
      active: blankActive(today),
      saveStatus: 'idle',
      saveErrorCode: null,
    });
  },

  async openEntry(id, options) {
    const seq = ++openRequestSeq;
    set({ actionError: null });

    while (true) {
      const versionBefore = options?.getLateImageVersion?.() ?? 0;

      if (options?.waitBeforeGet) {
        await options.waitBeforeGet();
        if (seq !== openRequestSeq) {
          return { ok: false, stale: true };
        }
      }

      const docRes = await window.nocturne.entries.get(id);
      if (seq !== openRequestSeq) {
        return { ok: false, stale: true };
      }
      if (!docRes.ok) {
        set({ actionError: docRes.error.code });
        return { ok: false, stale: false, errorCode: docRes.error.code };
      }

      // get() 等待期間使用者可能仍在舊篇輸入，套用新篇前再 flush 一次舊篇
      if (options?.flushBeforeApply) {
        const flushedOk = await options.flushBeforeApply();
        if (seq !== openRequestSeq) {
          return { ok: false, stale: true };
        }
        if (!flushedOk) {
          return { ok: false, stale: false };
        }
      }

      // 若 get() 或 flush 期間有背景圖片寫回完成／加入，等佇列結束並重新 get() 取得最新 revision（A4）
      const versionAfter = options?.getLateImageVersion?.() ?? 0;
      if (versionAfter !== versionBefore) {
        continue;
      }

      set({
        loadError: null,
        actionError: null,
        active: docToActive(docRes.value),
        saveStatus: get().pendingEntryIds.includes(id) ? 'pending' : 'saved',
        saveErrorCode: null,
        imageError: null,
      });
      return { ok: true };
    }
  },

  cancelPendingOpen() {
    openRequestSeq += 1;
  },

  openBlankDraft(localDate = getTodayLocalDate()) {
    openRequestSeq += 1;
    set({
      loadError: null,
      actionError: null,
      active: blankActive(localDate),
      saveStatus: 'idle',
      saveErrorCode: null,
      imageError: null,
    });
  },

  updateActiveDraft(patch) {
    const current = get().active;
    if (!current) return;
    set({
      active: {
        ...current,
        ...patch,
      },
    });
  },

  applySavedEntry(saved, editorKey, keepMoment = false) {
    set((state) => {
      const exists = state.entries.some((e) => e.id === saved.id);
      const nextEntries = exists
        ? state.entries.map((e) => (e.id === saved.id ? saved : e))
        : [saved, ...state.entries];
      nextEntries.sort((a, b) =>
        a.createdAt !== b.createdAt ? (a.createdAt > b.createdAt ? -1 : 1) : a.id.localeCompare(b.id),
      );

      // 只有 editorKey 明確相符時才更新 active，避免舊篇遲到的儲存結果污染新空白稿（A4）
      const shouldUpdateActive =
        editorKey !== undefined &&
        state.active !== null &&
        state.active.editorKey === editorKey;

      const nextActive = shouldUpdateActive
        ? {
            ...state.active!,
            id: saved.id,
            ...(keepMoment ? {} : { localDate: saved.localDate, createdAt: saved.createdAt }),
            tzOffsetMinutes: saved.tzOffsetMinutes,
            revision: saved.revision,
          }
        : state.active;

      return {
        entries: nextEntries,
        active: nextActive,
      };
    });
  },

  removeEntryFromList(id) {
    set((state) => ({
      entries: state.entries.filter((e) => e.id !== id),
    }));
  },

  setSaveStatus(saveStatus, errorCode) {
    set({
      saveStatus,
      saveErrorCode: errorCode ?? null,
    });
  },

  setPendingEntryIds(pendingEntryIds) {
    pendingVersion += 1;
    set({ pendingEntryIds });
  },

  setImageError(imageError) {
    set({ imageError });
  },

  setActionError(actionError) {
    set({ actionError });
  },

  reset() {
    openRequestSeq += 1;
    set({
      entries: [],
      unreadableCount: 0,
      loading: true,
      loadError: null,
      active: null,
      saveStatus: 'idle',
      saveErrorCode: null,
      pendingEntryIds: [],
      imageError: null,
      actionError: null,
    });
  },
}));
