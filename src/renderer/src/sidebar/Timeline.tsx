import { useMemo } from 'react';
import type { EntryId, EntrySummary } from '@shared/entry';
import { Icon } from '../components/Icon';
import { groupEntriesByLocalDate } from '../lib/dates';
import { DayHeading } from './DayHeading';
import { EntryRow } from './EntryRow';

interface TimelineProps {
  entries: readonly EntrySummary[];
  activeEntryId: EntryId | null;
  onSelectEntry(id: EntryId): void;
}

export function Timeline({ entries, activeEntryId, onSelectEntry }: TimelineProps) {
  const groups = useMemo(() => groupEntriesByLocalDate(entries), [entries]);

  if (groups.length === 0) {
    return (
      <div className="sidebar-empty">
        <Icon name="moon" size={28} className="sidebar-empty__icon" />
        <p className="field__hint">還沒有日記，從右邊開始寫下第一篇吧。</p>
      </div>
    );
  }

  return (
    <div className="timeline-list" role="list" aria-label="日記時間軸">
      {groups.map((group) => (
        <section key={group.localDate} className="timeline-group">
          <DayHeading localDate={group.localDate} />
          <div className="timeline-group__items">
            {group.entries.map((entry) => (
              <div key={entry.id} role="listitem">
                <EntryRow
                  entry={entry}
                  selected={entry.id === activeEntryId}
                  onSelect={onSelectEntry}
                />
              </div>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}
