import { useState } from 'react';
import { Button } from '../components/Button';
import { getErrorMessage } from '../lib/error-messages';
import { useSessionStore } from '../state/session-store';

export function Welcome() {
  const startCreateVault = useSessionStore((s) => s.startCreateVault);
  const setSession = useSessionStore((s) => s.setSession);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleChoose = async (mode: 'create' | 'open') => {
    if (busy) return;
    setError(null);
    setBusy(true);
    try {
      const chosen = await window.nocturne.vault.chooseDirectory();
      if (!chosen.ok) {
        setError(getErrorMessage(chosen.error.code));
        return;
      }
      if (chosen.value === null) return;

      if (chosen.value.kind === 'existing') {
        const opened = await window.nocturne.vault.openExisting(chosen.value.selectionId);
        if (!opened.ok) {
          setError(getErrorMessage(opened.error.code));
          return;
        }
        setSession(opened.value);
        return;
      }

      if (mode === 'open') {
        setError(getErrorMessage('VAULT_NOT_FOUND'));
        return;
      }

      startCreateVault(chosen.value);
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="center-screen">
      <section className="card card--welcome">
        <h1 className="brand-title">Nocturne</h1>
        <p className="card__subtitle">在安靜的夜裡，寫下只屬於自己的文字。</p>

        <div className="stack stack--md">
          <Button variant="primary" disabled={busy} onClick={() => void handleChoose('create')}>
            建立新的日記庫
          </Button>
          <Button variant="secondary" disabled={busy} onClick={() => void handleChoose('open')}>
            開啟既有的日記庫
          </Button>
        </div>

        {error && (
          <p className="field__error" role="alert">
            {error}
          </p>
        )}
      </section>
    </main>
  );
}
