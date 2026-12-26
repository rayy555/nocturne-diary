import type { EntryId, EntrySummary, LocalDate } from '@shared/entry';
import type { SidebarView } from '@shared/session';
import { Icon } from '../components/Icon';
import { Calendar } from './Calendar';
import { Timeline } from './Timeline';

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
}: SidebarProps) {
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
        <div className="sidebar__tabs" role="tablist" aria-label="檢視切換">
          <button
            type="button"
            role="tab"
            className={`sidebar-tab${view === 'timeline' ? ' sidebar-tab--active' : ''}`}
            aria-selected={view === 'timeline'}
            onClick={() => onChangeView('timeline')}
          >
            時間軸
          </button>
          <button
            type="button"
            role="tab"
            className={`sidebar-tab${view === 'calendar' ? ' sidebar-tab--active' : ''}`}
            aria-selected={view === 'calendar'}
            onClick={() => onChangeView('calendar')}
          >
            日曆
          </button>
        </div>

        <div className="sidebar__content">
          {view === 'timeline' ? (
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
