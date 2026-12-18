import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ConnectionQuality,
  ConnectionState as LkConnectionState,
  Room,
  RoomEvent,
  Track,
} from 'livekit-client';
import type {
  AnnotationStroke,
  ChatMessage,
  NetworkQualityLevel,
  Participant,
  PresentationLayoutMode,
  PresentationViewport,
  RelayedScreenFrame,
  ScreenQualityTier,
  SfuPublicStatus,
  SharedDocumentMeta,
  SharedSnapshot,
  TurnConfig,
} from '../types';
import { playUnaryWavAudio } from '../utils/audio';
import { clampPresentationViewport, DEFAULT_PRESENTATION_VIEWPORT } from '../utils/presentation';
import { isUltraLowRamDevice } from '../utils/deviceTier';
import { getCustomTurnConfig } from '../components/AdminModal';
import { fetchTurnServerConfig } from '../firebase';

import type { AppLang } from '../utils/i18n';

interface TtsAudioBridge {
  audioCtx: AudioContext | null;
  mixerDest: MediaStreamAudioDestinationNode | null;
}

interface UseMeetingRoomOptions {
  roomId: string;
  roomPassword: string;
  peerId: string;
  name: string;
  lang?: AppLang;
  joined: boolean;
  camOn: boolean;
  micOn: boolean;
  screenSharing: boolean;
  handRaised?: boolean;
  screenMoving?: boolean;
  lowBandwidth?: boolean;
  localStream: MediaStream | null;
  localScreenStream: MediaStream | null;
  mediaRevision: number;
  ttsAudioBridgeRef: React.RefObject<TtsAudioBridge>;
  onIncomingTtsNotice?: (notice: { senderName: string; text: string }) => void;
  onRoomError?: (message: string) => void;
}

interface PeerStatsSnapshot {
  outboundSent: number;
  outboundRetransmitted: number;
  inboundReceived: number;
  inboundLost: number;
}

interface PeerState {
  pc: RTCPeerConnection;
  makingOffer: boolean;
  ignoreOffer: boolean;
  needsNegotiation: boolean;
  camVideoSender: RTCRtpSender | null;
  micAudioSender: RTCRtpSender | null;
  screenVideoSender: RTCRtpSender | null;
  camStreamId: string | null;
  screenStreamId: string | null;
  isWatchingMyCam: boolean;
  receivedStreams: Map<string, MediaStream>;
  pendingCandidates: RTCIceCandidateInit[];
  prevStats?: PeerStatsSnapshot;
  recoveryTimer: number | null;
  iceDisconnected: boolean;
}

export const RTC_CONFIG: RTCConfiguration = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    { urls: 'stun:stun2.l.google.com:19302' },
    { urls: 'stun:stun3.l.google.com:19302' },
    { urls: 'stun:stun4.l.google.com:19302' },
    { urls: 'stun:stun.cloudflare.com:3478' },
    { urls: 'stun:openrelay.metered.ca:80' },
    { urls: 'stun:stun.sipgate.net:3478' },
    { urls: 'stun:stun.stunprotocol.org:3478' },
    { urls: 'stun:stun.services.mozilla.com' },
  ],
  iceCandidatePoolSize: 10,
  iceTransportPolicy: 'all',
  bundlePolicy: 'max-bundle',
  rtcpMuxPolicy: 'require',
};

export function buildRtcConfig(custom: { url: string; username?: string; credential?: string } | null): RTCConfiguration {
  if (!custom || !custom.url || !custom.url.trim()) {
    return RTC_CONFIG;
  }
  const rawUrls = custom.url.includes(',')
    ? custom.url.split(',').map((u) => u.trim()).filter(Boolean)
    : [custom.url.trim()];

  const expandedUrls: string[] = [];
  for (const raw of rawUrls) {
    let clean = raw;
    if (!clean.startsWith('turn:') && !clean.startsWith('turns:') && !clean.startsWith('stun:')) {
      clean = `turn:${clean}`;
    }
    expandedUrls.push(clean);
    // If it's a standard turn url, also expand with transport=tcp and turns for strict firewalls/CGNAT
    if (clean.startsWith('turn:') && !clean.includes('transport=')) {
      if (clean.includes(':443')) {
        expandedUrls.push(`${clean}?transport=tcp`);
        expandedUrls.push(clean.replace('turn:', 'turns:') + '?transport=tcp');
      } else if (clean.includes(':80')) {
        expandedUrls.push(`${clean}?transport=tcp`);
      }
    }
  }

  return {
    ...RTC_CONFIG,
    iceServers: [
      {
        urls: expandedUrls,
        ...(custom.username ? { username: custom.username } : {}),
        ...(custom.credential ? { credential: custom.credential } : {}),
      },
      { urls: 'stun:stun.l.google.com:19302' },
      { urls: 'stun:stun1.l.google.com:19302' },
      { urls: 'stun:stun.cloudflare.com:3478' },
      { urls: 'stun:openrelay.metered.ca:80' },
    ],
  };
}

function qualityRank(level: NetworkQualityLevel): number {
  if (level === 'very-low') return 2;
  if (level === 'low') return 1;
  return 0;
}

function tierFromNetworkQuality(level: NetworkQualityLevel): ScreenQualityTier {
  if (level === 'very-low') return '360p';
  if (level === 'low') return '480p';
  return '720p';
}

function applyCameraSenderBitrate(
  sender: RTCRtpSender | null,
  quality: NetworkQualityLevel,
  lowBw: boolean,
): void {
  if (!sender || typeof sender.getParameters !== 'function' || typeof sender.setParameters !== 'function') {
    return;
  }
  const ultraLowRam = isUltraLowRamDevice();
  try {
    const params = sender.getParameters();
    if (!params.encodings || params.encodings.length === 0) {
      params.encodings = [{}];
    }
    if (quality === 'very-low') {
      params.encodings[0].maxBitrate = 85_000;
      params.encodings[0].maxFramerate = 10;
      params.encodings[0].scaleResolutionDownBy = 2;
      params.degradationPreference = 'maintain-framerate';
    } else if (quality === 'low' || lowBw || ultraLowRam) {
      params.encodings[0].maxBitrate = ultraLowRam ? 150_000 : 160_000;
      params.encodings[0].maxFramerate = 15;
      params.encodings[0].scaleResolutionDownBy = ultraLowRam ? 1.5 : 1.5;
      params.degradationPreference = 'balanced';
    } else {
      params.encodings[0].maxBitrate = 500_000;
      params.encodings[0].maxFramerate = 24;
      params.encodings[0].scaleResolutionDownBy = 1;
      params.degradationPreference = 'balanced';
    }
    void sender.setParameters(params).catch(() => undefined);
  } catch {
    // Ignore unsupported RTCRtpSender parameter mutation
  }
}

function applyScreenSenderParameters(
  sender: RTCRtpSender | null,
  track: MediaStreamTrack | null,
  tier: ScreenQualityTier,
  isMoving = true,
): void {
  if (track && 'contentHint' in track) {
    try {
      track.contentHint = 'detail';
    } catch {
      // ignore read-only contentHint
    }
  }
  if (!sender || typeof sender.getParameters !== 'function' || typeof sender.setParameters !== 'function') {
    return;
  }
  try {
    const params = sender.getParameters();
    if (!params.encodings || params.encodings.length === 0) {
      params.encodings = [{}];
    }

    const settings = track?.getSettings?.();
    const w = Number(settings?.width) || 0;
    const h = Number(settings?.height) || 0;
    // Use short side so both landscape (e.g. 1280x720) and portrait mobile (e.g. 720x1280) scale accurately
    const shortSide = w > 0 && h > 0 ? Math.min(w, h) : Math.max(w, h);

    const targetShortSide = tier === '720p' ? 720 : tier === '480p' ? 480 : 360;
    let downscale = 1;
    if (shortSide > 0) {
      if (tier === '720p' && shortSide <= 820) {
        downscale = 1;
      } else if (shortSide > targetShortSide) {
        downscale = Math.max(1, Math.min(4, Math.round((shortSide / targetShortSide) * 100) / 100));
      }
    } else if (tier === '480p') {
      downscale = 1.5;
    } else if (tier === '360p') {
      downscale = 2;
    }

    params.encodings[0].scaleResolutionDownBy = downscale;
    params.encodings[0].maxBitrate = tier === '720p' ? 2_000_000 : tier === '480p' ? 850_000 : 420_000;
    const activeFps = tier === '720p' ? 25 : tier === '480p' ? 15 : 10;
    params.encodings[0].maxFramerate = isMoving ? activeFps : 5;
    params.degradationPreference = tier === '720p' ? 'maintain-resolution' : 'balanced';

    void sender.setParameters(params).catch(() => undefined);
  } catch {
    // Ignore unsupported RTCRtpSender parameter mutation
  }
}

export function useMeetingRoom(options: UseMeetingRoomOptions) {
  const {
    roomId,
    roomPassword,
    peerId,
    name,
    lang = 'id',
    joined,
    camOn,
    micOn,
    screenSharing,
    handRaised = false,
    screenMoving = true,
    lowBandwidth = false,
    localStream,
    localScreenStream,
    mediaRevision,
    ttsAudioBridgeRef,
    onIncomingTtsNotice,
    onRoomError,
  } = options;

  const langRef = useRef<AppLang>(lang);
  langRef.current = lang;

  const [participants, setParticipants] = useState<Participant[]>([]);
  const [relayedScreen, setRelayedScreen] = useState<RelayedScreenFrame | null>(null);
  const [sharedSnapshot, setSharedSnapshot] = useState<SharedSnapshot | null>(null);
  const [sharedDocument, setSharedDocument] = useState<SharedDocumentMeta | null>(null);
  const [presentationLayout, setPresentationLayoutState] = useState<PresentationLayoutMode>('auto');
  const [presentationViewport, setPresentationViewportState] = useState<PresentationViewport>(
    DEFAULT_PRESENTATION_VIEWPORT,
  );
  const [annotations, setAnnotations] = useState<AnnotationStroke[]>([]);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [connectionState, setConnectionState] = useState<'disconnected' | 'connecting' | 'connected'>('disconnected');
  const [roomHasPassword, setRoomHasPassword] = useState(false);

  const [remoteStreams, setRemoteStreams] = useState<Map<string, MediaStream>>(new Map());
  const [remoteScreenStreams, setRemoteScreenStreams] = useState<Map<string, MediaStream>>(new Map());
  const [screenRevision, setScreenRevision] = useState(0);
  const [localNetworkQuality, setLocalNetworkQuality] = useState<NetworkQualityLevel>('good');
  const [hasUnstablePeer, setHasUnstablePeer] = useState(false);
  const [peerConnectionStates, setPeerConnectionStates] = useState<Map<string, RTCIceConnectionState>>(new Map());
  const [sfuActive, setSfuActive] = useState(false);
  const sfuActiveRef = useRef(false);
  sfuActiveRef.current = sfuActive;
  const serverTurnConfigRef = useRef<TurnConfig | null>(null);
  const livekitRoomRef = useRef<Room | null>(null);
  const livekitSessionVersionRef = useRef(0);
  const livekitSyncLockRef = useRef<Promise<void>>(Promise.resolve());
  const livekitStreamCacheRef = useRef<
    Map<string, { camKey: string; camStream: MediaStream | null; screenKey: string; screenStream: MediaStream | null }>
  >(new Map());

  useEffect(() => {
    let active = true;
    void fetchTurnServerConfig()
      .then((cfg) => {
        if (active && cfg && cfg.url) {
          serverTurnConfigRef.current = cfg;
        }
      })
      .catch(() => undefined);

    fetch('/api/turn-config')
      .then((res) => res.json())
      .then((data: { ok?: boolean; turnConfig?: TurnConfig | null }) => {
        if (active && data && data.turnConfig && data.turnConfig.url && !serverTurnConfigRef.current) {
          serverTurnConfigRef.current = data.turnConfig;
        }
      })
      .catch(() => undefined);

    return () => {
      active = false;
    };
  }, [joined]);

  const [isOnline, setIsOnline] = useState(() =>
    typeof navigator !== 'undefined' ? navigator.onLine !== false : true,
  );

  const lowBandwidthRef = useRef(lowBandwidth);
  lowBandwidthRef.current = lowBandwidth;
  const screenMovingRef = useRef(screenMoving);
  screenMovingRef.current = screenMoving;
  const localNetworkQualityRef = useRef<NetworkQualityLevel>(localNetworkQuality);
  localNetworkQualityRef.current = localNetworkQuality;
  const sharedDocumentRef = useRef<SharedDocumentMeta | null>(sharedDocument);
  sharedDocumentRef.current = sharedDocument;
  const sharedSnapshotRef = useRef<SharedSnapshot | null>(sharedSnapshot);
  sharedSnapshotRef.current = sharedSnapshot;

  let worstRoomQuality: NetworkQualityLevel = localNetworkQuality;
  for (const p of participants) {
    const pq = p.networkQuality ?? 'good';
    if (qualityRank(pq) > qualityRank(worstRoomQuality)) {
      worstRoomQuality = pq;
    }
  }
  const rawTier: ScreenQualityTier = tierFromNetworkQuality(worstRoomQuality);
  const screenQualityTier: ScreenQualityTier =
    isUltraLowRamDevice() && rawTier === '720p' ? '480p' : rawTier;
  const screenQualityTierRef = useRef<ScreenQualityTier>(screenQualityTier);
  screenQualityTierRef.current = screenQualityTier;
  const worstRoomQualityRef = useRef<NetworkQualityLevel>(worstRoomQuality);
  worstRoomQualityRef.current = worstRoomQuality;

  const lastViewportSentAtRef = useRef<number>(0);
  const pendingViewportRef = useRef<PresentationViewport | null>(null);
  const viewportFlushTimerRef = useRef<number | null>(null);
  const lastVisibleKeyRef = useRef<string>('');
  const latestVisibleIdsRef = useRef<string[]>([]);

  const wsRef = useRef<WebSocket | null>(null);
  const peersRef = useRef<Map<string, PeerState>>(new Map());
  const participantsRef = useRef<Participant[]>([]);
  participantsRef.current = participants;
  const localStreamRef = useRef<MediaStream | null>(localStream);
  const localScreenStreamRef = useRef<MediaStream | null>(localScreenStream);
  localStreamRef.current = localStream;
  localScreenStreamRef.current = localScreenStream;

  const latestStatusRef = useRef({ camOn, micOn, screenSharing, handRaised, name });
  latestStatusRef.current = { camOn, micOn, screenSharing, handRaised, name };

  const sendWs = useCallback((payload: unknown) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(payload));
    }
  }, []);

  const reclassifyPeerStreams = useCallback((remotePeerId: string) => {
    const state = peersRef.current.get(remotePeerId);
    if (!state) return;

    const peerMeta = participantsRef.current.find((p) => p.id === remotePeerId);
    let camStream: MediaStream | null = null;
    let screenStream: MediaStream | null = null;

    const streams = Array.from(state.receivedStreams.values()).filter((s) =>
      s.getTracks().some((t) => t.readyState === 'live'),
    );

    // 1. Check signaled explicit stream IDs
    for (const stream of streams) {
      if (state.screenStreamId && stream.id === state.screenStreamId) {
        screenStream = stream;
      } else if (state.camStreamId && stream.id === state.camStreamId) {
        camStream = stream;
      }
    }

    // 2. If participant is actively screen sharing, identify distinct screen stream
    if (peerMeta?.screenSharing && !screenStream) {
      for (const stream of streams) {
        if (stream !== camStream && stream.getVideoTracks().some((t) => t.readyState === 'live')) {
          screenStream = stream;
          break;
        }
      }
    }

    // 3. For camera & mic: unify all remaining non-screen live audio and video tracks
    const nonScreenStreams = streams.filter((s) => s !== screenStream);
    if (!camStream && nonScreenStreams.length > 0) {
      camStream = nonScreenStreams[0];
    }

    // If camStream is missing video or audio and other streams have them, merge tracks into camStream
    if (camStream) {
      const hasVideo = camStream.getVideoTracks().some((t) => t.readyState === 'live');
      const hasAudio = camStream.getAudioTracks().some((t) => t.readyState === 'live');

      if (!hasVideo || !hasAudio) {
        for (const other of nonScreenStreams) {
          if (other === camStream) continue;
          for (const track of other.getTracks()) {
            if (track.readyState !== 'live') continue;
            if (track.kind === 'video' && !hasVideo && !camStream.getVideoTracks().includes(track)) {
              camStream.addTrack(track);
            }
            if (track.kind === 'audio' && !hasAudio && !camStream.getAudioTracks().includes(track)) {
              camStream.addTrack(track);
            }
          }
        }
      }
    }

    setRemoteStreams((prev) => {
      const next = new Map(prev);
      if (camStream) next.set(remotePeerId, camStream);
      else next.delete(remotePeerId);
      return next;
    });

    setRemoteScreenStreams((prev) => {
      const next = new Map(prev);
      if (screenStream) next.set(remotePeerId, screenStream);
      else next.delete(remotePeerId);
      return next;
    });

    if (screenStream) {
      setScreenRevision((r) => r + 1);
    }
  }, []);

  const syncLocalTracksToPeer = useCallback(
    (remotePeerId: string, pc: RTCPeerConnection) => {
      const peerState = peersRef.current.get(remotePeerId);
      const localCamStream = localStreamRef.current;
      const rawCamVideo =
        localCamStream?.getVideoTracks().find((t) => t.readyState === 'live') ?? null;
      // In 1-on-1 or small rooms (<= 6 participants), ALWAYS broadcast camera! Never replace with null
      const isSmallRoom = participantsRef.current.length <= 6;
      const isWatched = isSmallRoom ? true : peerState ? peerState.isWatchingMyCam : true;
      const desiredCamVideo = isWatched ? rawCamVideo : null;

      // Fast-path: swap or pause camera video track in-place without SDP renegotiation
      if (peerState && peerState.camVideoSender && pc.getSenders().includes(peerState.camVideoSender)) {
        if (desiredCamVideo) {
          if (peerState.camVideoSender.track?.id !== desiredCamVideo.id) {
            void peerState.camVideoSender.replaceTrack(desiredCamVideo).catch(() => undefined);
          }
          applyCameraSenderBitrate(
            peerState.camVideoSender,
            worstRoomQualityRef.current,
            lowBandwidthRef.current,
          );
        } else if (rawCamVideo) {
          // Camera is ON locally, just offscreen on this watcher's pagination page -> replaceTrack(null)
          if (peerState.camVideoSender.track !== null) {
            void peerState.camVideoSender.replaceTrack(null).catch(() => undefined);
          }
        } else {
          try {
            pc.removeTrack(peerState.camVideoSender);
          } catch {
            // ignore
          }
          peerState.camVideoSender = null;
        }
      } else if (rawCamVideo && localCamStream) {
        const sender = pc.addTrack(rawCamVideo, localCamStream);
        if (peerState) peerState.camVideoSender = sender;
        if (!isWatched) {
          void sender.replaceTrack(null).catch(() => undefined);
        } else {
          applyCameraSenderBitrate(sender, worstRoomQualityRef.current, lowBandwidthRef.current);
        }
      }

      const desiredScreenStream = localScreenStreamRef.current;
      const desiredScreenVideo =
        desiredScreenStream?.getVideoTracks().find((t) => t.readyState === 'live') ?? null;

      if (peerState && peerState.screenVideoSender && pc.getSenders().includes(peerState.screenVideoSender)) {
        if (desiredScreenVideo) {
          if (peerState.screenVideoSender.track?.id !== desiredScreenVideo.id) {
            void peerState.screenVideoSender.replaceTrack(desiredScreenVideo).catch(() => undefined);
          }
          applyScreenSenderParameters(
            peerState.screenVideoSender,
            desiredScreenVideo,
            screenQualityTierRef.current,
            screenMovingRef.current,
          );
        } else {
          try {
            pc.removeTrack(peerState.screenVideoSender);
          } catch {
            // ignore
          }
          peerState.screenVideoSender = null;
        }
      } else if (desiredScreenVideo && desiredScreenStream) {
        const sender = pc.addTrack(desiredScreenVideo, desiredScreenStream);
        if (peerState) peerState.screenVideoSender = sender;
        applyScreenSenderParameters(
          sender,
          desiredScreenVideo,
          screenQualityTierRef.current,
          screenMovingRef.current,
        );
      }

      const rawMicAudio =
        localCamStream?.getAudioTracks().find((t) => t.readyState === 'live') ?? null;

      if (peerState && peerState.micAudioSender && pc.getSenders().includes(peerState.micAudioSender)) {
        if (rawMicAudio) {
          if (peerState.micAudioSender.track?.id !== rawMicAudio.id) {
            void peerState.micAudioSender.replaceTrack(rawMicAudio).catch(() => undefined);
          }
        } else {
          try {
            pc.removeTrack(peerState.micAudioSender);
          } catch {
            // ignore
          }
          peerState.micAudioSender = null;
        }
      } else if (rawMicAudio && localCamStream) {
        const sender = pc.addTrack(rawMicAudio, localCamStream);
        if (peerState) peerState.micAudioSender = sender;
      }

      const desiredScreenAudioTracks = desiredScreenStream
        ? desiredScreenStream.getAudioTracks().filter((t) => t.readyState === 'live')
        : [];

      const camSender = peerState?.camVideoSender ?? null;
      const micSender = peerState?.micAudioSender ?? null;
      const screenSender = peerState?.screenVideoSender ?? null;
      for (const sender of pc.getSenders()) {
        if (sender === camSender || sender === micSender || sender === screenSender) continue;
        if (sender.track && !desiredScreenAudioTracks.some((t) => t.id === sender.track?.id)) {
          try {
            pc.removeTrack(sender);
          } catch {
            // ignore
          }
        }
      }

      const currentTrackIds = new Set(pc.getSenders().map((s) => s.track?.id).filter(Boolean));
      if (desiredScreenStream) {
        for (const track of desiredScreenAudioTracks) {
          if (!currentTrackIds.has(track.id)) {
            pc.addTrack(track, desiredScreenStream);
          }
        }
      }

      // If local participant has no media tracks (e.g. spectator mode), ensure recvonly transceivers exist
      // so SDP negotiation always establishes audio & video reception from active participants.
      if (pc.getSenders().length === 0 && pc.getTransceivers().length === 0) {
        try {
          pc.addTransceiver('audio', { direction: 'recvonly' });
          pc.addTransceiver('video', { direction: 'recvonly' });
        } catch {
          // ignore unsupported transceiver environments
        }
      }

      sendWs({
        type: 'rtc:signal',
        targetId: remotePeerId,
        signal: {
          kind: 'track-meta',
          camStreamId: localStreamRef.current?.id ?? null,
          screenStreamId: localScreenStreamRef.current?.id ?? null,
        },
      });
    },
    [sendWs],
  );

  const refreshPeerUnstableFlag = useCallback(() => {
    let unstable = false;
    for (const st of peersRef.current.values()) {
      if (st.iceDisconnected) {
        unstable = true;
        break;
      }
    }
    setHasUnstablePeer(unstable);
  }, []);

  const closePeerConnection = useCallback(
    (remotePeerId: string) => {
      const existing = peersRef.current.get(remotePeerId);
      if (existing) {
        if (existing.recoveryTimer !== null) {
          window.clearTimeout(existing.recoveryTimer);
          existing.recoveryTimer = null;
        }
        existing.pc.close();
        peersRef.current.delete(remotePeerId);
      }
      refreshPeerUnstableFlag();
      setPeerConnectionStates((prev) => {
        if (!prev.has(remotePeerId)) return prev;
        const next = new Map(prev);
        next.delete(remotePeerId);
        return next;
      });
      setRemoteStreams((prev) => {
        if (!prev.has(remotePeerId)) return prev;
        const next = new Map(prev);
        next.delete(remotePeerId);
        return next;
      });
      setRemoteScreenStreams((prev) => {
        if (!prev.has(remotePeerId)) return prev;
        const next = new Map(prev);
        next.delete(remotePeerId);
        return next;
      });
    },
    [refreshPeerUnstableFlag],
  );

  const ensurePeerConnectionRef = useRef<(remotePeerId: string) => PeerState>(() => {
    throw new Error('ensurePeerConnection called before initialization');
  });

  const ensurePeerConnection = useCallback(
    (remotePeerId: string): PeerState => {
      const existing = peersRef.current.get(remotePeerId);
      if (existing) return existing;

      const turnCfg = serverTurnConfigRef.current || getCustomTurnConfig();
      const config = buildRtcConfig(turnCfg);

      const pc = new RTCPeerConnection(config);
      const peerState: PeerState = {
        pc,
        makingOffer: false,
        ignoreOffer: false,
        needsNegotiation: false,
        camVideoSender: null,
        micAudioSender: null,
        screenVideoSender: null,
        camStreamId: null,
        screenStreamId: null,
        isWatchingMyCam: true,
        receivedStreams: new Map(),
        pendingCandidates: [],
        recoveryTimer: null,
        iceDisconnected: false,
      };
      peersRef.current.set(remotePeerId, peerState);

      const startOffer = async () => {
        if (pc.signalingState !== 'stable') {
          peerState.needsNegotiation = true;
          return;
        }
        try {
          peerState.makingOffer = true;
          peerState.needsNegotiation = false;
          await pc.setLocalDescription();
          if (pc.localDescription) {
            sendWs({
              type: 'rtc:signal',
              targetId: remotePeerId,
              signal: { kind: 'sdp', description: pc.localDescription },
            });
          }
        } catch {
          // ignore transient negotiation errors
        } finally {
          peerState.makingOffer = false;
        }
      };

      const handleConnHealth = () => {
        if (peersRef.current.get(remotePeerId) !== peerState) return;
        const cs = pc.connectionState;
        const ics = pc.iceConnectionState;

        setPeerConnectionStates((prev) => {
          const next = new Map(prev);
          next.set(remotePeerId, ics);
          return next;
        });

        if (cs === 'connected' || (cs === 'new' && (ics === 'connected' || ics === 'completed')) || ics === 'completed') {
          if (peerState.recoveryTimer !== null) {
            window.clearTimeout(peerState.recoveryTimer);
            peerState.recoveryTimer = null;
          }
          peerState.iceDisconnected = false;
          refreshPeerUnstableFlag();
          reclassifyPeerStreams(remotePeerId);
          applyCameraSenderBitrate(
            peerState.camVideoSender,
            worstRoomQualityRef.current,
            lowBandwidthRef.current,
          );
          if (peerState.screenVideoSender) {
            const screenTrack =
              localScreenStreamRef.current?.getVideoTracks().find((t) => t.readyState === 'live') ?? null;
            applyScreenSenderParameters(
              peerState.screenVideoSender,
              screenTrack,
              screenQualityTierRef.current,
              screenMovingRef.current,
            );
          }
          return;
        }

        if (cs === 'failed' || ics === 'failed') {
          peerState.iceDisconnected = true;
          refreshPeerUnstableFlag();
          try {
            pc.restartIce();
          } catch {
            // ignore
          }
          if (peerState.recoveryTimer === null) {
            peerState.recoveryTimer = window.setTimeout(() => {
              peerState.recoveryTimer = null;
              if (peersRef.current.get(remotePeerId) !== peerState) return;
              if (pc.connectionState === 'failed' || pc.iceConnectionState === 'failed' || pc.connectionState === 'disconnected') {
                closePeerConnection(remotePeerId);
                ensurePeerConnectionRef.current(remotePeerId);
              }
            }, 4000);
          }
          return;
        }

        if (cs === 'disconnected' || ics === 'disconnected') {
          peerState.iceDisconnected = true;
          refreshPeerUnstableFlag();
          if (peerState.recoveryTimer === null) {
            peerState.recoveryTimer = window.setTimeout(() => {
              peerState.recoveryTimer = null;
              if (peersRef.current.get(remotePeerId) !== peerState) return;
              if (pc.connectionState === 'disconnected' || pc.iceConnectionState === 'disconnected') {
                try {
                  pc.restartIce();
                } catch {
                  // ignore
                }
                peerState.recoveryTimer = window.setTimeout(() => {
                  peerState.recoveryTimer = null;
                  if (peersRef.current.get(remotePeerId) !== peerState) return;
                  if (
                    pc.connectionState === 'disconnected' ||
                    pc.connectionState === 'failed' ||
                    pc.iceConnectionState === 'disconnected' ||
                    pc.iceConnectionState === 'failed'
                  ) {
                    closePeerConnection(remotePeerId);
                    ensurePeerConnectionRef.current(remotePeerId);
                  }
                }, 5500);
              }
            }, 3000);
          }
        }
      };

      pc.onicecandidate = (ev) => {
        if (ev.candidate) {
          sendWs({
            type: 'rtc:signal',
            targetId: remotePeerId,
            signal: { kind: 'ice', candidate: ev.candidate },
          });
        }
      };

      pc.onnegotiationneeded = () => {
        void startOffer();
      };

      pc.onsignalingstatechange = () => {
        if (pc.signalingState === 'stable' && peerState.needsNegotiation) {
          void startOffer();
        }
      };

      pc.ontrack = (ev) => {
        let stream = ev.streams[0];
        if (!stream) {
          const fallback = peerState.receivedStreams.get('default-fallback') || new MediaStream();
          if (!fallback.getTracks().includes(ev.track)) {
            fallback.addTrack(ev.track);
          }
          peerState.receivedStreams.set('default-fallback', fallback);
          stream = fallback;
        } else {
          peerState.receivedStreams.set(stream.id, stream);
        }

        reclassifyPeerStreams(remotePeerId);

        stream.onremovetrack = () => {
          reclassifyPeerStreams(remotePeerId);
        };

        ev.track.onunmute = () => {
          reclassifyPeerStreams(remotePeerId);
        };

        ev.track.onmute = () => {
          reclassifyPeerStreams(remotePeerId);
        };

        ev.track.onended = () => {
          reclassifyPeerStreams(remotePeerId);
        };
      };

      pc.onconnectionstatechange = handleConnHealth;
      pc.oniceconnectionstatechange = handleConnHealth;

      syncLocalTracksToPeer(remotePeerId, pc);
      return peerState;
    },
    [closePeerConnection, reclassifyPeerStreams, refreshPeerUnstableFlag, sendWs, syncLocalTracksToPeer],
  );

  ensurePeerConnectionRef.current = ensurePeerConnection;

  const syncLiveKitSubscriptions = useCallback(() => {
    const lkRoom = livekitRoomRef.current;
    if (!lkRoom || lkRoom.state !== LkConnectionState.Connected) return;

    const remoteList = Array.from(lkRoom.remoteParticipants.values());
    const totalCount = Math.max(participantsRef.current.length, remoteList.length + 1);
    const isSmallRoom = totalCount <= 6;
    const visibleSet = new Set(latestVisibleIdsRef.current);
    const fallbackVisibleIds = new Set(remoteList.slice(0, 6).map((rp) => rp.identity));

    for (const rp of remoteList) {
      for (const pub of rp.trackPublications.values()) {
        const isCamera = pub.source === Track.Source.Camera;
        let shouldSubscribe = true;
        if (isCamera && !isSmallRoom) {
          shouldSubscribe =
            visibleSet.size > 0 ? visibleSet.has(rp.identity) : fallbackVisibleIds.has(rp.identity);
        }
        if (pub.isSubscribed !== shouldSubscribe) {
          pub.setSubscribed(shouldSubscribe);
        }
      }
    }
  }, []);

  const rebuildLiveKitRemoteStreams = useCallback(() => {
    const lkRoom = livekitRoomRef.current;
    if (!lkRoom) return;

    const nextCamStreams = new Map<string, MediaStream>();
    const nextScreenStreams = new Map<string, MediaStream>();
    const activeIds = new Set<string>();
    let screenChanged = false;

    for (const rp of lkRoom.remoteParticipants.values()) {
      activeIds.add(rp.identity);
      const camTracks: MediaStreamTrack[] = [];
      const screenTracks: MediaStreamTrack[] = [];

      for (const pub of rp.trackPublications.values()) {
        const track = pub.track;
        if (!pub.isSubscribed || !track) continue;
        const mst = track.mediaStreamTrack;
        if (!mst || mst.readyState !== 'live') continue;
        if (
          pub.source === Track.Source.ScreenShare ||
          pub.source === Track.Source.ScreenShareAudio
        ) {
          screenTracks.push(mst);
        } else {
          camTracks.push(mst);
        }
      }

      const cached = livekitStreamCacheRef.current.get(rp.identity) || {
        camKey: '',
        camStream: null,
        screenKey: '',
        screenStream: null,
      };

      const camKey = camTracks
        .map((t) => `${t.kind}:${t.id}`)
        .sort()
        .join('|');
      if (!camKey) {
        cached.camKey = '';
        cached.camStream = null;
      } else if (camKey !== cached.camKey || !cached.camStream) {
        cached.camKey = camKey;
        cached.camStream = new MediaStream(camTracks);
      }
      if (cached.camStream) {
        nextCamStreams.set(rp.identity, cached.camStream);
      }

      const screenKey = screenTracks
        .map((t) => `${t.kind}:${t.id}`)
        .sort()
        .join('|');
      if (!screenKey) {
        if (cached.screenStream) screenChanged = true;
        cached.screenKey = '';
        cached.screenStream = null;
      } else if (screenKey !== cached.screenKey || !cached.screenStream) {
        cached.screenKey = screenKey;
        cached.screenStream = new MediaStream(screenTracks);
        screenChanged = true;
      }
      if (cached.screenStream) {
        nextScreenStreams.set(rp.identity, cached.screenStream);
      }

      livekitStreamCacheRef.current.set(rp.identity, cached);
    }

    for (const cachedId of Array.from(livekitStreamCacheRef.current.keys())) {
      if (!activeIds.has(cachedId)) {
        livekitStreamCacheRef.current.delete(cachedId);
      }
    }

    setRemoteStreams(nextCamStreams);
    setRemoteScreenStreams(nextScreenStreams);
    if (screenChanged) {
      setScreenRevision((r) => r + 1);
    }
  }, []);

  const syncLiveKitLocalTracks = useCallback(() => {
    livekitSyncLockRef.current = livekitSyncLockRef.current
      .then(async () => {
        const lkRoom = livekitRoomRef.current;
        if (!lkRoom || lkRoom.state !== LkConnectionState.Connected) return;

        const lp = lkRoom.localParticipant;
        const localCamStream = localStreamRef.current;
        const localScreen = localScreenStreamRef.current;

        const desiredCam =
          localCamStream?.getVideoTracks().find((t) => t.readyState === 'live') ?? null;
        const desiredMic =
          localCamStream?.getAudioTracks().find((t) => t.readyState === 'live') ?? null;
        const desiredScreenVideo =
          localScreen?.getVideoTracks().find((t) => t.readyState === 'live') ?? null;
        const desiredScreenAudio =
          localScreen?.getAudioTracks().find((t) => t.readyState === 'live') ?? null;

        const syncSource = async (
          source: Track.Source,
          desiredTrack: MediaStreamTrack | null,
          publishOptions: Parameters<typeof lp.publishTrack>[1],
        ) => {
          const pub = lp.getTrackPublication(source);
          if (desiredTrack) {
            if (pub?.track) {
              if (pub.track.mediaStreamTrack === desiredTrack) return;
              try {
                await pub.track.replaceTrack(desiredTrack, true);
                return;
              } catch {
                await lp.unpublishTrack(pub.track, false).catch(() => undefined);
              }
            }
            await lp.publishTrack(desiredTrack, publishOptions).catch(() => undefined);
          } else if (pub?.track) {
            await lp.unpublishTrack(pub.track, false).catch(() => undefined);
          }
        };

        await syncSource(Track.Source.Camera, desiredCam, {
          source: Track.Source.Camera,
          simulcast: true,
          videoEncoding: {
            maxBitrate: isUltraLowRamDevice() ? 220_000 : 500_000,
            maxFramerate: 24,
          },
        });

        await syncSource(Track.Source.Microphone, desiredMic, {
          source: Track.Source.Microphone,
          dtx: true,
          red: true,
        });

        await syncSource(Track.Source.ScreenShare, desiredScreenVideo, {
          source: Track.Source.ScreenShare,
          simulcast: false,
          videoEncoding: {
            maxBitrate: 1_800_000,
            maxFramerate: 25,
          },
        });

        await syncSource(Track.Source.ScreenShareAudio, desiredScreenAudio, {
          source: Track.Source.ScreenShareAudio,
        });
      })
      .catch(() => undefined);
  }, []);

  const disconnectLiveKit = useCallback(async (clearRemote = false) => {
    livekitSessionVersionRef.current += 1;
    const lkRoom = livekitRoomRef.current;
    livekitRoomRef.current = null;
    if (lkRoom) {
      try {
        lkRoom.removeAllListeners();
        await lkRoom.disconnect(false);
      } catch {
        // ignore disconnect errors
      }
    }
    livekitStreamCacheRef.current.clear();
    sfuActiveRef.current = false;
    setSfuActive(false);
    if (clearRemote) {
      setRemoteStreams(new Map());
      setRemoteScreenStreams(new Map());
      setPeerConnectionStates(new Map());
      setHasUnstablePeer(false);
    }
  }, []);

  const startLiveKitSession = useCallback(
    async (targetRoomId: string, targetPeerId: string) => {
      const sessionVersion = ++livekitSessionVersionRef.current;

      // Close P2P mesh peer connections before switching media transport to LiveKit SFU
      for (const remotePeerId of Array.from(peersRef.current.keys())) {
        closePeerConnection(remotePeerId);
      }
      if (livekitRoomRef.current) {
        try {
          livekitRoomRef.current.removeAllListeners();
          await livekitRoomRef.current.disconnect(false);
        } catch {
          // ignore
        }
        livekitRoomRef.current = null;
      }
      livekitStreamCacheRef.current.clear();

      const fallbackToMesh = () => {
        if (livekitSessionVersionRef.current !== sessionVersion) return;
        sfuActiveRef.current = false;
        setSfuActive(false);
        for (const p of participantsRef.current) {
          if (p.id !== targetPeerId) {
            ensurePeerConnectionRef.current(p.id);
          }
        }
      };

      try {
        const res = await fetch('/api/livekit/token', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ roomId: targetRoomId, peerId: targetPeerId }),
        });

        if (livekitSessionVersionRef.current !== sessionVersion) return;
        if (!res.ok) {
          fallbackToMesh();
          return;
        }

        const data = (await res.json()) as { ok?: boolean; token?: string; url?: string };
        if (!data.ok || !data.token || !data.url) {
          fallbackToMesh();
          return;
        }

        const lkRoom = new Room({
          adaptiveStream: true,
          dynacast: true,
          publishDefaults: {
            simulcast: true,
            dtx: true,
            red: true,
          },
        });

        lkRoom.on(RoomEvent.Connected, () => {
          if (livekitRoomRef.current !== lkRoom) return;
          sfuActiveRef.current = true;
          setSfuActive(true);
          setHasUnstablePeer(false);
          syncLiveKitSubscriptions();
          syncLiveKitLocalTracks();
          rebuildLiveKitRemoteStreams();
        });

        lkRoom.on(RoomEvent.ParticipantConnected, () => {
          if (livekitRoomRef.current !== lkRoom) return;
          syncLiveKitSubscriptions();
        });

        lkRoom.on(RoomEvent.ParticipantDisconnected, () => {
          if (livekitRoomRef.current !== lkRoom) return;
          rebuildLiveKitRemoteStreams();
        });

        lkRoom.on(RoomEvent.TrackPublished, () => {
          if (livekitRoomRef.current !== lkRoom) return;
          syncLiveKitSubscriptions();
        });

        lkRoom.on(RoomEvent.TrackSubscribed, () => {
          if (livekitRoomRef.current !== lkRoom) return;
          rebuildLiveKitRemoteStreams();
        });

        lkRoom.on(RoomEvent.TrackUnsubscribed, () => {
          if (livekitRoomRef.current !== lkRoom) return;
          rebuildLiveKitRemoteStreams();
        });

        lkRoom.on(RoomEvent.TrackUnpublished, () => {
          if (livekitRoomRef.current !== lkRoom) return;
          rebuildLiveKitRemoteStreams();
        });

        lkRoom.on(RoomEvent.TrackMuted, () => {
          if (livekitRoomRef.current !== lkRoom) return;
          rebuildLiveKitRemoteStreams();
        });

        lkRoom.on(RoomEvent.TrackUnmuted, () => {
          if (livekitRoomRef.current !== lkRoom) return;
          rebuildLiveKitRemoteStreams();
        });

        lkRoom.on(RoomEvent.ConnectionQualityChanged, (quality, participant) => {
          if (livekitRoomRef.current !== lkRoom) return;
          if (participant.identity !== targetPeerId) return;
          if (quality === ConnectionQuality.Lost) {
            setLocalNetworkQuality('very-low');
          } else if (quality === ConnectionQuality.Poor) {
            setLocalNetworkQuality('low');
          } else if (quality === ConnectionQuality.Good || quality === ConnectionQuality.Excellent) {
            setLocalNetworkQuality('good');
          }
        });

        lkRoom.on(RoomEvent.Reconnecting, () => {
          if (livekitRoomRef.current !== lkRoom) return;
          setHasUnstablePeer(true);
        });

        lkRoom.on(RoomEvent.Reconnected, () => {
          if (livekitRoomRef.current !== lkRoom) return;
          setHasUnstablePeer(false);
          syncLiveKitSubscriptions();
          syncLiveKitLocalTracks();
          rebuildLiveKitRemoteStreams();
        });

        lkRoom.on(RoomEvent.Disconnected, () => {
          if (livekitRoomRef.current !== lkRoom) return;
          livekitRoomRef.current = null;
          livekitStreamCacheRef.current.clear();
          setHasUnstablePeer(false);
        });

        livekitRoomRef.current = lkRoom;
        sfuActiveRef.current = true;
        setSfuActive(true);

        await lkRoom.connect(data.url, data.token, { autoSubscribe: false });
        if (livekitSessionVersionRef.current !== sessionVersion) {
          lkRoom.removeAllListeners();
          await lkRoom.disconnect(false).catch(() => undefined);
          return;
        }

        void lkRoom.startAudio().catch(() => undefined);
        syncLiveKitSubscriptions();
        syncLiveKitLocalTracks();
        rebuildLiveKitRemoteStreams();
      } catch {
        if (livekitRoomRef.current) {
          try {
            livekitRoomRef.current.removeAllListeners();
            await livekitRoomRef.current.disconnect(false);
          } catch {
            // ignore
          }
          livekitRoomRef.current = null;
        }
        fallbackToMesh();
      }
    },
    [closePeerConnection, rebuildLiveKitRemoteStreams, syncLiveKitLocalTracks, syncLiveKitSubscriptions],
  );

  // Re-sync local camera/mic/screen tracks whenever tracks or screen stream change
  useEffect(() => {
    if (!joined) return;
    if (sfuActive) {
      syncLiveKitLocalTracks();
      return;
    }
    for (const [remotePeerId, peerState] of peersRef.current.entries()) {
      syncLocalTracksToPeer(remotePeerId, peerState.pc);
    }
  }, [joined, sfuActive, localStream, localScreenStream, mediaRevision, syncLiveKitLocalTracks, syncLocalTracksToPeer]);

  // Dynamically update camera sender bitrate & framerate automatically based on internet speed without hardware restart
  useEffect(() => {
    if (!joined || sfuActive) return;
    for (const peerState of peersRef.current.values()) {
      applyCameraSenderBitrate(peerState.camVideoSender, worstRoomQuality, lowBandwidth);
    }
  }, [joined, sfuActive, worstRoomQuality, lowBandwidth]);

  // Dynamically adapt screen-share sender encoding tier (720p -> 480p -> 360p) & motion FPS (1-5 vs 10-25)
  useEffect(() => {
    if (!joined || sfuActive) return;
    const screenTrack = localScreenStream?.getVideoTracks().find((t) => t.readyState === 'live') ?? null;
    for (const peerState of peersRef.current.values()) {
      applyScreenSenderParameters(
        peerState.screenVideoSender,
        screenTrack,
        screenQualityTier,
        screenMoving,
      );
    }
  }, [joined, sfuActive, localScreenStream, screenQualityTier, screenMoving]);

  // Monitor WebRTC connection stats every 2.5s to detect unstable bandwidth & drive 720p/480p/360p scaling
  useEffect(() => {
    if (!joined) {
      setLocalNetworkQuality('good');
      return;
    }
    if (sfuActive) {
      return;
    }

    let degradeStreak = 0;
    let recoverStreak = 0;

    const checkStats = async () => {
      const peers = Array.from(peersRef.current.values());
      if (peers.length === 0) {
        degradeStreak = 0;
        recoverStreak = 0;
        setLocalNetworkQuality('good');
        return;
      }

      let maxRtt = 0;
      let maxLossRatio = 0;
      let minAvailBitrate = Number.POSITIVE_INFINITY;
      let anyBwLimited = false;

      for (const peerState of peers) {
        const pc = peerState.pc;
        if (pc.connectionState === 'closed') continue;
        try {
          const stats = await pc.getStats();
          let outSent = 0;
          let outRetrans = 0;
          let inRecv = 0;
          let inLost = 0;

          stats.forEach((report) => {
            if (report.type === 'candidate-pair') {
              const pair = report as RTCIceCandidatePairStats & { selected?: boolean };
              if ((pair.nominated && pair.state === 'succeeded') || pair.selected) {
                if (typeof pair.currentRoundTripTime === 'number') {
                  maxRtt = Math.max(maxRtt, pair.currentRoundTripTime);
                }
                if (typeof pair.availableOutgoingBitrate === 'number' && pair.availableOutgoingBitrate > 0) {
                  minAvailBitrate = Math.min(minAvailBitrate, pair.availableOutgoingBitrate);
                }
              }
            } else if (report.type === 'outbound-rtp') {
              const out = report as RTCOutboundRtpStreamStats & {
                isRemote?: boolean;
                qualityLimitationReason?: string;
                retransmittedPacketsSent?: number;
              };
              if (!out.isRemote) {
                if (out.qualityLimitationReason === 'bandwidth') {
                  anyBwLimited = true;
                }
                outSent += out.packetsSent ?? 0;
                outRetrans += out.retransmittedPacketsSent ?? 0;
              }
            } else if (report.type === 'inbound-rtp') {
              const inc = report as RTCInboundRtpStreamStats & { isRemote?: boolean };
              if (!inc.isRemote) {
                inRecv += inc.packetsReceived ?? 0;
                inLost += inc.packetsLost ?? 0;
              }
            }
          });

          if (peerState.prevStats) {
            const dOutSent = Math.max(0, outSent - peerState.prevStats.outboundSent);
            const dOutRetrans = Math.max(0, outRetrans - peerState.prevStats.outboundRetransmitted);
            if (dOutSent >= 20) {
              maxLossRatio = Math.max(maxLossRatio, dOutRetrans / dOutSent);
            }
            const dInRecv = Math.max(0, inRecv - peerState.prevStats.inboundReceived);
            const dInLost = Math.max(0, inLost - peerState.prevStats.inboundLost);
            if (dInRecv + dInLost >= 20) {
              maxLossRatio = Math.max(maxLossRatio, dInLost / (dInRecv + dInLost));
            }
          }

          peerState.prevStats = {
            outboundSent: outSent,
            outboundRetransmitted: outRetrans,
            inboundReceived: inRecv,
            inboundLost: inLost,
          };
        } catch {
          // ignore transient getStats error
        }
      }

      const hasAvailBitrate = Number.isFinite(minAvailBitrate);
      let sample: NetworkQualityLevel = 'good';
      if (
        maxRtt >= 0.65 ||
        maxLossRatio >= 0.08 ||
        (hasAvailBitrate && minAvailBitrate < 480_000)
      ) {
        sample = 'very-low';
      } else if (
        maxRtt >= 0.32 ||
        maxLossRatio >= 0.03 ||
        anyBwLimited ||
        (hasAvailBitrate && minAvailBitrate < 950_000)
      ) {
        sample = 'low';
      }

      const current = localNetworkQualityRef.current;
      const curRank = qualityRank(current);
      const sampleRank = qualityRank(sample);

      if (sampleRank > curRank) {
        recoverStreak = 0;
        degradeStreak += 1;
        if (degradeStreak >= 2) {
          degradeStreak = 0;
          const nextLevel: NetworkQualityLevel = current === 'good' ? 'low' : 'very-low';
          setLocalNetworkQuality(nextLevel);
        }
      } else if (sampleRank < curRank) {
        degradeStreak = 0;
        recoverStreak += 1;
        if (recoverStreak >= 3) {
          recoverStreak = 0;
          const nextLevel: NetworkQualityLevel = current === 'very-low' ? 'low' : 'good';
          setLocalNetworkQuality(nextLevel);
        }
      } else {
        degradeStreak = 0;
        recoverStreak = 0;
      }
    };

    const timer = window.setInterval(() => {
      void checkStats();
    }, 2500);
    return () => window.clearInterval(timer);
  }, [joined]);

  // Report local network quality to room participants
  useEffect(() => {
    if (!joined) return;
    sendWs({
      type: 'network:quality',
      quality: localNetworkQuality,
    });
  }, [joined, localNetworkQuality, sendWs]);

  // Notify room when camOn/micOn/screenSharing/handRaised/name changes
  useEffect(() => {
    if (!joined) return;
    sendWs({
      type: 'participant:update',
      camOn,
      micOn,
      screenSharing,
      handRaised,
      name,
    });
  }, [joined, camOn, micOn, screenSharing, handRaised, name, sendWs]);

  // Connect WebSocket when in active room
  useEffect(() => {
    if (!joined) {
      setConnectionState('disconnected');
      setParticipants([]);
      setRelayedScreen(null);
      setSharedSnapshot(null);
      setSharedDocument(null);
      setPresentationLayoutState('auto');
      setPresentationViewportState(DEFAULT_PRESENTATION_VIEWPORT);
      setAnnotations([]);
      setMessages([]);
      setRoomHasPassword(false);
      lastVisibleKeyRef.current = '';
      for (const remotePeerId of Array.from(peersRef.current.keys())) {
        closePeerConnection(remotePeerId);
      }
      void disconnectLiveKit(true);
      wsRef.current?.close();
      wsRef.current = null;
      return;
    }

    let closedByUser = false;
    let reconnectTimer: number | null = null;

    const connect = () => {
      setConnectionState('connecting');
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const ws = new WebSocket(`${protocol}//${window.location.host}/ws`);
      wsRef.current = ws;

      ws.onopen = () => {
        setConnectionState('connected');
        lastVisibleKeyRef.current = '';
        const status = latestStatusRef.current;
        ws.send(
          JSON.stringify({
            type: 'room:join',
            roomId,
            password: roomPassword,
            peerId,
            name: status.name,
            camOn: status.camOn,
            micOn: status.micOn,
            screenSharing: status.screenSharing,
            handRaised: status.handRaised,
            networkQuality: localNetworkQualityRef.current,
          }),
        );
      };

      ws.onmessage = async (event) => {
        let msg: Record<string, unknown>;
        try {
          msg = JSON.parse(event.data as string);
        } catch {
          return;
        }

        const type = msg.type;
        if (type === 'room:error') {
          closedByUser = true;
          const errMessage =
            typeof msg.message === 'string' && msg.message.trim()
              ? msg.message
              : langRef.current === 'en'
                ? 'Unable to join the room. Check the room code and password.'
                : 'Tidak dapat masuk ke ruangan. Periksa nama ruangan dan password.';
          ws.close();
          onRoomError?.(errMessage);
          return;
        }

        if (type === 'room:state') {
          const list = (msg.participants as Participant[]) || [];
          setParticipants(list);
          if (msg.turnConfig && typeof msg.turnConfig === 'object') {
            serverTurnConfigRef.current = msg.turnConfig as TurnConfig;
          }
          setRoomHasPassword(Boolean(msg.hasPassword));
          setRelayedScreen((msg.screenRelay as RelayedScreenFrame | null) || null);
          setSharedSnapshot((msg.sharedSnapshot as SharedSnapshot | null) || null);
          setSharedDocument((msg.sharedDocument as SharedDocumentMeta | null) || null);
          const layout = msg.presentationLayout;
          if (layout === 'auto' || layout === 'side-by-side' || layout === 'top-bottom') {
            setPresentationLayoutState(layout);
          } else {
            setPresentationLayoutState('auto');
          }
          setPresentationViewportState(
            clampPresentationViewport(msg.presentationViewport as Partial<PresentationViewport> | undefined),
          );
          setAnnotations((msg.annotations as AnnotationStroke[]) || []);
          setMessages((msg.messages as ChatMessage[]) || []);

          const remoteSfuStatus = msg.sfuStatus as SfuPublicStatus | undefined;
          if (remoteSfuStatus?.enabled) {
            void startLiveKitSession(roomId, peerId);
          } else {
            if (sfuActiveRef.current || livekitRoomRef.current) {
              void disconnectLiveKit(true);
            }
            for (const p of list) {
              if (p.id !== peerId) {
                const existing = peersRef.current.get(p.id);
                if (existing) {
                  const cs = existing.pc.connectionState;
                  const ics = existing.pc.iceConnectionState;
                  if (
                    cs === 'failed' ||
                    cs === 'closed' ||
                    cs === 'disconnected' ||
                    ics === 'failed' ||
                    ics === 'closed' ||
                    ics === 'disconnected'
                  ) {
                    closePeerConnection(p.id);
                    ensurePeerConnection(p.id);
                  } else {
                    syncLocalTracksToPeer(p.id, existing.pc);
                  }
                } else {
                  ensurePeerConnection(p.id);
                }
              }
            }
          }

          if (latestVisibleIdsRef.current.length > 0) {
            const visibleKey = latestVisibleIdsRef.current.join(',');
            lastVisibleKeyRef.current = visibleKey;
            sendWs({
              type: 'rtc:visible-peers',
              visibleIds: latestVisibleIdsRef.current,
            });
          }
          return;
        }

        if (type === 'rtc:sfu-status') {
          const remoteSfuStatus = msg.sfuStatus as SfuPublicStatus | undefined;
          if (remoteSfuStatus?.enabled) {
            void startLiveKitSession(roomId, peerId);
          } else {
            void disconnectLiveKit(true).then(() => {
              for (const p of participantsRef.current) {
                if (p.id !== peerId) {
                  ensurePeerConnection(p.id);
                }
              }
            });
          }
          return;
        }

        if (type === 'participant:joined') {
          const participant = msg.participant as Participant;
          if (!participant) return;
          setParticipants((prev) => {
            if (prev.some((p) => p.id === participant.id)) {
              return prev.map((p) => (p.id === participant.id ? participant : p));
            }
            return [...prev, participant];
          });
          if (sfuActiveRef.current) {
            syncLiveKitSubscriptions();
            return;
          }
          if (participant.id !== peerId) {
            // If peer rejoined after a disconnect, tear down any stale RTCPeerConnection so media recovers cleanly
            if (peersRef.current.has(participant.id)) {
              closePeerConnection(participant.id);
            }
            ensurePeerConnection(participant.id);
          }
          return;
        }

        if (type === 'rtc:turn-config') {
          if (msg.turnConfig && typeof msg.turnConfig === 'object') {
            serverTurnConfigRef.current = msg.turnConfig as TurnConfig;
          } else {
            serverTurnConfigRef.current = null;
          }
          if (sfuActiveRef.current) return;
          for (const [remotePeerId, peerState] of Array.from(peersRef.current.entries())) {
            const ics = peerState.pc.iceConnectionState;
            if (ics !== 'connected' && ics !== 'completed') {
              closePeerConnection(remotePeerId);
              ensurePeerConnection(remotePeerId);
            }
          }
          return;
        }

        if (type === 'participant:updated') {
          const participant = msg.participant as Participant;
          if (!participant) return;
          setParticipants((prev) => prev.map((p) => (p.id === participant.id ? participant : p)));
          if (!participant.screenSharing) {
            const peerState = peersRef.current.get(participant.id);
            if (peerState?.screenStreamId) {
              peerState.receivedStreams.delete(peerState.screenStreamId);
              peerState.screenStreamId = null;
            }
            setRemoteScreenStreams((prev) => {
              if (!prev.has(participant.id)) return prev;
              const next = new Map(prev);
              next.delete(participant.id);
              return next;
            });
          } else {
            reclassifyPeerStreams(participant.id);
          }
          return;
        }

        if (type === 'participant:quality') {
          const targetId = msg.peerId as string;
          const quality = msg.quality;
          if (!targetId || (quality !== 'good' && quality !== 'low' && quality !== 'very-low')) {
            return;
          }
          setParticipants((prev) =>
            prev.map((p) => (p.id === targetId ? { ...p, networkQuality: quality } : p)),
          );
          return;
        }

        if (type === 'participant:left') {
          const leftId = msg.peerId as string;
          if (!leftId) return;
          setParticipants((prev) => prev.filter((p) => p.id !== leftId));
          if (sfuActiveRef.current) {
            livekitStreamCacheRef.current.delete(leftId);
            rebuildLiveKitRemoteStreams();
            syncLiveKitSubscriptions();
            return;
          }
          closePeerConnection(leftId);
          return;
        }

        if (type === 'rtc:watcher-update') {
          const watcherId = typeof msg.watcherId === 'string' ? msg.watcherId : '';
          const watching = Boolean(msg.watching);
          const peerState = watcherId ? peersRef.current.get(watcherId) : undefined;
          if (peerState && peerState.isWatchingMyCam !== watching) {
            peerState.isWatchingMyCam = watching;
            syncLocalTracksToPeer(watcherId, peerState.pc);
          }
          return;
        }

        if (type === 'screen:relay-frame') {
          const frame = (msg.frame as RelayedScreenFrame | null) || null;
          if (frame) {
            setRelayedScreen(frame);
          }
          return;
        }

        if (type === 'screen:relay-stop') {
          setRelayedScreen(null);
          return;
        }

        if (type === 'snapshot:updated') {
          setSharedSnapshot((msg.snapshot as SharedSnapshot | null) || null);
          return;
        }

        if (type === 'document:updated') {
          const doc = (msg.document as SharedDocumentMeta | null) || null;
          setSharedDocument(doc);
          if (!doc) {
            setAnnotations((prev) => prev.filter((s) => !s.scopeKey.startsWith('doc:')));
          }
          return;
        }

        if (type === 'document:page') {
          const docId = msg.docId as string;
          const currentPage = Number(msg.currentPage);
          if (Number.isInteger(currentPage)) {
            setSharedDocument((prev) =>
              prev && prev.id === docId ? { ...prev, currentPage } : prev,
            );
          }
          return;
        }

        if (type === 'presentation:layout') {
          const layout = msg.layout;
          if (layout === 'auto' || layout === 'side-by-side' || layout === 'top-bottom') {
            setPresentationLayoutState(layout);
          }
          return;
        }

        if (type === 'presentation:viewport') {
          setPresentationViewportState(
            clampPresentationViewport(msg.viewport as Partial<PresentationViewport> | undefined),
          );
          return;
        }

        if (type === 'annotation:added') {
          const stroke = msg.stroke as AnnotationStroke | undefined;
          if (!stroke?.id) return;
          setAnnotations((prev) => {
            if (prev.some((s) => s.id === stroke.id)) return prev;
            return [...prev, stroke];
          });
          return;
        }

        if (type === 'annotation:removed') {
          const strokeId = msg.strokeId as string;
          if (!strokeId) return;
          setAnnotations((prev) => prev.filter((s) => s.id !== strokeId));
          return;
        }

        if (type === 'annotation:cleared') {
          const scopeKey = typeof msg.scopeKey === 'string' && msg.scopeKey ? msg.scopeKey : null;
          setAnnotations((prev) => (scopeKey ? prev.filter((s) => s.scopeKey !== scopeKey) : []));
          return;
        }

        if (type === 'chat:message') {
          const chatMsg = msg.message as ChatMessage;
          if (!chatMsg) return;
          setMessages((prev) => {
            if (prev.some((m) => m.id === chatMsg.id)) return prev;
            return [...prev, chatMsg];
          });
          return;
        }

        if (type === 'tts:audio') {
          const audioBase64 = msg.audioBase64 as string;
          const senderName = (msg.senderName as string) || 'Peserta';
          const text = (msg.text as string) || '';
          if (audioBase64) {
            onIncomingTtsNotice?.({ senderName, text });
            playUnaryWavAudio(
              audioBase64,
              ttsAudioBridgeRef.current.audioCtx,
              ttsAudioBridgeRef.current.mixerDest,
            ).catch(() => undefined);
          }
          return;
        }

        if (type === 'rtc:signal') {
          if (sfuActiveRef.current) return;
          const fromId = msg.fromId as string;
          const signal = msg.signal as {
            kind?: string;
            description?: RTCSessionDescriptionInit;
            candidate?: RTCIceCandidateInit;
            camStreamId?: string | null;
            screenStreamId?: string | null;
          };
          if (!fromId || !signal) return;

          let peerState = ensurePeerConnection(fromId);
          if (
            signal.kind === 'sdp' &&
            signal.description?.type === 'offer' &&
            (peerState.pc.connectionState === 'failed' ||
              peerState.pc.connectionState === 'closed' ||
              peerState.pc.iceConnectionState === 'failed' ||
              ((peerState.pc.connectionState === 'disconnected' ||
                peerState.pc.iceConnectionState === 'disconnected') &&
                peerState.pc.signalingState !== 'stable'))
          ) {
            closePeerConnection(fromId);
            peerState = ensurePeerConnection(fromId);
          }
          const pc = peerState.pc;
          const polite = peerId < fromId;

          if (signal.kind === 'track-meta') {
            const prevScreenId = peerState.screenStreamId;
            peerState.camStreamId = signal.camStreamId ?? null;
            peerState.screenStreamId = signal.screenStreamId ?? null;
            if (prevScreenId && !peerState.screenStreamId) {
              peerState.receivedStreams.delete(prevScreenId);
            }
            reclassifyPeerStreams(fromId);
            return;
          }

          if (signal.kind === 'sdp' && signal.description) {
            const desc = signal.description;
            const offerCollision =
              desc.type === 'offer' && (peerState.makingOffer || pc.signalingState !== 'stable');
            peerState.ignoreOffer = !polite && offerCollision;
            if (peerState.ignoreOffer) return;

            try {
              if (offerCollision && pc.signalingState !== 'stable') {
                await pc.setLocalDescription({ type: 'rollback' }).catch(() => undefined);
              }
              await pc.setRemoteDescription(desc);

              // Flush any early ICE candidates queued before remoteDescription was set
              if (peerState.pendingCandidates.length > 0) {
                const queued = peerState.pendingCandidates.splice(0);
                for (const candidate of queued) {
                  await pc.addIceCandidate(candidate).catch(() => undefined);
                }
              }

              if (desc.type === 'offer') {
                await pc.setLocalDescription();
                if (pc.localDescription) {
                  sendWs({
                    type: 'rtc:signal',
                    targetId: fromId,
                    signal: { kind: 'sdp', description: pc.localDescription },
                  });
                }
              }
            } catch {
              // ignore transient SDP race
            }
            return;
          }

          if (signal.kind === 'ice' && signal.candidate) {
            if (!pc.remoteDescription) {
              peerState.pendingCandidates.push(signal.candidate);
              return;
            }
            try {
              await pc.addIceCandidate(signal.candidate);
            } catch {
              // ignore stale candidate
            }
          }
        }
      };

      ws.onclose = () => {
        if (closedByUser) return;
        setConnectionState('disconnected');
        reconnectTimer = window.setTimeout(connect, 2000);
      };
    };

    const handleOnline = () => {
      setIsOnline(true);
      const ws = wsRef.current;
      if (!ws || ws.readyState === WebSocket.CLOSED || ws.readyState === WebSocket.CLOSING) {
        if (reconnectTimer !== null) {
          window.clearTimeout(reconnectTimer);
          reconnectTimer = null;
        }
        connect();
      }
      for (const peerState of peersRef.current.values()) {
        const cs = peerState.pc.connectionState;
        const ics = peerState.pc.iceConnectionState;
        if (cs === 'disconnected' || cs === 'failed' || ics === 'disconnected' || ics === 'failed') {
          try {
            peerState.pc.restartIce();
          } catch {
            // ignore
          }
        }
      }
    };

    const handleOffline = () => {
      setIsOnline(false);
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    connect();

    return () => {
      closedByUser = true;
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      for (const remotePeerId of Array.from(peersRef.current.keys())) {
        closePeerConnection(remotePeerId);
      }
      void disconnectLiveKit(true);
      wsRef.current?.close();
      wsRef.current = null;
    };
  }, [
    joined,
    roomId,
    roomPassword,
    peerId,
    ensurePeerConnection,
    closePeerConnection,
    reclassifyPeerStreams,
    syncLocalTracksToPeer,
    startLiveKitSession,
    disconnectLiveKit,
    rebuildLiveKitRemoteStreams,
    syncLiveKitSubscriptions,
    sendWs,
    ttsAudioBridgeRef,
    onIncomingTtsNotice,
    onRoomError,
  ]);

  const sendChatMessage = useCallback(
    (text: string, hasTts = false) => {
      sendWs({
        type: 'chat:send',
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        text,
        hasTts,
      });
    },
    [sendWs],
  );

  const shareSnapshot = useCallback(
    (dataUrl: string, title: string) => {
      sendWs({
        type: 'snapshot:share',
        id: `${Date.now()}`,
        dataUrl,
        title,
      });
    },
    [sendWs],
  );

  const clearSnapshot = useCallback(() => {
    const curSnap = sharedSnapshotRef.current;
    if (curSnap && curSnap.senderId !== peerId) return;
    sendWs({ type: 'snapshot:clear' });
  }, [peerId, sendWs]);

  const setDocumentPage = useCallback(
    (docId: string, pageIndex: number) => {
      const curDoc = sharedDocumentRef.current;
      if (!curDoc || curDoc.id !== docId || curDoc.senderId !== peerId) return;
      setSharedDocument((prev) =>
        prev && prev.id === docId ? { ...prev, currentPage: pageIndex } : prev,
      );
      setPresentationViewportState(DEFAULT_PRESENTATION_VIEWPORT);
      sendWs({
        type: 'document:page',
        docId,
        pageIndex,
      });
    },
    [peerId, sendWs],
  );

  const clearDocument = useCallback(() => {
    const curDoc = sharedDocumentRef.current;
    if (curDoc && curDoc.senderId !== peerId) return;
    setSharedDocument(null);
    setPresentationLayoutState('auto');
    setPresentationViewportState(DEFAULT_PRESENTATION_VIEWPORT);
    setAnnotations((prev) => prev.filter((s) => !s.scopeKey.startsWith('doc:')));
    sendWs({ type: 'document:clear' });
  }, [peerId, sendWs]);

  const setPresentationLayout = useCallback(
    (layout: PresentationLayoutMode) => {
      setPresentationLayoutState(layout);
      sendWs({
        type: 'presentation:layout',
        layout,
      });
    },
    [sendWs],
  );

  const setPresentationViewport = useCallback(
    (rawViewport: Partial<PresentationViewport>, immediate = false) => {
      const clamped = clampPresentationViewport(rawViewport);
      setPresentationViewportState(clamped);

      const now = Date.now();
      const elapsed = now - lastViewportSentAtRef.current;

      if (immediate || clamped.scale === 1 || elapsed >= 50) {
        if (viewportFlushTimerRef.current !== null) {
          window.clearTimeout(viewportFlushTimerRef.current);
          viewportFlushTimerRef.current = null;
        }
        pendingViewportRef.current = null;
        lastViewportSentAtRef.current = now;
        sendWs({
          type: 'presentation:viewport',
          viewport: clamped,
        });
      } else {
        pendingViewportRef.current = clamped;
        if (viewportFlushTimerRef.current === null) {
          viewportFlushTimerRef.current = window.setTimeout(() => {
            viewportFlushTimerRef.current = null;
            const queued = pendingViewportRef.current;
            pendingViewportRef.current = null;
            if (queued) {
              lastViewportSentAtRef.current = Date.now();
              sendWs({
                type: 'presentation:viewport',
                viewport: queued,
              });
            }
          }, 50 - elapsed);
        }
      }
    },
    [sendWs],
  );

  useEffect(() => {
    return () => {
      if (viewportFlushTimerRef.current !== null) {
        window.clearTimeout(viewportFlushTimerRef.current);
      }
    };
  }, []);

  const addAnnotationStroke = useCallback(
    (stroke: AnnotationStroke) => {
      setAnnotations((prev) => {
        if (prev.some((s) => s.id === stroke.id)) return prev;
        return [...prev, stroke];
      });
      sendWs({
        type: 'annotation:add',
        stroke,
      });
    },
    [sendWs],
  );

  const removeAnnotationStroke = useCallback(
    (strokeId: string) => {
      setAnnotations((prev) => prev.filter((s) => s.id !== strokeId));
      sendWs({
        type: 'annotation:remove',
        strokeId,
      });
    },
    [sendWs],
  );

  const clearAnnotations = useCallback(
    (scopeKey?: string | null) => {
      setAnnotations((prev) => (scopeKey ? prev.filter((s) => s.scopeKey !== scopeKey) : []));
      sendWs({
        type: 'annotation:clear',
        scopeKey: scopeKey ?? null,
      });
    },
    [sendWs],
  );

  const broadcastTtsAudio = useCallback(
    (audioBase64: string, text: string) => {
      sendWs({
        type: 'tts:broadcast',
        audioBase64,
        text,
      });
    },
    [sendWs],
  );

  const sendScreenRelayFrame = useCallback(
    (payload: { dataUrl: string; width: number; height: number; fpsMode: 'static' | 'motion' }): boolean => {
      const ws = wsRef.current;
      if (!ws || ws.readyState !== WebSocket.OPEN || ws.bufferedAmount > 1_500_000) {
        return false;
      }
      ws.send(
        JSON.stringify({
          type: 'screen:relay-frame',
          ...payload,
        }),
      );
      return true;
    },
    [],
  );

  const stopScreenRelay = useCallback(() => {
    setRelayedScreen((prev) => (prev?.senderId === peerId ? null : prev));
    sendWs({ type: 'screen:relay-stop' });
  }, [peerId, sendWs]);

  const updateVisiblePeers = useCallback(
    (visibleIds: string[]) => {
      const normalized = Array.from(new Set(visibleIds.filter((id) => id && id !== peerId))).sort();
      latestVisibleIdsRef.current = normalized;
      if (sfuActiveRef.current) {
        syncLiveKitSubscriptions();
      }
      const key = normalized.join(',');
      if (key === lastVisibleKeyRef.current) return;
      lastVisibleKeyRef.current = key;
      sendWs({
        type: 'rtc:visible-peers',
        visibleIds: normalized,
      });
    },
    [peerId, sendWs, syncLiveKitSubscriptions],
  );

  const signalUnstable =
    localNetworkQuality !== 'good' ||
    connectionState === 'disconnected' ||
    hasUnstablePeer ||
    !isOnline;

  return {
    participants,
    relayedScreen,
    sharedSnapshot,
    sharedDocument,
    setSharedDocument,
    presentationLayout,
    presentationViewport,
    setPresentationLayout,
    setPresentationViewport,
    annotations,
    messages,
    connectionState,
    signalUnstable,
    localNetworkQuality,
    worstRoomQuality,
    screenQualityTier,
    roomHasPassword,
    remoteStreams,
    remoteScreenStreams,
    peerConnectionStates,
    screenRevision,
    mediaTransport: (sfuActive ? 'livekit' : 'p2p-mesh') as 'livekit' | 'p2p-mesh',
    sendChatMessage,
    shareSnapshot,
    clearSnapshot,
    setDocumentPage,
    clearDocument,
    addAnnotationStroke,
    removeAnnotationStroke,
    clearAnnotations,
    broadcastTtsAudio,
    sendScreenRelayFrame,
    stopScreenRelay,
    updateVisiblePeers,
  };
}
