import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import { PreJoinLobby } from './components/PreJoinLobby';
import { MeetingRoom } from './components/MeetingRoom';
import { DomainTransitionOverlay, type DomainTransitionPreviewMode } from './components/DomainTransitionOverlay';
import { useMeetingRoom } from './hooks/useMeetingRoom';
import { useMeetingRecorder } from './hooks/useMeetingRecorder';
import { useVirtualBackground } from './hooks/useVirtualBackground';
import { useAdaptiveScreenShare, type AdaptiveRelayFramePayload } from './hooks/useAdaptiveScreenShare';
import {
  activateScheduledMeeting,
  addMeetingNote,
  auth,
  createMeetingRecord,
  deleteMeetingNote,
  deleteMeetingRecord,
  endMeetingRecord,
  fetchDomainTransitionConfig,
  fetchMeetingNotes,
  fetchUserMeetings,
  sanitizeRoomCodeForDb,
  signInWithGoogle,
  signOutGoogle,
  syncUserProfile,
  updateMeetingParticipantCount,
} from './firebase';
import type {
  CameraAspectRatio,
  DomainTransitionConfig,
  EffectivePresentationLayout,
  MeetingNote,
  MeetingRecord,
  ScreenQualityTier,
  SharedDocumentMeta,
  TtsVoiceName,
  VirtualBgMode,
} from './types';
import { generateRoomCode, playUnaryWavAudio } from './utils/audio';
import {
  buildInviteUrl,
  deleteGuestMeeting,
  loadGuestMeetings,
  normalizeRoomInput,
  parseInviteFromUrl,
  saveGuestMeeting,
} from './utils/invite';
import { isUltraLowRamDevice } from './utils/deviceTier';

const CAMERA_ASPECT_STORAGE_KEY = 'ziiyou_camera_aspect';

function detectIsPcDevice(): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return true;
  const ua = navigator.userAgent || '';
  const isMobileUa = /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini|Mobile/i.test(ua);
  const hasFinePointer = window.matchMedia?.('(any-pointer: fine)').matches ?? false;
  return !isMobileUa && (hasFinePointer || window.innerWidth >= 768);
}

function buildCameraConstraints(
  deviceId?: string,
  lowBw = false,
  aspectRatio: CameraAspectRatio = '16:9',
): MediaTrackConstraints {
  const ultraLow = isUltraLowRamDevice();
  const isFourThree = aspectRatio === '4:3';
  const width = ultraLow
    ? lowBw
      ? isFourThree
        ? 240
        : 320
      : isFourThree
        ? 360
        : 480
    : lowBw
      ? isFourThree
        ? 320
        : 426
      : isFourThree
        ? 640
        : 854;
  const height = ultraLow ? (lowBw ? 180 : 270) : lowBw ? 240 : 480;
  return {
    ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
    width: { ideal: width },
    height: { ideal: height },
    aspectRatio: { ideal: isFourThree ? 4 / 3 : 16 / 9 },
    frameRate: ultraLow ? { ideal: lowBw ? 12 : 16, max: 18 } : lowBw ? { ideal: 12, max: 15 } : { ideal: 24 },
  };
}

function createPeerId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `peer-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

export default function App() {
  const peerId = useMemo(() => createPeerId(), []);
  const incomingInvite = useMemo(() => parseInviteFromUrl(window.location.search), []);

  const [name, setName] = useState('Peserta');
  const [roomCode, setRoomCode] = useState(() => incomingInvite?.roomCode || generateRoomCode());
  const [roomPassword, setRoomPassword] = useState('');
  const [meetingTitle, setMeetingTitle] = useState(() => incomingInvite?.title || '');
  const [scheduledAt, setScheduledAt] = useState<number | undefined>(() => incomingInvite?.scheduledAt);
  const [roomError, setRoomError] = useState<string | null>(null);
  const [joined, setJoined] = useState(false);

  // Firebase Auth & Firestore state
  const [authReady, setAuthReady] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  const [savedMeetings, setSavedMeetings] = useState<MeetingRecord[]>([]);
  const [guestMeetings, setGuestMeetings] = useState<MeetingRecord[]>(() => loadGuestMeetings());
  const [meetingsLoading, setMeetingsLoading] = useState(false);
  const [activeMeetingId, setActiveMeetingId] = useState<string | null>(null);
  const [notes, setNotes] = useState<MeetingNote[]>([]);
  const [notesLoading, setNotesLoading] = useState(false);
  const lastSavedCountRef = useRef<number>(1);
  const ensuringMeetingRef = useRef<boolean>(false);
  const pendingDocRef = useRef<MeetingRecord | null>(null);
  const deletingMeetingIdsRef = useRef<Set<string>>(new Set());

  // Keep one stable MediaStream identity across the entire session so WebRTC stream.id never mutates
  const stableLocalStreamRef = useRef<MediaStream | null>(null);
  if (!stableLocalStreamRef.current && typeof MediaStream !== 'undefined') {
    stableLocalStreamRef.current = new MediaStream();
  }

  const [mediaRevision, setMediaRevision] = useState(0);
  const [rawVideoTrack, setRawVideoTrack] = useState<MediaStreamTrack | null>(null);
  const rawVideoTrackRef = useRef<MediaStreamTrack | null>(null);
  rawVideoTrackRef.current = rawVideoTrack;

  const [bgMode, setBgMode] = useState<VirtualBgMode>('none');
  const [blurAmount, setBlurAmount] = useState(14);
  const [bgImageUrl, setBgImageUrl] = useState<string | null>(null);
  const [customBgImages, setCustomBgImages] = useState<string[]>([]);
  const [bgMirror, setBgMirror] = useState(false);
  const [mirrorSelfView, setMirrorSelfView] = useState(true);

  const [localScreenStream, setLocalScreenStream] = useState<MediaStream | null>(null);
  const [screenRelayMode, setScreenRelayMode] = useState(false);
  const [handRaised, setHandRaised] = useState(false);
  const [isSpectating, setIsSpectating] = useState(false);
  const [screenQualityTierState, setScreenQualityTierState] = useState<ScreenQualityTier>('720p');
  const [camOn, setCamOn] = useState(false);
  const [micOn, setMicOn] = useState(false);
  const [mediaLoading, setMediaLoading] = useState(false);
  const [mediaError, setMediaError] = useState<string | null>(null);
  const mediaInitPromiseRef = useRef<Promise<void> | null>(null);

  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [selectedCamId, setSelectedCamId] = useState('');
  const [selectedMicId, setSelectedMicId] = useState('');
  const [selectedSpeakerId, setSelectedSpeakerId] = useState('');

  const [lowBandwidthMode, setLowBandwidthMode] = useState(false);
  const lowBandwidthRef = useRef(lowBandwidthMode);
  lowBandwidthRef.current = lowBandwidthMode;

  const isPcDevice = useMemo(() => detectIsPcDevice(), []);
  const [cameraAspect, setCameraAspect] = useState<CameraAspectRatio>(() => {
    if (!detectIsPcDevice()) return '16:9';
    try {
      const saved = window.localStorage.getItem(CAMERA_ASPECT_STORAGE_KEY);
      return saved === '4:3' ? '4:3' : '16:9';
    } catch {
      return '16:9';
    }
  });
  const cameraAspectRef = useRef<CameraAspectRatio>(cameraAspect);
  cameraAspectRef.current = cameraAspect;

  const [roomViewState, setRoomViewState] = useState<{
    viewMode: 'gallery' | 'speaker';
    pinnedPeerId: string | null;
    effectiveLayout: EffectivePresentationLayout;
  }>({
    viewMode: 'gallery',
    pinnedPeerId: null,
    effectiveLayout: 'top-bottom',
  });

  const [ttsLoading, setTtsLoading] = useState(false);
  const [ttsError, setTtsError] = useState<string | null>(null);
  const [activeTtsNotice, setActiveTtsNotice] = useState<{ senderName: string; text: string } | null>(null);
  const noticeTimerRef = useRef<number | null>(null);
  const [domainTransition, setDomainTransition] = useState<DomainTransitionConfig | null>(null);
  const [previewTransitionMode, setPreviewTransitionMode] = useState<DomainTransitionPreviewMode>('none');
  const [previewTransitionDraft, setPreviewTransitionDraft] = useState<DomainTransitionConfig | null>(null);
  const [openAdminTrigger, setOpenAdminTrigger] = useState(0);

  useEffect(() => {
    void fetchDomainTransitionConfig().then((cfg) => {
      if (cfg) setDomainTransition(cfg);
    });
  }, []);

  const localStream = stableLocalStreamRef.current;

  const { processedTrack, bgLoading, bgError, clearBgError } = useVirtualBackground({
    rawVideoTrack,
    camOn,
    mode: bgMode,
    blurAmount,
    bgImageUrl,
    mirrorBg: bgMirror,
    lowBandwidth: lowBandwidthMode,
    cameraAspect: isPcDevice ? cameraAspect : '16:9',
  });

  // Auth readiness gate
  useEffect(() => {
    const unsub = onAuthStateChanged(
      auth,
      (nextUser) => {
        setUser(nextUser);
        setAuthReady(true);
        if (nextUser) {
          if (nextUser.displayName) {
            setName((prev) => (prev === 'Peserta' || !prev.trim() ? nextUser.displayName! : prev));
          }
          void syncUserProfile(nextUser).catch(() => undefined);
        } else {
          setSavedMeetings([]);
          setActiveMeetingId(null);
          setNotes([]);
        }
      },
      () => {
        setAuthReady(true);
      },
    );
    return unsub;
  }, []);

  const loadMeetings = useCallback(async (uid: string) => {
    setMeetingsLoading(true);
    try {
      const list = await fetchUserMeetings(uid);
      setSavedMeetings(list);
    } finally {
      setMeetingsLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!authReady || !user?.uid) return;
    void loadMeetings(user.uid);
  }, [authReady, user?.uid, loadMeetings]);

  const handleSignIn = useCallback(async () => {
    setAuthBusy(true);
    setAuthError(null);
    try {
      await signInWithGoogle();
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Gagal masuk dengan Google.');
    } finally {
      setAuthBusy(false);
    }
  }, []);

  const handleSignOut = useCallback(async () => {
    setAuthBusy(true);
    setAuthError(null);
    try {
      await signOutGoogle();
    } finally {
      setAuthBusy(false);
    }
  }, []);

  const replaceStreamTracks = useCallback((nextTracks: MediaStreamTrack[]) => {
    const stream = stableLocalStreamRef.current;
    if (!stream) return;

    const nextVideo = nextTracks.find((t) => t.kind === 'video') ?? null;
    if (rawVideoTrackRef.current && rawVideoTrackRef.current !== nextVideo) {
      rawVideoTrackRef.current.stop();
    }
    setRawVideoTrack(nextVideo);

    for (const oldTrack of stream.getTracks()) {
      stream.removeTrack(oldTrack);
      oldTrack.stop();
    }
    for (const t of nextTracks) {
      stream.addTrack(t);
    }
    setMediaRevision((r) => r + 1);
  }, []);

  // Keep stableLocalStreamRef's video track synced between raw camera and processed virtual background
  useEffect(() => {
    const stream = stableLocalStreamRef.current;
    if (!stream) return;

    const desiredVideo =
      camOn && rawVideoTrack
        ? bgMode !== 'none' && processedTrack && processedTrack.readyState === 'live'
          ? processedTrack
          : rawVideoTrack
        : null;

    const currentVideos = stream.getVideoTracks();
    if (
      currentVideos.length === 1 &&
      desiredVideo &&
      currentVideos[0].id === desiredVideo.id
    ) {
      return;
    }
    if (currentVideos.length === 0 && !desiredVideo) {
      return;
    }

    for (const oldVid of currentVideos) {
      stream.removeTrack(oldVid);
      // Only stop processed canvas tracks here; rawVideoTrack is managed by camera lifecycle
      if (oldVid !== rawVideoTrack) {
        oldVid.stop();
      }
    }
    if (desiredVideo && desiredVideo.readyState === 'live') {
      stream.addTrack(desiredVideo);
    }
    setMediaRevision((r) => r + 1);
  }, [camOn, rawVideoTrack, processedTrack, bgMode]);

  const refreshDevices = useCallback(async () => {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    try {
      const list = await navigator.mediaDevices.enumerateDevices();
      setDevices(list);
      const cams = list.filter((d) => d.kind === 'videoinput');
      const mics = list.filter((d) => d.kind === 'audioinput');
      const speakers = list.filter((d) => d.kind === 'audiooutput');
      setSelectedCamId((prev) =>
        prev && cams.some((d) => d.deviceId === prev) ? prev : (cams[0]?.deviceId || ''),
      );
      setSelectedMicId((prev) =>
        prev && mics.some((d) => d.deviceId === prev) ? prev : (mics[0]?.deviceId || ''),
      );
      setSelectedSpeakerId((prev) =>
        prev && speakers.some((d) => d.deviceId === prev) ? prev : (speakers[0]?.deviceId || ''),
      );
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    const md = navigator.mediaDevices;
    if (!md || typeof md.addEventListener !== 'function') return;
    const onChange = () => {
      void refreshDevices();
    };
    md.addEventListener('devicechange', onChange);
    return () => md.removeEventListener('devicechange', onChange);
  }, [refreshDevices]);

  const stopAllMedia = useCallback(() => {
    rawVideoTrackRef.current?.stop();
    setRawVideoTrack(null);
    const stream = stableLocalStreamRef.current;
    if (stream) {
      for (const t of stream.getTracks()) {
        stream.removeTrack(t);
        t.stop();
      }
    }
    setCamOn(false);
    setMicOn(false);
    setMediaError(null);
    setMediaRevision((r) => r + 1);
  }, []);

  const initMedia = useCallback(
    async (camId?: string, micId?: string) => {
      if (!navigator.mediaDevices?.getUserMedia) {
        setMediaError('Browser tidak mendukung akses kamera dan mikrofon.');
        return;
      }
      setMediaLoading(true);
      setMediaError(null);

      replaceStreamTracks([]);

      const tryGetCamAndMic = async (cId?: string, mId?: string) => {
        try {
          return await navigator.mediaDevices.getUserMedia({
            video: buildCameraConstraints(cId, lowBandwidthRef.current, cameraAspectRef.current),
            audio: mId ? { deviceId: { exact: mId } } : true,
          });
        } catch (err) {
          const name = err instanceof Error ? err.name : '';
          if ((cId || mId) && (name === 'OverconstrainedError' || name === 'NotFoundError' || name === 'ConstraintNotSatisfiedError')) {
            return navigator.mediaDevices.getUserMedia({
              video: buildCameraConstraints(undefined, lowBandwidthRef.current, cameraAspectRef.current),
              audio: true,
            });
          }
          throw err;
        }
      };

      try {
        const captured = await tryGetCamAndMic(camId, micId);
        replaceStreamTracks(captured.getTracks());
        setCamOn(captured.getVideoTracks().length > 0);
        setMicOn(captured.getAudioTracks().length > 0);
        await refreshDevices();
      } catch {
        try {
          let audioOnly: MediaStream;
          try {
            audioOnly = await navigator.mediaDevices.getUserMedia({
              audio: micId ? { deviceId: { exact: micId } } : true,
              video: false,
            });
          } catch (audioErr) {
            const errName = audioErr instanceof Error ? audioErr.name : '';
            if (micId && (errName === 'OverconstrainedError' || errName === 'NotFoundError' || errName === 'ConstraintNotSatisfiedError')) {
              audioOnly = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
            } else {
              throw audioErr;
            }
          }
          replaceStreamTracks(audioOnly.getTracks());
          setCamOn(false);
          setMicOn(audioOnly.getAudioTracks().length > 0);
          setMediaError('Kamera tidak tersedia atau izin ditolak. Mikrofon tetap aktif.');
          await refreshDevices();
        } catch {
          replaceStreamTracks([]);
          setCamOn(false);
          setMicOn(false);
          setMediaError(
            'Izin kamera dan mikrofon belum diberikan. Anda tetap dapat masuk ke ruang dan mengaktifkannya nanti.',
          );
        }
      } finally {
        setMediaLoading(false);
      }
    },
    [refreshDevices, replaceStreamTracks],
  );

  const ensureMedia = useCallback(async () => {
    const stream = stableLocalStreamRef.current;
    const hasLiveTrack = Boolean(stream?.getTracks().some((t) => t.readyState === 'live'));
    if (hasLiveTrack) return;
    if (mediaInitPromiseRef.current) {
      return mediaInitPromiseRef.current;
    }
    const p = initMedia(selectedCamId || undefined, selectedMicId || undefined).finally(() => {
      mediaInitPromiseRef.current = null;
    });
    mediaInitPromiseRef.current = p;
    return p;
  }, [initMedia, selectedCamId, selectedMicId]);

  useEffect(() => {
    return () => {
      rawVideoTrackRef.current?.stop();
      stableLocalStreamRef.current?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  const handleToggleMic = useCallback(async () => {
    const stream = stableLocalStreamRef.current;
    if (!stream) return;

    const audioTracks = stream.getAudioTracks().filter((t) => t.readyState === 'live');
    if (audioTracks.length > 0) {
      const next = !micOn;
      audioTracks.forEach((t) => {
        t.enabled = next;
      });
      setMicOn(next);
      setMediaRevision((r) => r + 1);
      return;
    }

    try {
      let audioStream: MediaStream;
      try {
        audioStream = await navigator.mediaDevices.getUserMedia({
          audio: selectedMicId ? { deviceId: { exact: selectedMicId } } : true,
        });
      } catch (err) {
        const errName = err instanceof Error ? err.name : '';
        if (selectedMicId && (errName === 'OverconstrainedError' || errName === 'NotFoundError' || errName === 'ConstraintNotSatisfiedError')) {
          audioStream = await navigator.mediaDevices.getUserMedia({ audio: true });
        } else {
          throw err;
        }
      }
      const newTrack = audioStream.getAudioTracks()[0];
      if (!newTrack) {
        setMicOn(false);
        return;
      }
      stream.addTrack(newTrack);
      setMicOn(true);
      setMediaError(null);
      setMediaRevision((r) => r + 1);
      await refreshDevices();
    } catch {
      setMicOn(false);
      setMediaError('Tidak dapat mengakses mikrofon.');
    }
  }, [micOn, selectedMicId, refreshDevices]);

  const handleToggleCam = useCallback(async () => {
    const stream = stableLocalStreamRef.current;
    if (!stream) return;

    if (camOn) {
      rawVideoTrackRef.current?.stop();
      setRawVideoTrack(null);
      for (const t of stream.getVideoTracks()) {
        t.stop();
        stream.removeTrack(t);
      }
      setCamOn(false);
      setMediaRevision((r) => r + 1);
      return;
    }

    try {
      let camStream: MediaStream;
      try {
        camStream = await navigator.mediaDevices.getUserMedia({
          video: buildCameraConstraints(selectedCamId || undefined, lowBandwidthRef.current, cameraAspectRef.current),
        });
      } catch (err) {
        const errName = err instanceof Error ? err.name : '';
        if (selectedCamId && (errName === 'OverconstrainedError' || errName === 'NotFoundError' || errName === 'ConstraintNotSatisfiedError')) {
          camStream = await navigator.mediaDevices.getUserMedia({
            video: buildCameraConstraints(undefined, lowBandwidthRef.current, cameraAspectRef.current),
          });
        } else {
          throw err;
        }
      }
      const newVideoTrack = camStream.getVideoTracks()[0];
      if (!newVideoTrack) return;
      setRawVideoTrack(newVideoTrack);
      stream.addTrack(newVideoTrack);
      setCamOn(true);
      setMediaError(null);
      setMediaRevision((r) => r + 1);
      await refreshDevices();
    } catch {
      setCamOn(false);
      setMediaError('Tidak dapat mengakses kamera.');
    }
  }, [camOn, selectedCamId, refreshDevices]);

  // Adaptive camera resolution, aspect ratio (PC 16:9 or 4:3), and framerate
  useEffect(() => {
    if (!rawVideoTrack || rawVideoTrack.readyState !== 'live') return;
    rawVideoTrack
      .applyConstraints(
        buildCameraConstraints(undefined, lowBandwidthMode, cameraAspect),
      )
      .catch(() => undefined);
  }, [rawVideoTrack, lowBandwidthMode, cameraAspect]);

  const handleChangeCameraAspect = useCallback((nextAspect: CameraAspectRatio) => {
    setCameraAspect(nextAspect);
    try {
      window.localStorage.setItem(CAMERA_ASPECT_STORAGE_KEY, nextAspect);
    } catch {
      // ignore storage errors
    }
    const track = rawVideoTrackRef.current;
    if (track && track.readyState === 'live') {
      track
        .applyConstraints(buildCameraConstraints(undefined, lowBandwidthRef.current, nextAspect))
        .catch(() => undefined);
    }
  }, []);

  const handleUploadBgFile = useCallback(async (file: File): Promise<void> => {
    const loadImage = (src: string): Promise<HTMLImageElement> =>
      new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error('Format gambar tidak dapat dibaca.'));
        img.src = src;
      });

    const objectUrl = URL.createObjectURL(file);
    try {
      const img = await loadImage(objectUrl);
      const maxWidth = 1280;
      const scale = img.width > maxWidth ? maxWidth / img.width : 1;
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(2, Math.round(img.width * scale));
      canvas.height = Math.max(2, Math.round(img.height * scale));
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('Gagal memproses gambar latar.');
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      const dataUrl = canvas.toDataURL('image/jpeg', 0.86);
      setCustomBgImages((prev) => [dataUrl, ...prev.filter((u) => u !== dataUrl)].slice(0, 6));
      setBgImageUrl(dataUrl);
      setBgMode('image');
      clearBgError();
    } finally {
      URL.revokeObjectURL(objectUrl);
    }
  }, [clearBgError]);

  const handleSelectBgNone = useCallback(() => {
    clearBgError();
    setBgMode('none');
  }, [clearBgError]);

  const handleSelectBgBlur = useCallback(() => {
    clearBgError();
    setBgMode('blur');
  }, [clearBgError]);

  const handleSelectBgImage = useCallback(
    (url: string) => {
      clearBgError();
      setBgImageUrl(url);
      setBgMode('image');
    },
    [clearBgError],
  );

  const handleSelectCam = useCallback(
    async (deviceId: string) => {
      setSelectedCamId(deviceId);
      await initMedia(deviceId, selectedMicId || undefined);
    },
    [initMedia, selectedMicId],
  );

  const handleSelectMic = useCallback(
    async (deviceId: string) => {
      setSelectedMicId(deviceId);
      const stream = stableLocalStreamRef.current;
      if (!stream || (!joined && stream.getTracks().length === 0)) {
        await initMedia(selectedCamId || undefined, deviceId);
        return;
      }

      try {
        let audioStream: MediaStream;
        try {
          audioStream = await navigator.mediaDevices.getUserMedia({
            audio: deviceId ? { deviceId: { exact: deviceId } } : true,
          });
        } catch (err) {
          const errName = err instanceof Error ? err.name : '';
          if (deviceId && (errName === 'OverconstrainedError' || errName === 'NotFoundError' || errName === 'ConstraintNotSatisfiedError')) {
            audioStream = await navigator.mediaDevices.getUserMedia({ audio: true });
          } else {
            throw err;
          }
        }
        const newAudioTrack = audioStream.getAudioTracks()[0];
        if (!newAudioTrack) return;

        for (const oldAudio of stream.getAudioTracks()) {
          stream.removeTrack(oldAudio);
          oldAudio.stop();
        }
        newAudioTrack.enabled = micOn;
        stream.addTrack(newAudioTrack);
        setMediaError(null);
        setMediaRevision((r) => r + 1);
        await refreshDevices();
      } catch {
        setMediaError('Tidak dapat mengganti perangkat mikrofon yang dipilih.');
      }
    },
    [initMedia, joined, micOn, refreshDevices, selectedCamId],
  );

  const handleStopFullScreenShare = useCallback(() => {
    setLocalScreenStream((prev) => {
      prev?.getTracks().forEach((t) => t.stop());
      return null;
    });
  }, []);

  const showTtsBanner = useCallback((notice: { senderName: string; text: string }) => {
    setActiveTtsNotice(notice);
    if (noticeTimerRef.current !== null) {
      window.clearTimeout(noticeTimerRef.current);
    }
    noticeTimerRef.current = window.setTimeout(() => {
      setActiveTtsNotice(null);
    }, 6000);
  }, []);

  const ttsAudioBridgeRef = useRef<{
    audioCtx: AudioContext | null;
    mixerDest: MediaStreamAudioDestinationNode | null;
  }>({ audioCtx: null, mixerDest: null });

  const roomErrorHandlerRef = useRef<(message: string) => void>(() => undefined);
  const onRoomErrorBridge = useCallback((message: string) => {
    roomErrorHandlerRef.current(message);
  }, []);

  const sendRelayBridgeRef = useRef<(payload: AdaptiveRelayFramePayload) => boolean>(() => false);
  const stopRelayBridgeRef = useRef<() => void>(() => undefined);

  const handleRelayFrameBridge = useCallback((payload: AdaptiveRelayFramePayload) => {
    return sendRelayBridgeRef.current(payload);
  }, []);

  const handleStopRelayBridge = useCallback(() => {
    stopRelayBridgeRef.current();
  }, []);

  const { adaptiveP2PStream, isScreenMoving, currentFps } = useAdaptiveScreenShare({
    rawScreenStream: localScreenStream,
    relayMode: screenRelayMode,
    qualityTier: screenQualityTierState,
    onSendRelayFrame: handleRelayFrameBridge,
    onStopRelay: handleStopRelayBridge,
  });

  const room = useMeetingRoom({
    roomId: roomCode,
    roomPassword,
    peerId,
    name: name.trim() || 'Peserta',
    joined,
    camOn,
    micOn,
    screenSharing: Boolean(localScreenStream),
    handRaised,
    screenMoving: isScreenMoving,
    lowBandwidth: lowBandwidthMode,
    localStream,
    localScreenStream: adaptiveP2PStream,
    mediaRevision,
    ttsAudioBridgeRef,
    onIncomingTtsNotice: showTtsBanner,
    onRoomError: onRoomErrorBridge,
  });

  sendRelayBridgeRef.current = room.sendScreenRelayFrame;
  stopRelayBridgeRef.current = room.stopScreenRelay;

  useEffect(() => {
    setScreenQualityTierState(room.screenQualityTier);
  }, [room.screenQualityTier]);

  useEffect(() => {
    setScreenRelayMode(room.participants.length >= 50);
  }, [room.participants.length]);

  const hasActivePresentation =
    Boolean(localScreenStream) ||
    Boolean(room.relayedScreen) ||
    room.remoteScreenStreams.size > 0 ||
    Boolean(room.sharedDocument) ||
    Boolean(room.sharedSnapshot);

  useEffect(() => {
    setLowBandwidthMode(hasActivePresentation || room.participants.length > 12);
  }, [hasActivePresentation, room.participants.length]);

  const recorder = useMeetingRecorder({
    roomCode,
    localPeerId: peerId,
    localName: name,
    localCamOn: camOn,
    localStream,
    localScreenStream,
    relayedScreen: room.relayedScreen,
    participants: room.participants,
    remoteStreams: room.remoteStreams,
    remoteScreenStreams: room.remoteScreenStreams,
    sharedSnapshot: room.sharedSnapshot,
    sharedDocument: room.sharedDocument,
    annotations: room.annotations,
    effectiveLayout: roomViewState.effectiveLayout,
    presentationViewport: room.presentationViewport,
    viewMode: roomViewState.viewMode,
    pinnedPeerId: roomViewState.pinnedPeerId,
  });

  useEffect(() => {
    ttsAudioBridgeRef.current.audioCtx = recorder.audioCtxRef.current;
    ttsAudioBridgeRef.current.mixerDest = recorder.mixerDestRef.current;
    roomErrorHandlerRef.current = (message: string) => {
      if (recorder.isRecording) {
        recorder.stopRecording();
      }
      handleStopFullScreenShare();
      stopAllMedia();
      ensuringMeetingRef.current = false;
      pendingDocRef.current = null;
      setJoined(false);
      setActiveMeetingId(null);
      setNotes([]);
      setRoomError(message);
    };
  });

  // Update participantCount in Firestore when participant count increases (no-op writes skipped)
  useEffect(() => {
    if (!joined || !activeMeetingId || !user) return;
    const count = Math.max(1, room.participants.length);
    if (count > lastSavedCountRef.current) {
      lastSavedCountRef.current = count;
      void updateMeetingParticipantCount(activeMeetingId, count).catch(() => undefined);
    }
  }, [joined, activeMeetingId, user, room.participants.length]);

  const formatDisplayMediaError = useCallback((err: unknown): string => {
    const raw = err instanceof Error ? err.message : String(err);
    const name = err instanceof Error ? err.name : '';
    const lower = raw.toLowerCase();

    if (lower.includes('permissions policy') || lower.includes('disallowed')) {
      return 'Berbagi layar diblokir oleh kebijakan iframe preview. Buka halaman aplikasi ini di tab browser baru untuk memakai Share Layar, atau gunakan fitur Unggah Gambar.';
    }
    if (name === 'NotAllowedError' || lower.includes('permission denied')) {
      return 'Izin berbagi layar ditolak atau dibatalkan. Pastikan Anda memilih layar/jendela saat popup muncul dan izin Screen Recording browser/perangkat aktif.';
    }
    if (name === 'NotFoundError') {
      return 'Tidak ditemukan layar atau jendela yang dapat dibagikan.';
    }
    if (name === 'NotSupportedError' || name === 'TypeError') {
      return 'Browser atau perangkat ini tidak mendukung Share Layar langsung. Silakan gunakan opsi Unggah Gambar / Screenshot.';
    }
    return raw || 'Gagal memulai berbagi layar.';
  }, []);

  const handleStartFullScreenShare = useCallback(
    async (withAudio: boolean) => {
      if (!navigator.mediaDevices?.getDisplayMedia) {
        throw new Error(
          'Browser atau perangkat ini (misalnya browser HP) tidak mendukung Share Layar langsung. Gunakan opsi Unggah Gambar untuk membagikan tangkapan layar.',
        );
      }

      const preferredVideoConstraints: MediaTrackConstraints = {
        height: { ideal: 720, max: 1080 },
        frameRate: { ideal: 25, max: 30 },
      };

      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getDisplayMedia({
          video: preferredVideoConstraints,
          audio: withAudio,
        });
      } catch (firstErr) {
        const errName = firstErr instanceof Error ? firstErr.name : '';
        if (errName === 'OverconstrainedError' || errName === 'ConstraintNotSatisfiedError') {
          try {
            stream = await navigator.mediaDevices.getDisplayMedia({
              video: true,
              audio: withAudio,
            });
          } catch (fallbackErr) {
            const fbName = fallbackErr instanceof Error ? fallbackErr.name : '';
            if (withAudio && fbName !== 'NotAllowedError' && fbName !== 'AbortError') {
              try {
                stream = await navigator.mediaDevices.getDisplayMedia({
                  video: true,
                  audio: false,
                });
              } catch (retryErr) {
                throw new Error(formatDisplayMediaError(retryErr));
              }
            } else {
              throw new Error(formatDisplayMediaError(fallbackErr));
            }
          }
        } else if (withAudio && errName !== 'NotAllowedError' && errName !== 'AbortError') {
          try {
            stream = await navigator.mediaDevices.getDisplayMedia({
              video: preferredVideoConstraints,
              audio: false,
            });
          } catch (retryErr) {
            throw new Error(formatDisplayMediaError(retryErr));
          }
        } else {
          throw new Error(formatDisplayMediaError(firstErr));
        }
      }

      const videoTrack = stream.getVideoTracks()[0];
      if (videoTrack) {
        if ('contentHint' in videoTrack) {
          try {
            videoTrack.contentHint = 'detail';
          } catch {
            // ignore read-only contentHint
          }
        }
        videoTrack.onended = () => {
          stream.getTracks().forEach((t) => t.stop());
          setLocalScreenStream((curr) => (curr === stream ? null : curr));
        };
      }
      if (room.sharedSnapshot) {
        room.clearSnapshot();
      }
      if (room.sharedDocument) {
        room.clearDocument();
      }
      setScreenRelayMode(room.participants.length >= 50);
      setLocalScreenStream((prev) => {
        prev?.getTracks().forEach((t) => t.stop());
        return stream;
      });
    },
    [room, formatDisplayMediaError],
  );

  const handleSpeakTts = useCallback(
    async (params: {
      text: string;
      voiceName: TtsVoiceName;
      mode: 'single' | 'dialogue';
      style: string;
    }) => {
      setTtsLoading(true);
      setTtsError(null);
      try {
        const res = await fetch('/api/tts', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            text: params.text,
            voiceName: params.voiceName,
            mode: params.mode,
            style: params.style,
          }),
        });
        const data = (await res.json()) as { audioBase64?: string; error?: string };
        if (!res.ok || !data.audioBase64) {
          throw new Error(data.error || 'Gagal membuat suara dari teks.');
        }

        room.sendChatMessage(params.text, true);
        room.broadcastTtsAudio(data.audioBase64, params.text);
        showTtsBanner({ senderName: name.trim() || 'Anda', text: params.text });

        await playUnaryWavAudio(
          data.audioBase64,
          recorder.audioCtxRef.current,
          recorder.mixerDestRef.current,
        );
      } catch (err) {
        setTtsError(err instanceof Error ? err.message : 'Gagal membacakan suara.');
      } finally {
        setTtsLoading(false);
      }
    },
    [room, name, showTtsBanner, recorder.audioCtxRef, recorder.mixerDestRef],
  );

  const handleCaptureScreenSnapshot = useCallback(async () => {
    if (!navigator.mediaDevices?.getDisplayMedia) {
      throw new Error(
        'Browser atau perangkat ini tidak mendukung pengambilan tangkapan layar otomatis. Gunakan opsi Unggah Gambar.',
      );
    }

    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getDisplayMedia({
        video: true,
        audio: false,
      });
    } catch (err) {
      throw new Error(formatDisplayMediaError(err));
    }

    try {
      const video = document.createElement('video');
      video.srcObject = stream;
      video.muted = true;
      await video.play();

      await new Promise<void>((resolve) => {
        if (video.readyState >= 2 && video.videoWidth > 0) {
          setTimeout(resolve, 120);
        } else {
          video.onloadeddata = () => setTimeout(resolve, 120);
        }
      });

      const canvas = document.createElement('canvas');
      const maxWidth = 1600;
      const scale = video.videoWidth > maxWidth ? maxWidth / video.videoWidth : 1;
      canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
      canvas.height = Math.max(1, Math.round(video.videoHeight * scale));

      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('Gagal memproses gambar tangkapan layar.');
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

      const dataUrl = canvas.toDataURL('image/jpeg', 0.88);
      handleStopFullScreenShare();
      room.shareSnapshot(dataUrl, 'Tangkapan Layar');
    } finally {
      stream.getTracks().forEach((t) => t.stop());
    }
  }, [room, handleStopFullScreenShare, formatDisplayMediaError]);

  const handleUploadSnapshotFile = useCallback(
    async (file: File): Promise<void> => {
      const loadImage = (src: string): Promise<HTMLImageElement> =>
        new Promise((resolve, reject) => {
          const img = new Image();
          img.onload = () => resolve(img);
          img.onerror = () => reject(new Error('Format gambar tidak dapat dibaca oleh browser.'));
          img.src = src;
        });

      const objectUrl = URL.createObjectURL(file);
      try {
        let img: HTMLImageElement;
        try {
          img = await loadImage(objectUrl);
        } catch {
          const dataUrl = await new Promise<string>((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => {
              const res = typeof reader.result === 'string' ? reader.result : '';
              if (!res.startsWith('data:image/')) {
                reject(new Error('File yang dipilih bukan gambar yang valid.'));
                return;
              }
              resolve(res);
            };
            reader.onerror = () => reject(new Error('Gagal membaca file gambar dari perangkat.'));
            reader.readAsDataURL(file);
          });
          img = await loadImage(dataUrl);
        }

        const maxWidth = 1600;
        const scale = img.width > maxWidth ? maxWidth / img.width : 1;
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(img.width * scale));
        canvas.height = Math.max(1, Math.round(img.height * scale));
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          throw new Error('Gagal memproses gambar untuk ditampilkan.');
        }
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        handleStopFullScreenShare();
        room.shareSnapshot(canvas.toDataURL('image/jpeg', 0.88), file.name || 'Tangkapan Layar');
      } finally {
        URL.revokeObjectURL(objectUrl);
      }
    },
    [room, handleStopFullScreenShare],
  );

  const handleUploadDocumentFile = useCallback(
    async (file: File, onProgress?: (status: string) => void): Promise<void> => {
      onProgress?.('Menyiapkan pembaca dokumen...');
      const { parseProjectDocumentFile } = await import('./utils/documentParser');
      const parsed = await parseProjectDocumentFile(file, onProgress);
      onProgress?.('Mengunggah materi ke ruang rapat...');

      const uploadOnce = async () =>
        fetch(`/api/rooms/${encodeURIComponent(roomCode)}/document`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            peerId,
            title: parsed.title,
            fileType: parsed.fileType,
            aspectRatio: parsed.aspectRatio,
            pages: parsed.pages,
          }),
        });

      let res: Response;
      try {
        res = await uploadOnce();
      } catch {
        onProgress?.('Menyambung ulang & mengirim ulang materi...');
        await new Promise((r) => window.setTimeout(r, 2500));
        res = await uploadOnce();
      }

      if (res.status === 403 || res.status === 404) {
        onProgress?.('Menunggu koneksi ruang rapat pulih...');
        await new Promise((r) => window.setTimeout(r, 2500));
        res = await uploadOnce();
      }

      const data = (await res.json()) as { document?: SharedDocumentMeta; error?: string };
      if (!res.ok || !data.document) {
        throw new Error(data.error || 'Gagal membagikan file materi ke ruang rapat.');
      }
      handleStopFullScreenShare();
      room.setSharedDocument(data.document);
    },
    [roomCode, peerId, handleStopFullScreenShare, room],
  );

  useEffect(() => {
    if (!joined) return;
    const onPaste = (e: ClipboardEvent) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      for (const item of items) {
        if (item.type.startsWith('image/')) {
          const file = item.getAsFile();
          if (file) {
            void handleUploadSnapshotFile(file).catch(() => undefined);
            break;
          }
        }
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [joined, handleUploadSnapshotFile]);

  const ensureActiveMeetingDoc = useCallback(
    async (
      cleanCode: string,
      existingDoc?: MeetingRecord | null,
      overridePasscode?: string,
      overrideTitle?: string,
      overrideScheduledAt?: number,
    ) => {
      if (!user || ensuringMeetingRef.current) return;
      ensuringMeetingRef.current = true;
      lastSavedCountRef.current = existingDoc?.participantCount ?? 1;
      const effectivePasscode = overridePasscode ?? roomPassword;
      const effectiveTitle = (overrideTitle ?? meetingTitle).trim() || `Rapat ${cleanCode}`;
      const effectiveSched = overrideScheduledAt ?? scheduledAt;

      try {
        if (existingDoc && existingDoc.status === 'scheduled') {
          await activateScheduledMeeting(existingDoc.id, effectivePasscode || existingDoc.passcode);
          setActiveMeetingId(existingDoc.id);
          setSavedMeetings((prev) =>
            prev.map((m) => (m.id === existingDoc.id ? { ...m, status: 'active' } : m)),
          );
          setNotesLoading(true);
          try {
            const list = await fetchMeetingNotes(existingDoc.id);
            setNotes(list);
          } finally {
            setNotesLoading(false);
          }
          return;
        }

        if (existingDoc && existingDoc.status === 'active') {
          setActiveMeetingId(existingDoc.id);
          setNotesLoading(true);
          try {
            const list = await fetchMeetingNotes(existingDoc.id);
            setNotes(list);
          } finally {
            setNotesLoading(false);
          }
          return;
        }

        const created = await createMeetingRecord({
          ownerId: user.uid,
          roomCode: cleanCode,
          title: effectiveTitle,
          status: 'active',
          participantCount: 1,
          scheduledAt: effectiveSched,
          passcode: effectivePasscode,
        });
        setActiveMeetingId(created.id);
        setNotes([]);
        setSavedMeetings((prev) => [created, ...prev]);
      } finally {
        ensuringMeetingRef.current = false;
      }
    },
    [user, meetingTitle, roomPassword, scheduledAt],
  );

  // Create or activate the Firestore meeting doc only after WebSocket admission succeeds
  useEffect(() => {
    if (joined && user && !activeMeetingId && !isSpectating && room.participants.length > 0) {
      const targetDoc = pendingDocRef.current;
      pendingDocRef.current = null;
      void ensureActiveMeetingDoc(roomCode, targetDoc).catch(() => undefined);
    }
  }, [joined, user, activeMeetingId, isSpectating, room.participants.length, roomCode, ensureActiveMeetingDoc]);

  const joinWithCode = useCallback(
    (
      rawCode: string,
      existingDoc?: MeetingRecord,
      overrideTitle?: string,
      overrideSched?: number,
    ) => {
      const cleanCode = sanitizeRoomCodeForDb(normalizeRoomInput(rawCode) || rawCode);
      setRoomError(null);
      setRoomCode(cleanCode);
      pendingDocRef.current = existingDoc ?? null;
      const nextUrl = buildInviteUrl({
        roomCode: cleanCode,
        title: overrideTitle ?? meetingTitle,
        scheduledAt: overrideSched ?? scheduledAt,
      });
      const parsedUrl = new URL(nextUrl);
      window.history.replaceState(null, '', `${parsedUrl.pathname}${parsedUrl.search}`);
      setJoined(true);
      void ensureMedia();
    },
    [meetingTitle, scheduledAt, ensureMedia],
  );

  const handleJoin = useCallback(() => {
    joinWithCode(roomCode);
  }, [joinWithCode, roomCode]);

  const handleNewMeeting = useCallback(() => {
    const freshCode = generateRoomCode();
    setScheduledAt(undefined);
    joinWithCode(freshCode, undefined, meetingTitle, undefined);
  }, [joinWithCode, meetingTitle]);

  const handleScheduleMeeting = useCallback(
    async (params: {
      title: string;
      roomCode: string;
      password: string;
      scheduledAt: number;
    }): Promise<MeetingRecord> => {
      const cleanCode = sanitizeRoomCodeForDb(normalizeRoomInput(params.roomCode));
      if (user) {
        const created = await createMeetingRecord({
          ownerId: user.uid,
          roomCode: cleanCode,
          title: params.title,
          status: 'scheduled',
          participantCount: 1,
          scheduledAt: params.scheduledAt,
          passcode: params.password,
        });
        setSavedMeetings((prev) => [created, ...prev]);
        return created;
      }

      const now = Date.now();
      const guestRecord: MeetingRecord = {
        id: `guest-${now}-${Math.random().toString(36).slice(2, 7)}`,
        ownerId: 'guest',
        roomCode: cleanCode,
        title: params.title.trim() || `Rapat ${cleanCode}`,
        status: 'scheduled',
        participantCount: 1,
        scheduledAt: params.scheduledAt,
        hasPassword: Boolean(params.password.trim()),
        passcode: params.password.trim() || undefined,
        createdAt: now,
        updatedAt: now,
      };
      setGuestMeetings(saveGuestMeeting(guestRecord));
      return guestRecord;
    },
    [user],
  );

  const handleJoinSavedMeeting = useCallback(
    (meeting: MeetingRecord) => {
      const nextPass = meeting.passcode ?? '';
      setMeetingTitle(meeting.title);
      setScheduledAt(meeting.scheduledAt);
      setRoomPassword(nextPass);
      joinWithCode(meeting.roomCode, meeting, meeting.title, meeting.scheduledAt);
    },
    [joinWithCode],
  );

  const handleDeleteSavedMeeting = useCallback(
    async (meetingId: string) => {
      if (user) {
        if (deletingMeetingIdsRef.current.has(meetingId)) return;
        deletingMeetingIdsRef.current.add(meetingId);
        setAuthError(null);
        try {
          await deleteMeetingRecord(meetingId);
          setSavedMeetings((prev) => prev.filter((m) => m.id !== meetingId));
          if (activeMeetingId === meetingId) {
            setActiveMeetingId(null);
            setNotes([]);
          }
        } catch {
          setAuthError('Gagal menghapus jadwal rapat. Coba muat ulang halaman lalu coba lagi.');
        } finally {
          deletingMeetingIdsRef.current.delete(meetingId);
        }
      } else {
        setGuestMeetings(deleteGuestMeeting(meetingId));
      }
    },
    [user, activeMeetingId],
  );

  const handleAddNote = useCallback(
    async (content: string) => {
      if (!user || !activeMeetingId) return;
      const created = await addMeetingNote({
        meetingId: activeMeetingId,
        authorId: user.uid,
        authorName: name.trim() || user.displayName || 'Peserta',
        content,
      });
      setNotes((prev) => [...prev, created]);
    },
    [user, activeMeetingId, name],
  );

  const handleDeleteNote = useCallback(
    async (noteId: string) => {
      if (!activeMeetingId) return;
      await deleteMeetingNote(activeMeetingId, noteId);
      setNotes((prev) => prev.filter((n) => n.id !== noteId));
    },
    [activeMeetingId],
  );

  const handleLeaveRoom = useCallback(() => {
    if (recorder.isRecording) {
      recorder.stopRecording();
    }
    handleStopFullScreenShare();
    stopAllMedia();
    const docIdToEnd = activeMeetingId;
    ensuringMeetingRef.current = false;
    pendingDocRef.current = null;
    setHandRaised(false);
    setScreenRelayMode(false);
    setJoined(false);
    setActiveMeetingId(null);
    setNotes([]);
    const wasSpectating = isSpectating;
    setIsSpectating(false);
    setName((prev) => prev.replace(/^\[Spectator\]\s*/, ''));
    if (user && docIdToEnd && !wasSpectating) {
      void endMeetingRecord(docIdToEnd)
        .then(() => loadMeetings(user.uid))
        .catch(() => undefined);
    }
  }, [recorder, handleStopFullScreenShare, stopAllMedia, activeMeetingId, user, isSpectating, loadMeetings]);

  if (!joined) {
    return (
      <>
        <DomainTransitionOverlay
          config={previewTransitionMode !== 'none' ? previewTransitionDraft : domainTransition}
          previewMode={previewTransitionMode}
          onClosePreview={() => setPreviewTransitionMode('none')}
          isAdminUser={user?.email === 'ahmadghazi413@gmail.com'}
          onOpenAdminFromBlock={() => {
            setDomainTransition((prev) => (prev ? { ...prev, enabled: false } : prev));
            setOpenAdminTrigger((n) => n + 1);
          }}
        />
        <PreJoinLobby
          name={name}
          onNameChange={setName}
          roomCode={roomCode}
          onRoomCodeChange={setRoomCode}
          roomPassword={roomPassword}
          onRoomPasswordChange={setRoomPassword}
          meetingTitle={meetingTitle}
          onMeetingTitleChange={setMeetingTitle}
          scheduledAt={scheduledAt}
          incomingInvite={incomingInvite}
          roomError={roomError}
          onClearRoomError={() => setRoomError(null)}
          onGenerateRoomCode={() => setRoomCode(generateRoomCode())}
          localStream={localStream}
          camOn={camOn}
          micOn={micOn}
          mediaLoading={mediaLoading}
          mediaError={mediaError}
          devices={devices}
          selectedCamId={selectedCamId}
          selectedMicId={selectedMicId}
          onSelectCam={handleSelectCam}
          onSelectMic={handleSelectMic}
          onToggleCam={handleToggleCam}
          onToggleMic={handleToggleMic}
          onEnsureMedia={ensureMedia}
          onStopMedia={stopAllMedia}
          onRetryMedia={() => initMedia(selectedCamId || undefined, selectedMicId || undefined)}
          onJoin={handleJoin}
          onNewMeeting={handleNewMeeting}
          onScheduleMeeting={handleScheduleMeeting}
          mediaRevision={mediaRevision}
          user={user}
          authReady={authReady}
          authBusy={authBusy}
          authError={authError}
          onSignIn={handleSignIn}
          onSignOut={handleSignOut}
          meetings={user ? savedMeetings : guestMeetings}
          meetingsLoading={user ? meetingsLoading : false}
          onJoinSavedMeeting={handleJoinSavedMeeting}
          onDeleteSavedMeeting={handleDeleteSavedMeeting}
          bgMode={bgMode}
          blurAmount={blurAmount}
          bgImageUrl={bgImageUrl}
          customBgImages={customBgImages}
          bgMirror={bgMirror}
          mirrorSelfView={mirrorSelfView}
          bgLoading={bgLoading}
          bgError={bgError}
          onSelectBgNone={handleSelectBgNone}
          onSelectBgBlur={handleSelectBgBlur}
          onBlurAmountChange={setBlurAmount}
          onSelectBgImage={handleSelectBgImage}
          onUploadBgFile={handleUploadBgFile}
          onToggleBgMirror={() => setBgMirror((v) => !v)}
          onToggleMirrorSelfView={() => setMirrorSelfView((v) => !v)}
          isPcDevice={isPcDevice}
          cameraAspect={cameraAspect}
          onChangeCameraAspect={handleChangeCameraAspect}
          onTransitionSaved={(cfg) => setDomainTransition(cfg)}
          onPreviewTransition={(mode, draft) => {
            setPreviewTransitionDraft(draft);
            setPreviewTransitionMode(mode);
          }}
          openAdminTrigger={openAdminTrigger}
          onSpectateRoom={(code, passcode) => {
            stopAllMedia();
            setCamOn(false);
            setMicOn(false);
            setIsSpectating(true);
            setName((prev) => (prev.includes('[Spectator]') ? prev : `[Spectator] ${prev}`));
            if (passcode) setRoomPassword(passcode);
            const cleanCode = sanitizeRoomCodeForDb(normalizeRoomInput(code) || code);
            setRoomError(null);
            setRoomCode(cleanCode);
            setJoined(true);
          }}
        />
      </>
    );
  }

  return (
    <>
      <DomainTransitionOverlay
        config={previewTransitionMode !== 'none' ? previewTransitionDraft : domainTransition}
        previewMode={previewTransitionMode}
        onClosePreview={() => setPreviewTransitionMode('none')}
        isAdminUser={user?.email === 'ahmadghazi413@gmail.com'}
      />
      <MeetingRoom
      roomCode={roomCode}
      meetingTitle={meetingTitle}
      scheduledAt={scheduledAt}
      roomPassword={roomPassword}
      roomHasPassword={room.roomHasPassword}
      localPeerId={peerId}
      localName={name.trim() || 'Peserta'}
      localStream={localStream}
      localScreenStream={localScreenStream}
      mediaRevision={mediaRevision}
      screenRevision={room.screenRevision}
      camOn={camOn}
      micOn={micOn}
      participants={room.participants}
      remoteStreams={room.remoteStreams}
      remoteScreenStreams={room.remoteScreenStreams}
      relayedScreen={room.relayedScreen}
      screenRelayActive={screenRelayMode && Boolean(localScreenStream)}
      screenAdaptiveFps={currentFps}
      handRaised={handRaised}
      onToggleHandRaised={() => setHandRaised((v) => !v)}
      onVisiblePeersChange={room.updateVisiblePeers}
      sharedSnapshot={room.sharedSnapshot}
      sharedDocument={room.sharedDocument}
      presentationLayout={room.presentationLayout}
      presentationViewport={room.presentationViewport}
      onChangePresentationLayout={room.setPresentationLayout}
      onChangePresentationViewport={room.setPresentationViewport}
      onRoomViewStateChange={setRoomViewState}
      annotations={room.annotations}
      messages={room.messages}
      connectionState={room.connectionState}
      signalUnstable={room.signalUnstable}
      localNetworkQuality={room.localNetworkQuality}
      worstRoomQuality={room.worstRoomQuality}
      screenQualityTier={room.screenQualityTier}
      isRecording={recorder.isRecording}
      recordingElapsedSec={recorder.elapsedSec}
      recorderError={recorder.recorderError}
      recordings={recorder.recordings}
      onToggleCam={handleToggleCam}
      onToggleMic={handleToggleMic}
      onStartFullScreenShare={handleStartFullScreenShare}
      onStopFullScreenShare={handleStopFullScreenShare}
      onCaptureScreenSnapshot={handleCaptureScreenSnapshot}
      onUploadSnapshotFile={handleUploadSnapshotFile}
      onUploadDocumentFile={handleUploadDocumentFile}
      onClearSnapshot={room.clearSnapshot}
      onChangeDocumentPage={room.setDocumentPage}
      onClearDocument={room.clearDocument}
      onAddAnnotationStroke={room.addAnnotationStroke}
      onRemoveAnnotationStroke={room.removeAnnotationStroke}
      onClearAnnotations={room.clearAnnotations}
      onStartRecording={recorder.startRecording}
      onStopRecording={recorder.stopRecording}
      onDeleteRecording={recorder.deleteRecording}
      onSendMessage={(text) => room.sendChatMessage(text, false)}
      onSpeakTts={handleSpeakTts}
      ttsLoading={ttsLoading}
      ttsError={ttsError}
      activeTtsNotice={activeTtsNotice}
      isSignedIn={Boolean(user)}
      hasActiveMeetingDoc={Boolean(activeMeetingId)}
      notes={notes}
      notesLoading={notesLoading}
      onAddNote={handleAddNote}
      onDeleteNote={handleDeleteNote}
      onSignIn={handleSignIn}
      onLeaveRoom={handleLeaveRoom}
      bgMode={bgMode}
      blurAmount={blurAmount}
      bgImageUrl={bgImageUrl}
      customBgImages={customBgImages}
      bgMirror={bgMirror}
      mirrorSelfView={mirrorSelfView}
      bgLoading={bgLoading}
      bgError={bgError}
      onSelectBgNone={handleSelectBgNone}
      onSelectBgBlur={handleSelectBgBlur}
      onBlurAmountChange={setBlurAmount}
      onSelectBgImage={handleSelectBgImage}
      onUploadBgFile={handleUploadBgFile}
      onToggleBgMirror={() => setBgMirror((v) => !v)}
      onToggleMirrorSelfView={() => setMirrorSelfView((v) => !v)}
      isPcDevice={isPcDevice}
      cameraAspect={cameraAspect}
      onChangeCameraAspect={handleChangeCameraAspect}
      devices={devices}
      selectedMicId={selectedMicId}
      selectedSpeakerId={selectedSpeakerId}
      onSelectMic={handleSelectMic}
      onSelectSpeaker={setSelectedSpeakerId}
      onRefreshDevices={refreshDevices}
    />
    </>
  );
}
