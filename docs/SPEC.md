# Nocturne 產品規格（v2.1.0）

## 1. 定位與範圍

睡前打開、寫幾行、關掉。介面不催促、不統計、不推播。

| 已納入 | 以後再說（不實作，也不放「即將推出」的入口） |
| --- | --- |
| v1：建立與開啟 Vault、離線恢復金鑰、解鎖、閒置與手動上鎖、改密碼 | 同步引擎（Git、私有雲、自架） |
| v1：即時渲染 Markdown、加密內嵌圖片、自動儲存、一天多篇 | 心情、標籤、地點、天氣、地圖 |
| v1：時間軸、日曆、可收合側邊欄、專注模式 | 歷史上的今天、匯出 PDF / Markdown |
| v2：深色與淺色主題、寫作字體與字級 | 更換 DEK 或恢復金鑰 |
| v2：全文搜尋（僅記憶體索引） | 自動更新、程式碼簽章 |
| v2：Gmail 驗證碼重設主密碼（選用） | |
| v2：Windows 安裝程式與免安裝版 | |
| v2.1：從檔案選擇器插入圖片 | |
| v2.1：珍藏日記與相關設定 | |
| v2.1：修改篇首日期與時間、字數、卡片縮圖 | |
| v2.1：`nocturne://` 重設連結與 HTML 信件 | |
| v2.1：自訂背景、毛玻璃、角落立繪、鑑賞模式（預設關閉） | |

v2 與 v2.1 不改變 Vault 格式，v1 的日記庫與 `settings.json` 直接沿用；日記庫也能再用舊版開啟，舊版儲存時會原樣保留珍藏標記。

**設定檔不能往回用**：v2.0 以前的版本遇到不認識的設定欄位會重設整份 `settings.json`，需要重新選一次日記庫位置（日記不受影響）。v2.1 起改為略過不認識的欄位。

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
| 寄信 | nodemailer | 只用於 Gmail 重設；主行程直連 `smtp.gmail.com:465`，不經任何第三方伺服器 |
| 本機加密 | Electron `safeStorage`（Windows 為 DPAPI） | 只用於 Gmail 重設的設定檔，見 CRYPTO_STORAGE §3.6 |
| 打包 | electron-builder | NSIS 安裝程式與 Portable，見 §9 |
| 圖片 | renderer 的 OffscreenCanvas | 見 CRYPTO_STORAGE §7 |
| 測試 | Vitest（node / jsdom）、Playwright `_electron` | E2E 驅動真正的 Electron，不需下載瀏覽器 |

**為何選 CodeMirror 6，而非 Milkdown 或 Tiptap**：後兩者以 ProseMirror 文件樹為內容來源，存檔時要序列化回 Markdown，會改寫使用者的空行與記號。CodeMirror 的文件就是 Markdown 原文，存進去與讀出來逐字相同，十年後仍是純文字；中文輸入法組字也較穩定。代價是「隱藏記號、套用樣式」要自己寫 decoration，規則見 §6。

## 3. 視覺設計

低對比邊界、單一暖色。深色是預設：帶暖意的炭灰配月光金；淺色是溫潤的米白紙感。層次靠留白與字級，不靠框線與陰影。參考 Bear、Day One、Typora 的安靜感。

Token 定義於 `src/renderer/src/styles/tokens.css`，**元件只能使用變數**（`tests/unit/theme-tokens.test.ts` 會檢查色碼與兩個主題的對比）。

外觀由 `<html>` 的 `data-theme`、`data-font`、`data-size`、`data-wallpaper` 控制，切換只是換掉 CSS 變數，不重建編輯器，也不改變 `editorKey`。主題同時放在網址片段（`#theme=light`），啟動與上鎖 reload 的第一次繪製就是正確的顏色；主行程同步設定 `nativeTheme.themeSource` 與視窗底色。

### 3.1 色彩

| Token | 深色 | 淺色 | 用途 | 對 `--color-bg` 對比（深 / 淺） |
| --- | --- | --- | --- | --- |
| `--color-bg` | `#1b1a18` | `#f6f1e7` | 寫作區 |  |
| `--color-bg-sidebar` | `#151412` | `#eee7da` | 側邊欄 |  |
| `--color-bg-raised` | `#24221f` | `#fbf8f1` | 對話框、輸入框、程式碼區塊 |  |
| `--color-bg-hover` | `#282622` | `#e7dfd0` | 清單列滑過 |  |
| `--color-bg-active` | `#34312b` | `#ddd3c0` | 清單列選取 |  |
| `--color-border` | `#302d28` | `#dcd3c2` | 裝飾性分隔線 |  |
| `--color-border-strong` | `#7d776c` | `#8b806d` | 輸入框與核取方塊外框 | 3.9 / 3.5 |
| `--color-text` | `#d6d0c4` | `#3d382f` | 內文 | 11.3 / 10.3 |
| `--color-text-heading` | `#ece6d9` | `#28241d` | 標題 | 14.0 / 13.7 |
| `--color-text-secondary` | `#aca698` | `#5f584b` | 次要資訊 | 7.2 / 6.3 |
| `--color-text-muted` | `#958f83` | `#6a6253` | 時間、提示文字 | 5.4 / 5.4 |
| `--color-accent` | `#dcb880` | `#855a22` | 焦點、今天、主要按鈕 | 9.3 / 5.4 |
| `--color-danger` | `#e0978b` | `#a0402f` | 刪除、錯誤 | 7.4 / 5.7 |
| `--color-success` | `#9fbb93` | `#4b683f` | 成功提示 | 8.3 / 5.6 |
| `--color-mark` | `#6e5832` | `#e5c78c` | 搜尋結果標示 |  |

不使用純白與純黑。選取中的列，時間與摘要改用 `--color-text-secondary`。顏色不得是唯一的訊息來源。

**搭配自訂背景**（`data-wallpaper="on"`）時，寫作區、側邊欄、卡片與對話框改用帶透明度的同色系，並以 `backdrop-filter` 模糊，次要文字與強調色也換成對比更高的值。疊色順序是：背景 → 暗度遮罩 → 半透明面板。`theme-tokens.test.ts` 以全黑與全白兩種極端背景驗算：內文與標題在任何暗度下都至少 4.5；次要文字、強調色與狀態色在預設暗度（55%）下至少 4.5。把暗度調到很低再配上刺眼的背景，次要文字可能低於這個值，這是使用者自己的選擇。

### 3.2 字型與排版

- 使用系統字型，不打包字型、不載入網路字型。介面為 Segoe UI 與微軟正黑體。
- 寫作字體有兩種：**無襯線**（預設；Segoe UI + Noto Sans TC，沒有時退回微軟正黑體）與**襯線書寫體**（Sitka Text / Georgia + Noto Serif TC，沒有時退回新細明體）。只影響篇名與內文，不影響介面。
- 字體大小：

| 選項 | 內文 | H3 / H2 / H1 | 篇名 |
| --- | --- | --- | --- |
| 小 | 15.5px | 17 / 20 / 24px | 27px |
| 中（預設） | 17px | 19 / 22 / 26px | 30px |
| 大 | 20px | 22 / 25 / 30px | 35px |

- 內文行高 1.9（襯線 1.95）、字距 0.02em、欄寬固定約 40 個中文字並隨字級變寬。標題行高 1.4、粗細 600；H4–H6 與內文同大。
- `text-autospace: normal` 讓中英文之間自動留白，只影響顯示，不改動內容。
- 中文不使用斜體字形，`*強調*` 以 `--color-text-heading` 加虛線底線表示，西文同樣處理以保持一致。
- 圖片圓角 12px、上下留 24px、不超過視窗高度的 72%；程式碼區塊首尾圓角、內距 16px。

### 3.3 間距與動態

- 間距用 4、8、12、16、24、32、48、72px。寫作區上方 72px，左右至少 48px，底部留 40vh 讓最後一行不貼底。
- 側邊欄 304px。日記以圓角 12px 的卡片呈現：1px 邊框、極淡陰影，滑過時略微浮起。視窗最小 720×520；寬度小於 900px 時側邊欄改為覆蓋在寫作區上方；搭配自訂背景時，覆蓋式側邊欄至少模糊 12px，底下的文字才不會透出來。斷點一律寫成 `(width < 900px)`：縮放 125% 等情況下寬度可能是 899.2px，`max-width: 899px` 會漏掉。
- 動畫只用於側邊欄、專注模式、鑑賞模式（180ms）、主題換色與淡入，120–200ms；`prefers-reduced-motion` 時為 0。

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
5. **Gmail 重設（選用）**：日記庫已建立。可以在這裡啟用 Gmail 驗證碼重設，或按「先跳過」，之後在設定啟用。

第 4 步確認之前離開，不會留下任何檔案。

### 4.2 解鎖

置中的密碼欄，自動取得焦點，Enter 送出。處理中停用輸入並顯示「正在解鎖…」。錯誤時顯示「密碼不正確」，保留焦點並全選。`reason: 'idle'` 時顯示「閒置了一段時間，已為你上鎖。」

次要連結：「忘記密碼」→ 重設主密碼 → 成功後直接進入主畫面。「開啟其他日記庫」→ 資料夾選擇器。

重設主密碼有兩種方式：

- **離線恢復金鑰**：輸入恢復金鑰與新密碼兩次。永遠可用。
- **Gmail 驗證碼**：已啟用時預設顯示。按「寄送驗證碼」→ 點信中的「點此重設主密碼」，或手動輸入 6 位數 → 輸入新密碼兩次。畫面顯示剩餘時間與重新寄送的倒數。

點擊信中的 `nocturne://reset-password?code=<6 位數>` 時，已開啟的視窗會移到最前面，不會多開一個。接著依狀態處理：

| 狀態 | 行為 |
| --- | --- |
| 鎖定，且有等待輸入的驗證碼 | 開啟重設畫面、帶入驗證碼、游標移到新密碼欄。**絕不自動送出**，已輸入的新密碼也不會清掉 |
| 鎖定，但沒有寄過、已過期、已用掉或已作廢 | 提示連結已失效，停在原畫面 |
| 已解鎖 | 提示連結沒有作用，8 秒後消失；寫作內容、焦點與編輯器都不變 |
| 正在建立另一個日記庫 | 忽略，避免打斷恢復金鑰的抄寫 |
| 格式不完全符合 | 忽略，不顯示任何內容 |

不論驗證碼對錯，點擊當下的反應都相同；核對只發生在送出時，並計入錯誤次數。

Gmail 設定在這台電腦解不開時（換電腦、重灌 Windows），說明原因並直接顯示離線恢復金鑰。

### 4.3 主畫面

```
┌──────────────┬─────────────────────────────────────────────┐
│ 🔍 搜尋      │ ☰                    ▣  ☆珍藏  ◱  🖼  ⋯  🔒 │
│(時間軸|珍藏|日曆)│                                          │
│ 十二月二十六日│  2026 年 12 月 26 日 · 週六 · 22:03  328 字 ●│
│ ┌22:03 冬夜 ▨┐│  冬夜                                       │
│ └摘要兩行    ┘│                                             │
│ 十二月二十五日│  今天很安靜。                               │
│ ┌23:40 …    ┐│                                             │
│ ＋ 新的一篇 ⚙│                                             │
└──────────────┴─────────────────────────────────────────────┘
```

（圖示為示意；實作使用內嵌 SVG 線條圖示，不用 emoji，也不為此新增圖示套件。）

- **解鎖後**：開啟今天最新的一篇；今天還沒寫，則顯示今天的空白稿並把游標放在內文。
- **空白稿不落檔**：第一次輸入文字或插入圖片時才呼叫 `entries.create`。只有空白字元不算內容。
- **篇首**：日期、星期與時間；右側是字數與儲存狀態。點日期可修改日期與時間，提供「改為前一天」；不能改到未來，最早到 1900 年。修改後時間軸與日曆立即重排，還沒存的文字不受影響（§6.3）。
- **字數**：中文逐字、英文逐詞計算，數字與網址各算一個；篇名、標點、圖片與 Markdown 記號不計。
- **時間軸**：依日期分組，新到舊。每篇是一張卡片：日期時間、篇名、最多兩行摘要；內文有圖片時右側顯示第一張的縮圖。沒有篇名時以摘要當標題；兩者皆無顯示「（空白）」。跨年顯示年份。超過 200 列時需虛擬化或以 `content-visibility` 確保捲動流暢。
- **珍藏**：頂列的「珍藏」按鈕或 `Ctrl+D` 切換；已珍藏時為實心星形、文字「已珍藏」與強調色，並以 `aria-pressed` 告知螢幕報讀。側邊欄「珍藏」分頁只列珍藏的日記，同樣依日期分組；沒有時顯示引導文字。時間軸、日曆與搜尋結果的卡片在時間旁有小星形。空白稿可以先珍藏，等第一次有內容時一起存檔；一直沒有內容就不留下任何東西。
- **置頂**：設定開啟後，時間軸最上方多一個「珍藏」區段，每篇標明完整日期。珍藏的日記只出現在該區段，不在下方的日期分組重複。
- **日曆**：月檢視，週日起始，可切換上下月與「回到今天」。有日記的日期有暖色圓底與圓點（一篇一點，最多三點），珍藏的改用星形；今天有微光外框。點選日期，下方列出當天各篇，並提供「在這天寫一篇」。未來日期不可新增。
- **新增**：同一天可有任意多篇。補寫過去日期時 `localDate` 為該日，時間顯示實際寫作時間。
- **刪除**：在該篇的「更多」選單。確認對話框寫明「刪除後無法復原。只用在這篇的圖片也會一併刪除。」預設焦點在「取消」。刪除後切換到日期上的相鄰篇。設定「刪除前加強確認」開啟時（預設），珍藏的日記另外標明「這是你珍藏的日記」，勾選確認後才能按刪除；每次開啟都要重新勾選。
- **搜尋**：側邊欄頂端。輸入後以符合的日記取代時間軸或日曆，依日期新到舊，顯示篇數、標示關鍵字與前後文；比對篇名與內文，不分大小寫與全半形，中文任意片段皆可，空白分隔的多個詞須同時出現。輸入法組字中不查詢。點選結果與時間軸走同一個離開流程，未存妥時不會切換。存檔、新增、刪除後結果自動更新。最多列出 300 篇，篇數仍為實際總數。顯示結果期間，時間軸與日曆分頁都不是選取狀態；點任一分頁即清除搜尋並切回。在「珍藏」分頁搜尋時只找珍藏的日記，分頁維持選取，並提供「搜尋全部日記」保留關鍵字擴大範圍。
- **小視窗**：寬度小於 900px 時側邊欄是覆蓋式；選好或新增一篇後自動收合。
- **空狀態**：尚無日記、尚無珍藏、查無結果各有一幅 SVG 線條插畫與一句引導文字。
- **無法讀取的檔案**：`unreadableCount > 0` 時，側邊欄底部顯示「有 N 個檔案無法讀取，已原樣保留。」

### 4.4 專注模式

隱藏側邊欄與頂列，只留寫作區。從按鈕進入時，焦點會移到編輯器，可直接開始寫。滑鼠移到視窗頂端 48px 時淡入頂列。`Esc` 離開（輸入法組字中除外）。不寫入設定，也不切換全螢幕。上鎖與自動儲存照常。

**鑑賞模式**（有自訂背景時才有）：頂列、專注模式的懸停列或 `Ctrl+Shift+H`。介面在 180ms 內淡出，只留背景與立繪（貼齊視窗右下角），背景的暗度遮罩也一併移除。點任意處、`Esc` 或再按一次快捷鍵即恢復，游標、捲動位置與專注模式都維持原狀。輸入法組字中按快捷鍵不作用，避免打斷組字。期間介面是 `inert`，鍵盤輸入不會進入看不見的編輯器；`Ctrl+L` 上鎖仍有效。

### 4.5 設定

一個對話框，依序為：

- **外觀**：主題、寫作字體、字體大小，立即套用。
  - **自訂背景**：圖片（JPG、PNG、WebP，≤ 50 MB）或影片（MP4、WebM，≤ 500 MB）。背景暗度 0–90%（預設 55%）、模糊度 0–24px（預設 8px）、滑鼠微視差（預設關閉，位移最多 1.25%；系統設為減少動畫時停用）。
  - **角落立繪**：去背的 PNG 或 WebP，固定在寫作區右下角，不攔截滑鼠也不能選取。大小 40–160%、不透明度 10–100%。寬度小於 900px 時隱藏。
  - 滑桿拖曳時立即反映，停下 250ms 後才寫入；上鎖或關閉前會補存。
- **珍藏日記**：在時間軸置頂（預設關閉）、刪除前加強確認（預設開啟）、解鎖後預設檢視（時間軸、珍藏、日曆，預設時間軸）。前兩項立即套用；預設檢視從下次解鎖開始，不會切換目前的分頁。
- **閒置上鎖時間**：5、10、15、30、60、120 分鐘，沒有「永不」。
- **變更主密碼**。
- **Gmail 驗證碼重設密碼**：說明風險、取得應用程式密碼的步驟、寄送測試信。啟用、修改、停用都要先輸入目前主密碼；啟用時會實際登入 Gmail，失敗則不儲存。
- 日記庫路徑（唯讀，可複製）、版本。

影片靜音循環播放，視窗最小化或隱藏時暫停。檔案遺失或無法解碼時退回原本的外觀並說明，不影響寫作。上鎖畫面一律是純色背景。

外觀、珍藏設定、閒置時間與側邊欄是否展開存在 `settings.json`；哪些日記是珍藏**不在**其中，只存在加密的日記檔內。目前的分頁不寫入設定，每次解鎖都從預設檢視開始。寫不進磁碟時，這次執行仍套用新值，並在操作的那一區提示無法儲存。設定與分頁的切換都不重建編輯器，也不改變 `editorKey`。

### 4.6 儲存狀態

| 狀態 | 顯示 |
| --- | --- |
| 有未存變更或儲存中 | 「儲存中…」（延遲 300ms 才顯示，避免閃爍） |
| 已寫入磁碟 | 「已儲存」 |
| `durability: 'pending'` | 「磁碟無法寫入，持續重試中」，以警示色顯示；背景重試成功後，由 `entries:pending-writes-changed` 事件自動改為「已儲存」。上鎖後重新解鎖時，由 `entries:list` 的 `pendingEntryIds` 接續顯示 |
| `REVISION_CONFLICT` | 橫幅：「這篇在別處被更動過」，提供「把目前內容存成新的一篇」 |
| 其他錯誤 | 以警示色顯示該錯誤的文案 |

「儲存中」與「已儲存」在篇首右側以小圓點加文字低調顯示。磁碟無法寫入與其他錯誤則在頂列說明，專注模式中也會保持可見。

### 4.7 快捷鍵

| 按鍵 | 動作 |
| --- | --- |
| `Ctrl+N` | 今天新的一篇 |
| `Ctrl+L` | 立即上鎖（主行程處理） |
| `Ctrl+\` | 收合或展開側邊欄 |
| `Ctrl+Shift+F` | 專注模式 |
| `Ctrl+Shift+H` | 鑑賞模式（有自訂背景時） |
| `Ctrl+1` / `Ctrl+2` / `Ctrl+3` | 時間軸 / 日曆 / 珍藏（日曆沿用 v1 的 `Ctrl+2`，因此與分頁順序不同） |
| `Ctrl+D` | 珍藏或取消珍藏目前這篇 |
| `Ctrl+Shift+I` | 插入圖片 |
| `Ctrl+K` | 展開側邊欄並聚焦搜尋；`Esc` 先清除文字，再按一次回到編輯器 |
| `Ctrl+S` | 立即儲存 |
| `Ctrl+,` | 設定 |
| `Ctrl+B` / `Ctrl+I` | 粗體 / 強調 |

macOS 以 `Cmd` 取代 `Ctrl`。

`Ctrl+Shift+I` 在瀏覽器是開發人員工具，但正式版沒有選單，不會開啟；`npm run dev` 時由編輯器優先處理，要開 DevTools 請用 View 選單。`Ctrl+D` 與瀏覽器的「加入書籤」同義，CodeMirror 在 Windows 沒有使用。

## 5. 元件架構

```
src/main/
  index.ts                    視窗與啟動順序
  image-picker.ts             選圖對話框：路徑留在主行程，renderer 只拿一次性代號
  deep-link.ts                nocturne:// 連結的產生、解析與暫存
  appearance-store.ts         背景與立繪：選檔、檢查、複製到 userData/appearance、清理
  crypto/                     envelope.ts、keys.ts、recovery-key.ts（純函式，不碰檔案）
  vault/                      atomic-write、meta-store、vault-files、vault-location、
                              entry-repository、asset-repository、webp-inspect
  session/                    session-manager（狀態機）、vault-setup、idle-timer
  search/entry-search.ts      正規化、比對、摘錄（純函式）
  recovery/                   email-recovery-service、email-recovery-store、mail-sender、
                              otp-challenge、reset-mail（信件內容）
  settings/                   settings-store.ts、window-theme.ts
  protocol/                   asset-protocol（加密圖片）、media-protocol（背景與立繪，支援 Range）
  ipc/                        schemas.ts（zod）、register.ts
src/shared/
  markdown-text.ts            產生摘要、擷取圖片引用、搜尋用純文字、字數
  entry-moment.ts             修改日期與時間的換算
src/renderer/src/
  App.tsx
  state/                      session-store、journal-store
  screens/                    Welcome、CreateVault、VaultMissing、Unlock、ResetPassword、ResetByEmail、
                              Journal、EntryHeader
  components/                 Dialog、Button、PasswordField、NewPasswordFields、SegmentedControl、Switch、
                              Slider、EmailRecoveryPanel、MediaSettings、Wallpaper、EmptyState、
                              HighlightedText、Icon
  sidebar/                    Sidebar、Timeline、Favorites、Calendar、SearchResults、
                              EntryGroups、EntryRow、DayHeading、
                              calendar-grid.ts、use-entry-search.ts
  editor/                     EntryEditor.tsx、autosave.ts、image-import.ts、
                              live-preview/（decorations、widgets、theme）
  lib/                        dates.ts、error-messages.ts、appearance.ts
```

邊界規則：

- `crypto/`、`vault/`、`search/`、`recovery/`、`image-picker.ts`、`deep-link.ts` 與 `appearance-store.ts` 不得 import `electron`（`safeStorage` 與對話框由 `index.ts` 注入），才能用 Vitest 直接測試。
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

三種方式走同一條匯入流程，依 CRYPTO_STORAGE §7 處理，各自插入一行：

| 方式 | 插入位置 |
| --- | --- |
| 頂列「插入圖片」按鈕、「更多」選單或 `Ctrl+Shift+I`：開啟系統對話框，可選多張（最多 50） | 游標處；從未點進內文時接在文末 |
| `Ctrl+V` 貼上 | 游標處 |
| 拖曳進編輯區 | 放開的位置 |

對話框開著時若切到另一篇，圖片仍屬於按下按鈕時的那一篇。多選的順序以系統對話框回傳的為準（Windows 不保證等於點選順序）。取消不改變任何內容。關閉對話框後焦點回到內文；正在寫篇名時則不移動。

處理期間在該位置顯示佔位 widget，不寫入 Markdown；其位置隨編輯映射。失敗時移除佔位並顯示原因。完成時若使用者已切換篇目，結果必須寫回原來那篇，不得插入目前這篇；原篇已刪除則捨棄，其他失敗要告知使用者。多張圖維持選取或貼上時的順序，同時最多處理 3 張以限制記憶體，並逐張寫回以免互相衝突。一批中有幾張失敗時，其餘照常插入，並列出失敗的檔名與原因。空白稿還沒存檔就離開，圖片無處可放，要告知使用者。插入時不得移動已經離開佔位處的游標，組字中則延到組字結束。

### 6.3 自動儲存

由不依賴 React 的 `AutosaveController` 負責，每篇一個實例：

- 停止輸入 800ms 後儲存，連續輸入最長每 5 秒存一次。
- 同一時間最多一個進行中的請求；期間的新變更在完成後再送，並使用回傳的 `revision` 作為下一次的 `baseRevision`。
- **珍藏與文字共用同一條佇列**：按下後立即送出，連同還沒存的文字一起寫入，並沿用同一個 `revision`，因此不會與進行中的儲存衝突。只有狀態改變時才在 `save` 帶 `starred`；背景寫回圖片等其他儲存省略它，主行程維持原狀。組字中按下時，等組字結束再送。只改了珍藏而發生衝突時，上鎖不另存新篇。
- **修改日期與時間**走同一條佇列，以 `moment`（日期與 `HH:MM`）送出，只在修改時帶入。`createdAt` 由主行程以該篇原本的時差換算，並保留原本的秒數。儲存途中再改一次時，以最後一次為準。空白稿只先記住，等第一次有內容時隨 `create` 寫入。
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
| `entries:search` | `unlocked` | 查詢字串上限 100 字；`starredOnly` 只找珍藏；回傳總篇數與每篇的摘錄、標示範圍（字元位置，不是 HTML） |
| `email-recovery:get-status` | 任何 | 狀態、遮罩後的地址、驗證碼剩餘秒數、可重寄秒數。不含驗證碼與憑證 |
| `email-recovery:send-test` | `unlocked` | 使用輸入中或已儲存的憑證。`EMAIL_AUTH_FAILED`、`EMAIL_SEND_FAILED`、`BUSY` |
| `email-recovery:enable` / `disable` | `unlocked` | 需要目前主密碼。`WRONG_PASSWORD`、`EMAIL_RECOVERY_UNAVAILABLE`、`EMAIL_AUTH_FAILED` |
| `email-recovery:request-code` | `locked` | `OTP_COOLDOWN`、`EMAIL_RECOVERY_NOT_CONFIGURED`、`EMAIL_RECOVERY_UNAVAILABLE` |
| `email-recovery:reset-password` | `locked` | `OTP_INCORRECT`、`OTP_EXPIRED`、`OTP_LOCKED`、`WEAK_PASSWORD` |
| `email-recovery:take-reset-link` | 任何 | 取走最近一次點擊的重設連結，只能取一次。`ready` 時附上連結中的驗證碼（未經核對），否則為 `expired`、`unlocked` 或 `null` |
| `assets:import-image` | `unlocked` | `IMAGE_INVALID`、`IMAGE_TOO_LARGE` |
| `assets:pick-images` | `unlocked` | 開啟選圖對話框，依選取順序回傳 `{ pickId, name }`；取消為空陣列。不含路徑，也不接受任何參數。`IMAGE_TOO_MANY`、`BUSY` |
| `assets:read-picked-image` | `unlocked` | 以 `pickId` 讀出原始位元組，單次使用，上鎖後失效。`NOT_FOUND`、`IMAGE_UNSUPPORTED`、`IMAGE_TOO_LARGE`、`IMAGE_UNREADABLE` |
| `settings:get` / `update` | 任何 | 未知欄位或選項外的值回傳 `INVALID_INPUT`；背景與立繪的檔名不能由此修改 |
| `appearance:choose-media` | `unlocked` | 只接受 `slot`（`wallpaper` 或 `portrait`），由主行程開啟對話框；取消為 `null`。`MEDIA_UNSUPPORTED`、`MEDIA_TOO_LARGE`、`MEDIA_UNREADABLE`、`BUSY` |
| `appearance:remove-media` | `unlocked` | 移除並刪除檔案 |
| `system:copy-vault-path` | `unlocked` | 主行程把目前日記庫的路徑寫入剪貼簿；不接受 renderer 提供的文字 |
| `system:open-external` | `unlocked` | 只允許 `http:`、`https:`、`mailto:` |

主行程主動送出的事件：

| 事件 | 內容 | 時機 |
| --- | --- | --- |
| `session:flush-requested` | `requestId`、`reason` | 上鎖或關閉前要求儲存草稿 |
| `entries:pending-writes-changed` | `pendingEntryIds` | 等待寫入磁碟的日記清單有變；只含 UUID |
| `email-recovery:reset-link-received` | 無 | 收到重設連結；renderer 準備好後以 `take-reset-link` 取走 |

共同規則：

- 每個 handler 先確認 `event.senderFrame` 是主視窗的主框架，再以 zod 驗證輸入。
- 例外由單一包裝函式轉為 `Result`，未預期的錯誤一律是 `INTERNAL`，不附原始訊息。
- `selectionId` 對應主行程記住的路徑，使用後或 10 分鐘後失效。`pickId` 同理，使用後或上鎖時失效。renderer 不能指定路徑。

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

| B1 | 主題、字體、字級可切換並記住；切換時編輯器 DOM、復原歷史與 `editorKey` 不變；兩個主題的文字對比都至少 4.5 | 單元 + 元件 + E2E |
| B2 | 中文片段可搜尋並標示；新增、編輯、刪除後同步；上鎖後查詢回傳 `LOCKED`；2,000 篇的查詢少於 50 毫秒 | 單元 + E2E（本機量測） |
| B3 | Gmail 重設可完成，之後新密碼與原離線恢復金鑰都有效；驗證碼 10 分鐘、單次、錯 5 次作廢、60 秒冷卻 | 單元 + 整合 + E2E（本機假 SMTP） |
| B4 | 掃描 Vault 與 `userData`，找不到 Gmail 帳號與應用程式密碼明文 | E2E |
| B5 | v1 的日記庫與設定可直接使用；啟用 Gmail 重設不改變 Vault 內任何檔案 | 整合 + E2E |
| B6 | 小於 900px 時選好一篇自動收合；磁碟恢復後自動顯示「已儲存」 | 元件 + E2E |
| B7 | 安裝版與免安裝版可啟動、解鎖、寫作與上鎖；解除安裝不刪除日記庫 | `npm run smoke:packaged` + 人工 |
| B8 | 選圖對話框可單選、多選與取消，依選取順序插入；renderer 拿不到路徑，也讀不到未選取的檔案；副檔名是圖片但內容不是時拒絕 | 單元 + 元件 + E2E |
| B9 | 打字未存時按珍藏，文字與珍藏都不遺失且沒有衝突；上鎖、重開、磁碟暫時拔除後保留；磁碟上沒有珍藏清單的明文 | 單元 + 整合 + E2E |
| B10 | 珍藏分頁、搜尋、置頂、刪除確認與預設檢視依設定運作；切換時編輯器 DOM 與 `editorKey` 不變；v1 與 v2.0 的日記庫、設定可直接使用 | 整合 + 元件 + E2E |
| B11 | 重設連結喚醒既有視窗並帶入驗證碼，絕不自動送出；已解鎖、已失效與格式不符時不改變任何狀態；信件同時有 HTML 與純文字 | 單元 + 元件 + E2E |
| B12 | 修改日期與時間不遺失未存草稿，時間軸與日曆立即重排；字數忽略 Markdown 記號 | 單元 + 整合 + 元件 + E2E |
| B13 | 卡片縮圖經由 `nocturne-asset` 載入，上鎖後 DOM 與協定都拿不到 | 整合 + E2E |
| B14 | 背景、立繪與滑桿設定可更換、移除並在重開後保留；鑑賞模式與所有切換都不重建編輯器；上鎖畫面不顯示背景與立繪 | 元件 + E2E |
| B15 | `nocturne-media` 只提供使用中的檔案；路徑穿越、其他檔名一律 404，鎖定時 403；支援 Range | 單元 + E2E |
| B16 | v2.0.0 覆蓋升級到 v2.1.0 後，設定與日記都保留；解除安裝後沒有殘留的連結註冊 | 人工（隔離識別的安裝程式） |

安全不變量 S1–S10（CRYPTO_STORAGE §6.4）同為驗收標準。

## 9. 圖示與 Windows 打包

圖示原稿是 `build/icon.svg`（新月與攤開的紙頁）；40px 以下改用簡化的 `build/icon-small.svg`。`npm run icons` 以 Electron 內建的 Chromium 產生 `build/icon.ico`（16、20、24、32、40、48、64、128、256px）與 `build/icon.png`。

`npm run dist` 依 `electron-builder.yml` 產生到 `release/`（不進版控）：

| 檔案 | 說明 |
| --- | --- |
| `Nocturne-Setup-2.1.0.exe` | NSIS 安裝程式：可選資料夾，建立桌面與開始功能表捷徑，附解除安裝 |
| `Nocturne-Portable-2.1.0.exe` | 免安裝版：每次啟動解壓到各自的暫存資料夾，結束後刪除 |

- 兩者與原始碼版共用 `%APPDATA%\Nocturne` 的設定；同一份設定同時只能開一個視窗。
- **解除安裝與升級只刪除程式自己的檔案**（`build/installer.nsh`）。electron-builder 預設會刪掉整個安裝資料夾，日記庫若放在裡面會一起消失。升級 Electron 後若多出新檔案，`tests/unit/installer-files.test.ts` 會失敗，提醒補進該清單。App 也不允許在安裝資料夾內建立新日記庫，既有的仍可開啟。
- **`nocturne://` 註冊**：electron-builder 的 `protocols` 只對 macOS、Linux 與 AppX 有作用，NSIS 必須在 `installer.nsh` 自行寫入 `Software\Classes\nocturne`。解除安裝時，只有開啟指令仍指向這份安裝才刪除。安裝版每次啟動會重新註冊；免安裝版只在執行期間註冊；結束時若原本有安裝版就還原給它，否則移除。開發模式與帶有 `--user-data-dir` 的執行個體一律不註冊。
- 免安裝版啟動時沒有畫面提示：首次因防毒掃描約 15–20 秒，之後約 5–7 秒。這是自解壓格式的特性。
- 免安裝版不可共用固定的解壓資料夾，否則重複開啟時會刪掉執行中那份的檔案。
- Electron fuses：關閉 `RunAsNode`、`NODE_OPTIONS`、`--inspect`，只從 `app.asar` 載入並驗證完整性。因此 Playwright 的 `_electron` 不能驅動正式版，`npm run smoke:packaged -- <exe>` 改用 Chromium 的 CDP。
- 沒有程式碼簽章，首次執行時 Windows SmartScreen 會警告。
