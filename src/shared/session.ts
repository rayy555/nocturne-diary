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

export type SidebarView = 'timeline' | 'calendar';

export const THEMES = ['dark', 'light'] as const;
export type ThemeName = (typeof THEMES)[number];
export const FONT_FAMILIES = ['sans', 'serif'] as const;
export type FontFamilyName = (typeof FONT_FAMILIES)[number];
export const FONT_SIZES = ['small', 'medium', 'large'] as const;
export type FontSizeName = (typeof FONT_SIZES)[number];

/** 可由 renderer 讀寫的設定。存於 userData/settings.json，不含日記資訊。 */
export interface AppSettings {
  autoLockMinutes: number;
  sidebarOpen: boolean;
  sidebarView: SidebarView;
  theme: ThemeName;
  fontFamily: FontFamilyName;
  fontSize: FontSizeName;
}

export const DEFAULT_APP_SETTINGS: AppSettings = {
  autoLockMinutes: AUTO_LOCK_MINUTES_DEFAULT,
  sidebarOpen: true,
  sidebarView: 'timeline',
  theme: 'dark',
  fontFamily: 'sans',
  fontSize: 'medium',
};
