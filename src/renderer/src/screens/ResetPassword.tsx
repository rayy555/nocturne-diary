import { useEffect, useState, type FormEvent } from 'react';
import { PASSWORD_MIN_LENGTH } from '@shared/constants';
import { Button } from '../components/Button';
import { PasswordField } from '../components/PasswordField';
import { getErrorMessage } from '../lib/error-messages';
import { useSessionStore } from '../state/session-store';

export function ResetPassword() {
  const setSession = useSessionStore((s) => s.setSession);
  const clearOverride = useSessionStore((s) => s.clearOverride);

  const [recoveryKey, setRecoveryKey] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    return () => {
      setRecoveryKey('');
      setNewPassword('');
      setConfirmPassword('');
    };
  }, []);

  const passwordTooShort = Array.from(newPassword.normalize('NFKC')).length < PASSWORD_MIN_LENGTH;
  const passwordMismatch = confirmPassword.length > 0 && newPassword !== confirmPassword;
  const canSubmit =
    !busy &&
    recoveryKey.trim().length > 0 &&
    !passwordTooShort &&
    newPassword === confirmPassword;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!canSubmit) return;
    setError(null);
    setBusy(true);
    try {
      const res = await window.nocturne.session.resetPassword({
        recoveryKey,
        newPassword,
      });
      if (!res.ok) {
        setError(getErrorMessage(res.error.code));
        return;
      }
      setRecoveryKey('');
      setNewPassword('');
      setConfirmPassword('');
      setSession(res.value);
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="center-screen">
      <section className="card card--wizard">
        <h1 className="card__title">以恢復金鑰重設密碼</h1>
        <p className="card__desc">請輸入建立日記庫時保存的 9 組恢復金鑰，並設定新的主密碼。</p>

        <form className="stack stack--md" onSubmit={(e) => void handleSubmit(e)}>
          <div className="field">
            <label className="field__label" htmlFor="recovery-key-input">
              離線恢復金鑰
            </label>
            <input
              id="recovery-key-input"
              type="text"
              className="input input--mono"
              value={recoveryKey}
              onChange={(e) => setRecoveryKey(e.target.value)}
              disabled={busy}
              autoFocus
              autoComplete="off"
              spellCheck={false}
              placeholder="XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX"
            />
          </div>

          <PasswordField
            label="新主密碼"
            value={newPassword}
            onChange={setNewPassword}
            disabled={busy}
            hint="至少 8 個字，建議用一句只有你知道的話。"
          />

          <PasswordField
            label="再次輸入新主密碼"
            value={confirmPassword}
            onChange={setConfirmPassword}
            disabled={busy}
            error={passwordMismatch ? '兩次輸入的密碼不一致' : null}
          />

          {error && (
            <p className="field__error" role="alert">
              {error}
            </p>
          )}

          <div className="row row--between">
            <Button variant="ghost" disabled={busy} onClick={clearOverride}>
              返回解鎖
            </Button>
            <Button type="submit" variant="primary" disabled={!canSubmit}>
              {busy ? '正在重設…' : '重設密碼並解鎖'}
            </Button>
          </div>
        </form>
      </section>
    </main>
  );
}
