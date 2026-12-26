import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EntryDocument, EntrySummary } from '@shared/entry';
import { err, ok, type Result } from '@shared/result';
import { DEFAULT_APP_SETTINGS, type AppSettings } from '@shared/session';
import { Journal } from '@renderer/screens/Journal';
import { Calendar } from '@renderer/sidebar/Calendar';
import { Timeline } from '@renderer/sidebar/Timeline';
import { useJournalStore } from '@renderer/state/journal-store';
import { useSessionStore } from '@renderer/state/session-store';

vi.mock('@renderer/editor/image-import', () => ({
  ImageImportError: class extends Error {},
  encodeImageToWebp: vi.fn(),
}));

const ID_1 = '11111111-1111-4111-8111-111111111111';
const ID_2 = '22222222-2222-4222-8222-222222222222';
const ID_3 = '33333333-3333-4333-8333-333333333333';

function todayLocalDate(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

function makeSummary(id: string, title: string, createdAt: string, localDate = todayLocalDate()): EntrySummary {
  return {
    id,
    localDate,
    createdAt,
    tzOffsetMinutes: 480,
    updatedAt: createdAt,
    revision: 1,
    title,
    excerpt: title ? '' : '摘要第一行',
    firstImageAssetId: null,
    starred: false,
  };
}

function makeDoc(summary: EntrySummary, body = ''): EntryDocument {
  return { ...summary, body };
}

const EMAIL_RECOVERY_DISABLED = {
  state: 'disabled' as const,
  protectionAvailable: true,
  maskedEmail: null,
  codeExpiresInSeconds: null,
  resendInSeconds: 0,
};

function mockNocturne(entriesOverrides: Record<string, unknown> = {}) {
  let settings: AppSettings = { ...DEFAULT_APP_SETTINGS };
  const api = {
    session: {
      onFlushRequested: vi.fn(() => () => {}),
      flushComplete: vi.fn(async () => ok(undefined)),
      lock: vi.fn(async () => ok(undefined)),
      getState: vi.fn(async () => ok({ status: 'unlocked' as const, vaultPath: 'C:/vault' })),
    },
    assets: { importImage: vi.fn() },
    emailRecovery: {
      getStatus: vi.fn(async () => ok(EMAIL_RECOVERY_DISABLED)),
      takeResetLink: async () => ok(null),
      onResetLinkReceived: () => () => undefined,
    },
    system: { openExternal: vi.fn(async () => ok(undefined)) },
    settings: {
      get: vi.fn(async () => ok(settings)),
      update: vi.fn(async (patch: Partial<typeof settings>) => {
        settings = { ...settings, ...patch };
        return ok(settings);
      }),
    },
    entries: {
      onPendingWritesChanged: vi.fn(() => () => {}),
      list: vi.fn(async () => ok({ entries: [], unreadableCount: 0, pendingEntryIds: [] })),
      get: vi.fn(async () => err('NOT_FOUND', '')),
      create: vi.fn(),
      save: vi.fn(),
      delete: vi.fn(async () => ok(undefined)),
      ...entriesOverrides,
    },
  };
  Object.defineProperty(window, 'nocturne', { value: api, configurable: true });
  return api;
}

beforeEach(() => {
  useSessionStore.setState({
    session: { status: 'unlocked', vaultPath: 'C:/vault' },
    settings: DEFAULT_APP_SETTINGS,
    bootstrapping: false,
    screenOverride: null,
    pendingSelection: null,
  });
  useJournalStore.getState().reset();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('M5 側邊欄（時間軸、日曆）與大清單', () => {
  it('時間軸正確渲染 2,000 列與無篇名後備顯示', () => {
    const entries: EntrySummary[] = Array.from({ length: 2000 }, (_, i) =>
      makeSummary(
        `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
        i === 0 ? '' : `日記 ${i}`,
        new Date(1798200000000 + i * 1000).toISOString(),
        '2026-12-26',
      ),
    );
    const onSelect = vi.fn();
    render(<Timeline entries={entries} activeEntryId={entries[0]!.id} onSelectEntry={onSelect} />);
    expect(screen.getAllByRole('listitem')).toHaveLength(2000);
    expect(screen.getByText('摘要第一行')).toBeTruthy();
  });

  it('日曆：未來日期不可新增，過去日期可點「在這天寫一篇」', () => {
    const onCreate = vi.fn();
    render(
      <Calendar
        entries={[makeSummary(ID_1, '昨天', '2026-12-25T14:00:00.000Z', '2026-12-25')]}
        activeEntryId={null}
        today="2026-12-26"
        onSelectEntry={vi.fn()}
        onCreateForDate={onCreate}
      />,
    );

    // 確認「回到今天」按鈕文案（B8）
    expect(screen.getByRole('button', { name: '回到今天' })).toBeTruthy();

    // 點選未來日期 2026-12-27：不可顯示「在這天寫一篇」
    fireEvent.click(screen.getByRole('button', { name: '2026-12-27' }));
    expect(screen.queryByRole('button', { name: '在這天寫一篇' })).toBeNull();

    // 點選過去日期 2026-12-25：顯示當天篇目與「在這天寫一篇」
    fireEvent.click(screen.getByRole('button', { name: '2026-12-25（有日記）' }));
    expect(screen.getByText('昨天')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '在這天寫一篇' }));
    expect(onCreate).toHaveBeenCalledWith('2026-12-25');
  });
});

describe('M5 切換競態、刪除恢復、專注模式與快捷鍵', () => {
  it('快速連點切換兩篇時以最後一次為準；get 失敗留在原篇並顯示錯誤', async () => {
    const s1 = makeSummary(ID_1, '第一篇', '2026-12-26T14:03:00.000Z');
    const s2 = makeSummary(ID_2, '第二篇', '2026-12-26T14:02:00.000Z');
    const s3 = makeSummary(ID_3, '第三篇', '2026-12-26T14:01:00.000Z');

    let resolveSecond!: (res: Result<EntryDocument>) => void;
    const get = vi.fn((id: string) => {
      if (id === ID_1) return Promise.resolve(ok(makeDoc(s1, 'body-1')));
      if (id === ID_2) {
        return new Promise<Result<EntryDocument>>((resolve) => {
          resolveSecond = resolve;
        });
      }
      if (id === ID_3) return Promise.resolve(ok(makeDoc(s3, 'body-3')));
      return Promise.resolve(err('NOT_FOUND', ''));
    });

    mockNocturne({
      list: async () => ok({ entries: [s1, s2, s3], unreadableCount: 2, pendingEntryIds: [] }),
      get,
    });

    render(<Journal vaultPath="C:/vault" />);
    expect(await screen.findByDisplayValue('第一篇')).toBeTruthy();
    // 無法讀取提示
    expect(screen.getByText('有 2 個檔案無法讀取，已原樣保留。')).toBeTruthy();

    // 先點第二篇（get 進行中）再立刻點第三篇（快）
    fireEvent.click(screen.getByRole('button', { name: /第二篇/ }));
    await waitFor(() => expect(get).toHaveBeenCalledWith(ID_2));
    fireEvent.click(screen.getByRole('button', { name: /第三篇/ }));

    expect(await screen.findByDisplayValue('第三篇')).toBeTruthy();

    // 遲到的第二篇回應不得覆蓋第三篇
    await act(async () => {
      resolveSecond(ok(makeDoc(s2, 'body-2')));
      await Promise.resolve();
    });
    expect((screen.getByLabelText('篇名') as HTMLInputElement).value).toBe('第三篇');

    // get() 失敗時留在第三篇並顯示錯誤橫幅
    get.mockResolvedValueOnce(err('DECRYPT_FAILED', 'corrupt'));
    fireEvent.click(screen.getByRole('button', { name: /第一篇/ }));
    expect(await screen.findByText('無法解密這份檔案')).toBeTruthy();
    expect((screen.getByLabelText('篇名') as HTMLInputElement).value).toBe('第三篇');
  });

  it('刪除：取消不變更；刪除失敗後重建 controller 仍可儲存；確認後切到相鄰篇與最後一篇回空白稿', async () => {
    const s1 = makeSummary(ID_1, '第一篇', '2026-12-26T14:03:00.000Z');
    const s2 = makeSummary(ID_2, '第二篇', '2026-12-26T14:02:00.000Z');
    const del = vi
      .fn()
      .mockResolvedValueOnce(err('IO_ERROR', 'disk'))
      .mockResolvedValue(ok(undefined));
    const save = vi.fn(async (input) =>
      ok({
        entry: { ...s1, title: input.title, revision: input.baseRevision + 1 },
        durability: 'disk' as const,
      }),
    );

    mockNocturne({
      list: async () => ok({ entries: [s1, s2], unreadableCount: 0, pendingEntryIds: [] }),
      get: async (id: string) => ok(makeDoc(id === ID_1 ? s1 : s2, `body-${id}`)),
      delete: del,
      save,
    });

    render(<Journal vaultPath="C:/vault" />);
    expect(await screen.findByDisplayValue('第一篇')).toBeTruthy();

    // 1. 刪除失敗後重建 controller，繼續編輯仍能儲存
    fireEvent.click(screen.getByRole('button', { name: '更多' }));
    fireEvent.click(screen.getByRole('menuitem', { name: '刪除這篇' }));
    fireEvent.click(screen.getByRole('button', { name: '刪除' }));
    expect(await screen.findByText('無法讀寫磁碟，請確認儲存裝置與權限')).toBeTruthy();

    fireEvent.change(screen.getByLabelText('篇名'), { target: { value: '刪除失敗後續寫' } });
    fireEvent.keyDown(window, { key: 's', ctrlKey: true });
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));

    // 2. 取消刪除不變更
    fireEvent.click(screen.getByRole('button', { name: '更多' }));
    fireEvent.click(screen.getByRole('menuitem', { name: '刪除這篇' }));
    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    expect(del).toHaveBeenCalledTimes(1);

    // 3. 確認刪除第一篇 -> 切換至相鄰的第二篇
    fireEvent.click(screen.getByRole('button', { name: '更多' }));
    fireEvent.click(screen.getByRole('menuitem', { name: '刪除這篇' }));
    fireEvent.click(screen.getByRole('button', { name: '刪除' }));
    expect(await screen.findByDisplayValue('第二篇')).toBeTruthy();

    // 4. 刪除最後一篇 -> 回到空白稿
    fireEvent.click(screen.getByRole('button', { name: '更多' }));
    fireEvent.click(screen.getByRole('menuitem', { name: '刪除這篇' }));
    fireEvent.click(screen.getByRole('button', { name: '刪除' }));
    await waitFor(() => {
      expect((screen.getByLabelText('篇名') as HTMLInputElement).value).toBe('');
    });
  });

  it('專注模式與側邊欄切換不卸載編輯器；組字中按 Esc 不離開專注模式；所有快捷鍵生效', async () => {
    const s1 = makeSummary(ID_1, '今晚', '2026-12-26T14:03:00.000Z');
    mockNocturne({
      list: async () => ok({ entries: [s1], unreadableCount: 0, pendingEntryIds: [] }),
      get: async () => ok(makeDoc(s1, '內文')),
    });

    render(<Journal vaultPath="C:/vault" />);
    expect(await screen.findByDisplayValue('今晚')).toBeTruthy();

    const editorHostBefore = screen.getByTestId('entry-editor');

    // Ctrl+Shift+F 進入專注模式，編輯器 DOM 節點不得卸載重建
    fireEvent.keyDown(window, { key: 'F', ctrlKey: true, shiftKey: true });
    expect(screen.getByRole('button', { name: '離開專注模式' })).toBeTruthy();
    expect(screen.getByTestId('entry-editor')).toBe(editorHostBefore);

    // 篇名組字中按 Esc 不離開專注模式
    const titleInput = screen.getByLabelText('篇名');
    fireEvent.compositionStart(titleInput);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.getByRole('button', { name: '離開專注模式' })).toBeTruthy();

    // 組字結束後按 Esc 離開專注模式
    fireEvent.compositionEnd(titleInput);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.getByRole('button', { name: '專注模式' })).toBeTruthy();
    expect(screen.getByTestId('entry-editor')).toBe(editorHostBefore);

    // Ctrl+2 切到日曆、Ctrl+1 切回時間軸、Ctrl+\ 收合側邊欄
    fireEvent.keyDown(window, { key: '2', ctrlKey: true });
    expect(await screen.findByRole('grid', { name: '日曆' })).toBeTruthy();

    fireEvent.keyDown(window, { key: '1', ctrlKey: true });
    expect(await screen.findByRole('list', { name: '日記時間軸' })).toBeTruthy();

    fireEvent.keyDown(window, { key: '\\', ctrlKey: true });
    await waitFor(() => {
      expect(screen.getByRole('button', { name: '展開側邊欄' })).toBeTruthy();
    });
    expect(screen.getByTestId('entry-editor')).toBe(editorHostBefore);
  });

  it('A1–A3、B1、B2、B6：刪除失敗保留未存內容、對話框封鎖快捷鍵、鎖定刪除目標、時間軸相鄰篇、點回目前篇作廢開篇與外部點擊關閉選單', async () => {
    type DocRec = {
      id: string;
      title: string;
      body: string;
      revision: number;
      createdAt: string;
      localDate: string;
    };
    const today = todayLocalDate();
    const docs = new Map<string, DocRec>([
      [ID_1, { id: ID_1, title: 'AAA', body: 'a', revision: 1, createdAt: '2026-12-26T10:00:00.000Z', localDate: today }],
      [ID_2, { id: ID_2, title: 'BBB', body: 'b', revision: 1, createdAt: '2026-12-26T09:00:00.000Z', localDate: '2020-02-02' }],
      [ID_3, { id: ID_3, title: 'OLD', body: 'c', revision: 1, createdAt: '2026-12-26T11:00:00.000Z', localDate: '2020-01-01' }],
    ]);
    const gates: Record<string, Promise<void> | undefined> = {};
    let delImpl: ((id: string) => Promise<Result<void>>) | null = null;
    const toSum = (d: DocRec): EntrySummary => ({
      id: d.id,
      localDate: d.localDate,
      createdAt: d.createdAt,
      tzOffsetMinutes: 480,
      updatedAt: d.createdAt,
      revision: d.revision,
      title: d.title,
      excerpt: d.body,
      firstImageAssetId: null,
      starred: false,
    });

    mockNocturne({
      list: async () =>
        ok({
          entries: [...docs.values()].map(toSum).sort((x, y) => (x.createdAt > y.createdAt ? -1 : 1)),
          unreadableCount: 0, pendingEntryIds: [],
        }),
      get: async (id: string) => {
        await gates[id];
        const d = docs.get(id);
        return d ? ok({ ...toSum(d), body: d.body }) : err('NOT_FOUND', '');
      },
      save: async (i: { id: string; baseRevision: number; title: string; body: string }) => {
        const d = docs.get(i.id)!;
        if (d.revision !== i.baseRevision) return err('REVISION_CONFLICT', '');
        Object.assign(d, { title: i.title, body: i.body, revision: d.revision + 1 });
        return ok({ entry: toSum(d), durability: 'disk' as const });
      },
      delete: async (id: string) => {
        if (delImpl) return delImpl(id);
        docs.delete(id);
        return ok(undefined);
      },
    });

    const waitTick = (ms = 50) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
    const getTitleVal = () => (screen.getByLabelText('篇名') as HTMLInputElement).value;

    render(<Journal vaultPath="C:/vault" />);
    await screen.findByDisplayValue('AAA');

    // B6：點選單以外的地方關閉「更多」選單
    fireEvent.click(screen.getByRole('button', { name: '更多' }));
    expect(screen.getByRole('menu')).toBeTruthy();
    fireEvent.pointerDown(screen.getByLabelText('篇名'));
    expect(screen.queryByRole('menu')).toBeNull();

    // A2 (P7)：設定對話框開著時 Ctrl+N 不換篇
    fireEvent.keyDown(window, { key: ',', ctrlKey: true });
    fireEvent.keyDown(window, { key: 'n', ctrlKey: true });
    await waitTick();
    expect(getTitleVal()).toBe('AAA');
    fireEvent.click(screen.getByRole('button', { name: '關閉' }));

    // B2 (P5)：點 BBB（慢）後立刻點回 AAA，停留於 AAA
    let releaseB!: () => void;
    gates[ID_2] = new Promise<void>((r) => { releaseB = r; });
    fireEvent.click(screen.getByRole('button', { name: /BBB/ }));
    await waitTick();
    fireEvent.click(screen.getByRole('button', { name: /AAA/ }));
    releaseB();
    gates[ID_2] = undefined;
    await waitTick();
    expect(getTitleVal()).toBe('AAA');

    // A3 (P3)：點 BBB（慢）後立刻開啟 AAA 的刪除確認框，BBB 不得被刪
    gates[ID_2] = new Promise<void>((r) => { releaseB = r; });
    fireEvent.click(screen.getByRole('button', { name: /BBB/ }));
    await waitTick();
    fireEvent.click(screen.getByRole('button', { name: '更多' }));
    fireEvent.click(screen.getByRole('menuitem', { name: '刪除這篇' }));
    releaseB();
    gates[ID_2] = undefined;
    await waitTick();
    expect(getTitleVal()).toBe('AAA');
    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    expect(docs.has(ID_2)).toBe(true);

    // A1 (P1)：改篇名未存即刪且刪除失敗 -> 再按 Ctrl+S 必須存進磁碟
    delImpl = async () => err('INTERNAL', '');
    fireEvent.change(screen.getByLabelText('篇名'), { target: { value: '未存的篇名' } });
    fireEvent.click(screen.getByRole('button', { name: '更多' }));
    fireEvent.click(screen.getByRole('menuitem', { name: '刪除這篇' }));
    fireEvent.click(screen.getByRole('button', { name: '刪除' }));
    await waitTick();
    fireEvent.keyDown(window, { key: 's', ctrlKey: true });
    await waitTick();
    expect(docs.get(ID_1)!.title).toBe('未存的篇名');

    // B1 (P4)：刪除 OLD（localDate 最舊但 createdAt 最新），切到時間軸上相鄰的 BBB
    delImpl = null;
    fireEvent.click(screen.getByRole('button', { name: /OLD/ }));
    await waitFor(() => expect(getTitleVal()).toBe('OLD'));
    fireEvent.click(screen.getByRole('button', { name: '更多' }));
    fireEvent.click(screen.getByRole('menuitem', { name: '刪除這篇' }));
    fireEvent.click(screen.getByRole('button', { name: '刪除' }));
    await waitFor(() => expect(getTitleVal()).toBe('BBB'));
  });

  it('A4 (P9)：get() 期間該篇因圖片寫回導致 revision 遞增，開啟後繼續編輯仍可儲存不衝突', async () => {
    const today = todayLocalDate();
    const docs = new Map([
      [ID_1, { id: ID_1, title: 'AAA', body: 'a', revision: 1, createdAt: '2026-12-26T10:00:00.000Z', localDate: today }],
      [ID_2, { id: ID_2, title: 'BBB', body: 'b', revision: 1, createdAt: '2026-12-26T09:00:00.000Z', localDate: today }],
    ]);
    const toSum = (d: { id: string; title: string; body: string; revision: number; createdAt: string; localDate: string }): EntrySummary => ({
      id: d.id,
      localDate: d.localDate,
      createdAt: d.createdAt,
      tzOffsetMinutes: 480,
      updatedAt: d.createdAt,
      revision: d.revision,
      title: d.title,
      excerpt: d.body,
      firstImageAssetId: null,
      starred: false,
    });

    let slowOnce = false;
    mockNocturne({
      list: async () => ok({ entries: [...docs.values()].map(toSum), unreadableCount: 0, pendingEntryIds: [] }),
      get: async (id: string) => {
        const d = docs.get(id);
        const snap = d ? { ...toSum(d), body: d.body } : null;
        if (id === ID_2 && slowOnce) {
          slowOnce = false;
          await new Promise((r) => setTimeout(r, 80));
        }
        return snap ? ok(snap) : err('NOT_FOUND', '');
      },
      save: async (i: { id: string; baseRevision: number; title: string; body: string }) => {
        const d = docs.get(i.id)!;
        if (d.revision !== i.baseRevision) return err('REVISION_CONFLICT', '');
        Object.assign(d, { title: i.title, body: i.body, revision: d.revision + 1 });
        return ok({ entry: toSum(d), durability: 'disk' as const });
      },
    });

    const { encodeImageToWebp } = await import('@renderer/editor/image-import');
    let finishEncode!: () => void;
    vi.mocked(encodeImageToWebp).mockImplementation(
      () =>
        new Promise((resolve) => {
          finishEncode = () => resolve({ webp: new Uint8Array(1), width: 1, height: 1 });
        }),
    );
    window.nocturne.assets.importImage = vi.fn(async () =>
      ok({
        id: '00000001-1111-4111-8111-111111111111',
        url: 'nocturne-asset://image/00000001-1111-4111-8111-111111111111',
      }),
    );

    const waitTick = (ms = 80) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });

    render(<Journal vaultPath="C:/vault" />);
    await screen.findByDisplayValue('AAA');

    fireEvent.click(screen.getByRole('button', { name: /BBB/ }));
    await screen.findByDisplayValue('BBB');

    fireEvent.paste(document.querySelector('.cm-content')!, {
      clipboardData: { files: [new File(['x'], 'a.png', { type: 'image/png' })] },
    });

    fireEvent.click(screen.getByRole('button', { name: /AAA/ }));
    await screen.findByDisplayValue('AAA');

    // 點回 BBB（緩慢 get），期間讓圖片完成寫回
    slowOnce = true;
    fireEvent.click(screen.getByRole('button', { name: /BBB/ }));
    await waitTick(20);
    finishEncode();
    await waitTick(250);

    expect((screen.getByLabelText('篇名') as HTMLInputElement).value).toBe('BBB');
    fireEvent.change(screen.getByLabelText('篇名'), { target: { value: 'BBB改' } });
    fireEvent.keyDown(window, { key: 's', ctrlKey: true });
    await waitTick(100);

    expect(docs.get(ID_2)!.title).toBe('BBB改');
    expect(docs.get(ID_2)!.body).toContain('nocturne-asset');
  });
});
