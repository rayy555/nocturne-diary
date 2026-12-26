import { useEffect, useLayoutEffect } from 'react';
import { applyAppearance } from './lib/appearance';
import { CreateVault } from './screens/CreateVault';
import { Journal } from './screens/Journal';
import { ResetPassword } from './screens/ResetPassword';
import { Unlock } from './screens/Unlock';
import { VaultMissing } from './screens/VaultMissing';
import { Welcome } from './screens/Welcome';
import { useSessionStore } from './state/session-store';

export function App() {
  const session = useSessionStore((s) => s.session);
  const settings = useSessionStore((s) => s.settings);
  const bootstrapping = useSessionStore((s) => s.bootstrapping);
  const screenOverride = useSessionStore((s) => s.screenOverride);
  const pendingSelection = useSessionStore((s) => s.pendingSelection);
  const bootstrap = useSessionStore((s) => s.bootstrap);

  useEffect(() => {
    void bootstrap();
  }, [bootstrap]);

  useLayoutEffect(() => {
    if (settings !== null) applyAppearance(settings);
  }, [settings]);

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
    return <ResetPassword />;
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
