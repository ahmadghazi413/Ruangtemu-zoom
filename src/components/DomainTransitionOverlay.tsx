import React, { useState } from 'react';
import { ArrowRight, Clock, ExternalLink, Shield, Sparkles, X } from 'lucide-react';
import type { DomainTransitionConfig } from '../types';
import { tr, type AppLang } from '../utils/i18n';
import { ZiiYouLogo } from './ZiiYouLogo';

export type DomainTransitionPreviewMode = 'none' | 'banner' | 'moved';

interface DomainTransitionOverlayProps {
  config: DomainTransitionConfig | null;
  previewMode?: DomainTransitionPreviewMode;
  onClosePreview?: () => void;
  isAdminUser?: boolean;
  onOpenAdminFromBlock?: () => void;
  lang?: AppLang;
}

export function isOnTargetDomain(newDomain: string): boolean {
  if (typeof window === 'undefined') return false;
  const currentHost = window.location.hostname.toLowerCase().replace(/^www\./, '');
  const targetHost = newDomain.trim().toLowerCase().replace(/^https?:\/\//, '').split('/')[0].split(':')[0].replace(/^www\./, '');
  if (!targetHost) return false;
  return currentHost === targetHost || currentHost.endsWith(`.${targetHost}`);
}

function buildTargetUrl(newDomain: string): string {
  const cleanHost = newDomain.trim().toLowerCase().replace(/^https?:\/\//, '').split('/')[0];
  if (typeof window === 'undefined') return `https://${cleanHost}`;
  return `https://${cleanHost}${window.location.pathname}${window.location.search}${window.location.hash}`;
}

export const DomainTransitionOverlay: React.FC<DomainTransitionOverlayProps> = ({
  config,
  previewMode = 'none',
  onClosePreview,
  isAdminUser = false,
  onOpenAdminFromBlock,
  lang = 'id',
}) => {
  const [bannerDismissed, setBannerDismissed] = useState(false);

  const isPreview = previewMode !== 'none';
  if (!isPreview) {
    if (!config || !config.enabled) return null;
    if (isOnTargetDomain(config.newDomain)) return null;
  }

  const effectiveConfig: DomainTransitionConfig = config ?? {
    enabled: true,
    oldBrandName: 'RapatOnline',
    newBrandName: 'Zii You!',
    newDomain: 'ziiyou.com',
    startedAt: Date.now(),
    durationDays: 30,
  };

  const endAt = effectiveConfig.startedAt + effectiveConfig.durationDays * 86_400_000;
  const msLeft = endAt - Date.now();
  const daysLeft = Math.max(1, Math.ceil(msLeft / 86_400_000));

  const showMovedPage =
    previewMode === 'moved' || (!isPreview && msLeft <= 0);
  const showBanner =
    previewMode === 'banner' || (!isPreview && msLeft > 0 && !bannerDismissed);

  const targetUrl = buildTargetUrl(effectiveConfig.newDomain);

  if (showMovedPage) {
    return (
      <div className="fixed inset-0 z-[100] bg-slate-50 dark:bg-[#09090B] flex flex-col items-center justify-center p-4 sm:p-6 overflow-y-auto">
        {isPreview && (
          <div className="mb-4 inline-flex items-center gap-2 px-3 py-1.5 rounded-full bg-amber-100 dark:bg-amber-950/70 border border-amber-300 dark:border-amber-800 text-amber-900 dark:text-amber-200 text-xs font-semibold">
            <span>
              {tr(
                lang,
                'Mode Preview Halaman Setelah Masa Transisi Berakhir',
                'Post-Transition Page Preview Mode',
              )}
            </span>
            <button
              type="button"
              onClick={onClosePreview}
              className="px-2 py-0.5 rounded-md bg-white dark:bg-zinc-900 border border-amber-300 dark:border-amber-700 hover:bg-amber-50 dark:hover:bg-zinc-800 text-[11px] font-bold cursor-pointer"
            >
              {tr(lang, 'Tutup Preview', 'Close Preview')}
            </button>
          </div>
        )}

        <div className="w-full max-w-md rounded-2xl bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 shadow-xl p-6 sm:p-8 text-center space-y-5">
          <div className="flex justify-center">
            <ZiiYouLogo size="lg" className="w-10 h-10 shrink-0" forceBrand="ziiyou" showWordmark />
          </div>

          <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-violet-50 dark:bg-violet-950/50 border border-violet-200 dark:border-violet-800 text-[#6D5CE7] dark:text-[#A78BFA] text-[11px] font-semibold">
            <Sparkles className="w-3.5 h-3.5" />
            <span>{tr(lang, 'Pembaruan Alamat Resmi', 'Official Address Update')}</span>
          </div>

          <div className="space-y-2">
            <h1 className="text-xl sm:text-2xl font-bold text-slate-900 dark:text-slate-100 tracking-tight">
              {tr(
                lang,
                `Website Sudah Pindah ke ${effectiveConfig.newBrandName}`,
                `We Have Moved to ${effectiveConfig.newBrandName}`,
              )}
            </h1>
            <p className="text-sm text-slate-600 dark:text-zinc-300 leading-relaxed">
              {lang === 'en' ? (
                <>
                  <strong>{effectiveConfig.oldBrandName}</strong> has officially moved to{' '}
                  <strong className="text-[#6D5CE7] dark:text-[#A78BFA] font-mono">{effectiveConfig.newDomain}</strong>.
                  Switch now so your meeting rooms stay active and seamless!
                </>
              ) : (
                <>
                  Layanan <strong>{effectiveConfig.oldBrandName}</strong> kini resmi pindah ke alamat baru di{' '}
                  <strong className="text-[#6D5CE7] dark:text-[#A78BFA] font-mono">{effectiveConfig.newDomain}</strong>.
                  Lebih baik yuk pindah sekarang agar ruang rapat Anda tetap aktif dan lancar!
                </>
              )}
            </p>
          </div>

          <div className="pt-1 space-y-2.5">
            {isPreview ? (
              <button
                type="button"
                onClick={onClosePreview}
                className="w-full h-11 rounded-xl bg-[#6D5CE7] hover:bg-[#5B46E5] text-white text-sm font-semibold inline-flex items-center justify-center gap-2 shadow-sm transition-colors cursor-pointer"
              >
                <span>
                  {tr(
                    lang,
                    `Yuk Pindah Sekarang ke ${effectiveConfig.newDomain}`,
                    `Move Now to ${effectiveConfig.newDomain}`,
                  )}
                </span>
                <ArrowRight className="w-4 h-4" />
              </button>
            ) : (
              <a
                href={targetUrl}
                className="w-full h-11 rounded-xl bg-[#6D5CE7] hover:bg-[#5B46E5] text-white text-sm font-semibold inline-flex items-center justify-center gap-2 shadow-sm transition-colors"
              >
                <span>
                  {tr(
                    lang,
                    `Yuk Pindah Sekarang ke ${effectiveConfig.newDomain}`,
                    `Move Now to ${effectiveConfig.newDomain}`,
                  )}
                </span>
                <ExternalLink className="w-4 h-4" />
              </a>
            )}
            <p className="text-[11px] text-slate-400 dark:text-zinc-500">
              {tr(
                lang,
                'Link ruang rapat Anda akan otomatis terbawa ke alamat baru.',
                'Your meeting room link will carry over automatically to the new address.',
              )}
            </p>
          </div>

          {!isPreview && isAdminUser && onOpenAdminFromBlock && (
            <div className="pt-3 border-t border-slate-100 dark:border-zinc-800">
              <button
                type="button"
                onClick={onOpenAdminFromBlock}
                className="inline-flex items-center gap-1.5 text-[11px] font-medium text-slate-400 dark:text-zinc-500 hover:text-slate-700 dark:hover:text-zinc-200 cursor-pointer"
              >
                <Shield className="w-3.5 h-3.5" />
                <span>{tr(lang, 'Pengaturan Transisi Admin', 'Admin Transition Settings')}</span>
              </button>
            </div>
          )}
        </div>
      </div>
    );
  }

  if (showBanner) {
    return (
      <div className="relative z-[90] w-full shrink-0 bg-gradient-to-r from-[#6D5CE7] via-violet-600 to-[#0D9488] text-white px-3 py-2 shadow-sm">
        <div className="max-w-6xl mx-auto flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-2 min-w-0">
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-white/15 text-[11px] font-semibold shrink-0">
              <Clock className="w-3 h-3" />
              <span>
                {isPreview
                  ? tr(lang, `${effectiveConfig.durationDays} hari tersisa`, `${effectiveConfig.durationDays} days left`)
                  : tr(lang, `Sisa ${daysLeft} hari`, `${daysLeft} days left`)}
              </span>
            </span>
            <p className="font-medium leading-snug">
              {lang === 'en' ? (
                <>
                  <strong>{effectiveConfig.oldBrandName}</strong> is transitioning to{' '}
                  <strong>{effectiveConfig.newBrandName}</strong>{' '}
                  (<span className="font-mono underline decoration-white/50">{effectiveConfig.newDomain}</span>).
                  Switch to the new address before this one closes!
                </>
              ) : (
                <>
                  <strong>{effectiveConfig.oldBrandName}</strong> sedang masa transisi ke{' '}
                  <strong>{effectiveConfig.newBrandName}</strong>{' '}
                  (<span className="font-mono underline decoration-white/50">{effectiveConfig.newDomain}</span>).
                  Yuk biasakan buka alamat baru sebelum alamat ini ditutup!
                </>
              )}
            </p>
          </div>

          <div className="flex items-center gap-2 shrink-0 ml-auto">
            {isPreview ? (
              <button
                type="button"
                onClick={onClosePreview}
                className="h-7 px-3 rounded-lg bg-white text-[#6D5CE7] hover:bg-violet-50 font-semibold text-xs inline-flex items-center gap-1 transition-colors cursor-pointer"
              >
                <span>{tr(lang, 'Pindah Sekarang', 'Move Now')}</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            ) : (
              <a
                href={targetUrl}
                className="h-7 px-3 rounded-lg bg-white text-[#6D5CE7] hover:bg-violet-50 font-semibold text-xs inline-flex items-center gap-1 transition-colors"
              >
                <span>{tr(lang, 'Pindah Sekarang', 'Move Now')}</span>
                <ExternalLink className="w-3.5 h-3.5" />
              </a>
            )}
            <button
              type="button"
              onClick={() => (isPreview ? onClosePreview?.() : setBannerDismissed(true))}
              aria-label={tr(lang, 'Tutup pengumuman', 'Close notice')}
              className="w-7 h-7 rounded-lg hover:bg-white/15 flex items-center justify-center transition-colors cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </div>
    );
  }

  return null;
};
