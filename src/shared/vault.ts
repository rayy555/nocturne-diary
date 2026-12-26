import type { IsoTimestamp } from './entry';

/** 標準 Base64（含 padding）。 */
export type Base64 = string;

export interface ScryptParams {
  name: 'scrypt';
  N: number;
  r: number;
  p: number;
  salt: Base64;
}

/** 以 KEK（AES-256-GCM）包裹的 DEK。 */
export interface WrappedKey {
  iv: Base64;
  ciphertext: Base64;
  tag: Base64;
}

export type KeySlotType = 'password' | 'recovery';

export interface KeySlot {
  type: KeySlotType;
  kdf: ScryptParams;
  wrappedDek: WrappedKey;
  updatedAt: IsoTimestamp;
}

/** `vault.meta.json`：Vault 內唯一的明文檔，不含任何日記資訊。 */
export interface VaultMeta {
  format: 'nocturne-vault';
  version: 1;
  vaultId: string;
  createdAt: IsoTimestamp;
  cipher: 'aes-256-gcm';
  keySlots: {
    password: KeySlot;
    recovery: KeySlot;
  };
}

/** 使用者透過系統對話框選取的資料夾。renderer 只拿到代號，不能自行指定任意路徑。 */
export interface VaultSelection {
  selectionId: string;
  /** 實際會使用的 Vault 路徑（僅供顯示）。 */
  vaultPath: string;
  /**
   * - `empty`：可在此建立
   * - `subfolder`：所選資料夾非空，將建立於其下的 `Nocturne` 子資料夾
   * - `existing`：已是 Nocturne Vault，可直接開啟
   */
  kind: 'empty' | 'subfolder' | 'existing';
}

export interface PrepareVaultInput {
  selectionId: string;
  password: string;
}

/** 此時尚未寫入磁碟；使用者確認已保存恢復金鑰後才 commit。 */
export interface PreparedVault {
  setupId: string;
  /** 例如 `7K2M-…`，9 組 × 4 字元。只在此回傳一次。 */
  recoveryKey: string;
  /** 要求使用者重新輸入的組別（從 1 起算）。 */
  confirmGroup: number;
}

export interface CommitVaultInput {
  setupId: string;
  confirmGroupValue: string;
}
