import { spawn } from 'node:child_process';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { extractCode, startFakeSmtp } from '../helpers/fake-smtp';
import {
  createVault,
  launch,
  lock,
  newEntry,
  PASSWORD,
  redirectMail,
  scanForPlaintext,
  stubDialog,
  unlock,
  withRoot,
  writeEntry,
} from './journal-helpers';

const ELECTRON = createRequire(import.meta.url)('electron') as unknown as string;

/** 模擬 Windows 開啟連結：以相同的 userData 再啟動一次執行檔，並帶上網址。回傳它的結束代碼。 */
function openLink(root: string, url: string): Promise<number | null> {
  const child = spawn(ELECTRON, ['.', `--user-data-dir=${join(root, 'user-data')}`, url], { stdio: 'ignore' });
  return new Promise((resolve, reject) => {
    child.once('exit', resolve);
    child.once('error', reject);
  });
}

const windowState = (app: ElectronApplication) =>
  app.evaluate(({ BrowserWindow }) => {
    const windows = BrowserWindow.getAllWindows();
    return { count: windows.length, minimized: windows[0]!.isMinimized(), visible: windows[0]!.isVisible() };
  });

/** 以真正的 Chromium 編碼測試用的圖片與影片，避免把二進位檔放進版本庫。 */
async function makeMedia(page: Page, dir: string): Promise<Record<'image' | 'portrait' | 'webm' | 'mp4', string>> {
  const encoded = await page.evaluate(async () => {
    const draw = (width: number, height: number, color: string) => {
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d')!;
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, width, height);
      return { canvas, ctx };
    };
    const toBytes = async (blob: Blob) => [...new Uint8Array(await blob.arrayBuffer())];
    const still = async (width: number, height: number, color: string) =>
      toBytes(await new Promise<Blob>((r) => draw(width, height, color).canvas.toBlob((b) => r(b!), 'image/png')));
    // 每個行程第一次錄影時編碼器還沒就緒，可能得到空檔，重錄即可
    const record = async (mimeType: string, attempts = 4): Promise<number[]> => {
      const { canvas, ctx } = draw(160, 90, 'teal');
      const recorder = new MediaRecorder(canvas.captureStream(20), { mimeType });
      const chunks: Blob[] = [];
      recorder.ondataavailable = (e) => chunks.push(e.data);
      const stopped = new Promise((r) => { recorder.onstop = r; });
      recorder.start(100);
      for (let i = 0; i < 12; i++) {
        ctx.fillStyle = `hsl(${i * 30} 80% 50%)`;
        ctx.fillRect(0, 0, 160, 90);
        await new Promise((r) => setTimeout(r, 60));
      }
      recorder.stop();
      await stopped;
      const bytes = await toBytes(new Blob(chunks));
      if (bytes.length > 1_000) return bytes;
      if (attempts === 1) throw new Error(`Cannot record ${mimeType}`);
      return record(mimeType, attempts - 1);
    };
    return {
      image: await still(1600, 900, 'purple'),
      portrait: await still(200, 400, 'pink'),
      webm: await record('video/webm;codecs=vp9'),
      mp4: await record('video/mp4;codecs=vp9'),
    };
  });
  await mkdir(dir, { recursive: true });
  const names = { image: '秘密桌布.png', portrait: '秘密立繪.png', webm: '秘密影片.webm', mp4: '秘密影片.mp4' };
  const paths = {} as Record<keyof typeof names, string>;
  for (const key of Object.keys(names) as Array<keyof typeof names>) {
    paths[key] = join(dir, names[key]);
    await writeFile(paths[key], Buffer.from(encoded[key]));
  }
  return paths;
}

const canLoad = (page: Page, url: string) =>
  page.evaluate(
    (src) =>
      new Promise<boolean>((resolve) => {
        const img = new Image();
        img.onload = () => resolve(true);
        img.onerror = () => resolve(false);
        img.src = src;
      }),
    url,
  );

/** 在主行程以同一個 session 直接請求協定，取得狀態碼。 */
const statusOf = (app: ElectronApplication, urls: string[], range?: string) =>
  app.evaluate(
    async ({ session }, input) =>
      Promise.all(
        input.urls.map(async (url) => {
          const res = await session
            .fromPartition('nocturne')
            .fetch(url, input.range ? { headers: { Range: input.range } } : {})
            .catch(() => null);
          return res?.status ?? 0;
        }),
      ),
    { urls, range },
  );

test('v2.1 重設連結：第二個執行個體轉發 → 自動帶入但不送出 → 重設；已解鎖與失效時只提示', async () => {
  const smtp = await startFakeSmtp();
  try {
    await withRoot(async (root) => {
      const launched = await launch(root);
      const { app, page } = launched;
      try {
        await redirectMail(app, smtp.port);
        await createVault(launched, join(root, 'vault'));
        const enabled = await page.evaluate(
          (password) =>
            window.nocturne.emailRecovery.enable({
              currentPassword: password,
              email: 'night.writer@gmail.com',
              appPassword: 'qwer tyui opas dfgh',
            }),
          PASSWORD,
        );
        expect(enabled.ok).toBe(true);
        await writeEntry(page, '連結測試', '寫到一半');

        // 解鎖中：不打斷寫作，未存內容與編輯器都在
        const editor = await page.locator('.cm-editor').elementHandle();
        await page.keyboard.insertText('，還沒存');
        expect(await openLink(root, 'nocturne://reset-password?code=123456')).toBe(0);
        await expect(page.getByText(/寫作內容不受影響/)).toBeVisible();
        await expect(page.locator('.cm-content')).toContainText('寫到一半，還沒存');
        expect(await editor!.evaluate((el) => el === document.querySelector('.cm-editor'))).toBe(true);
        expect((await windowState(app)).count).toBe(1);

        // 鎖定但沒有寄過驗證碼：只提示失效，停在解鎖畫面；先前解鎖時的代碼也不會留到現在
        await lock(launched);
        await expect(page.getByText(/重設連結/)).toHaveCount(0);
        await openLink(root, 'nocturne://reset-password?code=123456');
        await expect(page.getByText(/這個重設連結已經失效/)).toBeVisible();
        await expect(page.getByLabel('主密碼', { exact: true })).toBeVisible();
        await page.getByRole('button', { name: '關閉提示' }).click();

        await page.getByRole('button', { name: '忘記密碼' }).click();
        await page.getByRole('button', { name: '寄送驗證碼' }).click();
        await expect(page.getByLabel('6 位數驗證碼')).toBeVisible();
        const mail = smtp.messages.at(-1)!;
        const code = extractCode(mail.text);
        const link = /href="(nocturne:[^"]+)"/.exec(mail.html!)![1]!;
        expect(link).toBe(`nocturne://reset-password?code=${code}`);
        await page.getByRole('button', { name: '返回解鎖' }).click();

        // 格式不符的連結完全忽略，但仍喚醒視窗
        await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.minimize());
        await openLink(root, `nocturne://reset-password?code=${code}&newPassword=hacked-pass`);
        await expect.poll(async () => (await windowState(app)).minimized).toBe(false);
        await expect(page.getByLabel('6 位數驗證碼')).toHaveCount(0);

        await openLink(root, link);
        await expect(page.getByLabel('6 位數驗證碼')).toHaveValue(code);
        await expect(page.getByLabel('新主密碼', { exact: true })).toBeFocused();
        await expect(page.getByRole('button', { name: '重設密碼並解鎖' })).toBeDisabled();
        const state = await page.evaluate(() => window.nocturne.session.getState());
        expect(state.ok && state.value.status).toBe('locked');

        await page.getByLabel('新主密碼', { exact: true }).fill('from-link-02');
        await page.getByLabel('再次輸入新主密碼', { exact: true }).fill('from-link-02');
        await page.getByRole('button', { name: '重設密碼並解鎖' }).click();
        await expect(page.locator('.cm-content')).toContainText('寫到一半，還沒存');

        // 單次使用：同一個連結不能再用
        await lock(launched);
        await openLink(root, link);
        await expect(page.getByText(/這個重設連結已經失效/)).toBeVisible();
        await unlock(page, 'from-link-02');
        expect(launched.errors).toEqual([]);

        const settings = await readFile(join(root, 'user-data', 'settings.json'), 'utf8');
        expect(settings).not.toContain(code);
      } finally {
        await app.close();
      }
      expect(await scanForPlaintext(root, ['reset-password?code='])).toEqual([]);

      // 冷啟動帶入的連結：驗證碼只存在寄出時的那次執行，因此一定失效
      const cold = await launch(root, ['nocturne://reset-password?code=123456']);
      try {
        await expect(cold.page.getByText(/這個重設連結已經失效/)).toBeVisible();
        await expect(cold.page.getByRole('button', { name: '解鎖' })).toBeVisible();
      } finally {
        await cold.app.close();
      }
    });
  } finally {
    await smtp.close();
  }
});

test('v2.1 篇首日期：未存草稿不遺失，時間軸與日曆重排；縮圖加密載入且上鎖即清；重開後保留', async () => {
  await withRoot(async (root) => {
    const launched = await launch(root);
    const { app, page } = launched;
    let yesterday = '';
    try {
      await createVault(launched, join(root, 'vault'));
      await writeEntry(page, '過午夜才寫', '昨天發生的事');
      await newEntry(page, '今天的事', '早安');
      const rows = page.getByRole('list', { name: '日記時間軸' }).getByRole('listitem');
      await expect(rows).toHaveCount(2);
      await rows.filter({ hasText: '過午夜才寫' }).getByRole('button').click();
      await expect(page.getByLabel('篇名')).toHaveValue('過午夜才寫');

      const editor = await page.locator('.cm-editor').elementHandle();
      await page.locator('.cm-content').click();
      await page.keyboard.press('Control+End');
      await page.keyboard.insertText('，這句還沒存');
      await page.getByTitle('修改日期與時間').click();
      await page.getByRole('button', { name: '改為前一天' }).click();
      yesterday = await page.getByLabel('日期', { exact: true }).inputValue();
      await page.getByLabel('時間', { exact: true }).fill('23:50');
      await page.getByRole('button', { name: '套用' }).click();
      const [year, month, day] = yesterday.split('-').map(Number);
      await expect(page.getByTitle('修改日期與時間')).toHaveText(
        new RegExp(`^${year} 年 ${month} 月 ${day} 日 · 週. · 23:50$`),
      );
      await expect(page.getByText('已儲存')).toBeVisible();
      await expect(rows.first()).toContainText('今天的事');
      await expect(rows.last()).toContainText('昨天發生的事，這句還沒存');
      expect(await editor!.evaluate((el) => el === document.querySelector('.cm-editor'))).toBe(true);
      await expect(page.getByText(/^\d+ 字$/)).toHaveText('11 字');

      // 日曆同步更新
      await page.getByRole('tab', { name: '日曆' }).click();
      if (new Date(yesterday).getMonth() !== new Date().getMonth()) {
        await page.getByRole('button', { name: '上個月' }).click();
      }
      await page.getByRole('button', { name: `${yesterday}（有日記）` }).click();
      await expect(page.getByRole('list', { name: '當日日記' }).getByRole('listitem')).toHaveCount(1);
      await expect(page.getByRole('list', { name: '當日日記' })).toContainText('過午夜才寫');

      // 縮圖：由 nocturne-asset 解密，上鎖後 DOM 與協定都拿不到
      const media = await makeMedia(page, join(root, 'source'));
      await stubDialog(app, [media.image]);
      await page.getByRole('button', { name: '插入圖片' }).click();
      const thumb = page.locator('.timeline-item__thumb');
      await expect.poll(() => thumb.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBe(1600);
      const src = (await thumb.getAttribute('src'))!;
      expect(src).toMatch(/^nocturne-asset:\/\/image\/[0-9a-f-]{36}$/);
      expect(await canLoad(page, src)).toBe(true);
      await lock(launched);
      await expect(thumb).toHaveCount(0);
      expect(await canLoad(page, src)).toBe(false);
      launched.errors.length = 0; // 上一行刻意載入失敗的圖片
      await unlock(page);
      await expect(page.locator('.timeline-item__thumb')).toHaveCount(1);
      expect(launched.errors).toEqual([]);
    } finally {
      await app.close();
    }
    const markers = ['過午夜才寫', '這句還沒存', 'firstImageAssetId', 'PNG\r\n'];
    expect(await scanForPlaintext(join(root, 'vault'), markers)).toEqual([]);
    expect(await scanForPlaintext(join(root, 'user-data'), markers)).toEqual([]);

    const second = await launch(root);
    try {
      await unlock(second.page);
      const list = await second.page.evaluate(() => window.nocturne.entries.list());
      const saved = list.ok ? list.value.entries.find((e) => e.title === '過午夜才寫') : undefined;
      expect(saved?.localDate).toBe(yesterday);
    } finally {
      await second.app.close();
    }
  });
});

test('v2.1 自訂背景：圖片與影片、毛玻璃、滑桿持久化、鑑賞模式、立繪與上鎖後全部隱藏', async () => {
  await withRoot(async (root) => {
    const first = await launch(root);
    const { app, page } = first;
    const html = page.locator('html');
    const video = page.locator('.wallpaper video');
    const portrait = page.locator('.portrait');
    const appearanceDir = join(root, 'user-data', 'appearance');
    const group = (name: string) => page.getByRole('group', { name });
    const setSlider = async (name: string, value: number) => {
      await page.getByLabel(name).fill(String(value));
      await expect(page.getByLabel(name)).toHaveValue(String(value));
    };
    const videoTime = () => video.evaluate((el: HTMLVideoElement) => el.currentTime);
    try {
      await createVault(first, join(root, 'vault'));
      const media = await makeMedia(page, join(root, 'source'));
      await writeEntry(page, '桌布之夜', '一邊聽雨一邊寫');
      const editor = await page.locator('.cm-editor').elementHandle();
      const sameEditor = () => editor!.evaluate((el) => el === document.querySelector('.cm-editor'));
      await expect(html).not.toHaveAttribute('data-wallpaper');
      await expect(page.getByRole('button', { name: '隱藏介面（鑑賞桌布）' })).toHaveCount(0);

      // 靜態圖
      await page.keyboard.press('Control+,');
      await stubDialog(app, [media.image]);
      await page.getByRole('button', { name: '選擇圖片或影片…' }).click();
      await expect(html).toHaveAttribute('data-wallpaper', 'on');
      await expect
        .poll(() => page.locator('img.wallpaper__media').evaluate((el: HTMLImageElement) => el.naturalWidth))
        .toBe(1600);
      const glass = (property: 'backgroundColor' | 'backdropFilter') =>
        page.locator('.journal-main').evaluate((el, name) => getComputedStyle(el)[name], property);
      await expect.poll(() => glass('backdropFilter')).toBe('blur(8px)');
      expect(await glass('backgroundColor')).toMatch(/^rgba\(27, 26, 24, 0\.7/);
      await setSlider('背景暗度', 20);
      await setSlider('背景模糊度', 12);
      await expect
        .poll(() => page.locator('.wallpaper__dim').evaluate((el) => getComputedStyle(el).opacity))
        .toBe('0.2');
      await expect.poll(() => glass('backdropFilter')).toBe('blur(12px)');

      // 立繪
      await stubDialog(app, [media.portrait]);
      await page.getByRole('button', { name: '選擇立繪…' }).click();
      await expect(portrait).toBeVisible();
      const height = () => portrait.evaluate((el) => el.getBoundingClientRect().height);
      const before = await height();
      await setSlider('立繪大小', 50);
      await setSlider('立繪不透明度', 40);
      expect(await height()).toBeCloseTo(before / 2, 0);
      expect(
        await portrait.evaluate((el) => {
          const style = getComputedStyle(el);
          return [style.pointerEvents, style.userSelect, style.opacity];
        }),
      ).toEqual(['none', 'none', '0.4']);
      expect(await readdir(appearanceDir)).toHaveLength(2);

      // 換成影片：舊檔刪除，靜音循環播放
      await stubDialog(app, [media.mp4]);
      await group('自訂背景').getByRole('button', { name: '更換' }).click();
      await expect(video).toHaveCount(1);
      await expect.poll(videoTime).toBeGreaterThan(0);
      await stubDialog(app, [media.webm]);
      await group('自訂背景').getByRole('button', { name: '更換' }).click();
      await expect(video).toHaveAttribute('src', /\.webm$/);
      await expect.poll(videoTime).toBeGreaterThan(0);
      expect(await video.evaluate((el: HTMLVideoElement) => [el.muted, el.loop, el.paused])).toEqual([true, true, false]);
      const stored = await readdir(appearanceDir);
      expect(stored).toHaveLength(2);
      expect(stored.every((name) => /^[0-9a-f-]{36}\.(webm|png)$/.test(name))).toBe(true);

      // 不支援的檔案：說明原因，背景不變
      const fake = join(root, 'source', 'fake.png');
      await writeFile(fake, '<svg/>');
      await stubDialog(app, [fake]);
      await group('自訂背景').getByRole('button', { name: '更換' }).click();
      await expect(group('自訂背景').getByRole('alert')).toBeVisible();
      await expect(video).toHaveAttribute('src', /\.webm$/);
      await page.getByRole('button', { name: '關閉' }).click();
      expect(await sameEditor()).toBe(true);

      // 協定：只給使用中的檔名，支援 Range
      const url = (await video.getAttribute('src'))!;
      expect(await statusOf(app, [url])).toEqual([200]);
      expect(await statusOf(app, [url], 'bytes=0-9')).toEqual([206]);
      const refused = [
        'nocturne-media://appearance/../settings.json',
        'nocturne-media://appearance/..%2Fsettings.json',
        'nocturne-media://appearance/..%5C..%5Csettings.json',
        `nocturne-media://appearance/${crypto.randomUUID()}.png`,
        'nocturne-media://vault/settings.json',
      ];
      expect((await statusOf(app, refused)).every((status) => status === 404)).toBe(true);

      // 視窗隱藏時暫停。Playwright 會讓頁面一直是可見狀態，最小化真實視窗也不會觸發，因此直接改 document.hidden
      const setHidden = (hidden: boolean) =>
        page.evaluate((value) => {
          Object.defineProperty(document, 'hidden', { configurable: true, get: () => value });
          document.dispatchEvent(new Event('visibilitychange'));
        }, hidden);
      await setHidden(true);
      await expect.poll(() => video.evaluate((el: HTMLVideoElement) => el.paused)).toBe(true);
      await setHidden(false);
      await expect.poll(() => video.evaluate((el: HTMLVideoElement) => el.paused)).toBe(false);

      // 鑑賞模式：180ms 淡出，只留背景與立繪；恢復後游標還在原處，可以直接接著寫
      await page.locator('.cm-content').click();
      await page.keyboard.press('Control+End');
      await page.keyboard.press('Control+Shift+H');
      const sidebar = page.locator('.sidebar');
      expect(await sidebar.evaluate((el) => getComputedStyle(el).transitionDuration)).toContain('0.18s');
      await expect(sidebar).toBeHidden();
      await expect(page.locator('.writing-pane')).toBeHidden();
      await expect(page.locator('.topbar')).toBeHidden();
      await expect(portrait).toBeVisible();
      // 立繪貼齊視窗右下角，不被隱形面板的圓角裁切，也不產生捲軸
      const portraitGap = () =>
        portrait.evaluate((el) => {
          const box = el.getBoundingClientRect();
          return Math.max(Math.abs(innerWidth - box.right), Math.abs(innerHeight - box.bottom));
        });
      await expect.poll(portraitGap).toBeLessThanOrEqual(1);
      expect(await page.locator('.journal-main').evaluate((el) => getComputedStyle(el).overflow)).toBe('visible');
      expect(
        await page.evaluate(() => {
          const root = document.documentElement;
          return root.scrollHeight > root.clientHeight || root.scrollWidth > root.clientWidth;
        }),
      ).toBe(false);
      await page.keyboard.insertText('不該出現');
      await page.keyboard.press('Escape');
      await expect(sidebar).toBeVisible();
      await expect(page.locator('.cm-content')).toBeFocused();
      await page.keyboard.insertText('，接著寫');
      await expect(page.locator('.cm-content')).toHaveText('一邊聽雨一邊寫，接著寫');
      await page.getByRole('button', { name: '隱藏介面（鑑賞桌布）' }).click();
      await expect(sidebar).toBeHidden();
      await page.mouse.click(300, 300);
      await expect(sidebar).toBeVisible();
      expect(await sameEditor()).toBe(true);
      await expect(page.getByText('已儲存')).toBeVisible();

      // 小於 900px 時立繪隱藏
      const resize = (width: number) =>
        app.evaluate(({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0]!.setContentSize(w, 700), width);
      await resize(880);
      await expect(portrait).toBeHidden();
      await resize(1100);
      await expect(portrait).toBeVisible();

      // 上鎖：純色背景，沒有桌布與立繪，協定回 403
      await lock(first);
      await expect(html).not.toHaveAttribute('data-wallpaper');
      await expect(page.locator('.wallpaper, .portrait, video')).toHaveCount(0);
      expect(await statusOf(app, [url])).toEqual([403]);
      const locked = await page.evaluate(async () => {
        const results = [
          await window.nocturne.appearance.chooseMedia('wallpaper'),
          await window.nocturne.appearance.removeMedia('wallpaper'),
        ];
        return results.map((r) => (r.ok ? 'ok' : r.error.code));
      });
      expect(locked).toEqual(['LOCKED', 'LOCKED']);
      await unlock(page);
      await expect.poll(videoTime).toBeGreaterThan(0);
      expect(first.errors).toEqual([]);
    } finally {
      await app.close();
    }
    const markers = ['桌布之夜', '一邊聽雨', '秘密桌布', '秘密影片', '秘密立繪'];
    expect(await scanForPlaintext(join(root, 'user-data'), markers)).toEqual([]);
    expect(await scanForPlaintext(join(root, 'vault'), markers)).toEqual([]);

    const second = await launch(root);
    try {
      await expect(second.page.getByRole('button', { name: '解鎖' })).toBeVisible();
      await expect(second.page.locator('.wallpaper, .portrait')).toHaveCount(0);
      await unlock(second.page);
      await expect(second.page.locator('.wallpaper video')).toHaveCount(1);
      await second.page.keyboard.press('Control+,');
      await expect(second.page.getByLabel('背景暗度')).toHaveValue('20');
      await expect(second.page.getByLabel('背景模糊度')).toHaveValue('12');
      await expect(second.page.getByLabel('立繪大小')).toHaveValue('50');
      await expect(second.page.getByLabel('立繪不透明度')).toHaveValue('40');
      const wallpaperGroup = second.page.getByRole('group', { name: '自訂背景' });
      await wallpaperGroup.getByRole('button', { name: '移除' }).click();
      await second.page.getByRole('group', { name: '角落立繪' }).getByRole('button', { name: '移除' }).click();
      await expect(second.page.locator('.wallpaper, .portrait')).toHaveCount(0);
      await expect(second.page.locator('html')).not.toHaveAttribute('data-wallpaper');
      expect(await readdir(appearanceDir)).toEqual([]);
      expect(second.errors).toEqual([]);
    } finally {
      await second.app.close();
    }
  });
});

test('v2.1 窄視窗：899.2px 也套用小視窗版面；側邊欄不透字；鑑賞模式隱藏遮罩；組字中不觸發', async () => {
  await withRoot(async (root) => {
    const launched = await launch(root);
    const { app, page } = launched;
    const style = (selector: string, name: 'backdropFilter' | 'opacity' | 'visibility' | 'position') =>
      page.locator(selector).evaluate((el, key) => getComputedStyle(el)[key], name);
    try {
      await createVault(launched, join(root, 'vault'));
      const media = await makeMedia(page, join(root, 'source'));
      await writeEntry(page, '窄視窗', '底下的文字');
      await stubDialog(app, [media.image]);
      await page.evaluate(() => window.nocturne.appearance.chooseMedia('wallpaper'));
      await stubDialog(app, [media.portrait]);
      await page.evaluate(() => window.nocturne.appearance.chooseMedia('portrait'));
      await page.evaluate(() => window.nocturne.settings.update({ wallpaperBlur: 0 }));
      await lock(launched);
      await unlock(page);
      await expect(page.locator('.portrait')).toBeVisible();

      // 縮放 125% 時的寬度落在 899px 與 900px 之間
      await app.evaluate(({ BrowserWindow }) => {
        const window = BrowserWindow.getAllWindows()[0]!;
        window.setContentSize(1124, 800);
        window.webContents.setZoomFactor(1.25);
      });
      await expect
        .poll(() => page.evaluate(() => matchMedia('(width > 899px) and (width < 900px)').matches))
        .toBe(true);
      await expect(page.locator('.portrait')).toBeHidden();
      expect(await style('.sidebar', 'position')).toBe('absolute');
      await expect(page.locator('.sidebar-backdrop')).toBeVisible();
      await expect.poll(() => style('.sidebar', 'backdropFilter')).toBe('blur(12px)');

      // 進入鑑賞模式：遮罩與介面一起淡出，恢復後回來
      const gallery = page.locator('.journal-shell--gallery');
      await page.keyboard.press('Control+Shift+H');
      await expect(gallery).toHaveCount(1);
      await expect(page.locator('.sidebar-backdrop')).toBeHidden();
      expect(await style('.sidebar-backdrop', 'opacity')).toBe('0');
      await page.keyboard.press('Escape');
      await expect(page.locator('.sidebar-backdrop')).toBeVisible();

      // 選好一篇後覆蓋式側邊欄自動收合，代表程式碼與樣式的斷點一致
      await page.getByRole('list', { name: '日記時間軸' }).getByRole('button', { name: /窄視窗/ }).click();
      await expect(page.locator('.sidebar-backdrop')).toHaveCount(0);

      // 真正的輸入法組字
      await page.locator('.cm-content').click();
      await page.keyboard.press('Control+End');
      const cdp = await page.context().newCDPSession(page);
      await cdp.send('Input.imeSetComposition', { text: 'ㄋㄧˇ', selectionStart: 3, selectionEnd: 3 });
      await page.keyboard.press('Control+Shift+H');
      await expect(page.locator('.cm-content')).toContainText('底下的文字ㄋㄧˇ');
      await expect(gallery).toHaveCount(0);
      await expect(page.locator('.cm-content')).toBeFocused();
      await cdp.send('Input.insertText', { text: '你' });
      await expect(page.locator('.cm-content')).toHaveText('底下的文字你');
      await page.keyboard.press('Control+Shift+H');
      await expect(gallery).toHaveCount(1);
      expect(launched.errors).toEqual([]);
    } finally {
      await app.close();
    }
  });
});
