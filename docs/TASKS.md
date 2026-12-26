# 版本範圍與實作任務書

各版本的規格與驗收標準以 [SPEC.md](SPEC.md) §1、§8、§9 為準，這裡只列出完成了什麼、還缺什麼。

## v2.1.0

- [x] 選圖對話框、珍藏日記（B8–B10）
- [x] `nocturne://` 重設連結、單一執行個體轉發、HTML 與純文字信件（B11）
- [x] 圓角卡片與縮圖、月曆、膠囊分頁、空狀態插畫、篇首日期修改與字數（B12、B13）
- [x] 自訂背景、毛玻璃、鑑賞模式、角落立繪（B14、B15）
- [x] v2.0.0 設定檔與日記庫相容、安裝程式註冊連結（B16）

尚待人工驗證：

- [ ] 真實 Gmail 網頁版與手機版的信件排版，以及按鈕是否能喚醒 App（網頁版可能移除自訂協定的連結，此時用信中的 6 位數驗證碼）
- [ ] 真實的 Windows 注音輸入法
- [ ] 真實的系統選檔對話框
- [ ] 高解析度長影片在一般筆電上的耗電與流暢度

---

# MVP 實作任務書（v1，已完成）

> 以下是 v1 的歷史紀錄。

指派對象：AGY（Neon Medium）。架構與規格已定案，請依序實作 M1 → M5。

> 進度：M1–M5 已驗收。M4 完成標準中的真實注音輸入法仍為「未驗證」，待人工測試。

## 0. 開始之前

依序閱讀 [CRYPTO_STORAGE.md](CRYPTO_STORAGE.md)、[SPEC.md](SPEC.md)、`src/shared/`。

工作規則：

1. **依序進行**，前一個里程碑的完成標準全部通過後才開始下一個。
2. **不要 commit、不要 push**。完成後保留在工作目錄，由技術負責人驗收後提交。
3. 不得修改 `src/shared/` 的既有型別與常數、`docs/`、`tests/fixtures/crypto-vectors.json`。發現矛盾或無法實作時，停下來回報，不要自行改格式。可以在 `src/shared/` 新增檔案。
4. 不得新增依賴。`package.json` 已包含 MVP 所需的全部套件。
5. 不得為了通過測試而跳過、放寬或刪除測試，也不得在產品程式碼加入測試專用的後門。
6. 不做 v2 項目（SPEC §1 右欄）。
7. 測試只使用 `os.tmpdir()` 下自建的暫存目錄。不得讀寫使用者真正的 `userData` 或任何既有 Vault。
8. 註解只寫程式碼看不出來的原因。介面文案用繁體中文（台灣用語）。

每個里程碑結束都要執行並全部通過：

```sh
npm run typecheck
npm test
npm run test:e2e
```

三者互不相依，可以同時執行。

已完成、直接使用即可：建置與測試設定、`src/shared/*`、`src/preload/index.ts`、`src/main/index.ts` 的視窗安全設定、M1 與 M2 的全部 main 行程模組、`tokens.css`、`tests/e2e/launch.ts`。

---

## M1 核心加密與 Vault 儲存層

純 Node 模組，**不得 import `electron`**。

| 檔案 | 介面要求 |
| --- | --- |
| `src/main/crypto/envelope.ts` | `sealEnvelope({ kind, id, dek, plaintext, iv? }): Buffer`、`openEnvelope({ kind, id, dek, file }): Buffer`。`iv` 只供測試注入 |
| `src/main/crypto/keys.ts` | `normalizePassword`、`deriveKek(secret, kdf)`（非同步 scrypt，先檢查 `SCRYPT_LIMITS`）、`createKeySlot`、`unwrapDek` |
| `src/main/crypto/recovery-key.ts` | `generateRecoveryKey(): { entropy, formatted }`、`parseRecoveryKey(text): Buffer` |
| `src/main/app-error.ts` | `class AppFailure extends Error { code: ErrorCode }`，main 內部以此拋錯 |
| `src/main/vault/atomic-write.ts` | `atomicWrite(path, bytes)`，含 fsync 與重試；檔案系統操作可注入 |
| `src/main/vault/meta-store.ts` | `readMeta(dir)`（zod 驗證、備份退回）、`writeMeta(dir, meta, verify)`（CRYPTO_STORAGE §3.4 的三步順序） |
| `src/main/vault/vault-files.ts` | 讀、寫、刪除、列舉 `.enc`；同檔序列化；寫入失敗的密文佇列與重試（§5.2） |
| `src/main/vault/entry-repository.ts` | `load()`、`list()`、`get()`、`create()`、`save()`、`delete()`、`dispose()`；時鐘與 `deviceId` 由建構子注入 |
| `src/main/vault/webp-inspect.ts` | 解析 RIFF chunk，回傳尺寸與是否含 EXIF、XMP；支援 `VP8 `、`VP8L`、`VP8X` |
| `src/main/vault/asset-repository.ts` | `importImage()`、`read(id)`、`removeUnreferenced()`（§5.4） |
| `src/shared/markdown-text.ts` | `toExcerpt(markdown)`、`extractAssetIds(markdown)` |

`load()` 以 16 個並行讀取掃描。單一檔案失敗只增加 `unreadableCount`，不中止。

**測試**（`tests/unit/`、`tests/integration/`）：

- [ ] `crypto-vectors.json` 全部欄位：雙向比對信封、KEK、AAD、包裹後的 DEK、恢復金鑰格式、密碼正規化。
- [ ] 信封逐一翻轉表頭每個 byte、密文、tag，全部拒絕；截短、空檔、錯誤的 kind 與 id 也拒絕。
- [ ] 同一內容加密兩次，IV 與密文皆不同。
- [ ] KDF 參數超出範圍時，在呼叫 scrypt 之前就拒絕。
- [ ] 恢復金鑰：小寫、空白、`O/I/L` 可容錯；改動任一字元為 `MALFORMED`；另一把合法金鑰為 `MISMATCH`。
- [ ] meta 主檔毀損時退回備份；改密碼後兩份檔案都不能用舊密碼解開；第 2 步驗證失敗時備份維持不變。
- [ ] 原子寫入：`rename` 前中斷時舊檔完好；`EPERM` 兩次後成功；持續失敗時不留下 `.tmp`。
- [ ] 日記 CRUD：revision 遞增、`REVISION_CONFLICT` 不覆寫、未知欄位保留、tombstone 不含原文且不出現在 `list()`、重新 `load()` 後狀態相同。
- [ ] 刪除日記：移除獨有圖片，保留被其他篇引用的圖片。
- [ ] 孤兒清理：三個條件各自不成立時都不刪除。
- [ ] 對調兩個 `.enc` 檔名：兩篇計入 `unreadableCount`，其他篇正常，檔案位元組不變。
- [ ] 寫入失敗進入佇列、讀取取得最新內容、恢復後寫入磁碟。
- [ ] A15 效能：2,000 篇掃描時間，將實際數字寫入回報。

**完成標準**：以上全部通過；A3、A8、A14、A15 的整合測試成立。

---

## M2 Main 行程：IPC、上鎖狀態機、協定

| 檔案 | 介面要求 |
| --- | --- |
| `src/main/session/session-manager.ts` | 唯一持有 DEK 的類別。狀態 `no-vault`、`vault-missing`、`locked`、`unlocking`、`unlocked`、`locking`（後兩個過渡狀態不對 renderer 公開）。實作 CRYPTO_STORAGE §6.1 的順序，`flush` 與 `reload` 由外部注入 |
| `src/main/session/vault-setup.ts` | `prepare`、`commit`、逾時清零 |
| `src/main/session/idle-timer.ts` | `activity()`、`check()`、`setMinutes()`、`stop()`；時鐘注入 |
| `src/main/vault/vault-location.ts` | §2 的位置規則，含 `realpath` |
| `src/main/settings/settings-store.ts` | zod 驗證，毀損時回到預設值並產生新的 `deviceId`；原子寫入 |
| `src/main/ipc/schemas.ts`、`register.ts` | 由 `IpcInvokeMap` 推導型別，缺少任一通道時**無法通過型別檢查** |
| `src/main/protocol/asset-protocol.ts` | 掛在視窗使用的 partition session，不是 `defaultSession` |
| `src/main/index.ts` | 接線：`input-event` → 閒置計時、`before-input-event` → `Ctrl+L`、`powerMonitor` `resume`、`close` 前 flush 與佇列檢查、還原視窗位置 |

注意：

- 滑鼠移動會大量觸發 `input-event`，`activity()` 只能更新一個時間戳。
- `Ctrl+L` 要 `preventDefault()`，並忽略 `isAutoRepeat`。
- 上鎖必須等進行中的內容操作結束才清零 DEK，避免用全零金鑰寫出檔案。
- 視窗關閉流程不得形成無限的 `close` → `preventDefault` 迴圈。

**測試**：

- [ ] 狀態機每個合法轉換；鎖定時所有內容操作回傳 `LOCKED`；並行解鎖回傳 `BUSY`。
- [ ] 上鎖：先 flush 再清零；flush 永不回應時 3 秒後仍上鎖；進行中的儲存能完成；事後 DEK Buffer 全為 0；`reload` 恰好呼叫一次。
- [ ] 閒置（假時鐘）：29:59 不鎖、30:00 鎖；活動重新計時；睡眠跨越期限後 `resume` 立即鎖；時鐘倒退不誤鎖也不會永不鎖。
- [ ] `prepare` 後未 `commit`，目標目錄沒有新檔案；逾時後 `SETUP_EXPIRED`。
- [ ] 複製恢復金鑰：60 秒後清除；期間使用者複製了別的內容則不清除（剪貼簿與時鐘注入）。
- [ ] 位置規則：專案目錄、其子目錄、指向專案的 junction 都拒絕；非空資料夾改用子資料夾。
- [ ] IPC：錯誤型別、多餘欄位、非主框架來源都拒絕；未預期例外變成 `INTERNAL` 且不含原始訊息。
- [ ] 協定：鎖定時 403；非法 UUID、其他 host、路徑穿越為 404。
- [ ] E2E：以 `electronApp.evaluate` 替換 `dialog.showOpenDialog`，經由 `window.nocturne` 完成建立、寫入、上鎖、解鎖、讀取。

**完成標準**：以上全部通過；A3、A4、A5 成立；S1–S9 逐條自查並在回報中說明依據。

---

## M3 UI 殼層與 Vault 流程

範圍：SPEC §3、§4.1、§4.2、§4.5。

- 檔案：`App.tsx`、`state/session-store.ts`、`screens/*`（`Journal` 先放空殼）、`components/*`、`lib/error-messages.ts`、設定對話框、CSS。
- `error-messages.ts` 以 `Record<ErrorCode, string>` 定義，缺少任一錯誤碼時無法通過型別檢查。
- 對話框使用原生 `<dialog>` 的 `showModal()`，由瀏覽器處理焦點限制與 Esc。
- 密碼與恢復金鑰只放在元件的區域 state，送出或離開畫面後清空，不進 Zustand。
- 密碼欄設定 `autocomplete="off"`，並顯示 Caps Lock 提示。

**測試**：

- [ ] 元件（以假的 `window.nocturne`）：各 `SessionState` 顯示對應畫面；兩次密碼不同時不能繼續；確認組別錯誤可重試；處理中不能重複送出；各錯誤碼顯示正確文案。
- [ ] E2E：建立 → 主畫面 → 關閉重開 → 錯誤密碼 → 正確密碼；忘記密碼流程；變更密碼。
- [ ] E2E：建立流程中途關閉，資料夾保持原狀。
- [ ] `src/renderer/src` 中除 `tokens.css` 外沒有色碼（以測試掃描 `#hex`、`rgb(`、`hsl(`）。

**完成標準**：以上全部通過；A1、A2、A4 成立；全流程可只用鍵盤完成。

---

## M4 編輯器、圖片、自動儲存

範圍：SPEC §4.6、§6，CRYPTO_STORAGE §7。

- 檔案：`editor/*`、`state/journal-store.ts`、`Journal` 畫面的寫作區（篇名、日期列、儲存狀態）。
- 先完成並測試 `autosave.ts`（無 React、無 CodeMirror 依賴，時鐘與 API 注入），再接編輯器。
- decoration 的計算寫成 `(state, ranges) => DecorationSet` 純函式，可在沒有 DOM 的情況下測試。
- 篇名為單行輸入，Enter 將游標移到內文；上限 200 字。

**測試**：

- [ ] 自動儲存（假時鐘）：800ms 防抖、5 秒上限、單一進行中請求、`create` 期間輸入不會建立兩篇、內容未變不送、flush 等待最後一次儲存完成、衝突時停止並保留內容。
- [ ] decoration：§6.1 每一列在游標內外各一個案例；跨行選取；巢狀（清單中的粗體、引用中的清單）；`view.composing` 期間不重建。
- [ ] 點擊核取方塊只改變一個字元，且可復原。
- [ ] 日記含 `<img src=x onerror=…>`、`<script>`、`javascript:` 連結時不執行、不開啟。
- [ ] E2E：逐字輸入各語法後重開，`entries.get` 的內文與輸入完全相同。
- [ ] E2E：貼上含 EXIF（含 GPS 與方向）的大圖，確認尺寸、方向、無 EXIF，重開後仍顯示。
- [ ] E2E：輸入後立即 `Ctrl+L`，解鎖後最後一個字還在；上鎖後 DOM 沒有內文，圖片網址無法載入。
- [ ] E2E：處理圖片時切換篇目，不會插入錯誤的篇。
- [ ] E2E：以 CDP `Input.imeSetComposition` 模擬組字，結果正確且不重複。

**完成標準**：以上全部通過；A6、A7、A9、A10 成立。另以真正的注音輸入法手動測試；若執行環境無法操作，在回報中明列為「未驗證」，不要寫成通過。

---

## M5 時間軸、日曆、專注模式、總驗證

範圍：SPEC §4.3、§4.4、§4.7。

- 檔案：`sidebar/*`、`lib/dates.ts`、快捷鍵、刪除流程、專注模式、無法讀取提示。
- `calendar-grid.ts` 與 `dates.ts` 為純函式。日期分組只能用 `localDate` 字串，不得以 `new Date('YYYY-MM-DD')` 解析（會被當成 UTC）。顯示時間用 `createdAt` 加 `tzOffsetMinutes`，不用目前時區。
- 清單資料由儲存結果就地更新，不在每次自動儲存後重新 `list()`。
- 所有離開目前篇目的動作（點選清單、日曆、`Ctrl+N`、補寫）都經由 `Journal.tsx` 的 `leaveCurrentEntry()`；回傳未存妥時留在原篇。
- `openEntry()` 目前沒有處理回應順序與失敗，接上側邊欄前必須補齊：快速連點兩篇時以最後一次為準；`get()` 等待期間使用者仍可能在舊篇輸入，換篇前要再 flush 一次；失敗時顯示錯誤並留在原篇。
- 開啟某篇時，若該篇還有圖片等待寫回，要先等寫回佇列完成再 `get()`，否則會拿到舊的 `revision` 而衝突。
- 刪除：先 `cancelAndWait()` 再呼叫 `entries.delete`；要刪除的 id 以 controller 的 `getEntryId()` 為準。刪除失敗時該 controller 已停用，必須重建並保留未存內容，不得讓編輯器看似可用卻不再儲存。
- 專注模式與側邊欄切換不得改變 `editorKey` 或卸載 `EntryEditor`，否則會遺失游標、復原歷史與處理中的圖片。

**測試**：

- [ ] 日期：閏年二月、跨年、23:59 與 00:01、時區改變後仍屬同一天。
- [ ] 時間軸分組與排序、無篇名的顯示、2,000 列捲動不卡頓。
- [ ] 日曆：圓點與清單一致、未來日期不可新增、補寫過去日期後兩個檢視都出現。
- [ ] 切換：快速連點、`get()` 期間輸入、`get()` 失敗、未存妥時切換，都不遺失也不寫錯篇。
- [ ] 刪除：儲存進行中刪除不會復活；刪除失敗後仍可繼續儲存；取消不變更；確認後切換到相鄰篇；刪除最後一篇後回到空白稿。
- [ ] 側邊欄狀態重開後保留；專注模式進出後游標與捲動位置不變；組字中按 `Esc` 不離開。
- [ ] 所有快捷鍵。
- [ ] 總 E2E：建立 → 當天寫兩篇（含圖片）→ 補寫昨天 → 刪除一篇 → 改密碼 → 重開 → 以新密碼解鎖並核對全部內容 → 以恢復金鑰重設 → 核對。
- [ ] 上述流程結束後掃描 Vault 與 `userData`，沒有明文（A7）。

**完成標準**：以上全部通過；A1–A16 全部成立。

---

## 最終回報格式

1. 每個里程碑的狀態，以及三個檢查指令的實際輸出摘要（測試數、失敗數）。
2. A1–A16 與 S1–S9 對照表：每項列出證明它的測試檔與名稱。沒有自動化證據的標示「未驗證」並說明原因。
3. A15 的實測數字。
4. 與規格不同之處、已知問題、未完成項目。沒有就寫「無」。
