import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rename, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { VAULT_META_BACKUP_FILE, VAULT_META_FILE } from '@shared/constants';
import type { VaultMeta } from '@shared/vault';
import { openEnvelope, sealEnvelope } from '../../src/main/crypto/envelope';
import { createKeySlot, unwrapDek } from '../../src/main/crypto/keys';
import { generateRecoveryKey } from '../../src/main/crypto/recovery-key';
import { AssetRepository } from '../../src/main/vault/asset-repository';
import { atomicWrite } from '../../src/main/vault/atomic-write';
import { EntryRepository } from '../../src/main/vault/entry-repository';
import { readMeta, writeMeta } from '../../src/main/vault/meta-store';
import { VaultFiles } from '../../src/main/vault/vault-files';

const FAST_KDF = { N: 2 ** 15, r: 8, p: 1 } as const;
const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'nocturne-int-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

function makeValidWebp(width = 16, height = 16): Buffer {
  const vp8l = Buffer.alloc(5);
  vp8l[0] = 0x2f;
  const bits = ((width - 1) & 0x3fff) | (((height - 1) & 0x3fff) << 14);
  vp8l.writeUInt32LE(bits >>> 0, 1);

  const chunkHeader = Buffer.alloc(8);
  chunkHeader.write('VP8L', 0, 4, 'ascii');
  chunkHeader.writeUInt32LE(vp8l.length, 4);
  const body = Buffer.concat([Buffer.from('WEBP', 'ascii'), chunkHeader, vp8l, Buffer.from([0])]);
  const riff = Buffer.alloc(8);
  riff.write('RIFF', 0, 4, 'ascii');
  riff.writeUInt32LE(body.length, 4);
  return Buffer.concat([riff, body]);
}

async function createSampleMeta(dek: Buffer, password: string): Promise<{ meta: VaultMeta; recoveryFormatted: string }> {
  const vaultId = randomUUID();
  const recovery = generateRecoveryKey();
  const now = new Date('2026-12-26T14:00:00.000Z');
  const meta: VaultMeta = {
    format: 'nocturne-vault',
    version: 1,
    vaultId,
    createdAt: now.toISOString(),
    cipher: 'aes-256-gcm',
    keySlots: {
      password: await createKeySlot({ vaultId, type: 'password', secret: password, dek, kdfParams: FAST_KDF, now }),
      recovery: await createKeySlot({ vaultId, type: 'recovery', secret: recovery.entropy, dek, kdfParams: FAST_KDF, now }),
    },
  };
  return { meta, recoveryFormatted: recovery.formatted };
}

describe('meta-store 與金鑰槽更新（含 A3）', () => {
  it('主檔損毀時退回備份；UNSUPPORTED_VERSION 不退回備份', async () => {
    const dir = await makeTempDir();
    const dek = randomBytes(32);
    const { meta } = await createSampleMeta(dek, 'old-password-123');

    await writeMeta(dir, meta, async (readBack) => {
      const unwrapped = await unwrapDek({ vaultId: readBack.vaultId, slot: readBack.keySlots.password, secret: 'old-password-123' });
      expect(unwrapped.equals(dek)).toBe(true);
    });

    // 損毀主檔
    await writeFile(join(dir, VAULT_META_FILE), '{broken-json', 'utf8');
    const fromBackup = await readMeta(dir);
    expect(fromBackup.usedBackup).toBe(true);
    expect(fromBackup.meta.vaultId).toBe(meta.vaultId);

    // 主檔版本大於 1：不得退回備份
    await writeFile(join(dir, VAULT_META_FILE), JSON.stringify({ ...meta, version: 2 }), 'utf8');
    await expect(readMeta(dir)).rejects.toMatchObject({ code: 'UNSUPPORTED_VERSION' });
  });

  it('第 2 步驗證失敗時備份維持不變', async () => {
    const dir = await makeTempDir();
    const dek = randomBytes(32);
    const { meta } = await createSampleMeta(dek, 'first-password');
    await writeMeta(dir, meta, async () => {});

    const backupBefore = await readFile(join(dir, VAULT_META_BACKUP_FILE), 'utf8');
    const updatedMeta: VaultMeta = {
      ...meta,
      keySlots: {
        ...meta.keySlots,
        password: await createKeySlot({
          vaultId: meta.vaultId,
          type: 'password',
          secret: 'second-password',
          dek,
          kdfParams: FAST_KDF,
        }),
      },
    };

    await expect(
      writeMeta(dir, updatedMeta, async () => {
        throw new Error('simulated verify failure');
      }),
    ).rejects.toThrow('simulated verify failure');

    const backupAfter = await readFile(join(dir, VAULT_META_BACKUP_FILE), 'utf8');
    expect(backupAfter).toBe(backupBefore);
  });

  it('A3：改密碼後主檔與備份皆無法用舊密碼解開，新密碼有效且 .enc 位元組不變', async () => {
    const dir = await makeTempDir();
    const dek = randomBytes(32);
    const vaultFiles = new VaultFiles(dir);
    await vaultFiles.ensureDirectories();
    const repo = new EntryRepository({ vaultFiles, dek, deviceId: 'dev-1' });
    const created = await repo.create({ title: '今晚', body: '測試內容' });
    const entryBytesBefore = await readFile(vaultFiles.entryPath(created.entry.id));

    const { meta } = await createSampleMeta(dek, 'old-password-99');
    await writeMeta(dir, meta, async () => {});

    const newMeta: VaultMeta = {
      ...meta,
      keySlots: {
        ...meta.keySlots,
        password: await createKeySlot({
          vaultId: meta.vaultId,
          type: 'password',
          secret: 'new-password-88',
          dek,
          kdfParams: FAST_KDF,
        }),
      },
    };

    await writeMeta(dir, newMeta, async (readBack) => {
      const check = await unwrapDek({ vaultId: readBack.vaultId, slot: readBack.keySlots.password, secret: 'new-password-88' });
      expect(check.equals(dek)).toBe(true);
    });

    const primaryMeta = JSON.parse(await readFile(join(dir, VAULT_META_FILE), 'utf8')) as VaultMeta;
    const backupMeta = JSON.parse(await readFile(join(dir, VAULT_META_BACKUP_FILE), 'utf8')) as VaultMeta;

    await expect(
      unwrapDek({ vaultId: primaryMeta.vaultId, slot: primaryMeta.keySlots.password, secret: 'old-password-99' }),
    ).rejects.toMatchObject({ code: 'WRONG_PASSWORD' });
    await expect(
      unwrapDek({ vaultId: backupMeta.vaultId, slot: backupMeta.keySlots.password, secret: 'old-password-99' }),
    ).rejects.toMatchObject({ code: 'WRONG_PASSWORD' });

    const dekFromNew = await unwrapDek({
      vaultId: primaryMeta.vaultId,
      slot: primaryMeta.keySlots.password,
      secret: 'new-password-88',
    });
    expect(dekFromNew.equals(dek)).toBe(true);

    const entryBytesAfter = await readFile(vaultFiles.entryPath(created.entry.id));
    expect(entryBytesAfter.equals(entryBytesBefore)).toBe(true);
  });
});

describe('EntryRepository & AssetRepository CRUD、刪除、孤兒清理與完整性（含 A8、A14）', () => {
  it('CRUD、revision 衝突不覆寫、未知欄位保留、tombstone 與重新載入', async () => {
    const dir = await makeTempDir();
    const dek = randomBytes(32);
    const vaultFiles = new VaultFiles(dir);
    await vaultFiles.ensureDirectories();

    const repo = new EntryRepository({ vaultFiles, dek, deviceId: 'dev-1' });
    const created = await repo.create({ title: '第一篇', body: '內容一' });
    expect(created.entry.revision).toBe(1);
    expect(created.durability).toBe('disk');

    // 模擬 v2 寫入未知頂層欄位
    const rawFile = await vaultFiles.readEntry(created.entry.id);
    const decrypted = JSON.parse(
      openEnvelope({ kind: 'entry', id: created.entry.id, dek, file: rawFile }).toString('utf8'),
    ) as Record<string, unknown>;
    decrypted['mood'] = 'calm';
    decrypted['tags'] = ['night'];
    await vaultFiles.writeEntry(
      created.entry.id,
      sealEnvelope({ kind: 'entry', id: created.entry.id, dek, plaintext: Buffer.from(JSON.stringify(decrypted), 'utf8') }),
    );

    const saved = await repo.save({
      id: created.entry.id,
      baseRevision: 1,
      title: '第一篇更新',
      body: '內容二',
    });
    expect(saved.entry.revision).toBe(2);

    // 衝突不得覆寫
    await expect(
      repo.save({ id: created.entry.id, baseRevision: 1, title: '舊版', body: '不應寫入' }),
    ).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });

    // 驗證未知欄位仍被保留
    const afterSaveRaw = await vaultFiles.readEntry(created.entry.id);
    const afterSaveObj = JSON.parse(
      openEnvelope({ kind: 'entry', id: created.entry.id, dek, file: afterSaveRaw }).toString('utf8'),
    ) as Record<string, unknown>;
    expect(afterSaveObj['mood']).toBe('calm');
    expect(afterSaveObj['tags']).toEqual(['night']);
    expect(afterSaveObj['title']).toBe('第一篇更新');

    // 重新 load 狀態一致
    const repo2 = new EntryRepository({ vaultFiles, dek, deviceId: 'dev-1' });
    await repo2.load();
    expect(repo2.list().entries).toHaveLength(1);
    expect((await repo2.get(created.entry.id)).body).toBe('內容二');

    // 刪除寫入 tombstone，移除原文與未知欄位，且不出現在 list/get
    await repo2.delete(created.entry.id);
    expect(repo2.list().entries).toHaveLength(0);
    await expect(repo2.get(created.entry.id)).rejects.toMatchObject({ code: 'NOT_FOUND' });

    const tombRaw = await vaultFiles.readEntry(created.entry.id);
    const tombObj = JSON.parse(
      openEnvelope({ kind: 'entry', id: created.entry.id, dek, file: tombRaw }).toString('utf8'),
    ) as Record<string, unknown>;
    expect(tombObj['deletedAt']).toBeTypeOf('string');
    expect(tombObj['title']).toBe('');
    expect(tombObj['body']).toBe('');
    expect(tombObj['mood']).toBeUndefined();

    const repo3 = new EntryRepository({ vaultFiles, dek, deviceId: 'dev-1' });
    await repo3.load();
    expect(repo3.list().entries).toHaveLength(0);
    expect(repo3.list().unreadableCount).toBe(0);
  });

  it('刪除日記時移除獨有圖片，保留被其他篇引用的圖片', async () => {
    const dir = await makeTempDir();
    const dek = randomBytes(32);
    const vaultFiles = new VaultFiles(dir);
    await vaultFiles.ensureDirectories();

    const assets = new AssetRepository({ vaultFiles, dek });
    const entries = new EntryRepository({ vaultFiles, dek, deviceId: 'dev-1', assetRepository: assets });

    const imgExclusive = await assets.importImage({ webp: makeValidWebp(), width: 16, height: 16 });
    const imgShared = await assets.importImage({ webp: makeValidWebp(), width: 16, height: 16 });

    const e1 = await entries.create({
      title: 'A',
      body: `![](${imgExclusive.url})\n![](${imgShared.url})`,
    });
    await entries.create({
      title: 'B',
      body: `![](${imgShared.url})`,
    });

    await entries.delete(e1.entry.id);

    await expect(assets.read(imgExclusive.id)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    const stillThere = await assets.read(imgShared.id);
    expect(stillThere.meta.id).toBe(imgShared.id);
  });

  it('孤兒圖片清理：三個條件各自不成立時皆不刪除，全部成立才刪除', async () => {
    const dir = await makeTempDir();
    const dek = randomBytes(32);
    const vaultFiles = new VaultFiles(dir);
    await vaultFiles.ensureDirectories();

    const nowMs = new Date('2026-12-26T14:00:00.000Z').getTime();
    const assets = new AssetRepository({ vaultFiles, dek, now: () => new Date(nowMs) });

    const referencedOld = await assets.importImage({ webp: makeValidWebp(), width: 16, height: 16 });
    const unreferencedFresh = await assets.importImage({ webp: makeValidWebp(), width: 16, height: 16 });
    const unreferencedOld = await assets.importImage({ webp: makeValidWebp(), width: 16, height: 16 });

    const eightDaysAgo = new Date(nowMs - 8 * 24 * 60 * 60 * 1000);
    const twoDaysAgo = new Date(nowMs - 2 * 24 * 60 * 60 * 1000);
    await utimes(vaultFiles.assetPath(referencedOld.id), eightDaysAgo, eightDaysAgo);
    await utimes(vaultFiles.assetPath(unreferencedOld.id), eightDaysAgo, eightDaysAgo);
    await utimes(vaultFiles.assetPath(unreferencedFresh.id), twoDaysAgo, twoDaysAgo);

    const referencedSet = new Set([referencedOld.id]);

    // 條件 3 不成立（unreadableCount > 0）：全部不刪
    expect(await assets.removeUnreferenced(referencedSet, 1)).toBe(0);
    expect((await assets.read(unreferencedOld.id)).meta.id).toBe(unreferencedOld.id);

    // 全部條件成立：只刪 unreferencedOld
    expect(await assets.removeUnreferenced(referencedSet, 0)).toBe(1);
    await expect(assets.read(unreferencedOld.id)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect((await assets.read(referencedOld.id)).meta.id).toBe(referencedOld.id);
    expect((await assets.read(unreferencedFresh.id)).meta.id).toBe(unreferencedFresh.id);
  });

  it('A8：對調兩個 .enc 檔名皆計入 unreadableCount，其他篇正常且檔案原樣保留', async () => {
    const dir = await makeTempDir();
    const dek = randomBytes(32);
    const vaultFiles = new VaultFiles(dir);
    await vaultFiles.ensureDirectories();

    const repo = new EntryRepository({ vaultFiles, dek, deviceId: 'dev-1' });
    const e1 = await repo.create({ title: '一', body: 'A' });
    const e2 = await repo.create({ title: '二', body: 'B' });
    const e3 = await repo.create({ title: '三', body: 'C' });

    const p1 = vaultFiles.entryPath(e1.entry.id);
    const p2 = vaultFiles.entryPath(e2.entry.id);
    const tmp = `${p1}.swap`;
    await rename(p1, tmp);
    await rename(p2, p1);
    await rename(tmp, p2);

    const swappedP1Before = await readFile(p1);
    const swappedP2Before = await readFile(p2);

    const repo2 = new EntryRepository({ vaultFiles, dek, deviceId: 'dev-1' });
    await repo2.load();
    const list = repo2.list();
    expect(list.unreadableCount).toBe(2);
    expect(list.entries.map((e) => e.id)).toEqual([e3.entry.id]);

    // 檔案原樣保留
    expect((await readFile(p1)).equals(swappedP1Before)).toBe(true);
    expect((await readFile(p2)).equals(swappedP2Before)).toBe(true);
  });

  it('A14：磁碟寫入失敗進入密文佇列，讀取取得最新內容，恢復後寫入磁碟', async () => {
    const dir = await makeTempDir();
    const dek = randomBytes(32);
    let diskDown = false;

    const vaultFiles = new VaultFiles(dir, {
      retryIntervalMs: 60_000,
      writeFile: async (targetPath, data) => {
        if (diskDown) {
          throw new Error('EIO');
        }
        await atomicWrite(targetPath, data);
      },
    });
    await vaultFiles.ensureDirectories();

    const repo = new EntryRepository({ vaultFiles, dek, deviceId: 'dev-1' });
    const created = await repo.create({ title: '初始', body: 'v1' });
    expect(created.durability).toBe('disk');

    diskDown = true;
    const pendingSave = await repo.save({
      id: created.entry.id,
      baseRevision: 1,
      title: '離線更新',
      body: 'v2-pending',
    });
    expect(pendingSave.durability).toBe('pending');
    expect(vaultFiles.hasPendingWrites()).toBe(true);

    // 佇列優先於磁碟
    const doc = await repo.get(created.entry.id);
    expect(doc.body).toBe('v2-pending');

    // 磁碟恢復後重試寫入
    diskDown = false;
    const flushed = await vaultFiles.flushPendingWrites();
    expect(flushed).toBe(true);
    expect(vaultFiles.hasPendingWrites()).toBe(false);

    // 確認真的寫進磁碟（以新實例讀回）
    const freshVaultFiles = new VaultFiles(dir);
    const repo2 = new EntryRepository({ vaultFiles: freshVaultFiles, dek, deviceId: 'dev-1' });
    await repo2.load();
    expect((await repo2.get(created.entry.id)).body).toBe('v2-pending');
    vaultFiles.stopRetryTimer();
  });

  it('A15：2,000 篇各 3 KB 的日記庫，掃描階段（不含 scrypt）少於 2 秒', async () => {
    const dir = await makeTempDir();
    const dek = randomBytes(32);
    const vaultFiles = new VaultFiles(dir);
    await vaultFiles.ensureDirectories();

    const body3Kb = '今晚的風很輕，書桌上只有一盞暖黃色的燈。'.repeat(55); // ~3 KB UTF-8
    const count = 2000;
    const writeBatch = 50;
    for (let i = 0; i < count; i += writeBatch) {
      await Promise.all(
        Array.from({ length: writeBatch }, (_, j) => {
          const idx = i + j;
          const id = randomUUID();
          const payload = {
            schema: 1,
            id,
            localDate: '2026-12-26',
            createdAt: new Date(1798200000000 + idx * 1000).toISOString(),
            tzOffsetMinutes: 480,
            updatedAt: new Date(1798200000000 + idx * 1000).toISOString(),
            revision: 1,
            deviceId: 'bench-dev',
            deletedAt: null,
            title: `日記 ${idx}`,
            body: body3Kb,
          };
          const encrypted = sealEnvelope({
            kind: 'entry',
            id,
            dek,
            plaintext: Buffer.from(JSON.stringify(payload), 'utf8'),
          });
          return writeFile(vaultFiles.entryPath(id), encrypted);
        }),
      );
    }

    const repo = new EntryRepository({ vaultFiles, dek, deviceId: 'bench-dev' });
    const start = performance.now();
    const { unreadableCount } = await repo.load();
    const elapsedMs = performance.now() - start;

    console.info(`[A15] 2000 entries x ~3KB load() elapsed: ${elapsedMs.toFixed(1)} ms`);
    expect(unreadableCount).toBe(0);
    expect(repo.list().entries).toHaveLength(count);
    expect(elapsedMs).toBeLessThan(2_000);
  });

  it('A4：同一篇儲存進行中刪除不得復活（20 次），相同 baseRevision 並行儲存恰一個成功', async () => {
    const dir = await makeTempDir();
    const dek = randomBytes(32);
    const vaultFiles = new VaultFiles(dir);
    await vaultFiles.ensureDirectories();

    // R4：儲存進行中刪除，20 次皆不得復活
    let revived = 0;
    for (let i = 0; i < 20; i++) {
      const repo = new EntryRepository({ vaultFiles, dek, deviceId: 'dev-1' });
      const created = await repo.create({ title: 'a', body: 'b' });
      const saveP = repo
        .save({ id: created.entry.id, baseRevision: 1, title: 'a2', body: 'b2' })
        .catch(() => undefined);
      await repo.delete(created.entry.id).catch(() => undefined);
      await saveP;
      if (repo.list().entries.length > 0) revived += 1;
    }
    expect(revived).toBe(0);

    // R5：兩個相同 baseRevision 並行儲存，恰一個成功且另一個為 REVISION_CONFLICT
    const repo2 = new EntryRepository({ vaultFiles, dek, deviceId: 'dev-1' });
    const created2 = await repo2.create({ title: 'init', body: 'body' });
    const results = await Promise.allSettled([
      repo2.save({ id: created2.entry.id, baseRevision: 1, title: 't1', body: 'b1' }),
      repo2.save({ id: created2.entry.id, baseRevision: 1, title: 't2', body: 'b2' }),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.find((r) => r.status === 'rejected');
    expect(rejected?.status === 'rejected' && rejected.reason).toMatchObject({
      code: 'REVISION_CONFLICT',
    });
  });

  it('C2：刪除日記時圖片刪除失敗不影響 delete 成功；unreadableCount > 0 時不立即刪圖', async () => {
    const dir = await makeTempDir();
    const dek = randomBytes(32);
    const vaultFiles = new VaultFiles(dir);
    await vaultFiles.ensureDirectories();

    const assets = new AssetRepository({ vaultFiles, dek });
    const entries = new EntryRepository({ vaultFiles, dek, deviceId: 'dev-1', assetRepository: assets });

    const img1 = await assets.importImage({ webp: makeValidWebp(), width: 16, height: 16 });
    const e1 = await entries.create({ title: 'A', body: `![](${img1.url})` });

    const delSpy = vi.spyOn(assets, 'delete').mockRejectedValueOnce(new Error('EPERM'));
    await expect(entries.delete(e1.entry.id)).resolves.toBeUndefined();
    delSpy.mockRestore();

    // 放入一個損毀的 .enc，使 unreadableCount > 0
    const img2 = await assets.importImage({ webp: makeValidWebp(), width: 16, height: 16 });
    const e2 = await entries.create({ title: 'B', body: `![](${img2.url})` });
    await writeFile(vaultFiles.entryPath(randomUUID()), Buffer.from('corrupt-bytes'));

    const entriesReloaded = new EntryRepository({
      vaultFiles,
      dek,
      deviceId: 'dev-1',
      assetRepository: assets,
    });
    await entriesReloaded.load();
    expect(entriesReloaded.list().unreadableCount).toBe(1);
    await entriesReloaded.delete(e2.entry.id);
    // unreadableCount > 0，圖片必須保留不刪除
    expect((await assets.read(img2.id)).meta.id).toBe(img2.id);
  });

  it('A1：資料夾暫時消失時 save() 不因讀檔 NOT_FOUND 失敗，保留未知欄位並進入密文佇列', async () => {
    const root = await makeTempDir();
    const vaultDir = join(root, 'vault');
    const goneDir = join(root, 'vault-gone');
    const dek = randomBytes(32);
    const vaultFiles = new VaultFiles(vaultDir, { retryIntervalMs: 60_000 });
    await vaultFiles.ensureDirectories();

    const repo = new EntryRepository({ vaultFiles, dek, deviceId: 'dev-1' });
    const created = await repo.create({ title: '原標', body: '原內文' });

    // 寫入未知欄位後重新 load 進索引
    const rawFile = await vaultFiles.readEntry(created.entry.id);
    const decrypted = JSON.parse(
      openEnvelope({ kind: 'entry', id: created.entry.id, dek, file: rawFile }).toString('utf8'),
    ) as Record<string, unknown>;
    decrypted['mood'] = 'serene';
    await vaultFiles.writeEntry(
      created.entry.id,
      sealEnvelope({
        kind: 'entry',
        id: created.entry.id,
        dek,
        plaintext: Buffer.from(JSON.stringify(decrypted), 'utf8'),
      }),
    );

    const repo2 = new EntryRepository({ vaultFiles, dek, deviceId: 'dev-1' });
    await repo2.load();

    // 模擬外接硬碟拔除（整座資料夾消失）
    await rename(vaultDir, goneDir);
    const pendingRes = await repo2.save({
      id: created.entry.id,
      baseRevision: 1,
      title: '拔除後續寫',
      body: 'after-unplug',
    });
    expect(pendingRes.durability).toBe('pending');
    expect(vaultFiles.hasPendingWrites()).toBe(true);

    // 接回硬碟並 flush，確認新內容與未知欄位都落檔
    await rename(goneDir, vaultDir);
    expect(await vaultFiles.flushPendingWrites()).toBe(true);

    const afterRaw = await readFile(vaultFiles.entryPath(created.entry.id));
    const afterObj = JSON.parse(
      openEnvelope({ kind: 'entry', id: created.entry.id, dek, file: afterRaw }).toString('utf8'),
    ) as Record<string, unknown>;
    expect(afterObj['body']).toBe('after-unplug');
    expect(afterObj['mood']).toBe('serene');
    vaultFiles.stopRetryTimer();
  });

  it('磁碟上已是 tombstone 時 save() 回傳 NOT_FOUND，不得讓已刪除的日記復活', async () => {
    const root = await makeTempDir();
    const dek = randomBytes(32);
    const vaultFiles = new VaultFiles(join(root, 'vault'));
    await vaultFiles.ensureDirectories();
    const stale = new EntryRepository({ vaultFiles, dek, deviceId: 'dev-1' });
    const { entry } = await stale.create({ title: '標', body: '內文' });

    // 另一個實例（例如另一台裝置）刪除同一篇，stale 的索引仍認為它存在
    const other = new EntryRepository({ vaultFiles, dek, deviceId: 'dev-2' });
    await other.load();
    await other.delete(entry.id);
    const tombstone = await readFile(vaultFiles.entryPath(entry.id));

    await expect(
      stale.save({ id: entry.id, baseRevision: 1, title: '標', body: '復活' }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect((await readFile(vaultFiles.entryPath(entry.id))).equals(tombstone)).toBe(true);
  });
});
