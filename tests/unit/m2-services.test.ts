import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ASSET_HOST, ASSET_SCHEME, VAULT_META_FILE } from '@shared/constants';
import { AppFailure } from '../../src/main/app-error';
import { createIpcDispatcher, type IpcHandlerMap } from '../../src/main/ipc/register';
import { createAssetProtocolHandler } from '../../src/main/protocol/asset-protocol';
import { VaultSetupService, type ClipboardAdapter } from '../../src/main/session/vault-setup';
import { DEFAULT_APP_SETTINGS } from '@shared/session';
import { SettingsStore } from '../../src/main/settings/settings-store';
import { AssetRepository } from '../../src/main/vault/asset-repository';
import { VaultFiles } from '../../src/main/vault/vault-files';
import { resolveVaultLocation } from '../../src/main/vault/vault-location';

const FAST_KDF = { N: 2 ** 15, r: 8, p: 1 } as const;
const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'nocturne-m2-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  vi.useRealTimers();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

describe('vault-location 路徑規則', () => {
  const projectRoot = resolve('.');

  it('拒絕專案目錄、其子目錄與指向專案的 junction/symlink', async () => {
    await expect(resolveVaultLocation(projectRoot, projectRoot)).rejects.toMatchObject({
      code: 'VAULT_PATH_FORBIDDEN',
    });
    await expect(resolveVaultLocation(join(projectRoot, 'src'), projectRoot)).rejects.toMatchObject({
      code: 'VAULT_PATH_FORBIDDEN',
    });

    const outer = await makeTempDir();
    const linkPath = join(outer, 'link-to-repo');
    await symlink(projectRoot, linkPath, process.platform === 'win32' ? 'junction' : 'dir');
    await expect(resolveVaultLocation(linkPath, projectRoot)).rejects.toMatchObject({
      code: 'VAULT_PATH_FORBIDDEN',
    });
  });

  it('空資料夾直接建立；非空改用 Nocturne 子資料夾；已含 meta 為 existing', async () => {
    const emptyDir = await makeTempDir();
    const rEmpty = await resolveVaultLocation(emptyDir, projectRoot);
    expect(rEmpty.kind).toBe('empty');

    const nonEmptyDir = await makeTempDir();
    await writeFile(join(nonEmptyDir, 'notes.txt'), 'hello', 'utf8');
    const rSub = await resolveVaultLocation(nonEmptyDir, projectRoot);
    expect(rSub.kind).toBe('subfolder');
    expect(rSub.vaultPath).toBe(join(rSub.vaultPath.slice(0, -'Nocturne'.length), 'Nocturne'));

    // Nocturne 子資料夾非空且非 Vault -> 拒絕
    await mkdir(join(nonEmptyDir, 'Nocturne'));
    await writeFile(join(nonEmptyDir, 'Nocturne', 'other.txt'), 'x', 'utf8');
    await expect(resolveVaultLocation(nonEmptyDir, projectRoot)).rejects.toMatchObject({
      code: 'VAULT_PATH_FORBIDDEN',
    });

    // 含 vault.meta.json -> existing
    const existingDir = await makeTempDir();
    await writeFile(join(existingDir, VAULT_META_FILE), '{}', 'utf8');
    const rExisting = await resolveVaultLocation(existingDir, projectRoot);
    expect(rExisting.kind).toBe('existing');
  });

  it('不得在安裝資料夾內建立新日記庫（含資料夾本身與子資料夾），但既有的仍可開啟', async () => {
    const installDir = await makeTempDir();
    const inner = join(installDir, 'diary');
    await mkdir(inner);
    for (const dir of [installDir, inner]) {
      await expect(resolveVaultLocation(dir, projectRoot, installDir)).rejects.toMatchObject({
        code: 'VAULT_PATH_FORBIDDEN',
      });
    }
    await writeFile(join(inner, VAULT_META_FILE), '{}', 'utf8');
    expect((await resolveVaultLocation(inner, projectRoot, installDir)).kind).toBe('existing');
    const outside = await makeTempDir();
    expect((await resolveVaultLocation(outside, projectRoot, installDir)).kind).toBe('empty');
  });
});

describe('VaultSetupService：prepare、逾時、剪貼簿清除', () => {
  it('prepare 後未 commit 磁碟無任何檔案；逾時回傳 SETUP_EXPIRED', async () => {
    const dir = await makeTempDir();
    let now = 1_000_000;
    const setup = new VaultSetupService({ now: () => now, ttlMs: 10_000, kdfParams: FAST_KDF });

    const sel = setup.registerSelection({ vaultPath: dir, kind: 'empty' });
    const prepared = await setup.prepare({ selectionId: sel.selectionId, password: 'valid-password-123' });

    // 磁碟無任何檔案
    expect(await readdir(dir)).toEqual([]);

    // 錯誤組別可重試且不失效
    await expect(
      setup.commit({ setupId: prepared.setupId, confirmGroupValue: 'XXXX' }),
    ).rejects.toMatchObject({ code: 'RECOVERY_KEY_MISMATCH' });

    // 逾時後 SETUP_EXPIRED
    now += 10_001;
    const correctGroup = prepared.recoveryKey.split('-')[prepared.confirmGroup - 1]!;
    await expect(
      setup.commit({ setupId: prepared.setupId, confirmGroupValue: correctGroup }),
    ).rejects.toMatchObject({ code: 'SETUP_EXPIRED' });

    setup.dispose();
  });

  it('複製恢復金鑰 60 秒後清除；期間剪貼簿若已變更則不清除', async () => {
    vi.useFakeTimers();
    const dir = await makeTempDir();
    let clipText = '';
    const clearSpy = vi.fn(() => {
      clipText = '';
    });
    const clipboard: ClipboardAdapter = {
      readText: () => clipText,
      writeText: (t) => {
        clipText = t;
      },
      clear: clearSpy,
    };

    const setup = new VaultSetupService({ clipboard, clipboardClearMs: 60_000, kdfParams: FAST_KDF });
    const sel = setup.registerSelection({ vaultPath: dir, kind: 'empty' });
    const prepared = await setup.prepare({ selectionId: sel.selectionId, password: 'valid-password-123' });

    // 案例 1：60 秒後未變更 -> 清除
    await setup.copyRecoveryKey(prepared.setupId);
    expect(clipText).toBe(prepared.recoveryKey);
    await vi.advanceTimersByTimeAsync(59_999);
    expect(clearSpy).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(clearSpy).toHaveBeenCalledTimes(1);
    expect(clipText).toBe('');

    // 案例 2：期間使用者複製別的內容 -> 不清除
    await setup.copyRecoveryKey(prepared.setupId);
    clipText = 'user copied something else';
    await vi.advanceTimersByTimeAsync(60_000);
    expect(clearSpy).toHaveBeenCalledTimes(1);
    expect(clipText).toBe('user copied something else');

    await setup.dispose();
  });

  it('A2：commit 不得覆寫已存在的 Vault', async () => {
    const dir = await makeTempDir();
    const vaultDir = join(dir, 'v');
    const setup = new VaultSetupService({ kdfParams: FAST_KDF });

    const selA = setup.registerSelection({ vaultPath: vaultDir, kind: 'empty' });
    const selB = setup.registerSelection({ vaultPath: vaultDir, kind: 'empty' });

    const prepA = await setup.prepare({ selectionId: selA.selectionId, password: 'password-one' });
    const cA = await setup.commit({
      setupId: prepA.setupId,
      confirmGroupValue: prepA.recoveryKey.split('-')[prepA.confirmGroup - 1]!,
    });
    cA.dek.fill(0);

    const metaBefore = await readFile(join(vaultDir, VAULT_META_FILE), 'utf8');
    const prepB = await setup.prepare({ selectionId: selB.selectionId, password: 'password-two' });
    await expect(
      setup.commit({
        setupId: prepB.setupId,
        confirmGroupValue: prepB.recoveryKey.split('-')[prepB.confirmGroup - 1]!,
      }),
    ).rejects.toMatchObject({ code: 'VAULT_ALREADY_EXISTS' });

    expect(await readFile(join(vaultDir, VAULT_META_FILE), 'utf8')).toBe(metaBefore);
    await setup.dispose();
  });

  it('並行 prepare 只有一個成功，另一個回傳 BUSY', async () => {
    const setup = new VaultSetupService({ kdfParams: FAST_KDF });
    const selections = ['a', 'b'].map((name) =>
      setup.registerSelection({ vaultPath: join('unused', name), kind: 'empty' }),
    );
    const [first, second] = await Promise.allSettled(
      selections.map((s) => setup.prepare({ selectionId: s.selectionId, password: 'password-one' })),
    );
    expect(first?.status).toBe('fulfilled');
    expect(second).toMatchObject({ status: 'rejected', reason: { code: 'BUSY' } });
    await setup.dispose();
  });

  it('A3：commit 進行中拒絕並行 prepare/commit，且逾時或 dispose 不得清零回傳的 DEK', async () => {
    const dir = await makeTempDir();
    const vaultDir = join(dir, 'v');
    const setup = new VaultSetupService({ kdfParams: FAST_KDF });

    const sel1 = setup.registerSelection({ vaultPath: vaultDir, kind: 'empty' });
    const sel2 = setup.registerSelection({ vaultPath: join(dir, 'v2'), kind: 'empty' });
    const prep = await setup.prepare({ selectionId: sel1.selectionId, password: 'password-one' });
    const groupVal = prep.recoveryKey.split('-')[prep.confirmGroup - 1]!;

    const commitPromise = setup.commit({ setupId: prep.setupId, confirmGroupValue: groupVal });
    await expect(
      setup.commit({ setupId: prep.setupId, confirmGroupValue: groupVal }),
    ).rejects.toMatchObject({ code: 'BUSY' });
    await expect(
      setup.prepare({ selectionId: sel2.selectionId, password: 'password-two' }),
    ).rejects.toMatchObject({ code: 'BUSY' });

    const committed = await commitPromise;
    expect(committed.dek.some((b) => b !== 0)).toBe(true);
    committed.dek.fill(0);
    await setup.dispose();
  });

  it('C4：剪貼簿寫入失敗回傳 IO_ERROR；dispose 等待非同步清除完成', async () => {
    const dir = await makeTempDir();
    let clip = '';
    let cleared = false;
    const asyncClip: ClipboardAdapter = {
      readText: async () => {
        await new Promise((r) => setTimeout(r, 10));
        return clip;
      },
      writeText: (t) => {
        clip = t;
      },
      clear: async () => {
        await new Promise((r) => setTimeout(r, 10));
        clip = '';
        cleared = true;
      },
    };
    const setup = new VaultSetupService({ clipboard: asyncClip, kdfParams: FAST_KDF });
    const sel = setup.registerSelection({ vaultPath: dir, kind: 'empty' });
    const prep = await setup.prepare({ selectionId: sel.selectionId, password: 'password-one' });
    await setup.copyRecoveryKey(prep.setupId);
    await setup.dispose();
    expect(cleared).toBe(true);

    const failingSetup = new VaultSetupService({
      clipboard: {
        readText: () => '',
        writeText: () => {
          throw new Error('clipboard locked');
        },
        clear: () => {},
      },
      kdfParams: FAST_KDF,
    });
    const sel2 = failingSetup.registerSelection({ vaultPath: dir, kind: 'empty' });
    const prep2 = await failingSetup.prepare({ selectionId: sel2.selectionId, password: 'password-one' });
    await expect(failingSetup.copyRecoveryKey(prep2.setupId)).rejects.toMatchObject({
      code: 'IO_ERROR',
    });
    await failingSetup.dispose();
  });
});

describe('SettingsStore（含 B8）', () => {
  it('設定檔損毀時回到預設值並產生新的 deviceId；不合法分鐘數拒絕', async () => {
    const dir = await makeTempDir();
    const file = join(dir, 'settings.json');
    await writeFile(file, '{corrupt', 'utf8');

    const store = new SettingsStore(file);
    await store.load();
    expect(store.getAppSettings()).toEqual({
      autoLockMinutes: 30,
      sidebarOpen: true,
      defaultView: 'timeline',
      pinFavorites: false,
      confirmFavoriteDelete: true,
      theme: 'dark',
      fontFamily: 'sans',
      fontSize: 'medium',
      wallpaperDim: 55,
      wallpaperBlur: 8,
      wallpaperParallax: false,
      portraitScale: 100,
      portraitOpacity: 85,
      wallpaper: null,
      portrait: null,
    });
    expect(store.getDeviceId()).toMatch(/^[0-9a-f-]{36}$/);

    await expect(store.updateAppSettings({ autoLockMinutes: 999 })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });

    const updated = await store.updateAppSettings({ autoLockMinutes: 15, sidebarOpen: false });
    expect(updated.autoLockMinutes).toBe(15);
    expect(updated.sidebarOpen).toBe(false);
  });

  it('B8：暫時讀不到時會重試；持續讀不到時，視窗移動不得覆寫原檔', async () => {
    const dir = await makeTempDir();
    const file = join(dir, 'settings.json');
    const original = new SettingsStore(file);
    await original.load();
    await original.setVaultPath('C:/vault/keep');
    const bytesBefore = await readFile(file, 'utf8');
    const busy = (): Promise<never> => Promise.reject(Object.assign(new Error('busy'), { code: 'EBUSY' }));
    const sleep = (): Promise<void> => Promise.resolve();

    let failures = 2;
    const recovered = new SettingsStore(file, {
      readFile: (path) => (failures-- > 0 ? busy() : readFile(path, 'utf8')),
      sleep,
    });
    await recovered.load();
    expect(recovered.getVaultPath()).toBe('C:/vault/keep');

    const blocked = new SettingsStore(file, { readFile: busy, sleep });
    await blocked.load();
    await blocked.setWindowBounds({ x: 1, y: 2, width: 900, height: 600 });
    expect(await readFile(file, 'utf8')).toBe(bytesBefore);
  });

  it('B8：並行寫入依序序列化，較早的 windowBounds 不得覆蓋較新的 vaultPath', async () => {
    const dir = await makeTempDir();
    const file = join(dir, 'settings.json');
    const store = new SettingsStore(file);
    await store.load();

    await Promise.all([
      store.setWindowBounds({ x: 10, y: 20, width: 1000, height: 700 }),
      store.setVaultPath('C:/vault/final'),
      store.setWindowBounds({ x: 30, y: 40, width: 1100, height: 750 }),
    ]);

    const reloaded = new SettingsStore(file);
    await reloaded.load();
    expect(reloaded.getVaultPath()).toBe('C:/vault/final');
    expect(reloaded.getWindowBounds()).toEqual({ x: 30, y: 40, width: 1100, height: 750 });
  });
});

describe('IPC Dispatcher 驗證與錯誤遮蔽', () => {
  function makeHandlers(overrides?: Partial<IpcHandlerMap>): IpcHandlerMap {
    const noop = () => {
      throw new AppFailure('LOCKED', 'locked');
    };
    return {
      'vault:choose-directory': noop,
      'vault:prepare': noop,
      'vault:copy-recovery-key': noop,
      'vault:commit': noop,
      'vault:open-existing': noop,
      'session:get-state': () => ({ status: 'no-vault' }),
      'session:unlock': noop,
      'session:lock': noop,
      'session:change-password': noop,
      'session:reset-password': noop,
      'session:flush-complete': () => undefined,
      'email-recovery:get-status': noop,
      'email-recovery:send-test': noop,
      'email-recovery:enable': noop,
      'email-recovery:disable': noop,
      'email-recovery:request-code': noop,
      'email-recovery:reset-password': noop,
      'email-recovery:take-reset-link': noop,
      'appearance:choose-media': noop,
      'appearance:remove-media': noop,
      'entries:list': noop,
      'entries:get': noop,
      'entries:create': noop,
      'entries:save': noop,
      'entries:delete': noop,
      'entries:search': noop,
      'assets:import-image': noop,
      'assets:pick-images': noop,
      'assets:read-picked-image': noop,
      'settings:get': () => ({ ...DEFAULT_APP_SETTINGS }),
      'settings:update': noop,
      'system:open-external': noop,
      'system:copy-vault-path': noop,
      ...overrides,
    };
  }

  it('拒絕非主框架來源、錯誤型別與多餘欄位', async () => {
    const dispatcher = createIpcDispatcher(makeHandlers());

    const unauthorized = await dispatcher.dispatch('session:get-state', undefined, false);
    expect(unauthorized).toEqual({
      ok: false,
      error: { code: 'INVALID_INPUT', message: 'Unauthorized IPC sender' },
    });

    const wrongType = await dispatcher.dispatch('entries:get', { id: 'not-a-uuid' }, true);
    expect(wrongType.ok).toBe(false);
    if (!wrongType.ok) expect(wrongType.error.code).toBe('INVALID_INPUT');

    const extraField = await dispatcher.dispatch(
      'settings:update',
      { autoLockMinutes: 30, unknownField: true },
      true,
    );
    expect(extraField.ok).toBe(false);
    if (!extraField.ok) expect(extraField.error.code).toBe('INVALID_INPUT');
  });

  it('未預期例外轉為 INTERNAL 且不洩漏原始訊息', async () => {
    const dispatcher = createIpcDispatcher(
      makeHandlers({
        'session:get-state': () => {
          throw new Error('SECRET_PLAINTEXT_SHOULD_NOT_LEAK');
        },
      }),
    );

    const res = await dispatcher.dispatch('session:get-state', undefined, true);
    expect(res).toEqual({
      ok: false,
      error: { code: 'INTERNAL', message: 'Internal error' },
    });
  });

  it('B6 + C3：過大圖片交由 AssetRepository 回傳 IMAGE_TOO_LARGE；無效日期回傳 INVALID_INPUT', async () => {
    const dir = await makeTempDir();
    const vaultFiles = new VaultFiles(dir);
    await vaultFiles.ensureDirectories();
    const assets = new AssetRepository({ vaultFiles, dek: randomBytes(32) });

    const dispatcher = createIpcDispatcher(
      makeHandlers({
        'assets:import-image': (input) => assets.importImage(input),
      }),
    );

    const tooBig = await dispatcher.dispatch(
      'assets:import-image',
      { webp: new Uint8Array(20 * 1024 * 1024 + 1), width: 10, height: 10 },
      true,
    );
    expect(tooBig).toMatchObject({ ok: false, error: { code: 'IMAGE_TOO_LARGE' } });

    const badDate = await dispatcher.dispatch(
      'entries:create',
      { localDate: '2026-99-99', title: 't', body: 'b' },
      true,
    );
    expect(badDate).toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } });
  });
});

describe('asset-protocol 安全性', () => {
  const validId = randomUUID();
  const sampleWebp = Buffer.from('RIFFxxxxWEBP');

  it('鎖定時回傳 403；非法 host、路徑穿越、非 UUID 回傳 404；解鎖時回傳正確標頭', async () => {
    let unlocked = false;
    const handler = createAssetProtocolHandler({
      isUnlocked: () => unlocked,
      readAsset: async (id) => {
        if (id !== validId) throw new AppFailure('NOT_FOUND', 'not found');
        return { webp: sampleWebp };
      },
    });

    const lockedRes = await handler(new Request(`${ASSET_SCHEME}://${ASSET_HOST}/${validId}`));
    expect(lockedRes.status).toBe(403);

    unlocked = true;
    expect((await handler(new Request(`${ASSET_SCHEME}://other/${validId}`))).status).toBe(404);
    expect((await handler(new Request(`${ASSET_SCHEME}://${ASSET_HOST}/not-a-uuid`))).status).toBe(404);
    expect((await handler({ url: `${ASSET_SCHEME}://${ASSET_HOST}/../${validId}` } as Request)).status).toBe(404);
    expect((await handler(new Request(`${ASSET_SCHEME}://${ASSET_HOST}/..%2F${validId}`))).status).toBe(404);
    expect((await handler(new Request(`${ASSET_SCHEME}://${ASSET_HOST}/${validId}?a=1`))).status).toBe(404);

    const okRes = await handler(new Request(`${ASSET_SCHEME}://${ASSET_HOST}/${validId}`));
    expect(okRes.status).toBe(200);
    expect(okRes.headers.get('Content-Type')).toBe('image/webp');
    expect(okRes.headers.get('Cache-Control')).toBe('no-store');
    expect(okRes.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(Buffer.from(await okRes.arrayBuffer()).equals(sampleWebp)).toBe(true);
  });
});
