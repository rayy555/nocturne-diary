import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { EmailRecoveryStatus } from '@shared/email-recovery';
import { Button } from '../components/Button';
import { isNewPasswordReady, NewPasswordFields } from '../components/NewPasswordFields';
import { SegmentedControl } from '../components/SegmentedControl';
import { getErrorMessage } from '../lib/error-messages';
import { useSessionStore } from '../state/session-store';
import { ResetByEmail } from './ResetByEmail';

type Method = 'email' | 'recovery-key';

const METHOD_OPTIONS = [
  { value: 'email', label: 'Gmail 驗證碼' },
  { value: 'recovery-key', label: '離線恢復金鑰' },
] as const;

interface ResetPasswordProps {
  linkCode: string | null;
  onLinkCodeApplied(): void;
}

/** 忘記密碼。這台電腦已啟用 Gmail 重設時可二選一，否則只提供離線恢復金鑰並說明原因。 */
export function ResetPassword({ linkCode, onLinkCodeApplied }: ResetPasswordProps) {
  const [status, setStatus] = useState<EmailRecoveryStatus | null>(null);
  const [checked, setChecked] = useState(false);
  const [method, setMethod] = useState<Method>('email');

  const statusRequestRef = useRef(0);

  // 進入畫面時查一次；點了信中的連結時再查，剩餘時間才正確。驗證碼套用後清空不必重查
  useEffect(() => {
    if (linkCode !== null) setMethod('email');
    else if (statusRequestRef.current > 0) return;
    const request = (statusRequestRef.current += 1);
    void window.nocturne.emailRecovery.getStatus().then((res) => {
      if (request !== statusRequestRef.current) return;
      // 查不到狀態時仍要能用恢復金鑰，不得卡在這裡
      setStatus(res.ok ? res.value : null);
      setChecked(true);
    });
  }, [linkCode]);

  if (!checked) {
    return (
      <main className="center-screen">
        <p className="field__hint">正在檢查…</p>
      </main>
    );
  }

  const emailEnabled = status?.state === 'enabled';
  const viaEmail = emailEnabled && method === 'email';

  return (
    <main className="center-screen">
      <section className="card card--wizard">
        <h1 className="card__title">重設主密碼</h1>
        {emailEnabled && (
          <SegmentedControl<Method>
            label="重設方式"
            value={method}
            options={METHOD_OPTIONS}
            onChange={setMethod}
          />
        )}
        {status?.state === 'unusable' && (
          <p className="card__notice card__notice--start" role="status">
            這台電腦解不開先前儲存的 Gmail 設定，可能是換了電腦、重灌 Windows 或更換使用者帳號。請改用離線恢復金鑰；重設後可在設定重新啟用。
          </p>
        )}
        {viaEmail && status ? (
          <ResetByEmail
            status={status}
            onStatusChange={setStatus}
            linkCode={linkCode}
            onLinkCodeApplied={onLinkCodeApplied}
          />
        ) : (
          <ResetByRecoveryKey />
        )}
      </section>
    </main>
  );
}

function ResetByRecoveryKey() {
  const setSession = useSessionStore((s) => s.setSession);
  const clearOverride = useSessionStore((s) => s.clearOverride);

  const [recoveryKey, setRecoveryKey] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const canSubmit =
    !busy && recoveryKey.trim().length > 0 && isNewPasswordReady(newPassword, confirmPassword);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!canSubmit) return;
    setError(null);
    setBusy(true);
    try {
      const res = await window.nocturne.session.resetPassword({ recoveryKey, newPassword });
      if (!res.ok) {
        setError(getErrorMessage(res.error.code));
        return;
      }
      setSession(res.value);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="stack stack--md" onSubmit={(e) => void handleSubmit(e)}>
      <p className="card__desc">請輸入建立日記庫時保存的 9 組恢復金鑰，並設定新的主密碼。</p>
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
          placeholder="XXXX-XXXX-XXXX-…"
        />
      </div>
      <NewPasswordFields
        password={newPassword}
        confirmation={confirmPassword}
        disabled={busy}
        onPasswordChange={setNewPassword}
        onConfirmationChange={setConfirmPassword}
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
  );
}
