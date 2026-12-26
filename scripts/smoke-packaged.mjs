// 驗證打包後的執行檔：npm run smoke:packaged -- <exe 路徑>
// 使用暫存 userData 與測試用 v1 日記庫，不碰真正的設定與日記。
// 正式版已關閉 Node 除錯入口，因此只透過 Chromium 的 CDP 操作畫面。
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { chromium } from '@playwright/test';

const exe = resolve(process.argv[2] ?? 'release/win-unpacked/Nocturne.exe');
const fixturePath = join(import.meta.dirname, '..', 'tests', 'fixtures', 'v1-vault.json');
const fixture = JSON.parse(readFileSync(fixturePath, 'utf8'));
const root = mkdtempSync(join(tmpdir(), 'nocturne-packaged-'));
const userData = join(root, 'user-data');
const vaultPath = join(root, 'vault');

for (const [name, content] of Object.entries(fixture.files)) {
  const path = join(vaultPath, name);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, Buffer.from(content, 'base64'));
}
mkdirSync(join(userData, 'appearance'), { recursive: true });
const wallpaper = { fileName: `${randomUUID()}.png`, kind: 'image' };
copyFileSync(
  join(import.meta.dirname, '..', 'build', 'icon.png'),
  join(userData, 'appearance', wallpaper.fileName),
);
writeFileSync(
  join(userData, 'settings.json'),
  JSON.stringify({ ...fixture.settings, vaultPath, wallpaper }),
);

/** 目前登錄的 nocturne:// 開啟指令；沒有註冊時為 null。 */
function readLinkCommand() {
  if (process.platform !== 'win32') return null;
  const key = 'HKCU\\Software\\Classes\\nocturne\\shell\\open\\command';
  const result = spawnSync('reg', ['query', key, '/ve'], { encoding: 'utf8' });
  return result.status === 0 ? result.stdout : null;
}
const linkBefore = readLinkCommand();

const port = await new Promise((done) => {
  const server = createServer().listen(0, '127.0.0.1', () => {
    const { port: free } = server.address();
    server.close(() => done(free));
  });
});

function check(label, condition) {
  if (!condition) throw new Error(`FAILED: ${label}`);
  console.log(`ok  ${label}`);
}

const startedAt = performance.now();
const child = spawn(exe, [`--user-data-dir=${userData}`, `--remote-debugging-port=${port}`], {
  stdio: 'ignore',
});
const exited = new Promise((done) => child.once('exit', done));
let browser = null;
let failed = false;
try {
  while (browser === null) {
    if (performance.now() - startedAt > 60_000) throw new Error('App did not start in 60 s');
    browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`).catch(() => null);
    if (browser === null) await new Promise((r) => setTimeout(r, 300));
  }
  const context = browser.contexts()[0];
  const page = context.pages()[0] ?? (await context.waitForEvent('page'));
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  const password = page.getByLabel('主密碼', { exact: true });
  await password.waitFor();
  check(`lock screen visible after ${Math.round(performance.now() - startedAt)} ms`, true);
  check('loaded from app.asar', page.url().includes('/app.asar/out/renderer/index.html'));

  await password.fill(fixture.password);
  await page.getByRole('button', { name: '解鎖' }).click();
  await page.getByLabel('篇名').waitFor();
  const listed = await page.evaluate(() => window.nocturne.entries.list());
  check('v1 vault unlocked, 2 entries readable', listed.ok && listed.value.entries.length === 2);
  const background = page.locator('.wallpaper img');
  await background.waitFor({ state: 'attached' });
  check(
    'wallpaper protocol and glass mode',
    (await background.evaluate((el) => el.decode().then(() => el.naturalWidth > 0))) &&
      (await page.locator('html').getAttribute('data-wallpaper')) === 'on',
  );

  await page.getByRole('button', { name: '新的一篇' }).click();
  await page.getByLabel('篇名').fill('打包驗證');
  await page.locator('.cm-content').click();
  await page.keyboard.insertText('安裝版也能寫日記');
  await page.getByText('已儲存').waitFor();
  const found = await page.evaluate(() => window.nocturne.entries.search('也能寫'));
  check('autosave and search', found.ok && found.value.total === 1);
  const recovery = await page.evaluate(() => window.nocturne.emailRecovery.getStatus());
  check('DPAPI available', recovery.ok && recovery.value.protectionAvailable);
  const image = await page.evaluate(async () => {
    const canvas = new OffscreenCanvas(32, 32);
    canvas.getContext('2d').fillRect(0, 0, 32, 32);
    const blob = await canvas.convertToBlob({ type: 'image/webp' });
    const res = await window.nocturne.assets.importImage({
      webp: new Uint8Array(await blob.arrayBuffer()),
      width: 32,
      height: 32,
    });
    if (!res.ok) return false;
    const img = new Image();
    img.src = res.value.url;
    return img.decode().then(() => true, () => false);
  });
  check('encrypted image protocol', image);

  await page.getByRole('button', { name: '上鎖' }).click();
  await password.waitFor();
  check('locked', (await page.evaluate(() => window.nocturne.entries.list())).ok === false);
  check('no wallpaper on lock screen', (await page.locator('.wallpaper').count()) === 0);

  // 相同設定資料夾再啟動一次：應轉交連結後立刻結束，不開第二個視窗
  const second = spawn(exe, [`--user-data-dir=${userData}`, 'nocturne://reset-password?code=123456'], {
    stdio: 'ignore',
  });
  await new Promise((done) => second.once('exit', done));
  await page.getByText('這個重設連結已經失效').waitFor();
  check('reset link forwarded to the running window', context.pages().length === 1);
  check('test run leaves nocturne:// registration untouched', readLinkCommand() === linkBefore);
  check('no renderer errors', errors.length === 0);
  const leftovers = readdirSync(join(vaultPath, 'entries')).filter((f) => !f.endsWith('.enc'));
  check('entries folder contains only ciphertext', leftovers.length === 0);
} catch (error) {
  failed = true;
  console.error(error);
} finally {
  if (browser !== null) {
    const cdp = await browser.newBrowserCDPSession().catch(() => null);
    await cdp?.send('Browser.close').catch(() => undefined);
    await browser.close().catch(() => undefined);
  }
  const closed = await Promise.race([
    exited.then((code) => `exit ${code}`),
    new Promise((r) => setTimeout(() => r(null), 15_000)),
  ]);
  if (closed === null) {
    failed = true;
    console.error('App did not exit; terminating the process tree started by this script');
    spawnSync('taskkill', ['/pid', String(child.pid), '/t', '/f']);
  } else {
    console.log(`ok  closed (${closed})`);
  }
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
}
process.exit(failed ? 1 : 0);
