import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IdleTimer } from '../../src/main/session/idle-timer';

describe('IdleTimer（A5）', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('29 分 59 秒不上鎖，滿 30 分鐘上鎖', () => {
    let now = 1_000_000;
    const onTimeout = vi.fn();
    const timer = new IdleTimer({ minutes: 30, onTimeout, now: () => now, checkIntervalMs: 1_000 });
    timer.start();

    now += 29 * 60_000 + 59_000;
    expect(timer.check()).toBe(false);
    expect(onTimeout).not.toHaveBeenCalled();

    now += 1_000;
    expect(timer.check()).toBe(true);
    expect(onTimeout).toHaveBeenCalledTimes(1);
    timer.stop();
  });

  it('有活動輸入時重新計時', () => {
    let now = 1_000_000;
    const onTimeout = vi.fn();
    const timer = new IdleTimer({ minutes: 30, onTimeout, now: () => now });
    timer.start();

    now += 20 * 60_000;
    timer.activity();

    now += 29 * 60_000;
    expect(timer.check()).toBe(false);
    expect(onTimeout).not.toHaveBeenCalled();

    now += 1 * 60_000;
    expect(timer.check()).toBe(true);
    expect(onTimeout).toHaveBeenCalledTimes(1);
    timer.stop();
  });

  it('睡眠跨越期限後 resume（check）立即上鎖', () => {
    let now = 1_000_000;
    const onTimeout = vi.fn();
    const timer = new IdleTimer({ minutes: 15, onTimeout, now: () => now });
    timer.start();

    // 模擬系統休眠 2 小時後醒來
    now += 2 * 60 * 60_000;
    expect(timer.check()).toBe(true);
    expect(onTimeout).toHaveBeenCalledTimes(1);
    timer.stop();
  });

  it('時鐘倒退不誤鎖，也不會永不上鎖', () => {
    let now = 10_000_000;
    const onTimeout = vi.fn();
    const timer = new IdleTimer({ minutes: 10, onTimeout, now: () => now });
    timer.start();

    // 時鐘往回跳 1 小時
    now -= 60 * 60_000;
    expect(timer.check()).toBe(false);
    expect(onTimeout).not.toHaveBeenCalled();

    // 之後再經過 10 分鐘應正常上鎖
    now += 10 * 60_000;
    expect(timer.check()).toBe(true);
    expect(onTimeout).toHaveBeenCalledTimes(1);
    timer.stop();
  });

  it('B3：喚醒後第一個輸入早於 resume 檢查到達時，仍立即上鎖而不重設計時', () => {
    let now = 0;
    const onTimeout = vi.fn();
    const timer = new IdleTimer({ minutes: 30, onTimeout, now: () => now });
    timer.start();

    // 睡眠 8 小時後，滑鼠事件先於 resume 到達
    now = 8 * 60 * 60_000;
    timer.activity();
    timer.check();
    expect(onTimeout).toHaveBeenCalledTimes(1);
    timer.stop();
  });

  it('週期檢查自動觸發上鎖', () => {
    vi.setSystemTime(new Date('2026-12-26T14:00:00.000Z'));
    const onTimeout = vi.fn();
    const timer = new IdleTimer({ minutes: 5, onTimeout });
    timer.start();

    vi.advanceTimersByTime(4 * 60_000 + 50_000);
    expect(onTimeout).not.toHaveBeenCalled();

    vi.advanceTimersByTime(15_000);
    expect(onTimeout).toHaveBeenCalledTimes(1);
    timer.stop();
  });
});
