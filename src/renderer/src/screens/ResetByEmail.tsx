import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { OTP_LENGTH } from '@shared/constants';
import type { EmailRecoveryStatus } from '@shared/email-recovery';
import type { ErrorCode } from '@shared/result';
import { Button } from '../components/Button';
import { isNewPasswordReady, NewPasswordFields } from '../components/NewPasswordFields';
import { getErrorMessage } from '../lib/error-messages';
import { useSessionStore } from '../state/session-store';

interface ResetByEmailProps {
  status: EmailRecoveryStatus;
  onStatusChange(status: EmailRecoveryStatus): void;
}

/** 從收到這份 status 起經過的秒數。 */
function useElapsedSeconds(status: EmailRecoveryStatus): number {
  const startedAt = useMemo(() => ({ status, at: performance.now() }), [status]).at;
  const [, tick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => tick((n) => n + 1), 500);
    return () => clearInterval(timer);
  }, []);
  return Math.floor((performance.now() - startedAt) / 1000);
}

function formatCountdown(seconds: number): string {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

/** 驗證碼只由主行程產生與核對；renderer 只送出使用者輸入的內容。 */
export function ResetByEmail({ status, onStatusChange }: ResetByEmailProps) {
  const setSession = useSessionStore((s) => s.setSession);
  const clearOverride = useSessionStore((s) => s.clearOverride);

  const [code, setCode] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [pending, setPending] = useState<null | 'send' | 'reset'>(null);
  const [error, setError] = useState<ErrorCode | null>(null);

  const elapsed = useElapsedSeconds(status);
  const expiresIn = Math.max(0, (status.codeExpiresInSeconds ?? 0) - elapsed);
  const resendIn = Math.max(0, status.resendInSeconds - elapsed);
  const codeActive = expiresIn > 0;
  const busy = pending !== null;

  const handleSend = async () => {
    if (busy || resendIn > 0) return;
    setError(null);
    setPending('send');
    try {
      const res = await window.nocturne.emailRecovery.requestCode();
      if (!res.ok) {
        setError(res.error.code);
        return;
      }
      setCode('');
      onStatusChange(res.value);
    } finally {
      setPending(null);
    }
  };

  const digits = code.normalize('NFKC').replace(/\s/g, '');
  const canSubmit =
    !busy &&
    codeActive &&
    digits.length === OTP_LENGTH &&
    isNewPasswordReady(newPassword, confirmPassword);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!canSubmit) return;
    setError(null);
    setPending('reset');
    try {
      const res = await window.nocturne.emailRecovery.resetPassword({ code: digits, newPassword });
      if (res.ok) {
        setSession(res.value);
        return;
      }
      setError(res.error.code);
      // 驗證碼可能已作廢或用掉，以主行程的狀態為準
      const latest = await window.nocturne.emailRecovery.getStatus();
      if (latest.ok) {
        onStatusChange(latest.value);
        if (latest.value.codeExpiresInSeconds === null) setCode('');
      }
    } finally {
      setPending(null);
    }
  };

  const errorMessage = error && (
    <p className="field__error" role="alert">
      {getErrorMessage(error)}
    </p>
  );

  if (!codeActive) {
    return (
      <div className="stack stack--md">
        <p className="card__desc">
          驗證碼會寄到 <strong>{status.maskedEmail}</strong>，10 分鐘內有效。
        </p>
        {status.codeExpiresInSeconds !== null && error === null && (
          <p className="field__warning" role="status">
            驗證碼已過期，請重新寄送。
          </p>
        )}
        {errorMessage}
        <Button
          variant="primary"
          disabled={busy || resendIn > 0}
          onClick={() => void handleSend()}
        >
          {pending === 'send'
            ? '正在寄送…'
            : resendIn > 0
              ? `${resendIn} 秒後可重新寄送`
              : '寄送驗證碼'}
        </Button>
        <div>
          <Button variant="ghost" disabled={busy} onClick={clearOverride}>
            返回解鎖
          </Button>
        </div>
      </div>
    );
  }

  return (
    <form className="stack stack--md" onSubmit={(e) => void handleSubmit(e)}>
      <p className="card__desc" role="status">
        已寄到 <strong>{status.maskedEmail}</strong>。沒看到的話，請檢查垃圾郵件。
      </p>
      <div className="field">
        <label className="field__label" htmlFor="otp-input">
          6 位數驗證碼
        </label>
        <input
          id="otp-input"
          type="text"
          inputMode="numeric"
          className="input input--otp"
          value={code}
          onChange={(e) => setCode(e.target.value)}
          disabled={busy}
          autoFocus
          autoComplete="off"
          spellCheck={false}
          maxLength={12}
        />
        <div className="row row--between">
          <span className="field__hint">剩下 {formatCountdown(expiresIn)}</span>
          <button
            type="button"
            className="link-btn"
            disabled={busy || resendIn > 0}
            onClick={() => void handleSend()}
          >
            {pending === 'send'
              ? '正在寄送…'
              : resendIn > 0
                ? `${resendIn} 秒後可重新寄送`
                : '重新寄送'}
          </button>
        </div>
      </div>
      <NewPasswordFields
        password={newPassword}
        confirmation={confirmPassword}
        disabled={busy}
        onPasswordChange={setNewPassword}
        onConfirmationChange={setConfirmPassword}
      />
      {errorMessage}
      <div className="row row--between">
        <Button variant="ghost" disabled={busy} onClick={clearOverride}>
          返回解鎖
        </Button>
        <Button type="submit" variant="primary" disabled={!canSubmit}>
          {pending === 'reset' ? '正在重設…' : '重設密碼並解鎖'}
        </Button>
      </div>
    </form>
  );
}
