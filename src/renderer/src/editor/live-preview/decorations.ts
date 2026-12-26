import { ensureSyntaxTree, syntaxTree } from '@codemirror/language';
import {
  RangeSetBuilder,
  StateEffect,
  StateField,
  type EditorState,
  type Range,
} from '@codemirror/state';
import {
  Decoration,
  EditorView,
  ViewPlugin,
  type DecorationSet,
  type ViewUpdate,
} from '@codemirror/view';
import { ASSET_HOST, ASSET_SCHEME } from '@shared/constants';
import {
  BulletWidget,
  CheckboxWidget,
  HorizontalRuleWidget,
  ImagePlaceholderWidget,
  ImageWidget,
} from './widgets';

const ASSET_IMAGE_URL_REGEX = new RegExp(
  `^${ASSET_SCHEME}://${ASSET_HOST}/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$`,
);
const ALLOWED_LINK_URL_REGEX = /^(https?:|mailto:)/i;

/** 組字結束後發送此 effect，確保 livePreviewPlugin 立即重建 decoration（A6）。 */
export const compositionEndEffect = StateEffect.define<null>();

export function isLocalAssetImageUrl(url: string): boolean {
  return ASSET_IMAGE_URL_REGEX.test(url);
}

export function isAllowedExternalUrl(url: string): boolean {
  return ALLOWED_LINK_URL_REGEX.test(url.trim());
}

function selectionTouches(state: EditorState, from: number, to: number): boolean {
  for (const range of state.selection.ranges) {
    if (range.from <= to && range.to >= from) {
      return true;
    }
  }
  return false;
}

function cursorOnLine(state: EditorState, pos: number): boolean {
  const line = state.doc.lineAt(pos);
  return selectionTouches(state, line.from, line.to);
}

function isSingleLine(state: EditorState, from: number, to: number): boolean {
  return state.doc.lineAt(from).number === state.doc.lineAt(to).number;
}

function extractImageParts(raw: string): { alt: string; url: string } | null {
  const match = /^!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)$/.exec(raw);
  if (!match) return null;
  return { alt: match[1] ?? '', url: match[2] ?? '' };
}

const hideDeco = Decoration.replace({});
const strongMark = Decoration.mark({ class: 'cm-md-strong' });
const emphasisMark = Decoration.mark({ class: 'cm-md-emphasis' });
const strikeMark = Decoration.mark({ class: 'cm-md-strike' });
const inlineCodeMark = Decoration.mark({ class: 'cm-md-inline-code' });
const linkMark = Decoration.mark({ class: 'cm-md-link' });
const orderedListMark = Decoration.mark({ class: 'cm-md-ordered-mark' });
const remoteImageMark = Decoration.mark({ class: 'cm-md-link cm-md-remote-image' });
const quoteLineDeco = Decoration.line({ class: 'cm-md-quote' });
const codeBlockLineDeco = Decoration.line({ class: 'cm-md-codeblock' });
const codeBlockStartLineDeco = Decoration.line({ class: 'cm-md-codeblock-start' });
const codeBlockEndLineDeco = Decoration.line({ class: 'cm-md-codeblock-end' });
const hiddenFenceLineDeco = Decoration.line({ class: 'cm-md-fence-hidden' });
const headingLineDecos: Record<string, Decoration> = {
  ATXHeading1: Decoration.line({ class: 'cm-md-h1' }),
  ATXHeading2: Decoration.line({ class: 'cm-md-h2' }),
  ATXHeading3: Decoration.line({ class: 'cm-md-h3' }),
  ATXHeading4: Decoration.line({ class: 'cm-md-h4' }),
  ATXHeading5: Decoration.line({ class: 'cm-md-h5' }),
  ATXHeading6: Decoration.line({ class: 'cm-md-h6' }),
};

/**
 * 純函式計算行內與行級即時渲染 decoration（SPEC §6.1），可在無 DOM 環境直接測試。
 * 只遍歷 visibleRanges，且所有 replace decoration 皆拒絕跨行範圍（A5）。
 */
export function buildLivePreviewDecorations(
  state: EditorState,
  visibleRanges: readonly { from: number; to: number }[],
): DecorationSet {
  const maxTo = visibleRanges.reduce((acc, r) => Math.max(acc, r.to), 0);
  const tree = ensureSyntaxTree(state, maxTo, 100) ?? syntaxTree(state);
  const items: Range<Decoration>[] = [];
  const decoratedQuoteLines = new Set<number>();
  const decoratedCodeLines = new Set<number>();

  /** ViewPlugin 不可提供跨行 replace decoration，集中在此把關（A5）。 */
  const addSafeReplace = (from: number, to: number, deco: Decoration = hideDeco): void => {
    if (from >= to) return;
    if (!isSingleLine(state, from, to)) return;
    items.push(deco.range(from, to));
  };

  for (const { from, to } of visibleRanges) {
    tree.iterate({
      from,
      to,
      enter(node) {
        const name = node.name;

        // 1. 標題 #–######
        const headingDeco = headingLineDecos[name];
        if (headingDeco) {
          const line = state.doc.lineAt(node.from);
          items.push(headingDeco.range(line.from));
          if (!cursorOnLine(state, node.from)) {
            const headerMark = node.node.getChild('HeaderMark');
            if (headerMark) {
              let hideTo = headerMark.to;
              if (state.doc.sliceString(hideTo, hideTo + 1) === ' ') {
                hideTo += 1;
              }
              addSafeReplace(headerMark.from, hideTo);
            }
          }
          return;
        }

        // 2. 粗體、強調、刪除線、行內程式碼
        if (
          name === 'StrongEmphasis' ||
          name === 'Emphasis' ||
          name === 'Strikethrough' ||
          name === 'InlineCode'
        ) {
          const deco =
            name === 'StrongEmphasis'
              ? strongMark
              : name === 'Emphasis'
                ? emphasisMark
                : name === 'Strikethrough'
                  ? strikeMark
                  : inlineCodeMark;
          items.push(deco.range(node.from, node.to));

          if (!selectionTouches(state, node.from, node.to)) {
            const markName =
              name === 'InlineCode'
                ? 'CodeMark'
                : name === 'Strikethrough'
                  ? 'StrikethroughMark'
                  : 'EmphasisMark';
            const marks = node.node.getChildren(markName);
            for (const m of marks) {
              addSafeReplace(m.from, m.to);
            }
          }
          return;
        }

        // 3. 連結 [文字](網址)：僅處理含 URL 子節點的行內連結，避免誤傷 [備註] 等純文字（A7）
        if (name === 'Link') {
          const urlNode = node.node.getChild('URL');
          if (!urlNode) {
            return;
          }
          const url = state.doc.sliceString(urlNode.from, urlNode.to).trim();
          const deco =
            url && isAllowedExternalUrl(url)
              ? Decoration.mark({ class: 'cm-md-link', attributes: { 'data-href': url } })
              : linkMark;
          items.push(deco.range(node.from, node.to));

          // 跨行連結保持原文，絕不加入跨行 replace decoration（A5）
          if (isSingleLine(state, node.from, node.to) && !selectionTouches(state, node.from, node.to)) {
            const marks = node.node.getChildren('LinkMark');
            const openBracket = marks[0];
            const closeBracket = marks[1];
            if (openBracket && closeBracket) {
              addSafeReplace(openBracket.from, openBracket.to);
              addSafeReplace(closeBracket.from, node.to);
            }
          }
          return;
        }

        // 4. 圖片 ![說明](url)
        if (name === 'Image') {
          const raw = state.doc.sliceString(node.from, node.to);
          const parts = extractImageParts(raw);
          if (parts && isLocalAssetImageUrl(parts.url)) {
            if (
              isSingleLine(state, node.from, node.to) &&
              !selectionTouches(state, node.from, node.to)
            ) {
              addSafeReplace(node.from, node.to);
            }
          } else {
            // 遠端圖片不載入，以連結樣式顯示（SPEC §6.1、S7）
            items.push(remoteImageMark.range(node.from, node.to));
          }
          return false;
        }

        // 5. 引用 >
        if (name === 'Blockquote') {
          const startLine = state.doc.lineAt(node.from).number;
          const endLine = state.doc.lineAt(node.to).number;
          for (let ln = startLine; ln <= endLine; ln++) {
            if (!decoratedQuoteLines.has(ln)) {
              decoratedQuoteLines.add(ln);
              items.push(quoteLineDeco.range(state.doc.line(ln).from));
            }
          }
          return;
        }

        if (name === 'QuoteMark') {
          if (!cursorOnLine(state, node.from)) {
            let hideTo = node.to;
            if (state.doc.sliceString(hideTo, hideTo + 1) === ' ') {
              hideTo += 1;
            }
            addSafeReplace(node.from, hideTo);
          }
          return;
        }

        // 6. 清單記號 (-, *, +, 1.) 與任務核取方塊 (- [ ], - [x])
        if (name === 'ListMark') {
          const text = state.doc.sliceString(node.from, node.to);
          if (text === '-' || text === '*' || text === '+') {
            const parent = node.node.parent;
            const hasTask = parent?.getChild('Task') !== null;
            if (hasTask) {
              if (!cursorOnLine(state, node.from)) {
                let hideTo = node.to;
                if (state.doc.sliceString(hideTo, hideTo + 1) === ' ') {
                  hideTo += 1;
                }
                addSafeReplace(node.from, hideTo);
              }
            } else if (!cursorOnLine(state, node.from)) {
              addSafeReplace(node.from, node.to, Decoration.replace({ widget: new BulletWidget() }));
            }
          } else if (/^\d+[.)]$/.test(text)) {
            items.push(orderedListMark.range(node.from, node.to));
          }
          return;
        }

        if (name === 'TaskMarker') {
          if (!selectionTouches(state, node.from, node.to)) {
            const raw = state.doc.sliceString(node.from, node.to);
            const checked = raw === '[x]' || raw === '[X]';
            addSafeReplace(
              node.from,
              node.to,
              Decoration.replace({ widget: new CheckboxWidget(checked) }),
            );
          }
          return;
        }

        // 7. 分隔線 ---
        if (name === 'HorizontalRule') {
          if (!cursorOnLine(state, node.from)) {
            addSafeReplace(
              node.from,
              node.to,
              Decoration.replace({ widget: new HorizontalRuleWidget() }),
            );
          }
          return;
        }

        // 8. 圍欄程式碼區塊（不做語法上色）
        if (name === 'FencedCode') {
          const startLine = state.doc.lineAt(node.from).number;
          const endLine = state.doc.lineAt(node.to).number;
          const inside = selectionTouches(state, node.from, node.to);
          let firstShown = -1;
          let lastShown = -1;
          for (let ln = startLine; ln <= endLine; ln++) {
            const line = state.doc.line(ln);
            const isFenceLine =
              (ln === startLine && /^[ \t]*(`{3,}|~{3,})/.test(line.text)) ||
              (ln === endLine && ln !== startLine && /^[ \t]*(`{3,}|~{3,})[ \t]*$/.test(line.text));
            if (isFenceLine && !inside) {
              items.push(hiddenFenceLineDeco.range(line.from));
            } else if (!decoratedCodeLines.has(ln)) {
              decoratedCodeLines.add(ln);
              items.push(codeBlockLineDeco.range(line.from));
              if (firstShown === -1) firstShown = line.from;
              lastShown = line.from;
            }
          }
          // 圓角只加在實際顯示的第一行與最後一行（圍欄行可能被隱藏）
          if (firstShown !== -1) {
            items.push(codeBlockStartLineDeco.range(firstShown));
            items.push(codeBlockEndLineDeco.range(lastShown));
          }
          return false;
        }
      },
    });
  }

  // RangeSetBuilder 要求依 from、startSide 升冪排序
  items.sort((a, b) => a.from - b.from || a.value.startSide - b.value.startSide);

  const builder = new RangeSetBuilder<Decoration>();
  for (const item of items) {
    builder.add(item.from, item.to, item.value);
  }
  return builder.finish();
}

export const livePreviewPlugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;

    constructor(view: EditorView) {
      this.decorations = buildLivePreviewDecorations(view.state, view.visibleRanges);
    }

    update(update: ViewUpdate): void {
      // 輸入法組字期間不得重建 decoration，只映射既有位置（SPEC §6.1）
      if (update.view.composing) {
        if (update.docChanged) {
          this.decorations = this.decorations.map(update.changes);
        }
        return;
      }

      if (
        update.docChanged ||
        update.selectionSet ||
        update.viewportChanged ||
        update.transactions.some((tr) => tr.effects.some((e) => e.is(compositionEndEffect)))
      ) {
        this.decorations = buildLivePreviewDecorations(update.state, update.view.visibleRanges);
      }
    }
  },
  {
    decorations: (v) => v.decorations,
  },
);

// ── 圖片與佔位區塊 Widget（必須由 StateField 提供） ────────────────────

export interface ImagePlaceholderItem {
  id: string;
  pos: number;
}

export const addImagePlaceholderEffect = StateEffect.define<ImagePlaceholderItem>();
export const removeImagePlaceholderEffect = StateEffect.define<string>();

const imagePlaceholderState = StateField.define<ImagePlaceholderItem[]>({
  create: () => [],
  update(items, tr) {
    // 同一位置有多個佔位時，後貼的要留在先完成的圖片之後，順序才不受完成先後影響
    const completed = items.findIndex((item) =>
      tr.effects.some((e) => e.is(removeImagePlaceholderEffect) && e.value === item.id),
    );
    let next = tr.docChanged
      ? items.map((item, index) => ({
          id: item.id,
          pos: tr.changes.mapPos(item.pos, completed !== -1 && index > completed ? 1 : -1),
        }))
      : items;
    for (const effect of tr.effects) {
      if (effect.is(addImagePlaceholderEffect)) {
        next = [...next, effect.value];
      } else if (effect.is(removeImagePlaceholderEffect)) {
        next = next.filter((item) => item.id !== effect.value);
      }
    }
    return next;
  },
});

/**
 * 透過 Lezer 語法樹收集本機圖片節點，自動排除圍欄程式碼區塊與行內程式碼內的圖片語法（B7）。
 */
function buildImageBlockDecorations(
  state: EditorState,
  placeholders: readonly ImagePlaceholderItem[],
): DecorationSet {
  const items: Range<Decoration>[] = [];
  const tree = ensureSyntaxTree(state, state.doc.length, 100) ?? syntaxTree(state);

  tree.iterate({
    enter(node) {
      if (node.name === 'FencedCode' || node.name === 'CodeBlock' || node.name === 'InlineCode') {
        return false;
      }
      if (node.name === 'Image') {
        const raw = state.doc.sliceString(node.from, node.to);
        const parts = extractImageParts(raw);
        if (parts && isLocalAssetImageUrl(parts.url)) {
          const line = state.doc.lineAt(node.to);
          items.push(
            Decoration.widget({
              widget: new ImageWidget(parts.url, parts.alt),
              block: true,
              side: 1,
            }).range(line.to),
          );
        }
        return false;
      }
    },
  });

  for (const ph of placeholders) {
    const clamped = Math.min(ph.pos, state.doc.length);
    const line = state.doc.lineAt(clamped);
    items.push(
      Decoration.widget({
        widget: new ImagePlaceholderWidget(ph.id),
        block: true,
        side: 1,
      }).range(line.to),
    );
  }

  items.sort((a, b) => a.from - b.from || a.value.startSide - b.value.startSide);
  const builder = new RangeSetBuilder<Decoration>();
  for (const item of items) {
    builder.add(item.from, item.to, item.value);
  }
  return builder.finish();
}

export const imageBlockField = StateField.define<DecorationSet>({
  create(state) {
    return buildImageBlockDecorations(state, state.field(imagePlaceholderState));
  },
  update(value, tr) {
    const hasPlaceholderChange = tr.effects.some(
      (e) => e.is(addImagePlaceholderEffect) || e.is(removeImagePlaceholderEffect),
    );
    if (!tr.docChanged && !hasPlaceholderChange) {
      return value;
    }
    return buildImageBlockDecorations(tr.state, tr.state.field(imagePlaceholderState));
  },
  provide: (field) => EditorView.decorations.from(field),
});

export function getPlaceholderPosition(state: EditorState, id: string): number | null {
  const found = state.field(imagePlaceholderState).find((item) => item.id === id);
  return found ? found.pos : null;
}

export const imageBlockExtensions = [imagePlaceholderState, imageBlockField];
