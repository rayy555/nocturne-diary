import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EmailRecoveryStatus } from '@shared/email-recovery';
import type { NocturneApi } from '@shared/ipc';
import { ERROR_CODES, err, ok, type Result } from '@shared/result';
import { DEFAULT_APP_SETTINGS, type SessionState } from '@shared/session';
import { App } from '@renderer/App';
import { ERROR_MESSAGES } from '@renderer/lib/error-messages';
import { useJournalStore } from '@renderer/state/journal-store';
import { useSessionStore } from '@renderer/state/session-store';

const EMAIL_RECOVERY_DISABLED: EmailRecoveryStatus = {
  state: 'disabled',
  protectionAvailable: true,
  maskedEmail: null,
  codeExpiresInSeconds: null,
  resendInSeconds: 0,
};

function createMockNocturne(initialState: SessionState): NocturneApi {
  let state = initialState;
  return {
    vault: {
      chooseDirectory: vi.fn(async () => ok(null)),
      prepare: vi.fn(async () =>
        ok({
          setupId: '11111111-1111-4111-8111-111111111111',
          recoveryKey: 'AAAA-BBBB-CCCC-DDDD-EEEE-FFFF-GGGG-HHHH-JJJJ',
          confirmGroup: 2,
        }),
      ),
      copyRecoveryKey: vi.fn(async () => ok(undefined)),
      commit: vi.fn(async () => {
        state = { status: 'unlocked', vaultPath: 'C:/vault' };
        return ok(state);
      }),
      openExisting: vi.fn(async () => {
        state = { status: 'locked', vaultPath: 'C:/vault', reason: 'startup' };
        return ok(state);
      }),
    },
    session: {
      getState: vi.fn(async () => ok(state)),
      unlock: vi.fn(async () => err('WRONG_PASSWORD', 'wrong')),
      lock: vi.fn(async () => ok(undefined)),
      changePassword: vi.fn(async () => ok(undefined)),
      resetPassword: vi.fn(async () => {
        state = { status: 'unlocked', vaultPath: 'C:/vault' };
        return ok(state);
      }),
      onFlushRequested: vi.fn(() => () => {}),
      flushComplete: vi.fn(async () => ok(undefined)),
    },
    entries: {
      list: vi.fn(async () => ok({ entries: [], unreadableCount: 0, pendingEntryIds: [] })),
      get: vi.fn(async () => err('NOT_FOUND', 'not found')),
      create: vi.fn(async () => err('LOCKED', 'locked')),
      save: vi.fn(async () => err('LOCKED', 'locked')),
      delete: vi.fn(async () => ok(undefined)),
      search: vi.fn(async () => ok({ total: 0, hits: [] })),
      onPendingWritesChanged: vi.fn(() => () => {}),
    },
    emailRecovery: {
      getStatus: vi.fn(async () => ok(EMAIL_RECOVERY_DISABLED)),
      sendTest: vi.fn(async () => ok(undefined)),
      enable: vi.fn(async () => err('INTERNAL', '')),
      disable: vi.fn(async () => err('INTERNAL', '')),
      requestCode: vi.fn(async () => err('INTERNAL', '')),
      resetPassword: vi.fn(async () => err('INTERNAL', '')),
    },
    assets: {
      importImage: vi.fn(async () => err('LOCKED', 'locked')),
    },
    settings: {
      get: vi.fn(async () => ok(DEFAULT_APP_SETTINGS)),
      update: vi.fn(async (patch) => ok({ ...DEFAULT_APP_SETTINGS, ...patch })),
    },
    system: {
      openExternal: vi.fn(async () => ok(undefined)),
      copyVaultPath: vi.fn(async () => ok(undefined)),
    },
  };
}

function resetStores(): void {
  useSessionStore.setState({
    session: null,
    settings: null,
    bootstrapping: true,
    screenOverride: null,
    pendingSelection: null,
  });
  useJournalStore.getState().reset();
}

beforeEach(() => {
  resetStores();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('M3 畫面狀態切換、錯誤文案與建立流程', () => {
  it('所有 ErrorCode 皆有非空繁體中文文案且不含驚嘆號', () => {
    for (const code of ERROR_CODES) {
      const msg = ERROR_MESSAGES[code];
      expect(typeof msg).toBe('string');
      expect(msg.length).toBeGreaterThan(0);
      expect(msg).not.toContain('!');
      expect(msg).not.toContain('！');
    }
  });

  it('no-vault 顯示歡迎畫面；vault-missing 顯示重試按鈕並呼叫 session.getState', async () => {
    const apiNoVault = createMockNocturne({ status: 'no-vault' });
    Object.defineProperty(window, 'nocturne', { value: apiNoVault, configurable: true });

    render(<App />);
    expect(await screen.findByText('建立新的日記庫')).toBeTruthy();
    expect(screen.getByText('開啟既有的日記庫')).toBeTruthy();
    cleanup();

    resetStores();
    const apiMissing = createMockNocturne({ status: 'vault-missing', vaultPath: 'D:/MissingVault' });
    Object.defineProperty(window, 'nocturne', { value: apiMissing, configurable: true });

    render(<App />);
    expect(await screen.findByText('找不到日記庫')).toBeTruthy();
    expect(screen.getByText('D:/MissingVault')).toBeTruthy();

    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: '重試' }));
    expect(apiMissing.session.getState).toHaveBeenCalledTimes(2);
  });

  it('locked 畫面顯示閒置提示、錯誤密碼訊息，處理中停用重複送出', async () => {
    const api = createMockNocturne({ status: 'locked', vaultPath: 'C:/Vault', reason: 'idle' });
    let resolveUnlock!: (val: Result<SessionState>) => void;
    api.session.unlock = vi.fn(
      () =>
        new Promise<Result<SessionState>>((resolve) => {
          resolveUnlock = resolve;
        }),
    );
    Object.defineProperty(window, 'nocturne', { value: api, configurable: true });

    render(<App />);
    expect(await screen.findByText('閒置了一段時間，已為你上鎖。')).toBeTruthy();

    const user = userEvent.setup();
    const input = screen.getByLabelText('主密碼');
    await user.type(input, 'wrong-password');
    const submitBtn = screen.getByRole('button', { name: '解鎖' });
    await user.click(submitBtn);

    expect(screen.getByRole('button', { name: '正在解鎖…' })).toHaveProperty('disabled', true);
    expect(api.session.unlock).toHaveBeenCalledTimes(1);

    resolveUnlock(err('WRONG_PASSWORD', 'wrong'));
    expect(await screen.findByText('密碼不正確')).toBeTruthy();
  });

  it('建立流程：密碼不一致不能繼續；確認組別錯誤可重試並成功建立', async () => {
    const api = createMockNocturne({ status: 'no-vault' });
    api.vault.chooseDirectory = vi.fn(async () =>
      ok({
        selectionId: '22222222-2222-4222-8222-222222222222',
        vaultPath: 'C:/TestVault',
        kind: 'empty' as const,
      }),
    );
    api.vault.commit = vi
      .fn()
      .mockResolvedValueOnce(err('RECOVERY_KEY_MISMATCH', 'mismatch'))
      .mockResolvedValueOnce(ok({ status: 'unlocked', vaultPath: 'C:/TestVault' }));
    Object.defineProperty(window, 'nocturne', { value: api, configurable: true });

    render(<App />);
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: '建立新的日記庫' }));
    expect(await screen.findByText('C:/TestVault')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: '下一步' }));

    // 兩次密碼不一致時下一步按鈕停用
    await user.type(screen.getByLabelText('主密碼'), 'my-quiet-night');
    await user.type(screen.getByLabelText('再次輸入主密碼'), 'different-pass');
    expect(screen.getByText('兩次輸入的密碼不一致')).toBeTruthy();
    expect(screen.getByRole('button', { name: '下一步' })).toHaveProperty('disabled', true);

    // 修正一致後繼續
    await user.clear(screen.getByLabelText('再次輸入主密碼'));
    await user.type(screen.getByLabelText('再次輸入主密碼'), 'my-quiet-night');
    await user.click(screen.getByRole('button', { name: '下一步' }));

    expect(await screen.findByTestId('recovery-key-display')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: '我已抄寫，下一步' }));

    // 第一次輸入錯誤組別
    await user.type(screen.getByLabelText('第 2 組'), 'ZZZZ');
    await user.click(screen.getByRole('checkbox'));
    await user.click(screen.getByRole('button', { name: '建立日記庫' }));
    expect(await screen.findByText('這組恢復金鑰與目前的日記庫不符')).toBeTruthy();

    // 重試輸入正確組別
    await user.clear(screen.getByLabelText('第 2 組'));
    await user.type(screen.getByLabelText('第 2 組'), 'BBBB');
    await user.click(screen.getByRole('button', { name: '建立日記庫' }));

    // 第 5 步（選填）：可直接跳過 Gmail 重設；此時主行程已解鎖，必須回報 flush
    expect(await screen.findByText('日記庫已建立')).toBeTruthy();
    expect(api.session.onFlushRequested).toHaveBeenCalledTimes(1);
    expect(screen.getAllByText(/日記與金鑰都不會寄出/)).toHaveLength(1);
    expect(await screen.findByText(/就有機會繞過主密碼/)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: '先跳過' }));

    await waitFor(() => {
      expect(screen.getByLabelText('篇名')).toBeTruthy();
    });
  });

  it('Gmail 重設：寄送後輸入驗證碼與新密碼；作廢後回到寄送畫面並保留冷卻', async () => {
    const enabled: EmailRecoveryStatus = {
      ...EMAIL_RECOVERY_DISABLED,
      state: 'enabled',
      maskedEmail: 'n***@gmail.com',
    };
    const api = createMockNocturne({ status: 'locked', vaultPath: 'C:/v', reason: 'startup' });
    let current = enabled;
    api.emailRecovery.getStatus = vi.fn(async () => ok(current));
    api.emailRecovery.requestCode = vi.fn(async () => {
      current = { ...enabled, codeExpiresInSeconds: 600, resendInSeconds: 60 };
      return ok(current);
    });
    api.emailRecovery.resetPassword = vi
      .fn()
      .mockResolvedValueOnce(err('OTP_INCORRECT', ''))
      .mockImplementationOnce(async () => {
        current = { ...enabled, resendInSeconds: 40 };
        return err('OTP_LOCKED', '');
      });
    Object.defineProperty(window, 'nocturne', { value: api, configurable: true });
    render(<App />);
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: '忘記密碼' }));
    await user.click(await screen.findByRole('button', { name: '寄送驗證碼' }));
    const code = await screen.findByLabelText('6 位數驗證碼');
    expect(screen.getByRole('button', { name: /秒後可重新寄送/ })).toHaveProperty('disabled', true);
    await user.type(code, '123 456');
    await user.type(screen.getByLabelText('新主密碼'), 'brand-new-pass');
    await user.type(screen.getByLabelText('再次輸入新主密碼'), 'brand-new-pass');
    await user.click(screen.getByRole('button', { name: '重設密碼並解鎖' }));
    expect(api.emailRecovery.resetPassword).toHaveBeenCalledWith({
      code: '123456',
      newPassword: 'brand-new-pass',
    });
    expect((await screen.findByRole('alert')).textContent).toContain('驗證碼不正確');
    expect(screen.getByLabelText('新主密碼')).toHaveProperty('value', 'brand-new-pass');

    await user.click(screen.getByRole('button', { name: '重設密碼並解鎖' }));
    expect((await screen.findByRole('alert')).textContent).toContain('作廢');
    expect(screen.queryByLabelText('6 位數驗證碼')).toBeNull();
    expect(screen.getByRole('button', { name: /秒後可重新寄送/ })).toHaveProperty('disabled', true);

    await user.click(screen.getByRole('radio', { name: '離線恢復金鑰' }));
    expect(screen.getByRole('textbox', { name: '離線恢復金鑰' })).toBeTruthy();
  });

  it.each([
    ['disabled', false],
    ['unusable', true],
  ] as const)('Gmail 狀態為 %s 時直接提供離線恢復金鑰', async (state, explained) => {
    const api = createMockNocturne({ status: 'locked', vaultPath: 'C:/v', reason: 'startup' });
    api.emailRecovery.getStatus = vi.fn(async () => ok({ ...EMAIL_RECOVERY_DISABLED, state }));
    Object.defineProperty(window, 'nocturne', { value: api, configurable: true });
    render(<App />);
    await userEvent.setup().click(await screen.findByRole('button', { name: '忘記密碼' }));
    expect(await screen.findByLabelText('離線恢復金鑰')).toBeTruthy();
    expect(screen.queryByRole('radio')).toBeNull();
    expect(screen.queryByText(/這台電腦解不開/) !== null).toBe(explained);
  });
});
