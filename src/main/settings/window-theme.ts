import type { ThemeName } from '@shared/session';

/** 視窗在 renderer 繪製前的底色，須等於 tokens.css 的 --color-bg（由 theme-tokens.test.ts 檢查）。 */
export const THEME_WINDOW_BACKGROUND: Record<ThemeName, string> = {
  dark: '#1b1a18',
  light: '#f6f1e7',
};
