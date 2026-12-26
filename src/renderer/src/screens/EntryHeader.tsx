import { useDeferredValue, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { ENTRY_MIN_DATE } from '@shared/entry-moment';
import type { EntryMoment, LocalDate } from '@shared/entry';
import { countWords } from '@shared/markdown-text';
import { Button } from '../components/Button';
import { formatEntryDateLine, formatEntryTime, getTodayLocalDate, shiftLocalDate } from '../lib/dates';

export interface SaveIndicator {
  tone: 'saving' | 'saved' | 'warn';
  label: string;
}

interface EntryHeaderProps {
  localDate: LocalDate;
  /** 還沒存檔的空白稿為 null。 */
  createdAt: string | null;
  tzOffsetMinutes: number;
  body: string;
  save: SaveIndicator | null;
  onChangeMoment(moment: EntryMoment): void;
}

/** 正文上方的日期、字數與儲存狀態。 */
export function EntryHeader({
  localDate,
  createdAt,
  tzOffsetMinutes,
  body,
  save,
  onChangeMoment,
}: EntryHeaderProps) {
  const [editing, setEditing] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  // 長文每次按鍵都重算會拖慢打字，交給 React 在空檔更新
  const deferredBody = useDeferredValue(body);
  const words = useMemo(() => countWords(deferredBody), [deferredBody]);

  const close = () => {
    setEditing(false);
    buttonRef.current?.focus();
  };

  useEffect(() => {
    if (!editing) return;
    const handleOutside = (event: Event) => {
      if (!wrapRef.current?.contains(event.target as Node | null)) setEditing(false);
    };
    document.addEventListener('pointerdown', handleOutside, true);
    return () => document.removeEventListener('pointerdown', handleOutside, true);
  }, [editing]);

  return (
    <div className="entry-header">
      <div
        ref={wrapRef}
        className="entry-date"
        onKeyDown={(e) => {
          if (e.key !== 'Escape' || !editing) return;
          // 只關閉這個視窗，不連帶離開專注模式
          e.preventDefault();
          e.stopPropagation();
          close();
        }}
      >
        <button
          ref={buttonRef}
          type="button"
          className="entry-date__button"
          aria-haspopup="dialog"
          aria-expanded={editing}
          title="修改日期與時間"
          onClick={() => setEditing((prev) => !prev)}
        >
          {formatEntryDateLine(localDate, createdAt, tzOffsetMinutes)}
        </button>
        {editing && (
          <MomentForm
            localDate={localDate}
            time={formatEntryTime(
              createdAt ?? new Date().toISOString(),
              createdAt ? tzOffsetMinutes : -new Date().getTimezoneOffset(),
            )}
            isNew={createdAt === null}
            onCancel={close}
            onSubmit={(moment) => {
              close();
              onChangeMoment(moment);
            }}
          />
        )}
      </div>
      <div className="entry-header__meta">
        <span className="word-count" title="內文字數：中文逐字、英文逐詞，不含篇名與標點">
          {words.toLocaleString('en-US')} 字
        </span>
        {save !== null && (
          <span className={`save-dot save-dot--${save.tone}`} role="status">
            {save.label}
          </span>
        )}
      </div>
    </div>
  );
}

interface MomentFormProps extends EntryMoment {
  isNew: boolean;
  onSubmit(moment: EntryMoment): void;
  onCancel(): void;
}

function MomentForm({ localDate, time, isNew, onSubmit, onCancel }: MomentFormProps) {
  const [nextDate, setNextDate] = useState(localDate);
  const [nextTime, setNextTime] = useState(time);
  const dateRef = useRef<HTMLInputElement | null>(null);
  const today = getTodayLocalDate();
  // 換過時區或時鐘的日記可能本來就在「未來」，仍允許保留原日期只改時間
  const maxDate = localDate > today ? localDate : today;

  useEffect(() => dateRef.current?.focus(), []);

  const error =
    nextDate === '' || nextTime === ''
      ? '請填入完整的日期與時間'
      : nextDate > maxDate
        ? '不能改到未來的日期'
        : nextDate < ENTRY_MIN_DATE
          ? '日期太早了，請重新確認'
          : null;

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (error !== null) return;
    if (!isNew && nextDate === localDate && nextTime === time) onCancel();
    else onSubmit({ localDate: nextDate, time: nextTime });
  };

  return (
    <form className="moment-form" role="dialog" aria-label="修改日期與時間" onSubmit={handleSubmit}>
      <div className="moment-form__fields">
        <label className="field">
          <span className="field__label">日期</span>
          <input
            ref={dateRef}
            type="date"
            className="input"
            value={nextDate}
            min={ENTRY_MIN_DATE}
            max={maxDate}
            onChange={(e) => setNextDate(e.target.value)}
          />
        </label>
        <label className="field">
          <span className="field__label">時間</span>
          <input
            type="time"
            className="input"
            value={nextTime}
            onChange={(e) => setNextTime(e.target.value.slice(0, 5))}
          />
        </label>
      </div>
      {error !== null && (
        <p className="field__error" role="alert">
          {error}
        </p>
      )}
      <div className="row row--between">
        <button
          type="button"
          className="link-btn"
          disabled={nextDate === ''}
          onClick={() => setNextDate(shiftLocalDate(nextDate, -1))}
        >
          改為前一天
        </button>
        <div className="row row--sm">
          <Button variant="ghost" onClick={onCancel}>
            取消
          </Button>
          <Button type="submit" variant="primary" disabled={error !== null}>
            套用
          </Button>
        </div>
      </div>
    </form>
  );
}
