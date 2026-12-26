# Nocturne

適合睡前書寫的私密日記桌面應用。深色、安靜、離線，每篇日記與每張圖片都各自加密成獨立檔案。

> 目前狀態：加密、儲存、上鎖、介面流程、編輯器與自動儲存（M1–M4）已完成；側邊欄、日曆、刪除與專注模式（M5）依 [docs/TASKS.md](docs/TASKS.md) 實作中。

## 文件

| 文件 | 內容 |
| --- | --- |
| [docs/SPEC.md](docs/SPEC.md) | 產品規格、畫面流程、視覺 token、元件架構、IPC 合約、驗收標準 |
| [docs/CRYPTO_STORAGE.md](docs/CRYPTO_STORAGE.md) | Vault 目錄、金鑰階層、檔案格式、上鎖與安全不變量、同步預留 |
| [docs/TASKS.md](docs/TASKS.md) | 實作任務書（M1–M5）與完成標準 |

## 架構概覽

```
┌ Renderer（sandbox，無 Node、無網路）┐      ┌ Main ───────────────────────────────┐
│ React UI、CodeMirror 6 編輯器        │      │ SessionManager：上鎖狀態機、持有 DEK  │
│ 圖片縮放並重新編碼為 WebP            │◄────►│ Entry / AssetRepository：記憶體索引   │
│ 只拿得到摘要與目前開啟的一篇         │ IPC  │ VaultFiles：原子寫入 .enc             │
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
```

`npm run dev` 使用你平常的設定檔。開發時請建立專用的測試 Vault，不要開啟真正的日記。

## 資料安全須知

- 日記只存在你選擇的 Vault 資料夾，不會進入這個 repo；App 也會拒絕在本專案目錄內建立 Vault。
- 忘記主密碼時，只能用建立 Vault 時顯示的離線恢復金鑰重設。**兩者都遺失就無法復原**，沒有後門。
- 請備份整個 Vault 資料夾，包含 `vault.meta.json`；少了它，其餘檔案無法解密。
