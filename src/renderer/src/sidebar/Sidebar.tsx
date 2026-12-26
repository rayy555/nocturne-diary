import { useEffect, useRef, useState } from 'react';
import { SEARCH_QUERY_MAX_LENGTH } from '@shared/constants';
import type { EntryId, EntrySummary, LocalDate } from '@shared/entry';
import type { SidebarView } from '@shared/session';
import { Icon } from '../components/Icon';
import { getErrorMessage } from '../lib/error-messages';
import { Calendar } from './Calendar';
import { SearchResults } from './SearchResults';
import { Timeline } from './Timeline';
import { useEntrySearch } from './use-entry-search';

interface SidebarProps {
  open: boolean;
  view: SidebarView;
  entries: readonly EntrySummary[];
  activeEntryId: EntryId | null;
  unreadableCount: number;
  onChangeView(view: SidebarView): void;
  onSelectEntry(id: EntryId): void;
  onCreateToday(): void;
  onCreateForDate(localDate: LocalDate): void;
  onOpenSettings(): void;
  onCloseOverlay(): void;
  searchQuery: string;
  onSearchQueryChange(query: string): void;
  /** 每次按 Ctrl+K 遞增；側邊欄展開後聚焦搜尋框。 */
  searchFocusRequest: number;
  /** 搜尋框已空白時再按 Esc，把焦點交還編輯器。 */
  onLeaveSearch(): void;
}

export function Sidebar({
  open,
  view,
  entries,
  activeEntryId,
  unreadableCount,
  onChangeView,
  onSelectEntry,
  onCreateToday,
  onCreateForDate,
  onOpenSettings,
  onCloseOverlay,
  searchQuery: query,
  onSearchQueryChange: setQuery,
  searchFocusRequest,
  onLeaveSearch,
}: SidebarProps) {
  const [composing, setComposing] = useState(false);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const resultsRef = useRef<HTMLDivElement | null>(null);
  const handledFocusRequestRef = useRef(0);
  const { result, error } = useEntrySearch(query, composing, entries);

  // 顯示搜尋結果時，下方既不是時間軸也不是日曆；點任一分頁會清除搜尋並切回
  const activeTab = result !== null || error !== null ? null : view;

  useEffect(() => {
    // 收合時整個側邊欄是 inert，必須等展開後才能聚焦
    if (!open || searchFocusRequest === handledFocusRequestRef.current) return;
    handledFocusRequestRef.current = searchFocusRequest;
    searchInputRef.current?.focus();
    searchInputRef.current?.select();
  }, [open, searchFocusRequest]);

  const clearSearch = () => {
    setQuery('');
    searchInputRef.current?.focus();
  };

  return (
    <>
      {open && (
        <div
          className="sidebar-backdrop"
          aria-hidden="true"
          onClick={onCloseOverlay}
        />
      )}
      <aside
        className={`sidebar${open ? ' sidebar--open' : ' sidebar--closed'}`}
        aria-label="日記導覽"
        aria-hidden={!open}
        inert={!open}
      >
        <div className="search-box" role="search">
          <Icon name="search" size={14} className="search-box__icon" />
          <input
            ref={searchInputRef}
            type="text"
            className="search-box__input"
            aria-label="搜尋日記"
            placeholder="搜尋"
            autoComplete="off"
            spellCheck={false}
            maxLength={SEARCH_QUERY_MAX_LENGTH}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onCompositionStart={() => setComposing(true)}
            onCompositionEnd={(e) => {
              setComposing(false);
              setQuery(e.currentTarget.value);
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || composing) return;
              if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                if (query.length > 0) setQuery('');
                else onLeaveSearch();
              } else if (e.key === 'ArrowDown') {
                const first = resultsRef.current?.querySelector<HTMLElement>('.timeline-item');
                if (first) {
                  e.preventDefault();
                  first.focus();
                }
              }
            }}
          />
          {query.length > 0 ? (
            <button
              type="button"
              className="search-box__clear"
              aria-label="清除搜尋"
              title="清除搜尋"
              onClick={clearSearch}
            >
              <Icon name="close" size={13} />
            </button>
          ) : (
            <kbd className="search-box__kbd" aria-hidden="true">
              Ctrl K
            </kbd>
          )}
        </div>

        <div className="sidebar__tabs" role="tablist" aria-label="檢視切換">
          <button
            type="button"
            role="tab"
            className={`sidebar-tab${activeTab === 'timeline' ? ' sidebar-tab--active' : ''}`}
            aria-selected={activeTab === 'timeline'}
            onClick={() => onChangeView('timeline')}
          >
            時間軸
          </button>
          <button
            type="button"
            role="tab"
            className={`sidebar-tab${activeTab === 'calendar' ? ' sidebar-tab--active' : ''}`}
            aria-selected={activeTab === 'calendar'}
            onClick={() => onChangeView('calendar')}
          >
            日曆
          </button>
        </div>

        <div ref={resultsRef} className="sidebar__content">
          {error !== null ? (
            <p className="field__error" role="alert">
              {getErrorMessage(error)}
            </p>
          ) : result !== null ? (
            <SearchResults
              result={result}
              entries={entries}
              activeEntryId={activeEntryId}
              onSelectEntry={onSelectEntry}
            />
          ) : view === 'timeline' ? (
            <Timeline
              entries={entries}
              activeEntryId={activeEntryId}
              onSelectEntry={onSelectEntry}
            />
          ) : (
            <Calendar
              entries={entries}
              activeEntryId={activeEntryId}
              onSelectEntry={onSelectEntry}
              onCreateForDate={onCreateForDate}
            />
          )}
        </div>

        {unreadableCount > 0 && (
          <div className="sidebar__unreadable" role="status">
            有 {unreadableCount} 個檔案無法讀取，已原樣保留。
          </div>
        )}

        <footer className="sidebar__footer">
          <button
            type="button"
            className="sidebar-new-btn"
            onClick={onCreateToday}
          >
            <Icon name="plus" size={15} />
            <span>新的一篇</span>
          </button>
          <button
            type="button"
            className="icon-btn"
            aria-label="開啟設定"
            title="設定"
            onClick={onOpenSettings}
          >
            <Icon name="settings" size={16} />
          </button>
        </footer>
      </aside>
    </>
  );
}
