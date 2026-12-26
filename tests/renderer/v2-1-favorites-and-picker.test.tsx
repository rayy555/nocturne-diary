import { EditorView } from '@codemirror/view';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CreateEntryInput, EntryDocument, SaveEntryInput } from '@shared/entry';
import { err, ok, type ErrorCode } from '@shared/result';
import { DEFAULT_APP_SETTINGS, type AppSettings } from '@shared/session';
import { encodeImageToWebp, ImageImportError } from '@renderer/editor/image-import';
import { Journal } from '@renderer/screens/Journal';
import { Calendar } from '@renderer/sidebar/Calendar';
import { getTodayLocalDate, useJournalStore } from '@renderer/state/journal-store';
import { useSessionStore } from '@renderer/state/session-store';

vi.mock('@renderer/editor/image-import', () => ({
  ImageImportError: class extends Error {},
  encodeImageToWebp: vi.fn(),
}));

const ID = (n: number) => `${String(n).repeat(8)}-1111-4111-8111-111111111111`;
const today = getTodayLocalDate();

function doc(n: number, title: string, patch: Partial<EntryDocument> = {}): EntryDocument {
  const createdAt = `2026-12-2${n}T10:00:00.000Z`;
  return {
    id: ID(n),
    localDate: today,
    createdAt,
    tzOffsetMinutes: 0,
    updatedAt: createdAt,
    revision: 1,
    title,
    excerpt: '摘要',
    firstImageAssetId: null,
    starred: false,
    body: '原文',
    ...patch,
  };
}

/** 有 revision 檢查的記憶體版主行程。 */
function install(initial: EntryDocument[], settingsPatch: Partial<AppSettings> = {}) {
  const docs = new Map(initial.map((d) => [d.id, { ...d }]));
  const conflicts: string[] = [];
  let settings = { ...DEFAULT_APP_SETTINGS, ...settingsPatch };
  let images = 0;
  const tick = () => new Promise((r) => setTimeout(r, 5));
  const assets = {
    importImage: vi.fn(async () => {
      images += 1;
      return ok({ id: '', url: `nocturne-asset://image/${String(images).padStart(8, '0')}-1111-4111-8111-111111111111` });
    }),
    pickImages: vi.fn(async () => ok([] as Array<{ pickId: string; name: string }>)) as ReturnType<typeof vi.fn>,
    readPickedImage: vi.fn(async (pickId: string) => ok(new TextEncoder().encode(pickId))) as ReturnType<typeof vi.fn>,
  };
  const entries = {
    onPendingWritesChanged: () => () => {},
    list: async () => ok({ entries: [...docs.values()], unreadableCount: 0, pendingEntryIds: [] }),
    get: vi.fn(async (id: string) => {
      await tick();
      return docs.has(id) ? ok({ ...docs.get(id)! }) : err('NOT_FOUND', '');
    }),
    create: vi.fn(async (input: CreateEntryInput) => {
      await tick();
      const created = doc(9, input.title, { body: input.body, starred: input.starred ?? false });
      docs.set(created.id, created);
      return ok({ entry: created, durability: 'disk' as const });
    }),
    save: vi.fn(async (input: SaveEntryInput) => {
      await tick();
      const current = docs.get(input.id);
      if (!current) return err('NOT_FOUND', '');
      if (current.revision !== input.baseRevision) {
        conflicts.push(input.id);
        return err('REVISION_CONFLICT', '');
      }
      const next = {
        ...current,
        title: input.title,
        body: input.body,
        starred: input.starred ?? current.starred,
        revision: current.revision + 1,
      };
      docs.set(input.id, next);
      return ok({ entry: next, durability: 'disk' as const });
    }),
    delete: vi.fn(async (id: string) => {
      docs.delete(id);
      return ok(undefined);
    }),
    search: vi.fn(async (query: string, options?: { starredOnly?: boolean }) => {
      const hits = [...docs.values()]
        .filter((d) => d.title.includes(query) && (!options?.starredOnly || d.starred))
        .map((d) => ({ id: d.id, title: d.title, titleRanges: [], snippet: '', snippetRanges: [] }));
      return ok({ total: hits.length, hits });
    }),
  };
  const update = vi.fn(async (patch: Partial<AppSettings>) => ok((settings = { ...settings, ...patch })));
  Object.defineProperty(window, 'nocturne', {
    configurable: true,
    value: {
      session: { onFlushRequested: () => () => {}, flushComplete: vi.fn(), lock: vi.fn() },
      system: { openExternal: vi.fn(), copyVaultPath: vi.fn() },
      settings: { get: async () => ok(settings), update },
      emailRecovery: {
        takeResetLink: async () => ok(null),
        onResetLinkReceived: () => () => undefined,
        getStatus: async () =>
          ok({ state: 'disabled', protectionAvailable: true, maskedEmail: null, codeExpiresInSeconds: null, resendInSeconds: 0 }),
      },
      assets,
      entries,
    },
  });
  useSessionStore.setState({ settings });
  return { docs, conflicts, assets, entries, update };
}

const view = () => EditorView.findFromDOM(document.querySelector<HTMLElement>('.cm-editor')!)!;
const body = () => view().state.doc.toString();
const imagesIn = (text: string) => [...text.matchAll(/image\/(\d{8})/g)].map((m) => Number(m[1]));
const settle = (ms = 80) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const key = (k: string, extra: object = {}) => fireEvent.keyDown(window, { key: k, ctrlKey: true, ...extra });
const starButton = () => screen.getByRole('button', { name: /^(已)?珍藏$/ });
const picks = (...names: string[]) => ok(names.map((name) => ({ pickId: name, name })));

async function open(title: string) {
  render(<Journal vaultPath="C:/vault" />);
  await screen.findByDisplayValue(title);
}

beforeEach(() => {
  vi.mocked(encodeImageToWebp).mockReset();
  vi.mocked(encodeImageToWebp).mockImplementation(async () => ({ webp: new Uint8Array(1), width: 1, height: 1 }));
});

afterEach(() => {
  cleanup();
  useJournalStore.getState().reset();
  useSessionStore.setState({ settings: null });
});

describe('選圖對話框插入（SPEC §6.2）', () => {
  it('多張依選取順序插在游標處，與完成先後無關；游標移到圖片後方；網址只有 nocturne-asset', async () => {
    const vault = install([doc(1, '今晚', { body: '前後' })]);
    vault.assets.pickImages.mockResolvedValue(picks('0', '1', '2', '3', '4'));
    const finish: Array<() => void> = [];
    const order: string[] = [];
    vi.mocked(encodeImageToWebp).mockImplementation(async (blob) => {
      const name = new TextDecoder().decode(await blob.arrayBuffer());
      await new Promise<void>((resolve) => { finish[Number(name)] = resolve; });
      order.push(name);
      return { webp: new Uint8Array(1), width: 1, height: 1 };
    });
    await open('今晚');
    act(() => {
      view().focus();
      view().dispatch({ selection: { anchor: 1 } });
    });
    fireEvent.click(screen.getByRole('button', { name: '插入圖片' }));
    await settle();
    // 同時最多處理 3 張，其餘等前面的完成才讀檔
    expect(vault.assets.readPickedImage).toHaveBeenCalledTimes(3);
    for (const index of [2, 1, 0, 4, 3]) {
      finish[index]!();
      await settle(30);
    }
    const numbers = imagesIn(body());
    expect(numbers.map((n) => order[n - 1])).toEqual(['0', '1', '2', '3', '4']);
    expect(body()).toMatch(/^前\n(!\[\]\(nocturne-asset:\/\/image\/[0-9a-f-]{36}\)\n){5}後$/);
    expect(view().state.selection.main.head).toBe(body().length - 1);
  });

  it('從未點進內文時接在文末；取消不改內容；快捷鍵可用且重複觸發只開一次', async () => {
    const vault = install([doc(1, '今晚')]);
    await open('今晚');
    key('I', { shiftKey: true });
    await settle();
    expect(body()).toBe('原文');
    expect(screen.queryByRole('alert')).toBeNull();

    let resolve!: (value: unknown) => void;
    vault.assets.pickImages.mockImplementation(() => new Promise((r) => { resolve = r; }));
    key('i', { shiftKey: true });
    key('i', { shiftKey: true });
    expect(vault.assets.pickImages).toHaveBeenCalledTimes(2);
    await act(async () => resolve(picks('a.png')));
    await settle();
    // 取消時已把焦點交還內文並停在文末
    expect(body()).toMatch(/^原文\n!\[\]\(nocturne-asset:/);
  });

  it('部分檔案失敗時其餘照常插入，並列出檔名與原因', async () => {
    const vault = install([doc(1, '今晚')]);
    vault.assets.pickImages.mockResolvedValue(picks('好.png', '假.png', '大.png'));
    vault.assets.readPickedImage.mockImplementation(async (id: string) =>
      id === '大.png' ? err('IMAGE_TOO_LARGE', '') : ok(new TextEncoder().encode(id)));
    vi.mocked(encodeImageToWebp).mockImplementation(async (blob) => {
      if (new TextDecoder().decode(await blob.arrayBuffer()) === '假.png') throw new ImageImportError('不支援這種圖片格式');
      return { webp: new Uint8Array(1), width: 1, height: 1 };
    });
    await open('今晚');
    fireEvent.click(screen.getByRole('button', { name: '更多' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /插入圖片/ }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('有 2 張圖片沒有插入：「假.png」不支援這種圖片格式；「大.png」圖片檔案過大');
    expect(imagesIn(body())).toHaveLength(1);
    expect(document.querySelector('.cm-image-placeholder')).toBeNull();
  });

  it.each<[ErrorCode, string | null]>([
    ['IMAGE_TOO_MANY', '一次最多插入 50 張圖片，請分次選取'],
    ['LOCKED', null],
  ])('開啟對話框回傳 %s', async (code, message) => {
    const vault = install([doc(1, '今晚')]);
    vault.assets.pickImages.mockResolvedValue(err(code, ''));
    await open('今晚');
    fireEvent.click(screen.getByRole('button', { name: '插入圖片' }));
    await settle();
    expect(screen.queryByRole('alert')?.textContent ?? null).toBe(message);
  });

  it('對話框開著時切到另一篇：圖片依序寫回原篇，另一篇不受影響', async () => {
    const vault = install([doc(2, '原篇'), doc(1, '另一篇')]);
    let resolve!: (value: unknown) => void;
    vault.assets.pickImages.mockImplementation(() => new Promise((r) => { resolve = r; }));
    // 第一張最慢完成，寫回順序仍須是 1、2、3
    let count = 0;
    vi.mocked(encodeImageToWebp).mockImplementation(async () => {
      count += 1;
      await new Promise((r) => setTimeout(r, count === 1 ? 60 : 1));
      return { webp: new Uint8Array(1), width: 1, height: 1 };
    });
    await open('原篇');
    fireEvent.click(screen.getByRole('button', { name: '插入圖片' }));
    fireEvent.click(screen.getByRole('button', { name: /另一篇/ }));
    await screen.findByDisplayValue('另一篇');
    await act(async () => resolve(picks('a', 'b', 'c')));
    await settle(250);
    // importImage 依完成順序編號：第一張最後完成，編號為 3
    expect(imagesIn(vault.docs.get(ID(2))!.body)).toEqual([3, 1, 2]);
    expect(body()).toBe('原文');
    expect(vault.docs.get(ID(1))!.body).toBe('原文');
    expect(vault.conflicts).toEqual([]);
  });

  it('組字中完成的圖片，若隨即切換篇目，仍寫回原篇', async () => {
    const vault = install([doc(2, '原篇'), doc(1, '另一篇')]);
    vault.assets.pickImages.mockResolvedValue(picks('a'));
    await open('原篇');
    const editor = view();
    Object.defineProperty(editor, 'composing', { get: () => true });
    fireEvent.click(screen.getByRole('button', { name: '插入圖片' }));
    await settle();
    expect(editor.state.doc.toString()).toBe('原文');
    await act(() => useJournalStore.getState().openEntry(ID(1)));
    await settle();
    expect(imagesIn(vault.docs.get(ID(2))!.body)).toHaveLength(1);
  });

  it('空白稿還沒存就離開，圖片無處可放時明確告知', async () => {
    const vault = install([]);
    vault.assets.pickImages.mockResolvedValue(picks('a'));
    let finish!: () => void;
    vi.mocked(encodeImageToWebp).mockImplementation(
      () => new Promise((r) => { finish = () => r({ webp: new Uint8Array(1), width: 1, height: 1 }); }),
    );
    render(<Journal vaultPath="C:/vault" />);
    await screen.findByLabelText('篇名');
    fireEvent.click(screen.getByRole('button', { name: '插入圖片' }));
    await settle();
    act(() => useJournalStore.getState().openBlankDraft());
    finish();
    await settle();
    expect(screen.getByRole('alert').textContent).toContain('圖片沒有插入');
    expect(body()).toBe('');
  });
});

describe('珍藏', () => {
  it('打字未存時按 Ctrl+D：文字與珍藏一起存、沒有衝突、編輯器不重建，清單立即有標記', async () => {
    const vault = install([doc(1, '今晚')]);
    await open('今晚');
    expect(starButton().getAttribute('aria-pressed')).toBe('false');
    const editor = document.querySelector('.cm-editor');
    const editorKey = useJournalStore.getState().active!.editorKey;
    act(() => view().dispatch({ changes: { from: 2, insert: '，還沒存' } }));
    key('d');
    expect(starButton().getAttribute('aria-pressed')).toBe('true');
    expect(starButton().textContent).toBe('已珍藏');
    act(() => view().dispatch({ changes: { from: body().length, insert: '，繼續寫' } }));
    key('s');
    await settle();
    expect(vault.docs.get(ID(1))).toMatchObject({ starred: true, body: '原文，還沒存，繼續寫' });
    expect(vault.conflicts).toEqual([]);
    expect(within(screen.getByRole('list', { name: '日記時間軸' })).getByRole('img', { name: '已珍藏' })).toBeTruthy();
    expect(document.querySelector('.cm-editor')).toBe(editor);
    expect(useJournalStore.getState().active!.editorKey).toBe(editorKey);

    key('d', { repeat: true });
    expect(starButton().textContent).toBe('已珍藏');
  });

  it('按下珍藏立刻切換篇目不會遺失；空白稿的珍藏隨第一次存檔寫入', async () => {
    const vault = install([doc(2, '原篇'), doc(1, '另一篇')]);
    await open('原篇');
    fireEvent.click(starButton());
    fireEvent.click(screen.getByRole('button', { name: /另一篇/ }));
    await screen.findByDisplayValue('另一篇');
    expect(starButton().textContent).toBe('珍藏');
    expect(vault.docs.get(ID(2))!.starred).toBe(true);

    key('n');
    await waitFor(() => expect(screen.getByLabelText('篇名')).toHaveProperty('value', ''));
    key('d');
    await settle();
    expect(vault.entries.create).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('篇名'), { target: { value: '新稿' } });
    key('s');
    await settle();
    expect(vault.docs.get(ID(9))).toMatchObject({ title: '新稿', starred: true });
  });

  it('珍藏分頁只列珍藏並分組；搜尋限定在珍藏，可改搜全部；取消珍藏即時移除', async () => {
    const vault = install([
      doc(3, '雨夜', { starred: true }),
      doc(2, '雨天'),
      doc(1, '雨後', { starred: true, localDate: '2025-03-01' }),
    ]);
    await open('雨夜');
    const editor = document.querySelector('.cm-editor');
    key('3');
    const list = await screen.findByRole('list', { name: '珍藏的日記' });
    expect(within(list).getAllByRole('listitem').map((el) => el.textContent)).toEqual([
      expect.stringContaining('雨夜'),
      expect.stringContaining('雨後'),
    ]);
    expect(within(list).getAllByRole('heading')).toHaveLength(2);

    const input = screen.getByLabelText('搜尋日記') as HTMLInputElement;
    expect(input.placeholder).toBe('搜尋珍藏');
    fireEvent.change(input, { target: { value: '雨' } });
    expect(await screen.findByText('珍藏中找到 2 篇')).toBeTruthy();
    expect(vault.entries.search).toHaveBeenLastCalledWith('雨', { starredOnly: true });
    expect(screen.getByRole('tab', { name: '珍藏' }).getAttribute('aria-selected')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: '搜尋全部日記' }));
    expect(await screen.findByText('找到 3 篇')).toBeTruthy();
    expect(input.value).toBe('雨');

    fireEvent.click(screen.getByRole('tab', { name: '珍藏' }));
    expect(input.value).toBe('');
    fireEvent.click(starButton());
    await settle();
    expect(within(screen.getByRole('list', { name: '珍藏的日記' })).getAllByRole('listitem')).toHaveLength(1);
    expect(document.querySelector('.cm-editor')).toBe(editor);
  });

  it('沒有珍藏時顯示引導；日曆以星形標示並在名稱說明', async () => {
    install([doc(1, '今晚')], { defaultView: 'favorites' });
    await open('今晚');
    expect(screen.getByText(/還沒有珍藏的日記/)).toBeTruthy();
    cleanup();
    const { container } = render(
      <Calendar
        entries={[doc(1, 'a', { starred: true, localDate: '2026-12-26' }), doc(2, 'b', { localDate: '2026-12-26' })]}
        activeEntryId={null}
        today="2026-12-26"
        onSelectEntry={vi.fn()}
        onCreateForDate={vi.fn()}
      />,
    );
    const cell = screen.getByRole('button', { name: '2026-12-26（有日記，含珍藏）' });
    expect(cell.querySelectorAll('.calendar-cell__star')).toHaveLength(1);
    expect(cell.querySelectorAll('.calendar-cell__dot')).toHaveLength(1);
    expect(container.querySelectorAll('.calendar-cell__star')).toHaveLength(1);
  });
});

describe('珍藏設定', () => {
  it('置頂立即生效：珍藏移到最上方並標明日期、不重複；預設檢視只影響下次解鎖；編輯器不重建', async () => {
    const vault = install([
      doc(3, '今天寫的'),
      doc(1, '去年的', { starred: true, localDate: '2025-03-01' }),
    ]);
    await open('今天寫的');
    const editor = document.querySelector('.cm-editor');
    const titles = () =>
      within(screen.getByRole('list', { name: '日記時間軸', hidden: true }))
        .getAllByRole('listitem', { hidden: true })
        .map((el) => el.textContent);
    expect(titles()[0]).toContain('今天寫的');

    key(',');
    const pin = screen.getByRole('switch', { name: '在時間軸置頂' }) as HTMLInputElement;
    expect(pin.checked).toBe(false);
    expect((screen.getByRole('switch', { name: '刪除前加強確認' }) as HTMLInputElement).checked).toBe(true);
    fireEvent.click(pin);
    fireEvent.click(screen.getByRole('radio', { name: '日曆' }));
    await settle();
    expect(vault.update.mock.calls.map(([patch]) => patch)).toEqual([{ pinFavorites: true }, { defaultView: 'calendar' }]);
    expect(titles()).toHaveLength(2);
    expect(titles()[0]).toContain('去年的');
    expect(titles()[0]).toContain('2025 年 3 月 1 日 星期六');
    expect(document.querySelector('.cm-editor')).toBe(editor);

    cleanup();
    useJournalStore.getState().reset();
    await open('今天寫的');
    expect(screen.getByRole('grid', { name: '日曆' })).toBeTruthy();
  });

  it('刪除珍藏日記須先勾選確認；一般日記與關閉設定時維持原本的對話框', async () => {
    const vault = install([doc(3, '珍貴的', { starred: true }), doc(2, '普通的'), doc(1, '也珍貴', { starred: true })]);
    await open('珍貴的');
    const openDelete = () => {
      fireEvent.click(screen.getByRole('button', { name: '更多' }));
      fireEvent.click(screen.getByRole('menuitem', { name: '刪除這篇' }));
      return screen.getByRole('button', { name: '刪除' }) as HTMLButtonElement;
    };
    let button = openDelete();
    expect(screen.getByRole('dialog', { name: '刪除珍藏的日記' })).toBeTruthy();
    expect(button.disabled).toBe(true);
    fireEvent.click(button);
    expect(vault.entries.delete).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    // 重新開啟時不沿用上次的勾選
    button = openDelete();
    expect(button.disabled).toBe(true);
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(button);
    await screen.findByDisplayValue('普通的');

    button = openDelete();
    expect(screen.getByRole('dialog', { name: '刪除這篇日記' })).toBeTruthy();
    expect(button.disabled).toBe(false);
    fireEvent.click(button);
    await screen.findByDisplayValue('也珍貴');

    act(() => useSessionStore.setState({ settings: { ...DEFAULT_APP_SETTINGS, confirmFavoriteDelete: false } }));
    expect(openDelete().disabled).toBe(false);
  });
});
