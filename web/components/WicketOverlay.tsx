'use client';

import { useEffect } from 'react';
import {
  shouldDismissOverlayOnKey,
  WICKET_OVERLAY_DURATION_MS,
  type WicketOverlayData,
} from '@/lib/wicketOverlay';

type Props = {
  data: WicketOverlayData | null;
  onClose: () => void;
};

export function WicketOverlay({ data, onClose }: Props) {
  useEffect(() => {
    if (!data) return;

    const timer = window.setTimeout(() => {
      onClose();
    }, WICKET_OVERLAY_DURATION_MS);

    const handleKeyDown = (event: KeyboardEvent) => {
      if (shouldDismissOverlayOnKey(event.key)) {
        event.preventDefault();
        onClose();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [data, onClose]);

  if (!data) return null;

  return (
    <div
      data-testid="wicket-overlay"
      role="dialog"
      aria-modal="false"
      aria-label={`Wicket: ${data.batter} ${data.howOut} bowled by ${data.bowler}`}
      onClick={onClose}
      className="wicket-overlay fixed inset-0 z-50 flex cursor-pointer items-center justify-center p-4"
    >
      <div className="wicket-card glass-card relative w-full max-w-sm rounded-3xl px-6 py-7 text-center text-white">
        <div
          aria-hidden="true"
          className="mx-auto mb-3 flex h-36 w-48 items-center justify-center"
        >
          <svg
            viewBox="0 0 220 150"
            className="h-full w-full overflow-visible"
            fill="none"
            xmlns="http://www.w3.org/2000/svg"
          >
            {/* Pitch ground shadow */}
            <ellipse cx="110" cy="134" rx="68" ry="8" fill="rgba(0,0,0,0.45)" />

            {/* Left stump */}
            <g className="stump-left">
              <rect
                x="72"
                y="46"
                width="12"
                height="86"
                rx="6"
                fill="url(#stumpWood)"
                stroke="#fde68a"
                strokeWidth="1.2"
              />
            </g>

            {/* Middle stump (broken/snapped into lower + flying upper piece) */}
            <g className="stump-middle-base">
              <path
                d="M104 92 L110 85 L116 90 L116 126 A6 6 0 0 1 104 126 Z"
                fill="url(#stumpWood)"
                stroke="#fde68a"
                strokeWidth="1.2"
              />
            </g>
            <g className="stump-middle-top">
              <path
                d="M104 52 A6 6 0 0 1 116 52 L116 86 L110 81 L104 88 Z"
                fill="url(#stumpWood)"
                stroke="#fde68a"
                strokeWidth="1.2"
              />
            </g>

            {/* Right stump */}
            <g className="stump-right">
              <rect
                x="136"
                y="46"
                width="12"
                height="86"
                rx="6"
                fill="url(#stumpWood)"
                stroke="#fde68a"
                strokeWidth="1.2"
              />
            </g>

            {/* Flying bails */}
            <g className="bail-left">
              <rect
                x="73"
                y="38"
                width="34"
                height="8"
                rx="4"
                fill="url(#bailWood)"
                stroke="#fef3c7"
                strokeWidth="1"
              />
            </g>
            <g className="bail-right">
              <rect
                x="113"
                y="38"
                width="34"
                height="8"
                rx="4"
                fill="url(#bailWood)"
                stroke="#fef3c7"
                strokeWidth="1"
              />
            </g>

            <defs>
              <linearGradient id="stumpWood" x1="0" y1="0" x2="1" y2="0">
                <stop offset="0%" stopColor="#fef3c7" />
                <stop offset="55%" stopColor="#f59e0b" />
                <stop offset="100%" stopColor="#b45309" />
              </linearGradient>
              <linearGradient id="bailWood" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#fef9c3" />
                <stop offset="100%" stopColor="#ea580c" />
              </linearGradient>
            </defs>
          </svg>
        </div>

        <p className="wicket-badge inline-flex items-center rounded-full bg-rose-500/25 px-3.5 py-1 text-xs font-bold tracking-[0.2em] text-rose-100 ring-1 ring-rose-300/50 uppercase">
          Wicket!
        </p>

        <h2 className="mt-3 text-3xl font-extrabold tracking-tight text-white">
          {data.batter}
        </h2>

        <p className="mt-1.5 text-base font-medium text-emerald-100">
          <span className="capitalize">{data.howOut}</span> &middot; b{' '}
          <span className="font-semibold text-white">{data.bowler}</span>
        </p>

        <p className="mt-3 text-sm font-semibold text-amber-200 tabular-nums">
          Score: {data.score}
        </p>

        <p className="mt-4 text-xs text-emerald-100/80">Tap anywhere or press Esc to close</p>
      </div>
    </div>
  );
}
