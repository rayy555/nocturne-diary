import { useEffect, useState, type FormEvent } from 'react';
import { APP_VERSION, AUTO_LOCK_MINUTES_OPTIONS, PASSWORD_MIN_LENGTH } from '@shared/constants';
import { DEFAULT_APP_SETTINGS, type AppSettings } from '@shared/session';
import { Button } from '../components/Button';
import { Dialog } from '../components/Dialog';
import { EmailRecoveryPanel } from '../components/EmailRecoveryPanel';
import { Icon } from '../components/Icon';
import { PasswordField } from '../components/PasswordField';
import { SegmentedControl } from '../components/SegmentedControl';
import { getErrorMessage } from '../lib/error-messages';
import { useSessionStore } from '../state/session-store';

interface SettingsDialogProps {
  open: boolean;
  vaultPath: string;
  onClose(): void;
}

const THEME_OPTIONS = [
  { value: 'dark', label: '深色' },
  { value: 'light', label: '淺色' },
] as const;
const FONT_OPTIONS = [
  { value: 'sans', label: '無襯線' },
  { value: 'serif', label: '襯線書寫體' },
] as const;
const SIZE_OPTIONS = [
  { value: 'small', label: '小' },
  { value: 'medium', label: '中' },
  { value: 'large', label: '大' },
] as const;

export function SettingsDialog({ open, vaultPath, onClose }: SettingsDialogProps) {
  const settings = useSessionStore((s) => s.settings) ?? DEFAULT_APP_SETTINGS;
  const updateSettings = useSessionStore((s) => s.updateSettings);

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  useEffect(() => {
    if (!open) {
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setError(null);
      setSuccess(null);
      setSettingsError(false);
      setPathCopied(false);
    }
  }, [open]);

  const [settingsError, setSettingsError] = useState(false);
  const [pathCopied, setPathCopied] = useState(false);
  const saveSettings = async (patch: Partial<AppSettings>) => {
    setSettingsError((await updateSettings(patch)) === null);
  };

  const handleCopyPath = async () => {
    const res = await window.nocturne.system.copyVaultPath();
    setPathCopied(res.ok);
  };

  const passwordTooShort = Array.from(newPassword.normalize('NFKC')).length < PASSWORD_MIN_LENGTH;
  const passwordMismatch = confirmPassword.length > 0 && newPassword !== confirmPassword;
  const canChangePassword =
    !busy &&
    currentPassword.length > 0 &&
    !passwordTooShort &&
    newPassword === confirmPassword;

  const handleChangePassword = async (e: FormEvent) => {
    e.preventDefault();
    if (!canChangePassword) return;
    setError(null);
    setSuccess(null);
    setBusy(true);
    try {
      const res = await window.nocturne.session.changePassword({
        currentPassword,
        newPassword,
      });
      if (!res.ok) {
        setError(getErrorMessage(res.error.code));
        return;
      }
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setSuccess('已更新主密碼');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} title="設定" onClose={onClose}>
      <div className="stack stack--lg">
        <section className="stack stack--md" aria-labelledby="settings-appearance">
          <h3 id="settings-appearance" className="settings-section__title">
            外觀
          </h3>
          <SegmentedControl
            label="主題"
            value={settings.theme}
            options={THEME_OPTIONS}
            onChange={(theme) => void saveSettings({ theme })}
          />
          <SegmentedControl
            label="寫作字體"
            value={settings.fontFamily}
            options={FONT_OPTIONS}
            onChange={(fontFamily) => void saveSettings({ fontFamily })}
          />
          <SegmentedControl
            label="字體大小"
            value={settings.fontSize}
            options={SIZE_OPTIONS}
            onChange={(fontSize) => void saveSettings({ fontSize })}
          />
          <p className="font-preview" aria-hidden="true">
            夜深了，窗外的雨聲慢慢變小。
          </p>
          {settingsError && (
            <p className="field__error" role="alert">
              {getErrorMessage('IO_ERROR')}
            </p>
          )}
        </section>

        <div className="field settings-section">
          <label className="settings-section__title" htmlFor="auto-lock-select">
            閒置上鎖時間
          </label>
          <select
            id="auto-lock-select"
            className="input"
            value={settings.autoLockMinutes}
            onChange={(e) => void saveSettings({ autoLockMinutes: Number(e.target.value) })}
          >
            {AUTO_LOCK_MINUTES_OPTIONS.map((minutes) => (
              <option key={minutes} value={minutes}>
                {minutes} 分鐘
              </option>
            ))}
          </select>
        </div>

        <form className="stack stack--sm settings-section" onSubmit={(e) => void handleChangePassword(e)}>
          <h3 className="settings-section__title">變更主密碼</h3>
          <PasswordField
            label="目前主密碼"
            value={currentPassword}
            onChange={setCurrentPassword}
            disabled={busy}
          />
          <PasswordField
            label="新主密碼"
            value={newPassword}
            onChange={setNewPassword}
            disabled={busy}
            hint="至少 8 個字"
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
          {success && (
            <p className="field__success" role="status">
              {success}
            </p>
          )}

          <div>
            <Button type="submit" variant="primary" disabled={!canChangePassword}>
              {busy ? '正在變更…' : '更新主密碼'}
            </Button>
          </div>
        </form>

        <section className="settings-section stack stack--sm" aria-labelledby="settings-gmail">
          <h3 id="settings-gmail" className="settings-section__title">
            Gmail 驗證碼重設密碼
          </h3>
          {/* 關閉對話框即卸載，輸入到一半的應用程式密碼不會留著 */}
          {open && <EmailRecoveryPanel />}
        </section>

        <div className="settings-section stack stack--xs">
          <div className="settings-meta-row">
            <span className="settings-meta-row__label">日記庫路徑</span>
            <span className="settings-meta-row__path">
              <span className="settings-meta-row__value" title={vaultPath}>
                {vaultPath}
              </span>
              <button
                type="button"
                className="icon-btn"
                aria-label={pathCopied ? '已複製日記庫路徑' : '複製日記庫路徑'}
                title={pathCopied ? '已複製' : '複製路徑'}
                onClick={() => void handleCopyPath()}
              >
                <Icon name={pathCopied ? 'check' : 'copy'} size={14} />
              </button>
            </span>
          </div>
          <div className="settings-meta-row">
            <span className="settings-meta-row__label">版本</span>
            <span className="settings-meta-row__value">{APP_VERSION}</span>
          </div>
        </div>
      </div>
    </Dialog>
  );
}
