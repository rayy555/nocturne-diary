import { randomUUID } from 'node:crypto';
import { mkdir, readFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { z } from 'zod';
import { AUTO_LOCK_MINUTES_OPTIONS } from '@shared/constants';
import {
  DEFAULT_APP_SETTINGS,
  FONT_FAMILIES,
  FONT_SIZES,
  PORTRAIT_OPACITY,
  PORTRAIT_SCALE,
  SIDEBAR_VIEWS,
  THEMES,
  WALLPAPER_BLUR,
  WALLPAPER_DIM,
  type AppearanceMedia,
  type AppSettings,
  type EditableSettings,
  type MediaSlot,
} from '@shared/session';
import { AppFailure } from '../app-error';
import { MEDIA_FILE_REGEX } from '../appearance-store';
import { atomicWrite } from '../vault/atomic-write';

const UUID_V4_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const ALLOWED_LOCK_MINUTES = new Set<number>(AUTO_LOCK_MINUTES_OPTIONS);
const READ_RETRY_DELAYS_MS = [50, 100, 200, 400] as const;
const RETRYABLE_READ_CODES = new Set(['EPERM', 'EACCES', 'EBUSY']);

export interface SettingsStoreOptions {
  readFile?: (path: string) => Promise<string>;
  sleep?: (ms: number) => Promise<void>;
}

export interface WindowBounds {
  x?: number;
  y?: number;
  width: number;
  height: number;
}

interface StoredSettings extends AppSettings {
  vaultPath: string | null;
  deviceId: string;
  windowBounds?: WindowBounds;
}

const windowBoundsSchema = z.strictObject({
  x: z.number().int().optional(),
  y: z.number().int().optional(),
  width: z.number().int().min(720).max(10000),
  height: z.number().int().min(520).max(10000),
});

/** v2.1 起的外觀設定：缺少或超出範圍時只有該項回到預設值。 */
const percentSchema = (range: { min: number; max: number; default: number }) =>
  z.number().int().min(range.min).max(range.max).default(range.default).catch(range.default);

const mediaSchema = z
  .object({
    fileName: z.string().regex(MEDIA_FILE_REGEX),
    kind: z.enum(['image', 'video']),
  })
  .nullable()
  .default(null)
  .catch(null);

// 不認識的欄位（舊版的 sidebarView、較新版本新增的設定）略過即可，不能因此重設整份設定。
const storedSettingsSchema = z.object({
  vaultPath: z.string().min(1).nullable(),
  deviceId: z.string().regex(UUID_V4_REGEX),
  autoLockMinutes: z.number().int().refine((n) => ALLOWED_LOCK_MINUTES.has(n)),
  sidebarOpen: z.boolean(),
  // 舊版的設定檔沒有以下欄位；必須補預設值，否則整份設定（含 Vault 路徑）會被視為無效而重設。
  theme: z.enum(THEMES).default(DEFAULT_APP_SETTINGS.theme),
  fontFamily: z.enum(FONT_FAMILIES).default(DEFAULT_APP_SETTINGS.fontFamily),
  fontSize: z.enum(FONT_SIZES).default(DEFAULT_APP_SETTINGS.fontSize),
  defaultView: z.enum(SIDEBAR_VIEWS).default(DEFAULT_APP_SETTINGS.defaultView),
  pinFavorites: z.boolean().default(DEFAULT_APP_SETTINGS.pinFavorites),
  confirmFavoriteDelete: z.boolean().default(DEFAULT_APP_SETTINGS.confirmFavoriteDelete),
  wallpaperDim: percentSchema(WALLPAPER_DIM),
  wallpaperBlur: percentSchema(WALLPAPER_BLUR),
  wallpaperParallax: z.boolean().default(false).catch(false),
  portraitScale: percentSchema(PORTRAIT_SCALE),
  portraitOpacity: percentSchema(PORTRAIT_OPACITY),
  wallpaper: mediaSchema,
  portrait: mediaSchema,
  windowBounds: windowBoundsSchema.optional(),
});

/** renderer 能修改的欄位。新增設定時若漏列，型別檢查會失敗。 */
const EDITABLE_KEYS = Object.keys({
  autoLockMinutes: true,
  sidebarOpen: true,
  defaultView: true,
  pinFavorites: true,
  confirmFavoriteDelete: true,
  theme: true,
  fontFamily: true,
  fontSize: true,
  wallpaperDim: true,
  wallpaperBlur: true,
  wallpaperParallax: true,
  portraitScale: true,
  portraitOpacity: true,
} satisfies Record<keyof EditableSettings, true>) as Array<keyof EditableSettings>;

function createDefaultSettings(): StoredSettings {
  return {
    vaultPath: null,
    deviceId: randomUUID(),
    ...DEFAULT_APP_SETTINGS,
  };
}

function getErrnoCode(err: unknown): string | undefined {
  if (typeof err === 'object' && err !== null && 'code' in err) {
    const code = (err as { code?: unknown }).code;
    return typeof code === 'string' ? code : undefined;
  }
  return undefined;
}

/**
 * 讀寫 `userData/settings.json`（只含 App 偏好與 Vault 路徑，不含任何日記資訊）。
 * - 僅在 ENOENT 或內容無效時重設為預設值；暫時性讀取錯誤（EBUSY/EACCES）不覆寫原檔。
 * - 所有寫入依序序列化，避免較早的視窗位置寫入覆蓋較新的 vaultPath。
 */
export class SettingsStore {
  private data: StoredSettings = createDefaultSettings();
  private persistChain: Promise<void> = Promise.resolve();

  private readonly readFileImpl: (path: string) => Promise<string>;
  private readonly sleep: (ms: number) => Promise<void>;
  /** 原檔存在但讀不到：在使用者主動變更設定前，不得以預設值覆寫它。 */
  private originalUnreadable = false;

  constructor(
    private readonly filePath: string,
    options?: SettingsStoreOptions,
  ) {
    this.readFileImpl = options?.readFile ?? ((path) => readFile(path, 'utf8'));
    this.sleep = options?.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  }

  private async readWithRetry(): Promise<string> {
    for (const delay of READ_RETRY_DELAYS_MS) {
      try {
        return await this.readFileImpl(this.filePath);
      } catch (err) {
        if (!RETRYABLE_READ_CODES.has(getErrnoCode(err) ?? '')) throw err;
        await this.sleep(delay);
      }
    }
    return this.readFileImpl(this.filePath);
  }

  async load(): Promise<void> {
    let raw: string;
    try {
      raw = await this.readWithRetry();
    } catch (err) {
      if (getErrnoCode(err) === 'ENOENT') {
        this.data = createDefaultSettings();
        // 預設值寫入失敗時仍以記憶體預設值繼續啟動，不中斷視窗建立
        await this.persist().catch(() => undefined);
        return;
      }
      // 重試後仍讀不到：不覆寫磁碟原檔，以記憶體預設值繼續
      this.data = createDefaultSettings();
      this.originalUnreadable = true;
      return;
    }

    try {
      const parsed: unknown = JSON.parse(raw);
      const validated = storedSettingsSchema.safeParse(parsed);
      if (validated.success) {
        this.data = validated.data;
        return;
      }
    } catch {
      // JSON 格式毀損，往下重設
    }

    this.data = createDefaultSettings();
    await this.persist().catch(() => undefined);
  }

  getAppSettings(): AppSettings {
    const { vaultPath: _path, deviceId: _device, windowBounds: _bounds, ...settings } = this.data;
    return settings;
  }

  async updateAppSettings(patch: Partial<EditableSettings>): Promise<AppSettings> {
    if (
      patch.autoLockMinutes !== undefined &&
      !ALLOWED_LOCK_MINUTES.has(patch.autoLockMinutes)
    ) {
      throw new AppFailure('INVALID_INPUT', 'Invalid autoLockMinutes option');
    }

    const changes = Object.fromEntries(
      EDITABLE_KEYS.filter((key) => patch[key] !== undefined).map((key) => [key, patch[key]]),
    ) as Partial<EditableSettings>;
    this.data = { ...this.data, ...changes };
    await this.persist();
    return this.getAppSettings();
  }

  getMedia(slot: MediaSlot): AppearanceMedia | null {
    return this.data[slot];
  }

  async setMedia(slot: MediaSlot, media: AppearanceMedia | null): Promise<void> {
    this.data = { ...this.data, [slot]: media };
    await this.persist();
  }

  getVaultPath(): string | null {
    return this.data.vaultPath;
  }

  async setVaultPath(vaultPath: string | null): Promise<void> {
    this.data = { ...this.data, vaultPath };
    await this.persist();
  }

  getDeviceId(): string {
    return this.data.deviceId;
  }

  getWindowBounds(): WindowBounds | undefined {
    return this.data.windowBounds ? { ...this.data.windowBounds } : undefined;
  }

  async setWindowBounds(bounds: WindowBounds): Promise<void> {
    const validated = windowBoundsSchema.safeParse(bounds);
    if (!validated.success) return;
    this.data = { ...this.data, windowBounds: validated.data };
    // 移動視窗不是使用者主動變更設定，不值得為此蓋掉讀不到的原檔
    if (this.originalUnreadable) return;
    await this.persist();
  }

  private persist(): Promise<void> {
    const run = this.persistChain.then(async () => {
      // 每次輪到寫入時序列化當下最新的 this.data，避免舊快照覆蓋新狀態
      await mkdir(dirname(this.filePath), { recursive: true });
      const serialized = Buffer.from(`${JSON.stringify(this.data, null, 2)}\n`, 'utf8');
      await atomicWrite(this.filePath, serialized);
    });
    this.persistChain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }
}
