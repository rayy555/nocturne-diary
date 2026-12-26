import { undo, history } from '@codemirror/commands';
import { markdown } from '@codemirror/lang-markdown';
import { EditorState } from '@codemirror/state';
import { EditorView, type DecorationSet } from '@codemirror/view';
import { GFM } from '@lezer/markdown';
import { describe, expect, it, vi } from 'vitest';
import {
  buildLivePreviewDecorations,
  compositionEndEffect,
  imageBlockExtensions,
  isAllowedExternalUrl,
  isLocalAssetImageUrl,
  livePreviewPlugin,
} from '@renderer/editor/live-preview/decorations';

function createMdState(doc: string, anchor: number, head = anchor): EditorState {
  return EditorState.create({
    doc,
    selection: { anchor, head },
    extensions: [markdown({ extensions: [GFM] })],
  });
}

function collectDecorations(set: DecorationSet) {
  const result: Array<{ from: number; to: number; spec: Record<string, unknown> }> = [];
  const iter = set.iter();
  while (iter.value !== null) {
    result.push({
      from: iter.from,
      to: iter.to,
      spec: iter.value.spec as Record<string, unknown>,
    });
    iter.next();
  }
  return result;
}

describe('CodeMirror Live Preview decorations（SPEC §6.1）', () => {
  it('標題、粗體、強調、刪除線、行內碼在游標外隱藏記號，游標進入時顯示記號', () => {
    const doc = '# 標題\n\n**粗體** *強調* ~~刪除~~ `碼`\n\n尾行';
    const lastLinePos = doc.length;

    // 游標在尾行：所有記號皆應隱藏
    const outsideState = createMdState(doc, lastLinePos);
    const outsideDecos = collectDecorations(
      buildLivePreviewDecorations(outsideState, [{ from: 0, to: doc.length }]),
    );
    expect(outsideDecos.some((d) => d.spec['class'] === 'cm-md-h1')).toBe(true);
    expect(outsideDecos.some((d) => d.spec['class'] === 'cm-md-strong')).toBe(true);
    expect(outsideDecos.some((d) => d.spec['class'] === 'cm-md-emphasis')).toBe(true);
    expect(outsideDecos.some((d) => d.spec['class'] === 'cm-md-strike')).toBe(true);
    expect(outsideDecos.some((d) => d.spec['class'] === 'cm-md-inline-code')).toBe(true);
    // 隱藏的 `# ` 位於 [0, 2]
    expect(outsideDecos.some((d) => d.from === 0 && d.to === 2 && !d.spec['class'])).toBe(true);

    // 游標移回第一行：標題的 `# ` 不再被隱藏
    const insideHeading = createMdState(doc, 2);
    const insideHeadingDecos = collectDecorations(
      buildLivePreviewDecorations(insideHeading, [{ from: 0, to: doc.length }]),
    );
    expect(insideHeadingDecos.some((d) => d.from === 0 && d.to === 2 && !d.spec['class'])).toBe(
      false,
    );

    // 跨行選取覆蓋整個粗體：粗體的 `**` 不再被隱藏
    const boldStart = doc.indexOf('**粗體**');
    const spanning = createMdState(doc, boldStart - 1, boldStart + 6);
    const spanningDecos = collectDecorations(
      buildLivePreviewDecorations(spanning, [{ from: 0, to: doc.length }]),
    );
    expect(
      spanningDecos.some((d) => d.from === boldStart && d.to === boldStart + 2 && !d.spec['class']),
    ).toBe(false);
  });

  it('連結、引用、清單、核取方塊、分隔線、圍欄程式碼與巢狀語法', () => {
    const doc = [
      '[連結](https://example.com)',
      '> - **巢狀粗體**',
      '- [ ] 待辦',
      '1. 序號',
      '---',
      '```',
      'const x = 1;',
      '```',
      '尾行',
    ].join('\n');

    const state = createMdState(doc, doc.length);
    const decos = collectDecorations(
      buildLivePreviewDecorations(state, [{ from: 0, to: doc.length }]),
    );

    expect(decos.some((d) => d.spec['class'] === 'cm-md-link')).toBe(true);
    expect(decos.some((d) => d.spec['class'] === 'cm-md-quote')).toBe(true);
    expect(decos.some((d) => d.spec['class'] === 'cm-md-strong')).toBe(true);
    expect(decos.some((d) => d.spec['class'] === 'cm-md-ordered-mark')).toBe(true);
    expect(decos.some((d) => d.spec['class'] === 'cm-md-codeblock')).toBe(true);
    expect(decos.some((d) => d.spec['class'] === 'cm-md-fence-hidden')).toBe(true);
    expect(decos.some((d) => d.spec['widget'] !== undefined)).toBe(true);
  });

  it('本機圖片網址與遠端圖片網址區分；javascript: 連結被拒絕', () => {
    const validLocal = 'nocturne-asset://image/11111111-1111-4111-8111-111111111111';
    expect(isLocalAssetImageUrl(validLocal)).toBe(true);
    expect(isLocalAssetImageUrl('https://example.com/a.png')).toBe(false);
    expect(isLocalAssetImageUrl('blob:https://example.com/1')).toBe(false);

    expect(isAllowedExternalUrl('https://example.com')).toBe(true);
    expect(isAllowedExternalUrl('mailto:test@example.com')).toBe(true);
    expect(isAllowedExternalUrl('javascript:alert(1)')).toBe(false);
  });

  it('點擊核取方塊只修改一個字元且可復原；惡意 HTML 僅作為純文字渲染不執行', () => {
    const parent = document.createElement('div');
    document.body.appendChild(parent);
    const xssSpy = vi.fn();
    (globalThis as Record<string, unknown>)['__xssTriggered'] = xssSpy;

    const doc = '- [ ] 任務一\n<img src=x onerror="__xssTriggered()">\n<script>__xssTriggered()</script>\n尾行';
    const view = new EditorView({
      state: EditorState.create({
        doc,
        selection: { anchor: doc.length },
        extensions: [
          history(),
          markdown({ extensions: [GFM] }),
          livePreviewPlugin,
          imageBlockExtensions,
        ],
      }),
      parent,
    });

    try {
      expect(xssSpy).not.toHaveBeenCalled();
      expect(parent.querySelector('script')).toBeNull();
      // CodeMirror 會插入無 src 的 .cm-widgetBuffer 協助游標定位，因此確認沒有含 src 的 <img>
      expect(parent.querySelector('img[src]')).toBeNull();

      const checkbox = parent.querySelector<HTMLInputElement>('input.cm-task-checkbox');
      expect(checkbox).not.toBeNull();
      checkbox!.checked = true;
      checkbox!.dispatchEvent(new Event('change', { bubbles: true }));

      expect(view.state.doc.line(1).text).toBe('- [x] 任務一');

      // Ctrl+Z 復原應回到 [ ]
      undo(view);
      expect(view.state.doc.line(1).text).toBe('- [ ] 任務一');
    } finally {
      view.destroy();
      parent.remove();
      delete (globalThis as Record<string, unknown>)['__xssTriggered'];
    }
  });

  it.each(['今天[備註]很好\n\n尾', '[ ] 不是清單\n\n尾', '看[1]和[2]\n\n尾'])(
    'A7：純文字方括號不得被隱藏或當成連結：%s',
    (doc) => {
      const parent = document.createElement('div');
      document.body.append(parent);
      const view = new EditorView({
        parent,
        state: EditorState.create({
          doc,
          selection: { anchor: doc.length },
          extensions: [markdown({ extensions: [GFM] }), livePreviewPlugin, imageBlockExtensions],
        }),
      });
      try {
        expect(view.dom.querySelector('.cm-line')?.textContent).toBe(doc.split('\n')[0]);
        expect(view.dom.querySelector('.cm-md-link')).toBeNull();
      } finally {
        view.destroy();
        parent.remove();
      }
    },
  );

  it.each([
    '[文字](\nhttps://example.com)\n\n尾',
    '[文字](https://example.com\n"標題")\n\n尾',
    '[a]: https://e.com\n\n[文字][\na]\n\n尾',
    '![說明\n第二行](nocturne-asset://image/11111111-1111-4111-8111-111111111111)\n\n尾',
  ])('A5：跨行連結與圖片不得讓編輯器拋出例外：%j', (doc) => {
    const parent = document.createElement('div');
    document.body.append(parent);
    const view = new EditorView({
      parent,
      state: EditorState.create({
        doc,
        selection: { anchor: 0 },
        extensions: [markdown({ extensions: [GFM] }), livePreviewPlugin, imageBlockExtensions],
      }),
    });
    try {
      view.dispatch({ selection: { anchor: doc.length } });
      view.dispatch({ changes: { from: doc.length, insert: 'x' } });
      expect(view.dom.textContent).toContain('尾x');
    } finally {
      view.destroy();
      parent.remove();
    }
  });

  it('A5：逐字輸入跨行連結不丟例外', () => {
    const parent = document.createElement('div');
    document.body.append(parent);
    const view = new EditorView({
      parent,
      state: EditorState.create({
        doc: '',
        selection: { anchor: 0 },
        extensions: [markdown({ extensions: [GFM] }), livePreviewPlugin, imageBlockExtensions],
      }),
    });
    try {
      for (const ch of '[文字](\nhttps://example.com)\n\n尾巴') {
        const p = view.state.doc.length;
        view.dispatch({ changes: { from: p, insert: ch }, selection: { anchor: p + ch.length } });
      }
      expect(view.dom.textContent).toContain('尾巴');
    } finally {
      view.destroy();
      parent.remove();
    }
  });

  it('B7：程式碼區塊與行內程式碼中的圖片語法不載入圖片；全選時每列記號皆顯示', () => {
    const id = '11111111-1111-4111-8111-111111111111';
    const doc = `\`\`\`\n![](nocturne-asset://image/${id})\n\`\`\`\n\`![](nocturne-asset://image/${id})\`\n\n尾`;
    const parent = document.createElement('div');
    document.body.append(parent);
    const view = new EditorView({
      parent,
      state: EditorState.create({
        doc,
        selection: { anchor: doc.length },
        extensions: [markdown({ extensions: [GFM] }), livePreviewPlugin, imageBlockExtensions],
      }),
    });
    try {
      expect(view.dom.querySelectorAll('img[src]').length).toBe(0);
    } finally {
      view.destroy();
      parent.remove();
    }

    const docAll = '# a\n- b\n> c\n\n---\n';
    const allSel = createMdState(docAll, 0, docAll.length);
    let hiddenCount = 0;
    buildLivePreviewDecorations(allSel, [{ from: 0, to: docAll.length }]).between(
      0,
      docAll.length,
      (_f, _t, d) => {
        if ((d.spec as Record<string, unknown>)['class'] === undefined) {
          hiddenCount += 1;
        }
      },
    );
    expect(hiddenCount).toBe(0);
  });

  // SPEC §6.1 每一列：游標在外時隱藏或替換的原文片段，以及能讓記號重新出現的游標位置
  it.each<[string, string, string[], string]>([
    ['標題', '### 夜', ['### '], '夜'],
    ['粗體', '前**粗體**後', ['**', '**'], '粗體'],
    ['強調', '前*強調*後', ['*', '*'], '強調'],
    ['刪除線', '前~~刪除~~後', ['~~', '~~'], '刪除'],
    ['行內碼', '前`碼`後', ['`', '`'], '碼'],
    ['連結', '前[文字](https://e.com)後', ['[', '](https://e.com)'], '文字'],
    ['引用', '> 引', ['> '], '引'],
    ['清單', '- 項', ['-'], '項'],
    ['任務記號', '- [ ] 事', ['- ', '[ ]'], ' ]'],
    ['分隔線', '---', ['---'], '--'],
    ['圖片', `![說明](nocturne-asset://image/11111111-1111-4111-8111-111111111111)`, [`![說明](nocturne-asset://image/11111111-1111-4111-8111-111111111111)`], '說明'],
    ['清單中的粗體', '- **粗**', ['-', '**', '**'], '粗'],
    ['引用中的清單', '> - 項', ['> ', '-'], '項'],
  ])('§6.1 %s：游標在外隱藏記號，進入後顯示', (_name, line, hidden, insideAt) => {
    const doc = `首\n\n${line}\n\n尾`;
    const replacedAt = (anchor: number) =>
      collectDecorations(
        buildLivePreviewDecorations(createMdState(doc, anchor), [{ from: 0, to: doc.length }]),
      )
        .filter((d) => d.to > d.from && d.spec['class'] === undefined)
        .map((d) => doc.slice(d.from, d.to));
    expect(replacedAt(doc.length)).toEqual(hidden);
    expect(replacedAt(0)).toEqual(hidden);
    expect(replacedAt(doc.indexOf(insideAt, 3))).toEqual([]);
  });

  it('§6.1 圍欄程式碼：圍欄行只在游標位於區塊內時顯示', () => {
    const doc = '首\n\n```\ncode\n```\n\n尾';
    const hiddenFences = (anchor: number) =>
      collectDecorations(
        buildLivePreviewDecorations(createMdState(doc, anchor), [{ from: 0, to: doc.length }]),
      ).filter((d) => d.spec['class'] === 'cm-md-fence-hidden').length;
    expect(hiddenFences(doc.length)).toBe(2);
    expect(hiddenFences(doc.indexOf('code'))).toBe(0);
  });

  it('view.composing 期間只映射位置不重建，組字結束的 effect 才重建', () => {
    const parent = document.createElement('div');
    document.body.append(parent);
    const doc = '**粗**\n\n尾';
    const view = new EditorView({
      parent,
      state: EditorState.create({
        doc,
        selection: { anchor: doc.length },
        extensions: [markdown({ extensions: [GFM] }), livePreviewPlugin, imageBlockExtensions],
      }),
    });
    const strongRanges = () =>
      collectDecorations(view.plugin(livePreviewPlugin)!.decorations)
        .filter((d) => d.spec['class'] === 'cm-md-strong')
        .map((d) => [d.from, d.to]);
    try {
      let composing = true;
      Object.defineProperty(view, 'composing', { get: () => composing });
      view.dispatch({ changes: { from: 0, insert: 'ㄋ' } });
      view.dispatch({ changes: { from: view.state.doc.length, insert: '**新**' } });
      expect(strongRanges()).toEqual([[1, 6]]);

      composing = false;
      view.dispatch({ effects: compositionEndEffect.of(null) });
      const end = view.state.doc.length;
      expect(strongRanges()).toEqual([[1, 6], [end - 5, end]]);
    } finally {
      view.destroy();
      parent.remove();
    }
  });
});
