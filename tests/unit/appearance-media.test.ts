import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MEDIA_IMAGE_MAX_BYTES } from '@shared/constants';
import { DEFAULT_APP_SETTINGS, type AppearanceMedia, type MediaSlot } from '@shared/session';
import { AppearanceStore, detectMediaExtension, MEDIA_FILE_REGEX } from '../../src/main/appearance-store';
import { ipcInputSchemas } from '../../src/main/ipc/schemas';
import { createMediaProtocolHandler, parseRange } from '../../src/main/protocol/media-protocol';
import { SettingsStore } from '../../src/main/settings/settings-store';

const bytes = (head: string, size = 64) =>
  Buffer.concat([Buffer.from(head, 'latin1'), randomBytes(size)]);
const SAMPLES: Record<string, Buffer> = {
  png: bytes('\x89PNG\r\n\x1a\n'),
  jpg: bytes('\xff\xd8\xff\xe0'),
  webp: bytes('RIFF\x40\0\0\0WEBPVP8 '),
  mp4: bytes('\0\0\0\x20ftypisom', 5000),
  webm: bytes('\x1a\x45\xdf\xa3'),
};

let root: string;
let appearanceDir: string;
let settings: SettingsStore;
let picked: string | null;
let unlocked: boolean;
let onDialog: () => Promise<void>;

function makeStore(): AppearanceStore {
  return new AppearanceStore({
    directory: appearanceDir,
    settings,
    showDialog: async () => {
      await onDialog();
      return picked;
    },
    watchUnlock: () => () => unlocked,
  });
}

async function source(name: string, content: Uint8Array): Promise<string> {
  const path = join(root, name);
  await writeFile(path, content);
  return path;
}

const files = () => readdir(appearanceDir).catch(() => [] as string[]);
const codeOf = (promise: Promise<unknown>) =>
  promise.then(() => 'OK', (e: { code?: string }) => e.code ?? String(e));

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'nocturne-media-'));
  appearanceDir = join(root, 'appearance');
  settings = new SettingsStore(join(root, 'settings.json'));
  await settings.load();
  unlocked = true;
  picked = null;
  onDialog = async () => undefined;
});

afterEach(() => rm(root, { recursive: true, force: true, maxRetries: 3 }));

describe('AppearanceStore（背景與立繪的受控存放）', () => {
  it.each(Object.entries(SAMPLES))('以檔頭辨識 %s；副檔名造假不影響結果', async (extension, content) => {
    expect(detectMediaExtension(content)).toBe(extension);
    picked = await source('騙人的名字.txt', content);
    expect(await makeStore().choose('wallpaper')).toBe(true);
    const media = settings.getMedia('wallpaper')!;
    expect(media.fileName).toMatch(MEDIA_FILE_REGEX);
    expect(media.fileName.endsWith(`.${extension}`)).toBe(true);
    expect(media.kind).toBe(extension === 'mp4' || extension === 'webm' ? 'video' : 'image');
    expect(await readFile(join(appearanceDir, media.fileName))).toEqual(content);
    // 設定檔只記隨機檔名，沒有原本的路徑或名稱
    const raw = await readFile(join(root, 'settings.json'), 'utf8');
    expect(raw).toContain(media.fileName);
    expect(raw).not.toContain('騙人的名字');
  });

  it('更換後刪除舊檔、移除後清空；取消不改變任何東西', async () => {
    const store = makeStore();
    picked = await source('a.png', SAMPLES['png']!);
    await store.choose('wallpaper');
    await store.choose('portrait');
    const first = settings.getMedia('wallpaper')!.fileName;
    const portrait = settings.getMedia('portrait')!.fileName;
    picked = await source('b.mp4', SAMPLES['mp4']!);
    await store.choose('wallpaper');
    const second = settings.getMedia('wallpaper')!.fileName;
    expect(second).not.toBe(first);
    expect((await files()).sort()).toEqual([portrait, second].sort());
    picked = null;
    expect(await store.choose('wallpaper')).toBe(false);
    expect(settings.getMedia('wallpaper')!.fileName).toBe(second);
    await store.remove('wallpaper');
    await store.remove('portrait');
    expect(await files()).toEqual([]);
    expect(settings.getMedia('wallpaper')).toBeNull();
    // 使用者原本的檔案不受影響
    expect(await readFile(join(root, 'b.mp4'))).toEqual(SAMPLES['mp4']);
  });

  it('不支援、過大、讀不到的檔案回報原因，保留原本的背景且不留暫存檔', async () => {
    const store = makeStore();
    picked = await source('ok.png', SAMPLES['png']!);
    await store.choose('wallpaper');
    const kept = settings.getMedia('wallpaper')!;

    picked = await source('fake.png', Buffer.from('<svg onload="x">不是圖片</svg>'));
    expect(await codeOf(store.choose('wallpaper'))).toBe('MEDIA_UNSUPPORTED');
    picked = await source('empty.png', Buffer.alloc(0));
    expect(await codeOf(store.choose('wallpaper'))).toBe('MEDIA_UNSUPPORTED');
    // 立繪只收可去背的格式
    for (const kind of ['jpg', 'mp4']) {
      picked = await source(`p.${kind}`, SAMPLES[kind]!);
      expect(await codeOf(store.choose('portrait'))).toBe('MEDIA_UNSUPPORTED');
    }
    picked = await source('huge.png', SAMPLES['png']!);
    await truncate(picked, MEDIA_IMAGE_MAX_BYTES + 1);
    expect(await codeOf(store.choose('wallpaper'))).toBe('MEDIA_TOO_LARGE');
    picked = join(root, '不存在.png');
    expect(await codeOf(store.choose('wallpaper'))).toBe('MEDIA_UNREADABLE');
    picked = join(root, 'a-folder');
    await mkdir(picked);
    expect(['MEDIA_UNREADABLE', 'MEDIA_UNSUPPORTED']).toContain(await codeOf(store.choose('wallpaper')));

    expect(settings.getMedia('wallpaper')).toEqual(kept);
    expect(await files()).toEqual([kept.fileName]);
  });

  it('鎖定時拒絕；對話框開著時上鎖不寫入；同時只能有一個變更', async () => {
    const store = makeStore();
    picked = await source('a.png', SAMPLES['png']!);
    onDialog = async () => void (unlocked = false);
    expect(await codeOf(store.choose('wallpaper'))).toBe('LOCKED');
    expect(await codeOf(store.choose('wallpaper'))).toBe('LOCKED');
    expect(await codeOf(store.remove('wallpaper'))).toBe('LOCKED');
    expect(await files()).toEqual([]);

    unlocked = true;
    let release!: () => void;
    onDialog = () => new Promise((resolve) => { release = resolve; });
    const pending = store.choose('wallpaper');
    expect(await codeOf(store.choose('portrait'))).toBe('BUSY');
    release();
    expect(await pending).toBe(true);
  });

  it('啟動時清掉沒有引用的自有檔案，不碰其他檔案；檔案遺失就當作沒有設定', async () => {
    const store = makeStore();
    picked = await source('a.png', SAMPLES['png']!);
    await store.choose('wallpaper');
    const used = settings.getMedia('wallpaper')!.fileName;
    const orphan = `${crypto.randomUUID()}.mp4`;
    for (const name of [orphan, `${orphan}.tmp`, 'readme.txt', 'photo.png']) {
      await writeFile(join(appearanceDir, name), 'x');
    }
    await settings.setMedia('portrait', { fileName: `${crypto.randomUUID()}.png`, kind: 'image' });
    await makeStore().initialize();
    expect((await files()).sort()).toEqual([used, 'photo.png', 'readme.txt'].sort());
    expect(settings.getMedia('portrait')).toBeNull();
    expect(settings.getMedia('wallpaper')!.fileName).toBe(used);
  });

  it('renderer 不能經由設定指定媒體檔；選檔只能指定 wallpaper 或 portrait', () => {
    const update = ipcInputSchemas['settings:update'];
    expect(update.safeParse({ wallpaperDim: 0, wallpaperBlur: 24, portraitScale: 160 }).success).toBe(true);
    for (const patch of [
      { wallpaper: { fileName: 'C:/x.png', kind: 'image' } },
      { wallpaper: null },
      { wallpaperDim: 91 },
      { wallpaperBlur: -1 },
      { wallpaperDim: 1.5 },
      { portraitOpacity: Number.NaN },
      { wallpaperParallax: 'on' },
    ]) {
      expect(update.safeParse(patch).success, JSON.stringify(patch)).toBe(false);
    }
    const choose = ipcInputSchemas['appearance:choose-media'];
    expect(choose.safeParse({ slot: 'portrait' }).success).toBe(true);
    expect(choose.safeParse({ slot: 'vaultPath' }).success).toBe(false);
    expect(choose.safeParse({ slot: 'wallpaper', path: 'C:/x.png' }).success).toBe(false);
  });
});

describe('nocturne-media 協定', () => {
  const content = Buffer.from(Array.from({ length: 1000 }, (_, i) => i % 256));
  const name = `${crypto.randomUUID()}.mp4`;
  const url = `nocturne-media://appearance/${name}`;
  let locked: boolean;
  let handle: (request: Request) => Promise<Response>;
  const get = (target: string, range?: string) =>
    handle({ url: target, headers: new Headers(range ? { range } : {}) } as Request);

  beforeEach(async () => {
    locked = false;
    await mkdir(appearanceDir, { recursive: true });
    await writeFile(join(appearanceDir, name), content);
    await settings.setMedia('wallpaper', { fileName: name, kind: 'video' });
    const store = makeStore();
    handle = createMediaProtocolHandler({
      isUnlocked: () => !locked,
      resolve: (fileName) => store.resolve(fileName),
    });
  });

  it('完整讀取與分段讀取（206）都回傳正確的位元組', async () => {
    const full = await get(url);
    expect(full.status).toBe(200);
    expect(Object.fromEntries(full.headers)).toMatchObject({
      'content-type': 'video/mp4',
      'content-length': '1000',
      'accept-ranges': 'bytes',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    });
    expect(Buffer.from(await full.arrayBuffer())).toEqual(content);

    const part = await get(url, 'bytes=100-199');
    expect(part.status).toBe(206);
    expect(part.headers.get('content-range')).toBe('bytes 100-199/1000');
    expect(Buffer.from(await part.arrayBuffer())).toEqual(content.subarray(100, 200));
    const tail = await get(url, 'bytes=-10');
    expect(Buffer.from(await tail.arrayBuffer())).toEqual(content.subarray(990));
    const beyond = await get(url, 'bytes=1000-');
    expect(beyond.status).toBe(416);
    expect(beyond.headers.get('content-range')).toBe('bytes */1000');
  });

  it('Range 標頭邊界', () => {
    expect(parseRange('bytes=0-', 10)).toEqual({ start: 0, end: 9 });
    expect(parseRange('bytes=5-999', 10)).toEqual({ start: 5, end: 9 });
    expect(parseRange('bytes=-999', 10)).toEqual({ start: 0, end: 9 });
    expect(parseRange('bytes=-0', 10)).toBe('invalid');
    expect(parseRange('bytes=0-', 0)).toBe('invalid');
    for (const ignored of [null, '', 'bytes=-', 'bytes=5-2', 'bytes=0-1,3-4', 'items=0-1', 'bytes=a-b']) {
      expect(parseRange(ignored, 10), String(ignored)).toBeNull();
    }
  });

  it('檔案被截斷成 0 位元組或遺失時回傳 404，不拋出例外', async () => {
    await truncate(join(appearanceDir, name), 0);
    expect((await get(url)).status).toBe(404);
    expect((await get(url, 'bytes=0-')).status).toBe(404);
    await rm(join(appearanceDir, name));
    expect((await get(url)).status).toBe(404);
  });

  it('只提供使用中的檔案：路徑穿越、其他檔名、其他主機一律 404，鎖定時 403', async () => {
    const other = `${crypto.randomUUID()}.mp4`;
    await writeFile(join(appearanceDir, other), 'secret');
    for (const target of [
      `nocturne-media://appearance/${other}`,
      'nocturne-media://appearance/../settings.json',
      'nocturne-media://appearance/..%2Fsettings.json',
      'nocturne-media://appearance/..%5Csettings.json',
      'nocturne-media://appearance/C:/Windows/win.ini',
      `nocturne-media://appearance/x/../${name}`,
      `nocturne-media://appearance//${name}`,
      `nocturne-media://elsewhere/${name}`,
      `${url}?x=1`,
      `${url}/`,
      `${url}%00.png`,
      url.toUpperCase(),
      'nocturne-media://appearance/',
    ]) {
      expect((await get(target)).status, target).toBe(404);
    }
    locked = true;
    expect((await get(url)).status).toBe(403);
    locked = false;
    await settings.setMedia('wallpaper', null);
    expect((await get(url)).status).toBe(404);
  });
});

describe('v2.0.0 設定檔相容', () => {
  const v200 = {
    vaultPath: 'C:/vault/keep',
    deviceId: crypto.randomUUID(),
    autoLockMinutes: 60,
    sidebarOpen: false,
    sidebarView: 'calendar',
    theme: 'light',
    fontFamily: 'serif',
    fontSize: 'large',
    windowBounds: { x: 10, y: 20, width: 1000, height: 700 },
  };
  const load = async (stored: unknown) => {
    const path = join(root, 'settings.json');
    await writeFile(path, JSON.stringify(stored));
    const store = new SettingsStore(path);
    await store.load();
    return store;
  };

  it('沿用原值並補上新欄位的預設值；存檔後仍可讀回', async () => {
    const store = await load(v200);
    expect(store.getVaultPath()).toBe(v200.vaultPath);
    expect(store.getDeviceId()).toBe(v200.deviceId);
    expect(store.getWindowBounds()).toEqual(v200.windowBounds);
    const { vaultPath: _p, deviceId: _d, windowBounds: _b, sidebarView: _v, ...kept } = v200;
    expect(store.getAppSettings()).toEqual({ ...DEFAULT_APP_SETTINGS, ...kept });
    await store.updateAppSettings({ wallpaperDim: 30, wallpaperBlur: 0, wallpaperParallax: true });
    const again = new SettingsStore(join(root, 'settings.json'));
    await again.load();
    expect(again.getVaultPath()).toBe(v200.vaultPath);
    expect(again.getAppSettings()).toMatchObject({ ...kept, wallpaperDim: 30, wallpaperBlur: 0, wallpaperParallax: true });
  });

  it('新欄位的值不合法時只有該項回到預設，日記庫位置不受影響', async () => {
    const store = await load({
      ...v200,
      wallpaperDim: 500,
      wallpaperBlur: '8',
      wallpaperParallax: 1,
      portraitScale: 120,
      portraitOpacity: null,
      wallpaper: { fileName: '../../Windows/win.ini', kind: 'image' },
      portrait: 'C:/x.png',
    });
    expect(store.getVaultPath()).toBe(v200.vaultPath);
    expect(store.getAppSettings()).toMatchObject({
      theme: 'light',
      wallpaperDim: 55,
      wallpaperBlur: 8,
      wallpaperParallax: false,
      portraitScale: 120,
      portraitOpacity: 85,
      wallpaper: null,
      portrait: null,
    });
  });

  it('getMedia 與 setMedia 不接受改到其他欄位', async () => {
    const store = await load(v200);
    const media: AppearanceMedia = { fileName: `${crypto.randomUUID()}.webp`, kind: 'image' };
    for (const slot of ['wallpaper', 'portrait'] satisfies MediaSlot[]) await store.setMedia(slot, media);
    expect(store.getVaultPath()).toBe(v200.vaultPath);
    expect(store.getAppSettings()).toMatchObject({ wallpaper: media, portrait: media });
  });
});
