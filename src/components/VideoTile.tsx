import React, { useEffect, useRef } from 'react';
import { MicOff, Pin, PinOff, Monitor, Hand } from 'lucide-react';
import { useAudioLevel } from '../hooks/useAudioLevel';
import { getInitials } from '../utils/audio';

import type { CameraAspectRatio, NetworkQualityLevel } from '../types';
import { type AppLang, tr } from '../utils/i18n';

interface VideoTileProps {
  name: string;
  stream: MediaStream | null;
  camOn: boolean;
  micOn: boolean;
  screenSharing?: boolean;
  handRaised?: boolean;
  networkQuality?: NetworkQualityLevel;
  isLocal?: boolean;
  mirrorSelfView?: boolean;
  forcedAspect?: CameraAspectRatio;
  pinned?: boolean;
  onTogglePin?: () => void;
  compact?: boolean;
  mediaRevision?: number;
  audioOutputId?: string;
  iceConnectionState?: RTCIceConnectionState;
  raiseNameTag?: boolean;
  muteVideoAudio?: boolean;
  lang?: AppLang;
}

export const VideoTile: React.FC<VideoTileProps> = ({
  name,
  stream,
  camOn,
  micOn,
  screenSharing = false,
  handRaised = false,
  networkQuality = 'good',
  isLocal = false,
  mirrorSelfView = true,
  forcedAspect,
  pinned = false,
  onTogglePin,
  compact = false,
  mediaRevision = 0,
  audioOutputId = '',
  iceConnectionState,
  raiseNameTag = false,
  muteVideoAudio = false,
  lang = 'id',
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [trackRevision, setTrackRevision] = React.useState(0);
  const audioLevel = useAudioLevel(stream, micOn, mediaRevision);
  const isSpeaking = micOn && audioLevel > 0.14;

  const hasLiveVideo =
    Boolean(stream) &&
    (isLocal ? camOn : (camOn || Boolean(stream?.getVideoTracks().some((t) => t.readyState === 'live' && t.enabled)))) &&
    Boolean(stream?.getVideoTracks().some((t) => t.readyState === 'live' && t.enabled));

  useEffect(() => {
    if (!stream) return;
    const bump = () => setTrackRevision((n) => n + 1);

    const attachedTracks = new Set<MediaStreamTrack>();
    const bindTracks = () => {
      for (const track of stream.getTracks()) {
        if (attachedTracks.has(track)) continue;
        attachedTracks.add(track);
        track.addEventListener('unmute', bump);
        track.addEventListener('mute', bump);
        track.addEventListener('ended', bump);
      }
    };
    bindTracks();

    const onAddTrack = () => {
      bindTracks();
      bump();
    };
    const onRemoveTrack = () => bump();

    stream.addEventListener('addtrack', onAddTrack);
    stream.addEventListener('removetrack', onRemoveTrack);
    return () => {
      stream.removeEventListener('addtrack', onAddTrack);
      stream.removeEventListener('removetrack', onRemoveTrack);
      for (const track of attachedTracks) {
        track.removeEventListener('unmute', bump);
        track.removeEventListener('mute', bump);
        track.removeEventListener('ended', bump);
      }
    };
  }, [stream]);

  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    let cleanupUnlock: (() => void) | null = null;
    if (stream) {
      if (el.srcObject !== stream) {
        el.srcObject = stream;
      }
      if (el.paused || (hasLiveVideo && el.videoWidth === 0)) {
        el.play().catch(() => {
          const retryPlay = () => {
            window.removeEventListener('pointerdown', retryPlay);
            window.removeEventListener('keydown', retryPlay);
            if (videoRef.current === el && el.srcObject) {
              void el.play().catch(() => undefined);
            }
          };
          window.addEventListener('pointerdown', retryPlay, { passive: true });
          window.addEventListener('keydown', retryPlay, { passive: true });
          cleanupUnlock = () => {
            window.removeEventListener('pointerdown', retryPlay);
            window.removeEventListener('keydown', retryPlay);
          };
        });
      }
    } else {
      el.srcObject = null;
    }
    return () => {
      cleanupUnlock?.();
    };
  }, [stream, camOn, hasLiveVideo, mediaRevision, trackRevision, forcedAspect]);

  useEffect(() => {
    const el = videoRef.current as (HTMLVideoElement & { setSinkId?: (id: string) => Promise<void> }) | null;
    if (!el || isLocal || typeof el.setSinkId !== 'function') return;
    el.setSinkId(audioOutputId || '').catch(() => undefined);
  }, [audioOutputId, isLocal, stream, hasLiveVideo, forcedAspect]);

  return (
    <div
      className={`group relative w-full h-full min-h-0 overflow-hidden rounded-xl shadow-xs transition-shadow duration-150 ${
        hasLiveVideo ? 'bg-black' : 'bg-white dark:bg-zinc-900'
      } ${
        isSpeaking
          ? 'ring-2 ring-[#10B981] border border-[#10B981]'
          : 'border border-slate-200 dark:border-zinc-800'
      }`}
    >
      {/* Keep video element mounted so remote audio plays even when camera is off */}
      {forcedAspect === '4:3' && hasLiveVideo ? (
        <div className="w-full h-full flex items-center justify-center bg-black overflow-hidden">
          <div className="h-full max-w-full aspect-[4/3] overflow-hidden flex items-center justify-center">
            <video
              ref={videoRef}
              autoPlay
              playsInline
              muted={isLocal || muteVideoAudio}
              className={`w-full h-full object-cover ${isLocal && mirrorSelfView ? 'scale-x-[-1]' : ''}`}
            />
          </div>
        </div>
      ) : (
        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted={isLocal || muteVideoAudio}
          className={`w-full h-full object-contain ${isLocal && mirrorSelfView ? 'scale-x-[-1]' : ''} ${
            hasLiveVideo ? 'opacity-100' : 'opacity-0 pointer-events-none absolute inset-0'
          }`}
        />
      )}

      {!hasLiveVideo && (
        <div className="w-full h-full flex flex-col items-center justify-center gap-2 p-2 bg-gradient-to-br from-white via-[#F8FAFC] to-violet-50/50 dark:from-zinc-900 dark:via-zinc-900 dark:to-zinc-800">
          <div
            className={`rounded-2xl bg-gradient-to-br from-[#5B6CF9] via-[#7C5CFA] to-[#2BB8B3] shadow-sm flex items-center justify-center font-semibold text-white ${
              compact
                ? 'w-9 h-9 sm:w-11 sm:h-11 text-xs sm:text-sm'
                : 'w-12 h-12 sm:w-16 sm:h-16 lg:w-20 lg:h-20 text-base sm:text-xl lg:text-2xl'
            }`}
          >
            {getInitials(name)}
          </div>
          {!isLocal && camOn && !compact && (
            <div className="text-center px-2 max-w-full">
              {iceConnectionState === 'failed' ? (
                <span className="inline-block text-[10px] sm:text-[11px] text-amber-700 dark:text-amber-300 font-medium bg-amber-50 dark:bg-amber-950/60 px-2 py-0.5 rounded-full border border-amber-200 dark:border-amber-800 shadow-xs">
                  {tr(lang, 'Koneksi P2P terkendala (Perlu relay TURN)', 'P2P connection issue (TURN relay needed)')}
                </span>
              ) : iceConnectionState === 'disconnected' ? (
                <span className="inline-block text-[10px] sm:text-[11px] text-amber-700 dark:text-amber-300 font-medium bg-amber-50/80 dark:bg-amber-950/50 px-2 py-0.5 rounded-full border border-amber-200 dark:border-amber-800">
                  {tr(lang, 'Koneksi terputus (Menghubungkan ulang...)', 'Disconnected (Reconnecting...)')}
                </span>
              ) : iceConnectionState === 'checking' || iceConnectionState === 'new' ? (
                <span className="inline-block text-[10px] sm:text-[11px] text-slate-500 dark:text-zinc-400 font-medium animate-pulse">
                  {tr(lang, 'Menghubungkan video WebRTC...', 'Connecting WebRTC video...')}
                </span>
              ) : (
                <span className="inline-block text-[10px] sm:text-[11px] text-slate-400 dark:text-zinc-500 font-normal">
                  {tr(lang, 'Kamera aktif', 'Camera on')}
                </span>
              )}
            </div>
          )}
        </div>
      )}

      {/* Top-left Raise Hand badge */}
      {handRaised && (
        <div
          className={`absolute rounded-md bg-amber-500/95 text-white font-semibold inline-flex items-center gap-1 shadow-xs ${
            compact
              ? 'top-1 left-1 px-1.5 py-0.5 text-[10px]'
              : 'top-2 left-2 px-2 py-0.5 text-[11px]'
          }`}
          title={tr(lang, 'Mengangkat tangan', 'Hand raised')}
        >
          <Hand className={compact ? 'w-3 h-3 shrink-0' : 'w-3.5 h-3.5 shrink-0'} />
          {!compact && <span>{tr(lang, 'Angkat Tangan', 'Hand Raised')}</span>}
        </div>
      )}

      {/* Top-right hover Pin button */}
      {onTogglePin && (
        <button
          type="button"
          onClick={onTogglePin}
          aria-label={pinned ? tr(lang, 'Lepas sematan video', 'Unpin video') : tr(lang, 'Sematkan video', 'Pin video')}
          className="absolute top-2 right-2 h-7 px-2 rounded-md bg-slate-900/75 hover:bg-slate-900/90 text-xs text-white inline-flex items-center gap-1 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 transition-opacity cursor-pointer"
        >
          {pinned ? <PinOff className="w-3.5 h-3.5" /> : <Pin className="w-3.5 h-3.5" />}
          <span>{pinned ? tr(lang, 'Lepas', 'Unpin') : 'Pin'}</span>
        </button>
      )}

      {/* Bottom-left translucent name tag with inline mute, signal bars & share icons */}
      <div
        className={`absolute rounded-md bg-slate-900/75 flex items-center gap-1 font-medium text-white ${
          compact
            ? 'left-1 bottom-1 max-w-[calc(100%-0.5rem)] px-1.5 py-0.5 text-[10px] sm:text-xs'
            : raiseNameTag
              ? 'left-2 bottom-[78px] sm:bottom-[92px] xl:bottom-3 short-landscape:bottom-12 max-w-[calc(100%-1rem)] px-2 py-1 text-xs gap-1.5'
              : 'left-2 bottom-2 max-w-[calc(100%-1rem)] px-2 py-1 text-xs gap-1.5'
        }`}
      >
        {!micOn && <MicOff className="w-3 h-3 sm:w-3.5 sm:h-3.5 text-[#EF4444] shrink-0" />}
        <span className="truncate">
          {name}
          {isLocal ? tr(lang, ' (Anda)', ' (You)') : ''}
        </span>
        {(() => {
          const level = networkQuality === 'very-low' ? 1 : networkQuality === 'low' ? 2 : 3;
          const activeColor =
            level === 1 ? 'bg-[#EF4444]' : level === 2 ? 'bg-amber-400' : 'bg-[#34D399]';
          const label =
            level === 1
              ? tr(lang, 'Sinyal lemah', 'Weak signal')
              : level === 2
                ? tr(lang, 'Sinyal kurang stabil', 'Unstable signal')
                : tr(lang, 'Sinyal stabil', 'Strong signal');
          return (
            <span
              className="inline-flex items-end gap-[1.5px] shrink-0 ml-0.5"
              title={label}
              aria-label={label}
            >
              <span
                className={`w-[2px] rounded-[0.5px] ${compact ? 'h-[4px]' : 'h-[5px]'} ${activeColor}`}
              />
              <span
                className={`w-[2px] rounded-[0.5px] ${compact ? 'h-[6.5px]' : 'h-[8px]'} ${
                  level >= 2 ? activeColor : 'bg-white/25'
                }`}
              />
              <span
                className={`w-[2px] rounded-[0.5px] ${compact ? 'h-[9px]' : 'h-[11px]'} ${
                  level >= 3 ? activeColor : 'bg-white/25'
                }`}
              />
            </span>
          );
        })()}
        {screenSharing && (
          <Monitor className="w-3 h-3 sm:w-3.5 sm:h-3.5 text-[#34D399] shrink-0" aria-label={tr(lang, 'Sedang berbagi layar', 'Sharing screen')} />
        )}
      </div>
    </div>
  );
};
