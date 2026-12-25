import React, { useState, useEffect } from 'react';
import {
  X,
  Shield,
  Eye,
  Users,
  RefreshCw,
  Activity,
  Server,
  Cpu,
  Sparkles,
  CheckCircle2,
  Globe,
  ArrowRight,
  Save,
  Network,
  Check,
  Loader2,
  Play,
  HelpCircle,
  Layers,
  EyeOff,
  BarChart3,
  TrendingUp,
  UserCheck,
  Search,
  Calendar,
  Megaphone,
  Link2,
  Maximize2,
  PanelTop,
  Download,
  Monitor,
  Smartphone,
  Upload,
  Trash2,
  AlertCircle,
} from 'lucide-react';
import type {
  AppDownloadsConfig,
  DomainTransitionConfig,
  MediaHealthStatus,
  MeetingRecord,
  SfuConfig,
  SiteAnnouncementConfig,
  TurnConfig,
  UserProfileRecord,
} from '../types';
import {
  auth,
  DEFAULT_APP_DOWNLOADS,
  DEFAULT_DOMAIN_TRANSITION,
  DEFAULT_SITE_ANNOUNCEMENT,
  deleteInstallerFromFirebaseStorage,
  fetchAllActiveMeetings,
  fetchAnalyticsMeetings,
  fetchAnalyticsUsers,
  fetchAppDownloadsConfig,
  fetchDomainTransitionConfig,
  fetchSfuServerConfig,
  fetchSiteAnnouncementConfig,
  fetchTurnServerConfig,
  fetchWebVisitsSummaryFromFirestore,
  isFirebaseStorageUrl,
  saveAppDownloadsConfig,
  saveDomainTransitionConfig,
  saveSfuServerConfig,
  saveSiteAnnouncementConfig,
  saveTurnServerConfig,
  saveWebVisitBaselineInFirestore,
  uploadInstallerToFirebaseStorage,
  type WebVisitsSummary,
} from '../firebase';
import type { DomainTransitionPreviewMode } from './DomainTransitionOverlay';
import { ZiiYouLogo } from './ZiiYouLogo';
import { getInitials } from '../utils/audio';
import { type AppLang, getDateLocale, tr } from '../utils/i18n';
import { GoogleDriveCard } from './GoogleDriveCard';

interface AdminModalProps {
  open: boolean;
  onClose: () => void;
  onSpectateRoom: (roomCode: string, passcode?: string) => void;
  onTransitionSaved?: (config: DomainTransitionConfig) => void;
  onPreviewTransition?: (mode: DomainTransitionPreviewMode, draftConfig: DomainTransitionConfig) => void;
  onAnnouncementSaved?: (config: SiteAnnouncementConfig) => void;
  onPreviewAnnouncement?: (draftConfig: SiteAnnouncementConfig) => void;
  onDownloadsSaved?: (config: AppDownloadsConfig) => void;
  onMediaHealthChange?: (hasIssue: boolean) => void;
  lang?: AppLang;
}

interface ServerStatsData {
  totalConnectedSockets: number;
  activeRoomsCount: number;
  currentBandwidthMbps: number;
  currentBandwidthOutMbps: number;
  currentBandwidthInMbps: number;
  totalBytesSentMB: number;
  maxCapacityGbps: number;
  maxCapacityMbps: number;
  architecture: string;
  loadStatus: string;
}

const TURN_CONFIG_KEY = 'rapatonline_custom_turn_config';

export function getCustomTurnConfig(): TurnConfig | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = localStorage.getItem(TURN_CONFIG_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as TurnConfig;
    if (parsed && parsed.url) return parsed;
  } catch {
    // ignore
  }
  return null;
}

function toMonthKey(ms: number): string {
  const d = new Date(ms);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
}

function formatMonthShort(key: string, lang: AppLang = 'id'): string {
  const [y, m] = key.split('-').map(Number);
  if (!y || !m) return key;
  try {
    return new Intl.DateTimeFormat(getDateLocale(lang), { month: 'short', year: '2-digit' }).format(
      new Date(y, m - 1, 1),
    );
  } catch {
    return key;
  }
}

function formatMonthLong(key: string, lang: AppLang = 'id'): string {
  const [y, m] = key.split('-').map(Number);
  if (!y || !m) return key;
  try {
    return new Intl.DateTimeFormat(getDateLocale(lang), { month: 'long', year: 'numeric' }).format(
      new Date(y, m - 1, 1),
    );
  } catch {
    return key;
  }
}

function formatShortDate(ms: number, lang: AppLang = 'id'): string {
  if (!ms || ms <= 0) return '—';
  try {
    return new Intl.DateTimeFormat(getDateLocale(lang), {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
    }).format(new Date(ms));
  } catch {
    return '—';
  }
}

export const AdminModal: React.FC<AdminModalProps> = ({
  open,
  onClose,
  onSpectateRoom,
  onTransitionSaved,
  onPreviewTransition,
  onAnnouncementSaved,
  onPreviewAnnouncement,
  onDownloadsSaved,
  onMediaHealthChange,
  lang = 'id',
}) => {
  const [activeTab, setActiveTab] = useState<'analytics' | 'announcement' | 'downloads' | 'settings'>('analytics');
  const [meetings, setMeetings] = useState<MeetingRecord[]>([]);
  const [analyticsMeetings, setAnalyticsMeetings] = useState<MeetingRecord[]>([]);
  const [analyticsUsers, setAnalyticsUsers] = useState<UserProfileRecord[]>([]);
  const [analyticsError, setAnalyticsError] = useState<string | null>(null);
  const [serverAnalyticsBusy, setServerAnalyticsBusy] = useState(false);
  const [serverAnalyticsNotice, setServerAnalyticsNotice] = useState<{
    type: 'ok' | 'error';
    text: string;
  } | null>(null);
  const [serverAnalyticsUpdatedAt, setServerAnalyticsUpdatedAt] = useState(0);
  const [webVisits, setWebVisits] = useState<WebVisitsSummary | null>(null);
  const [webVisitsFallbackNote, setWebVisitsFallbackNote] = useState(false);
  const [baselineInput, setBaselineInput] = useState('');
  const [baselineNoteInput, setBaselineNoteInput] = useState('');
  const [baselineSaving, setBaselineSaving] = useState(false);
  const importAnalyticsInputRef = React.useRef<HTMLInputElement | null>(null);
  const [chartMetric, setChartMetric] = useState<'meetings' | 'participants' | 'users'>('meetings');
  const [selectedYear, setSelectedYear] = useState<'recent12' | string>('recent12');
  const [userSearch, setUserSearch] = useState('');
  const [userAvatarFailed, setUserAvatarFailed] = useState<Record<string, boolean>>({});
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [bandwidthMbps, setBandwidthMbps] = useState(0.25);
  const [serverStats, setServerStats] = useState<ServerStatsData | null>(null);
  const [transitionConfig, setTransitionConfig] = useState<DomainTransitionConfig>(DEFAULT_DOMAIN_TRANSITION);
  const [transitionSaving, setTransitionSaving] = useState(false);
  const [transitionFeedback, setTransitionFeedback] = useState<string | null>(null);

  // App Downloads state (direct file upload or external link)
  const [downloadsConfig, setDownloadsConfig] = useState<AppDownloadsConfig>(DEFAULT_APP_DOWNLOADS);
  const downloadsDirtyRef = React.useRef(false);
  const transitionDirtyRef = React.useRef(false);
  const [downloadsSaving, setDownloadsSaving] = useState(false);
  const [downloadsFeedback, setDownloadsFeedback] = useState<{
    tone: 'success' | 'warning' | 'error';
    message: string;
  } | null>(null);
  const [installerStatus, setInstallerStatus] = useState<{
    windows: {
      exists: boolean;
      permanent?: boolean;
      fileName: string;
      sizeLabel: string;
      version: string;
      uploadedAt: number;
      downloadPath: string;
    };
    android: {
      exists: boolean;
      permanent?: boolean;
      fileName: string;
      sizeLabel: string;
      version: string;
      uploadedAt: number;
      downloadPath: string;
    };
  }>({
    windows: {
      exists: false,
      permanent: false,
      fileName: '',
      sizeLabel: '',
      version: 'v1.0.0',
      uploadedAt: 0,
      downloadPath: '',
    },
    android: {
      exists: false,
      permanent: false,
      fileName: '',
      sizeLabel: '',
      version: 'v1.0.0',
      uploadedAt: 0,
      downloadPath: '',
    },
  });
  const [uploadingPlatform, setUploadingPlatform] = useState<'windows' | 'android' | null>(null);
  const [uploadProgress, setUploadProgress] = useState(0);

  const loadInstallerStatus = async () => {
    try {
      const res = await fetch('/api/installers/status');
      const data = await res.json();
      if (data && data.windows && data.android) {
        setInstallerStatus({ windows: data.windows, android: data.android });
      }
    } catch {
      // ignore
    }
  };

  const normalizeDownloadUrl = (raw?: string | null): string => {
    const trimmed = (raw || '').trim();
    if (!trimmed) return '';
    if (trimmed.startsWith('/api/')) return trimmed;
    if (/^https?:\/\//i.test(trimmed)) return trimmed;
    if (/^[a-zA-Z0-9][a-zA-Z0-9.-]*\.[a-zA-Z]{2,}([/?#].*)?$/.test(trimmed)) {
      return `https://${trimmed}`;
    }
    throw new Error(
      tr(
        lang,
        `Format link download tidak valid: "${trimmed}". Gunakan https://... atau nama domain yang valid.`,
        `Invalid download link format: "${trimmed}". Use https://... or a valid domain.`,
      ),
    );
  };

  const isExternalDownloadUrl = (url?: string | null) =>
    Boolean(
      url &&
        !isFirebaseStorageUrl(url) &&
        (/^https?:\/\/.+/i.test(url.trim()) ||
          /^[a-zA-Z0-9][a-zA-Z0-9.-]*\.[a-zA-Z]{2,}([/?#].*)?$/.test(url.trim())),
    );

  const buildSyncedDownloadsConfig = (
    base: AppDownloadsConfig,
    status: typeof installerStatus,
    overrides?: Partial<AppDownloadsConfig>,
  ): AppDownloadsConfig => {
    const normWin = normalizeDownloadUrl(base.windowsUrl);
    const normAnd = normalizeDownloadUrl(base.androidUrl);
    const winCloud = isFirebaseStorageUrl(normWin);
    const winExternal = isExternalDownloadUrl(normWin);
    const andCloud = isFirebaseStorageUrl(normAnd);
    const andExternal = isExternalDownloadUrl(normAnd);
    return {
      ...base,
      windowsUrl:
        winCloud || winExternal
          ? normWin
          : status.windows.exists
            ? '/api/installers/windows/download'
            : '',
      windowsFileSize:
        winCloud || winExternal
          ? base.windowsFileSize
          : status.windows.exists
            ? status.windows.sizeLabel
            : '',
      androidUrl:
        andCloud || andExternal
          ? normAnd
          : status.android.exists
            ? '/api/installers/android/download'
            : '',
      androidFileSize:
        andCloud || andExternal
          ? base.androidFileSize
          : status.android.exists
            ? status.android.sizeLabel
            : '',
      ...overrides,
    };
  };

  const handleSaveDownloads = async () => {
    setDownloadsSaving(true);
    setDownloadsFeedback(null);
    try {
      const synced = buildSyncedDownloadsConfig(downloadsConfig, installerStatus);
      const saved = await saveAppDownloadsConfig(synced);
      downloadsDirtyRef.current = false;
      setDownloadsConfig(saved);
      onDownloadsSaved?.(saved);
      setDownloadsFeedback({
        tone: 'success',
        message: tr(
          lang,
          'Konfigurasi unduhan aplikasi berhasil disimpan!',
          'App downloads configuration successfully saved!',
        ),
      });
    } catch (err) {
      setDownloadsFeedback({
        tone: 'error',
        message:
          err instanceof Error
            ? err.message
            : tr(lang, 'Gagal menyimpan konfigurasi.', 'Failed to save configuration.'),
      });
    } finally {
      setDownloadsSaving(false);
    }
  };

  const hasValidInstallerMagicBytes = async (
    platform: 'windows' | 'android',
    file: File,
  ): Promise<boolean> => {
    try {
      const buf = new Uint8Array(await file.slice(0, 4).arrayBuffer());
      if (buf.length < 2) return false;
      if (platform === 'windows') {
        return buf[0] === 0x4d && buf[1] === 0x5a; // MZ
      }
      return buf[0] === 0x50 && buf[1] === 0x4b; // PK
    } catch {
      return false;
    }
  };

  const handleUploadInstaller = async (platform: 'windows' | 'android', file: File) => {
    const requiredExt = platform === 'windows' ? '.exe' : '.apk';
    if (!file.name.toLowerCase().endsWith(requiredExt)) {
      setDownloadsFeedback({
        tone: 'error',
        message:
          platform === 'windows'
            ? tr(
                lang,
                'Hanya file berekstensi .exe yang diperbolehkan untuk Windows.',
                'Only .exe files are allowed for Windows.',
              )
            : tr(
                lang,
                'Hanya file berekstensi .apk yang diperbolehkan untuk Android.',
                'Only .apk files are allowed for Android.',
              ),
      });
      return;
    }
    if (file.size > 250 * 1024 * 1024) {
      setDownloadsFeedback({
        tone: 'error',
        message: tr(lang, 'Ukuran file maksimal 250 MB.', 'Maximum file size is 250 MB.'),
      });
      return;
    }
    const validSignature = await hasValidInstallerMagicBytes(platform, file);
    if (!validSignature) {
      setDownloadsFeedback({
        tone: 'error',
        message:
          platform === 'windows'
            ? tr(
                lang,
                'Isi file tidak sesuai format executable Windows (.exe).',
                'File content is not a valid Windows executable (.exe).',
              )
            : tr(
                lang,
                'Isi file tidak sesuai format paket Android (.apk).',
                'File content is not a valid Android package (.apk).',
              ),
      });
      return;
    }

    setUploadingPlatform(platform);
    setUploadProgress(0);
    setDownloadsFeedback(null);

    try {
      const token = await auth.currentUser?.getIdToken();
      if (!token) {
        throw new Error(tr(lang, 'Sesi login Admin tidak ditemukan.', 'Admin login session not found.'));
      }
      const version =
        platform === 'windows'
          ? downloadsConfig.windowsVersion.trim() || 'v1.0.0'
          : downloadsConfig.androidVersion.trim() || 'v1.0.0';

      // 1. Try permanent Firebase Storage upload first (survives every republish & restart)
      let storageErrorMessage = '';
      try {
        const uploaded = await uploadInstallerToFirebaseStorage(platform, file, setUploadProgress);
        const overrides: Partial<AppDownloadsConfig> =
          platform === 'windows'
            ? {
                windowsUrl: uploaded.downloadUrl,
                windowsFileSize: uploaded.sizeLabel,
                windowsVersion: version,
              }
            : {
                androidUrl: uploaded.downloadUrl,
                androidFileSize: uploaded.sizeLabel,
                androidVersion: version,
              };
        const nextCfg = buildSyncedDownloadsConfig(downloadsConfig, installerStatus, overrides);
        const saved = await saveAppDownloadsConfig(nextCfg);
        downloadsDirtyRef.current = false;
        setDownloadsConfig(saved);
        onDownloadsSaved?.(saved);
        setDownloadsFeedback({
          tone: 'success',
          message: tr(
            lang,
            `File ${uploaded.fileName} (${uploaded.sizeLabel}) berhasil disimpan secara PERMANEN di Firebase Storage! Tetap aman walau di-publish ulang dan otomatis sinkron ke RapatOnline & Zii You!.`,
            `${uploaded.fileName} (${uploaded.sizeLabel}) is now stored PERMANENTLY in Firebase Storage and will persist across republishes.`,
          ),
        });
        return;
      } catch (storageErr) {
        storageErrorMessage = storageErr instanceof Error ? storageErr.message : String(storageErr);
        setUploadProgress(0);
      }

      // 2. Graceful fallback to Express server disk if Firebase Storage isn't activated yet
      const result = await new Promise<{
        ok?: boolean;
        error?: string;
        status?: typeof installerStatus;
        file?: { fileName: string; sizeLabel: string; version: string };
      }>((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open('POST', `/api/admin/installers/${platform}`);
        xhr.setRequestHeader('Authorization', `Bearer ${token}`);
        xhr.setRequestHeader('Content-Type', 'application/octet-stream');
        xhr.setRequestHeader('X-File-Name', encodeURIComponent(file.name));
        xhr.setRequestHeader('X-App-Version', version);
        xhr.upload.onprogress = (ev) => {
          if (ev.lengthComputable && ev.total > 0) {
            setUploadProgress(Math.round((ev.loaded / ev.total) * 100));
          }
        };
        xhr.onload = () => {
          try {
            const parsed = JSON.parse(xhr.responseText || '{}');
            if (xhr.status >= 200 && xhr.status < 300 && parsed.ok) {
              resolve(parsed);
            } else {
              reject(new Error(parsed.error || tr(lang, 'Upload gagal.', 'Upload failed.')));
            }
          } catch {
            reject(new Error(tr(lang, 'Respons server tidak valid.', 'Invalid server response.')));
          }
        };
        xhr.onerror = () =>
          reject(
            new Error(
              tr(
                lang,
                'Koneksi terputus saat mengunggah file.',
                'Connection lost while uploading.',
              ),
            ),
          );
        xhr.send(file);
      });

      if (result.status) {
        setInstallerStatus(result.status);
        const overrides: Partial<AppDownloadsConfig> =
          platform === 'windows'
            ? {
                windowsUrl: result.status.windows.exists ? '/api/installers/windows/download' : '',
                windowsFileSize: result.status.windows.exists ? result.status.windows.sizeLabel : '',
                windowsVersion: version,
              }
            : {
                androidUrl: result.status.android.exists ? '/api/installers/android/download' : '',
                androidFileSize: result.status.android.exists ? result.status.android.sizeLabel : '',
                androidVersion: version,
              };
        const nextCfg = buildSyncedDownloadsConfig(downloadsConfig, result.status, overrides);
        const saved = await saveAppDownloadsConfig(nextCfg);
        setDownloadsConfig(saved);
        onDownloadsSaved?.(saved);
      }

      const needsBucketHint =
        /404|not found|bucket|unauthorized|permission|retry-limit/i.test(storageErrorMessage);
      setDownloadsFeedback({
        tone: 'warning',
        message: needsBucketHint
          ? tr(
              lang,
              `File ${result.file?.fileName || file.name} (${result.file?.sizeLabel || ''}) tersimpan SEMENTARA di server. Agar permanen walau di-publish ulang, aktifkan Firebase Storage di Firebase Console proyek ziiyou-app (menu Storage → Get Started) lalu unggah ulang, atau taruh file di folder public/downloads/ sebelum publish.`,
              `${result.file?.fileName || file.name} (${result.file?.sizeLabel || ''}) is stored TEMPORARILY on the server. Enable Firebase Storage in Firebase Console (project ziiyou-app) and re-upload—or place the file in public/downloads/ before publishing—to make it permanent.`,
            )
          : tr(
              lang,
              `File ${result.file?.fileName || file.name} (${result.file?.sizeLabel || ''}) tersimpan sementara di server (${storageErrorMessage || 'Firebase Storage belum tersedia'}).`,
              `${result.file?.fileName || file.name} (${result.file?.sizeLabel || ''}) is stored temporarily on the server.`,
            ),
      });
    } catch (err) {
      setDownloadsFeedback({
        tone: 'error',
        message:
          err instanceof Error ? err.message : tr(lang, 'Gagal mengunggah file.', 'Failed to upload file.'),
      });
    } finally {
      setUploadingPlatform(null);
      setUploadProgress(0);
    }
  };

  const handleDeleteInstaller = async (platform: 'windows' | 'android') => {
    setDownloadsFeedback(null);
    const currentUrl =
      platform === 'windows' ? downloadsConfig.windowsUrl : downloadsConfig.androidUrl;
    const isCloud = isFirebaseStorageUrl(currentUrl);
    const isExternal = isExternalDownloadUrl(currentUrl);
    const isServerPermanent = Boolean(installerStatus[platform].permanent);

    try {
      const token = await auth.currentUser?.getIdToken();
      if (!token) {
        throw new Error(tr(lang, 'Sesi login Admin tidak ditemukan.', 'Admin login session not found.'));
      }

      if (isExternal) {
        const overrides: Partial<AppDownloadsConfig> =
          platform === 'windows'
            ? { windowsUrl: '', windowsFileSize: '' }
            : { androidUrl: '', androidFileSize: '' };
        const nextCfg = buildSyncedDownloadsConfig(downloadsConfig, installerStatus, overrides);
        const saved = await saveAppDownloadsConfig(nextCfg);
        setDownloadsConfig(saved);
        onDownloadsSaved?.(saved);
        setDownloadsFeedback({
          tone: 'success',
          message: tr(
            lang,
            platform === 'windows'
              ? 'Link download Windows (.exe) berhasil dihapus.'
              : 'Link download Android (.apk) berhasil dihapus.',
            platform === 'windows'
              ? 'Windows (.exe) download link removed.'
              : 'Android (.apk) download link removed.',
          ),
        });
        return;
      }

      if (isCloud) {
        try {
          await deleteInstallerFromFirebaseStorage(platform);
        } catch (err) {
          const code = (err as { code?: string })?.code || '';
          if (code !== 'storage/object-not-found') {
            throw err;
          }
        }
        const overrides: Partial<AppDownloadsConfig> =
          platform === 'windows'
            ? { windowsUrl: '', windowsFileSize: '' }
            : { androidUrl: '', androidFileSize: '' };
        const nextCfg = buildSyncedDownloadsConfig(downloadsConfig, installerStatus, overrides);
        const saved = await saveAppDownloadsConfig(nextCfg);
        setDownloadsConfig(saved);
        onDownloadsSaved?.(saved);
        setDownloadsFeedback({
          tone: 'success',
          message: tr(
            lang,
            platform === 'windows'
              ? 'File Windows (.exe) permanen di Firebase Storage berhasil dihapus.'
              : 'File Android (.apk) permanen di Firebase Storage berhasil dihapus.',
            platform === 'windows'
              ? 'Permanent Windows (.exe) file deleted from Firebase Storage.'
              : 'Permanent Android (.apk) file deleted from Firebase Storage.',
          ),
        });
        return;
      }

      if (isServerPermanent) {
        setDownloadsFeedback({
          tone: 'warning',
          message: tr(
            lang,
            'File ini berada di folder permanen proyek (public/downloads/). Hapus langsung dari folder proyek sebelum publish ulang jika ingin menggantinya.',
            'This file lives in public/downloads/ inside the project. Remove it from the project folder before republishing.',
          ),
        });
        return;
      }

      const res = await fetch(`/api/admin/installers/${platform}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        throw new Error(data.error || tr(lang, 'Gagal menghapus file.', 'Failed to delete file.'));
      }
      if (data.status) {
        setInstallerStatus(data.status);
        const overrides: Partial<AppDownloadsConfig> =
          platform === 'windows'
            ? { windowsUrl: '', windowsFileSize: '' }
            : { androidUrl: '', androidFileSize: '' };
        const nextCfg = buildSyncedDownloadsConfig(downloadsConfig, data.status, overrides);
        const saved = await saveAppDownloadsConfig(nextCfg);
        setDownloadsConfig(saved);
        onDownloadsSaved?.(saved);
      }
      setDownloadsFeedback({
        tone: 'success',
        message: tr(
          lang,
          platform === 'windows'
            ? 'File Windows (.exe) berhasil dihapus.'
            : 'File Android (.apk) berhasil dihapus.',
          platform === 'windows' ? 'Windows (.exe) file deleted.' : 'Android (.apk) file deleted.',
        ),
      });
    } catch (err) {
      setDownloadsFeedback({
        tone: 'error',
        message:
          err instanceof Error ? err.message : tr(lang, 'Gagal menghapus file.', 'Failed to delete file.'),
      });
    }
  };

  // Website Announcement state
  const [announcementConfig, setAnnouncementConfig] = useState<SiteAnnouncementConfig>(
    DEFAULT_SITE_ANNOUNCEMENT,
  );
  const [announcementSaving, setAnnouncementSaving] = useState(false);
  const [announcementFeedback, setAnnouncementFeedback] = useState<{
    ok: boolean;
    message: string;
  } | null>(null);
  const announcementDirtyRef = React.useRef(false);

  // Custom TURN Settings state
  const [turnUrl, setTurnUrl] = useState('');
  const [turnUsername, setTurnUsername] = useState('');
  const [turnCredential, setTurnCredential] = useState('');
  const [turnSaving, setTurnSaving] = useState(false);
  const [testingTurn, setTestingTurn] = useState(false);
  const [turnTestResult, setTurnTestResult] = useState<{ success: boolean; message: string } | null>(null);
  const [turnSavedFeedback, setTurnSavedFeedback] = useState<string | null>(null);

  // LiveKit SFU Settings state
  const [sfuEnabled, setSfuEnabled] = useState(false);
  const [sfuUrl, setSfuUrl] = useState('');
  const [sfuApiKey, setSfuApiKey] = useState('');
  const [sfuApiSecret, setSfuApiSecret] = useState('');
  const [sfuHasStoredSecret, setSfuHasStoredSecret] = useState(false);
  const [sfuSource, setSfuSource] = useState<'env' | 'admin' | 'none'>('none');
  const [sfuAuthWarning, setSfuAuthWarning] = useState<string | null>(null);
  const [showSfuSecret, setShowSfuSecret] = useState(false);
  const [sfuSaving, setSfuSaving] = useState(false);
  const [testingSfu, setTestingSfu] = useState(false);
  const [sfuTestResult, setSfuTestResult] = useState<{ success: boolean; message: string } | null>(null);
  const [sfuSavedFeedback, setSfuSavedFeedback] = useState<string | null>(null);
  const [mediaHealth, setMediaHealth] = useState<MediaHealthStatus | null>(null);
  const [mediaHealthRefreshing, setMediaHealthRefreshing] = useState(false);

  const loadMediaHealth = async () => {
    try {
      const res = await fetch('/api/server/media-health', { cache: 'no-store' });
      if (!res.ok) return;
      const data = (await res.json()) as { ok?: boolean; health?: MediaHealthStatus };
      const health = data?.health;
      if (!health) return;
      setMediaHealth(health);
      onMediaHealthChange?.(Boolean(health.hasIssue));
    } catch {
      // ignore transient network errors
    }
  };

  const handleRefreshMediaHealth = async () => {
    setMediaHealthRefreshing(true);
    try {
      const token = await auth.currentUser?.getIdToken().catch(() => '');
      const res = token
        ? await fetch('/api/admin/media-health/refresh', {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}` },
          })
        : await fetch('/api/server/media-health', { cache: 'no-store' });
      if (res.ok) {
        const data = (await res.json()) as { ok?: boolean; health?: MediaHealthStatus };
        const health = data?.health;
        if (health) {
          setMediaHealth(health);
          onMediaHealthChange?.(Boolean(health.hasIssue));
        }
      }
    } catch {
      // ignore
    } finally {
      setMediaHealthRefreshing(false);
    }
  };

  const pollLiveServerStats = async () => {
    try {
      const token = await auth.currentUser?.getIdToken().catch(() => '');
      if (!token) return;
      const res = await fetch('/api/admin/active-rooms', {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) return;
      const data = (await res.json()) as {
        ok: boolean;
        rooms: Array<{
          id: string;
          roomCode: string;
          title: string;
          status: string;
          participantCount: number;
          hasPassword: boolean;
          hasPresentation: boolean;
          createdAt: number;
        }>;
        serverStats?: ServerStatsData;
      };
      if (data.serverStats) {
        setServerStats(data.serverStats);
        setBandwidthMbps(data.serverStats.currentBandwidthMbps);
      }
      const liveRooms = data.rooms || [];
      if (liveRooms.length > 0) {
        setMeetings((prev) => {
          const mergedMap = new Map<string, MeetingRecord>();
          for (const m of prev) mergedMap.set(m.roomCode, m);
          for (const lr of liveRooms) {
            const existing = mergedMap.get(lr.roomCode);
            mergedMap.set(lr.roomCode, {
              ...(existing || {}),
              id: existing?.id || lr.id,
              ownerId: existing?.ownerId || 'live-server',
              roomCode: lr.roomCode,
              title: existing?.title || `${tr(lang, 'Ruang', 'Room')} ${lr.roomCode}`,
              status: 'active',
              participantCount: Math.max(lr.participantCount, existing?.participantCount || 1),
              hasPassword: lr.hasPassword,
              passcode: existing?.passcode,
              createdAt: existing?.createdAt || lr.createdAt,
              updatedAt: Date.now(),
            });
          }
          return Array.from(mergedMap.values());
        });
      }
    } catch {
      // ignore live server poll error
    }
  };

  const loadAll = async (quiet = false) => {
    if (!quiet) setLoading(true);
    setError(null);
    setAnalyticsError(null);
    try {
      let liveServerRooms: Array<{
        id: string;
        roomCode: string;
        title: string;
        status: string;
        participantCount: number;
        hasPassword: boolean;
        hasPresentation: boolean;
        createdAt: number;
      }> = [];

      try {
        const token = await auth.currentUser?.getIdToken().catch(() => '');
        const res = token
          ? await fetch('/api/admin/active-rooms', {
              headers: { Authorization: `Bearer ${token}` },
            })
          : null;
        if (res && res.ok) {
          const data = (await res.json()) as {
            ok: boolean;
            rooms: typeof liveServerRooms;
            serverStats?: ServerStatsData;
          };
          liveServerRooms = data.rooms || [];
          if (data.serverStats) {
            setServerStats(data.serverStats);
            setBandwidthMbps(data.serverStats.currentBandwidthMbps);
          }
        }
      } catch {
        // ignore server network fallback
      }

      const [dbList, fullMeetingsRes, fullUsersRes] = await Promise.allSettled([
        fetchAllActiveMeetings(),
        fetchAnalyticsMeetings(500),
        fetchAnalyticsUsers(500),
      ]);

      const activeList = dbList.status === 'fulfilled' ? dbList.value : [];
      const liveMeetings =
        fullMeetingsRes.status === 'fulfilled' ? fullMeetingsRes.value : activeList;
      const liveUsers = fullUsersRes.status === 'fulfilled' ? fullUsersRes.value : [];

      if (fullUsersRes.status !== 'fulfilled') {
        setAnalyticsError(
          tr(lang, 'Statistik pengguna belum dapat dimuat dari Firestore.', 'Unable to load user statistics from Firestore yet.'),
        );
      }

      // Merge any server-stored/imported analytics snapshot (live Firestore takes precedence)
      let importedMeetings: MeetingRecord[] = [];
      let importedUsers: UserProfileRecord[] = [];
      try {
        const token = await auth.currentUser?.getIdToken().catch(() => '');
        if (token) {
          const impRes = await fetch('/api/admin/analytics/imported', {
            headers: { Authorization: `Bearer ${token}` },
            cache: 'no-store',
          });
          if (impRes.ok) {
            const impData = (await impRes.json()) as {
              meetings?: MeetingRecord[];
              users?: UserProfileRecord[];
              updatedAt?: number;
            };
            importedMeetings = Array.isArray(impData.meetings) ? impData.meetings : [];
            importedUsers = Array.isArray(impData.users) ? impData.users : [];
            if (typeof impData.updatedAt === 'number' && impData.updatedAt > 0) {
              setServerAnalyticsUpdatedAt(impData.updatedAt);
            }
          }
          let loadedFromFirestore = false;
          try {
            const fsVisits = await fetchWebVisitsSummaryFromFirestore();
            setWebVisits(fsVisits);
            setWebVisitsFallbackNote(false);
            setBaselineInput(String(fsVisits.baselineVisits || 0));
            setBaselineNoteInput(fsVisits.baselineNote || '');
            loadedFromFirestore = true;
          } catch {
            // Firestore rules for analyticsMeta/analyticsDaily may not be published on ziiyou-app yet
          }

          if (!loadedFromFirestore) {
            const visitsRes = await fetch('/api/admin/analytics/visits', {
              headers: { Authorization: `Bearer ${token}` },
              cache: 'no-store',
            });
            if (visitsRes.ok) {
              const visitsData = (await visitsRes.json()) as {
                visits?: WebVisitsSummary;
              };
              if (visitsData.visits) {
                setWebVisits({ ...visitsData.visits, source: 'server' });
                setWebVisitsFallbackNote(true);
                setBaselineInput(String(visitsData.visits.baselineVisits || 0));
                setBaselineNoteInput(visitsData.visits.baselineNote || '');
              }
            }
          }
        }
      } catch {
        // ignore transient server fetch errors
      }

      const meetingMerge = new Map<string, MeetingRecord>();
      for (const m of importedMeetings) meetingMerge.set(m.id, m);
      for (const m of liveMeetings) meetingMerge.set(m.id, m);
      setAnalyticsMeetings(
        Array.from(meetingMerge.values()).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0)),
      );

      const userMerge = new Map<string, UserProfileRecord>();
      for (const u of importedUsers) userMerge.set(u.uid, u);
      for (const u of liveUsers) userMerge.set(u.uid, u);
      setAnalyticsUsers(
        Array.from(userMerge.values()).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)),
      );

      const mergedMap = new Map<string, MeetingRecord>();

      for (const m of activeList) {
        mergedMap.set(m.roomCode, m);
      }

      for (const lr of liveServerRooms) {
        const existing = mergedMap.get(lr.roomCode);
        mergedMap.set(lr.roomCode, {
          ...(existing || {}),
          id: existing?.id || lr.id,
          ownerId: existing?.ownerId || 'live-server',
          roomCode: lr.roomCode,
          title: existing?.title || `${tr(lang, 'Ruang', 'Room')} ${lr.roomCode}`,
          status: 'active',
          participantCount: Math.max(lr.participantCount, existing?.participantCount || 1),
          hasPassword: lr.hasPassword,
          passcode: existing?.passcode,
          createdAt: existing?.createdAt || lr.createdAt,
          updatedAt: Date.now(),
        });
      }

      setMeetings(Array.from(mergedMap.values()));
    } catch (err) {
      if (!quiet) {
        setError(err instanceof Error ? err.message : tr(lang, 'Gagal memuat daftar rapat.', 'Failed to load meetings list.'));
      }
    } finally {
      if (!quiet) setLoading(false);
    }
  };

  useEffect(() => {
    if (open) {
      void loadAll();
      void fetchDomainTransitionConfig()
        .then((cfg) => {
          if (cfg && !transitionDirtyRef.current) setTransitionConfig(cfg);
        })
        .catch(() => undefined);
      void fetchSiteAnnouncementConfig()
        .then((cfg) => {
          if (cfg && !announcementDirtyRef.current) setAnnouncementConfig(cfg);
        })
        .catch(() => undefined);
      void fetchAppDownloadsConfig()
        .then((cfg) => {
          if (cfg && !downloadsDirtyRef.current) setDownloadsConfig(cfg);
        })
        .catch(() => undefined);
      void loadInstallerStatus();
      // Load permanent TURN config from Firestore first, fallback to server / localStorage
      void (async () => {
        try {
          const firestoreTurn = await fetchTurnServerConfig();
          if (firestoreTurn && firestoreTurn.url) {
            setTurnUrl(firestoreTurn.url);
            setTurnUsername(firestoreTurn.username || '');
            setTurnCredential(firestoreTurn.credential || '');
            localStorage.setItem(TURN_CONFIG_KEY, JSON.stringify(firestoreTurn));
            return;
          }
        } catch {
          // fallback below
        }
        try {
          const res = await fetch('/api/turn-config');
          const data = (await res.json()) as { ok?: boolean; turnConfig?: TurnConfig | null };
          if (data && data.turnConfig && data.turnConfig.url) {
            setTurnUrl(data.turnConfig.url);
            setTurnUsername(data.turnConfig.username || '');
            setTurnCredential(data.turnConfig.credential || '');
            return;
          }
        } catch {
          // fallback below
        }
        const savedTurn = getCustomTurnConfig();
        if (savedTurn) {
          setTurnUrl(savedTurn.url);
          setTurnUsername(savedTurn.username);
          setTurnCredential(savedTurn.credential);
        }
      })();

      // Load LiveKit SFU config from Admin-only Firestore & backend status
      void (async () => {
        try {
          const token = await auth.currentUser?.getIdToken().catch(() => '');
          let firestoreSfu: SfuConfig | null = null;
          try {
            firestoreSfu = await fetchSfuServerConfig();
          } catch {
            firestoreSfu = null;
          }

          let serverSfu: {
            ok?: boolean;
            enabled?: boolean;
            configured?: boolean;
            url?: string;
            apiKey?: string;
            hasApiSecret?: boolean;
            source?: 'env' | 'admin' | 'none';
          } | null = null;

          const [adminSfuRes, publicSfuRes] = await Promise.all([
            token
              ? fetch('/api/admin/livekit-config', {
                  headers: { Authorization: `Bearer ${token}` },
                }).catch(() => null)
              : Promise.resolve(null),
            fetch('/api/livekit/status').catch(() => null),
          ]);
          if (adminSfuRes && adminSfuRes.ok) {
            serverSfu = await adminSfuRes.json();
          }
          const publicSfu =
            publicSfuRes && publicSfuRes.ok
              ? ((await publicSfuRes.json().catch(() => null)) as {
                  authValid?: boolean;
                  authError?: string;
                } | null)
              : null;
          if (publicSfu?.authValid === false) {
            setSfuAuthWarning(
              tr(
                lang,
                `Kredensial LiveKit aktif ditolak server LiveKit (${publicSfu.authError || '401 invalid token'}). Perbarui LIVEKIT_API_KEY & LIVEKIT_API_SECRET di Settings → Secrets atau simpan kunci baru di form ini.`,
                `Active LiveKit credentials were rejected by LiveKit server (${publicSfu.authError || '401 invalid token'}). Update LIVEKIT_API_KEY & LIVEKIT_API_SECRET in Secrets or save valid keys below.`,
              ),
            );
          } else {
            setSfuAuthWarning(null);
          }

          if (firestoreSfu && (firestoreSfu.url || firestoreSfu.apiKey || firestoreSfu.apiSecret)) {
            setSfuEnabled(firestoreSfu.enabled);
            setSfuUrl(firestoreSfu.url);
            setSfuApiKey(firestoreSfu.apiKey);
            setSfuApiSecret(firestoreSfu.apiSecret);
            setSfuHasStoredSecret(Boolean(firestoreSfu.apiSecret));
            setSfuSource(serverSfu?.source || 'admin');
          } else if (serverSfu && serverSfu.ok) {
            setSfuEnabled(Boolean(serverSfu.enabled));
            setSfuUrl(serverSfu.url || '');
            setSfuApiKey(serverSfu.apiKey || '');
            setSfuApiSecret('');
            setSfuHasStoredSecret(Boolean(serverSfu.hasApiSecret));
            setSfuSource(serverSfu.source || 'none');
          }
        } catch {
          // ignore
        }
      })();
      void loadMediaHealth();
    }
  }, [open]);

  const handleSaveSfu = async (nextEnabled = sfuEnabled) => {
    setSfuSaving(true);
    setSfuSavedFeedback(null);
    setSfuTestResult(null);
    try {
      const cleanUrl = sfuUrl.trim();
      const cleanKey = sfuApiKey.trim();
      const cleanSecret = sfuApiSecret.trim();

      if (nextEnabled && (!cleanUrl || !cleanKey || (!cleanSecret && !sfuHasStoredSecret))) {
        setSfuSavedFeedback('Isi WebSocket URL LiveKit (wss://...), API Key, dan API Secret terlebih dahulu.');
        setSfuSaving(false);
        return;
      }

      const token = await auth.currentUser?.getIdToken();
      if (!token) {
        setSfuSavedFeedback('Harus login Google Admin untuk menyimpan pengaturan LiveKit SFU.');
        setSfuSaving(false);
        return;
      }

      const apiRes = await fetch('/api/admin/livekit-config', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          enabled: nextEnabled,
          url: cleanUrl,
          apiKey: cleanKey,
          apiSecret: cleanSecret,
        }),
      });
      const apiData = (await apiRes.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        status?: { source?: 'env' | 'admin' | 'none'; enabled?: boolean; authValid?: boolean; authError?: string };
      };
      if (!apiRes.ok || !apiData.ok) {
        throw new Error(apiData.error || 'Gagal memperbarui konfigurasi LiveKit di server.');
      }

      if (cleanUrl || cleanKey || cleanSecret) {
        await saveSfuServerConfig({
          enabled: nextEnabled,
          url: cleanUrl,
          apiKey: cleanKey,
          apiSecret: cleanSecret,
        });
      }

      const authFailed = nextEnabled && apiData.status?.authValid === false;
      setSfuEnabled(nextEnabled);
      setSfuHasStoredSecret(Boolean(cleanSecret || sfuHasStoredSecret));
      setSfuSource(apiData.status?.source || 'admin');
      if (authFailed) {
        setSfuAuthWarning(
          tr(
            lang,
            `Kredensial LiveKit ditolak server LiveKit (${apiData.status?.authError || '401 invalid token'}). Periksa Settings → Keys di cloud.livekit.io lalu simpan kunci yang cocok.`,
            `LiveKit credentials were rejected by LiveKit server (${apiData.status?.authError || '401 invalid token'}). Check Settings → Keys in cloud.livekit.io and save the matching pair.`,
          ),
        );
        setSfuSavedFeedback(
          `✗ Konfigurasi tersimpan, tetapi DITOLAK LiveKit Cloud (${apiData.status?.authError || '401 invalid token'}). Periksa kembali API Key & API Secret!`,
        );
      } else {
        setSfuAuthWarning(null);
        setSfuSavedFeedback(
          nextEnabled
            ? '✓ LiveKit SFU aktif & tersimpan permanen! Rapat sekarang otomatis melewati jalur SFU.'
            : '✓ Mode LiveKit SFU dinonaktifkan. Rapat kembali menggunakan jalur P2P WebRTC Mesh.',
        );
      }
      void loadAll(true);
      void loadMediaHealth();
      setTimeout(() => setSfuSavedFeedback(null), 6000);
    } catch (err) {
      setSfuSavedFeedback(err instanceof Error ? err.message : 'Gagal menyimpan konfigurasi LiveKit SFU.');
    } finally {
      setSfuSaving(false);
    }
  };

  const handleTestSfu = async () => {
    setTestingSfu(true);
    setSfuTestResult(null);
    try {
      const token = await auth.currentUser?.getIdToken();
      if (!token) {
        throw new Error('Autentikasi Admin diperlukan untuk menguji LiveKit.');
      }
      const res = await fetch('/api/admin/livekit-test', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          url: sfuUrl.trim(),
          apiKey: sfuApiKey.trim(),
          apiSecret: sfuApiSecret.trim(),
        }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        tokenIssued?: boolean;
        reachable?: boolean;
        tokenAccepted?: boolean;
        authRejected?: boolean;
        statusCode?: number;
        errorDetail?: string;
        error?: string;
      };
      if (!res.ok || !data.ok) {
        throw new Error(data.error || 'Uji koneksi LiveKit gagal.');
      }
      const isOk = Boolean(data.tokenIssued && data.tokenAccepted);
      if (isOk) {
        setSfuAuthWarning(null);
      }
      setSfuTestResult({
        success: isOk,
        message: isOk
          ? '✓ Sukses! Token JWT diterima LiveKit Cloud dan server SFU aktif siap dipakai!'
          : data.authRejected
            ? `✗ Server LiveKit merespons, tetapi API Key / API Secret DITOLAK (${data.statusCode || 401} ${data.errorDetail || 'invalid token'}). Periksa Settings → Keys di cloud.livekit.io lalu update di Secrets atau form ini.`
            : data.reachable
              ? `✗ Server merespons (${data.statusCode || 'error'}), belum menerima token (${data.errorDetail || 'cek konfigurasi'}).`
              : '✗ Token JWT berhasil dibuat, tetapi server URL LiveKit belum merespons. Periksa kembali alamat wss://...',
      });
    } catch (err) {
      setSfuTestResult({
        success: false,
        message: `✗ ${err instanceof Error ? err.message : 'Gagal menguji LiveKit SFU.'}`,
      });
    } finally {
      setTestingSfu(false);
    }
  };

  const handleSaveTurn = async () => {
    setTurnSaving(true);
    setTurnSavedFeedback(null);
    const config: TurnConfig = {
      url: turnUrl.trim(),
      username: turnUsername.trim(),
      credential: turnCredential.trim(),
    };
    try {
      const saved = await saveTurnServerConfig(config);
      try {
        localStorage.setItem(TURN_CONFIG_KEY, JSON.stringify(saved));
      } catch {
        // ignore private-mode storage errors
      }
      const token = await auth.currentUser?.getIdToken().catch(() => '');
      const syncRes = token
        ? await fetch('/api/admin/turn-config', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${token}`,
            },
            body: JSON.stringify(saved),
          }).catch(() => null)
        : null;
      if (syncRes && syncRes.ok) {
        setTurnSavedFeedback(
          '✓ Tersimpan permanen di Firestore & Server! Tidak akan hilang saat logout/republish dan otomatis aktif di semua perangkat.',
        );
      } else {
        setTurnSavedFeedback(
          'Tersimpan di Firestore, namun sinkronisasi ke server aktif belum selesai. Coba muat ulang panel admin.',
        );
      }
      setTimeout(() => setTurnSavedFeedback(null), 5000);
    } catch (err) {
      setTurnSavedFeedback(err instanceof Error ? err.message : 'Gagal menyimpan konfigurasi TURN.');
    } finally {
      setTurnSaving(false);
    }
  };

  const handleTestTurn = async () => {
    if (!turnUrl.trim()) {
      setTurnTestResult({
        success: false,
        message: 'Masukkan URL TURN terlebih dahulu sebelum melakukan uji koneksi.',
      });
      return;
    }
    setTestingTurn(true);
    setTurnTestResult(null);

    try {
      const rawUrls = turnUrl.includes(',')
        ? turnUrl.split(',').map((u) => u.trim()).filter(Boolean)
        : [turnUrl.trim()];

      const expandedSet = new Set<string>();
      for (const raw of rawUrls) {
        let clean = raw;
        if (!clean.startsWith('turn:') && !clean.startsWith('turns:') && !clean.startsWith('stun:')) {
          clean = `turn:${clean}`;
        }
        expandedSet.add(clean);
        if (clean.startsWith('turn:') && !clean.includes('transport=')) {
          expandedSet.add(`${clean}?transport=tcp`);
          if (clean.includes(':443')) {
            expandedSet.add(`${clean.replace('turn:', 'turns:')}?transport=tcp`);
          }
        }
      }
      const expandedUrls = Array.from(expandedSet);

      const testConfig: RTCConfiguration = {
        iceServers: [
          {
            urls: expandedUrls,
            ...(turnUsername.trim() ? { username: turnUsername.trim() } : {}),
            ...(turnCredential.trim() ? { credential: turnCredential.trim() } : {}),
          },
          { urls: 'stun:stun.l.google.com:19302' },
        ],
        iceCandidatePoolSize: 2,
      };

      const pc = new RTCPeerConnection(testConfig);
      let relayFound = false;
      let relayInfo = '';

      const timeoutPromise = new Promise<void>((resolve) => setTimeout(resolve, 5500));
      const gatherPromise = new Promise<void>((resolve) => {
        pc.onicecandidate = (event) => {
          if (event.candidate) {
            if (event.candidate.type === 'relay') {
              relayFound = true;
              const proto = (event.candidate.protocol || 'udp').toUpperCase();
              const portStr = event.candidate.port ? ` port ${event.candidate.port}` : '';
              relayInfo = `${proto}${portStr}`;
              resolve();
            }
          } else {
            resolve();
          }
        };
      });

      pc.createDataChannel('turn-test');
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);

      await Promise.race([gatherPromise, timeoutPromise]);
      pc.close();

      if (relayFound) {
        setTurnTestResult({
          success: true,
          message: `✓ Sukses! Server TURN merespons dengan kandidat relay (${relayInfo}). Panggilan video antar jaringan seluler & Wi-Fi siap terhubung!`,
        });
      } else {
        setTurnTestResult({
          success: false,
          message: '✗ Belum menerima kandidat relay. Periksa kembali Hostname, Port (3478/80/443), Username, dan Password TURN Anda.',
        });
      }
    } catch (err) {
      setTurnTestResult({
        success: false,
        message: `✗ Gagal menguji TURN: ${err instanceof Error ? err.message : 'Kesalahan jaringan'}`,
      });
    } finally {
      setTestingTurn(false);
    }
  };

  const handleSaveTransition = async () => {
    setTransitionSaving(true);
    setTransitionFeedback(null);
    try {
      const saved = await saveDomainTransitionConfig({
        ...transitionConfig,
        startedAt: transitionConfig.enabled ? transitionConfig.startedAt || Date.now() : Date.now(),
      });
      transitionDirtyRef.current = false;
      setTransitionConfig(saved);
      onTransitionSaved?.(saved);
      setTransitionFeedback(
        saved.enabled
          ? `Aktif! Masa transisi ${saved.durationDays} hari ke ${saved.newDomain} tersimpan.`
          : 'Pengaturan tersimpan (mode transisi nonaktif).',
      );
    } catch (err) {
      setTransitionFeedback(err instanceof Error ? err.message : 'Gagal menyimpan pengaturan transisi.');
    } finally {
      setTransitionSaving(false);
    }
  };

  const handleSaveAnnouncement = async () => {
    setAnnouncementSaving(true);
    setAnnouncementFeedback(null);
    try {
      const saved = await saveSiteAnnouncementConfig(announcementConfig);
      announcementDirtyRef.current = false;
      setAnnouncementConfig(saved);
      onAnnouncementSaved?.(saved);
      setAnnouncementFeedback({
        ok: true,
        message: saved.enabled
          ? tr(
              lang,
              `✓ Tersimpan & aktif (${saved.displayMode === 'fullscreen' ? 'Full Screen' : 'Popup'}) untuk ${
                saved.targetSite === 'both'
                  ? 'RapatOnline & Zii You!'
                  : saved.targetSite === 'rapatonline'
                    ? 'RapatOnline'
                    : 'Zii You!'
              }.`,
              `✓ Saved & active (${saved.displayMode === 'fullscreen' ? 'Full Screen' : 'Popup'}) for ${
                saved.targetSite === 'both'
                  ? 'RapatOnline & Zii You!'
                  : saved.targetSite === 'rapatonline'
                    ? 'RapatOnline'
                    : 'Zii You!'
              }.`,
            )
          : tr(
              lang,
              '✓ Pengumuman tersimpan (saat ini dalam status nonaktif).',
              '✓ Notice saved (currently disabled).',
            ),
      });
    } catch (err) {
      setAnnouncementFeedback({
        ok: false,
        message:
          err instanceof Error
            ? err.message
            : tr(lang, 'Gagal menyimpan pemberitahuan website.', 'Failed to save website notice.'),
      });
    } finally {
      setAnnouncementSaving(false);
    }
  };

  // Poll Express server memory for live bandwidth & active sockets every 3.5s (zero extra Firestore reads)
  useEffect(() => {
    if (!open) return;
    const timer = window.setInterval(() => {
      void pollLiveServerStats();
    }, 3500);
    return () => window.clearInterval(timer);
  }, [open]);

  if (!open) return null;

  const activeMeetings = meetings.filter((m) => m.status === 'active');
  const maxMbps = 1000;
  const usagePercent = Math.min(100, Math.max(0.1, Math.round((bandwidthMbps / maxMbps) * 1000) / 10));

  // Analytics & Statistics (All-time, Monthly, and Users)
  const nowDate = new Date();
  const currentMonthKey = toMonthKey(nowDate.getTime());

  const totalMeetingsAllTime = analyticsMeetings.length;
  const endedMeetingsCount = analyticsMeetings.filter((m) => m.status === 'ended').length;
  const scheduledMeetingsCount = analyticsMeetings.filter((m) => m.status === 'scheduled').length;
  const totalParticipantsAllTime = analyticsMeetings.reduce(
    (sum, m) => sum + Math.max(1, Number(m.participantCount || 1)),
    0,
  );
  const avgParticipantsPerMeeting =
    totalMeetingsAllTime > 0 ? (totalParticipantsAllTime / totalMeetingsAllTime).toFixed(1) : '0';
  const peakParticipants = analyticsMeetings.reduce(
    (max, m) => Math.max(max, Number(m.participantCount || 1)),
    0,
  );

  const totalUsersAllTime = analyticsUsers.length;
  const newUsersThisMonth = analyticsUsers.filter(
    (u) => toMonthKey(u.createdAt) === currentMonthKey,
  ).length;
  const activeUserIdsThisMonth = new Set<string>();
  for (const u of analyticsUsers) {
    if (toMonthKey(u.updatedAt) === currentMonthKey) activeUserIdsThisMonth.add(u.uid);
  }
  for (const m of analyticsMeetings) {
    if (m.ownerId && toMonthKey(m.updatedAt || m.createdAt) === currentMonthKey) {
      activeUserIdsThisMonth.add(m.ownerId);
    }
  }
  const activeUsersThisMonth = activeUserIdsThisMonth.size;

  // Available years for monthly breakdown filter
  const yearSet = new Set<string>([String(nowDate.getFullYear())]);
  for (const m of analyticsMeetings) {
    if (m.createdAt > 0) yearSet.add(String(new Date(m.createdAt).getFullYear()));
  }
  for (const u of analyticsUsers) {
    if (u.createdAt > 0) yearSet.add(String(new Date(u.createdAt).getFullYear()));
  }
  const availableYears = Array.from(yearSet).sort((a, b) => Number(b) - Number(a));

  // Build ordered month buckets
  const monthKeys: string[] = [];
  if (selectedYear === 'recent12') {
    for (let offset = 11; offset >= 0; offset--) {
      const d = new Date(nowDate.getFullYear(), nowDate.getMonth() - offset, 1);
      monthKeys.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`);
    }
  } else {
    for (let m = 1; m <= 12; m++) {
      monthKeys.push(`${selectedYear}-${String(m).padStart(2, '0')}`);
    }
  }

  const meetingsByMonth = new Map<string, { count: number; participants: number; ended: number; scheduled: number }>();
  for (const m of analyticsMeetings) {
    const key = toMonthKey(m.createdAt || Date.now());
    const prev = meetingsByMonth.get(key) || { count: 0, participants: 0, ended: 0, scheduled: 0 };
    prev.count += 1;
    prev.participants += Math.max(1, Number(m.participantCount || 1));
    if (m.status === 'ended') prev.ended += 1;
    if (m.status === 'scheduled') prev.scheduled += 1;
    meetingsByMonth.set(key, prev);
  }

  const usersByMonth = new Map<string, number>();
  for (const u of analyticsUsers) {
    const key = toMonthKey(u.createdAt || Date.now());
    usersByMonth.set(key, (usersByMonth.get(key) || 0) + 1);
  }

  const monthlyRows = monthKeys.map((key) => {
    const mStats = meetingsByMonth.get(key) || { count: 0, participants: 0, ended: 0, scheduled: 0 };
    const newUsers = usersByMonth.get(key) || 0;
    const avg = mStats.count > 0 ? (mStats.participants / mStats.count).toFixed(1) : '0';
    return {
      key,
      shortLabel: formatMonthShort(key, lang),
      longLabel: formatMonthLong(key, lang),
      meetingsCount: mStats.count,
      participantsTotal: mStats.participants,
      avgParticipants: avg,
      newUsersCount: newUsers,
      isCurrent: key === currentMonthKey,
    };
  });

  const maxChartValue = Math.max(
    1,
    ...monthlyRows.map((row) =>
      chartMetric === 'meetings'
        ? row.meetingsCount
        : chartMetric === 'participants'
          ? row.participantsTotal
          : row.newUsersCount,
    ),
  );

  // Per-user stats joined with meetings created
  const ownerMeetingAgg = new Map<string, { count: number; participants: number; lastAt: number }>();
  for (const m of analyticsMeetings) {
    if (!m.ownerId) continue;
    const prev = ownerMeetingAgg.get(m.ownerId) || { count: 0, participants: 0, lastAt: 0 };
    prev.count += 1;
    prev.participants += Math.max(1, Number(m.participantCount || 1));
    prev.lastAt = Math.max(prev.lastAt, m.updatedAt || m.createdAt || 0);
    ownerMeetingAgg.set(m.ownerId, prev);
  }

  const searchLower = userSearch.trim().toLowerCase();
  const userRows = analyticsUsers
    .map((u) => {
      const agg = ownerMeetingAgg.get(u.uid) || { count: 0, participants: 0, lastAt: 0 };
      const lastActiveAt = Math.max(u.updatedAt || 0, agg.lastAt);
      return {
        ...u,
        meetingsCount: agg.count,
        participantsTotal: agg.participants,
        lastActiveAt,
      };
    })
    .filter(
      (u) =>
        !searchLower ||
        u.displayName.toLowerCase().includes(searchLower) ||
        u.uid.toLowerCase().includes(searchLower),
    )
    .sort((a, b) => b.lastActiveAt - a.lastActiveAt || b.meetingsCount - a.meetingsCount);

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/50 dark:bg-black/70 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4"
      role="dialog"
      aria-modal="true"
      onClick={onClose}
    >
      <div
        className="w-full max-w-3xl max-h-[92dvh] overflow-y-auto rounded-2xl bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 shadow-2xl flex flex-col text-slate-900 dark:text-slate-100"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="sticky top-0 z-10 px-4 sm:px-5 pt-3.5 pb-3 border-b border-slate-200 dark:border-zinc-800 bg-white/95 dark:bg-zinc-900/95 backdrop-blur-xs space-y-3">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-8 h-8 rounded-lg bg-violet-50 dark:bg-violet-950/60 border border-violet-200 dark:border-violet-800 flex items-center justify-center text-[#6D5CE7] dark:text-[#A78BFA] shrink-0">
                <Shield className="w-4 h-4" />
              </div>
              <div className="min-w-0">
                <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                  {tr(lang, 'Setting & Analytics Admin', 'Admin Settings & Analytics')}
                </h2>
                <p className="text-[11px] text-slate-500 dark:text-zinc-400 truncate">
                  {tr(lang, 'Statistik sepanjang waktu, analitik bulanan, data user, dan pengaturan server.', 'All-time statistics, monthly analytics, user data, and server settings.')}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => void loadAll()}
                disabled={loading}
                title={tr(lang, 'Muat ulang data', 'Reload data')}
                className="w-8 h-8 rounded-lg text-slate-500 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-zinc-800 flex items-center justify-center transition-colors cursor-pointer disabled:opacity-40"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              </button>
              <button
                type="button"
                onClick={onClose}
                aria-label={tr(lang, 'Tutup', 'Close')}
                className="w-8 h-8 rounded-lg text-slate-400 hover:text-slate-800 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-zinc-800 flex items-center justify-center transition-colors cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          <div className="grid grid-cols-4 gap-1 p-1 rounded-xl bg-slate-100 dark:bg-zinc-950 border border-slate-200 dark:border-zinc-800">
            <button
              type="button"
              onClick={() => setActiveTab('analytics')}
              className={`h-8 px-2 rounded-lg text-[11px] sm:text-xs font-semibold inline-flex items-center justify-center gap-1 transition-colors cursor-pointer truncate ${
                activeTab === 'analytics'
                  ? 'bg-white dark:bg-zinc-800 text-[#6D5CE7] dark:text-[#A78BFA] shadow-xs'
                  : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-slate-100'
              }`}
            >
              <BarChart3 className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate">{tr(lang, 'Analytics', 'Analytics')}</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('announcement')}
              className={`h-8 px-2 rounded-lg text-[11px] sm:text-xs font-semibold inline-flex items-center justify-center gap-1 transition-colors cursor-pointer truncate ${
                activeTab === 'announcement'
                  ? 'bg-white dark:bg-zinc-800 text-[#6D5CE7] dark:text-[#A78BFA] shadow-xs'
                  : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-slate-100'
              }`}
            >
              <Megaphone className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate">{tr(lang, 'Pengumuman', 'Notice')}</span>
              {announcementConfig.enabled && (
                <span className="w-1.5 h-1.5 rounded-full bg-[#10B981] shrink-0" aria-hidden="true" />
              )}
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('downloads')}
              className={`h-8 px-2 rounded-lg text-[11px] sm:text-xs font-semibold inline-flex items-center justify-center gap-1 transition-colors cursor-pointer truncate ${
                activeTab === 'downloads'
                  ? 'bg-white dark:bg-zinc-800 text-[#6D5CE7] dark:text-[#A78BFA] shadow-xs'
                  : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-slate-100'
              }`}
            >
              <Download className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate">{tr(lang, 'Unduhan', 'Downloads')}</span>
              {downloadsConfig.enabled && (
                <span className="w-1.5 h-1.5 rounded-full bg-[#10B981] shrink-0" aria-hidden="true" />
              )}
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('settings')}
              className={`relative h-8 px-2 rounded-lg text-[11px] sm:text-xs font-semibold inline-flex items-center justify-center gap-1 transition-colors cursor-pointer truncate ${
                activeTab === 'settings'
                  ? 'bg-white dark:bg-zinc-800 text-[#6D5CE7] dark:text-[#A78BFA] shadow-xs'
                  : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-slate-100'
              }`}
            >
              <Server className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate">{tr(lang, 'Server', 'Server')} ({activeMeetings.length})</span>
              {mediaHealth?.hasIssue && (
                <span
                  aria-label={tr(lang, 'Ada kendala SFU atau TURN', 'SFU or TURN issue')}
                  className="w-4 h-4 rounded-full bg-red-600 text-white text-[10px] font-bold inline-flex items-center justify-center shrink-0"
                >
                  !
                </span>
              )}
            </button>
          </div>
        </div>

        <div className="p-4 sm:p-5 space-y-4">
          {activeTab === 'downloads' && (() => {
            const winCloud = isFirebaseStorageUrl(downloadsConfig.windowsUrl);
            const winExternal = isExternalDownloadUrl(downloadsConfig.windowsUrl);
            const winExists = winCloud || winExternal || installerStatus.windows.exists;
            const winPermanent = winCloud || winExternal || Boolean(installerStatus.windows.permanent);
            const winFileName = winCloud
              ? 'ZiiYou-Setup.exe'
              : winExternal
                ? downloadsConfig.windowsUrl
                : installerStatus.windows.fileName || 'ZiiYou-Setup.exe';
            const winSizeLabel =
              winCloud || winExternal
                ? downloadsConfig.windowsFileSize || ''
                : installerStatus.windows.sizeLabel || '';
            const winSourceLabel = winCloud
              ? tr(lang, 'Firebase Storage · Permanen', 'Firebase Storage · Permanent')
              : winExternal
                ? tr(lang, 'Link Eksternal · Permanen', 'External Link · Permanent')
                : installerStatus.windows.permanent
                  ? tr(lang, 'public/downloads · Permanen', 'public/downloads · Permanent')
                  : tr(lang, 'Sementara di server', 'Temporary on server');

            const andCloud = isFirebaseStorageUrl(downloadsConfig.androidUrl);
            const andExternal = isExternalDownloadUrl(downloadsConfig.androidUrl);
            const andExists = andCloud || andExternal || installerStatus.android.exists;
            const andPermanent = andCloud || andExternal || Boolean(installerStatus.android.permanent);
            const andFileName = andCloud
              ? 'ZiiYou-App.apk'
              : andExternal
                ? downloadsConfig.androidUrl
                : installerStatus.android.fileName || 'ZiiYou-App.apk';
            const andSizeLabel =
              andCloud || andExternal
                ? downloadsConfig.androidFileSize || ''
                : installerStatus.android.sizeLabel || '';
            const andSourceLabel = andCloud
              ? tr(lang, 'Firebase Storage · Permanen', 'Firebase Storage · Permanent')
              : andExternal
                ? tr(lang, 'Link Eksternal · Permanen', 'External Link · Permanent')
                : installerStatus.android.permanent
                  ? tr(lang, 'public/downloads · Permanen', 'public/downloads · Permanent')
                  : tr(lang, 'Sementara di server', 'Temporary on server');

            return (
              <div className="space-y-4">
                <div className="rounded-xl border border-violet-200 dark:border-violet-800/70 bg-violet-50/40 dark:bg-violet-950/25 p-4 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-2.5">
                      <div className="w-8 h-8 rounded-lg bg-[#6D5CE7]/15 text-[#6D5CE7] dark:text-[#A78BFA] flex items-center justify-center shrink-0">
                        <Download className="w-4 h-4" />
                      </div>
                      <div>
                        <h3 className="text-xs sm:text-sm font-semibold text-slate-900 dark:text-slate-100">
                          {tr(
                            lang,
                            'Download Aplikasi (Link Eksternal / Upload File)',
                            'App Installers (External Link / File Upload)',
                          )}
                        </h3>
                        <p className="text-[11px] text-slate-500 dark:text-zinc-400">
                          {tr(
                            lang,
                            'Tempel link download langsung (GitHub Releases / Google Drive) agar permanen, atau unggah file .exe/.apk sementara ke server.',
                            'Paste a direct download link (GitHub Releases / Google Drive) for permanent availability, or upload a temporary .exe/.apk file to the server.',
                          )}
                        </p>
                      </div>
                    </div>
                    <label className="inline-flex items-center gap-2 cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={downloadsConfig.enabled}
                        onChange={(e) => {
                          downloadsDirtyRef.current = true;
                          setDownloadsConfig((prev) => ({ ...prev, enabled: e.target.checked }));
                        }}
                        className="w-4 h-4 accent-[#6D5CE7] rounded cursor-pointer"
                      />
                      <span
                        className={`text-[11px] font-semibold px-2.5 py-0.5 rounded-full ${
                          downloadsConfig.enabled
                            ? 'bg-[#10B981]/15 text-[#0D9488] dark:text-[#2DD4BF]'
                            : 'bg-slate-200 dark:bg-zinc-800 text-slate-600 dark:text-zinc-300'
                        }`}
                      >
                        {downloadsConfig.enabled ? tr(lang, 'Aktif', 'Active') : tr(lang, 'Nonaktif', 'Off')}
                      </span>
                    </label>
                  </div>

                  {/* Windows .exe upload / link */}
                  <div className="rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-3.5 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2 text-xs font-bold text-slate-800 dark:text-slate-100">
                        <Monitor className="w-4 h-4 text-blue-500" />
                        <span>Windows Desktop (.exe)</span>
                        {winExists && (
                          <span
                            className={`text-[10px] font-semibold px-2 py-0.5 rounded-full ${
                              winPermanent
                                ? 'bg-emerald-100 dark:bg-emerald-950/70 text-emerald-700 dark:text-emerald-300'
                                : 'bg-amber-100 dark:bg-amber-950/70 text-amber-700 dark:text-amber-300'
                            }`}
                          >
                            {winPermanent
                              ? tr(lang, 'Permanen', 'Permanent')
                              : tr(lang, 'Sementara', 'Temporary')}
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-1.5">
                        <input
                          type="text"
                          value={downloadsConfig.windowsVersion}
                          onChange={(e) => {
                            downloadsDirtyRef.current = true;
                            setDownloadsConfig((prev) => ({ ...prev, windowsVersion: e.target.value }));
                          }}
                          maxLength={40}
                          placeholder={tr(lang, 'Versi (v1.0.0)', 'Version')}
                          className="h-7 w-24 px-2 rounded-md bg-slate-50 dark:bg-zinc-950 border border-slate-200 dark:border-zinc-700 text-[11px] text-slate-900 dark:text-slate-100 focus:outline-none focus:border-[#6D5CE7]"
                        />
                        <input
                          type="text"
                          value={downloadsConfig.windowsFileSize}
                          onChange={(e) => {
                            downloadsDirtyRef.current = true;
                            setDownloadsConfig((prev) => ({ ...prev, windowsFileSize: e.target.value }));
                          }}
                          maxLength={40}
                          placeholder={tr(lang, 'Ukuran (~65 MB)', 'Size')}
                          className="h-7 w-24 px-2 rounded-md bg-slate-50 dark:bg-zinc-950 border border-slate-200 dark:border-zinc-700 text-[11px] text-slate-900 dark:text-slate-100 focus:outline-none focus:border-[#6D5CE7]"
                        />
                      </div>
                    </div>

                    <div>
                      <label className="block text-[11px] font-medium text-slate-600 dark:text-zinc-400 mb-1">
                        {tr(lang, 'Link Download .exe (Opsional, misal GitHub Releases / Google Drive)', 'Direct .exe Link (Optional, e.g. GitHub Releases / Google Drive)')}
                      </label>
                      <input
                        type="text"
                        value={
                          downloadsConfig.windowsUrl.startsWith('/api/')
                            ? ''
                            : downloadsConfig.windowsUrl
                        }
                        onChange={(e) => {
                          downloadsDirtyRef.current = true;
                          setDownloadsConfig((prev) => ({ ...prev, windowsUrl: e.target.value }));
                        }}
                        maxLength={500}
                        placeholder="https://github.com/.../ZiiYou-Setup.exe"
                        className="w-full h-9 px-3 rounded-lg bg-slate-50 dark:bg-zinc-950 border border-slate-200 dark:border-zinc-700 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:border-[#6D5CE7]"
                      />
                    </div>

                    {winExists ? (
                      <div
                        className={`flex items-center justify-between gap-2 rounded-lg border px-3 py-2 ${
                          winPermanent
                            ? 'bg-emerald-50/70 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-800/60'
                            : 'bg-amber-50/70 dark:bg-amber-950/25 border-amber-200 dark:border-amber-800/60'
                        }`}
                      >
                        <div className="min-w-0">
                          <p
                            className={`text-xs font-semibold truncate ${
                              winPermanent
                                ? 'text-emerald-900 dark:text-emerald-200'
                                : 'text-amber-900 dark:text-amber-200'
                            }`}
                          >
                            {winFileName}
                          </p>
                          <p
                            className={`text-[11px] ${
                              winPermanent
                                ? 'text-emerald-700/80 dark:text-emerald-300/80'
                                : 'text-amber-700/85 dark:text-amber-300/85'
                            }`}
                          >
                            {winSizeLabel ? `${winSizeLabel} · ` : ''}
                            {winSourceLabel}
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => void handleDeleteInstaller('windows')}
                          className="h-8 px-2.5 rounded-lg bg-white dark:bg-zinc-900 hover:bg-red-50 dark:hover:bg-red-950/50 border border-red-200 dark:border-red-900/70 text-red-600 dark:text-red-400 text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer shrink-0"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span>{tr(lang, 'Hapus', 'Delete')}</span>
                        </button>
                      </div>
                    ) : (
                      <p className="text-[11px] text-slate-400 dark:text-zinc-500">
                        {tr(lang, 'Belum ada link atau file .exe yang diatur.', 'No .exe link or file configured yet.')}
                      </p>
                    )}

                    <div className="space-y-2">
                      <label className="w-full h-10 px-3 rounded-lg border border-dashed border-blue-300 dark:border-blue-700 bg-blue-50/60 dark:bg-blue-950/25 hover:bg-blue-100/70 dark:hover:bg-blue-950/45 text-blue-700 dark:text-blue-300 text-xs font-semibold flex items-center justify-center gap-2 transition-colors cursor-pointer">
                        {uploadingPlatform === 'windows' ? (
                          <>
                            <Loader2 className="w-4 h-4 animate-spin" />
                            <span>
                              {tr(
                                lang,
                                `Mengunggah... ${uploadProgress}%`,
                                `Uploading... ${uploadProgress}%`,
                              )}
                            </span>
                          </>
                        ) : (
                          <>
                            <Upload className="w-4 h-4" />
                            <span>
                              {winExists
                                ? tr(lang, 'Ganti / Upload File Windows (.exe)', 'Replace / Upload Windows (.exe)')
                                : tr(
                                    lang,
                                    'Atau Pilih & Upload File Windows (.exe)',
                                    'Or Select & Upload Windows (.exe) File',
                                  )}
                            </span>
                          </>
                        )}
                        <input
                          type="file"
                          accept=".exe"
                          disabled={uploadingPlatform !== null}
                          className="sr-only"
                          onChange={(e) => {
                            const file = e.target.files?.[0];
                            e.target.value = '';
                            if (file) void handleUploadInstaller('windows', file);
                          }}
                        />
                      </label>
                      {uploadingPlatform === 'windows' && (
                        <div className="w-full h-1.5 rounded-full bg-slate-200 dark:bg-zinc-800 overflow-hidden">
                          <div
                            className="h-full bg-blue-600 transition-all duration-150"
                            style={{ width: `${uploadProgress}%` }}
                          />
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Android .apk upload / link */}
                  <div className="rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-3.5 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2 text-xs font-bold text-slate-800 dark:text-slate-100">
                        <Smartphone className="w-4 h-4 text-emerald-500" />
                        <span>Android Mobile (.apk)</span>
                        {andExists && (
                          <span
                            className={`text-[10px] font-semibold px-2 py-0.5 rounded-full ${
                              andPermanent
                                ? 'bg-emerald-100 dark:bg-emerald-950/70 text-emerald-700 dark:text-emerald-300'
                                : 'bg-amber-100 dark:bg-amber-950/70 text-amber-700 dark:text-amber-300'
                            }`}
                          >
                            {andPermanent
                              ? tr(lang, 'Permanen', 'Permanent')
                              : tr(lang, 'Sementara', 'Temporary')}
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-1.5">
                        <input
                          type="text"
                          value={downloadsConfig.androidVersion}
                          onChange={(e) => {
                            downloadsDirtyRef.current = true;
                            setDownloadsConfig((prev) => ({ ...prev, androidVersion: e.target.value }));
                          }}
                          maxLength={40}
                          placeholder={tr(lang, 'Versi (v1.0.0)', 'Version')}
                          className="h-7 w-24 px-2 rounded-md bg-slate-50 dark:bg-zinc-950 border border-slate-200 dark:border-zinc-700 text-[11px] text-slate-900 dark:text-slate-100 focus:outline-none focus:border-[#6D5CE7]"
                        />
                        <input
                          type="text"
                          value={downloadsConfig.androidFileSize}
                          onChange={(e) => {
                            downloadsDirtyRef.current = true;
                            setDownloadsConfig((prev) => ({ ...prev, androidFileSize: e.target.value }));
                          }}
                          maxLength={40}
                          placeholder={tr(lang, 'Ukuran (~25 MB)', 'Size')}
                          className="h-7 w-24 px-2 rounded-md bg-slate-50 dark:bg-zinc-950 border border-slate-200 dark:border-zinc-700 text-[11px] text-slate-900 dark:text-slate-100 focus:outline-none focus:border-[#6D5CE7]"
                        />
                      </div>
                    </div>

                    <div>
                      <label className="block text-[11px] font-medium text-slate-600 dark:text-zinc-400 mb-1">
                        {tr(lang, 'Link Download .apk (Opsional, misal GitHub Releases / Google Drive)', 'Direct .apk Link (Optional, e.g. GitHub Releases / Google Drive)')}
                      </label>
                      <input
                        type="text"
                        value={
                          downloadsConfig.androidUrl.startsWith('/api/')
                            ? ''
                            : downloadsConfig.androidUrl
                        }
                        onChange={(e) => {
                          downloadsDirtyRef.current = true;
                          setDownloadsConfig((prev) => ({ ...prev, androidUrl: e.target.value }));
                        }}
                        maxLength={500}
                        placeholder="https://github.com/.../ZiiYou-App.apk"
                        className="w-full h-9 px-3 rounded-lg bg-slate-50 dark:bg-zinc-950 border border-slate-200 dark:border-zinc-700 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:border-[#6D5CE7]"
                      />
                    </div>

                    {andExists ? (
                      <div
                        className={`flex items-center justify-between gap-2 rounded-lg border px-3 py-2 ${
                          andPermanent
                            ? 'bg-emerald-50/70 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-800/60'
                            : 'bg-amber-50/70 dark:bg-amber-950/25 border-amber-200 dark:border-amber-800/60'
                        }`}
                      >
                        <div className="min-w-0">
                          <p
                            className={`text-xs font-semibold truncate ${
                              andPermanent
                                ? 'text-emerald-900 dark:text-emerald-200'
                                : 'text-amber-900 dark:text-amber-200'
                            }`}
                          >
                            {andFileName}
                          </p>
                          <p
                            className={`text-[11px] ${
                              andPermanent
                                ? 'text-emerald-700/80 dark:text-emerald-300/80'
                                : 'text-amber-700/85 dark:text-amber-300/85'
                            }`}
                          >
                            {andSizeLabel ? `${andSizeLabel} · ` : ''}
                            {andSourceLabel}
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => void handleDeleteInstaller('android')}
                          className="h-8 px-2.5 rounded-lg bg-white dark:bg-zinc-900 hover:bg-red-50 dark:hover:bg-red-950/50 border border-red-200 dark:border-red-900/70 text-red-600 dark:text-red-400 text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer shrink-0"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span>{tr(lang, 'Hapus', 'Delete')}</span>
                        </button>
                      </div>
                    ) : (
                      <p className="text-[11px] text-slate-400 dark:text-zinc-500">
                        {tr(lang, 'Belum ada link atau file .apk yang diatur.', 'No .apk link or file configured yet.')}
                      </p>
                    )}

                    <div className="space-y-2">
                      <label className="w-full h-10 px-3 rounded-lg border border-dashed border-emerald-300 dark:border-emerald-700 bg-emerald-50/60 dark:bg-emerald-950/25 hover:bg-emerald-100/70 dark:hover:bg-emerald-950/45 text-emerald-700 dark:text-emerald-300 text-xs font-semibold flex items-center justify-center gap-2 transition-colors cursor-pointer">
                        {uploadingPlatform === 'android' ? (
                          <>
                            <Loader2 className="w-4 h-4 animate-spin" />
                            <span>
                              {tr(
                                lang,
                                `Mengunggah... ${uploadProgress}%`,
                                `Uploading... ${uploadProgress}%`,
                              )}
                            </span>
                          </>
                        ) : (
                          <>
                            <Upload className="w-4 h-4" />
                            <span>
                              {andExists
                                ? tr(lang, 'Ganti / Upload File Android (.apk)', 'Replace / Upload Android (.apk)')
                                : tr(
                                    lang,
                                    'Atau Pilih & Upload File Android (.apk)',
                                    'Or Select & Upload Android (.apk) File',
                                  )}
                            </span>
                          </>
                        )}
                        <input
                          type="file"
                          accept=".apk"
                          disabled={uploadingPlatform !== null}
                          className="sr-only"
                          onChange={(e) => {
                            const file = e.target.files?.[0];
                            e.target.value = '';
                            if (file) void handleUploadInstaller('android', file);
                          }}
                        />
                      </label>
                      {uploadingPlatform === 'android' && (
                        <div className="w-full h-1.5 rounded-full bg-slate-200 dark:bg-zinc-800 overflow-hidden">
                          <div
                            className="h-full bg-emerald-600 transition-all duration-150"
                            style={{ width: `${uploadProgress}%` }}
                          />
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center justify-end pt-1">
                    <button
                      type="button"
                      disabled={downloadsSaving || uploadingPlatform !== null}
                      onClick={() => void handleSaveDownloads()}
                      className="h-9 px-4 rounded-lg bg-[#6D5CE7] hover:bg-[#5B46E5] disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      {downloadsSaving ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Save className="w-3.5 h-3.5" />
                      )}
                      <span>
                        {downloadsSaving
                          ? tr(lang, 'Menyimpan...', 'Saving...')
                          : tr(lang, 'Simpan Pengaturan Unduhan', 'Save Downloads Config')}
                      </span>
                    </button>
                  </div>

                  {downloadsFeedback && (
                    <p
                      className={`text-[11px] font-medium rounded-lg px-3 py-2 border ${
                        downloadsFeedback.tone === 'success'
                          ? 'text-[#0D9488] dark:text-[#2DD4BF] bg-teal-50 dark:bg-teal-950/40 border-teal-200 dark:border-teal-800'
                          : downloadsFeedback.tone === 'warning'
                            ? 'text-amber-800 dark:text-amber-200 bg-amber-50 dark:bg-amber-950/40 border-amber-200 dark:border-amber-800'
                            : 'text-red-700 dark:text-red-300 bg-red-50 dark:bg-red-950/40 border-red-200 dark:border-red-800'
                      }`}
                    >
                      {downloadsFeedback.message}
                    </p>
                  )}
                </div>
              </div>
            );
          })()}

          {activeTab === 'announcement' && (
            <div className="space-y-4">
              <div className="rounded-xl border border-violet-200 dark:border-violet-800/70 bg-violet-50/40 dark:bg-violet-950/25 p-4 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5">
                    <div className="w-8 h-8 rounded-lg bg-[#6D5CE7]/15 text-[#6D5CE7] dark:text-[#A78BFA] flex items-center justify-center shrink-0">
                      <Megaphone className="w-4 h-4" />
                    </div>
                    <div>
                      <h3 className="text-xs sm:text-sm font-semibold text-slate-900 dark:text-slate-100">
                        {tr(lang, 'Pemberitahuan Website (RapatOnline & Zii You!)', 'Website Announcement (RapatOnline & Zii You!)')}
                      </h3>
                      <p className="text-[11px] text-slate-500 dark:text-zinc-400">
                        {tr(
                          lang,
                          'Tampilkan pengumuman resmi sebagai Popup (dengan silang X) atau Full Screen sebelum masuk website.',
                          'Show an announcement as a Popup (with X close) or Full Screen before entering the website.',
                        )}
                      </p>
                    </div>
                  </div>
                  <label className="inline-flex items-center gap-2 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={announcementConfig.enabled}
                      onChange={(e) => {
                        announcementDirtyRef.current = true;
                        setAnnouncementConfig((prev) => ({
                          ...prev,
                          enabled: e.target.checked,
                        }));
                      }}
                      className="w-4 h-4 accent-[#6D5CE7] rounded cursor-pointer"
                    />
                    <span
                      className={`text-[11px] font-semibold px-2.5 py-0.5 rounded-full ${
                        announcementConfig.enabled
                          ? 'bg-[#10B981]/15 text-[#0D9488] dark:text-[#2DD4BF]'
                          : 'bg-slate-200 dark:bg-zinc-800 text-slate-600 dark:text-zinc-300'
                      }`}
                    >
                      {announcementConfig.enabled ? tr(lang, 'Aktif', 'Active') : tr(lang, 'Nonaktif', 'Off')}
                    </span>
                  </label>
                </div>

                {/* Target website & Display mode */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-1.5">
                    <label className="block text-[11px] font-semibold text-slate-700 dark:text-zinc-300">
                      {tr(lang, 'Tampilan Pemberitahuan', 'Display Mode')}
                    </label>
                    <div className="grid grid-cols-2 gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          announcementDirtyRef.current = true;
                          setAnnouncementConfig((prev) => ({ ...prev, displayMode: 'popup' }));
                        }}
                        className={`h-10 px-2.5 rounded-lg border text-[11px] font-semibold inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer ${
                          announcementConfig.displayMode === 'popup'
                            ? 'bg-[#6D5CE7] border-[#6D5CE7] text-white'
                            : 'bg-white dark:bg-zinc-900 border-slate-200 dark:border-zinc-700 text-slate-700 dark:text-zinc-200 hover:bg-slate-50 dark:hover:bg-zinc-800'
                        }`}
                      >
                        <PanelTop className="w-3.5 h-3.5 shrink-0" />
                        <span>{tr(lang, 'Popup (Silang X)', 'Popup (Close X)')}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          announcementDirtyRef.current = true;
                          setAnnouncementConfig((prev) => ({ ...prev, displayMode: 'fullscreen' }));
                        }}
                        className={`h-10 px-2.5 rounded-lg border text-[11px] font-semibold inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer ${
                          announcementConfig.displayMode === 'fullscreen'
                            ? 'bg-[#6D5CE7] border-[#6D5CE7] text-white'
                            : 'bg-white dark:bg-zinc-900 border-slate-200 dark:border-zinc-700 text-slate-700 dark:text-zinc-200 hover:bg-slate-50 dark:hover:bg-zinc-800'
                        }`}
                      >
                        <Maximize2 className="w-3.5 h-3.5 shrink-0" />
                        <span>{tr(lang, 'Full Screen', 'Full Screen')}</span>
                      </button>
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <label className="block text-[11px] font-semibold text-slate-700 dark:text-zinc-300">
                      {tr(lang, 'Tampilkan di Website', 'Target Website')}
                    </label>
                    <div className="grid grid-cols-3 gap-1">
                      {(
                        [
                          { id: 'both', label: tr(lang, 'Kedua Web', 'Both Sites') },
                          { id: 'rapatonline', label: 'RapatOnline' },
                          { id: 'ziiyou', label: 'Zii You!' },
                        ] as const
                      ).map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => {
                            announcementDirtyRef.current = true;
                            setAnnouncementConfig((prev) => ({ ...prev, targetSite: opt.id }));
                          }}
                          className={`h-10 px-2 rounded-lg border text-[11px] font-semibold transition-colors cursor-pointer truncate ${
                            announcementConfig.targetSite === opt.id
                              ? 'bg-[#0D9488] border-[#0D9488] text-white'
                              : 'bg-white dark:bg-zinc-900 border-slate-200 dark:border-zinc-700 text-slate-700 dark:text-zinc-200 hover:bg-slate-50 dark:hover:bg-zinc-800'
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                {/* Transition logo box settings */}
                <div className="rounded-xl border border-slate-200 dark:border-zinc-800 bg-white/90 dark:bg-zinc-900/90 p-3.5 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <p className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                        {tr(lang, 'Kotak Logo Geser Transisi (RapatOnline <-> Zii You!)', 'Sliding Transition Logo Box (RapatOnline <-> Zii You!)')}
                      </p>
                      <p className="text-[11px] text-slate-500 dark:text-zinc-400">
                        {tr(lang, 'Menampilkan animasi logo geser RapatOnline dan Zii You! di bagian atas pengumuman.', 'Displays animated RapatOnline <-> Zii You! logo at the top of the notice.')}
                      </p>
                    </div>
                    <label className="inline-flex items-center gap-2 cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={announcementConfig.showTransitionLogo}
                        onChange={(e) => {
                          announcementDirtyRef.current = true;
                          setAnnouncementConfig((prev) => ({
                            ...prev,
                            showTransitionLogo: e.target.checked,
                          }));
                        }}
                        className="w-4 h-4 accent-[#6D5CE7] rounded cursor-pointer"
                      />
                      <span className="text-[11px] font-semibold text-slate-700 dark:text-zinc-200">
                        {tr(lang, 'Tampilkan Logo', 'Show Logo')}
                      </span>
                    </label>
                  </div>

                  {announcementConfig.showTransitionLogo && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-center pt-1">
                      <label className="block space-y-1">
                        <span className="text-[11px] font-medium text-slate-600 dark:text-zinc-300">
                          {tr(lang, 'Tulisan Kecil di Kotak Logo', 'Small Transition Label')}
                        </span>
                        <input
                          type="text"
                          value={announcementConfig.transitionBadgeText}
                          onChange={(e) => {
                            announcementDirtyRef.current = true;
                            setAnnouncementConfig((prev) => ({
                              ...prev,
                              transitionBadgeText: e.target.value,
                            }));
                          }}
                          maxLength={60}
                          placeholder={tr(lang, 'Sementara masih transisi', 'Transition in progress')}
                          className="w-full h-9 px-3 rounded-lg bg-slate-50 dark:bg-zinc-950 border border-slate-200 dark:border-zinc-700 text-xs text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:border-[#6D5CE7]"
                        />
                      </label>
                      <div className="rounded-xl border border-violet-200/80 dark:border-violet-800/60 bg-violet-50/60 dark:bg-violet-950/30 px-3 py-2 flex flex-col items-center justify-center gap-1">
                        <span className="text-[10px] font-semibold text-[#6D5CE7] dark:text-[#A78BFA]">
                          {announcementConfig.transitionBadgeText.trim() ||
                            tr(lang, 'Sementara masih transisi', 'Transition in progress')}
                        </span>
                        <ZiiYouLogo size="md" className="w-7 h-7 shrink-0" showWordmark forceSlideTransition />
                      </div>
                    </div>
                  )}
                </div>

                {/* Title & Message */}
                <div className="space-y-3">
                  <label className="block space-y-1">
                    <span className="text-[11px] font-semibold text-slate-700 dark:text-zinc-300">
                      {tr(lang, 'Tulisan Besar (Judul Pengumuman)', 'Large Heading (Announcement Title)')}
                    </span>
                    <input
                      type="text"
                      value={announcementConfig.title}
                      onChange={(e) => {
                        announcementDirtyRef.current = true;
                        setAnnouncementConfig((prev) => ({ ...prev, title: e.target.value }));
                      }}
                      maxLength={120}
                      placeholder={tr(
                        lang,
                        'Contoh: RapatOnline Kini Bertransisi ke Zii You!',
                        'e.g., RapatOnline is Transitioning to Zii You!',
                      )}
                      className="w-full h-10 px-3 rounded-lg bg-white dark:bg-zinc-950 border border-slate-200 dark:border-zinc-700 text-sm font-semibold text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:border-[#6D5CE7]"
                    />
                  </label>

                  <label className="block space-y-1">
                    <span className="text-[11px] font-semibold text-slate-700 dark:text-zinc-300">
                      {tr(lang, 'Isi Pengumuman', 'Announcement Message')}
                    </span>
                    <textarea
                      rows={4}
                      value={announcementConfig.message}
                      onChange={(e) => {
                        announcementDirtyRef.current = true;
                        setAnnouncementConfig((prev) => ({ ...prev, message: e.target.value }));
                      }}
                      maxLength={2000}
                      placeholder={tr(
                        lang,
                        'Ketik isi pengumuman lengkap untuk pengunjung di sini...',
                        'Type the full announcement message for visitors here...',
                      )}
                      className="w-full p-3 rounded-lg bg-white dark:bg-zinc-950 border border-slate-200 dark:border-zinc-700 text-xs sm:text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:border-[#6D5CE7] resize-y"
                    />
                  </label>
                </div>

                {/* Optional Button Link + Custom Button Text */}
                <div className="rounded-xl border border-slate-200 dark:border-zinc-800 bg-white/90 dark:bg-zinc-900/90 p-3.5 space-y-2.5">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-800 dark:text-slate-100">
                    <Link2 className="w-3.5 h-3.5 text-[#6D5CE7] dark:text-[#A78BFA]" />
                    <span>{tr(lang, 'Tombol & Link (Opsional)', 'Button & Link (Optional)')}</span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <label className="block space-y-1">
                      <span className="text-[11px] font-medium text-slate-600 dark:text-zinc-300">
                        {tr(lang, 'Link Tujuan (kosongkan jika tidak perlu)', 'Target URL (leave empty if not needed)')}
                      </span>
                      <input
                        type="text"
                        value={announcementConfig.buttonUrl}
                        onChange={(e) => {
                          announcementDirtyRef.current = true;
                          setAnnouncementConfig((prev) => ({ ...prev, buttonUrl: e.target.value }));
                        }}
                        maxLength={500}
                        placeholder="https://ziiyou.com"
                        className="w-full h-9 px-3 rounded-lg bg-slate-50 dark:bg-zinc-950 border border-slate-200 dark:border-zinc-700 text-xs font-mono text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:border-[#6D5CE7]"
                      />
                    </label>
                    <label className="block space-y-1">
                      <span className="text-[11px] font-medium text-slate-600 dark:text-zinc-300">
                        {tr(lang, 'Pesan / Tulisan di Tombol (ketik sendiri)', 'Custom Button Text')}
                      </span>
                      <input
                        type="text"
                        value={announcementConfig.buttonText}
                        onChange={(e) => {
                          announcementDirtyRef.current = true;
                          setAnnouncementConfig((prev) => ({ ...prev, buttonText: e.target.value }));
                        }}
                        maxLength={60}
                        placeholder={tr(lang, 'Contoh: Kunjungi Zii You! / Oke Mengerti', 'e.g., Visit Zii You! / Got It')}
                        className="w-full h-9 px-3 rounded-lg bg-slate-50 dark:bg-zinc-950 border border-slate-200 dark:border-zinc-700 text-xs text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:border-[#6D5CE7]"
                      />
                    </label>
                  </div>
                </div>

                {/* Actions: Preview & Save */}
                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {onPreviewAnnouncement && (
                      <>
                        <button
                          type="button"
                          onClick={() =>
                            onPreviewAnnouncement({ ...announcementConfig, displayMode: 'popup' })
                          }
                          className="h-8 px-3 rounded-lg bg-white dark:bg-zinc-900 hover:bg-slate-50 dark:hover:bg-zinc-800 border border-slate-200 dark:border-zinc-700 text-xs font-medium text-slate-700 dark:text-zinc-200 inline-flex items-center gap-1.5 cursor-pointer"
                        >
                          <PanelTop className="w-3.5 h-3.5 text-[#6D5CE7]" />
                          <span>{tr(lang, 'Preview Popup', 'Preview Popup')}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            onPreviewAnnouncement({ ...announcementConfig, displayMode: 'fullscreen' })
                          }
                          className="h-8 px-3 rounded-lg bg-white dark:bg-zinc-900 hover:bg-slate-50 dark:hover:bg-zinc-800 border border-slate-200 dark:border-zinc-700 text-xs font-medium text-slate-700 dark:text-zinc-200 inline-flex items-center gap-1.5 cursor-pointer"
                        >
                          <Maximize2 className="w-3.5 h-3.5 text-[#6D5CE7]" />
                          <span>{tr(lang, 'Preview Full Screen', 'Preview Full Screen')}</span>
                        </button>
                      </>
                    )}
                  </div>
                  <button
                    type="button"
                    disabled={announcementSaving}
                    onClick={() => void handleSaveAnnouncement()}
                    className="h-9 px-4 rounded-lg bg-[#6D5CE7] hover:bg-[#5B46E5] disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    {announcementSaving ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Save className="w-3.5 h-3.5" />
                    )}
                    <span>
                      {announcementSaving
                        ? tr(lang, 'Menyimpan...', 'Saving...')
                        : tr(lang, 'Simpan Pengumuman', 'Save Announcement')}
                    </span>
                  </button>
                </div>

                {announcementFeedback && (
                  <p
                    className={`text-[11px] font-medium rounded-lg px-3 py-2 border ${
                      announcementFeedback.ok
                        ? 'text-[#0D9488] dark:text-[#2DD4BF] bg-teal-50 dark:bg-teal-950/40 border-teal-200 dark:border-teal-800'
                        : 'text-red-700 dark:text-red-300 bg-red-50 dark:bg-red-950/40 border-red-200 dark:border-red-800'
                    }`}
                  >
                    {announcementFeedback.message}
                  </p>
                )}
              </div>
            </div>
          )}

          {activeTab === 'analytics' && (() => {
            const handleSyncToServer = async () => {
              setServerAnalyticsBusy(true);
              setServerAnalyticsNotice(null);
              try {
                const token = await auth.currentUser?.getIdToken().catch(() => '');
                if (!token) throw new Error(tr(lang, 'Login Admin diperlukan.', 'Admin login required.'));
                const res = await fetch('/api/admin/analytics/import', {
                  method: 'POST',
                  headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${token}`,
                  },
                  body: JSON.stringify({
                    meetings: analyticsMeetings,
                    users: analyticsUsers,
                    source: 'firestore-sync',
                  }),
                });
                const data = (await res.json().catch(() => ({}))) as {
                  ok?: boolean;
                  error?: string;
                  meetingsCount?: number;
                  usersCount?: number;
                  updatedAt?: number;
                };
                if (!res.ok || !data.ok) {
                  throw new Error(data.error || tr(lang, 'Gagal menyinkronkan ke server.', 'Failed to sync to server.'));
                }
                if (typeof data.updatedAt === 'number') setServerAnalyticsUpdatedAt(data.updatedAt);
                setServerAnalyticsNotice({
                  type: 'ok',
                  text: tr(
                    lang,
                    `Tersinkron ke server ZiiYou: ${data.meetingsCount ?? 0} rapat & ${data.usersCount ?? 0} user.`,
                    `Synced to ZiiYou server: ${data.meetingsCount ?? 0} meetings & ${data.usersCount ?? 0} users.`,
                  ),
                });
              } catch (err) {
                setServerAnalyticsNotice({
                  type: 'error',
                  text: err instanceof Error ? err.message : tr(lang, 'Gagal sinkronisasi.', 'Sync failed.'),
                });
              } finally {
                setServerAnalyticsBusy(false);
              }
            };

            const handleImportJsonFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
              const file = e.target.files?.[0];
              e.target.value = '';
              if (!file) return;
              setServerAnalyticsBusy(true);
              setServerAnalyticsNotice(null);
              try {
                const rawText = await file.text();
                const parsed: unknown = JSON.parse(rawText);
                const parsedObj =
                  parsed && typeof parsed === 'object' && !Array.isArray(parsed)
                    ? (parsed as { meetings?: unknown; users?: unknown })
                    : null;
                const parsedMeetings = parsedObj?.meetings
                  ? Array.isArray(parsedObj.meetings)
                    ? parsedObj.meetings
                    : []
                  : Array.isArray(parsed)
                    ? parsed
                    : [];
                const parsedUsers = parsedObj && Array.isArray(parsedObj.users) ? parsedObj.users : [];
                if (parsedMeetings.length === 0 && parsedUsers.length === 0) {
                  throw new Error(tr(lang, 'Format file analytics JSON tidak valid atau kosong.', 'Invalid or empty analytics JSON file.'));
                }
                const token = await auth.currentUser?.getIdToken().catch(() => '');
                if (!token) throw new Error(tr(lang, 'Login Admin diperlukan.', 'Admin login required.'));
                const res = await fetch('/api/admin/analytics/import', {
                  method: 'POST',
                  headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${token}`,
                  },
                  body: JSON.stringify({
                    meetings: parsedMeetings,
                    users: parsedUsers,
                    source: file.name,
                  }),
                });
                const data = (await res.json().catch(() => ({}))) as {
                  ok?: boolean;
                  error?: string;
                  meetingsCount?: number;
                  usersCount?: number;
                  updatedAt?: number;
                  meetings?: MeetingRecord[];
                  users?: UserProfileRecord[];
                };
                if (!res.ok || !data.ok) {
                  throw new Error(data.error || tr(lang, 'Format file analytics JSON tidak valid.', 'Invalid analytics JSON file.'));
                }
                if (typeof data.updatedAt === 'number') setServerAnalyticsUpdatedAt(data.updatedAt);
                if (Array.isArray(data.meetings)) {
                  const mMap = new Map<string, MeetingRecord>();
                  for (const m of data.meetings) if (m?.id) mMap.set(m.id, m);
                  for (const m of analyticsMeetings) if (m?.id) mMap.set(m.id, m);
                  setAnalyticsMeetings(Array.from(mMap.values()).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0)));
                }
                if (Array.isArray(data.users)) {
                  const uMap = new Map<string, UserProfileRecord>();
                  for (const u of data.users) if (u?.uid) uMap.set(u.uid, u);
                  for (const u of analyticsUsers) if (u?.uid) uMap.set(u.uid, u);
                  setAnalyticsUsers(Array.from(uMap.values()).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)));
                }
                setServerAnalyticsNotice({
                  type: 'ok',
                  text: tr(
                    lang,
                    `Berhasil impor ke server ZiiYou: total ${data.meetingsCount ?? 0} rapat & ${data.usersCount ?? 0} user.`,
                    `Imported to ZiiYou server: ${data.meetingsCount ?? 0} meetings & ${data.usersCount ?? 0} users total.`,
                  ),
                });
              } catch (err) {
                setServerAnalyticsNotice({
                  type: 'error',
                  text: err instanceof Error ? err.message : tr(lang, 'Gagal mengimpor JSON analytics.', 'Failed to import analytics JSON.'),
                });
              } finally {
                setServerAnalyticsBusy(false);
              }
            };

            const handleExportJson = () => {
              const payload = {
                exportedAt: new Date().toISOString(),
                source: 'ziiyou-analytics',
                meetings: analyticsMeetings,
                users: analyticsUsers,
              };
              const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
              const url = URL.createObjectURL(blob);
              const a = document.createElement('a');
              a.href = url;
              a.download = `ziiyou-analytics-${new Date().toISOString().slice(0, 10)}.json`;
              document.body.appendChild(a);
              a.click();
              a.remove();
              window.setTimeout(() => URL.revokeObjectURL(url), 1000);
            };

            const handleExportCsv = () => {
              const esc = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
              const lines = [
                ['Type', 'ID', 'Title/Name', 'RoomCode', 'Status', 'Participants', 'CreatedAt', 'UpdatedAt'].map(esc).join(','),
                ...analyticsMeetings.map((m) =>
                  [
                    'meeting',
                    m.id,
                    m.title,
                    m.roomCode,
                    m.status,
                    m.participantCount || 1,
                    m.createdAt ? new Date(m.createdAt).toISOString() : '',
                    m.updatedAt ? new Date(m.updatedAt).toISOString() : '',
                  ]
                    .map(esc)
                    .join(','),
                ),
                ...analyticsUsers.map((u) =>
                  [
                    'user',
                    u.uid,
                    u.displayName,
                    '',
                    'registered',
                    '',
                    u.createdAt ? new Date(u.createdAt).toISOString() : '',
                    u.updatedAt ? new Date(u.updatedAt).toISOString() : '',
                  ]
                    .map(esc)
                    .join(','),
                ),
              ];
              const blob = new Blob([`\uFEFF${lines.join('\n')}`], { type: 'text/csv;charset=utf-8;' });
              const url = URL.createObjectURL(blob);
              const a = document.createElement('a');
              a.href = url;
              a.download = `ziiyou-analytics-${new Date().toISOString().slice(0, 10)}.csv`;
              document.body.appendChild(a);
              a.click();
              a.remove();
              window.setTimeout(() => URL.revokeObjectURL(url), 1000);
            };

            return (
            <div className="space-y-4">
              {analyticsError && (
                <div className="p-3 rounded-lg bg-amber-50 dark:bg-amber-950/50 border border-amber-200 dark:border-amber-800 text-xs text-amber-800 dark:text-amber-200">
                  {analyticsError}
                </div>
              )}

              {/* Server Analytics Sync / Import / Export Bar */}
              <div className="rounded-xl border border-indigo-200 dark:border-indigo-800/70 bg-indigo-50/45 dark:bg-indigo-950/25 p-3 flex flex-wrap items-center justify-between gap-2">
                <div className="text-[11px] text-slate-600 dark:text-zinc-300 min-w-0">
                  <p className="font-semibold text-slate-800 dark:text-slate-100">
                    {tr(lang, 'Sinkronisasi & Impor Data Analytics Server ZiiYou', 'ZiiYou Server Analytics Sync & Import')}
                  </p>
                  <p className="text-[10px] text-slate-500 dark:text-zinc-400">
                    {serverAnalyticsUpdatedAt > 0
                      ? `${tr(lang, 'Terakhir masuk ke server:', 'Last synced to server:')} ${new Date(serverAnalyticsUpdatedAt).toLocaleString(getDateLocale(lang))}`
                      : tr(lang, 'Belum ada snapshot analytics yang disinkronkan ke server ZiiYou.', 'No analytics snapshot synced to ZiiYou server yet.')}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                  <input
                    ref={importAnalyticsInputRef}
                    type="file"
                    accept="application/json,.json"
                    onChange={(e) => void handleImportJsonFile(e)}
                    className="hidden"
                  />
                  <button
                    type="button"
                    onClick={() => void handleSyncToServer()}
                    disabled={serverAnalyticsBusy}
                    className="h-7 px-2.5 rounded-lg bg-[#6D5CE7] hover:bg-[#5B46E5] disabled:opacity-60 text-white text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer"
                  >
                    {serverAnalyticsBusy ? <Loader2 className="w-3 h-3 animate-spin" /> : <RefreshCw className="w-3 h-3" />}
                    <span>{tr(lang, 'Sinkron ke Server', 'Sync to Server')}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => importAnalyticsInputRef.current?.click()}
                    disabled={serverAnalyticsBusy}
                    className="h-7 px-2.5 rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 hover:bg-slate-50 dark:hover:bg-zinc-800 text-slate-700 dark:text-zinc-200 text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer"
                  >
                    <Upload className="w-3 h-3" />
                    <span>{tr(lang, 'Impor JSON', 'Import JSON')}</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleExportCsv}
                    className="h-7 px-2.5 rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 hover:bg-slate-50 dark:hover:bg-zinc-800 text-slate-700 dark:text-zinc-200 text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer"
                  >
                    <Download className="w-3 h-3" />
                    <span>CSV</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleExportJson}
                    className="h-7 px-2.5 rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 hover:bg-slate-50 dark:hover:bg-zinc-800 text-slate-700 dark:text-zinc-200 text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer"
                  >
                    <Download className="w-3 h-3" />
                    <span>JSON</span>
                  </button>
                </div>
              </div>

              {serverAnalyticsNotice && (
                <div
                  className={`p-2.5 rounded-lg border text-[11px] flex items-center gap-2 ${
                    serverAnalyticsNotice.type === 'ok'
                      ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300'
                      : 'bg-red-50 dark:bg-red-950/40 border-red-200 dark:border-red-800 text-red-700 dark:text-red-300'
                  }`}
                >
                  {serverAnalyticsNotice.type === 'ok' ? (
                    <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                  ) : (
                    <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                  )}
                  <span>{serverAnalyticsNotice.text}</span>
                </div>
              )}

              {/* 0. Kunjungan Web (Pageviews) + Baseline Input */}
              {(() => {
                const last14Days = Array.from({ length: 14 }, (_, idx) => {
                  const d = new Date();
                  d.setDate(d.getDate() - (13 - idx));
                  const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
                  return {
                    key,
                    label: `${d.getDate()}/${d.getMonth() + 1}`,
                    count: webVisits?.dailyByDate?.[key] || 0,
                  };
                });
                const maxDayCount = Math.max(1, ...last14Days.map((x) => x.count));

                const handleSaveBaseline = async () => {
                  setBaselineSaving(true);
                  setServerAnalyticsNotice(null);
                  try {
                    const token = await auth.currentUser?.getIdToken().catch(() => '');
                    if (!token) throw new Error(tr(lang, 'Login Admin diperlukan.', 'Admin login required.'));
                    const val = Math.max(0, Math.floor(Number(baselineInput) || 0));
                    const note = baselineNoteInput.trim() || 'Baseline AI Studio Analytics';

                    // Save permanently to Firestore first
                    try {
                      const fsSaved = await saveWebVisitBaselineInFirestore(val, note);
                      setWebVisits(fsSaved);
                      setWebVisitsFallbackNote(false);
                      setBaselineInput(String(fsSaved.baselineVisits));
                      setBaselineNoteInput(fsSaved.baselineNote || '');
                      // Best-effort sync to server cache too
                      void fetch('/api/admin/analytics/visits/baseline', {
                        method: 'POST',
                        headers: {
                          'Content-Type': 'application/json',
                          Authorization: `Bearer ${token}`,
                        },
                        body: JSON.stringify({ baselineVisits: val, baselineNote: note }),
                      }).catch(() => undefined);
                      setServerAnalyticsNotice({
                        type: 'ok',
                        text: tr(
                          lang,
                          `Baseline kunjungan disimpan permanen di Firestore (${fsSaved.baselineVisits.toLocaleString()}). Total gabungan sekarang ${fsSaved.totalCombinedVisits.toLocaleString()}.`,
                          `Visit baseline saved permanently to Firestore (${fsSaved.baselineVisits.toLocaleString()}). Combined total is now ${fsSaved.totalCombinedVisits.toLocaleString()}.`,
                        ),
                      });
                      return;
                    } catch {
                      // Fall back to server storage if Firestore rules aren't published on ziiyou-app yet
                    }

                    const res = await fetch('/api/admin/analytics/visits/baseline', {
                      method: 'POST',
                      headers: {
                        'Content-Type': 'application/json',
                        Authorization: `Bearer ${token}`,
                      },
                      body: JSON.stringify({
                        baselineVisits: val,
                        baselineNote: note,
                      }),
                    });
                    const data = (await res.json().catch(() => ({}))) as {
                      ok?: boolean;
                      error?: string;
                      visits?: WebVisitsSummary;
                    };
                    if (!res.ok || !data.ok || !data.visits) {
                      throw new Error(data.error || tr(lang, 'Gagal menyimpan baseline.', 'Failed to save baseline.'));
                    }
                    setWebVisits({ ...data.visits, source: 'server' });
                    setWebVisitsFallbackNote(true);
                    setBaselineInput(String(data.visits.baselineVisits));
                    setBaselineNoteInput(data.visits.baselineNote || '');
                    setServerAnalyticsNotice({
                      type: 'ok',
                      text: tr(
                        lang,
                        `Baseline tersimpan sementara di server (${data.visits.baselineVisits.toLocaleString()}). Perbarui Firestore Rules di ziiyou-app agar permanen.`,
                        `Baseline saved temporarily on server (${data.visits.baselineVisits.toLocaleString()}). Update Firestore Rules on ziiyou-app to make it permanent.`,
                      ),
                    });
                  } catch (err) {
                    setServerAnalyticsNotice({
                      type: 'error',
                      text: err instanceof Error ? err.message : tr(lang, 'Gagal menyimpan baseline.', 'Failed to save baseline.'),
                    });
                  } finally {
                    setBaselineSaving(false);
                  }
                };

                return (
                  <div className="rounded-xl border border-teal-200 dark:border-teal-800/70 bg-teal-50/40 dark:bg-teal-950/20 p-4 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100 flex flex-wrap items-center gap-1.5">
                          <Globe className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400" />
                          <span>{tr(lang, 'Kunjungan Web (Pageviews)', 'Web Visits (Pageviews)')}</span>
                          {webVisits?.source === 'firestore' && (
                            <span className="px-1.5 py-0.5 rounded bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 text-[9px] font-semibold">
                              {tr(lang, 'Permanen (Firestore)', 'Permanent (Firestore)')}
                            </span>
                          )}
                          {webVisitsFallbackNote && (
                            <span className="px-1.5 py-0.5 rounded bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 text-[9px] font-semibold">
                              {tr(lang, 'Mode Sementara — Perbarui Firestore Rules', 'Temporary — Update Firestore Rules')}
                            </span>
                          )}
                        </h3>
                        <p className="text-[10px] text-slate-500 dark:text-zinc-400">
                          {tr(
                            lang,
                            'Dihitung otomatis tiap sesi baru yang membuka ZiiYou + baseline manual dari AI Studio Analytics.',
                            'Automatically counts every new browser session opening ZiiYou + manual baseline from AI Studio Analytics.',
                          )}
                        </p>
                      </div>
                    </div>

                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                      <div className="rounded-lg bg-white/90 dark:bg-zinc-900/80 border border-slate-200 dark:border-zinc-800 p-2.5">
                        <p className="text-[10px] text-slate-500 dark:text-zinc-400">{tr(lang, 'Total Kunjungan', 'Total Visits')}</p>
                        <p className="text-lg font-bold text-teal-700 dark:text-teal-300 tabular-nums">
                          {(webVisits?.totalCombinedVisits ?? 0).toLocaleString()}
                        </p>
                      </div>
                      <div className="rounded-lg bg-white/90 dark:bg-zinc-900/80 border border-slate-200 dark:border-zinc-800 p-2.5">
                        <p className="text-[10px] text-slate-500 dark:text-zinc-400">{tr(lang, 'Hari Ini', 'Today')}</p>
                        <p className="text-lg font-bold text-slate-900 dark:text-white tabular-nums">
                          {(webVisits?.todayVisits ?? 0).toLocaleString()}
                        </p>
                      </div>
                      <div className="rounded-lg bg-white/90 dark:bg-zinc-900/80 border border-slate-200 dark:border-zinc-800 p-2.5">
                        <p className="text-[10px] text-slate-500 dark:text-zinc-400">{tr(lang, 'Bulan Ini', 'This Month')}</p>
                        <p className="text-lg font-bold text-slate-900 dark:text-white tabular-nums">
                          {(webVisits?.monthVisits ?? 0).toLocaleString()}
                        </p>
                      </div>
                      <div className="rounded-lg bg-white/90 dark:bg-zinc-900/80 border border-slate-200 dark:border-zinc-800 p-2.5">
                        <p className="text-[10px] text-slate-500 dark:text-zinc-400">{tr(lang, 'Kunjungan Baru (Live)', 'Live Recorded')}</p>
                        <p className="text-lg font-bold text-indigo-600 dark:text-indigo-400 tabular-nums">
                          {(webVisits?.totalLiveVisits ?? 0).toLocaleString()}
                        </p>
                      </div>
                    </div>

                    {/* Mini 14-day bar chart */}
                    <div className="pt-1">
                      <div className="grid grid-cols-14 gap-1 items-end h-14 border-b border-slate-200 dark:border-zinc-800 pb-1">
                        {last14Days.map((day) => {
                          const h = day.count > 0 ? Math.max(12, Math.round((day.count / maxDayCount) * 100)) : 4;
                          return (
                            <div
                              key={day.key}
                              title={`${day.key}: ${day.count}`}
                              className="h-full flex items-end justify-center"
                            >
                              <div
                                style={{ height: `${h}%` }}
                                className={`w-full rounded-t-xs ${
                                  day.count > 0 ? 'bg-teal-500 dark:bg-teal-400' : 'bg-slate-200 dark:bg-zinc-800'
                                }`}
                              />
                            </div>
                          );
                        })}
                      </div>
                      <div className="flex justify-between text-[9px] text-slate-400 pt-0.5 font-mono">
                        <span>{last14Days[0]?.label}</span>
                        <span>{tr(lang, '14 hari terakhir', 'Last 14 days')}</span>
                        <span>{last14Days[13]?.label}</span>
                      </div>
                    </div>

                    {/* Baseline input from AI Studio Analytics */}
                    <div className="flex flex-wrap items-center gap-2 pt-1 border-t border-teal-200/60 dark:border-teal-900/60">
                      <input
                        type="number"
                        min={0}
                        value={baselineInput}
                        onChange={(e) => setBaselineInput(e.target.value)}
                        placeholder={tr(lang, 'Baseline (mis. angka AI Studio)', 'Baseline (e.g. AI Studio total)')}
                        className="h-7 w-40 px-2 rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-[11px] text-slate-800 dark:text-slate-100 tabular-nums focus:outline-none focus:border-teal-500"
                      />
                      <input
                        type="text"
                        value={baselineNoteInput}
                        onChange={(e) => setBaselineNoteInput(e.target.value)}
                        placeholder={tr(lang, 'Catatan (opsional)', 'Note (optional)')}
                        maxLength={120}
                        className="h-7 flex-1 min-w-[140px] px-2 rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-[11px] text-slate-800 dark:text-slate-100 focus:outline-none focus:border-teal-500"
                      />
                      <button
                        type="button"
                        onClick={() => void handleSaveBaseline()}
                        disabled={baselineSaving}
                        className="h-7 px-3 rounded-lg bg-teal-600 hover:bg-teal-700 disabled:opacity-60 text-white text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer shrink-0"
                      >
                        {baselineSaving ? <Loader2 className="w-3 h-3 animate-spin" /> : <Save className="w-3 h-3" />}
                        <span>{tr(lang, 'Simpan Baseline', 'Save Baseline')}</span>
                      </button>
                    </div>
                  </div>
                );
              })()}

              {/* 1. Ringkasan Selama Ini (All-Time KPIs) */}
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-xs font-semibold text-slate-800 dark:text-slate-100 flex items-center gap-1.5">
                    <TrendingUp className="w-3.5 h-3.5 text-[#6D5CE7]" />
                    <span>{tr(lang, 'Ringkasan Selama Ini (All-Time)', 'All-Time Summary')}</span>
                  </h3>
                  <span className="text-[11px] text-slate-500 dark:text-zinc-400 tabular-nums">
                    {tr(lang, 'Live sekarang', 'Live now')}: {activeMeetings.length} {tr(lang, 'ruang', 'rooms')} · {serverStats?.totalConnectedSockets ?? 0} {tr(lang, 'koneksi', 'connections')}
                  </span>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                  <div className="rounded-xl border border-slate-200 dark:border-zinc-800 bg-slate-50/70 dark:bg-zinc-950 p-3 space-y-1">
                    <p className="text-[11px] text-slate-500 dark:text-zinc-400 font-medium">{tr(lang, 'Total Rapat', 'Total Meetings')}</p>
                    <p className="text-xl font-bold text-slate-900 dark:text-white tabular-nums">
                      {totalMeetingsAllTime}
                    </p>
                    <p className="text-[10px] text-slate-500 dark:text-zinc-400">
                      {endedMeetingsCount} {tr(lang, 'selesai', 'ended')} · {scheduledMeetingsCount} {tr(lang, 'terjadwal', 'scheduled')}
                    </p>
                  </div>

                  <div className="rounded-xl border border-slate-200 dark:border-zinc-800 bg-slate-50/70 dark:bg-zinc-950 p-3 space-y-1">
                    <p className="text-[11px] text-slate-500 dark:text-zinc-400 font-medium">{tr(lang, 'Total Peserta', 'Total Participants')}</p>
                    <p className="text-xl font-bold text-[#0D9488] dark:text-[#2DD4BF] tabular-nums">
                      {totalParticipantsAllTime}
                    </p>
                    <p className="text-[10px] text-slate-500 dark:text-zinc-400">
                      {tr(lang, 'Rata-rata', 'Avg')} {avgParticipantsPerMeeting}/{tr(lang, 'rapat', 'meeting')} · {tr(lang, 'Puncak', 'Peak')} {peakParticipants}
                    </p>
                  </div>

                  <div className="rounded-xl border border-slate-200 dark:border-zinc-800 bg-slate-50/70 dark:bg-zinc-950 p-3 space-y-1">
                    <p className="text-[11px] text-slate-500 dark:text-zinc-400 font-medium">{tr(lang, 'Total User Login', 'Signed-in Users')}</p>
                    <p className="text-xl font-bold text-[#6D5CE7] dark:text-[#A78BFA] tabular-nums">
                      {totalUsersAllTime}
                    </p>
                    <p className="text-[10px] text-slate-500 dark:text-zinc-400">
                      +{newUsersThisMonth} {tr(lang, 'user baru bulan ini', 'new users this month')}
                    </p>
                  </div>

                  <div className="rounded-xl border border-slate-200 dark:border-zinc-800 bg-slate-50/70 dark:bg-zinc-950 p-3 space-y-1">
                    <p className="text-[11px] text-slate-500 dark:text-zinc-400 font-medium">{tr(lang, 'User Aktif Bulan Ini', 'Active Users This Month')}</p>
                    <p className="text-xl font-bold text-slate-900 dark:text-white tabular-nums">
                      {activeUsersThisMonth}
                    </p>
                    <p className="text-[10px] text-slate-500 dark:text-zinc-400">
                      {formatMonthLong(currentMonthKey, lang)}
                    </p>
                  </div>
                </div>
              </div>

              {/* 2. Statistik Tiap Bulan (Chart + Monthly Table) */}
              <div className="rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 p-4 space-y-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
                      <Calendar className="w-3.5 h-3.5 text-[#6D5CE7]" />
                      <span>{tr(lang, 'Statistik Tiap Bulan', 'Monthly Statistics')}</span>
                    </h3>
                    <p className="text-[11px] text-slate-500 dark:text-zinc-400">
                      {tr(lang, 'Tren aktivitas rapat, peserta tercatat, dan pendaftaran user baru per bulan.', 'Trends of meetings, recorded participants, and new user sign-ups per month.')}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      aria-label={tr(lang, 'Pilih rentang bulan', 'Select month range')}
                      value={selectedYear}
                      onChange={(e) => setSelectedYear(e.target.value)}
                      className="h-7 px-2 rounded-lg border border-slate-200 dark:border-zinc-700 bg-slate-50 dark:bg-zinc-900 text-[11px] font-medium text-slate-700 dark:text-zinc-200 focus:outline-none"
                    >
                      <option value="recent12">{tr(lang, '12 Bulan Terakhir', 'Last 12 Months')}</option>
                      {availableYears.map((yr) => (
                        <option key={yr} value={yr}>
                          {tr(lang, 'Tahun', 'Year')} {yr}
                        </option>
                      ))}
                    </select>

                    <div className="inline-flex rounded-lg border border-slate-200 dark:border-zinc-700 bg-slate-50 dark:bg-zinc-900 p-0.5">
                      {([
                        { id: 'meetings', label: tr(lang, 'Rapat', 'Meetings') },
                        { id: 'participants', label: tr(lang, 'Peserta', 'Participants') },
                        { id: 'users', label: tr(lang, 'User Baru', 'New Users') },
                      ] as const).map((m) => (
                        <button
                          key={m.id}
                          type="button"
                          onClick={() => setChartMetric(m.id)}
                          className={`h-6 px-2 rounded-md text-[11px] font-semibold transition-colors cursor-pointer ${
                            chartMetric === m.id
                              ? 'bg-[#6D5CE7] text-white'
                              : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-white'
                          }`}
                        >
                          {m.label}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                {/* Responsive Bar Chart */}
                <div className="pt-2">
                  <div className="grid grid-cols-12 gap-1 sm:gap-2 items-end h-36 px-1 border-b border-slate-200 dark:border-zinc-800 pb-1.5">
                    {monthlyRows.map((row) => {
                      const val =
                        chartMetric === 'meetings'
                          ? row.meetingsCount
                          : chartMetric === 'participants'
                            ? row.participantsTotal
                            : row.newUsersCount;
                      const pct = val > 0 ? Math.max(8, Math.round((val / maxChartValue) * 100)) : 2;
                      const barColor =
                        chartMetric === 'meetings'
                          ? row.isCurrent
                            ? 'bg-[#6D5CE7]'
                            : 'bg-[#6D5CE7]/75 hover:bg-[#6D5CE7]'
                          : chartMetric === 'participants'
                            ? row.isCurrent
                              ? 'bg-[#10B981]'
                              : 'bg-[#10B981]/75 hover:bg-[#10B981]'
                            : row.isCurrent
                              ? 'bg-[#EA580C]'
                              : 'bg-[#EA580C]/75 hover:bg-[#EA580C]';

                      return (
                        <div
                          key={row.key}
                          title={`${row.longLabel}: ${row.meetingsCount} ${tr(lang, 'rapat', 'meetings')} · ${row.participantsTotal} ${tr(lang, 'peserta', 'participants')} · ${row.newUsersCount} ${tr(lang, 'user baru', 'new users')}`}
                          className="h-full flex flex-col items-center justify-end gap-1 group"
                        >
                          <span className="text-[10px] font-semibold text-slate-600 dark:text-zinc-300 tabular-nums leading-none">
                            {val > 0 ? val : ''}
                          </span>
                          <div className="w-full flex-1 flex items-end justify-center">
                            <div
                              style={{ height: `${pct}%` }}
                              className={`w-full max-w-[26px] rounded-t-md transition-all duration-300 ${
                                val === 0 ? 'bg-slate-200 dark:bg-zinc-800' : barColor
                              }`}
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                  <div className="grid grid-cols-12 gap-1 sm:gap-2 px-1 pt-1.5">
                    {monthlyRows.map((row) => (
                      <div
                        key={row.key}
                        className={`text-center text-[9px] sm:text-[10px] truncate ${
                          row.isCurrent
                            ? 'font-bold text-[#6D5CE7] dark:text-[#A78BFA]'
                            : 'text-slate-500 dark:text-zinc-400'
                        }`}
                      >
                        {row.shortLabel.split(' ')[0]}
                      </div>
                    ))}
                  </div>
                </div>

                {/* Monthly Breakdown Table */}
                <div className="overflow-x-auto border border-slate-200 dark:border-zinc-800 rounded-lg">
                  <table className="w-full text-left text-[11px]">
                    <thead className="bg-slate-50 dark:bg-zinc-900 text-slate-600 dark:text-zinc-300 border-b border-slate-200 dark:border-zinc-800">
                      <tr>
                        <th className="py-2 px-3 font-semibold">{tr(lang, 'Bulan', 'Month')}</th>
                        <th className="py-2 px-3 font-semibold text-right">{tr(lang, 'Rapat', 'Meetings')}</th>
                        <th className="py-2 px-3 font-semibold text-right">{tr(lang, 'Total Peserta', 'Participants')}</th>
                        <th className="py-2 px-3 font-semibold text-right">{tr(lang, 'Rata-rata', 'Average')}</th>
                        <th className="py-2 px-3 font-semibold text-right">{tr(lang, 'User Baru', 'New Users')}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-zinc-800/80">
                      {[...monthlyRows].reverse().map((row) => (
                        <tr
                          key={row.key}
                          className={row.isCurrent ? 'bg-violet-50/40 dark:bg-violet-950/20' : ''}
                        >
                          <td className="py-1.5 px-3 font-medium text-slate-800 dark:text-slate-200">
                            {row.longLabel}
                            {row.isCurrent && (
                              <span className="ml-1.5 text-[10px] font-semibold text-[#6D5CE7] dark:text-[#A78BFA]">
                                ({tr(lang, 'Bulan Ini', 'This Month')})
                              </span>
                            )}
                          </td>
                          <td className="py-1.5 px-3 text-right tabular-nums text-slate-700 dark:text-zinc-300">
                            {row.meetingsCount}
                          </td>
                          <td className="py-1.5 px-3 text-right tabular-nums text-slate-700 dark:text-zinc-300">
                            {row.participantsTotal}
                          </td>
                          <td className="py-1.5 px-3 text-right tabular-nums text-slate-500 dark:text-zinc-400">
                            {row.avgParticipants}
                          </td>
                          <td className="py-1.5 px-3 text-right tabular-nums font-semibold text-slate-800 dark:text-slate-200">
                            +{row.newUsersCount}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* 3. Statistik Pengguna (Users) */}
              <div className="rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
                      <UserCheck className="w-3.5 h-3.5 text-[#10B981]" />
                      <span>{tr(lang, 'Statistik Pengguna', 'User Statistics')} ({totalUsersAllTime} {tr(lang, 'akun terdaftar', 'registered accounts')})</span>
                    </h3>
                    <p className="text-[11px] text-slate-500 dark:text-zinc-400">
                      {tr(lang, 'Riwayat akun Google yang login beserta jumlah rapat & peserta yang dikelola.', 'History of signed-in Google accounts and the meetings & participants they hosted.')}
                    </p>
                  </div>

                  <div className="relative w-full sm:w-52">
                    <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={userSearch}
                      onChange={(e) => setUserSearch(e.target.value)}
                      placeholder={tr(lang, 'Cari nama user...', 'Search user name...')}
                      className="w-full h-8 pl-8 pr-3 rounded-lg border border-slate-200 dark:border-zinc-700 bg-slate-50 dark:bg-zinc-900 text-xs text-slate-800 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:border-[#6D5CE7]"
                    />
                  </div>
                </div>

                {userRows.length === 0 ? (
                  <div className="py-8 text-center text-xs text-slate-500 dark:text-zinc-400 rounded-lg bg-slate-50 dark:bg-zinc-900/50 border border-slate-200 dark:border-zinc-800">
                    {analyticsUsers.length === 0
                      ? tr(lang, 'Belum ada pengguna Google yang tercatat di database.', 'No Google users recorded in the database yet.')
                      : tr(lang, 'Tidak ada pengguna yang cocok dengan pencarian.', 'No matching users found.')}
                  </div>
                ) : (
                  <div className="space-y-1.5 max-h-64 overflow-y-auto pr-1">
                    {userRows.map((u) => (
                      <div
                        key={u.uid}
                        className="rounded-lg border border-slate-200 dark:border-zinc-800 bg-slate-50/70 dark:bg-zinc-900/70 px-3 py-2 flex items-center justify-between gap-3"
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          {u.photoUrl && !userAvatarFailed[u.uid] ? (
                            <img
                              src={u.photoUrl}
                              alt={u.displayName}
                              referrerPolicy="no-referrer"
                              onError={() =>
                                setUserAvatarFailed((prev) => ({ ...prev, [u.uid]: true }))
                              }
                              className="w-8 h-8 rounded-full object-cover border border-slate-200 dark:border-zinc-700 shrink-0"
                            />
                          ) : (
                            <span className="w-8 h-8 rounded-full bg-gradient-to-br from-[#6D5CE7]/20 to-[#2BB8B3]/25 text-[#5B46E5] dark:text-[#A78BFA] text-[11px] font-bold flex items-center justify-center shrink-0">
                              {getInitials(u.displayName)}
                            </span>
                          )}
                          <div className="min-w-0">
                            <p className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                              {u.displayName}
                            </p>
                            <p className="text-[10px] text-slate-500 dark:text-zinc-400 truncate">
                              {tr(lang, 'Gabung', 'Joined')} {formatShortDate(u.createdAt, lang)} · {tr(lang, 'Aktif', 'Active')} {formatShortDate(u.lastActiveAt, lang)}
                            </p>
                          </div>
                        </div>

                        <div className="text-right shrink-0 space-y-0.5">
                          <p className="text-xs font-bold text-slate-800 dark:text-slate-100 tabular-nums">
                            {u.meetingsCount} {tr(lang, 'rapat', 'meetings')}
                          </p>
                          <p className="text-[10px] text-slate-500 dark:text-zinc-400 tabular-nums">
                            {u.participantsTotal} {tr(lang, 'peserta', 'participants')}
                          </p>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
            );
          })()}

          {activeTab === 'settings' && (
            <>
          {/* Server Capacity & Real-Time Bandwidth Monitor Card */}
          <div className="rounded-xl bg-gradient-to-br from-slate-900 via-slate-800 to-violet-950 text-white p-4 shadow-lg space-y-3">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <Server className="w-4 h-4 text-[#34D399]" />
                <span className="text-xs font-semibold tracking-wide">{tr(lang, 'Kapasitas & Bandwidth Server (Real-Time)', 'Server Capacity & Bandwidth (Real-Time)')}</span>
              </div>
              <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-[#10B981]/20 border border-[#10B981]/40 text-[10px] font-semibold text-[#34D399]">
                <span className="w-1.5 h-1.5 rounded-full bg-[#10B981] animate-ping" />
                <span>{tr(lang, 'Optimal / Stabil', 'Optimal / Stable')}</span>
              </span>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 pt-1">
              <div className="bg-white/10 rounded-lg p-2.5 backdrop-blur-xs border border-white/10 space-y-0.5">
                <p className="text-[10px] text-slate-300 font-medium flex items-center gap-1">
                  <Activity className="w-3 h-3 text-teal-400" /> {tr(lang, 'Terpakai Saat Ini', 'Current Usage')}
                </p>
                <p className="text-base font-bold text-white tabular-nums">
                  {bandwidthMbps >= 1000 ? `${(bandwidthMbps / 1000).toFixed(2)} Gbps` : `${bandwidthMbps} Mbps`}
                </p>
              </div>

              <div className="bg-white/10 rounded-lg p-2.5 backdrop-blur-xs border border-white/10 space-y-0.5">
                <p className="text-[10px] text-slate-300 font-medium flex items-center gap-1">
                  <Cpu className="w-3 h-3 text-violet-400" /> {tr(lang, 'Batas Maksimal', 'Max Limit')}
                </p>
                <p className="text-base font-bold text-white tabular-nums">1.0 Gbps (1000 Mbps)</p>
              </div>

              <div className="bg-white/10 rounded-lg p-2.5 backdrop-blur-xs border border-white/10 space-y-0.5 col-span-2 sm:col-span-1">
                <p className="text-[10px] text-slate-300 font-medium">{tr(lang, 'Beban Kapasitas', 'Capacity Load')}</p>
                <p className="text-base font-bold text-[#34D399] tabular-nums">{usagePercent}%</p>
              </div>
            </div>

            {/* Interactive Progress Bar */}
            <div className="space-y-1 pt-1">
              <div className="w-full h-2 rounded-full bg-white/20 overflow-hidden">
                <div
                  className={`h-full transition-all duration-500 rounded-full ${
                    usagePercent > 80 ? 'bg-red-500' : usagePercent > 50 ? 'bg-amber-400' : 'bg-gradient-to-r from-teal-400 to-[#34D399]'
                  }`}
                  style={{ width: `${Math.max(2, usagePercent)}%` }}
                />
              </div>
              <div className="flex justify-between text-[10px] text-slate-400 font-mono">
                <span>0 Mbps</span>
                <span>500 Mbps</span>
                <span>1000 Mbps (1.0 Gbps)</span>
              </div>
              {serverStats?.architecture && (
                <p className="text-[10px] text-slate-300 pt-1">
                  {tr(lang, 'Arsitektur Media:', 'Media Architecture:')} <span className="text-teal-300 font-medium">{serverStats.architecture}</span>
                </p>
              )}
            </div>
          </div>

          {/* Automatic SFU & TURN Health Status Card (every 2 hours) */}
          <div
            className={`rounded-xl border p-4 space-y-2.5 ${
              mediaHealth?.hasIssue
                ? 'border-red-300 dark:border-red-800/80 bg-red-50/70 dark:bg-red-950/30'
                : 'border-emerald-200 dark:border-emerald-800/70 bg-emerald-50/60 dark:bg-emerald-950/25'
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                {mediaHealth?.hasIssue ? (
                  <AlertCircle className="w-4 h-4 text-red-600 dark:text-red-400 shrink-0" />
                ) : (
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                )}
                <div className="min-w-0">
                  <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                    {tr(lang, 'Pemeriksaan Otomatis SFU & TURN (Tiap 2 Jam)', 'Auto SFU & TURN Health Check (Every 2 Hours)')}
                  </h3>
                  <p className="text-[11px] text-slate-600 dark:text-zinc-400">
                    {mediaHealth?.lastCheckedAt
                      ? `${tr(lang, 'Terakhir dicek:', 'Last checked:')} ${new Date(mediaHealth.lastCheckedAt).toLocaleString(getDateLocale(lang))}${mediaHealth.nextCheckAt ? ` · ${tr(lang, 'Cek berikutnya:', 'Next check:')} ${new Date(mediaHealth.nextCheckAt).toLocaleTimeString(getDateLocale(lang), { hour: '2-digit', minute: '2-digit' })}` : ''}`
                      : tr(lang, 'Memuat status pemeriksaan otomatis...', 'Loading health check status...')}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={handleRefreshMediaHealth}
                disabled={mediaHealthRefreshing}
                className="h-7 px-2.5 rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 hover:bg-slate-50 dark:hover:bg-zinc-800 text-[11px] font-semibold text-slate-700 dark:text-zinc-200 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60 shrink-0"
              >
                {mediaHealthRefreshing ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <RefreshCw className="w-3.5 h-3.5" />
                )}
                <span>{tr(lang, 'Periksa Ulang', 'Re-check')}</span>
              </button>
            </div>
            {mediaHealth && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[11px]">
                <div className="rounded-lg bg-white/80 dark:bg-zinc-900/70 border border-slate-200/80 dark:border-zinc-800 p-2.5 space-y-0.5">
                  <p className="font-semibold text-slate-800 dark:text-slate-100">
                    LiveKit SFU:{' '}
                    <span className={mediaHealth.sfu.healthy ? 'text-emerald-600 dark:text-emerald-400' : 'text-red-600 dark:text-red-400'}>
                      {mediaHealth.sfu.healthy
                        ? tr(lang, 'Standby / Siap', 'Standby / Ready')
                        : tr(lang, 'Bermasalah (!)', 'Issue (!)')}
                    </span>
                  </p>
                  {mediaHealth.sfu.error && (
                    <p className="text-red-600 dark:text-red-400 break-words">{mediaHealth.sfu.error}</p>
                  )}
                </div>
                <div className="rounded-lg bg-white/80 dark:bg-zinc-900/70 border border-slate-200/80 dark:border-zinc-800 p-2.5 space-y-0.5">
                  <p className="font-semibold text-slate-800 dark:text-slate-100">
                    TURN Relay:{' '}
                    <span className={mediaHealth.turn.healthy ? 'text-emerald-600 dark:text-emerald-400' : 'text-red-600 dark:text-red-400'}>
                      {mediaHealth.turn.healthy
                        ? tr(lang, 'Standby / Siap', 'Standby / Ready')
                        : tr(lang, 'Bermasalah (!)', 'Issue (!)')}
                    </span>
                  </p>
                  <p className="text-slate-500 dark:text-zinc-400">
                    UDP: {mediaHealth.turn.udpOk ? 'OK' : '—'} · TCP: {mediaHealth.turn.tcpOk ? 'OK' : '—'}
                  </p>
                  {mediaHealth.turn.error && (
                    <p className="text-red-600 dark:text-red-400 break-words">{mediaHealth.turn.error}</p>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Google Drive 24h Recording Storage Card (supportziiyou@gmail.com) */}
          <GoogleDriveCard lang={lang} />

          {/* LiveKit SFU Configuration Card (Large Meetings Scalability) */}
          <div className="rounded-xl border border-indigo-200 dark:border-indigo-800/70 bg-indigo-50/45 dark:bg-indigo-950/30 p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Layers className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
                <div>
                  <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                    {tr(lang, 'Mode LiveKit SFU (Skala Rapat Besar & Stabil)', 'LiveKit SFU Mode (Large & Stable Meetings)')}
                  </h3>
                  <p className="text-[11px] text-slate-500 dark:text-zinc-400">
                    {tr(lang, 'Pisahkan beban video/audio ke server SFU LiveKit (hemat upload & CPU laptop peserta). Otomatis fallback ke P2P Mesh bila nonaktif.', 'Offload video/audio routing to LiveKit SFU server. Automatically falls back to P2P Mesh when disabled.')}
                  </p>
                </div>
              </div>
              <label className="inline-flex items-center gap-2 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={sfuEnabled}
                  onChange={(e) => setSfuEnabled(e.target.checked)}
                  className="w-4 h-4 accent-indigo-600 rounded cursor-pointer"
                />
                <span
                  className={`text-[11px] font-semibold px-2 py-0.5 rounded-full ${
                    sfuEnabled
                      ? 'bg-indigo-600/15 text-indigo-700 dark:bg-indigo-500/20 dark:text-indigo-300'
                      : 'bg-slate-200 dark:bg-zinc-800 text-slate-600 dark:text-zinc-300'
                  }`}
                >
                  {sfuEnabled ? tr(lang, 'Aktifkan SFU', 'Enable SFU') : tr(lang, 'Nonaktif (P2P Mesh)', 'Off (P2P Mesh)')}
                </span>
              </label>
            </div>

            <div className="rounded-lg bg-white/80 dark:bg-zinc-900/80 border border-indigo-100 dark:border-indigo-900/60 p-2.5 text-[11px] text-slate-600 dark:text-zinc-300 leading-relaxed">
              <strong className="text-slate-800 dark:text-slate-100">{tr(lang, 'Cara pakai gratis (LiveKit Cloud):', 'Free setup (LiveKit Cloud):')}</strong>{' '}
              {tr(lang, 'daftar di', 'sign up at')} <span className="font-mono text-indigo-700 dark:text-indigo-300">cloud.livekit.io</span> → {tr(lang, 'buat project → buka', 'create a project → open')}{' '}
              <span className="font-medium text-slate-800 dark:text-slate-100">Settings → Keys</span> {tr(lang, 'lalu salin', 'and copy')}{' '}
              <span className="font-mono">WebSocket URL (wss://...)</span>, <span className="font-mono">API Key</span>, {tr(lang, 'dan', 'and')}{' '}
              <span className="font-mono">API Secret</span> {tr(lang, 'ke form di bawah (atau ke panel Secrets).', 'into the form below (or Secrets).')}
            </div>

            <div className="space-y-2.5">
              <div className="space-y-1">
                <label className="block text-[11px] font-medium text-slate-700 dark:text-zinc-300">
                  LiveKit WebSocket URL
                </label>
                <input
                  type="text"
                  value={sfuUrl}
                  onChange={(e) => setSfuUrl(e.target.value)}
                  placeholder="wss://your-project.livekit.cloud"
                  className="w-full h-9 px-3 rounded-lg bg-white dark:bg-zinc-950 border border-slate-200 dark:border-zinc-700 text-xs font-mono text-slate-800 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-zinc-500 focus:outline-none focus:border-indigo-500"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div className="space-y-1">
                  <label className="block text-[11px] font-medium text-slate-700 dark:text-zinc-300">LiveKit API Key</label>
                  <input
                    type="text"
                    value={sfuApiKey}
                    onChange={(e) => setSfuApiKey(e.target.value)}
                    placeholder="APIxxxxxxxxxxxx"
                    className="w-full h-9 px-3 rounded-lg bg-white dark:bg-zinc-950 border border-slate-200 dark:border-zinc-700 text-xs font-mono text-slate-800 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-zinc-500 focus:outline-none focus:border-indigo-500"
                  />
                </div>
                <div className="space-y-1">
                  <label className="block text-[11px] font-medium text-slate-700 dark:text-zinc-300">
                    LiveKit API Secret{' '}
                    {sfuHasStoredSecret && !sfuApiSecret && (
                      <span className="text-[10px] text-emerald-700 dark:text-emerald-400 font-normal">({tr(lang, 'sudah tersimpan', 'saved')})</span>
                    )}
                  </label>
                  <div className="relative">
                    <input
                      type={showSfuSecret ? 'text' : 'password'}
                      value={sfuApiSecret}
                      onChange={(e) => setSfuApiSecret(e.target.value)}
                      placeholder={sfuHasStoredSecret ? tr(lang, '•••••••• (biarkan kosong jika tetap)', '•••••••• (leave blank to keep)') : tr(lang, 'Masukkan API Secret', 'Enter API Secret')}
                      className="w-full h-9 pl-3 pr-9 rounded-lg bg-white dark:bg-zinc-950 border border-slate-200 dark:border-zinc-700 text-xs font-mono text-slate-800 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-zinc-500 focus:outline-none focus:border-indigo-500"
                    />
                    <button
                      type="button"
                      onClick={() => setShowSfuSecret((v) => !v)}
                      title={showSfuSecret ? tr(lang, 'Sembunyikan', 'Hide') : tr(lang, 'Tampilkan', 'Show')}
                      className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 dark:hover:text-zinc-200 cursor-pointer"
                    >
                      {showSfuSecret ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                    </button>
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1.5 border-t border-indigo-100 dark:border-indigo-900/60">
                <div className="flex items-center gap-1.5 text-[11px] text-slate-600 dark:text-zinc-300">
                  <span
                    className={`w-2 h-2 rounded-full ${
                      sfuEnabled && sfuUrl.trim() && sfuApiKey.trim() ? 'bg-[#10B981]' : 'bg-slate-300 dark:bg-zinc-600'
                    }`}
                  />
                  <span>
                    {sfuSource === 'env' && !sfuUrl
                      ? tr(lang, 'Aktif via Environment Secrets', 'Active via Environment Secrets')
                      : sfuEnabled
                        ? `${tr(lang, 'Siap pakai SFU', 'SFU Ready')} (${sfuSource === 'env' ? 'Secrets' : 'Admin'})`
                        : tr(lang, 'Mode P2P WebRTC Mesh', 'P2P WebRTC Mesh Mode')}
                  </span>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={testingSfu || !sfuUrl.trim() || !sfuApiKey.trim()}
                    onClick={() => void handleTestSfu()}
                    className="h-8 px-3 rounded-lg bg-white dark:bg-zinc-900 hover:bg-slate-50 dark:hover:bg-zinc-800 border border-slate-200 dark:border-zinc-700 text-slate-700 dark:text-zinc-200 text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-40"
                  >
                    {testingSfu ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-indigo-600 dark:text-indigo-400" />
                    ) : (
                      <Play className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
                    )}
                    <span>{testingSfu ? tr(lang, 'Menguji...', 'Testing...') : tr(lang, 'Uji LiveKit', 'Test LiveKit')}</span>
                  </button>

                  <button
                    type="button"
                    disabled={sfuSaving}
                    onClick={() => void handleSaveSfu(sfuEnabled)}
                    className="h-8 px-3.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                  >
                    {sfuSaving ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Save className="w-3.5 h-3.5" />
                    )}
                    <span>{sfuSaving ? tr(lang, 'Menyimpan...', 'Saving...') : tr(lang, 'Simpan SFU', 'Save SFU')}</span>
                  </button>
                </div>
              </div>

              {sfuAuthWarning && !sfuTestResult && (
                <div className="text-xs p-2.5 rounded-lg border flex items-start gap-2 bg-red-50 dark:bg-red-950/40 text-red-800 dark:text-red-300 border-red-200 dark:border-red-800">
                  <HelpCircle className="w-4 h-4 text-red-600 dark:text-red-400 shrink-0 mt-0.5" />
                  <p className="text-[11px] leading-relaxed">{sfuAuthWarning}</p>
                </div>
              )}

              {sfuTestResult && (
                <div
                  className={`text-xs p-2.5 rounded-lg border flex items-start gap-2 ${
                    sfuTestResult.success
                      ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800'
                      : 'bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 border-amber-200 dark:border-amber-800'
                  }`}
                >
                  {sfuTestResult.success ? (
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
                  ) : (
                    <HelpCircle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                  )}
                  <p className="text-[11px] leading-relaxed">{sfuTestResult.message}</p>
                </div>
              )}

              {sfuSavedFeedback && (
                <p className="text-[11px] font-medium text-indigo-800 dark:text-indigo-200 bg-white dark:bg-zinc-900 border border-indigo-200 dark:border-indigo-800 rounded-lg px-2.5 py-1.5 shadow-xs">
                  {sfuSavedFeedback}
                </p>
              )}
            </div>
          </div>

          {/* Custom TURN Server Configuration Card */}
          <div className="rounded-xl border border-teal-200 dark:border-teal-800/70 bg-teal-50/50 dark:bg-teal-950/30 p-4 space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Network className="w-4 h-4 text-[#0D9488] dark:text-[#2DD4BF]" />
                <div>
                  <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                    {tr(lang, 'Konfigurasi Relay TURN WebRTC (Koneksi Antar Jaringan)', 'WebRTC TURN Relay Configuration (Cross-Network)')}
                  </h3>
                  <p className="text-[11px] text-slate-500 dark:text-zinc-400">
                    {tr(lang, 'Otomatis didistribusikan ke semua peserta (Laptop & HP di jaringan seluler/Wi-Fi berbeda).', 'Automatically distributed to all participants across cellular/Wi-Fi networks.')}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  setTurnUrl(
                    'turn:openrelay.metered.ca:80,turn:openrelay.metered.ca:443,turns:openrelay.metered.ca:443?transport=tcp',
                  );
                }}
                className="text-[11px] text-[#0D9488] dark:text-[#2DD4BF] hover:text-[#0B7A72] font-semibold underline self-start sm:self-auto cursor-pointer"
                title={tr(lang, 'Isi URL port 80 dan 443 OpenRelay', 'Fill OpenRelay port 80 & 443 URLs')}
              >
                + Template OpenRelay Metered
              </button>
            </div>

            <div className="space-y-2.5 pt-1">
              <div className="space-y-1">
                <div className="flex items-center justify-between">
                  <label className="block text-[11px] font-medium text-slate-700 dark:text-zinc-300">
                    {tr(lang, 'TURN Server URL (mendukung port 3478, 80, atau 443)', 'TURN Server URL (supports port 3478, 80, or 443)')}
                  </label>
                  <span className="text-[10px] text-slate-400 dark:text-zinc-500">{tr(lang, 'Pisahkan dengan koma jika multi-port', 'Comma-separated for multi-port')}</span>
                </div>
                <input
                  type="text"
                  value={turnUrl}
                  onChange={(e) => setTurnUrl(e.target.value)}
                  placeholder="turn:relay.example.com:3478 or turn:global.relay.metered.ca:80"
                  className="w-full h-9 px-3 rounded-lg bg-white dark:bg-zinc-950 border border-slate-200 dark:border-zinc-700 text-xs font-mono text-slate-800 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-zinc-500 focus:outline-none focus:border-[#0D9488]"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div className="space-y-1">
                  <label className="block text-[11px] font-medium text-slate-700 dark:text-zinc-300">{tr(lang, 'Username TURN', 'TURN Username')}</label>
                  <input
                    type="text"
                    value={turnUsername}
                    onChange={(e) => setTurnUsername(e.target.value)}
                    placeholder={tr(lang, 'Contoh: openrelayproject atau username dashboard', 'e.g. openrelayproject or dashboard username')}
                    className="w-full h-9 px-3 rounded-lg bg-white dark:bg-zinc-950 border border-slate-200 dark:border-zinc-700 text-xs font-mono text-slate-800 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-zinc-500 focus:outline-none focus:border-[#0D9488]"
                  />
                </div>
                <div className="space-y-1">
                  <label className="block text-[11px] font-medium text-slate-700 dark:text-zinc-300">{tr(lang, 'Password / Credential TURN', 'TURN Password / Credential')}</label>
                  <input
                    type="password"
                    value={turnCredential}
                    onChange={(e) => setTurnCredential(e.target.value)}
                    placeholder="••••••••••••"
                    className="w-full h-9 px-3 rounded-lg bg-white dark:bg-zinc-950 border border-slate-200 dark:border-zinc-700 text-xs font-mono text-slate-800 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-zinc-500 focus:outline-none focus:border-[#0D9488]"
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1.5 border-t border-teal-100 dark:border-teal-900/60">
                <div className="flex items-center gap-1.5 text-[11px] text-slate-600 dark:text-zinc-300">
                  <span
                    className={`w-2 h-2 rounded-full ${
                      turnUrl.trim() ? 'bg-[#10B981]' : 'bg-slate-300 dark:bg-zinc-600'
                    }`}
                  />
                  <span>
                    {turnUrl.trim()
                      ? tr(lang, 'Relay TURN Siap Digunakan', 'TURN Relay Ready')
                      : tr(lang, 'Relay Nonaktif (Hanya STUN internal)', 'Relay Off (Internal STUN only)')}
                  </span>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={testingTurn || !turnUrl.trim()}
                    onClick={() => void handleTestTurn()}
                    className="h-8 px-3 rounded-lg bg-white dark:bg-zinc-900 hover:bg-slate-50 dark:hover:bg-zinc-800 border border-slate-200 dark:border-zinc-700 text-slate-700 dark:text-zinc-200 text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-40"
                    title={tr(lang, 'Uji apakah relay candidate berhasil dialokasikan', 'Test whether relay candidate allocates')}
                  >
                    {testingTurn ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-[#0D9488] dark:text-[#2DD4BF]" />
                    ) : (
                      <Play className="w-3.5 h-3.5 text-[#0D9488] dark:text-[#2DD4BF]" />
                    )}
                    <span>{testingTurn ? tr(lang, 'Menguji...', 'Testing...') : tr(lang, 'Uji Koneksi TURN', 'Test TURN')}</span>
                  </button>

                  <button
                    type="button"
                    disabled={turnSaving}
                    onClick={() => void handleSaveTurn()}
                    className="h-8 px-3.5 rounded-lg bg-[#0D9488] hover:bg-[#0B7A72] text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                  >
                    {turnSaving ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Save className="w-3.5 h-3.5" />
                    )}
                    <span>{turnSaving ? tr(lang, 'Menyimpan...', 'Saving...') : tr(lang, 'Simpan Permanen', 'Save Permanently')}</span>
                  </button>
                </div>
              </div>

              {turnTestResult && (
                <div
                  className={`text-xs p-2.5 rounded-lg border flex items-start gap-2 ${
                    turnTestResult.success
                      ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800'
                      : 'bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 border-amber-200 dark:border-amber-800'
                  }`}
                >
                  {turnTestResult.success ? (
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
                  ) : (
                    <HelpCircle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                  )}
                  <p className="text-[11px] leading-relaxed">{turnTestResult.message}</p>
                </div>
              )}

              {turnSavedFeedback && (
                <p className="text-[11px] font-medium text-[#0D9488] dark:text-[#2DD4BF] bg-white dark:bg-zinc-900 border border-teal-200 dark:border-teal-800 rounded-lg px-2.5 py-1.5 shadow-xs">
                  {turnSavedFeedback}
                </p>
              )}
            </div>
          </div>

          {/* Domain Transition Settings Card (RapatOnline -> Zii You!) */}
          <div className="rounded-xl border border-violet-200 dark:border-violet-800/70 bg-violet-50/40 dark:bg-violet-950/25 p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Globe className="w-4 h-4 text-[#6D5CE7] dark:text-[#A78BFA]" />
                <div>
                  <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                    {tr(lang, 'Transisi Domain', 'Domain Transition')} ({transitionConfig.oldBrandName} <ArrowRight className="inline w-3 h-3 text-slate-400" /> {transitionConfig.newBrandName})
                  </h3>
                  <p className="text-[11px] text-slate-500 dark:text-zinc-400">
                    {tr(lang, 'Aktifkan saat domain baru sudah terhubung agar pengguna lama pelan-pelan pindah.', 'Enable once the new domain is connected so existing users migrate smoothly.')}
                  </p>
                </div>
              </div>
              <label className="inline-flex items-center gap-2 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={transitionConfig.enabled}
                  onChange={(e) =>
                    setTransitionConfig((prev) => ({
                      ...prev,
                      enabled: e.target.checked,
                      startedAt: e.target.checked ? Date.now() : prev.startedAt,
                    }))
                  }
                  className="w-4 h-4 accent-[#6D5CE7] rounded cursor-pointer"
                />
                <span
                  className={`text-[11px] font-semibold px-2 py-0.5 rounded-full ${
                    transitionConfig.enabled
                      ? 'bg-[#10B981]/15 text-[#0D9488] dark:text-[#2DD4BF]'
                      : 'bg-slate-200 dark:bg-zinc-800 text-slate-600 dark:text-zinc-300'
                  }`}
                >
                  {transitionConfig.enabled ? tr(lang, 'Aktif', 'Active') : tr(lang, 'Nonaktif', 'Off')}
                </span>
              </label>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              <div className="space-y-1 sm:col-span-2">
                <label className="block text-[11px] font-medium text-slate-600 dark:text-zinc-300">
                  {tr(lang, 'Alamat Domain Baru (tanpa https://)', 'New Domain Address (without https://)')}
                </label>
                <input
                  type="text"
                  value={transitionConfig.newDomain}
                  onChange={(e) => setTransitionConfig((prev) => ({ ...prev, newDomain: e.target.value }))}
                  placeholder="ziiyou.com"
                  className="w-full h-9 px-3 rounded-lg bg-white dark:bg-zinc-950 border border-slate-200 dark:border-zinc-700 text-xs font-mono text-slate-800 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-zinc-500 focus:outline-none focus:border-[#6D5CE7]"
                />
              </div>
              <div className="space-y-1">
                <label className="block text-[11px] font-medium text-slate-600 dark:text-zinc-300">
                  {tr(lang, 'Masa Transisi', 'Transition Period')}
                </label>
                <div className="flex items-center gap-1">
                  {[7, 14, 30].map((days) => (
                    <button
                      key={days}
                      type="button"
                      onClick={() => setTransitionConfig((prev) => ({ ...prev, durationDays: days }))}
                      className={`flex-1 h-9 rounded-lg text-[11px] font-semibold border transition-colors cursor-pointer ${
                        transitionConfig.durationDays === days
                          ? 'bg-[#6D5CE7] border-[#6D5CE7] text-white'
                          : 'bg-white dark:bg-zinc-900 border-slate-200 dark:border-zinc-700 text-slate-700 dark:text-zinc-200 hover:bg-slate-50 dark:hover:bg-zinc-800'
                      }`}
                    >
                      {days} {tr(lang, 'Hari', 'Days')}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <div className="flex flex-wrap items-center gap-1.5">
                {onPreviewTransition && (
                  <>
                    <button
                      type="button"
                      onClick={() => onPreviewTransition('banner', transitionConfig)}
                      className="h-7 px-2.5 rounded-lg bg-white dark:bg-zinc-900 hover:bg-slate-50 dark:hover:bg-zinc-800 border border-slate-200 dark:border-zinc-700 text-[11px] font-medium text-slate-700 dark:text-zinc-200 cursor-pointer"
                    >
                      {tr(lang, 'Preview Banner', 'Preview Banner')} ({transitionConfig.durationDays} {tr(lang, 'Hari', 'Days')})
                    </button>
                    <button
                      type="button"
                      onClick={() => onPreviewTransition('moved', transitionConfig)}
                      className="h-7 px-2.5 rounded-lg bg-white dark:bg-zinc-900 hover:bg-slate-50 dark:hover:bg-zinc-800 border border-slate-200 dark:border-zinc-700 text-[11px] font-medium text-slate-700 dark:text-zinc-200 cursor-pointer"
                    >
                      {tr(lang, 'Preview Halaman Pindah', 'Preview Moved Page')}
                    </button>
                  </>
                )}
              </div>
              <button
                type="button"
                disabled={transitionSaving}
                onClick={() => void handleSaveTransition()}
                className="h-8 px-3.5 rounded-lg bg-[#6D5CE7] hover:bg-[#5B46E5] disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Save className="w-3.5 h-3.5" />
                <span>{transitionSaving ? tr(lang, 'Menyimpan...', 'Saving...') : tr(lang, 'Simpan Transisi', 'Save Transition')}</span>
              </button>
            </div>

            {transitionFeedback && (
              <p className="text-[11px] font-medium text-[#0D9488] dark:text-[#2DD4BF] bg-teal-50 dark:bg-teal-950/40 border border-teal-200 dark:border-teal-800 rounded-lg px-2.5 py-1.5">
                {transitionFeedback}
              </p>
            )}
          </div>

          {error && (
            <div className="p-3 rounded-lg bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-800 text-xs text-red-700 dark:text-red-300">
              {error}
            </div>
          )}

          <div className="space-y-2.5">
            <h3 className="text-xs font-semibold text-slate-700 dark:text-zinc-300">{tr(lang, 'Daftar Ruangan Rapat', 'Meeting Rooms List')}</h3>
            {meetings.length === 0 && !loading ? (
              <div className="py-12 text-center text-xs text-slate-500 dark:text-zinc-400">
                {tr(lang, 'Belum ada data rapat tersimpan di database.', 'No meeting data stored in the database yet.')}
              </div>
            ) : (
              <div className="space-y-2">
                {[...meetings]
                  .sort((a, b) => (b.status === 'active' ? 1 : 0) - (a.status === 'active' ? 1 : 0))
                  .map((m) => {
                    const isActive = m.status === 'active';
                    return (
                      <div
                        key={m.id}
                        className={`rounded-xl border p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                          isActive
                            ? 'bg-teal-50/40 dark:bg-teal-950/30 border-teal-200 dark:border-teal-800/70 shadow-xs'
                            : 'bg-slate-50 dark:bg-zinc-950 border-slate-200 dark:border-zinc-800'
                        }`}
                      >
                        <div className="space-y-1 min-w-0">
                          <div className="flex items-center gap-2">
                            <span
                              className={`w-2 h-2 rounded-full shrink-0 ${
                                isActive ? 'bg-[#10B981] animate-pulse' : 'bg-slate-400 dark:bg-zinc-500'
                              }`}
                            />
                            <p className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">{m.title}</p>
                            <span
                              className={`text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full ${
                                isActive
                                  ? 'bg-[#10B981]/15 text-[#0D9488] dark:text-[#2DD4BF]'
                                  : 'bg-slate-200 dark:bg-zinc-800 text-slate-600 dark:text-zinc-300'
                              }`}
                            >
                              {isActive ? tr(lang, '● Live Aktif', '● Live Active') : m.status}
                            </span>
                          </div>
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-500 dark:text-zinc-400">
                          <span>
                            {tr(lang, 'Kode:', 'Code:')} <strong className="font-mono text-slate-800 dark:text-zinc-200">{m.roomCode}</strong>
                          </span>
                          <span className="inline-flex items-center gap-1">
                            <Users className="w-3 h-3 text-[#6D5CE7] dark:text-[#A78BFA]" />
                            <strong className="text-slate-800 dark:text-zinc-200 tabular-nums">{m.participantCount}</strong> {tr(lang, 'peserta', 'participants')}
                          </span>
                        </div>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        {isActive && (
                          <button
                            type="button"
                            onClick={() => {
                              onClose();
                              onSpectateRoom(m.roomCode, m.passcode);
                            }}
                            className="h-8 px-3 rounded-lg bg-[#6D5CE7] hover:bg-[#5B46E5] text-xs font-semibold text-white inline-flex items-center gap-1.5 transition-colors cursor-pointer"
                          >
                            <Eye className="w-3.5 h-3.5" />
                            <span>{tr(lang, 'Pantau / Spectate', 'Spectate')}</span>
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
            </>
          )}
        </div>

        <div className="px-5 py-3 border-t border-slate-200 dark:border-zinc-800 bg-slate-50 dark:bg-zinc-950 flex items-center justify-between">
          <p className="text-[11px] text-slate-500 dark:text-zinc-400">
            {tr(lang, 'Data historis diambil dari database rapat & pengguna tersimpan.', 'Historical data is fetched from saved meetings & users.')}
          </p>
          <button
            type="button"
            onClick={onClose}
            className="h-8 px-4 rounded-lg bg-white dark:bg-zinc-900 hover:bg-slate-100 dark:hover:bg-zinc-800 border border-slate-200 dark:border-zinc-700 text-xs font-semibold text-slate-700 dark:text-zinc-200 transition-colors cursor-pointer"
          >
            {tr(lang, 'Tutup', 'Close')}
          </button>
        </div>
      </div>
    </div>
  );
};
