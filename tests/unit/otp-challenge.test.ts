import { describe, expect, it } from 'vitest';
import { OtpChallenge } from '../../src/main/recovery/otp-challenge';

const VAULT = 'vault-a';

function setup() {
  let clock = 1_000;
  const otp = new OtpChallenge({ now: () => clock, randomInt: () => 42 });
  return { otp, advance: (ms: number) => void (clock += ms) };
}

const codeOf = (run: () => void): string => {
  try {
    run();
    return 'OK';
  } catch (err) {
    return (err as { code: string }).code;
  }
};

describe('OtpChallenge', () => {
  it('以 6 位數補零，範圍為 0 到 999999', () => {
    const ranges: number[][] = [];
    const otp = new OtpChallenge({
      randomInt: (min, max) => {
        ranges.push([min, max]);
        return 42;
      },
    });
    expect(otp.generate()).toBe('000042');
    expect(ranges).toEqual([[0, 1_000_000]]);
  });

  it('未啟用前無效；正確一次後立即失效；接受空白與全形數字', () => {
    const { otp } = setup();
    const code = otp.generate();
    expect(codeOf(() => otp.verify(code, VAULT))).toBe('OTP_EXPIRED');
    otp.activate(code, VAULT);
    expect(codeOf(() => otp.verify(' ０００ 042 ', VAULT))).toBe('OK');
    expect(codeOf(() => otp.verify(code, VAULT))).toBe('OTP_EXPIRED');
  });

  it('滿 10 分鐘即失效，前一毫秒仍有效', () => {
    const { otp, advance } = setup();
    otp.activate('123456', VAULT);
    advance(10 * 60_000 - 1);
    expect(otp.expiresInMs(VAULT)).toBe(1);
    expect(codeOf(() => otp.verify('000000', VAULT))).toBe('OTP_INCORRECT');
    advance(1);
    expect(otp.expiresInMs(VAULT)).toBeNull();
    expect(codeOf(() => otp.verify('123456', VAULT))).toBe('OTP_EXPIRED');
  });

  it('第 5 次輸錯時作廢，之後連正確的驗證碼也不接受；格式錯誤不扣次數', () => {
    const { otp } = setup();
    otp.activate('123456', VAULT);
    for (const bad of ['', '12345', '1234567', 'abcdef']) {
      expect(codeOf(() => otp.verify(bad, VAULT))).toBe('INVALID_INPUT');
    }
    const results = Array.from({ length: 5 }, () => codeOf(() => otp.verify('654321', VAULT)));
    expect(results).toEqual([...Array(4).fill('OTP_INCORRECT'), 'OTP_LOCKED']);
    expect(codeOf(() => otp.verify('123456', VAULT))).toBe('OTP_EXPIRED');
  });

  it('重寄冷卻 60 秒，作廢後仍持續；重寄後舊驗證碼失效且次數重新計算', () => {
    const { otp, advance } = setup();
    expect(otp.resendInMs()).toBe(0);
    otp.activate('111111', VAULT);
    otp.clear();
    expect(otp.resendInMs()).toBe(60_000);
    advance(60_000);
    expect(otp.resendInMs()).toBe(0);
    otp.activate('222222', VAULT);
    expect(codeOf(() => otp.verify('111111', VAULT))).toBe('OTP_INCORRECT');
    expect(codeOf(() => otp.verify('222222', VAULT))).toBe('OK');
  });

  it('只適用於寄送當時的日記庫', () => {
    const { otp } = setup();
    otp.activate('123456', VAULT);
    expect(otp.expiresInMs('vault-b')).toBeNull();
    expect(codeOf(() => otp.verify('123456', 'vault-b'))).toBe('OTP_EXPIRED');
  });
});
