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
      const view = viewRef.current;
      if (!view) return;
      const docEnd = view.state.doc.length;
      const snippet = formatImageMarkdown(view.state.doc.toString(), docEnd, imageUrl);
      view.dispatch({
        changes: { from: docEnd, to: docEnd, insert: snippet },
      });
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
    const deferredInserts: Array<{ placeholderId: string; url: string }> = [];

    const applyImageInsert = (view: EditorView, placeholderId: string, url: string): void => {
      const mappedPos = getPlaceholderPosition(view.state, placeholderId) ?? view.state.doc.length;
      const snippet = formatImageMarkdown(view.state.doc.toString(), mappedPos, url);
      const sel = view.state.selection.main;
      // 只有游標仍停留在佔位處時才移到圖片後方；移走則自然映射不搶游標（A8）
      const cursorAtPlaceholder = sel.empty && sel.head === mappedPos;
      view.dispatch({
        changes: { from: mappedPos, to: mappedPos, insert: snippet },
        effects: removeImagePlaceholderEffect.of(placeholderId),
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

    const handleImageFiles = (view: EditorView, files: File[], dropPos?: number): void => {
      const imageFiles = files.filter((f) => f.type.startsWith('image/'));
      if (imageFiles.length === 0) return;

      const originKey = entryKey;
      // 記住貼上當下的 controller 參照，圖片完成時再向它詢問 id（支援空白稿中途存檔後切篇，B8）
      const originController = callbacksRef.current.getOriginController();
      const basePos = dropPos ?? view.state.selection.main.head;

      for (const file of imageFiles) {
        const placeholderId = `ph-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
        view.dispatch({
          effects: addImagePlaceholderEffect.of({ id: placeholderId, pos: basePos }),
        });

        void (async () => {
          try {
            const encoded = await encodeImageToWebp(file);
            const res = await window.nocturne.assets.importImage(encoded);
            if (!res.ok) {
              throw new ImageImportError(getErrorMessage(res.error.code));
            }

            if (!unmounted && activeKeyRef.current === originKey && viewRef.current === view) {
              if (view.composing) {
                deferredInserts.push({ placeholderId, url: res.value.url });
              } else {
                applyImageInsert(view, placeholderId, res.value.url);
              }
            } else {
              const resolvedOriginId = originController?.getEntryId() ?? null;
              if (resolvedOriginId !== null) {
                callbacksRef.current.onLateImageForOtherEntry?.(resolvedOriginId, res.value.url);
              }
            }
          } catch (err) {
            if (!unmounted && activeKeyRef.current === originKey && viewRef.current === view) {
              view.dispatch({
                effects: removeImagePlaceholderEffect.of(placeholderId),
              });
            }
            callbacksRef.current.onImageError(
              err instanceof ImageImportError ? err.message : '圖片匯入失敗，請稍後再試',
            );
          }
        })();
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
              handleImageFiles(view, imageFiles);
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
              handleImageFiles(view, imageFiles, pos);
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

    if (autoFocus) {
      view.focus();
    }

    return () => {
      unmounted = true;
      deferredInserts.length = 0;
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
