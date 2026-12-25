import React, { useEffect, useRef, useState } from 'react';
import {
  Mic,
  MicOff,
  Video,
  VideoOff,
  MonitorUp,
  CircleDot,
  Square,
  Users,
  MessageSquare,
  Film,
  Copy,
  Check,
  Download,
  Volume2,
  ShieldCheck,
  LayoutGrid,
  RectangleHorizontal,
  Maximize2,
  Minimize2,
  FileText,
  Lock,
  Calendar,
  Sparkles,
  Pencil,
  Highlighter,
  ArrowUpRight,
  Eraser,
  Undo2,
  Trash2,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  ChevronDown,
  ZoomIn,
  ZoomOut,
  RotateCcw,
  Hand,
  AlertTriangle,
  PhoneOff,
  LogOut,
  Plus,
  X,
} from 'lucide-react';
import type {
  AnnotationStroke,
  AnnotationTool,
  AppDownloadsConfig,
  CameraAspectRatio,
  ChatMessage,
  EffectivePresentationLayout,
  MeetingNote,
  NetworkQualityLevel,
  Participant,
  PresentationLayoutMode,
  PresentationViewport,
  RecordedClip,
  RelayedScreenFrame,
  ScreenQualityTier,
  SharedDocumentMeta,
  SharedSnapshot,
  SidePanelTab,
  VirtualBgMode,
} from '../types';
import { VideoTile } from './VideoTile';
import { ShareModal } from './ShareModal';
import { BackgroundModal } from './BackgroundModal';
import { AnnotationLayer } from './AnnotationLayer';
import { SidePanel } from './SidePanel';
import { ZiiYouLogo, getActiveBrandName } from './ZiiYouLogo';
import { useAudioLevel } from '../hooks/useAudioLevel';
import { isUltraLowRamDevice } from '../utils/deviceTier';
import { formatDuration } from '../utils/audio';
import { buildInviteUrl, formatInviteMessage, formatScheduleRange } from '../utils/invite';
import { type AppLang, getDateLocale, tr } from '../utils/i18n';
import {
  clampPresentationViewport,
  DEFAULT_PRESENTATION_VIEWPORT,
  resolveEffectiveLayout,
} from '../utils/presentation';


const OffscreenAudioSink: React.FC<{
  stream: MediaStream | null;
  muted?: boolean;
  audioOutputId?: string;
  onPlaybackBlocked?: (blocked: boolean) => void;
}> = ({ stream, muted = false, audioOutputId = '', onPlaybackBlocked }) => {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const mutedRef = useRef(muted);
  mutedRef.current = muted;
  useEffect(() => {
    const el = audioRef.current;
    if (!el) return;
    el.muted = muted;
    el.volume = muted ? 0 : 1;
    if (!muted && el.srcObject && el.paused) {
      el.play()
        .then(() => onPlaybackBlocked?.(false))
        .catch(() => onPlaybackBlocked?.(true));
    }
  }, [muted, onPlaybackBlocked]);
  useEffect(() => {
    const el = audioRef.current;
    if (!el) return;
    if (!stream) {
      el.srcObject = null;
      return;
    }
    if (el.srcObject !== stream) {
      el.srcObject = stream;
    }
    let cleanupUnlock: (() => void) | null = null;

    const attemptPlay = () => {
      if (!audioRef.current || !el.srcObject) return;
      el.muted = mutedRef.current;
      el.volume = mutedRef.current ? 0 : 1;
      el.play()
        .then(() => {
          onPlaybackBlocked?.(false);
        })
        .catch(() => {
          onPlaybackBlocked?.(true);
          if (cleanupUnlock) return;
          const retryPlay = () => {
            window.removeEventListener('pointerdown', retryPlay);
            window.removeEventListener('keydown', retryPlay);
            window.removeEventListener('touchstart', retryPlay);
            cleanupUnlock = null;
            if (audioRef.current === el && el.srcObject) {
              void el
                .play()
                .then(() => onPlaybackBlocked?.(false))
                .catch(() => undefined);
            }
          };
          window.addEventListener('pointerdown', retryPlay, { passive: true });
          window.addEventListener('keydown', retryPlay, { passive: true });
          window.addEventListener('touchstart', retryPlay, { passive: true });
          cleanupUnlock = () => {
            window.removeEventListener('pointerdown', retryPlay);
            window.removeEventListener('keydown', retryPlay);
            window.removeEventListener('touchstart', retryPlay);
          };
        });
    };

    const attachedTracks = new Set<MediaStreamTrack>();
    const bindAudioTracks = () => {
      for (const track of stream.getAudioTracks()) {
        if (attachedTracks.has(track)) continue;
        attachedTracks.add(track);
        track.addEventListener('unmute', attemptPlay);
      }
    };
    bindAudioTracks();

    const onAddTrack = (ev: MediaStreamTrackEvent) => {
      if (ev.track.kind === 'audio') {
        bindAudioTracks();
        attemptPlay();
      }
    };
    const onPause = () => {
      if (el.srcObject && !mutedRef.current) {
        attemptPlay();
      }
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible' && el.srcObject && el.paused && !mutedRef.current) {
        attemptPlay();
      }
    };
    const watchdogTimer = window.setInterval(() => {
      if (!audioRef.current || !el.srcObject) return;
      const shouldMute = mutedRef.current;
      if (el.muted !== shouldMute) el.muted = shouldMute;
      const targetVol = shouldMute ? 0 : 1;
      if (el.volume !== targetVol) el.volume = targetVol;
      if (
        !shouldMute &&
        el.paused &&
        stream.getAudioTracks().some((t) => t.readyState === 'live' && t.enabled)
      ) {
        attemptPlay();
      }
    }, 3000);

    stream.addEventListener('addtrack', onAddTrack);
    el.addEventListener('pause', onPause);
    document.addEventListener('visibilitychange', onVisibility);
    attemptPlay();

    return () => {
      window.clearInterval(watchdogTimer);
      cleanupUnlock?.();
      stream.removeEventListener('addtrack', onAddTrack);
      el.removeEventListener('pause', onPause);
      document.removeEventListener('visibilitychange', onVisibility);
      for (const track of attachedTracks) {
        track.removeEventListener('unmute', attemptPlay);
      }
      el.pause();
      el.srcObject = null;
    };
  }, [stream, onPlaybackBlocked]);
  useEffect(() => {
    const el = audioRef.current as (HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> }) | null;
    if (!el || typeof el.setSinkId !== 'function') return;
    const targetId = audioOutputId || '';
    el.setSinkId(targetId).catch(() => {
      if (targetId) {
        el.setSinkId?.('').catch(() => undefined);
      }
    });
  }, [audioOutputId, stream]);
  return <audio ref={audioRef} data-remote-audio="true" autoPlay playsInline muted={muted} />;
};

function createSpeakerTestWavBlob(): Blob {
  const sampleRate = 24000;
  const durationSec = 0.42;
  const numSamples = Math.floor(sampleRate * durationSec);
  const buffer = new ArrayBuffer(44 + numSamples * 2);
  const view = new DataView(buffer);
  const writeStr = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(offset + i, s.charCodeAt(i));
  };
  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + numSamples * 2, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, numSamples * 2, true);
  const split = Math.floor(numSamples * 0.46);
  for (let i = 0; i < numSamples; i++) {
    const t = i / sampleRate;
    const freq = i < split ? 523.25 : 659.25; // C5 -> E5 gentle chime
    const localT = i < split ? i / split : (i - split) / (numSamples - split);
    const env = Math.sin(Math.min(1, localT) * Math.PI);
    const sample = Math.sin(2 * Math.PI * freq * t) * env * 0.28;
    view.setInt16(44 + i * 2, Math.max(-32767, Math.min(32767, Math.round(sample * 32767))), true);
  }
  return new Blob([buffer], { type: 'audio/wav' });
}

interface MeetingRoomProps {
  roomCode: string;
  meetingTitle?: string;
  scheduledAt?: number;
  scheduledEndAt?: number;
  scheduledAutoEndAt?: number;
  roomPassword?: string;
  roomHasPassword?: boolean;
  localPeerId: string;
  localName: string;
  localStream: MediaStream | null;
  localScreenStream: MediaStream | null;
  mediaRevision?: number;
  screenRevision?: number;
  camOn: boolean;
  micOn: boolean;
  participants: Participant[];
  remoteStreams: Map<string, MediaStream>;
  remoteScreenStreams: Map<string, MediaStream>;
  peerConnectionStates?: Map<string, RTCIceConnectionState>;
  relayedScreen?: RelayedScreenFrame | null;
  screenRelayActive?: boolean;
  screenAdaptiveFps?: number;
  handRaised?: boolean;
  onToggleHandRaised?: () => void;
  onVisiblePeersChange?: (peerIds: string[]) => void;
  sharedSnapshot: SharedSnapshot | null;
  sharedDocument: SharedDocumentMeta | null;
  sharedDocuments?: SharedDocumentMeta[];
  presentationLayout: PresentationLayoutMode;
  presentationViewport: PresentationViewport;
  onChangePresentationLayout: (layout: PresentationLayoutMode) => void;
  onChangePresentationViewport: (viewport: Partial<PresentationViewport>, immediate?: boolean) => void;
  onRoomViewStateChange?: (state: {
    viewMode: 'gallery' | 'speaker';
    pinnedPeerId: string | null;
    effectiveLayout: EffectivePresentationLayout;
  }) => void;
  annotations: AnnotationStroke[];
  messages: ChatMessage[];
  connectionState: 'disconnected' | 'connecting' | 'connected';
  signalUnstable?: boolean;
  localNetworkQuality?: NetworkQualityLevel;
  worstRoomQuality?: NetworkQualityLevel;
  screenQualityTier?: ScreenQualityTier;
  isRecording: boolean;
  recordingElapsedSec: number;
  recorderError: string | null;
  autoStoppedNotice?: string | null;
  onClearAutoStoppedNotice?: () => void;
  recordings: RecordedClip[];
  onToggleCam: () => void;
  onToggleMic: () => void;
  onStartFullScreenShare: (withAudio: boolean) => Promise<void>;
  onStopFullScreenShare: () => void;
  onCaptureScreenSnapshot: () => Promise<void>;
  onUploadSnapshotFile: (file: File) => Promise<void> | void;
  onUploadDocumentFile: (file: File, onProgress?: (status: string) => void) => Promise<void> | void;
  onClearSnapshot: () => void;
  onChangeDocumentPage: (docId: string, pageIndex: number) => void;
  onSwitchDocument?: (docId: string) => void;
  onClearDocument: (docId?: string) => void;
  onAddAnnotationStroke: (stroke: AnnotationStroke) => void;
  onRemoveAnnotationStroke: (strokeId: string) => void;
  onClearAnnotations: (scopeKey?: string | null) => void;
  onStartRecording: () => Promise<void>;
  onStopRecording: () => void;
  onDeleteRecording: (id: string) => void;
  onSendMessage: (text: string) => void;
  isSignedIn: boolean;
  hasActiveMeetingDoc: boolean;
  notes: MeetingNote[];
  notesLoading: boolean;
  onAddNote: (content: string) => Promise<void>;
  onDeleteNote: (noteId: string) => Promise<void>;
  onSignIn: () => void;
  onLeaveRoom: () => void;
  isHostOrCreator?: boolean;
  onEndMeetingAll?: () => void;
  onRenameSelf?: (nextName: string) => void;
  onHostControlParticipant?: (targetPeerId: string, action: 'mute-mic' | 'disable-cam') => void;
  hostModerationNotice?: string | null;
  onClearHostModerationNotice?: () => void;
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
  audioPlaybackBlocked?: boolean;
  onUnlockAudio?: () => void;
  isPcDevice?: boolean;
  cameraAspect?: CameraAspectRatio;
  onChangeCameraAspect?: (ratio: CameraAspectRatio) => void;
  devices?: MediaDeviceInfo[];
  selectedMicId?: string;
  selectedSpeakerId?: string;
  onSelectMic?: (deviceId: string) => void;
  onSelectSpeaker?: (deviceId: string) => void;
  onRefreshDevices?: () => Promise<void> | void;
  lang?: AppLang;
  appDownloadsConfig?: AppDownloadsConfig | null;
  onOpenDownloadModal?: () => void;
}

export const MeetingRoom: React.FC<MeetingRoomProps> = ({
  roomCode,
  meetingTitle,
  scheduledAt,
  scheduledEndAt,
  scheduledAutoEndAt,
  roomPassword,
  roomHasPassword = false,
  localPeerId,
  localName,
  localStream,
  localScreenStream,
  mediaRevision = 0,
  screenRevision = 0,
  camOn,
  micOn,
  participants,
  remoteStreams,
  remoteScreenStreams,
  peerConnectionStates,
  relayedScreen: rawRelayedScreen = null,
  handRaised = false,
  onToggleHandRaised,
  onVisiblePeersChange,
  sharedSnapshot,
  sharedDocument,
  sharedDocuments = [],
  presentationLayout,
  presentationViewport,
  onChangePresentationLayout,
  onChangePresentationViewport,
  onRoomViewStateChange,
  annotations,
  messages,
  connectionState,
  signalUnstable = false,
  localNetworkQuality = 'good',
  worstRoomQuality = 'good',
  screenQualityTier = '720p',
  isRecording,
  recordingElapsedSec,
  recorderError,
  autoStoppedNotice = null,
  onClearAutoStoppedNotice,
  recordings,
  onToggleCam,
  onToggleMic,
  onStartFullScreenShare,
  onStopFullScreenShare,
  onCaptureScreenSnapshot,
  onUploadSnapshotFile,
  onUploadDocumentFile,
  onClearSnapshot,
  onChangeDocumentPage,
  onSwitchDocument,
  onClearDocument,
  onAddAnnotationStroke,
  onRemoveAnnotationStroke,
  onClearAnnotations,
  onStartRecording,
  onStopRecording,
  onDeleteRecording,
  onSendMessage,
  isSignedIn,
  hasActiveMeetingDoc,
  notes,
  notesLoading,
  onAddNote,
  onDeleteNote,
  onSignIn,
  onLeaveRoom,
  isHostOrCreator = false,
  onEndMeetingAll,
  onRenameSelf,
  onHostControlParticipant,
  hostModerationNotice = null,
  onClearHostModerationNotice,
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
  audioPlaybackBlocked = false,
  onUnlockAudio,
  isPcDevice = false,
  cameraAspect = '16:9',
  onChangeCameraAspect,
  devices = [],
  selectedMicId = '',
  selectedSpeakerId = '',
  onSelectMic,
  onSelectSpeaker,
  onRefreshDevices,
  lang = 'id',
  appDownloadsConfig,
  onOpenDownloadModal,
}) => {
  const [shareModalOpen, setShareModalOpen] = useState(false);
  const [bgModalOpen, setBgModalOpen] = useState(false);
  const [audioMenuOpen, setAudioMenuOpen] = useState(false);
  const [audioMenuPos, setAudioMenuPos] = useState<{ left: number; top?: number; bottom?: number }>({
    left: 16,
    bottom: 88,
  });
  const [testingSpeaker, setTestingSpeaker] = useState(false);
  const [shareError, setShareError] = useState<string | null>(null);
  const [sideTab, setSideTab] = useState<SidePanelTab>('none');
  const [viewMode, setViewMode] = useState<'gallery' | 'speaker'>('gallery');
  const [pinnedPeerId, setPinnedPeerId] = useState<string | null>(null);
  const [gridPage, setGridPage] = useState(0);
  const [stripPage, setStripPage] = useState(0);
  const [infoOpen, setInfoOpen] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [endDialogOpen, setEndDialogOpen] = useState(false);
  const [dockRevealed, setDockRevealed] = useState(true);
  const [sinkAudioBlocked, setSinkAudioBlocked] = useState(false);
  const dockHoveredRef = useRef(false);
  const dockHideTimerRef = useRef<number | null>(null);
  const ultraLowRam = React.useMemo(() => isUltraLowRamDevice(), []);
  const audioCaretBtnRef = useRef<HTMLButtonElement | null>(null);
  const audioMenuRef = useRef<HTMLDivElement | null>(null);
  const [fileMenuOpen, setFileMenuOpen] = useState(false);
  const [fileMenuPos, setFileMenuPos] = useState<{ top: number; left: number }>({ top: 56, left: 16 });
  const fileMenuBtnRef = useRef<HTMLButtonElement | null>(null);
  const fileMenuRef = useRef<HTMLDivElement | null>(null);

  // Collaborative annotation & presentation zoom/pan state
  const [annotateOpen, setAnnotateOpen] = useState(false);
  const [panMode, setPanMode] = useState(false);
  const [isDraggingPan, setIsDraggingPan] = useState(false);
  const [annotateTool, setAnnotateTool] = useState<AnnotationTool>('pen');
  const [annotateColor, setAnnotateColor] = useState('#EF4444');
  const [videoAspectRatio, setVideoAspectRatio] = useState(16 / 9);
  const [snapshotAspectRatio, setSnapshotAspectRatio] = useState(16 / 9);
  const [stageBoxSize, setStageBoxSize] = useState({ width: 0, height: 0 });
  const [viewerViewport, setViewerViewport] = useState<PresentationViewport | null>(null);
  const [viewerLayout, setViewerLayout] = useState<PresentationLayoutMode | null>(null);
  const [viewerAnnotations, setViewerAnnotations] = useState<AnnotationStroke[]>([]);

  const rawMicLevel = useAudioLevel(localStream, micOn, mediaRevision);
  const micMeterLevel = micOn
    ? Math.min(1, rawMicLevel <= 0.01 ? 0 : Math.pow(rawMicLevel, 0.72))
    : 0;

  const screenVideoRef = useRef<HTMLVideoElement | null>(null);
  const stageContainerRef = useRef<HTMLDivElement | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const panDragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    origOffsetX: number;
    origOffsetY: number;
  } | null>(null);

  const liveParticipantIds = new Set(participants.map((p) => p.id));
  const relayedScreen =
    rawRelayedScreen &&
    (rawRelayedScreen.senderId === localPeerId || liveParticipantIds.has(rawRelayedScreen.senderId))
      ? rawRelayedScreen
      : null;

  const remoteScreenEntry = Array.from(remoteScreenStreams.entries()).find(
    ([pid, stream]) =>
      liveParticipantIds.has(pid) && stream.getTracks().some((t) => t.readyState === 'live'),
  );
  const activeScreenStream = localScreenStream ?? remoteScreenEntry?.[1] ?? null;
  const activeScreenOwnerName = localScreenStream
    ? `${localName} ${tr(lang, '(Anda)', '(You)')}`
    : relayedScreen
      ? relayedScreen.senderName
      : participants.find((p) => p.id === remoteScreenEntry?.[0])?.name || tr(lang, 'Peserta', 'Participant');

  const isLocalScreenSharing = Boolean(localScreenStream);
  const isScreenShareActive = Boolean(activeScreenStream) || Boolean(relayedScreen);
  const hasPresentation =
    Boolean(activeScreenStream) ||
    Boolean(relayedScreen) ||
    Boolean(sharedDocument) ||
    Boolean(sharedSnapshot);

  const isPresenter = activeScreenStream
    ? isLocalScreenSharing
    : relayedScreen
      ? relayedScreen.senderId === localPeerId
      : sharedDocument
        ? sharedDocument.senderId === localPeerId
        : sharedSnapshot
          ? sharedSnapshot.senderId === localPeerId
          : false;

  const displayedViewport = isPresenter
    ? presentationViewport
    : (viewerViewport ?? presentationViewport);

  const activeScopeKey =
    activeScreenStream || relayedScreen
      ? 'screen'
      : sharedDocument
        ? `doc:${sharedDocument.id}:${sharedDocument.currentPage}`
        : sharedSnapshot
          ? `snapshot:${sharedSnapshot.id}`
          : null;

  const scopedRoomAnnotations = activeScopeKey
    ? annotations.filter((s) => s.scopeKey === activeScopeKey)
    : [];

  const scopedViewerAnnotations = activeScopeKey
    ? viewerAnnotations.filter((s) => s.scopeKey === activeScopeKey)
    : [];

  const displayedScopedAnnotations = isPresenter
    ? scopedRoomAnnotations
    : [...scopedRoomAnnotations, ...scopedViewerAnnotations];

  const editableScopedAnnotations = isPresenter
    ? scopedRoomAnnotations
    : scopedViewerAnnotations;

  const activeDocPageUrl = sharedDocument
    ? `/api/rooms/${encodeURIComponent(roomCode)}/document/${encodeURIComponent(sharedDocument.id)}/page/${sharedDocument.currentPage}?peerId=${encodeURIComponent(localPeerId)}`
    : null;

  const activeAspectRatio = activeScreenStream
    ? videoAspectRatio
    : relayedScreen
      ? relayedScreen.width > 0 && relayedScreen.height > 0
        ? relayedScreen.width / relayedScreen.height
        : 16 / 9
      : sharedDocument
        ? sharedDocument.aspectRatio || 16 / 9
        : snapshotAspectRatio;

  const isDocPresenter = Boolean(sharedDocument && sharedDocument.senderId === localPeerId);
  const effectiveLayout = resolveEffectiveLayout(
    isPresenter ? presentationLayout : (viewerLayout ?? presentationLayout),
    activeAspectRatio,
  );

  let fittedWidth = stageBoxSize.width;
  let fittedHeight = stageBoxSize.height;
  if (fittedWidth > 0 && fittedHeight > 0 && activeAspectRatio > 0) {
    const containerRatio = fittedWidth / fittedHeight;
    if (containerRatio > activeAspectRatio) {
      fittedWidth = Math.min(stageBoxSize.width, Math.max(1, Math.floor(fittedHeight * activeAspectRatio)));
    } else {
      fittedHeight = Math.min(stageBoxSize.height, Math.max(1, Math.floor(fittedWidth / activeAspectRatio)));
    }
  }

  const [screenVideoReady, setScreenVideoReady] = useState(false);

  // Sync current room layout/view state up to App for WYSIWYG recording
  useEffect(() => {
    onRoomViewStateChange?.({
      viewMode,
      pinnedPeerId,
      effectiveLayout,
    });
  }, [viewMode, pinnedPeerId, effectiveLayout, onRoomViewStateChange]);

  // Measure presentation stage so video/slide + annotation canvas stay identically proportioned
  useEffect(() => {
    const el = stageContainerRef.current;
    if (!el || !hasPresentation) return;

    const updateSize = (rectWidth: number, rectHeight: number) => {
      setStageBoxSize({
        width: Math.max(0, Math.floor(rectWidth - 8)),
        height: Math.max(0, Math.floor(rectHeight - 8)),
      });
    };

    const measureNow = () => {
      const rect = el.getBoundingClientRect();
      updateSize(rect.width, rect.height);
    };

    measureNow();
    const rafId = window.requestAnimationFrame(measureNow);

    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', measureNow);
      return () => {
        window.cancelAnimationFrame(rafId);
        window.removeEventListener('resize', measureNow);
      };
    }

    const ro = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      updateSize(entry.contentRect.width, entry.contentRect.height);
    });
    ro.observe(el);
    return () => {
      window.cancelAnimationFrame(rafId);
      ro.disconnect();
    };
  }, [hasPresentation, annotateOpen, effectiveLayout, sideTab, activeAspectRatio]);

  // Reset local viewer overrides & annotation/pan tools when presentation closes or slide changes
  useEffect(() => {
    if (!hasPresentation) {
      if (annotateOpen) setAnnotateOpen(false);
      if (panMode) setPanMode(false);
      if (viewerViewport !== null) setViewerViewport(null);
      if (viewerLayout !== null) setViewerLayout(null);
      if (viewerAnnotations.length > 0) setViewerAnnotations([]);
    }
  }, [hasPresentation, annotateOpen, panMode, viewerViewport, viewerLayout, viewerAnnotations.length]);

  useEffect(() => {
    setViewerViewport(null);
  }, [sharedDocument?.id, sharedDocument?.currentPage]);

  useEffect(() => {
    if (displayedViewport.scale <= 1.001 && panMode) {
      setPanMode(false);
    }
  }, [displayedViewport.scale, panMode]);

  const useBottomScreenShareDock = hasPresentation;
  const dockPinnedOpen = audioMenuOpen || shareModalOpen || bgModalOpen || endDialogOpen;

  const clearDockHideTimer = () => {
    if (dockHideTimerRef.current !== null) {
      window.clearTimeout(dockHideTimerRef.current);
      dockHideTimerRef.current = null;
    }
  };

  const scheduleDockHide = (delayMs = 900) => {
    if (!useBottomScreenShareDock || dockPinnedOpen) return;
    clearDockHideTimer();
    dockHideTimerRef.current = window.setTimeout(() => {
      dockHideTimerRef.current = null;
      if (!dockHoveredRef.current) {
        setDockRevealed(false);
      }
    }, delayMs);
  };

  // Auto-hide floating bottom pill dock downward during screen share / presentation, and slide back up when active
  useEffect(() => {
    if (!useBottomScreenShareDock) {
      clearDockHideTimer();
      dockHoveredRef.current = false;
      setDockRevealed(true);
      return;
    }

    if (dockPinnedOpen) {
      clearDockHideTimer();
      setDockRevealed(true);
      return;
    }

    // Briefly show at the bottom when presentation starts, then slide downward neatly
    setDockRevealed(true);
    clearDockHideTimer();
    dockHideTimerRef.current = window.setTimeout(() => {
      dockHideTimerRef.current = null;
      if (!dockHoveredRef.current) {
        setDockRevealed(false);
      }
    }, 2000);

    const handlePointerMove = (e: MouseEvent) => {
      const nearBottom = e.clientY >= window.innerHeight - 96;
      if (nearBottom) {
        clearDockHideTimer();
        setDockRevealed(true);
      } else if (!dockHoveredRef.current) {
        if (dockHideTimerRef.current === null) {
          dockHideTimerRef.current = window.setTimeout(() => {
            dockHideTimerRef.current = null;
            if (!dockHoveredRef.current) {
              setDockRevealed(false);
            }
          }, 700);
        }
      }
    };

    const handleTouchStart = (e: TouchEvent) => {
      const touch = e.touches[0];
      if (!touch) return;
      if (touch.clientY >= window.innerHeight - 96) {
        dockHoveredRef.current = false;
        setDockRevealed(true);
        clearDockHideTimer();
        dockHideTimerRef.current = window.setTimeout(() => {
          dockHideTimerRef.current = null;
          if (!dockHoveredRef.current) {
            setDockRevealed(false);
          }
        }, 3200);
      }
    };

    const handleWindowLeave = () => {
      if (!dockHoveredRef.current) {
        clearDockHideTimer();
        dockHideTimerRef.current = window.setTimeout(() => {
          dockHideTimerRef.current = null;
          if (!dockHoveredRef.current) {
            setDockRevealed(false);
          }
        }, 500);
      }
    };

    window.addEventListener('mousemove', handlePointerMove, { passive: true });
    window.addEventListener('touchstart', handleTouchStart, { passive: true });
    document.addEventListener('mouseleave', handleWindowLeave);
    return () => {
      clearDockHideTimer();
      window.removeEventListener('mousemove', handlePointerMove);
      window.removeEventListener('touchstart', handleTouchStart);
      document.removeEventListener('mouseleave', handleWindowLeave);
    };
  }, [useBottomScreenShareDock, dockPinnedOpen]);

  // Preload adjacent document pages for instant slide flipping (skipped on 2GB RAM devices to save memory)
  useEffect(() => {
    if (!sharedDocument || ultraLowRam) return;
    const neighbors = [sharedDocument.currentPage - 1, sharedDocument.currentPage + 1];
    for (const idx of neighbors) {
      if (idx >= 0 && idx < sharedDocument.totalPages) {
        const img = new Image();
        img.src = `/api/rooms/${encodeURIComponent(roomCode)}/document/${encodeURIComponent(sharedDocument.id)}/page/${idx}?peerId=${encodeURIComponent(localPeerId)}`;
      }
    }
  }, [sharedDocument, roomCode, localPeerId, ultraLowRam]);

  useEffect(() => {
    const el = screenVideoRef.current;
    if (!el) return;
    el.muted = isLocalScreenSharing;
    if (!activeScreenStream) {
      el.srcObject = null;
      setScreenVideoReady(false);
      return;
    }

    if (el.srcObject !== activeScreenStream) {
      setScreenVideoReady(false);
      el.srcObject = activeScreenStream;
    }

    const markReadyAndPlay = () => {
      if (el.videoWidth > 0 && el.videoHeight > 0) {
        setScreenVideoReady(true);
        const nextRatio = el.videoWidth / el.videoHeight;
        setVideoAspectRatio((prev) => (Math.abs(prev - nextRatio) > 0.01 ? nextRatio : prev));
      }
      el.play().catch(() => undefined);
    };

    if (el.readyState >= 2 && el.videoWidth > 0 && el.videoHeight > 0) {
      setScreenVideoReady(true);
      const nextRatio = el.videoWidth / el.videoHeight;
      setVideoAspectRatio((prev) => (Math.abs(prev - nextRatio) > 0.01 ? nextRatio : prev));
    }
    el.play().catch(() => undefined);

    // Poll natural video dimensions gently so mobile portrait rotation or WebRTC resolution changes update immediately
    const aspectCheckTimer = window.setInterval(() => {
      if (el.videoWidth > 0 && el.videoHeight > 0) {
        setScreenVideoReady(true);
        const nextRatio = el.videoWidth / el.videoHeight;
        setVideoAspectRatio((prev) => (Math.abs(prev - nextRatio) > 0.01 ? nextRatio : prev));
      }
    }, 450);

    el.addEventListener('loadedmetadata', markReadyAndPlay);
    el.addEventListener('loadeddata', markReadyAndPlay);
    el.addEventListener('canplay', markReadyAndPlay);
    el.addEventListener('playing', markReadyAndPlay);
    el.addEventListener('resize', markReadyAndPlay);
    const attachedTracks = new Set<MediaStreamTrack>();
    const bindTracks = () => {
      for (const track of activeScreenStream.getTracks()) {
        if (attachedTracks.has(track)) continue;
        attachedTracks.add(track);
        track.addEventListener('unmute', markReadyAndPlay);
      }
    };
    bindTracks();
    const onAddTrack = () => {
      bindTracks();
      markReadyAndPlay();
    };
    activeScreenStream.addEventListener('addtrack', onAddTrack);
    return () => {
      window.clearInterval(aspectCheckTimer);
      el.removeEventListener('loadedmetadata', markReadyAndPlay);
      el.removeEventListener('loadeddata', markReadyAndPlay);
      el.removeEventListener('canplay', markReadyAndPlay);
      el.removeEventListener('playing', markReadyAndPlay);
      el.removeEventListener('resize', markReadyAndPlay);
      activeScreenStream.removeEventListener('addtrack', onAddTrack);
      for (const track of attachedTracks) {
        track.removeEventListener('unmute', markReadyAndPlay);
      }
    };
  }, [activeScreenStream, isLocalScreenSharing, screenRevision]);

  useEffect(() => {
    const el = screenVideoRef.current as (HTMLVideoElement & { setSinkId?: (id: string) => Promise<void> }) | null;
    if (!el || isLocalScreenSharing || typeof el.setSinkId !== 'function') return;
    el.setSinkId(selectedSpeakerId || '').catch(() => undefined);
  }, [selectedSpeakerId, isLocalScreenSharing, activeScreenStream]);

  useEffect(() => {
    if (!audioMenuOpen) return;
    const updatePos = () => {
      const btn = audioCaretBtnRef.current;
      if (!btn) return;
      const rect = btn.getBoundingClientRect();
      const menuW = Math.min(300, window.innerWidth - 24);
      const left = Math.max(12, Math.min(rect.left - 44, window.innerWidth - menuW - 12));
      const bottom = Math.max(68, window.innerHeight - rect.top + 14);
      setAudioMenuPos({ left, bottom });
    };
    updatePos();

    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (
        audioMenuRef.current?.contains(target) ||
        audioCaretBtnRef.current?.contains(target)
      ) {
        return;
      }
      setAudioMenuOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setAudioMenuOpen(false);
    };
    window.addEventListener('resize', updatePos);
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('resize', updatePos);
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [audioMenuOpen]);

  useEffect(() => {
    if (!sharedDocument) {
      setFileMenuOpen(false);
    }
  }, [sharedDocument]);

  useEffect(() => {
    if (!fileMenuOpen) return;
    const updatePos = () => {
      const btn = fileMenuBtnRef.current;
      if (!btn) return;
      const rect = btn.getBoundingClientRect();
      const menuWidth = 272;
      const maxLeft = Math.max(8, window.innerWidth - menuWidth - 8);
      setFileMenuPos({
        top: Math.min(window.innerHeight - 160, rect.bottom + 6),
        left: Math.max(8, Math.min(maxLeft, rect.left)),
      });
    };
    updatePos();

    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (
        fileMenuRef.current?.contains(target) ||
        fileMenuBtnRef.current?.contains(target)
      ) {
        return;
      }
      setFileMenuOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setFileMenuOpen(false);
    };
    window.addEventListener('resize', updatePos);
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('resize', updatePos);
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [fileMenuOpen]);

  const handleToggleAudioMenu = () => {
    setAudioMenuOpen((prev) => {
      const next = !prev;
      if (next) {
        void onRefreshDevices?.();
      }
      return next;
    });
  };

  const handleTestSpeaker = async () => {
    if (testingSpeaker) return;
    setTestingSpeaker(true);
    try {
      const blob = createSpeakerTestWavBlob();
      const url = URL.createObjectURL(blob);
      const audio = new Audio(url) as HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> };
      if (selectedSpeakerId && typeof audio.setSinkId === 'function') {
        await audio.setSinkId(selectedSpeakerId).catch(() => undefined);
      }
      audio.onended = () => {
        URL.revokeObjectURL(url);
        setTestingSpeaker(false);
      };
      audio.onerror = () => {
        URL.revokeObjectURL(url);
        setTestingSpeaker(false);
      };
      await audio.play();
    } catch {
      setTestingSpeaker(false);
    }
  };

  useEffect(() => {
    const onFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  const toggleFullscreen = async () => {
    try {
      if (!document.fullscreenElement && rootRef.current) {
        await rootRef.current.requestFullscreen();
      } else if (document.fullscreenElement) {
        await document.exitFullscreen();
      }
    } catch {
      // ignore if fullscreen blocked in iframe
    }
  };

  const localParticipant: Participant = participants.find((p) => p.id === localPeerId) ?? {
    id: localPeerId,
    name: localName,
    camOn,
    micOn,
    screenSharing: isLocalScreenSharing,
    joinedAt: Date.now(),
  };

  const remoteParticipants = participants.filter((p) => p.id !== localPeerId);
  const allTiles = [
    {
      participant: {
        ...localParticipant,
        camOn,
        micOn,
        screenSharing: isLocalScreenSharing,
        handRaised,
        networkQuality: localNetworkQuality,
      },
      stream: localStream,
      iceConnectionState: undefined as RTCIceConnectionState | undefined,
      isLocal: true,
    },
    ...remoteParticipants.map((p) => ({
      participant: p,
      stream: remoteStreams.get(p.id) ?? null,
      iceConnectionState: peerConnectionStates?.get(p.id),
      isLocal: false,
    })),
  ];

  const handleCopyInvite = async () => {
    const url = buildInviteUrl({ roomCode, title: meetingTitle, scheduledAt, scheduledEndAt });
    const text = formatInviteMessage({
      title: meetingTitle,
      roomCode,
      scheduledAt,
      scheduledEndAt,
      password: roomPassword,
      url,
      lang,
    });
    try {
      await navigator.clipboard.writeText(text);
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 2000);
    } catch {
      // ignore
    }
  };

  const handleStartFullShare = async (withAudio: boolean) => {
    setShareError(null);
    try {
      await onStartFullScreenShare(withAudio);
      setShareModalOpen(false);
    } catch (err) {
      setShareError(err instanceof Error ? err.message : tr(lang, 'Izin berbagi layar dibatalkan.', 'Screen share permission cancelled.'));
    }
  };

  const handleCaptureSnapshot = async () => {
    setShareError(null);
    try {
      await onCaptureScreenSnapshot();
      setShareModalOpen(false);
    } catch (err) {
      setShareError(err instanceof Error ? err.message : tr(lang, 'Gagal mengambil tangkapan layar.', 'Failed to capture screenshot.'));
    }
  };

  const handleUploadSnapshot = async (file: File) => {
    setShareError(null);
    try {
      await onUploadSnapshotFile(file);
      setShareModalOpen(false);
    } catch (err) {
      setShareError(err instanceof Error ? err.message : tr(lang, 'Gagal mengunggah gambar atau screenshot.', 'Failed to upload image or screenshot.'));
    }
  };

  const handleUploadDocument = async (file: File, onProgress?: (status: string) => void) => {
    setShareError(null);
    try {
      await onUploadDocumentFile(file, onProgress);
      setShareModalOpen(false);
    } catch (err) {
      setShareError(err instanceof Error ? err.message : tr(lang, 'Gagal memproses file dokumen (PDF/Word/Excel/PPT/HTML).', 'Failed to process document file (PDF/Word/Excel/PPT/HTML).'));
    }
  };

  const handleStageAddStroke = (stroke: AnnotationStroke) => {
    if (isPresenter) {
      onAddAnnotationStroke(stroke);
    } else {
      setViewerAnnotations((prev) => (prev.some((s) => s.id === stroke.id) ? prev : [...prev, stroke]));
    }
  };

  const handleStageRemoveStroke = (strokeId: string) => {
    if (isPresenter) {
      onRemoveAnnotationStroke(strokeId);
    } else {
      setViewerAnnotations((prev) => prev.filter((s) => s.id !== strokeId));
    }
  };

  const handleStageClearAnnotations = (scopeKey: string) => {
    if (isPresenter) {
      onClearAnnotations(scopeKey);
    } else {
      setViewerAnnotations((prev) => prev.filter((s) => s.scopeKey !== scopeKey));
    }
  };

  const handleUndoMyStroke = () => {
    for (let i = editableScopedAnnotations.length - 1; i >= 0; i--) {
      if (editableScopedAnnotations[i].senderId === localPeerId) {
        handleStageRemoveStroke(editableScopedAnnotations[i].id);
        return;
      }
    }
    if (editableScopedAnnotations.length > 0) {
      handleStageRemoveStroke(editableScopedAnnotations[editableScopedAnnotations.length - 1].id);
    }
  };

  const handleToggleRecord = async () => {
    if (isRecording) {
      onStopRecording();
      setSideTab('recordings');
    } else {
      await onStartRecording();
    }
  };

  const toggleSideTab = (tab: SidePanelTab) => {
    setSideTab((prev) => (prev === tab ? 'none' : tab));
  };

  const updateActiveViewport = (rawViewport: Partial<PresentationViewport>, immediate = false) => {
    if (isPresenter) {
      onChangePresentationViewport(rawViewport, immediate);
    } else {
      setViewerViewport(clampPresentationViewport(rawViewport));
    }
  };

  const handleZoomStep = (delta: number) => {
    const nextScale = Math.round(Math.min(3, Math.max(1, displayedViewport.scale + delta)) * 100) / 100;
    updateActiveViewport(
      clampPresentationViewport({
        scale: nextScale,
        offsetX: displayedViewport.offsetX,
        offsetY: displayedViewport.offsetY,
      }),
      true,
    );
  };

  const handleZoomReset = () => {
    setPanMode(false);
    if (isPresenter) {
      onChangePresentationViewport(DEFAULT_PRESENTATION_VIEWPORT, true);
    } else {
      setViewerViewport(presentationViewport.scale > 1.001 ? DEFAULT_PRESENTATION_VIEWPORT : null);
    }
  };

  const canDragPan = displayedViewport.scale > 1.001 && (panMode || !annotateOpen);

  const handleStagePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!canDragPan) return;
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    e.preventDefault();
    panDragRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      origOffsetX: displayedViewport.offsetX,
      origOffsetY: displayedViewport.offsetY,
    };
    setIsDraggingPan(true);
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // ignore
    }
  };

  const handleStagePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = panDragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    const baseW = Math.max(120, fittedWidth || stageBoxSize.width || 640);
    const baseH = Math.max(120, fittedHeight || stageBoxSize.height || 480);
    const dx = (e.clientX - drag.startX) / baseW;
    const dy = (e.clientY - drag.startY) / baseH;
    updateActiveViewport(
      {
        scale: displayedViewport.scale,
        offsetX: drag.origOffsetX + dx,
        offsetY: drag.origOffsetY + dy,
      },
      false,
    );
  };

  const handleStagePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = panDragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    panDragRef.current = null;
    setIsDraggingPan(false);
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // ignore
    }
    const baseW = Math.max(120, fittedWidth || stageBoxSize.width || 640);
    const baseH = Math.max(120, fittedHeight || stageBoxSize.height || 480);
    const dx = (e.clientX - drag.startX) / baseW;
    const dy = (e.clientY - drag.startY) / baseH;
    updateActiveViewport(
      {
        scale: displayedViewport.scale,
        offsetX: drag.origOffsetX + dx,
        offsetY: drag.origOffsetY + dy,
      },
      true,
    );
  };

  // Determine featured tile in Speaker / Pinned mode
  const speakerFeaturedTile =
    (pinnedPeerId ? allTiles.find((t) => t.participant.id === pinnedPeerId) : null) ??
    (viewMode === 'speaker' ? allTiles[allTiles.length - 1] ?? allTiles[0] : null);

  const remainingTiles = speakerFeaturedTile
    ? allTiles.filter((t) => t.participant.id !== speakerFeaturedTile.participant.id)
    : allTiles;

  const pageSize = ultraLowRam ? 4 : 6;
  const totalPages = Math.ceil(allTiles.length / pageSize);
  const safePage = Math.min(gridPage, Math.max(0, totalPages - 1));
  const visibleTiles = allTiles.slice(safePage * pageSize, (safePage + 1) * pageSize);

  // Presentation & Speaker strip pagination (3 on 2GB RAM laptops, 5 normally)
  const stripPageSize = ultraLowRam ? 3 : 5;
  const stripTotalPages = Math.ceil(allTiles.length / stripPageSize);
  const safeStripPage = Math.min(stripPage, Math.max(0, stripTotalPages - 1));
  const visibleStripTiles = allTiles.slice(safeStripPage * stripPageSize, (safeStripPage + 1) * stripPageSize);

  // Speaker thumbnail strip pagination (max 5 visible tiles)
  const remainingTotalPages = Math.ceil(remainingTiles.length / stripPageSize);
  const safeRemainingPage = Math.min(stripPage, Math.max(0, remainingTotalPages - 1));
  const visibleRemainingTiles = remainingTiles.slice(
    safeRemainingPage * stripPageSize,
    (safeRemainingPage + 1) * stripPageSize,
  );

  // Determine active visible participants on screen
  const visibleTileIds = new Set<string>(
    hasPresentation
      ? visibleStripTiles.map((t) => t.participant.id)
      : speakerFeaturedTile
        ? [speakerFeaturedTile.participant.id, ...visibleRemainingTiles.map((t) => t.participant.id)]
        : visibleTiles.map((t) => t.participant.id),
  );

  const visibleTileIdsKey = Array.from(visibleTileIds).sort().join(',');
  useEffect(() => {
    onVisiblePeersChange?.(visibleTileIdsKey ? visibleTileIdsKey.split(',') : []);
  }, [visibleTileIdsKey, onVisiblePeersChange]);

  // Keep ALL remote participants' audio in persistent dedicated <audio> sinks so layout/pin/cam changes never drop audio
  const remoteAudioTiles = allTiles.filter((tile) => !tile.isLocal && Boolean(tile.stream));

  const activeGridColsCount = visibleTiles.length;
  const gridColsClass =
    activeGridColsCount <= 1
      ? 'grid-cols-1 max-w-5xl mx-auto'
      : activeGridColsCount === 2
        ? 'grid-cols-1 landscape:grid-cols-2 md:grid-cols-2'
        : activeGridColsCount <= 4
          ? 'grid-cols-2'
          : activeGridColsCount <= 6
            ? 'grid-cols-2 landscape:grid-cols-3 lg:grid-cols-3'
            : activeGridColsCount <= 8
              ? 'grid-cols-2 landscape:grid-cols-4 md:grid-cols-3 lg:grid-cols-4'
              : 'grid-cols-2 landscape:grid-cols-5 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5';

  const hasBottomNotices = Boolean(
    signalUnstable || recorderError || autoStoppedNotice || hostModerationNotice,
  );

  return (
    <div ref={rootRef} className="flex-1 min-h-0 w-full bg-[#F8FAFC] dark:bg-[#09090B] text-slate-900 dark:text-slate-100 flex flex-col overflow-hidden select-none">


      {/* Top Header */}
      <header className="h-12 short-landscape:h-10 px-3 pl-[max(0.75rem,env(safe-area-inset-left))] pr-[max(0.75rem,env(safe-area-inset-right))] bg-white dark:bg-zinc-950 border-b border-slate-200 dark:border-zinc-800 flex items-center justify-between gap-3 shrink-0 relative z-20">
        {/* Top-left: Zii You! Logo + Meeting Info Shield + Live Recording Chip */}
        <div className="flex items-center gap-2 min-w-0">
          <ZiiYouLogo className="w-6 h-6 short-landscape:w-5 short-landscape:h-5 shrink-0" showWordmark size="sm" />
          <div className="relative">
            <button
              type="button"
              onClick={() => setInfoOpen((v) => !v)}
              title={tr(lang, 'Info Rapat', 'Meeting Info')}
              className="h-7 px-2.5 rounded-md bg-slate-100 dark:bg-zinc-900 hover:bg-slate-200 dark:hover:bg-zinc-800 border border-slate-200 dark:border-zinc-700 text-xs text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5 transition-colors cursor-pointer"
            >
              <ShieldCheck className="w-3.5 h-3.5 text-[#10B981]" />
              <span className="font-mono text-[11px] font-medium max-w-[140px] truncate">{roomCode}</span>
              {(roomHasPassword || Boolean(roomPassword?.trim())) && (
                <Lock className="w-3 h-3 text-amber-500 shrink-0" aria-label={tr(lang, 'Ruangan berpassword', 'Password protected room')} />
              )}
            </button>

            {infoOpen && (
              <div className="absolute left-0 top-9 w-76 rounded-xl bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 p-4 shadow-xl space-y-3 z-40">
                <div className="space-y-1.5">
                  <p className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                    {meetingTitle?.trim() || `${getActiveBrandName()} ${tr(lang, 'Rapat', 'Meeting')}`}
                  </p>
                  {scheduledAt && scheduledAt > 0 && (
                    <p className="text-[11px] font-medium text-[#6D5CE7] dark:text-[#A598FF] flex items-center gap-1.5">
                      <Calendar className="w-3 h-3 shrink-0" />
                      <span>{formatScheduleRange(scheduledAt, scheduledEndAt, lang)}</span>
                    </p>
                  )}
                  {scheduledAutoEndAt && scheduledAutoEndAt > 0 && (
                    <p className="text-[11px] text-amber-700 dark:text-amber-300">
                      {tr(lang, 'Batas tutup otomatis:', 'Auto-close limit:')}{' '}
                      <span className="font-medium tabular-nums">
                        {new Date(scheduledAutoEndAt).toLocaleTimeString(getDateLocale(lang), {
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                      </span>
                    </p>
                  )}
                  <p className="text-[11px] text-slate-500 dark:text-zinc-400">
                    {tr(lang, 'Nama Ruangan:', 'Room Name:')} <span className="font-mono font-medium text-slate-800 dark:text-slate-200">{roomCode}</span>
                  </p>
                  <p className="text-[11px] text-slate-500 dark:text-zinc-400">
                    {tr(lang, 'Keamanan:', 'Security:')}{' '}
                    <span className="font-medium text-slate-800 dark:text-slate-200">
                      {roomHasPassword || roomPassword?.trim() ? tr(lang, 'Dilindungi Password', 'Password Protected') : tr(lang, 'Tanpa Password', 'No Password')}
                    </span>
                  </p>
                  <p className="text-[11px] text-slate-500 dark:text-zinc-400">
                    {tr(lang, 'Peserta aktif:', 'Active participants:')} <span className="tabular-nums font-medium text-slate-800 dark:text-slate-200">{allTiles.length}</span>
                  </p>

                </div>
                <button
                  type="button"
                  onClick={handleCopyInvite}
                  className="w-full h-8 px-3 rounded-lg bg-[#6D5CE7] hover:bg-[#5B46E5] text-xs font-medium text-white inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                >
                  {copiedLink ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                  <span>{copiedLink ? tr(lang, 'Undangan Disalin', 'Invite Copied') : tr(lang, 'Salin Info & Link Undangan', 'Copy Invite Info & Link')}</span>
                </button>


              </div>
            )}
          </div>

          {isRecording && (
            <div className="h-7 px-2.5 rounded-md bg-red-50 dark:bg-red-950/60 border border-red-200 dark:border-red-800 inline-flex items-center gap-2 text-xs text-red-700 dark:text-red-300">
              <span className="w-2 h-2 rounded-full bg-[#EF4444] animate-pulse" aria-hidden="true" />
              <span className="text-[11px] font-semibold">Recording</span>
              <span className="font-mono text-[11px] tabular-nums text-red-700 dark:text-red-300">
                {formatDuration(recordingElapsedSec)}
              </span>
              <button
                type="button"
                onClick={handleToggleRecord}
                title={tr(lang, 'Hentikan Rekaman', 'Stop Recording')}
                className="ml-0.5 text-[#EF4444] hover:text-red-700 dark:hover:text-red-300 cursor-pointer"
              >
                <Square className="w-3 h-3 fill-current" />
              </button>
            </div>
          )}

          {connectionState !== 'connected' && (
            <span className="text-[11px] font-medium text-amber-600 dark:text-amber-400 whitespace-nowrap">
              {connectionState === 'connecting' ? tr(lang, 'Menghubungkan...', 'Connecting...') : tr(lang, 'Menghubungkan ulang...', 'Reconnecting...')}
            </span>
          )}

          {(audioPlaybackBlocked || sinkAudioBlocked) && (
            <button
              type="button"
              onClick={() => {
                setSinkAudioBlocked(false);
                onUnlockAudio?.();
              }}
              className="h-7 px-2.5 rounded-md bg-amber-500 hover:bg-amber-600 text-white text-[11px] font-semibold inline-flex items-center gap-1.5 shadow-xs animate-pulse cursor-pointer whitespace-nowrap"
            >
              <Volume2 className="w-3.5 h-3.5 shrink-0" />
              <span>{tr(lang, 'Aktifkan Suara', 'Enable Audio')}</span>
            </button>
          )}
        </div>

        {/* Top-right: View Switcher + Fullscreen */}
        <div className="flex items-center gap-1.5 shrink-0">
          {appDownloadsConfig?.enabled && (
            <button
              type="button"
              onClick={onOpenDownloadModal}
              title={tr(lang, 'Download Aplikasi (.exe / .apk)', 'Download App (.exe / .apk)')}
              className="h-7 px-2 rounded-md border border-[#0D9488]/30 bg-teal-50 dark:bg-teal-950/60 hover:bg-teal-100 dark:hover:bg-teal-900/60 text-[11px] font-semibold text-[#0D9488] dark:text-[#2DD4BF] inline-flex items-center gap-1 transition-colors cursor-pointer shrink-0"
            >
              <Download className="w-3 h-3" />
              <span className="hidden sm:inline">{tr(lang, 'Download', 'Download')}</span>
            </button>
          )}

          {!hasPresentation && (
            <button
              type="button"
              onClick={() => {
                setPinnedPeerId(null);
                setViewMode((v) => (v === 'gallery' ? 'speaker' : 'gallery'));
              }}
              className="h-7 px-2.5 rounded-md bg-slate-100 dark:bg-zinc-900 hover:bg-slate-200 dark:hover:bg-zinc-800 border border-slate-200 dark:border-zinc-700 text-xs font-medium text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
            >
              {viewMode === 'gallery' ? (
                <>
                  <RectangleHorizontal className="w-3.5 h-3.5 text-[#6D5CE7] dark:text-[#A598FF]" />
                  <span>{tr(lang, 'Pembicara', 'Speaker')}</span>
                </>
              ) : (
                <>
                  <LayoutGrid className="w-3.5 h-3.5 text-[#6D5CE7] dark:text-[#A598FF]" />
                  <span>{tr(lang, 'Galeri', 'Gallery')}</span>
                </>
              )}
            </button>
          )}

          <button
            type="button"
            onClick={toggleFullscreen}
            title={isFullscreen ? tr(lang, 'Keluar Layar Penuh', 'Exit Fullscreen') : tr(lang, 'Layar Penuh', 'Fullscreen')}
            className="h-7 w-7 rounded-md bg-blue-50 dark:bg-blue-950/60 hover:bg-blue-100 dark:hover:bg-blue-900/70 border border-blue-300 dark:border-blue-700 text-blue-600 dark:text-blue-400 inline-flex items-center justify-center transition-colors cursor-pointer"
          >
            {isFullscreen ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
          </button>
        </div>
      </header>

      {/* Main Content Viewport + Side Panel */}
      <div className="flex-1 min-h-0 flex overflow-hidden">
        <div className="relative flex-1 min-w-0 min-h-0 flex flex-col overflow-hidden">
          <main
            className={`flex-1 min-w-0 min-h-0 px-2.5 sm:px-4 pl-[max(0.625rem,env(safe-area-inset-left))] pr-[max(0.625rem,env(safe-area-inset-right))] ${
              isFullscreen ? 'pt-3 sm:pt-5' : 'pt-2.5 sm:pt-4'
            } ${
              hasPresentation ? 'pb-1.5 sm:pb-2.5 short-landscape:pb-1' : 'pb-2 sm:pb-3 short-landscape:pb-1.5'
            } short-landscape:pt-1.5 flex flex-col gap-1.5 sm:gap-2 overflow-hidden`}
          >

          {hasPresentation ? (
            /* Adaptive Presentation Layout: Side-by-Side (Kiri-Kanan for portrait) or Top-Bottom (Atas-Bawah for landscape) */
            <div
              className={`flex-1 min-h-0 flex gap-1.5 sm:gap-2 ${
                effectiveLayout === 'side-by-side' ? 'flex-row' : 'flex-col'
              }`}
            >
              {/* Top Horizontal Participant Filmstrip when Atas-Bawah (capped at 5 tiles per page) */}
              {effectiveLayout === 'top-bottom' && (
                <div className="h-[78px] sm:h-24 short-landscape:h-14 shrink-0 flex items-center justify-start sm:justify-center gap-1.5 sm:gap-2 px-0.5">
                  {stripTotalPages > 1 && (
                    <button
                      type="button"
                      disabled={safeStripPage <= 0}
                      onClick={() => setStripPage((p) => Math.max(0, p - 1))}
                      aria-label={tr(lang, 'Halaman peserta sebelumnya', 'Previous participants page')}
                      className="h-9 w-6 sm:w-7 rounded-md bg-white dark:bg-zinc-900 hover:bg-slate-100 dark:hover:bg-zinc-800 disabled:opacity-30 text-slate-700 dark:text-slate-200 flex items-center justify-center shrink-0 cursor-pointer border border-slate-200 dark:border-zinc-700 shadow-xs"
                    >
                      <ChevronLeft className="w-4 h-4" />
                    </button>
                  )}
                  <div className="h-full flex items-stretch gap-1.5 sm:gap-2 overflow-hidden">
                    {visibleStripTiles.map((tile) => (
                      <div key={tile.participant.id} className="w-28 sm:w-40 lg:w-44 short-landscape:w-24 h-full shrink-0">
                        <VideoTile
                          name={tile.participant.name}
                          stream={tile.stream}
                          camOn={tile.participant.camOn}
                          micOn={tile.participant.micOn}
                          screenSharing={tile.participant.screenSharing}
                          handRaised={Boolean(tile.participant.handRaised)}
                          networkQuality={tile.participant.networkQuality}
                          isLocal={tile.isLocal}
                          mirrorSelfView={mirrorSelfView}
                          mediaRevision={tile.isLocal ? mediaRevision : 0}
                          audioOutputId={selectedSpeakerId}
                          iceConnectionState={tile.iceConnectionState}
                          muteVideoAudio={!tile.isLocal}
                          compact
                          lang={lang}
                        />
                      </div>
                    ))}
                  </div>
                  {stripTotalPages > 1 && (
                    <button
                      type="button"
                      disabled={safeStripPage >= stripTotalPages - 1}
                      onClick={() => setStripPage((p) => Math.min(stripTotalPages - 1, p + 1))}
                      aria-label={tr(lang, 'Halaman peserta berikutnya', 'Next participants page')}
                      className="h-9 w-6 sm:w-7 rounded-md bg-white dark:bg-zinc-900 hover:bg-slate-100 dark:hover:bg-zinc-800 disabled:opacity-30 text-slate-700 dark:text-slate-200 flex items-center justify-center shrink-0 cursor-pointer border border-slate-200 dark:border-zinc-700 shadow-xs"
                    >
                      <ChevronRight className="w-4 h-4" />
                    </button>
                  )}
                  {stripTotalPages > 1 && (
                    <span className="text-[10px] sm:text-xs text-slate-500 dark:text-zinc-400 font-mono shrink-0 hidden sm:inline-block">
                      {safeStripPage + 1}/{stripTotalPages}
                    </span>
                  )}
                </div>
              )}

              {/* Large Presentation Stage (fits cleanly alongside mobile portrait strip without overflowing) */}
              <div className="flex-1 min-w-0 min-h-0 rounded-xl bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 shadow-xs flex flex-col overflow-hidden">
                <div className="h-9 px-2 sm:px-3 bg-slate-50 dark:bg-zinc-950 border-b border-slate-200 dark:border-zinc-800 flex items-center justify-between gap-2 shrink-0 overflow-x-auto">
                  <div className="text-xs text-slate-600 dark:text-zinc-300 truncate min-w-0">
                    {activeScreenStream || relayedScreen ? (
                      <span>
                        {tr(lang, 'Layar', 'Screen')} <strong className="text-slate-900 dark:text-slate-100">{activeScreenOwnerName}</strong>
                      </span>
                    ) : sharedDocument ? (
                      <span>
                        <strong className="text-slate-900 dark:text-slate-100">{sharedDocument.title}</strong>
                        <span className="text-slate-500 dark:text-zinc-400"> · {tr(lang, 'oleh', 'by')} {sharedDocument.senderName}</span>
                      </span>
                    ) : (
                      <span>
                        {tr(lang, 'Tangkapan layar', 'Screenshot')} <strong className="text-slate-900 dark:text-slate-100">{sharedSnapshot?.senderName}</strong>
                        {sharedSnapshot?.title ? ` · ${sharedSnapshot.title}` : ''}
                      </span>
                    )}
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    {/* Document page navigation & File switcher (up to 3 open files) */}
                    {sharedDocument && !activeScreenStream && !relayedScreen && (
                      <>
                        {isDocPresenter ? (
                          <div className="inline-flex items-center rounded-md bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-700">
                            <button
                              type="button"
                              disabled={sharedDocument.currentPage <= 0}
                              onClick={() =>
                                onChangeDocumentPage(sharedDocument.id, Math.max(0, sharedDocument.currentPage - 1))
                              }
                              title={tr(lang, 'Halaman sebelumnya', 'Previous page')}
                              className="h-6 w-6 flex items-center justify-center text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-zinc-800 disabled:opacity-35 cursor-pointer"
                            >
                              <ChevronLeft className="w-3.5 h-3.5" />
                            </button>
                            <span className="px-1.5 text-[11px] font-medium text-slate-800 dark:text-slate-200 tabular-nums whitespace-nowrap">
                              {sharedDocument.currentPage + 1} / {sharedDocument.totalPages}
                            </span>
                            <button
                              type="button"
                              disabled={sharedDocument.currentPage >= sharedDocument.totalPages - 1}
                              onClick={() =>
                                onChangeDocumentPage(
                                  sharedDocument.id,
                                  Math.min(sharedDocument.totalPages - 1, sharedDocument.currentPage + 1),
                                )
                              }
                              title={tr(lang, 'Halaman berikutnya', 'Next page')}
                              className="h-6 w-6 flex items-center justify-center text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-zinc-800 disabled:opacity-35 cursor-pointer"
                            >
                              <ChevronRight className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        ) : (
                          <span
                            title={tr(lang, 'Hanya penyaji yang dapat memindahkan halaman', 'Only the presenter can change pages')}
                            className="h-6 px-2 inline-flex items-center rounded-md bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-700 text-[11px] font-medium text-slate-600 dark:text-zinc-300 tabular-nums whitespace-nowrap"
                          >
                            {tr(lang, 'Hal.', 'Pg.')} {sharedDocument.currentPage + 1} / {sharedDocument.totalPages}
                          </span>
                        )}

                        <button
                          ref={fileMenuBtnRef}
                          type="button"
                          onClick={() => {
                            if (fileMenuOpen) {
                              setFileMenuOpen(false);
                              return;
                            }
                            const rect = fileMenuBtnRef.current?.getBoundingClientRect();
                            if (rect) {
                              const menuWidth = 272;
                              const maxLeft = Math.max(8, window.innerWidth - menuWidth - 8);
                              setFileMenuPos({
                                top: Math.min(window.innerHeight - 160, rect.bottom + 6),
                                left: Math.max(8, Math.min(maxLeft, rect.left)),
                              });
                            }
                            setFileMenuOpen(true);
                          }}
                          title={tr(lang, 'Daftar file yang dibuka (maks. 3)', 'Open files list (max 3)')}
                          aria-expanded={fileMenuOpen}
                          aria-haspopup="menu"
                          className={`h-6 px-2 rounded-md border text-[11px] font-medium inline-flex items-center gap-1 transition-colors whitespace-nowrap cursor-pointer ${
                            fileMenuOpen
                              ? 'bg-[#6D5CE7] border-[#6D5CE7] text-white'
                              : 'bg-white dark:bg-zinc-900 hover:bg-slate-100 dark:hover:bg-zinc-800 border-slate-200 dark:border-zinc-700 text-slate-700 dark:text-slate-200'
                          }`}
                        >
                          <FileText className="w-3 h-3 shrink-0" />
                          <span>File</span>
                          <span
                            className={`text-[10px] tabular-nums ${
                              fileMenuOpen ? 'text-white/85' : 'text-slate-400 dark:text-zinc-400'
                            }`}
                          >
                            ({Math.max(1, sharedDocuments.length || 1)}/3)
                          </span>
                          <ChevronDown className={`w-3 h-3 transition-transform ${fileMenuOpen ? 'rotate-180' : ''}`} />
                        </button>
                      </>
                    )}

                    {/* Zoom & Pan controls: presenter syncs to room, non-presenter affects own screen only */}
                    <div
                      className="inline-flex items-center rounded-md bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-700"
                      title={
                        isPresenter
                          ? tr(lang, 'Zoom & geser tampil untuk semua peserta', 'Zoom & pan syncs for all participants')
                          : tr(lang, 'Zoom & geser hanya tampil di layar Anda sendiri', 'Zoom & pan applies to your screen only')
                      }
                    >
                      <button
                        type="button"
                        disabled={displayedViewport.scale <= 1.001}
                        onClick={() => handleZoomStep(-0.25)}
                        title={tr(lang, 'Perkecil tampilan', 'Zoom out')}
                        className="h-6 w-6 flex items-center justify-center text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-zinc-800 disabled:opacity-35 cursor-pointer"
                      >
                        <ZoomOut className="w-3.5 h-3.5" />
                      </button>
                      <span className="px-1.5 text-[11px] font-medium text-slate-800 dark:text-slate-200 tabular-nums whitespace-nowrap">
                        {Math.round(displayedViewport.scale * 100)}%
                      </span>
                      <button
                        type="button"
                        disabled={displayedViewport.scale >= 3}
                        onClick={() => handleZoomStep(0.25)}
                        title={tr(lang, 'Perbesar tampilan', 'Zoom in')}
                        className="h-6 w-6 flex items-center justify-center text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-zinc-800 disabled:opacity-35 cursor-pointer"
                      >
                        <ZoomIn className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        disabled={displayedViewport.scale <= 1.001}
                        onClick={() => {
                          setPanMode((prev) => {
                            const next = !prev;
                            if (next) setAnnotateOpen(false);
                            return next;
                          });
                        }}
                        title={tr(lang, 'Geser area tampilan', 'Pan view')}
                        className={`h-6 px-1.5 inline-flex items-center gap-1 text-[11px] font-medium border-l border-slate-200 dark:border-zinc-700 transition-colors disabled:opacity-35 whitespace-nowrap cursor-pointer ${
                          panMode && displayedViewport.scale > 1.001
                            ? 'bg-[#6D5CE7] text-white'
                            : 'text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-zinc-800'
                        }`}
                      >
                        <Hand className="w-3 h-3" />
                        <span className="hidden md:inline">{tr(lang, 'Geser', 'Pan')}</span>
                      </button>
                      {(displayedViewport.scale > 1.001 || (!isPresenter && viewerViewport !== null)) && (
                        <button
                          type="button"
                          onClick={handleZoomReset}
                          title={tr(lang, 'Reset zoom', 'Reset zoom')}
                          className="h-6 px-1.5 inline-flex items-center gap-1 text-[11px] text-slate-600 dark:text-zinc-300 hover:bg-slate-100 dark:hover:bg-zinc-800 border-l border-slate-200 dark:border-zinc-700 whitespace-nowrap cursor-pointer"
                        >
                          <RotateCcw className="w-3 h-3" />
                        </button>
                      )}
                    </div>

                    {/* Position switcher: shows current participant strip placement with split-box icon */}
                    <button
                      type="button"
                      onClick={() => {
                        const nextLayout: PresentationLayoutMode =
                          effectiveLayout === 'side-by-side' ? 'top-bottom' : 'side-by-side';
                        if (isPresenter) {
                          onChangePresentationLayout(nextLayout);
                        } else {
                          setViewerLayout(nextLayout);
                        }
                      }}
                      title={
                        effectiveLayout === 'top-bottom'
                          ? tr(lang, 'Posisi peserta di atas — klik untuk pindah ke samping kanan', 'Participants on top — click to move to right side')
                          : tr(lang, 'Posisi peserta di kanan — klik untuk pindah ke atas', 'Participants on right — click to move to top')
                      }
                      aria-label={tr(lang, 'Ubah posisi peserta', 'Change participant position')}
                      className="h-6 px-2 rounded-md bg-white dark:bg-zinc-900 hover:bg-slate-100 dark:hover:bg-zinc-800 border border-slate-200 dark:border-zinc-700 text-[11px] font-medium text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5 transition-colors whitespace-nowrap cursor-pointer"
                    >
                      {effectiveLayout === 'top-bottom' ? (
                        <svg className="w-3.5 h-3.5 shrink-0" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                          <rect x="1.75" y="2.25" width="12.5" height="11.5" rx="1.5" stroke="currentColor" strokeWidth="1.4" />
                          <path d="M2.25 3.75C2.25 3.06 2.81 2.5 3.5 2.5H12.5C13.19 2.5 13.75 3.06 13.75 3.75V7.6H2.25V3.75Z" fill="currentColor" />
                          <line x1="1.75" y1="7.6" x2="14.25" y2="7.6" stroke="currentColor" strokeWidth="1.2" />
                        </svg>
                      ) : (
                        <svg className="w-3.5 h-3.5 shrink-0" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                          <rect x="1.75" y="2.25" width="12.5" height="11.5" rx="1.5" stroke="currentColor" strokeWidth="1.4" />
                          <path d="M8.4 2.5H12.5C13.19 2.5 13.75 3.06 13.75 3.75V12.25C13.75 12.94 13.19 13.5 12.5 13.5H8.4V2.5Z" fill="currentColor" />
                          <line x1="8.4" y1="2.25" x2="8.4" y2="13.75" stroke="currentColor" strokeWidth="1.2" />
                        </svg>
                      )}
                      <span className="hidden sm:inline">{tr(lang, 'Posisi', 'Position')}</span>
                    </button>

                    {/* Coret-coret / Annotate toggle */}
                    <button
                      type="button"
                      onClick={() =>
                        setAnnotateOpen((v) => {
                          const next = !v;
                          if (next) setPanMode(false);
                          return next;
                        })
                      }
                      title={tr(lang, 'Coret-coret di atas tampilan ini', 'Annotate on this presentation')}
                      className={`h-6 px-2.5 rounded-md text-[11px] font-medium inline-flex items-center gap-1 border transition-colors whitespace-nowrap cursor-pointer ${
                        annotateOpen
                          ? 'bg-[#6D5CE7] border-[#6D5CE7] text-white'
                          : 'bg-white dark:bg-zinc-900 hover:bg-slate-100 dark:hover:bg-zinc-800 border-slate-200 dark:border-zinc-700 text-slate-700 dark:text-slate-200'
                      }`}
                    >
                      <Pencil className="w-3 h-3" />
                      <span className="hidden sm:inline">{annotateOpen ? tr(lang, 'Tutup Coret', 'Close Draw') : tr(lang, 'Coret-coret', 'Annotate')}</span>
                      <span className="sm:hidden">{tr(lang, 'Coret', 'Draw')}</span>
                    </button>

                    {sharedSnapshot && !activeScreenStream && !relayedScreen && !sharedDocument && (
                      <>
                        <a
                          href={sharedSnapshot.dataUrl}
                          download={`tangkapan-${roomCode}.jpg`}
                          className="h-6 px-2 rounded-md bg-white dark:bg-zinc-900 hover:bg-slate-100 dark:hover:bg-zinc-800 border border-slate-200 dark:border-zinc-700 text-[11px] font-medium text-slate-700 dark:text-slate-200 inline-flex items-center gap-1 transition-colors whitespace-nowrap"
                        >
                          <Download className="w-3 h-3" />
                          <span className="hidden sm:inline">{tr(lang, 'Simpan', 'Save')}</span>
                        </a>
                        {(isPresenter || isHostOrCreator) && (
                          <button
                            type="button"
                            onClick={onClearSnapshot}
                            className="h-6 px-2.5 rounded-md bg-[#DC2626] hover:bg-[#B91C1C] text-[11px] font-medium text-white transition-colors whitespace-nowrap cursor-pointer"
                          >
                            Stop Share
                          </button>
                        )}
                      </>
                    )}

                    {sharedDocument && !activeScreenStream && !relayedScreen && (isPresenter || isHostOrCreator) && (
                      <button
                        type="button"
                        onClick={() => onClearDocument()}
                        className="h-6 px-2.5 rounded-md bg-[#DC2626] hover:bg-[#B91C1C] text-[11px] font-medium text-white transition-colors whitespace-nowrap cursor-pointer"
                      >
                        Stop Share
                      </button>
                    )}

                    {isLocalScreenSharing && (
                      <button
                        type="button"
                        onClick={onStopFullScreenShare}
                        className="h-6 px-2.5 rounded-md bg-[#DC2626] hover:bg-[#B91C1C] text-[11px] font-medium text-white transition-colors whitespace-nowrap cursor-pointer"
                      >
                        Stop Share
                      </button>
                    )}
                  </div>
                </div>

                {/* Live Annotation Toolbar */}
                {annotateOpen && (
                  <div className="px-2.5 py-1.5 bg-slate-50 dark:bg-zinc-950 border-b border-slate-200 dark:border-zinc-800 flex items-center justify-between gap-2 overflow-x-auto shrink-0">
                    <div className="flex items-center gap-1 shrink-0">
                      {(
                        [
                          { id: 'pen', label: tr(lang, 'Pena', 'Pen'), icon: Pencil },
                          { id: 'highlighter', label: tr(lang, 'Stabilo', 'Highlighter'), icon: Highlighter },
                          { id: 'arrow', label: tr(lang, 'Panah', 'Arrow'), icon: ArrowUpRight },
                          { id: 'rect', label: tr(lang, 'Kotak', 'Box'), icon: Square },
                          { id: 'eraser', label: tr(lang, 'Hapus', 'Eraser'), icon: Eraser },
                        ] as const
                      ).map((item) => {
                        const Icon = item.icon;
                        const active = annotateTool === item.id;
                        return (
                          <button
                            key={item.id}
                            type="button"
                            onClick={() => setAnnotateTool(item.id)}
                            className={`h-7 px-2 rounded-md text-[11px] font-medium inline-flex items-center gap-1 border transition-colors cursor-pointer whitespace-nowrap ${
                              active
                                ? 'bg-[#6D5CE7] border-[#6D5CE7] text-white'
                                : 'bg-white dark:bg-zinc-900 hover:bg-slate-100 dark:hover:bg-zinc-800 border-slate-200 dark:border-zinc-700 text-slate-700 dark:text-slate-200'
                            }`}
                          >
                            <Icon className="w-3.5 h-3.5" />
                            <span className="hidden sm:inline">{item.label}</span>
                          </button>
                        );
                      })}
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      {['#EF4444', '#6D5CE7', '#10B981', '#FACC15', '#0F172A'].map((c) => (
                        <button
                          key={c}
                          type="button"
                          aria-label={`${tr(lang, 'Warna', 'Color')} ${c}`}
                          onClick={() => {
                            setAnnotateColor(c);
                            if (annotateTool === 'eraser') setAnnotateTool('pen');
                          }}
                          className={`w-5 h-5 rounded-full border transition-transform cursor-pointer ${
                            annotateColor === c && annotateTool !== 'eraser'
                              ? 'border-white scale-115 ring-2 ring-[#6D5CE7]'
                              : 'border-slate-300 dark:border-zinc-600'
                          }`}
                          style={{ backgroundColor: c }}
                        />
                      ))}

                      <div className="w-px h-4 bg-slate-300 dark:bg-zinc-700 mx-0.5" />

                      {!isPresenter && (
                        <span className="hidden lg:inline text-[10px] font-medium text-slate-500 dark:text-zinc-400 whitespace-nowrap mr-1">
                          {tr(lang, 'Hanya di layar Anda', 'Visible only on your screen')}
                        </span>
                      )}

                      <button
                        type="button"
                        disabled={editableScopedAnnotations.length === 0}
                        onClick={handleUndoMyStroke}
                        title={tr(lang, 'Undo coretan terakhir', 'Undo last stroke')}
                        className="h-7 px-2 rounded-md bg-white dark:bg-zinc-900 hover:bg-slate-100 dark:hover:bg-zinc-800 border border-slate-200 dark:border-zinc-700 disabled:opacity-35 text-[11px] text-slate-700 dark:text-slate-200 inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
                      >
                        <Undo2 className="w-3.5 h-3.5" />
                        <span className="hidden sm:inline">Undo</span>
                      </button>

                      <button
                        type="button"
                        disabled={editableScopedAnnotations.length === 0 || !activeScopeKey}
                        onClick={() => activeScopeKey && handleStageClearAnnotations(activeScopeKey)}
                        title={tr(lang, 'Bersihkan semua coretan', 'Clear all annotations')}
                        className="h-7 px-2 rounded-md bg-white dark:bg-zinc-900 hover:bg-red-50 dark:hover:bg-red-950/60 border border-slate-200 dark:border-zinc-700 disabled:opacity-35 text-[11px] text-red-600 dark:text-red-400 inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span className="hidden sm:inline">{tr(lang, 'Bersihkan', 'Clear')}</span>
                      </button>
                    </div>
                  </div>
                )}

                <div
                  ref={stageContainerRef}
                  onPointerDown={handleStagePointerDown}
                  onPointerMove={handleStagePointerMove}
                  onPointerUp={handleStagePointerUp}
                  onPointerCancel={handleStagePointerUp}
                  className={`relative flex-1 min-h-0 bg-slate-900 overflow-hidden ${
                    canDragPan
                      ? isDraggingPan
                        ? 'cursor-grabbing touch-none'
                        : 'cursor-grab touch-none'
                      : ''
                  }`}
                >
                  <div className="absolute inset-0 flex items-center justify-center p-1 overflow-hidden">
                    <div
                      className="relative max-w-full max-h-full flex items-center justify-center will-change-transform"
                      style={{
                        ...(fittedWidth > 0 && fittedHeight > 0
                          ? { width: `${fittedWidth}px`, height: `${fittedHeight}px` }
                          : { width: '100%', height: '100%' }),
                        transform:
                          displayedViewport.scale > 1.001
                            ? `translate(${displayedViewport.offsetX * 100}%, ${displayedViewport.offsetY * 100}%) scale(${displayedViewport.scale})`
                            : undefined,
                        transformOrigin: 'center center',
                      }}
                    >
                      {activeScreenStream ? (
                        <>
                          <video
                            ref={screenVideoRef}
                            autoPlay
                            playsInline
                            muted={isLocalScreenSharing}
                            className="w-full h-full object-contain block pointer-events-none"
                          />
                          {!screenVideoReady && (
                            <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/50 text-xs text-neutral-300">
                              {tr(lang, 'Memuat tampilan layar...', 'Loading shared screen...')}
                            </div>
                          )}
                        </>
                      ) : relayedScreen ? (
                        <img
                          src={relayedScreen.dataUrl}
                          alt={`${tr(lang, 'Layar', 'Screen')} ${relayedScreen.senderName}`}
                          draggable={false}
                          className="w-full h-full object-contain block pointer-events-none select-none"
                        />
                      ) : activeDocPageUrl ? (
                        <img
                          key={activeDocPageUrl}
                          src={activeDocPageUrl}
                          alt={`${sharedDocument?.title || tr(lang, 'Dokumen', 'Document')} ${tr(lang, 'halaman', 'page')} ${(sharedDocument?.currentPage ?? 0) + 1}`}
                          draggable={false}
                          className="w-full h-full object-contain block rounded bg-white pointer-events-none"
                        />
                      ) : (
                        sharedSnapshot && (
                          <img
                            src={sharedSnapshot.dataUrl}
                            alt={sharedSnapshot.title || tr(lang, 'Tangkapan layar bersama', 'Shared screenshot')}
                            referrerPolicy="no-referrer"
                            draggable={false}
                            onLoad={(e) => {
                              const img = e.currentTarget;
                              if (img.naturalWidth > 0 && img.naturalHeight > 0) {
                                setSnapshotAspectRatio(img.naturalWidth / img.naturalHeight);
                              }
                            }}
                            className="w-full h-full object-contain block rounded pointer-events-none"
                          />
                        )
                      )}

                      {activeScopeKey && (
                        <AnnotationLayer
                          strokes={displayedScopedAnnotations}
                          erasableStrokes={editableScopedAnnotations}
                          scopeKey={activeScopeKey}
                          localPeerId={localPeerId}
                          localName={localName}
                          drawingEnabled={annotateOpen}
                          tool={annotateTool}
                          color={annotateColor}
                          strokeWidth={annotateTool === 'highlighter' ? 6 : 4}
                          zoomScale={displayedViewport.scale}
                          onAddStroke={handleStageAddStroke}
                          onRemoveStroke={handleStageRemoveStroke}
                        />
                      )}
                    </div>
                  </div>
                </div>
              </div>

              {/* Right Vertical Portrait Participant Column when Kiri-Kanan (capped at 5 tiles per page) */}
              {effectiveLayout === 'side-by-side' && (
                <div className="w-[88px] sm:w-44 lg:w-52 shrink-0 min-h-0 flex flex-col items-center gap-1 sm:gap-2 py-0.5">
                  {stripTotalPages > 1 && (
                    <div className="w-full flex items-center justify-between px-1 shrink-0">
                      <button
                        type="button"
                        disabled={safeStripPage <= 0}
                        onClick={() => setStripPage((p) => Math.max(0, p - 1))}
                        aria-label={tr(lang, 'Peserta atas', 'Previous participants')}
                        className="h-6 flex-1 rounded-md bg-white dark:bg-zinc-900 hover:bg-slate-100 dark:hover:bg-zinc-800 disabled:opacity-30 text-slate-700 dark:text-slate-200 flex items-center justify-center cursor-pointer border border-slate-200 dark:border-zinc-700 mr-1 shadow-xs"
                      >
                        <ChevronUp className="w-3.5 h-3.5" />
                      </button>
                      <span className="text-[10px] text-slate-500 dark:text-zinc-400 font-mono px-1">
                        {safeStripPage + 1}/{stripTotalPages}
                      </span>
                      <button
                        type="button"
                        disabled={safeStripPage >= stripTotalPages - 1}
                        onClick={() => setStripPage((p) => Math.min(stripTotalPages - 1, p + 1))}
                        aria-label={tr(lang, 'Peserta bawah', 'Next participants')}
                        className="h-6 flex-1 rounded-md bg-white dark:bg-zinc-900 hover:bg-slate-100 dark:hover:bg-zinc-800 disabled:opacity-30 text-slate-700 dark:text-slate-200 flex items-center justify-center cursor-pointer border border-slate-200 dark:border-zinc-700 ml-1 shadow-xs"
                      >
                        <ChevronDown className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  )}
                  <div className="w-full flex-1 min-h-0 flex flex-col gap-1.5 sm:gap-2 overflow-y-auto overflow-x-hidden">
                    {visibleStripTiles.map((tile) => (
                      <div key={tile.participant.id} className="w-full aspect-[4/3] sm:aspect-video shrink-0">
                        <VideoTile
                          name={tile.participant.name}
                          stream={tile.stream}
                          camOn={tile.participant.camOn}
                          micOn={tile.participant.micOn}
                          screenSharing={tile.participant.screenSharing}
                          handRaised={Boolean(tile.participant.handRaised)}
                          networkQuality={tile.participant.networkQuality}
                          isLocal={tile.isLocal}
                          mirrorSelfView={mirrorSelfView}
                          forcedAspect={tile.isLocal && isPcDevice ? cameraAspect : undefined}
                          mediaRevision={tile.isLocal ? mediaRevision : 0}
                          audioOutputId={selectedSpeakerId}
                          muteVideoAudio={!tile.isLocal}
                          compact
                          lang={lang}
                        />
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          ) : speakerFeaturedTile ? (
            /* Speaker / Pinned View: Top thumbnail strip + Large active stage */
            <div className="flex-1 min-h-0 flex flex-col gap-2 short-landscape:gap-1.5">
              {remainingTiles.length > 0 && (
                <div className="h-24 sm:h-28 short-landscape:h-16 shrink-0 flex items-center justify-start sm:justify-center gap-2 px-0.5">
                  {remainingTotalPages > 1 && (
                    <button
                      type="button"
                      disabled={safeRemainingPage <= 0}
                      onClick={() => setStripPage((p) => Math.max(0, p - 1))}
                      aria-label={tr(lang, 'Peserta sebelumnya', 'Previous participants')}
                      className="h-10 w-6 sm:w-7 rounded-md bg-white dark:bg-zinc-900 hover:bg-slate-100 dark:hover:bg-zinc-800 disabled:opacity-30 text-slate-700 dark:text-slate-200 flex items-center justify-center shrink-0 cursor-pointer border border-slate-200 dark:border-zinc-700 shadow-xs"
                    >
                      <ChevronLeft className="w-4 h-4" />
                    </button>
                  )}
                  <div className="h-full flex items-stretch gap-2 overflow-hidden">
                    {visibleRemainingTiles.map((tile) => (
                      <div key={tile.participant.id} className="w-32 sm:w-44 lg:w-48 short-landscape:w-28 h-full shrink-0">
                        <VideoTile
                          name={tile.participant.name}
                          stream={tile.stream}
                          camOn={tile.participant.camOn}
                          micOn={tile.participant.micOn}
                          screenSharing={tile.participant.screenSharing}
                          handRaised={Boolean(tile.participant.handRaised)}
                          networkQuality={tile.participant.networkQuality}
                          isLocal={tile.isLocal}
                          mirrorSelfView={mirrorSelfView}
                          forcedAspect={tile.isLocal && isPcDevice ? cameraAspect : undefined}
                          mediaRevision={tile.isLocal ? mediaRevision : 0}
                          audioOutputId={selectedSpeakerId}
                          iceConnectionState={tile.iceConnectionState}
                          muteVideoAudio={!tile.isLocal}
                          onTogglePin={() => setPinnedPeerId(tile.participant.id)}
                          compact
                          lang={lang}
                        />
                      </div>
                    ))}
                  </div>
                  {remainingTotalPages > 1 && (
                    <button
                      type="button"
                      disabled={safeRemainingPage >= remainingTotalPages - 1}
                      onClick={() => setStripPage((p) => Math.min(remainingTotalPages - 1, p + 1))}
                      aria-label={tr(lang, 'Peserta berikutnya', 'Next participants')}
                      className="h-10 w-6 sm:w-7 rounded-md bg-white dark:bg-zinc-900 hover:bg-slate-100 dark:hover:bg-zinc-800 disabled:opacity-30 text-slate-700 dark:text-slate-200 flex items-center justify-center shrink-0 cursor-pointer border border-slate-200 dark:border-zinc-700 shadow-xs"
                    >
                      <ChevronRight className="w-4 h-4" />
                    </button>
                  )}
                  {remainingTotalPages > 1 && (
                    <span className="text-[10px] sm:text-xs text-slate-500 dark:text-zinc-400 font-mono shrink-0 hidden sm:inline-block">
                      {safeRemainingPage + 1}/{remainingTotalPages}
                    </span>
                  )}
                </div>
              )}

              <div className="flex-1 min-h-0">
                <VideoTile
                  name={speakerFeaturedTile.participant.name}
                  stream={speakerFeaturedTile.stream}
                  camOn={speakerFeaturedTile.participant.camOn}
                  micOn={speakerFeaturedTile.participant.micOn}
                  screenSharing={speakerFeaturedTile.participant.screenSharing}
                  handRaised={Boolean(speakerFeaturedTile.participant.handRaised)}
                  networkQuality={speakerFeaturedTile.participant.networkQuality}
                  isLocal={speakerFeaturedTile.isLocal}
                  mirrorSelfView={mirrorSelfView}
                  forcedAspect={speakerFeaturedTile.isLocal && isPcDevice ? cameraAspect : undefined}
                  mediaRevision={speakerFeaturedTile.isLocal ? mediaRevision : 0}
                  audioOutputId={selectedSpeakerId}
                  iceConnectionState={speakerFeaturedTile.iceConnectionState}
                  muteVideoAudio={!speakerFeaturedTile.isLocal}
                  pinned={Boolean(pinnedPeerId)}
                  onTogglePin={pinnedPeerId ? () => setPinnedPeerId(null) : undefined}
                  raiseNameTag
                  lang={lang}
                />
              </div>
            </div>
          ) : (
            /* Gallery Grid with Pagination */
            <div className="flex-1 min-h-0 w-full flex flex-col gap-2">
              <div className={`flex-1 min-h-0 w-full grid gap-2.5 auto-rows-fr ${gridColsClass}`}>
                {visibleTiles.map((tile, idx) => {
                  const isBottomRow =
                    activeGridColsCount <= 2
                      ? activeGridColsCount === 1 || idx === 1
                      : activeGridColsCount <= 4
                        ? idx >= 2
                        : idx >= Math.floor(activeGridColsCount / 2);
                  return (
                    <VideoTile
                      key={tile.participant.id}
                      name={tile.participant.name}
                      stream={tile.stream}
                      camOn={tile.participant.camOn}
                      micOn={tile.participant.micOn}
                      screenSharing={tile.participant.screenSharing}
                      handRaised={Boolean(tile.participant.handRaised)}
                      networkQuality={tile.participant.networkQuality}
                      isLocal={tile.isLocal}
                      mirrorSelfView={mirrorSelfView}
                      forcedAspect={tile.isLocal && isPcDevice ? cameraAspect : undefined}
                      mediaRevision={tile.isLocal ? mediaRevision : 0}
                      audioOutputId={selectedSpeakerId}
                      iceConnectionState={tile.iceConnectionState}
                      muteVideoAudio={!tile.isLocal}
                      raiseNameTag={isBottomRow}
                      lang={lang}
                      onTogglePin={
                        allTiles.length > 1 ? () => setPinnedPeerId(tile.participant.id) : undefined
                      }
                    />
                  );
                })}
              </div>
              {totalPages > 1 && (
                <div
                  className={`flex items-center justify-center gap-3 shrink-0 py-1.5 bg-white dark:bg-zinc-900 rounded-lg border border-slate-200 dark:border-zinc-800 px-3 shadow-xs ${
                    !hasBottomNotices ? 'mb-[76px] sm:mb-[92px] short-landscape:mb-10' : ''
                  }`}
                >
                  <button
                    type="button"
                    disabled={safePage <= 0}
                    onClick={() => setGridPage((p) => Math.max(0, p - 1))}
                    className="h-6 px-2.5 rounded bg-slate-100 dark:bg-zinc-800 hover:bg-slate-200 dark:hover:bg-zinc-700 disabled:opacity-35 text-xs font-medium text-slate-700 dark:text-slate-200 cursor-pointer"
                  >
                    ‹ {tr(lang, 'Sebelumnya', 'Previous')}
                  </button>
                  <span className="text-xs text-slate-600 dark:text-zinc-300 tabular-nums font-medium">
                    {tr(lang, 'Halaman', 'Page')} {safePage + 1} {tr(lang, 'dari', 'of')} {totalPages} ({allTiles.length} {tr(lang, 'peserta', 'participants')})
                  </span>
                  <button
                    type="button"
                    disabled={safePage >= totalPages - 1}
                    onClick={() => setGridPage((p) => Math.min(totalPages - 1, p + 1))}
                    className="h-6 px-2.5 rounded bg-slate-100 dark:bg-zinc-800 hover:bg-slate-200 dark:hover:bg-zinc-700 disabled:opacity-35 text-xs font-medium text-slate-700 dark:text-slate-200 cursor-pointer"
                  >
                    {tr(lang, 'Berikutnya', 'Next')} ›
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Status & Notice Banners positioned cleanly below the camera screen */}
          {hasBottomNotices && (
            <div
              className={`shrink-0 flex flex-col items-center gap-1.5 pt-0.5 ${
                !hasPresentation ? 'pb-[78px] sm:pb-[92px] short-landscape:pb-11' : ''
              }`}
            >
              {signalUnstable && (
                <div className="mx-auto px-3.5 py-1.5 rounded-full bg-amber-50 dark:bg-amber-950/70 border border-amber-300 dark:border-amber-800 text-xs font-medium text-amber-800 dark:text-amber-300 flex items-center gap-2 max-w-xl shrink-0 shadow-xs">
                  <AlertTriangle className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0" />
                  <span className="truncate">{tr(lang, 'Internet sedang tidak stabil', 'Internet connection is unstable')}</span>
                </div>
              )}

              {autoStoppedNotice && (
                <div className="mx-auto px-3.5 py-1.5 rounded-lg bg-amber-50 dark:bg-amber-950/70 border border-amber-300 dark:border-amber-800 text-xs text-amber-900 dark:text-amber-200 flex items-center gap-2 max-w-xl shrink-0 shadow-xs">
                  <span className="truncate">{autoStoppedNotice}</span>
                  {onClearAutoStoppedNotice && (
                    <button
                      type="button"
                      onClick={onClearAutoStoppedNotice}
                      className="text-[11px] font-semibold text-amber-800 dark:text-amber-300 hover:underline shrink-0 cursor-pointer"
                    >
                      {tr(lang, 'Tutup', 'Close')}
                    </button>
                  )}
                </div>
              )}

              {hostModerationNotice && (
                <div className="mx-auto px-3.5 py-1.5 rounded-lg bg-violet-50 dark:bg-violet-950/70 border border-violet-300 dark:border-violet-800 text-xs text-violet-900 dark:text-violet-200 flex items-center gap-2 max-w-xl shrink-0 shadow-xs">
                  <span className="truncate">{hostModerationNotice}</span>
                  {onClearHostModerationNotice && (
                    <button
                      type="button"
                      onClick={onClearHostModerationNotice}
                      className="text-[11px] font-semibold text-[#6D5CE7] dark:text-[#A598FF] hover:underline shrink-0 cursor-pointer"
                    >
                      {tr(lang, 'Tutup', 'Close')}
                    </button>
                  )}
                </div>
              )}

              {recorderError && (
                <div className="mx-auto px-3.5 py-1.5 rounded-lg bg-red-50 dark:bg-red-950/70 border border-red-200 dark:border-red-800 text-xs text-red-700 dark:text-red-300 shrink-0">
                  {recorderError}
                </div>
              )}
            </div>
          )}

          {/* Persistent Audio Sinks for ALL remote participants (no display:none so Safari/mobile never suspend audio) */}
          <div className="sr-only pointer-events-none" aria-hidden="true">
            {remoteAudioTiles.map((tile) => (
              <OffscreenAudioSink
                key={tile.participant.id}
                stream={tile.stream}
                muted={!tile.participant.micOn}
                audioOutputId={selectedSpeakerId}
                onPlaybackBlocked={setSinkAudioBlocked}
              />
            ))}
          </div>
          </main>

          {/* Subtle bottom reveal trigger bar shown during screen share when bottom dock is auto-hidden */}
          {useBottomScreenShareDock && !dockRevealed && (
            <div
              onMouseEnter={() => {
                dockHoveredRef.current = true;
                clearDockHideTimer();
                setDockRevealed(true);
              }}
              onClick={() => {
                dockHoveredRef.current = false;
                setDockRevealed(true);
                scheduleDockHide(3200);
              }}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  setDockRevealed(true);
                  scheduleDockHide(3200);
                }
              }}
              aria-label={tr(lang, 'Tampilkan bilah kontrol', 'Show control bar')}
              title={tr(lang, 'Arahkan kursor atau klik untuk membuka kontrol', 'Hover or click to reveal controls')}
              className="absolute inset-x-0 bottom-0 h-9 z-30 flex items-end justify-center pb-2 cursor-pointer group"
            >
              <span className="w-20 h-1.5 rounded-full bg-slate-500/55 dark:bg-zinc-400/55 group-hover:bg-[#6D5CE7] group-hover:w-24 transition-all duration-200 shadow-xs" />
            </div>
          )}

          {/* Floating IG-style Pill Dock: stays at BOTTOM; slides down & auto-hides during screen share, slides back up on activity */}
          <div
            className={`pointer-events-none absolute inset-x-0 z-30 px-2 sm:px-4 pl-[max(0.5rem,env(safe-area-inset-left))] pr-[max(0.5rem,env(safe-area-inset-right))] bottom-4 sm:bottom-6 short-landscape:bottom-2 flex flex-col justify-center items-center gap-1.5 transition-all duration-300 ease-out ${
              useBottomScreenShareDock && !dockRevealed
                ? 'translate-y-[calc(100%+2rem)] opacity-0'
                : 'translate-y-0 opacity-100'
            }`}
          >
            {/* Zoom-style sharing status bar directly ABOVE the bottom pill bar, ONLY for the person actively sharing */}
            {useBottomScreenShareDock && isPresenter && (
              <div
                onMouseEnter={() => {
                  dockHoveredRef.current = true;
                  clearDockHideTimer();
                  setDockRevealed(true);
                }}
                onMouseLeave={() => {
                  dockHoveredRef.current = false;
                  scheduleDockHide(700);
                }}
                className={`${
                  !dockRevealed ? 'pointer-events-none' : 'pointer-events-auto'
                } flex items-center rounded-lg overflow-hidden border border-slate-200/90 dark:border-zinc-700 shadow-md`}
              >
                <div className="h-7 px-3 bg-[#10B981] text-white text-xs font-medium flex items-center gap-1.5 whitespace-nowrap">
                  <MonitorUp className="w-3.5 h-3.5" />
                  <span>
                    {isLocalScreenSharing || relayedScreen?.senderId === localPeerId
                      ? tr(lang, 'Anda sedang berbagi layar', 'You are sharing your screen')
                      : sharedDocument
                        ? `${tr(lang, 'Anda membagikan', 'You are sharing')} ${sharedDocument.title}`
                        : tr(lang, 'Anda membagikan tangkapan layar', 'You are sharing a screenshot')}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={
                    isLocalScreenSharing || relayedScreen?.senderId === localPeerId
                      ? onStopFullScreenShare
                      : sharedDocument
                        ? () => onClearDocument()
                        : onClearSnapshot
                  }
                  className="h-7 px-3 bg-[#DC2626] hover:bg-[#B91C1C] text-white text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer"
                >
                  Stop Share
                </button>
              </div>
            )}

            <footer
              onMouseEnter={() => {
                dockHoveredRef.current = true;
                clearDockHideTimer();
                setDockRevealed(true);
              }}
              onMouseLeave={() => {
                dockHoveredRef.current = false;
                scheduleDockHide(700);
              }}
              onPointerDown={(e) => {
                if (e.pointerType !== 'mouse' && useBottomScreenShareDock) {
                  dockHoveredRef.current = false;
                  setDockRevealed(true);
                  scheduleDockHide(3200);
                }
              }}
              className={`${
                useBottomScreenShareDock && !dockRevealed ? 'pointer-events-none' : 'pointer-events-auto'
              } max-w-[calc(100%-1rem)] rounded-full ${
                ultraLowRam ? 'bg-white dark:bg-zinc-900' : 'bg-white/95 dark:bg-zinc-900/95 backdrop-blur-md'
              } border-[1.5px] border-slate-400/75 dark:border-zinc-700 ring-1 ring-slate-300/60 dark:ring-zinc-800/80 shadow-[0_12px_32px_rgba(15,23,42,0.14)] px-2 sm:px-3 py-1.5 short-landscape:py-1 flex items-center gap-0.5 sm:gap-1 overflow-x-auto touch-pan-x`}
            >
          {/* Left: Audio & Video */}
          <div className="flex items-center gap-0.5 sm:gap-1 shrink-0">
            <div className="inline-flex items-center shrink-0">
              <button
                type="button"
                onClick={onToggleMic}
                className={`min-w-[54px] sm:min-w-[62px] h-12 sm:h-[52px] short-landscape:h-8 short-landscape:min-w-0 short-landscape:flex-row short-landscape:px-2.5 short-landscape:gap-1.5 pl-2.5 pr-1.5 rounded-l-full flex flex-col items-center justify-center gap-0.5 transition-colors cursor-pointer shrink-0 ${
                  micOn ? 'hover:bg-slate-100 dark:hover:bg-zinc-800' : 'bg-red-50 dark:bg-red-950/60 hover:bg-red-100 dark:hover:bg-red-950/80'
                }`}
              >
                <div className="flex items-center gap-1">
                  {micOn ? (
                    <Mic className="w-[18px] h-[18px] short-landscape:w-4 short-landscape:h-4 text-slate-700 dark:text-slate-200" />
                  ) : (
                    <MicOff className="w-[18px] h-[18px] short-landscape:w-4 short-landscape:h-4 text-[#EF4444]" />
                  )}
                  {/* Live voice-level meter sized to mic icon: green when soft/normal, full purple-white on loud peaks */}
                  <div
                    aria-hidden="true"
                    className={`w-[5px] h-[18px] short-landscape:h-4 rounded-full overflow-hidden flex items-end p-[0.5px] border transition-colors ${
                      micOn
                        ? 'bg-slate-200/90 dark:bg-zinc-800 border-slate-300/70 dark:border-zinc-700'
                        : 'bg-red-100/80 dark:bg-red-950/70 border-red-200/80 dark:border-red-900 opacity-50'
                    }`}
                  >
                    <div
                      className={`w-full rounded-full transition-[height,background,box-shadow] duration-75 ${
                        micMeterLevel >= 0.72
                          ? 'bg-gradient-to-t from-[#6D5CE7] via-[#9D8DF1] to-white shadow-[0_0_6px_rgba(109,92,231,0.55)]'
                          : 'bg-gradient-to-t from-[#10B981] to-[#34D399]'
                      }`}
                      style={{ height: `${Math.round(micMeterLevel * 100)}%` }}
                    />
                  </div>
                </div>
                <span className={`text-[10px] sm:text-[11px] leading-none whitespace-nowrap ${micOn ? 'text-slate-600 dark:text-zinc-300' : 'text-[#EF4444] font-medium'}`}>
                  {micOn ? 'Mute' : 'Unmute'}
                </span>
              </button>

              <button
                ref={audioCaretBtnRef}
                type="button"
                onClick={handleToggleAudioMenu}
                aria-label={tr(lang, 'Pilih mikrofon dan speaker', 'Select microphone and speaker')}
                aria-expanded={audioMenuOpen}
                title={tr(lang, 'Pilih Mikrofon & Speaker', 'Select Microphone & Speaker')}
                className={`h-12 sm:h-[52px] short-landscape:h-8 w-5 sm:w-6 rounded-r-full flex items-center justify-center transition-colors cursor-pointer shrink-0 ${
                  audioMenuOpen
                    ? 'bg-violet-100 dark:bg-violet-950/70 text-[#6D5CE7] dark:text-[#A598FF]'
                    : micOn
                      ? 'hover:bg-slate-100 dark:hover:bg-zinc-800 text-slate-500 dark:text-zinc-400 hover:text-slate-800 dark:hover:text-slate-200'
                      : 'bg-red-50 dark:bg-red-950/60 hover:bg-red-100 dark:hover:bg-red-950/80 text-[#EF4444]'
                }`}
              >
                <ChevronUp
                  className={`w-3.5 h-3.5 transition-transform duration-150 ${
                    audioMenuOpen ? 'rotate-180' : ''
                  }`}
                />
              </button>
            </div>

            <button
              type="button"
              onClick={onToggleCam}
              className={`min-w-[60px] sm:min-w-[70px] h-12 sm:h-[52px] short-landscape:h-8 short-landscape:min-w-0 short-landscape:flex-row short-landscape:px-2.5 short-landscape:gap-1.5 px-2.5 rounded-full flex flex-col items-center justify-center gap-0.5 transition-colors cursor-pointer shrink-0 ${
                camOn ? 'hover:bg-slate-100 dark:hover:bg-zinc-800' : 'bg-red-50 dark:bg-red-950/60 hover:bg-red-100 dark:hover:bg-red-950/80'
              }`}
            >
              {camOn ? (
                <Video className="w-[18px] h-[18px] short-landscape:w-4 short-landscape:h-4 text-slate-700 dark:text-slate-200" />
              ) : (
                <VideoOff className="w-[18px] h-[18px] short-landscape:w-4 short-landscape:h-4 text-[#EF4444]" />
              )}
              <span className={`text-[10px] sm:text-[11px] leading-none whitespace-nowrap ${camOn ? 'text-slate-600 dark:text-zinc-300' : 'text-[#EF4444] font-medium'}`}>
                {camOn ? 'Stop Video' : 'Start Video'}
              </span>
            </button>

            <button
              type="button"
              onClick={() => setBgModalOpen(true)}
              title={tr(lang, 'Ubah latar belakang video', 'Change video background')}
              className={`min-w-[50px] sm:min-w-[58px] h-12 sm:h-[52px] short-landscape:h-8 short-landscape:min-w-0 short-landscape:flex-row short-landscape:px-2.5 short-landscape:gap-1.5 px-2.5 rounded-full flex flex-col items-center justify-center gap-0.5 transition-colors cursor-pointer shrink-0 ${
                bgMode !== 'none' ? 'bg-violet-100/90 dark:bg-violet-950/70 hover:bg-violet-100 dark:hover:bg-violet-950' : 'hover:bg-slate-100 dark:hover:bg-zinc-800'
              }`}
            >
              <Sparkles
                className={`w-[18px] h-[18px] short-landscape:w-4 short-landscape:h-4 ${
                  bgMode !== 'none' ? 'text-[#6D5CE7] dark:text-[#A598FF]' : 'text-slate-700 dark:text-slate-200'
                }`}
              />
              <span
                className={`text-[10px] sm:text-[11px] leading-none whitespace-nowrap ${
                  bgMode !== 'none' ? 'text-[#6D5CE7] dark:text-[#A598FF] font-medium' : 'text-slate-600 dark:text-zinc-300'
                }`}
              >
                {tr(lang, 'Latar', 'Bg')}
              </span>
            </button>
          </div>

          <div className="w-px h-7 short-landscape:h-5 bg-slate-200/80 dark:bg-zinc-700/80 mx-0.5 sm:mx-1 shrink-0" aria-hidden="true" />

          {/* Center: Participants, Chat, Green Share Screen, Record, Notes, Recordings */}
          <div className="flex items-center gap-0.5 sm:gap-1 shrink-0">
            <button
              type="button"
              onClick={() => toggleSideTab('participants')}
              className={`relative min-w-[54px] sm:min-w-[62px] h-12 sm:h-[52px] short-landscape:h-8 short-landscape:min-w-0 short-landscape:flex-row short-landscape:px-2.5 short-landscape:gap-1.5 px-2.5 rounded-full flex flex-col items-center justify-center gap-0.5 transition-colors cursor-pointer shrink-0 ${
                sideTab === 'participants' ? 'bg-violet-100/90 dark:bg-violet-950/70 text-[#6D5CE7] dark:text-[#A598FF]' : 'hover:bg-slate-100 dark:hover:bg-zinc-800 text-slate-700 dark:text-slate-200'
              }`}
            >
              <div className="relative">
                <Users className={`w-[18px] h-[18px] short-landscape:w-4 short-landscape:h-4 ${sideTab === 'participants' ? 'text-[#6D5CE7] dark:text-[#A598FF]' : 'text-slate-700 dark:text-slate-200'}`} />
                <span className="absolute -top-1.5 -right-2.5 short-landscape:static short-landscape:ml-1 text-[10px] font-semibold tabular-nums text-[#6D5CE7] dark:text-[#A598FF]">
                  {allTiles.length}
                </span>
              </div>
              <span className={`text-[10px] sm:text-[11px] leading-none whitespace-nowrap short-landscape:hidden ${sideTab === 'participants' ? 'text-[#6D5CE7] dark:text-[#A598FF] font-medium' : 'text-slate-600 dark:text-zinc-300'}`}>
                {tr(lang, 'Peserta', 'People')}
              </span>
            </button>

            <button
              type="button"
              onClick={() => toggleSideTab('chat')}
              className={`relative min-w-[54px] sm:min-w-[62px] h-12 sm:h-[52px] short-landscape:h-8 short-landscape:min-w-0 short-landscape:flex-row short-landscape:px-2.5 short-landscape:gap-1.5 px-2.5 rounded-full flex flex-col items-center justify-center gap-0.5 transition-colors cursor-pointer shrink-0 ${
                sideTab === 'chat' ? 'bg-violet-100/90 dark:bg-violet-950/70 text-[#6D5CE7] dark:text-[#A598FF]' : 'hover:bg-slate-100 dark:hover:bg-zinc-800 text-slate-700 dark:text-slate-200'
              }`}
            >
              <div className="relative">
                <MessageSquare className={`w-[18px] h-[18px] short-landscape:w-4 short-landscape:h-4 ${sideTab === 'chat' ? 'text-[#6D5CE7] dark:text-[#A598FF]' : 'text-slate-700 dark:text-slate-200'}`} />
                {messages.length > 0 && (
                  <span className="absolute -top-1.5 -right-2.5 text-[10px] font-semibold tabular-nums text-[#6D5CE7] dark:text-[#A598FF]">
                    {messages.length}
                  </span>
                )}
              </div>
              <span className={`text-[10px] sm:text-[11px] leading-none whitespace-nowrap short-landscape:hidden ${sideTab === 'chat' ? 'text-[#6D5CE7] dark:text-[#A598FF] font-medium' : 'text-slate-600 dark:text-zinc-300'}`}>
                {tr(lang, 'Obrolan', 'Chat')}
              </span>
            </button>

            {onToggleHandRaised && (
              <button
                type="button"
                onClick={onToggleHandRaised}
                title={handRaised ? tr(lang, 'Turunkan tangan', 'Lower hand') : tr(lang, 'Angkat tangan untuk bertanya', 'Raise hand')}
                className={`min-w-[54px] sm:min-w-[60px] h-12 sm:h-[52px] short-landscape:h-8 short-landscape:min-w-0 short-landscape:flex-row short-landscape:px-2.5 short-landscape:gap-1.5 px-2.5 rounded-full flex flex-col items-center justify-center gap-0.5 transition-colors cursor-pointer shrink-0 ${
                  handRaised ? 'bg-amber-100 dark:bg-amber-950/70 hover:bg-amber-200 dark:hover:bg-amber-950 text-amber-800 dark:text-amber-300' : 'hover:bg-slate-100 dark:hover:bg-zinc-800 text-slate-700 dark:text-slate-200'
                }`}
              >
                <Hand className={`w-[18px] h-[18px] short-landscape:w-4 short-landscape:h-4 ${handRaised ? 'text-amber-600 dark:text-amber-400' : 'text-slate-700 dark:text-slate-200'}`} />
                <span className={`text-[10px] sm:text-[11px] leading-none whitespace-nowrap short-landscape:hidden ${handRaised ? 'text-amber-800 dark:text-amber-300 font-semibold' : 'text-slate-600 dark:text-zinc-300'}`}>
                  {handRaised ? tr(lang, 'Turunkan', 'Lower') : tr(lang, 'Angkat', 'Raise')}
                </span>
              </button>
            )}

            {/* Teal-Green Share Screen pill */}
            <button
              type="button"
              onClick={() => {
                if (isLocalScreenSharing) {
                  onStopFullScreenShare();
                } else {
                  setShareError(null);
                  setShareModalOpen(true);
                }
              }}
              className={`min-w-[68px] sm:min-w-[78px] h-12 sm:h-[52px] short-landscape:h-8 short-landscape:min-w-0 short-landscape:flex-row short-landscape:px-3 short-landscape:gap-1.5 px-3 rounded-full border flex flex-col items-center justify-center gap-0.5 transition-colors cursor-pointer shrink-0 ${
                isLocalScreenSharing
                  ? 'bg-[#10B981] border-[#10B981] text-white'
                  : 'bg-teal-50 dark:bg-teal-950/60 hover:bg-teal-100 dark:hover:bg-teal-950 border-teal-200/80 dark:border-teal-800 text-[#0D9488] dark:text-teal-300'
              }`}
            >
              <MonitorUp
                className={`w-[18px] h-[18px] short-landscape:w-4 short-landscape:h-4 ${
                  isLocalScreenSharing ? 'text-white' : 'text-[#0D9488] dark:text-teal-400'
                }`}
              />
              <span
                className={`text-[10px] sm:text-[11px] leading-none font-semibold whitespace-nowrap ${
                  isLocalScreenSharing ? 'text-white' : 'text-[#0F766E] dark:text-teal-300'
                }`}
              >
                {isLocalScreenSharing ? 'Stop Share' : 'Share Screen'}
              </span>
            </button>

            <button
              type="button"
              onClick={handleToggleRecord}
              className={`min-w-[54px] sm:min-w-[62px] h-12 sm:h-[52px] short-landscape:h-8 short-landscape:min-w-0 short-landscape:flex-row short-landscape:px-2.5 short-landscape:gap-1.5 px-2.5 rounded-full flex flex-col items-center justify-center gap-0.5 transition-colors cursor-pointer shrink-0 ${
                isRecording ? 'bg-red-50 dark:bg-red-950/60 hover:bg-red-100 dark:hover:bg-red-950/80' : 'hover:bg-slate-100 dark:hover:bg-zinc-800'
              }`}
            >
              {isRecording ? (
                <Square className="w-[18px] h-[18px] short-landscape:w-4 short-landscape:h-4 text-[#EF4444] fill-current" />
              ) : (
                <CircleDot className="w-[18px] h-[18px] short-landscape:w-4 short-landscape:h-4 text-slate-700 dark:text-slate-200" />
              )}
              <span className={`text-[10px] sm:text-[11px] leading-none whitespace-nowrap ${isRecording ? 'text-[#EF4444] font-medium' : 'text-slate-600 dark:text-zinc-300 short-landscape:hidden'}`}>
                {isRecording ? formatDuration(recordingElapsedSec) : 'Record'}
              </span>
            </button>

            <button
              type="button"
              onClick={() => toggleSideTab('notes')}
              className={`min-w-[54px] sm:min-w-[60px] h-12 sm:h-[52px] short-landscape:h-8 short-landscape:min-w-0 short-landscape:flex-row short-landscape:px-2.5 short-landscape:gap-1.5 px-2.5 rounded-full flex flex-col items-center justify-center gap-0.5 transition-colors cursor-pointer shrink-0 ${
                sideTab === 'notes' ? 'bg-violet-100/90 dark:bg-violet-950/70 text-[#6D5CE7] dark:text-[#A598FF]' : 'hover:bg-slate-100 dark:hover:bg-zinc-800 text-slate-700 dark:text-slate-200'
              }`}
            >
              <div className="relative">
                <FileText className={`w-[18px] h-[18px] short-landscape:w-4 short-landscape:h-4 ${sideTab === 'notes' ? 'text-[#6D5CE7] dark:text-[#A598FF]' : 'text-slate-700 dark:text-slate-200'}`} />
                {notes.length > 0 && (
                  <span className="absolute -top-1.5 -right-2.5 text-[10px] font-semibold tabular-nums text-[#6D5CE7] dark:text-[#A598FF]">
                    {notes.length}
                  </span>
                )}
              </div>
              <span className={`text-[10px] sm:text-[11px] leading-none whitespace-nowrap short-landscape:hidden ${sideTab === 'notes' ? 'text-[#6D5CE7] dark:text-[#A598FF] font-medium' : 'text-slate-600 dark:text-zinc-300'}`}>
                {tr(lang, 'Catatan', 'Notes')}
              </span>
            </button>

            <button
              type="button"
              onClick={() => toggleSideTab('recordings')}
              className={`min-w-[56px] sm:min-w-[64px] h-12 sm:h-[52px] short-landscape:h-8 short-landscape:min-w-0 short-landscape:flex-row short-landscape:px-2.5 short-landscape:gap-1.5 px-2.5 rounded-full flex flex-col items-center justify-center gap-0.5 transition-colors cursor-pointer shrink-0 ${
                sideTab === 'recordings' ? 'bg-violet-100/90 dark:bg-violet-950/70 text-[#6D5CE7] dark:text-[#A598FF]' : 'hover:bg-slate-100 dark:hover:bg-zinc-800 text-slate-700 dark:text-slate-200'
              }`}
            >
              <div className="relative">
                <Film className={`w-[18px] h-[18px] short-landscape:w-4 short-landscape:h-4 ${sideTab === 'recordings' ? 'text-[#6D5CE7] dark:text-[#A598FF]' : 'text-slate-700 dark:text-slate-200'}`} />
                {recordings.length > 0 && (
                  <span className="absolute -top-1.5 -right-2.5 text-[10px] font-semibold tabular-nums text-[#6D5CE7] dark:text-[#A598FF]">
                    {recordings.length}
                  </span>
                )}
              </div>
              <span className={`text-[10px] sm:text-[11px] leading-none whitespace-nowrap short-landscape:hidden ${sideTab === 'recordings' ? 'text-[#6D5CE7] dark:text-[#A598FF] font-medium' : 'text-slate-600 dark:text-zinc-300'}`}>
                {tr(lang, 'Rekaman', 'Clips')}
              </span>
            </button>
          </div>

          <div className="w-px h-7 short-landscape:h-5 bg-slate-200/80 dark:bg-zinc-700/80 mx-0.5 sm:mx-1 shrink-0" aria-hidden="true" />

          {/* Right: Crimson End / Leave Pill Button */}
          <div className="flex items-center shrink-0 pr-0.5">
            <button
              type="button"
              onClick={() => {
                if (isHostOrCreator && onEndMeetingAll) {
                  setEndDialogOpen(true);
                  return;
                }
                if (document.fullscreenElement) {
                  document.exitFullscreen().catch(() => undefined);
                }
                onLeaveRoom();
              }}
              className="h-9 sm:h-10 short-landscape:h-8 px-4 sm:px-5 rounded-full bg-[#E02828] hover:bg-[#C81E1E] text-white text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer shadow-xs"
            >
              End
            </button>
          </div>
        </footer>
          </div>
        </div>

        <SidePanel
          activeTab={sideTab}
          onClose={() => setSideTab('none')}
          onSelectTab={setSideTab}
          roomCode={roomCode}
          meetingTitle={meetingTitle}
          scheduledAt={scheduledAt}
          scheduledEndAt={scheduledEndAt}
          roomPassword={roomPassword}
          participants={allTiles.map((t) => t.participant)}
          localPeerId={localPeerId}
          messages={messages}
          onSendMessage={onSendMessage}
          recordings={recordings}
          onDeleteRecording={onDeleteRecording}
          isSignedIn={isSignedIn}
          hasActiveMeetingDoc={hasActiveMeetingDoc}
          notes={notes}
          notesLoading={notesLoading}
          onAddNote={onAddNote}
          onDeleteNote={onDeleteNote}
          onSignIn={onSignIn}
          isHostOrCreator={isHostOrCreator}
          onRenameSelf={onRenameSelf}
          onHostControlParticipant={onHostControlParticipant}
          lang={lang}
        />
      </div>

      {/* Zoom-style Microphone & Speaker Selector Popover (anchored outside overflow-x-auto dock) */}
      {audioMenuOpen && (() => {
        const micDevices = devices.filter((d) => d.kind === 'audioinput');
        const speakerDevices = devices.filter((d) => d.kind === 'audiooutput');
        const supportsSinkId =
          typeof HTMLMediaElement !== 'undefined' &&
          'setSinkId' in HTMLMediaElement.prototype;

        return (
          <div
            ref={audioMenuRef}
            role="dialog"
            aria-label={tr(lang, 'Pengaturan Mikrofon dan Speaker', 'Microphone and Speaker Settings')}
            style={{
              left: `${audioMenuPos.left}px`,
              ...(typeof audioMenuPos.top === 'number'
                ? { top: `${audioMenuPos.top}px` }
                : { bottom: `${audioMenuPos.bottom ?? 88}px` }),
            }}
            className="fixed z-50 w-[min(300px,calc(100vw-1.5rem))] max-h-[min(65dvh,420px)] overflow-y-auto rounded-2xl bg-white dark:bg-zinc-900 border-[1.5px] border-slate-300 dark:border-zinc-700 shadow-[0_16px_40px_rgba(15,23,42,0.18)] py-2 text-xs text-slate-800 dark:text-slate-200"
          >
            <div className="px-3 py-1.5 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-zinc-400">
              <Mic className="w-3.5 h-3.5 text-[#6D5CE7] dark:text-[#A598FF]" />
              <span>{tr(lang, 'Pilih Mikrofon', 'Select Microphone')}</span>
            </div>

            <div className="px-1.5 space-y-0.5">
              {micDevices.length === 0 ? (
                <div className="px-2.5 py-1.5 text-slate-500 dark:text-zinc-400">{tr(lang, 'Mikrofon default perangkat', 'Default device microphone')}</div>
              ) : (
                micDevices.map((dev, idx) => {
                  const active = selectedMicId ? dev.deviceId === selectedMicId : idx === 0;
                  return (
                    <button
                      key={dev.deviceId || `mic-${idx}`}
                      type="button"
                      onClick={() => {
                        onSelectMic?.(dev.deviceId);
                        setAudioMenuOpen(false);
                      }}
                      className={`w-full px-2.5 py-1.5 rounded-lg text-left flex items-center gap-2 transition-colors cursor-pointer ${
                        active
                          ? 'bg-violet-50 dark:bg-violet-950/60 text-[#6D5CE7] dark:text-[#A598FF] font-semibold'
                          : 'hover:bg-slate-100 dark:hover:bg-zinc-800 text-slate-700 dark:text-slate-200'
                      }`}
                    >
                      <span className="w-4 shrink-0 flex items-center justify-center">
                        {active && <Check className="w-3.5 h-3.5 text-[#6D5CE7] dark:text-[#A598FF]" />}
                      </span>
                      <span className="truncate">{dev.label || `${tr(lang, 'Mikrofon', 'Microphone')} ${idx + 1}`}</span>
                    </button>
                  );
                })
              )}
            </div>

            <div className="my-2 border-t border-slate-200 dark:border-zinc-800" />

            <div className="px-3 py-1.5 flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-zinc-400">
                <Volume2 className="w-3.5 h-3.5 text-[#10B981]" />
                <span>{tr(lang, 'Pilih Speaker', 'Select Speaker')}</span>
              </div>
              <button
                type="button"
                onClick={handleTestSpeaker}
                disabled={testingSpeaker}
                className="text-[11px] font-medium text-[#6D5CE7] dark:text-[#A598FF] hover:underline disabled:opacity-50 cursor-pointer"
              >
                {testingSpeaker ? tr(lang, 'Memutar...', 'Playing...') : tr(lang, 'Tes Suara', 'Test Audio')}
              </button>
            </div>

            <div className="px-1.5 space-y-0.5">
              {!supportsSinkId || speakerDevices.length === 0 ? (
                <div className="px-2.5 py-1.5 text-slate-500 dark:text-zinc-400 flex items-center gap-2">
                  <Check className="w-3.5 h-3.5 text-[#10B981] shrink-0" />
                  <span>{tr(lang, 'Mengikuti speaker utama perangkat', 'Using default system speaker')}</span>
                </div>
              ) : (
                speakerDevices.map((dev, idx) => {
                  const active = selectedSpeakerId ? dev.deviceId === selectedSpeakerId : idx === 0;
                  return (
                    <button
                      key={dev.deviceId || `spk-${idx}`}
                      type="button"
                      onClick={() => {
                        onSelectSpeaker?.(dev.deviceId);
                        setAudioMenuOpen(false);
                      }}
                      className={`w-full px-2.5 py-1.5 rounded-lg text-left flex items-center gap-2 transition-colors cursor-pointer ${
                        active
                          ? 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 font-semibold'
                          : 'hover:bg-slate-100 dark:hover:bg-zinc-800 text-slate-700 dark:text-slate-200'
                      }`}
                    >
                      <span className="w-4 shrink-0 flex items-center justify-center">
                        {active && <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />}
                      </span>
                      <span className="truncate">{dev.label || `Speaker ${idx + 1}`}</span>
                    </button>
                  );
                })
              )}
            </div>
          </div>
        );
      })()}

      {fileMenuOpen && sharedDocument && !activeScreenStream && !relayedScreen && (() => {
        const openDocs = sharedDocuments.length > 0 ? sharedDocuments : [sharedDocument];
        const canAddMoreDocs = openDocs.length < 3;
        return (
          <div
            ref={fileMenuRef}
            role="menu"
            style={{ top: fileMenuPos.top, left: fileMenuPos.left }}
            className="fixed z-50 w-[272px] rounded-xl bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-700 shadow-xl py-1.5 overflow-hidden"
          >
            <div className="px-3 py-1.5 border-b border-slate-100 dark:border-zinc-800 flex items-center justify-between gap-2">
              <span className="text-[11px] font-semibold text-slate-800 dark:text-slate-100">
                {tr(lang, 'File Terbuka', 'Open Files')}
              </span>
              <span className="text-[10px] font-medium text-slate-500 dark:text-zinc-400 tabular-nums">
                {openDocs.length} / 3
              </span>
            </div>

            <div className="py-1 max-h-60 overflow-y-auto">
              {openDocs.map((doc) => {
                const isActiveDoc = doc.id === sharedDocument.id;
                const canControlDoc = doc.senderId === localPeerId || isHostOrCreator || isDocPresenter;
                const canCloseDoc = doc.senderId === localPeerId || isHostOrCreator;
                return (
                  <div
                    key={doc.id}
                    className={`group flex items-center gap-1.5 px-2 py-1 mx-1 rounded-lg transition-colors ${
                      isActiveDoc
                        ? 'bg-violet-50 dark:bg-violet-950/50'
                        : canControlDoc
                          ? 'hover:bg-slate-100 dark:hover:bg-zinc-800'
                          : ''
                    }`}
                  >
                    <button
                      type="button"
                      disabled={!canControlDoc}
                      onClick={() => {
                        if (!isActiveDoc && canControlDoc && onSwitchDocument) {
                          onSwitchDocument(doc.id);
                        }
                        setFileMenuOpen(false);
                      }}
                      className={`flex-1 min-w-0 text-left flex items-center gap-2 py-0.5 ${
                        canControlDoc ? 'cursor-pointer' : 'cursor-default opacity-80'
                      }`}
                    >
                      <span
                        className={`w-4 h-4 shrink-0 flex items-center justify-center ${
                          isActiveDoc ? 'text-[#6D5CE7] dark:text-[#A78BFA]' : 'text-slate-400 dark:text-zinc-500'
                        }`}
                      >
                        {isActiveDoc ? <Check className="w-3.5 h-3.5" /> : <FileText className="w-3.5 h-3.5" />}
                      </span>
                      <div className="min-w-0 flex-1">
                        <p
                          className={`text-xs truncate ${
                            isActiveDoc
                              ? 'font-semibold text-[#6D5CE7] dark:text-[#C4B5FD]'
                              : 'font-medium text-slate-800 dark:text-slate-200'
                          }`}
                        >
                          {doc.title}
                        </p>
                        <p className="text-[10px] text-slate-500 dark:text-zinc-400 flex items-center gap-1.5 tabular-nums">
                          <span className="uppercase font-semibold">{doc.fileType}</span>
                          <span>·</span>
                          <span>
                            {tr(lang, 'Hal.', 'Pg.')} {doc.currentPage + 1}/{doc.totalPages}
                          </span>
                        </p>
                      </div>
                    </button>
                    {canCloseDoc && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onClearDocument(doc.id);
                          if (openDocs.length <= 1) {
                            setFileMenuOpen(false);
                          }
                        }}
                        title={tr(lang, 'Tutup file ini', 'Close this file')}
                        aria-label={tr(lang, 'Tutup file ini', 'Close this file')}
                        className="w-6 h-6 shrink-0 rounded-md text-slate-400 hover:text-red-600 dark:hover:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 flex items-center justify-center transition-colors cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                );
              })}
            </div>

            {canAddMoreDocs && (
              <div className="px-2 pt-1 mt-0.5 border-t border-slate-100 dark:border-zinc-800">
                <button
                  type="button"
                  onClick={() => {
                    setFileMenuOpen(false);
                    setShareError(null);
                    setShareModalOpen(true);
                  }}
                  className="w-full h-8 px-2.5 rounded-lg bg-violet-50 hover:bg-violet-100 dark:bg-violet-950/40 dark:hover:bg-violet-900/50 text-[#6D5CE7] dark:text-[#C4B5FD] text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>{tr(lang, `Tambah File (${openDocs.length}/3)`, `Add File (${openDocs.length}/3)`)}</span>
                </button>
              </div>
            )}
          </div>
        );
      })()}

      <ShareModal
        open={shareModalOpen}
        onClose={() => setShareModalOpen(false)}
        onStartFullScreenShare={handleStartFullShare}
        onCaptureScreenSnapshot={handleCaptureSnapshot}
        onUploadSnapshotFile={handleUploadSnapshot}
        onUploadDocumentFile={handleUploadDocument}
        errorMessage={shareError}
        openDocumentsCount={sharedDocuments.length || (sharedDocument ? 1 : 0)}
        lang={lang}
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
        lang={lang}
      />

      {/* End Meeting Dialog (Host / Room Creator Only) */}
      {endDialogOpen && (
        <div
          role="dialog"
          aria-modal="true"
          onClick={() => setEndDialogOpen(false)}
          className="fixed inset-0 z-[100] bg-slate-900/55 dark:bg-black/70 backdrop-blur-xs flex items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-sm rounded-2xl bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 shadow-2xl p-5 space-y-4 text-slate-900 dark:text-slate-100"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="text-base font-bold text-slate-900 dark:text-slate-50">
                  {tr(lang, 'Akhiri atau Keluar Rapat?', 'End or Leave Meeting?')}
                </h2>
                <p className="text-xs text-slate-500 dark:text-zinc-400 mt-1 leading-relaxed">
                  {tr(
                    lang,
                    'Sebagai host/pembuat room, Anda dapat mengakhiri rapat untuk semua peserta atau keluar sendiri tanpa menutup ruangan.',
                    'As host/room creator, you can end the meeting for everyone or leave personally while keeping the meeting active.',
                  )}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEndDialogOpen(false)}
                aria-label={tr(lang, 'Batal', 'Cancel')}
                className="w-7 h-7 rounded-full hover:bg-slate-100 dark:hover:bg-zinc-800 text-slate-500 flex items-center justify-center cursor-pointer shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-2">
              <button
                type="button"
                onClick={() => {
                  setEndDialogOpen(false);
                  if (document.fullscreenElement) {
                    document.exitFullscreen().catch(() => undefined);
                  }
                  onEndMeetingAll?.();
                }}
                className="w-full px-4 py-3 rounded-xl bg-[#E02828] hover:bg-[#C81E1E] text-white text-left flex items-center gap-3 transition-colors cursor-pointer"
              >
                <PhoneOff className="w-4 h-4 shrink-0" />
                <div className="min-w-0">
                  <div className="text-xs sm:text-sm font-semibold leading-tight">
                    {tr(lang, 'Akhiri Rapat untuk Semua', 'End Meeting for All')}
                  </div>
                  <div className="text-[11px] text-red-100/90 mt-0.5">
                    {tr(
                      lang,
                      'Semua peserta dikeluarkan & share screen dihentikan.',
                      'Removes all participants and stops screen sharing.',
                    )}
                  </div>
                </div>
              </button>

              <button
                type="button"
                onClick={() => {
                  setEndDialogOpen(false);
                  if (document.fullscreenElement) {
                    document.exitFullscreen().catch(() => undefined);
                  }
                  onLeaveRoom();
                }}
                className="w-full px-4 py-3 rounded-xl bg-slate-100 dark:bg-zinc-800 hover:bg-slate-200 dark:hover:bg-zinc-700 text-slate-800 dark:text-slate-100 text-left flex items-center gap-3 transition-colors cursor-pointer"
              >
                <LogOut className="w-4 h-4 shrink-0 text-slate-600 dark:text-zinc-300" />
                <div className="min-w-0">
                  <div className="text-xs sm:text-sm font-semibold leading-tight">
                    {tr(lang, 'Keluar Sendiri (Rapat masih aktif)', 'Leave Yourself (Meeting stays active)')}
                  </div>
                  <div className="text-[11px] text-slate-500 dark:text-zinc-400 mt-0.5">
                    {tr(
                      lang,
                      'Peserta lain tetap dapat melanjutkan rapat.',
                      'Other participants can keep talking inside the room.',
                    )}
                  </div>
                </div>
              </button>

              <button
                type="button"
                onClick={() => setEndDialogOpen(false)}
                className="w-full h-9 rounded-lg text-xs font-medium text-slate-500 dark:text-zinc-400 hover:bg-slate-100 dark:hover:bg-zinc-800 transition-colors cursor-pointer"
              >
                {tr(lang, 'Batal', 'Cancel')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
