const DEFAULT_CHECK_INTERVAL_MS = 15_000;

export interface IdleTimerOptions {
  minutes: number;
  onTimeout: () => void;
  now?: () => number;
  checkIntervalMs?: number;
}

/**
 * 以 Date.now() 差值判定閒置，每 15 秒檢查一次（CRYPTO_STORAGE §6.2）。
 * 不依賴單一長計時器，系統睡眠恢復後呼叫 check() 可立即上鎖。
 */
export class IdleTimer {
  private minutes: number;
  private readonly onTimeout: () => void;
  private readonly now: () => number;
  private readonly checkIntervalMs: number;
  private lastActivityMs = 0;
  private timer: ReturnType<typeof setInterval> | null = null;
  private running = false;

  constructor(options: IdleTimerOptions) {
    this.minutes = options.minutes;
    this.onTimeout = options.onTimeout;
    this.now = options.now ?? (() => Date.now());
    this.checkIntervalMs = options.checkIntervalMs ?? DEFAULT_CHECK_INTERVAL_MS;
  }

  start(): void {
    this.lastActivityMs = this.now();
    this.running = true;
    if (this.timer !== null) {
      clearInterval(this.timer);
    }
    this.timer = setInterval(() => {
      this.check();
    }, this.checkIntervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    this.running = false;
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  /** 高頻事件（如 mousemove）會呼叫此函式，維持 O(1)；更新前先檢查是否已逾時（喚醒後首輸入）。 */
  activity(): void {
    if (!this.running) return;
    const current = this.now();
    if (current < this.lastActivityMs) {
      this.lastActivityMs = current;
      return;
    }
    if (current - this.lastActivityMs >= this.minutes * 60_000) {
      this.stop();
      this.onTimeout();
      return;
    }
    this.lastActivityMs = current;
  }

  setMinutes(minutes: number): void {
    this.minutes = minutes;
    if (this.running) {
      this.check();
    }
  }

  check(): boolean {
    if (!this.running) return false;
    const current = this.now();
    // 偵測到系統時鐘倒退時，重設最後活動時間，避免誤鎖或永不鎖。
    if (current < this.lastActivityMs) {
      this.lastActivityMs = current;
      return false;
    }
    const elapsedMs = current - this.lastActivityMs;
    if (elapsedMs >= this.minutes * 60_000) {
      this.stop();
      this.onTimeout();
      return true;
    }
    return false;
  }
}
