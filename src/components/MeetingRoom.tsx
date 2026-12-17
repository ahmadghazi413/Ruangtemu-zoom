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
  Columns2,
  Rows2,
  AlertTriangle,
} from 'lucide-react';
import type {
  AnnotationStroke,
  AnnotationTool,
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
  TtsVoiceName,
  VirtualBgMode,
} from '../types';
import { VideoTile } from './VideoTile';
import { ShareModal } from './ShareModal';
import { BackgroundModal } from './BackgroundModal';
import { AnnotationLayer } from './AnnotationLayer';
import { SidePanel } from './SidePanel';
import { ZiiYouLogo, getActiveBrandName } from './ZiiYouLogo';
import { PoweredByBadge } from './PoweredByBadge';
import { useAudioLevel } from '../hooks/useAudioLevel';
import { isUltraLowRamDevice } from '../utils/deviceTier';
import { formatDuration } from '../utils/audio';
import { buildInviteUrl, formatInviteMessage, formatScheduleDateTime } from '../utils/invite';
import {
  clampPresentationViewport,
  DEFAULT_PRESENTATION_VIEWPORT,
  resolveEffectiveLayout,
} from '../utils/presentation';


const OffscreenAudioSink: React.FC<{ stream: MediaStream | null; audioOutputId?: string }> = ({
  stream,
  audioOutputId = '',
}) => {
  const audioRef = useRef<HTMLAudioElement | null>(null);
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
    el.play().catch(() => undefined);
    return () => {
      el.pause();
      el.srcObject = null;
    };
  }, [stream]);
  useEffect(() => {
    const el = audioRef.current as (HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> }) | null;
    if (!el || typeof el.setSinkId !== 'function') return;
    el.setSinkId(audioOutputId || '').catch(() => undefined);
  }, [audioOutputId, stream]);
  return <audio ref={audioRef} autoPlay playsInline />;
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
  relayedScreen?: RelayedScreenFrame | null;
  screenRelayActive?: boolean;
  screenAdaptiveFps?: number;
  handRaised?: boolean;
  onToggleHandRaised?: () => void;
  onVisiblePeersChange?: (peerIds: string[]) => void;
  sharedSnapshot: SharedSnapshot | null;
  sharedDocument: SharedDocumentMeta | null;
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
  onClearDocument: () => void;
  onAddAnnotationStroke: (stroke: AnnotationStroke) => void;
  onRemoveAnnotationStroke: (strokeId: string) => void;
  onClearAnnotations: (scopeKey?: string | null) => void;
  onStartRecording: () => Promise<void>;
  onStopRecording: () => void;
  onDeleteRecording: (id: string) => void;
  onSendMessage: (text: string) => void;
  onSpeakTts: (params: {
    text: string;
    voiceName: TtsVoiceName;
    mode: 'single' | 'dialogue';
    style: string;
  }) => Promise<void>;
  ttsLoading: boolean;
  ttsError: string | null;
  activeTtsNotice: { senderName: string; text: string } | null;
  isSignedIn: boolean;
  hasActiveMeetingDoc: boolean;
  notes: MeetingNote[];
  notesLoading: boolean;
  onAddNote: (content: string) => Promise<void>;
  onDeleteNote: (noteId: string) => Promise<void>;
  onSignIn: () => void;
  onLeaveRoom: () => void;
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
  devices?: MediaDeviceInfo[];
  selectedMicId?: string;
  selectedSpeakerId?: string;
  onSelectMic?: (deviceId: string) => void;
  onSelectSpeaker?: (deviceId: string) => void;
  onRefreshDevices?: () => Promise<void> | void;
}

export const MeetingRoom: React.FC<MeetingRoomProps> = ({
  roomCode,
  meetingTitle,
  scheduledAt,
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
  relayedScreen = null,
  handRaised = false,
  onToggleHandRaised,
  onVisiblePeersChange,
  sharedSnapshot,
  sharedDocument,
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
  onClearDocument,
  onAddAnnotationStroke,
  onRemoveAnnotationStroke,
  onClearAnnotations,
  onStartRecording,
  onStopRecording,
  onDeleteRecording,
  onSendMessage,
  onSpeakTts,
  ttsLoading,
  ttsError,
  activeTtsNotice,
  isSignedIn,
  hasActiveMeetingDoc,
  notes,
  notesLoading,
  onAddNote,
  onDeleteNote,
  onSignIn,
  onLeaveRoom,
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
  devices = [],
  selectedMicId = '',
  selectedSpeakerId = '',
  onSelectMic,
  onSelectSpeaker,
  onRefreshDevices,
}) => {
  const [shareModalOpen, setShareModalOpen] = useState(false);
  const [bgModalOpen, setBgModalOpen] = useState(false);
  const [audioMenuOpen, setAudioMenuOpen] = useState(false);
  const [audioMenuPos, setAudioMenuPos] = useState<{ left: number; bottom: number }>({ left: 16, bottom: 88 });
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
  const ultraLowRam = React.useMemo(() => isUltraLowRamDevice(), []);
  const audioCaretBtnRef = useRef<HTMLButtonElement | null>(null);
  const audioMenuRef = useRef<HTMLDivElement | null>(null);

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

  const remoteScreenEntry = Array.from(remoteScreenStreams.entries())[0];
  const activeScreenStream = localScreenStream ?? remoteScreenEntry?.[1] ?? null;
  const activeScreenOwnerName = localScreenStream
    ? `${localName} (Anda)`
    : relayedScreen
      ? relayedScreen.senderName
      : participants.find((p) => p.id === remoteScreenEntry?.[0])?.name || 'Peserta';

  const isLocalScreenSharing = Boolean(localScreenStream);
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
      isLocal: true,
    },
    ...remoteParticipants.map((p) => ({
      participant: p,
      stream: remoteStreams.get(p.id) ?? null,
      isLocal: false,
    })),
  ];

  const handleCopyInvite = async () => {
    const url = buildInviteUrl({ roomCode, title: meetingTitle, scheduledAt });
    const text = formatInviteMessage({
      title: meetingTitle,
      roomCode,
      scheduledAt,
      password: roomPassword,
      url,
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
      setShareError(err instanceof Error ? err.message : 'Izin berbagi layar dibatalkan.');
    }
  };

  const handleCaptureSnapshot = async () => {
    setShareError(null);
    try {
      await onCaptureScreenSnapshot();
      setShareModalOpen(false);
    } catch (err) {
      setShareError(err instanceof Error ? err.message : 'Gagal mengambil tangkapan layar.');
    }
  };

  const handleUploadSnapshot = async (file: File) => {
    setShareError(null);
    try {
      await onUploadSnapshotFile(file);
      setShareModalOpen(false);
    } catch (err) {
      setShareError(err instanceof Error ? err.message : 'Gagal mengunggah gambar atau screenshot.');
    }
  };

  const handleUploadDocument = async (file: File, onProgress?: (status: string) => void) => {
    setShareError(null);
    try {
      await onUploadDocumentFile(file, onProgress);
      setShareModalOpen(false);
    } catch (err) {
      setShareError(err instanceof Error ? err.message : 'Gagal memproses file dokumen (PDF/Word/PPT).');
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

  // Off-screen participants who have audio streams must remain audible
  const offscreenAudioTiles = allTiles.filter(
    (tile) => !tile.isLocal && !visibleTileIds.has(tile.participant.id) && Boolean(tile.stream),
  );

  const activeGridColsCount = visibleTiles.length;
  const gridColsClass =
    activeGridColsCount <= 1
      ? 'grid-cols-1 max-w-4xl mx-auto'
      : activeGridColsCount === 2
        ? 'grid-cols-1 landscape:grid-cols-2 md:grid-cols-2'
        : activeGridColsCount <= 4
          ? 'grid-cols-2'
          : activeGridColsCount <= 6
            ? 'grid-cols-2 landscape:grid-cols-3 lg:grid-cols-3'
            : activeGridColsCount <= 8
              ? 'grid-cols-2 landscape:grid-cols-4 md:grid-cols-3 lg:grid-cols-4'
              : 'grid-cols-2 landscape:grid-cols-5 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5';

  return (
    <div ref={rootRef} className="h-dvh w-screen bg-[#F8FAFC] text-slate-900 flex flex-col overflow-hidden select-none">


      {/* Top Header */}
      <header className="h-12 short-landscape:h-10 px-3 pl-[max(0.75rem,env(safe-area-inset-left))] pr-[max(0.75rem,env(safe-area-inset-right))] bg-white border-b border-slate-200 flex items-center justify-between gap-3 shrink-0 relative z-20">
        {/* Top-left: Zii You! Logo + Meeting Info Shield + Live Recording Chip */}
        <div className="flex items-center gap-2 min-w-0">
          <ZiiYouLogo className="w-6 h-6 short-landscape:w-5 short-landscape:h-5 shrink-0" showWordmark size="sm" />
          <div className="relative">
            <button
              type="button"
              onClick={() => setInfoOpen((v) => !v)}
              title="Info Rapat"
              className="h-7 px-2.5 rounded-md bg-slate-100 hover:bg-slate-200 border border-slate-200 text-xs text-slate-700 inline-flex items-center gap-1.5 transition-colors cursor-pointer"
            >
              <ShieldCheck className="w-3.5 h-3.5 text-[#10B981]" />
              <span className="font-mono text-[11px] font-medium max-w-[140px] truncate">{roomCode}</span>
              {(roomHasPassword || Boolean(roomPassword?.trim())) && (
                <Lock className="w-3 h-3 text-amber-500 shrink-0" aria-label="Ruangan berpassword" />
              )}
            </button>

            {infoOpen && (
              <div className="absolute left-0 top-9 w-76 rounded-xl bg-white border border-slate-200 p-4 shadow-xl space-y-3 z-40">
                <div className="space-y-1.5">
                  <p className="text-xs font-semibold text-slate-900 truncate">
                    {meetingTitle?.trim() || `${getActiveBrandName()} Meeting`}
                  </p>
                  {scheduledAt && scheduledAt > 0 && (
                    <p className="text-[11px] font-medium text-[#6D5CE7] flex items-center gap-1.5">
                      <Calendar className="w-3 h-3 shrink-0" />
                      <span>{formatScheduleDateTime(scheduledAt)}</span>
                    </p>
                  )}
                  <p className="text-[11px] text-slate-500">
                    Nama Ruangan: <span className="font-mono font-medium text-slate-800">{roomCode}</span>
                  </p>
                  <p className="text-[11px] text-slate-500">
                    Keamanan:{' '}
                    <span className="font-medium text-slate-800">
                      {roomHasPassword || roomPassword?.trim() ? 'Dilindungi Password' : 'Tanpa Password'}
                    </span>
                  </p>
                  <p className="text-[11px] text-slate-500">
                    Peserta aktif: <span className="tabular-nums font-medium text-slate-800">{allTiles.length}</span>
                  </p>

                </div>
                <button
                  type="button"
                  onClick={handleCopyInvite}
                  className="w-full h-8 px-3 rounded-lg bg-[#6D5CE7] hover:bg-[#5B46E5] text-xs font-medium text-white inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                >
                  {copiedLink ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                  <span>{copiedLink ? 'Undangan Disalin' : 'Salin Info & Link Undangan'}</span>
                </button>


              </div>
            )}
          </div>

          {isRecording && (
            <div className="h-7 px-2.5 rounded-md bg-red-50 border border-red-200 inline-flex items-center gap-2 text-xs text-red-700">
              <span className="w-2 h-2 rounded-full bg-[#EF4444] animate-pulse" aria-hidden="true" />
              <span className="text-[11px] font-semibold">Recording</span>
              <span className="font-mono text-[11px] tabular-nums text-red-700">
                {formatDuration(recordingElapsedSec)}
              </span>
              <button
                type="button"
                onClick={handleToggleRecord}
                title="Hentikan Rekaman"
                className="ml-0.5 text-[#EF4444] hover:text-red-700 cursor-pointer"
              >
                <Square className="w-3 h-3 fill-current" />
              </button>
            </div>
          )}

          {connectionState !== 'connected' && (
            <span className="text-[11px] font-medium text-amber-600 whitespace-nowrap">
              {connectionState === 'connecting' ? 'Menghubungkan...' : 'Menghubungkan ulang...'}
            </span>
          )}
        </div>

        {/* Floating Green + Red bar when actively sharing screen/doc/snapshot */}
        {(isLocalScreenSharing ||
          (sharedDocument && sharedDocument.senderId === localPeerId) ||
          (sharedSnapshot && sharedSnapshot.senderId === localPeerId)) && (
          <div className="hidden md:flex items-center rounded-lg overflow-hidden border border-slate-200 shadow-sm">
            <div className="h-7 px-3 bg-[#10B981] text-white text-xs font-medium flex items-center gap-1.5 whitespace-nowrap">
              <MonitorUp className="w-3.5 h-3.5" />
              <span>
                {isLocalScreenSharing
                  ? 'Anda sedang berbagi layar'
                  : sharedDocument
                    ? `Anda membagikan ${sharedDocument.title}`
                    : 'Anda membagikan tangkapan layar'}
              </span>
            </div>
            <button
              type="button"
              onClick={
                isLocalScreenSharing
                  ? onStopFullScreenShare
                  : sharedDocument
                    ? onClearDocument
                    : onClearSnapshot
              }
              className="h-7 px-3 bg-[#DC2626] hover:bg-[#B91C1C] text-white text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer"
            >
              Stop Share
            </button>
          </div>
        )}

        {/* Top-right: View Switcher + Fullscreen */}
        <div className="flex items-center gap-1.5 shrink-0">
          {!hasPresentation && (
            <button
              type="button"
              onClick={() => {
                setPinnedPeerId(null);
                setViewMode((v) => (v === 'gallery' ? 'speaker' : 'gallery'));
              }}
              className="h-7 px-2.5 rounded-md bg-slate-100 hover:bg-slate-200 border border-slate-200 text-xs font-medium text-slate-700 inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
            >
              {viewMode === 'gallery' ? (
                <>
                  <RectangleHorizontal className="w-3.5 h-3.5 text-[#6D5CE7]" />
                  <span>Pembicara</span>
                </>
              ) : (
                <>
                  <LayoutGrid className="w-3.5 h-3.5 text-[#6D5CE7]" />
                  <span>Galeri</span>
                </>
              )}
            </button>
          )}

          <button
            type="button"
            onClick={toggleFullscreen}
            title={isFullscreen ? 'Keluar Layar Penuh' : 'Layar Penuh'}
            className="h-7 w-7 rounded-md bg-slate-100 hover:bg-slate-200 border border-slate-200 text-slate-700 inline-flex items-center justify-center transition-colors cursor-pointer"
          >
            {isFullscreen ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
          </button>
        </div>
      </header>

      {/* Main Content Viewport + Side Panel */}
      <div className="flex-1 min-h-0 flex overflow-hidden">
        <main className="flex-1 min-w-0 min-h-0 px-2 sm:px-3 pl-[max(0.5rem,env(safe-area-inset-left))] pr-[max(0.5rem,env(safe-area-inset-right))] py-2 sm:py-2.5 short-landscape:py-1.5 flex flex-col gap-1.5 sm:gap-2 overflow-hidden">
          {/* Unstable Internet Banner (camera & screen share adapt automatically in the background) */}
          {signalUnstable && (
            <div className="mx-auto px-3.5 py-1.5 rounded-full bg-amber-50 border border-amber-300 text-xs font-medium text-amber-800 flex items-center gap-2 max-w-xl shrink-0 shadow-xs">
              <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0" />
              <span className="truncate">Internet sedang tidak stabil</span>
            </div>
          )}

          {/* TTS spoken announcement banner */}
          {activeTtsNotice && (
            <div className="mx-auto px-3.5 py-1.5 rounded-lg bg-violet-50 border border-violet-200 text-xs text-slate-900 flex items-center gap-2 max-w-xl shrink-0 shadow-xs">
              <Volume2 className="w-3.5 h-3.5 text-[#6D5CE7] shrink-0" />
              <span className="truncate">
                <strong>{activeTtsNotice.senderName}:</strong> {activeTtsNotice.text}
              </span>
            </div>
          )}

          {recorderError && (
            <div className="mx-auto px-3.5 py-1.5 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700 shrink-0">
              {recorderError}
            </div>
          )}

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
                      aria-label="Halaman peserta sebelumnya"
                      className="h-9 w-6 sm:w-7 rounded-md bg-white hover:bg-slate-100 disabled:opacity-30 text-slate-700 flex items-center justify-center shrink-0 cursor-pointer border border-slate-200 shadow-xs"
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
                          compact
                        />
                      </div>
                    ))}
                  </div>
                  {stripTotalPages > 1 && (
                    <button
                      type="button"
                      disabled={safeStripPage >= stripTotalPages - 1}
                      onClick={() => setStripPage((p) => Math.min(stripTotalPages - 1, p + 1))}
                      aria-label="Halaman peserta berikutnya"
                      className="h-9 w-6 sm:w-7 rounded-md bg-white hover:bg-slate-100 disabled:opacity-30 text-slate-700 flex items-center justify-center shrink-0 cursor-pointer border border-slate-200 shadow-xs"
                    >
                      <ChevronRight className="w-4 h-4" />
                    </button>
                  )}
                  {stripTotalPages > 1 && (
                    <span className="text-[10px] sm:text-xs text-slate-500 font-mono shrink-0 hidden sm:inline-block">
                      {safeStripPage + 1}/{stripTotalPages}
                    </span>
                  )}
                </div>
              )}

              {/* Large Presentation Stage (fits cleanly alongside mobile portrait strip without overflowing) */}
              <div className="flex-1 min-w-0 min-h-0 rounded-xl bg-white border border-slate-200 shadow-xs flex flex-col overflow-hidden">
                <div className="h-9 px-2 sm:px-3 bg-slate-50 border-b border-slate-200 flex items-center justify-between gap-2 shrink-0 overflow-x-auto">
                  <div className="text-xs text-slate-600 truncate min-w-0">
                    {activeScreenStream || relayedScreen ? (
                      <span>
                        Layar <strong className="text-slate-900">{activeScreenOwnerName}</strong>
                      </span>
                    ) : sharedDocument ? (
                      <span>
                        <strong className="text-slate-900">{sharedDocument.title}</strong>
                        <span className="text-slate-500"> · oleh {sharedDocument.senderName}</span>
                      </span>
                    ) : (
                      <span>
                        Tangkapan layar <strong className="text-slate-900">{sharedSnapshot?.senderName}</strong>
                        {sharedSnapshot?.title ? ` · ${sharedSnapshot.title}` : ''}
                      </span>
                    )}
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    {/* Document page navigation: strictly presenter-only controls */}
                    {sharedDocument && !activeScreenStream && !relayedScreen && (
                      isDocPresenter ? (
                        <div className="inline-flex items-center rounded-md bg-white border border-slate-200">
                          <button
                            type="button"
                            disabled={sharedDocument.currentPage <= 0}
                            onClick={() =>
                              onChangeDocumentPage(sharedDocument.id, Math.max(0, sharedDocument.currentPage - 1))
                            }
                            title="Halaman sebelumnya"
                            className="h-6 w-6 flex items-center justify-center text-slate-700 hover:bg-slate-100 disabled:opacity-35 cursor-pointer"
                          >
                            <ChevronLeft className="w-3.5 h-3.5" />
                          </button>
                          <span className="px-1.5 text-[11px] font-medium text-slate-800 tabular-nums whitespace-nowrap">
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
                            title="Halaman berikutnya"
                            className="h-6 w-6 flex items-center justify-center text-slate-700 hover:bg-slate-100 disabled:opacity-35 cursor-pointer"
                          >
                            <ChevronRight className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      ) : (
                        <span
                          title="Hanya penyaji yang dapat memindahkan halaman"
                          className="h-6 px-2 inline-flex items-center rounded-md bg-white border border-slate-200 text-[11px] font-medium text-slate-600 tabular-nums whitespace-nowrap"
                        >
                          Hal. {sharedDocument.currentPage + 1} / {sharedDocument.totalPages}
                        </span>
                      )
                    )}

                    {/* Zoom & Pan controls: presenter syncs to room, non-presenter affects own screen only */}
                    <div
                      className="inline-flex items-center rounded-md bg-white border border-slate-200"
                      title={
                        isPresenter
                          ? 'Zoom & geser tampil untuk semua peserta'
                          : 'Zoom & geser hanya tampil di layar Anda sendiri'
                      }
                    >
                      <button
                        type="button"
                        disabled={displayedViewport.scale <= 1.001}
                        onClick={() => handleZoomStep(-0.25)}
                        title="Perkecil tampilan"
                        className="h-6 w-6 flex items-center justify-center text-slate-700 hover:bg-slate-100 disabled:opacity-35 cursor-pointer"
                      >
                        <ZoomOut className="w-3.5 h-3.5" />
                      </button>
                      <span className="px-1.5 text-[11px] font-medium text-slate-800 tabular-nums whitespace-nowrap">
                        {Math.round(displayedViewport.scale * 100)}%
                      </span>
                      <button
                        type="button"
                        disabled={displayedViewport.scale >= 3}
                        onClick={() => handleZoomStep(0.25)}
                        title="Perbesar tampilan"
                        className="h-6 w-6 flex items-center justify-center text-slate-700 hover:bg-slate-100 disabled:opacity-35 cursor-pointer"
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
                        title="Geser area tampilan"
                        className={`h-6 px-1.5 inline-flex items-center gap-1 text-[11px] font-medium border-l border-slate-200 transition-colors disabled:opacity-35 whitespace-nowrap cursor-pointer ${
                          panMode && displayedViewport.scale > 1.001
                            ? 'bg-[#6D5CE7] text-white'
                            : 'text-slate-700 hover:bg-slate-100'
                        }`}
                      >
                        <Hand className="w-3 h-3" />
                        <span className="hidden md:inline">Geser</span>
                      </button>
                      {(displayedViewport.scale > 1.001 || (!isPresenter && viewerViewport !== null)) && (
                        <button
                          type="button"
                          onClick={handleZoomReset}
                          title="Reset zoom"
                          className="h-6 px-1.5 inline-flex items-center gap-1 text-[11px] text-slate-600 hover:bg-slate-100 border-l border-slate-200 whitespace-nowrap cursor-pointer"
                        >
                          <RotateCcw className="w-3 h-3" />
                        </button>
                      )}
                    </div>

                    {/* Layout switcher: Kiri-Kanan <-> Atas-Bawah (presenter syncs to room, non-presenter local only) */}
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
                        effectiveLayout === 'side-by-side'
                          ? 'Ubah ke posisi Atas-Bawah'
                          : 'Ubah ke posisi Kiri-Kanan'
                      }
                      className="h-6 px-2 rounded-md bg-white hover:bg-slate-100 border border-slate-200 text-[11px] font-medium text-slate-700 inline-flex items-center gap-1 transition-colors whitespace-nowrap cursor-pointer"
                    >
                      {effectiveLayout === 'side-by-side' ? (
                        <>
                          <Rows2 className="w-3 h-3" />
                          <span className="hidden sm:inline">Atas-Bawah</span>
                        </>
                      ) : (
                        <>
                          <Columns2 className="w-3 h-3" />
                          <span className="hidden sm:inline">Kiri-Kanan</span>
                        </>
                      )}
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
                      title="Coret-coret di atas tampilan ini"
                      className={`h-6 px-2.5 rounded-md text-[11px] font-medium inline-flex items-center gap-1 border transition-colors whitespace-nowrap cursor-pointer ${
                        annotateOpen
                          ? 'bg-[#6D5CE7] border-[#6D5CE7] text-white'
                          : 'bg-white hover:bg-slate-100 border-slate-200 text-slate-700'
                      }`}
                    >
                      <Pencil className="w-3 h-3" />
                      <span className="hidden sm:inline">{annotateOpen ? 'Tutup Coret' : 'Coret-coret'}</span>
                      <span className="sm:hidden">Coret</span>
                    </button>

                    {sharedSnapshot && !activeScreenStream && !relayedScreen && !sharedDocument && (
                      <>
                        <a
                          href={sharedSnapshot.dataUrl}
                          download={`tangkapan-${roomCode}.jpg`}
                          className="h-6 px-2 rounded-md bg-white hover:bg-slate-100 border border-slate-200 text-[11px] font-medium text-slate-700 inline-flex items-center gap-1 transition-colors whitespace-nowrap"
                        >
                          <Download className="w-3 h-3" />
                          <span className="hidden sm:inline">Simpan</span>
                        </a>
                        <button
                          type="button"
                          onClick={onClearSnapshot}
                          className="h-6 px-2.5 rounded-md bg-[#DC2626] hover:bg-[#B91C1C] text-[11px] font-medium text-white transition-colors whitespace-nowrap cursor-pointer"
                        >
                          Stop Share
                        </button>
                      </>
                    )}

                    {sharedDocument && !activeScreenStream && !relayedScreen && (
                      <button
                        type="button"
                        onClick={onClearDocument}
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
                  <div className="px-2.5 py-1.5 bg-slate-50 border-b border-slate-200 flex items-center justify-between gap-2 overflow-x-auto shrink-0">
                    <div className="flex items-center gap-1 shrink-0">
                      {(
                        [
                          { id: 'pen', label: 'Pena', icon: Pencil },
                          { id: 'highlighter', label: 'Stabilo', icon: Highlighter },
                          { id: 'arrow', label: 'Panah', icon: ArrowUpRight },
                          { id: 'rect', label: 'Kotak', icon: Square },
                          { id: 'eraser', label: 'Hapus', icon: Eraser },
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
                                : 'bg-white hover:bg-slate-100 border-slate-200 text-slate-700'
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
                          aria-label={`Warna ${c}`}
                          onClick={() => {
                            setAnnotateColor(c);
                            if (annotateTool === 'eraser') setAnnotateTool('pen');
                          }}
                          className={`w-5 h-5 rounded-full border transition-transform cursor-pointer ${
                            annotateColor === c && annotateTool !== 'eraser'
                              ? 'border-white scale-115 ring-2 ring-[#6D5CE7]'
                              : 'border-slate-300'
                          }`}
                          style={{ backgroundColor: c }}
                        />
                      ))}

                      <div className="w-px h-4 bg-slate-300 mx-0.5" />

                      {!isPresenter && (
                        <span className="hidden lg:inline text-[10px] font-medium text-slate-500 whitespace-nowrap mr-1">
                          Hanya di layar Anda
                        </span>
                      )}

                      <button
                        type="button"
                        disabled={editableScopedAnnotations.length === 0}
                        onClick={handleUndoMyStroke}
                        title="Undo coretan terakhir"
                        className="h-7 px-2 rounded-md bg-white hover:bg-slate-100 border border-slate-200 disabled:opacity-35 text-[11px] text-slate-700 inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
                      >
                        <Undo2 className="w-3.5 h-3.5" />
                        <span className="hidden sm:inline">Undo</span>
                      </button>

                      <button
                        type="button"
                        disabled={editableScopedAnnotations.length === 0 || !activeScopeKey}
                        onClick={() => activeScopeKey && handleStageClearAnnotations(activeScopeKey)}
                        title="Bersihkan semua coretan"
                        className="h-7 px-2 rounded-md bg-white hover:bg-red-50 border border-slate-200 disabled:opacity-35 text-[11px] text-red-600 inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span className="hidden sm:inline">Bersihkan</span>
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
                              Memuat tampilan layar...
                            </div>
                          )}
                        </>
                      ) : relayedScreen ? (
                        <img
                          src={relayedScreen.dataUrl}
                          alt={`Layar ${relayedScreen.senderName}`}
                          draggable={false}
                          className="w-full h-full object-contain block pointer-events-none select-none"
                        />
                      ) : activeDocPageUrl ? (
                        <img
                          key={activeDocPageUrl}
                          src={activeDocPageUrl}
                          alt={`${sharedDocument?.title || 'Dokumen'} halaman ${(sharedDocument?.currentPage ?? 0) + 1}`}
                          draggable={false}
                          className="w-full h-full object-contain block rounded bg-white pointer-events-none"
                        />
                      ) : (
                        sharedSnapshot && (
                          <img
                            src={sharedSnapshot.dataUrl}
                            alt={sharedSnapshot.title || 'Tangkapan layar bersama'}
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
                        aria-label="Peserta atas"
                        className="h-6 flex-1 rounded-md bg-white hover:bg-slate-100 disabled:opacity-30 text-slate-700 flex items-center justify-center cursor-pointer border border-slate-200 mr-1 shadow-xs"
                      >
                        <ChevronUp className="w-3.5 h-3.5" />
                      </button>
                      <span className="text-[10px] text-slate-500 font-mono px-1">
                        {safeStripPage + 1}/{stripTotalPages}
                      </span>
                      <button
                        type="button"
                        disabled={safeStripPage >= stripTotalPages - 1}
                        onClick={() => setStripPage((p) => Math.min(stripTotalPages - 1, p + 1))}
                        aria-label="Peserta bawah"
                        className="h-6 flex-1 rounded-md bg-white hover:bg-slate-100 disabled:opacity-30 text-slate-700 flex items-center justify-center cursor-pointer border border-slate-200 ml-1 shadow-xs"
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
                          compact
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
                      aria-label="Peserta sebelumnya"
                      className="h-10 w-6 sm:w-7 rounded-md bg-white hover:bg-slate-100 disabled:opacity-30 text-slate-700 flex items-center justify-center shrink-0 cursor-pointer border border-slate-200 shadow-xs"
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
                          onTogglePin={() => setPinnedPeerId(tile.participant.id)}
                          compact
                        />
                      </div>
                    ))}
                  </div>
                  {remainingTotalPages > 1 && (
                    <button
                      type="button"
                      disabled={safeRemainingPage >= remainingTotalPages - 1}
                      onClick={() => setStripPage((p) => Math.min(remainingTotalPages - 1, p + 1))}
                      aria-label="Peserta berikutnya"
                      className="h-10 w-6 sm:w-7 rounded-md bg-white hover:bg-slate-100 disabled:opacity-30 text-slate-700 flex items-center justify-center shrink-0 cursor-pointer border border-slate-200 shadow-xs"
                    >
                      <ChevronRight className="w-4 h-4" />
                    </button>
                  )}
                  {remainingTotalPages > 1 && (
                    <span className="text-[10px] sm:text-xs text-slate-500 font-mono shrink-0 hidden sm:inline-block">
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
                  pinned={Boolean(pinnedPeerId)}
                  onTogglePin={pinnedPeerId ? () => setPinnedPeerId(null) : undefined}
                />
              </div>
            </div>
          ) : (
            /* Gallery Grid with Pagination */
            <div className="flex-1 min-h-0 w-full flex flex-col gap-2">
              {totalPages > 1 && (
                <div className="flex items-center justify-center gap-3 shrink-0 py-1.5 bg-white rounded-lg border border-slate-200 px-3 shadow-xs">
                  <button
                    type="button"
                    disabled={safePage <= 0}
                    onClick={() => setGridPage((p) => Math.max(0, p - 1))}
                    className="h-6 px-2.5 rounded bg-slate-100 hover:bg-slate-200 disabled:opacity-35 text-xs font-medium text-slate-700 cursor-pointer"
                  >
                    ‹ Sebelumnya
                  </button>
                  <span className="text-xs text-slate-600 tabular-nums font-medium">
                    Halaman {safePage + 1} dari {totalPages} ({allTiles.length} peserta)
                  </span>
                  <button
                    type="button"
                    disabled={safePage >= totalPages - 1}
                    onClick={() => setGridPage((p) => Math.min(totalPages - 1, p + 1))}
                    className="h-6 px-2.5 rounded bg-slate-100 hover:bg-slate-200 disabled:opacity-35 text-xs font-medium text-slate-700 cursor-pointer"
                  >
                    Berikutnya ›
                  </button>
                </div>
              )}
              <div className={`flex-1 min-h-0 w-full grid gap-2.5 auto-rows-fr ${gridColsClass}`}>
                {visibleTiles.map((tile) => (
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
                    onTogglePin={
                      allTiles.length > 1 ? () => setPinnedPeerId(tile.participant.id) : undefined
                    }
                  />
                ))}
              </div>
            </div>
          )}

          {/* Background Audio Sink for off-screen participants so their microphone is never cut off */}
          <div className="sr-only pointer-events-none hidden" aria-hidden="true">
            {offscreenAudioTiles.map((tile) => (
              <OffscreenAudioSink
                key={tile.participant.id}
                stream={tile.stream}
                audioOutputId={selectedSpeakerId}
              />
            ))}
          </div>
        </main>

        <SidePanel
          activeTab={sideTab}
          onClose={() => setSideTab('none')}
          onSelectTab={setSideTab}
          roomCode={roomCode}
          meetingTitle={meetingTitle}
          scheduledAt={scheduledAt}
          roomPassword={roomPassword}
          participants={allTiles.map((t) => t.participant)}
          localPeerId={localPeerId}
          messages={messages}
          onSendMessage={onSendMessage}
          onSpeakTts={onSpeakTts}
          ttsLoading={ttsLoading}
          ttsError={ttsError}
          recordings={recordings}
          onDeleteRecording={onDeleteRecording}
          isSignedIn={isSignedIn}
          hasActiveMeetingDoc={hasActiveMeetingDoc}
          notes={notes}
          notesLoading={notesLoading}
          onAddNote={onAddNote}
          onDeleteNote={onDeleteNote}
          onSignIn={onSignIn}
        />
      </div>

      {/* Floating IG-style Pill Dock Control Bar */}
      <div className="relative px-2 sm:px-3 pl-[max(0.5rem,env(safe-area-inset-left))] pr-[max(0.5rem,env(safe-area-inset-right))] pt-0.5 pb-[max(0.75rem,env(safe-area-inset-bottom))] short-landscape:pb-1.5 flex justify-center items-center shrink-0 pointer-events-none">
        <div className="absolute left-3 sm:left-4 bottom-3 hidden md:flex items-center pointer-events-auto">
          <PoweredByBadge compact />
        </div>
        <footer
          className={`pointer-events-auto max-w-[calc(100vw-1rem)] rounded-full ${
            ultraLowRam ? 'bg-white' : 'bg-white/95 backdrop-blur-md'
          } border-[1.5px] border-slate-400/75 ring-1 ring-slate-300/60 shadow-[0_12px_32px_rgba(15,23,42,0.14)] px-2 sm:px-3 py-1.5 short-landscape:py-1 flex items-center gap-0.5 sm:gap-1 overflow-x-auto touch-pan-x`}
        >
          {/* Left: Audio & Video */}
          <div className="flex items-center gap-0.5 sm:gap-1 shrink-0">
            <div className="inline-flex items-center shrink-0">
              <button
                type="button"
                onClick={onToggleMic}
                className={`min-w-[54px] sm:min-w-[62px] h-12 sm:h-[52px] short-landscape:h-8 short-landscape:min-w-0 short-landscape:flex-row short-landscape:px-2.5 short-landscape:gap-1.5 pl-2.5 pr-1.5 rounded-l-full flex flex-col items-center justify-center gap-0.5 transition-colors cursor-pointer shrink-0 ${
                  micOn ? 'hover:bg-slate-100' : 'bg-red-50 hover:bg-red-100'
                }`}
              >
                <div className="flex items-center gap-1">
                  {micOn ? (
                    <Mic className="w-[18px] h-[18px] short-landscape:w-4 short-landscape:h-4 text-slate-700" />
                  ) : (
                    <MicOff className="w-[18px] h-[18px] short-landscape:w-4 short-landscape:h-4 text-[#EF4444]" />
                  )}
                  {/* Live voice-level meter sized to mic icon: green when soft/normal, full purple-white on loud peaks */}
                  <div
                    aria-hidden="true"
                    className={`w-[5px] h-[18px] short-landscape:h-4 rounded-full overflow-hidden flex items-end p-[0.5px] border transition-colors ${
                      micOn
                        ? 'bg-slate-200/90 border-slate-300/70'
                        : 'bg-red-100/80 border-red-200/80 opacity-50'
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
                <span className={`text-[10px] sm:text-[11px] leading-none whitespace-nowrap ${micOn ? 'text-slate-600' : 'text-[#EF4444] font-medium'}`}>
                  {micOn ? 'Mute' : 'Unmute'}
                </span>
              </button>

              <button
                ref={audioCaretBtnRef}
                type="button"
                onClick={handleToggleAudioMenu}
                aria-label="Pilih mikrofon dan speaker"
                aria-expanded={audioMenuOpen}
                title="Pilih Mikrofon & Speaker"
                className={`h-12 sm:h-[52px] short-landscape:h-8 w-5 sm:w-6 rounded-r-full flex items-center justify-center transition-colors cursor-pointer shrink-0 ${
                  audioMenuOpen
                    ? 'bg-violet-100 text-[#6D5CE7]'
                    : micOn
                      ? 'hover:bg-slate-100 text-slate-500 hover:text-slate-800'
                      : 'bg-red-50 hover:bg-red-100 text-[#EF4444]'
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
                camOn ? 'hover:bg-slate-100' : 'bg-red-50 hover:bg-red-100'
              }`}
            >
              {camOn ? (
                <Video className="w-[18px] h-[18px] short-landscape:w-4 short-landscape:h-4 text-slate-700" />
              ) : (
                <VideoOff className="w-[18px] h-[18px] short-landscape:w-4 short-landscape:h-4 text-[#EF4444]" />
              )}
              <span className={`text-[10px] sm:text-[11px] leading-none whitespace-nowrap ${camOn ? 'text-slate-600' : 'text-[#EF4444] font-medium'}`}>
                {camOn ? 'Stop Video' : 'Start Video'}
              </span>
            </button>

            <button
              type="button"
              onClick={() => setBgModalOpen(true)}
              title="Ubah latar belakang video"
              className={`min-w-[50px] sm:min-w-[58px] h-12 sm:h-[52px] short-landscape:h-8 short-landscape:min-w-0 short-landscape:flex-row short-landscape:px-2.5 short-landscape:gap-1.5 px-2.5 rounded-full flex flex-col items-center justify-center gap-0.5 transition-colors cursor-pointer shrink-0 ${
                bgMode !== 'none' ? 'bg-violet-100/90 hover:bg-violet-100' : 'hover:bg-slate-100'
              }`}
            >
              <Sparkles
                className={`w-[18px] h-[18px] short-landscape:w-4 short-landscape:h-4 ${
                  bgMode !== 'none' ? 'text-[#6D5CE7]' : 'text-slate-700'
                }`}
              />
              <span
                className={`text-[10px] sm:text-[11px] leading-none whitespace-nowrap ${
                  bgMode !== 'none' ? 'text-[#6D5CE7] font-medium' : 'text-slate-600'
                }`}
              >
                Latar
              </span>
            </button>
          </div>

          <div className="w-px h-7 short-landscape:h-5 bg-slate-200/80 mx-0.5 sm:mx-1 shrink-0" aria-hidden="true" />

          {/* Center: Participants, Chat, Green Share Screen, Record, Notes, Recordings */}
          <div className="flex items-center gap-0.5 sm:gap-1 shrink-0">
            <button
              type="button"
              onClick={() => toggleSideTab('participants')}
              className={`relative min-w-[54px] sm:min-w-[62px] h-12 sm:h-[52px] short-landscape:h-8 short-landscape:min-w-0 short-landscape:flex-row short-landscape:px-2.5 short-landscape:gap-1.5 px-2.5 rounded-full flex flex-col items-center justify-center gap-0.5 transition-colors cursor-pointer shrink-0 ${
                sideTab === 'participants' ? 'bg-violet-100/90 text-[#6D5CE7]' : 'hover:bg-slate-100 text-slate-700'
              }`}
            >
              <div className="relative">
                <Users className={`w-[18px] h-[18px] short-landscape:w-4 short-landscape:h-4 ${sideTab === 'participants' ? 'text-[#6D5CE7]' : 'text-slate-700'}`} />
                <span className="absolute -top-1.5 -right-2.5 short-landscape:static short-landscape:ml-1 text-[10px] font-semibold tabular-nums text-[#6D5CE7]">
                  {allTiles.length}
                </span>
              </div>
              <span className={`text-[10px] sm:text-[11px] leading-none whitespace-nowrap short-landscape:hidden ${sideTab === 'participants' ? 'text-[#6D5CE7] font-medium' : 'text-slate-600'}`}>
                Peserta
              </span>
            </button>

            <button
              type="button"
              onClick={() => toggleSideTab('chat')}
              className={`relative min-w-[54px] sm:min-w-[62px] h-12 sm:h-[52px] short-landscape:h-8 short-landscape:min-w-0 short-landscape:flex-row short-landscape:px-2.5 short-landscape:gap-1.5 px-2.5 rounded-full flex flex-col items-center justify-center gap-0.5 transition-colors cursor-pointer shrink-0 ${
                sideTab === 'chat' ? 'bg-violet-100/90 text-[#6D5CE7]' : 'hover:bg-slate-100 text-slate-700'
              }`}
            >
              <div className="relative">
                <MessageSquare className={`w-[18px] h-[18px] short-landscape:w-4 short-landscape:h-4 ${sideTab === 'chat' ? 'text-[#6D5CE7]' : 'text-slate-700'}`} />
                {messages.length > 0 && (
                  <span className="absolute -top-1.5 -right-2.5 text-[10px] font-semibold tabular-nums text-[#6D5CE7]">
                    {messages.length}
                  </span>
                )}
              </div>
              <span className={`text-[10px] sm:text-[11px] leading-none whitespace-nowrap short-landscape:hidden ${sideTab === 'chat' ? 'text-[#6D5CE7] font-medium' : 'text-slate-600'}`}>
                Obrolan
              </span>
            </button>

            {onToggleHandRaised && (
              <button
                type="button"
                onClick={onToggleHandRaised}
                title={handRaised ? 'Turunkan tangan' : 'Angkat tangan untuk bertanya'}
                className={`min-w-[54px] sm:min-w-[60px] h-12 sm:h-[52px] short-landscape:h-8 short-landscape:min-w-0 short-landscape:flex-row short-landscape:px-2.5 short-landscape:gap-1.5 px-2.5 rounded-full flex flex-col items-center justify-center gap-0.5 transition-colors cursor-pointer shrink-0 ${
                  handRaised ? 'bg-amber-100 hover:bg-amber-200 text-amber-800' : 'hover:bg-slate-100 text-slate-700'
                }`}
              >
                <Hand className={`w-[18px] h-[18px] short-landscape:w-4 short-landscape:h-4 ${handRaised ? 'text-amber-600' : 'text-slate-700'}`} />
                <span className={`text-[10px] sm:text-[11px] leading-none whitespace-nowrap short-landscape:hidden ${handRaised ? 'text-amber-800 font-semibold' : 'text-slate-600'}`}>
                  {handRaised ? 'Turunkan' : 'Angkat'}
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
                  : 'bg-teal-50 hover:bg-teal-100 border-teal-200/80 text-[#0D9488]'
              }`}
            >
              <MonitorUp
                className={`w-[18px] h-[18px] short-landscape:w-4 short-landscape:h-4 ${
                  isLocalScreenSharing ? 'text-white' : 'text-[#0D9488]'
                }`}
              />
              <span
                className={`text-[10px] sm:text-[11px] leading-none font-semibold whitespace-nowrap ${
                  isLocalScreenSharing ? 'text-white' : 'text-[#0F766E]'
                }`}
              >
                {isLocalScreenSharing ? 'Stop Share' : 'Share Screen'}
              </span>
            </button>

            <button
              type="button"
              onClick={handleToggleRecord}
              className={`min-w-[54px] sm:min-w-[62px] h-12 sm:h-[52px] short-landscape:h-8 short-landscape:min-w-0 short-landscape:flex-row short-landscape:px-2.5 short-landscape:gap-1.5 px-2.5 rounded-full flex flex-col items-center justify-center gap-0.5 transition-colors cursor-pointer shrink-0 ${
                isRecording ? 'bg-red-50 hover:bg-red-100' : 'hover:bg-slate-100'
              }`}
            >
              {isRecording ? (
                <Square className="w-[18px] h-[18px] short-landscape:w-4 short-landscape:h-4 text-[#EF4444] fill-current" />
              ) : (
                <CircleDot className="w-[18px] h-[18px] short-landscape:w-4 short-landscape:h-4 text-slate-700" />
              )}
              <span className={`text-[10px] sm:text-[11px] leading-none whitespace-nowrap ${isRecording ? 'text-[#EF4444] font-medium' : 'text-slate-600 short-landscape:hidden'}`}>
                {isRecording ? formatDuration(recordingElapsedSec) : 'Record'}
              </span>
            </button>

            <button
              type="button"
              onClick={() => toggleSideTab('notes')}
              className={`min-w-[54px] sm:min-w-[60px] h-12 sm:h-[52px] short-landscape:h-8 short-landscape:min-w-0 short-landscape:flex-row short-landscape:px-2.5 short-landscape:gap-1.5 px-2.5 rounded-full flex flex-col items-center justify-center gap-0.5 transition-colors cursor-pointer shrink-0 ${
                sideTab === 'notes' ? 'bg-violet-100/90 text-[#6D5CE7]' : 'hover:bg-slate-100 text-slate-700'
              }`}
            >
              <div className="relative">
                <FileText className={`w-[18px] h-[18px] short-landscape:w-4 short-landscape:h-4 ${sideTab === 'notes' ? 'text-[#6D5CE7]' : 'text-slate-700'}`} />
                {notes.length > 0 && (
                  <span className="absolute -top-1.5 -right-2.5 text-[10px] font-semibold tabular-nums text-[#6D5CE7]">
                    {notes.length}
                  </span>
                )}
              </div>
              <span className={`text-[10px] sm:text-[11px] leading-none whitespace-nowrap short-landscape:hidden ${sideTab === 'notes' ? 'text-[#6D5CE7] font-medium' : 'text-slate-600'}`}>
                Catatan
              </span>
            </button>

            <button
              type="button"
              onClick={() => toggleSideTab('recordings')}
              className={`min-w-[56px] sm:min-w-[64px] h-12 sm:h-[52px] short-landscape:h-8 short-landscape:min-w-0 short-landscape:flex-row short-landscape:px-2.5 short-landscape:gap-1.5 px-2.5 rounded-full flex flex-col items-center justify-center gap-0.5 transition-colors cursor-pointer shrink-0 ${
                sideTab === 'recordings' ? 'bg-violet-100/90 text-[#6D5CE7]' : 'hover:bg-slate-100 text-slate-700'
              }`}
            >
              <div className="relative">
                <Film className={`w-[18px] h-[18px] short-landscape:w-4 short-landscape:h-4 ${sideTab === 'recordings' ? 'text-[#6D5CE7]' : 'text-slate-700'}`} />
                {recordings.length > 0 && (
                  <span className="absolute -top-1.5 -right-2.5 text-[10px] font-semibold tabular-nums text-[#6D5CE7]">
                    {recordings.length}
                  </span>
                )}
              </div>
              <span className={`text-[10px] sm:text-[11px] leading-none whitespace-nowrap short-landscape:hidden ${sideTab === 'recordings' ? 'text-[#6D5CE7] font-medium' : 'text-slate-600'}`}>
                Rekaman
              </span>
            </button>
          </div>

          <div className="w-px h-7 short-landscape:h-5 bg-slate-200/80 mx-0.5 sm:mx-1 shrink-0" aria-hidden="true" />

          {/* Right: Crimson End / Leave Pill Button */}
          <div className="flex items-center shrink-0 pr-0.5">
            <button
              type="button"
              onClick={() => {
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
            aria-label="Pengaturan Mikrofon dan Speaker"
            style={{ left: `${audioMenuPos.left}px`, bottom: `${audioMenuPos.bottom}px` }}
            className="fixed z-50 w-[min(300px,calc(100vw-1.5rem))] max-h-[min(65dvh,420px)] overflow-y-auto rounded-2xl bg-white border-[1.5px] border-slate-300 shadow-[0_16px_40px_rgba(15,23,42,0.18)] py-2 text-xs text-slate-800"
          >
            <div className="px-3 py-1.5 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
              <Mic className="w-3.5 h-3.5 text-[#6D5CE7]" />
              <span>Pilih Mikrofon</span>
            </div>

            <div className="px-1.5 space-y-0.5">
              {micDevices.length === 0 ? (
                <div className="px-2.5 py-1.5 text-slate-500">Mikrofon default perangkat</div>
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
                          ? 'bg-violet-50 text-[#6D5CE7] font-semibold'
                          : 'hover:bg-slate-100 text-slate-700'
                      }`}
                    >
                      <span className="w-4 shrink-0 flex items-center justify-center">
                        {active && <Check className="w-3.5 h-3.5 text-[#6D5CE7]" />}
                      </span>
                      <span className="truncate">{dev.label || `Mikrofon ${idx + 1}`}</span>
                    </button>
                  );
                })
              )}
            </div>

            <div className="my-2 border-t border-slate-200" />

            <div className="px-3 py-1.5 flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                <Volume2 className="w-3.5 h-3.5 text-[#10B981]" />
                <span>Pilih Speaker</span>
              </div>
              <button
                type="button"
                onClick={handleTestSpeaker}
                disabled={testingSpeaker}
                className="text-[11px] font-medium text-[#6D5CE7] hover:underline disabled:opacity-50 cursor-pointer"
              >
                {testingSpeaker ? 'Memutar...' : 'Tes Suara'}
              </button>
            </div>

            <div className="px-1.5 space-y-0.5">
              {!supportsSinkId || speakerDevices.length === 0 ? (
                <div className="px-2.5 py-1.5 text-slate-500 flex items-center gap-2">
                  <Check className="w-3.5 h-3.5 text-[#10B981] shrink-0" />
                  <span>Mengikuti speaker utama perangkat</span>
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
                          ? 'bg-emerald-50 text-emerald-700 font-semibold'
                          : 'hover:bg-slate-100 text-slate-700'
                      }`}
                    >
                      <span className="w-4 shrink-0 flex items-center justify-center">
                        {active && <Check className="w-3.5 h-3.5 text-emerald-600" />}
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

      <ShareModal
        open={shareModalOpen}
        onClose={() => setShareModalOpen(false)}
        onStartFullScreenShare={handleStartFullShare}
        onCaptureScreenSnapshot={handleCaptureSnapshot}
        onUploadSnapshotFile={handleUploadSnapshot}
        onUploadDocumentFile={handleUploadDocument}
        errorMessage={shareError}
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
