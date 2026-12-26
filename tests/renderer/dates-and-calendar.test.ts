import { describe, expect, it } from 'vitest';
import type { EntrySummary } from '@shared/entry';
import {
  formatEntryDateLine,
  formatEntryTime,
  formatTimelineDateHeading,
  getEntryDisplayTitle,
  groupEntriesByLocalDate,
} from '@renderer/lib/dates';
import { buildCalendarMonthGrid, daysInMonth, shiftYearMonth } from '@renderer/sidebar/calendar-grid';

function makeEntry(overrides: Partial<EntrySummary> & { id: string }): EntrySummary {
  return {
    localDate: '2026-12-26',
    createdAt: '2026-12-26T14:00:00.000Z',
    tzOffsetMinutes: 480,
    updatedAt: '2026-12-26T14:00:00.000Z',
    revision: 1,
    title: '',
    excerpt: '',
    firstImageAssetId: null,
    starred: false,
    ...overrides,
  };
}

describe('dates 純函式（閏年、跨年、23:59/00:01 與時區固定）', () => {
  it('formatEntryTime 使用建立當時的 tzOffsetMinutes，不受系統時區影響', () => {
    // 2026-12-26T15:59:00.000Z 在 UTC+8（+480）為 23:59
    expect(formatEntryTime('2026-12-26T15:59:00.000Z', 480)).toBe('23:59');
    // 2026-12-26T16:01:00.000Z 在 UTC+8（+480）為隔天 00:01
    expect(formatEntryTime('2026-12-26T16:01:00.000Z', 480)).toBe('00:01');
    // 同一 UTC 時刻在 UTC-5（-300）為 11:01
    expect(formatEntryTime('2026-12-26T16:01:00.000Z', -300)).toBe('11:01');
  });

  it('跨年標題顯示年份，同年不顯示年份；localDate 不因時區位移', () => {
    expect(formatTimelineDateHeading('2026-12-26', 2026)).toBe('十二月二十六日');
    expect(formatTimelineDateHeading('2025-12-31', 2026)).toBe('2025 年十二月三十一日');
    expect(formatEntryDateLine('2024-02-29', '2024-02-29T15:59:00.000Z', 480)).toBe(
      '2024 年 2 月 29 日 · 週四 · 23:59',
    );
  });

  it('groupEntriesByLocalDate 嚴格依 localDate 字串分組且新到舊排序', () => {
    const entries = [
      makeEntry({ id: 'a', localDate: '2025-12-31', createdAt: '2025-12-31T15:59:00.000Z' }),
      makeEntry({ id: 'b', localDate: '2026-01-01', createdAt: '2025-12-31T16:01:00.000Z' }),
      makeEntry({ id: 'c', localDate: '2026-01-01', createdAt: '2026-01-01T02:00:00.000Z' }),
    ];
    const groups = groupEntriesByLocalDate(entries);
    expect(groups.map((g) => g.localDate)).toEqual(['2026-01-01', '2025-12-31']);
    expect(groups[0]!.entries.map((e) => e.id)).toEqual(['c', 'b']);
  });

  it('無篇名顯示摘要，兩者皆無顯示「（空白）」', () => {
    expect(getEntryDisplayTitle({ title: '冬夜', excerpt: '內容' })).toBe('冬夜');
    expect(getEntryDisplayTitle({ title: '  ', excerpt: '第一行摘要' })).toBe('第一行摘要');
    expect(getEntryDisplayTitle({ title: '', excerpt: '  ' })).toBe('（空白）');
  });
});

describe('calendar-grid 純函式', () => {
  it('正確處理閏年二月與平年二月天數及跨年月份切換', () => {
    expect(daysInMonth(2024, 2)).toBe(29);
    expect(daysInMonth(2026, 2)).toBe(28);
    expect(shiftYearMonth(2026, 1, -1)).toEqual({ year: 2025, month: 12 });
    expect(shiftYearMonth(2025, 12, 1)).toEqual({ year: 2026, month: 1 });
  });

  it('產生 42 格週日起始月網格，正確標記今天、未來日期與有日記日期', () => {
    const datesWithEntries = new Set(['2024-02-29', '2024-02-10']);
    const cells = buildCalendarMonthGrid(2024, 2, '2024-02-20', datesWithEntries);
    expect(cells).toHaveLength(42);
    // 2024-02-01 是星期四（index 4），前面補 4 天（1/28..1/31）
    expect(cells[0]!.localDate).toBe('2024-01-28');
    expect(cells[4]!.localDate).toBe('2024-02-01');
    expect(cells[4]!.inCurrentMonth).toBe(true);

    const feb10 = cells.find((c) => c.localDate === '2024-02-10')!;
    expect(feb10.hasEntries).toBe(true);
    expect(feb10.isFuture).toBe(false);

    const feb20 = cells.find((c) => c.localDate === '2024-02-20')!;
    expect(feb20.isToday).toBe(true);
    expect(feb20.isFuture).toBe(false);

    const feb29 = cells.find((c) => c.localDate === '2024-02-29')!;
    expect(feb29.hasEntries).toBe(true);
    expect(feb29.isFuture).toBe(true);
  });
});
