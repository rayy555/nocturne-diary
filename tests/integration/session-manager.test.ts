import { mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FlushRequest } from '@shared/session';
import { generateRecoveryKey } from '../../src/main/crypto/recovery-key';
import { SessionManager } from '../../src/main/session/session-manager';
import { VaultSetupService } from '../../src/main/session/vault-setup';
import { SettingsStore } from '../../src/main/settings/settings-store';
import * as metaStore from '../../src/main/vault/meta-store';
import { AssetRepository } from '../../src/main/vault/asset-repository';

const FAST_KDF = { N: 2 ** 15, r: 8, p: 1 } as const;
const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'nocturne-session-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

async function setupCommittedVault(root: string, password: string) {
  const vaultDir = join(root, 'vault');
  const settings = new SettingsStore(join(root, 'settings.json'));
  await settings.load();

  const setup = new VaultSetupService({ kdfParams: FAST_KDF });
  const sel = setup.registerSelection({ vaultPath: vaultDir, kind: 'empty' });
  const prepared = await setup.prepare({ selectionId: sel.selectionId, password });
  const groupVal = prepared.recoveryKey.split('-')[prepared.confirmGroup - 1]!;
  const committed = await setup.commit({ setupId: prepared.setupId, confirmGroupValue: groupVal });
  setup.dispose();

  return { vaultDir, settings, committed, recoveryKey: prepared.recoveryKey };
}

describe('SessionManager 狀態機、上鎖順序與密碼重設（A3、A4）', () => {
  it('鎖定時拒絕所有內容操作；並行解鎖回傳 BUSY', async () => {
    const root = await makeTempDir();
    const { vaultDir, settings, committed } = await setupCommittedVault(root, 'password-one-123');
    committed.dek.fill(0);
    await settings.setVaultPath(vaultDir);

    const reloadRenderer = vi.fn();
    const manager = new SessionManager({
      settingsStore: settings,
      requestFlush: (req) => manager.flushComplete(req.requestId),
      reloadRenderer,
      kdfParams: FAST_KDF,
    });

    expect(await manager.initialize()).toEqual({
      status: 'locked',
      vaultPath: vaultDir,
      reason: 'startup',
    });

    await expect(manager.listEntries()).rejects.toMatchObject({ code: 'LOCKED' });
    await expect(manager.createEntry({ title: 'x', body: 'y' })).rejects.toMatchObject({ code: 'LOCKED' });

    const p1 = manager.unlock('password-one-123');
    const p2 = manager.unlock('password-one-123');
    await expect(p2).rejects.toMatchObject({ code: 'BUSY' });
    expect(await p1).toEqual({ status: 'unlocked', vaultPath: vaultDir });

    manager.dispose();
  });

  it('上鎖順序：先 flush 草稿、清零 DEK、呼叫 reload 恰好一次；flush 逾時仍照常上鎖', async () => {
    const root = await makeTempDir();
    const { vaultDir, settings, committed } = await setupCommittedVault(root, 'password-lock-test');
    // 保留同一份 Buffer 參照以驗證上鎖後全為 0
    const dekRef = committed.dek;

    const reloadRenderer = vi.fn();
    let flushEntryId = '';
    const manager = new SessionManager({
      settingsStore: settings,
      requestFlush: (req: FlushRequest) => {
        // 模擬 renderer 收到 flush 請求後儲存草稿並回報完成
        void manager
          .createEntry({ title: '最後草稿', body: '上鎖前最後一行' })
          .then((res) => {
            flushEntryId = res.entry.id;
            manager.flushComplete(req.requestId);
          });
      },
      reloadRenderer,
      kdfParams: FAST_KDF,
      flushTimeoutMs: 200,
    });

    await manager.enterUnlockedAfterCommit(vaultDir, dekRef);
    await manager.lock('manual');

    expect(manager.getState()).toEqual({ status: 'locked', vaultPath: vaultDir, reason: 'manual' });
    expect(reloadRenderer).toHaveBeenCalledTimes(1);
    // DEK 已全數清零
    expect(dekRef.every((b) => b === 0)).toBe(true);

    // 重新解鎖，確認上鎖前 flush 的草稿完整保存
    await manager.unlock('password-lock-test');
    const doc = await manager.getEntry(flushEntryId);
    expect(doc.body).toBe('上鎖前最後一行');

    // 測試 flush 永不回應時，逾時後仍照常上鎖
    const reloadTimeout = vi.fn();
    const manager2 = new SessionManager({
      settingsStore: settings,
      requestFlush: () => {
        // 刻意不呼叫 flushComplete
      },
      reloadRenderer: reloadTimeout,
      kdfParams: FAST_KDF,
      flushTimeoutMs: 80,
    });
    await manager2.initialize();
    await manager2.unlock('password-lock-test');
    await manager2.lock('idle');
    expect(manager2.getState()).toEqual({ status: 'locked', vaultPath: vaultDir, reason: 'idle' });
    expect(reloadTimeout).toHaveBeenCalledTimes(1);

    manager.dispose();
    manager2.dispose();
  });

  it('A3 + A4：變更密碼不改動 .enc 位元組；恢復金鑰可多次重設密碼並區分抄錯與不符', async () => {
    const root = await makeTempDir();
    const { vaultDir, settings, committed, recoveryKey } = await setupCommittedVault(
      root,
      'initial-pass-001',
    );

    const manager = new SessionManager({
      settingsStore: settings,
      requestFlush: (req) => manager.flushComplete(req.requestId),
      reloadRenderer: vi.fn(),
      kdfParams: FAST_KDF,
    });

    await manager.enterUnlockedAfterCommit(vaultDir, committed.dek);
    const created = await manager.createEntry({ title: '冬夜', body: '安靜的內容' });
    const encPath = join(vaultDir, 'entries', `${created.entry.id}.enc`);
    const bytesBefore = await readFile(encPath);

    // A3：改密碼
    await manager.changePassword({
      currentPassword: 'initial-pass-001',
      newPassword: 'changed-pass-002',
    });
    expect((await readFile(encPath)).equals(bytesBefore)).toBe(true);

    await manager.lock('manual');
    await expect(manager.unlock('initial-pass-001')).rejects.toMatchObject({ code: 'WRONG_PASSWORD' });
    await manager.unlock('changed-pass-002');
    expect((await manager.getEntry(created.entry.id)).body).toBe('安靜的內容');

    // A4：上鎖後以恢復金鑰重設
    await manager.lock('manual');

    // 抄錯 -> RECOVERY_KEY_MALFORMED
    await expect(
      manager.resetPassword({ recoveryKey: 'AAAA-BBBB-CCCC', newPassword: 'reset-pass-003' }),
    ).rejects.toMatchObject({ code: 'RECOVERY_KEY_MALFORMED' });

    // 另一把合法金鑰 -> RECOVERY_KEY_MISMATCH
    const otherKey = generateRecoveryKey().formatted;
    await expect(
      manager.resetPassword({ recoveryKey: otherKey, newPassword: 'reset-pass-003' }),
    ).rejects.toMatchObject({ code: 'RECOVERY_KEY_MISMATCH' });

    // 正確恢復金鑰 -> 成功重設並進入解鎖狀態
    const stateAfterReset = await manager.resetPassword({
      recoveryKey,
      newPassword: 'reset-pass-003',
    });
    expect(stateAfterReset).toEqual({ status: 'unlocked', vaultPath: vaultDir });
    expect((await manager.getEntry(created.entry.id)).body).toBe('安靜的內容');

    // 同一把恢復金鑰仍可再次使用
    await manager.lock('manual');
    await manager.resetPassword({ recoveryKey, newPassword: 'reset-pass-004' });
    await manager.lock('manual');
    await manager.unlock('reset-pass-004');
    expect((await manager.getEntry(created.entry.id)).body).toBe('安靜的內容');

    manager.dispose();
  });

  it('A1：改密碼途中上鎖不得包裹全零 DEK 或毀損金鑰槽', async () => {
    const root = await makeTempDir();
    const { vaultDir, settings, committed } = await setupCommittedVault(root, 'password-one');
    const manager = new SessionManager({
      settingsStore: settings,
      requestFlush: (req) => manager.flushComplete(req.requestId),
      reloadRenderer: vi.fn(),
      kdfParams: FAST_KDF,
    });
    await manager.enterUnlockedAfterCommit(vaultDir, committed.dek);
    await manager.createEntry({ title: 't', body: 'precious' });

    for (const delay of [0, 60, 120, 180, 240, 300]) {
      const ch = manager
        .changePassword({ currentPassword: 'password-one', newPassword: 'password-two' })
        .catch(() => undefined);
      await new Promise((r) => setTimeout(r, delay));
      await manager.lock('manual');
      await ch;

      let unlockedWith: string | null = null;
      for (const pw of ['password-one', 'password-two']) {
        try {
          await manager.unlock(pw);
          unlockedWith = pw;
          break;
        } catch (e) {
          if ((e as { code?: string }).code !== 'WRONG_PASSWORD') throw e;
        }
      }
      expect(unlockedWith).not.toBeNull();
      const list = await manager.listEntries();
      expect(list.entries).toHaveLength(1);
      expect(list.unreadableCount).toBe(0);

      if (unlockedWith === 'password-two') {
        await manager.changePassword({ currentPassword: 'password-two', newPassword: 'password-one' });
      }
    }

    manager.dispose();
  }, 60_000);

  it('A6：flushForQuit 後若使用者取消關閉，仍可繼續建立與儲存日記', async () => {
    const root = await makeTempDir();
    const { vaultDir, settings, committed } = await setupCommittedVault(root, 'password-one');
    const manager = new SessionManager({
      settingsStore: settings,
      requestFlush: (req) => manager.flushComplete(req.requestId),
      reloadRenderer: vi.fn(),
      kdfParams: FAST_KDF,
    });
    await manager.enterUnlockedAfterCommit(vaultDir, committed.dek);

    await manager.flushForQuit();
    expect(manager.getState().status).toBe('unlocked');
    await expect(manager.createEntry({ title: 'a', body: 'b' })).resolves.toBeTruthy();

    manager.dispose();
  });

  it('A7：舊 Vault 尚有待寫密文佇列時，切換至其他 Vault 回傳 BUSY 且不丟棄佇列', async () => {
    const root = await makeTempDir();
    const a = await setupCommittedVault(join(root, 'a'), 'password-one');
    const b = await setupCommittedVault(join(root, 'b'), 'password-one');
    b.committed.dek.fill(0);

    const manager = new SessionManager({
      settingsStore: a.settings,
      requestFlush: (req) => manager.flushComplete(req.requestId),
      reloadRenderer: vi.fn(),
      kdfParams: FAST_KDF,
    });
    await manager.enterUnlockedAfterCommit(a.vaultDir, a.committed.dek);

    // 讓 entries 目錄無法寫入，迫使寫入進入密文佇列
    await rm(join(a.vaultDir, 'entries'), { recursive: true });
    await writeFile(join(a.vaultDir, 'entries'), 'blocker');
    const res = await manager.createEntry({ title: 'a', body: 'must-not-lose' });
    expect(res.durability).toBe('pending');

    await manager.lock('manual');
    await expect(manager.openExisting(b.vaultDir)).rejects.toMatchObject({ code: 'BUSY' });
    expect(manager.hasPendingWrites()).toBe(true);

    manager.dispose();
  });

  it('B1：openExisting 與 unlock 並行互斥，狀態與 Vault 一致', async () => {
    const root = await makeTempDir();
    const a = await setupCommittedVault(join(root, 'a'), 'password-aaa');
    const b = await setupCommittedVault(join(root, 'b'), 'password-bbb');
    a.committed.dek.fill(0);
    b.committed.dek.fill(0);

    const manager = new SessionManager({
      settingsStore: a.settings,
      requestFlush: (req) => manager.flushComplete(req.requestId),
      reloadRenderer: vi.fn(),
      kdfParams: FAST_KDF,
    });
    await manager.openExisting(a.vaultDir);

    const [openRes, unlockRes] = await Promise.allSettled([
      manager.openExisting(b.vaultDir),
      manager.unlock('password-aaa'),
    ]);
    // 兩者不得同時破壞一致狀態
    expect(
      openRes.status === 'rejected' || unlockRes.status === 'rejected',
    ).toBe(true);

    const state = manager.getState();
    if (state.status === 'unlocked') {
      expect(state.vaultPath).toBe(a.vaultDir);
    }

    manager.dispose();
  });

  it('B2：孤兒圖片清理失敗不阻擋解鎖', async () => {
    const root = await makeTempDir();
    const { vaultDir, settings, committed } = await setupCommittedVault(root, 'password-one');
    committed.dek.fill(0);

    const manager = new SessionManager({
      settingsStore: settings,
      requestFlush: (req) => manager.flushComplete(req.requestId),
      reloadRenderer: vi.fn(),
      kdfParams: FAST_KDF,
    });
    await manager.openExisting(vaultDir);

    const spy = vi
      .spyOn(AssetRepository.prototype, 'removeUnreferenced')
      .mockRejectedValue(new Error('EPERM'));
    try {
      await expect(manager.unlock('password-one')).resolves.toMatchObject({ status: 'unlocked' });
    } finally {
      spy.mockRestore();
      manager.dispose();
    }
  });

  it('B5：vault-missing 在磁碟恢復後透過 refreshState 回到 locked', async () => {
    const root = await makeTempDir();
    const { vaultDir, settings, committed } = await setupCommittedVault(root, 'password-one');
    committed.dek.fill(0);

    const goneDir = `${vaultDir}-gone`;
    await settings.setVaultPath(vaultDir);
    await rename(vaultDir, goneDir);

    const manager = new SessionManager({
      settingsStore: settings,
      requestFlush: () => {},
      reloadRenderer: () => {},
      kdfParams: FAST_KDF,
    });
    await manager.initialize();
    expect(manager.getState().status).toBe('vault-missing');

    await rename(goneDir, vaultDir);
    expect((await manager.refreshState()).status).toBe('locked');

    manager.dispose();
  });

  it('B5：緩慢的 vault-missing 檢查不得覆蓋後來的解鎖狀態，之後仍可上鎖', async () => {
    const root = await makeTempDir();
    const { vaultDir, settings, committed } = await setupCommittedVault(root, 'password-one');
    await settings.setVaultPath(join(root, 'unplugged'));
    const manager: SessionManager = new SessionManager({
      settingsStore: settings,
      requestFlush: (req) => manager.flushComplete(req.requestId),
      reloadRenderer: () => {},
      kdfParams: FAST_KDF,
    });
    await manager.initialize();
    expect(manager.getState().status).toBe('vault-missing');

    const realReadMeta = metaStore.readMeta;
    let release = (): void => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const spy = vi.spyOn(metaStore, 'readMeta').mockImplementationOnce(async (dir) => {
      await gate;
      return realReadMeta(dir);
    });
    const slowRefresh = manager.refreshState();
    await manager.enterUnlockedAfterCommit(vaultDir, committed.dek);
    release();
    await slowRefresh;
    spy.mockRestore();

    expect(manager.getState()).toEqual({ status: 'unlocked', vaultPath: vaultDir });
    await manager.lock('idle');
    expect(committed.dek.every((b) => b === 0)).toBe(true);
    manager.dispose();
  });

  it('C1：resetPassword 新密碼不合格時回傳 WEAK_PASSWORD 且回到 locked', async () => {
    const root = await makeTempDir();
    const { vaultDir, settings, committed, recoveryKey } = await setupCommittedVault(
      root,
      'password-one',
    );
    committed.dek.fill(0);

    const manager = new SessionManager({
      settingsStore: settings,
      requestFlush: () => {},
      reloadRenderer: () => {},
      kdfParams: FAST_KDF,
    });
    await manager.openExisting(vaultDir);
    await expect(
      manager.resetPassword({ recoveryKey, newPassword: 'short' }),
    ).rejects.toMatchObject({ code: 'WEAK_PASSWORD' });
    expect(manager.getState().status).toBe('locked');
    manager.dispose();
  });
});
