import { APP_LINK_SCHEME, OTP_LENGTH, RESET_LINK_HOST } from '@shared/constants';
import type { ResetLink } from '@shared/email-recovery';

/** 任何網頁或程式都能開啟這種連結，因此只接受完全符合的格式，其餘一律忽略。 */
const RESET_LINK_REGEX = new RegExp(
  // 部分瀏覽器與郵件程式會在 host 後補上斜線
  `^${APP_LINK_SCHEME}://${RESET_LINK_HOST}/?\\?code=(\\d{${OTP_LENGTH}})$`,
  'i',
);

export function buildResetLink(code: string): string {
  return `${APP_LINK_SCHEME}://${RESET_LINK_HOST}?code=${code}`;
}

export function parseResetLink(url: string): string | null {
  return RESET_LINK_REGEX.exec(url)?.[1] ?? null;
}

/** Windows 把連結放在命令列參數；冷啟動與 second-instance 都由此取出。 */
export function findResetCode(argv: readonly string[]): string | null {
  for (const arg of argv) {
    const code = parseResetLink(arg);
    if (code !== null) return code;
  }
  return null;
}

export interface AppLinkRegistry {
  /** 目前處理連結的執行檔；沒有註冊或檔案已不存在時為 null。 */
  findHandler(): Promise<string | null>;
  /** 省略 path 時註冊為目前這份執行檔。 */
  register(path?: string): void;
  /** 只在仍指向目前這份執行檔時移除。 */
  unregister(): void;
}

/**
 * 可攜版只在執行期間接手連結。回傳的函式在結束時呼叫：
 * 原本有安裝版就還給它，否則移除，不留下指向暫存資料夾的登錄機碼。
 */
export async function borrowAppLink(registry: AppLinkRegistry, ownPath: string): Promise<() => void> {
  const previous = await registry.findHandler().catch(() => null);
  const restoreTo =
    previous !== null && previous.toLowerCase() !== ownPath.toLowerCase() ? previous : null;
  registry.register();
  return () => {
    if (restoreTo === null) registry.unregister();
    else registry.register(restoreTo);
  };
}

export interface ResetLinkInboxDeps {
  isUnlocked(): boolean;
  /** 鎖定中，且目前的日記庫有等待輸入的驗證碼。 */
  hasPendingCode(): Promise<boolean>;
  notify(): void;
}

/**
 * 暫存最近一次點擊的重設連結，等 renderer 準備好再取走，只在記憶體。
 * 不核對代碼是否正確：核對只發生在使用者送出時，並計入錯誤次數。
 */
export class ResetLinkInbox {
  private code: string | null = null;

  constructor(private readonly deps: ResetLinkInboxDeps) {}

  receive(code: string): void {
    this.code = code;
    this.deps.notify();
  }

  async take(): Promise<ResetLink | null> {
    const { code } = this;
    this.code = null;
    if (code === null) return null;
    if (this.deps.isUnlocked()) return { status: 'unlocked' };
    const pending = await this.deps.hasPendingCode();
    // 等待期間可能剛好解鎖
    if (this.deps.isUnlocked()) return { status: 'unlocked' };
    return pending ? { status: 'ready', code } : { status: 'expired' };
  }
}
