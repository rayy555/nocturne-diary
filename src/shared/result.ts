/**
 * IPC 一律回傳 Result，不以 throw 跨越行程邊界：
 * Electron 只會保留 Error.message，自訂的 code 會遺失。
 */
export type Result<T> = { ok: true; value: T } | { ok: false; error: AppError };

export interface AppError {
  code: ErrorCode;
  /** 供除錯用的英文說明。不得包含密碼、金鑰、日記內容或標題；UI 依 code 顯示繁中文案。 */
  message: string;
}

export const ERROR_CODES = [
  'INVALID_INPUT',
  'LOCKED',
  'BUSY',
  // Vault
  'VAULT_NOT_FOUND',
  'VAULT_ALREADY_EXISTS',
  'VAULT_PATH_FORBIDDEN',
  'VAULT_META_CORRUPT',
  'UNSUPPORTED_VERSION',
  'SETUP_EXPIRED',
  // 金鑰
  'WRONG_PASSWORD',
  'WEAK_PASSWORD',
  'RECOVERY_KEY_MALFORMED',
  'RECOVERY_KEY_MISMATCH',
  // Gmail 驗證碼重設
  'EMAIL_RECOVERY_UNAVAILABLE',
  'EMAIL_RECOVERY_NOT_CONFIGURED',
  'EMAIL_AUTH_FAILED',
  'EMAIL_SEND_FAILED',
  'OTP_INCORRECT',
  'OTP_EXPIRED',
  'OTP_LOCKED',
  'OTP_COOLDOWN',
  // 內容
  'NOT_FOUND',
  'REVISION_CONFLICT',
  'DECRYPT_FAILED',
  'IMAGE_INVALID',
  'IMAGE_TOO_LARGE',
  'IMAGE_TOO_MANY',
  'IMAGE_UNSUPPORTED',
  'IMAGE_UNREADABLE',
  // 自訂背景與立繪
  'MEDIA_UNSUPPORTED',
  'MEDIA_TOO_LARGE',
  'MEDIA_UNREADABLE',
  // 其他
  'IO_ERROR',
  'INTERNAL',
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

export const ok = <T>(value: T): Result<T> => ({ ok: true, value });

export const err = (code: ErrorCode, message: string): Result<never> => ({
  ok: false,
  error: { code, message },
});
