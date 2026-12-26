import { mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';

async function launchWithRoot(root: string): Promise<{ app: ElectronApplication; page: Page }> {
  const app = await _electron.launch({ args: ['.', `--user-data-dir=${join(root, 'user-data')}`] });
  const page = await app.firstWindow();
  return { app, page };
}

async function createVaultThroughUi(
  app: ElectronApplication,
  page: Page,
  vaultDir: string,
  password: string,
): Promise<string> {
  await app.evaluate(({ dialog, clipboard }, targetDir) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [targetDir] });
    clipboard.writeText = (() => {}) as never;
  }, vaultDir);

  await page.getByRole('button', { name: '建立新的日記庫' }).click();
  await page.getByRole('button', { name: '下一步' }).click();
  await page.getByLabel('主密碼', { exact: true }).fill(password);
  await page.getByLabel('再次輸入主密碼', { exact: true }).fill(password);
  await page.getByRole('button', { name: '下一步' }).click();

  const recoveryKey = (await page.getByTestId('recovery-key-display').textContent())?.trim() ?? '';
  await page.getByRole('button', { name: '我已抄寫，下一步' }).click();

  const labelText = (await page.locator('label[for="confirm-group-input"]').textContent()) ?? '';
  const groupNum = Number(/第\s*(\d+)\s*組/.exec(labelText)?.[1] ?? '1');
  await page.locator('#confirm-group-input').fill(recoveryKey.split('-')[groupNum - 1]!);
  await page.getByRole('checkbox').check();
  await page.getByRole('button', { name: '建立日記庫' }).click();
  // 第 5 步（選填）：Gmail 重設可以跳過
  await page.getByRole('button', { name: '先跳過' }).click();
  await expect(page.getByLabel('篇名')).toBeVisible();
  return recoveryKey;
}

function getYesterdayLocalDate(): string {
  const d = new Date();
  d.setDate(d.getDate() - 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

test('M5 總 E2E：建立 → 當天兩篇（含圖）→ 補寫昨天 → 刪除 → 側邊欄記憶與專注模式 → 改密碼 → 重開 → 恢復金鑰重設 → 明文掃描（A1–A16）', async () => {
  const root = await mkdtemp(join(tmpdir(), 'nocturne-e2e-mvp-'));
  const vaultDir = join(root, 'vault');
  await mkdir(vaultDir, { recursive: true });

  let recoveryKey = '';
  const yesterday = getYesterdayLocalDate();

  try {
    // ── 第一階段：建立 Vault、寫兩篇（含圖）、補寫昨天、刪除、專注模式、改密碼、收合側邊欄 ──
    const first = await launchWithRoot(root);
    try {
      const p = first.page;
      recoveryKey = await createVaultThroughUi(first.app, p, vaultDir, 'mvp-pass-01');

      // 1. 寫今天第一篇（含圖片）
      await p.getByLabel('篇名').fill('今天第一篇 MVPONE');
      await p.locator('.cm-content').click();
      await p.keyboard.type('第一篇內文 SECRETBODY1');
      await p.evaluate(async () => {
        const c = new OffscreenCanvas(320, 200);
        const g = c.getContext('2d')!;
        g.fillStyle = '#d0a874';
        g.fillRect(0, 0, 320, 200);
        const blob = await c.convertToBlob({ type: 'image/png' });
        const dt = new DataTransfer();
        dt.items.add(new File([blob], 'photo.png', { type: 'image/png' }));
        document.querySelector('.cm-content')?.dispatchEvent(
          new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }),
        );
      });
      await expect(p.locator('.cm-image-widget__img')).toBeVisible({ timeout: 10_000 });
      await expect(p.getByText('已儲存')).toBeVisible({ timeout: 5_000 });

      // 2. 寫今天第二篇
      await p.getByRole('button', { name: '新的一篇' }).click();
      await expect(p.getByLabel('篇名')).toHaveValue('');
      await p.getByLabel('篇名').fill('今天第二篇 DELETEME');
      await p.locator('.cm-content').click();
      await p.keyboard.type('這篇等一下會被刪除');
      await expect(p.getByText('已儲存')).toBeVisible({ timeout: 5_000 });

      // 3. 切到日曆（Ctrl+2），補寫昨天一篇
      await p.keyboard.press('Control+2');
      await expect(p.getByRole('grid', { name: '日曆' })).toBeVisible();
      const yesterdayBtn = p.getByRole('button', { name: new RegExp(`^${yesterday}`) });
      if ((await yesterdayBtn.count()) === 0) {
        await p.getByRole('button', { name: '上個月' }).click();
      }
      await yesterdayBtn.click();
      await p.getByRole('button', { name: '在這天寫一篇' }).click();
      await p.getByLabel('篇名').fill('補寫昨天 YESTERDAY');
      await p.locator('.cm-content').click();
      await p.keyboard.type('昨天的回憶 SECRETBODY2');
      await expect(p.getByText('已儲存')).toBeVisible({ timeout: 5_000 });

      // 切回時間軸（Ctrl+1），確認三篇皆出現
      await p.keyboard.press('Control+1');
      await expect(p.getByRole('button', { name: /今天第一篇 MVPONE/ })).toBeVisible();
      await expect(p.getByRole('button', { name: /今天第二篇 DELETEME/ })).toBeVisible();
      await expect(p.getByRole('button', { name: /補寫昨天 YESTERDAY/ })).toBeVisible();

      // 4. 切換至「今天第二篇」並刪除（確認後自動切換至相鄰篇）
      await p.getByRole('button', { name: /今天第二篇 DELETEME/ }).click();
      await expect(p.getByLabel('篇名')).toHaveValue('今天第二篇 DELETEME');
      await p.getByRole('button', { name: '更多' }).click();
      await p.getByRole('menuitem', { name: '刪除這篇' }).click();
      await p.getByRole('button', { name: '刪除', exact: true }).click();
      await expect(p.getByRole('button', { name: /今天第二篇 DELETEME/ })).toHaveCount(0);

      // 5. 切換至第一篇並測試專注模式（進出不遺失游標與內容）
      await p.getByRole('button', { name: /今天第一篇 MVPONE/ }).click();
      await expect(p.getByLabel('篇名')).toHaveValue('今天第一篇 MVPONE');
      await p.keyboard.press('Control+Shift+F');
      await expect(p.getByRole('button', { name: '離開專注模式' })).toBeAttached();
      await p.keyboard.press('Escape');
      await expect(p.getByRole('button', { name: '專注模式' })).toBeVisible();

      // 6. 收合側邊欄（Ctrl+\）並變更主密碼
      await p.keyboard.press('Control+\\');
      await expect(p.getByRole('button', { name: '展開側邊欄' })).toBeVisible();

      await p.keyboard.press('Control+,');
      await p.getByLabel('目前主密碼', { exact: true }).fill('mvp-pass-01');
      await p.getByLabel('新主密碼', { exact: true }).fill('mvp-pass-02');
      await p.getByLabel('再次輸入新主密碼', { exact: true }).fill('mvp-pass-02');
      await p.getByRole('button', { name: '更新主密碼' }).click();
      await expect(p.getByText('已更新主密碼')).toBeVisible();
      await p.getByRole('button', { name: '關閉' }).click();
    } finally {
      await first.app.close();
    }

    // ── 第二階段：重開 App，驗證側邊欄收合狀態保留、新密碼解鎖、內容與圖片完好、恢復金鑰重設 ──
    const second = await launchWithRoot(root);
    try {
      const p = second.page;
      await expect(p.getByRole('button', { name: '解鎖' })).toBeVisible();

      await p.getByLabel('主密碼', { exact: true }).fill('mvp-pass-02');
      await p.getByRole('button', { name: '解鎖' }).click();
      await expect(p.getByLabel('篇名')).toHaveValue('今天第一篇 MVPONE');
      await expect(p.locator('.cm-image-widget__img')).toBeVisible();
      // 側邊欄收合狀態於重開後保留（A13）
      await expect(p.getByRole('button', { name: '展開側邊欄' })).toBeVisible();

      // 展開側邊欄確認兩篇（今天第一篇 + 昨天）都在
      await p.getByRole('button', { name: '展開側邊欄' }).click();
      await expect(p.getByRole('button', { name: /今天第一篇 MVPONE/ })).toBeVisible();
      await expect(p.getByRole('button', { name: /補寫昨天 YESTERDAY/ })).toBeVisible();

      // 上鎖並以離線恢復金鑰重設密碼，核對內容仍完整
      const reloadP = p.waitForEvent('load');
      await p.getByRole('button', { name: '上鎖' }).click();
      await reloadP;

      await p.getByRole('button', { name: '忘記密碼' }).click();
      await p.locator('#recovery-key-input').fill(recoveryKey);
      await p.getByLabel('新主密碼', { exact: true }).fill('mvp-pass-03');
      await p.getByLabel('再次輸入新主密碼', { exact: true }).fill('mvp-pass-03');
      await p.getByRole('button', { name: '重設密碼並解鎖' }).click();
      await expect(p.getByLabel('篇名')).toHaveValue('今天第一篇 MVPONE');
      await expect(p.locator('.cm-image-widget__img')).toBeVisible();
    } finally {
      await second.app.close();
    }

    // ── 第三階段：A7 全碟明文掃描（Vault 與 userData 不得有任何 UTF-8 / UTF-16LE 明文） ──
    const hits: string[] = [];
    const scanDir = async (dir: string) => {
      for (const entry of await readdir(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) {
          await scanDir(full);
        } else {
          const buf = await readFile(full).catch(() => null);
          if (!buf) continue;
          for (const marker of ['MVPONE', 'SECRETBODY1', 'SECRETBODY2', 'YESTERDAY', 'DELETEME']) {
            for (const enc of ['utf8', 'utf16le'] as const) {
              if (buf.includes(Buffer.from(marker, enc))) {
                hits.push(`${marker} (${enc}) in ${full}`);
              }
            }
          }
        }
      }
    };
    await scanDir(root);
    expect(hits).toEqual([]);
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});

test('B3、B4、B5、C：專注模式滑鼠操作更多選單、收合側邊欄 inert 防焦點、進出專注保留游標與捲動、關閉設定還原焦點', async () => {
  const root = await mkdtemp(join(tmpdir(), 'nocturne-e2e-m5-ux-'));
  const vaultDir = join(root, 'vault');
  await mkdir(vaultDir, { recursive: true });

  const { app, page } = await launchWithRoot(root);
  try {
    await createVaultThroughUi(app, page, vaultDir, 'ux-pass-01');

    // 先建立一篇長內容日記測試捲動與游標位置
    await page.getByLabel('篇名').fill('長文');
    await page.locator('.cm-content').click();
    await page.keyboard.insertText(Array.from({ length: 80 }, (_, i) => `行 ${i}`).join('\n'));
    await expect(page.getByText('已儲存')).toBeVisible({ timeout: 5_000 });

    // 1. C + B5：專注模式進出保留捲動位置與游標；Ctrl+, 開啟設定再按 Esc 焦點回到編輯器
    await page.locator('.cm-line', { hasText: '行 60' }).click();
    await page.waitForTimeout(200);
    const readEditorState = () =>
      page.evaluate(() => [
        Math.round(document.querySelector('.writing-pane')!.scrollTop),
        getSelection()?.anchorNode?.textContent ?? '',
        Boolean(document.activeElement?.closest('.cm-editor')),
      ]);

    const beforeFocus = await readEditorState();
    await page.keyboard.press('Control+Shift+F');
    await page.waitForTimeout(300);
    const duringFocus = await readEditorState();
    await page.keyboard.press('Escape');
    await page.waitForTimeout(300);
    const afterFocus = await readEditorState();

    expect(duringFocus[1]).toBe(beforeFocus[1]);
    expect(afterFocus).toEqual(beforeFocus);

    await page.keyboard.press('Control+,');
    await expect(page.getByText('變更主密碼')).toBeVisible();
    await page.keyboard.press('Escape');
    await page.waitForTimeout(150);
    expect((await readEditorState())[2]).toBe(true);

    // 2. B4：收合側邊欄與專注模式下，Shift+Tab 不得進入看不見的側邊欄
    for (const shortcut of ['Control+\\', 'Control+Shift+F']) {
      await page.getByLabel('篇名').focus();
      await page.keyboard.press(shortcut);
      await page.waitForTimeout(300);
      let hitSidebar = 0;
      for (let i = 0; i < 14; i++) {
        await page.keyboard.press('Shift+Tab');
        const inAside = await page.evaluate(() => Boolean(document.activeElement?.closest('.sidebar')));
        if (inAside) hitSidebar += 1;
      }
      expect(hitSidebar).toBe(0);
      await page.keyboard.press(shortcut);
      await page.waitForTimeout(250);
    }

    // 3. B3：專注模式下移至頂端淡入頂列，打開「更多」選單後移至選單項目仍可點到「刪除這篇」
    await page.keyboard.press('Control+Shift+F');
    await page.mouse.move(500, 300);
    await page.mouse.move(500, 20);
    await page.waitForTimeout(300);
    const moreBox = (await page.getByRole('button', { name: '更多' }).boundingBox())!;
    await page.mouse.move(moreBox.x + 8, moreBox.y + 8);
    await page.mouse.down();
    await page.mouse.up();

    const itemBox = (await page.getByRole('menuitem', { name: '刪除這篇' }).boundingBox())!;
    await page.mouse.move(itemBox.x + 20, itemBox.y + itemBox.height / 2, { steps: 5 });
    await page.waitForTimeout(300);
    await page.mouse.down();
    await page.mouse.up();
    await expect(page.getByText('刪除後無法復原')).toBeVisible({ timeout: 2_000 });
  } finally {
    await app.close();
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});
