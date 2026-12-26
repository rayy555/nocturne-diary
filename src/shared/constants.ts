/** Vault 磁碟格式與產品常數。修改任何「格式」常數前，必須先更新 docs/CRYPTO_STORAGE.md。 */

/** 與 package.json 的 version 相同（由 contracts.test.ts 檢查）。 */
export const APP_VERSION = '2.1.0';

// ── Vault 目錄 ────────────────────────────────────────────────
export const VAULT_FORMAT = 'nocturne-vault';
export const VAULT_FORMAT_VERSION = 1;
export const VAULT_META_FILE = 'vault.meta.json';
export const VAULT_META_BACKUP_FILE = 'vault.meta.backup.json';
export const VAULT_ENTRIES_DIR = 'entries';
export const VAULT_ASSETS_DIR = 'assets';
export const ENCRYPTED_FILE_EXT = '.enc';

// ── .enc 封裝 ────────────────────────────────────────────────
export const ENVELOPE_MAGIC = 'NOCT';
export const ENVELOPE_VERSION = 1;
export const ENVELOPE_HEADER_BYTES = 36;
export const GCM_IV_BYTES = 12;
export const GCM_TAG_BYTES = 16;
export const KEY_BYTES = 32;

// ── KDF ──────────────────────────────────────────────────────
/** 新建 key slot 使用的參數（約 128 MiB；Electron 內實測約 1.2 秒）。 */
export const SCRYPT_DEFAULT = { N: 2 ** 17, r: 8, p: 1 } as const;
/** 讀取 vault.meta.json 時可接受的範圍；超出即拒絕，避免被竄改的參數耗盡記憶體。 */
export const SCRYPT_LIMITS = { minN: 2 ** 15, maxN: 2 ** 20, r: 8, maxP: 4 } as const;
export const SCRYPT_SALT_BYTES = 16;

// ── 密碼與離線恢復金鑰 ─────────────────────────────────────────
export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 1024;
/** 160 bit 隨機值 → 32 個 Crockford Base32 字元，再加 4 字元校驗碼，共 9 組 × 4。 */
export const RECOVERY_KEY_ENTROPY_BYTES = 20;
export const RECOVERY_KEY_GROUPS = 9;

// ── 上鎖 ─────────────────────────────────────────────────────
export const AUTO_LOCK_MINUTES_OPTIONS = [5, 10, 15, 30, 60, 120] as const;
export const AUTO_LOCK_MINUTES_DEFAULT = 30;
/** 上鎖前等待 renderer 送出未存草稿的上限；逾時仍會上鎖。 */
export const LOCK_FLUSH_TIMEOUT_MS = 3_000;

// ── Gmail 驗證碼重設密碼 ───────────────────────────────────────
export const OTP_LENGTH = 6;
export const OTP_TTL_MS = 10 * 60_000;
export const OTP_MAX_ATTEMPTS = 5;
export const OTP_RESEND_COOLDOWN_MS = 60_000;
export const GMAIL_APP_PASSWORD_LENGTH = 16;

// ── 搜尋 ─────────────────────────────────────────────────────
export const SEARCH_QUERY_MAX_LENGTH = 100;
/** 單次回傳的上限；總筆數另外回報。 */
export const SEARCH_MAX_HITS = 300;

// ── 編輯與圖片 ────────────────────────────────────────────────
export const AUTOSAVE_DEBOUNCE_MS = 800;
export const AUTOSAVE_MAX_WAIT_MS = 5_000;
export const TITLE_MAX_LENGTH = 200;
export const BODY_MAX_LENGTH = 2_000_000;
export const EXCERPT_LENGTH = 80;
export const IMAGE_MAX_EDGE_PX = 2048;
export const IMAGE_WEBP_QUALITY = 0.82;
export const IMAGE_MAX_SOURCE_BYTES = 50 * 1024 * 1024;
/** 選圖對話框單次可選的張數上限。 */
export const IMAGE_PICK_MAX_FILES = 50;
export const IMAGE_MAX_OUTPUT_BYTES = 20 * 1024 * 1024;

export const ASSET_SCHEME = 'nocturne-asset';
export const ASSET_HOST = 'image';

// ── 自訂背景與立繪 ─────────────────────────────────────────────
export const MEDIA_SCHEME = 'nocturne-media';
export const MEDIA_HOST = 'appearance';
export const MEDIA_IMAGE_MAX_BYTES = 50 * 1024 * 1024;
export const MEDIA_VIDEO_MAX_BYTES = 500 * 1024 * 1024;

// ── 重設密碼連結 ───────────────────────────────────────────────
/** 由作業系統轉交給 App 的連結，與上面兩個只在 App 內使用的協定無關。 */
export const APP_LINK_SCHEME = 'nocturne';
export const RESET_LINK_HOST = 'reset-password';
