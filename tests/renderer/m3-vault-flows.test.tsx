import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EmailRecoveryStatus, ResetLink } from '@shared/email-recovery';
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
      takeResetLink: vi.fn(async () => ok(null)),
      onResetLinkReceived: vi.fn(() => () => undefined),
    },
    appearance: {
      chooseMedia: vi.fn(async () => ok(null)),
      removeMedia: vi.fn(async () => ok(DEFAULT_APP_SETTINGS)),
    },
    assets: {
      importImage: vi.fn(async () => err('LOCKED', 'locked')),
      pickImages: vi.fn(async () => err('LOCKED', 'locked')),
      readPickedImage: vi.fn(async () => err('LOCKED', 'locked')),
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

  describe('信中的重設連結', () => {
    function setup(initial: SessionState, codeActive = true) {
      const api = createMockNocturne(initial);
      const status: EmailRecoveryStatus = {
        ...EMAIL_RECOVERY_DISABLED,
        state: 'enabled',
        maskedEmail: 'n***@gmail.com',
        codeExpiresInSeconds: codeActive ? 500 : null,
      };
      api.emailRecovery.getStatus = vi.fn(async () => ok(status));
      let notify: () => void = () => undefined;
      api.emailRecovery.onResetLinkReceived = vi.fn((listener) => {
        notify = listener as () => void;
        return () => undefined;
      });
      const receive = async (link: ResetLink) => {
        vi.mocked(api.emailRecovery.takeResetLink).mockResolvedValueOnce(ok(link));
        await act(async () => notify());
      };
      Object.defineProperty(window, 'nocturne', { value: api, configurable: true });
      return { api, receive };
    }
    const locked: SessionState = { status: 'locked', vaultPath: 'C:/v', reason: 'startup' };

    it('鎖定且有待驗證的驗證碼：開啟重設畫面並帶入，絕不自動送出，仍須輸入兩次新密碼', async () => {
      const { api, receive } = setup(locked);
      render(<App />);
      await screen.findByRole('button', { name: '忘記密碼' });
      await receive({ status: 'ready', code: '012345' });
      const field = await screen.findByLabelText('6 位數驗證碼');
      await waitFor(() => expect(field).toHaveProperty('value', '012345'));
      expect(screen.getByText(/已從信中的連結帶入驗證碼/)).toBeTruthy();
      await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText('新主密碼')));
      const submit = screen.getByRole('button', { name: '重設密碼並解鎖' });
      expect(submit).toHaveProperty('disabled', true);
      expect(api.emailRecovery.resetPassword).not.toHaveBeenCalled();
      // 套用後清空連結不重查狀態
      expect(api.emailRecovery.getStatus).toHaveBeenCalledTimes(1);

      const user = userEvent.setup();
      await user.type(screen.getByLabelText('新主密碼'), 'brand-new-pass');
      expect(submit).toHaveProperty('disabled', true);
      // 輸入途中再點一次連結：只更新驗證碼，不清掉已輸入的密碼
      await receive({ status: 'ready', code: '543210' });
      await waitFor(() => expect(screen.getByLabelText('6 位數驗證碼')).toHaveProperty('value', '543210'));
      expect(api.emailRecovery.getStatus).toHaveBeenCalledTimes(2);
      expect(screen.getByLabelText('新主密碼')).toHaveProperty('value', 'brand-new-pass');
      await user.type(screen.getByLabelText('再次輸入新主密碼'), 'brand-new-pass');
      expect(api.emailRecovery.resetPassword).not.toHaveBeenCalled();
      await user.click(submit);
      expect(api.emailRecovery.resetPassword).toHaveBeenCalledWith({
        code: '543210',
        newPassword: 'brand-new-pass',
      });
    });

    it('正在用離線恢復金鑰時點連結，切換到驗證碼並帶入', async () => {
      const { receive } = setup(locked);
      render(<App />);
      const user = userEvent.setup();
      await user.click(await screen.findByRole('button', { name: '忘記密碼' }));
      await user.click(await screen.findByRole('radio', { name: '離線恢復金鑰' }));
      await receive({ status: 'ready', code: '012345' });
      await waitFor(() => expect(screen.getByLabelText('6 位數驗證碼')).toHaveProperty('value', '012345'));
    });

    it('失效的連結只提示，停在解鎖畫面；冷啟動帶入的連結在載入後處理', async () => {
      const { api } = setup(locked, false);
      vi.mocked(api.emailRecovery.takeResetLink).mockResolvedValueOnce(ok({ status: 'expired' }));
      render(<App />);
      expect((await screen.findByText(/這個重設連結已經失效/)).closest('[role="status"]')).toBeTruthy();
      expect(screen.getByRole('button', { name: '解鎖' })).toBeTruthy();
      expect(screen.queryByLabelText('6 位數驗證碼')).toBeNull();
      await userEvent.setup().click(screen.getByRole('button', { name: '關閉提示' }));
      expect(screen.queryByText(/這個重設連結已經失效/)).toBeNull();
    });

    it('已解鎖時只溫和提示，寫作畫面與未存內容不變', async () => {
      const { receive } = setup({ status: 'unlocked', vaultPath: 'C:/v' });
      render(<App />);
      const title = await screen.findByLabelText('篇名');
      await userEvent.setup().type(title, '寫到一半');
      const editor = document.querySelector('.cm-editor');
      await receive({ status: 'unlocked' });
      expect(await screen.findByText(/寫作內容不受影響/)).toBeTruthy();
      expect(screen.getByLabelText('篇名')).toHaveProperty('value', '寫到一半');
      expect(document.querySelector('.cm-editor')).toBe(editor);
      expect(screen.queryByText('重設主密碼')).toBeNull();
    });

    it('建立另一個日記庫途中收到連結時不打斷', async () => {
      const { receive } = setup(locked);
      render(<App />);
      await screen.findByRole('button', { name: '忘記密碼' });
      act(() =>
        useSessionStore.getState().startCreateVault({
          selectionId: '11111111-1111-4111-8111-111111111111',
          kind: 'empty',
          displayPath: 'D:/new',
        } as never),
      );
      await receive({ status: 'ready', code: '012345' });
      expect(screen.queryByLabelText('6 位數驗證碼')).toBeNull();
      expect(useSessionStore.getState().screenOverride).toBe('create-vault');
    });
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
