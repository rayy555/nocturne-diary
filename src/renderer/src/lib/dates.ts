import type { EntrySummary, LocalDate } from '@shared/entry';

const WEEKDAYS = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'] as const;
const CN_NUMS = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九'] as const;

export interface LocalDateParts {
  year: number;
  month: number;
  day: number;
}

/** 嚴格以字串拆分 YYYY-MM-DD，絕不使用 new Date('YYYY-MM-DD') 避免 UTC 偏移。 */
export function parseLocalDateParts(localDate: LocalDate): LocalDateParts {
  const [yStr, mStr, dStr] = localDate.split('-');
  return {
    year: Number(yStr ?? 2026),
    month: Number(mStr ?? 1),
    day: Number(dStr ?? 1),
  };
}

export function formatLocalDate(year: number, month: number, day: number): LocalDate {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export function getTodayLocalDate(now = new Date()): LocalDate {
  return formatLocalDate(now.getFullYear(), now.getMonth() + 1, now.getDate());
}

export function getWeekdayIndex(localDate: LocalDate): number {
  const { year, month, day } = parseLocalDateParts(localDate);
  return new Date(Date.UTC(year, month - 1, day)).getUTCDay();
}

export function getWeekdayName(localDate: LocalDate): string {
  return WEEKDAYS[getWeekdayIndex(localDate)] ?? '';
}

/** 以 createdAt 加上建立當時的 tzOffsetMinutes 顯示 HH:MM，不隨目前時區漂移。 */
export function formatEntryTime(createdAt: string, tzOffsetMinutes: number): string {
  const shifted = new Date(new Date(createdAt).getTime() + tzOffsetMinutes * 60_000);
  const hh = String(shifted.getUTCHours()).padStart(2, '0');
  const mm = String(shifted.getUTCMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

/** 篇首日期，例如「2026 年 12 月 26 日 · 週六 · 17:18」；還沒存檔的空白稿沒有時間。 */
export function formatEntryDateLine(
  localDate: LocalDate,
  createdAt: string | null,
  tzOffsetMinutes: number,
): string {
  const { year, month, day } = parseLocalDateParts(localDate);
  const parts = [
    `${year} 年 ${month} 月 ${day} 日`,
    getWeekdayName(localDate).replace('星期', '週'),
    ...(createdAt ? [formatEntryTime(createdAt, tzOffsetMinutes)] : []),
  ];
  return parts.join(' · ');
}

/** 卡片上的精簡日期，例如「12/26」。 */
export function formatShortDate(localDate: LocalDate): string {
  const { month, day } = parseLocalDateParts(localDate);
  return `${month}/${day}`;
}

export function shiftLocalDate(localDate: LocalDate, days: number): LocalDate {
  const { year, month, day } = parseLocalDateParts(localDate);
  const shifted = new Date(Date.UTC(year, month - 1, day + days));
  return formatLocalDate(shifted.getUTCFullYear(), shifted.getUTCMonth() + 1, shifted.getUTCDate());
}

function toChineseNumber(n: number): string {
  if (n <= 9) return CN_NUMS[n] ?? String(n);
  if (n === 10) return '十';
  if (n < 20) return `十${CN_NUMS[n - 10] ?? ''}`;
  const tens = Math.floor(n / 10);
  const ones = n % 10;
  return `${CN_NUMS[tens] ?? ''}十${ones === 0 ? '' : (CN_NUMS[ones] ?? '')}`;
}

/** 時間軸日期標題：同年顯示「十二月二十六日」，跨年加上年份「2025 年十二月二十六日」。 */
export function formatTimelineDateHeading(localDate: LocalDate, currentYear: number): string {
  const { year, month, day } = parseLocalDateParts(localDate);
  const md = `${toChineseNumber(month)}月${toChineseNumber(day)}日`;
  return year === currentYear ? md : `${year} 年${md}`;
}

/** 單獨出現、旁邊沒有日期標題時使用；不是今年才加上年份。 */
export function formatFullDate(localDate: LocalDate, currentYear = new Date().getFullYear()): string {
  const { year, month, day } = parseLocalDateParts(localDate);
  const prefix = year === currentYear ? '' : `${year} 年 `;
  return `${prefix}${month} 月 ${day} 日 ${getWeekdayName(localDate)}`;
}

export interface TimelineDayGroup {
  localDate: LocalDate;
  entries: EntrySummary[];
}

/** 依 localDate 字串分組（新到舊），同日內依 createdAt 新到舊排序。 */
export function groupEntriesByLocalDate(entries: readonly EntrySummary[]): TimelineDayGroup[] {
  const map = new Map<LocalDate, EntrySummary[]>();
  for (const entry of entries) {
    const list = map.get(entry.localDate);
    if (list) {
      list.push(entry);
    } else {
      map.set(entry.localDate, [entry]);
    }
  }

  const dates = Array.from(map.keys()).sort((a, b) => (a > b ? -1 : a < b ? 1 : 0));
  return dates.map((localDate) => {
    const dayEntries = map.get(localDate)!;
    dayEntries.sort((a, b) =>
      a.createdAt !== b.createdAt ? (a.createdAt > b.createdAt ? -1 : 1) : a.id.localeCompare(b.id),
    );
    return { localDate, entries: dayEntries };
  });
}

export function getEntryDisplayTitle(entry: Pick<EntrySummary, 'title' | 'excerpt'>): string {
  const title = entry.title.trim();
  if (title.length > 0) return title;
  const excerpt = entry.excerpt.trim();
  if (excerpt.length > 0) return excerpt;
  return '（空白）';
}
