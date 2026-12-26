import { useMemo } from 'react';
import type { EntryId, EntrySearchHit, EntrySearchResult, EntrySummary } from '@shared/entry';
import { EmptyState } from '../components/EmptyState';
import { groupEntriesByLocalDate } from '../lib/dates';
import { EntryGroups } from './EntryGroups';

interface SearchResultsProps {
  result: EntrySearchResult;
  entries: readonly EntrySummary[];
  activeEntryId: EntryId | null;
  /** 只在珍藏中搜尋時提供：保留關鍵字，改為搜尋全部日記。 */
  onSearchAll?: () => void;
  onSelectEntry(id: EntryId): void;
}

export function SearchResults({
  result,
  entries,
  activeEntryId,
  onSearchAll,
  onSelectEntry,
}: SearchResultsProps) {
  const { groups, hits } = useMemo(() => {
    const byId = new Map<EntryId, EntrySearchHit>(result.hits.map((hit) => [hit.id, hit]));
    return { hits: byId, groups: groupEntriesByLocalDate(entries.filter((e) => byId.has(e.id))) };
  }, [result, entries]);
  const scope = onSearchAll ? '珍藏中' : '';

  return (
    <div className="search-results">
      <div className="search-results__summary">
        <p className="search-results__count" role="status">
          {result.total === 0 ? `${scope}找不到符合的日記` : `${scope}找到 ${result.total} 篇`}
          {result.total > result.hits.length && `，顯示最近 ${result.hits.length} 篇`}
        </p>
        {onSearchAll && (
          <button type="button" className="link-btn" onClick={onSearchAll}>
            搜尋全部日記
          </button>
        )}
      </div>
      {result.total === 0 ? (
        <EmptyState illustration="search" title="這個詞還沒寫進日記裡">
          換個詞，或只輸入其中幾個字試試。
        </EmptyState>
      ) : (
        <div className="timeline-list" role="list" aria-label="搜尋結果">
          <EntryGroups
            groups={groups}
            hits={hits}
            activeEntryId={activeEntryId}
            onSelectEntry={onSelectEntry}
          />
        </div>
      )}
    </div>
  );
}
