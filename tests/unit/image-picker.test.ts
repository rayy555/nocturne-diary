import { mkdir, mkdtemp, rm, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IMAGE_MAX_SOURCE_BYTES, IMAGE_PICK_MAX_FILES } from '@shared/constants';
import { ipcInputSchemas } from '../../src/main/ipc/schemas';
import { hasImageSignature, ImagePicker } from '../../src/main/image-picker';

const PNG = Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), Buffer.from('pixels')]);

let dir: string;
let unlockId: number;
let unlocked: boolean;

function makePicker(showDialog: () => Promise<string[]>): ImagePicker {
  return new ImagePicker({
    showDialog,
    watchUnlock: () => {
      const id = unlockId;
      return () => unlocked && unlockId === id;
    },
  });
}

async function file(name: string, content: Uint8Array): Promise<string> {
  const path = join(dir, name);
  await writeFile(path, content);
  return path;
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'nocturne-pick-'));
  unlockId = 1;
  unlocked = true;
});

afterEach(() => rm(dir, { recursive: true, force: true }));

describe('ImagePicker（選圖對話框的權限邊界）', () => {
  it('依選取順序回傳檔名與代號，不含路徑；每個代號只能讀一次', async () => {
    const second = Buffer.concat([PNG, Buffer.from('2')]);
    const paths = [await file('乙.png', PNG), await file('甲.png', second)];
    const picker = makePicker(async () => paths);
    const picked = await picker.pick();
    expect(picked.map((p) => p.name)).toEqual(['乙.png', '甲.png']);
    expect(JSON.stringify(picked)).not.toContain(dir.replaceAll('\\', '\\\\'));

    const bytes = await picker.read(picked[1]!.pickId);
    expect(Buffer.from(bytes)).toEqual(second);
    // 傳給 renderer 時會複製整個底層緩衝區，不能夾帶其他記憶體
    expect(bytes.buffer.byteLength).toBe(second.length);
    await expect(picker.read(picked[1]!.pickId)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(Buffer.from(await picker.read(picked[0]!.pickId))).toEqual(PNG);
  });

  it('取消時為空清單；IPC 只接受 UUID 代號，路徑與多餘欄位一律拒絕', async () => {
    expect(await makePicker(async () => []).pick()).toEqual([]);
    const schema = ipcInputSchemas['assets:read-picked-image'];
    for (const input of [
      { pickId: join(dir, 'x.png') },
      { pickId: '../../secret' },
      { pickId: crypto.randomUUID(), path: 'C:/secret.png' },
      'C:/secret.png',
    ]) {
      expect(schema.safeParse(input).success).toBe(false);
    }
    expect(ipcInputSchemas['assets:pick-images'].safeParse({ defaultPath: 'C:/' }).success).toBe(false);
    // 沒有經過對話框的代號讀不到任何東西
    await expect(makePicker(async () => []).read(crypto.randomUUID())).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  it('副檔名是圖片但內容不是、空檔、資料夾、過大與不存在的檔案都不回傳內容', async () => {
    await mkdir(join(dir, 'folder.png'));
    const big = await file('big.png', PNG);
    await truncate(big, IMAGE_MAX_SOURCE_BYTES + 1);
    const cases: Array<[string, string]> = [
      [await file('fake.png', Buffer.from('NOCT 這不是圖片')), 'IMAGE_UNSUPPORTED'],
      [await file('empty.png', Buffer.alloc(0)), 'IMAGE_UNSUPPORTED'],
      [big, 'IMAGE_TOO_LARGE'],
      [join(dir, 'missing.png'), 'IMAGE_UNREADABLE'],
    ];
    const picker = makePicker(async () => [...cases.map(([path]) => path), join(dir, 'folder.png')]);
    const picked = await picker.pick();
    for (const [i, [, code]] of cases.entries()) {
      await expect(picker.read(picked[i]!.pickId)).rejects.toMatchObject({ code });
    }
    // Windows 開啟資料夾直接失敗，其他平台可開啟但不是一般檔案；兩者都不得讀出內容
    await expect(picker.read(picked.at(-1)!.pickId)).rejects.toMatchObject({
      code: expect.stringMatching(/^IMAGE_/),
    });
  });

  it('超過張數上限時整批拒絕；對話框已開啟時回傳 BUSY', async () => {
    const tooMany = Array.from({ length: IMAGE_PICK_MAX_FILES + 1 }, (_, i) => join(dir, `${i}.png`));
    await expect(makePicker(async () => tooMany).pick()).rejects.toMatchObject({ code: 'IMAGE_TOO_MANY' });

    let close!: (paths: string[]) => void;
    const showDialog = vi.fn(() => new Promise<string[]>((resolve) => (close = resolve)));
    const picker = makePicker(showDialog);
    const first = picker.pick();
    await expect(picker.pick()).rejects.toMatchObject({ code: 'BUSY' });
    close([]);
    expect(await first).toEqual([]);
    expect(showDialog).toHaveBeenCalledTimes(1);
  });

  it('鎖定時不開對話框；對話框開著時上鎖（即使又解鎖）選取作廢；上鎖後舊代號失效', async () => {
    const path = await file('a.png', PNG);
    const showDialog = vi.fn(async () => [path]);
    const picker = makePicker(showDialog);
    unlocked = false;
    await expect(picker.pick()).rejects.toMatchObject({ code: 'LOCKED' });
    expect(showDialog).not.toHaveBeenCalled();

    unlocked = true;
    const relocked = makePicker(async () => {
      unlockId += 1;
      return [path];
    });
    await expect(relocked.pick()).rejects.toMatchObject({ code: 'LOCKED' });

    const [picked] = await picker.pick();
    unlocked = false;
    await expect(picker.read(picked!.pickId)).rejects.toMatchObject({ code: 'LOCKED' });
    picker.clear();
    unlocked = true;
    await expect(picker.read(picked!.pickId)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('以檔頭辨識支援的格式', () => {
    const latin = (text: string) => Buffer.from(text, 'latin1');
    for (const head of ['\x89PNG\r\n\x1a\n', '\xff\xd8\xff\xe0', 'GIF87a', 'GIF89a', 'BM\x00', 'RIFF\x01\x02\x03\x04WEBP']) {
      expect(hasImageSignature(latin(head))).toBe(true);
    }
    for (const head of ['', 'B', 'NOCT\x01\x01', 'RIFF\x01\x02\x03\x04WAVE', '%PDF-1.7', '<svg xmlns=']) {
      expect(hasImageSignature(latin(head))).toBe(false);
    }
  });
});
