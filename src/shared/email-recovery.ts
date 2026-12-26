/**
 * - `disabled`：這台電腦沒有為目前的日記庫啟用
 * - `enabled`：可用
 * - `unusable`：有設定檔，但本機 DPAPI 無法解開（例如從別台電腦複製、Windows 使用者設定檔重建）
 */
export type EmailRecoveryState = 'disabled' | 'enabled' | 'unusable';

export interface EmailRecoveryStatus {
  state: EmailRecoveryState;
  /** 作業系統是否提供可用的本機加密；為 false 時不能啟用。 */
  protectionAvailable: boolean;
  /** 只提供遮罩後的地址，例如 `r***@gmail.com`。 */
  maskedEmail: string | null;
  /** 目前仍有效的驗證碼剩餘秒數；沒有則為 null。 */
  codeExpiresInSeconds: number | null;
  /** 還要多久才能再次寄送；0 表示可以寄。 */
  resendInSeconds: number;
}

/**
 * 使用者點了信中的重設連結後，畫面該怎麼反應。
 * - `ready`：鎖定中且有等待輸入的驗證碼，可帶入畫面；代碼是否正確仍由送出時核對
 * - `expired`：鎖定中，但沒有等待輸入的驗證碼（過期、已用過、App 重開過）
 * - `unlocked`：已解鎖，不處理
 */
export type ResetLink =
  | { status: 'ready'; code: string }
  | { status: 'expired' }
  | { status: 'unlocked' };

export interface GmailCredentialsInput {
  email: string;
  /** Google 帳戶產生的 16 碼「應用程式密碼」，不是 Google 登入密碼。 */
  appPassword: string;
}

export interface EnableEmailRecoveryInput extends GmailCredentialsInput {
  currentPassword: string;
}

export interface EmailResetPasswordInput {
  code: string;
  newPassword: string;
}
