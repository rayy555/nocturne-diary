import { AUTO_LOCK_MINUTES_DEFAULT } from './constants';

export type LockReason = 'startup' | 'manual' | 'idle';

export type SessionState =
  | { status: 'no-vault' }
  /** 設定中記錄的 Vault 目前無法存取，例如外接硬碟未連接。 */
  | { status: 'vault-missing'; vaultPath: string }
  | { status: 'locked'; vaultPath: string; reason: LockReason }
  | { status: 'unlocked'; vaultPath: string };

export interface ChangePasswordInput {
  currentPassword: string;
  newPassword: string;
}

export interface ResetPasswordInput {
  recoveryKey: string;
  newPassword: string;
}

/** 主行程準備上鎖或關閉視窗時送出；renderer 儲存草稿後必須回報同一個 requestId。 */
export interface FlushRequest {
  requestId: string;
  reason: 'lock' | 'quit';
}

export const SIDEBAR_VIEWS = ['timeline', 'favorites', 'calendar'] as const;
export type SidebarView = (typeof SIDEBAR_VIEWS)[number];

export const THEMES = ['dark', 'light'] as const;
export type ThemeName = (typeof THEMES)[number];
export const FONT_FAMILIES = ['sans', 'serif'] as const;
export type FontFamilyName = (typeof FONT_FAMILIES)[number];
export const FONT_SIZES = ['small', 'medium', 'large'] as const;
export type FontSizeName = (typeof FONT_SIZES)[number];

export const MEDIA_SLOTS = ['wallpaper', 'portrait'] as const;
/** 自訂背景與角落立繪各保存一個檔案。 */
export type MediaSlot = (typeof MEDIA_SLOTS)[number];

/** 已複製到 `userData/appearance/` 的媒體。檔名由主行程產生，不保留原本的檔名與路徑。 */
export interface AppearanceMedia {
  /** `<uuid v4>.<ext>`，網址為 `nocturne-media://appearance/<fileName>`。 */
  fileName: string;
  kind: 'image' | 'video';
}

/** 滑桿的範圍與預設值；主行程與設定頁共用。 */
export const WALLPAPER_DIM = { min: 0, max: 90, default: 55 } as const;
export const WALLPAPER_BLUR = { min: 0, max: 24, default: 8 } as const;
export const PORTRAIT_SCALE = { min: 40, max: 160, default: 100 } as const;
export const PORTRAIT_OPACITY = { min: 10, max: 100, default: 85 } as const;

/** 可由 renderer 讀寫的設定。存於 userData/settings.json，不含日記資訊。 */
export interface EditableSettings {
  autoLockMinutes: number;
  sidebarOpen: boolean;
  /** 解鎖後側邊欄先顯示哪個檢視；之後的切換只在這次解鎖期間有效。 */
  defaultView: SidebarView;
  /** 時間軸最上方先列出珍藏的日記。 */
  pinFavorites: boolean;
  /** 刪除珍藏的日記前需要額外確認。 */
  confirmFavoriteDelete: boolean;
  theme: ThemeName;
  fontFamily: FontFamilyName;
  fontSize: FontSizeName;
  /** 蓋在背景上的暗色遮罩，百分比。 */
  wallpaperDim: number;
  /** 毛玻璃面板的模糊半徑，px。 */
  wallpaperBlur: number;
  wallpaperParallax: boolean;
  /** 立繪高度相對於預設大小的百分比。 */
  portraitScale: number;
  portraitOpacity: number;
}

export interface AppSettings extends EditableSettings {
  /** 只能經由選檔對話框更換，renderer 不能直接指定。 */
  wallpaper: AppearanceMedia | null;
  portrait: AppearanceMedia | null;
}

export const DEFAULT_APP_SETTINGS: AppSettings = {
  autoLockMinutes: AUTO_LOCK_MINUTES_DEFAULT,
  sidebarOpen: true,
  defaultView: 'timeline',
  pinFavorites: false,
  confirmFavoriteDelete: true,
  theme: 'dark',
  fontFamily: 'sans',
  fontSize: 'medium',
  wallpaperDim: WALLPAPER_DIM.default,
  wallpaperBlur: WALLPAPER_BLUR.default,
  wallpaperParallax: false,
  portraitScale: PORTRAIT_SCALE.default,
  portraitOpacity: PORTRAIT_OPACITY.default,
  wallpaper: null,
  portrait: null,
};
