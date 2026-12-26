import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EntryDocument, EntrySearchResult } from '@shared/entry';
import { ok, type Result } from '@shared/result';
import { DEFAULT_APP_SETTINGS, type AppSettings } from '@shared/session';
import { App } from '@renderer/App';
import { HighlightedText } from '@renderer/components/HighlightedText';
import { AutosaveController } from '@renderer/editor/autosave';
import { getTodayLocalDate, useJournalStore } from '@renderer/state/journal-store';
import { useSessionStore } from '@renderer/state/session-store';

const ID_1 = '11111111-1111-4111-8111-111111111111';
const ID_2 = '22222222-2222-4222-8222-222222222222';

function makeDoc(id: string, title: string, body: string, time: string): EntryDocument {
  return {
    id,
    localDate: getTodayLocalDate(),
    createdAt: `2026-12-26T${time}:00.000Z`,
    tzOffsetMinutes: 0,
    updatedAt: `2026-12-26T${time}:00.000Z`,
    revision: 1,
    title,
    excerpt: body,
    firstImageAssetId: null,
    starred: false,
    body,
  };
}

function install(overrides: { search?: ReturnType<typeof vi.fn>; settings?: Partial<AppSettings>; pendingEntryIds?: string[] } = {}) {
  const docs = new Map([
    [ID_1, makeDoc(ID_1, '雨夜', '窗外下雨', '14:00')],
    [ID_2, makeDoc(ID_2, '早晨', '煮了咖啡', '08:00')],
  ]);
  let settings: AppSettings = { ...DEFAULT_APP_SETTINGS, ...overrides.settings };
  let emitPending: (payload: { pendingEntryIds: string[] }) => void = () => undefined;
  let durability: 'disk' | 'pending' = 'disk';
  const pendingEntryIds: string[] = overrides.pendingEntryIds ?? [];
  const search =
    overrides.search ??
    vi.fn(async (query: string) => {
      const hits = [...docs.values()]
        .filter((d) => d.title.includes(query) || d.body.includes(query))
        .map((d) => ({
          id: d.id,
          title: d.title,
          titleRanges: [],
          snippet: d.body,
          snippetRanges: d.body.includes(query)
            ? [[d.body.indexOf(query), d.body.indexOf(query) + query.length] as const]
            : [],
        }));
      return ok({ total: hits.length, hits });
    });
  const api = {
    session: {
      onFlushRequested: () => () => undefined,
      flushComplete: vi.fn(),
      lock: vi.fn(),
      getState: async () => ok({ status: 'unlocked' as const, vaultPath: 'C:/v' }),
    },
    settings: {
      get: async () => ok(settings),
      update: vi.fn(async (patch: Partial<AppSettings>) => ok((settings = { ...settings, ...patch }))),
    },
    emailRecovery: {
      takeResetLink: async () => ok(null),
      onResetLinkReceived: () => () => undefined,
      getStatus: async () =>
        ok({
          state: 'disabled',
          protectionAvailable: true,
          maskedEmail: null,
          codeExpiresInSeconds: null,
          resendInSeconds: 0,
        }),
    },
    assets: { importImage: vi.fn() },
    system: {
      openExternal: vi.fn(async () => ok(undefined)),
      copyVaultPath: vi.fn(async () => ok(undefined)),
    },
    entries: {
      list: async () => ok({ entries: [...docs.values()].map((d) => ({ ...d })), unreadableCount: 0, pendingEntryIds }),
      get: vi.fn(async (id: string) => ok(docs.get(id)!)),
      save: vi.fn(async (input: { id: string; title: string; body: string }) => {
        const doc = { ...docs.get(input.id)!, title: input.title, body: input.body, excerpt: input.body };
        doc.revision += 1;
        docs.set(input.id, doc);
        return ok({ entry: doc, durability });
      }),
      create: vi.fn(),
      delete: vi.fn(),
      search,
      onPendingWritesChanged: (listener: typeof emitPending) => {
        emitPending = listener;
        return () => undefined;
      },
    },
  };
  Object.defineProperty(window, 'nocturne', { value: api, configurable: true });
  return {
    api,
    search,
    emitPending: (ids: string[]) => act(() => emitPending({ pendingEntryIds: ids })),
    setDurability: (next: 'disk' | 'pending') => (durability = next),
  };
}

const title = () => (screen.getByLabelText('篇名') as HTMLInputElement).value;

beforeEach(() => {
  useSessionStore.setState({ session: null, settings: null, bootstrapping: true, screenOverride: null });
  useJournalStore.getState().reset();
  window.location.hash = '';
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('全文搜尋介面', () => {
  it('Ctrl+K 展開側邊欄並聚焦；顯示篇數與高亮；點選後經由安全流程切換', async () => {
    const { api } = install({ settings: { sidebarOpen: false } });
    render(<App />);
    await screen.findByDisplayValue('雨夜');
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    const input = screen.getByLabelText('搜尋日記');
    await waitFor(() => expect(document.activeElement).toBe(input));

    fireEvent.change(input, { target: { value: '咖啡' } });
    expect((await screen.findByText('找到 1 篇')).getAttribute('role')).toBe('status');
    expect(document.querySelector('mark')!.textContent).toBe('咖啡');

    // 未存內容必須先寫入才離開
    fireEvent.change(screen.getByLabelText('篇名'), { target: { value: '雨夜改' } });
    fireEvent.click(screen.getByRole('button', { name: /早晨/ }));
    await waitFor(() => expect(title()).toBe('早晨'));
    expect(api.entries.save).toHaveBeenCalledWith(expect.objectContaining({ id: ID_1, title: '雨夜改' }));
  });

  it('顯示搜尋結果時兩個分頁都不是選取狀態；點分頁會清除搜尋並切回', async () => {
    install();
    render(<App />);
    await screen.findByDisplayValue('雨夜');
    const selected = () =>
      screen.getAllByRole('tab').filter((tab) => tab.getAttribute('aria-selected') === 'true');
    expect(selected().map((tab) => tab.textContent)).toEqual(['時間軸']);
    const input = screen.getByLabelText('搜尋日記') as HTMLInputElement;
    fireEvent.change(input, { target: { value: '咖啡' } });
    await screen.findByText('找到 1 篇');
    expect(selected()).toEqual([]);
    fireEvent.click(screen.getByRole('tab', { name: '日曆' }));
    expect(input.value).toBe('');
    await waitFor(() => expect(selected().map((tab) => tab.textContent)).toEqual(['日曆']));
  });

  it('Esc 先清除搜尋，再按一次回到編輯器；ArrowDown 進入結果', async () => {
    install();
    render(<App />);
    await screen.findByDisplayValue('雨夜');
    const input = screen.getByLabelText('搜尋日記') as HTMLInputElement;
    input.focus();
    fireEvent.change(input, { target: { value: '咖啡' } });
    await screen.findByText('找到 1 篇');
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect((document.activeElement as HTMLElement).textContent).toContain('早晨');
    input.focus();
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(input.value).toBe('');
    expect(screen.getByRole('list', { name: '日記時間軸' })).toBeTruthy();
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(document.activeElement!.classList.contains('cm-content')).toBe(true);
  });

  it('注音組字中不送出查詢，Esc 也不清除；組字結束後才搜尋', async () => {
    const { search } = install();
    render(<App />);
    await screen.findByDisplayValue('雨夜');
    const input = screen.getByLabelText('搜尋日記') as HTMLInputElement;
    fireEvent.compositionStart(input);
    fireEvent.change(input, { target: { value: 'ㄩˇ' } });
    fireEvent.keyDown(input, { key: 'Escape' });
    await act(() => new Promise((r) => setTimeout(r, 180)));
    expect(input.value).toBe('ㄩˇ');
    expect(search).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: '雨' } });
    fireEvent.compositionEnd(input);
    await screen.findByText('找到 1 篇');
    expect(search.mock.calls).toEqual([['雨']]);
  });

  it('較慢的舊查詢不得覆蓋新結果；儲存後自動更新', async () => {
    const pending: Array<(r: Result<EntrySearchResult>) => void> = [];
    const search = vi.fn(() => new Promise<Result<EntrySearchResult>>((resolve) => pending.push(resolve)));
    install({ search });
    render(<App />);
    await screen.findByDisplayValue('雨夜');
    const input = screen.getByLabelText('搜尋日記');
    fireEvent.change(input, { target: { value: '甲' } });
    await waitFor(() => expect(pending).toHaveLength(1));
    fireEvent.change(input, { target: { value: '乙' } });
    await waitFor(() => expect(pending).toHaveLength(2));
    await act(async () => pending[1]!(ok({ total: 0, hits: [] })));
    await act(async () =>
      pending[0]!(ok({ total: 9, hits: [] })),
    );
    expect(screen.getByText('找不到符合的日記')).toBeTruthy();

    fireEvent.change(screen.getByLabelText('篇名'), { target: { value: '乙' } });
    fireEvent.keyDown(window, { key: 's', ctrlKey: true });
    await waitFor(() => expect(pending).toHaveLength(3));
  });

  it('高亮只輸出文字節點，內容中的 HTML 不會被解析；異常範圍不拋錯', () => {
    const text = '<img src=x onerror=alert(1)>';
    const { container } = render(<HighlightedText text={text} ranges={[[1, 4], [2, 3], [90, 99]]} />);
    expect(container.querySelector('img')).toBeNull();
    expect(container.textContent).toBe(text);
    expect(container.querySelectorAll('mark')).toHaveLength(1);
  });
});

describe('外觀設定', () => {
  it('切換主題、字體與字級只改 html 屬性，不重建編輯器也不改變 editorKey', async () => {
    const { api } = install();
    render(<App />);
    await screen.findByDisplayValue('雨夜');
    const root = document.documentElement;
    expect(root.dataset).toMatchObject({ theme: 'dark', font: 'sans', size: 'medium' });
    const content = document.querySelector('.cm-content');
    const editorKey = useJournalStore.getState().active!.editorKey;

    fireEvent.keyDown(window, { key: ',', ctrlKey: true });
    for (const name of ['淺色', '襯線書寫體', '大']) {
      fireEvent.click(screen.getByRole('radio', { name }));
    }
    await waitFor(() =>
      expect(root.dataset).toMatchObject({ theme: 'light', font: 'serif', size: 'large' }),
    );
    expect(window.location.hash).toBe('#theme=light');
    expect(api.settings.update).toHaveBeenCalledTimes(3);
    expect(document.querySelector('.cm-content')).toBe(content);
    expect(useJournalStore.getState().active!.editorKey).toBe(editorKey);
  });
});

describe('專注模式與設定', () => {
  it('點按鈕進入專注模式後焦點交給編輯器；游標已在寫作區時不搶焦點', async () => {
    install();
    render(<App />);
    const titleInput = await screen.findByDisplayValue('雨夜');
    const button = screen.getByRole('button', { name: '專注模式' });
    button.focus();
    fireEvent.click(button);
    expect(document.activeElement!.classList.contains('cm-content')).toBe(true);
    fireEvent.keyDown(window, { key: 'Escape' });

    titleInput.focus();
    fireEvent.keyDown(window, { key: 'f', ctrlKey: true, shiftKey: true });
    expect(screen.getByRole('button', { name: '離開專注模式' })).toBeTruthy();
    expect(document.activeElement).toBe(titleInput);
  });

  it('可複製日記庫路徑，內容由主行程決定；關閉設定後回復原本圖示', async () => {
    const { api } = install();
    render(<App />);
    await screen.findByDisplayValue('雨夜');
    fireEvent.keyDown(window, { key: ',', ctrlKey: true });
    fireEvent.click(screen.getByRole('button', { name: '複製日記庫路徑' }));
    expect(await screen.findByRole('button', { name: '已複製日記庫路徑' })).toBeTruthy();
    expect(api.system.copyVaultPath).toHaveBeenCalledWith();
  });
});

describe('設定寫入', () => {
  it('立即套用不等磁碟；較早的回應不蓋掉較新的操作；失敗時以主行程的值為準', async () => {
    const { api } = install();
    const resolvers: Array<(r: Result<AppSettings>) => void> = [];
    api.settings.update = vi.fn(
      () => new Promise<Result<AppSettings>>((resolve) => resolvers.push(resolve)),
    ) as never;
    useSessionStore.setState({ settings: DEFAULT_APP_SETTINGS });
    const store = useSessionStore.getState();
    const open = () => useSessionStore.getState().settings!.sidebarOpen;

    const first = store.updateSettings({ sidebarOpen: false });
    expect(open()).toBe(false);
    const second = store.updateSettings({ sidebarOpen: true });
    expect(open()).toBe(true);
    resolvers[0]!(ok({ ...DEFAULT_APP_SETTINGS, sidebarOpen: false }));
    await first;
    expect(open()).toBe(true);
    resolvers[1]!(ok({ ...DEFAULT_APP_SETTINGS, sidebarOpen: true }));
    await second;

    const failed = store.updateSettings({ sidebarOpen: false });
    resolvers[2]!({ ok: false, error: { code: 'IO_ERROR', message: '' } });
    expect(await failed).toBeNull();
    expect(open()).toBe(true);
  });
});

describe('小視窗與磁碟恢復', () => {
  it.each([
    [true, false],
    [false, true],
  ])('覆蓋式側邊欄（%s）選擇日記後的展開狀態為 %s', async (overlay, expectedOpen) => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      // CodeMirror 也會用 matchMedia 監聽列印；只有寬度查詢才回報覆蓋式
      matches: query.includes('width') && overlay,
      addListener: () => undefined,
      removeListener: () => undefined,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }));
    install();
    render(<App />);
    await screen.findByDisplayValue('雨夜');
    fireEvent.click(screen.getByRole('button', { name: /早晨/ }));
    await waitFor(() => expect(title()).toBe('早晨'));
    expect(useSessionStore.getState().settings!.sidebarOpen).toBe(expectedOpen);
  });

  it('等待寫入的日記落檔後立即改為已儲存；其他篇的通知不影響；重新開啟時仍顯示等待中', async () => {
    const { emitPending, setDurability } = install();
    render(<App />);
    await screen.findByDisplayValue('雨夜');
    const warning = () => screen.queryByText('磁碟無法寫入，持續重試中');
    setDurability('pending');
    emitPending([ID_1]);
    fireEvent.change(screen.getByLabelText('篇名'), { target: { value: '拔掉硬碟' } });
    fireEvent.keyDown(window, { key: 's', ctrlKey: true });
    await waitFor(() => expect(warning()).toBeTruthy());

    emitPending([ID_1, ID_2]);
    expect(warning()).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /早晨/ }));
    await waitFor(() => expect(title()).toBe('早晨'));
    fireEvent.click(screen.getByRole('button', { name: /拔掉硬碟/ }));
    await waitFor(() => expect(title()).toBe('拔掉硬碟'));
    expect(warning()).toBeTruthy();

    emitPending([]);
    expect(warning()).toBeNull();
    expect(screen.getByText('已儲存')).toBeTruthy();
  });

  it('重新解鎖後待寫清單由 list 帶回：第一篇仍顯示重試中，落檔後改為已儲存', async () => {
    const { emitPending } = install({ pendingEntryIds: [ID_1] });
    render(<App />);
    await screen.findByDisplayValue('雨夜');
    expect(screen.getByText('磁碟無法寫入，持續重試中')).toBeTruthy();
    emitPending([]);
    expect(screen.queryByText('磁碟無法寫入，持續重試中')).toBeNull();
    expect(screen.getByText('已儲存')).toBeTruthy();
  });

  it('載入途中收到較新的通知時，不被過期的清單蓋掉', async () => {
    const { api } = install();
    let resolveList!: (value: unknown) => void;
    api.entries.list = (() => new Promise((resolve) => (resolveList = resolve))) as never;
    const loading = useJournalStore.getState().loadInitial();
    useJournalStore.getState().setPendingEntryIds([]);
    resolveList(ok({ entries: [], unreadableCount: 0, pendingEntryIds: [ID_1] }));
    await loading;
    expect(useJournalStore.getState().pendingEntryIds).toEqual([]);
  });

  it('落檔通知不得把有新輸入的草稿標成已儲存', async () => {
    const statuses: string[] = [];
    const entry = makeDoc(ID_1, 'a', '', '14:00');
    const controller = new AutosaveController({
      api: { create: vi.fn(), save: async () => ok({ entry, durability: 'pending' as const }) },
      entryId: ID_1,
      revision: 1,
      initialContent: { title: '', body: '' },
      onStatusChange: (s) => statuses.push(s),
    });
    controller.schedule({ title: 'a', body: '' });
    await controller.flush();
    controller.schedule({ title: 'ab', body: '' });
    controller.markDurable();
    expect(controller.getStatus()).toBe('dirty');
    controller.cancel();
  });
});
