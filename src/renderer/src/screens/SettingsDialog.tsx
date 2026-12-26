import { useEffect, useState, type FormEvent } from 'react';
import { AUTO_LOCK_MINUTES_OPTIONS, PASSWORD_MIN_LENGTH } from '@shared/constants';
import { Button } from '../components/Button';
import { Dialog } from '../components/Dialog';
import { PasswordField } from '../components/PasswordField';
import { getErrorMessage } from '../lib/error-messages';
import { useSessionStore } from '../state/session-store';

interface SettingsDialogProps {
  open: boolean;
  vaultPath: string;
  onClose(): void;
}

const APP_VERSION = '0.1.0';

export function SettingsDialog({ open, vaultPath, onClose }: SettingsDialogProps) {
  const settings = useSessionStore((s) => s.settings);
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
    }
  }, [open]);

  const handleAutoLockChange = async (minutes: number) => {
    setError(null);
    await updateSettings({ autoLockMinutes: minutes });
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
        <div className="field">
          <label className="field__label" htmlFor="auto-lock-select">
            閒置上鎖時間
          </label>
          <select
            id="auto-lock-select"
            className="input"
            value={settings?.autoLockMinutes ?? 30}
            onChange={(e) => void handleAutoLockChange(Number(e.target.value))}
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

        <div className="settings-section stack stack--xs">
          <div className="settings-meta-row">
            <span className="settings-meta-row__label">日記庫路徑</span>
            <span className="settings-meta-row__value" title={vaultPath}>
              {vaultPath}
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
