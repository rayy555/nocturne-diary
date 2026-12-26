import { useCallback, useEffect, useLayoutEffect, useState } from 'react';
import { Icon } from './components/Icon';
import { applyAppearance } from './lib/appearance';
import { CreateVault } from './screens/CreateVault';
import { Journal } from './screens/Journal';
import { ResetPassword } from './screens/ResetPassword';
import { Unlock } from './screens/Unlock';
import { VaultMissing } from './screens/VaultMissing';
import { Welcome } from './screens/Welcome';
import { useSessionStore } from './state/session-store';

const LINK_NOTICE_MS = 8_000;

export function App() {
  const session = useSessionStore((s) => s.session);
  const settings = useSessionStore((s) => s.settings);
  const bootstrapping = useSessionStore((s) => s.bootstrapping);
  const screenOverride = useSessionStore((s) => s.screenOverride);
  const pendingSelection = useSessionStore((s) => s.pendingSelection);
  const bootstrap = useSessionStore((s) => s.bootstrap);

  /** 信中連結帶來的驗證碼，只在這裡短暫停留，填入欄位後就清掉。 */
  const [linkCode, setLinkCode] = useState<string | null>(null);
  const [linkNotice, setLinkNotice] = useState<string | null>(null);
  const clearLinkCode = useCallback(() => setLinkCode(null), []);

  useEffect(() => {
    const ready = bootstrap();
    const takeLink = async () => {
      await ready;
      const res = await window.nocturne.emailRecovery.takeResetLink();
      if (!res.ok || res.value === null) return;
      const store = useSessionStore.getState();
      if (res.value.status === 'unlocked') {
        setLinkNotice('Nocturne 已經解鎖，重設連結沒有作用，寫作內容不受影響。');
      } else if (store.session?.status !== 'locked' || store.screenOverride === 'create-vault') {
        // 正在建立另一個日記庫時不打斷，恢復金鑰可能正顯示在畫面上
        return;
      } else if (res.value.status === 'expired') {
        setLinkNotice('這個重設連結已經失效。請從「忘記密碼」重新寄送驗證碼。');
      } else {
        setLinkNotice(null);
        setLinkCode(res.value.code);
        store.openResetPassword();
      }
    };
    void takeLink();
    return window.nocturne.emailRecovery.onResetLinkReceived(() => void takeLink());
  }, [bootstrap]);

  useEffect(() => {
    if (linkNotice === null) return;
    const timer = setTimeout(() => setLinkNotice(null), LINK_NOTICE_MS);
    return () => clearTimeout(timer);
  }, [linkNotice]);

  useLayoutEffect(() => {
    if (settings !== null) applyAppearance(settings);
  }, [settings]);

  return (
    <>
      {renderScreen()}
      {linkNotice !== null && (
        <div className="toast" role="status">
          <span>{linkNotice}</span>
          <button
            type="button"
            className="icon-btn"
            aria-label="關閉提示"
            onClick={() => setLinkNotice(null)}
          >
            <Icon name="close" size={15} />
          </button>
        </div>
      )}
    </>
  );

  function renderScreen() {
    if (bootstrapping || session === null) {
      return (
        <main className="center-screen">
          <p className="field__hint">正在啟動…</p>
        </main>
      );
    }
    if (session.status === 'unlocked') {
      return <Journal vaultPath={session.vaultPath} />;
    }
    if (screenOverride === 'create-vault' && pendingSelection !== null) {
      return <CreateVault initialSelection={pendingSelection} />;
    }
    if (screenOverride === 'reset-password' && session.status === 'locked') {
      return <ResetPassword linkCode={linkCode} onLinkCodeApplied={clearLinkCode} />;
    }
    switch (session.status) {
      case 'no-vault':
        return <Welcome />;
      case 'vault-missing':
        return <VaultMissing vaultPath={session.vaultPath} />;
      case 'locked':
        return <Unlock vaultPath={session.vaultPath} reason={session.reason} />;
    }
  }
}
