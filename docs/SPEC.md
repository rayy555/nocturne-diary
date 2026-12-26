# Nocturne 產品規格（MVP）

## 1. 定位與範圍

睡前打開、寫幾行、關掉。介面不催促、不統計、不推播。

| MVP 納入 | v2 以後（不實作，也不放「即將推出」的入口） |
| --- | --- |
| 建立與開啟 Vault、離線恢復金鑰 | 同步引擎（Git、私有雲、自架） |
| 解鎖、閒置與手動上鎖、改密碼、以恢復金鑰重設 | 心情、標籤、地點、天氣、地圖 |
| 即時渲染 Markdown、加密內嵌圖片、自動儲存 | 全文搜尋、歷史上的今天 |
| 一天多篇的新增、編輯、刪除 | 匯出 PDF / Markdown |
| 時間軸、日曆、可收合側邊欄、專注模式 | 淺色主題、更換 DEK 或恢復金鑰、安裝程式與自動更新 |

平台以 Windows 11 為主。程式碼不得寫死路徑分隔符號或 Windows 專屬 API，快捷鍵以 `CmdOrCtrl` 語意處理。

## 2. 技術選型

| 項目 | 選擇 | 理由 |
| --- | --- | --- |
| 殼層 | Electron 45、electron-vite 6、Vite 8 | 一份設定涵蓋 main、preload、renderer |
| UI | React 19、TypeScript 7、純 CSS 變數 | 畫面少，不需要元件庫或 CSS 框架 |
| 狀態 | Zustand | 只用於 renderer 的 session 與目前選取項目 |
| 編輯器 | **CodeMirror 6** + `@codemirror/lang-markdown` | 見下 |
| 加密 | `node:crypto` | 零原生依賴；scrypt 與 AES-GCM 已在 Electron 45 內實測 |
| 驗證 | zod | IPC 輸入與磁碟 JSON 的執行期檢查 |
| 圖片 | renderer 的 OffscreenCanvas | 見 CRYPTO_STORAGE §7 |
| 測試 | Vitest（node / jsdom）、Playwright `_electron` | E2E 驅動真正的 Electron，不需下載瀏覽器 |

**為何選 CodeMirror 6，而非 Milkdown 或 Tiptap**：後兩者以 ProseMirror 文件樹為內容來源，存檔時要序列化回 Markdown，會改寫使用者的空行與記號。CodeMirror 的文件就是 Markdown 原文，存進去與讀出來逐字相同，十年後仍是純文字；中文輸入法組字也較穩定。代價是「隱藏記號、套用樣式」要自己寫 decoration，規則見 §6。

## 3. 視覺設計

深色、低對比邊界、單一暖色。層次靠留白與字級，不靠框線與陰影。參考 Bear、Day One、Typora 的安靜感。

Token 定義於 `src/renderer/src/styles/tokens.css`，**元件只能使用變數**。

### 3.1 色彩

| Token | 值 | 用途 | 對 `--color-bg` 對比 |
| --- | --- | --- | --- |
| `--color-bg` | `#16171a` | 寫作區 | |
| `--color-bg-sidebar` | `#121316` | 側邊欄 | |
| `--color-bg-raised` | `#1e2024` | 對話框、輸入框 | |
| `--color-bg-hover` / `-active` | `#24262b` / `#2c2f35` | 清單列狀態 | |
| `--color-border` | `#2a2d33` | 裝飾性分隔線 | |
| `--color-border-strong` | `#696e79` | 輸入框與核取方塊外框 | 3.5 |
| `--color-text` | `#d3cfc6` | 內文 | 11.5 |
| `--color-text-heading` | `#e4e0d7` | 標題 | 13.6 |
| `--color-text-secondary` | `#a09d96` | 次要資訊 | 6.6 |
| `--color-text-muted` | `#8a8882` | 時間、提示文字 | 5.1 |
| `--color-accent` | `#d0a874` | 焦點、今天、主要按鈕 | 8.1 |
| `--color-danger` | `#d98b80` | 刪除、錯誤 | 6.8 |
| `--color-success` | `#93b08a` | 成功提示 | 7.5 |

不使用純白與純黑。`--color-text-muted` 在 `--color-bg-active` 上只有 3.8，選取中的列改用 `--color-text-secondary`。顏色不得是唯一的訊息來源。

### 3.2 字型與排版

- 使用系統字型：西文 Segoe UI，中文 Microsoft JhengHei UI；macOS 與 Linux 有對應後備。不打包字型、不載入網路字型。
- 內文 17px、行高 1.9、欄寬上限 680px（約 40 個中文字），置中。
- 標題 H1 26px、H2 22px、H3 19px，行高 1.4，粗細 600；H4–H6 與內文同大。篇名 30px。
- 介面文字 13–15px。中文不使用斜體字形，`*強調*` 以 `--color-text-heading` 加虛線底線表示，西文同樣處理以保持一致。

### 3.3 間距與動態

- 間距用 4、8、12、16、24、32、48、72px。寫作區上方 72px，左右至少 48px，底部留 40vh 讓最後一行不貼底。
- 側邊欄 272px。視窗最小 720×520；寬度小於 900px 時側邊欄改為覆蓋在寫作區上方。
- 動畫只用於側邊欄與專注模式切換，200ms；`prefers-reduced-motion` 時為 0。

## 4. 畫面與流程

`App` 依 `session.getState()` 決定畫面：

| 狀態 | 畫面 |
| --- | --- |
| `no-vault` | 歡迎：「建立新的日記庫」「開啟既有的日記庫」 |
| `vault-missing` | 顯示路徑與「重試」「選擇其他位置」 |
| `locked` | 解鎖 |
| `unlocked` | 主畫面 |

介面用語：Vault 在 UI 中稱「日記庫」。文案用平實語句，不用驚嘆號。

### 4.1 建立日記庫

1. **位置**：開啟系統資料夾選擇器，顯示最終路徑。`subfolder` 時說明「將建立在其中的 Nocturne 資料夾」。`existing` 時改為開啟流程。
2. **主密碼**：輸入兩次，可切換顯示。說明「至少 8 個字，建議用一句只有你知道的話。」
3. **恢復金鑰**：以等寬字顯示 9 組，提供「複製」（旁註「60 秒後自動清除；若開啟了 Windows 剪貼簿歷程記錄，請自行刪除」）。說明「忘記主密碼時，這是唯一的救回方式。它只會顯示這一次，請抄下來，放在電腦以外的地方。」
4. **確認**：隱藏金鑰，要求輸入指定的第 N 組，並勾選「我已妥善保存恢復金鑰」。可返回上一步重看（仍在同一次 `prepare` 內）。
5. 建立完成，進入主畫面。

中途離開不會留下任何檔案。

### 4.2 解鎖

置中的密碼欄，自動取得焦點，Enter 送出。處理中停用輸入並顯示「正在解鎖…」。錯誤時顯示「密碼不正確」，保留焦點並全選。`reason: 'idle'` 時顯示「閒置了一段時間，已為你上鎖。」

次要連結：「忘記密碼」→ 輸入恢復金鑰與新密碼兩次 → 成功後直接進入主畫面。「開啟其他日記庫」→ 資料夾選擇器。

### 4.3 主畫面

```
┌──────────────┬─────────────────────────────────────────────┐
│ 時間軸  日曆 │ ☰                          已儲存   ◱  🔒  │
│              │                                             │
│ 十二月二十六日│        12 月 26 日 星期六  22:03            │
│  22:03 冬夜  │        冬夜                                 │
│  08:10 早晨… │                                             │
│ 十二月二十五日│        今天很安靜。                         │
│  23:40 …     │                                             │
│ ＋ 新的一篇 ⚙│                                             │
└──────────────┴─────────────────────────────────────────────┘
```

（圖示為示意；實作使用內嵌 SVG 線條圖示，不用 emoji，也不為此新增圖示套件。）

- **解鎖後**：開啟今天最新的一篇；今天還沒寫，則顯示今天的空白稿並把游標放在內文。
- **空白稿不落檔**：第一次輸入文字或插入圖片時才呼叫 `entries.create`。只有空白字元不算內容。
- **時間軸**：依日期分組，新到舊。每列為時間與篇名；沒有篇名時顯示摘要第一行；兩者皆無顯示「（空白）」。跨年顯示年份。超過 200 列時需虛擬化或以 `content-visibility` 確保捲動流暢。
- **日曆**：月檢視，週日起始，可切換上下月與「回到今天」。有日記的日期以圓點標示，今天以強調色外框標示。點選日期，下方列出當天各篇，並提供「在這天寫一篇」。未來日期不可新增。
- **新增**：同一天可有任意多篇。補寫過去日期時 `localDate` 為該日，時間顯示實際寫作時間。
- **刪除**：在該篇的「更多」選單。確認對話框寫明「刪除後無法復原。只用在這篇的圖片也會一併刪除。」預設焦點在「取消」。刪除後切換到時間軸上的相鄰篇。
- **無法讀取的檔案**：`unreadableCount > 0` 時，側邊欄底部顯示「有 N 個檔案無法讀取，已原樣保留。」

### 4.4 專注模式

隱藏側邊欄與頂列，只留寫作區。滑鼠移到視窗頂端 48px 時淡入頂列。`Esc` 離開（輸入法組字中除外）。不寫入設定，也不切換全螢幕。上鎖與自動儲存照常。

### 4.5 設定

一個對話框，只有：閒置上鎖時間（5、10、15、30、60、120 分鐘，沒有「永不」）、變更主密碼、日記庫路徑（唯讀）、版本。

### 4.6 儲存狀態

| 狀態 | 顯示 |
| --- | --- |
| 有未存變更或儲存中 | 「儲存中…」（延遲 300ms 才顯示，避免閃爍） |
| 已寫入磁碟 | 「已儲存」 |
| `durability: 'pending'` | 「磁碟無法寫入，持續重試中」，以警示色顯示 |
| `REVISION_CONFLICT` | 橫幅：「這篇在別處被更動過」，提供「把目前內容存成新的一篇」 |
| 其他錯誤 | 以警示色顯示該錯誤的文案 |

### 4.7 快捷鍵

| 按鍵 | 動作 |
| --- | --- |
| `Ctrl+N` | 今天新的一篇 |
| `Ctrl+L` | 立即上鎖（主行程處理） |
| `Ctrl+\` | 收合或展開側邊欄 |
| `Ctrl+Shift+F` | 專注模式 |
| `Ctrl+1` / `Ctrl+2` | 時間軸 / 日曆 |
| `Ctrl+S` | 立即儲存 |
| `Ctrl+,` | 設定 |
| `Ctrl+B` / `Ctrl+I` | 粗體 / 強調 |

macOS 以 `Cmd` 取代 `Ctrl`。

## 5. 元件架構

```
src/main/
  index.ts                    視窗與啟動順序
  crypto/                     envelope.ts、keys.ts、recovery-key.ts（純函式，不碰檔案）
  vault/                      atomic-write、meta-store、vault-files、vault-location、
                              entry-repository、asset-repository、webp-inspect
  session/                    session-manager（狀態機）、vault-setup、idle-timer
  settings/settings-store.ts
  protocol/asset-protocol.ts
  ipc/                        schemas.ts（zod）、register.ts
src/shared/
  markdown-text.ts            產生摘要、擷取圖片引用（main 使用）
src/renderer/src/
  App.tsx
  state/                      session-store、journal-store
  screens/                    Welcome、CreateVault、VaultMissing、Unlock、ResetPassword、Journal
  components/                 Dialog、Button、PasswordField、Icon
  sidebar/                    Sidebar、Timeline、Calendar、calendar-grid.ts
  editor/                     EntryEditor.tsx、autosave.ts、image-import.ts、
                              live-preview/（decorations、widgets、theme）
  lib/                        dates.ts、error-messages.ts
```

邊界規則：

- `crypto/` 與 `vault/` 不得 import `electron`，才能用 Vitest 直接測試。
- renderer 不得自行組出明文以外的儲存概念，例如 IV 或檔案路徑。
- 時鐘、亂數、檔案系統錯誤以參數注入測試，不使用測試專用的環境變數或後門。

## 6. 編輯器行為

### 6.1 即時渲染

以 Lezer 語法樹產生 decoration，**不修改文件內容**。記號在游標或選取範圍碰到該元素時顯示，離開後隱藏：

| 語法 | 游標不在時 | 顯示記號的條件 |
| --- | --- | --- |
| `#`–`######` | 標題樣式，隱藏 `#` 與其後空白 | 游標在該行 |
| `**粗體**`、`*強調*`、`~~刪除~~`、`` `碼` `` | 套用樣式，隱藏記號 | 選取範圍碰到該元素 |
| `[文字](網址)` | 顯示為連結，隱藏網址 | 碰到該元素；`Ctrl+點擊` 以系統瀏覽器開啟 |
| `>` | 左側 2px 線與次要色 | 游標在該行 |
| `-`、`*`、`+` | 顯示圓點 | 游標在該行 |
| `1.` | 原樣，數字用次要色 | |
| `- [ ]`、`- [x]` | 可點擊的核取方塊；點擊只改 `[ ]` 或 `[x]` 一個字元 | 游標在記號範圍內 |
| `---` | 分隔線 | 游標在該行 |
| 圍欄程式碼 | 等寬字與底色，不做語法上色 | 圍欄行於游標在區塊內時顯示 |
| `![說明](nocturne-asset://image/<uuid>)` | 圖片，寬度上限為欄寬 | 碰到該元素時，原文顯示在圖片上方 |

其他規則：

- 遠端圖片不載入，以連結樣式顯示。HTML 標籤顯示為純文字，任何情況都不得以 `innerHTML` 插入日記內容。
- 清單與引用按 Enter 自動延續，空項目再按 Enter 結束（使用 `@codemirror/lang-markdown` 的 keymap）。
- **輸入法**：`view.composing` 為真時不得重建 decoration，只以 `changes` 映射既有位置，組字結束後再更新。注音輸入 `**粗體**` 與清單必須逐字正確。
- 只有含網址的行內連結才套用連結樣式。`[備註]` 這類方括號是一般文字，必須原樣顯示。
- 跨行的連結與圖片保持原文。`ViewPlugin` 提供跨行的 replace decoration 會讓編輯器丟出例外。
- 圖片是區塊 widget，必須由 `StateField` 提供；`ViewPlugin` 不能提供會改變垂直配置的 decoration。
- 圖片載入後高度改變，需呼叫 `view.requestMeasure()`。
- 只對可見範圍計算行內 decoration，兩萬字的文件輸入仍須順暢。
- 切換篇目時建立新的 `EditorState`，復原歷史不得跨篇。

### 6.2 圖片

拖放或貼上一或多張圖片，依 CRYPTO_STORAGE §7 處理，於游標處（拖放則為放開位置）各自插入一行。處理期間在該位置顯示佔位 widget，不寫入 Markdown；其位置隨編輯映射。失敗時移除佔位並顯示原因。完成時若使用者已切換篇目，結果必須寫回原來那篇，不得插入目前這篇；原篇已刪除則捨棄，其他失敗要告知使用者。多張圖維持貼上時的順序，並逐張寫回以免互相衝突。插入時不得移動已經離開佔位處的游標，組字中則延到組字結束。

### 6.3 自動儲存

由不依賴 React 的 `AutosaveController` 負責，每篇一個實例：

- 停止輸入 800ms 後儲存，連續輸入最長每 5 秒存一次。
- 同一時間最多一個進行中的請求；期間的新變更在完成後再送，並使用回傳的 `revision` 作為下一次的 `baseRevision`。
- 空白稿的第一次儲存是 `create`；`create` 進行中的變更排隊為 `save`，不得建立兩篇。
- 切換篇目、`Ctrl+S`、視窗失焦、上鎖或關閉前立即 flush。
- 輸入法組字中不送出；flush 例外，直接儲存目前內容。
- 內容與上次儲存相同時不送出。
- 儲存失敗時保留草稿，`INVALID_INPUT` 以外每 10 秒重試。未取消卻收到 `NOT_FOUND` 也算失敗，不得靜默停用。
- 內容未存妥（失敗或衝突）時不得離開目前篇目。
- 衝突後不自動送出，但持續記錄最新草稿；上鎖或關閉時若仍未解決，以 `create` 另存成新的一篇。

## 7. IPC 合約

型別的唯一來源是 `src/shared/ipc.ts`，preload 已完成。每個通道回傳 `Result<T>`，錯誤碼見 `src/shared/result.ts`。

| 通道 | 可用狀態 | 說明與主要錯誤 |
| --- | --- | --- |
| `vault:choose-directory` | 非 `unlocked` | 開啟資料夾選擇器；取消回傳 `null`。`VAULT_PATH_FORBIDDEN` |
| `vault:prepare` | 非 `unlocked` | `WEAK_PASSWORD`、`VAULT_ALREADY_EXISTS`、`SETUP_EXPIRED`、`BUSY` |
| `vault:copy-recovery-key` | 非 `unlocked` | 主行程寫入剪貼簿，60 秒後清除。`SETUP_EXPIRED` |
| `vault:commit` | 非 `unlocked` | 確認組別錯誤為 `RECOVERY_KEY_MISMATCH`；`VAULT_ALREADY_EXISTS`、`SETUP_EXPIRED`、`BUSY`、`IO_ERROR` |
| `vault:open-existing` | 非 `unlocked` | 成功後狀態為 `locked`。`VAULT_NOT_FOUND`、`VAULT_META_CORRUPT`、`UNSUPPORTED_VERSION`、`BUSY`（舊日記庫尚有未寫入內容） |
| `session:get-state` | 任何 | `vault-missing` 時會重新檢查磁碟，「重試」按鈕呼叫它即可 |
| `session:unlock` | `locked` | `WRONG_PASSWORD`；並行呼叫回傳 `BUSY` |
| `session:lock` | `unlocked` | renderer 會被 reload，Promise 可能不會完成 |
| `session:change-password` | `unlocked` | `WRONG_PASSWORD`、`WEAK_PASSWORD` |
| `session:reset-password` | `locked` | `RECOVERY_KEY_MALFORMED`、`RECOVERY_KEY_MISMATCH`、`WEAK_PASSWORD` |
| `session:flush-complete` | 任何 | 未知的 `requestId` 忽略。renderer 在解鎖期間必須訂閱 `flush-requested` 並一律回報，否則每次上鎖與關閉都會等滿 3 秒 |
| `entries:*` 的 `list` / `get` / `create` / `save` / `delete` | `unlocked` | `LOCKED`、`NOT_FOUND`、`REVISION_CONFLICT`、`DECRYPT_FAILED` |
| `assets:import-image` | `unlocked` | `IMAGE_INVALID`、`IMAGE_TOO_LARGE` |
| `settings:get` / `update` | 任何 | 未知欄位或選項外的分鐘數回傳 `INVALID_INPUT` |
| `system:open-external` | `unlocked` | 只允許 `http:`、`https:`、`mailto:` |

共同規則：

- 每個 handler 先確認 `event.senderFrame` 是主視窗的主框架，再以 zod 驗證輸入。
- 例外由單一包裝函式轉為 `Result`，未預期的錯誤一律是 `INTERNAL`，不附原始訊息。
- `selectionId` 對應主行程記住的路徑，使用後或 10 分鐘後失效。renderer 不能指定路徑。

## 8. 驗收標準

| # | 標準 | 驗證方式 |
| --- | --- | --- |
| A1 | 可在任意空資料夾建立日記庫；未確認恢復金鑰前磁碟上沒有任何檔案 | E2E |
| A2 | 重開 App 必須輸入主密碼；錯誤密碼無法進入 | E2E |
| A3 | 改密碼後舊密碼失效、新密碼有效，所有 `.enc` 檔位元組不變 | 整合 |
| A4 | 恢復金鑰可重設主密碼，之後仍可再次使用；抄錯與不符顯示不同訊息 | 整合 + E2E |
| A5 | 閒置達設定時間即上鎖；睡眠恢復後立即檢查；有輸入則重新計時 | 單元（假時鐘） |
| A6 | `Ctrl+L` 與按鈕可上鎖；上鎖前的最後輸入不遺失；上鎖後畫面與 DOM 沒有日記內容或圖片 | E2E |
| A7 | 寫入獨特標記字串與圖片後，掃描整個 Vault 與 `userData`，找不到 UTF-8 或 UTF-16LE 明文 | E2E |
| A8 | 竄改任一位元組、對調檔案、改檔名都會被偵測，其他日記不受影響，檔案原樣保留 | 單元 + 整合 |
| A9 | §6.1 各語法即時渲染；儲存後的 Markdown 與輸入逐字相同 | 元件 + E2E |
| A10 | 可貼上與拖入圖片；儲存為長邊 ≤ 2048 的 WebP，沒有 EXIF；重開後仍可顯示 | E2E |
| A11 | 同一天可新增多篇、編輯、刪除；空白稿不產生檔案 | E2E |
| A12 | 時間軸與日曆顯示一致；可從日曆補寫過去日期 | 元件 + E2E |
| A13 | 側邊欄可收合並記住；專注模式可進出且不遺失游標位置 | E2E |
| A14 | 磁碟寫入失敗時內容不遺失，恢復後自動寫入 | 整合 |
| A15 | 2,000 篇、每篇 3 KB 的日記庫，解鎖的掃描階段（不含 scrypt）少於 2 秒 | 整合（本機量測） |
| A16 | 介面全為繁體中文，元件沒有寫死色碼；全部功能可用鍵盤操作 | 檢查 + E2E |

安全不變量 S1–S9（CRYPTO_STORAGE §6.3）同為驗收標準。
