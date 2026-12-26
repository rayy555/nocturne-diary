import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron, type ElectronApplication, type Page } from '@playwright/test';

export interface LaunchedApp {
  app: ElectronApplication;
  page: Page;
  /** 本次測試專用的暫存根目錄；userData 與測試 Vault 都放這裡。 */
  root: string;
  close(): Promise<void>;
}

/** 以全新的 userData 啟動 build 後的 App，絕不碰使用者真正的設定與 Vault。 */
export async function launchApp(): Promise<LaunchedApp> {
  const root = await mkdtemp(join(tmpdir(), 'nocturne-e2e-'));
  const app = await _electron.launch({ args: ['.', `--user-data-dir=${join(root, 'user-data')}`] });
  const page = await app.firstWindow();
  return {
    app,
    page,
    root,
    async close() {
      await app.close();
      await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    },
  };
}
