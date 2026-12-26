import { MEDIA_HOST, MEDIA_SCHEME } from '@shared/constants';
import { THEMES, type AppearanceMedia, type AppSettings, type ThemeName } from '@shared/session';

/**
 * 外觀只透過 <html> 的 data 屬性切換 CSS token，React 樹與編輯器都不需重建。
 * 主題同時記在網址片段：上鎖後 renderer 會重新載入，第一次繪製就能用對的底色。
 */
export function applyAppearance(settings: AppSettings): void {
  const root = document.documentElement;
  root.dataset['theme'] = settings.theme;
  root.dataset['font'] = settings.fontFamily;
  root.dataset['size'] = settings.fontSize;
  root.style.setProperty('--wallpaper-dim', String(settings.wallpaperDim / 100));
  root.style.setProperty('--wallpaper-blur', `${settings.wallpaperBlur}px`);
  root.style.setProperty('--portrait-scale', String(settings.portraitScale / 100));
  root.style.setProperty('--portrait-opacity', String(settings.portraitOpacity / 100));
  const hash = `#theme=${settings.theme}`;
  if (window.location.hash !== hash) {
    window.history.replaceState(null, '', hash);
  }
}

/** 切換毛玻璃面板。只有解鎖後的主畫面會開啟，上鎖畫面維持原本的純色背景。 */
export function setWallpaperMode(on: boolean): void {
  if (on) document.documentElement.dataset['wallpaper'] = 'on';
  else delete document.documentElement.dataset['wallpaper'];
}

export function getMediaUrl(media: AppearanceMedia): string {
  return `${MEDIA_SCHEME}://${MEDIA_HOST}/${media.fileName}`;
}

export function applyInitialTheme(): void {
  const requested = /^#theme=(\w+)$/.exec(window.location.hash)?.[1];
  if (THEMES.includes(requested as ThemeName)) {
    document.documentElement.dataset['theme'] = requested;
  }
}

/** 與 app.css 的斷點一致。縮放 125% 等情況下寬度可能是 899.2px，因此不能寫成 max-width: 899px。 */
const OVERLAY_SIDEBAR_QUERY = '(width < 900px)';

export function isSidebarOverlay(): boolean {
  return typeof window.matchMedia === 'function'
    ? window.matchMedia(OVERLAY_SIDEBAR_QUERY).matches
    : window.innerWidth < 900;
}
