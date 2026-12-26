import { useCallback, useEffect, useRef, useState } from 'react';
import { TITLE_MAX_LENGTH } from '@shared/constants';
import type { EntryId, LocalDate } from '@shared/entry';
import { err, ok, type Result } from '@shared/result';
import type { SidebarView } from '@shared/session';
import { Button } from '../components/Button';
import { Dialog } from '../components/Dialog';
import { Icon } from '../components/Icon';
import { AutosaveController } from '../editor/autosave';
import { EntryEditor, type EntryEditorHandle } from '../editor/EntryEditor';
import { isSidebarOverlay } from '../lib/appearance';
import { formatEntryDateLine, groupEntriesByLocalDate } from '../lib/dates';
import { getErrorMessage } from '../lib/error-messages';
import { Sidebar } from '../sidebar/Sidebar';
import { useJournalStore } from '../state/journal-store';
import { useSessionStore } from '../state/session-store';
import { SettingsDialog } from './SettingsDialog';

interface JournalProps {
  vaultPath: string;
}

export function Journal({ vaultPath }: JournalProps) {
  const entries = useJournalStore((s) => s.entries);
  const unreadableCount = useJournalStore((s) => s.unreadableCount);
  const active = useJournalStore((s) => s.active);
  const loading = useJournalStore((s) => s.loading);
  const loadError = useJournalStore((s) => s.loadError);
  const saveStatus = useJournalStore((s) => s.saveStatus);
  const saveErrorCode = useJournalStore((s) => s.saveErrorCode);
  const imageError = useJournalStore((s) => s.imageError);
  const actionError = useJournalStore((s) => s.actionError);
  const loadInitial = useJournalStore((s) => s.loadInitial);
  const updateActiveDraft = useJournalStore((s) => s.updateActiveDraft);
  const applySavedEntry = useJournalStore((s) => s.applySavedEntry);
  const removeEntryFromList = useJournalStore((s) => s.removeEntryFromList);
  const setSaveStatus = useJournalStore((s) => s.setSaveStatus);
  const setPendingEntryIds = useJournalStore((s) => s.setPendingEntryIds);
  const setImageError = useJournalStore((s) => s.setImageError);
  const setActionError = useJournalStore((s) => s.setActionError);
  const openEntry = useJournalStore((s) => s.openEntry);
  const cancelPendingOpen = useJournalStore((s) => s.cancelPendingOpen);
  const openBlankDraft = useJournalStore((s) => s.openBlankDraft);

  const settings = useSessionStore((s) => s.settings);
  const updateSettings = useSessionStore((s) => s.updateSettings);

  const sidebarOpen = settings?.sidebarOpen ?? true;
  const sidebarView: SidebarView = settings?.sidebarView ?? 'timeline';

  const [focusMode, setFocusMode] = useState(false);
  const [focusTopbarVisible, setFocusTopbarVisible] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchFocusRequest, setSearchFocusRequest] = useState(0);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<{ id: EntryId; editorKey: string } | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [showSavingLabel, setShowSavingLabel] = useState(false);
  const [resolvingConflict, setResolvingConflict] = useState(false);
  const [conflictError, setConflictError] = useState<string | null>(null);

  const editorRef = useRef<EntryEditorHandle | null>(null);
  const controllerRef = useRef<AutosaveController | null>(null);
  const titleComposingRef = useRef(false);
  const resolvingConflictRef = useRef(false);
  const lateImageQueueRef = useRef<Promise<void>>(Promise.resolve());
  const lateImageVersionRef = useRef(0);
  const cancelDeleteBtnRef = useRef<HTMLButtonElement | null>(null);
  const moreMenuWrapRef = useRef<HTMLDivElement | null>(null);

  const deleteDialogOpen = deleteTarget !== null;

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

  const createControllerForActive = useCallback(
    (
      entryId: EntryId | null,
      revision: number,
      localDate: LocalDate,
      initialContent: { title: string; body: string },
      boundEditorKey: string,
    ): AutosaveController => {
      const controller = new AutosaveController({
        api: window.nocturne.entries,
        entryId,
        revision,
        localDate,
        initialContent,
        onStatusChange: (status, errCode) => setSaveStatus(status, errCode),
        onSaved: (res) => applySavedEntry(res.entry, boundEditorKey),
      });
      controllerRef.current = controller;
      return controller;
    },
    [applySavedEntry, setSaveStatus],
  );

  // 每篇建立獨立的 AutosaveController，回呼綁定當下的 editorKey（A4）
  useEffect(() => {
    if (!active) return;
    const boundEditorKey = active.editorKey;
    setConflictError(null);
    setMoreMenuOpen(false);
    resolvingConflictRef.current = false;
    setResolvingConflict(false);

    const controller = createControllerForActive(
      active.id,
      active.revision,
      active.localDate,
      { title: active.title, body: active.body },
      boundEditorKey,
    );
    return () => {
      controller.cancel();
      if (controllerRef.current === controller) {
        controllerRef.current = null;
      }
    };
    // 僅在切換篇目（editorKey 改變）時重建 controller
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active?.editorKey]);

  // 刪除對話框開啟時，預設焦點在「取消」（SPEC §4.3）
  useEffect(() => {
    if (deleteDialogOpen) {
      requestAnimationFrame(() => cancelDeleteBtnRef.current?.focus());
    }
  }, [deleteDialogOpen]);

  // 點選「更多」選單以外的地方時自動關閉選單（B6）
  useEffect(() => {
    if (!moreMenuOpen) return;
    const handleOutside = (event: Event) => {
      const target = event.target as Node | null;
      if (target && !moreMenuWrapRef.current?.contains(target)) {
        setMoreMenuOpen(false);
      }
    };
    document.addEventListener('pointerdown', handleOutside, true);
    document.addEventListener('mousedown', handleOutside, true);
    return () => {
      document.removeEventListener('pointerdown', handleOutside, true);
      document.removeEventListener('mousedown', handleOutside, true);
    };
  }, [moreMenuOpen]);

  // 磁碟恢復、背景重試寫回後立即更新提示，不必等下一次儲存
  useEffect(() => {
    return window.nocturne.entries.onPendingWritesChanged(({ pendingEntryIds }) => {
      setPendingEntryIds(pendingEntryIds);
      const store = useJournalStore.getState();
      const activeId = controllerRef.current?.getEntryId() ?? store.active?.id ?? null;
      if (store.saveStatus === 'pending' && activeId !== null && !pendingEntryIds.includes(activeId)) {
        controllerRef.current?.markDurable();
        setSaveStatus('saved');
      }
    });
  }, [setPendingEntryIds, setSaveStatus]);

  // 從按鈕進入專注模式時焦點仍在頂列，頂列會因此一直顯示；把焦點交給編輯器，可以直接開始寫
  useEffect(() => {
    if (focusMode && !document.activeElement?.closest('.writing-pane')) {
      editorRef.current?.focus();
    }
  }, [focusMode]);

  // 換主題、字體或字級只改 CSS 變數；編輯器保留原狀，只需重新量測行高
  useEffect(() => {
    const frame = requestAnimationFrame(() => editorRef.current?.requestMeasure());
    return () => cancelAnimationFrame(frame);
  }, [settings?.theme, settings?.fontFamily, settings?.fontSize]);

  /** 共用「離開目前篇目」保護：先 flush，未存妥（衝突／錯誤）時留在原篇（A2）。 */
  const leaveCurrentEntry = useCallback(async (next: () => void | Promise<void>) => {
    const flushedOk = (await controllerRef.current?.flush()) ?? true;
    if (!flushedOk) return;
    await next();
  }, []);

  /** 視窗小於 900px 時側邊欄蓋住寫作區，選好要寫的篇目後自動收合。 */
  const collapseOverlaySidebar = useCallback(() => {
    if (isSidebarOverlay() && (useSessionStore.getState().settings?.sidebarOpen ?? true)) {
      void updateSettings({ sidebarOpen: false });
    }
  }, [updateSettings]);

  /** 安全切換至指定篇目：經由 leaveCurrentEntry，等待背景圖片寫回，get 期間輸入再 flush。 */
  const handleSelectEntry = useCallback(
    (id: EntryId) => {
      collapseOverlaySidebar();
      const currentId = controllerRef.current?.getEntryId() ?? useJournalStore.getState().active?.id;
      if (currentId === id) {
        // 點回目前篇目時作廢進行中的其他開篇請求（B2）
        cancelPendingOpen();
        return;
      }
      void leaveCurrentEntry(async () => {
        await openEntry(id, {
          waitBeforeGet: () => lateImageQueueRef.current,
          getLateImageVersion: () => lateImageVersionRef.current,
          flushBeforeApply: () => controllerRef.current?.flush() ?? Promise.resolve(true),
        });
      });
    },
    [cancelPendingOpen, collapseOverlaySidebar, leaveCurrentEntry, openEntry],
  );

  const handleCreateToday = useCallback(() => {
    collapseOverlaySidebar();
    void leaveCurrentEntry(() => openBlankDraft());
  }, [collapseOverlaySidebar, leaveCurrentEntry, openBlankDraft]);

  const handleCreateForDate = useCallback(
    (localDate: LocalDate) => {
      collapseOverlaySidebar();
      void leaveCurrentEntry(() => openBlankDraft(localDate));
    },
    [collapseOverlaySidebar, leaveCurrentEntry, openBlankDraft],
  );

  const handleToggleSidebar = useCallback(() => {
    const nextOpen = !(useSessionStore.getState().settings?.sidebarOpen ?? true);
    void updateSettings({ sidebarOpen: nextOpen });
  }, [updateSettings]);

  const handleOpenSearch = useCallback(() => {
    setFocusMode(false);
    setFocusTopbarVisible(false);
    if (!(useSessionStore.getState().settings?.sidebarOpen ?? true)) {
      void updateSettings({ sidebarOpen: true });
    }
    setSearchFocusRequest((n) => n + 1);
  }, [updateSettings]);

  const handleLeaveSearch = useCallback(() => {
    collapseOverlaySidebar();
    editorRef.current?.focus();
  }, [collapseOverlaySidebar]);

  const handleChangeSidebarView = useCallback(
    (view: SidebarView) => {
      setSearchQuery('');
      void updateSettings({ sidebarView: view, sidebarOpen: true });
    },
    [updateSettings],
  );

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

  // 視窗失焦與 SPEC §4.7 全域快捷鍵
  useEffect(() => {
    const handleBlur = () => {
      void controllerRef.current?.flush();
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      // Esc 離開專注模式（輸入法組字中或開啟對話框時除外）
      if (e.key === 'Escape') {
        if (moreMenuOpen) {
          setMoreMenuOpen(false);
          return;
        }
        if (
          focusMode &&
          !settingsOpen &&
          !deleteDialogOpen &&
          !e.isComposing &&
          !titleComposingRef.current &&
          !editorRef.current?.isComposing()
        ) {
          e.preventDefault();
          setFocusMode(false);
          setFocusTopbarVisible(false);
        }
        return;
      }

      const mod = e.ctrlKey || e.metaKey;
      if (!mod || e.altKey) return;
      const key = e.key.toLowerCase();

      // 設定或刪除對話框開啟時，僅保留 Ctrl+S（與主行程 Ctrl+L），封鎖其餘全域快捷鍵（A2）
      if (settingsOpen || deleteDialogOpen) {
        if (!e.shiftKey && key === 's') {
          e.preventDefault();
          void controllerRef.current?.flush();
        }
        return;
      }

      if (e.shiftKey && key === 'f') {
        e.preventDefault();
        setFocusMode((prev) => {
          const next = !prev;
          if (!next) setFocusTopbarVisible(false);
          return next;
        });
        return;
      }

      if (e.shiftKey) return;

      if (key === 's') {
        e.preventDefault();
        void controllerRef.current?.flush();
      } else if (key === ',') {
        e.preventDefault();
        setSettingsOpen(true);
      } else if (key === 'k') {
        e.preventDefault();
        handleOpenSearch();
      } else if (key === 'n') {
        e.preventDefault();
        handleCreateToday();
      } else if (key === '\\') {
        e.preventDefault();
        if (!focusMode) {
          handleToggleSidebar();
        }
      } else if (key === '1') {
        e.preventDefault();
        if (focusMode) setFocusMode(false);
        handleChangeSidebarView('timeline');
      } else if (key === '2') {
        e.preventDefault();
        if (focusMode) setFocusMode(false);
        handleChangeSidebarView('calendar');
      }
    };
    window.addEventListener('blur', handleBlur);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('blur', handleBlur);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [
    focusMode,
    settingsOpen,
    deleteDialogOpen,
    moreMenuOpen,
    handleCreateToday,
    handleOpenSearch,
    handleToggleSidebar,
    handleChangeSidebarView,
  ]);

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

  // 圖片處理完成時若使用者已切換篇目：若又回到同一篇（含剛切換、controller 尚未重建的瞬間）由目前編輯器插入文末（A4、B9）
  const writeLateImage = useCallback(
    async (entryId: EntryId, imageUrl: string): Promise<Result<void>> => {
      const activeId = controllerRef.current?.getEntryId() ?? useJournalStore.getState().active?.id;
      if (activeId === entryId && editorRef.current) {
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
      applySavedEntry(saved.value.entry);
      return ok(undefined);
    },
    [applySavedEntry],
  );

  const handleLateImageForOtherEntry = useCallback(
    (entryId: EntryId, imageUrl: string) => {
      lateImageVersionRef.current += 1;
      lateImageQueueRef.current = lateImageQueueRef.current.then(async () => {
        const res = await writeLateImage(entryId, imageUrl).catch(() => err('INTERNAL', ''));
        if (!res.ok && res.error.code !== 'NOT_FOUND') {
          setImageError('圖片無法寫回原本的日記，請重新貼上');
        }
      });
    },
    [writeLateImage, setImageError],
  );

  const handleConfirmDelete = async () => {
    if (deleting || deleteTarget === null) return;
    const currentActive = useJournalStore.getState().active;
    const currentController = controllerRef.current;
    const currentId = currentController?.getEntryId() ?? currentActive?.id ?? null;

    // 確認時若目前篇目已不是開啟確認框時鎖定的目標，關閉對話框且不刪除任何東西（A3）
    if (
      !currentActive ||
      currentActive.editorKey !== deleteTarget.editorKey ||
      currentId !== deleteTarget.id
    ) {
      setDeleteTarget(null);
      return;
    }

    const targetId = deleteTarget.id;
    const targetEditorKey = deleteTarget.editorKey;
    const lastSavedContent = currentController?.getLastSaved() ?? {
      title: currentActive.title,
      body: currentActive.body,
    };

    setDeleting(true);
    setActionError(null);
    const snapshotDraft = {
      title: currentActive.title,
      body: editorRef.current?.getBody() ?? currentActive.body,
    };

    try {
      // 刪除前先取消並等待進行中的自動儲存，防止舊儲存復活已刪日記
      await currentController?.cancelAndWait();

      // 依時間軸（localDate 分組）順序決定相鄰篇（B1）
      const timelineOrdered = groupEntriesByLocalDate(useJournalStore.getState().entries).flatMap(
        (g) => g.entries,
      );
      const idx = timelineOrdered.findIndex((e) => e.id === targetId);
      const adjacent =
        idx >= 0 ? (timelineOrdered[idx + 1] ?? timelineOrdered[idx - 1] ?? null) : null;

      const delRes = await window.nocturne.entries.delete(targetId);
      if (!delRes.ok) {
        // 僅在目前仍是原本那一篇時才重建 controller，並以 lastSaved 為基準讓未存內容能繼續存檔（A1、A2）
        if (useJournalStore.getState().active?.editorKey === targetEditorKey) {
          const rebuilt = createControllerForActive(
            targetId,
            currentController?.getRevision() ?? currentActive.revision,
            currentActive.localDate,
            lastSavedContent,
            targetEditorKey,
          );
          rebuilt.schedule(snapshotDraft, false);
        }
        setActionError(delRes.error.code);
        setDeleteTarget(null);
        return;
      }

      removeEntryFromList(targetId);
      setDeleteTarget(null);

      if (adjacent) {
        const opened = await openEntry(adjacent.id, {
          waitBeforeGet: () => lateImageQueueRef.current,
          getLateImageVersion: () => lateImageVersionRef.current,
        });
        if (!opened.ok && !opened.stale) {
          openBlankDraft();
        }
      } else {
        openBlankDraft();
      }
    } finally {
      setDeleting(false);
    }
  };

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
    void window.nocturne.session.lock();
  };

  const canDeleteCurrent = (controllerRef.current?.getEntryId() ?? active?.id ?? null) !== null;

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
    <div
      className={`journal-shell${focusMode ? ' journal-shell--focus' : ''}`}
      onMouseMove={(e) => {
        if (!focusMode) return;
        const inTopZone = e.clientY <= 48;
        if (inTopZone !== focusTopbarVisible) {
          setFocusTopbarVisible(inTopZone);
        }
      }}
    >
      <Sidebar
        open={!focusMode && sidebarOpen}
        view={sidebarView}
        entries={entries}
        activeEntryId={active?.id ?? null}
        unreadableCount={unreadableCount}
        onChangeView={handleChangeSidebarView}
        onSelectEntry={handleSelectEntry}
        onCreateToday={handleCreateToday}
        onCreateForDate={handleCreateForDate}
        onOpenSettings={() => setSettingsOpen(true)}
        onCloseOverlay={() => void updateSettings({ sidebarOpen: false })}
        searchQuery={searchQuery}
        onSearchQueryChange={setSearchQuery}
        searchFocusRequest={searchFocusRequest}
        onLeaveSearch={handleLeaveSearch}
      />

      <div className="journal-main">
        <header
          className={`topbar${focusMode ? ' topbar--focus' : ''}${focusMode && (focusTopbarVisible || moreMenuOpen) ? ' topbar--focus-visible' : ''}`}
        >
          <div className="topbar__left">
            {!focusMode && (
              <button
                type="button"
                className="icon-btn"
                onClick={handleToggleSidebar}
                aria-label={sidebarOpen ? '收合側邊欄' : '展開側邊欄'}
                title={sidebarOpen ? '收合側邊欄' : '展開側邊欄'}
              >
                <Icon name="menu" size={17} />
              </button>
            )}
          </div>
          <div className="topbar__right">
            {renderSaveStatus()}
            {canDeleteCurrent && (
              <div ref={moreMenuWrapRef} className="more-menu-wrap">
                <button
                  type="button"
                  className="icon-btn"
                  aria-label="更多"
                  aria-expanded={moreMenuOpen}
                  aria-haspopup="menu"
                  title="更多"
                  onClick={() => setMoreMenuOpen((prev) => !prev)}
                >
                  <Icon name="more" size={17} />
                </button>
                {moreMenuOpen && (
                  <div className="more-menu" role="menu">
                    <button
                      type="button"
                      role="menuitem"
                      className="more-menu__item more-menu__item--danger"
                      onClick={() => {
                        setMoreMenuOpen(false);
                        const current = useJournalStore.getState().active;
                        const id = controllerRef.current?.getEntryId() ?? current?.id ?? null;
                        if (current && id !== null) {
                          // 鎖定刪除目標並作廢進行中的開篇請求（A3）
                          cancelPendingOpen();
                          setDeleteTarget({ id, editorKey: current.editorKey });
                        }
                      }}
                    >
                      <Icon name="trash" size={15} />
                      <span>刪除這篇</span>
                    </button>
                  </div>
                )}
              </div>
            )}
            <button
              type="button"
              className={`icon-btn${focusMode ? ' icon-btn--active' : ''}`}
              onClick={() => {
                setFocusMode((prev) => !prev);
                setFocusTopbarVisible(false);
              }}
              aria-label={focusMode ? '離開專注模式' : '專注模式'}
              title={focusMode ? '離開專注模式' : '專注模式'}
            >
              <Icon name="focus" size={17} />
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

        {actionError && (
          <div className="banner banner--danger" role="alert">
            <span>{getErrorMessage(actionError)}</span>
            <button
              type="button"
              className="icon-btn"
              onClick={() => setActionError(null)}
              aria-label="關閉錯誤提示"
            >
              <Icon name="close" size={15} />
            </button>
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
      </div>

      <SettingsDialog
        open={settingsOpen}
        vaultPath={vaultPath}
        onClose={() => setSettingsOpen(false)}
      />

      <Dialog
        open={deleteDialogOpen}
        title="刪除這篇日記"
        onClose={() => {
          if (!deleting) setDeleteTarget(null);
        }}
      >
        <div className="stack stack--md">
          <p className="card__desc">刪除後無法復原。只用在這篇的圖片也會一併刪除。</p>
          <div className="row row--between">
            <Button
              ref={cancelDeleteBtnRef}
              variant="secondary"
              disabled={deleting}
              onClick={() => setDeleteTarget(null)}
            >
              取消
            </Button>
            <Button
              variant="danger"
              disabled={deleting}
              onClick={() => void handleConfirmDelete()}
            >
              {deleting ? '正在刪除…' : '刪除'}
            </Button>
          </div>
        </div>
      </Dialog>
    </div>
  );
}
