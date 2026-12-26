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
    firstImageAssetId: null,
    starred: false,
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

  describe('珍藏', () => {
    /** 有 revision 檢查的假主行程；每次請求都等 50ms，才有「儲存進行中」可測。 */
    function setup(options: { entryId?: string | null; starred?: boolean } = {}) {
      const entryId = options.entryId === undefined ? 'id-1' : options.entryId;
      const stored = { revision: entryId === null ? 0 : 1, title: '', body: '原文', starred: options.starred ?? false };
      const calls: unknown[] = [];
      const respond = async (
        input: { title: string; body: string; starred?: boolean; baseRevision?: number },
      ): Promise<Result<SaveEntryResult>> => {
        calls.push(input);
        await new Promise((r) => setTimeout(r, 50));
        if ((input.baseRevision ?? 0) !== stored.revision) return err('REVISION_CONFLICT', '');
        Object.assign(stored, {
          revision: stored.revision + 1,
          title: input.title,
          body: input.body,
          starred: input.starred ?? stored.starred,
        });
        const entry = { ...makeSummary('id-1', stored.revision, input.title, input.body), starred: stored.starred };
        return ok({ entry, durability: 'disk' });
      };
      const ctrl = new AutosaveController({
        api: { create: respond, save: respond },
        entryId,
        revision: stored.revision,
        initialContent: { title: '', body: entryId === null ? '' : '原文' },
        initialStarred: stored.starred,
      });
      return { ctrl, stored, calls };
    }

    it('打字未存時按珍藏：一次送出文字與珍藏，不等防抖', async () => {
      const { ctrl, stored, calls } = setup();
      ctrl.schedule({ title: '', body: '原文，還沒存' });
      ctrl.setStarred(true);
      await vi.advanceTimersByTimeAsync(50);
      expect(stored).toMatchObject({ body: '原文，還沒存', starred: true, revision: 2 });
      await vi.advanceTimersByTimeAsync(10_000);
      expect(calls).toHaveLength(1);
      expect(ctrl.getStatus()).toBe('saved');
    });

    it('儲存進行中連按珍藏並繼續打字：依序送出，沒有衝突，最後狀態正確', async () => {
      const { ctrl, stored, calls } = setup();
      ctrl.schedule({ title: '', body: '一' });
      await vi.advanceTimersByTimeAsync(810);
      expect(calls).toHaveLength(1);
      ctrl.setStarred(true);
      ctrl.setStarred(false);
      ctrl.setStarred(true);
      ctrl.schedule({ title: '', body: '一二' });
      await vi.advanceTimersByTimeAsync(200);
      expect(stored).toMatchObject({ body: '一二', starred: true, revision: 3 });
      expect(ctrl.getStatus()).toBe('saved');
      // 送出途中又取消：完成後補送一次，以最後的選擇為準
      ctrl.setStarred(false);
      ctrl.setStarred(true);
      await vi.advanceTimersByTimeAsync(200);
      expect(stored.starred).toBe(true);
      expect(ctrl.getStatus()).toBe('saved');
    });

    it('純文字儲存不帶珍藏欄位，不會改動既有狀態', async () => {
      const { ctrl, stored, calls } = setup({ starred: true });
      ctrl.schedule({ title: '', body: '改' });
      expect(await Promise.all([ctrl.flush(), vi.advanceTimersByTimeAsync(100)])).toContain(true);
      expect(calls[0]).not.toHaveProperty('starred');
      expect(stored.starred).toBe(true);
    });

    it('空白稿先珍藏：不建立檔案；寫下內容後隨 create 一起寫入', async () => {
      const { ctrl, stored, calls } = setup({ entryId: null });
      ctrl.setStarred(true);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(calls).toEqual([]);
      expect(ctrl.getStatus()).toBe('idle');
      ctrl.schedule({ title: '', body: '第一句' });
      await vi.advanceTimersByTimeAsync(900);
      expect(calls).toEqual([{ title: '', body: '第一句', starred: true }]);
      expect(stored.starred).toBe(true);
    });

    it('組字中按珍藏不送出半個字；組字結束後一起存', async () => {
      const { ctrl, stored, calls } = setup();
      ctrl.schedule({ title: '', body: '原文ㄨ' }, true);
      ctrl.setStarred(true);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(calls).toEqual([]);
      ctrl.schedule({ title: '', body: '原文晚' });
      await vi.advanceTimersByTimeAsync(900);
      expect(stored).toMatchObject({ body: '原文晚', starred: true });
    });

    it('寫入失敗會自動重試珍藏；衝突時不重送，也不因只改珍藏而另存新篇', async () => {
      const save = vi.fn().mockResolvedValueOnce(err('IO_ERROR', ''));
      const create = vi.fn();
      const ctrl = new AutosaveController({
        api: { create, save },
        entryId: 'id-1',
        revision: 1,
        initialContent: { title: '', body: '原文' },
      });
      ctrl.setStarred(true);
      await vi.advanceTimersByTimeAsync(0);
      expect(ctrl.getStatus()).toBe('error');
      save.mockResolvedValueOnce(err('REVISION_CONFLICT', ''));
      await vi.advanceTimersByTimeAsync(10_000);
      expect(save).toHaveBeenLastCalledWith({ id: 'id-1', baseRevision: 1, title: '', body: '原文', starred: true });
      expect(ctrl.getStatus()).toBe('conflict');
      ctrl.setStarred(false);
      ctrl.setStarred(true);
      expect(await ctrl.flushForLockOrQuit()).toBe(false);
      expect(save).toHaveBeenCalledTimes(2);
      expect(create).not.toHaveBeenCalled();
    });
  });

  describe('修改日期與時間', () => {
    const yesterday = { localDate: '2026-12-25', time: '23:50' };
    const respondWith = (delay: number) => {
      const calls: Array<Record<string, unknown>> = [];
      let revision = 1;
      let localDate = '2026-12-26';
      const respond = async (input: {
        title: string;
        body: string;
        moment?: { localDate: string };
      }): Promise<Result<SaveEntryResult>> => {
        calls.push(input);
        await new Promise((r) => setTimeout(r, delay));
        revision += 1;
        localDate = input.moment?.localDate ?? localDate;
        return ok({
          entry: { ...makeSummary('id-1', revision, input.title, input.body), localDate },
          durability: 'disk',
        });
      };
      return { calls, respond, localDate: () => localDate };
    };
    const existing = (respond: AutosaveApi['save'] & AutosaveApi['create']) =>
      new AutosaveController({
        api: { create: respond, save: respond },
        entryId: 'id-1',
        revision: 1,
        localDate: '2026-12-26',
        initialContent: { title: '', body: '原文' },
      });

    it('未存的文字與新日期在同一次儲存送出；之後的儲存不再帶日期', async () => {
      const { calls, respond } = respondWith(10);
      const ctrl = existing(respond);
      ctrl.schedule({ title: '', body: '原文，還沒存' });
      ctrl.setMoment(yesterday);
      await vi.advanceTimersByTimeAsync(20);
      expect(calls).toEqual([
        { id: 'id-1', baseRevision: 1, title: '', body: '原文，還沒存', moment: yesterday },
      ]);
      expect(ctrl.getPendingMoment()).toBeNull();
      ctrl.schedule({ title: '', body: '繼續寫' });
      await vi.advanceTimersByTimeAsync(900);
      expect(calls[1]).toEqual({ id: 'id-1', baseRevision: 2, title: '', body: '繼續寫' });
    });

    it('儲存途中再改一次，以最後的日期為準，沒有版本衝突', async () => {
      const { calls, respond, localDate } = respondWith(50);
      const ctrl = existing(respond);
      ctrl.setMoment(yesterday);
      await vi.advanceTimersByTimeAsync(10);
      const latest = { localDate: '2026-12-24', time: '09:00' };
      ctrl.setMoment(latest);
      ctrl.schedule({ title: '', body: '途中打的字' });
      await vi.advanceTimersByTimeAsync(2_000);
      expect(calls.map((c) => c['baseRevision'])).toEqual([1, 2]);
      expect(calls[1]).toMatchObject({ moment: latest, body: '途中打的字' });
      expect(localDate()).toBe('2026-12-24');
      expect(ctrl.getStatus()).toBe('saved');
    });

    it('空白稿只先記住日期，寫下內容後隨 create 寫入', async () => {
      const { calls, respond } = respondWith(10);
      const ctrl = new AutosaveController({
        api: { create: respond, save: respond },
        entryId: null,
        revision: 0,
        localDate: '2026-12-26',
        initialContent: { title: '', body: '' },
      });
      ctrl.setMoment(yesterday);
      expect(await ctrl.flush()).toBe(true);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(calls).toEqual([]);
      ctrl.schedule({ title: '', body: '第一句' });
      await vi.advanceTimersByTimeAsync(900);
      expect(calls).toEqual([{ localDate: '2026-12-26', moment: yesterday, title: '', body: '第一句' }]);
    });

    it('寫入失敗會重試日期；組字中不送出，組完一起存', async () => {
      const save = vi.fn().mockResolvedValueOnce(err('IO_ERROR', ''));
      const ctrl = existing(save as never);
      ctrl.schedule({ title: '', body: '原文ㄨ' }, true);
      ctrl.setMoment(yesterday);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(save).not.toHaveBeenCalled();
      ctrl.schedule({ title: '', body: '原文晚' });
      await vi.advanceTimersByTimeAsync(900);
      expect(ctrl.getStatus()).toBe('error');
      save.mockResolvedValueOnce(
        ok({ entry: makeSummary('id-1', 2, '', '原文晚'), durability: 'disk' as const }),
      );
      await vi.advanceTimersByTimeAsync(10_000);
      expect(save).toHaveBeenLastCalledWith({
        id: 'id-1',
        baseRevision: 1,
        title: '',
        body: '原文晚',
        moment: yesterday,
      });
      expect(ctrl.getStatus()).toBe('saved');
    });
  });
});
