import { useState } from 'react';
import { Button } from '../components/Button';
import { getErrorMessage } from '../lib/error-messages';
import { useSessionStore } from '../state/session-store';

interface VaultMissingProps {
  vaultPath: string;
}

export function VaultMissing({ vaultPath }: VaultMissingProps) {
  const refreshState = useSessionStore((s) => s.refreshState);
  const setSession = useSessionStore((s) => s.setSession);
  const startCreateVault = useSessionStore((s) => s.startCreateVault);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleRetry = async () => {
    if (busy) return;
    setError(null);
    setBusy(true);
    try {
      const next = await refreshState();
      if (next?.status === 'vault-missing') {
        setError('目前仍找不到日記庫，請確認磁碟或資料夾是否已連接');
      }
    } finally {
      setBusy(false);
    }
  };

  const handleChooseOther = async () => {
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
      } else {
        startCreateVault(chosen.value);
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="center-screen">
      <section className="card">
        <h1 className="card__title">找不到日記庫</h1>
        <p className="card__desc">上次使用的日記庫目前無法存取，請確認資料夾或外接硬碟是否已連接。</p>

        <div className="path-box">
          <div className="path-box__label">上次位置</div>
          <div className="path-box__value">{vaultPath}</div>
        </div>

        {error && (
          <p className="field__error" role="alert">
            {error}
          </p>
        )}

        <div className="row row--sm">
          <Button variant="primary" disabled={busy} onClick={() => void handleRetry()}>
            {busy ? '正在檢查…' : '重試'}
          </Button>
          <Button variant="secondary" disabled={busy} onClick={() => void handleChooseOther()}>
            選擇其他位置
          </Button>
        </div>
      </section>
    </main>
  );
}
