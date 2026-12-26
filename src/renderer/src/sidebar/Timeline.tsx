import { useMemo } from 'react';
import type { EntryId, EntrySummary } from '@shared/entry';
import {
  formatEntryTime,
  formatTimelineDateHeading,
  getEntryDisplayTitle,
  getTodayLocalDate,
  groupEntriesByLocalDate,
  parseLocalDateParts,
} from '../lib/dates';

interface TimelineProps {
  entries: readonly EntrySummary[];
  activeEntryId: EntryId | null;
  onSelectEntry(id: EntryId): void;
}

export function Timeline({ entries, activeEntryId, onSelectEntry }: TimelineProps) {
  const currentYear = parseLocalDateParts(getTodayLocalDate()).year;
  const groups = useMemo(() => groupEntriesByLocalDate(entries), [entries]);

  if (groups.length === 0) {
    return (
      <div className="sidebar-empty">
        <p className="field__hint">還沒有日記，從右邊開始寫下第一篇吧。</p>
      </div>
    );
  }

  return (
    <div className="timeline-list" role="list" aria-label="日記時間軸">
      {groups.map((group) => (
        <section key={group.localDate} className="timeline-group">
          <h3 className="timeline-group__date">
            {formatTimelineDateHeading(group.localDate, currentYear)}
          </h3>
          <div className="timeline-group__items">
            {group.entries.map((entry) => {
              const selected = entry.id === activeEntryId;
              return (
                <div key={entry.id} role="listitem">
                  <button
                    type="button"
                    className={`timeline-item${selected ? ' timeline-item--active' : ''}`}
                    aria-current={selected ? 'true' : undefined}
                    onClick={() => onSelectEntry(entry.id)}
                  >
                    <span className="timeline-item__time">
                      {formatEntryTime(entry.createdAt, entry.tzOffsetMinutes)}
                    </span>
                    <span className="timeline-item__title">{getEntryDisplayTitle(entry)}</span>
                  </button>
                </div>
              );
            })}
          </div>
        </section>
      ))}
    </div>
  );
}
