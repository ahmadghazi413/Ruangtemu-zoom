import React, { useEffect, useState } from 'react';

interface PoweredByBadgeProps {
  compact?: boolean;
}

export const PoweredByBadge: React.FC<PoweredByBadgeProps> = ({ compact = false }) => {
  const [slideIdx, setSlideIdx] = useState(0);

  useEffect(() => {
    const timer = window.setInterval(() => {
      setSlideIdx((prev) => (prev + 1) % 2);
    }, 3800);
    return () => window.clearInterval(timer);
  }, []);

  const itemHeight = compact ? 22 : 26;

  return (
    <div
      className={`inline-flex items-center bg-transparent select-none transition-colors ${
        compact ? 'py-0.5 text-[11px]' : 'py-1 text-xs'
      }`}
      aria-label="Powered by Padat Ilmu and google studio"
    >
      <span className="text-slate-400 font-normal mr-2 shrink-0 tracking-wide text-xs">
        Powered by
      </span>

      {/* Vertical sliding ticker container with transparent background */}
      <div
        className="overflow-hidden relative"
        style={{ height: `${itemHeight}px` }}
      >
        <div
          className="flex flex-col transition-transform duration-600 ease-in-out"
          style={{ transform: `translateY(-${slideIdx * itemHeight}px)` }}
        >
          {/* Slide 1: Padat Ilmu (User's transparent official horizontal logo) */}
          <div
            className="flex items-center gap-1.5 shrink-0"
            style={{ height: `${itemHeight}px` }}
          >
            <img
              src="/assets/aistudio/padatilmu-logo-horizontal_cc1e14d0.png"
              alt="padat ilmu"
              className={`${
                compact ? 'h-4' : 'h-4.5 sm:h-5'
              } w-auto max-w-[130px] object-contain select-none`}
              draggable={false}
              loading="eager"
            />
          </div>

          {/* Slide 2: google studio (User's extracted transparent pills logo + 'google studio') */}
          <div
            className="flex items-center gap-1.5 shrink-0"
            style={{ height: `${itemHeight}px` }}
          >
            <img
              src="/assets/aistudio/google-studio-logo.png"
              alt="google studio"
              className={`${
                compact ? 'w-4 h-4' : 'w-4.5 h-4.5 sm:w-5 sm:h-5'
              } object-contain shrink-0 select-none`}
              draggable={false}
              loading="eager"
            />
            <span className="font-semibold text-slate-800 dark:text-slate-100 text-xs sm:text-[13px] tracking-tight whitespace-nowrap">
              google studio
            </span>
          </div>
        </div>
      </div>
    </div>
  );
};
