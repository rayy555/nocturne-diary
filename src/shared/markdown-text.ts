import { ASSET_HOST, ASSET_SCHEME, EXCERPT_LENGTH } from './constants';
import type { AssetId } from './entry';

const ASSET_URL_PATTERN = new RegExp(
  `${ASSET_SCHEME}://${ASSET_HOST}/([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})`,
  'g',
);

/** 移除圖片、連結網址、區塊前綴與圍欄行，保留文字與行內格式記號。 */
function stripBlockMarkdown(markdown: string): string {
  return markdown
    // 移除圍欄程式碼的圍欄行（保留內容）
    .replace(/^[ \t]*(`{3,}|~{3,})[^\n]*$/gm, '')
    // 移除圖片語法
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    // 連結保留顯示文字
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    // 移除標題、引用、清單與核取方塊前綴
    .replace(/^[ \t]*(?:#{1,6}[ \t]+|>[ \t]?|(?:[-*+]|[0-9]+\.)[ \t]+(?:\[[ xX]\][ \t]+)?)/gm, '')
    // 移除水平分隔線
    .replace(/^[ \t]*(?:---+|\*\*\*+|___+)[ \t]*$/gm, ' ');
}

/** 移除行內格式記號，但保留英數字之間的底線（snake_case）。查詢詞也須套用同一函式。 */
export function stripInlineMarks(text: string): string {
  return text.replace(/\*+|~~|`+|(?<![A-Za-z0-9])_+|_+(?![A-Za-z0-9])/g, '');
}

/** 供全文搜尋使用的完整純文字，空白壓縮為單一空格。 */
export function toSearchableText(markdown: string): string {
  return stripInlineMarks(stripBlockMarkdown(markdown)).normalize('NFC').replace(/\s+/g, ' ').trim();
}

/**
 * 去除常見 Markdown 記號並壓縮空白，回傳最多 EXCERPT_LENGTH 個字元的摘要。
 * 以 code point 截斷，避免切開 surrogate pair。
 */
export function toExcerpt(markdown: string): string {
  const plain = stripBlockMarkdown(markdown)
    // 移除行內格式記號
    .replace(/(\*\*|__|~~|\*|_|`)/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (plain.length === 0) return '';
  const chars = Array.from(plain);
  if (chars.length <= EXCERPT_LENGTH) return plain;
  return chars.slice(0, EXCERPT_LENGTH).join('');
}

/** 擷取 Markdown 中所有不重複的本機加密圖片 UUID。 */
export function extractAssetIds(markdown: string): AssetId[] {
  const ids = new Set<AssetId>();
  ASSET_URL_PATTERN.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = ASSET_URL_PATTERN.exec(markdown)) !== null) {
    const id = match[1];
    if (id !== undefined) {
      ids.add(id);
    }
  }
  return Array.from(ids);
}

const CJK = '\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Bopomofo}\\p{Script=Hangul}';
const LATIN = `(?:(?![${CJK}])[\\p{L}\\p{N}\\p{M}])+`;
/** 一個中文字，或一個英文詞、數字（don't、well-known、3.14 都算一個）。 */
const COUNTABLE = new RegExp(`[${CJK}]|${LATIN}(?:['’.,_-]${LATIN})*`, 'gu');

/** 中文友善的字數：中文逐字、英文逐詞計算，一個網址算一個詞；標點、圖片與 Markdown 記號不計入。 */
export function countWords(markdown: string): number {
  const plain = stripBlockMarkdown(markdown)
    .replace(/https?:\/\/[\x21-\x7e]+/g, ' link ');
  return stripInlineMarks(plain).match(COUNTABLE)?.length ?? 0;
}
