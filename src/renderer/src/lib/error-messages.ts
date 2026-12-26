import type { ErrorCode } from '@shared/result';

/**
 * 每個 ErrorCode 對應的繁體中文（台灣）文案。
 * 以 Record<ErrorCode, string> 宣告，缺少任一錯誤碼時無法通過型別檢查。
 */
export const ERROR_MESSAGES: Record<ErrorCode, string> = {
  INVALID_INPUT: '輸入格式不正確，請重新確認',
  LOCKED: '日記庫已上鎖，請重新解鎖',
  BUSY: '系統正在處理其他操作，請稍候再試',

  VAULT_NOT_FOUND: '找不到日記庫檔案，請確認資料夾路徑是否正確',
  VAULT_ALREADY_EXISTS: '這個資料夾已經有日記庫了',
  VAULT_PATH_FORBIDDEN: '無法在這個位置建立日記庫，請選擇其他資料夾',
  VAULT_META_CORRUPT: '日記庫設定檔已損毀，無法開啟',
  UNSUPPORTED_VERSION: '這個日記庫需要較新版本的 Nocturne 才能開啟',
  SETUP_EXPIRED: '建立流程已逾時，請重新開始',

  WRONG_PASSWORD: '密碼不正確',
  WEAK_PASSWORD: '密碼長度需為 8 到 1024 個字元',
  RECOVERY_KEY_MALFORMED: '恢復金鑰格式不正確，請檢查是否有抄錯字元',
  RECOVERY_KEY_MISMATCH: '這組恢復金鑰與目前的日記庫不符',

  NOT_FOUND: '找不到指定的內容',
  REVISION_CONFLICT: '這篇在別處被更動過',
  DECRYPT_FAILED: '無法解密這份檔案',
  IMAGE_INVALID: '這張圖片格式不正確或超出尺寸限制',
  IMAGE_TOO_LARGE: '圖片檔案過大，請選擇較小的圖片',

  IO_ERROR: '無法讀寫磁碟，請確認儲存裝置與權限',
  INTERNAL: '發生未預期的錯誤，請稍後再試',
};

export function getErrorMessage(code: ErrorCode): string {
  return ERROR_MESSAGES[code];
}
