# 加密與儲存設計

本文件定義磁碟格式，優先於程式碼。型別見 `src/shared/vault.ts`、`src/shared/entry.ts`，常數見 `src/shared/constants.ts`，固定測試向量見 `tests/fixtures/crypto-vectors.json`。

## 1. 威脅模型

**保護**：取得 Vault 資料夾的人（遺失的筆電、雲端硬碟、備份、自架伺服器）無法讀取或悄悄竄改日記與圖片內容。

**不保護**，且不應在 UI 中暗示有保護：

- 解鎖期間，本機上的惡意程式、鍵盤側錄或螢幕擷取。
- 作業系統的分頁檔、休眠檔、當機傾印。JavaScript 字串無法主動清零，請搭配 BitLocker 等全碟加密。
- 檔案數量、約略大小與修改時間。
- 把單一檔案換回它自己較舊的合法版本（rollback）。GCM 只能證明內容由持有金鑰者寫出，不能證明它是最新版。
- 舊密碼外洩且對方留有舊的 `vault.meta.json`。改密碼不會更換 DEK，對方仍能用舊檔解出同一把 DEK。更換 DEK 需重加密全部檔案，尚未提供。
- 已啟用 Gmail 重設時，能使用你 Windows 帳號的人（見 §3.6）。
- 自訂背景與立繪：以原檔存在 `userData/appearance/`，不加密（見 §7.1）。

## 2. Vault 目錄

```
<Vault>/
├─ vault.meta.json          唯一的明文檔：金鑰槽，不含日記資訊
├─ vault.meta.backup.json   內容相同的備份
├─ entries/<uuid>.enc       每篇日記一檔（刪除後為 tombstone）
└─ assets/<uuid>.enc        每張圖片一檔，寫入後不再變更
```

- UUID 為 `crypto.randomUUID()` 產生的 v4，小寫。檔名不含日期或標題。
- 掃描時只接受檔名完全符合 `<uuid v4>.enc` 的一般檔案。暫存檔（`.tmp`）、雲端硬碟產生的衝突副本、其他檔案一律略過，**不得刪除**。
- App 設定存於 `userData/settings.json`，寫入依序進行；檔案存在但暫時讀不到時會重試，仍失敗則不以預設值覆寫原檔。內容包括 Vault 路徑、`deviceId`、閒置分鐘數、側邊欄狀態、珍藏相關選項、主題、寫作字體、字體大小、背景與立繪的隨機檔名及調整值、視窗位置；不放 Vault，也不含日記資訊。v2.1 新增的外觀欄位缺少或不合法時，只有該欄位回到預設值，不會重設整份設定。

### 可以建立 Vault 的位置

| 所選資料夾 | 行為 |
| --- | --- |
| 含 `vault.meta.json` 或其備份 | 視為既有 Vault |
| 空的 | 直接在此建立 |
| 非空 | 改於其下的 `Nocturne/` 建立；若 `Nocturne/` 已存在且非空，套用本表第一列，否則拒絕（`VAULT_PATH_FORBIDDEN`） |
| 位於打包後的安裝資料夾內 | 不得建立新的（`VAULT_PATH_FORBIDDEN`）；既有的仍可開啟 |
| 位於 `app.getAppPath()` 內，或任一上層目錄的 `package.json` 其 `name` 為 `nocturne-diary` | 拒絕，`VAULT_PATH_FORBIDDEN` |

選取後到建立前，資料夾可能因雲端同步等原因出現其他 Vault，因此 `commit` 寫入前必須重新檢查主檔與備份；已存在且 `vaultId` 不同時回傳 `VAULT_ALREADY_EXISTS`，不寫入任何檔案。覆寫既有的 meta 等於銷毀該 Vault。

判斷前先以 `fs.realpath` 解析，避免經由 symlink 或 junction 繞過。一般 Git repo 不拒絕，因為使用者可能刻意用 Git 同步 Vault。

## 3. 金鑰階層

```
主密碼 ──NFKC→UTF-8──► scrypt(salt₁) ─► KEK₁ ─┐
                                              ├─ AES-256-GCM 包裹 ─► DEK（隨機 256 bit）
恢復金鑰 ──20 bytes──► scrypt(salt₂) ─► KEK₂ ─┘                        │
                                                                       ▼
                                                entries/*.enc、assets/*.enc（每次寫入新 IV）
```

- **DEK**：建立 Vault 時以 `randomBytes(32)` 產生，生命週期內不變。
- **KEK**：只在包裹或解開 DEK 的當下存在，使用後立即 `fill(0)`。
- 上鎖會就地清零 DEK，因此跨越 `await` 使用 DEK 的流程必須納入進行中操作的計數，或持有自己的副本並於 `finally` 清零。包裹前拒絕全零的 DEK。
- 兩個金鑰槽各自使用獨立的 salt 與 IV。

### 3.1 scrypt

| 參數 | 值 |
| --- | --- |
| N / r / p | `2^17` / 8 / 1，輸出 32 bytes，salt 16 bytes |
| `maxmem` | 必須明確設為 `256 * N * r`；Node 預設值會以 `ERR_CRYPTO_INVALID_SCRYPT_PARAMS` 失敗（已在 Electron 45 驗證） |
| 耗時 | 本機 Electron 45 實測約 1.2 秒；使用非同步 `crypto.scrypt`，不得用 `scryptSync` 阻塞主行程 |
| 讀取時的範圍 | N 為 2 的次方且介於 `2^15`–`2^20`，r = 8，1 ≤ p ≤ 4；超出回傳 `VAULT_META_CORRUPT`，且必須在執行 KDF **之前**檢查 |

單元與整合測試可注入 `N = 2^15` 以加快速度，產品程式碼一律使用 `SCRYPT_DEFAULT`。

### 3.2 主密碼

- 先做 Unicode NFKC 正規化再轉 UTF-8，避免不同輸入法產生的全形、組合字造成無法解鎖。不 trim、不轉大小寫。
- 正規化後長度 8–1024 個 code point。不強制混合字元種類，UI 建議使用一句話。

### 3.3 離線恢復金鑰

- 主體為 `randomBytes(20)`（160 bit），以 Crockford Base32（`0123456789ABCDEFGHJKMNPQRSTVWXYZ`，MSB 優先）編為 32 字元。
- 校驗碼為 `SHA-256(主體)` 的前 20 bit，編為 4 字元。它只出現在使用者抄下的字串中，**不寫入磁碟**。
- 顯示為 9 組 × 4 字元，以 `-` 分隔。
- 解析時：移除空白與連字號、轉大寫，`O→0`、`I→1`、`L→1`；長度、字元或校驗碼不符回傳 `RECOVERY_KEY_MALFORMED`（抄錯），格式正確但解不開回傳 `RECOVERY_KEY_MISMATCH`（不是這個 Vault 的）。
- scrypt 的輸入是 20 bytes 主體，不是格式化後的字串。

### 3.4 `vault.meta.json`

```jsonc
{
  "format": "nocturne-vault",
  "version": 1,
  "vaultId": "0d9f4c1a-2b3c-4d5e-8f60-718293a4b5c6",
  "createdAt": "2026-12-26T14:00:00.000Z",
  "cipher": "aes-256-gcm",
  "keySlots": {
    "password": {
      "type": "password",
      "kdf": { "name": "scrypt", "N": 131072, "r": 8, "p": 1, "salt": "<base64 16B>" },
      "wrappedDek": { "iv": "<base64 12B>", "ciphertext": "<base64 32B>", "tag": "<base64 16B>" },
      "updatedAt": "2026-12-26T14:00:00.000Z"
    },
    "recovery": { "type": "recovery", "...": "結構相同" }
  }
}
```

包裹 DEK 時的 AAD 為下列 UTF-8 字串，把金鑰槽綁定到 Vault、用途與 KDF 參數：

```
nocturne-vault:1:<vaultId>:<password|recovery>:scrypt:<N>:<r>:<p>:<salt base64>
```

GCM 認證失敗即代表密碼或恢復金鑰錯誤，不另存密碼雜湊或驗證值。讀取時以 zod 驗證結構與解碼後長度；`version` 大於 1 回傳 `UNSUPPORTED_VERSION`。

**寫入順序**（遺失 meta 等於遺失全部日記，因此不可省略）：

1. 原子寫入 `vault.meta.json`。
2. 讀回並用新的 KEK 實際解開 DEK，確認與記憶體中的 DEK 相同。
3. 成功後才原子寫入 `vault.meta.backup.json`。備份也必須更新，否則舊密碼仍可透過備份檔解鎖。

讀取時若主檔不存在、JSON 損毀或結構不符，改用備份；成功解鎖後以備份修復主檔。`UNSUPPORTED_VERSION` 不得退回備份。

### 3.5 流程

| 流程 | 步驟 |
| --- | --- |
| 建立 | `prepare`：在記憶體產生 vaultId、DEK、恢復金鑰與兩個槽，回傳恢復金鑰 → 使用者抄寫並輸入指定的一組 → `commit`：建立目錄與 meta，進入解鎖狀態。`commit` 前磁碟上沒有任何東西 |
| 解鎖 | 讀 meta → 檢查 KDF 參數 → scrypt → 解開 DEK → 掃描 `entries/` 建立索引 |
| 改密碼 | 以目前密碼解開 DEK（即使已解鎖仍須驗證）→ 新 salt、新 IV 重新包裹 `password` 槽 → 依寫入順序存檔。日記檔不變 |
| 忘記密碼（恢復金鑰） | 以恢復金鑰解開 DEK → 重新包裹 `password` 槽 → 進入解鎖狀態。`recovery` 槽不變，原恢復金鑰持續有效 |
| 忘記密碼（Gmail） | 見 §3.6 |

`prepare` 的暫存狀態在 10 分鐘後、視窗關閉、或再次 `prepare` 時清零並失效，之後的 `commit` 回傳 `SETUP_EXPIRED`。確認組別輸入錯誤不使其失效，可重試。

`prepare` 與 `commit` 互斥，重疊時回傳 `BUSY`。`commit` 開始時即取得暫存狀態的所有權，期間的逾時或清理不得影響它；寫入失敗且尚未逾時才放回，供同一個 setup 重試。

### 3.6 Gmail 驗證碼重設（選用）

DEK 與日記內容不會寄出，信中只有 6 位數驗證碼，以及帶有同一組驗證碼的 `nocturne://` 連結。Vault 資料夾與 `vault.meta.json` 完全不變，所以不影響 v1 相容性，也不隨 Vault 同步到其他電腦。

```
隨機 secret（256 bit）─ AES-256-GCM，AAD = nocturne-email-recovery:1:<vaultId> ─► 包裹 DEK ─► wrappedDek
{ vaultId, secret, Gmail 帳號, 應用程式密碼 } ─ safeStorage（Windows 為 DPAPI）────────────► sealed
```

設定檔為 `userData/email-recovery/<vaultId>.json`，原子寫入：

```json
{
  "format": "nocturne-email-recovery",
  "version": 1,
  "vaultId": "<uuid>",
  "wrappedDek": { "iv": "…", "ciphertext": "…", "tag": "…" },
  "sealed": "<base64>",
  "updatedAt": "<ISO 8601>"
}
```

| 狀態 | 意義 | 介面 |
| --- | --- | --- |
| `disabled` | 沒有設定檔 | 只提供離線恢復金鑰 |
| `enabled` | 設定檔可解開 | 可寄送驗證碼 |
| `unusable` | 有設定檔但解不開或已損毀（換電腦、重灌、換 Windows 帳號） | 說明原因，引導使用離線恢復金鑰；可在設定重新設定或停用 |

**啟用與修改**：驗證目前主密碼 → 在記憶體封存 → 實際登入 `smtp.gmail.com:465` → 仍是同一次解鎖、且尚未開始上鎖，才寫檔。等待期間上鎖過（即使又重新解鎖），遲到的結果一律捨棄。任一步失敗都不改動原有設定。停用同樣要驗證主密碼，並刪除設定檔。

**重設**：主行程以 `crypto.randomInt(0, 1000000)` 產生驗證碼（補零至 6 位）並寄出 → 使用者輸入驗證碼與新密碼 → 驗證碼正確才解開 DEK → 以新 salt、新 IV 重新包裹 `password` 槽 → 解鎖。`recovery` 槽不變。secret 與 DEK 副本使用後清零。

驗證碼規則：

- 只存在主行程記憶體，不寫入磁碟或 log，不主動傳給 renderer。關閉 App 即失效。
- 10 分鐘有效、只能用一次、連續錯 5 次作廢、60 秒內不能重寄（作廢後冷卻仍在）。時間以單調時鐘計算，改系統時間無效。
- 綁定 `vaultId`；寄送途中若已解鎖或換了日記庫，寄出的驗證碼不生效。
- 先檢查新密碼長度再核對驗證碼，不會因密碼太短而用掉。

**信中的連結**（v2.1）：`nocturne://reset-password?code=<6 位數>`。任何網頁或程式都能開啟這種連結，因此一律當成不可信的輸入：

- 只接受逐字符合的格式，多一個參數就忽略；連結不能帶入密碼或觸發重設。
- 主行程暫存在記憶體，只在鎖定且有等待中的驗證碼時交給 renderer 填入欄位，取走一次就清除。這等同使用者自己輸入，仍要設定新密碼並按下按鈕才會核對，錯誤也計入 5 次上限。
- 不透露連結中的驗證碼是否正確。已解鎖時不處理。
- 驗證碼在 App 關閉後就不存在，因此由連結冷啟動時一定顯示已失效。
- Windows 以命令列參數傳遞連結，同一個 Windows 帳號的其他程式在開啟的瞬間看得到；這不比 §3.6 既有的取捨更弱，且驗證碼仍需在寄信的那個執行個體內使用。
- 信件為 `multipart/alternative`，純文字與 HTML 內容相同，不含圖片、追蹤連結、收件地址或電腦名稱。

連線固定為 `smtp.gmail.com:465`，直接 TLS 1.2 以上並驗證憑證，寄件人與收件人都是使用者自己。寄信模組以介面注入；測試使用本機假 SMTP，不寄真實信件，產品程式碼也沒有測試後門。

**這項功能的安全取捨**：

- 驗證碼是 App 內的關卡，不是密碼學上的保護。DPAPI 對同一個 Windows 帳號執行的程式都會解密，因此能使用該帳號的人或惡意程式，理論上不必收信就能取得 DEK 與應用程式密碼。啟用前介面會說明。
- Vault 資料夾外流時不受影響：沒有這台電腦的 Windows 帳號就解不開設定檔。
- 停用只刪除設定檔，不會更換 DEK；先前複製走的設定檔在同一個 Windows 帳號下仍然有效。應用程式密碼請到 Google 帳戶撤銷。
- `safeStorage` 的金鑰存在 `userData/Local State`。刪除該檔或整個 `userData` 會讓狀態變成 `unusable` 或 `disabled`。

## 4. `.enc` 封裝格式（version 1）

| 位移 | 長度 | 欄位 |
| --- | --- | --- |
| 0 | 4 | magic，ASCII `NOCT` |
| 4 | 1 | 格式版本 `0x01` |
| 5 | 1 | kind：`0x01` 日記、`0x02` 圖片 |
| 6 | 2 | flags，固定 `0x0000`；非零回傳 `UNSUPPORTED_VERSION` |
| 8 | 16 | UUID 的原始 bytes，必須與檔名相同 |
| 24 | 12 | IV，每次寫入以 `randomBytes(12)` 重新產生 |
| 36 | n | 密文 |
| 36 + n | 16 | GCM tag |

- **AAD 為完整的 36 bytes 表頭**，因此改檔名、對調兩篇檔案、把圖片當日記，都會認證失敗。
- `authTagLength` 必須明確設為 16，檔案短於 52 bytes 直接拒絕。
- `decipher.final()` 成功前，不得使用或回傳任何明文。
- 同一把 DEK 下的隨機 96-bit IV 上限為 2³² 次寫入；每秒存一次可用逾百年，不需額外處理。

### 4.1 日記 payload

明文為 UTF-8 JSON，欄位見 `EntryPayload`。規則：

- `localDate` 在建立時由當地日期決定，之後不隨時區改變。從日曆補寫時採指定日期。
- 使用者可在篇首修改日期與時間（v2.1），同時改寫 `localDate` 與 `createdAt`，`tzOffsetMinutes` 不變。這是一般的寫入，`revision` 加 1；舊版可以照常讀取。`createdAt` 因此是「這篇的時間」，不保證是檔案建立時間。
- `revision` 從 1 開始，每次寫入（含刪除）加 1。
- **`starred`（v2.1）**：選用的布林值，只在珍藏時寫入 `true`；沒有這個欄位或值不是布林時視為未珍藏，不影響讀取。`schema` 不變：v1 與 v2.0 會把它當未知欄位原樣帶回。珍藏切換也是一次寫入，`revision` 加 1。哪些日記是珍藏只存在各篇的密文與記憶體索引，不寫入 `settings.json` 或任何清單檔。
- **保留未知欄位**：v2 可能加入心情、標籤等頂層欄位。v1 讀到不認識的欄位時，改寫該篇必須原樣帶回。
- `schema` 大於 1 時計入 `unreadableCount`，不得改寫。

### 4.2 圖片 payload

```
[u32 big-endian：JSON 長度][AssetMeta JSON（UTF-8）][WebP bytes]
```

JSON 長度上限 4 KiB，超出視為格式錯誤。

## 5. 寫入、刪除與失敗處理

### 5.1 原子寫入

於同一目錄寫入 `<目標>.<隨機>.tmp` → `fsync` → `rename` 覆蓋。Windows 上防毒或同步軟體可能短暫鎖檔，`rename` 遇 `EPERM`、`EACCES`、`EBUSY` 時以 50、100、200、400、800 ms 重試；仍失敗則刪除自己建立的暫存檔並回報 `IO_ERROR`。

同一個檔案的寫入必須依序執行，不同檔案可並行。對同一篇日記，須把「檢查 `revision` → 讀取 → 加密 → 寫入 → 更新索引」整段序列化，`save` 與 `delete` 共用；只序列化寫檔會讓儲存中被刪除的日記復活。

### 5.2 磁碟暫時無法寫入

外接硬碟拔除時，不能同時要求「準時上鎖」與「不遺失文字」而把明文留在記憶體。做法：

- 內容在寫檔前就已加密。寫入失敗時，`VaultFiles` 把**密文**留在記憶體佇列（每個檔案只留最新版），索引照常更新，並回傳 `durability: 'pending'`。
- 儲存前需要讀回舊檔以保留未知欄位（§4.1）。索引因此另存每篇的未知頂層欄位與珍藏狀態（不含 `title`、`body`）；讀檔得到 `NOT_FOUND` 或 `IO_ERROR` 時，以索引組出內容並照常進入佇列。解密失敗，或磁碟上已是 tombstone 時不適用，必須回報錯誤且不得覆寫。
- 每 10 秒重試一次。讀取時佇列優先於磁碟。
- 密文不需要 DEK 就能重試，因此上鎖後佇列仍保留；重新解鎖時，`entries:list` 會帶回仍在等待的日記，畫面不會誤顯示「已儲存」。
- 關閉 App 時若佇列仍非空，顯示系統對話框，由使用者選擇「繼續等待」或「放棄未寫入的內容並離開」。選擇繼續等待後，編輯與儲存必須照常可用。
- 佇列非空時不得切換或建立其他 Vault：先嘗試寫入，仍失敗則回傳 `BUSY`。

### 5.3 刪除

- 刪除日記是以 tombstone 覆寫同一檔案：`deletedAt` 設為現在，`title` 與 `body` 清為空字串，`starred` 與未知欄位一併移除。未來同步需要它，否則其他裝置會把已刪除的日記帶回來。
- tombstone 寫入成功後，刪除**只被這一篇引用**的圖片檔。`unreadableCount` 大於 0 時不立即刪圖，因為無法得知讀不到的日記是否引用它。圖片刪除失敗不影響刪除日記的結果，留待孤兒清理。
- 覆寫不保證 SSD 或雲端歷史版本中的舊密文消失，但它們仍是密文。

### 5.4 孤兒圖片

編輯時移除圖片不立即刪檔，否則 `Ctrl+Z` 會得到破圖。每次解鎖建立索引後才清理，且必須**同時**符合：沒有任何日記引用、檔案修改時間超過 7 天、`unreadableCount` 為 0。任何一篇無法解密時完全跳過清理，因為無從得知它引用了哪些圖片。清理與修復 meta 主檔都是盡力而為，失敗不得阻擋解鎖。

## 6. 記憶體與上鎖

### 6.1 上鎖順序

1. 進入 `locking`，發出 `session:flush-requested`。此時仍接受 `entries:*` 與 `assets:*`，讓草稿存得進來；其他會改變狀態的請求回傳 `BUSY`。
2. 等待 renderer 儲存草稿並回報，上限 3 秒；逾時照樣上鎖。
3. 拒絕所有新的內容請求（`LOCKED`），等待進行中的讀寫與改密碼完成。
4. 對 DEK `fill(0)`，捨棄索引（含搜尋用的全文）與所有解密內容的參照。
5. `webContents.reload()`，renderer 從鎖定畫面重新開始。

**第 5 步不可省略。** 實測顯示：主行程停止提供圖片後，同一個 renderer 仍會從記憶體快取顯示已解密的圖片；reload 後才會重新請求並被拒絕。reload 也一併清掉編輯器、復原歷史與 React 狀態中的明文。

### 6.2 搜尋索引

解鎖掃描時，主行程為每篇建立去除 Markdown 記號的篇名與內文，連同正規化版本（小寫、全形轉半形，長度不變）一起放在索引物件內。存檔、新增、刪除時同步更新。查詢逐篇比對子字串，不需要中文斷詞；2,000 篇、每篇約 900 字的實測，單次查詢約 11 毫秒，掃描約 0.6 秒。

索引也記住每篇第一張圖片的 UUID，供卡片縮圖使用；縮圖由 `nocturne-asset` 協定即時解密，不另外產生或快取檔案。

索引只存在主行程記憶體，**任何時候都不寫入磁碟**。renderer 只收到目前查詢的摘錄。上鎖時與 `EntryRepository` 一併捨棄。

### 6.3 觸發條件

- `Ctrl+L`（macOS 為 `Cmd+L`）：在主行程的 `before-input-event` 處理，即使 renderer 停止回應仍有效。
- 介面上的上鎖按鈕。
- 閒置：以主行程 `webContents` 的 `input-event` 計算，**不是**系統閒置時間；使用者在別的程式工作 30 分鐘，日記也應上鎖。
- 系統從睡眠恢復（`powerMonitor` 的 `resume`）：立即依時鐘時間檢查，不等計時器。

閒置以 `Date.now()` 的差值判斷，每 15 秒檢查一次，不依賴單一長計時器。偵測到時鐘倒退時，把最後活動時間重設為現在。收到輸入時須先檢查是否已逾時，再更新活動時間；否則喚醒電腦的第一個滑鼠事件會取消應有的上鎖。

### 6.4 安全不變量

實作與驗收都以此為準，任何一條不成立即為阻擋性缺陷：

| # | 不變量 |
| --- | --- |
| S1 | 日記內容、標題、圖片的明文不寫入磁碟任何位置，包括 `userData`、暫存目錄、log 與快取 |
| S2 | DEK、KEK、密碼不以明文寫入磁碟、不寫入 log、不傳給 renderer。恢復金鑰只在建立時傳給 renderer 一次 |
| S3 | 沒有任何「記住我」或自動解鎖；重開 App 必須輸入主密碼。`safeStorage` 只用於使用者主動啟用的 Gmail 重設，且必須先通過驗證碼（§3.6） |
| S4 | 鎖定狀態下，所有內容 IPC 回傳 `LOCKED`，`nocturne-asset://` 與 `nocturne-media://` 回傳 403 |
| S5 | 每次加密使用新的隨機 IV；只有測試可以注入 |
| S6 | GCM 驗證失敗時不回傳部分明文，也不刪除或改寫該檔案 |
| S7 | renderer 沒有網路能力，日記中的遠端圖片不載入 |
| S8 | 錯誤訊息與 log 不含密碼、金鑰、標題、內文；可包含 UUID 與錯誤代碼 |
| S9 | BrowserWindow 使用非 `persist:` 的記憶體 partition，不啟用 `crashReporter` |
| S10 | Gmail 帳號、應用程式密碼與驗證碼不以明文寫入磁碟或 log；產生的驗證碼與已儲存的憑證不傳給 renderer（地址只提供遮罩後的版本）；唯一例外是使用者點擊的連結所帶的代碼，視同使用者輸入（§3.6） |
| S11 | renderer 不能指定背景、立繪或任何檔案的路徑；`nocturne-media://` 只提供設定中使用中的隨機檔名 |

複製恢復金鑰是使用者主動行為，由主行程的 `vault:copy-recovery-key` 處理；60 秒後或 App 結束時，若剪貼簿內容未變則清除。Windows 剪貼簿歷程記錄與雲端剪貼簿無法由此清除，UI 須提醒。

### 6.5 關閉與狀態轉換

- 開啟、建立、解鎖、改密碼、重設密碼互斥，重疊時回傳 `BUSY`。上鎖不會被拒絕，而是等待改密碼完成。
- 視窗關閉與 `app.quit()` 都須先 flush 草稿、檢查待寫佇列、清除剪貼簿，再清零 DEK。`before-quit` 早於視窗的 `close`，不得在該事件清理。
- 正式版不提供「重新載入」選單，因為它會略過 flush。

## 7. 圖片處理

**選定方案：在 renderer 以 Chromium 內建的 `createImageBitmap` + `OffscreenCanvas` 重新編碼。**

| 方案 | 結論 |
| --- | --- |
| Electron `nativeImage` | 不可行：只有 `toPNG`、`toJPEG`，沒有 WebP 輸出 |
| `sharp` | 可行，但增加原生二進位依賴，且在有權限的主行程解碼外來圖片 |
| **OffscreenCanvas** | 採用：零依賴、跨平台一致、在 sandbox 內解碼。實測 4000×1000 且帶 EXIF 方向的 JPEG，輸出為 512×2048 WebP，方向正確且 EXIF 消失 |

來源有三種：貼上、拖放、選圖對話框。前兩者由瀏覽器直接交給 renderer；對話框由主行程的 `ImagePicker` 處理：

- 路徑只留在主行程。renderer 依選取順序拿到檔名與隨機的一次性 `pickId`，再逐張換取位元組，因此無法指定或猜測路徑，也讀不到使用者沒有選取的檔案。
- 開啟檔案後在同一個 handle 上檢查：是一般檔案、≤ 50 MB、檔頭是 PNG、JPEG、WebP、GIF 或 BMP。副檔名與對話框的篩選器可以被繞過，不作為依據。
- 對話框開著或讀檔途中若上鎖，結果作廢，重新解鎖後也不能使用；上鎖時清除所有未用的 `pickId`。
- 對話框加上 `dontAddToRecent`，不把圖片留在 Windows「最近使用的檔案」。

流程：

1. renderer 檢查來源 ≤ 50 MB，`createImageBitmap(blob)` 解碼（預設會套用 EXIF 方向）。
2. 長邊大於 2048 時等比縮小，不放大；`imageSmoothingQuality = 'high'`，品質 0.82，透明度保留。
3. 重新編碼只包含像素，EXIF、GPS、XMP 不會被帶入。
4. 透過 IPC 傳出 WebP bytes。
5. 主行程**不信任** renderer，重新檢查：RIFF/WEBP 結構完整且結尾沒有多餘資料、含有影像資料、不是動畫、沒有 `EXIF` 或 `XMP ` chunk、由位元流讀出的尺寸與宣告相同且長邊 ≤ 2048、大小 ≤ 20 MB。不符回傳 `IMAGE_INVALID` 或 `IMAGE_TOO_LARGE`。
6. 加密寫入 `assets/<uuid>.enc`，回傳 `nocturne-asset://image/<uuid>`。

限制：動態 GIF 只保留第一格；Chromium 無法解碼的格式（如 HEIC）顯示「不支援這種圖片格式」並列出可用格式。原始檔不會被複製或保留。

顯示時由 `nocturne-asset` 協定在主行程解密後直接回應，標頭為 `Content-Type: image/webp`、`Cache-Control: no-store`、`X-Content-Type-Options: nosniff`。只接受 host 為 `image`、路徑為單一合法 UUID 的網址。不使用 `blob:` 或 Base64 內嵌。

### 7.1 自訂背景與立繪（不加密）

這些是裝飾用的檔案，不屬於日記，也不進 Vault。介面會說明它們不加密。

1. 主行程開啟對話框，在同一個檔案 handle 上檢查：一般檔案、檔頭是 PNG、JPEG、WebP、MP4 或 WebM（立繪只收 PNG、WebP）、大小在上限內（圖片 50 MB、影片 500 MB）。副檔名不作為依據。
2. 串流複製到 `userData/appearance/<隨機 UUID>.<依檔頭決定的副檔名>`：先寫 `.tmp`，大小相符才改名。原始檔名與路徑不保存。
3. 先更新 `settings.json`，再刪除舊檔。啟動時清掉沒有被引用的自有檔案，只處理符合命名規則的檔名，其他檔案不動。
4. renderer 以 `nocturne-media://appearance/<檔名>` 顯示。網址須逐字符合，且檔名必須是設定中正在使用的那一個，因此沒有路徑穿越的空間。支援單一區段的 `Range`，標頭與 `nocturne-asset` 相同；檔案遺失或變成空檔時回傳 404。CSP 只對這個協定開放 `img-src` 與 `media-src`，不允許任何外部網址。
5. 鎖定時協定回傳 403，也不能更換或移除；renderer 上鎖後重新載入，畫面不留背景與立繪。

解除安裝不會刪除這個資料夾，與設定檔一致；在設定中移除即刪除。

## 8. 未來同步（草案，尚未實作）

目前的格式已足夠支援，不需遷移：

- 單篇單檔，不同篇的變更不會衝突；圖片寫入後不變，永遠不衝突。
- `revision`、`updatedAt`、`deviceId`、`deletedAt` 都在密文內。這避免洩漏時間資訊，代價是合併必須在解鎖後進行；單純搬運檔案則不需要解鎖。
- 預定規則：`revision` 較大者勝；相同但內容不同時 `updatedAt` 較新者勝，另一版保留為新的一篇，不靜默丟棄。
- `flags` 與 `version` 保留給壓縮或更換演算法。

目前不支援兩台電腦同時開啟同一個 Vault。
