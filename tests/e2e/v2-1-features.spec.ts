import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import {
  createVault,
  launch,
  lock,
  newEntry,
  scanForPlaintext,
  stubDialog,
  unlock,
  withRoot,
  writeEntry,
} from './journal-helpers';

/** 以真正的 Chromium 產生各種格式；寬度各不相同，用來辨認插入順序。 */
async function makeImages(page: Page, dir: string): Promise<Record<string, string>> {
  const encoded = await page.evaluate(async () => {
    const encode = async (width: number, height: number, type: string): Promise<number[]> => {
      const canvas = new OffscreenCanvas(width, height);
      const ctx = canvas.getContext('2d')!;
      ctx.fillStyle = 'teal';
      ctx.fillRect(0, 0, width, height);
      return [...new Uint8Array(await (await canvas.convertToBlob({ type })).arrayBuffer())];
    };
    return {
      png: await encode(40, 20, 'image/png'),
      jpg: await encode(3000, 60, 'image/jpeg'),
      webp: await encode(60, 20, 'image/webp'),
    };
  });
  // 24-bit BMP（70×1）與 1×1 GIF 由位元組直接組成
  const bmp = Buffer.alloc(54 + 212);
  bmp.write('BM', 0, 'latin1');
  bmp.writeUInt32LE(bmp.length, 2);
  bmp.writeUInt32LE(54, 10);
  bmp.writeUInt32LE(40, 14);
  bmp.writeInt32LE(70, 18);
  bmp.writeInt32LE(1, 22);
  bmp.writeUInt16LE(1, 26);
  bmp.writeUInt16LE(24, 28);
  const files: Record<string, Buffer> = {
    '一、秘密檔名.png': Buffer.from(encoded.png),
    '二.jpg': Buffer.from(encoded.jpg),
    '三.webp': Buffer.from(encoded.webp),
    '四.bmp': bmp,
    '五.gif': Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64'),
    '假的.png': Buffer.from('這是一份文字檔，不是圖片'),
    '壞掉.png': Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), Buffer.alloc(64)]),
  };
  await mkdir(dir, { recursive: true });
  const paths: Record<string, string> = {};
  for (const [name, content] of Object.entries(files)) {
    paths[name] = join(dir, name);
    await writeFile(paths[name], content);
  }
  return paths;
}

const imageWidths = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll<HTMLImageElement>('.cm-image-widget__img')].map((img) => img.naturalWidth),
  );

test('v2.1 選圖：單張、多張各格式依序插入、取消、不合法檔案與權限邊界；重開後仍可顯示', async () => {
  await withRoot(async (root) => {
    const launched = await launch(root);
    const { app, page } = launched;
    try {
      await createVault(launched, join(root, 'vault'));
      // 原始圖片放在掃描範圍之外
      const files = await makeImages(page, join(root, 'source'));
      await writeEntry(page, '有圖的一天', '開頭');

      // 單張：以工具列按鈕插入
      await stubDialog(app, [files['一、秘密檔名.png']!]);
      await page.getByRole('button', { name: '插入圖片' }).click();
      await expect.poll(() => imageWidths(page)).toEqual([40]);
      const options = await app.evaluate(() => (globalThis as Record<string, unknown>)['lastDialogOptions']);
      expect(options).toMatchObject({
        title: '選擇要插入的圖片',
        filters: [{ name: '圖片', extensions: expect.arrayContaining(['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp']) }],
        properties: expect.arrayContaining(['multiSelections', 'dontAddToRecent']),
      });

      // 插入後可直接接著寫；多張以快捷鍵插入，依選取順序，長邊縮到 2048
      await expect(page.locator('.cm-content')).toBeFocused();
      await page.keyboard.insertText('中間');
      await stubDialog(app, ['二.jpg', '三.webp', '四.bmp', '五.gif'].map((name) => files[name]!));
      await page.keyboard.press('Control+Shift+I');
      await expect.poll(() => imageWidths(page)).toEqual([40, 2048, 60, 70, 1]);
      await expect(page.locator('.cm-content')).not.toContainText('**');

      // 取消不改變任何內容
      await stubDialog(app, []);
      await page.getByRole('button', { name: '插入圖片' }).click();
      await expect(page.locator('.cm-content')).toBeFocused();
      expect(await imageWidths(page)).toHaveLength(5);
      await expect(page.getByRole('alert')).toHaveCount(0);

      // 不合法的檔案列出原因，其餘照常插入
      await stubDialog(app, [files['假的.png']!, files['三.webp']!, files['壞掉.png']!]);
      await page.getByRole('button', { name: '插入圖片' }).click();
      await expect(page.getByRole('alert')).toContainText('有 2 張圖片沒有插入');
      await expect(page.getByRole('alert')).toContainText('「假的.png」不支援這種圖片格式');
      await expect.poll(() => imageWidths(page)).toEqual([40, 2048, 60, 70, 1, 60]);
      await page.getByRole('button', { name: '關閉提示' }).click();

      // renderer 拿不到路徑，也不能指定要讀哪個檔案；代號用過即失效
      await stubDialog(app, [files['三.webp']!]);
      const probe = await page.evaluate(async (path) => {
        const api = window.nocturne.assets;
        const picked = await api.pickImages();
        if (!picked.ok) throw new Error('pick failed');
        const { pickId } = picked.value[0]!;
        const code = async (id: string) => {
          const res = await api.readPickedImage(id);
          return res.ok ? 'ok' : res.error.code;
        };
        return {
          keys: Object.keys(picked.value[0]!).sort(),
          name: picked.value[0]!.name,
          results: [await code(path), await code(`${pickId}/../x`), await code(crypto.randomUUID()), await code(pickId), await code(pickId)],
        };
      }, files['二.jpg']!);
      expect(probe).toEqual({
        keys: ['name', 'pickId'],
        name: '三.webp',
        results: ['INVALID_INPUT', 'INVALID_INPUT', 'NOT_FOUND', 'ok', 'NOT_FOUND'],
      });

      // 內容只含 nocturne-asset 網址
      await page.keyboard.press('Control+s');
      await expect(page.getByText('已儲存')).toBeVisible();
      const body = await page.evaluate(async () => {
        const list = await window.nocturne.entries.list();
        const doc = list.ok ? await window.nocturne.entries.get(list.value.entries[0]!.id) : null;
        return doc?.ok ? doc.value.body : '';
      });
      expect(body.match(/!\[\]\(nocturne-asset:\/\/image\/[0-9a-f-]{36}\)/g)).toHaveLength(6);
      expect(body).not.toMatch(/blob:|data:|file:|秘密檔名/);

      // 上鎖後：未用過的代號失效，也不能再開對話框；解鎖後圖片仍在
      const pickId = await page.evaluate(async () => {
        const picked = await window.nocturne.assets.pickImages();
        return picked.ok ? picked.value[0]!.pickId : '';
      });
      await lock(launched);
      const locked = await page.evaluate(async (id) => {
        const results = [await window.nocturne.assets.pickImages(), await window.nocturne.assets.readPickedImage(id)];
        return results.map((r) => (r.ok ? 'ok' : r.error.code));
      }, pickId);
      expect(locked).toEqual(['LOCKED', 'LOCKED']);
      await unlock(page);
      await page.locator('.cm-content').click();
      await expect.poll(async () => (await imageWidths(page)).filter((w) => w > 0).length).toBeGreaterThan(0);
      const reused = await page.evaluate(async (id) => {
        const res = await window.nocturne.assets.readPickedImage(id);
        return res.ok ? 'ok' : res.error.code;
      }, pickId);
      expect(reused).toBe('NOT_FOUND');
      expect(launched.errors).toEqual([]);
    } finally {
      await app.close();
    }
    const markers = ['秘密檔名', '有圖的一天'];
    expect(await scanForPlaintext(join(root, 'vault'), markers)).toEqual([]);
    expect(await scanForPlaintext(join(root, 'user-data'), markers)).toEqual([]);
  });
});

test('v2.1 珍藏：打字未存時珍藏不遺失也不衝突；分頁、搜尋、置頂、刪除確認與預設檢視；上鎖與重開後保留', async () => {
  await withRoot(async (root) => {
    const first = await launch(root);
    const { app, page } = first;
    const starState = () =>
      page.evaluate(async () => {
        const list = await window.nocturne.entries.list();
        return list.ok ? Object.fromEntries(list.value.entries.map((e) => [e.title, e.starred])) : {};
      });
    const star = page.getByRole('button', { name: /^(已)?珍藏$/ });
    try {
      await createVault(first, join(root, 'vault'));
      await page.keyboard.press('Control+3');
      await expect(page.getByText(/還沒有珍藏的日記/)).toBeVisible();

      await writeEntry(page, '雨夜', '窗外下雨');
      const editor = await page.locator('.cm-editor').elementHandle();
      // 還沒存就按珍藏，接著立刻繼續打字並上鎖
      await page.keyboard.insertText('，還沒存的一句');
      await page.keyboard.press('Control+d');
      await expect(star).toHaveAttribute('aria-pressed', 'true');
      await page.keyboard.insertText('，珍藏後又寫一句');
      await expect(page.getByRole('list', { name: '珍藏的日記' }).getByRole('listitem')).toHaveCount(1);
      expect(await editor!.evaluate((el) => el === document.querySelector('.cm-editor'))).toBe(true);
      await lock(first);
      await unlock(page);
      await expect(page.locator('.cm-content')).toContainText('窗外下雨，還沒存的一句，珍藏後又寫一句');
      await expect(star).toHaveText('已珍藏');
      await expect(page.getByText('這篇在別處被更動過')).toHaveCount(0);

      // 珍藏分頁與搜尋聯動
      await newEntry(page, '雨天', '普通的一篇');
      expect(await starState()).toEqual({ 雨夜: true, 雨天: false });
      await page.getByRole('tab', { name: '珍藏' }).click();
      await page.keyboard.press('Control+k');
      await page.keyboard.insertText('雨');
      await expect(page.getByText('珍藏中找到 1 篇')).toBeVisible();
      await page.getByRole('button', { name: '搜尋全部日記' }).click();
      await expect(page.getByText('找到 2 篇', { exact: true })).toBeVisible();
      await page.getByRole('tab', { name: '日曆' }).click();
      await expect(page.getByRole('button', { name: /（有日記，含珍藏）/ })).toBeVisible();

      // 設定：置頂與預設檢視
      await page.keyboard.press('Control+1');
      const rows = page.getByRole('list', { name: '日記時間軸' }).getByRole('listitem');
      await expect(rows.first()).toContainText('雨天');
      await page.keyboard.press('Control+,');
      await page.getByRole('switch', { name: '在時間軸置頂' }).check();
      await page.getByRole('radio', { name: '珍藏' }).check({ force: true });
      await page.getByRole('button', { name: '關閉' }).click();
      await expect(rows.first()).toContainText('雨夜');
      await expect(rows).toHaveCount(2);
      await expect(page.getByRole('region', { name: '置頂的珍藏' })).toBeVisible();
      expect(first.errors).toEqual([]);
    } finally {
      await app.close();
    }
    const markers = ['雨夜', '窗外下雨', 'starred', '"珍藏"'];
    expect(await scanForPlaintext(root, markers)).toEqual([]);

    const second = await launch(root);
    try {
      await unlock(second.page);
      const secondPage = second.page;
      // 重開後套用預設檢視，珍藏仍在
      await expect(secondPage.getByRole('tab', { name: '珍藏' })).toHaveAttribute('aria-selected', 'true');
      const favorites = secondPage.getByRole('list', { name: '珍藏的日記' });
      await favorites.getByRole('button', { name: /雨夜/ }).click();
      await expect(secondPage.getByLabel('篇名')).toHaveValue('雨夜');

      // 刪除珍藏須先勾選
      await secondPage.getByRole('button', { name: '更多' }).click();
      await secondPage.getByRole('menuitem', { name: '刪除這篇' }).click();
      const confirm = secondPage.getByRole('button', { name: '刪除', exact: true });
      await expect(secondPage.getByText('這是你珍藏的日記。')).toBeVisible();
      await expect(confirm).toBeDisabled();
      await secondPage.getByRole('checkbox', { name: /我確定要刪除/ }).check();
      await confirm.click();
      await expect(secondPage.getByLabel('篇名')).toHaveValue('雨天');
      await expect(secondPage.getByText(/還沒有珍藏的日記/)).toBeVisible();
      expect(second.errors).toEqual([]);
    } finally {
      await second.app.close();
    }
  });
});

test('v2.1 相容：v1 日記庫直接開啟且全部未珍藏，珍藏一篇後其他檔案不變', async () => {
  const fixture = JSON.parse(
    await readFile(new URL('../fixtures/v1-vault.json', import.meta.url), 'utf8'),
  ) as { password: string; settings: Record<string, unknown>; files: Record<string, string> };
  await withRoot(async (root) => {
    const vaultDir = join(root, 'v1-vault');
    for (const [name, content] of Object.entries(fixture.files)) {
      await mkdir(dirname(join(vaultDir, name)), { recursive: true });
      await writeFile(join(vaultDir, name), Buffer.from(content, 'base64'));
    }
    await mkdir(join(root, 'user-data'), { recursive: true });
    await writeFile(
      join(root, 'user-data', 'settings.json'),
      JSON.stringify({ ...fixture.settings, sidebarView: 'calendar', vaultPath: vaultDir }),
    );
    const { app, page } = await launch(root);
    try {
      await unlock(page, fixture.password);
      await expect(page.getByRole('tab', { name: '時間軸' })).toHaveAttribute('aria-selected', 'true');
      const before = await page.evaluate(() => window.nocturne.entries.list());
      expect(before.ok && before.value.entries.map((e) => e.starred)).toEqual([false, false]);
      const target = page.getByRole('list', { name: '日記時間軸' }).getByRole('button', { name: /平安夜/ });
      await target.click();
      await expect(page.getByLabel('篇名')).toHaveValue('平安夜');
      await page.getByRole('button', { name: '珍藏', exact: true }).click();
      await expect(target.getByRole('img', { name: '已珍藏' })).toBeVisible();
    } finally {
      await app.close();
    }
    const changed: string[] = [];
    for (const [name, content] of Object.entries(fixture.files)) {
      if ((await readFile(join(vaultDir, name))).toString('base64') !== content) changed.push(name);
    }
    expect(changed).toHaveLength(1);
    expect(changed[0]).toMatch(/^entries[\\/]/);
  });
});
