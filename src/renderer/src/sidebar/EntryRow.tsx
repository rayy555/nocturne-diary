import { useState } from 'react';
import { ASSET_HOST, ASSET_SCHEME } from '@shared/constants';
import type { AssetId, EntryId, EntrySearchHit, EntrySummary } from '@shared/entry';
import { HighlightedText } from '../components/HighlightedText';
import { Icon } from '../components/Icon';
import {
  formatEntryTime,
  formatFullDate,
  formatShortDate,
  getEntryDisplayTitle,
} from '../lib/dates';

interface EntryRowProps {
  entry: EntrySummary;
  selected: boolean;
  /** 搜尋結果；省略時顯示一般摘要。 */
  hit?: EntrySearchHit;
  /** 不在日期標題底下時，改用含星期的完整日期。 */
  showDate?: boolean;
  onSelect(id: EntryId): void;
}

/** 圖片由主行程即時解密，只留在記憶體；讀不到時不佔位置。 */
function Thumbnail({ assetId }: { assetId: AssetId }) {
  const [failed, setFailed] = useState(false);
  if (failed) return null;
  return (
    <img
      className="timeline-item__thumb"
      src={`${ASSET_SCHEME}://${ASSET_HOST}/${assetId}`}
      alt=""
      loading="lazy"
      decoding="async"
      draggable={false}
      onError={() => setFailed(true)}
    />
  );
}

/** 時間軸、珍藏、日曆與搜尋結果共用的卡片。沒有篇名時摘要已當作標題，不重複顯示。 */
export function EntryRow({ entry, selected, hit, showDate = false, onSelect }: EntryRowProps) {
  const hasTitle = (hit?.title ?? entry.title).trim().length > 0;
  const preview = hit ? hit.snippet : hasTitle ? entry.excerpt.trim() : '';
  return (
    <button
      type="button"
      className={`timeline-item${selected ? ' timeline-item--active' : ''}`}
      aria-current={selected ? 'true' : undefined}
      onClick={() => onSelect(entry.id)}
    >
      <span className="timeline-item__text">
        <span className="timeline-item__meta">
          <span>{showDate ? formatFullDate(entry.localDate) : formatShortDate(entry.localDate)}</span>
          <span className="timeline-item__time">
            {formatEntryTime(entry.createdAt, entry.tzOffsetMinutes)}
          </span>
          {entry.starred && (
            <span role="img" aria-label="已珍藏" className="timeline-item__star">
              <Icon name="starFilled" size={12} />
            </span>
          )}
        </span>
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
          <span className="timeline-item__excerpt">
            {hit ? <HighlightedText text={preview} ranges={hit.snippetRanges} /> : preview}
          </span>
        )}
      </span>
      {entry.firstImageAssetId !== null && (
        <Thumbnail key={entry.firstImageAssetId} assetId={entry.firstImageAssetId} />
      )}
    </button>
  );
}
