import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rename, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openEnvelope } from '../../src/main/crypto/envelope';
import { EntryRepository } from '../../src/main/vault/entry-repository';
import { VaultFiles } from '../../src/main/vault/vault-files';

let dir: string;
let dek: Buffer;
let files: VaultFiles;
let repo: EntryRepository;

const reopen = async () => {
  repo = new EntryRepository({ vaultFiles: files, dek, deviceId: 'device' });
  await repo.load();
};
const readPayload = async (id: string) =>
  JSON.parse(
    openEnvelope({ kind: 'entry', id, dek, file: await readFile(join(dir, 'entries', `${id}.enc`)) }).toString('utf8'),
  ) as Record<string, unknown>;
const image = (id: string) => `![](nocturne-asset://image/${id})`;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'nocturne-moment-'));
  dek = randomBytes(32);
  files = new VaultFiles(dir);
  await files.ensureDirectories();
  await reopen();
});

afterEach(async () => {
  files.stopRetryTimer();
  await rm(dir, { recursive: true, force: true });
});

describe('修改日期與時間（EntryRepository）', () => {
  it('同時更新 localDate 與 createdAt、重排清單，時差與內文不變；重新載入後仍在', async () => {
    const first = (await repo.create({ title: '過午夜', body: '補寫昨天' })).entry;
    const second = (await repo.create({ title: '較晚', body: '' })).entry;
    const { entry } = await repo.save({
      id: second.id,
      baseRevision: 1,
      title: '較晚',
      body: '連同還沒存的字',
      moment: { localDate: '2020-02-29', time: '23:50' },
    });
    expect(entry).toMatchObject({ localDate: '2020-02-29', revision: 2, tzOffsetMinutes: second.tzOffsetMinutes });
    const local = new Date(Date.parse(entry.createdAt) + entry.tzOffsetMinutes * 60_000).toISOString();
    expect(local.slice(0, 16)).toBe('2020-02-29T23:50');
    expect(entry.createdAt.slice(17)).toBe(second.createdAt.slice(17));

    await reopen();
    expect(repo.list().entries.map((e) => e.id)).toEqual([first.id, second.id]);
    expect(await repo.get(second.id)).toMatchObject({ localDate: '2020-02-29', body: '連同還沒存的字' });

    // 之後的一般儲存不得把日期改回去
    const later = await repo.save({ id: second.id, baseRevision: 2, title: '較晚', body: '再寫' });
    expect(later.entry).toMatchObject({ localDate: '2020-02-29', createdAt: entry.createdAt });
  });

  it('第一次存檔就帶日期時間；與珍藏可同時送出', async () => {
    const { entry } = await repo.create({
      localDate: '2026-12-20',
      moment: { localDate: '2026-12-19', time: '08:05' },
      title: '',
      body: '補寫',
    });
    expect(entry.localDate).toBe('2026-12-19');
    const saved = await repo.save({
      id: entry.id,
      baseRevision: 1,
      title: '',
      body: '補寫',
      starred: true,
      moment: { localDate: '2026-12-18', time: '08:05' },
    });
    expect(saved.entry).toMatchObject({ localDate: '2026-12-18', starred: true });
    expect(await readPayload(entry.id)).not.toHaveProperty('moment');
  });

  it('版本不符時不改日期；磁碟拔除期間的修改在接回後寫入', async () => {
    const { entry } = await repo.create({ title: '甲', body: '一' });
    const moment = { localDate: '2026-01-01', time: '00:00' };
    await expect(
      repo.save({ id: entry.id, baseRevision: 9, title: '甲', body: '一', moment }),
    ).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
    expect(repo.list().entries[0]!.localDate).toBe(entry.localDate);

    await rename(dir, `${dir}-gone`);
    const pending = await repo.save({ id: entry.id, baseRevision: 1, title: '甲', body: '一', moment });
    expect(pending).toMatchObject({ durability: 'pending', entry: { localDate: '2026-01-01' } });
    await rename(`${dir}-gone`, dir);
    expect(await files.flushPendingWrites()).toBe(true);
    expect(await readPayload(entry.id)).toMatchObject({ localDate: '2026-01-01', revision: 2 });
  });
});

describe('卡片縮圖的圖片參考', () => {
  it('索引記住第一張圖片的 id，隨內文增刪更新；磁碟檔案不增加欄位', async () => {
    const [a, b] = [randomUUID(), randomUUID()];
    const { entry } = await repo.create({ title: '', body: `前\n${image(a)}\n${image(b)}\n` });
    expect(entry.firstImageAssetId).toBe(a);
    const swapped = await repo.save({ id: entry.id, baseRevision: 1, title: '', body: `${image(b)}\n` });
    expect(swapped.entry.firstImageAssetId).toBe(b);
    await reopen();
    expect(repo.list().entries[0]!.firstImageAssetId).toBe(b);
    const none = await repo.save({ id: entry.id, baseRevision: 2, title: '', body: '沒有圖片' });
    expect(none.entry.firstImageAssetId).toBeNull();
    expect(Object.keys(await readPayload(entry.id))).not.toContain('firstImageAssetId');
  });
});
