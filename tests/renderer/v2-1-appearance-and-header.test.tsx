import { EditorView } from '@codemirror/view';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CreateEntryInput, EntryDocument, SaveEntryInput } from '@shared/entry';
import { momentToCreatedAt } from '@shared/entry-moment';
import { countWords, extractAssetIds } from '@shared/markdown-text';
import { err, ok } from '@shared/result';
import { DEFAULT_APP_SETTINGS, type AppSettings } from '@shared/session';
import { App } from '@renderer/App';
import { getTodayLocalDate, shiftLocalDate } from '@renderer/lib/dates';
import { useJournalStore } from '@renderer/state/journal-store';
import { useSessionStore } from '@renderer/state/session-store';

const ID = (n: number) => `${String(n).repeat(8)}-1111-4111-8111-111111111111`;
const today = getTodayLocalDate();
const yesterday = shiftLocalDate(today, -1);
const IMAGE = { fileName: `${ID(7)}.png`, kind: 'image' } as const;
const VIDEO = { fileName: `${ID(8)}.mp4`, kind: 'video' } as const;
const PORTRAIT = { fileName: `${ID(6)}.webp`, kind: 'image' } as const;

function doc(n: number, title: string, time: string, body = '原文'): EntryDocument {
  const createdAt = `${today}T${time}:30.000Z`;
  return {
    id: ID(n),
    localDate: today,
    createdAt,
    tzOffsetMinutes: 0,
    updatedAt: createdAt,
    revision: 1,
    title,
    excerpt: body.slice(0, 20),
    firstImageAssetId: extractAssetIds(body)[0] ?? null,
    starred: false,
    body,
  };
}

let flushRequested: (req: { requestId: string }) => void;

function install(initial: EntryDocument[], patch: Partial<AppSettings> = {}) {
  const docs = new Map(initial.map((d) => [d.id, d]));
  let settings: AppSettings = { ...DEFAULT_APP_SETTINGS, ...patch };
  const save = vi.fn(async (input: SaveEntryInput) => {
    await new Promise((r) => setTimeout(r, 5));
    const current = docs.get(input.id)!;
    if (current.revision !== input.baseRevision) return err('REVISION_CONFLICT', '');
    const next: EntryDocument = {
      ...current,
      title: input.title,
      body: input.body,
      excerpt: input.body.slice(0, 20),
      firstImageAssetId: extractAssetIds(input.body)[0] ?? null,
      revision: current.revision + 1,
      ...(input.moment
        ? {
            localDate: input.moment.localDate,
            createdAt: momentToCreatedAt(input.moment, current.tzOffsetMinutes, current.createdAt),
          }
        : {}),
    };
    docs.set(input.id, next);
    return ok({ entry: next, durability: 'disk' as const });
  });
  const create = vi.fn(async (input: CreateEntryInput) => {
    const base = doc(9, input.title, '12:00', input.body);
    const next = {
      ...base,
      localDate: input.moment?.localDate ?? input.localDate ?? today,
      createdAt: input.moment ? momentToCreatedAt(input.moment, 0) : base.createdAt,
    };
    docs.set(next.id, next);
    return ok({ entry: next, durability: 'disk' as const });
  });
  const update = vi.fn(async (p: Partial<AppSettings>) => ok((settings = { ...settings, ...p })));
  const appearance = {
    chooseMedia: vi.fn(async (slot: 'wallpaper' | 'portrait') =>
      ok((settings = { ...settings, [slot]: slot === 'wallpaper' ? IMAGE : PORTRAIT }) as AppSettings | null)),
    removeMedia: vi.fn(async (slot: 'wallpaper' | 'portrait') => ok((settings = { ...settings, [slot]: null }))),
  };
  const flushComplete = vi.fn(async () => ok(undefined));
  Object.defineProperty(window, 'nocturne', {
    configurable: true,
    value: {
      session: {
        getState: async () => ok({ status: 'unlocked', vaultPath: 'C:/v' }),
        onFlushRequested: (listener: typeof flushRequested) => {
          flushRequested = listener;
          return () => undefined;
        },
        flushComplete,
        lock: vi.fn(),
      },
      system: { openExternal: vi.fn(), copyVaultPath: vi.fn() },
      settings: { get: async () => ok(settings), update },
      appearance,
      emailRecovery: {
        takeResetLink: async () => ok(null),
        onResetLinkReceived: () => () => undefined,
        getStatus: async () =>
          ok({ state: 'disabled', protectionAvailable: true, maskedEmail: null, codeExpiresInSeconds: null, resendInSeconds: 0 }),
      },
      assets: { importImage: vi.fn(), pickImages: vi.fn(), readPickedImage: vi.fn() },
      entries: {
        list: async () => ok({ entries: [...docs.values()], unreadableCount: 0, pendingEntryIds: [] }),
        get: async (id: string) => ok(docs.get(id)!),
        save,
        create,
        delete: vi.fn(),
        search: async () => ok({ total: 0, hits: [] }),
        onPendingWritesChanged: () => () => undefined,
      },
    },
  });
  return { docs, save, create, update, appearance, flushComplete };
}

const html = document.documentElement;
const settle = (ms = 60) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const view = () => EditorView.findFromDOM(document.querySelector<HTMLElement>('.cm-editor')!)!;
const type = (text: string) =>
  act(() => view().dispatch({ changes: { from: view().state.doc.length, insert: text } }));
const dateButton = () => screen.getByTitle('修改日期與時間');
const wallpaper = () => screen.queryByTestId('wallpaper');
const gallery = (options: object = {}) =>
  fireEvent.keyDown(window, { key: 'H', ctrlKey: true, shiftKey: true, ...options });

async function open(title: string) {
  render(<App />);
  await screen.findByDisplayValue(title);
}

let play: ReturnType<typeof vi.fn>;
let pause: ReturnType<typeof vi.fn>;
let hidden = false;
let reducedMotion = false;

beforeEach(() => {
  useSessionStore.setState({ session: null, settings: null, bootstrapping: true, screenOverride: null });
  useJournalStore.getState().reset();
  play = vi.fn(async () => undefined);
  pause = vi.fn();
  // jsdom 沒有實作影片播放與 matchMedia
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(play as never);
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(pause as never);
  hidden = false;
  reducedMotion = false;
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
  vi.stubGlobal('matchMedia', (query: string) => ({
    get matches() {
      return query.includes('reduced-motion') && reducedMotion;
    },
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
});

afterEach(async () => {
  await useSessionStore.getState().flushSettings();
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('篇首日期與字數', () => {
  it('修改日期：與未存文字一次送出，時間軸重新分組，編輯器不重建', async () => {
    const vault = install([doc(2, '較晚', '10:00'), doc(1, '較早', '08:00')]);
    await open('較晚');
    const editor = document.querySelector('.cm-editor');
    const { editorKey } = useJournalStore.getState().active!;
    type('，還沒存的一句');
    fireEvent.click(dateButton());
    const dialog = screen.getByRole('dialog', { name: '修改日期與時間' });
    fireEvent.click(within(dialog).getByRole('button', { name: '改為前一天' }));
    fireEvent.change(within(dialog).getByLabelText('時間'), { target: { value: '23:50' } });
    fireEvent.click(within(dialog).getByRole('button', { name: '套用' }));
    expect(screen.queryByRole('dialog', { name: '修改日期與時間' })).toBeNull();
    expect(dateButton().textContent).toContain('23:50');
    type('，套用後繼續寫');
    await settle(1_000);

    const saved = vault.docs.get(ID(2))!;
    expect(saved).toMatchObject({ localDate: yesterday, body: '原文，還沒存的一句，套用後繼續寫' });
    expect(saved.createdAt).toBe(`${yesterday}T23:50:30.000Z`);
    expect(vault.save.mock.calls[0]![0]).toMatchObject({
      moment: { localDate: yesterday, time: '23:50' },
      body: '原文，還沒存的一句',
    });
    const rows = within(screen.getByRole('list', { name: '日記時間軸' })).getAllByRole('listitem');
    expect(rows.map((row) => /較早|較晚/.exec(row.textContent ?? '')![0])).toEqual(['較早', '較晚']);
    expect(document.querySelector('.cm-editor')).toBe(editor);
    expect(useJournalStore.getState().active!.editorKey).toBe(editorKey);
    expect(screen.queryByText('這篇在別處被更動過')).toBeNull();
  });

  it('未來日期與空白不能套用；Esc 只關閉小視窗；沒有改變時不送出', async () => {
    const vault = install([doc(1, '今晚', '08:00')]);
    await open('今晚');
    fireEvent.click(dateButton());
    const date = screen.getByLabelText('日期');
    const apply = () => screen.getByRole('button', { name: '套用' });
    fireEvent.change(date, { target: { value: shiftLocalDate(today, 1) } });
    expect(screen.getByRole('alert').textContent).toBe('不能改到未來的日期');
    expect(apply()).toHaveProperty('disabled', true);
    fireEvent.change(date, { target: { value: '' } });
    expect(apply()).toHaveProperty('disabled', true);
    fireEvent.keyDown(date, { key: 'Escape' });
    expect(screen.queryByLabelText('日期')).toBeNull();
    expect(document.activeElement).toBe(dateButton());
    fireEvent.click(dateButton());
    fireEvent.click(apply());
    await settle();
    expect(vault.save).not.toHaveBeenCalled();
  });

  it('空白稿改日期後不建立檔案，寫下內容才以該日期建立', async () => {
    const vault = install([]);
    render(<App />);
    await screen.findByLabelText('篇名');
    fireEvent.click(dateButton());
    fireEvent.click(screen.getByRole('button', { name: '改為前一天' }));
    fireEvent.click(screen.getByRole('button', { name: '套用' }));
    await settle();
    expect(vault.create).not.toHaveBeenCalled();
    type('補寫昨天');
    await settle(1_000);
    expect(vault.create).toHaveBeenCalledTimes(1);
    expect(vault.create.mock.calls[0]![0].moment?.localDate).toBe(yesterday);
  });

  it('字數隨輸入更新，不計 Markdown 記號', async () => {
    install([doc(1, '今晚', '08:00', '# 標題\n\n**下雨** and coffee')]);
    await open('今晚');
    expect(countWords('# 標題\n\n**下雨** and coffee')).toBe(6);
    expect(screen.getByText('6 字')).toBeTruthy();
    type('，晚安');
    await waitFor(() => expect(screen.getByText('8 字')).toBeTruthy());
  });
});

describe('卡片縮圖', () => {
  it('只對有圖的日記顯示，經由 nocturne-asset 載入；讀不到時移除', async () => {
    install([doc(2, '有圖', '10:00', `![](nocturne-asset://image/${ID(5)})`), doc(1, '沒圖', '08:00')]);
    await open('有圖');
    const thumbs = document.querySelectorAll<HTMLImageElement>('.timeline-item__thumb');
    expect([...thumbs].map((t) => t.src)).toEqual([`nocturne-asset://image/${ID(5)}`]);
    fireEvent.error(thumbs[0]!);
    expect(document.querySelector('.timeline-item__thumb')).toBeNull();
  });
});

describe('自訂背景、立繪與鑑賞模式', () => {
  it('預設關閉；選了背景才出現毛玻璃、滑桿與鑑賞按鈕；移除後全部還原，編輯器不重建', async () => {
    const vault = install([doc(1, '今晚', '08:00')]);
    await open('今晚');
    const editor = document.querySelector('.cm-editor');
    const { editorKey } = useJournalStore.getState().active!;
    expect(html.dataset['wallpaper']).toBeUndefined();
    expect(wallpaper()).toBeNull();
    expect(screen.queryByRole('button', { name: '隱藏介面（鑑賞桌布）' })).toBeNull();
    gallery();
    expect(document.querySelector('.journal-shell--gallery')).toBeNull();

    fireEvent.keyDown(window, { key: ',', ctrlKey: true });
    expect(screen.queryByLabelText('背景暗度')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '選擇圖片或影片…' }));
    const dim = await screen.findByLabelText('背景暗度');
    expect(html.dataset['wallpaper']).toBe('on');
    expect(wallpaper()!.querySelector('img')!.src).toBe(`nocturne-media://appearance/${IMAGE.fileName}`);

    // 拖曳途中立即反映，停下後只寫入一次
    for (const value of ['10', '20', '30']) fireEvent.change(dim, { target: { value } });
    fireEvent.change(screen.getByLabelText('背景模糊度'), { target: { value: '0' } });
    expect(html.style.getPropertyValue('--wallpaper-dim')).toBe('0.3');
    expect(html.style.getPropertyValue('--wallpaper-blur')).toBe('0px');
    expect(vault.update).not.toHaveBeenCalled();
    await settle(400);
    expect(vault.update.mock.calls).toEqual([[{ wallpaperDim: 30, wallpaperBlur: 0 }]]);

    fireEvent.click(screen.getByRole('button', { name: '選擇立繪…' }));
    const scale = await screen.findByLabelText('立繪大小');
    fireEvent.change(scale, { target: { value: '140' } });
    fireEvent.change(screen.getByLabelText('立繪不透明度'), { target: { value: '40' } });
    expect(html.style.getPropertyValue('--portrait-scale')).toBe('1.4');
    expect(html.style.getPropertyValue('--portrait-opacity')).toBe('0.4');
    expect(document.querySelector<HTMLImageElement>('.portrait')!.src).toContain(PORTRAIT.fileName);

    fireEvent.click(within(screen.getByRole('group', { name: '自訂背景' })).getByRole('button', { name: '移除' }));
    await waitFor(() => expect(wallpaper()).toBeNull());
    expect(html.dataset['wallpaper']).toBeUndefined();
    expect(document.querySelector('.cm-editor')).toBe(editor);
    expect(useJournalStore.getState().active!.editorKey).toBe(editorKey);
  });

  it('放開滑桿後立刻上鎖，最後的值仍會存檔', async () => {
    const vault = install([doc(1, '今晚', '08:00')], { wallpaper: IMAGE });
    await open('今晚');
    fireEvent.keyDown(window, { key: ',', ctrlKey: true });
    fireEvent.change(screen.getByLabelText('背景暗度'), { target: { value: '80' } });
    await act(async () => flushRequested({ requestId: 'r1' }));
    await waitFor(() => expect(vault.flushComplete).toHaveBeenCalledWith('r1'));
    expect(vault.update).toHaveBeenCalledWith({ wallpaperDim: 80 });
    await settle(300);
    expect(vault.update).toHaveBeenCalledTimes(1);
  });

  it('選檔失敗顯示原因，保留原本的背景；取消不改變', async () => {
    const vault = install([doc(1, '今晚', '08:00')], { wallpaper: IMAGE });
    await open('今晚');
    fireEvent.keyDown(window, { key: ',', ctrlKey: true });
    const group = screen.getByRole('group', { name: '自訂背景' });
    vault.appearance.chooseMedia.mockResolvedValueOnce(err('MEDIA_TOO_LARGE', '') as never);
    fireEvent.click(within(group).getByRole('button', { name: '更換' }));
    expect((await within(group).findByRole('alert')).textContent).toMatch(/過大|太大/);
    vault.appearance.chooseMedia.mockResolvedValueOnce(ok(null));
    fireEvent.click(within(group).getByRole('button', { name: '更換' }));
    await waitFor(() => expect(within(group).queryByRole('alert')).toBeNull());
    expect(wallpaper()!.querySelector('img')!.src).toContain(IMAGE.fileName);
  });

  it('影片靜音循環播放；視窗隱藏時暫停，回來後繼續', async () => {
    install([doc(1, '今晚', '08:00')], { wallpaper: VIDEO });
    await open('今晚');
    const video = wallpaper()!.querySelector('video')!;
    expect(video).toMatchObject({ muted: true, loop: true, autoplay: true });
    expect(video.hasAttribute('playsinline')).toBe(true);
    expect(play).toHaveBeenCalledTimes(1);
    hidden = true;
    fireEvent(document, new Event('visibilitychange'));
    expect(pause).toHaveBeenCalledTimes(1);
    hidden = false;
    fireEvent(document, new Event('visibilitychange'));
    expect(play).toHaveBeenCalledTimes(2);
  });

  it('背景無法顯示時退回原本外觀並說明，不影響寫作', async () => {
    install([doc(1, '今晚', '08:00')], { wallpaper: VIDEO });
    await open('今晚');
    gallery();
    fireEvent.error(wallpaper()!.querySelector('video')!);
    expect(wallpaper()).toBeNull();
    expect(html.dataset['wallpaper']).toBeUndefined();
    expect(document.querySelector('.journal-shell--gallery')).toBeNull();
    expect(screen.getByRole('alert').textContent).toContain('無法顯示自訂背景');
  });

  it('視差最多 1.25%；關閉或系統要求減少動畫時不動', async () => {
    install([doc(1, '今晚', '08:00')], { wallpaper: IMAGE, wallpaperParallax: true });
    await open('今晚');
    const layer = () => wallpaper()!.querySelector<HTMLElement>('.wallpaper__layer')!.style.transform;
    fireEvent.mouseMove(window, { clientX: 0, clientY: window.innerHeight });
    await settle();
    expect(layer()).toBe('translate3d(1.25%, -1.25%, 0px)');
    reducedMotion = true;
    fireEvent.mouseMove(window, { clientX: window.innerWidth, clientY: 0 });
    await settle();
    expect(layer()).toBe('translate3d(1.25%, -1.25%, 0px)');
    act(() => void useSessionStore.getState().updateSettingsSoon({ wallpaperParallax: false }));
    expect(layer()).toBe('');
  });

  it('鑑賞模式：介面 inert 但編輯器與捲動、游標保留；Esc、點擊、快捷鍵都能恢復', async () => {
    install([doc(1, '今晚', '08:00')], { wallpaper: IMAGE });
    await open('今晚');
    const editor = view();
    const { editorKey } = useJournalStore.getState().active!;
    act(() => {
      editor.focus();
      editor.dispatch({ selection: { anchor: 1 } });
    });
    const shell = () => document.querySelector('.journal-shell--gallery');
    fireEvent.click(screen.getByRole('button', { name: '隱藏介面（鑑賞桌布）' }));
    expect(shell()).toBeTruthy();
    expect(document.querySelector('.journal-main')!.hasAttribute('inert')).toBe(true);
    // 介面看不見時，其他快捷鍵不作用
    fireEvent.keyDown(window, { key: 'n', ctrlKey: true });
    fireEvent.keyDown(window, { key: ',', ctrlKey: true });
    await settle();
    expect(screen.queryByText('設定')).toBeNull();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(shell()).toBeNull();
    expect(view()).toBe(editor);
    expect(editor.state.selection.main.head).toBe(1);
    expect(editor.contentDOM.contains(document.activeElement)).toBe(true);

    gallery();
    expect(shell()).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '顯示介面' }));
    expect(shell()).toBeNull();
    gallery();
    gallery();
    expect(shell()).toBeNull();
    expect(useJournalStore.getState().active!.editorKey).toBe(editorKey);
  });

  it('正文或篇名組字中按 Ctrl+Shift+H 不進入鑑賞模式；組字結束後可以', async () => {
    install([doc(1, '今晚', '08:00')], { wallpaper: IMAGE });
    await open('今晚');
    const shell = () => document.querySelector('.journal-shell--gallery');
    let composing = true;
    Object.defineProperty(view(), 'composing', { configurable: true, get: () => composing });
    gallery();
    expect(shell()).toBeNull();
    composing = false;
    const title = screen.getByLabelText('篇名');
    fireEvent.compositionStart(title);
    gallery();
    expect(shell()).toBeNull();
    fireEvent.compositionEnd(title);
    gallery({ isComposing: true });
    expect(shell()).toBeNull();
    gallery();
    expect(shell()).toBeTruthy();
  });

  it('專注模式中也能進入鑑賞模式，恢復後仍在專注模式', async () => {
    install([doc(1, '今晚', '08:00')], { wallpaper: IMAGE });
    await open('今晚');
    fireEvent.keyDown(window, { key: 'f', ctrlKey: true, shiftKey: true });
    fireEvent.click(screen.getByRole('button', { name: '隱藏介面（鑑賞桌布）' }));
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(document.querySelector('.journal-shell--gallery')).toBeNull();
    expect(document.querySelector('.journal-shell--focus')).toBeTruthy();
  });

  it('離開主畫面（上鎖）後，毛玻璃、背景與立繪全部移除', async () => {
    install([doc(1, '今晚', '08:00')], { wallpaper: IMAGE, portrait: PORTRAIT });
    await open('今晚');
    expect(document.querySelector('.portrait')).toBeTruthy();
    act(() => useSessionStore.getState().setSession({ status: 'locked', vaultPath: 'C:/v', reason: 'manual' }));
    expect(await screen.findByRole('button', { name: '解鎖' })).toBeTruthy();
    expect(wallpaper()).toBeNull();
    expect(document.querySelector('.portrait')).toBeNull();
    expect(html.dataset['wallpaper']).toBeUndefined();
  });
});
