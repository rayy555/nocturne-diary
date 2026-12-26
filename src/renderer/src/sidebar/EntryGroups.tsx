import type { EntryId, EntrySearchHit } from '@shared/entry';
import type { TimelineDayGroup } from '../lib/dates';
import { DayHeading } from './DayHeading';
import { EntryRow } from './EntryRow';

interface EntryGroupsProps {
  groups: readonly TimelineDayGroup[];
  activeEntryId: EntryId | null;
  hits?: ReadonlyMap<EntryId, EntrySearchHit>;
  onSelectEntry(id: EntryId): void;
}

/** 時間軸、珍藏與搜尋結果共用：依日期分組的日記列。 */
export function EntryGroups({ groups, activeEntryId, hits, onSelectEntry }: EntryGroupsProps) {
  return groups.map((group) => (
    <section key={group.localDate} className="timeline-group">
      <DayHeading localDate={group.localDate} />
      <div className="timeline-group__items">
        {group.entries.map((entry) => (
          <div key={entry.id} role="listitem">
            <EntryRow
              entry={entry}
              hit={hits?.get(entry.id)}
              selected={entry.id === activeEntryId}
              onSelect={onSelectEntry}
            />
          </div>
        ))}
      </div>
    </section>
  ));
}
