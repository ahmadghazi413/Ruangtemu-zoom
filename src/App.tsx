import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import { PreJoinLobby } from './components/PreJoinLobby';
import { MeetingRoom } from './components/MeetingRoom';
import { DomainTransitionOverlay, type DomainTransitionPreviewMode } from './components/DomainTransitionOverlay';
import { SiteAnnouncementOverlay } from './components/SiteAnnouncementOverlay';
import { AppDownloadModal } from './components/AppDownloadModal';
import { useMeetingRoom } from './hooks/useMeetingRoom';
import { useMeetingRecorder } from './hooks/useMeetingRecorder';
import { useVirtualBackground } from './hooks/useVirtualBackground';
import { useAdaptiveScreenShare, type AdaptiveRelayFramePayload } from './hooks/useAdaptiveScreenShare';
import {
  activateScheduledMeeting,
  addMeetingNote,
  auth,
  completeGoogleRedirectSignIn,
  createMeetingRecord,
  deleteMeetingNote,
  deleteMeetingRecord,
  endMeetingRecord,
  fetchAppDownloadsConfig,
  fetchDomainTransitionConfig,
  fetchMeetingNotes,
  fetchSfuServerConfig,
  fetchSiteAnnouncementConfig,
  fetchTurnServerConfig,
  fetchUserMeetings,
  formatGoogleAuthError,
  isGoogleRedirectPending,
  recordWebVisitInFirestore,
  sanitizeRoomCodeForDb,
  signInWithGoogle,
  signOutGoogle,
  syncUserProfile,
  updateMeetingParticipantCount,
} from './firebase';
import type {
  AppDownloadsConfig,
  CameraAspectRatio,
  DomainTransitionConfig,
  EffectivePresentationLayout,
  MeetingNote,
  MeetingRecord,
  ScreenQualityTier,
  SharedDocumentMeta,
  SiteAnnouncementConfig,
  VirtualBgMode,
} from './types';
import {
  RECORDING_START_SOUND_URL,
  RECORDING_STOP_SOUND_URL,
  generateRoomCode,
  playPublicAudioCue,
} from './utils/audio';
import {
  buildInviteUrl,
  deleteGuestMeeting,
  loadGuestMeetings,
  normalizeRoomInput,
  parseInviteFromUrl,
  saveGuestMeeting,
} from './utils/invite';
import { isUltraLowRamDevice } from './utils/deviceTier';
import { LANG_STORAGE_KEY, tr, type AppLang } from './utils/i18n';

const CAMERA_ASPECT_STORAGE_KEY = 'ziiyou_camera_aspect';
const THEME_STORAGE_KEY = 'ziiyou_theme';
const SCHEDULED_MAX_OVERTIME_MS = 60 * 60 * 1000; // 60 minutes past scheduled end time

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

function buildAudioConstraints(deviceId?: string): MediaTrackConstraints {
  return {
    ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl: true,
    channelCount: { ideal: 1 },
  };
}

async function acquireMicStream(deviceId?: string): Promise<MediaStream> {
  try {
    return await navigator.mediaDevices.getUserMedia({
      audio: buildAudioConstraints(deviceId),
    });
  } catch (err) {
    const errName = err instanceof Error ? err.name : '';
    if (
      errName === 'OverconstrainedError' ||
      errName === 'NotFoundError' ||
      errName === 'ConstraintNotSatisfiedError'
    ) {
      try {
        return await navigator.mediaDevices.getUserMedia({
          audio: buildAudioConstraints(undefined),
        });
      } catch {
        return navigator.mediaDevices.getUserMedia({ audio: true });
      }
    }
    throw err;
  }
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

  const [lang, setLang] = useState<AppLang>(() => {
    try {
      return window.localStorage.getItem(LANG_STORAGE_KEY) === 'en' ? 'en' : 'id';
    } catch {
      return 'id';
    }
  });
  const langRef = useRef<AppLang>(lang);
  langRef.current = lang;
  const [name, setName] = useState('');
  const [roomCode, setRoomCode] = useState(() => incomingInvite?.roomCode || generateRoomCode());
  const [roomPassword, setRoomPassword] = useState('');
  const [meetingTitle, setMeetingTitle] = useState(() => incomingInvite?.title || '');
  const [scheduledAt, setScheduledAt] = useState<number | undefined>(() => incomingInvite?.scheduledAt);
  const [scheduledEndAt, setScheduledEndAt] = useState<number | undefined>(() => incomingInvite?.scheduledEndAt);
  const [roomError, setRoomError] = useState<string | null>(null);
  const [scheduleAutoEndNotice, setScheduleAutoEndNotice] = useState<string | null>(null);
  const [hostModerationNotice, setHostModerationNotice] = useState<string | null>(null);
  const hostModerationTimerRef = useRef<number | null>(null);
  const [joined, setJoined] = useState(false);
  const joinedAtRef = useRef<number>(0);
  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    try {
      return window.localStorage.getItem(THEME_STORAGE_KEY) === 'dark' ? 'dark' : 'light';
    } catch {
      return 'light';
    }
  });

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
  const activeGuestMeetingIdRef = useRef<string | null>(null);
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
  const camOnRef = useRef(false);
  camOnRef.current = camOn;
  const camToggleVersionRef = useRef(0);
  const mediaInitVersionRef = useRef(0);
  const [micOn, setMicOn] = useState(false);
  const micOnRef = useRef(false);
  micOnRef.current = micOn;
  const micToggleVersionRef = useRef(0);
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

  const [domainTransition, setDomainTransition] = useState<DomainTransitionConfig | null>(null);
  const [previewTransitionMode, setPreviewTransitionMode] = useState<DomainTransitionPreviewMode>('none');
  const [previewTransitionDraft, setPreviewTransitionDraft] = useState<DomainTransitionConfig | null>(null);
  const [siteAnnouncement, setSiteAnnouncement] = useState<SiteAnnouncementConfig | null>(null);
  const [previewAnnouncementDraft, setPreviewAnnouncementDraft] = useState<SiteAnnouncementConfig | null>(null);
  const [appDownloads, setAppDownloads] = useState<AppDownloadsConfig | null>(null);
  const [appDownloadModalOpen, setAppDownloadModalOpen] = useState(false);
  const [isRoomCreator, setIsRoomCreator] = useState(false);
  const [openAdminTrigger, setOpenAdminTrigger] = useState(0);
  const lastAuthDisplayNameRef = useRef<string | null>(null);
  const onRoomEndedRef = useRef<(byName?: string) => void>(() => undefined);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // ignore storage errors
    }
  }, [theme]);

  useEffect(() => {
    document.documentElement.lang = lang;
    try {
      window.localStorage.setItem(LANG_STORAGE_KEY, lang);
    } catch {
      // ignore storage errors
    }
  }, [lang]);

  useEffect(() => {
    try {
      const key = 'ziiyou_visit_recorded_v1';
      if (window.sessionStorage.getItem(key)) return;
      window.sessionStorage.setItem(key, '1');
      void recordWebVisitInFirestore()
        .then((savedToFirestore) => {
          if (!savedToFirestore) {
            void fetch('/api/analytics/visit', { method: 'POST' }).catch(() => undefined);
          }
        })
        .catch(() => {
          void fetch('/api/analytics/visit', { method: 'POST' }).catch(() => undefined);
        });
    } catch {
      // ignore storage errors
    }
  }, []);

  const handleToggleTheme = useCallback(() => {
    setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'));
  }, []);

  const handleToggleLang = useCallback(() => {
    setLang((prev) => (prev === 'id' ? 'en' : 'id'));
  }, []);

  useEffect(() => {
    let active = true;
    const loadPublicConfigs = () => {
      void fetchDomainTransitionConfig()
        .then((cfg) => {
          if (active && cfg) setDomainTransition(cfg);
        })
        .catch(() => undefined);
      void fetchSiteAnnouncementConfig()
        .then((cfg) => {
          if (active && cfg) setSiteAnnouncement(cfg);
        })
        .catch(() => undefined);
      void fetchAppDownloadsConfig()
        .then((cfg) => {
          if (active && cfg) setAppDownloads(cfg);
        })
        .catch(() => undefined);
    };
    loadPublicConfigs();
    const retryTimer = window.setTimeout(loadPublicConfigs, 3000);
    const onOnline = () => loadPublicConfigs();
    window.addEventListener('online', onOnline);
    return () => {
      active = false;
      window.clearTimeout(retryTimer);
      window.removeEventListener('online', onOnline);
    };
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

  // Auth readiness gate + handle redirect sign-in result
  useEffect(() => {
    let active = true;
    let redirectCheckSettled = false;
    let latestAuthUser: User | null | undefined = undefined;
    const pendingRedirect = isGoogleRedirectPending();
    if (pendingRedirect) {
      setAuthBusy(true);
    }

    const applyAuthUser = (nextUser: User | null) => {
      if (!active) return;
      setUser(nextUser);
      setAuthReady(true);
      if (nextUser) {
        setAuthError(null);
        setAuthBusy(false);
        const nextAuthName = nextUser.displayName?.trim() || null;
        if (nextAuthName) {
          setName((prev) => (!prev.trim() || prev === lastAuthDisplayNameRef.current ? nextAuthName : prev));
        }
        lastAuthDisplayNameRef.current = nextAuthName;
        void syncUserProfile(nextUser).catch(() => undefined);
      } else {
        const prevAuthName = lastAuthDisplayNameRef.current;
        lastAuthDisplayNameRef.current = null;
        if (prevAuthName) {
          setName((prev) => (prev === prevAuthName ? '' : prev));
        }
        setSavedMeetings([]);
        setActiveMeetingId(null);
        setNotes([]);
      }
    };

    void completeGoogleRedirectSignIn()
      .then((redirectUser) => {
        if (!active) return;
        redirectCheckSettled = true;
        if (redirectUser) {
          applyAuthUser(redirectUser);
        } else {
          if (latestAuthUser === null) {
            applyAuthUser(null);
          } else if (latestAuthUser === undefined) {
            applyAuthUser(auth.currentUser);
          }
          setAuthBusy(false);
        }
      })
      .catch((err) => {
        if (!active) return;
        redirectCheckSettled = true;
        setAuthError(formatGoogleAuthError(err, langRef.current));
        setAuthReady(true);
        setAuthBusy(false);
      });

    const unsub = onAuthStateChanged(
      auth,
      (nextUser) => {
        latestAuthUser = nextUser;
        if (nextUser || redirectCheckSettled) {
          applyAuthUser(nextUser);
          if (redirectCheckSettled) {
            setAuthBusy(false);
          }
        }
      },
      (err) => {
        if (!active) return;
        setAuthError(formatGoogleAuthError(err, langRef.current));
        setAuthReady(true);
        setAuthBusy(false);
      },
    );
    return () => {
      active = false;
      unsub();
    };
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

  useEffect(() => {
    if (!authReady || !user || user.email !== 'ahmadghazi413@gmail.com') return;
    let active = true;
    void (async () => {
      try {
        const [statusRes, turnRes] = await Promise.all([
          fetch('/api/livekit/status').catch(() => null),
          fetch('/api/turn-config').catch(() => null),
        ]);
        if (!active) return;

        if (turnRes && turnRes.ok) {
          const turnData = (await turnRes.json().catch(() => null)) as {
            turnConfig?: { url?: string } | null;
          } | null;
          if (!turnData?.turnConfig?.url) {
            const storedTurn = await fetchTurnServerConfig().catch(() => null);
            if (active && storedTurn && storedTurn.url) {
              const turnToken = await user.getIdToken().catch(() => '');
              if (turnToken) {
                await fetch('/api/admin/turn-config', {
                  method: 'POST',
                  headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${turnToken}`,
                  },
                  body: JSON.stringify(storedTurn),
                }).catch(() => undefined);
              }
            }
          }
        }

        if (!statusRes || !statusRes.ok) return;
        const statusData = (await statusRes.json()) as {
          enabled?: boolean;
          url?: string;
          source?: 'env' | 'admin' | 'none';
          authValid?: boolean;
        };
        const stored = await fetchSfuServerConfig();
        if (!active || !stored || !stored.url || !stored.apiKey || !stored.apiSecret) return;

        const envBlockedButValid =
          statusData.source === 'env' &&
          statusData.authValid !== false &&
          Boolean(stored.enabled) &&
          statusData.url === stored.url;
        if (envBlockedButValid) return;

        if (
          statusData.source === 'admin' &&
          Boolean(statusData.enabled) === Boolean(stored.enabled) &&
          statusData.url === (stored.enabled ? stored.url : '') &&
          statusData.authValid !== false
        ) {
          return;
        }
        const token = await user.getIdToken();
        if (!active || !token) return;
        await fetch('/api/admin/livekit-config', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            enabled: stored.enabled,
            url: stored.url,
            apiKey: stored.apiKey,
            apiSecret: stored.apiSecret,
          }),
        });
      } catch {
        // ignore silent background SFU sync error
      }
    })();
    return () => {
      active = false;
    };
  }, [authReady, user]);

  const handleSignIn = useCallback(async () => {
    setAuthBusy(true);
    setAuthError(null);
    let navigatingAway = false;
    try {
      const mode = await signInWithGoogle();
      if (mode === 'redirect') {
        navigatingAway = true;
        window.setTimeout(() => {
          setAuthBusy(false);
        }, 10000);
      }
    } catch (err) {
      const code = (err as { code?: string } | null)?.code || '';
      if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
        return;
      }
      setAuthError(formatGoogleAuthError(err, langRef.current));
    } finally {
      if (!navigatingAway) {
        setAuthBusy(false);
      }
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

  // Detect hardware unplug / OS permission revocation so UI never falsely shows mic or camera ON
  useEffect(() => {
    const stream = stableLocalStreamRef.current;
    if (!stream) return;

    const onAudioEnded = () => {
      if (stream.getAudioTracks().some((t) => t.readyState === 'live')) return;
      micToggleVersionRef.current += 1;
      micOnRef.current = false;
      setMicOn(false);
      setMediaError(
        tr(
          langRef.current,
          'Mikrofon terputus atau izin dicabut. Sambungkan kembali lalu klik Unmute.',
          'Microphone disconnected or permission revoked. Reconnect it and click Unmute.',
        ),
      );
      setMediaRevision((r) => r + 1);
    };

    const onVideoEnded = () => {
      if (rawVideoTrackRef.current && rawVideoTrackRef.current.readyState === 'live') return;
      camToggleVersionRef.current += 1;
      rawVideoTrackRef.current = null;
      setRawVideoTrack(null);
      camOnRef.current = false;
      setCamOn(false);
      setMediaError(
        tr(
          langRef.current,
          'Kamera terputus atau izin dicabut. Sambungkan kembali lalu klik Start Video.',
          'Camera disconnected or permission revoked. Reconnect it and click Start Video.',
        ),
      );
      setMediaRevision((r) => r + 1);
    };

    const audioTracks = stream.getAudioTracks();
    audioTracks.forEach((t) => t.addEventListener('ended', onAudioEnded));
    if (rawVideoTrack) {
      rawVideoTrack.addEventListener('ended', onVideoEnded);
    }
    return () => {
      audioTracks.forEach((t) => t.removeEventListener('ended', onAudioEnded));
      if (rawVideoTrack) {
        rawVideoTrack.removeEventListener('ended', onVideoEnded);
      }
    };
  }, [rawVideoTrack, mediaRevision]);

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
    mediaInitVersionRef.current += 1;
    camToggleVersionRef.current += 1;
    micToggleVersionRef.current += 1;
    rawVideoTrackRef.current?.stop();
    setRawVideoTrack(null);
    const stream = stableLocalStreamRef.current;
    if (stream) {
      for (const t of stream.getTracks()) {
        stream.removeTrack(t);
        t.stop();
      }
    }
    camOnRef.current = false;
    setCamOn(false);
    micOnRef.current = false;
    setMicOn(false);
    setMediaError(null);
    setMediaRevision((r) => r + 1);
  }, []);

  const initMedia = useCallback(
    async (camId?: string, micId?: string, preserveMute = false) => {
      if (!navigator.mediaDevices?.getUserMedia) {
        setMediaError(
          tr(
            langRef.current,
            'Browser tidak mendukung akses kamera dan mikrofon.',
            'Browser does not support camera and microphone access.',
          ),
        );
        return;
      }
      mediaInitVersionRef.current += 1;
      const initVersion = mediaInitVersionRef.current;
      setMediaLoading(true);
      setMediaError(null);
      const shouldKeepMuted = preserveMute && !micOnRef.current;

      replaceStreamTracks([]);

      const tryGetCamAndMic = async (cId?: string, mId?: string) => {
        try {
          return await navigator.mediaDevices.getUserMedia({
            video: buildCameraConstraints(cId, lowBandwidthRef.current, cameraAspectRef.current),
            audio: buildAudioConstraints(mId),
          });
        } catch (err) {
          const name = err instanceof Error ? err.name : '';
          if (name === 'OverconstrainedError' || name === 'NotFoundError' || name === 'ConstraintNotSatisfiedError') {
            try {
              return await navigator.mediaDevices.getUserMedia({
                video: buildCameraConstraints(undefined, lowBandwidthRef.current, cameraAspectRef.current),
                audio: buildAudioConstraints(undefined),
              });
            } catch {
              return navigator.mediaDevices.getUserMedia({
                video: buildCameraConstraints(undefined, lowBandwidthRef.current, cameraAspectRef.current),
                audio: true,
              });
            }
          }
          throw err;
        }
      };

      try {
        const captured = await tryGetCamAndMic(camId, micId);
        if (mediaInitVersionRef.current !== initVersion) {
          captured.getTracks().forEach((t) => t.stop());
          return;
        }
        const audioTracks = captured.getAudioTracks();
        const nextMicOn = audioTracks.length > 0 && !shouldKeepMuted;
        audioTracks.forEach((t) => {
          t.enabled = nextMicOn;
        });
        const nextCamOn = captured.getVideoTracks().length > 0;
        replaceStreamTracks(captured.getTracks());
        camOnRef.current = nextCamOn;
        setCamOn(nextCamOn);
        micOnRef.current = nextMicOn;
        setMicOn(nextMicOn);
        await refreshDevices();
      } catch {
        if (mediaInitVersionRef.current !== initVersion) return;
        try {
          const audioOnly = await acquireMicStream(micId);
          if (mediaInitVersionRef.current !== initVersion) {
            audioOnly.getTracks().forEach((t) => t.stop());
            return;
          }
          const audioTracks = audioOnly.getAudioTracks();
          const nextMicOn = audioTracks.length > 0 && !shouldKeepMuted;
          audioTracks.forEach((t) => {
            t.enabled = nextMicOn;
          });
          replaceStreamTracks(audioOnly.getTracks());
          camOnRef.current = false;
          setCamOn(false);
          micOnRef.current = nextMicOn;
          setMicOn(nextMicOn);
          setMediaError(
            tr(
              langRef.current,
              'Kamera tidak tersedia atau izin ditolak. Mikrofon tetap aktif.',
              'Camera is unavailable or permission was denied. Microphone stays active.',
            ),
          );
          await refreshDevices();
        } catch {
          if (mediaInitVersionRef.current !== initVersion) return;
          replaceStreamTracks([]);
          camOnRef.current = false;
          setCamOn(false);
          micOnRef.current = false;
          setMicOn(false);
          setMediaError(
            tr(
              langRef.current,
              'Izin kamera dan mikrofon belum diberikan. Anda tetap dapat masuk ke ruang dan mengaktifkannya nanti.',
              'Camera and microphone permission was not granted. You can still join the room and turn them on later.',
            ),
          );
        }
      } finally {
        if (mediaInitVersionRef.current === initVersion) {
          setMediaLoading(false);
        }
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

    micToggleVersionRef.current += 1;
    const toggleVersion = micToggleVersionRef.current;

    const allAudioTracks = stream.getAudioTracks();
    const liveAudioTracks = allAudioTracks.filter((t) => t.readyState === 'live');
    if (liveAudioTracks.length > 0) {
      const next = !micOnRef.current;
      allAudioTracks.forEach((t) => {
        t.enabled = next;
      });
      micOnRef.current = next;
      setMicOn(next);
      setMediaRevision((r) => r + 1);
      return;
    }

    try {
      const audioStream = await acquireMicStream(selectedMicId || undefined);
      const newTrack = audioStream.getAudioTracks()[0];
      if (!newTrack) {
        micOnRef.current = false;
        setMicOn(false);
        return;
      }
      if (micToggleVersionRef.current !== toggleVersion) {
        audioStream.getTracks().forEach((t) => t.stop());
        return;
      }
      for (const oldAudio of stream.getAudioTracks()) {
        stream.removeTrack(oldAudio);
        oldAudio.stop();
      }
      newTrack.enabled = true;
      stream.addTrack(newTrack);
      micOnRef.current = true;
      setMicOn(true);
      setMediaError(null);
      setMediaRevision((r) => r + 1);
      await refreshDevices();
    } catch {
      micOnRef.current = false;
      setMicOn(false);
      setMediaError(tr(langRef.current, 'Tidak dapat mengakses mikrofon.', 'Unable to access microphone.'));
    }
  }, [selectedMicId, refreshDevices]);

  const handleToggleCam = useCallback(async () => {
    const stream = stableLocalStreamRef.current;
    if (!stream) return;

    camToggleVersionRef.current += 1;
    const toggleVersion = camToggleVersionRef.current;

    if (camOnRef.current) {
      rawVideoTrackRef.current?.stop();
      rawVideoTrackRef.current = null;
      setRawVideoTrack(null);
      for (const t of stream.getVideoTracks()) {
        stream.removeTrack(t);
        t.stop();
      }
      camOnRef.current = false;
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
      if (camToggleVersionRef.current !== toggleVersion) {
        camStream.getTracks().forEach((t) => t.stop());
        return;
      }
      const newVideoTrack = camStream.getVideoTracks()[0];
      if (!newVideoTrack) {
        camStream.getTracks().forEach((t) => t.stop());
        return;
      }
      if (rawVideoTrackRef.current && rawVideoTrackRef.current !== newVideoTrack) {
        rawVideoTrackRef.current.stop();
      }
      for (const oldVideo of stream.getVideoTracks()) {
        stream.removeTrack(oldVideo);
        oldVideo.stop();
      }
      rawVideoTrackRef.current = newVideoTrack;
      setRawVideoTrack(newVideoTrack);
      stream.addTrack(newVideoTrack);
      camOnRef.current = true;
      setCamOn(true);
      setMediaError(null);
      setMediaRevision((r) => r + 1);
      await refreshDevices();
    } catch {
      if (camToggleVersionRef.current !== toggleVersion) return;
      camOnRef.current = false;
      setCamOn(false);
      setMediaError(tr(langRef.current, 'Tidak dapat mengakses kamera.', 'Unable to access camera.'));
    }
  }, [selectedCamId, refreshDevices]);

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
        img.onerror = () =>
          reject(
            new Error(
              tr(langRef.current, 'Format gambar tidak dapat dibaca.', 'Image format cannot be read.'),
            ),
          );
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
      if (!ctx) {
        throw new Error(
          tr(langRef.current, 'Gagal memproses gambar latar.', 'Failed to process background image.'),
        );
      }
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
      const stream = stableLocalStreamRef.current;
      const hasLiveAudio = Boolean(stream?.getAudioTracks().some((t) => t.readyState === 'live'));
      if (!stream || !hasLiveAudio) {
        await initMedia(deviceId, selectedMicId || undefined, true);
        return;
      }

      camToggleVersionRef.current += 1;
      const toggleVersion = camToggleVersionRef.current;
      try {
        let camStream: MediaStream;
        try {
          camStream = await navigator.mediaDevices.getUserMedia({
            video: buildCameraConstraints(deviceId || undefined, lowBandwidthRef.current, cameraAspectRef.current),
          });
        } catch (err) {
          const errName = err instanceof Error ? err.name : '';
          if (deviceId && (errName === 'OverconstrainedError' || errName === 'NotFoundError' || errName === 'ConstraintNotSatisfiedError')) {
            camStream = await navigator.mediaDevices.getUserMedia({
              video: buildCameraConstraints(undefined, lowBandwidthRef.current, cameraAspectRef.current),
            });
          } else {
            throw err;
          }
        }
        if (camToggleVersionRef.current !== toggleVersion) {
          camStream.getTracks().forEach((t) => t.stop());
          return;
        }
        const newVideoTrack = camStream.getVideoTracks()[0];
        if (!newVideoTrack) {
          camStream.getTracks().forEach((t) => t.stop());
          return;
        }
        if (rawVideoTrackRef.current && rawVideoTrackRef.current !== newVideoTrack) {
          rawVideoTrackRef.current.stop();
        }
        for (const oldVideo of stream.getVideoTracks()) {
          stream.removeTrack(oldVideo);
          oldVideo.stop();
        }
        rawVideoTrackRef.current = newVideoTrack;
        setRawVideoTrack(newVideoTrack);
        stream.addTrack(newVideoTrack);
        camOnRef.current = true;
        setCamOn(true);
        setMediaError(null);
        setMediaRevision((r) => r + 1);
        await refreshDevices();
      } catch {
        if (camToggleVersionRef.current !== toggleVersion) return;
        setMediaError(
          tr(
            langRef.current,
            'Tidak dapat mengganti perangkat kamera yang dipilih.',
            'Unable to switch to the selected camera device.',
          ),
        );
      }
    },
    [initMedia, refreshDevices, selectedMicId],
  );

  const handleSelectMic = useCallback(
    async (deviceId: string) => {
      setSelectedMicId(deviceId);
      const stream = stableLocalStreamRef.current;
      if (!stream || (!joined && stream.getTracks().length === 0)) {
        await initMedia(selectedCamId || undefined, deviceId, true);
        return;
      }

      micToggleVersionRef.current += 1;
      const toggleVersion = micToggleVersionRef.current;
      try {
        const audioStream = await acquireMicStream(deviceId || undefined);
        if (micToggleVersionRef.current !== toggleVersion) {
          audioStream.getTracks().forEach((t) => t.stop());
          return;
        }
        const newAudioTrack = audioStream.getAudioTracks()[0];
        if (!newAudioTrack) {
          audioStream.getTracks().forEach((t) => t.stop());
          return;
        }

        for (const oldAudio of stream.getAudioTracks()) {
          stream.removeTrack(oldAudio);
          oldAudio.stop();
        }
        newAudioTrack.enabled = micOnRef.current;
        stream.addTrack(newAudioTrack);
        setMediaError(null);
        setMediaRevision((r) => r + 1);
        await refreshDevices();
      } catch {
        if (micToggleVersionRef.current !== toggleVersion) return;
        setMediaError(
          tr(
            langRef.current,
            'Tidak dapat mengganti perangkat mikrofon yang dipilih.',
            'Unable to switch to the selected microphone device.',
          ),
        );
      }
    },
    [initMedia, joined, refreshDevices, selectedCamId],
  );

  const handleStopFullScreenShare = useCallback(() => {
    setLocalScreenStream((prev) => {
      prev?.getTracks().forEach((t) => t.stop());
      return null;
    });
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

  const handleForceMuteMic = useCallback(() => {
    const stream = stableLocalStreamRef.current;
    micToggleVersionRef.current += 1;
    if (stream) {
      stream.getAudioTracks().forEach((t) => {
        t.enabled = false;
      });
    }
    micOnRef.current = false;
    setMicOn(false);
    setMediaRevision((r) => r + 1);
  }, []);

  const handleForceDisableCam = useCallback(() => {
    const stream = stableLocalStreamRef.current;
    camToggleVersionRef.current += 1;
    rawVideoTrackRef.current?.stop();
    rawVideoTrackRef.current = null;
    setRawVideoTrack(null);
    if (stream) {
      for (const t of stream.getVideoTracks()) {
        stream.removeTrack(t);
        t.stop();
      }
    }
    camOnRef.current = false;
    setCamOn(false);
    setMediaRevision((r) => r + 1);
  }, []);

  const handleHostMediaForced = useCallback(
    (action: 'mute-mic' | 'disable-cam', byName?: string) => {
      const actor = byName?.trim();
      if (action === 'mute-mic') {
        handleForceMuteMic();
        setHostModerationNotice(
          actor
            ? tr(
                langRef.current,
                `Mikrofon Anda dimatikan oleh ${actor}.`,
                `Your microphone was muted by ${actor}.`,
              )
            : tr(
                langRef.current,
                'Mikrofon Anda dimatikan oleh host.',
                'Your microphone was muted by the host.',
              ),
        );
      } else {
        handleForceDisableCam();
        setHostModerationNotice(
          actor
            ? tr(
                langRef.current,
                `Kamera Anda dimatikan oleh ${actor}.`,
                `Your camera was turned off by ${actor}.`,
              )
            : tr(
                langRef.current,
                'Kamera Anda dimatikan oleh host.',
                'Your camera was turned off by the host.',
              ),
        );
      }
      if (hostModerationTimerRef.current !== null) {
        window.clearTimeout(hostModerationTimerRef.current);
      }
      hostModerationTimerRef.current = window.setTimeout(() => {
        hostModerationTimerRef.current = null;
        setHostModerationNotice(null);
      }, 4500);
    },
    [handleForceMuteMic, handleForceDisableCam],
  );

  const handleRenameSelf = useCallback((nextName: string) => {
    const trimmed = nextName.trim().slice(0, 40);
    if (!trimmed) return;
    setName(trimmed);
  }, []);

  const room = useMeetingRoom({
    roomId: roomCode,
    roomPassword,
    peerId,
    name: name.trim(),
    lang,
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
    onRoomError: onRoomErrorBridge,
    isCreator: isRoomCreator || Boolean(user && activeMeetingId && savedMeetings.some((m) => m.id === activeMeetingId && m.ownerId === user.uid)),
    userUid: user?.uid || '',
    onRoomEnded: (byName) => onRoomEndedRef.current(byName),
    onHostMediaForced: handleHostMediaForced,
  });

  const sendRecordingNoticeRef = useRef<(event: 'start' | 'stop') => void>(() => undefined);
  const handleRecordingStateSound = useCallback((event: 'start' | 'stop') => {
    sendRecordingNoticeRef.current(event);
    const cueUrl = event === 'start' ? RECORDING_START_SOUND_URL : RECORDING_STOP_SOUND_URL;
    void playPublicAudioCue(
      cueUrl,
      ttsAudioBridgeRef.current.audioCtx,
      ttsAudioBridgeRef.current.mixerDest,
    ).catch(() => undefined);
  }, []);

  sendRelayBridgeRef.current = room.sendScreenRelayFrame;
  stopRelayBridgeRef.current = room.stopScreenRelay;
  sendRecordingNoticeRef.current = room.sendRecordingNotice;

  useEffect(() => {
    setScreenQualityTierState(room.screenQualityTier);
  }, [room.screenQualityTier]);

  useEffect(() => {
    setScreenRelayMode(room.mediaTransport !== 'livekit' && room.participants.length >= 50);
  }, [room.mediaTransport, room.participants.length]);

  useEffect(() => {
    (window as unknown as { __RAPAT_IN_ROOM__?: boolean }).__RAPAT_IN_ROOM__ = joined;
  }, [joined]);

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
    meetingTitle,
    localPeerId: peerId,
    localName: name,
    localCamOn: camOn,
    localMicOn: micOn,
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
    lang,
    onRecordingStateSound: handleRecordingStateSound,
  });

  useEffect(() => {
    ttsAudioBridgeRef.current.audioCtx = recorder.audioCtxRef.current;
    ttsAudioBridgeRef.current.mixerDest = recorder.mixerDestRef.current;
    roomErrorHandlerRef.current = (message: string) => {
      if (recorder.isRecording) {
        recorder.stopRecording('leave');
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

  // Warn before closing tab directly while recording so user knows to stop or leave via button first
  useEffect(() => {
    if (!recorder.isRecording) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [recorder.isRecording]);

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
    const errName = err instanceof Error ? err.name : '';
    const lower = raw.toLowerCase();
    const curLang = langRef.current;

    if (lower.includes('permissions policy') || lower.includes('disallowed')) {
      return tr(
        curLang,
        'Berbagi layar diblokir oleh kebijakan iframe preview. Buka halaman aplikasi ini di tab browser baru untuk memakai Share Layar, atau gunakan fitur Unggah Gambar.',
        'Screen sharing is blocked by iframe preview policy. Open this app in a new browser tab to use Screen Share, or use Upload Image.',
      );
    }
    if (errName === 'NotAllowedError' || lower.includes('permission denied')) {
      return tr(
        curLang,
        'Izin berbagi layar ditolak atau dibatalkan. Pastikan Anda memilih layar/jendela saat popup muncul dan izin Screen Recording browser/perangkat aktif.',
        'Screen sharing permission was denied or cancelled. Make sure you pick a screen/window and grant Screen Recording access.',
      );
    }
    if (errName === 'NotFoundError') {
      return tr(
        curLang,
        'Tidak ditemukan layar atau jendela yang dapat dibagikan.',
        'No shareable screen or window was found.',
      );
    }
    if (errName === 'NotSupportedError' || errName === 'TypeError') {
      return tr(
        curLang,
        'Browser atau perangkat ini tidak mendukung Share Layar langsung. Silakan gunakan opsi Unggah Gambar / Screenshot.',
        'This browser or device does not support live Screen Share. Please use Upload Image / Screenshot instead.',
      );
    }
    return raw || tr(curLang, 'Gagal memulai berbagi layar.', 'Failed to start screen sharing.');
  }, []);

  const handleStartFullScreenShare = useCallback(
    async (withAudio: boolean) => {
      if (!navigator.mediaDevices?.getDisplayMedia) {
        throw new Error(
          tr(
            langRef.current,
            'Browser atau perangkat ini (misalnya browser HP) tidak mendukung Share Layar langsung. Gunakan opsi Unggah Gambar untuk membagikan tangkapan layar.',
            'This browser or device (e.g. mobile browser) does not support live Screen Share. Use Upload Image to share a screenshot.',
          ),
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
      setScreenRelayMode(room.mediaTransport !== 'livekit' && room.participants.length >= 50);
      setLocalScreenStream((prev) => {
        prev?.getTracks().forEach((t) => t.stop());
        return stream;
      });
    },
    [room, formatDisplayMediaError],
  );


  const handleCaptureScreenSnapshot = useCallback(async () => {
    if (!navigator.mediaDevices?.getDisplayMedia) {
      throw new Error(
        tr(
          langRef.current,
          'Browser atau perangkat ini tidak mendukung pengambilan tangkapan layar otomatis. Gunakan opsi Unggah Gambar.',
          'This browser or device does not support automatic screen capture. Use Upload Image instead.',
        ),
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
      if (!ctx) {
        throw new Error(
          tr(
            langRef.current,
            'Gagal memproses gambar tangkapan layar.',
            'Failed to process screenshot image.',
          ),
        );
      }
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

      const dataUrl = canvas.toDataURL('image/jpeg', 0.88);
      handleStopFullScreenShare();
      room.shareSnapshot(dataUrl, tr(langRef.current, 'Tangkapan Layar', 'Screenshot'));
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
          img.onerror = () =>
            reject(
              new Error(
                tr(
                  langRef.current,
                  'Format gambar tidak dapat dibaca oleh browser.',
                  'Image format cannot be read by this browser.',
                ),
              ),
            );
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
                reject(
                  new Error(
                    tr(
                      langRef.current,
                      'File yang dipilih bukan gambar yang valid.',
                      'The selected file is not a valid image.',
                    ),
                  ),
                );
                return;
              }
              resolve(res);
            };
            reader.onerror = () =>
              reject(
                new Error(
                  tr(
                    langRef.current,
                    'Gagal membaca file gambar dari perangkat.',
                    'Failed to read image file from your device.',
                  ),
                ),
              );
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
          throw new Error(
            tr(
              langRef.current,
              'Gagal memproses gambar untuk ditampilkan.',
              'Failed to process image for display.',
            ),
          );
        }
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        handleStopFullScreenShare();
        room.shareSnapshot(
          canvas.toDataURL('image/jpeg', 0.88),
          file.name || tr(langRef.current, 'Tangkapan Layar', 'Screenshot'),
        );
      } finally {
        URL.revokeObjectURL(objectUrl);
      }
    },
    [room, handleStopFullScreenShare],
  );

  const handleUploadDocumentFile = useCallback(
    async (file: File, onProgress?: (status: string) => void): Promise<void> => {
      onProgress?.(tr(langRef.current, 'Menyiapkan pembaca dokumen...', 'Preparing document reader...'));
      let parseProjectDocumentFile: typeof import('./utils/documentParser').parseProjectDocumentFile;
      try {
        ({ parseProjectDocumentFile } = await import('./utils/documentParser'));
      } catch {
        await new Promise((r) => window.setTimeout(r, 350));
        try {
          ({ parseProjectDocumentFile } = await import('./utils/documentParser'));
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          if (/dynamically imported module|importing a module script|loading chunk|failed to fetch/i.test(msg)) {
            throw new Error(
              tr(
                langRef.current,
                'Halaman perlu dimuat ulang karena aplikasi baru saja diperbarui. Tekan "Muat Ulang Halaman" di bawah lalu bagikan file PDF/Word/Excel/PPT/HTML kembali.',
                'The page needs to be reloaded because the app was just updated. Press "Reload Page" below and share your PDF/Word/Excel/PPT/HTML file again.',
              ),
            );
          }
          throw err;
        }
      }
      const parsed = await parseProjectDocumentFile(file, onProgress);
      onProgress?.(tr(langRef.current, 'Mengunggah materi ke ruang rapat...', 'Uploading presentation to meeting room...'));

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
        onProgress?.(tr(langRef.current, 'Menyambung ulang & mengirim ulang materi...', 'Reconnecting & retrying upload...'));
        await new Promise((r) => window.setTimeout(r, 2500));
        res = await uploadOnce();
      }

      if (res.status === 403 || res.status === 404) {
        onProgress?.(tr(langRef.current, 'Menunggu koneksi ruang rapat pulih...', 'Waiting for room connection to recover...'));
        await new Promise((r) => window.setTimeout(r, 2500));
        res = await uploadOnce();
      }

      const rawBody = await res.text();
      let data: { document?: SharedDocumentMeta; documents?: SharedDocumentMeta[]; error?: string } = {};
      if (rawBody) {
        try {
          data = JSON.parse(rawBody) as {
            document?: SharedDocumentMeta;
            documents?: SharedDocumentMeta[];
            error?: string;
          };
        } catch {
          data = {};
        }
      }
      if (!res.ok || !data.document) {
        if (res.status === 413) {
          throw new Error(
            tr(
              langRef.current,
              'Ukuran materi terlalu besar untuk dikirim sekaligus. Kurangi jumlah halaman atau bagikan per bagian.',
              'Presentation file is too large to upload at once. Reduce the page count or split into smaller files.',
            ),
          );
        }
        throw new Error(
          data.error ||
            tr(
              langRef.current,
              'Gagal membagikan file materi ke ruang rapat.',
              'Failed to share document file to the meeting room.',
            ),
        );
      }
      handleStopFullScreenShare();
      room.setSharedDocument(data.document);
      if (Array.isArray(data.documents)) {
        room.setSharedDocuments(data.documents);
      }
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
      overrideScheduledEndAt?: number,
    ) => {
      if (!user || ensuringMeetingRef.current) return;
      ensuringMeetingRef.current = true;
      lastSavedCountRef.current = existingDoc?.participantCount ?? 1;
      const effectivePasscode = overridePasscode ?? roomPassword;
      const effectiveTitle =
        (overrideTitle ?? meetingTitle).trim() ||
        `${tr(langRef.current, 'Rapat', 'Meeting')} ${cleanCode}`;
      const effectiveSched = overrideScheduledAt ?? scheduledAt;
      const effectiveSchedEnd = overrideScheduledEndAt ?? scheduledEndAt;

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
          scheduledEndAt: effectiveSchedEnd,
          passcode: effectivePasscode,
        });
        setActiveMeetingId(created.id);
        setNotes([]);
        setSavedMeetings((prev) => [created, ...prev]);
      } finally {
        ensuringMeetingRef.current = false;
      }
    },
    [user, meetingTitle, roomPassword, scheduledAt, scheduledEndAt],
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
      overrideSched?: number | null,
      overrideSchedEnd?: number | null,
    ) => {
      const cleanName = name.trim();
      if (!cleanName) {
        setRoomError(
          tr(
            langRef.current,
            'Wajib isi nama Anda terlebih dahulu sebelum masuk rapat.',
            'Please enter your name before joining the meeting.',
          ),
        );
        return;
      }
      const cleanCode = sanitizeRoomCodeForDb(normalizeRoomInput(rawCode) || rawCode);
      const effectiveSched = overrideSched === null ? undefined : (overrideSched ?? scheduledAt);
      const effectiveSchedEnd = overrideSchedEnd === null ? undefined : (overrideSchedEnd ?? scheduledEndAt);
      setRoomError(null);
      setScheduleAutoEndNotice(null);
      setRoomCode(cleanCode);
      pendingDocRef.current = existingDoc ?? null;
      activeGuestMeetingIdRef.current =
        existingDoc && existingDoc.ownerId === 'guest' ? existingDoc.id : null;
      const nextUrl = buildInviteUrl({
        roomCode: cleanCode,
        title: overrideTitle ?? meetingTitle,
        scheduledAt: effectiveSched,
        scheduledEndAt: effectiveSchedEnd,
      });
      const parsedUrl = new URL(nextUrl);
      window.history.replaceState(null, '', `${parsedUrl.pathname}${parsedUrl.search}`);
      joinedAtRef.current = Date.now();
      setJoined(true);
      void ensureMedia();
    },
    [name, meetingTitle, scheduledAt, scheduledEndAt, ensureMedia],
  );

  const handleJoin = useCallback(
    (overrideRoomCode?: string) => {
      setIsRoomCreator(false);
      joinWithCode(overrideRoomCode || roomCode);
    },
    [joinWithCode, roomCode],
  );

  const handleNewMeeting = useCallback(
    (overrideRoomCode?: string) => {
      const freshCode = overrideRoomCode
        ? sanitizeRoomCodeForDb(normalizeRoomInput(overrideRoomCode) || overrideRoomCode)
        : generateRoomCode();
      setIsRoomCreator(true);
      setScheduledAt(undefined);
      setScheduledEndAt(undefined);
      joinWithCode(freshCode, undefined, meetingTitle, null, null);
    },
    [joinWithCode, meetingTitle],
  );

  const handleScheduleMeeting = useCallback(
    async (params: {
      title: string;
      roomCode: string;
      password: string;
      scheduledAt: number;
      scheduledEndAt?: number;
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
          scheduledEndAt: params.scheduledEndAt,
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
        title: params.title.trim() || `${tr(langRef.current, 'Rapat', 'Meeting')} ${cleanCode}`,
        status: 'scheduled',
        participantCount: 1,
        scheduledAt: params.scheduledAt,
        scheduledEndAt: params.scheduledEndAt,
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
      setScheduledEndAt(meeting.scheduledEndAt);
      setRoomPassword(nextPass);
      joinWithCode(meeting.roomCode, meeting, meeting.title, meeting.scheduledAt, meeting.scheduledEndAt);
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
          setAuthError(
            tr(
              langRef.current,
              'Gagal menghapus jadwal rapat. Coba muat ulang halaman lalu coba lagi.',
              'Failed to delete meeting schedule. Reload the page and try again.',
            ),
          );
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
        authorName: name.trim() || user.displayName || user.email || '-',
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

  const handleLeaveRoom = useCallback(
    (markMeetingEnded = false) => {
      if (recorder.isRecording) {
        recorder.stopRecording('leave');
      }
      handleStopFullScreenShare();
      stopAllMedia();
      const docIdToEnd = activeMeetingId;
      const guestDocIdToEnd = activeGuestMeetingIdRef.current;
      ensuringMeetingRef.current = false;
      pendingDocRef.current = null;
      activeGuestMeetingIdRef.current = null;
      setHandRaised(false);
      setScreenRelayMode(false);
      setIsRoomCreator(false);
      setRoomError(null);
      if (hostModerationTimerRef.current !== null) {
        window.clearTimeout(hostModerationTimerRef.current);
        hostModerationTimerRef.current = null;
      }
      setHostModerationNotice(null);
      setJoined(false);
      setActiveMeetingId(null);
      setNotes([]);
      const wasSpectating = isSpectating;
      setIsSpectating(false);
      setName((prev) => prev.replace(/^\[Spectator\]\s*/, ''));
      if (markMeetingEnded && user && docIdToEnd && !wasSpectating) {
        setSavedMeetings((prev) => prev.filter((m) => m.id !== docIdToEnd));
        void endMeetingRecord(docIdToEnd)
          .then(() => loadMeetings(user.uid))
          .catch(() => undefined);
      } else if (markMeetingEnded && !user && guestDocIdToEnd && !wasSpectating) {
        setGuestMeetings(deleteGuestMeeting(guestDocIdToEnd));
      }
    },
    [recorder, handleStopFullScreenShare, stopAllMedia, activeMeetingId, user, isSpectating, loadMeetings],
  );

  const handleEndMeetingAll = useCallback(() => {
    room.endMeetingForAll();
    handleLeaveRoom(true);
  }, [room, handleLeaveRoom]);

  onRoomEndedRef.current = (byName?: string) => {
    setScheduleAutoEndNotice(
      byName
        ? tr(langRef.current, `Rapat telah diakhiri untuk semua peserta oleh ${byName}.`, `Meeting was ended for everyone by ${byName}.`)
        : tr(langRef.current, 'Rapat telah diakhiri untuk semua peserta oleh host.', 'Meeting was ended for everyone by the host.'),
    );
    handleLeaveRoom(true);
  };

  const isHostOrCreator = room.hostPeerId ? room.hostPeerId === peerId : isRoomCreator;

  const scheduledAutoEndAt = useMemo(() => {
    if (!joined || !scheduledEndAt || scheduledEndAt <= 0) return undefined;
    const base = Math.max(scheduledEndAt, joinedAtRef.current || Date.now());
    return base + SCHEDULED_MAX_OVERTIME_MS;
  }, [joined, scheduledEndAt]);

  // Auto-end scheduled room only after max 60m overtime past estimated end time (if forgotten open)
  useEffect(() => {
    if (!joined || !scheduledAutoEndAt) return;
    const checkAutoEnd = () => {
      if (Date.now() >= scheduledAutoEndAt) {
        setScheduleAutoEndNotice(
          tr(
            langRef.current,
            'Rapat otomatis dimatikan setelah melewati batas maksimal (60 menit setelah jam selesai) karena ruangan masih terbuka.',
            'Meeting was automatically closed after passing the maximum grace period (60 minutes after scheduled end time).',
          ),
        );
        if (isHostOrCreator) {
          handleEndMeetingAll();
        } else {
          handleLeaveRoom(true);
        }
      }
    };
    const timer = window.setInterval(checkAutoEnd, 15_000);
    return () => window.clearInterval(timer);
  }, [joined, scheduledAutoEndAt, isHostOrCreator, handleEndMeetingAll, handleLeaveRoom]);

  if (!joined) {
    return (
      <div className="h-dvh w-full flex flex-col overflow-hidden">
        <SiteAnnouncementOverlay
          config={previewAnnouncementDraft ?? siteAnnouncement}
          isPreview={Boolean(previewAnnouncementDraft)}
          onClosePreview={() => {
            setPreviewAnnouncementDraft(null);
            setOpenAdminTrigger((n) => n + 1);
          }}
          isAdminUser={user?.email === 'ahmadghazi413@gmail.com'}
          lang={lang}
        />
        <DomainTransitionOverlay
          config={previewTransitionMode !== 'none' ? previewTransitionDraft : domainTransition}
          previewMode={previewTransitionMode}
          onClosePreview={() => setPreviewTransitionMode('none')}
          isAdminUser={user?.email === 'ahmadghazi413@gmail.com'}
          lang={lang}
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
          scheduledEndAt={scheduledEndAt}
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
          recordings={recorder.recordings}
          onDeleteRecording={recorder.deleteRecording}
          autoStoppedNotice={recorder.autoStoppedNotice || scheduleAutoEndNotice}
          onClearAutoStoppedNotice={() => {
            recorder.clearAutoStoppedNotice();
            setScheduleAutoEndNotice(null);
          }}
          theme={theme}
          onToggleTheme={handleToggleTheme}
          lang={lang}
          onToggleLang={handleToggleLang}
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
          onAnnouncementSaved={(cfg) => setSiteAnnouncement(cfg)}
          onPreviewAnnouncement={(draft) => setPreviewAnnouncementDraft(draft)}
          appDownloadsConfig={appDownloads}
          onOpenDownloadModal={() => setAppDownloadModalOpen(true)}
          onDownloadsSaved={(cfg) => setAppDownloads(cfg)}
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
        <AppDownloadModal
          open={appDownloadModalOpen}
          onClose={() => setAppDownloadModalOpen(false)}
          config={appDownloads}
          lang={lang}
        />
      </div>
    );
  }

  return (
    <div className="h-dvh w-full flex flex-col overflow-hidden">
      <SiteAnnouncementOverlay
        config={previewAnnouncementDraft ?? siteAnnouncement}
        isPreview={Boolean(previewAnnouncementDraft)}
        onClosePreview={() => setPreviewAnnouncementDraft(null)}
        isAdminUser={user?.email === 'ahmadghazi413@gmail.com'}
        lang={lang}
      />
      <DomainTransitionOverlay
        config={previewTransitionMode !== 'none' ? previewTransitionDraft : domainTransition}
        previewMode={previewTransitionMode}
        onClosePreview={() => setPreviewTransitionMode('none')}
        isAdminUser={user?.email === 'ahmadghazi413@gmail.com'}
        lang={lang}
      />
      <MeetingRoom
      roomCode={roomCode}
      meetingTitle={meetingTitle}
      scheduledAt={scheduledAt}
      scheduledEndAt={scheduledEndAt}
      scheduledAutoEndAt={scheduledAutoEndAt}
      roomPassword={roomPassword}
      roomHasPassword={room.roomHasPassword}
      localPeerId={peerId}
      localName={name.trim()}
      lang={lang}
      audioPlaybackBlocked={room.audioPlaybackBlocked}
      onUnlockAudio={room.unlockAudio}
      localStream={localStream}
      localScreenStream={localScreenStream}
      mediaRevision={mediaRevision}
      screenRevision={room.screenRevision}
      camOn={camOn}
      micOn={micOn}
      participants={room.participants}
      remoteStreams={room.remoteStreams}
      remoteScreenStreams={room.remoteScreenStreams}
      peerConnectionStates={room.peerConnectionStates}
      relayedScreen={room.relayedScreen}
      screenRelayActive={screenRelayMode && Boolean(localScreenStream)}
      screenAdaptiveFps={currentFps}
      handRaised={handRaised}
      onToggleHandRaised={() => setHandRaised((v) => !v)}
      onVisiblePeersChange={room.updateVisiblePeers}
      sharedSnapshot={room.sharedSnapshot}
      sharedDocument={room.sharedDocument}
      sharedDocuments={room.sharedDocuments}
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
      autoStoppedNotice={recorder.autoStoppedNotice}
      onClearAutoStoppedNotice={recorder.clearAutoStoppedNotice}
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
      onSwitchDocument={room.switchDocument}
      onClearDocument={room.clearDocument}
      onAddAnnotationStroke={room.addAnnotationStroke}
      onRemoveAnnotationStroke={room.removeAnnotationStroke}
      onClearAnnotations={room.clearAnnotations}
      onStartRecording={recorder.startRecording}
      onStopRecording={recorder.stopRecording}
      onDeleteRecording={recorder.deleteRecording}
      onSendMessage={(text) => room.sendChatMessage(text, false)}
      isSignedIn={Boolean(user)}
      hasActiveMeetingDoc={Boolean(activeMeetingId)}
      notes={notes}
      notesLoading={notesLoading}
      onAddNote={handleAddNote}
      onDeleteNote={handleDeleteNote}
      onSignIn={handleSignIn}
      onLeaveRoom={() => handleLeaveRoom(false)}
      isHostOrCreator={isHostOrCreator}
      onEndMeetingAll={handleEndMeetingAll}
      onRenameSelf={handleRenameSelf}
      onHostControlParticipant={room.controlParticipantMedia}
      hostModerationNotice={hostModerationNotice}
      onClearHostModerationNotice={() => {
        if (hostModerationTimerRef.current !== null) {
          window.clearTimeout(hostModerationTimerRef.current);
          hostModerationTimerRef.current = null;
        }
        setHostModerationNotice(null);
      }}
      appDownloadsConfig={appDownloads}
      onOpenDownloadModal={() => setAppDownloadModalOpen(true)}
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
    <AppDownloadModal
      open={appDownloadModalOpen}
      onClose={() => setAppDownloadModalOpen(false)}
      config={appDownloads}
      lang={lang}
    />
    </div>
  );
}
