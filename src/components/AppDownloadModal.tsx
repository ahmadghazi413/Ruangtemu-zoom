import React, { useEffect, useState } from 'react';
import { Download, Monitor, Smartphone, X, CheckCircle2, Loader2 } from 'lucide-react';
import type { AppDownloadsConfig } from '../types';
import { isFirebaseStorageUrl } from '../firebase';
import { tr, type AppLang } from '../utils/i18n';
import { getActiveBrandName } from './ZiiYouLogo';

interface InstallerEntryStatus {
  exists: boolean;
  permanent?: boolean;
  fileName: string;
  sizeBytes: number;
  sizeLabel: string;
  version: string;
  uploadedAt: number;
  downloadPath: string;
}

interface InstallersStatusResponse {
  ok?: boolean;
  windows?: InstallerEntryStatus;
  android?: InstallerEntryStatus;
}

interface AppDownloadModalProps {
  open: boolean;
  onClose: () => void;
  config: AppDownloadsConfig | null;
  lang?: AppLang;
}

export const AppDownloadModal: React.FC<AppDownloadModalProps> = ({
  open,
  onClose,
  config,
  lang = 'id',
}) => {
  const [status, setStatus] = useState<InstallersStatusResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [downloadedMap, setDownloadedMap] = useState<Record<'windows' | 'android', boolean>>({
    windows: false,
    android: false,
  });

  useEffect(() => {
    if (!open) return;
    let active = true;
    setLoading(true);
    fetch('/api/installers/status')
      .then((res) => res.json())
      .then((data: InstallersStatusResponse) => {
        if (active) setStatus(data);
      })
      .catch(() => {
        if (active) setStatus(null);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [open]);

  if (!open) return null;

  const brandName = getActiveBrandName();
  const winServer = status?.windows;
  const andServer = status?.android;

  const isExternalHttpUrl = (raw?: string | null) =>
    Boolean(raw && /^https?:\/\/.+/i.test(raw.trim()));

  const winRemoteUrl =
    isFirebaseStorageUrl(config?.windowsUrl) || isExternalHttpUrl(config?.windowsUrl)
      ? config!.windowsUrl.trim()
      : '';
  const andRemoteUrl =
    isFirebaseStorageUrl(config?.androidUrl) || isExternalHttpUrl(config?.androidUrl)
      ? config!.androidUrl.trim()
      : '';
  const winPermanentUrl = winRemoteUrl;
  const andPermanentUrl = andRemoteUrl;

  const winDownloadUrl = winRemoteUrl || (winServer?.exists ? winServer.downloadPath : '');
  const andDownloadUrl = andRemoteUrl || (andServer?.exists ? andServer.downloadPath : '');

  const winSizeLabel = winRemoteUrl
    ? config?.windowsFileSize || winServer?.sizeLabel || ''
    : winServer?.sizeLabel || config?.windowsFileSize || '';
  const andSizeLabel = andRemoteUrl
    ? config?.androidFileSize || andServer?.sizeLabel || ''
    : andServer?.sizeLabel || config?.androidFileSize || '';

  const handleDownload = (platform: 'windows' | 'android', url: string) => {
    if (/^https?:\/\//i.test(url)) {
      const a = document.createElement('a');
      a.href = url;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
    } else {
      const iframe = document.createElement('iframe');
      iframe.className = 'hidden';
      iframe.setAttribute('aria-hidden', 'true');
      iframe.src = url;
      document.body.appendChild(iframe);
      window.setTimeout(() => {
        try {
          iframe.remove();
        } catch {
          // ignore
        }
      }, 60_000);
    }
    setDownloadedMap((prev) => ({ ...prev, [platform]: true }));
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      onClick={onClose}
      className="fixed inset-0 z-[105] bg-slate-900/55 dark:bg-black/75 backdrop-blur-xs flex items-center justify-center p-4"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md rounded-2xl bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 shadow-2xl p-5 sm:p-6 space-y-4 text-slate-900 dark:text-slate-100"
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-base sm:text-lg font-bold tracking-tight text-slate-900 dark:text-slate-50">
              {tr(lang, `Download Aplikasi ${brandName}`, `Download ${brandName} App`)}
            </h2>
            <p className="text-xs text-slate-500 dark:text-zinc-400 mt-0.5">
              {tr(
                lang,
                'File installer resmi diunggah langsung ke sistem.',
                'Official installer files stored directly in the system.',
              )}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={tr(lang, 'Tutup', 'Close')}
            className="w-8 h-8 rounded-full bg-slate-100 dark:bg-zinc-800 hover:bg-slate-200 dark:hover:bg-zinc-700 text-slate-500 dark:text-zinc-300 flex items-center justify-center cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {loading && !winPermanentUrl && !andPermanentUrl && (
          <div className="py-6 flex items-center justify-center gap-2 text-xs text-slate-500 dark:text-zinc-400">
            <Loader2 className="w-4 h-4 animate-spin text-[#6D5CE7]" />
            <span>{tr(lang, 'Memeriksa ketersediaan file installer...', 'Checking installer files...')}</span>
          </div>
        )}

        {(!loading || winPermanentUrl || andPermanentUrl) && (
          <div className="space-y-3">
            {/* Windows (.exe) */}
            <div className="rounded-xl border border-slate-200 dark:border-zinc-800 bg-slate-50/80 dark:bg-zinc-950 p-3.5 flex items-center justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-10 h-10 rounded-xl bg-blue-100 dark:bg-blue-950/70 text-blue-600 dark:text-blue-400 flex items-center justify-center shrink-0">
                  <Monitor className="w-5 h-5" />
                </div>
                <div className="min-w-0">
                  <div className="text-xs sm:text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                    Windows Desktop (.exe)
                  </div>
                  {winDownloadUrl ? (
                    <div className="text-[11px] text-slate-500 dark:text-zinc-400 truncate">
                      {config?.windowsVersion || winServer?.version || 'v1.0.0'}
                      {winSizeLabel ? ` · ${winSizeLabel}` : ''}
                    </div>
                  ) : (
                    <div className="text-[11px] text-slate-400 dark:text-zinc-500">
                      {tr(lang, 'File .exe belum diunggah admin', '.exe file not uploaded yet')}
                    </div>
                  )}
                </div>
              </div>

              {winDownloadUrl ? (
                <button
                  type="button"
                  onClick={() => handleDownload('windows', winDownloadUrl)}
                  className={`h-9 px-3.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer shrink-0 ${
                    downloadedMap.windows
                      ? 'bg-emerald-600 hover:bg-emerald-700 text-white'
                      : 'bg-[#6D5CE7] hover:bg-[#5B46E5] text-white'
                  }`}
                >
                  {downloadedMap.windows ? (
                    <>
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      <span>{tr(lang, 'Unduh Lagi', 'Again')}</span>
                    </>
                  ) : (
                    <>
                      <Download className="w-3.5 h-3.5" />
                      <span>{tr(lang, 'Unduh', 'Download')}</span>
                    </>
                  )}
                </button>
              ) : (
                <span className="text-[11px] font-medium text-slate-400 dark:text-zinc-500 px-2.5 py-1 rounded-md bg-slate-200/70 dark:bg-zinc-800 shrink-0">
                  {tr(lang, 'Belum ada', 'N/A')}
                </span>
              )}
            </div>

            {/* Android (.apk) */}
            <div className="rounded-xl border border-slate-200 dark:border-zinc-800 bg-slate-50/80 dark:bg-zinc-950 p-3.5 flex items-center justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-10 h-10 rounded-xl bg-emerald-100 dark:bg-emerald-950/70 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
                  <Smartphone className="w-5 h-5" />
                </div>
                <div className="min-w-0">
                  <div className="text-xs sm:text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                    Android Mobile (.apk)
                  </div>
                  {andDownloadUrl ? (
                    <div className="text-[11px] text-slate-500 dark:text-zinc-400 truncate">
                      {config?.androidVersion || andServer?.version || 'v1.0.0'}
                      {andSizeLabel ? ` · ${andSizeLabel}` : ''}
                    </div>
                  ) : (
                    <div className="text-[11px] text-slate-400 dark:text-zinc-500">
                      {tr(lang, 'File .apk belum diunggah admin', '.apk file not uploaded yet')}
                    </div>
                  )}
                </div>
              </div>

              {andDownloadUrl ? (
                <button
                  type="button"
                  onClick={() => handleDownload('android', andDownloadUrl)}
                  className={`h-9 px-3.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer shrink-0 ${
                    downloadedMap.android
                      ? 'bg-emerald-600 hover:bg-emerald-700 text-white'
                      : 'bg-[#10B981] hover:bg-[#059669] text-white'
                  }`}
                >
                  {downloadedMap.android ? (
                    <>
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      <span>{tr(lang, 'Unduh Lagi', 'Again')}</span>
                    </>
                  ) : (
                    <>
                      <Download className="w-3.5 h-3.5" />
                      <span>{tr(lang, 'Unduh', 'Download')}</span>
                    </>
                  )}
                </button>
              ) : (
                <span className="text-[11px] font-medium text-slate-400 dark:text-zinc-500 px-2.5 py-1 rounded-md bg-slate-200/70 dark:bg-zinc-800 shrink-0">
                  {tr(lang, 'Belum ada', 'N/A')}
                </span>
              )}
            </div>
          </div>
        )}

        <div className="flex justify-end pt-1">
          <button
            type="button"
            onClick={onClose}
            className="h-9 px-4 rounded-lg bg-slate-100 dark:bg-zinc-800 hover:bg-slate-200 dark:hover:bg-zinc-700 text-xs font-semibold text-slate-700 dark:text-zinc-200 cursor-pointer"
          >
            {tr(lang, 'Tutup', 'Close')}
          </button>
        </div>
      </div>
    </div>
  );
};
