import { describe, expect, it, vi } from 'vitest';
import {
  borrowAppLink,
  buildResetLink,
  findResetCode,
  parseResetLink,
  ResetLinkInbox,
} from '../../src/main/deep-link';
import { buildResetMail } from '../../src/main/recovery/reset-mail';
import { extractCode } from '../helpers/fake-smtp';

describe('nocturne:// 重設連結解析', () => {
  it('信中的連結可以還原驗證碼；接受瀏覽器補上的斜線與大小寫差異', () => {
    expect(buildResetLink('012345')).toBe('nocturne://reset-password?code=012345');
    expect(parseResetLink(buildResetLink('012345'))).toBe('012345');
    expect(parseResetLink('nocturne://reset-password/?code=012345')).toBe('012345');
    expect(parseResetLink('Nocturne://Reset-Password?code=012345')).toBe('012345');
  });

  it.each([
    'nocturne://reset-password?code=12345',
    'nocturne://reset-password?code=1234567',
    'nocturne://reset-password?code=12345a',
    'nocturne://reset-password?code=１２３４５６',
    'nocturne://reset-password?code=123456&newPassword=x',
    'nocturne://reset-password?x=1&code=123456',
    'nocturne://reset-password?code=123456#x',
    'nocturne://reset-password?code=123456\n',
    'nocturne://reset-password/../unlock?code=123456',
    'nocturne://unlock?code=123456',
    'https://reset-password?code=123456',
    ' nocturne://reset-password?code=123456',
    'nocturne:reset-password?code=123456',
    '',
  ])('拒絕 %j', (url) => {
    expect(parseResetLink(url)).toBeNull();
  });

  it('從 Windows 命令列參數取出連結，不受 Chromium 附加的參數影響', () => {
    const exe = 'C:\\Program Files\\Nocturne\\Nocturne.exe';
    const link = buildResetLink('654321');
    expect(findResetCode([exe, '--allow-file-access-from-files', link])).toBe('654321');
    expect(findResetCode([exe, '--foo=nocturne://reset-password?code=654321'])).toBeNull();
    expect(findResetCode([exe])).toBeNull();
  });
});

describe('可攜版借用連結註冊', () => {
  const OWN = 'C:\\Temp\\abc\\Nocturne.exe';
  const INSTALLED = 'C:\\Programs\\Nocturne\\Nocturne.exe';
  /** 模擬登錄機碼；unregister 與 Electron 相同，只移除指向自己的註冊。 */
  function registry(initial: string | null) {
    const state = { handler: initial };
    return {
      state,
      findHandler: async () => state.handler,
      register: (path = OWN) => void (state.handler = path),
      unregister: () => void (state.handler = state.handler === OWN ? null : state.handler),
    };
  }

  it('原本有安裝版時，結束後還原；沒有時移除', async () => {
    for (const initial of [INSTALLED, null]) {
      const reg = registry(initial);
      const giveBack = await borrowAppLink(reg, OWN);
      expect(reg.state.handler).toBe(OWN);
      giveBack();
      expect(reg.state.handler).toBe(initial);
    }
  });

  it('上次異常結束留下自己的註冊，或查詢失敗時，結束後移除', async () => {
    const leftover = registry(OWN);
    (await borrowAppLink(leftover, OWN.toUpperCase()))();
    expect(leftover.state.handler).toBeNull();
    const broken = { ...registry(null), findHandler: () => Promise.reject(new Error('none')) };
    (await borrowAppLink(broken, OWN))();
    expect(broken.state.handler).toBeNull();
  });
});

describe('ResetLinkInbox（安全狀態判斷）', () => {
  function setup(state: { unlocked: boolean; pending: boolean }) {
    const notify = vi.fn();
    const inbox = new ResetLinkInbox({
      isUnlocked: () => state.unlocked,
      hasPendingCode: async () => state.pending,
      notify,
    });
    return { inbox, notify };
  }

  it('鎖定且有等待中的驗證碼才交出代碼，並只交出一次', async () => {
    const { inbox, notify } = setup({ unlocked: false, pending: true });
    expect(await inbox.take()).toBeNull();
    inbox.receive('111111');
    inbox.receive('222222');
    expect(notify).toHaveBeenCalledTimes(2);
    expect(await inbox.take()).toEqual({ status: 'ready', code: '222222' });
    expect(await inbox.take()).toBeNull();
  });

  it('已解鎖或沒有等待中的驗證碼時，不把代碼交給畫面', async () => {
    const unlocked = setup({ unlocked: true, pending: true });
    unlocked.inbox.receive('123456');
    expect(await unlocked.inbox.take()).toEqual({ status: 'unlocked' });
    // 之後上鎖也不會再出現先前的代碼
    expect(await unlocked.inbox.take()).toBeNull();
    const expired = setup({ unlocked: false, pending: false });
    expired.inbox.receive('123456');
    expect(await expired.inbox.take()).toEqual({ status: 'expired' });
  });

  it('查詢途中解鎖時以解鎖後的狀態為準', async () => {
    const state = { unlocked: false };
    const inbox = new ResetLinkInbox({
      isUnlocked: () => state.unlocked,
      hasPendingCode: async () => {
        state.unlocked = true;
        return true;
      },
      notify: () => undefined,
    });
    inbox.receive('123456');
    expect(await inbox.take()).toEqual({ status: 'unlocked' });
  });
});

describe('重設信內容', () => {
  const { subject, text, html } = buildResetMail('098765');

  it('主旨不含驗證碼；純文字同時有連結與單獨一行的驗證碼', () => {
    expect(subject).not.toContain('098765');
    expect(text).toContain('nocturne://reset-password?code=098765');
    expect(extractCode(text)).toBe('098765');
    expect(text).toContain('僅限本機有效，10 分鐘內只能使用一次');
  });

  it('HTML 有主要按鈕與備用驗證碼區塊，且不載入任何外部資源', () => {
    expect(html).toMatch(/<a href="nocturne:\/\/reset-password\?code=098765"[^>]*>點此重設主密碼<\/a>/);
    expect(html).toMatch(/>098765<\/td>/);
    expect(html).toContain('僅限本機有效，10 分鐘內只能使用一次');
    expect(html).not.toMatch(/https?:|<img|<script|<link|<style|url\(|src=/i);
    expect(html!.match(/href=/g)).toHaveLength(1);
  });
});
