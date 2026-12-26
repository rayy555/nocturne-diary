import type { ReactNode } from 'react';

type IllustrationName = 'moon' | 'stars' | 'page' | 'search';

interface EmptyStateProps {
  illustration: IllustrationName;
  title: string;
  children: ReactNode;
}

/** 線條小插畫：主線用文字色，月光與星芒用暖金，兩種主題都由 token 決定。 */
function Illustration({ name }: { name: IllustrationName }) {
  return (
    <svg
      className="illustration"
      width={112}
      height={84}
      viewBox="0 0 112 84"
      fill="none"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {name === 'moon' && (
        <>
          <path className="illustration__glow" d="M68 47a23 23 0 1 1-26-30 18.5 18.5 0 0 0 26 30z" />
          <path d="M18 68c10-5 18-5 28 0s18 5 28 0 14-4 20-2" />
          <path d="M34 76c8-3 14-3 22 0s13 3 20 0" />
          <path className="illustration__glow" d="M84 14v8M80 18h8M92 34v5M89.5 36.5h5" />
        </>
      )}
      {name === 'stars' && (
        <>
          <path
            className="illustration__glow"
            d="M56 14c2 13 7 18 20 20-13 2-18 7-20 20-2-13-7-18-20-20 13-2 18-7 20-20z"
          />
          <path className="illustration__glow" d="M88 12v8M84 16h8M22 48v6M19 51h6" />
          <path d="M30 70h52M42 76h28" />
        </>
      )}
      {name === 'page' && (
        <>
          <path d="M36 12h30l14 14v42a4 4 0 0 1-4 4H36a4 4 0 0 1-4-4V16a4 4 0 0 1 4-4z" />
          <path d="M66 12v14h14" />
          <path d="M42 38h20M42 48h28M42 58h14" />
          <path className="illustration__glow" d="M92 40v8M88 44h8M20 24v6M17 27h6" />
        </>
      )}
      {name === 'search' && (
        <>
          <circle cx="52" cy="36" r="21" />
          <path d="M67.5 51.5L84 68" />
          <path className="illustration__glow" d="M60 43a12 12 0 1 1-13.5-15.5 9.5 9.5 0 0 0 13.5 15.5z" />
          <path className="illustration__glow" d="M90 22v8M86 26h8" />
        </>
      )}
    </svg>
  );
}

export function EmptyState({ illustration, title, children }: EmptyStateProps) {
  return (
    <div className="empty-state">
      <Illustration name={illustration} />
      <p className="empty-state__title">{title}</p>
      <p className="field__hint">{children}</p>
    </div>
  );
}
