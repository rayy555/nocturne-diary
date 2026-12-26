import { describe, expect, it } from 'vitest';
import { isValidEntryTime, momentToCreatedAt } from '@shared/entry-moment';
import { countWords } from '@shared/markdown-text';
import { ipcInputSchemas } from '../../src/main/ipc/schemas';

describe('修改日期與時間的換算', () => {
  it('以該篇記錄的時差換算，跨日與負時差都正確', () => {
    expect(momentToCreatedAt({ localDate: '2026-12-26', time: '00:30' }, 480)).toBe('2026-12-25T16:30:00.000Z');
    expect(momentToCreatedAt({ localDate: '2026-12-31', time: '23:59' }, -300)).toBe('2027-01-01T04:59:00.000Z');
    expect(momentToCreatedAt({ localDate: '2024-02-29', time: '12:00' }, 330)).toBe('2024-02-29T06:30:00.000Z');
  });

  it('保留原本的秒與毫秒，同一分鐘的幾篇不會調換順序', () => {
    const moment = { localDate: '2026-12-25', time: '23:50' };
    expect(momentToCreatedAt(moment, 480, '2026-12-26T01:02:03.456Z')).toBe('2026-12-25T15:50:03.456Z');
    expect(momentToCreatedAt(moment, 480, null)).toBe('2026-12-25T15:50:00.000Z');
  });

  it('時間格式與 IPC 驗證：不存在的日期、多餘欄位一律拒絕', () => {
    expect(['00:00', '23:59', '09:05'].every(isValidEntryTime)).toBe(true);
    expect(['24:00', '9:05', '12:60', '12:00:00', ''].some(isValidEntryTime)).toBe(false);
    const save = ipcInputSchemas['entries:save'];
    const base = { id: crypto.randomUUID(), baseRevision: 1, title: '', body: '' };
    expect(save.safeParse({ ...base, moment: { localDate: '2026-12-25', time: '23:50' } }).success).toBe(true);
    for (const moment of [
      { localDate: '2026-02-30', time: '10:00' },
      { localDate: '0001-01-01', time: '10:00' },
      { localDate: '2026-12-25', time: '25:00' },
      { localDate: '2026-12-25' },
      { localDate: '2026-12-25', time: '10:00', tzOffsetMinutes: 0 },
    ]) {
      expect(save.safeParse({ ...base, moment }).success, JSON.stringify(moment)).toBe(false);
    }
  });
});

describe('中文友善字數', () => {
  it.each([
    ['', 0],
    ['   \n', 0],
    ['今天下雨了。', 5],
    ['今天用 Nocturne 寫日記', 7],
    ["don't stop, well-known 3.14", 4],
    ['# 標題\n\n> **粗體** 與 *斜體*', 7],
    ['- [x] 買牛奶\n1. 第一', 5],
    ['![](nocturne-asset://image/11111111-1111-4111-8111-111111111111)', 0],
    ['看 [這篇文章](https://example.com/a/b) 吧', 6],
    ['https://example.com/a/b?c=d', 1],
    ['ひらがな カタカナ', 8],
    ['---\n\n好', 1],
    ['😀🎉', 0],
  ])('%j → %i', (text, expected) => {
    expect(countWords(text)).toBe(expected);
  });
});
