import { useMemo, useState } from 'react';
import type { EntryId, EntrySummary, LocalDate } from '@shared/entry';
import { Button } from '../components/Button';
import { EmptyState } from '../components/EmptyState';
import { Icon } from '../components/Icon';
import { getTodayLocalDate, getWeekdayName, parseLocalDateParts } from '../lib/dates';
import { buildCalendarMonthGrid, shiftYearMonth } from './calendar-grid';
import { EntryRow } from './EntryRow';

/** 一天最多顯示幾個圓點；更多篇仍顯示這個數目。 */
const MAX_DOTS = 3;
const WEEKDAY_HEADERS = ['日', '一', '二', '三', '四', '五', '六'] as const;

interface CalendarProps {
  entries: readonly EntrySummary[];
  activeEntryId: EntryId | null;
  today?: LocalDate;
  onSelectEntry(id: EntryId): void;
  onCreateForDate(localDate: LocalDate): void;
}

export function Calendar({
  entries,
  activeEntryId,
  today: todayProp,
  onSelectEntry,
  onCreateForDate,
}: CalendarProps) {
  const today = todayProp ?? getTodayLocalDate();
  const todayParts = parseLocalDateParts(today);

  const [viewMonth, setViewMonth] = useState({ year: todayParts.year, month: todayParts.month });
  const [selectedDate, setSelectedDate] = useState<LocalDate>(today);

  const { entryCounts, starredCounts, datesWithEntries } = useMemo(() => {
    const counts = new Map<LocalDate, number>();
    const starred = new Map<LocalDate, number>();
    for (const entry of entries) {
      counts.set(entry.localDate, (counts.get(entry.localDate) ?? 0) + 1);
      if (entry.starred) starred.set(entry.localDate, (starred.get(entry.localDate) ?? 0) + 1);
    }
    return { entryCounts: counts, starredCounts: starred, datesWithEntries: new Set(counts.keys()) };
  }, [entries]);

  const cells = useMemo(
    () => buildCalendarMonthGrid(viewMonth.year, viewMonth.month, today, datesWithEntries),
    [viewMonth.year, viewMonth.month, today, datesWithEntries],
  );

  const dayEntries = useMemo(
    () =>
      entries
        .filter((e) => e.localDate === selectedDate)
        .sort((a, b) =>
          a.createdAt !== b.createdAt ? (a.createdAt > b.createdAt ? -1 : 1) : a.id.localeCompare(b.id),
        ),
    [entries, selectedDate],
  );

  const isSelectedFuture = selectedDate > today;
  const selectedParts = parseLocalDateParts(selectedDate);

  const handleGoToday = () => {
    setViewMonth({ year: todayParts.year, month: todayParts.month });
    setSelectedDate(today);
  };

  return (
    <div className="calendar-panel">
      <div className="calendar-nav">
        <span className="calendar-nav__title">
          <span className="calendar-nav__year">{viewMonth.year} 年</span>{' '}
          <span className="calendar-nav__month">{viewMonth.month} 月</span>
        </span>
        <div className="calendar-nav__actions">
          <button
            type="button"
            className="link-btn"
            onClick={handleGoToday}
          >
            回到今天
          </button>
          <button
            type="button"
            className="icon-btn"
            aria-label="上個月"
            onClick={() => setViewMonth((m) => shiftYearMonth(m.year, m.month, -1))}
          >
            <Icon name="chevronLeft" size={15} />
          </button>
          <button
            type="button"
            className="icon-btn"
            aria-label="下個月"
            onClick={() => setViewMonth((m) => shiftYearMonth(m.year, m.month, 1))}
          >
            <Icon name="chevronRight" size={15} />
          </button>
        </div>
      </div>

      <div className="calendar-weekdays" aria-hidden="true">
        {WEEKDAY_HEADERS.map((label) => (
          <span key={label} className="calendar-weekday">
            {label}
          </span>
        ))}
      </div>

      <div className="calendar-grid" role="grid" aria-label="日曆">
        {cells.map((cell) => {
          const isSelected = cell.localDate === selectedDate;
          const starredCount = starredCounts.get(cell.localDate) ?? 0;
          return (
            <button
              key={cell.localDate}
              type="button"
              className={[
                'calendar-cell',
                !cell.inCurrentMonth ? 'calendar-cell--outside' : '',
                cell.hasEntries ? 'calendar-cell--written' : '',
                cell.isToday ? 'calendar-cell--today' : '',
                isSelected ? 'calendar-cell--selected' : '',
                cell.isFuture ? 'calendar-cell--future' : '',
              ]
                .filter(Boolean)
                .join(' ')}
              aria-label={`${cell.localDate}${starredCount > 0 ? '（有日記，含珍藏）' : cell.hasEntries ? '（有日記）' : ''}`}
              aria-pressed={isSelected}
              onClick={() => {
                setSelectedDate(cell.localDate);
                if (!cell.inCurrentMonth) {
                  const parts = parseLocalDateParts(cell.localDate);
                  setViewMonth({ year: parts.year, month: parts.month });
                }
              }}
            >
              <span className="calendar-cell__day">{cell.day}</span>
              {cell.hasEntries && (
                <span className="calendar-cell__dots" aria-hidden="true">
                  {Array.from(
                    { length: Math.min(MAX_DOTS, entryCounts.get(cell.localDate) ?? 0) },
                    (_, i) =>
                      i < starredCount ? (
                        <Icon key={i} name="starFilled" size={8} className="calendar-cell__star" />
                      ) : (
                        <span key={i} className="calendar-cell__dot" />
                      ),
                  )}
                </span>
              )}
            </button>
          );
        })}
      </div>

      <div className="calendar-day-section">
        <div className="calendar-day-section__header">
          <span className="calendar-day-section__label">
            {selectedParts.month} 月 {selectedParts.day} 日
            <span className="timeline-group__weekday">{getWeekdayName(selectedDate)}</span>
          </span>
          {!isSelectedFuture && (
            <Button
              variant="ghost"
              className="calendar-day-section__add"
              onClick={() => onCreateForDate(selectedDate)}
            >
              在這天寫一篇
            </Button>
          )}
        </div>

        {dayEntries.length === 0 ? (
          <EmptyState
            illustration={isSelectedFuture ? 'moon' : 'page'}
            title={isSelectedFuture ? '這天還沒到' : '這天還沒有日記'}
          >
            {isSelectedFuture ? '未來的日期無法新增日記' : '想起什麼的話，現在補寫也不遲。'}
          </EmptyState>
        ) : (
          <div className="timeline-group__items" role="list" aria-label="當日日記">
            {dayEntries.map((entry) => (
              <div key={entry.id} role="listitem">
                <EntryRow
                  entry={entry}
                  selected={entry.id === activeEntryId}
                  onSelect={onSelectEntry}
                />
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
