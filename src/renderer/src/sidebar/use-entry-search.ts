import { useEffect, useState } from 'react';
import type { EntrySearchResult, EntrySummary } from '@shared/entry';
import type { ErrorCode } from '@shared/result';

const SEARCH_DEBOUNCE_MS = 120;

export interface EntrySearchState {
  result: EntrySearchResult | null;
  error: ErrorCode | null;
}

const EMPTY: EntrySearchState = { result: null, error: null };

/**
 * 索引只存在主行程；這裡只保留目前查詢的結果。
 * `entries` 在每次儲存、新增、刪除後都會換新，因此結果會跟著更新。
 */
export function useEntrySearch(
  query: string,
  composing: boolean,
  entries: readonly EntrySummary[],
): EntrySearchState {
  const [state, setState] = useState<EntrySearchState>(EMPTY);
  const trimmed = query.trim();

  useEffect(() => {
    if (trimmed.length === 0) {
      setState(EMPTY);
      return;
    }
    // 注音組字中的符號不是查詢內容
    if (composing) return;

    let stale = false;
    const timer = setTimeout(() => {
      void window.nocturne.entries.search(trimmed).then((res) => {
        if (stale) return;
        setState(
          res.ok ? { result: res.value, error: null } : { result: null, error: res.error.code },
        );
      });
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [trimmed, composing, entries]);

  return trimmed.length === 0 ? EMPTY : state;
}
