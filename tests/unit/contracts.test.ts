import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import {
  APP_VERSION,
  AUTO_LOCK_MINUTES_DEFAULT,
  AUTO_LOCK_MINUTES_OPTIONS,
  ENVELOPE_HEADER_BYTES,
  ENVELOPE_MAGIC,
  GCM_IV_BYTES,
  RECOVERY_KEY_ENTROPY_BYTES,
  RECOVERY_KEY_GROUPS,
} from '@shared/constants';

describe('格式常數彼此一致', () => {
  it('信封表頭 = magic + version + kind + flags + uuid + iv', () => {
    expect(ENVELOPE_HEADER_BYTES).toBe(ENVELOPE_MAGIC.length + 1 + 1 + 2 + 16 + GCM_IV_BYTES);
  });

  it('恢復金鑰組數 = 160 bit 主體 + 20 bit 校驗碼', () => {
    expect(RECOVERY_KEY_GROUPS * 4).toBe((RECOVERY_KEY_ENTROPY_BYTES * 8 + 20) / 5);
  });

  it('預設閒置上鎖時間為 30 分鐘且在選項內', () => {
    expect(AUTO_LOCK_MINUTES_DEFAULT).toBe(30);
    expect(AUTO_LOCK_MINUTES_OPTIONS).toContain(AUTO_LOCK_MINUTES_DEFAULT);
  });

  it('設定頁顯示的版本等於 package.json', async () => {
    const pkg = JSON.parse(await readFile('package.json', 'utf8')) as { version: string };
    expect(APP_VERSION).toBe(pkg.version);
  });
});
