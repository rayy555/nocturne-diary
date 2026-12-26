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

/** 可由 renderer 讀寫的設定。存於 userData/settings.json，不含日記資訊。 */
export interface AppSettings {
  autoLockMinutes: number;
  sidebarOpen: boolean;
  sidebarView: SidebarView;
}
