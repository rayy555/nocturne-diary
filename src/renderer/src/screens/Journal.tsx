import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { TITLE_MAX_LENGTH } from '@shared/constants';
import type { EntryId, EntryMoment, LocalDate } from '@shared/entry';
import { momentToCreatedAt } from '@shared/entry-moment';
import { err, ok, type Result } from '@shared/result';
import { DEFAULT_APP_SETTINGS, type SidebarView } from '@shared/session';
import { Button } from '../components/Button';
import { Dialog } from '../components/Dialog';
import { Icon } from '../components/Icon';
import { Wallpaper } from '../components/Wallpaper';
import { AutosaveController } from '../editor/autosave';
import { EntryEditor, type EntryEditorHandle } from '../editor/EntryEditor';
import { getMediaUrl, isSidebarOverlay, setWallpaperMode } from '../lib/appearance';
import { groupEntriesByLocalDate } from '../lib/dates';
import { getErrorMessage } from '../lib/error-messages';
import { Sidebar, SIDEBAR_TABS } from '../sidebar/Sidebar';
import { useJournalStore } from '../state/journal-store';
import { useSessionStore } from '../state/session-store';
import { EntryHeader, type SaveIndicator } from './EntryHeader';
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

  const settings = useSessionStore((s) => s.settings) ?? DEFAULT_APP_SETTINGS;
  const updateSettings = useSessionStore((s) => s.updateSettings);

  const sidebarOpen = settings.sidebarOpen;
  // 解鎖才會掛載這個畫面，因此初始值就是「解鎖後預設檢視」；之後改設定不影響目前的檢視
  const [sidebarView, setSidebarView] = useState<SidebarView>(settings.defaultView);

  const [focusMode, setFocusMode] = useState(false);
  const [focusTopbarVisible, setFocusTopbarVisible] = useState(false);
  /** 鑑賞模式：只留下桌布與立繪。介面只是淡出，編輯器一直都在。 */
  const [uiHidden, setUiHidden] = useState(false);
  /** 讀不出來的背景或立繪檔名；換成別的檔案後就不再相符。 */
  const [brokenMedia, setBrokenMedia] = useState<ReadonlySet<string>>(new Set());
  const [searchQuery, setSearchQuery] = useState('');
  const [searchFocusRequest, setSearchFocusRequest] = useState(0);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<{
    id: EntryId;
    editorKey: string;
    starred: boolean;
  } | null>(null);
  const [favoriteDeleteConfirmed, setFavoriteDeleteConfirmed] = useState(false);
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
  const galleryRef = useRef<HTMLButtonElement | null>(null);
  const focusBeforeGalleryRef = useRef<HTMLElement | null>(null);

  const isUsable = (media: typeof settings.wallpaper) =>
    media !== null && !brokenMedia.has(media.fileName);
  const wallpaper = isUsable(settings.wallpaper) ? settings.wallpaper : null;
  const portrait = isUsable(settings.portrait) ? settings.portrait : null;
  const hasWallpaper = wallpaper !== null;

  const deleteDialogOpen = deleteTarget !== null;
  const guardFavoriteDelete = deleteTarget?.starred === true && settings.confirmFavoriteDelete;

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
      initialContent: { title: string; body: string; starred: boolean },
      boundEditorKey: string,
    ): AutosaveController => {
      const controller = new AutosaveController({
        api: window.nocturne.entries,
        entryId,
        revision,
        localDate,
        initialContent: { title: initialContent.title, body: initialContent.body },
        initialStarred: initialContent.starred,
        onStatusChange: (status, errCode) => setSaveStatus(status, errCode),
        onSaved: (res) =>
          applySavedEntry(res.entry, boundEditorKey, controller.getPendingMoment() !== null),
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
      { title: active.title, body: active.body, starred: active.starred },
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

  // 毛玻璃只在解鎖後的主畫面啟用；卸載（上鎖）時立即移除
  useLayoutEffect(() => {
    setWallpaperMode(hasWallpaper);
    return () => setWallpaperMode(false);
  }, [hasWallpaper]);

  const reportBrokenMedia = useCallback(
    (fileName: string, message: string) => {
      setBrokenMedia((prev) => new Set(prev).add(fileName));
      setImageError(message);
    },
    [setImageError],
  );

  const enterGallery = useCallback(() => {
    const focused = document.activeElement;
    focusBeforeGalleryRef.current =
      focused instanceof HTMLElement && focused.closest('.writing-pane') ? focused : null;
    setMoreMenuOpen(false);
    setUiHidden(true);
  }, []);
  const leaveGallery = useCallback(() => setUiHidden(false), []);

  // 介面淡出時是 inert，不會把字打進看不見的編輯器；恢復後把焦點還給原本的位置
  useEffect(() => {
    if (!uiHidden) return;
    galleryRef.current?.focus();
    return () => {
      const target = focusBeforeGalleryRef.current;
      if (target?.isConnected) target.focus({ preventScroll: true });
      else editorRef.current?.focus();
    };
  }, [uiHidden]);

  // 換主題、字體或字級只改 CSS 變數；編輯器保留原狀，只需重新量測行高
  useEffect(() => {
    const frame = requestAnimationFrame(() => editorRef.current?.requestMeasure());
    return () => cancelAnimationFrame(frame);
  }, [settings.theme, settings.fontFamily, settings.fontSize, hasWallpaper]);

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
      setSidebarView(view);
      if (!(useSessionStore.getState().settings?.sidebarOpen ?? true)) {
        void updateSettings({ sidebarOpen: true });
      }
    },
    [updateSettings],
  );

  const handleToggleStar = useCallback(() => {
    const current = useJournalStore.getState().active;
    const controller = controllerRef.current;
    if (!current || !controller) return;
    const starred = !current.starred;
    updateActiveDraft({ starred });
    controller.setStarred(starred);
  }, [updateActiveDraft]);

  /** 改日期或時間；與尚未存妥的文字走同一條佇列，時間軸與日曆在存好後重新分組。 */
  const handleChangeMoment = useCallback(
    (moment: EntryMoment) => {
      const current = useJournalStore.getState().active;
      const controller = controllerRef.current;
      if (!current || !controller) return;
      updateActiveDraft({
        localDate: moment.localDate,
        createdAt: momentToCreatedAt(moment, current.tzOffsetMinutes, current.createdAt),
      });
      controller.setMoment(moment);
    },
    [updateActiveDraft],
  );

  const handleInsertImage = useCallback(() => {
    void editorRef.current?.pickImages();
  }, []);

  // 上鎖與關閉前的 flush 合約：衝突草稿另存新篇，且無論成功或失敗都必須回報 flushComplete（A3）
  useEffect(() => {
    return window.nocturne.session.onFlushRequested((req) => {
      void (async () => {
        try {
          await Promise.all([
            controllerRef.current?.flushForLockOrQuit(),
            useSessionStore.getState().flushSettings(),
          ]);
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
    const isComposing = (e: KeyboardEvent) =>
      e.isComposing || titleComposingRef.current || (editorRef.current?.isComposing() ?? false);
    const handleKeyDown = (e: KeyboardEvent) => {
      const isGalleryShortcut =
        (e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey && e.key.toLowerCase() === 'h';
      // 鑑賞模式中介面看不見，除了恢復以外的快捷鍵都不作用
      if (uiHidden) {
        if (e.key === 'Escape' || isGalleryShortcut) {
          e.preventDefault();
          if (!e.repeat) leaveGallery();
        } else if (e.ctrlKey || e.metaKey) {
          e.preventDefault();
        }
        return;
      }

      // Esc 離開專注模式（輸入法組字中或開啟對話框時除外）
      if (e.key === 'Escape') {
        if (moreMenuOpen) {
          setMoreMenuOpen(false);
          return;
        }
        if (focusMode && !settingsOpen && !deleteDialogOpen && !isComposing(e)) {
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

      if (isGalleryShortcut) {
        // 介面會變成 inert 並失去焦點，組到一半的字會被打斷
        if (isComposing(e)) return;
        e.preventDefault();
        if (hasWallpaper && !e.repeat) enterGallery();
        return;
      }

      if (e.shiftKey && key === 'i') {
        e.preventDefault();
        if (!e.repeat) handleInsertImage();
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
      } else if (key === 'd') {
        e.preventDefault();
        if (!e.repeat) handleToggleStar();
      } else {
        const tab = SIDEBAR_TABS.find((item) => item.key === key);
        if (tab) {
          e.preventDefault();
          if (focusMode) setFocusMode(false);
          handleChangeSidebarView(tab.view);
        }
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
    uiHidden,
    hasWallpaper,
    enterGallery,
    leaveGallery,
    handleCreateToday,
    handleOpenSearch,
    handleToggleSidebar,
    handleChangeSidebarView,
    handleToggleStar,
    handleInsertImage,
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
    if (guardFavoriteDelete && !favoriteDeleteConfirmed) return;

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
            {
              ...lastSavedContent,
              starred: currentController?.getSavedStarred() ?? currentActive.starred,
            },
            targetEditorKey,
          );
          rebuilt.schedule(snapshotDraft, false);
          rebuilt.setStarred(currentActive.starred);
          const pendingMoment = currentController?.getPendingMoment();
          if (pendingMoment) rebuilt.setMoment(pendingMoment);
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
      const pendingMoment = controllerRef.current?.getPendingMoment();
      const res = await window.nocturne.entries.create({
        localDate: active.localDate,
        ...(pendingMoment ? { moment: pendingMoment } : {}),
        title: active.title,
        body,
        ...(active.starred ? { starred: true } : {}),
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

  const saveWarning =
    saveStatus === 'pending'
      ? '磁碟無法寫入，持續重試中'
      : saveStatus === 'error' && saveErrorCode
        ? getErrorMessage(saveErrorCode)
        : null;
  const saveIndicator: SaveIndicator | null =
    saveWarning !== null || saveStatus === 'conflict'
      ? { tone: 'warn', label: '尚未存妥' }
      : showSavingLabel
        ? { tone: 'saving', label: '儲存中…' }
        : saveStatus === 'saved'
          ? { tone: 'saved', label: '已儲存' }
          : null;
  // 存檔有問題時頂列一定看得到，不因專注模式而隱藏
  const topbarVisible = focusTopbarVisible || moreMenuOpen || saveWarning !== null;

  return (
    <div
      className={[
        'journal-shell',
        focusMode ? 'journal-shell--focus' : '',
        uiHidden ? 'journal-shell--gallery' : '',
      ]
        .filter(Boolean)
        .join(' ')}
      onMouseMove={(e) => {
        if (!focusMode) return;
        const inTopZone = e.clientY <= 48;
        if (inTopZone !== focusTopbarVisible) {
          setFocusTopbarVisible(inTopZone);
        }
      }}
    >
      {wallpaper && (
        <Wallpaper
          media={wallpaper}
          parallax={settings.wallpaperParallax}
          onError={() => {
            setUiHidden(false);
            reportBrokenMedia(
              wallpaper.fileName,
              '無法顯示自訂背景，可能是不支援的影片編碼。請到「設定 → 外觀」更換。',
            );
          }}
        />
      )}

      <Sidebar
        open={!focusMode && sidebarOpen}
        concealed={uiHidden}
        view={sidebarView}
        pinFavorites={settings.pinFavorites}
        entries={entries}
        activeEntryId={active?.id ?? null}
        unreadableCount={unreadableCount}
        onChangeView={handleChangeSidebarView}
        onSearchAll={() => setSidebarView('timeline')}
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

      <div className="journal-main" inert={uiHidden}>
        {portrait && (
          <img
            className="portrait"
            src={getMediaUrl(portrait)}
            alt=""
            aria-hidden="true"
            draggable={false}
            onError={() =>
              reportBrokenMedia(
                portrait.fileName,
                '無法顯示角落立繪。請到「設定 → 外觀」更換。',
              )
            }
          />
        )}
        <header
          className={`topbar${focusMode ? ' topbar--focus' : ''}${focusMode && topbarVisible ? ' topbar--focus-visible' : ''}`}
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
            {saveWarning !== null && (
              <span className="save-warning" role="alert">
                {saveWarning}
              </span>
            )}
          </div>
          <div className="topbar__right">
            {active && (
              <>
                <button
                  type="button"
                  className="icon-btn"
                  // 用滑鼠點時不奪走編輯器焦點，游標與正在組的字都留在原處
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={handleInsertImage}
                  aria-label="插入圖片"
                  title="插入圖片（Ctrl+Shift+I）"
                >
                  <Icon name="image" size={17} />
                </button>
                <button
                  type="button"
                  className={`star-btn${active.starred ? ' star-btn--on' : ''}`}
                  aria-pressed={active.starred}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={handleToggleStar}
                  title={active.starred ? '取消珍藏（Ctrl+D）' : '珍藏這篇（Ctrl+D）'}
                >
                  <Icon name={active.starred ? 'starFilled' : 'star'} size={16} />
                  <span>{active.starred ? '已珍藏' : '珍藏'}</span>
                </button>
              </>
            )}
            <button
              type="button"
              className={`icon-btn${focusMode ? ' icon-btn--active' : ''}`}
              onClick={() => {
                setFocusMode((prev) => !prev);
                setFocusTopbarVisible(false);
              }}
              aria-label={focusMode ? '離開專注模式' : '專注模式'}
              title={focusMode ? '離開專注模式（Esc）' : '專注模式（Ctrl+Shift+F）'}
            >
              <Icon name="focus" size={17} />
            </button>
            {hasWallpaper && (
              <button
                type="button"
                className="icon-btn"
                onMouseDown={(e) => e.preventDefault()}
                onClick={enterGallery}
                aria-label="隱藏介面（鑑賞桌布）"
                title="隱藏介面（鑑賞桌布，Ctrl+Shift+H）"
              >
                <Icon name="gallery" size={17} />
              </button>
            )}
            {active && (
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
                      className="more-menu__item"
                      onClick={() => {
                        setMoreMenuOpen(false);
                        handleInsertImage();
                      }}
                    >
                      <Icon name="image" size={15} />
                      <span>插入圖片</span>
                      <kbd className="more-menu__kbd">Ctrl Shift I</kbd>
                    </button>
                    {canDeleteCurrent && (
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
                            setFavoriteDeleteConfirmed(false);
                            setDeleteTarget({
                              id,
                              editorKey: current.editorKey,
                              starred: current.starred,
                            });
                          }
                        }}
                      >
                        <Icon name="trash" size={15} />
                        <span>刪除這篇</span>
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}
            <button
              type="button"
              className="icon-btn"
              onClick={handleLock}
              aria-label="上鎖"
              title="上鎖（Ctrl+L）"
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
              <EntryHeader
                key={active.editorKey}
                localDate={active.localDate}
                createdAt={active.createdAt}
                tzOffsetMinutes={active.tzOffsetMinutes}
                body={active.body}
                save={saveIndicator}
                onChangeMoment={handleChangeMoment}
              />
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

      {uiHidden && (
        <button
          ref={galleryRef}
          type="button"
          className="gallery-exit"
          aria-label="顯示介面"
          onClick={leaveGallery}
        >
          <span className="gallery-exit__hint">點一下或按 Esc 回到日記</span>
        </button>
      )}

      <SettingsDialog
        open={settingsOpen}
        vaultPath={vaultPath}
        onClose={() => setSettingsOpen(false)}
      />

      <Dialog
        open={deleteDialogOpen}
        title={guardFavoriteDelete ? '刪除珍藏的日記' : '刪除這篇日記'}
        onClose={() => {
          if (!deleting) setDeleteTarget(null);
        }}
      >
        <div className="stack stack--md">
          {guardFavoriteDelete && (
            <p className="favorite-warning">
              <Icon name="starFilled" size={15} />
              <span>這是你珍藏的日記。</span>
            </p>
          )}
          <p className="card__desc">刪除後無法復原。只用在這篇的圖片也會一併刪除。</p>
          {guardFavoriteDelete && (
            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={favoriteDeleteConfirmed}
                disabled={deleting}
                onChange={(e) => setFavoriteDeleteConfirmed(e.target.checked)}
              />
              <span>我確定要刪除這篇珍藏的日記</span>
            </label>
          )}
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
              disabled={deleting || (guardFavoriteDelete && !favoriteDeleteConfirmed)}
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
