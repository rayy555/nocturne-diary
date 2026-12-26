import type { Ref } from 'react';
import { PASSWORD_MIN_LENGTH } from '@shared/constants';
import { PasswordField } from './PasswordField';

export function isNewPasswordReady(password: string, confirmation: string): boolean {
  return (
    Array.from(password.normalize('NFKC')).length >= PASSWORD_MIN_LENGTH &&
    password === confirmation
  );
}

interface NewPasswordFieldsProps {
  password: string;
  confirmation: string;
  disabled: boolean;
  passwordRef?: Ref<HTMLInputElement>;
  onPasswordChange(value: string): void;
  onConfirmationChange(value: string): void;
}

export function NewPasswordFields({
  password,
  confirmation,
  disabled,
  passwordRef,
  onPasswordChange,
  onConfirmationChange,
}: NewPasswordFieldsProps) {
  const mismatch = confirmation.length > 0 && password !== confirmation;
  return (
    <>
      <PasswordField
        ref={passwordRef}
        label="新主密碼"
        value={password}
        onChange={onPasswordChange}
        disabled={disabled}
        hint="至少 8 個字，建議用一句只有你知道的話。"
      />
      <PasswordField
        label="再次輸入新主密碼"
        value={confirmation}
        onChange={onConfirmationChange}
        disabled={disabled}
        error={mismatch ? '兩次輸入的密碼不一致' : null}
      />
    </>
  );
}
