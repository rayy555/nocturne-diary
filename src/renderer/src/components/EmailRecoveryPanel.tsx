import { useCallback, useEffect, useId, useState, type FormEvent } from 'react';
import type { EmailRecoveryStatus } from '@shared/email-recovery';
import type { Result } from '@shared/result';
import { getErrorMessage } from '../lib/error-messages';
import { Button } from './Button';
import { PasswordField } from './PasswordField';

const TWO_STEP_URL = 'https://myaccount.google.com/signinoptions/twosv';
const APP_PASSWORD_URL = 'https://myaccount.google.com/apppasswords';
/** 不含空白的 16 碼；實際檢查由主行程負責，這裡只決定按鈕是否可按。 */
const APP_PASSWORD_REGEX = /^[A-Za-z0-9]{16}$/;

type Mode = 'view' | 'edit' | 'disable';
type Pending = null | 'test' | 'save' | 'disable';

interface EmailRecoveryPanelProps {
  onEnabled?(): void;
  /** 外層已說明用途時省略第一段；安全取捨的說明一律保留。 */
  hideIntro?: boolean;
}

function AppPasswordGuide() {
  const open = (url: string) => void window.nocturne.system.openExternal(url);
  return (
    <details className="guide">
      <summary>如何取得 16 碼應用程式密碼？</summary>
      <ol>
        <li>
          先開啟 Google 帳戶的「兩步驟驗證」。
          <button type="button" className="link-btn link-btn--inline" onClick={() => open(TWO_STEP_URL)}>
            開啟設定頁
          </button>
        </li>
        <li>
          前往「應用程式密碼」頁面。
          <button
            type="button"
            className="link-btn link-btn--inline"
            onClick={() => open(APP_PASSWORD_URL)}
          >
            開啟應用程式密碼頁
          </button>
        </li>
        <li>名稱填 Nocturne，按「建立」。</li>
        <li>把畫面上的 16 碼貼到下方，中間的空格不影響。</li>
      </ol>
      <p className="field__hint">
        這不是你的 Google 登入密碼，隨時可以在 Google 帳戶單獨撤銷。公司或學校帳號若找不到這個頁面，代表管理員未開放。
      </p>
    </details>
  );
}

/** 設定頁與建立流程共用。憑證只留在這個元件的 state，卸載即消失，不進入 Zustand。 */
export function EmailRecoveryPanel({ onEnabled, hideIntro = false }: EmailRecoveryPanelProps) {
  const emailId = useId();
  const [status, setStatus] = useState<EmailRecoveryStatus | null>(null);
  const [mode, setMode] = useState<Mode>('view');
  const [email, setEmail] = useState('');
  const [appPassword, setAppPassword] = useState('');
  const [masterPassword, setMasterPassword] = useState('');
  const [pending, setPending] = useState<Pending>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const loadStatus = useCallback(async () => {
    setError(null);
    const res = await window.nocturne.emailRecovery.getStatus();
    if (res.ok) setStatus(res.value);
    else setError(getErrorMessage(res.error.code));
  }, []);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  const switchMode = (next: Mode) => {
    setMode(next);
    setEmail('');
    setAppPassword('');
    setMasterPassword('');
    setError(null);
    setNotice(null);
  };

  /** 執行一次主行程操作；失敗時顯示文案並回傳 null。 */
  const run = async <T,>(kind: Pending, action: () => Promise<Result<T>>): Promise<T | null> => {
    setError(null);
    setNotice(null);
    setPending(kind);
    try {
      const res = await action();
      if (!res.ok) {
        setError(getErrorMessage(res.error.code));
        return null;
      }
      return res.value ?? (undefined as T);
    } finally {
      setPending(null);
    }
  };

  if (status === null) {
    return error === null ? (
      <p className="field__hint">正在檢查…</p>
    ) : (
      <div className="stack stack--sm">
        <p className="field__error" role="alert">
          {error}
        </p>
        <div>
          <Button onClick={() => void loadStatus()}>重試</Button>
        </div>
      </div>
    );
  }

  const busy = pending !== null;
  const credentials = { email, appPassword };
  const credentialsReady =
    email.includes('@') && APP_PASSWORD_REGEX.test(appPassword.normalize('NFKC').replace(/\s/g, ''));

  const handleTest = async (input: Parameters<typeof window.nocturne.emailRecovery.sendTest>[0]) => {
    const res = await run('test', () => window.nocturne.emailRecovery.sendTest(input));
    if (res !== null) setNotice('已寄出測試信，請到 Gmail 收件匣確認。');
  };

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    if (busy || !credentialsReady || masterPassword.length === 0) return;
    const next = await run('save', () =>
      window.nocturne.emailRecovery.enable({ ...credentials, currentPassword: masterPassword }),
    );
    if (next === null) return;
    switchMode('view');
    setStatus(next);
    setNotice('已啟用。忘記主密碼時，可在解鎖畫面寄送驗證碼。');
    onEnabled?.();
  };

  const handleDisable = async (e: FormEvent) => {
    e.preventDefault();
    if (busy || masterPassword.length === 0) return;
    const next = await run('disable', () =>
      window.nocturne.emailRecovery.disable(masterPassword),
    );
    if (next === null) return;
    switchMode('view');
    setStatus(next);
    setNotice('已停用，這台電腦上的 Gmail 設定已刪除。');
  };

  const feedback = (
    <>
      {error && (
        <p className="field__error" role="alert">
          {error}
        </p>
      )}
      {notice && (
        <p className="field__success" role="status">
          {notice}
        </p>
      )}
    </>
  );

  const masterPasswordField = (
    <PasswordField
      label="輸入主密碼以確認"
      value={masterPassword}
      onChange={setMasterPassword}
      disabled={busy}
    />
  );

  if (mode === 'disable') {
    return (
      <form className="stack stack--sm" onSubmit={(e) => void handleDisable(e)}>
        <p className="card__desc">停用後，忘記主密碼時只能使用離線恢復金鑰。</p>
        {masterPasswordField}
        {feedback}
        <div className="row row--sm">
          <Button type="submit" variant="danger" disabled={busy || masterPassword.length === 0}>
            {pending === 'disable' ? '正在停用…' : '停用'}
          </Button>
          <Button variant="ghost" disabled={busy} onClick={() => switchMode('view')}>
            取消
          </Button>
        </div>
      </form>
    );
  }

  if (mode === 'view' && status.state !== 'disabled') {
    return (
      <div className="stack stack--sm">
        {status.state === 'enabled' ? (
          <p className="card__desc">
            已啟用，驗證碼會寄到 <strong>{status.maskedEmail}</strong>。
          </p>
        ) : (
          <p className="card__notice card__notice--start" role="status">
            這台電腦解不開先前儲存的 Gmail 設定，可能是換了電腦、重灌 Windows 或更換使用者帳號。請重新設定；在那之前，忘記主密碼時請使用離線恢復金鑰。
          </p>
        )}
        {feedback}
        <div className="row row--sm row--wrap">
          {status.state === 'enabled' && (
            <Button disabled={busy} onClick={() => void handleTest({ useSaved: true })}>
              {pending === 'test' ? '正在寄送…' : '寄送測試信'}
            </Button>
          )}
          {status.protectionAvailable && (
            <Button disabled={busy} onClick={() => switchMode('edit')}>
              {status.state === 'enabled' ? '修改' : '重新設定'}
            </Button>
          )}
          <Button variant="ghost" disabled={busy} onClick={() => switchMode('disable')}>
            停用
          </Button>
        </div>
      </div>
    );
  }

  if (!status.protectionAvailable) {
    return (
      <p className="card__notice card__notice--start" role="status">
        這台電腦目前無法使用 Windows 的資料加密服務，因此不能啟用 Gmail 重設。忘記主密碼時，請使用離線恢復金鑰。
      </p>
    );
  }

  return (
    <form className="stack stack--sm" onSubmit={(e) => void handleSave(e)}>
      {!hideIntro && (
        <p className="card__desc">
          忘記主密碼時，由這台電腦直接寄 6 位數驗證碼到你的 Gmail。日記與金鑰都不會寄出。
        </p>
      )}
      <p className="field__hint">
        啟用後，解開日記的金鑰會以你的 Windows 帳號加密，存在這台電腦。能登入你 Windows 帳號的人，就有機會繞過主密碼；若與人共用帳號，建議只用離線恢復金鑰。換電腦時仍需要離線恢復金鑰。
      </p>
      <AppPasswordGuide />
      <div className="field">
        <label className="field__label" htmlFor={emailId}>
          Gmail 帳號
        </label>
        <input
          id={emailId}
          type="email"
          className="input"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          disabled={busy}
          autoComplete="off"
          spellCheck={false}
          placeholder="name@gmail.com"
        />
      </div>
      <PasswordField
        label="應用程式密碼（16 碼）"
        value={appPassword}
        onChange={setAppPassword}
        disabled={busy}
        placeholder="xxxx xxxx xxxx xxxx"
      />
      {masterPasswordField}
      {feedback}
      <div className="row row--sm row--wrap">
        <Button
          type="submit"
          variant="primary"
          disabled={busy || !credentialsReady || masterPassword.length === 0}
        >
          {pending === 'save' ? '正在確認…' : status.state === 'enabled' ? '儲存' : '啟用'}
        </Button>
        <Button disabled={busy || !credentialsReady} onClick={() => void handleTest(credentials)}>
          {pending === 'test' ? '正在寄送…' : '寄送測試信'}
        </Button>
        {mode === 'edit' && (
          <Button variant="ghost" disabled={busy} onClick={() => switchMode('view')}>
            取消
          </Button>
        )}
      </div>
    </form>
  );
}
