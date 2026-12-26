import { mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron, expect, type ElectronApplication, type Page } from '@playwright/test';

export interface Launched {
  app: ElectronApplication;
  page: Page;
  errors: string[];
}

export const PASSWORD = 'v21-pass-01';

export async function launch(root: string, extraArgs: string[] = []): Promise<Launched> {
  const app = await _electron.launch({
    args: ['.', `--user-data-dir=${join(root, 'user-data')}`, ...extraArgs],
  });
  // 任何測試都不得碰使用者真正的剪貼簿
  await app.evaluate(({ clipboard }) => {
    clipboard.writeText = (() => {}) as never;
  });
  const page = await app.firstWindow();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  return { app, page, errors };
}

/** 之後每次開啟系統對話框都直接回傳這些路徑；空陣列代表按下取消。同時記下收到的選項。 */
export async function stubDialog(app: ElectronApplication, filePaths: string[]): Promise<void> {
  await app.evaluate(({ dialog }, paths) => {
    dialog.showOpenDialog = (async (_window: unknown, options: unknown) => {
      (globalThis as Record<string, unknown>)['lastDialogOptions'] = options;
      return { canceled: paths.length === 0, filePaths: paths };
    }) as never;
  }, filePaths);
}

export async function createVault({ app, page }: Launched, vaultDir: string): Promise<string> {
  await mkdir(vaultDir, { recursive: true });
  await stubDialog(app, [vaultDir]);
  await page.getByRole('button', { name: '建立新的日記庫' }).click();
  await page.getByRole('button', { name: '下一步' }).click();
  await page.getByLabel('主密碼', { exact: true }).fill(PASSWORD);
  await page.getByLabel('再次輸入主密碼', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: '下一步' }).click();
  const recoveryKey = (await page.getByTestId('recovery-key-display').textContent())!.trim();
  await page.getByRole('button', { name: '我已抄寫，下一步' }).click();
  const label = (await page.locator('label[for="confirm-group-input"]').textContent())!;
  const group = Number(/第\s*(\d+)\s*組/.exec(label)![1]);
  await page.locator('#confirm-group-input').fill(recoveryKey.split('-')[group - 1]!);
  await page.getByRole('checkbox').check();
  await page.getByRole('button', { name: '建立日記庫' }).click();
  await page.getByRole('button', { name: '先跳過' }).click();
  await expect(page.getByLabel('篇名')).toBeVisible();
  return recoveryKey;
}

export async function writeEntry(page: Page, title: string, body: string): Promise<void> {
  await page.getByLabel('篇名').fill(title);
  await page.locator('.cm-content').click();
  await page.keyboard.insertText(body);
  await expect(page.getByText('已儲存')).toBeVisible();
}

export async function newEntry(page: Page, title: string, body: string): Promise<void> {
  await page.getByRole('button', { name: '新的一篇' }).click();
  await expect(page.getByLabel('篇名')).toHaveValue('');
  await writeEntry(page, title, body);
}

/** 上鎖快捷鍵由主行程的 before-input-event 攔截，必須送真正的輸入事件。 */
export async function lock({ app, page }: Pick<Launched, 'app' | 'page'>): Promise<void> {
  const reloaded = page.waitForEvent('load');
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0]!.webContents.sendInputEvent({
      type: 'keyDown',
      keyCode: 'L',
      modifiers: [process.platform === 'darwin' ? 'meta' : 'control'],
    });
  });
  await reloaded;
  await expect(page.getByRole('button', { name: '解鎖' })).toBeVisible();
}

export async function unlock(page: Page, password = PASSWORD): Promise<void> {
  await page.getByLabel('主密碼', { exact: true }).fill(password);
  await page.getByRole('button', { name: '解鎖' }).click();
  await expect(page.getByLabel('篇名')).toBeVisible();
}

export async function scanForPlaintext(root: string, markers: string[]): Promise<string[]> {
  const hits: string[] = [];
  for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const content = await readFile(join(entry.parentPath, entry.name));
    for (const marker of markers) {
      if ([Buffer.from(marker, 'utf8'), Buffer.from(marker, 'utf16le')].some((b) => content.includes(b))) {
        hits.push(`${marker} in ${entry.name}`);
      }
    }
  }
  return hits;
}

export async function withRoot(run: (root: string) => Promise<void>): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), 'nocturne-e2e-v21-'));
  try {
    await run(root);
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

/** 把主行程連往 smtp.gmail.com 的 DNS 與 TLS 轉到本機假 SMTP；產品程式碼本身沒有任何測試後門。 */
export async function redirectMail(app: ElectronApplication, port: number): Promise<void> {
  await app.evaluate((_electronModule, smtpPort) => {
    const tls = process.getBuiltinModule('node:tls');
    const net = process.getBuiltinModule('node:net');
    const dns = process.getBuiltinModule('node:dns');
    type Callback = (error: Error | null, addresses?: string[]) => void;
    const resolver = dns.Resolver.prototype as unknown as Record<string, unknown>;
    resolver['resolve4'] = (_host: string, cb: Callback) => cb(null, ['127.0.0.1']);
    resolver['resolve6'] = (_host: string, cb: Callback) =>
      cb(Object.assign(new Error('no data'), { code: 'ENODATA' }));
    (tls as unknown as Record<string, unknown>)['connect'] = (_options: unknown, cb: () => void) =>
      net.connect({ host: '127.0.0.1', port: smtpPort }, cb);
  }, port);
}
