import type { LocalDate } from '@shared/entry';
import { formatLocalDate } from '../lib/dates';

export interface CalendarCell {
  localDate: LocalDate;
  day: number;
  inCurrentMonth: boolean;
  isToday: boolean;
  isFuture: boolean;
  hasEntries: boolean;
}

export interface YearMonth {
  year: number;
  month: number; // 1-12
}

export function shiftYearMonth(year: number, month: number, deltaMonths: number): YearMonth {
  const total = year * 12 + (month - 1) + deltaMonths;
  const nextYear = Math.floor(total / 12);
  const nextMonth = ((total % 12) + 12) % 12 + 1;
  return { year: nextYear, month: nextMonth };
}

export function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/**
 * 產生週日起始的 6 週 × 7 天（42 格）月檢視網格。
 * 所有日期比較均以 YYYY-MM-DD 字串進行，不受時區影響。
 */
export function buildCalendarMonthGrid(
  year: number,
  month: number,
  today: LocalDate,
  datesWithEntries: ReadonlySet<LocalDate>,
): CalendarCell[] {
  const firstWeekday = new Date(Date.UTC(year, month - 1, 1)).getUTCDay(); // 0 = Sun
  const currentMonthDays = daysInMonth(year, month);
  const prev = shiftYearMonth(year, month, -1);
  const prevMonthDays = daysInMonth(prev.year, prev.month);
  const next = shiftYearMonth(year, month, 1);

  const cells: CalendarCell[] = [];

  // 上個月補齊的開頭空格
  for (let i = firstWeekday - 1; i >= 0; i--) {
    const day = prevMonthDays - i;
    const localDate = formatLocalDate(prev.year, prev.month, day);
    cells.push({
      localDate,
      day,
      inCurrentMonth: false,
      isToday: localDate === today,
      isFuture: localDate > today,
      hasEntries: datesWithEntries.has(localDate),
    });
  }

  // 本月所有日期
  for (let day = 1; day <= currentMonthDays; day++) {
    const localDate = formatLocalDate(year, month, day);
    cells.push({
      localDate,
      day,
      inCurrentMonth: true,
      isToday: localDate === today,
      isFuture: localDate > today,
      hasEntries: datesWithEntries.has(localDate),
    });
  }

  // 下個月補齊至 42 格（6 列）
  let nextDay = 1;
  while (cells.length < 42) {
    const localDate = formatLocalDate(next.year, next.month, nextDay);
    cells.push({
      localDate,
      day: nextDay,
      inCurrentMonth: false,
      isToday: localDate === today,
      isFuture: localDate > today,
      hasEntries: datesWithEntries.has(localDate),
    });
    nextDay += 1;
  }

  return cells;
}
