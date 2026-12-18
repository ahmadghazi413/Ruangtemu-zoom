import type { MeetingRecord, ScheduledInviteInfo } from '../types';
import { getDateLocale, type AppLang } from './i18n';

const GUEST_MEETINGS_KEY = 'ruangtemu_guest_meetings_v1';

export const ROOM_CODE_PREFIX = 'ziiyou-';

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

/**
 * Extracts the editable suffix after `ziiyou-` so users never double-type the locked prefix,
 * and handles pasted invite URLs cleanly.
 */
export function extractRoomSuffix(raw: string): string {
  let text = raw.trim();
  if (text.includes('room=')) {
    try {
      const parsedUrl = new URL(text.startsWith('http') ? text : `https://ziiyou.com/${text}`);
      const roomParam = parsedUrl.searchParams.get('room');
      if (roomParam) text = roomParam;
    } catch {
      const match = /[?&]room=([^&#]+)/i.exec(text);
      if (match?.[1]) text = decodeURIComponent(match[1]);
    }
  }
  const normalized = normalizeRoomInput(text);
  const withoutPrefix = normalized.startsWith(ROOM_CODE_PREFIX)
    ? normalized.slice(ROOM_CODE_PREFIX.length)
    : normalized.startsWith('ziiyouroom-')
      ? normalized.slice('ziiyouroom-'.length)
      : normalized;
  return withoutPrefix.replace(/^-+/, '').slice(0, 48 - ROOM_CODE_PREFIX.length);
}

export function combineRoomWithPrefix(suffixOrFull: string): string {
  const cleanSuffix = extractRoomSuffix(suffixOrFull);
  if (!cleanSuffix) return '';
  return `${ROOM_CODE_PREFIX}${cleanSuffix}`.slice(0, 48);
}

export function buildInviteUrl(params: {
  roomCode: string;
  title?: string;
  scheduledAt?: number;
  scheduledEndAt?: number;
}): string {
  const url = new URL(window.location.origin + '/');
  url.searchParams.set('room', normalizeRoomInput(params.roomCode) || `${ROOM_CODE_PREFIX}utama`);
  if (params.title?.trim()) {
    url.searchParams.set('title', params.title.trim().slice(0, 80));
  }
  if (params.scheduledAt && Number.isFinite(params.scheduledAt) && params.scheduledAt > 0) {
    url.searchParams.set('sched', String(Math.round(params.scheduledAt)));
  }
  if (params.scheduledEndAt && Number.isFinite(params.scheduledEndAt) && params.scheduledEndAt > 0) {
    url.searchParams.set('schedEnd', String(Math.round(params.scheduledEndAt)));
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
  const schedEndRaw = params.get('schedEnd');
  const schedEndNum = schedEndRaw ? Number(schedEndRaw) : NaN;
  const scheduledEndAt =
    Number.isFinite(schedEndNum) && schedEndNum > 0 && (!scheduledAt || schedEndNum > scheduledAt)
      ? schedEndNum
      : undefined;

  return {
    roomCode,
    title,
    scheduledAt,
    scheduledEndAt,
  };
}

export function formatScheduleDateTime(ms: number, lang: AppLang = 'id'): string {
  const locale = getDateLocale(lang);
  try {
    return new Intl.DateTimeFormat(locale, {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(ms));
  } catch {
    return new Date(ms).toLocaleString(locale);
  }
}

export function formatScheduleRange(startMs: number, endMs?: number, lang: AppLang = 'id'): string {
  const startLabel = formatScheduleDateTime(startMs, lang);
  if (!endMs || endMs <= startMs) return startLabel;
  try {
    const startDate = new Date(startMs);
    const endDate = new Date(endMs);
    const sameDay =
      startDate.getFullYear() === endDate.getFullYear() &&
      startDate.getMonth() === endDate.getMonth() &&
      startDate.getDate() === endDate.getDate();
    if (sameDay) {
      const endTime = new Intl.DateTimeFormat(getDateLocale(lang), {
        hour: '2-digit',
        minute: '2-digit',
      }).format(endDate);
      return `${startLabel} – ${endTime}`;
    }
    return `${startLabel} – ${formatScheduleDateTime(endMs, lang)}`;
  } catch {
    return startLabel;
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
  scheduledEndAt?: number;
  password?: string;
  url: string;
  lang?: AppLang;
}): string {
  const lang = params.lang ?? 'id';
  const lines: string[] = [];
  const isZiiYou =
    typeof window === 'undefined' || !window.location.hostname.toLowerCase().includes('rapatonline');
  const brandLabel = isZiiYou ? 'Zii You!' : 'RapatOnline';
  lines.push(
    lang === 'en'
      ? `${brandLabel} Meeting Invitation${params.title?.trim() ? `: ${params.title.trim()}` : ''}`
      : `Undangan Rapat ${brandLabel}${params.title?.trim() ? `: ${params.title.trim()}` : ''}`,
  );
  if (params.scheduledAt && params.scheduledAt > 0) {
    lines.push(
      lang === 'en'
        ? `Schedule: ${formatScheduleRange(params.scheduledAt, params.scheduledEndAt, lang)}${
            params.scheduledEndAt ? ' (estimated end)' : ''
          }`
        : `Jadwal: ${formatScheduleRange(params.scheduledAt, params.scheduledEndAt, lang)}${
            params.scheduledEndAt ? ' (perkiraan selesai)' : ''
          }`,
    );
  }
  lines.push(`${lang === 'en' ? 'Room Name' : 'Nama Ruangan'}: ${params.roomCode}`);
  if (params.password?.trim()) {
    lines.push(`Password: ${params.password.trim()}`);
  }
  lines.push(`${lang === 'en' ? 'Join Link' : 'Link Gabung'}: ${params.url}`);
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
