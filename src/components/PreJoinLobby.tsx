import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Video,
  VideoOff,
  Mic,
  MicOff,
  Check,
  RefreshCw,
  Plus,
  LogIn,
  LogOut,
  Trash2,
  ArrowLeft,
  ArrowUpRight,
  Calendar,
  Lock,
  Eye,
  EyeOff,
  UserRound,
  Share2,
  AlertCircle,
  X,
  SlidersHorizontal,
  Sparkles,
  Sun,
  Moon,
  Film,
  Download,
  Clock,
  Mail,
  Globe,
  CheckCircle2,
  CloudUpload,
  ExternalLink,
  Loader2,
  Info,
  HelpCircle,
  Menu,
} from 'lucide-react';
import type { User } from 'firebase/auth';
import { useAudioLevel } from '../hooks/useAudioLevel';
import type {
  AppDownloadsConfig,
  CameraAspectRatio,
  DomainTransitionConfig,
  MeetingRecord,
  RecordedClip,
  ScheduledInviteInfo,
  SiteAnnouncementConfig,
  VirtualBgMode,
} from '../types';
import { BackgroundModal } from './BackgroundModal';
import { AdminModal } from './AdminModal';
import {
  INFO_PAGE_HASH,
  InfoSubPage,
  parseInfoPageFromHash,
  type InfoPageKey,
} from './InfoSubPage';
import type { DomainTransitionPreviewMode } from './DomainTransitionOverlay';
import { ZiiYouLogo, getActiveBrandName, isZiiYouBrandActive } from './ZiiYouLogo';
import { PoweredByBadge } from './PoweredByBadge';
import { formatBytes, formatDuration, generateRoomSuffix, getInitials } from '../utils/audio';
import {
  buildWatermarkedBaseFilename,
  formatIndexedDownloadFilename,
  formatRemainingRetention,
  getRecordingDownloadCount,
  incrementRecordingDownloadCount,
} from '../utils/recordingStorage';
import {
  TARGET_DRIVE_EMAIL,
  connectGoogleDrive,
  hasValidDriveToken,
  uploadRecordingToDrive,
} from '../utils/googleDrive';
import {
  ROOM_CODE_PREFIX,
  buildInviteUrl,
  combineRoomWithPrefix,
  extractRoomSuffix,
  formatInviteMessage,
  formatScheduleRange,
  toDateTimeLocalValue,
} from '../utils/invite';
import { getDateLocale, tr, type AppLang } from '../utils/i18n';


interface PreJoinLobbyProps {
  name: string;
  onNameChange: (name: string) => void;
  roomCode: string;
  onRoomCodeChange: (code: string) => void;
  roomPassword: string;
  onRoomPasswordChange: (password: string) => void;
  meetingTitle: string;
  onMeetingTitleChange: (title: string) => void;
  scheduledAt?: number;
  scheduledEndAt?: number;
  incomingInvite: ScheduledInviteInfo | null;
  roomError: string | null;
  onClearRoomError: () => void;
  onGenerateRoomCode: () => void;
  localStream: MediaStream | null;
  camOn: boolean;
  micOn: boolean;
  mediaLoading: boolean;
  mediaError: string | null;
  devices: MediaDeviceInfo[];
  selectedCamId: string;
  selectedMicId: string;
  onSelectCam: (deviceId: string) => void;
  onSelectMic: (deviceId: string) => void;
  onToggleCam: () => void;
  onToggleMic: () => void;
  onEnsureMedia: () => Promise<void> | void;
  onStopMedia: () => void;
  onRetryMedia: () => void;
  onJoin: (overrideRoomCode?: string) => void;
  onNewMeeting: (overrideRoomCode?: string) => void;
  onScheduleMeeting: (params: {
    title: string;
    roomCode: string;
    password: string;
    scheduledAt: number;
    scheduledEndAt?: number;
  }) => Promise<MeetingRecord>;
  mediaRevision?: number;
  user: User | null;
  authReady: boolean;
  authBusy: boolean;
  authError: string | null;
  onSignIn: () => void;
  onSignOut: () => void;
  meetings: MeetingRecord[];
  meetingsLoading: boolean;
  onJoinSavedMeeting: (meeting: MeetingRecord) => void;
  onDeleteSavedMeeting: (meetingId: string) => void;
  recordings: RecordedClip[];
  onDeleteRecording: (id: string) => void;
  autoStoppedNotice?: string | null;
  onClearAutoStoppedNotice?: () => void;
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
  lang?: AppLang;
  onToggleLang?: () => void;
  bgMode: VirtualBgMode;
  blurAmount: number;
  bgImageUrl: string | null;
  customBgImages: string[];
  bgMirror: boolean;
  mirrorSelfView: boolean;
  bgLoading: boolean;
  bgError: string | null;
  onSelectBgNone: () => void;
  onSelectBgBlur: () => void;
  onBlurAmountChange: (value: number) => void;
  onSelectBgImage: (url: string) => void;
  onUploadBgFile: (file: File) => Promise<void> | void;
  onToggleBgMirror: () => void;
  onToggleMirrorSelfView: () => void;
  isPcDevice?: boolean;
  cameraAspect?: CameraAspectRatio;
  onChangeCameraAspect?: (ratio: CameraAspectRatio) => void;
  onSpectateRoom: (roomCode: string, passcode?: string) => void;
  onTransitionSaved?: (config: DomainTransitionConfig) => void;
  onPreviewTransition?: (mode: DomainTransitionPreviewMode, draftConfig: DomainTransitionConfig) => void;
  onAnnouncementSaved?: (config: SiteAnnouncementConfig) => void;
  onPreviewAnnouncement?: (draftConfig: SiteAnnouncementConfig) => void;
  openAdminTrigger?: number;
  appDownloadsConfig?: AppDownloadsConfig | null;
  onOpenDownloadModal?: () => void;
  onDownloadsSaved?: (config: AppDownloadsConfig) => void;
}

type LobbyModal = 'none' | 'new' | 'join' | 'schedule' | 'login' | 'recordings';

function defaultScheduleInput(offsetHours = 1): string {
  const d = new Date(Date.now() + offsetHours * 60 * 60 * 1000);
  d.setMinutes(0, 0, 0);
  return toDateTimeLocalValue(d.getTime());
}

function formatLiveClock(date: Date, lang: AppLang): string {
  return date.toLocaleTimeString(getDateLocale(lang), {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

function formatLiveDate(date: Date, lang: AppLang): string {
  return date.toLocaleDateString(getDateLocale(lang), {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
}

export const PreJoinLobby: React.FC<PreJoinLobbyProps> = ({
  name,
  onNameChange,
  roomCode,
  onRoomCodeChange,
  roomPassword,
  onRoomPasswordChange,
  meetingTitle,
  onMeetingTitleChange,
  scheduledAt,
  scheduledEndAt,
  incomingInvite,
  roomError,
  onClearRoomError,
  onGenerateRoomCode,
  localStream,
  camOn,
  micOn,
  mediaLoading,
  mediaError,
  devices,
  selectedCamId,
  selectedMicId,
  onSelectCam,
  onSelectMic,
  onToggleCam,
  onToggleMic,
  onEnsureMedia,
  onStopMedia,
  onRetryMedia,
  onJoin,
  onNewMeeting,
  onScheduleMeeting,
  mediaRevision = 0,
  user,
  authReady,
  authBusy,
  authError,
  onSignIn,
  onSignOut,
  meetings,
  meetingsLoading,
  onJoinSavedMeeting,
  onDeleteSavedMeeting,
  recordings,
  onDeleteRecording,
  autoStoppedNotice,
  onClearAutoStoppedNotice,
  theme,
  onToggleTheme,
  lang = 'id',
  onToggleLang,
  bgMode,
  blurAmount,
  bgImageUrl,
  customBgImages,
  bgMirror,
  mirrorSelfView,
  bgLoading,
  bgError,
  onSelectBgNone,
  onSelectBgBlur,
  onBlurAmountChange,
  onSelectBgImage,
  onUploadBgFile,
  onToggleBgMirror,
  onToggleMirrorSelfView,
  isPcDevice = false,
  cameraAspect = '16:9',
  onChangeCameraAspect,
  onSpectateRoom,
  onTransitionSaved,
  onPreviewTransition,
  onAnnouncementSaved,
  onPreviewAnnouncement,
  openAdminTrigger = 0,
  appDownloadsConfig,
  onOpenDownloadModal,
  onDownloadsSaved,
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [activeModal, setActiveModal] = useState<LobbyModal>(() =>
    incomingInvite || roomError ? 'join' : 'none',
  );
  const [bgModalOpen, setBgModalOpen] = useState(false);
  const [adminModalOpen, setAdminModalOpen] = useState(false);
  const [avatarFailed, setAvatarFailed] = useState(false);
  const newNameInputRef = useRef<HTMLInputElement | null>(null);
  const joinNameInputRef = useRef<HTMLInputElement | null>(null);
  const [logoCheckedById, setLogoCheckedById] = useState<Record<string, boolean>>({});
  const [downloadedByKey, setDownloadedByKey] = useState<Record<string, boolean>>({});
  const [downloadCountByKey, setDownloadCountByKey] = useState<Record<string, number>>({});
  const [driveUploadByKey, setDriveUploadByKey] = useState<
    Record<string, { progress: number; uploading: boolean; url?: string; error?: string }>
  >({});
  const [newNameError, setNewNameError] = useState<string | null>(null);
  const [joinNameError, setJoinNameError] = useState<string | null>(null);
  const [mediaHealthIssue, setMediaHealthIssue] = useState(false);
  const [activeInfoPage, setActiveInfoPage] = useState<InfoPageKey | null>(() => {
    if (typeof window === 'undefined' || incomingInvite || roomError) return null;
    return parseInfoPageFromHash(window.location.hash);
  });
  const [mobileInfoMenuOpen, setMobileInfoMenuOpen] = useState(false);
  const mobileInfoMenuRef = useRef<HTMLDivElement | null>(null);
  const scheduledMeetings = useMemo(
    () => meetings.filter((m) => m.status === 'scheduled'),
    [meetings],
  );

  const navigateInfoPage = (page: InfoPageKey | null) => {
    setMobileInfoMenuOpen(false);
    setActiveInfoPage(page);
    if (typeof window !== 'undefined') {
      const nextHash = page ? INFO_PAGE_HASH[page] : '';
      const nextUrl = `${window.location.pathname}${window.location.search}${nextHash}`;
      if (window.location.hash !== nextHash) {
        window.history.pushState(null, '', nextUrl);
      }
    }
  };

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onHashChange = () => {
      setActiveInfoPage(parseInfoPageFromHash(window.location.hash));
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  useEffect(() => {
    if (!mobileInfoMenuOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (mobileInfoMenuRef.current && !mobileInfoMenuRef.current.contains(e.target as Node)) {
        setMobileInfoMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMobileInfoMenuOpen(false);
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [mobileInfoMenuOpen]);

  const isAdminUser = user?.email === 'ahmadghazi413@gmail.com';

  useEffect(() => {
    if (!isAdminUser) {
      setMediaHealthIssue(false);
      return;
    }
    let active = true;
    const checkHealth = async () => {
      try {
        const res = await fetch('/api/server/media-health', { cache: 'no-store' });
        if (!res.ok) return;
        const data = (await res.json()) as { health?: { hasIssue?: boolean }; hasIssue?: boolean };
        const health = data?.health ?? data;
        if (active) {
          setMediaHealthIssue(Boolean(health?.hasIssue));
        }
      } catch {
        // Ignore transient network errors
      }
    };
    void checkHealth();
    const timer = window.setInterval(() => void checkHealth(), 5 * 60 * 1000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [isAdminUser, adminModalOpen]);

  useEffect(() => {
    setAvatarFailed(false);
  }, [user?.photoURL]);

  useEffect(() => {
    if (openAdminTrigger > 0) {
      setAdminModalOpen(true);
    }
  }, [openAdminTrigger]);
  const [now, setNow] = useState(() => new Date());
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [showPassword, setShowPassword] = useState(false);

  // New meeting auto-generated room suffix (locked ziiyou- prefix)
  const [newRoomSuffix, setNewRoomSuffix] = useState(() => generateRoomSuffix());
  const [newRoomError, setNewRoomError] = useState<string | null>(null);

  // Join room suffix state (keeps prefix ziiyou- locked & non-editable)
  const [joinSuffix, setJoinSuffix] = useState(() => {
    if (incomingInvite?.roomCode) return extractRoomSuffix(incomingInvite.roomCode);
    if (roomError && roomCode) return extractRoomSuffix(roomCode);
    return '';
  });
  const [joinFieldError, setJoinFieldError] = useState<string | null>(null);

  // Schedule form state
  const [schedTitle, setSchedTitle] = useState('');
  const [schedDateTime, setSchedDateTime] = useState(() => defaultScheduleInput(1));
  const [schedEndDateTime, setSchedEndDateTime] = useState(() => defaultScheduleInput(2));
  const [schedRoomSuffix, setSchedRoomSuffix] = useState(() => extractRoomSuffix(roomCode) || generateRoomSuffix());
  const [schedPassword, setSchedPassword] = useState('');
  const [schedBusy, setSchedBusy] = useState(false);
  const [schedNotice, setSchedNotice] = useState<string | null>(null);
  const [lastCreatedSchedule, setLastCreatedSchedule] = useState<MeetingRecord | null>(null);

  const audioLevel = useAudioLevel(localStream, micOn, mediaRevision);
  const videoDevices = devices.filter((d) => d.kind === 'videoinput');
  const audioDevices = devices.filter((d) => d.kind === 'audioinput');

  // Keep live clock synced every 15s
  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 15_000);
    return () => window.clearInterval(timer);
  }, []);

  // Re-open join modal automatically if a server room error arrives
  useEffect(() => {
    if (roomError) {
      if (roomCode) {
        setJoinSuffix(extractRoomSuffix(roomCode));
      }
      setActiveModal('join');
    }
  }, [roomError, roomCode]);

  const closeModal = () => {
    if (activeModal === 'new' || activeModal === 'join') {
      onStopMedia();
    }
    setActiveModal('none');
  };

  // Close active modal on Escape (prioritize background modal if open)
  useEffect(() => {
    if (activeModal === 'none' && !bgModalOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (bgModalOpen) {
        setBgModalOpen(false);
      } else {
        if (activeModal === 'new' || activeModal === 'join') {
          onStopMedia();
        }
        setActiveModal('none');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeModal, bgModalOpen, onStopMedia]);

  // Attach preview stream whenever New/Join modal opens or stream changes
  useEffect(() => {
    if (activeModal !== 'new' && activeModal !== 'join') return;
    const el = videoRef.current;
    if (!el) return;
    if (localStream && camOn) {
      if (el.srcObject !== localStream) {
        el.srcObject = localStream;
      }
      el.play().catch(() => undefined);
    } else {
      el.srcObject = null;
    }
  }, [activeModal, localStream, camOn, mediaRevision, isPcDevice, cameraAspect]);

  const openModal = (modal: LobbyModal) => {
    if (modal === 'new') {
      setNewRoomError(null);
      setNewNameError(null);
      setNewRoomSuffix(generateRoomSuffix());
    }
    if (modal === 'schedule') {
      setSchedNotice(null);
      setSchedRoomSuffix((prev) => prev || extractRoomSuffix(roomCode) || generateRoomSuffix());
    }
    if (modal === 'join') {
      setJoinFieldError(null);
      setJoinNameError(null);
      if (incomingInvite?.roomCode) {
        setJoinSuffix(extractRoomSuffix(incomingInvite.roomCode));
      } else if (!roomError) {
        setJoinSuffix('');
      }
    }
    if (modal !== 'join') {
      onClearRoomError();
    }
    setActiveModal(modal);
    if (modal === 'new' || modal === 'join') {
      void onEnsureMedia();
    }
  };

  const copyTextWithFallback = async (value: string): Promise<boolean> => {
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(value);
        return true;
      }
    } catch {
      // fall through to textarea fallback
    }
    try {
      const ta = document.createElement('textarea');
      ta.value = value;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      return ok;
    } catch {
      return false;
    }
  };

  const handleCopyMeetingShare = async (m: MeetingRecord) => {
    const url = buildInviteUrl({
      roomCode: m.roomCode,
      title: m.title,
      scheduledAt: m.scheduledAt,
      scheduledEndAt: m.scheduledEndAt,
    });
    const text = formatInviteMessage({
      title: m.title,
      roomCode: m.roomCode,
      scheduledAt: m.scheduledAt,
      scheduledEndAt: m.scheduledEndAt,
      password: m.passcode,
      url,
      lang,
    });
    if (await copyTextWithFallback(text)) {
      setCopiedId(m.id);
      setTimeout(() => setCopiedId((prev) => (prev === m.id ? null : prev)), 2000);
    }
  };

  const handleSubmitNew = (e: React.FormEvent) => {
    e.preventDefault();
    onClearRoomError();
    setNewRoomError(null);
    setNewNameError(null);
    if (!name.trim()) {
      setNewNameError(
        tr(
          lang,
          'Wajib isi nama Anda terlebih dahulu sebelum memulai rapat.',
          'Please enter your name before starting the meeting.',
        ),
      );
      newNameInputRef.current?.focus();
      return;
    }
    const cleanSuffix = extractRoomSuffix(newRoomSuffix);
    if (cleanSuffix.length < 3) {
      setNewRoomError(
        tr(
          lang,
          'Isi minimal 3 karakter (angka atau huruf) setelah ziiyou-.',
          'Enter at least 3 characters (numbers or letters) after ziiyou-.',
        ),
      );
      return;
    }
    const fullCode = combineRoomWithPrefix(cleanSuffix);
    onRoomCodeChange(fullCode);
    onNewMeeting(fullCode);
  };

  const handleSubmitJoin = (e: React.FormEvent) => {
    e.preventDefault();
    onClearRoomError();
    setJoinFieldError(null);
    setJoinNameError(null);
    if (!name.trim()) {
      setJoinNameError(
        tr(
          lang,
          'Wajib isi nama Anda terlebih dahulu sebelum masuk rapat.',
          'Please enter your name before joining the meeting.',
        ),
      );
      joinNameInputRef.current?.focus();
      return;
    }
    const cleanSuffix = extractRoomSuffix(joinSuffix);
    if (cleanSuffix.length < 3) {
      setJoinFieldError(
        tr(
          lang,
          'Isi minimal 3 karakter (huruf atau angka) setelah ziiyou-.',
          'Enter at least 3 characters (letters or numbers) after ziiyou-.',
        ),
      );
      return;
    }
    const fullCode = combineRoomWithPrefix(cleanSuffix);
    onRoomCodeChange(fullCode);
    onJoin(fullCode);
  };

  const handleSubmitSchedule = async (e: React.FormEvent) => {
    e.preventDefault();
    setSchedNotice(null);
    const parsedTime = new Date(schedDateTime).getTime();
    if (!Number.isFinite(parsedTime) || parsedTime <= 0) {
      setSchedNotice(tr(lang, 'Pilih tanggal dan jam mulai rapat yang valid.', 'Select a valid start date and time.'));
      return;
    }

    let parsedEndTime: number | undefined;
    if (schedEndDateTime.trim()) {
      const candidateEnd = new Date(schedEndDateTime).getTime();
      if (!Number.isFinite(candidateEnd) || candidateEnd <= parsedTime) {
        setSchedNotice(
          tr(
            lang,
            'Perkiraan jam selesai harus lebih lambat dari jam mulai.',
            'Estimated end time must be later than start time.',
          ),
        );
        return;
      }
      parsedEndTime = candidateEnd;
    }

    const cleanSuffix = extractRoomSuffix(schedRoomSuffix);
    if (cleanSuffix.length < 3) {
      setSchedNotice(
        tr(lang, 'Kode ruangan minimal 3 karakter setelah ziiyou-.', 'Room code must be at least 3 characters after ziiyou-.'),
      );
      return;
    }
    const fullRoomCode = combineRoomWithPrefix(cleanSuffix);

    setSchedBusy(true);
    try {
      const created = await onScheduleMeeting({
        title: schedTitle.trim() || `${tr(lang, 'Rapat', 'Meeting')} ${fullRoomCode}`,
        roomCode: fullRoomCode,
        password: schedPassword.trim(),
        scheduledAt: parsedTime,
        scheduledEndAt: parsedEndTime,
      });
      setLastCreatedSchedule(created);
      onRoomCodeChange(created.roomCode);
      onMeetingTitleChange(created.title);
      if (created.passcode) {
        onRoomPasswordChange(created.passcode);
      }
      setSchedTitle('');
      setSchedPassword('');
      setSchedNotice(
        tr(
          lang,
          'Jadwal rapat tersimpan. Bagikan link atau kode ruangan ke peserta.',
          'Meeting scheduled. Share the link or room code with participants.',
        ),
      );
    } catch (err) {
      setSchedNotice(
        err instanceof Error ? err.message : tr(lang, 'Gagal menyimpan jadwal rapat.', 'Failed to save meeting schedule.'),
      );
    } finally {
      setSchedBusy(false);
    }
  };

  const renderCameraPreview = () => (
    <div className="space-y-2.5">
      <div className="relative aspect-video short-landscape:max-h-[38dvh] w-full rounded-xl overflow-hidden bg-black border border-slate-200 dark:border-zinc-700">
        {localStream && camOn ? (
          isPcDevice && cameraAspect === '4:3' ? (
            <div className="w-full h-full flex items-center justify-center bg-black overflow-hidden">
              <div className="h-full max-w-full aspect-[4/3] overflow-hidden flex items-center justify-center">
                <video
                  ref={videoRef}
                  autoPlay
                  playsInline
                  muted
                  className={`w-full h-full object-cover ${mirrorSelfView ? 'scale-x-[-1]' : ''}`}
                />
              </div>
            </div>
          ) : (
            <video
              ref={videoRef}
              autoPlay
              playsInline
              muted
              className={`w-full h-full object-contain ${mirrorSelfView ? 'scale-x-[-1]' : ''}`}
            />
          )
        ) : (
          <div className="w-full h-full flex flex-col items-center justify-center gap-2.5 p-4 text-center bg-gradient-to-br from-violet-50 via-white to-teal-50 dark:from-zinc-900 dark:via-zinc-950 dark:to-zinc-900">
            <div className="w-14 h-14 sm:w-16 sm:h-16 rounded-2xl bg-gradient-to-br from-[#6D5CE7]/15 to-[#2BB8B3]/20 border border-[#6D5CE7]/30 flex items-center justify-center text-xl font-bold text-[#5B46E5] dark:text-[#9D8DF1]">
              {getInitials(name || tr(lang, 'Anda', 'You'))}
            </div>
            <p className="text-xs text-slate-600 dark:text-zinc-400 max-w-xs">
              {mediaLoading
                ? tr(lang, 'Meminta izin kamera & mikrofon...', 'Requesting camera & mic permissions...')
                : mediaError || tr(lang, 'Kamera dimatikan. Anda dapat menyalakan kamera kapan saja.', 'Camera is off. You can turn it on anytime.')}
            </p>
            {!mediaLoading && (mediaError || !localStream?.getTracks().some((t) => t.readyState === 'live')) && (
              <button
                type="button"
                onClick={onRetryMedia}
                className="px-3 py-1.5 rounded-lg bg-[#6D5CE7] hover:bg-[#5B46E5] text-xs font-medium text-white transition-colors cursor-pointer"
              >
                {tr(lang, 'Aktifkan Kamera & Mikrofon', 'Enable Camera & Mic')}
              </button>
            )}
          </div>
        )}

        <div className="absolute inset-x-0 bottom-0 p-2 sm:p-3 bg-gradient-to-t from-slate-900/80 via-slate-900/40 to-transparent flex flex-wrap items-center justify-between gap-1.5 sm:gap-2">
          <div className="flex items-center gap-1.5 sm:gap-2 min-w-0">
            <span className="px-2 py-0.5 rounded bg-slate-900/75 text-[11px] font-medium text-white truncate max-w-[110px] sm:max-w-[140px]">
              {name.trim() || tr(lang, 'Isi nama Anda', 'Enter your name')}
            </span>
            {micOn && (
              <div className="w-10 sm:w-12 h-1.5 rounded-full bg-white/25 overflow-hidden shrink-0" aria-label={tr(lang, 'Level mikrofon', 'Mic level')}>
                <div
                  className="h-full bg-[#34D399] transition-transform duration-75 origin-left"
                  style={{ transform: `scaleX(${Math.max(0.08, audioLevel)})` }}
                />
              </div>
            )}
          </div>

          <div className="flex items-center gap-1 sm:gap-1.5 shrink-0">
            <button
              type="button"
              onClick={onToggleMic}
              className={`h-7 sm:h-8 px-2 sm:px-2.5 rounded-lg inline-flex items-center gap-1 text-[11px] sm:text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                micOn
                  ? 'bg-white/95 hover:bg-white text-slate-800 border border-slate-200 shadow-xs'
                  : 'bg-[#DC2626] hover:bg-[#B91C1C] text-white'
              }`}
            >
              {micOn ? <Mic className="w-3.5 h-3.5 text-[#10B981]" /> : <MicOff className="w-3.5 h-3.5" />}
              <span>{micOn ? 'Mute' : 'Unmute'}</span>
            </button>

            <button
              type="button"
              onClick={onToggleCam}
              className={`h-7 sm:h-8 px-2 sm:px-2.5 rounded-lg inline-flex items-center gap-1 text-[11px] sm:text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                camOn
                  ? 'bg-white/95 hover:bg-white text-slate-800 border border-slate-200 shadow-xs'
                  : 'bg-[#DC2626] hover:bg-[#B91C1C] text-white'
              }`}
            >
              {camOn ? <Video className="w-3.5 h-3.5 text-[#6D5CE7]" /> : <VideoOff className="w-3.5 h-3.5" />}
              <span>{camOn ? 'Off' : 'On'}</span>
            </button>

            <button
              type="button"
              onClick={() => setBgModalOpen(true)}
              title={tr(lang, 'Ubah latar belakang video', 'Change video background')}
              className={`h-7 sm:h-8 px-2 sm:px-2.5 rounded-lg inline-flex items-center gap-1 text-[11px] sm:text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                bgMode !== 'none'
                  ? 'bg-[#6D5CE7] hover:bg-[#5B46E5] text-white'
                  : 'bg-white/95 hover:bg-white text-slate-800 border border-slate-200 shadow-xs'
              }`}
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">{tr(lang, 'Efek Latar', 'Background')}</span>
              <span className="sm:hidden">{tr(lang, 'Latar', 'Bg')}</span>
            </button>
          </div>
        </div>
      </div>

      {(videoDevices.length > 0 || audioDevices.length > 0) && (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          <select
            aria-label={tr(lang, 'Pilih kamera', 'Select camera')}
            value={selectedCamId}
            onChange={(e) => onSelectCam(e.target.value)}
            className="h-9 px-2.5 rounded-lg bg-slate-50 dark:bg-zinc-900 border border-slate-200 dark:border-zinc-700 text-xs text-slate-800 dark:text-slate-100 focus:outline-none focus:border-[#6D5CE7]"
          >
            {videoDevices.length === 0 && <option value="">{tr(lang, 'Kamera default', 'Default camera')}</option>}
            {videoDevices.map((d, i) => (
              <option key={d.deviceId || i} value={d.deviceId}>
                {d.label || `${tr(lang, 'Kamera', 'Camera')} ${i + 1}`}
              </option>
            ))}
          </select>

          <select
            aria-label={tr(lang, 'Pilih mikrofon', 'Select microphone')}
            value={selectedMicId}
            onChange={(e) => onSelectMic(e.target.value)}
            className="h-9 px-2.5 rounded-lg bg-slate-50 dark:bg-zinc-900 border border-slate-200 dark:border-zinc-700 text-xs text-slate-800 dark:text-slate-100 focus:outline-none focus:border-[#6D5CE7]"
          >
            {audioDevices.length === 0 && <option value="">{tr(lang, 'Mikrofon default', 'Default microphone')}</option>}
            {audioDevices.map((d, i) => (
              <option key={d.deviceId || i} value={d.deviceId}>
                {d.label || `${tr(lang, 'Mikrofon', 'Microphone')} ${i + 1}`}
              </option>
            ))}
          </select>
        </div>
      )}

      {isPcDevice && onChangeCameraAspect && (
        <div className="flex items-center justify-between gap-3 rounded-lg bg-slate-50 dark:bg-zinc-900 border border-slate-200 dark:border-zinc-700 px-3 py-2">
          <div className="min-w-0">
            <p className="text-xs font-medium text-slate-800 dark:text-slate-100">{tr(lang, 'Rasio Kamera (PC)', 'Camera Aspect Ratio (PC)')}</p>
            <p className="text-[11px] text-slate-500 dark:text-zinc-400 truncate">
              {tr(lang, 'Tampilan tetap 16:9; pilih 4:3 agar tidak tertarik', 'Display stays 16:9; choose 4:3 to prevent stretching')}
            </p>
          </div>
          <div className="inline-flex items-center rounded-md bg-white dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700 p-0.5 shrink-0">
            {(['16:9', '4:3'] as const).map((ratio) => {
              const active = cameraAspect === ratio;
              return (
                <button
                  key={ratio}
                  type="button"
                  onClick={() => onChangeCameraAspect(ratio)}
                  className={`h-6 px-2.5 rounded text-[11px] font-semibold transition-colors cursor-pointer ${
                    active
                      ? 'bg-[#6D5CE7] text-white'
                      : 'text-slate-600 dark:text-zinc-300 hover:text-slate-900 dark:hover:text-white'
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
  );

  const renderRoomPrefixInput = (
    suffixValue: string,
    onChangeSuffix: (nextSuffix: string) => void,
    options?: {
      onRandom?: () => void;
      randomLabel?: string;
      focusColorClass?: string;
      required?: boolean;
    },
  ) => (
    <div className="flex items-center gap-2">
      <div
        className={`flex-1 h-10 rounded-lg bg-slate-50 dark:bg-zinc-900 border border-slate-200 dark:border-zinc-700 flex items-stretch overflow-hidden transition-colors ${
          options?.focusColorClass || 'focus-within:border-[#10B981]'
        }`}
      >
        <div
          aria-label={tr(lang, 'Prefix ruang terkunci', 'Locked room prefix')}
          className="px-2.5 sm:px-3 bg-slate-200/80 dark:bg-zinc-800 border-r border-slate-200 dark:border-zinc-700 flex items-center text-xs sm:text-sm font-mono font-semibold text-slate-700 dark:text-zinc-200 select-none shrink-0"
        >
          {ROOM_CODE_PREFIX}
        </div>
        <input
          type="text"
          value={suffixValue}
          onChange={(e) => onChangeSuffix(extractRoomSuffix(e.target.value))}
          placeholder="xxxx"
          maxLength={36}
          autoComplete="off"
          spellCheck={false}
          required={options?.required}
          className="flex-1 min-w-0 h-full px-3 bg-transparent text-sm font-mono text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-zinc-500 focus:outline-none"
        />
      </div>
      {options?.onRandom && (
        <button
          type="button"
          onClick={options.onRandom}
          title={options.randomLabel || tr(lang, 'Acak nomor ruangan', 'Randomize room number')}
          className="h-10 px-3 rounded-lg bg-slate-50 dark:bg-zinc-900 border border-slate-200 dark:border-zinc-700 text-slate-600 dark:text-zinc-300 hover:text-slate-900 dark:hover:text-white hover:border-slate-300 dark:hover:border-zinc-600 transition-colors cursor-pointer shrink-0 inline-flex items-center gap-1.5 text-xs font-medium"
        >
          <RefreshCw className="w-4 h-4" />
          {options.randomLabel && <span className="hidden sm:inline">{options.randomLabel}</span>}
        </button>
      )}
    </div>
  );

  const nowMs = now.getTime();

  return (
    <div className="flex-1 min-h-0 bg-[#F8FAFC] dark:bg-[#09090B] text-slate-900 dark:text-slate-100 flex flex-col overflow-y-auto transition-colors duration-200">
      <header className="w-full border-b border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 shrink-0 transition-colors">
        <div className="max-w-[1060px] mx-auto px-3 sm:px-6 h-13 sm:h-15 short-landscape:h-11 flex items-center justify-between gap-2 sm:gap-3">
          <button
            type="button"
            onClick={() => navigateInfoPage(null)}
            className="inline-flex items-center shrink-0 cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-[#6D5CE7] rounded-lg"
            aria-label={tr(lang, 'Kembali ke Beranda Zii You!', 'Back to Zii You! Home')}
          >
            <ZiiYouLogo
              className="w-6 h-6 sm:w-8 sm:h-8 short-landscape:w-6 short-landscape:h-6 shrink-0"
              showWordmark
              size="responsive"
            />
          </button>

          <nav
            aria-label={tr(lang, 'Navigasi utama', 'Main navigation')}
            className="hidden sm:flex items-center gap-3.5 lg:gap-5 text-xs font-medium text-slate-600 dark:text-zinc-300"
          >
            <button
              type="button"
              onClick={() => openModal('new')}
              className="hidden lg:inline-block hover:text-[#6D5CE7] dark:hover:text-[#9D8DF1] transition-colors whitespace-nowrap cursor-pointer"
            >
              {tr(lang, 'Rapat Baru', 'New Meeting')}
            </button>
            <button
              type="button"
              onClick={() => openModal('join')}
              className="hidden lg:inline-block hover:text-[#0D9488] dark:hover:text-[#2DD4BF] transition-colors whitespace-nowrap cursor-pointer"
            >
              {tr(lang, 'Gabung Ruang', 'Join Room')}
            </button>
            <button
              type="button"
              onClick={() => openModal('schedule')}
              className="hidden lg:inline-block hover:text-[#6D5CE7] dark:hover:text-[#9D8DF1] transition-colors whitespace-nowrap cursor-pointer"
            >
              {tr(lang, 'Jadwalkan', 'Schedule')}
            </button>
            <span aria-hidden="true" className="hidden lg:inline-block h-3.5 w-px bg-slate-200 dark:bg-zinc-800" />
            <button
              type="button"
              onClick={() => navigateInfoPage('about')}
              aria-current={activeInfoPage === 'about' ? 'page' : undefined}
              className={`transition-colors whitespace-nowrap cursor-pointer ${
                activeInfoPage === 'about'
                  ? 'text-[#6D5CE7] dark:text-[#A78BFA] font-semibold'
                  : 'hover:text-[#6D5CE7] dark:hover:text-[#A78BFA]'
              }`}
            >
              <span className="lg:hidden">{tr(lang, 'Tentang', 'About')}</span>
              <span className="hidden lg:inline">{tr(lang, 'Tentang ZiiYou!', 'About ZiiYou!')}</span>
            </button>
            <button
              type="button"
              onClick={() => navigateInfoPage('faq')}
              aria-current={activeInfoPage === 'faq' ? 'page' : undefined}
              className={`transition-colors whitespace-nowrap cursor-pointer ${
                activeInfoPage === 'faq'
                  ? 'text-[#10B981] font-semibold'
                  : 'hover:text-[#10B981]'
              }`}
            >
              FAQ
            </button>
            <button
              type="button"
              onClick={() => navigateInfoPage('contact')}
              aria-current={activeInfoPage === 'contact' ? 'page' : undefined}
              className={`transition-colors whitespace-nowrap cursor-pointer ${
                activeInfoPage === 'contact'
                  ? 'text-[#EA580C] font-semibold'
                  : 'hover:text-[#EA580C]'
              }`}
            >
              <span className="lg:hidden">{tr(lang, 'Support', 'Support')}</span>
              <span className="hidden lg:inline">{tr(lang, 'Kontak Support', 'Contact Support')}</span>
            </button>
          </nav>

          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            {appDownloadsConfig?.enabled && (
              <button
                type="button"
                onClick={onOpenDownloadModal}
                title={tr(lang, 'Download Aplikasi (.exe / .apk)', 'Download App (.exe / .apk)')}
                className="h-8 px-2.5 rounded-lg border border-[#0D9488]/30 bg-teal-50 dark:bg-teal-950/60 hover:bg-teal-100 dark:hover:bg-teal-900/60 text-xs font-semibold text-[#0D9488] dark:text-[#2DD4BF] inline-flex items-center gap-1.5 transition-colors cursor-pointer shrink-0"
              >
                <Download className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">{tr(lang, 'Download', 'Download')}</span>
              </button>
            )}

            {authReady && (
              <>
                {isAdminUser && (
                  <button
                    type="button"
                    onClick={() => setAdminModalOpen(true)}
                    title={
                      mediaHealthIssue
                        ? tr(
                            lang,
                            'Setting Admin — Perlu perhatian: ada kendala pada server SFU / TURN',
                            'Admin Settings — Attention needed: SFU / TURN server issue detected',
                          )
                        : tr(lang, 'Setting, Analytics & Spectator', 'Settings, Analytics & Spectator')
                    }
                    className={`relative h-8 px-2.5 rounded-lg border text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer shrink-0 ${
                      mediaHealthIssue
                        ? 'border-red-400/70 dark:border-red-500/70 bg-red-50 dark:bg-red-950/50 hover:bg-red-100 dark:hover:bg-red-900/50 text-red-700 dark:text-red-300'
                        : 'border-[#6D5CE7]/30 bg-violet-50 dark:bg-violet-950/60 hover:bg-violet-100 dark:hover:bg-violet-900/60 text-[#6D5CE7] dark:text-[#A78BFA]'
                    }`}
                  >
                    <SlidersHorizontal className="w-3.5 h-3.5" />
                    <span className="hidden sm:inline">{tr(lang, 'Setting', 'Settings')}</span>
                    {mediaHealthIssue && (
                      <span
                        aria-label={tr(lang, 'Ada kendala server SFU atau TURN', 'SFU or TURN server issue')}
                        className="absolute -top-1.5 -right-1.5 w-4 h-4 rounded-full bg-red-600 text-white text-[10px] font-bold flex items-center justify-center shadow-sm ring-2 ring-white dark:ring-zinc-950"
                      >
                        !
                      </span>
                    )}
                  </button>
                )}

                {user ? (
                  <button
                    type="button"
                    onClick={() => openModal('login')}
                    title={user.email || user.displayName || tr(lang, 'Akun Google', 'Google Account')}
                    className="h-9 sm:h-10 px-2 sm:px-2.5 rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 hover:bg-slate-50 dark:hover:bg-zinc-800 inline-flex items-center gap-2 transition-colors shrink-0 cursor-pointer max-w-[180px] sm:max-w-[230px]"
                  >
                    {user.photoURL && !avatarFailed ? (
                      <img
                        src={user.photoURL}
                        alt={user.displayName || tr(lang, 'Foto profil', 'Profile photo')}
                        referrerPolicy="no-referrer"
                        onError={() => setAvatarFailed(true)}
                        className="w-7 h-7 rounded-full object-cover border border-slate-200 dark:border-zinc-700 shrink-0"
                      />
                    ) : (
                      <span className="w-7 h-7 rounded-full bg-gradient-to-br from-[#6D5CE7]/20 to-[#2BB8B3]/25 text-[#5B46E5] dark:text-[#A78BFA] text-[11px] font-bold flex items-center justify-center shrink-0 border border-[#6D5CE7]/25">
                        {getInitials(user.displayName || user.email || 'U')}
                      </span>
                    )}
                    <div className="min-w-0 text-left leading-tight">
                      <p className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                        {user.displayName || tr(lang, 'Akun Google', 'Google Account')}
                      </p>
                      {user.email && (
                        <p className="text-[10px] text-slate-500 dark:text-zinc-400 truncate">
                          {user.email}
                        </p>
                      )}
                    </div>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => openModal('login')}
                    className="h-8 sm:h-9 px-3 sm:px-3.5 rounded-lg border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 hover:bg-slate-50 dark:hover:bg-zinc-800 text-xs font-semibold text-slate-800 dark:text-slate-100 inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <LogIn className="w-3.5 h-3.5 text-[#6D5CE7] dark:text-[#9D8DF1]" />
                    <span>Login</span>
                  </button>
                )}
              </>
            )}
          </div>
        </div>
      </header>

      {/* Auto-stopped 30-min / 24h Recording Retention Notice */}
      {autoStoppedNotice && (
        <div className="max-w-[980px] w-full mx-auto px-3 sm:px-6 pt-3 shrink-0">
          <div className="rounded-xl bg-amber-50 dark:bg-amber-950/50 border border-amber-200 dark:border-amber-800/70 px-3.5 py-2.5 flex items-center justify-between gap-3 text-xs text-amber-900 dark:text-amber-200">
            <div className="flex items-center gap-2 min-w-0">
              <Clock className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
              <span className="truncate sm:whitespace-normal">{autoStoppedNotice}</span>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {recordings.length > 0 && (
                <button
                  type="button"
                  onClick={() => openModal('recordings')}
                  className="h-7 px-2.5 rounded-md bg-amber-600 hover:bg-amber-700 text-white text-[11px] font-semibold cursor-pointer whitespace-nowrap"
                >
                  {tr(lang, 'Buka Hasil Rekaman', 'Open Recordings')}
                </button>
              )}
              {onClearAutoStoppedNotice && (
                <button
                  type="button"
                  onClick={onClearAutoStoppedNotice}
                  aria-label={tr(lang, 'Tutup pemberitahuan', 'Close notice')}
                  className="text-amber-700 dark:text-amber-300 hover:opacity-75 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Main Home Canvas or Dedicated Info Sub-page */}
      <main
        className={`flex-1 flex flex-col px-3 sm:px-6 min-h-0 overflow-y-auto ${
          activeInfoPage
            ? 'justify-start py-2 sm:py-4'
            : 'justify-center py-2 sm:py-6 short-landscape:py-1 sm:overflow-visible'
        }`}
      >
        {activeInfoPage ? (
          <InfoSubPage
            page={activeInfoPage}
            lang={lang}
            onNavigate={navigateInfoPage}
            onStartNewMeeting={() => openModal('new')}
            onJoinMeeting={() => openModal('join')}
            onCopyText={copyTextWithFallback}
          />
        ) : (
        <div className="w-full max-w-[980px] mx-auto grid grid-cols-1 landscape:grid-cols-12 lg:grid-cols-12 gap-3 sm:gap-6 lg:gap-10 items-center">
          {/* Left: 4-Box Grid */}
          <section
            aria-label={tr(lang, 'Menu utama rapat', 'Main meeting menu')}
            className="landscape:col-span-5 lg:col-span-5 flex flex-col items-center justify-center"
          >
            <div className="grid grid-cols-4 gap-2 sm:gap-3 lg:grid-cols-2 lg:gap-x-8 lg:gap-y-7 short-landscape:gap-x-3 short-landscape:gap-y-1 w-full max-w-full sm:max-w-[360px] lg:max-w-[320px] mx-auto">
              {/* Box 1: New Meeting */}
              <button
                type="button"
                onClick={() => openModal('new')}
                className="group flex flex-col items-center gap-1.5 sm:gap-2.5 short-landscape:gap-1 rounded-2xl focus:outline-none focus-visible:ring-2 focus-visible:ring-[#EA580C] focus-visible:ring-offset-2 cursor-pointer"
              >
                <div className="w-12 h-12 sm:w-16 sm:h-16 lg:w-full lg:aspect-square rounded-xl sm:rounded-2xl lg:rounded-[22px] short-landscape:rounded-xl bg-gradient-to-br from-[#FF7A2F] to-[#EA580C] group-hover:from-[#F96B1E] group-hover:to-[#DC4A09] group-active:scale-[0.97] ring-1.5 sm:ring-2 ring-[#FF7A2F]/30 ring-offset-1 sm:ring-offset-2 ring-offset-[#F8FAFC] dark:ring-offset-[#09090B] shadow-sm lg:shadow-[0_12px_28px_rgba(234,88,12,0.34)] flex items-center justify-center transition-all duration-150">
                  <Video className="w-6 h-6 sm:w-8 sm:h-8 lg:w-11 lg:h-11 short-landscape:w-6 short-landscape:h-6 text-white fill-white/95" />
                </div>
                <span className="text-[11px] sm:text-xs lg:text-sm short-landscape:text-[11px] font-bold text-slate-900 dark:text-slate-100 group-hover:text-[#EA580C] whitespace-nowrap transition-colors text-center">
                  {tr(lang, 'Rapat Baru', 'New Meeting')}
                </span>
              </button>

              {/* Box 2: Join */}
              <button
                type="button"
                onClick={() => openModal('join')}
                className="group flex flex-col items-center gap-1.5 sm:gap-2.5 short-landscape:gap-1 focus:outline-none cursor-pointer"
              >
                <div className="w-12 h-12 sm:w-16 sm:h-16 lg:w-full lg:aspect-square rounded-xl sm:rounded-2xl lg:rounded-[22px] short-landscape:rounded-xl bg-gradient-to-br from-[#2BB8B3] to-[#10B981] group-hover:from-[#21A39E] group-hover:to-[#059669] group-active:scale-[0.97] shadow-sm lg:shadow-[0_10px_26px_rgba(43,184,179,0.28)] flex items-center justify-center transition-all">
                  <div className="w-6 h-6 sm:w-8 sm:h-8 lg:w-12 lg:h-12 short-landscape:w-6 short-landscape:h-6 rounded-lg lg:rounded-xl bg-white flex items-center justify-center text-[#0D9488] shadow-xs">
                    <Plus className="w-4 h-4 sm:w-5 sm:h-5 lg:w-7 lg:h-7 stroke-[2.75]" />
                  </div>
                </div>
                <span className="text-[11px] sm:text-xs lg:text-sm short-landscape:text-[11px] font-semibold text-slate-800 dark:text-slate-200 group-hover:text-[#0D9488] whitespace-nowrap text-center">
                  {tr(lang, 'Gabung', 'Join')}
                </span>
              </button>

              {/* Box 3: Schedule */}
              <button
                type="button"
                onClick={() => openModal('schedule')}
                className="group flex flex-col items-center gap-1.5 sm:gap-2.5 short-landscape:gap-1 focus:outline-none cursor-pointer"
              >
                <div className="w-12 h-12 sm:w-16 sm:h-16 lg:w-full lg:aspect-square rounded-xl sm:rounded-2xl lg:rounded-[22px] short-landscape:rounded-xl bg-white dark:bg-zinc-900 group-hover:bg-violet-50/70 dark:group-hover:bg-zinc-800 group-active:scale-[0.97] border border-slate-200 dark:border-zinc-800 group-hover:border-[#6D5CE7]/50 shadow-xs lg:shadow-[0_8px_22px_rgba(15,23,42,0.06)] flex items-center justify-center transition-all">
                  <Calendar className="w-6 h-6 sm:w-8 sm:h-8 lg:w-11 lg:h-11 short-landscape:w-6 short-landscape:h-6 text-[#6D5CE7] dark:text-[#9D8DF1] stroke-[2]" />
                </div>
                <span className="text-[11px] sm:text-xs lg:text-sm short-landscape:text-[11px] font-semibold text-slate-800 dark:text-slate-200 group-hover:text-[#6D5CE7] dark:group-hover:text-[#9D8DF1] whitespace-nowrap text-center">
                  {tr(lang, 'Jadwal', 'Schedule')}
                </span>
              </button>

              {/* Box 4: Login / Akun */}
              <button
                type="button"
                onClick={() => openModal('login')}
                className="group flex flex-col items-center gap-1.5 sm:gap-2.5 short-landscape:gap-1 focus:outline-none cursor-pointer"
              >
                <div
                  className={`w-12 h-12 sm:w-16 sm:h-16 lg:w-full lg:aspect-square rounded-xl sm:rounded-2xl lg:rounded-[22px] short-landscape:rounded-xl group-active:scale-[0.97] border flex items-center justify-center transition-all ${
                    user
                      ? 'bg-[#6D5CE7] group-hover:bg-[#5B46E5] border-[#6D5CE7] shadow-xs lg:shadow-[0_10px_24px_rgba(109,92,231,0.24)]'
                      : 'bg-white dark:bg-zinc-900 group-hover:bg-teal-50/70 dark:group-hover:bg-zinc-800 border-slate-200 dark:border-zinc-800 group-hover:border-[#2BB8B3]/60 shadow-xs lg:shadow-[0_8px_22px_rgba(15,23,42,0.06)]'
                  }`}
                >
                  {user ? (
                    <UserRound className="w-6 h-6 sm:w-8 sm:h-8 lg:w-11 lg:h-11 short-landscape:w-6 short-landscape:h-6 text-white stroke-[2]" />
                  ) : (
                    <LogIn className="w-6 h-6 sm:w-8 sm:h-8 lg:w-11 lg:h-11 short-landscape:w-6 short-landscape:h-6 text-[#0D9488] dark:text-[#2DD4BF] stroke-[2]" />
                  )}
                </div>
                <span className="text-[11px] sm:text-xs lg:text-sm short-landscape:text-[11px] font-semibold text-slate-800 dark:text-slate-200 group-hover:text-[#0D9488] whitespace-nowrap text-center">
                  {user ? tr(lang, 'Akun', 'Account') : 'Login'}
                </span>
              </button>
            </div>
          </section>

          {/* Right: Clock Hero + Upcoming/Saved Schedule Card */}
          <section className="landscape:col-span-7 lg:col-span-7 rounded-2xl bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 shadow-sm overflow-hidden flex flex-col transition-colors">
            <div className="p-3 sm:p-6 short-landscape:p-2.5 bg-gradient-to-br from-[#F5F3FF] via-white to-[#F0FDFA] dark:from-zinc-900 dark:via-zinc-900 dark:to-zinc-800/80 border-b border-slate-200 dark:border-zinc-800 flex items-center justify-between gap-2 sm:gap-4">
              <div>
                <div className="text-2xl sm:text-5xl short-landscape:text-2xl font-semibold tracking-tight text-slate-900 dark:text-white tabular-nums leading-none">
                  {formatLiveClock(now, lang)}
                </div>
                <p className="text-[11px] sm:text-sm text-slate-600 dark:text-zinc-400 mt-1">
                  {formatLiveDate(now, lang)}
                </p>
              </div>

              <div className="flex flex-col items-end gap-1 sm:gap-2">
                <button
                  type="button"
                  onClick={() => openModal('new')}
                  className="h-7 sm:h-8 px-2 sm:px-3 rounded-lg bg-white dark:bg-zinc-800 hover:bg-violet-50 dark:hover:bg-zinc-700 border border-slate-200 dark:border-zinc-700 hover:border-[#6D5CE7]/40 text-[11px] sm:text-xs font-medium text-slate-800 dark:text-slate-100 inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap shadow-2xs"
                >
                  <SlidersHorizontal className="w-3 sm:w-3.5 h-3 sm:h-3.5 text-[#6D5CE7] dark:text-[#9D8DF1]" />
                  <span>{tr(lang, 'Tes Kamera & Audio', 'Test Camera & Audio')}</span>
                </button>
                <span className="text-[10px] sm:text-[11px] text-slate-500 dark:text-zinc-400">
                  {user
                    ? `${tr(lang, 'Masuk', 'Signed in')}: ${user.displayName || user.email || 'Google'}`
                    : tr(lang, 'Belum login', 'Not signed in')}
                </span>
              </div>
            </div>

            {incomingInvite && (
              <div className="px-5 py-3.5 bg-violet-50/80 dark:bg-violet-950/40 border-b border-violet-200 dark:border-violet-800/60 flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0 space-y-0.5">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-[#6D5CE7] dark:text-[#A78BFA]">
                    <Calendar className="w-3.5 h-3.5 shrink-0" />
                    <span>
                      {tr(lang, 'Undangan Rapat', 'Meeting Invitation')}
                      {incomingInvite.title ? `: ${incomingInvite.title}` : ''}
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-600 dark:text-zinc-300">
                    {tr(lang, 'Ruang', 'Room')}:{' '}
                    <span className="font-mono text-slate-900 dark:text-white font-semibold">{incomingInvite.roomCode}</span>
                    {incomingInvite.scheduledAt
                      ? ` · ${formatScheduleRange(incomingInvite.scheduledAt, incomingInvite.scheduledEndAt, lang)}`
                      : ''}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => openModal('join')}
                  className="h-8 px-3 rounded-lg bg-[#6D5CE7] hover:bg-[#5B46E5] text-xs font-semibold text-white transition-colors cursor-pointer whitespace-nowrap shrink-0"
                >
                  {tr(lang, 'Gabung Ruang', 'Join Room')}
                </button>
              </div>
            )}

            {/* Scheduled & Saved Meetings List */}
            <div className="p-3 sm:p-5 short-landscape:p-2.5 flex-1 flex flex-col gap-2 sm:gap-3">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h2 className="text-xs sm:text-sm font-semibold text-slate-900 dark:text-slate-100">
                    {tr(lang, 'Jadwal Rapat', 'Meeting Schedule')}
                  </h2>
                  <p className="text-[10px] sm:text-[11px] text-slate-500 dark:text-zinc-400">
                    {user
                      ? tr(lang, 'Tersimpan di akun Google Anda.', 'Saved to your Google account.')
                      : tr(
                          lang,
                          'Tersimpan di perangkat ini. Login Google untuk sinkronisasi cloud.',
                          'Saved on this device. Sign in with Google for cloud sync.',
                        )}
                  </p>
                </div>
                <span className="text-[11px] sm:text-xs text-slate-500 dark:text-zinc-400 tabular-nums shrink-0">
                  {meetingsLoading
                    ? tr(lang, 'Memuat...', 'Loading...')
                    : `${scheduledMeetings.length} ${tr(lang, 'ruang', scheduledMeetings.length === 1 ? 'room' : 'rooms')}`}
                </span>
              </div>

              {meetingsLoading ? (
                <div className="space-y-2">
                  {[1, 2].map((n) => (
                    <div
                      key={n}
                      className="h-12 sm:h-16 rounded-xl bg-slate-100 dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700 animate-pulse"
                    />
                  ))}
                </div>
              ) : scheduledMeetings.length === 0 ? (
                <div className="rounded-xl bg-slate-50 dark:bg-zinc-950/60 border border-slate-200 dark:border-zinc-800 p-3 sm:p-5 text-center space-y-2 my-auto">
                  <p className="text-[11px] sm:text-xs text-slate-600 dark:text-zinc-400">
                    {tr(
                      lang,
                      'Belum ada jadwal rapat. Buat jadwal baru lalu bagikan link ke peserta.',
                      'No scheduled meetings yet. Create a schedule and share the link with participants.',
                    )}
                  </p>
                  <button
                    type="button"
                    onClick={() => openModal('schedule')}
                    className="h-7 sm:h-9 px-3 sm:px-4 rounded-lg bg-[#6D5CE7] hover:bg-[#5B46E5] text-[11px] sm:text-xs font-semibold text-white inline-flex items-center gap-1.5 transition-colors cursor-pointer"
                  >
                    <Calendar className="w-3 sm:w-3.5 h-3 sm:h-3.5" />
                    <span>{tr(lang, 'Buat Jadwal Rapat', 'Schedule a Meeting')}</span>
                  </button>
                </div>
              ) : (
                <div className="space-y-1.5 sm:space-y-2 max-h-[140px] sm:max-h-[270px] short-landscape:max-h-[140px] overflow-y-auto pr-1">
                  {scheduledMeetings.slice(0, 10).map((m) => {
                    return (
                      <div
                        key={m.id}
                        className="rounded-xl bg-slate-50 dark:bg-zinc-950/70 border border-slate-200 dark:border-zinc-800 px-3.5 py-2.5 flex items-center justify-between gap-3"
                      >
                        <div className="min-w-0 space-y-0.5">
                          <div className="flex items-center gap-2">
                            <p className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">{m.title}</p>
                            <span className="text-[11px] font-semibold shrink-0 text-[#6D5CE7] dark:text-[#A78BFA]">
                              {tr(lang, 'Terjadwal', 'Scheduled')}
                            </span>
                          </div>
                          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] text-slate-500 dark:text-zinc-400">
                            <span className="font-mono text-slate-700 dark:text-zinc-200 truncate">{m.roomCode}</span>
                            {m.hasPassword && (
                              <span className="inline-flex items-center gap-1 text-amber-600 dark:text-amber-400">
                                <Lock className="w-3 h-3" />
                                <span>Password</span>
                              </span>
                            )}
                            {m.scheduledAt && m.scheduledAt > 0 && (
                              <span className="truncate">
                                {formatScheduleRange(m.scheduledAt, m.scheduledEndAt, lang)}
                              </span>
                            )}
                          </div>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => handleCopyMeetingShare(m)}
                            title={tr(lang, 'Bagikan undangan rapat', 'Share meeting invite')}
                            className="h-8 px-2.5 rounded-lg bg-white dark:bg-zinc-900 hover:bg-slate-100 dark:hover:bg-zinc-800 border border-slate-200 dark:border-zinc-700 text-slate-700 dark:text-zinc-200 text-xs font-medium inline-flex items-center gap-1 transition-colors cursor-pointer"
                          >
                            {copiedId === m.id ? (
                              <Check className="w-3.5 h-3.5 text-[#10B981]" />
                            ) : (
                              <Share2 className="w-3.5 h-3.5 text-slate-500 dark:text-zinc-400" />
                            )}
                            <span className="hidden sm:inline">
                              {copiedId === m.id ? tr(lang, 'Disalin', 'Copied') : tr(lang, 'Bagikan', 'Share')}
                            </span>
                          </button>

                          <button
                            type="button"
                            onClick={() => onJoinSavedMeeting(m)}
                            title={tr(lang, 'Masuk ke ruang ini', 'Enter this room')}
                            className="h-8 px-2.5 sm:px-3 rounded-lg bg-[#6D5CE7] hover:bg-[#5B46E5] text-white text-xs font-medium inline-flex items-center gap-1 transition-colors cursor-pointer"
                          >
                            <span>{tr(lang, 'Mulai', 'Start')}</span>
                            <ArrowUpRight className="w-3.5 h-3.5" />
                          </button>

                          <button
                            type="button"
                            onClick={() => onDeleteSavedMeeting(m.id)}
                            title={tr(lang, 'Hapus jadwal', 'Delete schedule')}
                            className="h-8 w-8 rounded-lg bg-white dark:bg-zinc-900 hover:bg-red-50 dark:hover:bg-red-950/60 border border-slate-200 dark:border-zinc-700 hover:border-red-200 dark:hover:border-red-800 text-slate-400 hover:text-red-600 flex items-center justify-center transition-colors cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </section>
        </div>
        )}
      </main>

      {/* Language/Theme Controls & Mobile Hamburger Menu just above Footer */}
      <div className="w-full px-3 sm:px-6 pb-2 short-landscape:pb-1 shrink-0">
        <div className="max-w-[1060px] mx-auto flex justify-end items-center gap-2">

          <div className="flex items-center gap-2 ml-auto">
            {onToggleLang && (
              <button
                type="button"
                onClick={onToggleLang}
                aria-label={lang === 'id' ? 'Switch language to English' : 'Ganti bahasa ke Indonesia'}
                title={lang === 'id' ? 'Switch to English (EN)' : 'Ganti ke Bahasa Indonesia (ID)'}
                className="h-8 px-2.5 rounded-full border border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 hover:bg-slate-100 dark:hover:bg-zinc-800 shadow-xs inline-flex items-center gap-1.5 text-[11px] font-bold tracking-wide text-slate-700 dark:text-zinc-200 transition-colors cursor-pointer whitespace-nowrap"
              >
                <Globe className="w-3.5 h-3.5 text-[#6D5CE7] dark:text-[#A78BFA]" />
                <span>{lang === 'id' ? 'EN' : 'ID'}</span>
              </button>
            )}

            <button
              type="button"
              onClick={onToggleTheme}
              aria-label={
                theme === 'dark'
                  ? tr(lang, 'Ubah ke latar putih (siang hari)', 'Switch to light background (day mode)')
                  : tr(lang, 'Ubah ke latar hitam (malam hari)', 'Switch to dark background (night mode)')
              }
              title={
                theme === 'dark'
                  ? tr(lang, 'Mode Siang (Latar Putih)', 'Day Mode (Light Background)')
                  : tr(lang, 'Mode Malam (Latar Hitam)', 'Night Mode (Dark Background)')
              }
              className="h-8 px-2 rounded-full border border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 hover:bg-slate-100 dark:hover:bg-zinc-800 shadow-xs inline-flex items-center gap-1.5 text-[11px] font-semibold transition-colors cursor-pointer whitespace-nowrap"
            >
              <span
                className={`w-6 h-6 rounded-full flex items-center justify-center transition-colors ${
                  theme === 'light'
                    ? 'bg-amber-100 text-amber-600'
                    : 'text-zinc-500'
                }`}
              >
                <Sun className="w-3.5 h-3.5" />
              </span>
              <span
                className={`w-6 h-6 rounded-full flex items-center justify-center transition-colors ${
                  theme === 'dark'
                    ? 'bg-[#6D5CE7] text-white'
                    : 'text-slate-400'
                }`}
              >
                <Moon className="w-3.5 h-3.5" />
              </span>
              <span className="pr-1.5 text-slate-700 dark:text-zinc-200">
                {theme === 'dark' ? tr(lang, 'Malam', 'Night') : tr(lang, 'Siang', 'Day')}
              </span>
            </button>

            {/* Mobile Hamburger Menu expanding upward on the right */}
            <div ref={mobileInfoMenuRef} className="relative sm:hidden">
              {mobileInfoMenuOpen && (
                <div
                  role="menu"
                  aria-label={tr(lang, 'Menu Informasi ZiiYou!', 'ZiiYou! Info Menu')}
                  className="absolute bottom-full right-0 mb-2 z-40 flex flex-col items-end gap-1.5"
                >
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => navigateInfoPage('about')}
                    className="h-9 px-3 rounded-full border border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 hover:bg-slate-100 dark:hover:bg-zinc-800 shadow-lg inline-flex items-center gap-2 text-xs font-semibold text-slate-800 dark:text-zinc-100 whitespace-nowrap cursor-pointer"
                  >
                    <Info className="w-3.5 h-3.5 text-[#6D5CE7] dark:text-[#A78BFA]" />
                    <span>{tr(lang, 'Tentang ZiiYou!', 'About ZiiYou!')}</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => navigateInfoPage('faq')}
                    className="h-9 px-3 rounded-full border border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 hover:bg-slate-100 dark:hover:bg-zinc-800 shadow-lg inline-flex items-center gap-2 text-xs font-semibold text-slate-800 dark:text-zinc-100 whitespace-nowrap cursor-pointer"
                  >
                    <HelpCircle className="w-3.5 h-3.5 text-[#10B981]" />
                    <span>FAQ</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => navigateInfoPage('contact')}
                    className="h-9 px-3 rounded-full border border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 hover:bg-slate-100 dark:hover:bg-zinc-800 shadow-lg inline-flex items-center gap-2 text-xs font-semibold text-slate-800 dark:text-zinc-100 whitespace-nowrap cursor-pointer"
                  >
                    <Mail className="w-3.5 h-3.5 text-[#EA580C]" />
                    <span>{tr(lang, 'Kontak Support', 'Contact Support')}</span>
                  </button>
                </div>
              )}

              <button
                type="button"
                onClick={() => setMobileInfoMenuOpen((prev) => !prev)}
                aria-expanded={mobileInfoMenuOpen}
                aria-label={tr(lang, 'Menu Bantuan & Informasi', 'Help & Info Menu')}
                title={tr(lang, 'Menu Bantuan & Informasi', 'Help & Info Menu')}
                className={`h-8 w-8 rounded-full border shadow-xs inline-flex items-center justify-center transition-colors cursor-pointer ${
                  mobileInfoMenuOpen
                    ? 'border-[#6D5CE7] bg-[#6D5CE7] text-white'
                    : 'border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 hover:bg-slate-100 dark:hover:bg-zinc-800 text-slate-700 dark:text-zinc-200'
                }`}
              >
                {mobileInfoMenuOpen ? <X className="w-4 h-4" /> : <Menu className="w-4 h-4" />}
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Footer Attribution (Lobby only) */}
      <footer className="w-full border-t border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 px-3 sm:px-6 pt-2.5 pb-4 sm:pt-3.5 sm:pb-6 short-landscape:py-1.5 shrink-0 transition-colors">
        <div className="max-w-[1060px] mx-auto flex flex-row items-center justify-between gap-2 text-[10px] sm:text-xs text-slate-500 dark:text-zinc-400">
          <div className="flex items-center gap-1.5">
            <PoweredByBadge compact />
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <ZiiYouLogo className="w-4 h-4" />
            <span className="truncate max-w-[150px] sm:max-w-none">© 2026 {getActiveBrandName()}</span>
          </div>
        </div>
      </footer>

      {/* Active Action Modal */}
      {activeModal !== 'none' && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-slate-900/50 dark:bg-black/70 backdrop-blur-xs flex items-center justify-center p-3 sm:p-5"
          onClick={closeModal}
        >
          <div
            className="w-full max-w-[500px] max-h-[92dvh] overflow-y-auto rounded-2xl bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Modal Header */}
            <div className="sticky top-0 z-10 bg-white/95 dark:bg-zinc-900/95 backdrop-blur-xs px-5 py-4 border-b border-slate-200 dark:border-zinc-800 flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                {activeModal === 'recordings' && (
                  <button
                    type="button"
                    onClick={() => openModal('login')}
                    aria-label={tr(lang, 'Kembali ke Akun', 'Back to Account')}
                    title={tr(lang, 'Kembali ke Akun', 'Back to Account')}
                    className="w-7 h-7 rounded-lg hover:bg-slate-100 dark:hover:bg-zinc-800 text-slate-500 hover:text-slate-800 dark:text-zinc-400 dark:hover:text-slate-100 flex items-center justify-center transition-colors cursor-pointer"
                  >
                    <ArrowLeft className="w-4 h-4" />
                  </button>
                )}
                {activeModal === 'new' && <Video className="w-4 h-4 text-[#EA580C]" />}
                {activeModal === 'join' && <Plus className="w-4 h-4 text-[#10B981]" />}
                {activeModal === 'schedule' && <Calendar className="w-4 h-4 text-[#6D5CE7]" />}
                {activeModal === 'login' && <UserRound className="w-4 h-4 text-[#10B981]" />}
                {activeModal === 'recordings' && <Film className="w-4 h-4 text-[#6D5CE7]" />}
                <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  {activeModal === 'new' && tr(lang, 'Mulai Rapat Baru', 'Start New Meeting')}
                  {activeModal === 'join' && tr(lang, 'Gabung ke Rapat', 'Join a Meeting')}
                  {activeModal === 'schedule' && tr(lang, 'Jadwalkan Rapat', 'Schedule Meeting')}
                  {activeModal === 'login' &&
                    (user
                      ? tr(lang, 'Akun Google Saya', 'My Google Account')
                      : tr(lang, 'Login Akun / Mode Tamu', 'Account Login / Guest Mode'))}
                  {activeModal === 'recordings' &&
                    `${tr(lang, 'Hasil Rekaman & Unduh', 'Recordings & Downloads')} (${recordings.length})`}
                </h2>
              </div>
              <button
                type="button"
                onClick={closeModal}
                aria-label={tr(lang, 'Tutup jendela', 'Close dialog')}
                className="w-8 h-8 rounded-lg hover:bg-slate-100 dark:hover:bg-zinc-800 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 flex items-center justify-center transition-colors cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Modal Body */}
            <div className="p-5 space-y-4">
              {activeModal === 'new' && (
                <form onSubmit={handleSubmitNew} className="space-y-4">
                  {renderCameraPreview()}

                  <label className="block space-y-1">
                    <span className="text-xs font-medium text-slate-700 dark:text-zinc-300">
                      {tr(lang, 'Nama Tampilan', 'Display Name')} <span className="text-red-500">*</span>
                    </span>
                    <input
                      ref={newNameInputRef}
                      type="text"
                      value={name}
                      onChange={(e) => {
                        setNewNameError(null);
                        onNameChange(e.target.value);
                      }}
                      placeholder={tr(lang, 'Masukkan nama Anda', 'Enter your name')}
                      maxLength={40}
                      required
                      className={`w-full h-10 px-3.5 rounded-lg bg-slate-50 dark:bg-zinc-950 border text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-zinc-500 focus:outline-none focus:bg-white dark:focus:bg-zinc-900 ${
                        newNameError
                          ? 'border-red-500 focus:border-red-500'
                          : 'border-slate-200 dark:border-zinc-700 focus:border-[#EA580C]'
                      }`}
                    />
                    {newNameError && (
                      <p className="text-[11px] text-red-600 dark:text-red-400 pt-0.5">{newNameError}</p>
                    )}
                  </label>

                  <div className="space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-medium text-slate-700 dark:text-zinc-300">
                        {tr(lang, 'Kode / Nomor Ruangan', 'Room Code / Number')}
                      </span>
                      <span className="text-[11px] text-slate-500 dark:text-zinc-400">
                        {tr(lang, 'Angka otomatis', 'Auto-generated')}
                      </span>
                    </div>
                    {renderRoomPrefixInput(
                      newRoomSuffix,
                      (nextSuffix) => {
                        setNewRoomError(null);
                        setNewRoomSuffix(nextSuffix);
                      },
                      {
                        onRandom: () => {
                          setNewRoomError(null);
                          setNewRoomSuffix(generateRoomSuffix());
                        },
                        randomLabel: tr(lang, 'Acak', 'Shuffle'),
                        focusColorClass: 'focus-within:border-[#EA580C]',
                        required: true,
                      },
                    )}
                    {newRoomError && (
                      <p className="text-[11px] text-red-600 dark:text-red-400 pt-0.5">{newRoomError}</p>
                    )}
                  </div>

                  {user && (
                    <label className="block space-y-1">
                      <span className="text-xs font-medium text-slate-700 dark:text-zinc-300">
                        {tr(lang, 'Judul Rapat (opsional)', 'Meeting Title (optional)')}
                      </span>
                      <input
                        type="text"
                        value={meetingTitle}
                        onChange={(e) => onMeetingTitleChange(e.target.value)}
                        placeholder={tr(lang, 'Contoh: Diskusi Tim Mingguan', 'e.g., Weekly Team Sync')}
                        maxLength={80}
                        className="w-full h-10 px-3.5 rounded-lg bg-slate-50 dark:bg-zinc-950 border border-slate-200 dark:border-zinc-700 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-zinc-500 focus:outline-none focus:border-[#EA580C] focus:bg-white dark:focus:bg-zinc-900"
                      />
                    </label>
                  )}

                  <div className="space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-medium text-slate-700 dark:text-zinc-300 flex items-center gap-1">
                        <Lock className="w-3 h-3 text-slate-400" />
                        <span>{tr(lang, 'Password Ruangan', 'Room Password')}</span>
                      </span>
                      <span className="text-[11px] text-slate-500 dark:text-zinc-400">
                        {tr(lang, 'Anti-tabrakan (opsional)', 'Optional')}
                      </span>
                    </div>
                    <div className="relative">
                      <input
                        type={showPassword ? 'text' : 'password'}
                        value={roomPassword}
                        onChange={(e) => onRoomPasswordChange(e.target.value)}
                        placeholder={tr(lang, 'Kosongkan jika tanpa password', 'Leave blank for no password')}
                        maxLength={64}
                        autoComplete="off"
                        className="w-full h-10 pl-3.5 pr-10 rounded-lg bg-slate-50 dark:bg-zinc-950 border border-slate-200 dark:border-zinc-700 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-zinc-500 focus:outline-none focus:border-[#EA580C] focus:bg-white dark:focus:bg-zinc-900"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword((v) => !v)}
                        aria-label={showPassword ? tr(lang, 'Sembunyikan password', 'Hide password') : tr(lang, 'Tampilkan password', 'Show password')}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 dark:hover:text-zinc-200 cursor-pointer"
                      >
                        {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                      </button>
                    </div>
                  </div>

                  <button
                    type="submit"
                    className="w-full h-10 rounded-lg bg-gradient-to-r from-[#DE4F0B] to-[#C2410C] hover:from-[#C84308] hover:to-[#9A3412] text-white text-sm font-semibold inline-flex items-center justify-center gap-2 shadow-[0_6px_18px_rgba(194,65,12,0.28)] transition-all cursor-pointer"
                  >
                    <Video className="w-4 h-4" />
                    <span>{tr(lang, 'Mulai Rapat Baru', 'Start New Meeting')}</span>
                  </button>
                </form>
              )}

              {activeModal === 'join' && (
                <form onSubmit={handleSubmitJoin} className="space-y-4">
                  {renderCameraPreview()}

                  {incomingInvite && (
                    <div className="p-3 rounded-lg bg-violet-50 dark:bg-violet-950/50 border border-violet-200 dark:border-violet-800/60 space-y-1">
                      <div className="flex items-center gap-1.5 text-xs font-semibold text-[#6D5CE7] dark:text-[#A78BFA]">
                        <Calendar className="w-3.5 h-3.5 shrink-0" />
                        <span>
                          {incomingInvite.scheduledAt
                            ? tr(lang, 'Undangan Rapat Terjadwal', 'Scheduled Meeting Invite')
                            : tr(lang, 'Undangan Rapat', 'Meeting Invitation')}
                        </span>
                      </div>
                      {incomingInvite.title && (
                        <p className="text-xs font-medium text-slate-900 dark:text-slate-100">{incomingInvite.title}</p>
                      )}
                      {incomingInvite.scheduledAt && (
                        <p className="text-[11px] text-slate-600 dark:text-zinc-300">
                          {formatScheduleRange(incomingInvite.scheduledAt, incomingInvite.scheduledEndAt, lang)}
                        </p>
                      )}
                    </div>
                  )}

                  {(authError || roomError || joinFieldError || joinNameError) && (
                    <div className="p-2.5 rounded-lg bg-red-50 dark:bg-red-950/50 border border-red-200 dark:border-red-800/70 text-xs text-red-700 dark:text-red-300 flex items-start gap-2">
                      <AlertCircle className="w-4 h-4 text-red-500 shrink-0 mt-0.5" />
                      <span>{joinNameError || joinFieldError || roomError || authError}</span>
                    </div>
                  )}

                  <label className="block space-y-1">
                    <span className="text-xs font-medium text-slate-700 dark:text-zinc-300">
                      {user ? tr(lang, 'Nama Tampilan', 'Display Name') : tr(lang, 'Nama Anda', 'Your Name')} <span className="text-red-500">*</span>
                    </span>
                    <input
                      ref={joinNameInputRef}
                      type="text"
                      value={name}
                      onChange={(e) => {
                        setJoinNameError(null);
                        onClearRoomError();
                        onNameChange(e.target.value);
                      }}
                      placeholder={tr(lang, 'Masukkan nama Anda', 'Enter your name')}
                      maxLength={40}
                      required
                      className={`w-full h-10 px-3.5 rounded-lg bg-slate-50 dark:bg-zinc-950 border text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-zinc-500 focus:outline-none focus:bg-white dark:focus:bg-zinc-900 ${
                        joinNameError
                          ? 'border-red-500 focus:border-red-500'
                          : 'border-slate-200 dark:border-zinc-700 focus:border-[#10B981]'
                      }`}
                    />
                  </label>

                  <div className="space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-medium text-slate-700 dark:text-zinc-300">
                        {tr(lang, 'Kode / Nomor Ruangan', 'Room Code / Number')}
                      </span>
                      <span className="text-[11px] text-slate-500 dark:text-zinc-400">
                        {tr(lang, 'Isi bagian belakangnya saja', 'Enter suffix only')}
                      </span>
                    </div>
                    {renderRoomPrefixInput(
                      joinSuffix,
                      (nextSuffix) => {
                        onClearRoomError();
                        setJoinFieldError(null);
                        setJoinSuffix(nextSuffix);
                        if (nextSuffix) {
                          onRoomCodeChange(combineRoomWithPrefix(nextSuffix));
                        }
                      },
                      {
                        onRandom: () => {
                          onClearRoomError();
                          setJoinFieldError(null);
                          const suffix = generateRoomSuffix();
                          setJoinSuffix(suffix);
                          onRoomCodeChange(combineRoomWithPrefix(suffix));
                          onGenerateRoomCode();
                        },
                        focusColorClass: 'focus-within:border-[#10B981]',
                        required: true,
                      },
                    )}
                  </div>

                  <div className="space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-medium text-slate-700 dark:text-zinc-300 flex items-center gap-1">
                        <Lock className="w-3 h-3 text-slate-400" />
                        <span>{tr(lang, 'Password Ruangan', 'Room Password')}</span>
                      </span>
                      <span className="text-[11px] text-slate-500 dark:text-zinc-400">
                        {tr(lang, 'Anti-tabrakan (opsional)', 'Optional')}
                      </span>
                    </div>
                    <div className="relative">
                      <input
                        type={showPassword ? 'text' : 'password'}
                        value={roomPassword}
                        onChange={(e) => {
                          onClearRoomError();
                          onRoomPasswordChange(e.target.value);
                        }}
                        placeholder={tr(lang, 'Masukkan password ruang jika ada', 'Enter room password if required')}
                        maxLength={64}
                        autoComplete="off"
                        className="w-full h-10 pl-3.5 pr-10 rounded-lg bg-slate-50 dark:bg-zinc-950 border border-slate-200 dark:border-zinc-700 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-zinc-500 focus:outline-none focus:border-[#10B981] focus:bg-white dark:focus:bg-zinc-900"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword((v) => !v)}
                        aria-label={showPassword ? tr(lang, 'Sembunyikan password', 'Hide password') : tr(lang, 'Tampilkan password', 'Show password')}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 dark:hover:text-zinc-200 cursor-pointer"
                      >
                        {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                      </button>
                    </div>
                  </div>

                  <button
                    type="submit"
                    className="w-full h-10 rounded-lg bg-[#10B981] hover:bg-[#059669] text-white text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer"
                  >
                    <LogIn className="w-4 h-4" />
                    <span>{tr(lang, 'Gabung Rapat', 'Join Meeting')}</span>
                  </button>

                  <p className="text-center text-[11px] text-slate-500 dark:text-zinc-400">
                    {tr(
                      lang,
                      'Kapasitas hingga 100 peserta per ruangan · Paginasi otomatis & hemat bandwidth',
                      'Up to 100 participants per room · Auto-pagination & bandwidth saver',
                    )}
                  </p>
                </form>
              )}

              {activeModal === 'schedule' && (
                <form onSubmit={handleSubmitSchedule} className="space-y-3.5">
                  <label className="block space-y-1">
                    <span className="text-xs font-medium text-slate-700 dark:text-zinc-300">
                      {tr(lang, 'Judul Rapat', 'Meeting Title')}
                    </span>
                    <input
                      type="text"
                      value={schedTitle}
                      onChange={(e) => setSchedTitle(e.target.value)}
                      placeholder={tr(lang, 'Contoh: Rapat Koordinasi Tim', 'e.g., Team Coordination Meeting')}
                      maxLength={80}
                      required
                      className="w-full h-10 px-3.5 rounded-lg bg-slate-50 dark:bg-zinc-950 border border-slate-200 dark:border-zinc-700 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-zinc-500 focus:outline-none focus:border-[#6D5CE7] focus:bg-white dark:focus:bg-zinc-900"
                    />
                  </label>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <label className="block space-y-1">
                      <span className="text-xs font-medium text-slate-700 dark:text-zinc-300">
                        {tr(lang, 'Tanggal & Jam Mulai', 'Start Date & Time')}
                      </span>
                      <input
                        type="datetime-local"
                        value={schedDateTime}
                        onChange={(e) => {
                          const nextVal = e.target.value;
                          setSchedDateTime(nextVal);
                          const startMs = new Date(nextVal).getTime();
                          const endMs = new Date(schedEndDateTime).getTime();
                          if (Number.isFinite(startMs) && (!Number.isFinite(endMs) || endMs <= startMs)) {
                            setSchedEndDateTime(toDateTimeLocalValue(startMs + 60 * 60 * 1000));
                          }
                        }}
                        required
                        className="w-full h-10 px-3 rounded-lg bg-slate-50 dark:bg-zinc-950 border border-slate-200 dark:border-zinc-700 text-xs sm:text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:border-[#6D5CE7] focus:bg-white dark:focus:bg-zinc-900"
                      />
                    </label>

                    <label className="block space-y-1">
                      <span className="text-xs font-medium text-slate-700 dark:text-zinc-300">
                        {tr(lang, 'Perkiraan Jam Selesai', 'Estimated End Time')}
                      </span>
                      <input
                        type="datetime-local"
                        value={schedEndDateTime}
                        onChange={(e) => setSchedEndDateTime(e.target.value)}
                        className="w-full h-10 px-3 rounded-lg bg-slate-50 dark:bg-zinc-950 border border-slate-200 dark:border-zinc-700 text-xs sm:text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:border-[#6D5CE7] focus:bg-white dark:focus:bg-zinc-900"
                      />
                    </label>
                  </div>
                  <p className="text-[11px] text-slate-500 dark:text-zinc-400 leading-relaxed -mt-1">
                    {tr(
                      lang,
                      'Jam selesai hanya estimasi jadwal (bukan batas langsung) — rapat baru otomatis dimatikan 60 menit setelah jam selesai jika lupa ditutup.',
                      'End time is a schedule estimate (not a hard cutoff) — the room stays open and only auto-closes 60 minutes past it if left open.',
                    )}
                  </p>

                  <div className="space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-medium text-slate-700 dark:text-zinc-300">
                        {tr(lang, 'Nomor / Kode Ruangan', 'Room Number / Code')}
                      </span>
                      <span className="text-[11px] text-slate-500 dark:text-zinc-400">
                        {tr(lang, 'Tanpa spasi', 'No spaces')}
                      </span>
                    </div>
                    {renderRoomPrefixInput(schedRoomSuffix, setSchedRoomSuffix, {
                      onRandom: () => setSchedRoomSuffix(generateRoomSuffix()),
                      randomLabel: tr(lang, 'Acak', 'Shuffle'),
                      focusColorClass: 'focus-within:border-[#6D5CE7]',
                      required: true,
                    })}
                  </div>

                  <label className="block space-y-1">
                    <span className="text-xs font-medium text-slate-700 dark:text-zinc-300">
                      {tr(lang, 'Password Ruangan (opsional, mencegah tabrakan)', 'Room Password (optional, prevents intrusion)')}
                    </span>
                    <input
                      type="text"
                      value={schedPassword}
                      onChange={(e) => setSchedPassword(e.target.value)}
                      placeholder={tr(lang, 'Contoh: team2026', 'e.g., team2026')}
                      maxLength={64}
                      autoComplete="off"
                      className="w-full h-10 px-3.5 rounded-lg bg-slate-50 dark:bg-zinc-950 border border-slate-200 dark:border-zinc-700 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-zinc-500 focus:outline-none focus:border-[#6D5CE7] focus:bg-white dark:focus:bg-zinc-900"
                    />
                  </label>

                  {schedNotice && (
                    <div className="p-3 rounded-lg bg-teal-50 dark:bg-teal-950/50 border border-teal-200 dark:border-teal-800/70 text-xs text-slate-800 dark:text-teal-200 space-y-2">
                      <p>{schedNotice}</p>
                      {lastCreatedSchedule && (
                        <button
                          type="button"
                          onClick={() => handleCopyMeetingShare(lastCreatedSchedule)}
                          className="h-8 px-3 rounded-md bg-[#10B981] hover:bg-[#059669] text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                        >
                          {copiedId === lastCreatedSchedule.id ? (
                            <Check className="w-3.5 h-3.5" />
                          ) : (
                            <Share2 className="w-3.5 h-3.5" />
                          )}
                          <span>
                            {copiedId === lastCreatedSchedule.id
                              ? tr(lang, 'Undangan Disalin!', 'Invite Copied!')
                              : tr(lang, 'Salin & Bagikan Undangan', 'Copy & Share Invite')}
                          </span>
                        </button>
                      )}
                    </div>
                  )}

                  <button
                    type="submit"
                    disabled={schedBusy}
                    className="w-full h-10 rounded-lg bg-[#6D5CE7] hover:bg-[#5B46E5] disabled:opacity-50 text-white text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer"
                  >
                    <Calendar className="w-4 h-4" />
                    <span>
                      {schedBusy
                        ? tr(lang, 'Menyimpan...', 'Saving...')
                        : tr(lang, 'Simpan Jadwal Rapat', 'Save Meeting Schedule')}
                    </span>
                  </button>
                </form>
              )}

              {activeModal === 'recordings' && (
                <div className="space-y-3.5">
                  <div className="rounded-xl bg-violet-50/90 dark:bg-violet-950/40 border border-violet-200 dark:border-violet-800/70 p-3.5 space-y-2">
                    <div className="flex items-start gap-2.5 text-xs text-slate-800 dark:text-zinc-200">
                      <Clock className="w-4 h-4 text-[#6D5CE7] dark:text-[#A78BFA] shrink-0 mt-0.5" />
                      <div className="space-y-1 leading-relaxed">
                        <p className="font-semibold text-slate-900 dark:text-slate-100">
                          {tr(
                            lang,
                            'Penyimpanan Sementara 24 Jam (Auto-Cut Maksimal 60 Menit)',
                            '24-Hour Temporary Storage (Auto-Cut at 60 Minutes)',
                          )}
                        </p>
                        <p className="text-[11px] text-slate-600 dark:text-zinc-300">
                          {user?.email
                            ? tr(
                                lang,
                                `Pemberitahuan dari ${getActiveBrandName()} untuk ${user.email}: rekaman rapat tetap disimpan selama 24 jam meski Anda langsung keluar rapat atau rekaman berhenti otomatis di menit ke-60. Mohon segera unduh atau simpan ke Google Drive sebelum kedaluwarsa.`,
                                `Notice from ${getActiveBrandName()} for ${user.email}: meeting recordings are kept for 24 hours even if you leave immediately or recording stops automatically at 60 minutes. Please download or save to Google Drive before expiry.`,
                              )
                            : tr(
                                lang,
                                'Rekaman disimpan di browser perangkat ini selama maksimal 24 jam (batas rekam otomatis 60 menit). Segera unduh file atau simpan ke Google Drive sebelum masa berlaku habis.',
                                'Recordings are saved in this browser for up to 24 hours (60-minute auto-cutoff). Download or save to Google Drive before it expires.',
                              )}
                        </p>
                      </div>
                    </div>
                    {user?.email && recordings.length > 0 && (
                      <div className="flex justify-end">
                        <a
                          href={`mailto:${encodeURIComponent(user.email)}?subject=${encodeURIComponent(
                            tr(
                              lang,
                              `Pengingat ${getActiveBrandName()}: Rekaman Rapat (${recordings.length} file) Berlaku 24 Jam`,
                              `${getActiveBrandName()} Reminder: Meeting Recordings (${recordings.length} files) Valid 24h`,
                            ),
                          )}&body=${encodeURIComponent(
                            lang === 'en'
                              ? `Hi ${user.displayName || user.email},\n\nYour meeting recordings on ${getActiveBrandName()} are saved for up to 24 hours:\n\n${recordings
                                  .map(
                                    (r) =>
                                      `- ${r.filename} (${formatDuration(r.durationSec)} · ${formatRemainingRetention(r.expiresAt, nowMs, lang)})`,
                                  )
                                  .join('\n')}\n\nPlease open ${window.location.origin} under Account -> Recordings & Downloads to save them before expiry.`
                              : `Halo ${user.displayName || user.email},\n\nRekaman rapat Anda di ${getActiveBrandName()} masih tersimpan selama maksimal 24 jam sejak selesai direkam:\n\n${recordings
                                  .map(
                                    (r) =>
                                      `- ${r.filename} (${formatDuration(r.durationSec)} · ${formatRemainingRetention(r.expiresAt, nowMs, lang)})`,
                                  )
                                  .join('\n')}\n\nMohon buka ${window.location.origin} pada menu Akun -> Hasil Rekaman dan segera unduh sebelum kedaluwarsa.`,
                          )}`}
                          className="h-7 px-2.5 rounded-md bg-white dark:bg-zinc-900 hover:bg-violet-100 dark:hover:bg-zinc-800 border border-violet-200 dark:border-violet-800 text-[11px] font-medium text-[#6D5CE7] dark:text-[#A78BFA] inline-flex items-center gap-1.5 transition-colors"
                        >
                          <Mail className="w-3.5 h-3.5" />
                          <span>{tr(lang, 'Buat Pengingat Email (Draft)', 'Create Email Reminder (Draft)')}</span>
                        </a>
                      </div>
                    )}
                  </div>

                  {recordings.length === 0 ? (
                    <div className="py-10 text-center space-y-1.5 rounded-xl bg-slate-50 dark:bg-zinc-950/60 border border-slate-200 dark:border-zinc-800">
                      <p className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                        {tr(lang, 'Belum ada hasil rekaman tersimpan', 'No saved recordings yet')}
                      </p>
                      <p className="text-[11px] text-slate-500 dark:text-zinc-400 max-w-xs mx-auto leading-relaxed">
                        {tr(
                          lang,
                          'Saat Anda menekan Record di dalam rapat, hasilnya otomatis tersimpan di sini selama 24 jam meski Anda keluar tanpa menekan Stop.',
                          'When you press Record in a meeting, recordings are saved here for 24 hours even if you leave without pressing Stop.',
                        )}
                      </p>
                    </div>
                  ) : (
                    <div className="space-y-3 max-h-[55dvh] overflow-y-auto pr-1">
                      {recordings.map((clip) => {
                        const isMp4 =
                          clip.mimeType.toLowerCase().includes('mp4') ||
                          clip.filename.toLowerCase().endsWith('.mp4');
                        const hasWatermarkedVariant = Boolean(clip.watermarkedUrl);
                        const includeLogo = hasWatermarkedVariant
                          ? (logoCheckedById[clip.id] ?? true)
                          : false;
                        const activeUrl =
                          includeLogo && clip.watermarkedUrl ? clip.watermarkedUrl : clip.url;
                        const activeSizeBytes =
                          includeLogo && clip.watermarkedSizeBytes
                            ? clip.watermarkedSizeBytes
                            : clip.sizeBytes;
                        const brandSlug = isZiiYouBrandActive() ? 'ziiyou' : 'rapatonline';
                        const dlKey = `${clip.id}:${includeLogo ? 'wm' : 'clean'}`;
                        const baseDownloadFilename = buildWatermarkedBaseFilename(
                          clip.filename,
                          includeLogo,
                          brandSlug,
                        );
                        const priorCount =
                          downloadCountByKey[dlKey] ?? getRecordingDownloadCount(dlKey);
                        const downloadFilename = formatIndexedDownloadFilename(
                          baseDownloadFilename,
                          priorCount,
                        );

                        return (
                          <div
                            key={clip.id}
                            className="rounded-xl bg-slate-50 dark:bg-zinc-950 border border-slate-200 dark:border-zinc-800 overflow-hidden"
                          >
                            <video
                              key={`${clip.id}-${includeLogo ? 'logo' : 'clean'}`}
                              src={activeUrl}
                              controls
                              playsInline
                              preload="metadata"
                              className="w-full aspect-video bg-slate-900"
                            />
                            <div className="p-3 space-y-2">
                              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-zinc-400">
                                <div className="flex items-center gap-2">
                                  {clip.roomCode && (
                                    <span className="font-mono font-semibold text-slate-700 dark:text-zinc-200">
                                      {clip.roomCode}
                                    </span>
                                  )}
                                  <span className="font-mono tabular-nums">{formatDuration(clip.durationSec)}</span>
                                  <span aria-hidden="true">·</span>
                                  <span className="tabular-nums">{formatBytes(activeSizeBytes)}</span>
                                </div>
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-100 dark:bg-amber-950/70 text-amber-800 dark:text-amber-300 text-[10px] font-semibold tabular-nums">
                                  <Clock className="w-3 h-3" />
                                  <span>{formatRemainingRetention(clip.expiresAt, nowMs, lang)}</span>
                                </span>
                              </div>

                              {clip.autoStopped && (
                                <p className="text-[11px] text-amber-700 dark:text-amber-300">
                                  {tr(
                                    lang,
                                    'Dihentikan otomatis karena mencapai batas maksimal rekam 60 menit.',
                                    'Automatically stopped after reaching the 60-minute recording limit.',
                                  )}
                                </p>
                              )}

                              {hasWatermarkedVariant && (
                                <label className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-700 hover:border-violet-300 text-[11px] text-slate-700 dark:text-zinc-200 cursor-pointer select-none transition-colors">
                                  <span className="flex items-center gap-2 min-w-0">
                                    <input
                                      type="checkbox"
                                      checked={includeLogo}
                                      onChange={(e) =>
                                        setLogoCheckedById((prev) => ({
                                          ...prev,
                                          [clip.id]: e.target.checked,
                                        }))
                                      }
                                      className="w-3.5 h-3.5 rounded accent-[#6D5CE7] cursor-pointer shrink-0"
                                    />
                                    <span className="truncate font-medium">
                                      {tr(lang, 'Sertakan watermark', 'Include watermark')} {getActiveBrandName()}
                                    </span>
                                  </span>
                                  <span className="text-[10px] text-slate-400 shrink-0">
                                    {tr(lang, 'Pojok kanan atas', 'Top-right corner')}
                                  </span>
                                </label>
                              )}

                              {(() => {
                                const isDownloaded = Boolean(downloadedByKey[dlKey]);
                                const triggerDownload = () => {
                                  const nextCount = incrementRecordingDownloadCount(dlKey);
                                  setDownloadCountByKey((prev) => ({ ...prev, [dlKey]: nextCount }));
                                  setDownloadedByKey((prev) => ({ ...prev, [dlKey]: true }));
                                };
                                return (
                                  <div className="flex items-center gap-2">
                                    {isDownloaded ? (
                                      <>
                                        <div className="flex-1 h-8 px-2.5 rounded-lg bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-800/70 text-emerald-700 dark:text-emerald-300 text-[11px] font-semibold inline-flex items-center justify-center gap-1.5 min-w-0">
                                          <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                                          <span className="truncate">{tr(lang, 'Download sudah berhasil', 'Download succeeded')}</span>
                                        </div>
                                        <a
                                          href={activeUrl}
                                          download={downloadFilename}
                                          onClick={triggerDownload}
                                          title={tr(lang, 'Ulangi download', 'Download again')}
                                          aria-label={tr(lang, 'Ulangi download', 'Download again')}
                                          className="h-8 px-2.5 rounded-lg bg-[#10B981] hover:bg-[#059669] text-white text-xs font-medium inline-flex items-center justify-center gap-1 transition-colors shrink-0"
                                        >
                                          <RefreshCw className="w-3.5 h-3.5" />
                                          <Download className="w-3 h-3" />
                                        </a>
                                      </>
                                    ) : (
                                      <a
                                        href={activeUrl}
                                        download={downloadFilename}
                                        onClick={triggerDownload}
                                        className="flex-1 h-8 px-3 rounded-lg bg-[#10B981] hover:bg-[#059669] text-white text-xs font-medium inline-flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap"
                                      >
                                        <Download className="w-3.5 h-3.5" />
                                        <span>{isMp4 ? tr(lang, 'Unduh MP4', 'Download MP4') : tr(lang, 'Unduh WebM', 'Download WebM')}</span>
                                      </a>
                                    )}
                                    <button
                                      type="button"
                                      onClick={() => onDeleteRecording(clip.id)}
                                      aria-label={tr(lang, 'Hapus rekaman', 'Delete recording')}
                                      className="h-8 w-8 rounded-lg bg-white dark:bg-zinc-900 hover:bg-red-50 dark:hover:bg-red-950/60 border border-slate-200 dark:border-zinc-700 text-slate-500 hover:text-red-600 flex items-center justify-center transition-colors cursor-pointer shrink-0"
                                    >
                                      <Trash2 className="w-3.5 h-3.5" />
                                    </button>
                                  </div>
                                );
                              })()}

                              {(() => {
                                const upState = driveUploadByKey[dlKey];
                                const handleUploadToDrive = async () => {
                                  setDriveUploadByKey((prev) => ({
                                    ...prev,
                                    [dlKey]: { progress: 0, uploading: true },
                                  }));
                                  try {
                                    if (!hasValidDriveToken()) {
                                      await connectGoogleDrive(TARGET_DRIVE_EMAIL);
                                    }
                                    const blobResp = await fetch(activeUrl);
                                    if (!blobResp.ok) {
                                      throw new Error(tr(lang, 'Gagal membaca file rekaman lokal.', 'Failed to read local recording file.'));
                                    }
                                    const blob = await blobResp.blob();
                                    if (!blob || blob.size === 0) {
                                      throw new Error(tr(lang, 'File rekaman kosong atau sudah kedaluwarsa.', 'Recording file is empty or expired.'));
                                    }
                                    const uploaded = await uploadRecordingToDrive({
                                      blob,
                                      filename: baseDownloadFilename,
                                      mimeType: clip.mimeType || blob.type,
                                      createdAt: clip.createdAt,
                                      roomCode: clip.roomCode,
                                      durationSec: clip.durationSec,
                                      onProgress: (pct) => {
                                        setDriveUploadByKey((prev) => ({
                                          ...prev,
                                          [dlKey]: {
                                            progress: pct,
                                            uploading: true,
                                          },
                                        }));
                                      },
                                    });
                                    setDriveUploadByKey((prev) => ({
                                      ...prev,
                                      [dlKey]: {
                                        progress: 100,
                                        uploading: false,
                                        url: uploaded.webViewLink,
                                      },
                                    }));
                                  } catch (err) {
                                    setDriveUploadByKey((prev) => ({
                                      ...prev,
                                      [dlKey]: {
                                        progress: 0,
                                        uploading: false,
                                        error:
                                          err instanceof Error
                                            ? err.message
                                            : tr(lang, 'Gagal mengunggah ke Google Drive.', 'Failed to upload to Google Drive.'),
                                      },
                                    }));
                                  }
                                };

                                if (upState?.url) {
                                  return (
                                    <a
                                      href={upState.url}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      className="w-full h-8 px-3 rounded-lg bg-sky-50 dark:bg-sky-950/50 border border-sky-200 dark:border-sky-800 text-sky-700 dark:text-sky-300 text-[11px] font-semibold inline-flex items-center justify-center gap-1.5 hover:bg-sky-100 dark:hover:bg-sky-950/80 transition-colors"
                                    >
                                      <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                                      <span>{tr(lang, 'Tersimpan di Google Drive (24 jam)', 'Saved to Google Drive (24h)')}</span>
                                      <ExternalLink className="w-3 h-3 shrink-0" />
                                    </a>
                                  );
                                }

                                return (
                                  <div className="space-y-1">
                                    <button
                                      type="button"
                                      onClick={() => void handleUploadToDrive()}
                                      disabled={Boolean(upState?.uploading)}
                                      className="w-full h-8 px-3 rounded-lg bg-white dark:bg-zinc-900 hover:bg-sky-50 dark:hover:bg-sky-950/40 border border-sky-200 dark:border-sky-800/70 text-sky-700 dark:text-sky-300 text-[11px] font-semibold inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer disabled:opacity-70"
                                    >
                                      {upState?.uploading ? (
                                        <>
                                          <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                                          <span className="tabular-nums">
                                            {tr(
                                              lang,
                                              `Mengunggah ke Google Drive... ${upState.progress}%`,
                                              `Uploading to Google Drive... ${upState.progress}%`,
                                            )}
                                          </span>
                                        </>
                                      ) : (
                                        <>
                                          <CloudUpload className="w-3.5 h-3.5 shrink-0" />
                                          <span>
                                            {tr(
                                              lang,
                                              'Simpan ke Google Drive (24 Jam)',
                                              'Save to Google Drive (24h)',
                                            )}
                                          </span>
                                        </>
                                      )}
                                    </button>
                                    {upState?.uploading && (
                                      <div className="h-1 w-full rounded-full bg-sky-100 dark:bg-sky-950 overflow-hidden">
                                        <div
                                          className="h-full bg-sky-500 transition-all duration-150"
                                          style={{ width: `${upState.progress}%` }}
                                        />
                                      </div>
                                    )}
                                    {upState?.error && (
                                      <p className="text-[10px] text-red-600 dark:text-red-400 break-words">
                                        {upState.error}
                                      </p>
                                    )}
                                  </div>
                                );
                              })()}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {activeModal === 'login' && (
                <div className="space-y-4">
                  {authError && (
                    <div className="p-2.5 rounded-lg bg-red-50 dark:bg-red-950/50 border border-red-200 dark:border-red-800/70 text-xs text-red-700 dark:text-red-300 flex items-start gap-2">
                      <AlertCircle className="w-4 h-4 text-red-500 shrink-0 mt-0.5" />
                      <span>{authError}</span>
                    </div>
                  )}

                  {user ? (
                    <div className="rounded-xl bg-slate-50 dark:bg-zinc-950 border border-slate-200 dark:border-zinc-800 p-4 space-y-4">
                      <div className="flex items-center gap-3">
                        {user.photoURL && !avatarFailed ? (
                          <img
                            src={user.photoURL}
                            alt={user.displayName || tr(lang, 'Foto profil', 'Profile photo')}
                            referrerPolicy="no-referrer"
                            onError={() => setAvatarFailed(true)}
                            className="w-11 h-11 rounded-full object-cover border border-slate-200 dark:border-zinc-700 shrink-0"
                          />
                        ) : (
                          <div className="w-11 h-11 rounded-full bg-gradient-to-br from-[#6D5CE7]/15 to-[#2BB8B3]/20 border border-[#6D5CE7]/30 flex items-center justify-center text-sm font-bold text-[#5B46E5] dark:text-[#A78BFA] shrink-0">
                            {getInitials(user.displayName || user.email || 'G')}
                          </div>
                        )}
                        <div className="min-w-0">
                          <p className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                            {user.displayName || tr(lang, 'Pengguna Google', 'Google User')}
                          </p>
                          <p className="text-xs text-slate-500 dark:text-zinc-400 truncate">{user.email}</p>
                        </div>
                      </div>

                      <p className="text-xs text-slate-600 dark:text-zinc-300 leading-relaxed">
                        {tr(
                          lang,
                          'Jadwal dan catatan rapat Anda tersimpan otomatis ke akun Google ini.',
                          'Your meeting schedules and notes are automatically saved to this Google account.',
                        )}
                      </p>

                      <button
                        type="button"
                        onClick={onSignOut}
                        disabled={authBusy}
                        className="w-full h-10 rounded-lg bg-white dark:bg-zinc-900 hover:bg-slate-100 dark:hover:bg-zinc-800 border border-slate-200 dark:border-zinc-700 text-xs font-semibold text-slate-700 dark:text-zinc-200 inline-flex items-center justify-center gap-2 transition-colors cursor-pointer"
                      >
                        <LogOut className="w-4 h-4 text-slate-500 dark:text-zinc-400" />
                        <span>{authBusy ? tr(lang, 'Memproses...', 'Processing...') : tr(lang, 'Keluar Akun', 'Sign Out')}</span>
                      </button>
                    </div>
                  ) : (
                    <div className="space-y-4">
                      <div className="rounded-xl bg-slate-50 dark:bg-zinc-950 border border-slate-200 dark:border-zinc-800 p-4 space-y-3">
                        <div>
                          <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                            {tr(lang, 'Login dengan Google', 'Sign in with Google')}
                          </h3>
                          <p className="text-[11px] text-slate-600 dark:text-zinc-400 mt-0.5">
                            {tr(
                              lang,
                              'Simpan jadwal rapat, catatan rapat, dan sinkronisasi antar perangkat.',
                              'Save meeting schedules, notes, and sync across devices.',
                            )}
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={onSignIn}
                          disabled={authBusy}
                          className="w-full h-10 rounded-lg bg-[#6D5CE7] hover:bg-[#5B46E5] disabled:opacity-50 text-white text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer"
                        >
                          <LogIn className="w-4 h-4" />
                          <span>
                            {authBusy
                              ? tr(lang, 'Menghubungkan...', 'Connecting...')
                              : tr(lang, 'Login dengan Google', 'Sign in with Google')}
                          </span>
                        </button>
                      </div>

                      <div className="rounded-xl bg-slate-50 dark:bg-zinc-950 border border-slate-200 dark:border-zinc-800 p-4 space-y-3">
                        <div>
                          <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                            {tr(lang, 'Atur Nama Tampilan', 'Set Display Name')}
                          </h3>
                          <p className="text-[11px] text-slate-600 dark:text-zinc-400 mt-0.5">
                            {tr(
                              lang,
                              'Langsung ikut atau buat rapat tanpa login akun.',
                              'Join or create meetings right away without signing in.',
                            )}
                          </p>
                        </div>
                        <input
                          type="text"
                          value={name}
                          onChange={(e) => onNameChange(e.target.value)}
                          placeholder={tr(lang, 'Nama Anda', 'Your Name')}
                          maxLength={40}
                          className="w-full h-10 px-3.5 rounded-lg bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-700 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-zinc-500 focus:outline-none focus:border-[#10B981]"
                        />
                        <button
                          type="button"
                          onClick={() => setActiveModal('none')}
                          className="w-full h-10 rounded-lg bg-[#10B981] hover:bg-[#059669] text-white text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer"
                        >
                          <UserRound className="w-4 h-4" />
                          <span>{tr(lang, 'Simpan Nama & Lanjut', 'Save Name & Continue')}</span>
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Download & Hasil Rekaman inside Account modal (Mobile & PC) */}
                  <div className="rounded-xl bg-violet-50/70 dark:bg-violet-950/30 border border-violet-200 dark:border-violet-800/60 p-4 space-y-3">
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex items-start gap-2.5 min-w-0">
                        <div className="w-9 h-9 rounded-lg bg-white dark:bg-zinc-900 border border-violet-200 dark:border-violet-800 flex items-center justify-center text-[#6D5CE7] dark:text-[#A78BFA] shrink-0">
                          <Film className="w-4 h-4" />
                        </div>
                        <div className="min-w-0">
                          <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                            {tr(lang, 'Hasil Rekaman & Unduh', 'Recordings & Downloads')}
                          </h3>
                          <p className="text-[11px] text-slate-600 dark:text-zinc-300 mt-0.5 leading-relaxed">
                            {tr(
                              lang,
                              'Rekaman rapat tersimpan sementara selama 24 jam agar dapat diputar & diunduh kapan saja.',
                              'Meeting recordings are temporarily stored for 24 hours to play & download anytime.',
                            )}
                          </p>
                        </div>
                      </div>
                      <span className="px-2 py-0.5 rounded-full bg-[#6D5CE7]/15 text-[#6D5CE7] dark:text-[#A78BFA] text-[11px] font-bold tabular-nums shrink-0">
                        {recordings.length} {tr(lang, 'file', recordings.length === 1 ? 'file' : 'files')}
                      </span>
                    </div>

                    <button
                      type="button"
                      onClick={() => openModal('recordings')}
                      className="w-full h-10 rounded-lg bg-[#6D5CE7] hover:bg-[#5B46E5] text-white text-xs sm:text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer"
                    >
                      <Download className="w-4 h-4" />
                      <span>
                        {recordings.length > 0
                          ? tr(
                              lang,
                              `Buka & Unduh Rekaman (${recordings.length})`,
                              `Open & Download Recordings (${recordings.length})`,
                            )
                          : tr(lang, 'Lihat Daftar Rekaman', 'View Recordings List')}
                      </span>
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      <AdminModal
        open={adminModalOpen}
        onClose={() => setAdminModalOpen(false)}
        lang={lang}
        onSpectateRoom={(code, passcode) => {
          setAdminModalOpen(false);
          onSpectateRoom(code, passcode);
        }}
        onTransitionSaved={onTransitionSaved}
        onPreviewTransition={(mode, draftConfig) => {
          setAdminModalOpen(false);
          onPreviewTransition?.(mode, draftConfig);
        }}
        onAnnouncementSaved={onAnnouncementSaved}
        onPreviewAnnouncement={(draftConfig) => {
          setAdminModalOpen(false);
          onPreviewAnnouncement?.(draftConfig);
        }}
        onDownloadsSaved={onDownloadsSaved}
        onMediaHealthChange={setMediaHealthIssue}
      />

      <BackgroundModal
        open={bgModalOpen}
        onClose={() => setBgModalOpen(false)}
        lang={lang}
        bgMode={bgMode}
        blurAmount={blurAmount}
        bgImageUrl={bgImageUrl}
        customBgImages={customBgImages}
        bgMirror={bgMirror}
        mirrorSelfView={mirrorSelfView}
        bgLoading={bgLoading}
        bgError={bgError}
        onSelectNone={onSelectBgNone}
        onSelectBlur={onSelectBgBlur}
        onBlurAmountChange={onBlurAmountChange}
        onSelectImage={onSelectBgImage}
        onUploadBgFile={onUploadBgFile}
        onToggleBgMirror={onToggleBgMirror}
        onToggleMirrorSelfView={onToggleMirrorSelfView}
        isPcDevice={isPcDevice}
        cameraAspect={cameraAspect}
        onChangeCameraAspect={onChangeCameraAspect}
      />
    </div>
  );
};
