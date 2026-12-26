import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { LockReason } from '@shared/session';
import { Button } from '../components/Button';
import { PasswordField } from '../components/PasswordField';
import { getErrorMessage } from '../lib/error-messages';
import { useSessionStore } from '../state/session-store';

interface UnlockProps {
  vaultPath: string;
  reason: LockReason;
}

export function Unlock({ vaultPath, reason }: UnlockProps) {
  const setSession = useSessionStore((s) => s.setSession);
  const openResetPassword = useSessionStore((s) => s.openResetPassword);
  const startCreateVault = useSessionStore((s) => s.startCreateVault);

  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    inputRef.current?.focus();
    return () => {
      setPassword('');
    };
  }, []);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy || password.length === 0) return;
    setError(null);
    setBusy(true);
    try {
      const res = await window.nocturne.session.unlock(password);
      if (!res.ok) {
        setError(getErrorMessage(res.error.code));
        // 錯誤時保留焦點並全選，方便直接重打
        requestAnimationFrame(() => {
          inputRef.current?.focus();
          inputRef.current?.select();
        });
        return;
      }
      setPassword('');
      setSession(res.value);
    } finally {
      setBusy(false);
    }
  };

  const handleOpenOther = async () => {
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
        setPassword('');
        setSession(opened.value);
      } else {
        setPassword('');
        startCreateVault(chosen.value);
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="center-screen">
      <section className="card card--unlock">
        <h1 className="brand-title">Nocturne</h1>
        {reason === 'idle' && (
          <p className="card__notice">閒置了一段時間，已為你上鎖。</p>
        )}

        <form className="stack stack--md" onSubmit={(e) => void handleSubmit(e)}>
          <PasswordField
            ref={inputRef}
            label="主密碼"
            value={password}
            onChange={setPassword}
            disabled={busy}
            autoFocus
            error={error}
          />
          <Button type="submit" variant="primary" disabled={busy || password.length === 0}>
            {busy ? '正在解鎖…' : '解鎖'}
          </Button>
        </form>

        <div className="unlock-links">
          <button
            type="button"
            className="link-btn"
            disabled={busy}
            onClick={() => {
              setPassword('');
              openResetPassword();
            }}
          >
            忘記密碼
          </button>
          <button
            type="button"
            className="link-btn"
            disabled={busy}
            onClick={() => void handleOpenOther()}
          >
            開啟其他日記庫
          </button>
        </div>

        <p className="vault-path-caption" title={vaultPath}>
          {vaultPath}
        </p>
      </section>
    </main>
  );
}
