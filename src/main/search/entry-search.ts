import type { TextRange } from '@shared/entry';
import { stripInlineMarks, toSearchableText } from '@shared/markdown-text';

const SNIPPET_BEFORE = 14;
const SNIPPET_LENGTH = 72;

/**
 * 忽略大小寫與全形／半形差異。輸出長度必須與輸入相同，
 * 比對到的位置才能直接用在原文上標示。
 */
export function foldForSearch(text: string): string {
  const halfWidth = text.replace(/[\uFF01-\uFF5E]/g, (ch) =>
    String.fromCharCode(ch.charCodeAt(0) - 0xfee0),
  );
  const lowered = halfWidth.toLowerCase();
  if (lowered.length === text.length) return lowered;
  // 少數字元（如 İ）轉小寫會變長，逐字處理並保留原字
  let result = '';
  for (const unit of halfWidth.split('')) {
    const lower = unit.toLowerCase();
    result += lower.length === 1 ? lower : unit;
  }
  return result;
}

/** 一篇日記的記憶體索引。只存在主行程，上鎖時隨 EntryRepository 一併捨棄，絕不寫入磁碟。 */
export interface SearchDocument {
  title: string;
  foldedTitle: string;
  text: string;
  foldedText: string;
}

export function buildSearchDocument(title: string, body: string): SearchDocument {
  const normalizedTitle = title.normalize('NFC');
  const text = toSearchableText(body);
  return {
    title: normalizedTitle,
    foldedTitle: foldForSearch(normalizedTitle),
    text,
    foldedText: foldForSearch(text),
  };
}

export interface SearchTerm {
  /** 篇名是使用者輸入的原字，不去除記號。 */
  title: string;
  /** 內文索引已去除 Markdown 記號，查詢詞須同樣處理；整個詞都是記號時為空字串。 */
  text: string;
}

export function parseSearchTerms(query: string): SearchTerm[] {
  const words = foldForSearch(query.normalize('NFC')).split(/\s+/);
  return Array.from(new Set(words))
    .filter((word) => word.length > 0)
    .map((word) => ({ title: word, text: stripInlineMarks(word) }));
}

/** 找出所有符合處，合併重疊與相鄰的範圍。 */
function findRanges(folded: string, terms: readonly string[]): TextRange[] {
  const found: Array<[number, number]> = [];
  for (const term of terms) {
    if (term.length === 0) continue;
    let at = folded.indexOf(term);
    while (at !== -1) {
      found.push([at, at + term.length]);
      at = folded.indexOf(term, at + term.length);
    }
  }
  found.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged: Array<[number, number]> = [];
  for (const range of found) {
    const last = merged[merged.length - 1];
    if (last && range[0] <= last[1]) {
      last[1] = Math.max(last[1], range[1]);
    } else {
      merged.push(range);
    }
  }
  return merged;
}

/** 位置落在 surrogate pair 中間時往前移一格，避免切壞 emoji 或罕用字。 */
function alignToCodePoint(text: string, index: number): number {
  const code = text.charCodeAt(index);
  return index > 0 && index < text.length && code >= 0xdc00 && code <= 0xdfff ? index - 1 : index;
}

export interface SearchMatch {
  title: string;
  titleRanges: TextRange[];
  snippet: string;
  snippetRanges: TextRange[];
}

/** 每個詞都必須出現在篇名或內文；不符合時回傳 null。 */
export function matchDocument(doc: SearchDocument, terms: readonly SearchTerm[]): SearchMatch | null {
  if (terms.length === 0) return null;
  let firstInText = -1;
  for (const term of terms) {
    const at = term.text.length > 0 ? doc.foldedText.indexOf(term.text) : -1;
    if (at === -1 && !doc.foldedTitle.includes(term.title)) return null;
    if (at !== -1 && (firstInText === -1 || at < firstInText)) firstInText = at;
  }

  const anchor = Math.max(0, firstInText);
  const start = alignToCodePoint(
    doc.text,
    anchor <= SNIPPET_BEFORE ? 0 : anchor - SNIPPET_BEFORE,
  );
  const end = alignToCodePoint(doc.text, Math.min(doc.text.length, start + SNIPPET_LENGTH));
  const prefix = start > 0 ? '…' : '';
  const suffix = end < doc.text.length ? '…' : '';
  const ranges = findRanges(
    doc.foldedText.slice(start, end),
    terms.map((term) => term.text),
  );

  return {
    title: doc.title,
    titleRanges: findRanges(
      doc.foldedTitle,
      terms.map((term) => term.title),
    ),
    snippet: `${prefix}${doc.text.slice(start, end)}${suffix}`,
    snippetRanges: ranges.map(([from, to]) => [from + prefix.length, to + prefix.length]),
  };
}
