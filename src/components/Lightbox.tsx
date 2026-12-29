'use client';

import { useEffect } from 'react';

export interface LightboxItem {
  src: string;
  name: string;
}

/**
 * In-app image viewer. The signed download URL opens in a new tab by
 * default, which shrinks and zooms the image and reads as "blurry" in
 * screenshots. A lightbox shows the file at its natural size with no
 * downscale, so what the user sees is what was uploaded. Esc or a
 * backdrop click closes it.
 *
 * Pass `items` + `index` to get prev/next arrows and keyboard navigation
 * through a batch (the approval screens' photo previews); the single-file
 * callers keep working without them. `onNavigate` receives the next index
 * so the parent can move its own state.
 */
export function Lightbox({
  src,
  name,
  onClose,
  items,
  index = 0,
  onNavigate,
}: {
  src: string;
  name: string;
  onClose: () => void;
  items?: LightboxItem[];
  index?: number;
  onNavigate?: (nextIndex: number) => void;
}) {
  const many = items !== undefined && items.length > 1;

  const step = (delta: number) => {
    if (!many || !onNavigate) return;
    onNavigate((index + delta + items!.length) % items!.length);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      if (many && e.key === 'ArrowRight') step(1);
      if (many && e.key === 'ArrowLeft') step(-1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onClose, many, index, items]);

  return (
    <div
      className="fixed inset-0 z-[60] grid place-items-center p-6"
      style={{ background: 'rgba(15, 23, 41, 0.85)' }}
      role="dialog"
      aria-modal="true"
      onClick={onClose}
    >
      <div onClick={(e) => e.stopPropagation()}>
        <div
          className="mb-2 flex items-center justify-between gap-4"
          style={{ color: 'var(--faint)' }}
        >
          <span className="text-[12.5px]">
            {name}
            {many ? (
              <span style={{ color: 'var(--muted)' }}>
                {' '}· {index + 1} of {items?.length ?? 0}
              </span>
            ) : null}
          </span>
          <button
            type="button"
            onClick={onClose}
            className="text-[20px] leading-none"
            style={{ color: 'var(--muted)' }}
            aria-label="Close"
          >
            ×
          </button>
        </div>
        <div className="relative">
          <img
            src={src}
            alt={name}
            className="max-h-[85vh] max-w-[90vw]"
            style={{ objectFit: 'contain', borderRadius: 4 }}
          />
          {many ? (
            <>
              <button
                type="button"
                onClick={(e) => { e.stopPropagation(); step(-1); }}
                aria-label="Previous image"
                className="absolute left-1 top-1/2 -translate-y-1/2 rounded-full px-2 py-3 text-[22px]"
                style={{ background: 'rgba(15,23,41,0.7)', color: '#fff', border: 'none', cursor: 'pointer' }}
              >
                ‹
              </button>
              <button
                type="button"
                onClick={(e) => { e.stopPropagation(); step(1); }}
                aria-label="Next image"
                className="absolute right-1 top-1/2 -translate-y-1/2 rounded-full px-2 py-3 text-[22px]"
                style={{ background: 'rgba(15,23,41,0.7)', color: '#fff', border: 'none', cursor: 'pointer' }}
              >
                ›
              </button>
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
}
