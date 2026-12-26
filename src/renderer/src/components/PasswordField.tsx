import { forwardRef, useId, useState, type KeyboardEvent } from 'react';
import { Icon } from './Icon';

export interface PasswordFieldProps {
  label: string;
  value: string;
  onChange(value: string): void;
  disabled?: boolean;
  autoFocus?: boolean;
  placeholder?: string;
  hint?: string;
  error?: string | null;
  id?: string;
}

export const PasswordField = forwardRef<HTMLInputElement, PasswordFieldProps>(
  function PasswordField(
    { label, value, onChange, disabled, autoFocus, placeholder, hint, error, id },
    ref,
  ) {
    const generatedId = useId();
    const inputId = id ?? generatedId;
    const [visible, setVisible] = useState(false);
    const [capsLockOn, setCapsLockOn] = useState(false);

    const handleKeyState = (event: KeyboardEvent<HTMLInputElement>) => {
      if (typeof event.getModifierState === 'function') {
        setCapsLockOn(event.getModifierState('CapsLock'));
      }
    };

    return (
      <div className="field">
        <label className="field__label" htmlFor={inputId}>
          {label}
        </label>
        <div className="password-input">
          <input
            ref={ref}
            id={inputId}
            type={visible ? 'text' : 'password'}
            className="input password-input__control"
            value={value}
            onChange={(e) => onChange(e.target.value)}
            onKeyDown={handleKeyState}
            onKeyUp={handleKeyState}
            disabled={disabled}
            autoFocus={autoFocus}
            autoComplete="off"
            spellCheck={false}
            placeholder={placeholder}
            aria-invalid={error ? 'true' : undefined}
          />
          <button
            type="button"
            className="password-input__toggle"
            onClick={() => setVisible((prev) => !prev)}
            disabled={disabled}
            aria-label={visible ? '隱藏密碼' : '顯示密碼'}
            title={visible ? '隱藏密碼' : '顯示密碼'}
          >
            <Icon name={visible ? 'eyeOff' : 'eye'} size={16} />
          </button>
        </div>
        {capsLockOn && <p className="field__warning">已開啟大寫鎖定（Caps Lock）</p>}
        {hint && !error && <p className="field__hint">{hint}</p>}
        {error && (
          <p className="field__error" role="alert">
            {error}
          </p>
        )}
      </div>
    );
  },
);
