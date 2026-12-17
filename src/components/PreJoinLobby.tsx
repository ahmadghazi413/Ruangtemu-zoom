import React, { useEffect, useRef, useState } from 'react';
import {
  Video,
  VideoOff,
  Mic,
  MicOff,
  Copy,
  Check,
  RefreshCw,
  Plus,
  LogIn,
  LogOut,
  Trash2,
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
} from 'lucide-react';
import type { User } from 'firebase/auth';
import { useAudioLevel } from '../hooks/useAudioLevel';
import type { CameraAspectRatio, DomainTransitionConfig, MeetingRecord, ScheduledInviteInfo, VirtualBgMode } from '../types';
import { BackgroundModal } from './BackgroundModal';
import { AdminModal } from './AdminModal';
import type { DomainTransitionPreviewMode } from './DomainTransitionOverlay';
import { ZiiYouLogo, getActiveBrandName } from './ZiiYouLogo';
import { PoweredByBadge } from './PoweredByBadge';
import { getInitials } from '../utils/audio';
import {
  buildInviteUrl,
  formatInviteMessage,
  formatScheduleDateTime,
  normalizeRoomInput,
  toDateTimeLocalValue,
} from '../utils/invite';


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
  onJoin: () => void;
  onNewMeeting: () => void;
  onScheduleMeeting: (params: {
    title: string;
    roomCode: string;
    password: string;
    scheduledAt: number;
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
  openAdminTrigger?: number;
}

type LobbyModal = 'none' | 'new' | 'join' | 'schedule' | 'login';

function defaultScheduleInput(): string {
  const d = new Date(Date.now() + 60 * 60 * 1000);
  d.setMinutes(0, 0, 0);
  return toDateTimeLocalValue(d.getTime());
}

function formatLiveClock(date: Date): string {
  return date.toLocaleTimeString('id-ID', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

function formatLiveDate(date: Date): string {
  return date.toLocaleDateString('id-ID', {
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
  openAdminTrigger = 0,
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [activeModal, setActiveModal] = useState<LobbyModal>(() =>
    incomingInvite || roomError ? 'join' : 'none',
  );
  const [bgModalOpen, setBgModalOpen] = useState(false);
  const [adminModalOpen, setAdminModalOpen] = useState(false);

  useEffect(() => {
    if (openAdminTrigger > 0) {
      setAdminModalOpen(true);
    }
  }, [openAdminTrigger]);
  const [now, setNow] = useState(() => new Date());
  const [copiedHeader, setCopiedHeader] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [showPassword, setShowPassword] = useState(false);

  // Schedule form state
  const [schedTitle, setSchedTitle] = useState('');
  const [schedDateTime, setSchedDateTime] = useState(defaultScheduleInput);
  const [schedRoom, setSchedRoom] = useState(() => roomCode);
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
      setActiveModal('join');
    }
  }, [roomError]);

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
      el.srcObject = localStream;
    } else {
      el.srcObject = null;
    }
  }, [activeModal, localStream, camOn, mediaRevision, isPcDevice, cameraAspect]);

  const openModal = (modal: LobbyModal) => {
    if (modal === 'schedule') {
      setSchedNotice(null);
      setSchedRoom((prev) => prev || roomCode);
    }
    if (modal !== 'join') {
      onClearRoomError();
    }
    setActiveModal(modal);
    if (modal === 'new' || modal === 'join') {
      void onEnsureMedia();
    }
  };

  const handleCopyInvite = async () => {
    const cleanRoom = normalizeRoomInput(roomCode) || 'ruang-utama';
    const url = buildInviteUrl({ roomCode: cleanRoom, title: meetingTitle, scheduledAt });
    const text = formatInviteMessage({
      title: meetingTitle,
      roomCode: cleanRoom,
      scheduledAt,
      password: roomPassword,
      url,
    });
    try {
      await navigator.clipboard.writeText(text);
      setCopiedHeader(true);
      setTimeout(() => setCopiedHeader(false), 2000);
    } catch {
      // ignore
    }
  };

  const handleCopyMeetingShare = async (m: MeetingRecord) => {
    const url = buildInviteUrl({
      roomCode: m.roomCode,
      title: m.title,
      scheduledAt: m.scheduledAt,
    });
    const text = formatInviteMessage({
      title: m.title,
      roomCode: m.roomCode,
      scheduledAt: m.scheduledAt,
      password: m.passcode,
      url,
    });
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(m.id);
      setTimeout(() => setCopiedId((prev) => (prev === m.id ? null : prev)), 2000);
    } catch {
      // ignore
    }
  };

  const handleSubmitNew = (e: React.FormEvent) => {
    e.preventDefault();
    onClearRoomError();
    onNewMeeting();
  };

  const handleSubmitJoin = (e: React.FormEvent) => {
    e.preventDefault();
    onClearRoomError();
    onJoin();
  };

  const handleSubmitSchedule = async (e: React.FormEvent) => {
    e.preventDefault();
    setSchedNotice(null);
    const parsedTime = new Date(schedDateTime).getTime();
    if (!Number.isFinite(parsedTime) || parsedTime <= 0) {
      setSchedNotice('Pilih tanggal dan jam rapat yang valid.');
      return;
    }
    const cleanRoom = normalizeRoomInput(schedRoom);
    if (cleanRoom.length < 3) {
      setSchedNotice('Nama ruangan minimal 3 karakter (tanpa spasi).');
      return;
    }

    setSchedBusy(true);
    try {
      const created = await onScheduleMeeting({
        title: schedTitle.trim() || `Rapat ${cleanRoom}`,
        roomCode: cleanRoom,
        password: schedPassword.trim(),
        scheduledAt: parsedTime,
      });
      setLastCreatedSchedule(created);
      onRoomCodeChange(created.roomCode);
      onMeetingTitleChange(created.title);
      if (created.passcode) {
        onRoomPasswordChange(created.passcode);
      }
      setSchedTitle('');
      setSchedPassword('');
      setSchedNotice('Jadwal rapat tersimpan. Bagikan link atau kode ruangan ke peserta.');
    } catch (err) {
      setSchedNotice(err instanceof Error ? err.message : 'Gagal menyimpan jadwal rapat.');
    } finally {
      setSchedBusy(false);
    }
  };

  const renderCameraPreview = () => (
    <div className="space-y-2.5">
      <div className="relative aspect-video short-landscape:max-h-[38dvh] w-full rounded-xl overflow-hidden bg-black border border-slate-200">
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
          <div className="w-full h-full flex flex-col items-center justify-center gap-2.5 p-4 text-center bg-gradient-to-br from-violet-50 via-white to-teal-50">
            <div className="w-14 h-14 sm:w-16 sm:h-16 rounded-2xl bg-gradient-to-br from-[#6D5CE7]/15 to-[#2BB8B3]/20 border border-[#6D5CE7]/30 flex items-center justify-center text-xl font-bold text-[#5B46E5]">
              {getInitials(name || 'Anda')}
            </div>
            <p className="text-xs text-slate-600 max-w-xs">
              {mediaLoading
                ? 'Meminta izin kamera & mikrofon...'
                : mediaError || 'Kamera dimatikan. Anda dapat menyalakan kamera kapan saja.'}
            </p>
            {!mediaLoading && (mediaError || !localStream?.getTracks().some((t) => t.readyState === 'live')) && (
              <button
                type="button"
                onClick={onRetryMedia}
                className="px-3 py-1.5 rounded-lg bg-[#6D5CE7] hover:bg-[#5B46E5] text-xs font-medium text-white transition-colors cursor-pointer"
              >
                Aktifkan Kamera & Mikrofon
              </button>
            )}
          </div>
        )}

        <div className="absolute inset-x-0 bottom-0 p-2 sm:p-3 bg-gradient-to-t from-slate-900/80 via-slate-900/40 to-transparent flex flex-wrap items-center justify-between gap-1.5 sm:gap-2">
          <div className="flex items-center gap-1.5 sm:gap-2 min-w-0">
            <span className="px-2 py-0.5 rounded bg-slate-900/75 text-[11px] font-medium text-white truncate max-w-[110px] sm:max-w-[140px]">
              {name.trim() || 'Peserta'}
            </span>
            {micOn && (
              <div className="w-10 sm:w-12 h-1.5 rounded-full bg-white/25 overflow-hidden shrink-0" aria-label="Level mikrofon">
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
              title="Ubah latar belakang video"
              className={`h-7 sm:h-8 px-2 sm:px-2.5 rounded-lg inline-flex items-center gap-1 text-[11px] sm:text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                bgMode !== 'none'
                  ? 'bg-[#6D5CE7] hover:bg-[#5B46E5] text-white'
                  : 'bg-white/95 hover:bg-white text-slate-800 border border-slate-200 shadow-xs'
              }`}
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Efek Latar</span>
              <span className="sm:hidden">Latar</span>
            </button>
          </div>
        </div>
      </div>

      {(videoDevices.length > 0 || audioDevices.length > 0) && (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          <select
            aria-label="Pilih kamera"
            value={selectedCamId}
            onChange={(e) => onSelectCam(e.target.value)}
            className="h-9 px-2.5 rounded-lg bg-slate-50 border border-slate-200 text-xs text-slate-800 focus:outline-none focus:border-[#6D5CE7]"
          >
            {videoDevices.length === 0 && <option value="">Kamera default</option>}
            {videoDevices.map((d, i) => (
              <option key={d.deviceId || i} value={d.deviceId}>
                {d.label || `Kamera ${i + 1}`}
              </option>
            ))}
          </select>

          <select
            aria-label="Pilih mikrofon"
            value={selectedMicId}
            onChange={(e) => onSelectMic(e.target.value)}
            className="h-9 px-2.5 rounded-lg bg-slate-50 border border-slate-200 text-xs text-slate-800 focus:outline-none focus:border-[#6D5CE7]"
          >
            {audioDevices.length === 0 && <option value="">Mikrofon default</option>}
            {audioDevices.map((d, i) => (
              <option key={d.deviceId || i} value={d.deviceId}>
                {d.label || `Mikrofon ${i + 1}`}
              </option>
            ))}
          </select>
        </div>
      )}

      {isPcDevice && onChangeCameraAspect && (
        <div className="flex items-center justify-between gap-3 rounded-lg bg-slate-50 border border-slate-200 px-3 py-2">
          <div className="min-w-0">
            <p className="text-xs font-medium text-slate-800">Rasio Kamera (PC)</p>
            <p className="text-[11px] text-slate-500 truncate">
              Tampilan tetap 16:9; pilih 4:3 agar tidak tertarik
            </p>
          </div>
          <div className="inline-flex items-center rounded-md bg-white border border-slate-200 p-0.5 shrink-0">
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
                      : 'text-slate-600 hover:text-slate-900'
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

  return (
    <div className="min-h-dvh max-h-dvh h-dvh bg-[#F8FAFC] text-slate-900 flex flex-col overflow-hidden sm:overflow-y-auto">


      <header className="w-full border-b border-slate-200 bg-white shrink-0">
        <div className="max-w-[1060px] mx-auto px-3 sm:px-6 h-12 sm:h-14 short-landscape:h-10 flex items-center justify-between gap-2 sm:gap-3">
          <ZiiYouLogo
            className="w-6 h-6 sm:w-8 sm:h-8 short-landscape:w-6 short-landscape:h-6 shrink-0"
            showWordmark
            size="responsive"
          />

          <nav className="hidden md:flex items-center gap-5 text-xs font-medium text-slate-600">
            <button
              type="button"
              onClick={() => openModal('new')}
              className="hover:text-[#6D5CE7] transition-colors whitespace-nowrap cursor-pointer"
            >
              Rapat Baru
            </button>
            <button
              type="button"
              onClick={() => openModal('join')}
              className="hover:text-[#0D9488] transition-colors whitespace-nowrap cursor-pointer"
            >
              Gabung Ruang
            </button>
            <button
              type="button"
              onClick={() => openModal('schedule')}
              className="hover:text-[#6D5CE7] transition-colors whitespace-nowrap cursor-pointer"
            >
              Jadwalkan
            </button>
          </nav>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleCopyInvite}
              className="h-8 px-2.5 sm:px-3 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 text-xs font-medium text-slate-700 inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              {copiedHeader ? <Check className="w-3.5 h-3.5 text-[#10B981]" /> : <Copy className="w-3.5 h-3.5 text-slate-500" />}
              <span className="hidden sm:inline">{copiedHeader ? 'Undangan Disalin' : 'Salin Undangan'}</span>
            </button>

            {authReady && (
              <>
                {user?.email === 'ahmadghazi413@gmail.com' && (
                  <button
                    type="button"
                    onClick={() => setAdminModalOpen(true)}
                    title="Dashboard Admin & Spectator"
                    className="h-8 px-2.5 rounded-lg border border-[#6D5CE7]/30 bg-violet-50 hover:bg-violet-100 text-xs font-semibold text-[#6D5CE7] inline-flex items-center gap-1.5 transition-colors cursor-pointer"
                  >
                    <SlidersHorizontal className="w-3.5 h-3.5" />
                    <span className="hidden sm:inline">Admin</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => openModal('login')}
                  className="h-8 px-2.5 sm:px-3 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-medium text-slate-800 inline-flex items-center gap-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <span className="w-5 h-5 rounded-md bg-gradient-to-br from-[#6D5CE7]/15 to-[#2BB8B3]/20 text-[#5B46E5] text-[10px] font-bold flex items-center justify-center shrink-0">
                    {getInitials(user?.displayName || name || 'T')}
                  </span>
                  <span className="max-w-[100px] truncate">
                    {user ? user.displayName || 'Akun Google' : 'Tamu'}
                  </span>
                </button>
              </>
            )}
          </div>
        </div>
      </header>

      {/* Main Home Canvas: Compact 4-box action row on mobile / 2x2 grid on desktop + Clock & Schedule panel */}
      <main className="flex-1 flex flex-col justify-center px-3 sm:px-6 py-2 sm:py-6 short-landscape:py-1 min-h-0 overflow-y-auto sm:overflow-visible">
        <div className="w-full max-w-[980px] mx-auto grid grid-cols-1 landscape:grid-cols-12 lg:grid-cols-12 gap-3 sm:gap-6 lg:gap-10 items-center">
          {/* Left: 4-Box Grid (1 single compact row on mobile, 2x2 on desktop) */}
          <section
            aria-label="Menu utama rapat"
            className="landscape:col-span-5 lg:col-span-5 flex flex-col items-center justify-center"
          >
            <div className="grid grid-cols-4 gap-2 sm:gap-3 lg:grid-cols-2 lg:gap-x-8 lg:gap-y-7 short-landscape:gap-x-3 short-landscape:gap-y-1 w-full max-w-full sm:max-w-[360px] lg:max-w-[320px] mx-auto">
              {/* Box 1: New Meeting (High-Contrast Warm Orange Focal Anchor) */}
              <button
                type="button"
                onClick={() => openModal('new')}
                className="group flex flex-col items-center gap-1.5 sm:gap-2.5 short-landscape:gap-1 rounded-2xl focus:outline-none focus-visible:ring-2 focus-visible:ring-[#EA580C] focus-visible:ring-offset-2 cursor-pointer"
              >
                <div className="w-12 h-12 sm:w-16 sm:h-16 lg:w-full lg:aspect-square rounded-xl sm:rounded-2xl lg:rounded-[22px] short-landscape:rounded-xl bg-gradient-to-br from-[#FF7A2F] to-[#EA580C] group-hover:from-[#F96B1E] group-hover:to-[#DC4A09] group-active:scale-[0.97] ring-1.5 sm:ring-2 ring-[#FF7A2F]/30 ring-offset-1 sm:ring-offset-2 ring-offset-[#F8FAFC] shadow-sm lg:shadow-[0_12px_28px_rgba(234,88,12,0.34)] flex items-center justify-center transition-all duration-150">
                  <Video className="w-6 h-6 sm:w-8 sm:h-8 lg:w-11 lg:h-11 short-landscape:w-6 short-landscape:h-6 text-white fill-white/95" />
                </div>
                <span className="text-[11px] sm:text-xs lg:text-sm short-landscape:text-[11px] font-bold text-slate-900 group-hover:text-[#EA580C] whitespace-nowrap transition-colors text-center">
                  Rapat Baru
                </span>
              </button>

              {/* Box 2: Join (Logo Teal-Green) */}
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
                <span className="text-[11px] sm:text-xs lg:text-sm short-landscape:text-[11px] font-semibold text-slate-800 group-hover:text-[#0D9488] whitespace-nowrap text-center">
                  Gabung
                </span>
              </button>

              {/* Box 3: Schedule (Crisp White Card with Purple accent) */}
              <button
                type="button"
                onClick={() => openModal('schedule')}
                className="group flex flex-col items-center gap-1.5 sm:gap-2.5 short-landscape:gap-1 focus:outline-none cursor-pointer"
              >
                <div className="w-12 h-12 sm:w-16 sm:h-16 lg:w-full lg:aspect-square rounded-xl sm:rounded-2xl lg:rounded-[22px] short-landscape:rounded-xl bg-white group-hover:bg-violet-50/70 group-active:scale-[0.97] border border-slate-200 group-hover:border-[#6D5CE7]/50 shadow-xs lg:shadow-[0_8px_22px_rgba(15,23,42,0.06)] flex items-center justify-center transition-all">
                  <Calendar className="w-6 h-6 sm:w-8 sm:h-8 lg:w-11 lg:h-11 short-landscape:w-6 short-landscape:h-6 text-[#6D5CE7] stroke-[2]" />
                </div>
                <span className="text-[11px] sm:text-xs lg:text-sm short-landscape:text-[11px] font-semibold text-slate-800 group-hover:text-[#6D5CE7] whitespace-nowrap text-center">
                  Jadwal
                </span>
              </button>

              {/* Box 4: Login / Akun (White with Green or Purple) */}
              <button
                type="button"
                onClick={() => openModal('login')}
                className="group flex flex-col items-center gap-1.5 sm:gap-2.5 short-landscape:gap-1 focus:outline-none cursor-pointer"
              >
                <div
                  className={`w-12 h-12 sm:w-16 sm:h-16 lg:w-full lg:aspect-square rounded-xl sm:rounded-2xl lg:rounded-[22px] short-landscape:rounded-xl group-active:scale-[0.97] border flex items-center justify-center transition-all ${
                    user
                      ? 'bg-[#6D5CE7] group-hover:bg-[#5B46E5] border-[#6D5CE7] shadow-xs lg:shadow-[0_10px_24px_rgba(109,92,231,0.24)]'
                      : 'bg-white group-hover:bg-teal-50/70 border-slate-200 group-hover:border-[#2BB8B3]/60 shadow-xs lg:shadow-[0_8px_22px_rgba(15,23,42,0.06)]'
                  }`}
                >
                  {user ? (
                    <UserRound className="w-6 h-6 sm:w-8 sm:h-8 lg:w-11 lg:h-11 short-landscape:w-6 short-landscape:h-6 text-white stroke-[2]" />
                  ) : (
                    <LogIn className="w-6 h-6 sm:w-8 sm:h-8 lg:w-11 lg:h-11 short-landscape:w-6 short-landscape:h-6 text-[#0D9488] stroke-[2]" />
                  )}
                </div>
                <span className="text-[11px] sm:text-xs lg:text-sm short-landscape:text-[11px] font-semibold text-slate-800 group-hover:text-[#0D9488] whitespace-nowrap text-center">
                  {user ? 'Akun' : 'Login'}
                </span>
              </button>
            </div>
          </section>

          {/* Right: White Clock Hero + Upcoming/Saved Schedule Card */}
          <section className="landscape:col-span-7 lg:col-span-7 rounded-2xl bg-white border border-slate-200 shadow-sm overflow-hidden flex flex-col">
            {/* Live Clock & Quick Audio/Video Preview Header */}
            <div className="p-3 sm:p-6 short-landscape:p-2.5 bg-gradient-to-br from-[#F5F3FF] via-white to-[#F0FDFA] border-b border-slate-200 flex items-center justify-between gap-2 sm:gap-4">
              <div>
                <div className="text-2xl sm:text-5xl short-landscape:text-2xl font-semibold tracking-tight text-slate-900 tabular-nums leading-none">
                  {formatLiveClock(now)}
                </div>
                <p className="text-[11px] sm:text-sm text-slate-600 mt-1">
                  {formatLiveDate(now)}
                </p>
              </div>

              <div className="flex flex-col items-end gap-1 sm:gap-2">
                <button
                  type="button"
                  onClick={() => openModal('new')}
                  className="h-7 sm:h-8 px-2 sm:px-3 rounded-lg bg-white hover:bg-violet-50 border border-slate-200 hover:border-[#6D5CE7]/40 text-[11px] sm:text-xs font-medium text-slate-800 inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap shadow-2xs"
                >
                  <SlidersHorizontal className="w-3 sm:w-3.5 h-3 sm:h-3.5 text-[#6D5CE7]" />
                  <span>Tes Kamera & Audio</span>
                </button>
                <span className="text-[10px] sm:text-[11px] text-slate-500">
                  {user ? `Masuk: ${user.displayName || 'Google'}` : 'Mode Tamu (Guest)'}
                </span>
              </div>
            </div>

            {/* Incoming Invite Banner when opened from a shared URL */}
            {incomingInvite && (
              <div className="px-5 py-3.5 bg-violet-50/80 border-b border-violet-200 flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0 space-y-0.5">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-[#6D5CE7]">
                    <Calendar className="w-3.5 h-3.5 shrink-0" />
                    <span>Undangan Rapat{incomingInvite.title ? `: ${incomingInvite.title}` : ''}</span>
                  </div>
                  <p className="text-[11px] text-slate-600">
                    Ruang: <span className="font-mono text-slate-900 font-semibold">{incomingInvite.roomCode}</span>
                    {incomingInvite.scheduledAt
                      ? ` · ${formatScheduleDateTime(incomingInvite.scheduledAt)}`
                      : ''}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => openModal('join')}
                  className="h-8 px-3 rounded-lg bg-[#6D5CE7] hover:bg-[#5B46E5] text-xs font-semibold text-white transition-colors cursor-pointer whitespace-nowrap shrink-0"
                >
                  Gabung Ruang
                </button>
              </div>
            )}

            {/* Scheduled & Saved Meetings List */}
            <div className="p-3 sm:p-5 short-landscape:p-2.5 flex-1 flex flex-col gap-2 sm:gap-3">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h2 className="text-xs sm:text-sm font-semibold text-slate-900">Jadwal Rapat</h2>
                  <p className="text-[10px] sm:text-[11px] text-slate-500">
                    {user
                      ? 'Tersimpan di akun Google Anda.'
                      : 'Tersimpan di perangkat ini. Masuk Google untuk sinkronisasi cloud.'}
                  </p>
                </div>
                <span className="text-[11px] sm:text-xs text-slate-500 tabular-nums shrink-0">
                  {meetingsLoading ? 'Memuat...' : `${meetings.length} ruang`}
                </span>
              </div>

              {meetingsLoading ? (
                <div className="space-y-2">
                  {[1, 2].map((n) => (
                    <div key={n} className="h-12 sm:h-16 rounded-xl bg-slate-100 border border-slate-200 animate-pulse" />
                  ))}
                </div>
              ) : meetings.length === 0 ? (
                <div className="rounded-xl bg-slate-50 border border-slate-200 p-3 sm:p-5 text-center space-y-2 my-auto">
                  <p className="text-[11px] sm:text-xs text-slate-600">
                    Belum ada jadwal rapat. Buat jadwal baru lalu bagikan link ke peserta.
                  </p>
                  <button
                    type="button"
                    onClick={() => openModal('schedule')}
                    className="h-7 sm:h-9 px-3 sm:px-4 rounded-lg bg-[#6D5CE7] hover:bg-[#5B46E5] text-[11px] sm:text-xs font-semibold text-white inline-flex items-center gap-1.5 transition-colors cursor-pointer"
                  >
                    <Calendar className="w-3 sm:w-3.5 h-3 sm:h-3.5" />
                    <span>Buat Jadwal Rapat</span>
                  </button>
                </div>
              ) : (
                <div className="space-y-1.5 sm:space-y-2 max-h-[140px] sm:max-h-[270px] short-landscape:max-h-[140px] overflow-y-auto pr-1">
                  {meetings.slice(0, 10).map((m) => {
                    const statusLabel =
                      m.status === 'scheduled' ? 'Terjadwal' : m.status === 'active' ? 'Aktif' : 'Selesai';
                    const statusColor =
                      m.status === 'scheduled'
                        ? 'text-[#6D5CE7]'
                        : m.status === 'active'
                          ? 'text-[#0D9488]'
                          : 'text-slate-400';
                    return (
                      <div
                        key={m.id}
                        className="rounded-xl bg-slate-50 border border-slate-200 px-3.5 py-2.5 flex items-center justify-between gap-3"
                      >
                        <div className="min-w-0 space-y-0.5">
                          <div className="flex items-center gap-2">
                            <p className="text-xs font-semibold text-slate-900 truncate">{m.title}</p>
                            <span className={`text-[11px] font-semibold shrink-0 ${statusColor}`}>
                              {statusLabel}
                            </span>
                          </div>
                          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] text-slate-500">
                            <span className="font-mono text-slate-700 truncate">{m.roomCode}</span>
                            {m.hasPassword && (
                              <span className="inline-flex items-center gap-1 text-amber-600">
                                <Lock className="w-3 h-3" />
                                <span>Password</span>
                              </span>
                            )}
                            {m.scheduledAt && m.scheduledAt > 0 && (
                              <span className="truncate">{formatScheduleDateTime(m.scheduledAt)}</span>
                            )}
                          </div>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => handleCopyMeetingShare(m)}
                            title="Bagikan undangan rapat"
                            className="h-8 px-2.5 rounded-lg bg-white hover:bg-slate-100 border border-slate-200 text-slate-700 text-xs font-medium inline-flex items-center gap-1 transition-colors cursor-pointer"
                          >
                            {copiedId === m.id ? (
                              <Check className="w-3.5 h-3.5 text-[#10B981]" />
                            ) : (
                              <Share2 className="w-3.5 h-3.5 text-slate-500" />
                            )}
                            <span className="hidden sm:inline">{copiedId === m.id ? 'Disalin' : 'Bagikan'}</span>
                          </button>

                          <button
                            type="button"
                            onClick={() => onJoinSavedMeeting(m)}
                            title="Masuk ke ruang ini"
                            className="h-8 px-2.5 sm:px-3 rounded-lg bg-[#6D5CE7] hover:bg-[#5B46E5] text-white text-xs font-medium inline-flex items-center gap-1 transition-colors cursor-pointer"
                          >
                            <span>{m.status === 'scheduled' ? 'Mulai' : 'Buka'}</span>
                            <ArrowUpRight className="w-3.5 h-3.5" />
                          </button>

                          <button
                            type="button"
                            onClick={() => onDeleteSavedMeeting(m.id)}
                            title="Hapus jadwal"
                            className="h-8 w-8 rounded-lg bg-white hover:bg-red-50 border border-slate-200 hover:border-red-200 text-slate-400 hover:text-red-600 flex items-center justify-center transition-colors cursor-pointer"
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
      </main>

      {/* Footer Attribution */}
      <footer className="w-full border-t border-slate-200 bg-white px-3 sm:px-6 py-2 sm:py-3.5 short-landscape:py-1.5 shrink-0">
        <div className="max-w-[1060px] mx-auto flex flex-row items-center justify-between gap-2 text-[10px] sm:text-xs text-slate-500">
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
          className="fixed inset-0 z-50 bg-slate-900/45 backdrop-blur-xs flex items-center justify-center p-3 sm:p-5"
          onClick={closeModal}
        >
          <div
            className="w-full max-w-[480px] max-h-[92dvh] overflow-y-auto rounded-2xl bg-white border border-slate-200 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Modal Header */}
            <div className="sticky top-0 z-10 bg-white/95 backdrop-blur-xs px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                {activeModal === 'new' && <Video className="w-4 h-4 text-[#EA580C]" />}
                {activeModal === 'join' && <Plus className="w-4 h-4 text-[#10B981]" />}
                {activeModal === 'schedule' && <Calendar className="w-4 h-4 text-[#6D5CE7]" />}
                {activeModal === 'login' && <UserRound className="w-4 h-4 text-[#10B981]" />}
                <h2 className="text-sm font-semibold text-slate-900">
                  {activeModal === 'new' && 'Mulai Rapat Baru'}
                  {activeModal === 'join' && 'Gabung ke Rapat'}
                  {activeModal === 'schedule' && 'Jadwalkan Rapat'}
                  {activeModal === 'login' && 'Masuk Akun / Mode Tamu'}
                </h2>
              </div>
              <button
                type="button"
                onClick={closeModal}
                aria-label="Tutup jendela"
                className="w-8 h-8 rounded-lg hover:bg-slate-100 text-slate-400 hover:text-slate-700 flex items-center justify-center transition-colors cursor-pointer"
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
                    <span className="text-xs font-medium text-slate-700">Nama Tampilan</span>
                    <input
                      type="text"
                      value={name}
                      onChange={(e) => onNameChange(e.target.value)}
                      placeholder="Masukkan nama Anda"
                      maxLength={40}
                      required
                      className="w-full h-10 px-3.5 rounded-lg bg-slate-50 border border-slate-200 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-[#EA580C] focus:bg-white"
                    />
                  </label>

                  {user && (
                    <label className="block space-y-1">
                      <span className="text-xs font-medium text-slate-700">Judul Rapat (opsional)</span>
                      <input
                        type="text"
                        value={meetingTitle}
                        onChange={(e) => onMeetingTitleChange(e.target.value)}
                        placeholder="Contoh: Diskusi Tim Mingguan"
                        maxLength={80}
                        className="w-full h-10 px-3.5 rounded-lg bg-slate-50 border border-slate-200 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-[#EA580C] focus:bg-white"
                      />
                    </label>
                  )}

                  <div className="space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-medium text-slate-700 flex items-center gap-1">
                        <Lock className="w-3 h-3 text-slate-400" />
                        <span>Password Ruangan</span>
                      </span>
                      <span className="text-[11px] text-slate-500">Anti-tabrakan (opsional)</span>
                    </div>
                    <div className="relative">
                      <input
                        type={showPassword ? 'text' : 'password'}
                        value={roomPassword}
                        onChange={(e) => onRoomPasswordChange(e.target.value)}
                        placeholder="Kosongkan jika tanpa password"
                        maxLength={64}
                        autoComplete="off"
                        className="w-full h-10 pl-3.5 pr-10 rounded-lg bg-slate-50 border border-slate-200 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-[#EA580C] focus:bg-white"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword((v) => !v)}
                        aria-label={showPassword ? 'Sembunyikan password' : 'Tampilkan password'}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 cursor-pointer"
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
                    <span>Mulai Rapat Baru</span>
                  </button>
                </form>
              )}

              {activeModal === 'join' && (
                <form onSubmit={handleSubmitJoin} className="space-y-4">
                  {renderCameraPreview()}

                  {incomingInvite && (
                    <div className="p-3 rounded-lg bg-violet-50 border border-violet-200 space-y-1">
                      <div className="flex items-center gap-1.5 text-xs font-semibold text-[#6D5CE7]">
                        <Calendar className="w-3.5 h-3.5 shrink-0" />
                        <span>Undangan Rapat{incomingInvite.scheduledAt ? ' Terjadwal' : ''}</span>
                      </div>
                      {incomingInvite.title && (
                        <p className="text-xs font-medium text-slate-900">{incomingInvite.title}</p>
                      )}
                      {incomingInvite.scheduledAt && (
                        <p className="text-[11px] text-slate-600">
                          {formatScheduleDateTime(incomingInvite.scheduledAt)}
                        </p>
                      )}
                    </div>
                  )}

                  {(authError || roomError) && (
                    <div className="p-2.5 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700 flex items-start gap-2">
                      <AlertCircle className="w-4 h-4 text-red-500 shrink-0 mt-0.5" />
                      <span>{roomError || authError}</span>
                    </div>
                  )}

                  <label className="block space-y-1">
                    <span className="text-xs font-medium text-slate-700">
                      {user ? 'Nama Tampilan' : 'Nama Tamu Anda'}
                    </span>
                    <input
                      type="text"
                      value={name}
                      onChange={(e) => onNameChange(e.target.value)}
                      placeholder="Masukkan nama Anda"
                      maxLength={40}
                      required
                      className="w-full h-10 px-3.5 rounded-lg bg-slate-50 border border-slate-200 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-[#10B981] focus:bg-white"
                    />
                  </label>

                  <div className="space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-medium text-slate-700">Nama Ruangan</span>
                      <span className="text-[11px] text-slate-500">Tanpa spasi</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        value={roomCode}
                        onChange={(e) => {
                          onClearRoomError();
                          onRoomCodeChange(normalizeRoomInput(e.target.value));
                        }}
                        placeholder="contoh: rapat-tim-1"
                        maxLength={48}
                        minLength={3}
                        autoComplete="off"
                        spellCheck={false}
                        required
                        className="flex-1 h-10 px-3.5 rounded-lg bg-slate-50 border border-slate-200 text-sm font-mono text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-[#10B981] focus:bg-white"
                      />
                      <button
                        type="button"
                        onClick={() => {
                          onClearRoomError();
                          onGenerateRoomCode();
                        }}
                        title="Acak nama ruangan"
                        className="h-10 px-3 rounded-lg bg-slate-50 border border-slate-200 text-slate-600 hover:text-slate-900 hover:border-slate-300 transition-colors cursor-pointer shrink-0"
                      >
                        <RefreshCw className="w-4 h-4" />
                      </button>
                    </div>
                  </div>

                  <div className="space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-medium text-slate-700 flex items-center gap-1">
                        <Lock className="w-3 h-3 text-slate-400" />
                        <span>Password Ruangan</span>
                      </span>
                      <span className="text-[11px] text-slate-500">Anti-tabrakan (opsional)</span>
                    </div>
                    <div className="relative">
                      <input
                        type={showPassword ? 'text' : 'password'}
                        value={roomPassword}
                        onChange={(e) => {
                          onClearRoomError();
                          onRoomPasswordChange(e.target.value);
                        }}
                        placeholder="Masukkan password ruang jika ada"
                        maxLength={64}
                        autoComplete="off"
                        className="w-full h-10 pl-3.5 pr-10 rounded-lg bg-slate-50 border border-slate-200 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-[#10B981] focus:bg-white"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword((v) => !v)}
                        aria-label={showPassword ? 'Sembunyikan password' : 'Tampilkan password'}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 cursor-pointer"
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
                    <span>Gabung Rapat</span>
                  </button>

                  <p className="text-center text-[11px] text-slate-500">
                    Kapasitas hingga 50 peserta per ruangan · Paginasi otomatis & hemat bandwidth
                  </p>
                </form>
              )}

              {activeModal === 'schedule' && (
                <form onSubmit={handleSubmitSchedule} className="space-y-3.5">
                  <label className="block space-y-1">
                    <span className="text-xs font-medium text-slate-700">Judul Rapat</span>
                    <input
                      type="text"
                      value={schedTitle}
                      onChange={(e) => setSchedTitle(e.target.value)}
                      placeholder="Contoh: Rapat Koordinasi Tim"
                      maxLength={80}
                      required
                      className="w-full h-10 px-3.5 rounded-lg bg-slate-50 border border-slate-200 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-[#6D5CE7] focus:bg-white"
                    />
                  </label>

                  <label className="block space-y-1">
                    <span className="text-xs font-medium text-slate-700">Tanggal & Jam Rapat</span>
                    <input
                      type="datetime-local"
                      value={schedDateTime}
                      onChange={(e) => setSchedDateTime(e.target.value)}
                      required
                      className="w-full h-10 px-3.5 rounded-lg bg-slate-50 border border-slate-200 text-sm text-slate-900 focus:outline-none focus:border-[#6D5CE7] focus:bg-white"
                    />
                  </label>

                  <div className="space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-medium text-slate-700">Nama Ruangan (Tanpa Spasi)</span>
                      <button
                        type="button"
                        onClick={() => setSchedRoom(`rapat-${Math.floor(1000 + Math.random() * 9000)}`)}
                        className="text-[11px] font-medium text-[#6D5CE7] hover:text-[#5B46E5] cursor-pointer"
                      >
                        Acak nama
                      </button>
                    </div>
                    <input
                      type="text"
                      value={schedRoom}
                      onChange={(e) => setSchedRoom(normalizeRoomInput(e.target.value))}
                      placeholder="contoh: rapat-mingguan"
                      maxLength={48}
                      minLength={3}
                      autoComplete="off"
                      spellCheck={false}
                      required
                      className="w-full h-10 px-3.5 rounded-lg bg-slate-50 border border-slate-200 text-sm font-mono text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-[#6D5CE7] focus:bg-white"
                    />
                  </div>

                  <label className="block space-y-1">
                    <span className="text-xs font-medium text-slate-700">
                      Password Ruangan (opsional, mencegah tabrakan)
                    </span>
                    <input
                      type="text"
                      value={schedPassword}
                      onChange={(e) => setSchedPassword(e.target.value)}
                      placeholder="Contoh: tim2026"
                      maxLength={64}
                      autoComplete="off"
                      className="w-full h-10 px-3.5 rounded-lg bg-slate-50 border border-slate-200 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-[#6D5CE7] focus:bg-white"
                    />
                  </label>

                  {schedNotice && (
                    <div className="p-3 rounded-lg bg-teal-50 border border-teal-200 text-xs text-slate-800 space-y-2">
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
                              ? 'Undangan Disalin!'
                              : 'Salin & Bagikan Undangan'}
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
                    <span>{schedBusy ? 'Menyimpan...' : 'Simpan Jadwal Rapat'}</span>
                  </button>
                </form>
              )}

              {activeModal === 'login' && (
                <div className="space-y-4">
                  {authError && (
                    <div className="p-2.5 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700 flex items-start gap-2">
                      <AlertCircle className="w-4 h-4 text-red-500 shrink-0 mt-0.5" />
                      <span>{authError}</span>
                    </div>
                  )}

                  {user ? (
                    <div className="rounded-xl bg-slate-50 border border-slate-200 p-4 space-y-4">
                      <div className="flex items-center gap-3">
                        <div className="w-11 h-11 rounded-xl bg-gradient-to-br from-[#6D5CE7]/15 to-[#2BB8B3]/20 border border-[#6D5CE7]/30 flex items-center justify-center text-sm font-bold text-[#5B46E5] shrink-0">
                          {getInitials(user.displayName || 'G')}
                        </div>
                        <div className="min-w-0">
                          <p className="text-sm font-semibold text-slate-900 truncate">
                            {user.displayName || 'Pengguna Google'}
                          </p>
                          <p className="text-xs text-slate-500 truncate">{user.email}</p>
                        </div>
                      </div>

                      <p className="text-xs text-slate-600 leading-relaxed">
                        Jadwal dan catatan rapat Anda tersimpan otomatis ke akun Google ini.
                      </p>

                      <button
                        type="button"
                        onClick={onSignOut}
                        disabled={authBusy}
                        className="w-full h-10 rounded-lg bg-white hover:bg-slate-100 border border-slate-200 text-xs font-semibold text-slate-700 inline-flex items-center justify-center gap-2 transition-colors cursor-pointer"
                      >
                        <LogOut className="w-4 h-4 text-slate-500" />
                        <span>{authBusy ? 'Memproses...' : 'Keluar & Gunakan Mode Tamu'}</span>
                      </button>
                    </div>
                  ) : (
                    <div className="space-y-4">
                      <div className="rounded-xl bg-slate-50 border border-slate-200 p-4 space-y-3">
                        <div>
                          <h3 className="text-xs font-semibold text-slate-900">Masuk dengan Google</h3>
                          <p className="text-[11px] text-slate-600 mt-0.5">
                            Simpan jadwal rapat, catatan rapat, dan sinkronisasi antar perangkat.
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={onSignIn}
                          disabled={authBusy}
                          className="w-full h-10 rounded-lg bg-[#6D5CE7] hover:bg-[#5B46E5] disabled:opacity-50 text-white text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer"
                        >
                          <LogIn className="w-4 h-4" />
                          <span>{authBusy ? 'Menghubungkan...' : 'Masuk dengan Google'}</span>
                        </button>
                      </div>

                      <div className="rounded-xl bg-slate-50 border border-slate-200 p-4 space-y-3">
                        <div>
                          <h3 className="text-xs font-semibold text-slate-900">Masuk sebagai Tamu (Guest)</h3>
                          <p className="text-[11px] text-slate-600 mt-0.5">
                            Langsung ikut atau buat rapat tanpa login akun.
                          </p>
                        </div>
                        <input
                          type="text"
                          value={name}
                          onChange={(e) => onNameChange(e.target.value)}
                          placeholder="Nama Tamu Anda"
                          maxLength={40}
                          className="w-full h-10 px-3.5 rounded-lg bg-white border border-slate-200 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-[#10B981]"
                        />
                        <button
                          type="button"
                          onClick={() => setActiveModal('none')}
                          className="w-full h-10 rounded-lg bg-[#10B981] hover:bg-[#059669] text-white text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer"
                        >
                          <UserRound className="w-4 h-4" />
                          <span>Gunakan Mode Tamu</span>
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      <AdminModal
        open={adminModalOpen}
        onClose={() => setAdminModalOpen(false)}
        onSpectateRoom={(code, passcode) => {
          setAdminModalOpen(false);
          onSpectateRoom(code, passcode);
        }}
        onTransitionSaved={onTransitionSaved}
        onPreviewTransition={(mode, draftConfig) => {
          setAdminModalOpen(false);
          onPreviewTransition?.(mode, draftConfig);
        }}
      />

      <BackgroundModal
        open={bgModalOpen}
        onClose={() => setBgModalOpen(false)}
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
