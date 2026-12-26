import { useCallback, useEffect, useRef, useState } from 'react';
import { TITLE_MAX_LENGTH } from '@shared/constants';
import type { EntryId } from '@shared/entry';
import { err, ok, type Result } from '@shared/result';
import { Button } from '../components/Button';
import { Icon } from '../components/Icon';
import { AutosaveController } from '../editor/autosave';
import { EntryEditor, type EntryEditorHandle } from '../editor/EntryEditor';
import { getErrorMessage } from '../lib/error-messages';
import { useJournalStore } from '../state/journal-store';
import { SettingsDialog } from './SettingsDialog';

interface JournalProps {
  vaultPath: string;
}

const WEEKDAYS = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'] as const;

function formatEntryDateLine(
  localDate: string,
  createdAt: string | null,
  tzOffsetMinutes: number,
): string {
  const parts = localDate.split('-').map(Number);
  const year = parts[0] ?? 2026;
  const month = parts[1] ?? 1;
  const day = parts[2] ?? 1;
  const weekday = WEEKDAYS[new Date(Date.UTC(year, month - 1, day)).getUTCDay()] ?? '';

  if (!createdAt) {
    return `${month} 月 ${day} 日 ${weekday}`;
  }
  const shifted = new Date(new Date(createdAt).getTime() + tzOffsetMinutes * 60_000);
  const hh = shifted.getUTCHours().toString().padStart(2, '0');
  const mm = shifted.getUTCMinutes().toString().padStart(2, '0');
  return `${month} 月 ${day} 日 ${weekday}  ${hh}:${mm}`;
}

export function Journal({ vaultPath }: JournalProps) {
  const active = useJournalStore((s) => s.active);
  const loading = useJournalStore((s) => s.loading);
  const loadError = useJournalStore((s) => s.loadError);
  const saveStatus = useJournalStore((s) => s.saveStatus);
  const saveErrorCode = useJournalStore((s) => s.saveErrorCode);
  const imageError = useJournalStore((s) => s.imageError);
  const loadInitial = useJournalStore((s) => s.loadInitial);
  const updateActiveDraft = useJournalStore((s) => s.updateActiveDraft);
  const applySavedEntry = useJournalStore((s) => s.applySavedEntry);
  const setSaveStatus = useJournalStore((s) => s.setSaveStatus);
  const setImageError = useJournalStore((s) => s.setImageError);
  const openEntry = useJournalStore((s) => s.openEntry);
  const openBlankDraft = useJournalStore((s) => s.openBlankDraft);

  const [settingsOpen, setSettingsOpen] = useState(false);
  const [showSavingLabel, setShowSavingLabel] = useState(false);
  const [resolvingConflict, setResolvingConflict] = useState(false);
  const [conflictError, setConflictError] = useState<string | null>(null);

  const editorRef = useRef<EntryEditorHandle | null>(null);
  const controllerRef = useRef<AutosaveController | null>(null);
  const titleComposingRef = useRef(false);
  const resolvingConflictRef = useRef(false);
  const lateImageQueueRef = useRef<Promise<void>>(Promise.resolve());

  useEffect(() => {
    void loadInitial();
  }, [loadInitial]);

  // 儲存狀態延遲 300ms 才顯示「儲存中…」，避免閃爍（SPEC §4.6）
  useEffect(() => {
    if (saveStatus !== 'dirty' && saveStatus !== 'saving') {
      setShowSavingLabel(false);
      return;
    }
    const timer = setTimeout(() => setShowSavingLabel(true), 300);
    return () => clearTimeout(timer);
  }, [saveStatus]);

  // 每篇建立獨立的 AutosaveController，回呼綁定當下的 editorKey（A4）
  useEffect(() => {
    if (!active) return;
    const boundEditorKey = active.editorKey;
    setConflictError(null);
    resolvingConflictRef.current = false;
    setResolvingConflict(false);

    const controller = new AutosaveController({
      api: window.nocturne.entries,
      entryId: active.id,
      revision: active.revision,
      localDate: active.localDate,
      initialContent: { title: active.title, body: active.body },
      onStatusChange: (status, errCode) => setSaveStatus(status, errCode),
      onSaved: (res) => applySavedEntry(res.entry, boundEditorKey),
    });
    controllerRef.current = controller;
    return () => {
      controller.cancel();
      if (controllerRef.current === controller) {
        controllerRef.current = null;
      }
    };
    // 僅在切換篇目（editorKey 改變）時重建 controller
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active?.editorKey]);

  /** 共用「離開目前篇目」保護：先 flush，未存妥（衝突／錯誤）時留在原篇（A2）。 */
  const leaveCurrentEntry = useCallback(async (next: () => void | Promise<void>) => {
    const flushedOk = (await controllerRef.current?.flush()) ?? true;
    if (!flushedOk) return;
    await next();
  }, []);

  // 上鎖與關閉前的 flush 合約：衝突草稿另存新篇，且無論成功或失敗都必須回報 flushComplete（A3）
  useEffect(() => {
    return window.nocturne.session.onFlushRequested((req) => {
      void (async () => {
        try {
          await controllerRef.current?.flushForLockOrQuit();
        } finally {
          await window.nocturne.session.flushComplete(req.requestId);
        }
      })();
    });
  }, []);

  // 視窗失焦與 Ctrl+S / Ctrl+, / Ctrl+N 快捷鍵
  useEffect(() => {
    const handleBlur = () => {
      void controllerRef.current?.flush();
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      if (!mod || e.altKey || e.shiftKey) return;
      const key = e.key.toLowerCase();
      if (key === 's') {
        e.preventDefault();
        void controllerRef.current?.flush();
      } else if (key === ',') {
        e.preventDefault();
        setSettingsOpen(true);
      } else if (key === 'n') {
        e.preventDefault();
        void leaveCurrentEntry(() => openBlankDraft());
      }
    };
    window.addEventListener('blur', handleBlur);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('blur', handleBlur);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [leaveCurrentEntry, openBlankDraft]);

  const handleTitleChange = (nextTitle: string, isComposing: boolean) => {
    const clamped = nextTitle.slice(0, TITLE_MAX_LENGTH);
    updateActiveDraft({ title: clamped });
    const currentBody = editorRef.current?.getBody() ?? active?.body ?? '';
    controllerRef.current?.schedule({ title: clamped, body: currentBody }, isComposing);
  };

  const handleBodyChange = useCallback(
    (nextBody: string, isComposing: boolean) => {
      updateActiveDraft({ body: nextBody });
      const currentTitle = useJournalStore.getState().active?.title ?? '';
      controllerRef.current?.schedule({ title: currentTitle, body: nextBody }, isComposing);
    },
    [updateActiveDraft],
  );

  // 圖片處理完成時若使用者已切換篇目：若又回到同一篇則由目前編輯器插入文末（B9），否則寫回原篇且不影響 active（A4）
  const writeLateImage = useCallback(
    async (entryId: EntryId, imageUrl: string): Promise<Result<void>> => {
      if (controllerRef.current?.getEntryId() === entryId && editorRef.current) {
        editorRef.current.appendImage(imageUrl);
        return ok(undefined);
      }

      const docRes = await window.nocturne.entries.get(entryId);
      if (!docRes.ok) return docRes;
      const doc = docRes.value;
      const nextBody =
        doc.body.endsWith('\n') || doc.body.length === 0
          ? `${doc.body}![](${imageUrl})\n`
          : `${doc.body}\n![](${imageUrl})\n`;
      const saved = await window.nocturne.entries.save({
        id: doc.id,
        baseRevision: doc.revision,
        title: doc.title,
        body: nextBody,
      });
      if (!saved.ok) return saved;
      // 不帶 editorKey，只更新 entries 列表，絕不污染目前的空白稿或其他篇
      applySavedEntry(saved.value.entry);
      return ok(undefined);
    },
    [applySavedEntry],
  );

  // 逐張寫回：同時完成的多張圖若各自讀取再儲存，會互相造成 REVISION_CONFLICT 而遺失
  const handleLateImageForOtherEntry = useCallback(
    (entryId: EntryId, imageUrl: string) => {
      lateImageQueueRef.current = lateImageQueueRef.current.then(async () => {
        const res = await writeLateImage(entryId, imageUrl).catch(() => err('INTERNAL', ''));
        // 原篇已刪除時依規格捨棄；其他失敗要讓使用者知道圖片沒有存進去
        if (!res.ok && res.error.code !== 'NOT_FOUND') {
          setImageError('圖片無法寫回原本的日記，請重新貼上');
        }
      });
    },
    [writeLateImage, setImageError],
  );

  const handleSaveConflictAsNew = async () => {
    if (!active || resolvingConflictRef.current) return;
    resolvingConflictRef.current = true;
    setResolvingConflict(true);
    setConflictError(null);
    try {
      const body = editorRef.current?.getBody() ?? active.body;
      const res = await window.nocturne.entries.create({
        localDate: active.localDate,
        title: active.title,
        body,
      });
      if (!res.ok) {
        setConflictError(getErrorMessage(res.error.code));
        return;
      }
      applySavedEntry(res.value.entry);
      await openEntry(res.value.entry.id);
    } finally {
      resolvingConflictRef.current = false;
      setResolvingConflict(false);
    }
  };

  const handleLock = () => {
    // 呼叫 lock() 後主行程會 reload renderer，不 await 也不手動切畫面
    void window.nocturne.session.lock();
  };

  const renderSaveStatus = () => {
    if (saveStatus === 'pending') {
      return (
        <span className="save-status save-status--warn" role="status">
          磁碟無法寫入，持續重試中
        </span>
      );
    }
    if (saveStatus === 'error' && saveErrorCode) {
      return (
        <span className="save-status save-status--warn" role="alert">
          {getErrorMessage(saveErrorCode)}
        </span>
      );
    }
    if (showSavingLabel) {
      return (
        <span className="save-status" role="status">
          儲存中…
        </span>
      );
    }
    if (saveStatus === 'saved') {
      return (
        <span className="save-status" role="status">
          已儲存
        </span>
      );
    }
    return null;
  };

  return (
    <div className="journal-layout">
      <header className="topbar">
        <div className="topbar__left">
          <span className="topbar__brand">Nocturne</span>
        </div>
        <div className="topbar__right">
          {renderSaveStatus()}
          <button
            type="button"
            className="icon-btn"
            onClick={() => setSettingsOpen(true)}
            aria-label="設定"
            title="設定"
          >
            <Icon name="settings" size={17} />
          </button>
          <button
            type="button"
            className="icon-btn"
            onClick={handleLock}
            aria-label="上鎖"
            title="上鎖"
          >
            <Icon name="lock" size={17} />
          </button>
        </div>
      </header>

      {saveStatus === 'conflict' && (
        <div className="banner banner--danger" role="alert">
          <span>
            這篇在別處被更動過
            {conflictError ? `（${conflictError}）` : ''}
          </span>
          <Button
            variant="secondary"
            disabled={resolvingConflict}
            onClick={() => void handleSaveConflictAsNew()}
          >
            {resolvingConflict ? '正在建立…' : '把目前內容存成新的一篇'}
          </Button>
        </div>
      )}

      {imageError && (
        <div className="banner banner--danger" role="alert">
          <span>{imageError}</span>
          <button
            type="button"
            className="icon-btn"
            onClick={() => setImageError(null)}
            aria-label="關閉提示"
          >
            <Icon name="close" size={15} />
          </button>
        </div>
      )}

      <main className="writing-pane">
        {loading ? (
          <div className="writing-measure">
            <p className="field__hint">正在載入…</p>
          </div>
        ) : loadError !== null ? (
          <div className="writing-measure stack stack--md" role="alert">
            <p className="field__error">{getErrorMessage(loadError)}</p>
            <div>
              <Button variant="secondary" onClick={() => void loadInitial()}>
                重試
              </Button>
            </div>
          </div>
        ) : active ? (
          <div className="writing-measure">
            <div className="entry-dateline">
              {formatEntryDateLine(active.localDate, active.createdAt, active.tzOffsetMinutes)}
            </div>
            <input
              type="text"
              className="entry-title-input"
              value={active.title}
              maxLength={TITLE_MAX_LENGTH}
              placeholder="篇名"
              aria-label="篇名"
              onCompositionStart={() => {
                titleComposingRef.current = true;
                const currentBody = editorRef.current?.getBody() ?? active.body;
                controllerRef.current?.schedule({ title: active.title, body: currentBody }, true);
              }}
              onCompositionEnd={(e) => {
                titleComposingRef.current = false;
                handleTitleChange(e.currentTarget.value, false);
              }}
              onChange={(e) => {
                const isComposing =
                  titleComposingRef.current || Boolean((e.nativeEvent as InputEvent).isComposing);
                handleTitleChange(e.target.value, isComposing);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing && !titleComposingRef.current) {
                  e.preventDefault();
                  editorRef.current?.focus();
                }
              }}
            />
            <EntryEditor
              ref={editorRef}
              entryKey={active.editorKey}
              initialBody={active.body}
              getOriginController={() => controllerRef.current}
              onChange={handleBodyChange}
              onImageError={setImageError}
              onLateImageForOtherEntry={handleLateImageForOtherEntry}
              autoFocus={active.id === null}
            />
          </div>
        ) : null}
      </main>

      <SettingsDialog
        open={settingsOpen}
        vaultPath={vaultPath}
        onClose={() => setSettingsOpen(false)}
      />
    </div>
  );
}
