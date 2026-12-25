export const RECORDING_RETENTION_MS = 24 * 60 * 60 * 1000;
export const MAX_RECORDING_SECONDS = 60 * 60; // 60 minutes auto-cutoff

export interface StoredRecordingRecord {
  id: string;
  roomCode: string;
  filename: string;
  durationSec: number;
  createdAt: number;
  expiresAt: number;
  autoStopped?: boolean;
  sizeBytes: number;
  watermarkedSizeBytes?: number;
  mimeType: string;
  cleanBlob: Blob;
  watermarkedBlob?: Blob | null;
}

const DB_NAME = 'ziiyou_recordings_db';
const DB_VERSION = 1;
const STORE_NAME = 'recordings';

function openRecordingsDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          const store = db.createObjectStore(STORE_NAME, { keyPath: 'id' });
          store.createIndex('expiresAt', 'expiresAt', { unique: false });
          store.createIndex('createdAt', 'createdAt', { unique: false });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function saveStoredRecording(record: StoredRecordingRecord): Promise<void> {
  const db = await openRecordingsDb();
  if (!db) return;
  try {
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      store.put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    });
  } finally {
    db.close();
  }
}

export async function deleteStoredRecording(id: string): Promise<void> {
  const db = await openRecordingsDb();
  if (!db) return;
  try {
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      store.delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    });
  } finally {
    db.close();
  }
}

export async function loadValidStoredRecordings(): Promise<StoredRecordingRecord[]> {
  const db = await openRecordingsDb();
  if (!db) return [];
  const now = Date.now();
  try {
    const all = await new Promise<StoredRecordingRecord[]>((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.getAll();
      req.onsuccess = () => resolve(Array.isArray(req.result) ? (req.result as StoredRecordingRecord[]) : []);
      req.onerror = () => resolve([]);
    });

    const expiredIds = all.filter((item) => !item || item.expiresAt <= now).map((item) => item?.id).filter(Boolean);
    if (expiredIds.length > 0) {
      await new Promise<void>((resolve) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        const store = tx.objectStore(STORE_NAME);
        for (const id of expiredIds) {
          store.delete(id);
        }
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
        tx.onabort = () => resolve();
      });
    }

    return all
      .filter((item) => item && item.expiresAt > now && item.cleanBlob instanceof Blob && item.cleanBlob.size > 0)
      .sort((a, b) => b.createdAt - a.createdAt);
  } catch {
    return [];
  } finally {
    db.close();
  }
}

export function formatRemainingRetention(
  expiresAt?: number,
  now = Date.now(),
  lang: 'id' | 'en' = 'id',
): string {
  if (!expiresAt) return lang === 'en' ? 'Valid 24h' : 'Berlaku 24 jam';
  const diffMs = Math.max(0, expiresAt - now);
  if (diffMs === 0) return lang === 'en' ? 'Expired' : 'Kedaluwarsa';
  const totalMinutes = Math.ceil(diffMs / 60_000);
  const hours = Math.floor(totalMinutes / 60);
  const mins = totalMinutes % 60;
  if (hours > 0) {
    return lang === 'en' ? `${hours}h ${mins}m left` : `Tersisa ${hours}j ${mins}m`;
  }
  return lang === 'en' ? `${mins}m left` : `Tersisa ${mins} menit`;
}

const RECORDING_PARTS_STORAGE_KEY = 'ziiyou_recording_parts_v1';
const RECORDING_DL_COUNTS_STORAGE_KEY = 'ziiyou_recording_dl_counts_v1';

export function getActiveRecordingBrandSlug(): 'ziiyou' | 'rapatonline' {
  if (typeof window === 'undefined') return 'ziiyou';
  return window.location.hostname.toLowerCase().includes('rapatonline') ? 'rapatonline' : 'ziiyou';
}

function readJsonMap(key: string): Record<string, number> {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object') return {};
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof v === 'number' && Number.isFinite(v) && v >= 0) {
        out[k] = Math.floor(v);
      }
    }
    return out;
  } catch {
    return {};
  }
}

function writeJsonMap(key: string, map: Record<string, number>): void {
  try {
    // Keep the map compact by keeping up to 200 entries
    const entries = Object.entries(map);
    const trimmed = entries.length > 200 ? Object.fromEntries(entries.slice(-200)) : map;
    window.localStorage.setItem(key, JSON.stringify(trimmed));
  } catch {
    // Ignore storage quota errors
  }
}

export function buildRecordingFilename(params: {
  roomCode?: string;
  meetingTitle?: string;
  createdAt: number;
  ext: 'mp4' | 'webm';
  existingFilenames?: string[];
}): string {
  const brandSlug = getActiveRecordingBrandSlug();
  const d = new Date(params.createdAt);
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const yy = String(d.getFullYear()).slice(-2);
  // OS filesystems disallow '/', so use '-' (e.g. 11-12-26)
  const dateStr = `${dd}-${mm}-${yy}`;

  const rawSource = (params.meetingTitle || params.roomCode || 'rapat').trim();
  const safeTitle =
    rawSource
      .replace(/[\\/:*?"<>|]+/g, ' ')
      .replace(/\s+/g, ' ')
      .slice(0, 60)
      .trim() || 'rapat';

  const prefix = `${brandSlug} ${dateStr} ${safeTitle}`;
  const partKey = `${brandSlug}|${dateStr}|${safeTitle.toLowerCase()}`;

  const partsMap = readJsonMap(RECORDING_PARTS_STORAGE_KEY);
  let maxPart = partsMap[partKey] || 0;

  if (params.existingFilenames && params.existingFilenames.length > 0) {
    const escapedPrefix = prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const partRegex = new RegExp(`^${escapedPrefix}\\s+Part\\s+(\\d+)\\.`, 'i');
    for (const existing of params.existingFilenames) {
      const m = existing.match(partRegex);
      if (m) {
        const parsed = Number(m[1]);
        if (Number.isFinite(parsed) && parsed > maxPart) {
          maxPart = parsed;
        }
      }
    }
  }

  const nextPart = maxPart + 1;
  partsMap[partKey] = nextPart;
  writeJsonMap(RECORDING_PARTS_STORAGE_KEY, partsMap);

  return `${prefix} Part ${nextPart}.${params.ext}`;
}

export function buildWatermarkedBaseFilename(
  baseFilename: string,
  includeLogo: boolean,
  brandSlug: string,
): string {
  if (!includeLogo) return baseFilename;
  const startsWithBrand = baseFilename.toLowerCase().startsWith(`${brandSlug.toLowerCase()} `);
  const suffix = startsWithBrand ? '-watermark' : `-${brandSlug}`;
  return baseFilename.replace(/(\.[^.]+)$/, `${suffix}$1`);
}

export function getRecordingDownloadCount(dlKey: string): number {
  const counts = readJsonMap(RECORDING_DL_COUNTS_STORAGE_KEY);
  return counts[dlKey] || 0;
}

export function incrementRecordingDownloadCount(dlKey: string): number {
  const counts = readJsonMap(RECORDING_DL_COUNTS_STORAGE_KEY);
  const next = (counts[dlKey] || 0) + 1;
  counts[dlKey] = next;
  writeJsonMap(RECORDING_DL_COUNTS_STORAGE_KEY, counts);
  return next;
}

export function formatIndexedDownloadFilename(baseFilename: string, previousCount: number): string {
  if (previousCount <= 0) return baseFilename;
  const copyIndex = previousCount + 1;
  if (/\.[^.]+$/.test(baseFilename)) {
    return baseFilename.replace(/(\.[^.]+)$/, ` (${copyIndex})$1`);
  }
  return `${baseFilename} (${copyIndex})`;
}

