import React, { useEffect, useRef, useState } from 'react';
import {
  X,
  Users,
  MessageSquare,
  Film,
  FileText,
  Send,
  Mic,
  MicOff,
  Video,
  VideoOff,
  Download,
  Trash2,
  Copy,
  Check,
  LogIn,
  Hand,
  Clock,
  CheckCircle2,
  RefreshCw,
  MoreVertical,
  Pencil,
} from 'lucide-react';
import type {
  ChatMessage,
  MeetingNote,
  Participant,
  RecordedClip,
  SidePanelTab,
} from '../types';
import { formatBytes, formatDuration, getInitials } from '../utils/audio';
import { buildInviteUrl, formatInviteMessage } from '../utils/invite';
import {
  buildWatermarkedBaseFilename,
  formatIndexedDownloadFilename,
  formatRemainingRetention,
  getRecordingDownloadCount,
  incrementRecordingDownloadCount,
} from '../utils/recordingStorage';
import { getActiveBrandName, isZiiYouBrandActive } from './ZiiYouLogo';
import { type AppLang, getDateLocale, tr } from '../utils/i18n';

interface SidePanelProps {
  activeTab: SidePanelTab;
  onClose: () => void;
  onSelectTab: (tab: SidePanelTab) => void;
  roomCode: string;
  meetingTitle?: string;
  scheduledAt?: number;
  scheduledEndAt?: number;
  roomPassword?: string;
  participants: Participant[];
  localPeerId: string;
  messages: ChatMessage[];
  onSendMessage: (text: string) => void;
  recordings: RecordedClip[];
  onDeleteRecording: (id: string) => void;
  isSignedIn: boolean;
  hasActiveMeetingDoc: boolean;
  notes: MeetingNote[];
  notesLoading: boolean;
  onAddNote: (content: string) => Promise<void>;
  onDeleteNote: (noteId: string) => Promise<void>;
  onSignIn: () => void;
  isHostOrCreator?: boolean;
  onRenameSelf?: (nextName: string) => void;
  onHostControlParticipant?: (targetPeerId: string, action: 'mute-mic' | 'disable-cam') => void;
  lang?: AppLang;
}

export const SidePanel: React.FC<SidePanelProps> = ({
  activeTab,
  onClose,
  onSelectTab,
  roomCode,
  meetingTitle,
  scheduledAt,
  scheduledEndAt,
  roomPassword,
  participants,
  localPeerId,
  messages,
  onSendMessage,
  recordings,
  onDeleteRecording,
  isSignedIn,
  hasActiveMeetingDoc,
  notes,
  notesLoading,
  onAddNote,
  onDeleteNote,
  onSignIn,
  isHostOrCreator = false,
  onRenameSelf,
  onHostControlParticipant,
  lang = 'id',
}) => {
  const [draft, setDraft] = useState('');
  const [noteDraft, setNoteDraft] = useState('');
  const [noteBusy, setNoteBusy] = useState(false);
  const [noteError, setNoteError] = useState<string | null>(null);
  const [copiedInvite, setCopiedInvite] = useState(false);
  const [logoCheckedById, setLogoCheckedById] = useState<Record<string, boolean>>({});
  const [downloadedByKey, setDownloadedByKey] = useState<Record<string, boolean>>({});
  const [downloadCountByKey, setDownloadCountByKey] = useState<Record<string, number>>({});
  const [selfMenuOpen, setSelfMenuOpen] = useState(false);
  const [isRenamingSelf, setIsRenamingSelf] = useState(false);
  const [renameDraft, setRenameDraft] = useState('');
  const selfMenuRef = useRef<HTMLDivElement | null>(null);
  const renameInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!selfMenuOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (selfMenuRef.current && !selfMenuRef.current.contains(e.target as Node)) {
        setSelfMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSelfMenuOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [selfMenuOpen]);

  useEffect(() => {
    if (isRenamingSelf) {
      renameInputRef.current?.focus();
      renameInputRef.current?.select();
    }
  }, [isRenamingSelf]);

  useEffect(() => {
    if (activeTab !== 'participants') {
      setSelfMenuOpen(false);
      setIsRenamingSelf(false);
    }
  }, [activeTab]);

  if (activeTab === 'none') return null;

  const startRenameSelf = (currentName: string) => {
    setSelfMenuOpen(false);
    setRenameDraft(currentName);
    setIsRenamingSelf(true);
  };

  const commitRenameSelf = (e?: React.FormEvent) => {
    e?.preventDefault();
    const trimmed = renameDraft.trim().slice(0, 40);
    if (!trimmed) return;
    onRenameSelf?.(trimmed);
    setIsRenamingSelf(false);
  };

  const handleCopyLink = async () => {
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
      setCopiedInvite(true);
      setTimeout(() => setCopiedInvite(false), 2000);
    } catch {
      // ignore
    }
  };

  const submitChatDraft = () => {
    const text = draft.trim();
    if (!text) return;
    onSendMessage(text);
    setDraft('');
  };

  const handleSendText = (e: React.FormEvent) => {
    e.preventDefault();
    submitChatDraft();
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
      setNoteError(err instanceof Error ? err.message : tr(lang, 'Gagal menyimpan catatan. Periksa koneksi Anda.', 'Failed to save note. Check your connection.'));
    } finally {
      setNoteBusy(false);
    }
  };

  const handleRemoveNote = async (noteId: string) => {
    setNoteError(null);
    try {
      await onDeleteNote(noteId);
    } catch (err) {
      setNoteError(err instanceof Error ? err.message : tr(lang, 'Gagal menghapus catatan.', 'Failed to delete note.'));
    }
  };

  const tabTitles: Record<Exclude<SidePanelTab, 'none'>, string> = {
    participants: `${tr(lang, 'Peserta', 'Participants')} (${participants.length})`,
    chat: tr(lang, 'Obrolan Rapat', 'Meeting Chat'),
    notes: tr(lang, 'Catatan Rapat', 'Meeting Notes'),
    recordings: `${tr(lang, 'Rekaman', 'Recordings')} (${recordings.length})`,
  };

  return (
    <aside className="fixed inset-y-0 right-0 z-30 w-[min(92vw,340px)] sm:static sm:w-[350px] lg:w-[360px] shrink-0 bg-white dark:bg-zinc-900 border-l border-slate-200 dark:border-zinc-800 flex flex-col h-full shadow-2xl sm:shadow-none">
      {/* Side Panel Header */}
      <div className="px-4 pt-3 pb-2.5 border-b border-slate-200 dark:border-zinc-800 space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">{tabTitles[activeTab]}</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label={tr(lang, 'Tutup panel', 'Close panel')}
            className="w-7 h-7 rounded-md text-slate-500 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-zinc-800 flex items-center justify-center transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="grid grid-cols-4 gap-1 p-1 bg-slate-100 dark:bg-zinc-950 rounded-lg border border-slate-200 dark:border-zinc-800">
          <button
            type="button"
            onClick={() => onSelectTab('participants')}
            className={`py-1.5 rounded-md text-[11px] font-medium inline-flex items-center justify-center gap-1 transition-colors cursor-pointer whitespace-nowrap ${
              activeTab === 'participants'
                ? 'bg-white dark:bg-zinc-800 text-[#6D5CE7] dark:text-[#A598FF] shadow-xs'
                : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-slate-100'
            }`}
          >
            <Users className="w-3.5 h-3.5" />
            <span>{tr(lang, 'Peserta', 'People')}</span>
          </button>

          <button
            type="button"
            onClick={() => onSelectTab('chat')}
            className={`py-1.5 rounded-md text-[11px] font-medium inline-flex items-center justify-center gap-1 transition-colors cursor-pointer whitespace-nowrap ${
              activeTab === 'chat'
                ? 'bg-white dark:bg-zinc-800 text-[#6D5CE7] dark:text-[#A598FF] shadow-xs'
                : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-slate-100'
            }`}
          >
            <MessageSquare className="w-3.5 h-3.5" />
            <span>{tr(lang, 'Obrolan', 'Chat')}</span>
          </button>

          <button
            type="button"
            onClick={() => onSelectTab('notes')}
            className={`py-1.5 rounded-md text-[11px] font-medium inline-flex items-center justify-center gap-1 transition-colors cursor-pointer whitespace-nowrap ${
              activeTab === 'notes'
                ? 'bg-white dark:bg-zinc-800 text-[#6D5CE7] dark:text-[#A598FF] shadow-xs'
                : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-slate-100'
            }`}
          >
            <FileText className="w-3.5 h-3.5" />
            <span>{tr(lang, 'Catatan', 'Notes')}</span>
          </button>

          <button
            type="button"
            onClick={() => onSelectTab('recordings')}
            className={`py-1.5 rounded-md text-[11px] font-medium inline-flex items-center justify-center gap-1 transition-colors cursor-pointer whitespace-nowrap ${
              activeTab === 'recordings'
                ? 'bg-white dark:bg-zinc-800 text-[#6D5CE7] dark:text-[#A598FF] shadow-xs'
                : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-slate-100'
            }`}
          >
            <Film className="w-3.5 h-3.5" />
            <span>{tr(lang, 'Rekam', 'Clips')}</span>
          </button>
        </div>
      </div>

      {/* Body */}
      <div className="flex-1 overflow-y-auto p-4">
        {activeTab === 'participants' && (
          <div className="space-y-3">
            {participants.some((p) => p.handRaised) && (
              <div className="px-3 py-2 rounded-lg bg-amber-50 dark:bg-amber-950/50 border border-amber-200 dark:border-amber-800 text-[11px] font-medium text-amber-800 dark:text-amber-300 flex items-center gap-2">
                <Hand className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0" />
                <span>
                  {participants.filter((p) => p.handRaised).length} {tr(lang, 'peserta sedang mengangkat tangan', 'participant(s) raising hand')}
                </span>
              </div>
            )}
            <div className="divide-y divide-slate-200 dark:divide-zinc-800">
              {[...participants]
                .sort((a, b) => Number(Boolean(b.handRaised)) - Number(Boolean(a.handRaised)))
                .map((p) => {
                  const isSelf = p.id === localPeerId;
                  const canHostMuteMic = isHostOrCreator && !isSelf && Boolean(onHostControlParticipant) && p.micOn;
                  const canHostDisableCam = isHostOrCreator && !isSelf && Boolean(onHostControlParticipant) && p.camOn;
                  return (
                    <div
                      key={p.id}
                      className={`py-2.5 flex items-center justify-between gap-2.5 ${
                        p.handRaised ? 'bg-amber-50/50 dark:bg-amber-950/30 -mx-2 px-2 rounded-lg' : ''
                      }`}
                    >
                      <div className="flex items-center gap-2.5 min-w-0 flex-1">
                        <div className="w-8 h-8 rounded-lg bg-gradient-to-br from-violet-100 to-teal-50 dark:from-violet-950/70 dark:to-teal-950/60 border border-violet-200 dark:border-violet-800/70 flex items-center justify-center text-xs font-semibold text-[#6D5CE7] dark:text-[#A598FF] shrink-0">
                          {getInitials(p.name)}
                        </div>
                        {isSelf && isRenamingSelf ? (
                          <form onSubmit={commitRenameSelf} className="flex items-center gap-1 min-w-0 flex-1">
                            <input
                              ref={renameInputRef}
                              type="text"
                              value={renameDraft}
                              onChange={(e) => setRenameDraft(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === 'Escape') {
                                  e.preventDefault();
                                  setIsRenamingSelf(false);
                                }
                              }}
                              maxLength={40}
                              placeholder={tr(lang, 'Nama baru', 'New name')}
                              className="h-7 min-w-0 flex-1 rounded-md border border-[#6D5CE7] bg-white dark:bg-zinc-950 px-2 text-xs text-slate-900 dark:text-slate-100 outline-none focus:ring-2 focus:ring-[#6D5CE7]/25"
                            />
                            <button
                              type="submit"
                              disabled={!renameDraft.trim()}
                              title={tr(lang, 'Simpan nama', 'Save name')}
                              className="w-7 h-7 rounded-md bg-[#6D5CE7] hover:bg-[#5B46E5] disabled:opacity-40 text-white flex items-center justify-center shrink-0 cursor-pointer"
                            >
                              <Check className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => setIsRenamingSelf(false)}
                              title={tr(lang, 'Batal', 'Cancel')}
                              className="w-7 h-7 rounded-md bg-slate-100 dark:bg-zinc-800 hover:bg-slate-200 dark:hover:bg-zinc-700 text-slate-600 dark:text-zinc-300 flex items-center justify-center shrink-0 cursor-pointer"
                            >
                              <X className="w-3.5 h-3.5" />
                            </button>
                          </form>
                        ) : (
                          <div className="min-w-0">
                            <p className="text-xs font-medium text-slate-900 dark:text-slate-100 truncate">
                              {p.name}
                              {isSelf ? tr(lang, ' (Anda)', ' (You)') : ''}
                            </p>
                            <div className="flex flex-wrap items-center gap-1.5">
                              {p.handRaised && (
                                <span className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-700 dark:text-amber-300">
                                  <Hand className="w-3 h-3 shrink-0" />
                                  <span>{tr(lang, 'Angkat tangan', 'Hand raised')}</span>
                                </span>
                              )}
                              {p.screenSharing && (
                                <p className="text-[11px] font-medium text-[#0D9488] dark:text-teal-400">{tr(lang, 'Berbagi layar', 'Sharing screen')}</p>
                              )}
                            </div>
                          </div>
                        )}
                      </div>

                      {!(isSelf && isRenamingSelf) && (
                        <div className="flex items-center gap-1 shrink-0">
                          {canHostMuteMic ? (
                            <button
                              type="button"
                              onClick={() => onHostControlParticipant?.(p.id, 'mute-mic')}
                              className="w-7 h-7 rounded flex items-center justify-center text-slate-600 dark:text-zinc-300 hover:bg-red-50 dark:hover:bg-red-950/60 hover:text-[#EF4444] transition-colors cursor-pointer"
                              title={tr(lang, 'Bisukan mikrofon peserta', 'Mute participant microphone')}
                              aria-label={tr(lang, 'Bisukan mikrofon peserta', 'Mute participant microphone')}
                            >
                              <Mic className="w-4 h-4" />
                            </button>
                          ) : (
                            <span
                              className={`w-7 h-7 rounded flex items-center justify-center ${
                                p.micOn ? 'text-slate-600 dark:text-zinc-300' : 'text-[#EF4444]'
                              }`}
                              title={
                                p.micOn
                                  ? tr(lang, 'Mikrofon aktif', 'Mic on')
                                  : tr(lang, 'Mikrofon mati', 'Mic off')
                              }
                            >
                              {p.micOn ? <Mic className="w-4 h-4" /> : <MicOff className="w-4 h-4" />}
                            </span>
                          )}

                          {canHostDisableCam ? (
                            <button
                              type="button"
                              onClick={() => onHostControlParticipant?.(p.id, 'disable-cam')}
                              className="w-7 h-7 rounded flex items-center justify-center text-slate-600 dark:text-zinc-300 hover:bg-red-50 dark:hover:bg-red-950/60 hover:text-[#EF4444] transition-colors cursor-pointer"
                              title={tr(lang, 'Matikan kamera peserta', 'Turn off participant camera')}
                              aria-label={tr(lang, 'Matikan kamera peserta', 'Turn off participant camera')}
                            >
                              <Video className="w-4 h-4" />
                            </button>
                          ) : (
                            <span
                              className={`w-7 h-7 rounded flex items-center justify-center ${
                                p.camOn ? 'text-slate-600 dark:text-zinc-300' : 'text-[#EF4444]'
                              }`}
                              title={
                                p.camOn
                                  ? tr(lang, 'Kamera aktif', 'Camera on')
                                  : tr(lang, 'Kamera mati', 'Camera off')
                              }
                            >
                              {p.camOn ? <Video className="w-4 h-4" /> : <VideoOff className="w-4 h-4" />}
                            </span>
                          )}

                          {isSelf && onRenameSelf && (
                            <div className="relative" ref={selfMenuRef}>
                              <button
                                type="button"
                                onClick={() => setSelfMenuOpen((v) => !v)}
                                title={tr(lang, 'Opsi lainnya', 'More options')}
                                aria-label={tr(lang, 'Opsi lainnya', 'More options')}
                                className="w-7 h-7 rounded flex items-center justify-center text-slate-500 dark:text-zinc-400 hover:bg-slate-100 dark:hover:bg-zinc-800 hover:text-slate-900 dark:hover:text-slate-100 transition-colors cursor-pointer"
                              >
                                <MoreVertical className="w-4 h-4" />
                              </button>
                              {selfMenuOpen && (
                                <div className="absolute right-0 top-8 z-40 w-40 rounded-lg bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-700 shadow-lg py-1">
                                  <button
                                    type="button"
                                    onClick={() => startRenameSelf(p.name)}
                                    className="w-full px-3 py-1.5 text-left text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-violet-50 dark:hover:bg-zinc-800 hover:text-[#6D5CE7] dark:hover:text-[#A598FF] inline-flex items-center gap-2 cursor-pointer"
                                  >
                                    <Pencil className="w-3.5 h-3.5" />
                                    <span>{tr(lang, 'Ganti Nama', 'Rename')}</span>
                                  </button>
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
            </div>

            <button
              type="button"
              onClick={handleCopyLink}
              className="w-full h-9 px-3 rounded-lg bg-teal-50 dark:bg-teal-950/50 hover:bg-teal-100 dark:hover:bg-teal-950/80 border border-teal-200 dark:border-teal-800 text-xs font-medium text-[#0F766E] dark:text-teal-300 flex items-center justify-center gap-2 transition-colors cursor-pointer"
            >
              {copiedInvite ? <Check className="w-3.5 h-3.5 text-[#10B981]" /> : <Copy className="w-3.5 h-3.5" />}
              <span>{copiedInvite ? tr(lang, 'Tautan Disalin', 'Link Copied') : tr(lang, 'Undang Peserta (Salin Tautan)', 'Invite Participants (Copy Link)')}</span>
            </button>
          </div>
        )}

        {activeTab === 'chat' && (
          <div className="h-full flex flex-col justify-between gap-3">
            <div className="flex-1 space-y-2.5 overflow-y-auto pr-1">
              {messages.length === 0 ? (
                <div className="py-10 text-center space-y-1.5">
                  <p className="text-xs font-medium text-slate-700 dark:text-slate-200">{tr(lang, 'Belum ada obrolan', 'No messages yet')}</p>
                  <p className="text-[11px] text-slate-500 dark:text-zinc-400 leading-relaxed">
                    {tr(lang, 'Kirim pesan teks ke semua peserta yang berada di ruang rapat.', 'Send a text message to everyone in the meeting room.')}
                  </p>
                </div>
              ) : (
                messages.map((m) => (
                  <div key={m.id} className="space-y-1">
                    <div className="flex items-center justify-between gap-2 text-[11px]">
                      <span className="font-semibold text-slate-800 dark:text-slate-200 truncate">
                        {m.senderName}
                        {m.senderId === localPeerId ? tr(lang, ' (Anda)', ' (You)') : ''}
                      </span>
                      <span className="text-slate-400 dark:text-zinc-500 tabular-nums shrink-0">
                        {new Date(m.timestamp).toLocaleTimeString(getDateLocale(lang), {
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                      </span>
                    </div>
                    <div className="rounded-lg bg-slate-50 dark:bg-zinc-950 border border-slate-200 dark:border-zinc-800 px-3 py-2 text-xs text-slate-900 dark:text-slate-100 whitespace-pre-wrap break-words leading-relaxed">
                      {m.text}
                    </div>
                  </div>
                ))
              )}
            </div>

            <form onSubmit={handleSendText} className="pt-3 border-t border-slate-200 dark:border-zinc-800 space-y-2">
              <textarea
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    submitChatDraft();
                  }
                }}
                rows={2}
                placeholder={tr(lang, 'Ketik pesan untuk semua peserta... (Enter untuk kirim)', 'Type a message to everyone... (Enter to send)')}
                maxLength={1000}
                className="w-full p-2.5 rounded-lg bg-white dark:bg-zinc-950 border border-slate-300 dark:border-zinc-700 text-xs text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-zinc-500 focus:outline-none focus:border-[#6D5CE7] resize-none"
              />

              <button
                type="submit"
                disabled={!draft.trim()}
                className="w-full h-9 px-3 rounded-lg bg-[#6D5CE7] hover:bg-[#5B46E5] disabled:opacity-40 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
              >
                <Send className="w-3.5 h-3.5" />
                <span>{tr(lang, 'Kirim Pesan', 'Send Message')}</span>
              </button>
            </form>
          </div>
        )}

        {activeTab === 'notes' && (
          <div className="h-full flex flex-col justify-between gap-3">
            {!isSignedIn ? (
              <div className="py-12 text-center space-y-3">
                <p className="text-xs font-medium text-slate-800 dark:text-slate-200">{tr(lang, 'Masuk untuk menyimpan catatan rapat', 'Sign in to save meeting notes')}</p>
                <p className="text-[11px] text-slate-500 dark:text-zinc-400 leading-relaxed">
                  {tr(lang, 'Catatan rapat disimpan aman di akun Google Anda agar bisa dibuka kembali kapan saja.', 'Meeting notes are securely stored in your Google account so you can revisit them anytime.')}
                </p>
                <button
                  type="button"
                  onClick={onSignIn}
                  className="h-9 px-4 rounded-lg bg-[#6D5CE7] hover:bg-[#5B46E5] text-white text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer"
                >
                  <LogIn className="w-3.5 h-3.5" />
                  <span>{tr(lang, 'Masuk dengan Google', 'Sign in with Google')}</span>
                </button>
              </div>
            ) : !hasActiveMeetingDoc ? (
              <div className="py-12 text-center space-y-1.5">
                <p className="text-xs font-medium text-slate-800 dark:text-slate-200">{tr(lang, 'Menyiapkan penyimpanan rapat...', 'Preparing meeting storage...')}</p>
                <p className="text-[11px] text-slate-500 dark:text-zinc-400">{tr(lang, 'Mohon tunggu sebentar.', 'Please wait a moment.')}</p>
              </div>
            ) : (
              <>
                <div className="flex-1 space-y-2.5 overflow-y-auto pr-1">
                  {notesLoading ? (
                    <div className="py-6 text-center text-xs text-slate-500 dark:text-zinc-400">{tr(lang, 'Memuat catatan...', 'Loading notes...')}</div>
                  ) : notes.length === 0 ? (
                    <div className="py-10 text-center space-y-1.5">
                      <p className="text-xs font-medium text-slate-700 dark:text-slate-200">{tr(lang, 'Belum ada catatan', 'No notes yet')}</p>
                      <p className="text-[11px] text-slate-500 dark:text-zinc-400 leading-relaxed">
                        {tr(lang, 'Catat poin penting rapat di bawah agar tersimpan di database Anda.', 'Write important meeting notes below to save them in your account.')}
                      </p>
                    </div>
                  ) : (
                    notes.map((n) => (
                      <div
                        key={n.id}
                        className="rounded-lg bg-slate-50 dark:bg-zinc-950 border border-slate-200 dark:border-zinc-800 p-3 space-y-1.5"
                      >
                        <div className="flex items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-zinc-400">
                          <span className="font-medium text-slate-800 dark:text-slate-200 truncate">{n.authorName}</span>
                          <div className="flex items-center gap-2 shrink-0">
                            <span className="tabular-nums">
                              {new Date(n.createdAt).toLocaleTimeString(getDateLocale(lang), {
                                hour: '2-digit',
                                minute: '2-digit',
                              })}
                            </span>
                            <button
                              type="button"
                              onClick={() => void handleRemoveNote(n.id)}
                              title={tr(lang, 'Hapus catatan', 'Delete note')}
                              className="text-slate-400 dark:text-zinc-500 hover:text-red-600 dark:hover:text-red-400 cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                        <p className="text-xs text-slate-800 dark:text-slate-200 whitespace-pre-wrap break-words leading-relaxed">
                          {n.content}
                        </p>
                      </div>
                    ))
                  )}
                </div>

                {noteError && (
                  <p className="mt-2 p-2 rounded-lg bg-red-50 dark:bg-red-950/60 border border-red-200 dark:border-red-800 text-xs text-red-700 dark:text-red-300">
                    {noteError}
                  </p>
                )}

                <form onSubmit={handleSaveNote} className="pt-3 border-t border-slate-200 dark:border-zinc-800 space-y-2">
                  <textarea
                    value={noteDraft}
                    onChange={(e) => setNoteDraft(e.target.value)}
                    rows={3}
                    placeholder={tr(lang, 'Tulis catatan atau ringkasan rapat...', 'Write meeting notes or summary...')}
                    maxLength={1000}
                    className="w-full p-2.5 rounded-lg bg-white dark:bg-zinc-950 border border-slate-300 dark:border-zinc-700 text-xs text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-zinc-500 focus:outline-none focus:border-[#6D5CE7] resize-none"
                  />
                  <button
                    type="submit"
                    disabled={!noteDraft.trim() || noteBusy}
                    className="w-full h-9 rounded-lg bg-[#6D5CE7] hover:bg-[#5B46E5] disabled:opacity-40 text-white text-xs font-semibold transition-colors cursor-pointer"
                  >
                    {noteBusy ? tr(lang, 'Menyimpan...', 'Saving...') : tr(lang, 'Simpan Catatan', 'Save Note')}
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
                <p className="text-xs font-medium text-slate-700 dark:text-slate-200">{tr(lang, 'Belum ada rekaman', 'No recordings yet')}</p>
                <p className="text-[11px] text-slate-500 dark:text-zinc-400 leading-relaxed">
                  {tr(lang, 'Klik tombol Record di bilah kontrol bawah untuk merekam rapat menjadi file video MP4 / WebM.', 'Click the Record button in the bottom toolbar to save your meeting as an MP4 / WebM video.')}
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
                <div key={clip.id} className="rounded-lg bg-slate-50 dark:bg-zinc-950 border border-slate-200 dark:border-zinc-800 overflow-hidden">
                  <video
                    key={`${clip.id}-${includeLogo ? 'logo' : 'clean'}`}
                    src={activeUrl}
                    controls
                    playsInline
                    preload="metadata"
                    className="w-full aspect-video bg-slate-900"
                  />
                  <div className="p-2.5 space-y-2">
                    <div className="flex items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-zinc-400">
                      <span className="font-mono tabular-nums">{formatDuration(clip.durationSec)}</span>
                      <span aria-hidden="true">·</span>
                      <span className="tabular-nums">{formatBytes(activeSizeBytes)}</span>
                      <span className="ml-auto inline-flex items-center gap-1 text-amber-700 dark:text-amber-300 font-medium tabular-nums">
                        <Clock className="w-3 h-3" />
                        <span>{formatRemainingRetention(clip.expiresAt, Date.now(), lang)}</span>
                      </span>
                    </div>

                    {hasWatermarkedVariant && (
                      <label className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 hover:border-violet-300 dark:hover:border-violet-600 text-[11px] text-slate-700 dark:text-slate-200 cursor-pointer select-none transition-colors">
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
                          <span className="truncate font-medium">{tr(lang, 'Sertakan watermark', 'Include watermark')} {getActiveBrandName()}</span>
                        </span>
                        <span className="text-[10px] text-slate-400 dark:text-zinc-500 shrink-0">{tr(lang, 'Pojok kanan atas', 'Top right')}</span>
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
                              <div className="flex-1 h-8 px-2.5 rounded bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-800/70 text-emerald-700 dark:text-emerald-300 text-[11px] font-semibold inline-flex items-center justify-center gap-1.5 min-w-0">
                                <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                                <span className="truncate">{tr(lang, 'Download sudah berhasil', 'Download succeeded')}</span>
                              </div>
                              <a
                                href={activeUrl}
                                download={downloadFilename}
                                onClick={triggerDownload}
                                title={tr(lang, 'Ulangi download', 'Download again')}
                                aria-label={tr(lang, 'Ulangi download', 'Download again')}
                                className="h-8 px-2.5 rounded bg-[#10B981] hover:bg-[#059669] text-white text-xs font-medium inline-flex items-center justify-center gap-1 transition-colors shrink-0"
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
                              className="flex-1 h-8 px-3 rounded bg-[#10B981] hover:bg-[#059669] text-white text-xs font-medium inline-flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap"
                            >
                              <Download className="w-3.5 h-3.5" />
                              <span>{isMp4 ? tr(lang, 'Unduh MP4', 'Download MP4') : tr(lang, 'Unduh WebM', 'Download WebM')}</span>
                            </a>
                          )}
                          <button
                            type="button"
                            onClick={() => onDeleteRecording(clip.id)}
                            aria-label={tr(lang, 'Hapus rekaman', 'Delete recording')}
                            className="h-8 w-8 rounded bg-white dark:bg-zinc-900 hover:bg-red-50 dark:hover:bg-red-950/50 border border-slate-200 dark:border-zinc-800 text-slate-500 dark:text-zinc-400 hover:text-red-600 dark:hover:text-red-400 flex items-center justify-center transition-colors cursor-pointer shrink-0"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      );
                    })()}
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
