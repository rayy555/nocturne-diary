import { useMemo } from 'react';
import type { EntryId, EntrySummary } from '@shared/entry';
import { EmptyState } from '../components/EmptyState';
import { Icon } from '../components/Icon';
import { groupEntriesByLocalDate } from '../lib/dates';
import { EntryGroups } from './EntryGroups';
import { EntryRow } from './EntryRow';

interface TimelineProps {
  entries: readonly EntrySummary[];
  activeEntryId: EntryId | null;
  /** 珍藏的日記移到最上方的區段，每列標明日期；不在下方的日期分組重複出現。 */
  pinFavorites?: boolean;
  onSelectEntry(id: EntryId): void;
}

export function Timeline({
  entries,
  activeEntryId,
  pinFavorites = false,
  onSelectEntry,
}: TimelineProps) {
  const { pinned, groups } = useMemo(() => {
    const isPinned = (entry: EntrySummary): boolean => pinFavorites && entry.starred;
    return {
      pinned: groupEntriesByLocalDate(entries.filter(isPinned)).flatMap((g) => g.entries),
      groups: groupEntriesByLocalDate(entries.filter((entry) => !isPinned(entry))),
    };
  }, [entries, pinFavorites]);

  if (entries.length === 0) {
    return (
      <EmptyState illustration="moon" title="還沒有日記">
        今晚想到什麼，就從右邊寫下第一篇吧。
      </EmptyState>
    );
  }

  return (
    <div className="timeline-list" role="list" aria-label="日記時間軸">
      {pinned.length > 0 && (
        <section className="timeline-group timeline-group--pinned" aria-label="置頂的珍藏">
          <h3 className="timeline-group__date">
            <span className="timeline-group__pinned-label">
              <Icon name="starFilled" size={12} />
              珍藏
            </span>
            <span className="timeline-group__weekday">{pinned.length} 篇</span>
          </h3>
          <div className="timeline-group__items">
            {pinned.map((entry) => (
              <div key={entry.id} role="listitem">
                <EntryRow
                  entry={entry}
                  showDate
                  selected={entry.id === activeEntryId}
                  onSelect={onSelectEntry}
                />
              </div>
            ))}
          </div>
        </section>
      )}
      <EntryGroups groups={groups} activeEntryId={activeEntryId} onSelectEntry={onSelectEntry} />
    </div>
  );
}
