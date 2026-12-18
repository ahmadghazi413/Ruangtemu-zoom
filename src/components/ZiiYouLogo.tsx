import React, { useEffect, useId, useState } from 'react';

export function isZiiYouBrandActive(): boolean {
  if (typeof window === 'undefined') return true;
  return !window.location.hostname.toLowerCase().includes('rapatonline');
}

export function getActiveBrandName(): string {
  return isZiiYouBrandActive() ? 'Zii You!' : 'RapatOnline';
}

interface ZiiYouLogoProps {
  className?: string;
  showWordmark?: boolean;
  size?: 'sm' | 'md' | 'lg' | 'responsive';
  forceBrand?: 'rapatonline' | 'ziiyou';
  disableTransition?: boolean;
  forceSlideTransition?: boolean;
}

export const ZiiYouMark: React.FC<{ className?: string }> = ({ className = 'w-8 h-8' }) => {
  const rawId = useId();
  const uid = rawId.replace(/[^a-zA-Z0-9_-]/g, '_');
  const topGradId = `ziiTopGrad_${uid}`;
  const bottomGradId = `ziiBottomGrad_${uid}`;

  return (
    <svg
      viewBox="0 0 40 40"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={topGradId} x1="4" y1="6" x2="36" y2="18" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#5B6CF9" />
          <stop offset="100%" stopColor="#7C5CFA" />
        </linearGradient>
        <linearGradient id={bottomGradId} x1="4" y1="34" x2="36" y2="22" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#3B9CE2" />
          <stop offset="55%" stopColor="#2BB8B3" />
          <stop offset="100%" stopColor="#34D399" />
        </linearGradient>
      </defs>
      <rect x="0.5" y="0.5" width="39" height="39" rx="10" fill="#FFFFFF" stroke="#E2E8F0" />
      <path d="M8 9H32L20.5 18.2H8V9Z" fill={`url(#${topGradId})`} />
      <path d="M19.5 21.8H32V31H8L19.5 21.8Z" fill={`url(#${bottomGradId})`} />
    </svg>
  );
};

export const RapatOnlineMark: React.FC<{ className?: string }> = ({ className = 'w-8 h-8' }) => (
  <img
    src="/assets/aistudio/rapatonline-original-logo.png"
    alt="RapatOnline"
    className={`${className} object-contain rounded-[10px] select-none`}
    draggable={false}
  />
);

export const ZiiWordmark: React.FC<{ size?: 'sm' | 'md' | 'lg' | 'responsive' }> = ({ size = 'md' }) => (
  <span
    className={`font-bold tracking-tight whitespace-nowrap ${
      size === 'sm'
        ? 'text-xs sm:text-[13px]'
        : size === 'lg'
        ? 'text-lg sm:text-2xl'
        : size === 'responsive'
        ? 'text-xs sm:text-base'
        : 'text-sm sm:text-base'
    }`}
  >
    <span className="text-slate-900 dark:text-slate-100">Zii </span>
    <span className="text-[#6D5CE7] dark:text-[#8B7CFF]">You!</span>
  </span>
);

export const RapatWordmark: React.FC<{ size?: 'sm' | 'md' | 'lg' | 'responsive' }> = ({ size = 'md' }) => (
  <span
    className={`font-bold tracking-tight whitespace-nowrap ${
      size === 'sm'
        ? 'text-xs sm:text-[13px]'
        : size === 'lg'
        ? 'text-lg sm:text-2xl'
        : size === 'responsive'
        ? 'text-xs sm:text-base'
        : 'text-sm sm:text-base'
    }`}
  >
    <span className="text-slate-900 dark:text-slate-100">Rapat</span>
    <span className="text-[#6D5CE7] dark:text-[#8B7CFF]">Online</span>
  </span>
);

export const ZiiYouLogo: React.FC<ZiiYouLogoProps> = ({
  className = 'w-7 h-7 sm:w-8 sm:h-8',
  showWordmark = false,
  size = 'md',
  forceBrand,
  disableTransition = false,
  forceSlideTransition = false,
}) => {
  const ziiActive = isZiiYouBrandActive();
  const shouldAnimateSlide = !forceBrand && !disableTransition && (forceSlideTransition || !ziiActive);
  const [currentBrand, setCurrentBrand] = useState<'rapatonline' | 'ziiyou'>(() =>
    forceSlideTransition ? 'rapatonline' : ziiActive ? 'ziiyou' : 'rapatonline',
  );
  const [phase, setPhase] = useState<'idle' | 'exiting' | 'entering-start' | 'entering'>('idle');

  // Animate sliding transition RapatOnline <-> Zii You! when on legacy RapatOnline host or when explicitly requested (e.g. site notice box)
  useEffect(() => {
    if (!shouldAnimateSlide) return;

    let exitTimer: number | undefined;
    let enterStartTimer: number | undefined;
    let enterTimer: number | undefined;
    let idleTimer: number | undefined;

    const interval = window.setInterval(() => {
      setPhase('exiting');

      exitTimer = window.setTimeout(() => {
        setCurrentBrand((prev) => (prev === 'rapatonline' ? 'ziiyou' : 'rapatonline'));
        setPhase('entering-start');

        enterStartTimer = window.setTimeout(() => {
          setPhase('entering');

          idleTimer = window.setTimeout(() => {
            setPhase('idle');
          }, 360);
        }, 30);
      }, 320);
    }, 3200);

    return () => {
      window.clearInterval(interval);
      if (exitTimer) window.clearTimeout(exitTimer);
      if (enterStartTimer) window.clearTimeout(enterStartTimer);
      if (enterTimer) window.clearTimeout(enterTimer);
      if (idleTimer) window.clearTimeout(idleTimer);
    };
  }, [shouldAnimateSlide]);

  // If a specific brand is forced (e.g. preview moved page)
  if (forceBrand) {
    const isZii = forceBrand === 'ziiyou';
    return (
      <div className="inline-flex items-center gap-2 shrink-0 select-none">
        {isZii ? <ZiiYouMark className={className} /> : <RapatOnlineMark className={className} />}
        {showWordmark && (isZii ? <ZiiWordmark size={size} /> : <RapatWordmark size={size} />)}
      </div>
    );
  }

  // Unified Zii You! identity (default across Zii You! and preview environments unless slide animation is explicitly requested)
  if (ziiActive && !forceSlideTransition) {
    return (
      <div className="inline-flex items-center gap-1.5 sm:gap-2 shrink-0 select-none">
        <ZiiYouMark className={className} />
        {showWordmark && <ZiiWordmark size={size} />}
      </div>
    );
  }

  // If wordmark is not requested on legacy RapatOnline host
  if (!showWordmark) {
    return (
      <div className="inline-flex items-center shrink-0 select-none">
        <RapatOnlineMark className={className} />
      </div>
    );
  }

  // Container width: compact and perfectly sized so nothing wraps or shifts
  const containerWidthClass =
    size === 'sm'
      ? 'w-[108px] sm:w-[124px] h-7'
      : size === 'lg'
      ? 'w-[150px] sm:w-[180px] h-11'
      : size === 'responsive'
      ? 'w-[110px] sm:w-[145px] h-7 sm:h-9'
      : 'w-[120px] sm:w-[148px] h-8 sm:h-9';

  return (
    <div
      className={`overflow-hidden relative select-none inline-flex items-center ${containerWidthClass}`}
      title="RapatOnline bertransisi ke Zii You!"
    >
      <div
        className={`flex items-center gap-1.5 sm:gap-2 shrink-0 ${
          phase === 'idle'
            ? 'translate-x-0 opacity-100'
            : phase === 'exiting'
            ? '-translate-x-8 sm:-translate-x-10 opacity-0 transition-all duration-300 ease-in'
            : phase === 'entering-start'
            ? '-translate-x-8 sm:-translate-x-10 opacity-0'
            : 'translate-x-0 opacity-100 transition-all duration-350 ease-out'
        }`}
      >
        {currentBrand === 'rapatonline' ? (
          <>
            <RapatOnlineMark className={className} />
            <RapatWordmark size={size} />
          </>
        ) : (
          <>
            <ZiiYouMark className={className} />
            <ZiiWordmark size={size} />
          </>
        )}
      </div>
    </div>
  );
};
