import { describe, expect, it } from 'vitest';
import type { TextRange } from '@shared/entry';
import {
  buildSearchDocument,
  foldForSearch,
  matchDocument,
  parseSearchTerms,
} from '../../src/main/search/entry-search';

const search = (title: string, body: string, query: string) =>
  matchDocument(buildSearchDocument(title, body), parseSearchTerms(query));

const slices = (text: string, ranges: readonly TextRange[]) =>
  ranges.map(([from, to]) => text.slice(from, to));

describe('全文搜尋比對', () => {
  it('繁體中文片段同時比對篇名與內文，並回報原文位置', () => {
    const hit = search('雨夜散步', '走到河邊，雨夜的路燈很亮。', '雨夜')!;
    expect(slices(hit.title, hit.titleRanges)).toEqual(['雨夜']);
    expect(slices(hit.snippet, hit.snippetRanges)).toEqual(['雨夜']);
  });

  it('多個詞須全部符合，可分別落在篇名與內文', () => {
    expect(search('雨夜', '喝了熱可可', '雨夜 可可')).not.toBeNull();
    expect(search('雨夜', '喝了熱可可', '雨夜 咖啡')).toBeNull();
    expect(search('雨夜', '內文', '   ')).toBeNull();
  });

  it('忽略大小寫與全形半形，標示仍取自原文', () => {
    const hit = search('', '今天讀 ＭＯＢＹ Dick', 'moby dick')!;
    expect(slices(hit.snippet, hit.snippetRanges)).toEqual(['ＭＯＢＹ', 'Dick']);
    expect(foldForSearch('İＡb')).toHaveLength(3);
  });

  it('跨過 Markdown 記號仍可比對；底線識別字與星號算式可搜尋', () => {
    expect(search('', '窗外**很安**靜', '很安靜')).not.toBeNull();
    expect(search('', '變數 snake_case 與 2*3', 'snake_case')).not.toBeNull();
    expect(search('', '變數 snake_case 與 2*3', '2*3')).not.toBeNull();
    expect(search('2*3 的筆記', '', '2*3')!.titleRanges).toEqual([[0, 3]]);
    expect(search('', '內文', '**')).toBeNull();
  });

  it('圖片與連結網址不列入搜尋', () => {
    const body = '![](nocturne-asset://image/x) [咖啡店](https://example.com/secret)';
    expect(search('', body, 'secret')).toBeNull();
    expect(search('', body, 'nocturne-asset')).toBeNull();
    expect(search('', body, '咖啡店')).not.toBeNull();
  });

  it('長文只取符合處附近，不切壞 emoji', () => {
    const hit = search('', `${'😀'.repeat(60)}目標${'🌙'.repeat(60)}`, '目標')!;
    expect(hit.snippet.startsWith('…')).toBe(true);
    expect(hit.snippet.endsWith('…')).toBe(true);
    expect(hit.snippet).not.toMatch(/\p{Cs}/u);
    expect(slices(hit.snippet, hit.snippetRanges)).toEqual(['目標']);
  });

  it('查詢中的正規表示式字元視為一般文字', () => {
    expect(search('', '價格 (100) $50', '(100)')).not.toBeNull();
    expect(search('', '任何內容', '.*')).toBeNull();
  });
});
