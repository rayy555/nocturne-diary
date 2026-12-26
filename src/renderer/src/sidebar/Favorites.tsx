import { useMemo } from 'react';
import type { EntryId, EntrySummary } from '@shared/entry';
import { EmptyState } from '../components/EmptyState';
import { groupEntriesByLocalDate } from '../lib/dates';
import { EntryGroups } from './EntryGroups';

interface FavoritesProps {
  entries: readonly EntrySummary[];
  activeEntryId: EntryId | null;
  onSelectEntry(id: EntryId): void;
}

export function Favorites({ entries, activeEntryId, onSelectEntry }: FavoritesProps) {
  const groups = useMemo(() => groupEntriesByLocalDate(entries.filter((e) => e.starred)), [entries]);

  if (groups.length === 0) {
    return (
      <EmptyState illustration="stars" title="還沒有珍藏的日記">
        寫到想留在手邊的一篇時，按右上角的「珍藏」。
      </EmptyState>
    );
  }

  return (
    <div className="timeline-list" role="list" aria-label="珍藏的日記">
      <EntryGroups groups={groups} activeEntryId={activeEntryId} onSelectEntry={onSelectEntry} />
    </div>
  );
}
