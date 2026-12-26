import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { _electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { extractCode, startFakeSmtp } from '../helpers/fake-smtp';

const APP_PASSWORD = 'qwer tyui opas dfgh';
const EMAIL = 'night.writer@gmail.com';

interface Launched {
  app: ElectronApplication;
  page: Page;
  errors: string[];
}

async function launch(root: string): Promise<Launched> {
  const app = await _electron.launch({ args: ['.', `--user-data-dir=${join(root, 'user-data')}`] });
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

/** 把主行程連往 smtp.gmail.com 的 DNS 與 TLS 轉到本機假 SMTP；產品程式碼本身沒有任何測試後門。 */
async function redirectMail(app: ElectronApplication, port: number): Promise<void> {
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

async function fillCreateWizard(launched: Launched, vaultDir: string, password: string): Promise<string> {
  const { app, page } = launched;
  await mkdir(vaultDir, { recursive: true });
  await app.evaluate(({ dialog }, dir) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [dir] });
  }, vaultDir);
  await page.getByRole('button', { name: '建立新的日記庫' }).click();
  await page.getByRole('button', { name: '下一步' }).click();
  await page.getByLabel('主密碼', { exact: true }).fill(password);
  await page.getByLabel('再次輸入主密碼', { exact: true }).fill(password);
  await page.getByRole('button', { name: '下一步' }).click();
  const key = (await page.getByTestId('recovery-key-display').textContent())!.trim();
  await page.getByRole('button', { name: '我已抄寫，下一步' }).click();
  const label = (await page.locator('label[for="confirm-group-input"]').textContent())!;
  const group = Number(/第\s*(\d+)\s*組/.exec(label)![1]);
  await page.locator('#confirm-group-input').fill(key.split('-')[group - 1]!);
  await page.getByRole('checkbox').check();
  await page.getByRole('button', { name: '建立日記庫' }).click();
  return key;
}

async function writeEntry(page: Page, title: string, body: string): Promise<void> {
  await page.getByLabel('篇名').fill(title);
  await page.locator('.cm-content').click();
  await page.keyboard.insertText(body);
  await expect(page.getByText('已儲存')).toBeVisible();
}

/** 上鎖快捷鍵由主行程的 before-input-event 攔截，必須送真正的輸入事件。 */
async function lock({ app, page }: Pick<Launched, 'app' | 'page'>): Promise<void> {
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

async function unlock(page: Page, password: string): Promise<void> {
  await page.getByLabel('主密碼', { exact: true }).fill(password);
  await page.getByRole('button', { name: '解鎖' }).click();
  await expect(page.getByLabel('篇名')).toBeVisible();
}

async function scanForPlaintext(root: string, markers: string[]): Promise<string[]> {
  const hits: string[] = [];
  for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    const content = await readFile(path);
    for (const marker of markers) {
      const bytes = Buffer.from(marker, 'utf8');
      const forms = [
        bytes,
        Buffer.from(marker, 'utf16le'),
        Buffer.from(bytes.toString('base64').replace(/=+$/, '').slice(0, -1), 'latin1'),
      ];
      if (forms.some((form) => content.includes(form))) hits.push(`${marker} in ${path}`);
    }
  }
  return hits;
}

async function withRoot(run: (root: string) => Promise<void>): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), 'nocturne-e2e-v2-'));
  try {
    await run(root);
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

test('v2 外觀：切換主題、字體與字級不重建編輯器；上鎖、重開後保留且第一次繪製就正確', async () => {
  await withRoot(async (root) => {
    const first = await launch(root);
    const { app, page } = first;
    try {
      await fillCreateWizard(first, join(root, 'vault'), 'theme-pass-01');
      await page.getByRole('button', { name: '先跳過' }).click();
      await writeEntry(page, '外觀', '# 標題\n\n> 引用\n\n內文');
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
      const look = () =>
        page.evaluate(() => {
          const line = [...document.querySelectorAll('.cm-line')].at(-1)!;
          return {
            background: getComputedStyle(document.body).backgroundColor,
            fontSize: parseFloat(getComputedStyle(line).fontSize),
            fontFamily: getComputedStyle(line).fontFamily,
          };
        });
      const before = await look();
      const editor = await page.locator('.cm-editor').elementHandle();

      await page.keyboard.press('Control+,');
      await page.getByRole('radio', { name: '淺色' }).check({ force: true });
      await page.getByRole('radio', { name: '襯線書寫體' }).check({ force: true });
      await page.getByRole('radio', { name: '大', exact: true }).check({ force: true });
      await expect(page.locator('html')).toHaveAttribute('data-size', 'large');
      await page.getByRole('button', { name: '關閉' }).click();

      await expect.poll(async () => (await look()).background).not.toBe(before.background);
      const after = await look();
      expect(after.fontSize).toBeGreaterThan(before.fontSize);
      expect(after.fontFamily).not.toBe(before.fontFamily);
      // 同一個編輯器：DOM 節點沒有重建，還能用 Ctrl+Z 復原
      expect(await editor!.evaluate((el) => el === document.querySelector('.cm-editor'))).toBe(true);
      await page.locator('.cm-content').click();
      await page.keyboard.press('Control+z');
      await expect(page.locator('.cm-content')).not.toContainText('內文');
      await page.keyboard.press('Control+y');
      await expect(page.locator('.cm-content')).toContainText('內文');
      expect(await app.evaluate(({ nativeTheme }) => nativeTheme.themeSource)).toBe('light');

      await lock(first);
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
      expect(first.errors).toEqual([]);
    } finally {
      await app.close();
    }

    const saved = JSON.parse(await readFile(join(root, 'user-data', 'settings.json'), 'utf8'));
    expect(saved).toMatchObject({ theme: 'light', fontFamily: 'serif', fontSize: 'large' });

    const second = await launch(root);
    try {
      expect(second.page.url()).toContain('#theme=light');
      await expect(second.page.locator('html')).toHaveAttribute('data-font', 'serif');
      await expect(second.page.locator('html')).toHaveAttribute('data-theme', 'light');
    } finally {
      await second.app.close();
    }
  });
});

test('v2 搜尋：Ctrl+K、中文片段高亮、存檔同步、上鎖後無法查詢；窄視窗選擇後自動收合', async () => {
  await withRoot(async (root) => {
    const launched = await launch(root);
    const { app, page } = launched;
    try {
      await fillCreateWizard(launched, join(root, 'vault'), 'search-pass-01');
      await page.getByRole('button', { name: '先跳過' }).click();
      await writeEntry(page, '雨夜', '窗外的**雨聲**慢慢變小');
      await page.getByRole('button', { name: '新的一篇' }).click();
      await expect(page.getByLabel('篇名')).toHaveValue('');
      await writeEntry(page, '早晨', '煮了一壺咖啡');

      // 側邊欄收合時 Ctrl+K 也能展開並聚焦
      await page.keyboard.press('Control+\\');
      await page.keyboard.press('Control+k');
      const box = page.getByLabel('搜尋日記');
      await expect(box).toBeFocused();
      await page.keyboard.insertText('的雨聲慢');
      await expect(page.getByText('找到 1 篇')).toBeVisible();
      await expect(page.locator('mark')).toHaveText('的雨聲慢');
      await page.getByRole('button', { name: /雨夜/ }).click();
      await expect(page.getByLabel('篇名')).toHaveValue('雨夜');

      // 編輯後索引同步
      await box.fill('颱風');
      await expect(page.getByText('找不到符合的日記')).toBeVisible();
      await page.locator('.cm-content').click();
      await page.keyboard.press('Control+End');
      await page.keyboard.insertText('，颱風要來了');
      await expect(page.getByText('找到 1 篇')).toBeVisible();
      await box.focus();
      await page.keyboard.press('Escape');
      await expect(box).toHaveValue('');
      await page.keyboard.press('Escape');
      await expect(page.locator('.cm-content')).toBeFocused();

      // 寬度低於 900px：側邊欄覆蓋內容，選好一篇就收起，編輯器不重建
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setSize(800, 700));
      await expect.poll(() => page.evaluate(() => window.innerWidth)).toBeLessThan(900);
      await page.getByRole('button', { name: /早晨/ }).click();
      await expect(page.getByLabel('篇名')).toHaveValue('早晨');
      await expect(page.getByRole('button', { name: '展開側邊欄' })).toBeVisible();

      await lock(launched);
      const locked = await page.evaluate(() => window.nocturne.entries.search('雨'));
      expect(locked).toMatchObject({ ok: false, error: { code: 'LOCKED' } });
      expect(launched.errors).toEqual([]);
    } finally {
      await app.close();
    }
    // 等 App 完全關閉再掃描，才不會因檔案被鎖住而漏掃
    expect(await scanForPlaintext(root, ['雨聲', '颱風', '咖啡', '的雨聲慢'])).toEqual([]);
  });
});

test('v2 Gmail 重設：建立時啟用 → 測試信 → 上鎖 → 錯誤碼 → 重設；離線金鑰仍有效；磁碟無憑證明文', async () => {
  const smtp = await startFakeSmtp();
  try {
    await withRoot(async (root) => {
      const vaultDir = join(root, 'vault');
      let recoveryKey = '';
      let code = '';
      const first = await launch(root);
      try {
        const { page } = first;
        await redirectMail(first.app, smtp.port);
        recoveryKey = await fillCreateWizard(first, vaultDir, 'gmail-pass-01');

        await page.getByLabel('Gmail 帳號').fill(EMAIL);
        await page.getByLabel('應用程式密碼（16 碼）').fill(APP_PASSWORD);
        await page.getByRole('button', { name: '寄送測試信' }).click();
        await expect(page.getByText(/已寄出測試信/)).toBeVisible();
        expect(smtp.messages).toHaveLength(1);

        // 主密碼不對時不得啟用
        await page.getByLabel('輸入主密碼以確認').fill('not-the-password');
        await page.getByRole('button', { name: '啟用', exact: true }).click();
        await expect(page.getByRole('alert')).toBeVisible();
        await page.getByLabel('輸入主密碼以確認').fill('gmail-pass-01');
        await page.getByRole('button', { name: '啟用', exact: true }).click();
        await expect(page.getByText(/已啟用。/)).toBeVisible();
        await page.getByRole('button', { name: '開始寫日記' }).click();
        await writeEntry(page, 'GMAILTITLE', 'GMAILBODY 秘密內容');
        await lock(first);
        expect(first.errors).toEqual([]);
      } finally {
        await first.app.close();
      }

      // App 關閉、設定仍啟用時掃描全部檔案
      const recordDir = join(root, 'user-data', 'email-recovery');
      const secrets = [EMAIL, 'night.writer', APP_PASSWORD, APP_PASSWORD.replaceAll(' ', ''), 'GMAILBODY'];
      expect(await readdir(recordDir)).toHaveLength(1);
      expect(await scanForPlaintext(root, secrets)).toEqual([]);

      const second = await launch(root);
      try {
        const { page } = second;
        await redirectMail(second.app, smtp.port);
        await page.getByRole('button', { name: '忘記密碼' }).click();
        await page.getByRole('button', { name: '寄送驗證碼' }).click();
        await expect(page.getByLabel('6 位數驗證碼')).toBeVisible();
        code = extractCode(smtp.messages.at(-1)!.text);
        expect(smtp.messages.at(-1)!.raw).not.toContain('GMAILTITLE');

        // renderer 拿到的狀態裡沒有驗證碼，也沒有完整帳號
        const status = JSON.stringify(
          await page.evaluate(() => window.nocturne.emailRecovery.getStatus()),
        );
        expect(status).not.toContain(code);
        expect(status).not.toContain(EMAIL);

        const wrong = code === '000000' ? '111111' : '000000';
        await page.getByLabel('6 位數驗證碼').fill(wrong);
        await page.getByLabel('新主密碼', { exact: true }).fill('gmail-pass-02');
        await page.getByLabel('再次輸入新主密碼', { exact: true }).fill('gmail-pass-02');
        await page.getByRole('button', { name: '重設密碼並解鎖' }).click();
        await expect(page.getByRole('alert')).toContainText('驗證碼不正確');
        await page.getByLabel('6 位數驗證碼').fill(code);
        await page.getByRole('button', { name: '重設密碼並解鎖' }).click();
        await expect(page.getByLabel('篇名')).toHaveValue('GMAILTITLE');

        // 舊密碼失效、新密碼有效、離線恢復金鑰不受影響
        await lock(second);
        await page.getByLabel('主密碼', { exact: true }).fill('gmail-pass-01');
        await page.getByRole('button', { name: '解鎖' }).click();
        await expect(page.getByText('密碼不正確')).toBeVisible();
        await unlock(page, 'gmail-pass-02');
        await lock(second);
        await page.getByRole('button', { name: '忘記密碼' }).click();
        await page.getByRole('radio', { name: '離線恢復金鑰' }).check({ force: true });
        await page.locator('#recovery-key-input').fill(recoveryKey);
        await page.getByLabel('新主密碼', { exact: true }).fill('gmail-pass-03');
        await page.getByLabel('再次輸入新主密碼', { exact: true }).fill('gmail-pass-03');
        await page.getByRole('button', { name: '重設密碼並解鎖' }).click();
        await expect(page.getByLabel('篇名')).toHaveValue('GMAILTITLE');

        // 複製路徑由主行程寫入剪貼簿（測試以替身攔截，不碰真正的剪貼簿）
        await second.app.evaluate(({ clipboard }) => {
          clipboard.writeText = ((text: string) => {
            (globalThis as Record<string, unknown>)['copiedPath'] = text;
          }) as never;
        });
        await page.keyboard.press('Control+,');
        await page.getByRole('button', { name: '複製日記庫路徑' }).click();
        await expect(page.getByRole('button', { name: '已複製日記庫路徑' })).toBeVisible();
        expect(
          await second.app.evaluate(() => (globalThis as Record<string, unknown>)['copiedPath']),
        ).toMatch(/vault$/);
        await page.keyboard.press('Escape');

        // 停用要先驗證主密碼，並刪除本機設定檔
        await page.keyboard.press('Control+,');
        await page.getByRole('button', { name: '停用', exact: true }).click();
        await page.getByLabel('輸入主密碼以確認').fill('gmail-pass-03');
        await page.getByRole('button', { name: '停用', exact: true }).click();
        await expect(page.getByText(/已停用/)).toBeVisible();
        expect(await readdir(recordDir)).toHaveLength(0);
      } finally {
        await second.app.close();
      }
      expect(await scanForPlaintext(root, secrets)).toEqual([]);
      // 6 碼數字可能剛好出現在隨機密文中，因此只檢查可讀的設定檔
      const settings = await readFile(join(root, 'user-data', 'settings.json'), 'utf8');
      expect(settings).not.toContain(code);
      expect(smtp.logins.every((l) => l.user === EMAIL)).toBe(true);
    });
  } finally {
    await smtp.close();
  }
});

test('v2 相容：直接開啟 v1 日記庫與設定；換電腦（設定檔解不開）時引導使用離線金鑰', async () => {
  const fixture = JSON.parse(
    await readFile(new URL('../fixtures/v1-vault.json', import.meta.url), 'utf8'),
  ) as {
    password: string;
    recoveryKey: string;
    settings: Record<string, unknown>;
    files: Record<string, string>;
  };
  await withRoot(async (root) => {
    const vaultDir = join(root, 'v1-vault');
    for (const [name, content] of Object.entries(fixture.files)) {
      const path = join(vaultDir, name);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, Buffer.from(content, 'base64'));
    }
    const meta = JSON.parse(await readFile(join(vaultDir, 'vault.meta.json'), 'utf8'));
    const userData = join(root, 'user-data');
    await mkdir(join(userData, 'email-recovery'), { recursive: true });
    await writeFile(
      join(userData, 'settings.json'),
      JSON.stringify({ ...fixture.settings, vaultPath: vaultDir }),
    );
    // 模擬從別台電腦複製過來的設定檔：格式正確，但這台電腦的 DPAPI 解不開
    const zeros = (n: number) => Buffer.alloc(n).toString('base64');
    await writeFile(
      join(userData, 'email-recovery', `${meta.vaultId}.json`),
      JSON.stringify({
        format: 'nocturne-email-recovery',
        version: 1,
        vaultId: meta.vaultId,
        wrappedDek: { iv: zeros(12), ciphertext: zeros(32), tag: zeros(16) },
        sealed: zeros(256),
        updatedAt: new Date().toISOString(),
      }),
    );

    const { app, page } = await launch(root);
    try {
      await unlock(page, fixture.password);
      const total = await page.evaluate(async () => {
        const list = await window.nocturne.entries.list();
        return list.ok ? [list.value.entries.length, list.value.unreadableCount] : null;
      });
      expect(total).toEqual([2, 0]);
      await page.keyboard.press('Control+,');
      await expect(page.getByText(/這台電腦解不開先前儲存的 Gmail 設定/)).toBeVisible();
      await page.keyboard.press('Escape');

      await lock({ app, page });
      await page.getByRole('button', { name: '忘記密碼' }).click();
      await expect(page.getByText(/解不開/)).toBeVisible();
      await page.locator('#recovery-key-input').fill(fixture.recoveryKey);
      await page.getByLabel('新主密碼', { exact: true }).fill('v2-new-pass');
      await page.getByLabel('再次輸入新主密碼', { exact: true }).fill('v2-new-pass');
      await page.getByRole('button', { name: '重設密碼並解鎖' }).click();
      await expect(page.getByLabel('篇名')).toBeVisible();
    } finally {
      await app.close();
    }
  });
});

test('v2 磁碟恢復：寫入失敗時提示重試，恢復後畫面自動改為已儲存', async () => {
  test.setTimeout(120_000);
  await withRoot(async (root) => {
    const launched = await launch(root);
    const { app, page } = launched;
    const vaultDir = join(root, 'vault');
    try {
      await fillCreateWizard(launched, vaultDir, 'disk-pass-01');
      await page.getByRole('button', { name: '先跳過' }).click();
      await writeEntry(page, '第一版', '內容');

      // 以同名檔案佔住 entries 目錄，讓原子寫入失敗，等同硬碟暫時離線
      const entries = join(vaultDir, 'entries');
      const { rename } = await import('node:fs/promises');
      await expect(async () => rename(entries, `${entries}-offline`)).toPass({ timeout: 5_000 });
      await writeFile(entries, '');
      await page.getByLabel('篇名').fill('離線時寫的');
      await expect(page.getByText('磁碟無法寫入，持續重試中')).toBeVisible({ timeout: 10_000 });

      await rm(entries);
      await rename(`${entries}-offline`, entries);
      await expect(page.getByText('已儲存')).toBeVisible({ timeout: 45_000 });
      await lock({ app, page });
      await unlock(page, 'disk-pass-01');
      await expect(page.getByLabel('篇名')).toHaveValue('離線時寫的');

      // 尚未寫入就上鎖再解鎖：不得誤顯示已儲存。以同名資料夾讓這一篇寫不進去，日記庫其餘部分正常
      const name = (await readdir(entries)).find((f) => f.endsWith('.enc'))!;
      await rm(join(entries, name));
      await mkdir(join(entries, name, 'blocked'), { recursive: true });
      await page.getByLabel('篇名').fill('上鎖前還沒寫入');
      const warning = page.getByText('磁碟無法寫入，持續重試中');
      await expect(warning).toBeVisible({ timeout: 10_000 });
      await lock({ app, page });
      await unlock(page, 'disk-pass-01');
      await expect(page.getByLabel('篇名')).toHaveValue('上鎖前還沒寫入');
      await expect(warning).toBeVisible();
      await rm(join(entries, name), { recursive: true });
      await expect(page.getByText('已儲存')).toBeVisible({ timeout: 45_000 });
    } finally {
      await app.close();
    }
  });
});
