import React, { useEffect, useState } from 'react';
import { ArrowRight, ExternalLink, Sparkles, X } from 'lucide-react';
import type { SiteAnnouncementConfig } from '../types';
import { sanitizeAnnouncementUrl } from '../firebase';
import { tr, type AppLang } from '../utils/i18n';
import { isZiiYouBrandActive, ZiiYouLogo } from './ZiiYouLogo';

const DISMISSED_NOTICE_KEY = 'ziiyou_site_announcement_dismissed_v1';

interface SiteAnnouncementOverlayProps {
  config: SiteAnnouncementConfig | null;
  isPreview?: boolean;
  onClosePreview?: () => void;
  isAdminUser?: boolean;
  lang?: AppLang;
}

function getNoticeSignature(config: SiteAnnouncementConfig): string {
  return `${config.updatedAt || 0}:${config.displayMode}:${config.title.slice(0, 24)}`;
}

export const SiteAnnouncementOverlay: React.FC<SiteAnnouncementOverlayProps> = ({
  config,
  isPreview = false,
  onClosePreview,
  isAdminUser = false,
  lang = 'id',
}) => {
  const [dismissedSig, setDismissedSig] = useState<string | null>(() => {
    if (typeof window === 'undefined') return null;
    try {
      return window.sessionStorage.getItem(DISMISSED_NOTICE_KEY);
    } catch {
      return null;
    }
  });

  const activeSig = config ? getNoticeSignature(config) : '';
  const isFullscreen = config?.displayMode === 'fullscreen';
  const canDismissQuickly = !isFullscreen || isAdminUser || isPreview;

  useEffect(() => {
    if (!isPreview && (!config || !config.enabled)) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (isPreview) {
        onClosePreview?.();
      } else if (canDismissQuickly) {
        try {
          window.sessionStorage.setItem(DISMISSED_NOTICE_KEY, activeSig);
        } catch {
          // ignore
        }
        setDismissedSig(activeSig);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isPreview, config, activeSig, canDismissQuickly, onClosePreview]);

  if (!config) return null;

  if (!isPreview) {
    if (!config.enabled) return null;
    if (!config.title.trim() && !config.message.trim()) return null;

    const isZiiHost = isZiiYouBrandActive();
    if (config.targetSite === 'rapatonline' && isZiiHost) return null;
    if (config.targetSite === 'ziiyou' && !isZiiHost) return null;

    if (dismissedSig === activeSig) return null;
  }

  const handleDismiss = () => {
    if (isPreview) {
      onClosePreview?.();
      return;
    }
    try {
      window.sessionStorage.setItem(DISMISSED_NOTICE_KEY, activeSig);
    } catch {
      // ignore storage errors
    }
    setDismissedSig(activeSig);
  };

  const safeUrl = sanitizeAnnouncementUrl(config.buttonUrl);
  const customBtnLabel = config.buttonText.trim();
  const badgeText =
    config.transitionBadgeText.trim() || tr(lang, 'Sementara masih transisi', 'Transition in progress');
  const displayTitle =
    config.title.trim() || (isPreview ? tr(lang, 'Contoh Judul Pengumuman', 'Sample Announcement Title') : '');
  const displayMessage =
    config.message.trim() ||
    (isPreview
      ? tr(
          lang,
          'Ini adalah contoh isi pemberitahuan website yang Anda tulis pada menu Setting Admin.',
          'This is a preview of the website notice text you enter in Admin Settings.',
        )
      : '');

  let isSameOriginOrRelative = false;
  if (safeUrl) {
    if (safeUrl.startsWith('/')) {
      isSameOriginOrRelative = true;
    } else if (typeof window !== 'undefined') {
      try {
        isSameOriginOrRelative = new URL(safeUrl).origin === window.location.origin;
      } catch {
        isSameOriginOrRelative = false;
      }
    }
  }

  const cardContent = (
    <div
      className={`relative w-full ${
        isFullscreen ? 'max-w-xl rounded-3xl p-6 sm:p-8' : 'max-w-lg rounded-2xl p-6 sm:p-7'
      } bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 shadow-2xl text-slate-900 dark:text-slate-100 space-y-5`}
      onClick={(e) => e.stopPropagation()}
    >
      {/* Top-right X close button - only in popup mode or for admin/preview in fullscreen mode */}
      {canDismissQuickly && (
        <button
          type="button"
          onClick={handleDismiss}
          aria-label={tr(lang, 'Tutup pemberitahuan', 'Close notice')}
          title={
            isAdminUser && isFullscreen
              ? tr(lang, 'Tutup (Khusus Admin)', 'Close (Admin Only)')
              : tr(lang, 'Tutup', 'Close')
          }
          className="absolute top-3.5 right-3.5 w-8 h-8 rounded-full bg-slate-100 dark:bg-zinc-800 hover:bg-slate-200 dark:hover:bg-zinc-700 text-slate-500 dark:text-zinc-300 hover:text-slate-900 dark:hover:text-white flex items-center justify-center transition-colors cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>
      )}

      {/* Transition Logo Box (RapatOnline <-> Zii You!) */}
      {config.showTransitionLogo && (
        <div className="pt-1">
          <div className="rounded-2xl border border-violet-200/80 dark:border-violet-800/60 bg-gradient-to-br from-violet-50/70 via-white to-teal-50/60 dark:from-violet-950/35 dark:via-zinc-950 dark:to-teal-950/25 px-4 py-4 flex flex-col items-center justify-center gap-2.5 text-center">
            <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-md bg-white/90 dark:bg-zinc-900/90 border border-violet-200/70 dark:border-violet-800/70 text-[11px] font-semibold text-[#6D5CE7] dark:text-[#A78BFA]">
              <Sparkles className="w-3 h-3 shrink-0" />
              <span>{badgeText}</span>
            </span>
            <div className="flex items-center justify-center py-0.5">
              <ZiiYouLogo
                size="lg"
                className="w-9 h-9 sm:w-10 sm:h-10 shrink-0"
                showWordmark
                forceSlideTransition
              />
            </div>
          </div>
        </div>
      )}

      {/* Large Title + Announcement Body */}
      <div className={`space-y-2.5 text-center ${!config.showTransitionLogo ? 'pt-2' : ''}`}>
        {displayTitle && (
          <h2 className="text-xl sm:text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-50 leading-snug break-words">
            {displayTitle}
          </h2>
        )}
        {displayMessage && (
          <div className="text-sm sm:text-[15px] text-slate-600 dark:text-zinc-300 leading-relaxed whitespace-pre-wrap break-words max-h-[42dvh] overflow-y-auto px-1">
            {displayMessage}
          </div>
        )}
      </div>

      {/* Optional CTA Link / Custom Message Button + Enter Site */}
      {(safeUrl || customBtnLabel || isFullscreen) && (
        <div className="pt-1 space-y-2.5">
          {safeUrl ? (
            <a
              href={safeUrl}
              target={isSameOriginOrRelative ? '_self' : '_blank'}
              rel={isSameOriginOrRelative ? undefined : 'noopener noreferrer'}
              onClick={handleDismiss}
              className="w-full h-11 px-4 rounded-xl bg-[#6D5CE7] hover:bg-[#5B46E5] text-white text-sm font-semibold inline-flex items-center justify-center gap-2 shadow-sm transition-colors"
            >
              <span>{customBtnLabel || tr(lang, 'Buka Tautan', 'Open Link')}</span>
              <ExternalLink className="w-4 h-4 shrink-0" />
            </a>
          ) : customBtnLabel ? (
            <button
              type="button"
              onClick={handleDismiss}
              className="w-full h-11 px-4 rounded-xl bg-[#6D5CE7] hover:bg-[#5B46E5] text-white text-sm font-semibold inline-flex items-center justify-center gap-2 shadow-sm transition-colors cursor-pointer"
            >
              <span>{customBtnLabel}</span>
              <ArrowRight className="w-4 h-4 shrink-0" />
            </button>
          ) : null}

          {isFullscreen && (safeUrl || !customBtnLabel) && (
            <button
              type="button"
              onClick={handleDismiss}
              className={`w-full h-10 px-4 rounded-xl text-xs sm:text-sm font-semibold inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer ${
                safeUrl
                  ? 'bg-slate-100 dark:bg-zinc-800 hover:bg-slate-200 dark:hover:bg-zinc-700 text-slate-700 dark:text-zinc-200'
                  : 'bg-[#6D5CE7] hover:bg-[#5B46E5] text-white shadow-sm h-11'
              }`}
            >
              <span>{tr(lang, 'Masuk ke Website', 'Enter Website')}</span>
              <ArrowRight className="w-4 h-4 shrink-0" />
            </button>
          )}
        </div>
      )}
    </div>
  );

  if (isFullscreen) {
    return (
      <div
        role="dialog"
        aria-modal="true"
        className="fixed inset-0 z-[110] bg-gradient-to-br from-slate-50 via-white to-violet-50/80 dark:from-[#09090B] dark:via-zinc-950 dark:to-violet-950/30 flex flex-col items-center justify-center p-4 sm:p-6 overflow-y-auto"
      >
        {isPreview && (
          <div className="mb-4 inline-flex items-center gap-2 px-3 py-1.5 rounded-full bg-amber-100 dark:bg-amber-950/70 border border-amber-300 dark:border-amber-800 text-amber-900 dark:text-amber-200 text-xs font-semibold">
            <span>{tr(lang, 'Mode Preview Full Screen (Sebelum Masuk Website)', 'Full Screen Preview Mode (Before Entering Site)')}</span>
            <button
              type="button"
              onClick={handleDismiss}
              className="px-2 py-0.5 rounded-md bg-white dark:bg-zinc-900 border border-amber-300 dark:border-amber-700 hover:bg-amber-50 dark:hover:bg-zinc-800 text-[11px] font-bold cursor-pointer"
            >
              {tr(lang, 'Tutup Preview', 'Close Preview')}
            </button>
          </div>
        )}
        {cardContent}
      </div>
    );
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      onClick={handleDismiss}
      className="fixed inset-0 z-[110] bg-slate-900/55 dark:bg-black/75 backdrop-blur-xs flex flex-col items-center justify-center p-4 sm:p-6 overflow-y-auto"
    >
      {isPreview && (
        <div
          className="mb-3 inline-flex items-center gap-2 px-3 py-1.5 rounded-full bg-amber-100 dark:bg-amber-950/80 border border-amber-300 dark:border-amber-800 text-amber-900 dark:text-amber-200 text-xs font-semibold"
          onClick={(e) => e.stopPropagation()}
        >
          <span>{tr(lang, 'Mode Preview Popup', 'Popup Preview Mode')}</span>
          <button
            type="button"
            onClick={handleDismiss}
            className="px-2 py-0.5 rounded-md bg-white dark:bg-zinc-900 border border-amber-300 dark:border-amber-700 hover:bg-amber-50 dark:hover:bg-zinc-800 text-[11px] font-bold cursor-pointer"
          >
            {tr(lang, 'Tutup Preview', 'Close Preview')}
          </button>
        </div>
      )}
      {cardContent}
    </div>
  );
};
