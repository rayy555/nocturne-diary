import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { launchApp } from './launch';

test('視窗以安全設定啟動，且只暴露 window.nocturne', async () => {
  const { app, page, root, close } = await launchApp();
  try {
    await expect(page).toHaveTitle('Nocturne');

    // 隔離 userData 是其他 E2E 不會動到真實 Vault 的前提。
    expect(await app.evaluate(({ app: a }) => a.getPath('userData'))).toBe(join(root, 'user-data'));

    const exposed = await page.evaluate(() => {
      const g = globalThis as unknown as Record<string, unknown>;
      return {
        api: Object.keys(g['nocturne'] as object).sort(),
        require: typeof g['require'],
        process: typeof g['process'],
      };
    });
    expect(exposed.api).toEqual([
      'appearance',
      'assets',
      'emailRecovery',
      'entries',
      'session',
      'settings',
      'system',
      'vault',
    ]);
    expect(exposed.require).toBe('undefined');
    expect(exposed.process).toBe('undefined');

    // 記憶體 session：Chromium 沒有可寫入快取的路徑。
    const storagePath = await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0]?.webContents.session.getStoragePath(),
    );
    expect(storagePath).toBeNull();

    // 以 violation 事件判定，避免把單純的 DNS 失敗誤認為 CSP 生效。
    const violated = await page.evaluate(
      () =>
        new Promise<string>((resolve) => {
          document.addEventListener('securitypolicyviolation', (e) => resolve(e.effectiveDirective));
          fetch('https://example.invalid/').catch(() => setTimeout(() => resolve('none'), 1000));
        }),
    );
    expect(violated).toBe('connect-src');
    await expect(page.locator('meta[http-equiv="Content-Security-Policy"]')).toHaveCount(1);
  } finally {
    await close();
  }
});
