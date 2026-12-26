/** UUID v4，小寫、含連字號。 */
export type EntryId = string;
export type AssetId = string;
/** `YYYY-MM-DD`，建立當下的當地日期；之後不因時區改變而移動。 */
export type LocalDate = string;
/** ISO 8601 UTC，例如 `2026-12-26T14:03:11.000Z`。 */
export type IsoTimestamp = string;

/** 加密於 `entries/<id>.enc` 內的 JSON payload（schema 1）。 */
export interface EntryPayload {
  schema: 1;
  id: EntryId;
  localDate: LocalDate;
  createdAt: IsoTimestamp;
  /** 建立當下與 UTC 的分鐘差，台灣為 +480。 */
  tzOffsetMinutes: number;
  updatedAt: IsoTimestamp;
  /** 從 1 開始，每次寫入加 1（含刪除）。 */
  revision: number;
  /** 最後寫入的裝置，供未來同步判斷衝突。 */
  deviceId: string;
  /** 非 null 表示此檔為 tombstone；此時 title 與 body 必為空字串。 */
  deletedAt: IsoTimestamp | null;
  title: string;
  /** Markdown 原文，也是唯一的內容來源。 */
  body: string;
}

/** 解鎖後記憶體索引的一列，也是清單與日曆唯一需要的資料。 */
export interface EntrySummary {
  id: EntryId;
  localDate: LocalDate;
  createdAt: IsoTimestamp;
  tzOffsetMinutes: number;
  updatedAt: IsoTimestamp;
  revision: number;
  title: string;
  /** 去除 Markdown 記號後的前 80 字。 */
  excerpt: string;
  hasImages: boolean;
}

export interface EntryDocument extends EntrySummary {
  body: string;
}

export interface CreateEntryInput {
  /** 省略時使用今天；從日曆補寫過去日期時才會帶入。 */
  localDate?: LocalDate;
  title: string;
  body: string;
}

export interface SaveEntryInput {
  id: EntryId;
  /** 編輯器所依據的版本；與索引不符時回傳 REVISION_CONFLICT，不覆寫。 */
  baseRevision: number;
  title: string;
  body: string;
}

export interface SaveEntryResult {
  entry: EntrySummary;
  /** `pending`：磁碟寫入失敗，密文暫存於主行程記憶體並持續重試。 */
  durability: 'disk' | 'pending';
}

export interface EntryList {
  /** 依 createdAt 新到舊排序，不含 tombstone。 */
  entries: EntrySummary[];
  /** 無法解密或格式不符的檔案數；大於 0 時 UI 必須提示，且不得自動刪除任何檔案。 */
  unreadableCount: number;
  /** 仍在等待寫入磁碟的日記；上鎖不會清掉待寫佇列，重新解鎖後要能接續提示。 */
  pendingEntryIds: EntryId[];
}

/** 加密圖片 payload 的 JSON 表頭（schema 1），其後緊接 WebP 位元組。 */
export interface AssetMeta {
  schema: 1;
  id: AssetId;
  mime: 'image/webp';
  width: number;
  height: number;
  createdAt: IsoTimestamp;
}

export interface ImportImageInput {
  /** renderer 已縮放並重新編碼的 WebP；主行程仍會驗證。 */
  webp: Uint8Array;
  width: number;
  height: number;
}

export interface ImportedImage {
  id: AssetId;
  /** `nocturne-asset://image/<id>`，直接寫入 Markdown。 */
  url: string;
}

/** `[起點, 終點)`，以 UTF-16 code unit 計，可直接用於 `String.slice`。 */
export type TextRange = readonly [start: number, end: number];

export interface EntrySearchHit {
  id: EntryId;
  title: string;
  titleRanges: TextRange[];
  /** 第一個內文符合處附近的純文字；只有篇名符合時為內文開頭。 */
  snippet: string;
  snippetRanges: TextRange[];
}

export interface EntrySearchResult {
  /** 符合的總篇數，可能大於 `hits.length`。 */
  total: number;
  /** 依 localDate、createdAt 新到舊排序，最多 SEARCH_MAX_HITS 筆。 */
  hits: EntrySearchHit[];
}
