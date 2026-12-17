import React, { useState } from 'react';
import {
  X,
  Users,
  MessageSquare,
  Film,
  FileText,
  Send,
  Volume2,
  Mic,
  MicOff,
  Video,
  VideoOff,
  Download,
  Trash2,
  Copy,
  Check,
  Loader2,
  LogIn,
  Hand,
} from 'lucide-react';
import type {
  ChatMessage,
  MeetingNote,
  Participant,
  RecordedClip,
  SidePanelTab,
  TtsVoiceName,
} from '../types';
import { formatBytes, formatDuration, getInitials } from '../utils/audio';
import { buildInviteUrl, formatInviteMessage } from '../utils/invite';
import { getActiveBrandName } from './ZiiYouLogo';

interface SidePanelProps {
  activeTab: SidePanelTab;
  onClose: () => void;
  onSelectTab: (tab: SidePanelTab) => void;
  roomCode: string;
  meetingTitle?: string;
  scheduledAt?: number;
  roomPassword?: string;
  participants: Participant[];
  localPeerId: string;
  messages: ChatMessage[];
  onSendMessage: (text: string) => void;
  onSpeakTts: (params: {
    text: string;
    voiceName: TtsVoiceName;
    mode: 'single' | 'dialogue';
    style: string;
  }) => Promise<void>;
  ttsLoading: boolean;
  ttsError: string | null;
  recordings: RecordedClip[];
  onDeleteRecording: (id: string) => void;
  isSignedIn: boolean;
  hasActiveMeetingDoc: boolean;
  notes: MeetingNote[];
  notesLoading: boolean;
  onAddNote: (content: string) => Promise<void>;
  onDeleteNote: (noteId: string) => Promise<void>;
  onSignIn: () => void;
}

const VOICE_OPTIONS: Array<{ value: TtsVoiceName; label: string }> = [
  { value: 'Kore', label: 'Kore (Jernih)' },
  { value: 'Puck', label: 'Puck (Cerah)' },
  { value: 'Charon', label: 'Charon (Tenang)' },
  { value: 'Fenrir', label: 'Fenrir (Tegas)' },
  { value: 'Zephyr', label: 'Zephyr (Hangat)' },
];

export const SidePanel: React.FC<SidePanelProps> = ({
  activeTab,
  onClose,
  onSelectTab,
  roomCode,
  meetingTitle,
  scheduledAt,
  roomPassword,
  participants,
  localPeerId,
  messages,
  onSendMessage,
  onSpeakTts,
  ttsLoading,
  ttsError,
  recordings,
  onDeleteRecording,
  isSignedIn,
  hasActiveMeetingDoc,
  notes,
  notesLoading,
  onAddNote,
  onDeleteNote,
  onSignIn,
}) => {
  const [draft, setDraft] = useState('');
  const [noteDraft, setNoteDraft] = useState('');
  const [noteBusy, setNoteBusy] = useState(false);
  const [noteError, setNoteError] = useState<string | null>(null);
  const [voiceName, setVoiceName] = useState<TtsVoiceName>('Kore');
  const [ttsMode, setTtsMode] = useState<'single' | 'dialogue'>('single');
  const [ttsStyle, setTtsStyle] = useState('');
  const [copiedInvite, setCopiedInvite] = useState(false);
  const [logoCheckedById, setLogoCheckedById] = useState<Record<string, boolean>>({});

  if (activeTab === 'none') return null;

  const handleCopyLink = async () => {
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
      setCopiedInvite(true);
      setTimeout(() => setCopiedInvite(false), 2000);
    } catch {
      // ignore
    }
  };

  const handleSendText = (e: React.FormEvent) => {
    e.preventDefault();
    const text = draft.trim();
    if (!text) return;
    onSendMessage(text);
    setDraft('');
  };

  const handleSpeak = async () => {
    const text = draft.trim();
    if (!text || ttsLoading) return;
    await onSpeakTts({
      text,
      voiceName,
      mode: ttsMode,
      style: ttsStyle,
    });
    setDraft('');
  };

  const handleSaveNote = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = noteDraft.trim();
    if (!clean || noteBusy) return;
    setNoteError(null);
    setNoteBusy(true);
    try {
      await onAddNote(clean);
      setNoteDraft('');
    } catch (err) {
      setNoteError(err instanceof Error ? err.message : 'Gagal menyimpan catatan. Periksa koneksi Anda.');
    } finally {
      setNoteBusy(false);
    }
  };

  const handleRemoveNote = async (noteId: string) => {
    setNoteError(null);
    try {
      await onDeleteNote(noteId);
    } catch (err) {
      setNoteError(err instanceof Error ? err.message : 'Gagal menghapus catatan.');
    }
  };

  const tabTitles: Record<Exclude<SidePanelTab, 'none'>, string> = {
    participants: `Peserta (${participants.length})`,
    chat: 'Obrolan Rapat',
    notes: 'Catatan Rapat',
    recordings: `Rekaman (${recordings.length})`,
  };

  return (
    <aside className="fixed inset-y-0 right-0 z-30 w-[min(92vw,340px)] sm:static sm:w-[350px] lg:w-[360px] shrink-0 bg-white border-l border-slate-200 flex flex-col h-full shadow-2xl sm:shadow-none">
      {/* Side Panel Header */}
      <div className="px-4 pt-3 pb-2.5 border-b border-slate-200 space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-slate-900">{tabTitles[activeTab]}</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Tutup panel"
            className="w-7 h-7 rounded-md text-slate-500 hover:text-slate-900 hover:bg-slate-100 flex items-center justify-center transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="grid grid-cols-4 gap-1 p-1 bg-slate-100 rounded-lg border border-slate-200">
          <button
            type="button"
            onClick={() => onSelectTab('participants')}
            className={`py-1.5 rounded-md text-[11px] font-medium inline-flex items-center justify-center gap-1 transition-colors cursor-pointer whitespace-nowrap ${
              activeTab === 'participants'
                ? 'bg-white text-[#6D5CE7] shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Users className="w-3.5 h-3.5" />
            <span>Peserta</span>
          </button>

          <button
            type="button"
            onClick={() => onSelectTab('chat')}
            className={`py-1.5 rounded-md text-[11px] font-medium inline-flex items-center justify-center gap-1 transition-colors cursor-pointer whitespace-nowrap ${
              activeTab === 'chat'
                ? 'bg-white text-[#6D5CE7] shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <MessageSquare className="w-3.5 h-3.5" />
            <span>Obrolan</span>
          </button>

          <button
            type="button"
            onClick={() => onSelectTab('notes')}
            className={`py-1.5 rounded-md text-[11px] font-medium inline-flex items-center justify-center gap-1 transition-colors cursor-pointer whitespace-nowrap ${
              activeTab === 'notes'
                ? 'bg-white text-[#6D5CE7] shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <FileText className="w-3.5 h-3.5" />
            <span>Catatan</span>
          </button>

          <button
            type="button"
            onClick={() => onSelectTab('recordings')}
            className={`py-1.5 rounded-md text-[11px] font-medium inline-flex items-center justify-center gap-1 transition-colors cursor-pointer whitespace-nowrap ${
              activeTab === 'recordings'
                ? 'bg-white text-[#6D5CE7] shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Film className="w-3.5 h-3.5" />
            <span>Rekam</span>
          </button>
        </div>
      </div>

      {/* Body */}
      <div className="flex-1 overflow-y-auto p-4">
        {activeTab === 'participants' && (
          <div className="space-y-3">
            {participants.some((p) => p.handRaised) && (
              <div className="px-3 py-2 rounded-lg bg-amber-50 border border-amber-200 text-[11px] font-medium text-amber-800 flex items-center gap-2">
                <Hand className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                <span>
                  {participants.filter((p) => p.handRaised).length} peserta sedang mengangkat tangan
                </span>
              </div>
            )}
            <div className="divide-y divide-slate-200">
              {[...participants]
                .sort((a, b) => Number(Boolean(b.handRaised)) - Number(Boolean(a.handRaised)))
                .map((p) => {
                  const isSelf = p.id === localPeerId;
                  return (
                    <div
                      key={p.id}
                      className={`py-2.5 flex items-center justify-between gap-3 ${
                        p.handRaised ? 'bg-amber-50/50 -mx-2 px-2 rounded-lg' : ''
                      }`}
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <div className="w-8 h-8 rounded-lg bg-gradient-to-br from-violet-100 to-teal-50 border border-violet-200 flex items-center justify-center text-xs font-semibold text-[#6D5CE7] shrink-0">
                          {getInitials(p.name)}
                        </div>
                        <div className="min-w-0">
                          <p className="text-xs font-medium text-slate-900 truncate">
                            {p.name}
                            {isSelf ? ' (Anda)' : ''}
                          </p>
                          <div className="flex flex-wrap items-center gap-1.5">
                            {p.handRaised && (
                              <span className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-700">
                                <Hand className="w-3 h-3 shrink-0" />
                                <span>Angkat tangan</span>
                              </span>
                            )}
                            {p.screenSharing && (
                              <p className="text-[11px] font-medium text-[#0D9488]">Berbagi layar</p>
                            )}
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        <span
                          className={`w-7 h-7 rounded flex items-center justify-center ${
                            p.micOn ? 'text-slate-600' : 'text-[#EF4444]'
                          }`}
                          title={p.micOn ? 'Mikrofon aktif' : 'Mikrofon mati'}
                        >
                          {p.micOn ? <Mic className="w-4 h-4" /> : <MicOff className="w-4 h-4" />}
                        </span>
                        <span
                          className={`w-7 h-7 rounded flex items-center justify-center ${
                            p.camOn ? 'text-slate-600' : 'text-[#EF4444]'
                          }`}
                          title={p.camOn ? 'Kamera aktif' : 'Kamera mati'}
                        >
                          {p.camOn ? <Video className="w-4 h-4" /> : <VideoOff className="w-4 h-4" />}
                        </span>
                      </div>
                    </div>
                  );
                })}
            </div>

            <button
              type="button"
              onClick={handleCopyLink}
              className="w-full h-9 px-3 rounded-lg bg-teal-50 hover:bg-teal-100 border border-teal-200 text-xs font-medium text-[#0F766E] flex items-center justify-center gap-2 transition-colors cursor-pointer"
            >
              {copiedInvite ? <Check className="w-3.5 h-3.5 text-[#10B981]" /> : <Copy className="w-3.5 h-3.5" />}
              <span>{copiedInvite ? 'Tautan Disalin' : 'Undang Peserta (Salin Tautan)'}</span>
            </button>
          </div>
        )}

        {activeTab === 'chat' && (
          <div className="h-full flex flex-col justify-between gap-3">
            <div className="flex-1 space-y-2.5 overflow-y-auto pr-1">
              {messages.length === 0 ? (
                <div className="py-10 text-center space-y-1.5">
                  <p className="text-xs font-medium text-slate-700">Belum ada obrolan</p>
                  <p className="text-[11px] text-slate-500 leading-relaxed">
                    Kirim pesan ke semua peserta atau klik Bacakan Suara untuk membacakannya secara audio.
                  </p>
                </div>
              ) : (
                messages.map((m) => (
                  <div key={m.id} className="space-y-1">
                    <div className="flex items-center justify-between gap-2 text-[11px]">
                      <span className="font-semibold text-slate-800 truncate">
                        {m.senderName}
                        {m.senderId === localPeerId ? ' (Anda)' : ''}
                      </span>
                      <span className="text-slate-400 tabular-nums shrink-0">
                        {new Date(m.timestamp).toLocaleTimeString('id-ID', {
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                      </span>
                    </div>
                    <div className="rounded-lg bg-slate-50 border border-slate-200 px-3 py-2 text-xs text-slate-900 whitespace-pre-wrap break-words leading-relaxed">
                      {m.text}
                      {m.hasTts && (
                        <div className="mt-1.5 flex items-center gap-1 text-[11px] font-medium text-[#6D5CE7]">
                          <Volume2 className="w-3 h-3" />
                          <span>Dibacakan sebagai suara</span>
                        </div>
                      )}
                    </div>
                  </div>
                ))
              )}
            </div>

            <form onSubmit={handleSendText} className="pt-3 border-t border-slate-200 space-y-2.5">
              <div className="space-y-2 rounded-lg bg-slate-50 border border-slate-200 p-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-medium text-slate-700">Pembaca Suara (TTS)</span>
                  <div className="flex items-center gap-1 p-0.5 bg-white rounded border border-slate-200">
                    <button
                      type="button"
                      onClick={() => setTtsMode('single')}
                      className={`px-2 py-0.5 text-[11px] rounded transition-colors cursor-pointer ${
                        ttsMode === 'single'
                          ? 'bg-[#6D5CE7] text-white'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      1 Suara
                    </button>
                    <button
                      type="button"
                      onClick={() => setTtsMode('dialogue')}
                      className={`px-2 py-0.5 text-[11px] rounded transition-colors cursor-pointer ${
                        ttsMode === 'dialogue'
                          ? 'bg-[#6D5CE7] text-white'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      Dialog
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-1.5">
                  <select
                    value={voiceName}
                    onChange={(e) => setVoiceName(e.target.value as TtsVoiceName)}
                    disabled={ttsMode === 'dialogue'}
                    aria-label="Pilih suara"
                    className="h-8 px-2 rounded bg-white border border-slate-200 text-[11px] text-slate-800 disabled:opacity-50 focus:outline-none focus:border-[#6D5CE7]"
                  >
                    {VOICE_OPTIONS.map((v) => (
                      <option key={v.value} value={v.value}>
                        {v.label}
                      </option>
                    ))}
                  </select>
                  <input
                    type="text"
                    value={ttsStyle}
                    onChange={(e) => setTtsStyle(e.target.value)}
                    placeholder="Gaya (opsional)"
                    maxLength={80}
                    className="h-8 px-2 rounded bg-white border border-slate-200 text-[11px] text-slate-800 placeholder:text-slate-400 focus:outline-none focus:border-[#6D5CE7]"
                  />
                </div>
              </div>

              {ttsError && <p className="text-[11px] text-red-600 leading-relaxed">{ttsError}</p>}

              <textarea
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                rows={2}
                placeholder={
                  ttsMode === 'dialogue'
                    ? 'Tulis 2 baris dialog untuk dibacakan...'
                    : 'Ketik pesan untuk semua peserta...'
                }
                maxLength={1000}
                className="w-full p-2.5 rounded-lg bg-white border border-slate-300 text-xs text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-[#6D5CE7] resize-none"
              />

              <div className="flex items-center gap-2">
                <button
                  type="submit"
                  disabled={!draft.trim()}
                  className="flex-1 h-9 px-3 rounded-lg bg-slate-100 hover:bg-slate-200 disabled:opacity-40 text-slate-800 border border-slate-200 text-xs font-medium inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
                >
                  <Send className="w-3.5 h-3.5" />
                  <span>Kirim</span>
                </button>

                <button
                  type="button"
                  onClick={handleSpeak}
                  disabled={!draft.trim() || ttsLoading}
                  className="flex-1 h-9 px-3 rounded-lg bg-[#6D5CE7] hover:bg-[#5B46E5] disabled:opacity-40 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
                >
                  {ttsLoading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Volume2 className="w-3.5 h-3.5" />}
                  <span>{ttsLoading ? 'Memproses...' : 'Bacakan Suara'}</span>
                </button>
              </div>
            </form>
          </div>
        )}

        {activeTab === 'notes' && (
          <div className="h-full flex flex-col justify-between gap-3">
            {!isSignedIn ? (
              <div className="py-12 text-center space-y-3">
                <p className="text-xs font-medium text-slate-800">Masuk untuk menyimpan catatan rapat</p>
                <p className="text-[11px] text-slate-500 leading-relaxed">
                  Catatan rapat disimpan aman di akun Google Anda agar bisa dibuka kembali kapan saja.
                </p>
                <button
                  type="button"
                  onClick={onSignIn}
                  className="h-9 px-4 rounded-lg bg-[#6D5CE7] hover:bg-[#5B46E5] text-white text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer"
                >
                  <LogIn className="w-3.5 h-3.5" />
                  <span>Masuk dengan Google</span>
                </button>
              </div>
            ) : !hasActiveMeetingDoc ? (
              <div className="py-12 text-center space-y-1.5">
                <p className="text-xs font-medium text-slate-800">Menyiapkan penyimpanan rapat...</p>
                <p className="text-[11px] text-slate-500">Mohon tunggu sebentar.</p>
              </div>
            ) : (
              <>
                <div className="flex-1 space-y-2.5 overflow-y-auto pr-1">
                  {notesLoading ? (
                    <div className="py-6 text-center text-xs text-slate-500">Memuat catatan...</div>
                  ) : notes.length === 0 ? (
                    <div className="py-10 text-center space-y-1.5">
                      <p className="text-xs font-medium text-slate-700">Belum ada catatan</p>
                      <p className="text-[11px] text-slate-500 leading-relaxed">
                        Catat poin penting rapat di bawah agar tersimpan di database Anda.
                      </p>
                    </div>
                  ) : (
                    notes.map((n) => (
                      <div
                        key={n.id}
                        className="rounded-lg bg-slate-50 border border-slate-200 p-3 space-y-1.5"
                      >
                        <div className="flex items-center justify-between gap-2 text-[11px] text-slate-500">
                          <span className="font-medium text-slate-800 truncate">{n.authorName}</span>
                          <div className="flex items-center gap-2 shrink-0">
                            <span className="tabular-nums">
                              {new Date(n.createdAt).toLocaleTimeString('id-ID', {
                                hour: '2-digit',
                                minute: '2-digit',
                              })}
                            </span>
                            <button
                              type="button"
                              onClick={() => void handleRemoveNote(n.id)}
                              title="Hapus catatan"
                              className="text-slate-400 hover:text-red-600 cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                        <p className="text-xs text-slate-800 whitespace-pre-wrap break-words leading-relaxed">
                          {n.content}
                        </p>
                      </div>
                    ))
                  )}
                </div>

                {noteError && (
                  <p className="mt-2 p-2 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">
                    {noteError}
                  </p>
                )}

                <form onSubmit={handleSaveNote} className="pt-3 border-t border-slate-200 space-y-2">
                  <textarea
                    value={noteDraft}
                    onChange={(e) => setNoteDraft(e.target.value)}
                    rows={3}
                    placeholder="Tulis catatan atau ringkasan rapat..."
                    maxLength={1000}
                    className="w-full p-2.5 rounded-lg bg-white border border-slate-300 text-xs text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-[#6D5CE7] resize-none"
                  />
                  <button
                    type="submit"
                    disabled={!noteDraft.trim() || noteBusy}
                    className="w-full h-9 rounded-lg bg-[#6D5CE7] hover:bg-[#5B46E5] disabled:opacity-40 text-white text-xs font-semibold transition-colors cursor-pointer"
                  >
                    {noteBusy ? 'Menyimpan...' : 'Simpan Catatan'}
                  </button>
                </form>
              </>
            )}
          </div>
        )}

        {activeTab === 'recordings' && (
          <div className="space-y-3">
            {recordings.length === 0 ? (
              <div className="py-12 text-center space-y-1.5">
                <p className="text-xs font-medium text-slate-700">Belum ada rekaman</p>
                <p className="text-[11px] text-slate-500 leading-relaxed">
                  Klik tombol Record di bilah kontrol bawah untuk merekam rapat menjadi file video MP4.
                </p>
              </div>
            ) : (
              recordings.map((clip) => {
                const isMp4 =
                  clip.mimeType.toLowerCase().includes('mp4') ||
                  clip.filename.toLowerCase().endsWith('.mp4');
                const hasWatermarkedVariant = Boolean(clip.watermarkedUrl);
                const includeLogo = hasWatermarkedVariant ? (logoCheckedById[clip.id] ?? true) : false;
                const activeUrl = includeLogo && clip.watermarkedUrl ? clip.watermarkedUrl : clip.url;
                const activeSizeBytes =
                  includeLogo && clip.watermarkedSizeBytes ? clip.watermarkedSizeBytes : clip.sizeBytes;
                const downloadFilename = includeLogo
                  ? clip.filename.replace(/(\.[^.]+)$/, '-ziiyou$1')
                  : clip.filename;

                return (
                <div key={clip.id} className="rounded-lg bg-slate-50 border border-slate-200 overflow-hidden">
                  <video
                    key={`${clip.id}-${includeLogo ? 'logo' : 'clean'}`}
                    src={activeUrl}
                    controls
                    playsInline
                    preload="metadata"
                    className="w-full aspect-video bg-slate-900"
                  />
                  <div className="p-2.5 space-y-2">
                    <div className="flex items-center justify-between gap-2 text-[11px] text-slate-500">
                      <span className="font-mono tabular-nums">{formatDuration(clip.durationSec)}</span>
                      <span aria-hidden="true">·</span>
                      <span className="tabular-nums">{formatBytes(activeSizeBytes)}</span>
                      <span className="ml-auto truncate text-slate-400">
                        {new Date(clip.createdAt).toLocaleTimeString('id-ID', {
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                      </span>
                    </div>

                    {hasWatermarkedVariant && (
                      <label className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded bg-white border border-slate-200 hover:border-violet-300 text-[11px] text-slate-700 cursor-pointer select-none transition-colors">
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
                          <span className="truncate font-medium">Sertakan watermark {getActiveBrandName()}</span>
                        </span>
                        <span className="text-[10px] text-slate-400 shrink-0">Pojok kanan atas</span>
                      </label>
                    )}

                    <div className="flex items-center gap-2">
                      <a
                        href={activeUrl}
                        download={downloadFilename}
                        className="flex-1 h-8 px-3 rounded bg-[#10B981] hover:bg-[#059669] text-white text-xs font-medium inline-flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap"
                      >
                        <Download className="w-3.5 h-3.5" />
                        <span>{isMp4 ? 'Unduh MP4' : 'Unduh WebM'}</span>
                      </a>
                      <button
                        type="button"
                        onClick={() => onDeleteRecording(clip.id)}
                        aria-label="Hapus rekaman"
                        className="h-8 w-8 rounded bg-white hover:bg-red-50 border border-slate-200 text-slate-500 hover:text-red-600 flex items-center justify-center transition-colors cursor-pointer shrink-0"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                </div>
                );
              })
            )}
          </div>
        )}
      </div>
    </aside>
  );
};
