import React, { useEffect, useState } from 'react';
import { X, Shield, Eye, Users, RefreshCw, Activity, Server, Cpu, Sparkles, CheckCircle2, Globe, ArrowRight, Save } from 'lucide-react';
import type { DomainTransitionConfig, MeetingRecord } from '../types';
import {
  DEFAULT_DOMAIN_TRANSITION,
  fetchAllActiveMeetings,
  fetchDomainTransitionConfig,
  saveDomainTransitionConfig,
} from '../firebase';
import type { DomainTransitionPreviewMode } from './DomainTransitionOverlay';

interface AdminModalProps {
  open: boolean;
  onClose: () => void;
  onSpectateRoom: (roomCode: string, passcode?: string) => void;
  onTransitionSaved?: (config: DomainTransitionConfig) => void;
  onPreviewTransition?: (mode: DomainTransitionPreviewMode, draftConfig: DomainTransitionConfig) => void;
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

export const AdminModal: React.FC<AdminModalProps> = ({
  open,
  onClose,
  onSpectateRoom,
  onTransitionSaved,
  onPreviewTransition,
}) => {
  const [meetings, setMeetings] = useState<MeetingRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [bandwidthMbps, setBandwidthMbps] = useState(0.25);
  const [serverStats, setServerStats] = useState<ServerStatsData | null>(null);
  const [transitionConfig, setTransitionConfig] = useState<DomainTransitionConfig>(DEFAULT_DOMAIN_TRANSITION);
  const [transitionSaving, setTransitionSaving] = useState(false);
  const [transitionFeedback, setTransitionFeedback] = useState<string | null>(null);

  const loadAll = async (quiet = false) => {
    if (!quiet) setLoading(true);
    setError(null);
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
        const res = await fetch('/api/admin/active-rooms');
        if (res.ok) {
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

      const dbList = await fetchAllActiveMeetings();
      const mergedMap = new Map<string, MeetingRecord>();

      for (const m of dbList) {
        mergedMap.set(m.roomCode, m);
      }

      for (const lr of liveServerRooms) {
        const existing = mergedMap.get(lr.roomCode);
        mergedMap.set(lr.roomCode, {
          ...(existing || {}),
          id: existing?.id || lr.id,
          ownerId: existing?.ownerId || 'live-server',
          roomCode: lr.roomCode,
          title: existing?.title || `Ruang ${lr.roomCode}`,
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
        setError(err instanceof Error ? err.message : 'Gagal memuat daftar rapat.');
      }
    } finally {
      if (!quiet) setLoading(false);
    }
  };

  useEffect(() => {
    if (open) {
      void loadAll();
      void fetchDomainTransitionConfig().then((cfg) => {
        if (cfg) setTransitionConfig(cfg);
      });
    }
  }, [open]);

  const handleSaveTransition = async () => {
    setTransitionSaving(true);
    setTransitionFeedback(null);
    try {
      const saved = await saveDomainTransitionConfig({
        ...transitionConfig,
        startedAt: transitionConfig.enabled ? transitionConfig.startedAt || Date.now() : Date.now(),
      });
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

  // Poll server for live real-time bandwidth & active sockets every 3 seconds while open
  useEffect(() => {
    if (!open) return;
    const timer = window.setInterval(() => {
      void loadAll(true);
    }, 3500);
    return () => window.clearInterval(timer);
  }, [open]);

  if (!open) return null;

  const activeMeetings = meetings.filter((m) => m.status === 'active');
  const totalParticipants = activeMeetings.reduce((acc, m) => acc + (m.participantCount || 1), 0);

  const maxGbps = 1.0;
  const maxMbps = 1000;
  const currentGbps = Math.round((bandwidthMbps / 1000) * 1000) / 1000;
  // Calculate usage percent with one decimal precision (e.g. 0.1% or 0.4%)
  const usagePercent = Math.min(100, Math.max(0.1, Math.round((bandwidthMbps / maxMbps) * 1000) / 10));

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/45 backdrop-blur-xs flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      onClick={onClose}
    >
      <div
        className="w-full max-w-2xl max-h-[90dvh] overflow-y-auto rounded-2xl bg-white border border-slate-200 shadow-2xl flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="sticky top-0 z-10 px-5 py-4 border-b border-slate-200 bg-white flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-violet-50 border border-violet-200 flex items-center justify-center text-[#6D5CE7]">
              <Shield className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-slate-900">Dashboard Admin & Kapasitas Server</h2>
              <p className="text-[11px] text-slate-500">
                Monitor real-time penggunaan bandwidth server, ruangan aktif, dan pantau rapat (spectate).
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void loadAll()}
              disabled={loading}
              title="Muat ulang"
              className="w-7 h-7 rounded-md text-slate-500 hover:text-slate-900 hover:bg-slate-100 flex items-center justify-center transition-colors cursor-pointer disabled:opacity-40"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Tutup"
              className="w-7 h-7 rounded-md text-slate-400 hover:text-slate-800 hover:bg-slate-100 flex items-center justify-center transition-colors cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="p-5 space-y-4">
          {/* Server Capacity & Real-Time Bandwidth Monitor Card */}
          <div className="rounded-xl bg-gradient-to-br from-slate-900 via-slate-800 to-violet-950 text-white p-4 shadow-lg space-y-3">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <Server className="w-4 h-4 text-[#34D399]" />
                <span className="text-xs font-semibold tracking-wide">Kapasitas & Bandwidth Server (Real-Time)</span>
              </div>
              <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-[#10B981]/20 border border-[#10B981]/40 text-[10px] font-semibold text-[#34D399]">
                <span className="w-1.5 h-1.5 rounded-full bg-[#10B981] animate-ping" />
                <span>Optimal / Stabil</span>
              </span>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 pt-1">
              <div className="bg-white/10 rounded-lg p-2.5 backdrop-blur-xs border border-white/10 space-y-0.5">
                <p className="text-[10px] text-slate-300 font-medium flex items-center gap-1">
                  <Activity className="w-3 h-3 text-teal-400" /> Terpakai Saat Ini
                </p>
                <p className="text-base font-bold text-white tabular-nums">
                  {bandwidthMbps >= 1000 ? `${(bandwidthMbps / 1000).toFixed(2)} Gbps` : `${bandwidthMbps} Mbps`}
                </p>
              </div>

              <div className="bg-white/10 rounded-lg p-2.5 backdrop-blur-xs border border-white/10 space-y-0.5">
                <p className="text-[10px] text-slate-300 font-medium flex items-center gap-1">
                  <Cpu className="w-3 h-3 text-violet-400" /> Batas Maksimal
                </p>
                <p className="text-base font-bold text-white tabular-nums">1.0 Gbps (1000 Mbps)</p>
              </div>

              <div className="bg-white/10 rounded-lg p-2.5 backdrop-blur-xs border border-white/10 space-y-0.5 col-span-2 sm:col-span-1">
                <p className="text-[10px] text-slate-300 font-medium">Beban Kapasitas</p>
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
            </div>
          </div>

          {/* Architecture & Capacity Assurance Card */}
          <div className="rounded-xl border border-teal-200/90 bg-teal-50/60 p-3.5 space-y-2 text-xs text-slate-700">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-2 font-semibold text-teal-900">
                <Sparkles className="w-4 h-4 text-[#0D9488]" />
                <span>Arsitektur WebRTC P2P: Ringan & Bebas Overload</span>
              </div>
              <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-[#0D9488] bg-teal-100 px-2 py-0.5 rounded-full">
                <CheckCircle2 className="w-3 h-3" />
                <span>Kapasitas 1.0 Gbps Sangat Longgar</span>
              </span>
            </div>
            <p className="text-[11px] leading-relaxed text-slate-600">
              Aliran video kamera, audio, dan share screen mengalir <strong>langsung antar browser pengguna (P2P Mesh)</strong> tanpa melewati server. Server hosting hanya bertugas sebagai fasilitator sinyal teks (signaling) yang sangat kecil (~0.1 – 0.5 Mbps per ruangan).
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 pt-1 border-t border-teal-200/60 text-[11px]">
              <div className="flex items-center gap-1.5 text-slate-700">
                <span className="w-1.5 h-1.5 rounded-full bg-teal-500 shrink-0" />
                <span><strong>Video & Audio:</strong> P2P langsung antar browser</span>
              </div>
              <div className="flex items-center gap-1.5 text-slate-700">
                <span className="w-1.5 h-1.5 rounded-full bg-violet-500 shrink-0" />
                <span><strong>Trafik Server:</strong> Hanya sinyal teks ({bandwidthMbps} Mbps)</span>
              </div>
              <div className="flex items-center gap-1.5 text-slate-700">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 shrink-0" />
                <span><strong>Daya Tampung:</strong> Ratusan ruang simultan</span>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div className="rounded-xl bg-slate-50 border border-slate-200 p-3 space-y-1">
              <p className="text-[11px] font-medium text-slate-500">Ruangan Aktif</p>
              <p className="text-lg font-bold text-slate-900 tabular-nums">{activeMeetings.length}</p>
            </div>
            <div className="rounded-xl bg-teal-50/70 border border-teal-200 p-3 space-y-1">
              <p className="text-[11px] font-medium text-teal-700">Total Peserta Online</p>
              <p className="text-lg font-bold text-[#0D9488] tabular-nums">{totalParticipants}</p>
            </div>
            <div className="rounded-xl bg-violet-50/70 border border-violet-200 p-3 space-y-1">
              <p className="text-[11px] font-medium text-violet-700">Pengguna Aktif</p>
              <p className="text-lg font-bold text-[#6D5CE7] tabular-nums">{Math.max(totalParticipants, activeMeetings.length)}</p>
            </div>
            <div className="rounded-xl bg-amber-50/70 border border-amber-200 p-3 space-y-1">
              <p className="text-[11px] font-medium text-amber-700">Total Riwayat Rapat</p>
              <p className="text-lg font-bold text-amber-800 tabular-nums">{meetings.length}</p>
            </div>
          </div>

          {/* Domain Transition Settings Card (RapatOnline -> Zii You!) */}
          <div className="rounded-xl border border-violet-200 bg-violet-50/40 p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Globe className="w-4 h-4 text-[#6D5CE7]" />
                <div>
                  <h3 className="text-xs font-semibold text-slate-900">
                    Transisi Domain ({transitionConfig.oldBrandName} <ArrowRight className="inline w-3 h-3 text-slate-400" /> {transitionConfig.newBrandName})
                  </h3>
                  <p className="text-[11px] text-slate-500">
                    Aktifkan saat domain baru sudah terhubung agar pengguna lama pelan-pelan pindah.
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
                      ? 'bg-[#10B981]/15 text-[#0D9488]'
                      : 'bg-slate-200 text-slate-600'
                  }`}
                >
                  {transitionConfig.enabled ? 'Aktif' : 'Nonaktif'}
                </span>
              </label>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              <div className="space-y-1 sm:col-span-2">
                <label className="block text-[11px] font-medium text-slate-600">
                  Alamat Domain Baru (tanpa https://)
                </label>
                <input
                  type="text"
                  value={transitionConfig.newDomain}
                  onChange={(e) => setTransitionConfig((prev) => ({ ...prev, newDomain: e.target.value }))}
                  placeholder="ziiyou.com"
                  className="w-full h-9 px-3 rounded-lg bg-white border border-slate-200 text-xs font-mono text-slate-800 focus:outline-none focus:border-[#6D5CE7]"
                />
              </div>
              <div className="space-y-1">
                <label className="block text-[11px] font-medium text-slate-600">
                  Masa Transisi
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
                          : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      {days} Hari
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
                      className="h-7 px-2.5 rounded-lg bg-white hover:bg-slate-50 border border-slate-200 text-[11px] font-medium text-slate-700 cursor-pointer"
                    >
                      Preview Banner ({transitionConfig.durationDays} Hari)
                    </button>
                    <button
                      type="button"
                      onClick={() => onPreviewTransition('moved', transitionConfig)}
                      className="h-7 px-2.5 rounded-lg bg-white hover:bg-slate-50 border border-slate-200 text-[11px] font-medium text-slate-700 cursor-pointer"
                    >
                      Preview Halaman Pindah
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
                <span>{transitionSaving ? 'Menyimpan...' : 'Simpan Transisi'}</span>
              </button>
            </div>

            {transitionFeedback && (
              <p className="text-[11px] font-medium text-[#0D9488] bg-teal-50 border border-teal-200 rounded-lg px-2.5 py-1.5">
                {transitionFeedback}
              </p>
            )}
          </div>

          {error && (
            <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">
              {error}
            </div>
          )}

          <div className="space-y-2.5">
            <h3 className="text-xs font-semibold text-slate-700">Daftar Ruangan Rapat</h3>
            {meetings.length === 0 && !loading ? (
              <div className="py-12 text-center text-xs text-slate-500">
                Belum ada data rapat tersimpan di database.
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
                          isActive ? 'bg-teal-50/40 border-teal-200 shadow-xs' : 'bg-slate-50 border-slate-200'
                        }`}
                      >
                        <div className="space-y-1 min-w-0">
                          <div className="flex items-center gap-2">
                            <span
                              className={`w-2 h-2 rounded-full shrink-0 ${
                                isActive ? 'bg-[#10B981] animate-pulse' : 'bg-slate-400'
                              }`}
                            />
                            <p className="text-xs font-semibold text-slate-900 truncate">{m.title}</p>
                            <span
                              className={`text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full ${
                                isActive ? 'bg-[#10B981]/15 text-[#0D9488]' : 'bg-slate-200 text-slate-600'
                              }`}
                            >
                              {isActive ? '● Live Aktif' : m.status}
                            </span>
                          </div>
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-500">
                          <span>
                            Kode: <strong className="font-mono text-slate-800">{m.roomCode}</strong>
                          </span>
                          <span className="inline-flex items-center gap-1">
                            <Users className="w-3 h-3 text-[#6D5CE7]" />
                            <strong className="text-slate-800 tabular-nums">{m.participantCount}</strong> peserta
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
                            <span>Pantau / Spectate</span>
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        <div className="px-5 py-3 border-t border-slate-200 bg-slate-50 flex items-center justify-between">
          <p className="text-[11px] text-slate-500">
            Monitor real-time kapasitas server dan bandwidth aktif.
          </p>
          <button
            type="button"
            onClick={onClose}
            className="h-8 px-4 rounded-lg bg-white hover:bg-slate-100 border border-slate-200 text-xs font-semibold text-slate-700 transition-colors cursor-pointer"
          >
            Tutup
          </button>
        </div>
      </div>
    </div>
  );
};
