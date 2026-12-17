import type { MeetingRecord, ScheduledInviteInfo } from '../types';

const GUEST_MEETINGS_KEY = 'ruangtemu_guest_meetings_v1';

/**
 * Strictly enforces room names without spaces (lowercase letters, digits, '-' and '_').
 * Replaces spaces with '-' while typing so users can naturally see words separated without spaces.
 */
export function normalizeRoomInput(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/\s+/g, '-')
    .replace(/[^a-z0-9\-_]/g, '')
    .replace(/-{2,}/g, '-')
    .slice(0, 48);
}

export function buildInviteUrl(params: {
  roomCode: string;
  title?: string;
  scheduledAt?: number;
}): string {
  const url = new URL(window.location.origin + '/');
  url.searchParams.set('room', normalizeRoomInput(params.roomCode) || 'ruang-utama');
  if (params.title?.trim()) {
    url.searchParams.set('title', params.title.trim().slice(0, 80));
  }
  if (params.scheduledAt && Number.isFinite(params.scheduledAt) && params.scheduledAt > 0) {
    url.searchParams.set('sched', String(Math.round(params.scheduledAt)));
  }
  return url.toString();
}

export function parseInviteFromUrl(search: string): ScheduledInviteInfo | null {
  const params = new URLSearchParams(search);
  const rawRoom = params.get('room');
  if (!rawRoom) return null;
  const roomCode = normalizeRoomInput(rawRoom);
  if (roomCode.length < 3) return null;

  const title = params.get('title')?.trim().slice(0, 80) || undefined;
  const schedRaw = params.get('sched');
  const schedNum = schedRaw ? Number(schedRaw) : NaN;
  const scheduledAt = Number.isFinite(schedNum) && schedNum > 0 ? schedNum : undefined;

  return {
    roomCode,
    title,
    scheduledAt,
  };
}

export function formatScheduleDateTime(ms: number): string {
  try {
    return new Intl.DateTimeFormat('id-ID', {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(ms));
  } catch {
    return new Date(ms).toLocaleString('id-ID');
  }
}

export function toDateTimeLocalValue(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function formatInviteMessage(params: {
  title?: string;
  roomCode: string;
  scheduledAt?: number;
  password?: string;
  url: string;
}): string {
  const lines: string[] = [];
  lines.push(`Undangan Rapat RapatOnline${params.title?.trim() ? `: ${params.title.trim()}` : ''}`);
  if (params.scheduledAt && params.scheduledAt > 0) {
    lines.push(`Jadwal: ${formatScheduleDateTime(params.scheduledAt)}`);
  }
  lines.push(`Nama Ruangan: ${params.roomCode}`);
  if (params.password?.trim()) {
    lines.push(`Password: ${params.password.trim()}`);
  }
  lines.push(`Link Gabung: ${params.url}`);
  return lines.join('\n');
}

export function loadGuestMeetings(): MeetingRecord[] {
  try {
    const raw = window.localStorage.getItem(GUEST_MEETINGS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is MeetingRecord => Boolean(item && typeof item.id === 'string' && typeof item.roomCode === 'string'));
  } catch {
    return [];
  }
}

export function saveGuestMeeting(record: MeetingRecord): MeetingRecord[] {
  const current = loadGuestMeetings().filter((m) => m.id !== record.id);
  const next = [record, ...current].slice(0, 20);
  try {
    window.localStorage.setItem(GUEST_MEETINGS_KEY, JSON.stringify(next));
  } catch {
    // ignore storage quota errors
  }
  return next;
}

export function deleteGuestMeeting(id: string): MeetingRecord[] {
  const next = loadGuestMeetings().filter((m) => m.id !== id);
  try {
    window.localStorage.setItem(GUEST_MEETINGS_KEY, JSON.stringify(next));
  } catch {
    // ignore
  }
  return next;
}
