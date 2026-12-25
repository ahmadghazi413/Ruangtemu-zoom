import React, { useId, useState } from 'react';
import {
  MonitorUp,
  Camera,
  ImagePlus,
  FileText,
  X,
  Volume2,
  ExternalLink,
  Loader2,
  RefreshCw,
} from 'lucide-react';
import { type AppLang, tr } from '../utils/i18n';

interface ShareModalProps {
  open: boolean;
  onClose: () => void;
  onStartFullScreenShare: (withAudio: boolean) => Promise<void> | void;
  onCaptureScreenSnapshot: () => Promise<void> | void;
  onUploadSnapshotFile: (file: File) => Promise<void> | void;
  onUploadDocumentFile: (file: File, onProgress?: (status: string) => void) => Promise<void> | void;
  errorMessage: string | null;
  openDocumentsCount?: number;
  lang?: AppLang;
}

export const ShareModal: React.FC<ShareModalProps> = ({
  open,
  onClose,
  onStartFullScreenShare,
  onCaptureScreenSnapshot,
  onUploadSnapshotFile,
  onUploadDocumentFile,
  errorMessage,
  openDocumentsCount = 0,
  lang = 'id',
}) => {
  const maxDocsReached = openDocumentsCount >= 3;
  const fileInputId = useId();
  const docInputId = useId();
  const supportsDisplayMedia =
    typeof navigator !== 'undefined' && Boolean(navigator.mediaDevices?.getDisplayMedia);
  const [selectedMode, setSelectedMode] = useState<'full' | 'snapshot'>('full');
  const [includeAudio, setIncludeAudio] = useState(false);
  const [isBusy, setIsBusy] = useState(false);
  const [progressLabel, setProgressLabel] = useState<string | null>(null);

  if (!open) return null;

  const isInIframe = (() => {
    try {
      return window.self !== window.top;
    } catch {
      return true;
    }
  })();

  const isDisplayCaptureBlockedByPolicy = (() => {
    if (!isInIframe || typeof document === 'undefined') return false;
    const docAny = document as unknown as {
      permissionsPolicy?: { allowsFeature?: (feature: string) => boolean };
      featurePolicy?: { allowsFeature?: (feature: string) => boolean };
    };
    const policy = docAny.permissionsPolicy || docAny.featurePolicy;
    if (policy && typeof policy.allowsFeature === 'function') {
      try {
        return policy.allowsFeature('display-capture') === false;
      } catch {
        return false;
      }
    }
    return false;
  })();

  const canLiveShareHere = supportsDisplayMedia && !isDisplayCaptureBlockedByPolicy;

  const handleConfirmShare = async () => {
    if (isBusy) return;
    setIsBusy(true);
    setProgressLabel(null);
    try {
      if (selectedMode === 'full') {
        await onStartFullScreenShare(includeAudio);
      } else {
        await onCaptureScreenSnapshot();
      }
    } finally {
      setIsBusy(false);
    }
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || isBusy) return;
    setIsBusy(true);
    setProgressLabel(tr(lang, 'Memproses gambar...', 'Processing image...'));
    try {
      await onUploadSnapshotFile(file);
    } finally {
      setIsBusy(false);
      setProgressLabel(null);
    }
  };

  const handleDocChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || isBusy) return;
    setIsBusy(true);
    setProgressLabel(tr(lang, 'Membaca file dokumen...', 'Reading document file...'));
    try {
      await onUploadDocumentFile(file, (status) => setProgressLabel(status));
    } finally {
      setIsBusy(false);
      setProgressLabel(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/45 dark:bg-black/70 backdrop-blur-xs flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="share-dialog-title"
    >
      <div className="w-full max-w-2xl max-h-[92dvh] overflow-y-auto rounded-2xl bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 shadow-2xl">
        {/* Native sr-only inputs triggered cleanly by <label htmlFor> across desktop & mobile */}
        <input
          id={fileInputId}
          type="file"
          accept="image/*"
          onChange={handleFileChange}
          className="sr-only"
        />
        <input
          id={docInputId}
          type="file"
          accept=".pdf,.docx,.pptx,.pptm,.ppsx,.potx,.xlsx,.xls,.csv,.ppt,.doc,.html,.htm,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.openxmlformats-officedocument.presentationml.presentation,application/vnd.openxmlformats-officedocument.presentationml.slideshow,application/vnd.openxmlformats-officedocument.presentationml.template,application/vnd.ms-powerpoint.presentation.macroEnabled.12,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel,text/csv,text/html"
          onChange={handleDocChange}
          className="sr-only"
        />

        {/* Modal header */}
        <div className="px-5 py-3.5 border-b border-slate-200 dark:border-zinc-800 flex items-center justify-between gap-4 bg-white dark:bg-zinc-900">
          <h2 id="share-dialog-title" className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            {tr(lang, 'Pilih layar, file materi, atau mode berbagi', 'Choose screen, document, or share mode')}
          </h2>
          <button
            type="button"
            onClick={onClose}
            disabled={isBusy}
            aria-label={tr(lang, 'Tutup', 'Close')}
            className="w-7 h-7 rounded-md text-slate-400 hover:text-slate-800 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-zinc-800 disabled:opacity-40 flex items-center justify-center transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          {!supportsDisplayMedia && (
            <div className="p-3 rounded-lg bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-xs text-amber-800 dark:text-amber-200 leading-relaxed">
              {tr(
                lang,
                'Browser HP tidak mendukung rekam layar langsung. Anda dapat membagikan File Project (PDF / Word / Excel / PPT / HTML) atau Unggah Gambar / Screenshot, lalu langsung coret-coret di atasnya bersama peserta lain.',
                'Mobile browsers do not support live screen sharing. You can share Project Files (PDF / Word / Excel / PPT / HTML) or Upload Image / Screenshot and annotate together.',
              )}
            </div>
          )}

          {supportsDisplayMedia && isDisplayCaptureBlockedByPolicy && (
            <div className="p-3 rounded-lg bg-violet-50 dark:bg-violet-950/40 border border-violet-200 dark:border-violet-800 text-xs text-slate-800 dark:text-zinc-200 space-y-2.5">
              <p className="leading-relaxed">
                {tr(
                  lang,
                  'Mode pratinjau iframe membatasi Share Layar langsung. Anda tetap bisa langsung membagikan file PDF / Word / Excel / PPT / HTML atau membuka tab baru untuk Share Layar penuh.',
                  'Iframe preview limits live Screen Share. You can still share PDF / Word / Excel / PPT / HTML files or open a new tab for full Screen Share.',
                )}
              </p>
              <a
                href={window.location.href}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#6D5CE7] hover:bg-[#5B46E5] text-white font-semibold transition-colors"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                <span>{tr(lang, 'Buka di Tab Baru untuk Share Layar', 'Open in New Tab to Share Screen')}</span>
              </a>
            </div>
          )}

          {progressLabel && (
            <div className="p-3 rounded-lg bg-violet-50 dark:bg-violet-950/40 border border-violet-200 dark:border-violet-800 text-xs text-slate-800 dark:text-zinc-200 flex items-center gap-2.5">
              <Loader2 className="w-4 h-4 text-[#6D5CE7] dark:text-[#A78BFA] animate-spin shrink-0" />
              <span>{progressLabel}</span>
            </div>
          )}

          {errorMessage && (
            <div className="p-3 rounded-lg bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-800 text-xs text-red-700 dark:text-red-300 space-y-2">
              <p className="leading-relaxed">{errorMessage}</p>
              {(errorMessage.includes('Muat Ulang Halaman') || errorMessage.includes('Reload Page')) && (
                <button
                  type="button"
                  onClick={() => window.location.reload()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#6D5CE7] hover:bg-[#5B46E5] text-white font-semibold transition-colors cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>{tr(lang, 'Muat Ulang Halaman', 'Reload Page')}</span>
                </button>
              )}
              {isInIframe && !isDisplayCaptureBlockedByPolicy && (
                <a
                  href={window.location.href}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#6D5CE7] hover:bg-[#5B46E5] text-white font-medium transition-colors"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  <span>{tr(lang, 'Buka di Tab Baru untuk Share Layar', 'Open in New Tab to Share Screen')}</span>
                </a>
              )}
            </div>
          )}

          {/* 4-option grid */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {/* Share Project File: PDF / Word / Excel / PowerPoint / HTML */}
            <label
              htmlFor={isBusy || maxDocsReached ? undefined : docInputId}
              className={`text-left rounded-xl p-4 border transition-colors flex flex-col gap-3 ${
                isBusy
                  ? 'bg-slate-100 dark:bg-zinc-800 border-slate-200 dark:border-zinc-700 opacity-60 cursor-wait'
                  : maxDocsReached
                    ? 'bg-slate-100 dark:bg-zinc-800 border-slate-200 dark:border-zinc-700 opacity-65 cursor-not-allowed'
                    : 'bg-violet-50/70 dark:bg-violet-950/30 border-violet-200 dark:border-violet-800/70 hover:border-[#6D5CE7] cursor-pointer'
              }`}
            >
              <div className="w-full h-24 rounded-lg bg-white dark:bg-zinc-950 border border-violet-100 dark:border-zinc-800 flex items-center justify-center text-[#6D5CE7] dark:text-[#A78BFA]">
                <FileText className="w-8 h-8" />
              </div>
              <div>
                <p className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                  {tr(
                    lang,
                    'Share Materi (PDF / Word / Excel / PPT / HTML)',
                    'Share Document (PDF / Word / Excel / PPT / HTML)',
                  )}
                </p>
                <p className="text-[11px] text-slate-600 dark:text-zinc-400 mt-1 leading-relaxed">
                  {tr(
                    lang,
                    'Unggah file .pdf, .docx, .xlsx/.csv, .pptx, atau .html untuk ditampilkan per halaman & dicoret bersama.',
                    'Upload .pdf, .docx, .xlsx/.csv, .pptx, or .html files to present page-by-page & annotate together.',
                  )}
                </p>
                {openDocumentsCount > 0 && (
                  <p
                    className={`text-[11px] mt-1.5 font-medium leading-snug ${
                      maxDocsReached
                        ? 'text-amber-700 dark:text-amber-300'
                        : 'text-[#6D5CE7] dark:text-[#A78BFA]'
                    }`}
                  >
                    {maxDocsReached
                      ? tr(
                          lang,
                          'Maksimal 3 file terbuka. Tutup salah satu file dari menu File terlebih dahulu.',
                          'Maximum 3 files open. Close one from the File menu first.',
                        )
                      : tr(
                          lang,
                          `${openDocumentsCount}/3 file terbuka — file baru akan ditambahkan tanpa menutup file yang ada.`,
                          `${openDocumentsCount}/3 files open — new file will be added without closing existing ones.`,
                        )}
                  </p>
                )}
              </div>
            </label>

            {/* Upload Image / Screenshot */}
            <label
              htmlFor={isBusy ? undefined : fileInputId}
              className={`text-left rounded-xl p-4 border transition-colors flex flex-col gap-3 ${
                isBusy
                  ? 'bg-slate-100 dark:bg-zinc-800 border-slate-200 dark:border-zinc-700 opacity-60 cursor-wait'
                  : !supportsDisplayMedia
                    ? 'bg-teal-50/70 dark:bg-teal-950/30 border-[#10B981] hover:border-[#059669] cursor-pointer'
                    : 'bg-slate-50 dark:bg-zinc-950 border-slate-200 dark:border-zinc-800 hover:border-[#10B981] cursor-pointer'
              }`}
            >
              <div className="w-full h-24 rounded-lg bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 flex items-center justify-center text-[#10B981]">
                <ImagePlus className="w-8 h-8" />
              </div>
              <div>
                <p className="text-xs font-semibold text-slate-900 dark:text-slate-100">{tr(lang, 'Unggah Gambar / Screenshot', 'Upload Image / Screenshot')}</p>
                <p className="text-[11px] text-slate-600 dark:text-zinc-400 mt-1 leading-relaxed">
                  {tr(lang, 'Pilih foto/screenshot dari perangkat atau tekan Ctrl+V di rapat.', 'Pick a photo/screenshot from your device or press Ctrl+V in the meeting.')}
                </p>
              </div>
            </label>

            {/* Live Screen Share */}
            <button
              type="button"
              disabled={!canLiveShareHere || isBusy}
              onClick={() => setSelectedMode('full')}
              className={`text-left rounded-xl p-4 border transition-colors flex flex-col gap-3 ${
                !canLiveShareHere
                  ? 'bg-slate-100 dark:bg-zinc-800 border-slate-200 dark:border-zinc-700 opacity-50 cursor-not-allowed'
                  : selectedMode === 'full'
                    ? 'bg-teal-50/80 dark:bg-teal-950/40 border-[#10B981] ring-1 ring-[#10B981] cursor-pointer'
                    : 'bg-slate-50 dark:bg-zinc-950 border-slate-200 dark:border-zinc-800 hover:border-slate-300 dark:hover:border-zinc-700 cursor-pointer'
              }`}
            >
              <div className="w-full h-24 rounded-lg bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 flex items-center justify-center text-[#0D9488] dark:text-[#2DD4BF]">
                <MonitorUp className="w-8 h-8" />
              </div>
              <div>
                <p className="text-xs font-semibold text-slate-900 dark:text-slate-100">{tr(lang, 'Share Layar Penuh (Live)', 'Live Full Screen Share')}</p>
                <p className="text-[11px] text-slate-600 dark:text-zinc-400 mt-1 leading-relaxed">
                  {canLiveShareHere
                    ? tr(lang, 'Bagikan layar, jendela aplikasi, atau tab secara langsung.', 'Share your screen, app window, or browser tab live.')
                    : supportsDisplayMedia
                      ? tr(lang, 'Perlu dibuka di tab baru (non-iframe).', 'Must open in a new tab (non-iframe).')
                      : tr(lang, 'Khusus browser laptop/PC.', 'Desktop/laptop browsers only.')}
                </p>
              </div>
            </button>

            {/* Capture 1-Shot Screen Snapshot */}
            <button
              type="button"
              disabled={!canLiveShareHere || isBusy}
              onClick={() => setSelectedMode('snapshot')}
              className={`text-left rounded-xl p-4 border transition-colors flex flex-col gap-3 ${
                !canLiveShareHere
                  ? 'bg-slate-100 dark:bg-zinc-800 border-slate-200 dark:border-zinc-700 opacity-50 cursor-not-allowed'
                  : selectedMode === 'snapshot'
                    ? 'bg-violet-50 dark:bg-violet-950/40 border-[#6D5CE7] ring-1 ring-[#6D5CE7] cursor-pointer'
                    : 'bg-slate-50 dark:bg-zinc-950 border-slate-200 dark:border-zinc-800 hover:border-slate-300 dark:hover:border-zinc-700 cursor-pointer'
              }`}
            >
              <div className="w-full h-24 rounded-lg bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 flex items-center justify-center text-[#6D5CE7] dark:text-[#A78BFA]">
                <Camera className="w-8 h-8" />
              </div>
              <div>
                <p className="text-xs font-semibold text-slate-900 dark:text-slate-100">{tr(lang, 'Tangkapan Layar', 'Screen Snapshot')}</p>
                <p className="text-[11px] text-slate-600 dark:text-zinc-400 mt-1 leading-relaxed">
                  {canLiveShareHere
                    ? tr(lang, 'Ambil 1 foto layar saat ini lalu tampilkan.', 'Capture a still screenshot of your screen and present it.')
                    : supportsDisplayMedia
                      ? tr(lang, 'Perlu dibuka di tab baru (non-iframe).', 'Must open in a new tab (non-iframe).')
                      : tr(lang, 'Khusus browser laptop/PC.', 'Desktop/laptop browsers only.')}
                </p>
              </div>
            </button>
          </div>
        </div>

        {/* Modal footer */}
        <div className="px-5 py-3.5 border-t border-slate-200 dark:border-zinc-800 bg-slate-50 dark:bg-zinc-950 flex flex-wrap items-center justify-between gap-4">
          <label className="inline-flex items-center gap-2 text-xs text-slate-700 dark:text-zinc-300 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={includeAudio}
              onChange={(e) => setIncludeAudio(e.target.checked)}
              disabled={!canLiveShareHere || selectedMode !== 'full' || isBusy}
              className="rounded border-slate-300 dark:border-zinc-700 accent-[#10B981] disabled:opacity-40"
            />
            <Volume2 className="w-3.5 h-3.5 text-slate-500 dark:text-zinc-400" />
            <span className={!canLiveShareHere || selectedMode !== 'full' ? 'opacity-50' : ''}>
              {tr(lang, 'Bagikan suara sistem / tab', 'Share system / tab audio')}
            </span>
          </label>

          <div className="flex items-center gap-2.5 ml-auto">
            <button
              type="button"
              onClick={onClose}
              disabled={isBusy}
              className="h-9 px-4 rounded-lg bg-white dark:bg-zinc-900 hover:bg-slate-100 dark:hover:bg-zinc-800 border border-slate-200 dark:border-zinc-700 disabled:opacity-50 text-xs font-medium text-slate-700 dark:text-zinc-200 transition-colors cursor-pointer"
            >
              {tr(lang, 'Batal', 'Cancel')}
            </button>
            {canLiveShareHere ? (
              <button
                type="button"
                disabled={isBusy}
                onClick={handleConfirmShare}
                className="h-9 px-5 rounded-lg bg-[#10B981] hover:bg-[#059669] disabled:opacity-60 text-xs font-semibold text-white transition-colors cursor-pointer whitespace-nowrap"
              >
                {isBusy
                  ? tr(lang, 'Memproses...', 'Processing...')
                  : selectedMode === 'full'
                    ? tr(lang, 'Share Layar', 'Share Screen')
                    : tr(lang, 'Tangkap & Bagikan', 'Capture & Share')}
              </button>
            ) : (
              <label
                htmlFor={isBusy || maxDocsReached ? undefined : docInputId}
                className={`h-9 px-5 rounded-lg text-xs font-semibold text-white inline-flex items-center justify-center transition-colors whitespace-nowrap ${
                  maxDocsReached || isBusy
                    ? 'bg-[#6D5CE7]/50 cursor-not-allowed'
                    : 'bg-[#6D5CE7] hover:bg-[#5B46E5] cursor-pointer'
                }`}
              >
                {isBusy
                  ? tr(lang, 'Memproses...', 'Processing...')
                  : maxDocsReached
                    ? tr(lang, 'Maksimal 3 File Terbuka', 'Max 3 Files Open')
                    : tr(lang, 'Pilih PDF / Word / Excel / PPT / HTML', 'Choose PDF / Word / Excel / PPT / HTML')}
              </label>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
