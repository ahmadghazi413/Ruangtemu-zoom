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
} from 'lucide-react';

interface ShareModalProps {
  open: boolean;
  onClose: () => void;
  onStartFullScreenShare: (withAudio: boolean) => Promise<void> | void;
  onCaptureScreenSnapshot: () => Promise<void> | void;
  onUploadSnapshotFile: (file: File) => Promise<void> | void;
  onUploadDocumentFile: (file: File, onProgress?: (status: string) => void) => Promise<void> | void;
  errorMessage: string | null;
}

export const ShareModal: React.FC<ShareModalProps> = ({
  open,
  onClose,
  onStartFullScreenShare,
  onCaptureScreenSnapshot,
  onUploadSnapshotFile,
  onUploadDocumentFile,
  errorMessage,
}) => {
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
    setProgressLabel('Memproses gambar...');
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
    setProgressLabel('Membaca file dokumen...');
    try {
      await onUploadDocumentFile(file, (status) => setProgressLabel(status));
    } finally {
      setIsBusy(false);
      setProgressLabel(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/45 backdrop-blur-xs flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="share-dialog-title"
    >
      <div className="w-full max-w-2xl max-h-[92dvh] overflow-y-auto rounded-2xl bg-white border border-slate-200 shadow-2xl">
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
          accept=".pdf,.docx,.pptx,.ppt,.doc,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.openxmlformats-officedocument.presentationml.presentation"
          onChange={handleDocChange}
          className="sr-only"
        />

        {/* Modal header */}
        <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between gap-4 bg-white">
          <h2 id="share-dialog-title" className="text-sm font-semibold text-slate-900">
            Pilih layar, file materi, atau mode berbagi
          </h2>
          <button
            type="button"
            onClick={onClose}
            disabled={isBusy}
            aria-label="Tutup"
            className="w-7 h-7 rounded-md text-slate-400 hover:text-slate-800 hover:bg-slate-100 disabled:opacity-40 flex items-center justify-center transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          {!supportsDisplayMedia && (
            <div className="p-3 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-800 leading-relaxed">
              Browser HP tidak mendukung rekam layar langsung. Anda dapat membagikan{' '}
              <strong>File Project (PDF / Word / PPT)</strong> atau <strong>Unggah Gambar / Screenshot</strong>, lalu langsung coret-coret di atasnya bersama peserta lain.
            </div>
          )}

          {supportsDisplayMedia && isDisplayCaptureBlockedByPolicy && (
            <div className="p-3 rounded-lg bg-violet-50 border border-violet-200 text-xs text-slate-800 space-y-2.5">
              <p className="leading-relaxed">
                Mode pratinjau iframe membatasi Share Layar langsung. Anda tetap bisa langsung membagikan file <strong>PDF / Word / PPT</strong> atau membuka tab baru untuk Share Layar penuh.
              </p>
              <a
                href={window.location.href}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#6D5CE7] hover:bg-[#5B46E5] text-white font-semibold transition-colors"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                <span>Buka di Tab Baru untuk Share Layar</span>
              </a>
            </div>
          )}

          {progressLabel && (
            <div className="p-3 rounded-lg bg-violet-50 border border-violet-200 text-xs text-slate-800 flex items-center gap-2.5">
              <Loader2 className="w-4 h-4 text-[#6D5CE7] animate-spin shrink-0" />
              <span>{progressLabel}</span>
            </div>
          )}

          {errorMessage && (
            <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700 space-y-2">
              <p className="leading-relaxed">{errorMessage}</p>
              {isInIframe && !isDisplayCaptureBlockedByPolicy && (
                <a
                  href={window.location.href}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#6D5CE7] hover:bg-[#5B46E5] text-white font-medium transition-colors"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  <span>Buka di Tab Baru untuk Share Layar</span>
                </a>
              )}
            </div>
          )}

          {/* 4-option grid */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {/* Share Project File: PDF / Word / PowerPoint */}
            <label
              htmlFor={isBusy ? undefined : docInputId}
              className={`text-left rounded-xl p-4 border transition-colors flex flex-col gap-3 ${
                isBusy
                  ? 'bg-slate-100 border-slate-200 opacity-60 cursor-wait'
                  : 'bg-violet-50/70 border-violet-200 hover:border-[#6D5CE7] cursor-pointer'
              }`}
            >
              <div className="w-full h-24 rounded-lg bg-white border border-violet-100 flex items-center justify-center text-[#6D5CE7]">
                <FileText className="w-8 h-8" />
              </div>
              <div>
                <p className="text-xs font-semibold text-slate-900">Share Materi (PDF / Word / PPT)</p>
                <p className="text-[11px] text-slate-600 mt-1 leading-relaxed">
                  Unggah file .pdf, .docx, atau .pptx untuk ditampilkan per halaman & dicoret bersama.
                </p>
              </div>
            </label>

            {/* Upload Image / Screenshot */}
            <label
              htmlFor={isBusy ? undefined : fileInputId}
              className={`text-left rounded-xl p-4 border transition-colors flex flex-col gap-3 ${
                isBusy
                  ? 'bg-slate-100 border-slate-200 opacity-60 cursor-wait'
                  : !supportsDisplayMedia
                    ? 'bg-teal-50/70 border-[#10B981] hover:border-[#059669] cursor-pointer'
                    : 'bg-slate-50 border-slate-200 hover:border-[#10B981] cursor-pointer'
              }`}
            >
              <div className="w-full h-24 rounded-lg bg-white border border-slate-200 flex items-center justify-center text-[#10B981]">
                <ImagePlus className="w-8 h-8" />
              </div>
              <div>
                <p className="text-xs font-semibold text-slate-900">Unggah Gambar / Screenshot</p>
                <p className="text-[11px] text-slate-600 mt-1 leading-relaxed">
                  Pilih foto/screenshot dari perangkat atau tekan Ctrl+V di rapat.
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
                  ? 'bg-slate-100 border-slate-200 opacity-50 cursor-not-allowed'
                  : selectedMode === 'full'
                    ? 'bg-teal-50/80 border-[#10B981] ring-1 ring-[#10B981] cursor-pointer'
                    : 'bg-slate-50 border-slate-200 hover:border-slate-300 cursor-pointer'
              }`}
            >
              <div className="w-full h-24 rounded-lg bg-white border border-slate-200 flex items-center justify-center text-[#0D9488]">
                <MonitorUp className="w-8 h-8" />
              </div>
              <div>
                <p className="text-xs font-semibold text-slate-900">Share Layar Penuh (Live)</p>
                <p className="text-[11px] text-slate-600 mt-1 leading-relaxed">
                  {canLiveShareHere
                    ? 'Bagikan layar, jendela aplikasi, atau tab secara langsung.'
                    : supportsDisplayMedia
                      ? 'Perlu dibuka di tab baru (non-iframe).'
                      : 'Khusus browser laptop/PC.'}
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
                  ? 'bg-slate-100 border-slate-200 opacity-50 cursor-not-allowed'
                  : selectedMode === 'snapshot'
                    ? 'bg-violet-50 border-[#6D5CE7] ring-1 ring-[#6D5CE7] cursor-pointer'
                    : 'bg-slate-50 border-slate-200 hover:border-slate-300 cursor-pointer'
              }`}
            >
              <div className="w-full h-24 rounded-lg bg-white border border-slate-200 flex items-center justify-center text-[#6D5CE7]">
                <Camera className="w-8 h-8" />
              </div>
              <div>
                <p className="text-xs font-semibold text-slate-900">Tangkapan Layar</p>
                <p className="text-[11px] text-slate-600 mt-1 leading-relaxed">
                  {canLiveShareHere
                    ? 'Ambil 1 foto layar saat ini lalu tampilkan.'
                    : supportsDisplayMedia
                      ? 'Perlu dibuka di tab baru (non-iframe).'
                      : 'Khusus browser laptop/PC.'}
                </p>
              </div>
            </button>
          </div>
        </div>

        {/* Modal footer */}
        <div className="px-5 py-3.5 border-t border-slate-200 bg-slate-50 flex flex-wrap items-center justify-between gap-4">
          <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={includeAudio}
              onChange={(e) => setIncludeAudio(e.target.checked)}
              disabled={!canLiveShareHere || selectedMode !== 'full' || isBusy}
              className="rounded border-slate-300 accent-[#10B981] disabled:opacity-40"
            />
            <Volume2 className="w-3.5 h-3.5 text-slate-500" />
            <span className={!canLiveShareHere || selectedMode !== 'full' ? 'opacity-50' : ''}>
              Bagikan suara sistem / tab
            </span>
          </label>

          <div className="flex items-center gap-2.5 ml-auto">
            <button
              type="button"
              onClick={onClose}
              disabled={isBusy}
              className="h-9 px-4 rounded-lg bg-white hover:bg-slate-100 border border-slate-200 disabled:opacity-50 text-xs font-medium text-slate-700 transition-colors cursor-pointer"
            >
              Batal
            </button>
            {canLiveShareHere ? (
              <button
                type="button"
                disabled={isBusy}
                onClick={handleConfirmShare}
                className="h-9 px-5 rounded-lg bg-[#10B981] hover:bg-[#059669] disabled:opacity-60 text-xs font-semibold text-white transition-colors cursor-pointer whitespace-nowrap"
              >
                {isBusy
                  ? 'Memproses...'
                  : selectedMode === 'full'
                    ? 'Share Layar'
                    : 'Tangkap & Bagikan'}
              </button>
            ) : (
              <label
                htmlFor={isBusy ? undefined : docInputId}
                className="h-9 px-5 rounded-lg bg-[#6D5CE7] hover:bg-[#5B46E5] text-xs font-semibold text-white inline-flex items-center justify-center transition-colors cursor-pointer whitespace-nowrap"
              >
                {isBusy ? 'Memproses...' : 'Pilih PDF / Word / PPT'}
              </label>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
