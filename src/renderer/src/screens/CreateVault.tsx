import { useEffect, useState, type FormEvent } from 'react';
import { PASSWORD_MIN_LENGTH } from '@shared/constants';
import type { SessionState } from '@shared/session';
import type { PreparedVault, VaultSelection } from '@shared/vault';
import { Button } from '../components/Button';
import { EmailRecoveryPanel } from '../components/EmailRecoveryPanel';
import { Icon } from '../components/Icon';
import { PasswordField } from '../components/PasswordField';
import { getErrorMessage } from '../lib/error-messages';
import { useSessionStore } from '../state/session-store';

interface CreateVaultProps {
  initialSelection: VaultSelection;
}

type Step = 1 | 2 | 3 | 4 | 5;

export function CreateVault({ initialSelection }: CreateVaultProps) {
  const setSession = useSessionStore((s) => s.setSession);
  const clearOverride = useSessionStore((s) => s.clearOverride);

  const [step, setStep] = useState<Step>(1);
  const [selection, setSelection] = useState<VaultSelection>(initialSelection);
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [prepared, setPrepared] = useState<PreparedVault | null>(null);
  const [copied, setCopied] = useState(false);
  const [confirmGroupValue, setConfirmGroupValue] = useState('');
  const [savedChecked, setSavedChecked] = useState(false);
  /** 日記庫已建立且主行程已解鎖；使用者完成或跳過第 5 步後才進入主畫面。 */
  const [created, setCreated] = useState<SessionState | null>(null);
  const [emailEnabled, setEmailEnabled] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // 離開畫面時清空所有敏感區域 state
  useEffect(() => {
    return () => {
      setPassword('');
      setConfirmPassword('');
      setPrepared(null);
      setConfirmGroupValue('');
    };
  }, []);

  // 第 5 步時主行程已是解鎖狀態，上鎖或關閉會等 renderer 回報；這裡沒有草稿，直接回報完成
  useEffect(() => {
    if (created === null) return;
    return window.nocturne.session.onFlushRequested((req) => {
      void window.nocturne.session.flushComplete(req.requestId);
    });
  }, [created]);

  const handleChangeDirectory = async () => {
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
      setSelection(chosen.value);
    } finally {
      setBusy(false);
    }
  };

  const passwordTooShort = Array.from(password.normalize('NFKC')).length < PASSWORD_MIN_LENGTH;
  const passwordMismatch = confirmPassword.length > 0 && password !== confirmPassword;
  const canPrepare = !busy && !passwordTooShort && password === confirmPassword;

  const handlePrepare = async (e: FormEvent) => {
    e.preventDefault();
    if (!canPrepare) return;
    setError(null);
    setBusy(true);
    try {
      const res = await window.nocturne.vault.prepare({
        selectionId: selection.selectionId,
        password,
      });
      if (!res.ok) {
        setError(getErrorMessage(res.error.code));
        return;
      }
      setPassword('');
      setConfirmPassword('');
      setPrepared(res.value);
      setCopied(false);
      setStep(3);
    } finally {
      setBusy(false);
    }
  };

  const handleCopyRecoveryKey = async () => {
    if (!prepared || busy) return;
    setError(null);
    const res = await window.nocturne.vault.copyRecoveryKey(prepared.setupId);
    if (!res.ok) {
      setError(getErrorMessage(res.error.code));
      return;
    }
    setCopied(true);
  };

  const handleCommit = async (e: FormEvent) => {
    e.preventDefault();
    if (!prepared || !savedChecked || confirmGroupValue.trim().length === 0 || busy) return;
    setError(null);
    setBusy(true);
    try {
      const res = await window.nocturne.vault.commit({
        setupId: prepared.setupId,
        confirmGroupValue,
      });
      if (!res.ok) {
        setError(getErrorMessage(res.error.code));
        return;
      }
      setPrepared(null);
      setConfirmGroupValue('');
      setCreated(res.value);
      setStep(5);
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="center-screen">
      <section className="card card--wizard">
        <div className="wizard-header">
          <span className="wizard-step">步驟 {step} / 5{step === 5 && '（選填）'}</span>
          <h1 className="card__title">
            {step === 5 ? '日記庫已建立' : '建立新的日記庫'}
          </h1>
        </div>

        {step === 1 && (
          <div className="stack stack--md">
            <div className="path-box">
              <div className="path-box__label">日記庫位置</div>
              <div className="path-box__value">{selection.vaultPath}</div>
              {selection.kind === 'subfolder' && (
                <p className="field__hint">將建立在其中的 Nocturne 資料夾</p>
              )}
            </div>

            {error && (
              <p className="field__error" role="alert">
                {error}
              </p>
            )}

            <div className="row row--between">
              <Button variant="ghost" disabled={busy} onClick={clearOverride}>
                取消
              </Button>
              <div className="row row--sm">
                <Button variant="secondary" disabled={busy} onClick={() => void handleChangeDirectory()}>
                  選擇其他位置
                </Button>
                <Button variant="primary" disabled={busy} onClick={() => setStep(2)}>
                  下一步
                </Button>
              </div>
            </div>
          </div>
        )}

        {step === 2 && (
          <form className="stack stack--md" onSubmit={(e) => void handlePrepare(e)}>
            <PasswordField
              label="主密碼"
              value={password}
              onChange={setPassword}
              disabled={busy}
              autoFocus
              hint="至少 8 個字，建議用一句只有你知道的話。"
            />
            <PasswordField
              label="再次輸入主密碼"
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
              <Button variant="ghost" disabled={busy} onClick={() => setStep(1)}>
                上一步
              </Button>
              <Button type="submit" variant="primary" disabled={!canPrepare}>
                {busy ? '正在準備…' : '下一步'}
              </Button>
            </div>
          </form>
        )}

        {step === 3 && prepared && (
          <div className="stack stack--md">
            <p className="card__desc">
              忘記主密碼、換電腦或重灌 Windows 時，都要靠它救回日記。它只會顯示這一次，請抄下來，放在電腦以外的地方。
            </p>

            <div className="recovery-box" data-testid="recovery-key-display">
              {prepared.recoveryKey}
            </div>

            <div className="stack stack--xs">
              <div>
                <Button variant="secondary" disabled={busy} onClick={() => void handleCopyRecoveryKey()}>
                  <Icon name={copied ? 'check' : 'copy'} size={15} />
                  <span>{copied ? '已複製' : '複製'}</span>
                </Button>
              </div>
              <p className="field__hint">
                60 秒後自動清除；若開啟了 Windows 剪貼簿歷程記錄，請自行刪除
              </p>
            </div>

            {error && (
              <p className="field__error" role="alert">
                {error}
              </p>
            )}

            <div className="row row--between">
              <Button variant="ghost" disabled={busy} onClick={clearOverride}>
                取消
              </Button>
              <Button variant="primary" disabled={busy} onClick={() => { setError(null); setStep(4); }}>
                我已抄寫，下一步
              </Button>
            </div>
          </div>
        )}

        {step === 4 && prepared && (
          <form className="stack stack--md" onSubmit={(e) => void handleCommit(e)}>
            <p className="card__desc">
              請輸入恢復金鑰的第 {prepared.confirmGroup} 組（4 個字元）以確認保存無誤。
            </p>

            <div className="field">
              <label className="field__label" htmlFor="confirm-group-input">
                第 {prepared.confirmGroup} 組
              </label>
              <input
                id="confirm-group-input"
                type="text"
                className="input input--mono"
                value={confirmGroupValue}
                onChange={(e) => setConfirmGroupValue(e.target.value)}
                disabled={busy}
                autoFocus
                autoComplete="off"
                spellCheck={false}
                placeholder="例如 7K2M"
              />
            </div>

            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={savedChecked}
                onChange={(e) => setSavedChecked(e.target.checked)}
                disabled={busy}
              />
              <span>我已妥善保存恢復金鑰</span>
            </label>

            {error && (
              <p className="field__error" role="alert">
                {error}
              </p>
            )}

            <div className="row row--between">
              <Button
                variant="ghost"
                disabled={busy}
                onClick={() => {
                  setError(null);
                  setStep(3);
                }}
              >
                返回上一步
              </Button>
              <Button
                type="submit"
                variant="primary"
                disabled={busy || !savedChecked || confirmGroupValue.trim().length === 0}
              >
                {busy ? '正在建立…' : '建立日記庫'}
              </Button>
            </div>
          </form>
        )}

        {step === 5 && created && (
          <div className="stack stack--md">
            <p className="card__desc">
              忘記主密碼時，也可以寄驗證碼到你的 Gmail 來重設；日記與金鑰都不會寄出。先跳過也沒關係，之後能在「設定」啟用。
            </p>
            <EmailRecoveryPanel hideIntro onEnabled={() => setEmailEnabled(true)} />
            <div className="row row--end">
              <Button
                variant={emailEnabled ? 'primary' : 'secondary'}
                onClick={() => setSession(created)}
              >
                {emailEnabled ? '開始寫日記' : '先跳過'}
              </Button>
            </div>
          </div>
        )}
      </section>
    </main>
  );
}
