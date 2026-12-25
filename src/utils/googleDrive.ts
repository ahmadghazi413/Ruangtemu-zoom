import firebaseConfig from '../../firebase-applet-config.json';

export const TARGET_DRIVE_EMAIL = 'supportziiyou@gmail.com';
export const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
export const DRIVE_RETENTION_MS = 24 * 60 * 60 * 1000;
export const DRIVE_FOLDER_NAME = 'ZiiYou Recordings';

export interface DriveAccountInfo {
  emailAddress: string;
  displayName: string;
  photoLink?: string;
  quotaLimitBytes?: number;
  quotaUsageBytes?: number;
  folderId?: string;
  folderUrl?: string;
}

export interface DriveRecordingFile {
  id: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  createdTimeMs: number;
  expiresAtMs: number;
  isExpired: boolean;
  webViewLink: string;
  webContentLink?: string;
  roomCode?: string;
  durationSec?: number;
}

interface GisTokenResponse {
  access_token?: string;
  expires_in?: number;
  scope?: string;
  error?: string;
  error_description?: string;
}

interface GisTokenClient {
  requestAccessToken: (overrideConfig?: { prompt?: string; hint?: string }) => void;
}

interface GoogleIdentityGlobal {
  accounts?: {
    oauth2?: {
      initTokenClient: (config: {
        client_id: string;
        scope: string;
        hint?: string;
        prompt?: string;
        callback: (response: GisTokenResponse) => void;
        error_callback?: (err: { type?: string; message?: string }) => void;
      }) => GisTokenClient;
      revoke?: (token: string, done?: () => void) => void;
    };
  };
}

declare global {
  interface Window {
    google?: GoogleIdentityGlobal;
  }
}

// Strictly in-memory token storage (never persisted to localStorage or sessionStorage)
let cachedAccessToken: string | null = null;
let cachedTokenExpiresAt = 0;
let cachedAccount: DriveAccountInfo | null = null;
let gisScriptPromise: Promise<void> | null = null;

type DriveStateListener = (state: {
  connected: boolean;
  account: DriveAccountInfo | null;
}) => void;
const listeners = new Set<DriveStateListener>();

function notifyListeners(): void {
  const snapshot = {
    connected: hasValidDriveToken(),
    account: cachedAccount,
  };
  for (const listener of listeners) {
    try {
      listener(snapshot);
    } catch {
      // ignore listener errors
    }
  }
}

export function subscribeDriveAuthState(listener: DriveStateListener): () => void {
  listeners.add(listener);
  listener({ connected: hasValidDriveToken(), account: cachedAccount });
  return () => {
    listeners.delete(listener);
  };
}

export function hasValidDriveToken(): boolean {
  return Boolean(cachedAccessToken && Date.now() < cachedTokenExpiresAt - 30_000);
}

export function getCachedDriveAccount(): DriveAccountInfo | null {
  return hasValidDriveToken() ? cachedAccount : null;
}

export function clearDriveToken(): void {
  cachedAccessToken = null;
  cachedTokenExpiresAt = 0;
  cachedAccount = null;
  notifyListeners();
}

function getDriveClientId(): string {
  return typeof firebaseConfig.oAuthClientId === 'string'
    ? firebaseConfig.oAuthClientId.trim()
    : '';
}

function loadGisScript(): Promise<void> {
  if (typeof window === 'undefined') {
    return Promise.reject(new Error('Google Identity Services only runs in the browser.'));
  }
  if (window.google?.accounts?.oauth2?.initTokenClient) {
    return Promise.resolve();
  }
  if (gisScriptPromise) return gisScriptPromise;

  gisScriptPromise = new Promise<void>((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>(
      'script[src="https://accounts.google.com/gsi/client"]',
    );
    if (existing) {
      existing.addEventListener('load', () => resolve(), { once: true });
      existing.addEventListener(
        'error',
        () => {
          gisScriptPromise = null;
          reject(new Error('Gagal memuat Google Identity Services.'));
        },
        { once: true },
      );
      return;
    }

    const script = document.createElement('script');
    script.src = 'https://accounts.google.com/gsi/client';
    script.async = true;
    script.defer = true;
    script.onload = () => resolve();
    script.onerror = () => {
      gisScriptPromise = null;
      reject(new Error('Gagal memuat script otentikasi Google Drive. Periksa koneksi internet Anda.'));
    };
    document.head.appendChild(script);
  });

  return gisScriptPromise;
}

export class DriveAuthError extends Error {
  status?: number;
  constructor(message: string, status?: number) {
    super(message);
    this.name = 'DriveAuthError';
    this.status = status;
  }
}

async function driveFetch(url: string, init: RequestInit = {}): Promise<Response> {
  if (!hasValidDriveToken() || !cachedAccessToken) {
    clearDriveToken();
    throw new DriveAuthError('Sesi Google Drive belum terhubung atau sudah kedaluwarsa.', 401);
  }
  const headers = new Headers(init.headers);
  headers.set('Authorization', `Bearer ${cachedAccessToken}`);
  const resp = await fetch(url, { ...init, headers });
  if (resp.status === 401) {
    clearDriveToken();
    throw new DriveAuthError('Izin Google Drive berakhir. Silakan hubungkan ulang akun Google Drive.', 401);
  }
  return resp;
}

export async function fetchDriveAccountInfo(notify = true): Promise<DriveAccountInfo> {
  const resp = await driveFetch(
    'https://www.googleapis.com/drive/v3/about?fields=user(emailAddress,displayName,photoLink),storageQuota(limit,usage)',
  );
  if (!resp.ok) {
    const raw = (await resp.text().catch(() => '')).slice(0, 350);
    if (resp.status === 403 && raw.toLowerCase().includes('has not been used')) {
      throw new Error(
        'Google Drive API belum aktif di proyek Google Cloud ziiyou-app (403). Buka Drive API Library di Cloud Console lalu klik Enable.',
      );
    }
    throw new Error(`Google Drive menolak permintaan info akun (HTTP ${resp.status}). ${raw}`);
  }
  const data = (await resp.json().catch(() => null)) as {
    user?: { emailAddress?: string; displayName?: string; photoLink?: string };
    storageQuota?: { limit?: string; usage?: string };
  } | null;
  if (!data?.user) {
    throw new Error('Respons Google Drive tidak menyertakan informasi akun.');
  }
  const info: DriveAccountInfo = {
    emailAddress: typeof data.user.emailAddress === 'string' ? data.user.emailAddress : '',
    displayName: typeof data.user.displayName === 'string' ? data.user.displayName : 'Google Drive',
    photoLink: typeof data.user.photoLink === 'string' ? data.user.photoLink : undefined,
    quotaLimitBytes: data.storageQuota?.limit ? Number(data.storageQuota.limit) : undefined,
    quotaUsageBytes: data.storageQuota?.usage ? Number(data.storageQuota.usage) : undefined,
    folderId: cachedAccount?.folderId,
    folderUrl: cachedAccount?.folderUrl,
  };
  cachedAccount = info;
  if (notify) {
    notifyListeners();
  }
  return info;
}

export async function connectGoogleDrive(
  preferredEmail = TARGET_DRIVE_EMAIL,
): Promise<{ accessToken: string; account: DriveAccountInfo | null }> {
  const clientId = getDriveClientId();
  if (!clientId) {
    throw new Error('OAuth Client ID Google Drive belum tersedia di konfigurasi aplikasi.');
  }
  await loadGisScript();
  const oauth2 = window.google?.accounts?.oauth2;
  if (!oauth2?.initTokenClient) {
    throw new Error('Layanan login Google Drive tidak tersedia di browser ini.');
  }

  const token = await new Promise<{ accessToken: string; expiresIn: number; scope: string }>((resolve, reject) => {
    const client = oauth2.initTokenClient({
      client_id: clientId,
      scope: DRIVE_SCOPE,
      hint: preferredEmail,
      prompt: 'select_account consent',
      callback: (response) => {
        if (response.error || !response.access_token) {
          reject(
            new Error(
              response.error_description ||
                response.error ||
                'Koneksi Google Drive dibatalkan atau ditolak.',
            ),
          );
          return;
        }
        resolve({
          accessToken: response.access_token,
          expiresIn: typeof response.expires_in === 'number' ? response.expires_in : 3600,
          scope: typeof response.scope === 'string' ? response.scope : '',
        });
      },
      error_callback: (err) => {
        if (err?.type === 'popup_closed') {
          reject(new Error('Jendela pemilihan akun Google Drive ditutup sebelum selesai.'));
          return;
        }
        if (err?.type === 'popup_failed_to_open') {
          reject(new Error('Popup Google Drive diblokir browser. Izinkan popup lalu coba lagi.'));
          return;
        }
        reject(new Error(err?.message || 'Gagal membuka jendela izin Google Drive.'));
      },
    });
    client.requestAccessToken({ prompt: 'select_account consent', hint: preferredEmail });
  });

  if (token.scope && !token.scope.includes('drive.file')) {
    throw new Error(
      'Izin Google Drive belum dicentang saat login. Silakan ulangi dan centang kotak izin Google Drive.',
    );
  }

  cachedAccessToken = token.accessToken;
  cachedTokenExpiresAt = Date.now() + Math.max(60, token.expiresIn) * 1000;
  cachedAccount = {
    emailAddress: '',
    displayName: 'Google Drive',
  };

  try {
    // Verify Drive API is actually accessible and create the dedicated folder right away
    const [account, folderId] = await Promise.all([
      fetchDriveAccountInfo(false),
      ensureZiiYouFolder(),
    ]);
    const enriched: DriveAccountInfo = {
      ...account,
      folderId,
      folderUrl: `https://drive.google.com/drive/folders/${folderId}`,
    };
    cachedAccount = enriched;
    notifyListeners();
    return { accessToken: token.accessToken, account: enriched };
  } catch (err) {
    clearDriveToken();
    throw err;
  }
}

export function disconnectGoogleDrive(): void {
  const tokenToRevoke = cachedAccessToken;
  clearDriveToken();
  try {
    if (tokenToRevoke && window.google?.accounts?.oauth2?.revoke) {
      window.google.accounts.oauth2.revoke(tokenToRevoke);
    }
  } catch {
    // ignore revoke errors
  }
}

async function ensureZiiYouFolder(): Promise<string> {
  const query = encodeURIComponent(
    "mimeType = 'application/vnd.google-apps.folder' and appProperties has { key='ziiyouApp' and value='recordings-folder' } and trashed = false",
  );
  const searchResp = await driveFetch(
    `https://www.googleapis.com/drive/v3/files?q=${query}&fields=files(id,name)&pageSize=5`,
  );
  if (!searchResp.ok) {
    const detail = (await searchResp.text().catch(() => '')).slice(0, 200);
    throw new Error(`Gagal memeriksa folder "${DRIVE_FOLDER_NAME}" di Google Drive (${searchResp.status}). ${detail}`);
  }
  const searchJson = (await searchResp.json().catch(() => null)) as {
    files?: Array<{ id?: string }>;
  } | null;
  const existingId = searchJson?.files?.[0]?.id;
  if (existingId) return existingId;

  const createResp = await driveFetch('https://www.googleapis.com/drive/v3/files?fields=id', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: DRIVE_FOLDER_NAME,
      mimeType: 'application/vnd.google-apps.folder',
      appProperties: {
        ziiyouApp: 'recordings-folder',
      },
    }),
  });
  if (!createResp.ok) {
    const detail = (await createResp.text().catch(() => '')).slice(0, 200);
    throw new Error(`Gagal membuat folder "${DRIVE_FOLDER_NAME}" di Google Drive (${createResp.status}). ${detail}`);
  }
  const created = (await createResp.json()) as { id?: string };
  if (!created?.id) {
    throw new Error('Folder Google Drive tidak mengembalikan ID.');
  }
  return created.id;
}

export interface UploadDriveRecordingParams {
  blob: Blob;
  filename: string;
  mimeType?: string;
  createdAt?: number;
  roomCode?: string;
  durationSec?: number;
  onProgress?: (percent: number) => void;
}

export async function uploadRecordingToDrive(
  params: UploadDriveRecordingParams,
): Promise<DriveRecordingFile> {
  if (!hasValidDriveToken() || !cachedAccessToken) {
    clearDriveToken();
    throw new DriveAuthError('Hubungkan Google Drive terlebih dahulu sebelum mengunggah.', 401);
  }

  const folderId = await ensureZiiYouFolder();
  const createdAtMs = params.createdAt || Date.now();
  const expiresAtMs = createdAtMs + DRIVE_RETENTION_MS;
  const rawType = params.mimeType || params.blob.type || 'video/webm';
  const contentType = rawType.split(';')[0]?.trim() || 'video/webm';

  const metadata = {
    name: params.filename,
    parents: [folderId],
    mimeType: contentType,
    description: 'Rekaman rapat ZiiYou — dijadwalkan untuk dihapus setelah 24 jam.',
    appProperties: {
      ziiyouManaged: 'true',
      ziiyouCreatedAt: String(createdAtMs),
      ziiyouExpiresAt: String(expiresAtMs),
      ...(params.roomCode ? { ziiyouRoomCode: params.roomCode.slice(0, 60) } : {}),
      ...(typeof params.durationSec === 'number'
        ? { ziiyouDurationSec: String(Math.round(params.durationSec)) }
        : {}),
    },
  };

  // Initiate Google Drive v3 resumable upload session (handles large 60-minute+ videos cleanly)
  const initResp = await driveFetch(
    'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id,name,mimeType,size,createdTime,webViewLink,webContentLink,appProperties',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json; charset=UTF-8',
        'X-Upload-Content-Type': contentType,
        'X-Upload-Content-Length': String(params.blob.size),
      },
      body: JSON.stringify(metadata),
    },
  );

  if (!initResp.ok) {
    const detail = (await initResp.text().catch(() => '')).slice(0, 200);
    throw new Error(`Gagal memulai upload ke Google Drive (${initResp.status}). ${detail}`);
  }

  const uploadUrl = initResp.headers.get('Location');
  if (!uploadUrl) {
    throw new Error('Google Drive tidak mengembalikan sesi upload resumable.');
  }

  const uploadedMeta = await new Promise<Record<string, unknown>>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', uploadUrl, true);
    xhr.setRequestHeader('Content-Type', contentType);
    xhr.upload.onprogress = (ev) => {
      if (ev.lengthComputable && ev.total > 0 && params.onProgress) {
        const pct = Math.min(99, Math.round((ev.loaded / ev.total) * 100));
        params.onProgress(pct);
      }
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        params.onProgress?.(100);
        try {
          resolve(JSON.parse(xhr.responseText || '{}') as Record<string, unknown>);
        } catch {
          resolve({});
        }
        return;
      }
      if (xhr.status === 401) {
        clearDriveToken();
        reject(new DriveAuthError('Sesi Google Drive berakhir saat upload.', 401));
        return;
      }
      reject(new Error(`Upload ke Google Drive gagal (HTTP ${xhr.status}).`));
    };
    xhr.onerror = () => reject(new Error('Koneksi terputus saat mengunggah ke Google Drive.'));
    xhr.onabort = () => reject(new Error('Upload ke Google Drive dibatalkan.'));
    xhr.send(params.blob);
  });

  const fileId = typeof uploadedMeta.id === 'string' ? uploadedMeta.id : '';
  return {
    id: fileId,
    name: typeof uploadedMeta.name === 'string' ? uploadedMeta.name : params.filename,
    mimeType: typeof uploadedMeta.mimeType === 'string' ? uploadedMeta.mimeType : contentType,
    sizeBytes: uploadedMeta.size ? Number(uploadedMeta.size) : params.blob.size,
    createdTimeMs: createdAtMs,
    expiresAtMs,
    isExpired: Date.now() >= expiresAtMs,
    webViewLink:
      typeof uploadedMeta.webViewLink === 'string'
        ? uploadedMeta.webViewLink
        : fileId
          ? `https://drive.google.com/file/d/${fileId}/view`
          : 'https://drive.google.com/drive/my-drive',
    webContentLink:
      typeof uploadedMeta.webContentLink === 'string' ? uploadedMeta.webContentLink : undefined,
    roomCode: params.roomCode,
    durationSec: params.durationSec,
  };
}

export async function listZiiYouDriveRecordings(): Promise<DriveRecordingFile[]> {
  const query = encodeURIComponent(
    "appProperties has { key='ziiyouManaged' and value='true' } and trashed = false",
  );
  const fields = encodeURIComponent(
    'files(id,name,mimeType,size,createdTime,webViewLink,webContentLink,appProperties)',
  );
  const resp = await driveFetch(
    `https://www.googleapis.com/drive/v3/files?q=${query}&orderBy=createdTime%20desc&pageSize=100&fields=${fields}`,
  );
  if (!resp.ok) {
    const detail = (await resp.text().catch(() => '')).slice(0, 200);
    throw new Error(`Gagal memuat daftar rekaman Google Drive (${resp.status}). ${detail}`);
  }
  const json = (await resp.json().catch(() => null)) as {
    files?: Array<{
      id?: string;
      name?: string;
      mimeType?: string;
      size?: string;
      createdTime?: string;
      webViewLink?: string;
      webContentLink?: string;
      appProperties?: Record<string, string>;
    }>;
  } | null;

  const now = Date.now();
  return (json?.files || [])
    .filter((f): f is Required<Pick<typeof f, 'id' | 'name'>> & typeof f => Boolean(f.id && f.name))
    .map((f) => {
      const createdFromApp = Number(f.appProperties?.ziiyouCreatedAt);
      const createdTimeMs =
        Number.isFinite(createdFromApp) && createdFromApp > 0
          ? createdFromApp
          : f.createdTime
            ? Date.parse(f.createdTime)
            : now;
      const expiresFromApp = Number(f.appProperties?.ziiyouExpiresAt);
      const expiresAtMs =
        Number.isFinite(expiresFromApp) && expiresFromApp > 0
          ? expiresFromApp
          : createdTimeMs + DRIVE_RETENTION_MS;
      const durationFromApp = Number(f.appProperties?.ziiyouDurationSec);

      return {
        id: f.id,
        name: f.name,
        mimeType: f.mimeType || 'video/webm',
        sizeBytes: f.size ? Number(f.size) : 0,
        createdTimeMs,
        expiresAtMs,
        isExpired: now >= expiresAtMs,
        webViewLink: f.webViewLink || `https://drive.google.com/file/d/${f.id}/view`,
        webContentLink: f.webContentLink,
        roomCode: f.appProperties?.ziiyouRoomCode,
        durationSec:
          Number.isFinite(durationFromApp) && durationFromApp > 0 ? durationFromApp : undefined,
      };
    })
    .sort((a, b) => b.createdTimeMs - a.createdTimeMs);
}

export async function deleteDriveRecording(fileId: string): Promise<void> {
  const resp = await driveFetch(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}`,
    { method: 'DELETE' },
  );
  if (!resp.ok && resp.status !== 204 && resp.status !== 404) {
    const detail = (await resp.text().catch(() => '')).slice(0, 200);
    throw new Error(`Gagal menghapus file dari Google Drive (${resp.status}). ${detail}`);
  }
}
