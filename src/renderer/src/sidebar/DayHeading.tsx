import type { LocalDate } from '@shared/entry';
import { formatTimelineDateHeading, getTodayLocalDate, getWeekdayName, parseLocalDateParts } from '../lib/dates';

/** 日期標題：「十二月二十六日」加上星期，今天另外標示。 */
export function DayHeading({ localDate }: { localDate: LocalDate }) {
  const today = getTodayLocalDate();
  return (
    <h3 className="timeline-group__date">
      <span>{formatTimelineDateHeading(localDate, parseLocalDateParts(today).year)}</span>
      <span className="timeline-group__weekday">
        {localDate === today ? '今天' : getWeekdayName(localDate)}
      </span>
    </h3>
  );
}
