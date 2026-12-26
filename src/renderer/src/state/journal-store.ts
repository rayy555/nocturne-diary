import { create } from 'zustand';
import type { EntryDocument, EntryId, EntrySummary, LocalDate } from '@shared/entry';
import type { ErrorCode } from '@shared/result';
import type { AutosaveStatus } from '../editor/autosave';

export function getTodayLocalDate(now = new Date()): LocalDate {
  const y = now.getFullYear().toString().padStart(4, '0');
  const m = (now.getMonth() + 1).toString().padStart(2, '0');
  const d = now.getDate().toString().padStart(2, '0');
  return `${y}-${m}-${d}`;
}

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
}

interface JournalStoreState {
  entries: EntrySummary[];
  unreadableCount: number;
  loading: boolean;
  loadError: ErrorCode | null;
  active: ActiveEntryDraft | null;
  saveStatus: AutosaveStatus;
  saveErrorCode: ErrorCode | null;
  imageError: string | null;

  loadInitial(): Promise<void>;
  openEntry(id: EntryId): Promise<void>;
  openBlankDraft(localDate?: LocalDate): void;
  updateActiveDraft(patch: { title?: string; body?: string }): void;
  /** 僅在 editorKey 與目前 active 相符時才更新 active 的 id 與中繼資料（A4）。 */
  applySavedEntry(entry: EntrySummary, editorKey?: string): void;
  setSaveStatus(status: AutosaveStatus, errorCode?: ErrorCode): void;
  setImageError(message: string | null): void;
  reset(): void;
}

let keyCounter = 0;
function nextEditorKey(prefix: string): string {
  keyCounter += 1;
  return `${prefix}-${keyCounter}`;
}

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
  };
}

export const useJournalStore = create<JournalStoreState>((set, get) => ({
  entries: [],
  unreadableCount: 0,
  loading: true,
  loadError: null,
  active: null,
  saveStatus: 'idle',
  saveErrorCode: null,
  imageError: null,

  async loadInitial() {
    set({ loading: true, loadError: null, imageError: null });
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
        saveStatus: 'saved',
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

  async openEntry(id) {
    const docRes = await window.nocturne.entries.get(id);
    if (!docRes.ok) return;
    set({
      loadError: null,
      active: docToActive(docRes.value),
      saveStatus: 'saved',
      saveErrorCode: null,
      imageError: null,
    });
  },

  openBlankDraft(localDate = getTodayLocalDate()) {
    set({
      loadError: null,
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
        ...(patch.title !== undefined ? { title: patch.title } : {}),
        ...(patch.body !== undefined ? { body: patch.body } : {}),
      },
    });
  },

  applySavedEntry(saved, editorKey) {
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
            createdAt: saved.createdAt,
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

  setSaveStatus(saveStatus, errorCode) {
    set({
      saveStatus,
      saveErrorCode: errorCode ?? null,
    });
  },

  setImageError(imageError) {
    set({ imageError });
  },

  reset() {
    set({
      entries: [],
      unreadableCount: 0,
      loading: true,
      loadError: null,
      active: null,
      saveStatus: 'idle',
      saveErrorCode: null,
      imageError: null,
    });
  },
}));
