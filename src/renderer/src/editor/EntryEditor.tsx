import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { markdown, markdownKeymap } from '@codemirror/lang-markdown';
import { EditorState } from '@codemirror/state';
import { EditorView, keymap, placeholder } from '@codemirror/view';
import { GFM } from '@lezer/markdown';
import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react';
import type { EntryId } from '@shared/entry';
import { getErrorMessage } from '../lib/error-messages';
import type { AutosaveController } from './autosave';
import { encodeImageToWebp, ImageImportError } from './image-import';
import {
  addImagePlaceholderEffect,
  compositionEndEffect,
  getPlaceholderPosition,
  imageBlockExtensions,
  isAllowedExternalUrl,
  livePreviewPlugin,
  removeImagePlaceholderEffect,
} from './live-preview/decorations';
import { nocturneEditorTheme } from './live-preview/theme';

export interface EntryEditorHandle {
  focus(): void;
  getBody(): string;
  appendImage(imageUrl: string): void;
  isComposing(): boolean;
  /** 開啟系統選圖對話框，選取的圖片與貼上、拖放走同一條匯入流程。 */
  pickImages(): Promise<void>;
  /** 字體或字級改變後重新量測行高；不重建 EditorState。 */
  requestMeasure(): void;
}

export interface EntryEditorProps {
  /** 每次切換篇目時變動，確保重建全新的 EditorState，復原歷史絕不跨篇。 */
  entryKey: string;
  initialBody: string;
  getOriginController(): AutosaveController | null;
  onChange(body: string, isComposing: boolean): void;
  onImageError(message: string): void;
  onLateImageForOtherEntry?: (entryId: EntryId, imageUrl: string) => void;
  autoFocus?: boolean;
}

interface ImageSource {
  name: string;
  load(): Blob | Promise<Blob>;
}

interface ImageFailure {
  name: string;
  message: string;
}

/** 同時處理的張數；選很多張大圖時，記憶體裡最多只有這幾張原始檔。 */
const IMAGE_CONCURRENCY = 3;
const MAX_LISTED_FAILURES = 3;

function describeFailures(failures: readonly ImageFailure[], total: number): string {
  if (total === 1) return failures[0]!.message;
  const listed = failures
    .slice(0, MAX_LISTED_FAILURES)
    .map((f) => `「${f.name}」${f.message}`)
    .join('；');
  const more = failures.length > MAX_LISTED_FAILURES ? '；其餘從略' : '';
  return `有 ${failures.length} 張圖片沒有插入：${listed}${more}`;
}

function wrapSelection(view: EditorView, marker: string): boolean {
  const { from, to } = view.state.selection.main;
  const selected = view.state.doc.sliceString(from, to);
  view.dispatch({
    changes: { from, to, insert: `${marker}${selected}${marker}` },
    selection: {
      anchor: from + marker.length,
      head: to + marker.length,
    },
  });
  return true;
}

function formatImageMarkdown(docText: string, pos: number, url: string): string {
  const before = pos > 0 ? docText[pos - 1] : '';
  const after = pos < docText.length ? docText[pos] : '';
  const prefix = pos === 0 || before === '\n' ? '' : '\n';
  const suffix = after === '\n' ? '' : '\n';
  return `${prefix}![](${url})${suffix}`;
}

export const EntryEditor = forwardRef<EntryEditorHandle, EntryEditorProps>(function EntryEditor(
  {
    entryKey,
    initialBody,
    getOriginController,
    onChange,
    onImageError,
    onLateImageForOtherEntry,
    autoFocus = false,
  },
  ref,
) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const activeKeyRef = useRef(entryKey);
  const pickingRef = useRef(false);
  /** 需要目前 EditorView 狀態的操作，由下方 effect 提供。 */
  const actionsRef = useRef<{ appendImage(url: string): void; pickImages(): Promise<void> } | null>(
    null,
  );

  // 用 ref 持有最新回呼，避免不必要的 EditorView 重建
  const callbacksRef = useRef({
    getOriginController,
    onChange,
    onImageError,
    onLateImageForOtherEntry,
  });
  callbacksRef.current = {
    getOriginController,
    onChange,
    onImageError,
    onLateImageForOtherEntry,
  };

  useImperativeHandle(ref, () => ({
    focus() {
      viewRef.current?.focus();
    },
    getBody() {
      return viewRef.current?.state.doc.toString() ?? '';
    },
    appendImage(imageUrl: string) {
      actionsRef.current?.appendImage(imageUrl);
    },
    async pickImages() {
      await actionsRef.current?.pickImages();
    },
    isComposing() {
      return viewRef.current?.composing ?? false;
    },
    requestMeasure() {
      viewRef.current?.requestMeasure();
    },
  }));

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    activeKeyRef.current = entryKey;
    let unmounted = false;
    /** 組字期間完成的圖片插入延至 compositionend 後再套用（A8）。 */
    const deferredInserts: Array<{
      /** null 表示從其他篇寫回，插入文末。 */
      placeholderId: string | null;
      url: string;
      originController: AutosaveController | null;
    }> = [];
    /** 從未點進內文時，游標其實停在開頭；選圖插入應接在文末。 */
    let everFocused = false;

    const applyImageInsert = (
      view: EditorView,
      placeholderId: string | null,
      url: string,
    ): void => {
      const mappedPos =
        (placeholderId !== null ? getPlaceholderPosition(view.state, placeholderId) : null) ??
        view.state.doc.length;
      const snippet = formatImageMarkdown(view.state.doc.toString(), mappedPos, url);
      const sel = view.state.selection.main;
      // 只有游標仍停留在佔位處時才移到圖片後方；移走則自然映射不搶游標（A8）
      const cursorAtPlaceholder = placeholderId !== null && sel.empty && sel.head === mappedPos;
      view.dispatch({
        changes: { from: mappedPos, to: mappedPos, insert: snippet },
        ...(placeholderId !== null
          ? { effects: removeImagePlaceholderEffect.of(placeholderId) }
          : {}),
        ...(cursorAtPlaceholder ? { selection: { anchor: mappedPos + snippet.length } } : {}),
      });
    };

    const flushDeferredInserts = (view: EditorView): void => {
      if (deferredInserts.length === 0) return;
      const batch = deferredInserts.splice(0, deferredInserts.length);
      for (const item of batch) {
        applyImageInsert(view, item.placeholderId, item.url);
      }
    };

    /** 組字中，或還有更早的圖片在等組字結束時，一律排到後面，順序才不會顛倒。 */
    const insertOrDefer = (
      view: EditorView,
      placeholderId: string | null,
      url: string,
      originController: AutosaveController | null,
    ): void => {
      if (view.composing || deferredInserts.length > 0) {
        deferredInserts.push({ placeholderId, url, originController });
      } else {
        applyImageInsert(view, placeholderId, url);
      }
    };

    /** 貼上、拖放與選圖對話框共用的匯入流程。 */
    const importImages = (
      view: EditorView,
      sources: readonly ImageSource[],
      originController: AutosaveController | null,
      basePos: number,
    ): void => {
      const originKey = entryKey;
      const isOriginOpen = (): boolean =>
        !unmounted && activeKeyRef.current === originKey && viewRef.current === view;

      const jobs = sources.map((source) => ({
        source,
        placeholderId: `ph-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      }));
      if (isOriginOpen()) {
        view.dispatch({
          effects: jobs.map((job) =>
            addImagePlaceholderEffect.of({ id: job.placeholderId, pos: basePos }),
          ),
        });
      }

      const failures: Array<ImageFailure | undefined> = [];

      const run = async (
        { source, placeholderId }: (typeof jobs)[number],
        index: number,
        previous: Promise<void>,
      ): Promise<void> => {
        try {
          const loaded = source.load();
          const encoded = await encodeImageToWebp(loaded instanceof Blob ? loaded : await loaded);
          const res = await window.nocturne.assets.importImage(encoded);
          if (!res.ok) {
            throw new ImageImportError(getErrorMessage(res.error.code));
          }
          // 寫回原篇是逐張接在文末，必須等前一張先寫；仍在原篇時由佔位決定順序，不必等
          if (!isOriginOpen()) await previous;

          if (isOriginOpen()) {
            insertOrDefer(view, placeholderId, res.value.url, originController);
            return;
          }
          const originId = originController?.getEntryId() ?? null;
          if (originId === null) {
            throw new ImageImportError('原本的空白日記沒有存檔，圖片沒有插入');
          }
          callbacksRef.current.onLateImageForOtherEntry?.(originId, res.value.url);
        } catch (err) {
          if (isOriginOpen()) {
            view.dispatch({ effects: removeImagePlaceholderEffect.of(placeholderId) });
          }
          failures[index] = {
            name: source.name,
            message: err instanceof ImageImportError ? err.message : '圖片匯入失敗，請稍後再試',
          };
        }
      };

      void (async () => {
        const done: Promise<void>[] = [];
        for (const [index, job] of jobs.entries()) {
          if (index >= IMAGE_CONCURRENCY) await done[index - IMAGE_CONCURRENCY];
          done.push(run(job, index, done[index - 1] ?? Promise.resolve()));
        }
        await Promise.all(done);
        const failed = failures.filter((f) => f !== undefined);
        if (failed.length > 0) {
          callbacksRef.current.onImageError(describeFailures(failed, jobs.length));
        }
      })();
    };

    const importFiles = (view: EditorView, files: readonly File[], pos: number): void => {
      importImages(
        view,
        files.map((file) => ({ name: file.name, load: () => file })),
        // 記住當下的 controller，圖片完成時再向它詢問 id（支援空白稿中途存檔後切篇，B8）
        callbacksRef.current.getOriginController(),
        pos,
      );
    };

    const pickImages = async (view: EditorView): Promise<void> => {
      if (pickingRef.current) return;
      pickingRef.current = true;
      // 對話框開著時，先前點選的另一篇可能剛好載入完成；圖片仍屬於按下按鈕時的這一篇
      const originController = callbacksRef.current.getOriginController();
      try {
        const res = await window.nocturne.assets.pickImages();
        if (!res.ok) {
          if (res.error.code !== 'BUSY' && res.error.code !== 'LOCKED') {
            callbacksRef.current.onImageError(getErrorMessage(res.error.code));
          }
          return;
        }
        if (!unmounted) {
          if (!everFocused) {
            view.dispatch({ selection: { anchor: view.state.doc.length } });
          }
          // 焦點在按鈕上時交還內文；正在寫篇名則不打擾
          if (!(document.activeElement instanceof HTMLInputElement)) view.focus();
        }
        if (res.value.length === 0) return;
        importImages(
          view,
          res.value.map(({ pickId, name }) => ({
            name,
            load: async () => {
              const file = await window.nocturne.assets.readPickedImage(pickId);
              if (!file.ok) throw new ImageImportError(getErrorMessage(file.error.code));
              return new Blob([new Uint8Array(file.value)]);
            },
          })),
          originController,
          view.state.selection.main.head,
        );
      } finally {
        pickingRef.current = false;
      }
    };

    const state = EditorState.create({
      doc: initialBody,
      extensions: [
        history(),
        markdown({ extensions: [GFM] }),
        keymap.of([
          { key: 'Mod-b', run: (v) => wrapSelection(v, '**') },
          { key: 'Mod-i', run: (v) => wrapSelection(v, '*') },
          ...markdownKeymap,
          ...defaultKeymap,
          ...historyKeymap,
        ]),
        EditorView.lineWrapping,
        placeholder('寫下今晚的想法…'),
        livePreviewPlugin,
        imageBlockExtensions,
        nocturneEditorTheme,
        EditorView.updateListener.of((update) => {
          if (update.docChanged) {
            callbacksRef.current.onChange(update.state.doc.toString(), update.view.composing);
          }
        }),
        EditorView.domEventHandlers({
          focus() {
            everFocused = true;
            return false;
          },
          compositionstart(_event, view) {
            // 通知 autosave 立即暫停 5 秒上限計時器（B1）
            callbacksRef.current.onChange(view.state.doc.toString(), true);
            return false;
          },
          compositionend(_event, view) {
            // 組字結束：先補插延後的圖片，再通知 autosave 並以專用 effect 重建 decoration（A6、A8）
            requestAnimationFrame(() => {
              // 連續輸入時下一次組字可能已經開始，留給它結束時再處理
              if (!unmounted && viewRef.current === view && !view.composing) {
                flushDeferredInserts(view);
                callbacksRef.current.onChange(view.state.doc.toString(), false);
                view.dispatch({ effects: compositionEndEffect.of(null) });
              }
            });
            return false;
          },
          paste(event, view) {
            const clipboardFiles = Array.from(event.clipboardData?.files ?? []);
            const imageFiles = clipboardFiles.filter((f) => f.type.startsWith('image/'));
            if (imageFiles.length > 0) {
              event.preventDefault();
              importFiles(view, imageFiles, view.state.selection.main.head);
              return true;
            }
            return false;
          },
          drop(event, view) {
            const droppedFiles = Array.from(event.dataTransfer?.files ?? []);
            const imageFiles = droppedFiles.filter((f) => f.type.startsWith('image/'));
            if (imageFiles.length > 0) {
              event.preventDefault();
              const pos =
                view.posAtCoords({ x: event.clientX, y: event.clientY }) ??
                view.state.selection.main.head;
              importFiles(view, imageFiles, pos);
              return true;
            }
            return false;
          },
          click(event) {
            if (!event.ctrlKey && !event.metaKey) return false;
            const target = event.target as HTMLElement | null;
            const linkEl = target?.closest<HTMLElement>('.cm-md-link[data-href]');
            const href = linkEl?.getAttribute('data-href');
            if (href && isAllowedExternalUrl(href)) {
              event.preventDefault();
              void window.nocturne.system.openExternal(href);
              return true;
            }
            return false;
          },
        }),
      ],
    });

    const view = new EditorView({ state, parent: container });
    viewRef.current = view;
    actionsRef.current = {
      appendImage: (url) =>
        insertOrDefer(view, null, url, callbacksRef.current.getOriginController()),
      pickImages: () => pickImages(view),
    };

    if (autoFocus) {
      view.focus();
    }

    return () => {
      unmounted = true;
      // 組字中就離開這一篇：已完成的圖片改由背景寫回，不能跟著編輯器消失
      for (const { url, originController } of deferredInserts.splice(0)) {
        const originId = originController?.getEntryId() ?? null;
        if (originId !== null) callbacksRef.current.onLateImageForOtherEntry?.(originId, url);
      }
      view.destroy();
      if (viewRef.current === view) {
        viewRef.current = null;
      }
    };
    // 刻意僅在 entryKey 變更時重建 EditorState，確保復原歷史不跨篇
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entryKey]);

  return <div ref={containerRef} className="editor-host" data-testid="entry-editor" />;
});
