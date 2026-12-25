import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  Cloud,
  ExternalLink,
  HardDrive,
  Loader2,
  LogOut,
  RefreshCw,
  Trash2,
} from 'lucide-react';
import { tr, type AppLang } from '../utils/i18n';
import { formatRemainingRetention } from '../utils/recordingStorage';
import {
  DRIVE_FOLDER_NAME,
  DriveAuthError,
  TARGET_DRIVE_EMAIL,
  connectGoogleDrive,
  deleteDriveRecording,
  disconnectGoogleDrive,
  listZiiYouDriveRecordings,
  subscribeDriveAuthState,
  type DriveAccountInfo,
  type DriveRecordingFile,
} from '../utils/googleDrive';

interface GoogleDriveCardProps {
  lang: AppLang;
}

function formatBytes(bytes?: number): string {
  if (!bytes || !Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export const GoogleDriveCard: React.FC<GoogleDriveCardProps> = ({ lang }) => {
  const [connected, setConnected] = useState(false);
  const [account, setAccount] = useState<DriveAccountInfo | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [loadingFiles, setLoadingFiles] = useState(false);
  const [files, setFiles] = useState<DriveRecordingFile[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirmTargets, setConfirmTargets] = useState<DriveRecordingFile[] | null>(null);
  const [deleting, setDeleting] = useState(false);

  const loadFiles = useCallback(async () => {
    setLoadingFiles(true);
    setError(null);
    try {
      const list = await listZiiYouDriveRecordings();
      setFiles(list);
    } catch (err) {
      if (err instanceof DriveAuthError) {
        setError(err.message);
      } else {
        setError(
          err instanceof Error
            ? err.message
            : tr(lang, 'Gagal memuat daftar rekaman Google Drive.', 'Failed to load Google Drive recordings.'),
        );
      }
    } finally {
      setLoadingFiles(false);
    }
  }, [lang]);

  useEffect(() => {
    return subscribeDriveAuthState((state) => {
      setConnected(state.connected);
      setAccount(state.account);
      if (state.connected) {
        void loadFiles();
      } else {
        setFiles([]);
      }
    });
  }, [loadFiles]);

  useEffect(() => {
    if (!confirmTargets || confirmTargets.length === 0) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !deleting) {
        setConfirmTargets(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [confirmTargets, deleting]);

  const handleConnect = async () => {
    setConnecting(true);
    setError(null);
    setNotice(null);
    try {
      await connectGoogleDrive(TARGET_DRIVE_EMAIL);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : tr(lang, 'Gagal menghubungkan Google Drive.', 'Failed to connect Google Drive.'),
      );
    } finally {
      setConnecting(false);
    }
  };

  const handleDisconnect = () => {
    disconnectGoogleDrive();
    setFiles([]);
    setNotice(null);
    setError(null);
  };

  const handleConfirmDelete = async () => {
    if (!confirmTargets || confirmTargets.length === 0) return;
    setDeleting(true);
    setError(null);
    setNotice(null);
    let deletedCount = 0;
    try {
      for (const file of confirmTargets) {
        await deleteDriveRecording(file.id);
        deletedCount += 1;
      }
      setNotice(
        tr(
          lang,
          `${deletedCount} rekaman berhasil dihapus permanen dari Google Drive.`,
          `${deletedCount} recording(s) permanently deleted from Google Drive.`,
        ),
      );
      setConfirmTargets(null);
      await loadFiles();
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : tr(lang, 'Gagal menghapus rekaman dari Google Drive.', 'Failed to delete recording from Google Drive.');
      setError(
        deletedCount > 0
          ? tr(
              lang,
              `${deletedCount} file berhasil dihapus, namun berikutnya gagal: ${msg}`,
              `${deletedCount} file(s) deleted, then failed: ${msg}`,
            )
          : msg,
      );
      setConfirmTargets(null);
      if (deletedCount > 0) {
        await loadFiles();
      }
    } finally {
      setDeleting(false);
    }
  };

  const expiredFiles = files.filter((f) => f.isExpired);
  const wrongAccount =
    connected &&
    account?.emailAddress &&
    account.emailAddress.toLowerCase() !== TARGET_DRIVE_EMAIL.toLowerCase();
  const quotaPct =
    account?.quotaLimitBytes && account.quotaLimitBytes > 0 && typeof account.quotaUsageBytes === 'number'
      ? Math.min(100, Math.round((account.quotaUsageBytes / account.quotaLimitBytes) * 100))
      : null;

  return (
    <div className="rounded-xl border border-sky-200 dark:border-sky-800/70 bg-sky-50/45 dark:bg-sky-950/25 p-4 space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex items-start gap-2.5 min-w-0">
          <div className="w-8 h-8 rounded-lg bg-white dark:bg-zinc-900 border border-sky-200 dark:border-sky-800 flex items-center justify-center text-sky-600 dark:text-sky-400 shrink-0">
            <HardDrive className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
              {tr(lang, 'Penyimpanan Rekaman Google Drive (24 Jam)', 'Google Drive Recording Storage (24h)')}
            </h3>
            <p className="text-[11px] text-slate-600 dark:text-zinc-400 leading-relaxed">
              {tr(
                lang,
                `Simpan rekaman berdurasi panjang (60+ menit) langsung ke folder "${DRIVE_FOLDER_NAME}" di akun ${TARGET_DRIVE_EMAIL} tanpa mengganggu login Admin utama.`,
                `Upload long recordings (60+ min) directly into "${DRIVE_FOLDER_NAME}" on ${TARGET_DRIVE_EMAIL} without switching your main Admin login.`,
              )}
            </p>
          </div>
        </div>
        {connected && (
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => void loadFiles()}
              disabled={loadingFiles}
              className="h-7 px-2.5 rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 hover:bg-slate-50 dark:hover:bg-zinc-800 text-[11px] font-semibold text-slate-700 dark:text-zinc-200 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
            >
              {loadingFiles ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
              <span>{tr(lang, 'Muat Ulang', 'Refresh')}</span>
            </button>
            <button
              type="button"
              onClick={handleDisconnect}
              className="h-7 px-2.5 rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 hover:bg-red-50 dark:hover:bg-red-950/40 text-[11px] font-semibold text-slate-600 hover:text-red-600 dark:text-zinc-300 inline-flex items-center gap-1 cursor-pointer"
            >
              <LogOut className="w-3 h-3" />
              <span>{tr(lang, 'Putuskan', 'Disconnect')}</span>
            </button>
          </div>
        )}
      </div>

      {error && (
        <div className="p-2.5 rounded-lg bg-red-50 dark:bg-red-950/50 border border-red-200 dark:border-red-800/70 text-[11px] text-red-700 dark:text-red-300 space-y-1">
          <div className="flex items-start gap-2">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span className="break-words">{error}</span>
          </div>
          {typeof window !== 'undefined' && (
            <p className="text-[10px] text-red-600/90 dark:text-red-300/90 pl-6 break-all">
              Origin aktif: <code className="font-mono font-semibold">{window.location.origin}</code>
            </p>
          )}
        </div>
      )}

      {notice && (
        <div className="p-2.5 rounded-lg bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-800/70 text-[11px] text-emerald-700 dark:text-emerald-300 flex items-start gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
          <span>{notice}</span>
        </div>
      )}

      {!connected ? (
        <div className="rounded-lg bg-white/90 dark:bg-zinc-900/80 border border-sky-100 dark:border-sky-900/60 p-3 flex flex-wrap items-center justify-between gap-3">
          <div className="text-[11px] text-slate-600 dark:text-zinc-300 space-y-0.5 min-w-0">
            <p className="font-semibold text-slate-800 dark:text-slate-100">
              {tr(lang, 'Belum terhubung ke Google Drive', 'Not connected to Google Drive')}
            </p>
            <p>
              {tr(
                lang,
                `Pilih akun ${TARGET_DRIVE_EMAIL} saat jendela Google muncul. Izin hanya untuk file yang dibuat ZiiYou.`,
                `Choose ${TARGET_DRIVE_EMAIL} when Google prompts you. Access is limited to files created by ZiiYou.`,
              )}
            </p>
          </div>
          <button
            type="button"
            onClick={() => void handleConnect()}
            disabled={connecting}
            className="h-9 px-3.5 rounded-lg bg-white dark:bg-zinc-800 hover:bg-slate-50 dark:hover:bg-zinc-700 border border-slate-300 dark:border-zinc-600 text-xs font-semibold text-slate-800 dark:text-slate-100 inline-flex items-center gap-2 shadow-xs cursor-pointer disabled:opacity-60 shrink-0"
          >
            {connecting ? (
              <Loader2 className="w-4 h-4 animate-spin text-sky-600" />
            ) : (
              <svg className="w-4 h-4 shrink-0" viewBox="0 0 48 48" aria-hidden="true">
                <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
                <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
                <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
                <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
              </svg>
            )}
            <span>
              {connecting
                ? tr(lang, 'Menghubungkan...', 'Connecting...')
                : tr(lang, 'Hubungkan Google Drive', 'Connect Google Drive')}
            </span>
          </button>
        </div>
      ) : (
        <div className="space-y-2.5">
          <div className="rounded-lg bg-white/90 dark:bg-zinc-900/80 border border-sky-100 dark:border-sky-900/60 p-2.5 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
              <div className="flex items-center gap-2 min-w-0">
                <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                <span className="font-semibold text-slate-800 dark:text-slate-100 truncate">
                  {account?.emailAddress || tr(lang, 'Google Drive terhubung', 'Google Drive connected')}
                </span>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {account?.folderUrl && (
                  <a
                    href={account.folderUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-[11px] font-semibold text-sky-700 dark:text-sky-300 hover:underline inline-flex items-center gap-1"
                  >
                    <ExternalLink className="w-3 h-3" />
                    <span>{tr(lang, 'Buka Folder Drive', 'Open Drive Folder')}</span>
                  </a>
                )}
                {wrongAccount && (
                  <button
                    type="button"
                    onClick={() => void handleConnect()}
                    className="text-[11px] font-semibold text-amber-700 dark:text-amber-300 underline cursor-pointer"
                  >
                    {tr(lang, `Ganti ke ${TARGET_DRIVE_EMAIL}`, `Switch to ${TARGET_DRIVE_EMAIL}`)}
                  </button>
                )}
              </div>
            </div>

            {wrongAccount && (
              <p className="text-[11px] text-amber-700 dark:text-amber-300">
                {tr(
                  lang,
                  `Akun yang terhubung berbeda dari target (${TARGET_DRIVE_EMAIL}). Klik "Ganti ke ${TARGET_DRIVE_EMAIL}" jika ingin berpindah.`,
                  `Connected account differs from target (${TARGET_DRIVE_EMAIL}). Click switch if you meant to use ${TARGET_DRIVE_EMAIL}.`,
                )}
              </p>
            )}

            {quotaPct !== null && (
              <div className="space-y-1">
                <div className="flex justify-between text-[10px] text-slate-500 dark:text-zinc-400">
                  <span>{tr(lang, 'Kapasitas Google Drive', 'Google Drive Storage')}</span>
                  <span className="tabular-nums">
                    {formatBytes(account?.quotaUsageBytes)} / {formatBytes(account?.quotaLimitBytes)} ({quotaPct}%)
                  </span>
                </div>
                <div className="h-1.5 w-full rounded-full bg-slate-200 dark:bg-zinc-800 overflow-hidden">
                  <div
                    className={`h-full rounded-full ${quotaPct >= 90 ? 'bg-red-500' : 'bg-sky-500'}`}
                    style={{ width: `${quotaPct}%` }}
                  />
                </div>
              </div>
            )}
          </div>

          {expiredFiles.length > 0 && (
            <div className="rounded-lg bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/70 p-2.5 flex flex-wrap items-center justify-between gap-2">
              <div className="text-[11px] text-amber-900 dark:text-amber-200">
                <strong>{expiredFiles.length}</strong>{' '}
                {tr(
                  lang,
                  'rekaman sudah melewati batas 24 jam dan siap dihapus.',
                  'recording(s) have exceeded the 24-hour limit and are ready for removal.',
                )}
              </div>
              <button
                type="button"
                onClick={() => setConfirmTargets(expiredFiles)}
                className="h-7 px-2.5 rounded-lg bg-red-600 hover:bg-red-700 text-white text-[11px] font-semibold inline-flex items-center gap-1.5 cursor-pointer shrink-0"
              >
                <Trash2 className="w-3 h-3" />
                <span>
                  {tr(lang, `Hapus Kedaluwarsa (${expiredFiles.length})`, `Delete Expired (${expiredFiles.length})`)}
                </span>
              </button>
            </div>
          )}

          {loadingFiles ? (
            <div className="space-y-1.5">
              <div className="h-11 rounded-lg bg-white/70 dark:bg-zinc-900/60 animate-pulse" />
              <div className="h-11 rounded-lg bg-white/70 dark:bg-zinc-900/60 animate-pulse" />
            </div>
          ) : files.length === 0 ? (
            <div className="rounded-lg bg-white/80 dark:bg-zinc-900/60 border border-dashed border-slate-300 dark:border-zinc-700 p-4 text-center text-[11px] text-slate-500 dark:text-zinc-400">
              <Cloud className="w-4 h-4 mx-auto mb-1 text-slate-400" />
              {tr(
                lang,
                'Belum ada rekaman ZiiYou di Google Drive. Gunakan tombol "Simpan ke Google Drive" pada menu Hasil Rekaman.',
                'No ZiiYou recordings in Google Drive yet. Use "Save to Google Drive" in the Recordings menu.',
              )}
            </div>
          ) : (
            <div className="space-y-1.5 max-h-60 overflow-y-auto pr-0.5">
              {files.map((file) => (
                <div
                  key={file.id}
                  className={`rounded-lg border p-2.5 flex items-center justify-between gap-2 text-[11px] ${
                    file.isExpired
                      ? 'bg-red-50/70 dark:bg-red-950/30 border-red-200 dark:border-red-900/70'
                      : 'bg-white/90 dark:bg-zinc-900/80 border-slate-200 dark:border-zinc-800'
                  }`}
                >
                  <div className="min-w-0 space-y-0.5">
                    <p className="font-semibold text-slate-800 dark:text-slate-100 truncate">{file.name}</p>
                    <div className="flex flex-wrap items-center gap-2 text-[10px] text-slate-500 dark:text-zinc-400">
                      <span className="tabular-nums">{formatBytes(file.sizeBytes)}</span>
                      <span aria-hidden="true">·</span>
                      <span
                        className={`inline-flex items-center gap-1 font-semibold ${
                          file.isExpired ? 'text-red-600 dark:text-red-400' : 'text-amber-700 dark:text-amber-300'
                        }`}
                      >
                        <Clock className="w-3 h-3" />
                        {file.isExpired
                          ? tr(lang, 'Kedaluwarsa (≥24 jam)', 'Expired (≥24h)')
                          : formatRemainingRetention(file.expiresAtMs, Date.now(), lang)}
                      </span>
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <a
                      href={file.webViewLink}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="h-7 px-2 rounded-md border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 hover:bg-slate-50 dark:hover:bg-zinc-800 text-slate-700 dark:text-zinc-200 inline-flex items-center gap-1 text-[10px] font-semibold"
                    >
                      <ExternalLink className="w-3 h-3" />
                      <span>{tr(lang, 'Buka', 'Open')}</span>
                    </a>
                    <button
                      type="button"
                      onClick={() => setConfirmTargets([file])}
                      aria-label={tr(lang, 'Hapus dari Google Drive', 'Delete from Google Drive')}
                      className="h-7 w-7 rounded-md border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 hover:bg-red-50 dark:hover:bg-red-950/60 text-slate-500 hover:text-red-600 inline-flex items-center justify-center cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Explicit confirmation dialog before deleting any Google Drive file */}
      {confirmTargets && confirmTargets.length > 0 && (
        <div
          className="fixed inset-0 z-[120] bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          onClick={() => {
            if (!deleting) setConfirmTargets(null);
          }}
        >
          <div
            className="w-full max-w-md rounded-2xl bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 shadow-2xl p-5 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="space-y-1">
              <h4 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                {tr(
                  lang,
                  `Hapus ${confirmTargets.length} rekaman dari Google Drive?`,
                  `Delete ${confirmTargets.length} recording(s) from Google Drive?`,
                )}
              </h4>
              <p className="text-xs text-slate-600 dark:text-zinc-400 leading-relaxed">
                {tr(
                  lang,
                  'Tindakan ini akan menghapus file berikut secara permanen dari Google Drive dan tidak bisa dibatalkan.',
                  'This will permanently delete the following file(s) from Google Drive and cannot be undone.',
                )}
              </p>
            </div>
            <ul className="max-h-36 overflow-y-auto rounded-lg bg-slate-50 dark:bg-zinc-950 border border-slate-200 dark:border-zinc-800 p-2.5 space-y-1 text-[11px] text-slate-700 dark:text-zinc-200">
              {confirmTargets.map((f) => (
                <li key={f.id} className="truncate font-mono">
                  • {f.name} ({formatBytes(f.sizeBytes)})
                </li>
              ))}
            </ul>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmTargets(null)}
                disabled={deleting}
                className="h-9 px-3.5 rounded-lg border border-slate-300 dark:border-zinc-700 text-xs font-semibold text-slate-700 dark:text-zinc-200 hover:bg-slate-50 dark:hover:bg-zinc-800 cursor-pointer"
              >
                {tr(lang, 'Batal', 'Cancel')}
              </button>
              <button
                type="button"
                onClick={() => void handleConfirmDelete()}
                disabled={deleting}
                className="h-9 px-3.5 rounded-lg bg-red-600 hover:bg-red-700 disabled:opacity-60 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
              >
                {deleting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>{tr(lang, 'Hapus Permanen', 'Delete Permanently')}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
