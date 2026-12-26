import { defineConfig } from '@playwright/test';

// 直接驅動 Electron，不需要 `playwright install` 下載瀏覽器。
export default defineConfig({
  testDir: 'tests/e2e',
  timeout: 60_000,
  // 每個測試各自使用獨立的 userData 與暫存 Vault，但同時開太多 Electron 會互搶焦點。
  workers: 2,
  fullyParallel: true,
  reporter: [['list']],
  // 失敗時也不錄 trace / 截圖：避免測試之外的真實日記畫面被寫到磁碟。
  use: { trace: 'off', screenshot: 'off', video: 'off' },
});
