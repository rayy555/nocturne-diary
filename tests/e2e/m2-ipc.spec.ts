import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { mkdir, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { launchApp } from './launch';

type E2eResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: { code: string; message: string } };

interface E2eNocturneApi {
  vault: {
    chooseDirectory(): Promise<
      E2eResult<{ selectionId: string; vaultPath: string; kind: string } | null>
    >;
    prepare(input: { selectionId: string; password: string }): Promise<
      E2eResult<{ setupId: string; recoveryKey: string; confirmGroup: number }>
    >;
    copyRecoveryKey(setupId: string): Promise<E2eResult<void>>;
    commit(input: {
      setupId: string;
      confirmGroupValue: string;
    }): Promise<E2eResult<{ status: string }>>;
  };
  session: {
    getState(): Promise<E2eResult<{ status: string }>>;
    unlock(password: string): Promise<E2eResult<{ status: string }>>;
    lock(): Promise<E2eResult<void>>;
    onFlushRequested(listener: (req: { requestId: string; reason: string }) => void): () => void;
    flushComplete(requestId: string): Promise<E2eResult<void>>;
  };
  entries: {
    list(): Promise<
      E2eResult<{
        entries: Array<{ id: string; title: string; starred: boolean; localDate: string }>;
        unreadableCount: number;
      }>
    >;
    get(id: string): Promise<E2eResult<{ id: string; title: string; body: string }>>;
    create(input: { title: string; body: string }): Promise<E2eResult<{ entry: { id: string } }>>;
    save(input: {
      id: string;
      baseRevision: number;
      title: string;
      body: string;
    }): Promise<E2eResult<{ entry: { id: string; revision: number } }>>;
    search(query: string): Promise<E2eResult<{ total: number }>>;
  };
  settings: {
    update(patch: { wallpaperBlur?: number }): Promise<E2eResult<unknown>>;
  };
  emailRecovery: {
    getStatus(): Promise<E2eResult<{ state: string }>>;
    enable(input: {
      currentPassword: string;
      email: string;
      appPassword: string;
    }): Promise<E2eResult<{ state: string }>>;
  };
  appearance: {
    chooseMedia(slot: 'wallpaper' | 'portrait'): Promise<E2eResult<unknown>>;
    removeMedia(slot: 'wallpaper' | 'portrait'): Promise<E2eResult<unknown>>;
  };
  assets: {
    importImage(input: {
      webp: Uint8Array;
      width: number;
      height: number;
    }): Promise<E2eResult<{ id: string; url: string }>>;
    pickImages(): Promise<E2eResult<Array<{ pickId: string; name: string }>>>;
    readPickedImage(pickId: string): Promise<E2eResult<Uint8Array>>;
  };
}

declare global {
  interface Window {
    nocturne: E2eNocturneApi;
  }
}

async function createVaultInPage(page: Page, copyRecoveryKey = false): Promise<void> {
  const ok = await page.evaluate(async (shouldCopy) => {
    const chosen = await window.nocturne.vault.chooseDirectory();
    if (!chosen.ok || chosen.value === null) return false;
    const prepared = await window.nocturne.vault.prepare({
      selectionId: chosen.value.selectionId,
      password: 'e2e-night-password',
    });
    if (!prepared.ok) return false;
    if (shouldCopy) {
      const copied = await window.nocturne.vault.copyRecoveryKey(prepared.value.setupId);
      if (!copied.ok) return false;
    }
    const confirmVal = prepared.value.recoveryKey.split('-')[prepared.value.confirmGroup - 1]!;
    const committed = await window.nocturne.vault.commit({
      setupId: prepared.value.setupId,
      confirmGroupValue: confirmVal,
    });
    return committed.ok;
  }, copyRecoveryKey);
  expect(ok).toBe(true);
}

async function registerDraftFlushHandler(page: Page): Promise<void> {
  await page.evaluate(() => {
    window.nocturne.session.onFlushRequested((req) => {
      void window.nocturne.entries
        .create({ title: '最後草稿', body: 'flush-saved' })
        .then(() => window.nocturne.session.flushComplete(req.requestId));
    });
  });
}

test('M2 IPC 完整生命週期：建立、寫入、上鎖 reload、解鎖與讀取', async () => {
  const { app, page, root, close } = await launchApp();
  try {
    const vaultDir = join(root, 'test-vault');
    await mkdir(vaultDir, { recursive: true });

    await app.evaluate(({ dialog }, targetDir) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [targetDir] });
    }, vaultDir);

    const initialState = await page.evaluate(() => window.nocturne.session.getState());
    expect(initialState).toEqual({ ok: true, value: { status: 'no-vault' } });

    const chosen = await page.evaluate(() => window.nocturne.vault.chooseDirectory());
    expect(chosen.ok).toBe(true);
    if (!chosen.ok || chosen.value === null) throw new Error('chooseDirectory failed');
    expect(chosen.value.kind).toBe('empty');

    const prepared = await page.evaluate(
      (selectionId) =>
        window.nocturne.vault.prepare({ selectionId, password: 'e2e-night-password' }),
      chosen.value.selectionId,
    );
    expect(prepared.ok).toBe(true);
    if (!prepared.ok) throw new Error('prepare failed');
    expect(await readdir(vaultDir)).toEqual([]);

    const confirmVal = prepared.value.recoveryKey.split('-')[prepared.value.confirmGroup - 1]!;
    const committed = await page.evaluate(
      (input) => window.nocturne.vault.commit(input),
      { setupId: prepared.value.setupId, confirmGroupValue: confirmVal },
    );
    expect(committed.ok).toBe(true);
    if (!committed.ok) throw new Error('commit failed');
    expect(committed.value.status).toBe('unlocked');

    const created = await page.evaluate(() =>
      window.nocturne.entries.create({ title: '今晚', body: '星光很安靜。' }),
    );
    expect(created.ok).toBe(true);
    if (!created.ok) throw new Error('create failed');
    const entryId = created.value.entry.id;

    const reloadPromise = page.waitForEvent('load');
    await page.evaluate(() => {
      window.nocturne.session.onFlushRequested((req) => {
        void window.nocturne.session.flushComplete(req.requestId);
      });
      void window.nocturne.session.lock();
    });
    await reloadPromise;

    const lockedState = await page.evaluate(() => window.nocturne.session.getState());
    expect(lockedState.ok).toBe(true);
    if (!lockedState.ok) throw new Error('getState failed');
    expect(lockedState.value.status).toBe('locked');

    const listWhileLocked = await page.evaluate(() => window.nocturne.entries.list());
    expect(listWhileLocked).toEqual({
      ok: false,
      error: { code: 'LOCKED', message: 'Vault is locked' },
    });

    const badUnlock = await page.evaluate(() =>
      window.nocturne.session.unlock('wrong-password-xx'),
    );
    expect(badUnlock.ok).toBe(false);
    if (!badUnlock.ok) expect(badUnlock.error.code).toBe('WRONG_PASSWORD');

    const unlocked = await page.evaluate(() =>
      window.nocturne.session.unlock('e2e-night-password'),
    );
    expect(unlocked.ok).toBe(true);

    const fetched = await page.evaluate((id) => window.nocturne.entries.get(id), entryId);
    expect(fetched.ok).toBe(true);
    if (!fetched.ok) throw new Error('get failed');
    expect(fetched.value.title).toBe('今晚');
    expect(fetched.value.body).toBe('星光很安靜。');
  } finally {
    await close();
  }
});

for (const how of ['window.close', 'app.quit'] as const) {
  test(`A5：${how} 結束前皆須完成草稿 flush`, async () => {
    const launched = await launchApp();
    try {
      const vaultDir = join(launched.root, 'v');
      await mkdir(vaultDir, { recursive: true });
      await launched.app.evaluate(({ dialog }, targetDir) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [targetDir] });
      }, vaultDir);

      await createVaultInPage(launched.page);
      await registerDraftFlushHandler(launched.page);

      const closed = launched.app.waitForEvent('close');
      await launched.app.evaluate(({ app, BrowserWindow }, trigger) => {
        setTimeout(() => {
          if (trigger === 'app.quit') {
            app.quit();
          } else {
            BrowserWindow.getAllWindows()[0]?.close();
          }
        }, 50);
      }, how);
      await closed;

      expect(readdirSync(join(vaultDir, 'entries'))).toHaveLength(1);
    } finally {
      await launched.close().catch(() => undefined);
    }
  });
}

test('Ctrl+L 上鎖並 flush；真實 Chromium WebP 可匯入顯示，上鎖後圖片網址不可載入', async () => {
  const launched = await launchApp();
  try {
    const vaultDir = join(launched.root, 'v');
    await mkdir(vaultDir, { recursive: true });
    await launched.app.evaluate(({ dialog }, targetDir) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [targetDir] });
    }, vaultDir);

    await createVaultInPage(launched.page);

    const imgResult = await launched.page.evaluate(async () => {
      const canvas = new OffscreenCanvas(300, 200);
      const ctx = canvas.getContext('2d')!;
      ctx.fillStyle = '#d0a874';
      ctx.fillRect(0, 0, 150, 200);
      const blob = await canvas.convertToBlob({ type: 'image/webp', quality: 0.82 });
      const res = await window.nocturne.assets.importImage({
        webp: new Uint8Array(await blob.arrayBuffer()),
        width: 300,
        height: 200,
      });
      if (!res.ok) return { ok: false as const, error: res.error.code };
      const naturalWidth = await new Promise<number>((resolve) => {
        const img = new Image();
        img.onload = () => resolve(img.naturalWidth);
        img.onerror = () => resolve(-1);
        img.src = res.value.url;
      });
      return { ok: true as const, naturalWidth, url: res.value.url };
    });

    expect(imgResult.ok).toBe(true);
    if (!imgResult.ok) throw new Error('importImage failed');
    expect(imgResult.naturalWidth).toBe(300);

    await registerDraftFlushHandler(launched.page);

    const reloadPromise = launched.page.waitForEvent('load');
    await launched.app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.webContents.sendInputEvent({
        type: 'keyDown',
        keyCode: 'L',
        modifiers: [process.platform === 'darwin' ? 'meta' : 'control'],
      });
    });
    await reloadPromise;

    expect(readdirSync(join(vaultDir, 'entries'))).toHaveLength(1);

    const afterLockLoad = await launched.page.evaluate(
      (url) =>
        new Promise<'shown' | 'blocked'>((resolve) => {
          const img = new Image();
          img.onload = () => resolve('shown');
          img.onerror = () => resolve('blocked');
          img.src = url;
        }),
      imgResult.url,
    );
    expect(afterLockLoad).toBe('blocked');
  } finally {
    await launched.close();
  }
});

test('C4：結束 App 時清除剪貼簿中的恢復金鑰', async () => {
  const launched = await launchApp();
  try {
    const vaultDir = join(launched.root, 'v');
    const clipLog = join(launched.root, 'clip.log');
    await mkdir(vaultDir, { recursive: true });

    await launched.app.evaluate(
      ({ dialog, clipboard }, args) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [args.dir] });
        const fs = process.getBuiltinModule('node:fs') as typeof import('node:fs');
        let value = '';
        clipboard.writeText = ((t: string) => {
          value = t;
          fs.appendFileSync(args.log, 'write\n');
        }) as typeof clipboard.writeText;
        clipboard.readText = (async () => value) as unknown as typeof clipboard.readText;
        clipboard.clear = (() => {
          value = '';
          fs.appendFileSync(args.log, 'clear\n');
        }) as typeof clipboard.clear;
      },
      { dir: vaultDir, log: clipLog },
    );

    await createVaultInPage(launched.page, true);
    const closed = launched.app.waitForEvent('close');
    await launched.app.evaluate(({ BrowserWindow }) => {
      setTimeout(() => BrowserWindow.getAllWindows()[0]?.close(), 50);
    });
    await closed;

    expect(existsSync(clipLog)).toBe(true);
    expect(readFileSync(clipLog, 'utf8')).toContain('clear');
  } finally {
    await launched.close().catch(() => undefined);
  }
});

test('B4：正式版選單不得提供會略過 flush 的 Reload 項目', async () => {
  const launched = await launchApp();
  try {
    const roles = await launched.app.evaluate(({ Menu }) =>
      (Menu.getApplicationMenu()?.items ?? []).flatMap(
        (item) => item.submenu?.items.map((sub) => String(sub.role ?? '')) ?? [],
      ),
    );
    expect(roles.filter((r) => /reload/i.test(r))).toEqual([]);
  } finally {
    await launched.close();
  }
});
