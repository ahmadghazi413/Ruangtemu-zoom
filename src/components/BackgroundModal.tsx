import React, { useEffect, useId, useState } from 'react';
import { X, Sparkles, Ban, ImagePlus, Check, Loader2, FlipHorizontal2, RectangleHorizontal } from 'lucide-react';
import type { CameraAspectRatio, VirtualBgMode, VirtualBgPreset } from '../types';
import { type AppLang, tr } from '../utils/i18n';

export const VIRTUAL_BG_PRESETS: VirtualBgPreset[] = [
  {
    id: 'office-minimal',
    label: 'Kantor Minimalis',
    dataUrl: `data:image/svg+xml;utf8,${encodeURIComponent(
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1280 720">
        <defs>
          <linearGradient id="wall" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stop-color="#E5E9F0"/>
            <stop offset="55%" stop-color="#D8DEE9"/>
            <stop offset="100%" stop-color="#CBD5E1"/>
          </linearGradient>
          <linearGradient id="win" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="#DBEAFE"/>
            <stop offset="100%" stop-color="#93C5FD"/>
          </linearGradient>
        </defs>
        <rect width="1280" height="720" fill="url(#wall)"/>
        <rect x="0" y="540" width="1280" height="180" fill="#B6C0CE"/>
        <rect x="860" y="70" width="320" height="400" rx="12" fill="url(#win)" stroke="#94A3B8" stroke-width="10"/>
        <line x1="1020" y1="70" x2="1020" y2="470" stroke="#94A3B8" stroke-width="8"/>
        <line x1="860" y1="270" x2="1180" y2="270" stroke="#94A3B8" stroke-width="8"/>
        <rect x="90" y="130" width="240" height="300" rx="8" fill="#F8FAFC" stroke="#CBD5E1" stroke-width="8"/>
        <circle cx="210" cy="280" r="65" fill="#0E72ED" fill-opacity="0.18"/>
        <rect x="130" y="500" width="520" height="45" rx="6" fill="#64748B"/>
      </svg>`,
    )}`,
  },
  {
    id: 'studio-blue',
    label: 'Studio Biru',
    dataUrl: `data:image/svg+xml;utf8,${encodeURIComponent(
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1280 720">
        <defs>
          <radialGradient id="g1" cx="25%" cy="20%" r="75%">
            <stop offset="0%" stop-color="#1D4ED8"/>
            <stop offset="55%" stop-color="#0F172A"/>
            <stop offset="100%" stop-color="#090D16"/>
          </radialGradient>
        </defs>
        <rect width="1280" height="720" fill="url(#g1)"/>
        <circle cx="1050" cy="140" r="240" fill="#3B82F6" fill-opacity="0.16"/>
        <circle cx="200" cy="580" r="260" fill="#10B981" fill-opacity="0.12"/>
        <rect x="80" y="60" width="1120" height="600" rx="28" fill="none" stroke="#FFFFFF" stroke-opacity="0.06" stroke-width="2"/>
      </svg>`,
    )}`,
  },
  {
    id: 'warm-lounge',
    label: 'Ruang Hangat',
    dataUrl: `data:image/svg+xml;utf8,${encodeURIComponent(
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1280 720">
        <defs>
          <linearGradient id="warm" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stop-color="#292524"/>
            <stop offset="55%" stop-color="#1C1917"/>
            <stop offset="100%" stop-color="#0C0A09"/>
          </linearGradient>
        </defs>
        <rect width="1280" height="720" fill="url(#warm)"/>
        <circle cx="960" cy="210" r="220" fill="#F59E0B" fill-opacity="0.14"/>
        <circle cx="320" cy="480" r="260" fill="#EA580C" fill-opacity="0.1"/>
        <rect x="120" y="90" width="18" height="540" rx="9" fill="#78716C" fill-opacity="0.22"/>
        <rect x="170" y="90" width="18" height="540" rx="9" fill="#78716C" fill-opacity="0.22"/>
        <rect x="220" y="90" width="18" height="540" rx="9" fill="#78716C" fill-opacity="0.22"/>
      </svg>`,
    )}`,
  },
];

interface BackgroundModalProps {
  open: boolean;
  onClose: () => void;
  bgMode: VirtualBgMode;
  blurAmount: number;
  bgImageUrl: string | null;
  bgMirror: boolean;
  mirrorSelfView: boolean;
  customBgImages: string[];
  bgLoading: boolean;
  bgError: string | null;
  onSelectNone: () => void;
  onSelectBlur: () => void;
  onBlurAmountChange: (value: number) => void;
  onSelectImage: (url: string) => void;
  onToggleBgMirror: () => void;
  onToggleMirrorSelfView: () => void;
  onUploadBgFile: (file: File) => Promise<void> | void;
  isPcDevice?: boolean;
  cameraAspect?: CameraAspectRatio;
  onChangeCameraAspect?: (ratio: CameraAspectRatio) => void;
  lang?: AppLang;
}

export const BackgroundModal: React.FC<BackgroundModalProps> = ({
  open,
  onClose,
  bgMode,
  blurAmount,
  bgImageUrl,
  bgMirror,
  mirrorSelfView,
  customBgImages,
  bgLoading,
  bgError,
  onSelectNone,
  onSelectBlur,
  onBlurAmountChange,
  onSelectImage,
  onToggleBgMirror,
  onToggleMirrorSelfView,
  onUploadBgFile,
  isPcDevice = false,
  cameraAspect = '16:9',
  onChangeCameraAspect,
  lang = 'id',
}) => {
  const fileInputId = useId();
  const [uploadBusy, setUploadBusy] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setUploadError(null);
    setUploadBusy(true);
    try {
      await onUploadBgFile(file);
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : tr(lang, 'Gagal memuat gambar latar.', 'Failed to load background image.'));
    } finally {
      setUploadBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/55 backdrop-blur-xs flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="bg-dialog-title"
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg max-h-[92dvh] overflow-y-auto rounded-2xl bg-white dark:bg-[#141720] border border-slate-200 dark:border-slate-800 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <input
          id={fileInputId}
          type="file"
          accept="image/*"
          onChange={handleFileChange}
          className="sr-only"
        />

        <div className="sticky top-0 z-10 px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-[#141720] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Sparkles className="w-4 h-4 text-[#6D5CE7]" />
            <h2 id="bg-dialog-title" className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              {tr(lang, 'Latar Belakang Video', 'Video Background')}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={tr(lang, 'Tutup', 'Close')}
            className="w-7 h-7 rounded-md text-slate-400 hover:text-slate-800 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center justify-center transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          {bgLoading && (
            <div className="p-2.5 rounded-lg bg-violet-50 dark:bg-violet-950/40 border border-violet-200 dark:border-violet-800 text-xs text-slate-800 dark:text-slate-200 flex items-center gap-2">
              <Loader2 className="w-4 h-4 text-[#6D5CE7] animate-spin shrink-0" />
              <span>{tr(lang, 'Memuat deteksi latar kamera (pertama kali butuh beberapa detik)...', 'Loading background segmentation (first time takes a few seconds)...')}</span>
            </div>
          )}

          {(bgError || uploadError) && (
            <div className="p-2.5 rounded-lg bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-800 text-xs text-red-700 dark:text-red-300">
              {uploadError || bgError}
            </div>
          )}

          {/* Primary options: None, Blur, Upload */}
          <div className="grid grid-cols-3 gap-2.5">
            <button
              type="button"
              onClick={onSelectNone}
              className={`rounded-xl p-3 border text-left transition-colors cursor-pointer flex flex-col items-center justify-center gap-2 aspect-[4/3] ${
                bgMode === 'none'
                  ? 'bg-violet-50 dark:bg-violet-950/40 border-[#6D5CE7] ring-1 ring-[#6D5CE7]'
                  : 'bg-slate-50 dark:bg-slate-900 border-slate-200 dark:border-slate-700 hover:border-slate-300 dark:hover:border-slate-600'
              }`}
            >
              <Ban className="w-6 h-6 text-slate-500 dark:text-slate-400" />
              <span className="text-xs font-medium text-slate-900 dark:text-slate-100">{tr(lang, 'Tanpa Efek', 'None')}</span>
            </button>

            <button
              type="button"
              onClick={onSelectBlur}
              className={`rounded-xl p-3 border text-left transition-colors cursor-pointer flex flex-col items-center justify-center gap-2 aspect-[4/3] ${
                bgMode === 'blur'
                  ? 'bg-violet-50 dark:bg-violet-950/40 border-[#6D5CE7] ring-1 ring-[#6D5CE7]'
                  : 'bg-slate-50 dark:bg-slate-900 border-slate-200 dark:border-slate-700 hover:border-slate-300 dark:hover:border-slate-600'
              }`}
            >
              <Sparkles className="w-6 h-6 text-[#6D5CE7]" />
              <span className="text-xs font-medium text-slate-900 dark:text-slate-100">{tr(lang, 'Blur Latar', 'Blur')}</span>
            </button>

            <label
              htmlFor={fileInputId}
              className="rounded-xl p-3 border border-dashed border-slate-300 dark:border-slate-700 hover:border-[#10B981] bg-slate-50 dark:bg-slate-900 hover:bg-teal-50/50 dark:hover:bg-teal-950/30 transition-colors cursor-pointer flex flex-col items-center justify-center gap-2 aspect-[4/3] text-center"
            >
              {uploadBusy ? (
                <Loader2 className="w-6 h-6 text-[#6D5CE7] animate-spin" />
              ) : (
                <ImagePlus className="w-6 h-6 text-[#10B981]" />
              )}
              <span className="text-xs font-medium text-slate-900 dark:text-slate-100">
                {uploadBusy ? tr(lang, 'Memuat...', 'Loading...') : tr(lang, 'Upload Foto', 'Upload Photo')}
              </span>
            </label>
          </div>

          {/* Blur intensity slider */}
          {bgMode === 'blur' && (
            <div className="rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 p-3.5 space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-slate-800 dark:text-slate-200">{tr(lang, 'Tingkat Blur', 'Blur Intensity')}</span>
                <span className="font-mono text-slate-500 dark:text-slate-400 tabular-nums">{blurAmount}px</span>
              </div>
              <input
                type="range"
                min={6}
                max={26}
                step={2}
                value={blurAmount}
                onChange={(e) => onBlurAmountChange(Number(e.target.value))}
                className="w-full accent-[#6D5CE7] cursor-pointer"
              />
            </div>
          )}

          {/* Mirror Controls */}
          <div className="rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 divide-y divide-slate-200 dark:divide-slate-800">
            <button
              type="button"
              role="switch"
              aria-checked={bgMirror}
              disabled={bgMode !== 'image'}
              onClick={onToggleBgMirror}
              className="w-full p-3 flex items-center justify-between gap-3 text-left disabled:opacity-45 cursor-pointer disabled:cursor-not-allowed"
            >
              <div className="flex items-start gap-2.5 min-w-0">
                <FlipHorizontal2 className="w-4 h-4 text-[#6D5CE7] shrink-0 mt-0.5" />
                <div className="min-w-0">
                  <p className="text-xs font-medium text-slate-900 dark:text-slate-100">{tr(lang, 'Mirror Gambar Latar', 'Mirror Background Image')}</p>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    {tr(lang, 'Balik kiri-kanan gambar latar (jika gambar atau tulisan terbalik).', 'Flip background horizontally if image or text appears reversed.')}
                  </p>
                </div>
              </div>
              <span
                className={`w-9 h-5 rounded-full p-0.5 transition-colors shrink-0 ${
                  bgMirror && bgMode === 'image' ? 'bg-[#6D5CE7]' : 'bg-slate-300 dark:bg-slate-700'
                }`}
              >
                <span
                  className={`block w-4 h-4 rounded-full bg-white shadow-xs transition-transform ${
                    bgMirror && bgMode === 'image' ? 'translate-x-4' : 'translate-x-0'
                  }`}
                />
              </span>
            </button>

            <button
              type="button"
              role="switch"
              aria-checked={mirrorSelfView}
              onClick={onToggleMirrorSelfView}
              className="w-full p-3 flex items-center justify-between gap-3 text-left cursor-pointer"
            >
              <div className="flex items-start gap-2.5 min-w-0">
                <FlipHorizontal2 className="w-4 h-4 text-[#10B981] shrink-0 mt-0.5" />
                <div className="min-w-0">
                  <p className="text-xs font-medium text-slate-900 dark:text-slate-100">{tr(lang, 'Cerminkan Pratinjau Saya', 'Mirror Self Preview')}</p>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    {tr(lang, 'Matikan agar tulisan pada latar Anda terbaca normal sama seperti di layar penonton.', 'Turn off so text on your background reads normally as viewers see it.')}
                  </p>
                </div>
              </div>
              <span
                className={`w-9 h-5 rounded-full p-0.5 transition-colors shrink-0 ${
                  mirrorSelfView ? 'bg-[#10B981]' : 'bg-slate-300 dark:bg-slate-700'
                }`}
              >
                <span
                  className={`block w-4 h-4 rounded-full bg-white shadow-xs transition-transform ${
                    mirrorSelfView ? 'translate-x-4' : 'translate-x-0'
                  }`}
                />
              </span>
            </button>

            {isPcDevice && onChangeCameraAspect && (
              <div className="p-3 flex items-center justify-between gap-3">
                <div className="flex items-start gap-2.5 min-w-0">
                  <RectangleHorizontal className="w-4 h-4 text-[#6D5CE7] shrink-0 mt-0.5" />
                  <div className="min-w-0">
                    <p className="text-xs font-medium text-slate-900 dark:text-slate-100">{tr(lang, 'Rasio Kamera (PC)', 'Camera Ratio (PC)')}</p>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      {tr(lang, 'Tampilan tetap 16:9. Jika pilih 4:3, sisi kiri-kanan berisi bilah hitam tanpa tertarik.', 'Frame stays 16:9. Choosing 4:3 adds black pillarbox bars without stretching.')}
                    </p>
                  </div>
                </div>
                <div className="inline-flex items-center rounded-lg bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 p-0.5 shrink-0">
                  {(['16:9', '4:3'] as const).map((ratio) => {
                    const active = cameraAspect === ratio;
                    return (
                      <button
                        key={ratio}
                        type="button"
                        onClick={() => onChangeCameraAspect(ratio)}
                        className={`h-7 px-2.5 rounded-md text-xs font-semibold transition-colors cursor-pointer ${
                          active
                            ? 'bg-[#6D5CE7] text-white shadow-2xs'
                            : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                        }`}
                      >
                        {ratio}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          {/* Custom uploaded backgrounds */}
          {customBgImages.length > 0 && (
            <div className="space-y-2">
              <p className="text-xs font-medium text-slate-700 dark:text-slate-300">{tr(lang, 'Gambar Anda', 'Your Images')}</p>
              <div className="grid grid-cols-3 gap-2.5">
                {customBgImages.map((url, idx) => {
                  const selected = bgMode === 'image' && bgImageUrl === url;
                  return (
                    <button
                      key={`${idx}-${url.slice(0, 24)}`}
                      type="button"
                      onClick={() => onSelectImage(url)}
                      className={`relative aspect-video rounded-lg overflow-hidden border transition-all cursor-pointer ${
                        selected
                          ? 'border-[#6D5CE7] ring-2 ring-[#6D5CE7]'
                          : 'border-slate-200 dark:border-slate-700 hover:border-slate-400'
                      }`}
                    >
                      <img
                        src={url}
                        alt={`${tr(lang, 'Latar kustom', 'Custom background')} ${idx + 1}`}
                        className={`w-full h-full object-cover ${bgMirror ? 'scale-x-[-1]' : ''}`}
                      />
                      {selected && (
                        <span className="absolute top-1.5 right-1.5 w-5 h-5 rounded-full bg-[#6D5CE7] text-white flex items-center justify-center">
                          <Check className="w-3 h-3" />
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Built-in virtual background presets */}
          <div className="space-y-2">
            <p className="text-xs font-medium text-slate-700 dark:text-slate-300">{tr(lang, 'Latar Bawaan', 'Built-in Backgrounds')}</p>
            <div className="grid grid-cols-3 gap-2.5">
              {VIRTUAL_BG_PRESETS.map((preset) => {
                const selected = bgMode === 'image' && bgImageUrl === preset.dataUrl;
                const presetLabel =
                  preset.id === 'office-minimal'
                    ? tr(lang, 'Kantor Minimalis', 'Minimal Office')
                    : preset.id === 'studio-blue'
                      ? tr(lang, 'Studio Biru', 'Blue Studio')
                      : preset.id === 'warm-lounge'
                        ? tr(lang, 'Ruang Hangat', 'Warm Lounge')
                        : preset.label;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => onSelectImage(preset.dataUrl)}
                    className={`group relative aspect-video rounded-lg overflow-hidden border transition-all cursor-pointer ${
                      selected
                        ? 'border-[#6D5CE7] ring-2 ring-[#6D5CE7]'
                        : 'border-slate-200 dark:border-slate-700 hover:border-slate-400'
                    }`}
                  >
                    <img
                      src={preset.dataUrl}
                      alt={presetLabel}
                      className="w-full h-full object-cover"
                    />
                    <span className="absolute inset-x-0 bottom-0 px-1.5 py-0.5 bg-slate-900/75 text-[10px] text-white truncate">
                      {presetLabel}
                    </span>
                    {selected && (
                      <span className="absolute top-1.5 right-1.5 w-5 h-5 rounded-full bg-[#6D5CE7] text-white flex items-center justify-center">
                        <Check className="w-3 h-3" />
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        <div className="px-5 py-3 border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/80 flex items-center justify-between gap-3">
          <p className="text-[11px] text-slate-500 dark:text-slate-400">
            {tr(lang, 'Aktifkan kamera agar efek latar terlihat.', 'Turn on camera to preview background effects.')}
          </p>
          <button
            type="button"
            onClick={onClose}
            className="h-8 px-4 rounded-lg bg-[#6D5CE7] hover:bg-[#5B46E5] text-xs font-semibold text-white transition-colors cursor-pointer"
          >
            {tr(lang, 'Selesai', 'Done')}
          </button>
        </div>
      </div>
    </div>
  );
};
