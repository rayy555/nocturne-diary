import { useEffect, useState } from 'react';
import type { EntrySearchResult, EntrySummary } from '@shared/entry';
import type { ErrorCode } from '@shared/result';

const SEARCH_DEBOUNCE_MS = 120;

export interface EntrySearchState {
  result: EntrySearchResult | null;
  error: ErrorCode | null;
}

interface StoredSearch extends EntrySearchState {
  starredOnly: boolean;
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
  starredOnly: boolean,
): EntrySearchState {
  const [state, setState] = useState<StoredSearch>({ ...EMPTY, starredOnly });
  const trimmed = query.trim();

  useEffect(() => {
    if (trimmed.length === 0) {
      setState({ ...EMPTY, starredOnly });
      return;
    }
    // 注音組字中的符號不是查詢內容
    if (composing) return;

    let stale = false;
    const timer = setTimeout(() => {
      const request = starredOnly
        ? window.nocturne.entries.search(trimmed, { starredOnly })
        : window.nocturne.entries.search(trimmed);
      void request.then((res) => {
        if (stale) return;
        setState(
          res.ok
            ? { result: res.value, error: null, starredOnly }
            : { result: null, error: res.error.code, starredOnly },
        );
      });
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [trimmed, composing, entries, starredOnly]);

  // 剛切換搜尋範圍時，舊範圍的結果不能掛在新的標題底下
  return trimmed.length === 0 || state.starredOnly !== starredOnly ? EMPTY : state;
}
