import type { EntryMoment, IsoTimestamp } from './entry';

/** 使用者可改成的最早日期；避免年份過小時 ISO 字串不再能直接比較大小。 */
export const ENTRY_MIN_DATE = '1900-01-01';
const TIME_REGEX = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

export function isValidEntryTime(value: string): boolean {
  return TIME_REGEX.test(value);
}

/**
 * 把某一篇的當地日期與時間換算成 createdAt。沿用該篇記錄的時差，
 * 並保留原本的秒數，同一分鐘內寫的幾篇才不會因此調換順序。
 */
export function momentToCreatedAt(
  moment: EntryMoment,
  tzOffsetMinutes: number,
  previous?: IsoTimestamp | null,
): IsoTimestamp {
  const base = Date.parse(`${moment.localDate}T${moment.time}:00.000Z`) - tzOffsetMinutes * 60_000;
  const prevMs = previous ? Date.parse(previous) : 0;
  const withinMinute = Number.isNaN(prevMs) ? 0 : ((prevMs % 60_000) + 60_000) % 60_000;
  return new Date(base + withinMinute).toISOString();
}
