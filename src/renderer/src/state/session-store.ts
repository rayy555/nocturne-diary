import { create } from 'zustand';
import { DEFAULT_APP_SETTINGS, type AppSettings, type SessionState } from '@shared/session';
import type { VaultSelection } from '@shared/vault';

export type ScreenOverride = null | 'create-vault' | 'reset-password';

interface SessionStoreState {
  session: SessionState | null;
  settings: AppSettings | null;
  bootstrapping: boolean;
  screenOverride: ScreenOverride;
  pendingSelection: VaultSelection | null;

  bootstrap(): Promise<void>;
  refreshState(): Promise<SessionState | null>;
  setSession(state: SessionState): void;
  startCreateVault(selection: VaultSelection): void;
  openResetPassword(): void;
  clearOverride(): void;
  updateSettings(patch: Partial<AppSettings>): Promise<AppSettings | null>;
}

let updateSeq = 0;

/**
 * 僅存放非敏感的 session 與設定狀態。
 * 密碼與恢復金鑰絕對不得進入此 store。
 */
export const useSessionStore = create<SessionStoreState>((set, get) => ({
  session: null,
  settings: null,
  bootstrapping: true,
  screenOverride: null,
  pendingSelection: null,

  async bootstrap() {
    set({ bootstrapping: true });
    const [stateRes, settingsRes] = await Promise.all([
      window.nocturne.session.getState(),
      window.nocturne.settings.get(),
    ]);
    set({
      session: stateRes.ok ? stateRes.value : { status: 'no-vault' },
      settings: settingsRes.ok
        ? settingsRes.value
        : DEFAULT_APP_SETTINGS,
      bootstrapping: false,
      screenOverride: null,
      pendingSelection: null,
    });
  },

  async refreshState() {
    const res = await window.nocturne.session.getState();
    if (res.ok) {
      set({ session: res.value });
      return res.value;
    }
    return null;
  },

  setSession(session) {
    set({ session, screenOverride: null, pendingSelection: null });
  },

  startCreateVault(selection) {
    set({ screenOverride: 'create-vault', pendingSelection: selection });
  },

  openResetPassword() {
    set({ screenOverride: 'reset-password' });
  },

  clearOverride() {
    set({ screenOverride: null, pendingSelection: null });
  },

  async updateSettings(patch) {
    // 立即套用，不等磁碟：連續操作（收合後馬上 Ctrl+K）才不會讀到舊狀態
    const seq = (updateSeq += 1);
    const current = get().settings;
    if (current !== null) set({ settings: { ...current, ...patch } });

    const res = await window.nocturne.settings.update(patch);
    // 失敗時以主行程實際採用的值為準；較早的回應不得蓋掉較新的操作
    const latest = res.ok ? res : await window.nocturne.settings.get();
    if (latest.ok && seq === updateSeq) set({ settings: latest.value });
    return res.ok ? res.value : null;
  },
}));
