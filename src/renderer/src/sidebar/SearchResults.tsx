import { useMemo } from 'react';
import type { EntryId, EntrySearchHit, EntrySearchResult, EntrySummary } from '@shared/entry';
import { Icon } from '../components/Icon';
import { groupEntriesByLocalDate } from '../lib/dates';
import { DayHeading } from './DayHeading';
import { EntryRow } from './EntryRow';

interface SearchResultsProps {
  result: EntrySearchResult;
  entries: readonly EntrySummary[];
  activeEntryId: EntryId | null;
  onSelectEntry(id: EntryId): void;
}

export function SearchResults({ result, entries, activeEntryId, onSelectEntry }: SearchResultsProps) {
  const { groups, hits } = useMemo(() => {
    const byId = new Map<EntryId, EntrySearchHit>(result.hits.map((hit) => [hit.id, hit]));
    return { hits: byId, groups: groupEntriesByLocalDate(entries.filter((e) => byId.has(e.id))) };
  }, [result, entries]);

  return (
    <div className="search-results">
      <p className="search-results__count" role="status">
        {result.total === 0 ? '找不到符合的日記' : `找到 ${result.total} 篇`}
        {result.total > result.hits.length && `，顯示最近 ${result.hits.length} 篇`}
      </p>
      {result.total === 0 ? (
        <div className="sidebar-empty">
          <Icon name="search" size={24} className="sidebar-empty__icon" />
          <p className="field__hint">換個詞，或只輸入其中幾個字試試。</p>
        </div>
      ) : (
        <div className="timeline-list" role="list" aria-label="搜尋結果">
          {groups.map((group) => (
            <section key={group.localDate} className="timeline-group">
              <DayHeading localDate={group.localDate} />
              <div className="timeline-group__items">
                {group.entries.map((entry) => (
                  <div key={entry.id} role="listitem">
                    <EntryRow
                      entry={entry}
                      hit={hits.get(entry.id)}
                      selected={entry.id === activeEntryId}
                      onSelect={onSelectEntry}
                    />
                  </div>
                ))}
              </div>
            </section>
          ))}
        </div>
      )}
    </div>
  );
}
