import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { THEME_WINDOW_BACKGROUND } from '../../src/main/settings/window-theme';

type Tokens = Record<string, string>;

function parseBlock(css: string, selector: string): Tokens {
  const start = css.indexOf(`${selector} {`);
  const block = css.slice(start, css.indexOf('\n}', start));
  return Object.fromEntries(
    Array.from(block.matchAll(/--([\w-]+):\s*(#[0-9a-f]{6})\b(?![0-9a-f])/g), (m) => [m[1]!, m[2]!]),
  );
}

function luminance(hex: string): number {
  const channels = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * channels[0]! + 0.7152 * channels[1]! + 0.0722 * channels[2]!;
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

const css = await readFile('src/renderer/src/styles/tokens.css', 'utf8');
const dark = parseBlock(css, ':root');
const light = parseBlock(css, ":root[data-theme='light']");

describe.each([
  ['dark', dark],
  ['light', light],
] as const)('%s 主題 token', (name, tokens) => {
  it('與深色主題定義同一組顏色，且視窗底色相同', () => {
    expect(Object.keys(dark).length).toBeGreaterThan(14);
    expect(Object.keys(tokens).sort()).toEqual(Object.keys(dark).sort());
    expect(THEME_WINDOW_BACKGROUND[name]).toBe(tokens['color-bg']);
  });

  it('文字與介面元件達到對比要求（SPEC §3.1）', () => {
    const failures: string[] = [];
    const check = (fg: string, bg: string, min: number): void => {
      const ratio = contrast(tokens[fg]!, tokens[bg]!);
      if (ratio < min) failures.push(`${fg} on ${bg}: ${ratio.toFixed(2)} < ${min}`);
    };
    for (const bg of ['color-bg', 'color-bg-sidebar', 'color-bg-raised']) {
      check('color-text', bg, 7);
      check('color-text-heading', bg, 7);
      for (const fg of ['color-text-secondary', 'color-text-muted', 'color-accent', 'color-danger', 'color-success']) {
        check(fg, bg, 4.5);
      }
      check('color-border-strong', bg, 3);
    }
    check('color-text-muted', 'color-bg-hover', 4.5);
    check('color-text-secondary', 'color-bg-active', 4.5);
    check('color-text-heading', 'color-bg-active', 7);
    check('color-text-heading', 'color-mark', 4.5);
    check('color-on-accent', 'color-accent', 4.5);
    check('color-on-accent', 'color-danger', 4.5);
    expect(failures).toEqual([]);
  });

  it('不使用純黑或純白', () => {
    expect(Object.values(tokens)).not.toContain('#000000');
    expect(Object.values(tokens)).not.toContain('#ffffff');
  });
});

/** 毛玻璃：桌布 → 暗度遮罩 → 半透明面板。模糊不會讓背景比原圖更亮或更暗，因此只需檢查兩個極端。 */
describe.each([
  ['dark', dark, ":root[data-wallpaper='on']"],
  ['light', light, ":root[data-wallpaper='on'][data-theme='light']"],
] as const)('%s 主題搭配自訂背景', (_name, base, selector) => {
  type Rgb = [number, number, number];
  const parse = (hex: string): { rgb: Rgb; alpha: number } => ({
    rgb: [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as Rgb,
    alpha: hex.length === 9 ? parseInt(hex.slice(7), 16) / 255 : 1,
  });
  const over = (hex: string, under: Rgb, opacity = 1): Rgb => {
    const { rgb, alpha } = parse(hex);
    return under.map((c, i) => rgb[i]! * alpha * opacity + c * (1 - alpha * opacity)) as Rgb;
  };
  const toHex = (rgb: Rgb) => `#${rgb.map((c) => Math.round(c).toString(16).padStart(2, '0')).join('')}`;
  const block = (target: string): Tokens => {
    const start = css.indexOf(`${target} {`);
    const body = css.slice(start, css.indexOf('\n}', start));
    return Object.fromEntries(Array.from(body.matchAll(/--([\w-]+):\s*(#[0-9a-f]{6,8})\b/g), (m) => [m[1]!, m[2]!]));
  };
  const tokens: Tokens = { ...base, ...block(":root[data-wallpaper='on']"), ...block(selector) };

  function lowest(fg: string, layers: string[], dims: number[]): number {
    return Math.min(
      ...dims.flatMap((dim) =>
        ([[0, 0, 0], [255, 255, 255]] as Rgb[]).map((pixel) => {
          let color = over(tokens['wallpaper-scrim']!, pixel, dim);
          for (const layer of layers) color = over(tokens[layer]!, color);
          return contrast(tokens[fg]!, toHex(color));
        }),
      ),
    );
  }
  const SURFACES = [
    ['color-bg'],
    ['color-bg-sidebar'],
    ['color-bg-sidebar', 'color-bg-raised'],
    ['color-bg', 'color-bg-raised'],
  ];

  it('任何桌布與暗度下，內文與標題都讀得清楚', () => {
    for (const layers of SURFACES) {
      for (const fg of ['color-text', 'color-text-heading']) {
        expect(lowest(fg, layers, [0, 0.55, 0.9]), `${fg} on ${layers.join('+')}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it('預設暗度下，次要文字、強調色與狀態色也達到 4.5', () => {
    for (const layers of SURFACES) {
      for (const fg of ['color-text-secondary', 'color-text-muted', 'color-accent', 'color-danger', 'color-success']) {
        expect(lowest(fg, layers, [0.55]), `${fg} on ${layers.join('+')}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
});
