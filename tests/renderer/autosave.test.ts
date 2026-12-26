import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EntrySummary, SaveEntryResult } from '@shared/entry';
import { err, ok, type Result } from '@shared/result';
import { AutosaveController, type AutosaveApi, type AutosaveStatus } from '../../src/renderer/src/editor/autosave';

function makeSummary(id: string, revision: number, title: string, body: string): EntrySummary {
  return {
    id,
    localDate: '2026-12-26',
    createdAt: '2026-12-26T14:00:00.000Z',
    tzOffsetMinutes: 480,
    updatedAt: '2026-12-26T14:00:00.000Z',
    revision,
    title,
    excerpt: body.slice(0, 80),
    hasImages: false,
  };
}

describe('AutosaveController', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('800ms 防抖與 5 秒最長等待；空白稿與未變更內容不送出', async () => {
    const create = vi.fn(async (input) =>
      ok<SaveEntryResult>({
        entry: makeSummary('id-1', 1, input.title, input.body),
        durability: 'disk',
      }),
    );
    const save = vi.fn(async (input) =>
      ok<SaveEntryResult>({
        entry: makeSummary(input.id, input.baseRevision + 1, input.title, input.body),
        durability: 'disk',
      }),
    );

    const ctrl = new AutosaveController({
      api: { create, save },
      entryId: null,
      revision: 0,
      initialContent: { title: '', body: '' },
    });

    // 只有空白字元不算內容
    ctrl.schedule({ title: '   ', body: '\n  ' });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(create).not.toHaveBeenCalled();

    // 連續每 500ms 輸入一次：防抖不斷重設，但 5 秒上限會強制送出一次
    for (let i = 1; i <= 10; i++) {
      ctrl.schedule({ title: '', body: `文字 ${i}` });
      await vi.advanceTimersByTimeAsync(500);
    }
    expect(create).toHaveBeenCalledTimes(1);

    // 停止輸入 800ms 後再存最後狀態
    ctrl.schedule({ title: '', body: '最終內容' });
    await vi.advanceTimersByTimeAsync(799);
    expect(save).toHaveBeenCalledTimes(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(save).toHaveBeenCalledTimes(1);

    // 內容未變不送出
    ctrl.schedule({ title: '', body: '最終內容' });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('單線送出：create 進行中繼續輸入會排隊成 save，絕不建立兩篇', async () => {
    let resolveCreate!: (res: Result<SaveEntryResult>) => void;
    const create = vi.fn(
      () =>
        new Promise<Result<SaveEntryResult>>((resolve) => {
          resolveCreate = resolve;
        }),
    );
    const save = vi.fn(async (input) =>
      ok<SaveEntryResult>({
        entry: makeSummary(input.id, input.baseRevision + 1, input.title, input.body),
        durability: 'disk',
      }),
    );

    const ctrl = new AutosaveController({
      api: { create, save },
      entryId: null,
      revision: 0,
      initialContent: { title: '', body: '' },
    });

    ctrl.schedule({ title: '標題', body: '第一段' });
    await vi.advanceTimersByTimeAsync(800);
    expect(create).toHaveBeenCalledTimes(1);

    // create 尚未完成時持續輸入
    ctrl.schedule({ title: '標題', body: '第一段與第二段' });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(create).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledTimes(0);

    // create 完成後應立即以 revision=1 送出 save
    resolveCreate(
      ok({
        entry: makeSummary('entry-1', 1, '標題', '第一段'),
        durability: 'disk',
      }),
    );
    await Promise.resolve();
    await Promise.resolve();

    expect(create).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith({
      id: 'entry-1',
      baseRevision: 1,
      title: '標題',
      body: '第一段與第二段',
    });
  });

  it('組字中不自動送出，但 flush 例外立即儲存並等待完成', async () => {
    const create = vi.fn(async (input) =>
      ok<SaveEntryResult>({
        entry: makeSummary('id-1', 1, input.title, input.body),
        durability: 'disk',
      }),
    );
    const save = vi.fn();

    const ctrl = new AutosaveController({
      api: { create, save },
      entryId: null,
      revision: 0,
      initialContent: { title: '', body: '' },
    });

    ctrl.schedule({ title: '', body: '注音組字中' }, true);
    await vi.advanceTimersByTimeAsync(6_000);
    expect(create).not.toHaveBeenCalled();

    await ctrl.flush();
    expect(create).toHaveBeenCalledTimes(1);
    expect(ctrl.getStatus()).toBe('saved');
  });

  it('REVISION_CONFLICT 停止後續自動儲存並保留草稿；durability=pending 進入 pending 狀態', async () => {
    const statuses: AutosaveStatus[] = [];
    const api: AutosaveApi = {
      create: vi.fn(),
      save: vi
        .fn()
        .mockResolvedValueOnce(
          ok<SaveEntryResult>({
            entry: makeSummary('e1', 2, 't', 'v2'),
            durability: 'pending',
          }),
        )
        .mockResolvedValueOnce(err('REVISION_CONFLICT', 'conflict')),
    };

    const ctrl = new AutosaveController({
      api,
      entryId: 'e1',
      revision: 1,
      initialContent: { title: 't', body: 'v1' },
      onStatusChange: (s) => statuses.push(s),
    });

    ctrl.schedule({ title: 't', body: 'v2' });
    await vi.advanceTimersByTimeAsync(800);
    expect(ctrl.getStatus()).toBe('pending');

    ctrl.schedule({ title: 't', body: 'v3-conflict' });
    await vi.advanceTimersByTimeAsync(800);
    expect(ctrl.getStatus()).toBe('conflict');
    expect(ctrl.getLatestDraft().body).toBe('v3-conflict');

    // 衝突後不再送出
    ctrl.schedule({ title: 't', body: 'v4-ignored' });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(api.save).toHaveBeenCalledTimes(2);
    expect(statuses).toContain('pending');
    expect(statuses).toContain('conflict');
  });

  it('刪除前 cancelAndWait 且收到 NOT_FOUND 不視為錯誤、不重建日記', async () => {
    const onStatus = vi.fn();
    let resolveSave!: (res: Result<SaveEntryResult>) => void;
    const create = vi.fn();
    const save = vi.fn(
      () =>
        new Promise<Result<SaveEntryResult>>((resolve) => {
          resolveSave = resolve;
        }),
    );

    const ctrl = new AutosaveController({
      api: { create, save },
      entryId: 'e-del',
      revision: 1,
      initialContent: { title: 't', body: 'old' },
      onStatusChange: onStatus,
    });

    ctrl.schedule({ title: 't', body: 'new' });
    await vi.advanceTimersByTimeAsync(800);
    expect(save).toHaveBeenCalledTimes(1);

    const cancelP = ctrl.cancelAndWait();
    resolveSave(err('NOT_FOUND', 'deleted'));
    await cancelP;

    expect(create).not.toHaveBeenCalled();
    expect(onStatus).not.toHaveBeenCalledWith('error', 'NOT_FOUND');
  });

  it('B1：5 秒上限不得在組字中送出', async () => {
    const save = vi.fn(async () =>
      ok<SaveEntryResult>({
        entry: makeSummary('id-1', 2, '', 'aㄋㄧ'),
        durability: 'disk',
      }),
    );
    const ctrl = new AutosaveController({
      api: { create: vi.fn(), save },
      entryId: 'id-1',
      revision: 1,
      initialContent: { title: '', body: '' },
    });

    ctrl.schedule({ title: '', body: 'a' });
    await vi.advanceTimersByTimeAsync(500);
    ctrl.schedule({ title: '', body: 'aㄋㄧ' }, true);
    await vi.advanceTimersByTimeAsync(6_000);
    expect(save).not.toHaveBeenCalled();

    // 組字結束後應立即補送
    ctrl.schedule({ title: '', body: 'a你' }, false);
    await Promise.resolve();
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('B2：API 拋出例外轉為 error，flush 回傳 false 且不 reject', async () => {
    const ctrl = new AutosaveController({
      api: {
        create: vi.fn(),
        save: async () => {
          throw new Error('ipc failed');
        },
      },
      entryId: 'id-1',
      revision: 1,
      initialContent: { title: '', body: '' },
    });

    ctrl.schedule({ title: '', body: 'a' });
    await expect(ctrl.flush()).resolves.toBe(false);
    expect(ctrl.getStatus()).toBe('error');
  });

  it('B3：error 之後每 10 秒自動重試，不需再次輸入', async () => {
    const save = vi
      .fn()
      .mockResolvedValueOnce(err('IO_ERROR', 'io'))
      .mockResolvedValue(
        ok<SaveEntryResult>({
          entry: makeSummary('id-1', 2, '', 'a'),
          durability: 'disk',
        }),
      );
    const ctrl = new AutosaveController({
      api: { create: vi.fn(), save },
      entryId: 'id-1',
      revision: 1,
      initialContent: { title: '', body: '' },
    });

    ctrl.schedule({ title: '', body: 'a' });
    await vi.advanceTimersByTimeAsync(15_000);
    expect(save.mock.calls.length).toBeGreaterThan(1);
    expect(ctrl.getStatus()).toBe('saved');
  });

  it('A1：未取消卻收到 NOT_FOUND 進入 error 狀態，不靜默停用', async () => {
    const statuses: AutosaveStatus[] = [];
    const save = vi.fn().mockResolvedValue(err('NOT_FOUND', 'missing'));
    const ctrl = new AutosaveController({
      api: { create: vi.fn(), save },
      entryId: 'id-1',
      revision: 1,
      initialContent: { title: '', body: '' },
      onStatusChange: (s) => statuses.push(s),
    });

    ctrl.schedule({ title: '', body: 'a' });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(statuses.at(-1)).toBe('error');
  });

  it('A3：衝突後繼續輸入，flushForLockOrQuit 僅另存成新篇一次', async () => {
    const create = vi.fn(async (input) =>
      ok<SaveEntryResult>({
        entry: makeSummary('new-id', 1, input.title, input.body),
        durability: 'disk',
      }),
    );
    const save = vi.fn().mockResolvedValue(err('REVISION_CONFLICT', 'conflict'));
    const ctrl = new AutosaveController({
      api: { create, save },
      entryId: 'id-1',
      revision: 1,
      initialContent: { title: '', body: 'v1' },
    });

    ctrl.schedule({ title: '', body: 'v1 mine' });
    await vi.advanceTimersByTimeAsync(800);
    expect(ctrl.getStatus()).toBe('conflict');

    // 衝突後繼續輸入
    ctrl.schedule({ title: '', body: 'v1 mine later' });
    expect(await ctrl.flush()).toBe(false);
    expect(create).not.toHaveBeenCalled();

    // 上鎖／關閉時 flushForLockOrQuit 另存成新的一篇且只建立一次
    expect(await ctrl.flushForLockOrQuit()).toBe(true);
    expect(await ctrl.flushForLockOrQuit()).toBe(true);
    expect(create).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledWith({ title: '', body: 'v1 mine later' });
  });
});
