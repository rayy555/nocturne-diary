import { z } from 'zod';
import {
  AUTO_LOCK_MINUTES_OPTIONS,
  BODY_MAX_LENGTH,
  SEARCH_QUERY_MAX_LENGTH,
  TITLE_MAX_LENGTH,
} from '@shared/constants';
import type { IpcInvokeChannel, IpcInvokeMap } from '@shared/ipc';
import { ENTRY_MIN_DATE, isValidEntryTime } from '@shared/entry-moment';
import {
  FONT_FAMILIES,
  FONT_SIZES,
  MEDIA_SLOTS,
  PORTRAIT_OPACITY,
  PORTRAIT_SCALE,
  SIDEBAR_VIEWS,
  THEMES,
  WALLPAPER_BLUR,
  WALLPAPER_DIM,
} from '@shared/session';
import { isValidLocalDate } from '../vault/entry-repository';

const UUID_V4_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const ALLOWED_LOCK_MINUTES = new Set<number>(AUTO_LOCK_MINUTES_OPTIONS);

const uuidSchema = z.string().regex(UUID_V4_REGEX);

const momentSchema = z.strictObject({
  localDate: z
    .string()
    .refine((value) => isValidLocalDate(value) && value >= ENTRY_MIN_DATE && value < '9999-12-31'),
  time: z.string().refine(isValidEntryTime),
});

const rangeSchema = ({ min, max }: { min: number; max: number }) =>
  z.number().int().min(min).max(max);

export const ipcInputSchemas: {
  [C in IpcInvokeChannel]: z.ZodType<IpcInvokeMap[C]['input']>;
} = {
  'vault:choose-directory': z.undefined(),
  'vault:prepare': z.strictObject({
    selectionId: uuidSchema,
    password: z.string(),
  }),
  'vault:copy-recovery-key': z.strictObject({
    setupId: uuidSchema,
  }),
  'vault:commit': z.strictObject({
    setupId: uuidSchema,
    confirmGroupValue: z.string().max(64),
  }),
  'vault:open-existing': z.strictObject({
    selectionId: uuidSchema,
  }),

  'session:get-state': z.undefined(),
  'session:unlock': z.strictObject({
    password: z.string(),
  }),
  'session:lock': z.undefined(),
  'session:change-password': z.strictObject({
    currentPassword: z.string(),
    newPassword: z.string(),
  }),
  'session:reset-password': z.strictObject({
    recoveryKey: z.string().max(256),
    newPassword: z.string(),
  }),
  'session:flush-complete': z.strictObject({
    requestId: z.string().min(1).max(128),
  }),

  'email-recovery:get-status': z.undefined(),
  'email-recovery:send-test': z.union([
    z.strictObject({ useSaved: z.literal(true) }),
    z.strictObject({ email: z.string().max(254), appPassword: z.string().max(64) }),
  ]),
  'email-recovery:enable': z.strictObject({
    currentPassword: z.string(),
    email: z.string().max(254),
    appPassword: z.string().max(64),
  }),
  'email-recovery:disable': z.strictObject({ currentPassword: z.string() }),
  'email-recovery:request-code': z.undefined(),
  'email-recovery:reset-password': z.strictObject({
    code: z.string().max(32),
    newPassword: z.string(),
  }),
  'email-recovery:take-reset-link': z.undefined(),

  'entries:list': z.undefined(),
  'entries:get': z.strictObject({
    id: uuidSchema,
  }),
  'entries:create': z.strictObject({
    localDate: z.string().refine(isValidLocalDate).optional(),
    moment: momentSchema.optional(),
    title: z.string().max(TITLE_MAX_LENGTH),
    body: z.string().max(BODY_MAX_LENGTH),
    starred: z.boolean().optional(),
  }),
  'entries:save': z.strictObject({
    id: uuidSchema,
    baseRevision: z.number().int().positive(),
    moment: momentSchema.optional(),
    title: z.string().max(TITLE_MAX_LENGTH),
    body: z.string().max(BODY_MAX_LENGTH),
    starred: z.boolean().optional(),
  }),
  'entries:delete': z.strictObject({
    id: uuidSchema,
  }),

  'entries:search': z.strictObject({
    query: z.string().max(SEARCH_QUERY_MAX_LENGTH),
    starredOnly: z.boolean().optional(),
  }),

  'assets:import-image': z.strictObject({
    // 檔案大小與邊長上限交由 AssetRepository 驗證，以回傳 IMAGE_TOO_LARGE / IMAGE_INVALID
    webp: z.instanceof(Uint8Array).refine((b) => b.byteLength > 0),
    width: z.number().int().positive(),
    height: z.number().int().positive(),
  }),

  'assets:pick-images': z.undefined(),
  'assets:read-picked-image': z.strictObject({
    pickId: uuidSchema,
  }),

  'settings:get': z.undefined(),
  'settings:update': z.strictObject({
    autoLockMinutes: z
      .number()
      .int()
      .refine((n) => ALLOWED_LOCK_MINUTES.has(n))
      .optional(),
    sidebarOpen: z.boolean().optional(),
    defaultView: z.enum(SIDEBAR_VIEWS).optional(),
    pinFavorites: z.boolean().optional(),
    confirmFavoriteDelete: z.boolean().optional(),
    theme: z.enum(THEMES).optional(),
    fontFamily: z.enum(FONT_FAMILIES).optional(),
    fontSize: z.enum(FONT_SIZES).optional(),
    wallpaperDim: rangeSchema(WALLPAPER_DIM).optional(),
    wallpaperBlur: rangeSchema(WALLPAPER_BLUR).optional(),
    wallpaperParallax: z.boolean().optional(),
    portraitScale: rangeSchema(PORTRAIT_SCALE).optional(),
    portraitOpacity: rangeSchema(PORTRAIT_OPACITY).optional(),
  }),

  'appearance:choose-media': z.strictObject({ slot: z.enum(MEDIA_SLOTS) }),
  'appearance:remove-media': z.strictObject({ slot: z.enum(MEDIA_SLOTS) }),

  'system:copy-vault-path': z.undefined(),
  'system:open-external': z.strictObject({
    url: z.string().min(1).max(2048),
  }),
};
