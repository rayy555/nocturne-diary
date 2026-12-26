import { randomBytes } from 'node:crypto';
import { mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_APP_SETTINGS } from '@shared/session';
import { openEnvelope, sealEnvelope } from '../../src/main/crypto/envelope';
import { SettingsStore } from '../../src/main/settings/settings-store';
import { EntryRepository } from '../../src/main/vault/entry-repository';
import { VaultFiles } from '../../src/main/vault/vault-files';

let dir: string;
let dek: Buffer;
let files: VaultFiles;
let repo: EntryRepository;

const open = () => new EntryRepository({ vaultFiles: files, dek, deviceId: 'device' });
const encPath = (id: string) => join(dir, 'entries', `${id}.enc`);

async function readPayload(id: string): Promise<Record<string, unknown>> {
  const file = await readFile(encPath(id));
  return JSON.parse(openEnvelope({ kind: 'entry', id, dek, file }).toString('utf8'));
}

async function writePayload(id: string, payload: Record<string, unknown>): Promise<void> {
  const plaintext = Buffer.from(JSON.stringify(payload), 'utf8');
  await writeFile(encPath(id), sealEnvelope({ kind: 'entry', id, dek, plaintext }));
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'nocturne-fav-'));
  dek = randomBytes(32);
  files = new VaultFiles(dir);
  await files.ensureDirectories();
  repo = open();
});

afterEach(async () => {
  files.stopRetryTimer();
  await rm(dir, { recursive: true, force: true });
});

describe('珍藏欄位（CRYPTO_STORAGE §4.1）', () => {
  it('新日記不帶欄位；珍藏後重新載入仍在；省略時維持原狀；取消後移除欄位', async () => {
    const { entry } = await repo.create({ title: '甲', body: '內容' });
    expect(entry.starred).toBe(false);
    expect(await readPayload(entry.id)).not.toHaveProperty('starred');

    const on = await repo.save({ id: entry.id, baseRevision: 1, title: '甲', body: '內容', starred: true });
    expect(on.entry).toMatchObject({ starred: true, revision: 2 });
    const text = await repo.save({ id: entry.id, baseRevision: 2, title: '甲', body: '改過' });
    expect(text.entry).toMatchObject({ starred: true, revision: 3 });

    repo = open();
    await repo.load();
    expect(repo.list().entries[0]).toMatchObject({ starred: true });
    expect(await repo.get(entry.id)).toMatchObject({ starred: true, body: '改過' });

    const off = await repo.save({ id: entry.id, baseRevision: 3, title: '甲', body: '改過', starred: false });
    expect(off.entry.starred).toBe(false);
    expect(await readPayload(entry.id)).not.toHaveProperty('starred');
  });

  it('空白稿先珍藏再寫，create 一次寫入；搜尋可只找珍藏', async () => {
    const a = await repo.create({ title: '雨夜', body: '', starred: true });
    await repo.create({ title: '雨天', body: '' });
    expect(a.entry.starred).toBe(true);
    expect(repo.search('雨').total).toBe(2);
    expect(repo.search('雨', { starredOnly: true }).hits.map((h) => h.id)).toEqual([a.entry.id]);
    expect(repo.search('雪', { starredOnly: true })).toEqual({ total: 0, hits: [] });
  });

  it('舊日記視為未珍藏；欄位型別不正確時仍可讀取；其他未知欄位照常保留', async () => {
    const { entry } = await repo.create({ title: '舊', body: '內容' });
    const payload = await readPayload(entry.id);
    await writePayload(entry.id, { ...payload, starred: 'yes', mood: 'calm' });
    repo = open();
    expect(await repo.load()).toEqual({ unreadableCount: 0 });
    expect(repo.list().entries[0]!.starred).toBe(false);
    await repo.save({ id: entry.id, baseRevision: 1, title: '舊', body: '內容', starred: true });
    expect(await readPayload(entry.id)).toMatchObject({ starred: true, mood: 'calm', body: '內容' });
  });

  it('磁碟拔除期間珍藏與寫字都進入待寫佇列，接回後保留珍藏；刪除後 tombstone 不留欄位', async () => {
    const { entry } = await repo.create({ title: '甲', body: '一' });
    await rename(dir, `${dir}-gone`);
    const star = await repo.save({ id: entry.id, baseRevision: 1, title: '甲', body: '一', starred: true });
    expect(star.durability).toBe('pending');
    const text = await repo.save({ id: entry.id, baseRevision: 2, title: '甲', body: '一二' });
    expect(text).toMatchObject({ durability: 'pending', entry: { starred: true } });
    await rename(`${dir}-gone`, dir);
    expect(await files.flushPendingWrites()).toBe(true);
    expect(await readPayload(entry.id)).toMatchObject({ starred: true, body: '一二', revision: 3 });

    // 上鎖重開後索引來自磁碟，再拔除一次：由索引組出的內容也要帶著珍藏
    repo = open();
    await repo.load();
    await rename(dir, `${dir}-gone`);
    await repo.save({ id: entry.id, baseRevision: 3, title: '甲', body: '一二三' });
    await rename(`${dir}-gone`, dir);
    await files.flushPendingWrites();
    expect(await readPayload(entry.id)).toMatchObject({ starred: true, body: '一二三' });

    await repo.delete(entry.id);
    expect(await readPayload(entry.id)).not.toHaveProperty('starred');
  });
});

describe('珍藏設定（settings.json）', () => {
  const base = { vaultPath: 'C:/vault/keep', deviceId: crypto.randomUUID(), autoLockMinutes: 15, sidebarOpen: false };

  it.each([
    ['v1', { ...base, sidebarView: 'calendar' }],
    ['v2.0', { ...base, sidebarView: 'timeline', theme: 'light', fontFamily: 'serif', fontSize: 'large' }],
    ['較新版本', { ...base, theme: 'light', somethingNew: { a: 1 } }],
  ])('%s 的設定檔沿用原值並補上珍藏預設值，不會被重設', async (_name, stored) => {
    const path = join(dir, 'settings.json');
    await writeFile(path, JSON.stringify(stored));
    const store = new SettingsStore(path);
    await store.load();
    expect(store.getVaultPath()).toBe('C:/vault/keep');
    expect(store.getDeviceId()).toBe(base.deviceId);
    const { sidebarView: _legacy, vaultPath: _path, deviceId: _device, somethingNew: _new, ...kept } =
      stored as Record<string, unknown>;
    expect(store.getAppSettings()).toEqual({ ...DEFAULT_APP_SETTINGS, ...kept });
    expect(store.getAppSettings()).toMatchObject({
      defaultView: 'timeline',
      pinFavorites: false,
      confirmFavoriteDelete: true,
    });
  });

  it('三個設定可寫入並在重新載入後保留', async () => {
    const path = join(dir, 'settings.json');
    const store = new SettingsStore(path);
    await store.load();
    const patch = { defaultView: 'favorites', pinFavorites: true, confirmFavoriteDelete: false } as const;
    expect(await store.updateAppSettings(patch)).toMatchObject(patch);
    const reloaded = new SettingsStore(path);
    await reloaded.load();
    expect(reloaded.getAppSettings()).toMatchObject(patch);
  });
});
