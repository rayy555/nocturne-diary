import { mkdir, mkdtemp, readdir, readFile, rename, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { launchApp } from './launch';

async function launchWithRoot(root: string): Promise<{ app: ElectronApplication; page: Page }> {
  const app = await _electron.launch({ args: ['.', `--user-data-dir=${join(root, 'user-data')}`] });
  const page = await app.firstWindow();
  return { app, page };
}

async function mockDialogDir(app: ElectronApplication, dir: string): Promise<void> {
  await app.evaluate(({ dialog }, targetDir) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [targetDir] });
  }, dir);
}

async function createVaultThroughUi(
  app: ElectronApplication,
  page: Page,
  vaultDir: string,
  password: string,
): Promise<string> {
  await mockDialogDir(app, vaultDir);
  await page.getByRole('button', { name: '建立新的日記庫' }).click();
  await page.getByRole('button', { name: '下一步' }).click();

  await page.getByLabel('主密碼', { exact: true }).fill(password);
  await page.getByLabel('再次輸入主密碼', { exact: true }).fill(password);
  await page.getByRole('button', { name: '下一步' }).click();

  const recoveryKey = (await page.getByTestId('recovery-key-display').textContent())?.trim() ?? '';
  expect(recoveryKey.split('-')).toHaveLength(9);

  await page.getByRole('button', { name: '我已抄寫，下一步' }).click();

  const labelText = (await page.locator('label[for="confirm-group-input"]').textContent()) ?? '';
  const groupNum = Number(/第\s*(\d+)\s*組/.exec(labelText)?.[1] ?? '1');
  const groupVal = recoveryKey.split('-')[groupNum - 1]!;

  await page.locator('#confirm-group-input').fill(groupVal);
  await page.getByRole('checkbox').check();
  await page.getByRole('button', { name: '建立日記庫' }).click();
  // 第 5 步（選填）：Gmail 重設可以跳過
  await page.getByRole('button', { name: '先跳過' }).click();

  await expect(page.getByLabel('篇名')).toBeVisible();
  return recoveryKey;
}

async function quickUnlockedSetup(password = 'password-one') {
  const launched = await launchApp();
  const dir = join(launched.root, 'v');
  await mkdir(dir, { recursive: true });
  await launched.app.evaluate(({ dialog, clipboard }, d) => {
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [d] })) as never;
    clipboard.writeText = (() => {}) as never;
  }, dir);
  const errs: string[] = [];
  launched.page.on('pageerror', (e) => errs.push(String(e)));
  launched.page.on('console', (m) => {
    if (m.type() === 'error') errs.push(m.text());
  });
  await launched.page.evaluate(async (pw) => {
    const c = await window.nocturne.vault.chooseDirectory();
    if (!c.ok || !c.value) throw new Error('choose failed');
    const p = await window.nocturne.vault.prepare({ selectionId: c.value.selectionId, password: pw });
    if (!p.ok) throw new Error('prepare failed');
    const val = p.value.recoveryKey.split('-')[p.value.confirmGroup - 1]!;
    const committed = await window.nocturne.vault.commit({
      setupId: p.value.setupId,
      confirmGroupValue: val,
    });
    if (!committed.ok) throw new Error('commit failed');
  }, password);
  await launched.page.reload();
  await expect(launched.page.getByLabel('篇名')).toBeVisible();
  return { ...launched, dir, errs };
}

async function fetchAllDocs(page: Page) {
  return page.evaluate(async () => {
    const list = await window.nocturne.entries.list();
    if (!list.ok) return [];
    const out: Array<{ id: string; title: string; body: string }> = [];
    for (const item of list.value.entries) {
      const doc = await window.nocturne.entries.get(item.id);
      if (doc.ok) out.push(doc.value);
    }
    return out;
  });
}

async function pastePngs(page: Page, sizes: Array<[number, number]>) {
  await page.evaluate(async (dims) => {
    const dt = new DataTransfer();
    for (const [w, h] of dims) {
      const canvas = new OffscreenCanvas(w, h);
      const ctx = canvas.getContext('2d')!;
      ctx.fillStyle = '#557799';
      ctx.fillRect(0, 0, w, h);
      const blob = await canvas.convertToBlob({ type: 'image/png' });
      dt.items.add(new File([blob], `${w}x${h}.png`, { type: 'image/png' }));
    }
    document.querySelector('.cm-content')?.dispatchEvent(
      new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }),
    );
  }, sizes);
}

async function lockAndUnlock(page: Page, password: string) {
  const reloadP = page.waitForEvent('load');
  await page.getByRole('button', { name: '上鎖' }).click();
  await reloadP;
  await page.getByLabel('主密碼', { exact: true }).fill(password);
  await page.getByRole('button', { name: '解鎖' }).click();
  await expect(page.getByLabel('篇名')).toBeVisible();
}

/** 清單與引用按 Enter 自動延續，空項目再按 Enter 結束（SPEC §6.1），其餘與鍵入逐字相同。 */
const EXPECTED_BODY = [
  '# 標題',
  '',
  '**粗體**與*強調*和~~刪除~~還有`碼`，[連結](https://example.com)',
  '',
  '> 引用',
  '',
  '- 項目',
  '- [ ] 任務',
  '1. 一',
  '2. 二',
  '---',
  '```',
  'const MARKERBODY = 1;',
  '```',
  '尾行',
  '{IMAGE}',
].join('\n');

test('M3：建立流程中途離開不留下任何檔案（A1）', async () => {
  const { app, page, root, close } = await launchApp();
  try {
    const vaultDir = join(root, 'aborted-vault');
    await mkdir(vaultDir, { recursive: true });
    await mockDialogDir(app, vaultDir);

    await page.getByRole('button', { name: '建立新的日記庫' }).click();
    await page.getByRole('button', { name: '下一步' }).click();
    await page.getByLabel('主密碼', { exact: true }).fill('temp-password-123');
    await page.getByLabel('再次輸入主密碼', { exact: true }).fill('temp-password-123');
    await page.getByRole('button', { name: '下一步' }).click();
    await expect(page.getByTestId('recovery-key-display')).toBeVisible();

    await page.getByRole('button', { name: '取消' }).click();
    expect(await readdir(vaultDir)).toEqual([]);
  } finally {
    await close();
  }
});

test('M3：建立 → 重開鎖定 → 錯誤與正確密碼 → 改密碼 → 恢復金鑰重設（A1、A2、A4）', async () => {
  const root = await mkdtemp(join(tmpdir(), 'nocturne-e2e-m3-'));
  const vaultDir = join(root, 'vault');
  await mkdir(vaultDir, { recursive: true });

  let recoveryKey = '';
  try {
    const first = await launchWithRoot(root);
    try {
      recoveryKey = await createVaultThroughUi(first.app, first.page, vaultDir, 'night-pass-01');
    } finally {
      await first.app.close();
    }

    const second = await launchWithRoot(root);
    try {
      await expect(second.page.getByRole('button', { name: '解鎖' })).toBeVisible();

      await second.page.getByLabel('主密碼', { exact: true }).fill('wrong-pass-99');
      await second.page.getByRole('button', { name: '解鎖' }).click();
      await expect(second.page.getByText('密碼不正確')).toBeVisible();

      await second.page.getByLabel('主密碼', { exact: true }).fill('night-pass-01');
      await second.page.getByRole('button', { name: '解鎖' }).click();
      await expect(second.page.getByLabel('篇名')).toBeVisible();

      await second.page.getByRole('button', { name: '設定' }).click();
      await second.page.getByLabel('目前主密碼', { exact: true }).fill('night-pass-01');
      await second.page.getByLabel('新主密碼', { exact: true }).fill('night-pass-02');
      await second.page.getByLabel('再次輸入新主密碼', { exact: true }).fill('night-pass-02');
      await second.page.getByRole('button', { name: '更新主密碼' }).click();
      await expect(second.page.getByText('已更新主密碼')).toBeVisible();
      await second.page.getByRole('button', { name: '關閉' }).click();

      const reloadP = second.page.waitForEvent('load');
      await second.page.getByRole('button', { name: '上鎖' }).click();
      await reloadP;

      await second.page.getByRole('button', { name: '忘記密碼' }).click();
      await second.page.locator('#recovery-key-input').fill(recoveryKey);
      await second.page.getByLabel('新主密碼', { exact: true }).fill('night-pass-03');
      await second.page.getByLabel('再次輸入新主密碼', { exact: true }).fill('night-pass-03');
      await second.page.getByRole('button', { name: '重設密碼並解鎖' }).click();
      await expect(second.page.getByLabel('篇名')).toBeVisible();
    } finally {
      await second.app.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});

test('M4：逐字鍵入語法、EXIF 方向/GPS JPEG 轉 WebP、Ctrl+L 立即上鎖清 DOM 與 A7 全碟明文掃描', async () => {
  const launched = await quickUnlockedSetup('editor-pass-01');
  try {
    const p = launched.page;
    await p.getByLabel('篇名').fill('冬夜 MARKERTITLE');
    await p.locator('.cm-content').click();

    const lines = [
      '# 標題',
      '',
      '**粗體**與*強調*和~~刪除~~還有`碼`，[連結](https://example.com)',
      '',
      '> 引用',
      '',
      '',
      '- 項目',
      '[ ] 任務',
      '',
      '1. 一',
      '二',
      '',
      '---',
      '```',
      'const MARKERBODY = 1;',
      '```',
      '尾行',
    ];
    for (const [i, line] of lines.entries()) {
      if (i > 0) await p.keyboard.press('Enter');
      await p.keyboard.type(line);
    }
    await p.keyboard.press('Enter');

    // 貼上含 EXIF Orientation=6（90° 旋轉）與 GPSMARKER 的 3000×1000 JPEG，應輸出為 683×2048 WebP 且無 EXIF
    await p.evaluate(async () => {
      const c = new OffscreenCanvas(3000, 1000);
      const g = c.getContext('2d')!;
      g.fillStyle = '#cc3333';
      g.fillRect(0, 0, 1500, 1000);
      g.fillStyle = '#3333cc';
      g.fillRect(1500, 0, 1500, 1000);
      const jpeg = new Uint8Array(await (await c.convertToBlob({ type: 'image/jpeg' })).arrayBuffer());
      const exif = [
        0x45, 0x78, 0x69, 0x66, 0, 0, 0x4d, 0x4d, 0, 42, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0,
        0, 1, 0, 6, 0, 0, 0, 0, 0, 0,
        ...new TextEncoder().encode('GPSMARKER'),
      ];
      const len = exif.length + 2;
      const out = new Uint8Array([0xff, 0xd8, 0xff, 0xe1, len >> 8, len & 255, ...exif, ...jpeg.slice(2)]);
      const dt = new DataTransfer();
      dt.items.add(new File([out], 'exif.jpg', { type: 'image/jpeg' }));
      document.querySelector('.cm-content')?.dispatchEvent(
        new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }),
      );
    });

    const img = p.locator('.cm-image-widget__img');
    await expect(img).toBeVisible({ timeout: 10_000 });
    const imgUrl = (await img.getAttribute('src')) ?? '';
    expect(imgUrl).toMatch(/^nocturne-asset:\/\/image\/[0-9a-f-]{36}$/);
    expect(await img.evaluate((el: HTMLImageElement) => [el.naturalWidth, el.naturalHeight])).toEqual([
      683, 2048,
    ]);
    expect(launched.errs).toEqual([]);

    // 輸入最後一字後立即 Ctrl+L，確認不遺失且上鎖後 DOM 與圖片都被清掉
    await p.keyboard.insertText('最後一個字');
    const reloadP = p.waitForEvent('load');
    await launched.app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.webContents.sendInputEvent({
        type: 'keyDown',
        keyCode: 'L',
        modifiers: [process.platform === 'darwin' ? 'meta' : 'control'],
      });
    });
    await reloadP;

    await expect(p.getByRole('button', { name: '解鎖' })).toBeVisible();
    const lockedDomText = await p.locator('body').innerText();
    expect(lockedDomText).not.toContain('MARKERTITLE');
    expect(lockedDomText).not.toContain('最後一個字');

    const imgAfterLock = await p.evaluate(
      (url) =>
        new Promise<'shown' | 'blocked'>((resolve) => {
          const el = new Image();
          el.onload = () => resolve('shown');
          el.onerror = () => resolve('blocked');
          el.src = url;
        }),
      imgUrl,
    );
    expect(imgAfterLock).toBe('blocked');

    // 重新解鎖核對原文與圖片
    await p.getByLabel('主密碼', { exact: true }).fill('editor-pass-01');
    await p.getByRole('button', { name: '解鎖' }).click();
    await expect(p.getByLabel('篇名')).toHaveValue('冬夜 MARKERTITLE');
    await expect(p.locator('.cm-image-widget__img')).toBeVisible();
    const docs = await fetchAllDocs(p);
    // 逐字相同（A9）
    expect(docs[0]?.body).toBe(
      EXPECTED_BODY.replace('{IMAGE}', `![](${imgUrl})\n最後一個字`),
    );

    // 關閉 App 後掃描整個 Vault 與 userData，不得出現任何 UTF-8 / UTF-16LE 明文（A7）
    await launched.app.close();
    const hits: string[] = [];
    const scanDir = async (dir: string) => {
      for (const entry of await readdir(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) {
          await scanDir(full);
        } else {
          const buf = await readFile(full).catch(() => null);
          if (!buf) continue;
          for (const marker of ['MARKERTITLE', 'MARKERBODY', 'GPSMARKER', '冬夜']) {
            for (const enc of ['utf8', 'utf16le'] as const) {
              if (buf.includes(Buffer.from(marker, enc))) {
                hits.push(`${marker} (${enc}) in ${full}`);
              }
            }
          }
        }
      }
    };
    await scanDir(launched.root);
    expect(hits).toEqual([]);
  } finally {
    await launched.close().catch(() => undefined);
  }
});

test('A1：外接硬碟暫時拔除後續寫進入佇列，接回後不遺失（A14）', async () => {
  const launched = await quickUnlockedSetup();
  try {
    const p = launched.page;
    await p.locator('.cm-content').click();
    await p.keyboard.type('before');
    await expect(p.getByText('已儲存')).toBeVisible();

    await rename(launched.dir, `${launched.dir}-gone`);
    await p.keyboard.type(' after-unplug');
    await expect(p.getByText('磁碟無法寫入，持續重試中')).toBeVisible({ timeout: 4_000 });

    await rename(`${launched.dir}-gone`, launched.dir);
    await p.keyboard.type(' more');
    await expect(p.getByText('已儲存')).toBeVisible({ timeout: 5_000 });

    await lockAndUnlock(p, 'password-one');
    const docs = await fetchAllDocs(p);
    expect(docs[0]?.body).toContain('after-unplug');
    expect(docs[0]?.body).toContain('more');
  } finally {
    await launched.close();
  }
});

test('A6、A8：圖片完成不搶游標；組字後點核取方塊與粗體即時渲染正確', async () => {
  const launched = await quickUnlockedSetup();
  try {
    const p = launched.page;
    // A8：貼大圖後移到文末打字，圖片完成不搶游標
    await p.locator('.cm-content').click();
    await p.keyboard.type('AAAA\n\nBBBB');
    await p.locator('.cm-line').first().click();
    await p.keyboard.press('End');
    await pastePngs(p, [[4000, 3000]]);
    await p.keyboard.press('Control+End');
    await p.keyboard.type('1');
    await expect(p.locator('.cm-image-widget__img')).toHaveCount(1, { timeout: 10_000 });
    await p.keyboard.type('2');
    expect(await p.locator('.cm-line').last().innerText()).toBe('BBBB12');

    // A6：組字後點核取方塊只改該字元，組字輸入粗體後立即套用樣式
    await p.keyboard.press('Control+n');
    // 兩篇的篇名都是空的，必須以內文確認已切到新的一篇，否則會打進還在存檔的舊篇
    await expect(p.locator('.cm-content')).not.toContainText('BBBB');
    await p.locator('.cm-content').click();
    await p.keyboard.insertText('XY\n\n- [ ] task\n\nend');
    await p.locator('.cm-line').first().click();
    await p.keyboard.press('Home');
    const cdp = await p.context().newCDPSession(p);
    await cdp.send('Input.imeSetComposition', { text: 'ㄋㄧˇ', selectionStart: 3, selectionEnd: 3 });
    await cdp.send('Input.imeSetComposition', { text: '你好', selectionStart: 2, selectionEnd: 2 });
    await cdp.send('Input.insertText', { text: '你好' });
    await p.waitForTimeout(300);
    await p.locator('.cm-task-checkbox').click();
    await expect
      .poll(async () => (await fetchAllDocs(p)).find((d) => d.body.includes('task'))?.body, {
        timeout: 4_000,
      })
      .toBe('你好XY\n\n- [x] task\n\nend');

    await p.keyboard.press('Control+n');
    await expect(p.locator('.cm-content')).not.toContainText('task');
    await p.locator('.cm-content').click();
    await p.keyboard.type('**');
    await p.keyboard.type('**');
    await p.keyboard.press('ArrowLeft');
    await p.keyboard.press('ArrowLeft');
    await cdp.send('Input.imeSetComposition', { text: 'ㄘㄨ', selectionStart: 2, selectionEnd: 2 });
    await cdp.send('Input.insertText', { text: '粗體' });
    await expect(p.locator('.cm-md-strong')).toHaveCount(1, { timeout: 3_000 });
  } finally {
    await launched.close();
  }
});

test('A3、A4、A5、A7：遲到圖片不污染空白稿；衝突後續寫上鎖不遺失；方括號與跨行連結無錯', async () => {
  const launched = await quickUnlockedSetup();
  try {
    const p = launched.page;

    // A4：貼大圖後立刻 Ctrl+N，遲到圖片寫回原篇且空白稿日期列不沾到原篇時間
    await p.getByLabel('篇名').fill('原篇');
    await expect(p.getByText('已儲存')).toBeVisible();
    await p.locator('.cm-content').click();
    await pastePngs(p, [[4000, 3000]]);
    await p.keyboard.press('Control+n');
    await expect(p.getByLabel('篇名')).toHaveValue('');
    await expect
      .poll(async () => (await fetchAllDocs(p)).find((d) => d.title === '原篇')?.body, {
        timeout: 8_000,
      })
      .toContain('nocturne-asset');
    const dateline = await p.locator('.entry-date__button').innerText();
    expect(dateline).not.toMatch(/\d\d:\d\d/);

    // 在空白稿貼圖並立刻 Ctrl+N，原篇不得增加第二張圖
    await p.locator('.cm-content').click();
    await pastePngs(p, [[4000, 3000]]);
    await p.keyboard.press('Control+n');
    await p.waitForTimeout(2000);
    const origBody = (await fetchAllDocs(p)).find((d) => d.title === '原篇')?.body ?? '';
    expect((origBody.match(/nocturne-asset/g) ?? []).length).toBe(1);

    // A5 + A7：方括號與跨行連結在真實 App 不報錯
    await p.locator('.cm-content').click();
    await p.keyboard.insertText('今天[備註]很好\n\n[文字](\nhttps://example.com)\n\n尾');
    await p.keyboard.type('巴X');
    await expect(p.getByText('已儲存')).toBeVisible({ timeout: 4_000 });
    expect(await p.locator('.cm-content').innerText()).toContain('[備註]');
    expect(launched.errs).toEqual([]);

    // A3：衝突後繼續輸入再上鎖，內容自動另存新篇不遺失
    await p.keyboard.press('Control+n');
    await p.locator('.cm-content').click();
    await p.keyboard.type('v1');
    await expect(p.getByText('已儲存')).toBeVisible();

    await p.evaluate(async () => {
      const list = await window.nocturne.entries.list();
      if (!list.ok) return;
      const latest = list.value.entries[0]!;
      await window.nocturne.entries.save({
        id: latest.id,
        baseRevision: 1,
        title: '',
        body: 'other-side',
      });
    });

    await p.locator('.cm-content').click();
    await p.keyboard.press('Control+End');
    await p.keyboard.type(' mine');
    await expect(p.getByText('這篇在別處被更動過')).toBeVisible({ timeout: 4_000 });
    await p.keyboard.type(' later');
    await lockAndUnlock(p, 'password-one');

    const docs = await fetchAllDocs(p);
    expect(docs.some((d) => d.body.includes('mine later'))).toBe(true);
  } finally {
    await launched.close();
  }
});
