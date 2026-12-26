import { THEMES, type AppSettings, type ThemeName } from '@shared/session';

/**
 * 外觀只透過 <html> 的 data 屬性切換 CSS token，React 樹與編輯器都不需重建。
 * 主題同時記在網址片段：上鎖後 renderer 會重新載入，第一次繪製就能用對的底色。
 */
export function applyAppearance(settings: AppSettings): void {
  const root = document.documentElement;
  root.dataset['theme'] = settings.theme;
  root.dataset['font'] = settings.fontFamily;
  root.dataset['size'] = settings.fontSize;
  const hash = `#theme=${settings.theme}`;
  if (window.location.hash !== hash) {
    window.history.replaceState(null, '', hash);
  }
}

export function applyInitialTheme(): void {
  const requested = /^#theme=(\w+)$/.exec(window.location.hash)?.[1];
  if (THEMES.includes(requested as ThemeName)) {
    document.documentElement.dataset['theme'] = requested;
  }
}

/** 與 app.css 的覆蓋式側邊欄斷點一致。 */
const OVERLAY_SIDEBAR_QUERY = '(max-width: 899px)';

export function isSidebarOverlay(): boolean {
  return typeof window.matchMedia === 'function'
    ? window.matchMedia(OVERLAY_SIDEBAR_QUERY).matches
    : window.innerWidth < 900;
}
