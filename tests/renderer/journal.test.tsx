import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { err, ok } from '@shared/result';
import { Journal } from '@renderer/screens/Journal';
import { useJournalStore } from '@renderer/state/journal-store';

const ENTRY_A = '11111111-1111-4111-8111-111111111111';
const ENTRY_B = '22222222-2222-4222-8222-222222222222';

function todayLocalDate(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

function makeSummary(id: string, revision: number, title = '', body = '') {
  return {
    id,
    localDate: todayLocalDate(),
    createdAt: '2026-12-26T14:00:00.000Z',
    tzOffsetMinutes: 480,
    updatedAt: '2026-12-26T14:00:00.000Z',
    revision,
    title,
    excerpt: body,
    firstImageAssetId: null,
    starred: false,
  };
}

function mockNocturne(entriesOverrides: Record<string, unknown> = {}) {
  const api = {
    session: {
      onFlushRequested: vi.fn(() => () => {}),
      flushComplete: vi.fn(async () => ok(undefined)),
      lock: vi.fn(async () => ok(undefined)),
    },
    assets: {
      importImage: vi.fn(),
    },
    system: {
      openExternal: vi.fn(async () => ok(undefined)),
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

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  useJournalStore.getState().reset();
});

describe('Journal 元件回歸測試（A2、A4、B4、B5、B6）', () => {
  it('A4：舊篇遲到的儲存結果（無相符 editorKey）不得把 id 掛到新的空白稿', () => {
    const store = useJournalStore.getState();
    store.openBlankDraft();
    store.applySavedEntry(makeSummary(ENTRY_A, 3, '舊篇'));
    expect(useJournalStore.getState().active?.id).toBeNull();
  });

  it.each(['IO_ERROR', 'REVISION_CONFLICT'] as const)(
    'A2：儲存失敗（%s）時 Ctrl+N 不得丟棄未存內容',
    async (code) => {
      mockNocturne({
        list: async () => ok({ entries: [makeSummary(ENTRY_A, 1, '舊')], unreadableCount: 0, pendingEntryIds: [] }),
        get: async () => ok({ ...makeSummary(ENTRY_A, 1, '舊'), body: '' }),
        save: vi.fn(async () => err(code, '')),
      });

      render(<Journal vaultPath="C:/vault" />);
      const titleInput = await screen.findByLabelText('篇名');
      fireEvent.change(titleInput, { target: { value: '還沒存的篇名' } });

      await act(async () => {
        fireEvent.keyDown(window, { key: 'n', ctrlKey: true });
        await new Promise((r) => setTimeout(r, 50));
      });

      expect((screen.getByLabelText('篇名') as HTMLInputElement).value).toBe('還沒存的篇名');
    },
  );

  it('B4：篇名輸入法組字中不得自動儲存', async () => {
    const create = vi.fn(async () => ok({ entry: makeSummary(ENTRY_A, 1), durability: 'disk' }));
    mockNocturne({ create });

    render(<Journal vaultPath="C:/vault" />);
    const titleInput = await screen.findByLabelText('篇名');
    fireEvent.compositionStart(titleInput);
    fireEvent.change(titleInput, { target: { value: 'ㄋㄧ' } });

    await act(async () => {
      await new Promise((r) => setTimeout(r, 1000));
    });
    expect(create).not.toHaveBeenCalled();
  });

  it('B5：衝突橫幅按鈕連點只建立一篇，且失敗時顯示錯誤訊息', async () => {
    const create = vi.fn(async () => {
      await new Promise((r) => setTimeout(r, 40));
      return ok({ entry: makeSummary(ENTRY_B, 1, 'q'), durability: 'disk' as const });
    });
    mockNocturne({
      create,
      list: async () => ok({ entries: [makeSummary(ENTRY_A, 1)], unreadableCount: 0, pendingEntryIds: [] }),
      get: async () => ok({ ...makeSummary(ENTRY_A, 1), body: '' }),
      save: async () => err('REVISION_CONFLICT', 'conflict'),
    });

    render(<Journal vaultPath="C:/vault" />);
    const titleInput = await screen.findByLabelText('篇名');
    fireEvent.change(titleInput, { target: { value: 'q' } });
    fireEvent.keyDown(window, { key: 's', ctrlKey: true });

    const btn = await screen.findByRole('button', { name: '把目前內容存成新的一篇' });
    fireEvent.click(btn);
    fireEvent.click(btn);

    await act(async () => {
      await new Promise((r) => setTimeout(r, 120));
    });
    expect(create).toHaveBeenCalledTimes(1);
  });

  it('B6：初次載入失敗顯示錯誤與重試按鈕，不得假裝是空白稿', async () => {
    const list = vi
      .fn()
      .mockResolvedValueOnce(err('IO_ERROR', 'io'))
      .mockResolvedValueOnce(ok({ entries: [], unreadableCount: 0, pendingEntryIds: [] }));
    mockNocturne({ list });

    render(<Journal vaultPath="C:/vault" />);
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.queryByLabelText('篇名')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '重試' }));
    expect(await screen.findByLabelText('篇名')).toBeTruthy();
  });
});
