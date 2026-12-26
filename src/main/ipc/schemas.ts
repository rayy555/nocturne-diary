import { z } from 'zod';
import {
  AUTO_LOCK_MINUTES_OPTIONS,
  BODY_MAX_LENGTH,
  TITLE_MAX_LENGTH,
} from '@shared/constants';
import type { IpcInvokeChannel, IpcInvokeMap } from '@shared/ipc';
import { isValidLocalDate } from '../vault/entry-repository';

const UUID_V4_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const ALLOWED_LOCK_MINUTES = new Set<number>(AUTO_LOCK_MINUTES_OPTIONS);

const uuidSchema = z.string().regex(UUID_V4_REGEX);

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

  'entries:list': z.undefined(),
  'entries:get': z.strictObject({
    id: uuidSchema,
  }),
  'entries:create': z.strictObject({
    localDate: z.string().refine(isValidLocalDate).optional(),
    title: z.string().max(TITLE_MAX_LENGTH),
    body: z.string().max(BODY_MAX_LENGTH),
  }),
  'entries:save': z.strictObject({
    id: uuidSchema,
    baseRevision: z.number().int().positive(),
    title: z.string().max(TITLE_MAX_LENGTH),
    body: z.string().max(BODY_MAX_LENGTH),
  }),
  'entries:delete': z.strictObject({
    id: uuidSchema,
  }),

  'assets:import-image': z.strictObject({
    // 檔案大小與邊長上限交由 AssetRepository 驗證，以回傳 IMAGE_TOO_LARGE / IMAGE_INVALID
    webp: z.instanceof(Uint8Array).refine((b) => b.byteLength > 0),
    width: z.number().int().positive(),
    height: z.number().int().positive(),
  }),

  'settings:get': z.undefined(),
  'settings:update': z.strictObject({
    autoLockMinutes: z
      .number()
      .int()
      .refine((n) => ALLOWED_LOCK_MINUTES.has(n))
      .optional(),
    sidebarOpen: z.boolean().optional(),
    sidebarView: z.enum(['timeline', 'calendar']).optional(),
  }),

  'system:open-external': z.strictObject({
    url: z.string().min(1).max(2048),
  }),
};
