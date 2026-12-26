import { IMAGE_PICK_MAX_FILES } from '@shared/constants';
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

  EMAIL_RECOVERY_UNAVAILABLE:
    '這台電腦無法使用 Gmail 驗證碼重設，請改用離線恢復金鑰',
  EMAIL_RECOVERY_NOT_CONFIGURED: '這台電腦沒有為這個日記庫啟用 Gmail 驗證碼重設',
  EMAIL_AUTH_FAILED: 'Gmail 不接受這組帳號與應用程式密碼，請確認後再試',
  EMAIL_SEND_FAILED: '無法連上 Gmail，請檢查網路或防火牆後再試',
  OTP_INCORRECT: '驗證碼不正確，連續輸錯 5 次就會作廢',
  OTP_EXPIRED: '驗證碼已失效，請重新寄送',
  OTP_LOCKED: '已輸錯 5 次，這組驗證碼作廢，請重新寄送',
  OTP_COOLDOWN: '剛寄出過驗證碼，請稍候再重新寄送',

  NOT_FOUND: '找不到指定的內容',
  REVISION_CONFLICT: '這篇在別處被更動過',
  DECRYPT_FAILED: '無法解密這份檔案',
  IMAGE_INVALID: '這張圖片格式不正確或超出尺寸限制',
  IMAGE_TOO_LARGE: '圖片檔案過大，請選擇較小的圖片',
  IMAGE_TOO_MANY: `一次最多插入 ${IMAGE_PICK_MAX_FILES} 張圖片，請分次選取`,
  IMAGE_UNSUPPORTED: '不支援這種圖片格式，請使用 PNG、JPG、WebP、GIF 或 BMP',
  IMAGE_UNREADABLE: '無法讀取這個檔案，可能已被移動或正由其他程式使用',

  MEDIA_UNSUPPORTED: '不支援這個檔案。背景可用 JPG、PNG、WebP、MP4 或 WebM，立繪可用 PNG 或 WebP',
  MEDIA_TOO_LARGE: '檔案過大。圖片上限 50 MB，影片上限 500 MB',
  MEDIA_UNREADABLE: '無法讀取這個檔案，可能已被移動或正由其他程式使用',

  IO_ERROR: '無法讀寫磁碟，請確認儲存裝置與權限',
  INTERNAL: '發生未預期的錯誤，請稍後再試',
};

export function getErrorMessage(code: ErrorCode): string {
  return ERROR_MESSAGES[code];
}
