import { useState, type ReactNode } from 'react';
import type { ErrorCode } from '@shared/result';
import {
  PORTRAIT_OPACITY,
  PORTRAIT_SCALE,
  WALLPAPER_BLUR,
  WALLPAPER_DIM,
  type AppSettings,
  type EditableSettings,
  type MediaSlot,
} from '@shared/session';
import { getMediaUrl } from '../lib/appearance';
import { getErrorMessage } from '../lib/error-messages';
import { useSessionStore } from '../state/session-store';
import { Button } from './Button';
import { Slider } from './Slider';
import { Switch } from './Switch';

const SLOT_TEXT: Record<MediaSlot, { title: string; hint: string; choose: string }> = {
  wallpaper: {
    title: '自訂背景',
    hint: '選一張圖片（JPG、PNG、WebP）或循環播放的影片（MP4、WebM，靜音）。檔案會複製一份留在這台電腦，不加密，也不放進日記庫；上鎖時不顯示。',
    choose: '選擇圖片或影片…',
  },
  portrait: {
    title: '角落立繪',
    hint: '把去背的角色圖（PNG、WebP）放在寫作區右下角，不影響打字與捲動；蓋到右側文字時，可調低不透明度。視窗較窄或上鎖時不顯示。',
    choose: '選擇立繪…',
  },
};

interface MediaSettingsProps {
  settings: AppSettings;
  onAdjust(patch: Partial<EditableSettings>): void;
}

/** 設定 → 外觀中的自訂背景與角落立繪。 */
export function MediaSettings({ settings, onAdjust }: MediaSettingsProps) {
  return (
    <>
      <MediaPicker slot="wallpaper" settings={settings}>
        <Slider
          label="背景暗度"
          value={settings.wallpaperDim}
          range={WALLPAPER_DIM}
          unit="%"
          onChange={(wallpaperDim) => onAdjust({ wallpaperDim })}
        />
        <Slider
          label="背景模糊度"
          value={settings.wallpaperBlur}
          range={WALLPAPER_BLUR}
          unit="px"
          onChange={(wallpaperBlur) => onAdjust({ wallpaperBlur })}
        />
        <Switch
          label="滑鼠微視差"
          hint="背景隨滑鼠輕微移動。系統設為減少動畫時自動停用。"
          checked={settings.wallpaperParallax}
          onChange={(wallpaperParallax) => onAdjust({ wallpaperParallax })}
        />
      </MediaPicker>
      <MediaPicker slot="portrait" settings={settings}>
        <Slider
          label="立繪大小"
          value={settings.portraitScale}
          range={PORTRAIT_SCALE}
          unit="%"
          onChange={(portraitScale) => onAdjust({ portraitScale })}
        />
        <Slider
          label="立繪不透明度"
          value={settings.portraitOpacity}
          range={PORTRAIT_OPACITY}
          unit="%"
          onChange={(portraitOpacity) => onAdjust({ portraitOpacity })}
        />
      </MediaPicker>
    </>
  );
}

interface MediaPickerProps {
  slot: MediaSlot;
  settings: AppSettings;
  /** 已選檔案後才出現的調整項目。 */
  children: ReactNode;
}

function MediaPicker({ slot, settings, children }: MediaPickerProps) {
  const changeMedia = useSessionStore((s) => s.changeMedia);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ErrorCode | null>(null);
  const media = settings[slot];
  const text = SLOT_TEXT[slot];

  const run = async (change: Parameters<typeof changeMedia>[0]) => {
    setBusy(true);
    setError(null);
    const res = await changeMedia(change);
    setBusy(false);
    if (!res.ok) setError(res.error.code);
  };

  return (
    <div className="media-picker" role="group" aria-label={text.title}>
      <div className="media-picker__header">
        <div className="media-picker__text">
          <h4 className="media-picker__title">{text.title}</h4>
          <p className="field__hint">{text.hint}</p>
        </div>
        {media !== null &&
          (media.kind === 'video' ? (
            <video className="media-picker__preview" src={getMediaUrl(media)} preload="metadata" muted />
          ) : (
            <img className="media-picker__preview" src={getMediaUrl(media)} alt="" />
          ))}
      </div>
      <div className="row row--sm">
        <Button
          variant="secondary"
          disabled={busy}
          onClick={() => void run(() => window.nocturne.appearance.chooseMedia(slot))}
        >
          {busy ? '處理中…' : media === null ? text.choose : '更換'}
        </Button>
        {media !== null && (
          <Button
            variant="ghost"
            disabled={busy}
            onClick={() => void run(() => window.nocturne.appearance.removeMedia(slot))}
          >
            移除
          </Button>
        )}
      </div>
      {error !== null && (
        <p className="field__error" role="alert">
          {getErrorMessage(error)}
        </p>
      )}
      {media !== null && children}
    </div>
  );
}
