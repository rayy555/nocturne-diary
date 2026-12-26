import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { EditorView } from '@codemirror/view';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CreateEntryInput, SaveEntryInput } from '@shared/entry';
import { err, ok } from '@shared/result';
import { EntryEditor } from '@renderer/editor/EntryEditor';
import { encodeImageToWebp } from '@renderer/editor/image-import';
import { Journal } from '@renderer/screens/Journal';
import { getTodayLocalDate, useJournalStore } from '@renderer/state/journal-store';

vi.mock('@renderer/editor/image-import', () => ({
  ImageImportError: class extends Error {},
  encodeImageToWebp: vi.fn(),
}));

const ENTRY_A = '11111111-1111-4111-8111-111111111111';
const ENTRY_B = '22222222-2222-4222-8222-222222222222';

interface StoredDoc {
  id: string;
  revision: number;
  title: string;
  body: string;
  createdAt: string;
}

/** 具備 revision 檢查的記憶體版 entries API，讓競態以真實的 REVISION_CONFLICT 呈現。 */
function installFakeVault(initial: StoredDoc[]) {
  const docs = new Map(initial.map((d) => [d.id, { ...d }]));
  const tick = () => new Promise((r) => setTimeout(r, 5));
  const summary = (d: StoredDoc) => ({
    id: d.id,
    localDate: getTodayLocalDate(),
    createdAt: d.createdAt,
    tzOffsetMinutes: 480,
    updatedAt: d.createdAt,
    revision: d.revision,
    title: d.title,
    excerpt: '',
    firstImageAssetId: null,
    starred: false,
  });
  let imageCount = 0;
  const conflicts: string[] = [];
  const openExternal = vi.fn(async () => ok(undefined));
  Object.defineProperty(window, 'nocturne', {
    configurable: true,
    value: {
      session: { onFlushRequested: () => () => {}, flushComplete: vi.fn(), lock: vi.fn() },
      system: { openExternal },
      assets: {
        importImage: async () => {
          imageCount += 1;
          return ok({ url: `nocturne-asset://image/${String(imageCount).padStart(8, '0')}-1111-4111-8111-111111111111` });
        },
      },
      entries: {
        onPendingWritesChanged: () => () => {},
        list: async () => ok({ entries: [...docs.values()].map(summary), unreadableCount: 0, pendingEntryIds: [] }),
        get: async (id: string) => {
          await tick();
          const d = docs.get(id);
          return d ? ok({ ...summary(d), body: d.body }) : err('NOT_FOUND', '');
        },
        create: async (input: CreateEntryInput) => {
          await tick();
          const d = { id: ENTRY_B, revision: 1, title: input.title, body: input.body, createdAt: new Date().toISOString() };
          docs.set(d.id, d);
          return ok({ entry: summary(d), durability: 'disk' as const });
        },
        save: async (input: SaveEntryInput) => {
          await tick();
          const d = docs.get(input.id);
          if (!d) return err('NOT_FOUND', '');
          if (d.revision !== input.baseRevision) {
            conflicts.push(input.id);
            return err('REVISION_CONFLICT', '');
          }
          Object.assign(d, { title: input.title, body: input.body, revision: d.revision + 1 });
          return ok({ entry: summary(d), durability: 'disk' as const });
        },
      },
    },
  });
  return { docs, conflicts, openExternal };
}

/** 讓每次編碼停住，由測試決定完成順序。 */
let finishEncode: Array<() => void> = [];

function pasteImages(count: number): void {
  const files = Array.from({ length: count }, (_, i) => new File(['x'], `${i}.png`, { type: 'image/png' }));
  fireEvent.paste(document.querySelector('.cm-content')!, { clipboardData: { files } });
}

const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 120)); });
const imagesIn = (text: string) => [...text.matchAll(/image\/(\d{8})/g)].map((m) => Number(m[1]));

beforeEach(() => {
  finishEncode = [];
  vi.mocked(encodeImageToWebp).mockImplementation(
    () => new Promise((resolve) => { finishEncode.push(() => resolve({ webp: new Uint8Array(1), width: 1, height: 1 })); }),
  );
});

afterEach(() => {
  cleanup();
  useJournalStore.getState().reset();
});

const docA = (): StoredDoc => ({ id: ENTRY_A, revision: 1, title: '原篇', body: '原文', createdAt: '2026-12-26T01:00:00.000Z' });

describe('圖片匯入與篇目切換（SPEC §6.2）', () => {
  it.each([
    ['依序完成', [0, 1, 2]],
    ['倒序完成', [2, 1, 0]],
    ['交錯完成', [1, 0, 2]],
  ])('一次貼多張圖，無論%s都維持原本的順序', async (_name, order) => {
    installFakeVault([]);
    render(<Journal vaultPath="C:/vault" />);
    await screen.findByLabelText('篇名');
    pasteImages(3);
    const view = EditorView.findFromDOM(document.querySelector<HTMLElement>('.cm-editor')!)!;
    for (const index of order) {
      finishEncode[index]!();
      await settle();
    }
    // importImage 依完成順序編號，換算回貼上順序
    const pastedOrder = imagesIn(view.state.doc.toString()).map((n) => order[n - 1]);
    expect(pastedOrder).toEqual([0, 1, 2]);
  });

  it('多張圖在切換篇目後才完成，全部寫回原篇且不互相衝突', async () => {
    const vault = installFakeVault([docA()]);
    render(<Journal vaultPath="C:/vault" />);
    await waitFor(() => expect(screen.getByLabelText('篇名')).toHaveProperty('value', '原篇'));
    pasteImages(3);
    act(() => useJournalStore.getState().openBlankDraft());
    finishEncode.forEach((finish) => finish());
    await settle();
    expect(imagesIn(vault.docs.get(ENTRY_A)!.body)).toHaveLength(3);
    expect(useJournalStore.getState().active?.id).toBeNull();
  });

  it('寫回原篇失敗時告知使用者，不得靜默丟棄', async () => {
    installFakeVault([docA()]);
    render(<Journal vaultPath="C:/vault" />);
    await waitFor(() => expect(screen.getByLabelText('篇名')).toHaveProperty('value', '原篇'));
    pasteImages(1);
    act(() => useJournalStore.getState().openBlankDraft());
    window.nocturne.entries.get = async () => err('IO_ERROR', '');
    finishEncode[0]!();
    await settle();
    expect(screen.getByRole('alert').textContent).toContain('圖片');
  });

  it('空白稿貼圖後才首次存檔並切換篇目，圖片仍寫回該篇（B8）', async () => {
    const vault = installFakeVault([]);
    render(<Journal vaultPath="C:/vault" />);
    const title = await screen.findByLabelText('篇名');
    pasteImages(1);
    fireEvent.change(title, { target: { value: '新稿' } });
    fireEvent.keyDown(window, { key: 'n', ctrlKey: true });
    await settle();
    expect(screen.getByLabelText('篇名')).toHaveProperty('value', '');
    finishEncode[0]!();
    await settle();
    expect(imagesIn(vault.docs.get(ENTRY_B)!.body)).toHaveLength(1);
  });

  it('離開又回到同一篇時，由目前的編輯器插入，不造成衝突（B9）', async () => {
    const vault = installFakeVault([docA()]);
    render(<Journal vaultPath="C:/vault" />);
    await waitFor(() => expect(screen.getByLabelText('篇名')).toHaveProperty('value', '原篇'));
    pasteImages(1);
    act(() => useJournalStore.getState().openBlankDraft());
    await act(() => useJournalStore.getState().openEntry(ENTRY_A));
    finishEncode[0]!();
    await settle();
    fireEvent.change(screen.getByLabelText('篇名'), { target: { value: '改過的篇名' } });
    fireEvent.keyDown(window, { key: 's', ctrlKey: true });
    await settle();
    expect(vault.docs.get(ENTRY_A)!.title).toBe('改過的篇名');
    expect(imagesIn(vault.docs.get(ENTRY_A)!.body)).toHaveLength(1);
    expect(vault.conflicts).toEqual([]);
  });
});

describe('EntryEditor 事件（SPEC §6.1）', () => {
  function mountEditor(body: string) {
    const onChange = vi.fn();
    render(
      <EntryEditor entryKey="k" initialBody={body} getOriginController={() => null} onChange={onChange} onImageError={vi.fn()} />,
    );
    const view = EditorView.findFromDOM(document.querySelector<HTMLElement>('.cm-editor')!)!;
    return { view, onChange };
  }

  it('連續組字時，前一次組字結束不得在下一次組字中插入圖片或恢復自動儲存', async () => {
    installFakeVault([]);
    const { view, onChange } = mountEditor('尾');
    let composing = true;
    Object.defineProperty(view, 'composing', { get: () => composing });
    pasteImages(1);
    finishEncode[0]!();
    await settle();
    expect(view.state.doc.toString()).toBe('尾');

    fireEvent.compositionEnd(view.contentDOM); // 下一次組字已在同一影格內開始
    await settle();
    expect(view.state.doc.toString()).toBe('尾');
    expect(onChange).not.toHaveBeenCalledWith(expect.anything(), false);

    composing = false;
    fireEvent.compositionEnd(view.contentDOM);
    await settle();
    expect(imagesIn(view.state.doc.toString())).toHaveLength(1);
    expect(onChange).toHaveBeenLastCalledWith(view.state.doc.toString(), false);
  });

  it('Ctrl+點擊只開啟允許的網址；javascript: 與未按 Ctrl 都不開啟', () => {
    const vault = installFakeVault([]);
    const { view } = mountEditor('尾\n\n[惡意](javascript:alert(1)) [正常](https://example.com)');
    const links = view.dom.querySelectorAll('.cm-md-link');
    expect(links).toHaveLength(2);
    fireEvent.click(links[0]!, { ctrlKey: true });
    fireEvent.click(links[1]!);
    expect(vault.openExternal).not.toHaveBeenCalled();
    fireEvent.click(links[1]!, { ctrlKey: true });
    expect(vault.openExternal).toHaveBeenCalledExactlyOnceWith('https://example.com');
  });
});
