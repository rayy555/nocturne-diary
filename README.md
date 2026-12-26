# Nocturne

適合睡前書寫的私密日記桌面應用。安靜、離線，每篇日記與每張圖片都各自加密成獨立檔案。

> 目前版本：v2.1.0。真實的 Windows 注音輸入法與真實 Gmail 收信畫面尚待人工測試；執行檔沒有程式碼簽章。

- 深色與淺色主題、無襯線與襯線寫作字體、三種字級
- 即時渲染 Markdown、加密圖片、自動儲存、時間軸、日曆、專注模式
- 插入圖片：頂列按鈕或 `Ctrl+Shift+I` 選檔（可多選）、`Ctrl+V` 貼上、拖曳進編輯區
- 珍藏日記：`Ctrl+D` 珍藏，側邊欄「珍藏」分頁集中查看；珍藏狀態只存在加密的日記檔內
- 點篇首的日期可修改日期與時間，方便過了午夜補寫昨天；旁邊顯示字數
- 自訂背景（圖片或循環影片）、毛玻璃面板、角落立繪與鑑賞模式，預設關閉
- `Ctrl+K` 全文搜尋，索引只在記憶體
- 忘記主密碼時可用離線恢復金鑰，或選擇啟用 Gmail 重設：點信中的按鈕，或輸入 6 位數驗證碼

## 安裝（Windows 10 / 11，64 位元）

| 檔案 | 適合 |
| --- | --- |
| `Nocturne-Setup-2.1.0.exe` | 一般使用。可選安裝位置，建立桌面與開始功能表捷徑 |
| `Nocturne-Portable-2.1.0.exe` | 不想安裝。每次啟動要先在背景解壓，約 5–20 秒沒有畫面，請稍候，不必重複點擊 |

首次執行時，SmartScreen 可能顯示「Windows 已保護您的電腦」，按「其他資訊」→「仍要執行」。

已安裝舊版時，直接執行新的安裝程式即可升級；v1 與 v2.0 的日記庫與設定直接沿用。解除安裝只移除程式與 `nocturne://` 連結註冊，日記庫與 `%APPDATA%\Nocturne` 的設定、背景圖會留下。

## 自訂背景與立繪

「設定 → 外觀」可選一張圖片（JPG、PNG、WebP，50 MB 以內）或循環播放的影片（MP4、WebM，500 MB 以內），以及一張去背的角落立繪（PNG、WebP）。

- 背景暗度 0–90%、模糊度 0–24px、滑鼠微視差；立繪可調大小與透明度，視窗小於 900px 時隱藏。
- 頂列的「隱藏介面」或 `Ctrl+Shift+H` 進入鑑賞模式，按 `Esc` 或點一下回到日記。
- 影片一律靜音，視窗最小化時暫停。上鎖畫面不顯示背景與立繪。
- **背景與立繪不加密**：檔案會複製到 `%APPDATA%\Nocturne\appearance`，請不要拿私密照片當背景。放在日記裡的圖片才會加密。

## 珍藏設定

在「設定」的「珍藏日記」：

| 項目 | 預設 | 說明 |
| --- | --- | --- |
| 在時間軸置頂 | 關 | 珍藏的日記移到時間軸最上方，每篇標明日期 |
| 刪除前加強確認 | 開 | 刪除珍藏的日記前要先勾選確認 |
| 解鎖後預設檢視 | 時間軸 | 可改為珍藏或日曆，下次解鎖生效 |

舊的日記庫不需轉換。執行過 v2.1 之後若再開啟 v2.0.0 或更早的版本，程式設定會被重設，需要重新選一次日記庫位置；日記不受影響。

## 文件

| 文件 | 內容 |
| --- | --- |
| [docs/SPEC.md](docs/SPEC.md) | 產品規格、畫面流程、視覺 token、元件架構、IPC 合約、驗收標準 |
| [docs/CRYPTO_STORAGE.md](docs/CRYPTO_STORAGE.md) | Vault 目錄、金鑰階層、檔案格式、上鎖與安全不變量、同步預留 |
| [docs/TASKS.md](docs/TASKS.md) | 各版本的完成範圍與 v1 實作任務書 |

## 架構概覽

```
┌ Renderer（sandbox，無 Node、無網路）┐      ┌ Main ───────────────────────────────┐
│ React UI、CodeMirror 6 編輯器        │      │ SessionManager：上鎖狀態機、持有 DEK  │
│ 圖片縮放並重新編碼為 WebP            │◄────►│ Entry / AssetRepository：記憶體索引   │
│ 只拿得到摘要與目前開啟的一篇         │ IPC  │ 全文搜尋：只在記憶體                  │
│                                      │      │ EmailRecovery：驗證碼、DPAPI、SMTP    │
│                                      │      │ VaultFiles：原子寫入 .enc             │
└──────────────────────────────────────┘      │ crypto：scrypt、AES-256-GCM           │
        ▲  nocturne-asset://image/<id>        └──────────────┬──────────────────────┘
        └────────── 僅在記憶體解密 ──────────                  ▼
                                               使用者自選的 Vault 資料夾（只有密文）
```

- `src/shared/`：兩個行程共用的型別、IPC 合約與常數
- `src/main/`：加密、儲存、上鎖、IPC handler
- `src/preload/`：將合約暴露為 `window.nocturne`
- `src/renderer/`：介面
- `tests/`：`unit`、`integration`、`renderer`（Vitest）與 `e2e`（Playwright 驅動真正的 Electron）

## 開發

需要 Node.js 24 以上與 npm，不需要 Rust、Python 或 C++ 編譯工具。

```sh
npm install          # 會一併下載 Electron 執行檔
npm run dev          # 開發模式（HMR）
npm run typecheck    # 型別檢查
npm test             # 單元、整合與元件測試
npm run test:e2e     # build 後以 Playwright 驅動 Electron
npm run build        # 輸出至 out/
npm start            # 執行 build 後的版本
npm run icons        # 由 build/*.svg 重新產生圖示
npm run dist         # 打包到 release/（安裝程式與免安裝版）
npm run smoke:packaged -- release/win-unpacked/Nocturne.exe   # 驗證打包後的執行檔
```

`npm run dev` 使用你平常的設定檔。開發時請建立專用的測試 Vault，不要開啟真正的日記。

## 資料安全須知

- 日記只存在你選擇的 Vault 資料夾，不會進入這個 repo；App 也會拒絕在本專案目錄內建立 Vault。
- 忘記主密碼時，用建立 Vault 時顯示的離線恢復金鑰重設；若在這台電腦啟用過 Gmail 驗證碼，也可以用它。**都沒有就無法復原**，沒有後門。
- Gmail 重設信裡的連結只會把驗證碼帶進欄位，不會自動重設；仍要在 App 輸入兩次新密碼。連結只在寄信的那台電腦、Nocturne 沒有關閉期間有效。
- Gmail 重設只在啟用它的那台電腦與 Windows 帳號有效，換電腦時仍需要離線恢復金鑰。能使用你 Windows 帳號的人有機會藉此繞過主密碼，與人共用帳號時不建議啟用。
- 請備份整個 Vault 資料夾，包含 `vault.meta.json`；少了它，其餘檔案無法解密。
