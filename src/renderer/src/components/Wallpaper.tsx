import { useEffect, useRef } from 'react';
import type { AppearanceMedia } from '@shared/session';
import { getMediaUrl } from '../lib/appearance';

/** 視差的最大位移，佔畫面的百分比；背景四周各多留 2% 才不會露出邊緣。 */
const PARALLAX_PERCENT = 1.25;
const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)';

interface WallpaperProps {
  media: AppearanceMedia;
  parallax: boolean;
  onError(): void;
}

export function Wallpaper({ media, parallax, onError }: WallpaperProps) {
  const layerRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);

  // 視窗最小化或隱藏時 document.hidden 為 true，暫停解碼以節省 GPU 與 CPU
  useEffect(() => {
    if (media.kind !== 'video') return;
    const sync = () => {
      const video = videoRef.current;
      if (video === null) return;
      if (document.hidden) video.pause();
      // 播放可能被緊接著的暫停打斷，不需處理；無法解碼由 onError 回報
      else video.play().catch(() => undefined);
    };
    sync();
    document.addEventListener('visibilitychange', sync);
    return () => document.removeEventListener('visibilitychange', sync);
  }, [media]);

  useEffect(() => {
    if (!parallax) return;
    const reducedMotion = window.matchMedia(REDUCED_MOTION_QUERY);
    let frame = 0;
    const moveTo = (x: number, y: number) => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        layerRef.current?.style.setProperty('transform', `translate3d(${x}%, ${y}%, 0)`);
      });
    };
    const handleMove = (e: MouseEvent) => {
      if (reducedMotion.matches) return;
      moveTo(
        (0.5 - e.clientX / window.innerWidth) * 2 * PARALLAX_PERCENT,
        (0.5 - e.clientY / window.innerHeight) * 2 * PARALLAX_PERCENT,
      );
    };
    const handlePreference = () => {
      if (reducedMotion.matches) moveTo(0, 0);
    };
    window.addEventListener('mousemove', handleMove, { passive: true });
    reducedMotion.addEventListener('change', handlePreference);
    return () => {
      window.removeEventListener('mousemove', handleMove);
      reducedMotion.removeEventListener('change', handlePreference);
      cancelAnimationFrame(frame);
      layerRef.current?.style.removeProperty('transform');
    };
  }, [parallax]);

  const src = getMediaUrl(media);
  return (
    <div className="wallpaper" aria-hidden="true" data-testid="wallpaper">
      <div ref={layerRef} className="wallpaper__layer">
        {media.kind === 'video' ? (
          <video
            key={src}
            ref={videoRef}
            className="wallpaper__media"
            src={src}
            muted
            loop
            playsInline
            autoPlay
            disablePictureInPicture
            onError={onError}
          />
        ) : (
          <img key={src} className="wallpaper__media" src={src} alt="" draggable={false} onError={onError} />
        )}
      </div>
      <div className="wallpaper__dim" />
    </div>
  );
}
