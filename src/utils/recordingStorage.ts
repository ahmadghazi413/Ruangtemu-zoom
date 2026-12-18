export const RECORDING_RETENTION_MS = 24 * 60 * 60 * 1000;
export const MAX_RECORDING_SECONDS = 30 * 60; // 30 minutes auto-cutoff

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
