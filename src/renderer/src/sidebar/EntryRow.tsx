import type { EntryId, EntrySearchHit, EntrySummary } from '@shared/entry';
import { HighlightedText } from '../components/HighlightedText';
import { Icon } from '../components/Icon';
import { formatEntryTime, getEntryDisplayTitle } from '../lib/dates';

interface EntryRowProps {
  entry: EntrySummary;
  selected: boolean;
  /** 搜尋結果；省略時顯示一般摘要。 */
  hit?: EntrySearchHit;
  onSelect(id: EntryId): void;
}

/** 時間軸、日曆與搜尋結果共用的一列。沒有篇名時摘要已當作標題，不重複顯示。 */
export function EntryRow({ entry, selected, hit, onSelect }: EntryRowProps) {
  const hasTitle = (hit?.title ?? entry.title).trim().length > 0;
  const preview = hit ? hit.snippet : hasTitle ? entry.excerpt.trim() : '';
  return (
    <button
      type="button"
      className={`timeline-item${selected ? ' timeline-item--active' : ''}`}
      aria-current={selected ? 'true' : undefined}
      onClick={() => onSelect(entry.id)}
    >
      <span className="timeline-item__time">
        {formatEntryTime(entry.createdAt, entry.tzOffsetMinutes)}
      </span>
      <span className="timeline-item__text">
        {(!hit || hasTitle) && (
          <span className="timeline-item__title">
            {hit ? (
              <HighlightedText text={hit.title} ranges={hit.titleRanges} />
            ) : (
              getEntryDisplayTitle(entry)
            )}
          </span>
        )}
        {preview.length > 0 && (
          <span className={`timeline-item__excerpt${hit ? ' timeline-item__excerpt--hit' : ''}`}>
            {hit ? <HighlightedText text={preview} ranges={hit.snippetRanges} /> : preview}
          </span>
        )}
      </span>
      {entry.hasImages && <Icon name="image" size={13} className="timeline-item__badge" />}
    </button>
  );
}
