import 'dotenv/config';
import crypto from 'crypto';
import dgram from 'dgram';
import express from 'express';
import http from 'http';
import net from 'net';
import path from 'path';
import { fileURLToPath } from 'url';
import { WebSocketServer, WebSocket } from 'ws';
import { GoogleGenAI } from '@google/genai';

import fs from 'fs';
import { AccessToken } from 'livekit-server-sdk';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;

export interface ServerTurnConfig {
  url: string;
  username: string;
  credential: string;
}

const TURN_CONFIG_FILE = path.join(process.cwd(), 'turn-config.json');

function loadStoredTurnConfig(): ServerTurnConfig | null {
  try {
    if (fs.existsSync(TURN_CONFIG_FILE)) {
      const data = fs.readFileSync(TURN_CONFIG_FILE, 'utf-8');
      const parsed = JSON.parse(data) as ServerTurnConfig;
      if (parsed && typeof parsed.url === 'string' && parsed.url.trim()) {
        return {
          url: parsed.url.trim(),
          username: String(parsed.username || '').trim(),
          credential: String(parsed.credential || '').trim(),
        };
      }
    }
  } catch {
    // ignore corrupted config
  }
  return null;
}

function saveStoredTurnConfig(cfg: ServerTurnConfig | null): void {
  try {
    if (cfg && cfg.url) {
      fs.writeFileSync(TURN_CONFIG_FILE, JSON.stringify(cfg, null, 2), 'utf-8');
    } else if (fs.existsSync(TURN_CONFIG_FILE)) {
      fs.unlinkSync(TURN_CONFIG_FILE);
    }
  } catch {
    // ignore
  }
}

let activeTurnConfig: ServerTurnConfig | null = loadStoredTurnConfig();
let turnConfigExplicitlySet = false;
let lastTurnFirestoreCheckAt = 0;
let turnFirestoreFetchPromise: Promise<ServerTurnConfig | null> | null = null;

const MEDIA_HEALTH_INTERVAL_MS = 2 * 60 * 60 * 1000; // Auto-refresh SFU & TURN health every 2 hours

interface MediaHealthState {
  lastCheckedAt: number;
  nextCheckAt: number;
  intervalMs: number;
  sfu: {
    configured: boolean;
    enabled: boolean;
    source: 'env' | 'admin' | 'none';
    url: string;
    healthy: boolean;
    statusCode: number;
    error: string;
  };
  turn: {
    configured: boolean;
    url: string;
    healthy: boolean;
    udpOk: boolean;
    tcpOk: boolean;
    error: string;
  };
  hasIssue: boolean;
}

let mediaHealthState: MediaHealthState = {
  lastCheckedAt: 0,
  nextCheckAt: 0,
  intervalMs: MEDIA_HEALTH_INTERVAL_MS,
  sfu: {
    configured: false,
    enabled: false,
    source: 'none',
    url: '',
    healthy: true,
    statusCode: 0,
    error: '',
  },
  turn: {
    configured: false,
    url: '',
    healthy: true,
    udpOk: false,
    tcpOk: false,
    error: '',
  },
  hasIssue: false,
};
let mediaHealthInFlight: Promise<MediaHealthState> | null = null;

function parseTurnHostPort(rawUrl: string): { host: string; port: number } | null {
  const first = rawUrl.split(',')[0]?.trim() || '';
  if (!first) return null;
  const normalized = first
    .replace(/^(turns?|stun):/i, '')
    .split('?')[0]
    .trim();
  if (!normalized) return null;
  const lastColon = normalized.lastIndexOf(':');
  if (lastColon > 0 && lastColon < normalized.length - 1 && !normalized.endsWith(']')) {
    const host = normalized.slice(0, lastColon).replace(/^\[|\]$/g, '').trim();
    const port = Number(normalized.slice(lastColon + 1));
    if (host && Number.isInteger(port) && port > 0 && port <= 65535) {
      return { host, port };
    }
  }
  const defaultPort = /^turns:/i.test(first) ? 5349 : 3478;
  return { host: normalized.replace(/^\[|\]$/g, ''), port: defaultPort };
}

function probeTurnTcp(host: string, port: number, timeoutMs = 3500): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(ok);
    };
    const socket = net.connect({ host, port });
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
    socket.once('timeout', () => finish(false));
  });
}

function probeTurnUdp(host: string, port: number, timeoutMs = 3500): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    const socket = dgram.createSocket('udp4');
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        socket.close();
      } catch {
        // ignore
      }
      resolve(ok);
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    socket.once('error', () => finish(false));
    socket.once('message', (msg) => {
      // Valid STUN/TURN Allocate response (0x0103 success or 0x0113 401 auth challenge)
      if (msg.length >= 20 && msg.readUInt32BE(4) === 0x2112a442) {
        const msgType = msg.readUInt16BE(0);
        finish(msgType === 0x0103 || msgType === 0x0113);
        return;
      }
      finish(false);
    });

    // RFC 5766 Allocate Request (unauthenticated probe expecting 401 challenge)
    const reqAttr = Buffer.alloc(8);
    reqAttr.writeUInt16BE(0x0019, 0); // REQUESTED-TRANSPORT
    reqAttr.writeUInt16BE(4, 2);
    reqAttr[4] = 17; // UDP
    const header = Buffer.alloc(20);
    header.writeUInt16BE(0x0003, 0); // Allocate Request
    header.writeUInt16BE(reqAttr.length, 2);
    header.writeUInt32BE(0x2112a442, 4);
    crypto.randomBytes(12).copy(header, 8);
    const packet = Buffer.concat([header, reqAttr]);
    socket.send(packet, port, host, (err) => {
      if (err) finish(false);
    });
  });
}

export interface ServerSfuConfig {
  enabled: boolean;
  url: string;
  apiKey: string;
  apiSecret: string;
}

export interface PublicSfuStatus {
  enabled: boolean;
  configured: boolean;
  url: string;
  source: 'env' | 'admin' | 'none';
  authValid?: boolean;
  authError?: string;
}

interface LiveKitValidationCacheEntry {
  key: string;
  reachable: boolean;
  tokenAccepted: boolean;
  authRejected: boolean;
  statusCode: number;
  errorDetail: string;
  checkedAt: number;
  ttlMs: number;
}

let livekitValidationCache: LiveKitValidationCacheEntry | null = null;

function buildLiveKitValidationCacheKey(url: string, apiKey: string, apiSecret: string): string {
  return `${url}|${apiKey}|${crypto.createHash('sha256').update(apiSecret).digest('hex').slice(0, 16)}`;
}

async function validateLiveKitServerAuth(
  url: string,
  apiKey: string,
  apiSecret: string,
  forceRefresh = false,
): Promise<LiveKitValidationCacheEntry> {
  const key = buildLiveKitValidationCacheKey(url, apiKey, apiSecret);
  if (
    !forceRefresh &&
    livekitValidationCache &&
    livekitValidationCache.key === key &&
    Date.now() - livekitValidationCache.checkedAt < livekitValidationCache.ttlMs
  ) {
    return livekitValidationCache;
  }

  let reachable = false;
  let tokenAccepted = false;
  let authRejected = false;
  let statusCode = 0;
  let errorDetail = '';

  try {
    const at = new AccessToken(apiKey, apiSecret, {
      identity: 'server-validate-check',
      name: 'Server Check',
      ttl: '2m',
    });
    at.addGrant({
      roomJoin: true,
      room: 'healthcheck-validate',
      canPublish: false,
      canSubscribe: false,
    });
    const jwt = await at.toJwt();
    const parsed = new URL(url);
    const httpBase = `${parsed.protocol === 'wss:' ? 'https:' : 'http:'}//${parsed.host}`;
    const validateUrl = `${httpBase}/rtc/validate?access_token=${encodeURIComponent(jwt)}&auto_subscribe=0&sdk=js&version=2.26.3`;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4500);
    const resp = await fetch(validateUrl, { method: 'GET', signal: controller.signal });
    clearTimeout(timer);

    statusCode = resp.status;
    const bodyText = (await resp.text().catch(() => '')).trim().slice(0, 200);
    reachable = statusCode > 0 && statusCode < 500;

    if (resp.ok) {
      tokenAccepted = true;
    } else if (statusCode === 401 || statusCode === 403) {
      authRejected = true;
      errorDetail = bodyText || `HTTP ${statusCode}`;
    } else {
      errorDetail = bodyText || `HTTP ${statusCode}`;
    }
  } catch (err) {
    errorDetail = err instanceof Error ? err.message : 'Network error';
  }

  const entry: LiveKitValidationCacheEntry = {
    key,
    reachable,
    tokenAccepted,
    authRejected,
    statusCode,
    errorDetail,
    checkedAt: Date.now(),
    ttlMs: tokenAccepted ? 5 * 60_000 : authRejected ? 60_000 : 15_000,
  };
  if (!forceRefresh || key === buildLiveKitValidationCacheKey(url, apiKey, apiSecret)) {
    livekitValidationCache = entry;
  }
  return entry;
}

function getCachedLiveKitAuth(effective: ReturnType<typeof getEffectiveLiveKitConfig>): LiveKitValidationCacheEntry | null {
  if (!effective.enabled || !effective.configured) return null;
  const key = buildLiveKitValidationCacheKey(effective.url, effective.apiKey, effective.apiSecret);
  if (
    livekitValidationCache &&
    livekitValidationCache.key === key &&
    Date.now() - livekitValidationCache.checkedAt < livekitValidationCache.ttlMs
  ) {
    return livekitValidationCache;
  }
  return null;
}

const ADMIN_EMAIL = 'ahmadghazi413@gmail.com';
const SFU_CONFIG_FILE = path.join(process.cwd(), 'sfu-config.json');

function loadFirebaseClientConfig(): {
  apiKey: string;
  authDomain: string;
  oAuthClientId: string;
  projectId: string;
  firestoreDatabaseId: string;
} {
  try {
    const cfgPath = path.join(__dirname, 'firebase-applet-config.json');
    if (fs.existsSync(cfgPath)) {
      const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf-8')) as {
        apiKey?: unknown;
        authDomain?: unknown;
        oAuthClientId?: unknown;
        projectId?: unknown;
        firestoreDatabaseId?: unknown;
      };
      return {
        apiKey: typeof parsed.apiKey === 'string' ? parsed.apiKey.trim() : '',
        authDomain:
          typeof parsed.authDomain === 'string' && parsed.authDomain.trim()
            ? parsed.authDomain.trim()
            : 'ziiyou-app.firebaseapp.com',
        oAuthClientId: typeof parsed.oAuthClientId === 'string' ? parsed.oAuthClientId.trim() : '',
        projectId: typeof parsed.projectId === 'string' ? parsed.projectId.trim() : '',
        firestoreDatabaseId:
          typeof parsed.firestoreDatabaseId === 'string' && parsed.firestoreDatabaseId.trim()
            ? parsed.firestoreDatabaseId.trim()
            : '(default)',
      };
    }
  } catch {
    // ignore
  }
  return {
    apiKey: '',
    authDomain: 'ziiyou-app.firebaseapp.com',
    oAuthClientId: '',
    projectId: '',
    firestoreDatabaseId: '(default)',
  };
}

const FIREBASE_CLIENT_CONFIG = loadFirebaseClientConfig();
const FIREBASE_WEB_API_KEY = FIREBASE_CLIENT_CONFIG.apiKey;
const FIREBASE_AUTH_DOMAIN = FIREBASE_CLIENT_CONFIG.authDomain;

async function syncTurnConfigFromFirestore(force = false): Promise<ServerTurnConfig | null> {
  if (turnConfigExplicitlySet && !force) return activeTurnConfig;
  if (!FIREBASE_CLIENT_CONFIG.projectId) return activeTurnConfig;
  const cooldownMs = activeTurnConfig ? 5 * 60_000 : 15_000;
  if (!force && Date.now() - lastTurnFirestoreCheckAt < cooldownMs) {
    return activeTurnConfig;
  }
  if (turnFirestoreFetchPromise) return turnFirestoreFetchPromise;

  lastTurnFirestoreCheckAt = Date.now();
  turnFirestoreFetchPromise = (async () => {
    try {
      const dbId = encodeURIComponent(FIREBASE_CLIENT_CONFIG.firestoreDatabaseId || '(default)');
      const docUrl = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(FIREBASE_CLIENT_CONFIG.projectId)}/databases/${dbId}/documents/turnSettings/default`;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 4000);
      const resp = await fetch(docUrl, { method: 'GET', signal: controller.signal });
      clearTimeout(timer);
      if (!resp.ok) return activeTurnConfig;
      const json = (await resp.json().catch(() => null)) as {
        fields?: {
          url?: { stringValue?: string };
          username?: { stringValue?: string };
          credential?: { stringValue?: string };
        };
      } | null;
      const url = typeof json?.fields?.url?.stringValue === 'string' ? json.fields.url.stringValue.trim().slice(0, 500) : '';
      if (!url) return activeTurnConfig;
      const loaded: ServerTurnConfig = {
        url,
        username: typeof json?.fields?.username?.stringValue === 'string' ? json.fields.username.stringValue.trim().slice(0, 160) : '',
        credential: typeof json?.fields?.credential?.stringValue === 'string' ? json.fields.credential.stringValue.trim().slice(0, 160) : '',
      };
      const changed =
        !activeTurnConfig ||
        activeTurnConfig.url !== loaded.url ||
        activeTurnConfig.username !== loaded.username ||
        activeTurnConfig.credential !== loaded.credential;
      if (!turnConfigExplicitlySet && changed) {
        activeTurnConfig = loaded;
        saveStoredTurnConfig(loaded);
      }
      return activeTurnConfig;
    } catch {
      return activeTurnConfig;
    } finally {
      turnFirestoreFetchPromise = null;
    }
  })();

  return turnFirestoreFetchPromise;
}

function isValidLiveKitUrl(raw: string): boolean {
  if (!raw) return false;
  try {
    const parsed = new URL(raw);
    return (parsed.protocol === 'wss:' || parsed.protocol === 'ws:') && Boolean(parsed.hostname);
  } catch {
    return false;
  }
}

function loadStoredSfuConfig(): ServerSfuConfig | null {
  try {
    if (fs.existsSync(SFU_CONFIG_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(SFU_CONFIG_FILE, 'utf-8')) as Partial<ServerSfuConfig>;
      if (parsed && typeof parsed === 'object') {
        return {
          enabled: Boolean(parsed.enabled),
          url: typeof parsed.url === 'string' ? parsed.url.trim().slice(0, 300) : '',
          apiKey: typeof parsed.apiKey === 'string' ? parsed.apiKey.trim().slice(0, 160) : '',
          apiSecret: typeof parsed.apiSecret === 'string' ? parsed.apiSecret.trim().slice(0, 256) : '',
        };
      }
    }
  } catch {
    // ignore corrupted config
  }
  return null;
}

function saveStoredSfuConfig(cfg: ServerSfuConfig | null): void {
  try {
    if (cfg) {
      fs.writeFileSync(SFU_CONFIG_FILE, JSON.stringify(cfg, null, 2), 'utf-8');
    } else if (fs.existsSync(SFU_CONFIG_FILE)) {
      fs.unlinkSync(SFU_CONFIG_FILE);
    }
  } catch {
    // ignore
  }
}

let adminSfuConfig: ServerSfuConfig | null = loadStoredSfuConfig();

function getEffectiveLiveKitConfig(): {
  enabled: boolean;
  configured: boolean;
  url: string;
  apiKey: string;
  apiSecret: string;
  source: 'env' | 'admin' | 'none';
} {
  if (adminSfuConfig) {
    const configured = Boolean(
      isValidLiveKitUrl(adminSfuConfig.url) && adminSfuConfig.apiKey && adminSfuConfig.apiSecret,
    );
    if (configured) {
      return {
        enabled: Boolean(adminSfuConfig.enabled),
        configured: true,
        url: adminSfuConfig.url,
        apiKey: adminSfuConfig.apiKey,
        apiSecret: adminSfuConfig.apiSecret,
        source: 'admin',
      };
    }
    if (!adminSfuConfig.enabled) {
      return {
        enabled: false,
        configured: false,
        url: '',
        apiKey: '',
        apiSecret: '',
        source: 'admin',
      };
    }
  }

  const envUrl = (process.env.LIVEKIT_URL || '').trim().slice(0, 300);
  const envKey = (process.env.LIVEKIT_API_KEY || '').trim().slice(0, 160);
  const envSecret = (process.env.LIVEKIT_API_SECRET || '').trim().slice(0, 256);
  if (isValidLiveKitUrl(envUrl) && envKey && envSecret) {
    return {
      enabled: true,
      configured: true,
      url: envUrl,
      apiKey: envKey,
      apiSecret: envSecret,
      source: 'env',
    };
  }

  return {
    enabled: false,
    configured: false,
    url: '',
    apiKey: '',
    apiSecret: '',
    source: 'none',
  };
}

function getPublicSfuStatus(): PublicSfuStatus {
  const effective = getEffectiveLiveKitConfig();
  const cachedAuth = getCachedLiveKitAuth(effective);
  const authRejected = Boolean(cachedAuth?.authRejected);
  return {
    enabled: effective.enabled && effective.configured && !authRejected,
    configured: effective.configured,
    url: effective.enabled && effective.configured ? effective.url : '',
    source: effective.source,
    ...(cachedAuth
      ? {
          authValid: !cachedAuth.authRejected && (cachedAuth.tokenAccepted || !cachedAuth.reachable),
          ...(cachedAuth.authRejected ? { authError: cachedAuth.errorDetail } : {}),
        }
      : {}),
  };
}

async function verifyAdminBearerToken(
  req: express.Request,
): Promise<{ ok: true; email: string } | { ok: false; status: number; error: string }> {
  const authHeader = req.headers.authorization || '';
  const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
  const idToken = match ? match[1].trim() : '';
  if (!idToken) {
    return { ok: false, status: 401, error: 'Autentikasi Admin diperlukan.' };
  }
  if (!FIREBASE_WEB_API_KEY) {
    return { ok: false, status: 500, error: 'Konfigurasi Firebase Web API key server tidak ditemukan.' };
  }

  try {
    const resp = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(FIREBASE_WEB_API_KEY)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken }),
      },
    );
    if (!resp.ok) {
      return { ok: false, status: 401, error: 'Token sesi Google tidak valid atau kedaluwarsa.' };
    }
    const payload = (await resp.json()) as {
      users?: Array<{ email?: string; emailVerified?: boolean }>;
    };
    const user = payload.users?.[0];
    if (!user?.email || !user.emailVerified || user.email.toLowerCase() !== ADMIN_EMAIL) {
      return { ok: false, status: 403, error: 'Hanya akun Admin resmi yang diizinkan mengakses pengaturan ini.' };
    }
    return { ok: true, email: user.email };
  } catch {
    return { ok: false, status: 502, error: 'Gagal memverifikasi sesi Admin dengan Firebase Auth.' };
  }
}

type InstallerPlatform = 'windows' | 'android';

interface StoredInstallerMeta {
  platform: InstallerPlatform;
  fileName: string;
  sizeBytes: number;
  sizeLabel: string;
  version: string;
  uploadedAt: number;
}

const INSTALLERS_DIR = path.join(process.cwd(), 'uploads', 'installers');
const PERMANENT_INSTALLERS_DIR = path.join(process.cwd(), 'public', 'downloads');
const INSTALLERS_META_FILE = path.join(INSTALLERS_DIR, 'meta.json');
const MAX_INSTALLER_BYTES = 250 * 1024 * 1024; // 250 MB

function formatFileSizeServer(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function getInstallerDiskPath(platform: InstallerPlatform): string {
  return path.join(INSTALLERS_DIR, platform === 'windows' ? 'windows.exe' : 'android.apk');
}

function resolveExistingInstallerPath(platform: InstallerPlatform): {
  filePath: string;
  permanent: boolean;
  fileName: string;
  sizeBytes: number;
} | null {
  const requiredExt = platform === 'windows' ? '.exe' : '.apk';
  // 1. Check permanent repo directory (survives every republish)
  try {
    if (fs.existsSync(PERMANENT_INSTALLERS_DIR)) {
      const files = fs.readdirSync(PERMANENT_INSTALLERS_DIR);
      const match = files.find((f) => f.toLowerCase().endsWith(requiredExt));
      if (match) {
        const full = path.join(PERMANENT_INSTALLERS_DIR, match);
        const stat = fs.statSync(full);
        if (stat.isFile() && stat.size > 0) {
          return { filePath: full, permanent: true, fileName: match, sizeBytes: stat.size };
        }
      }
    }
  } catch {
    // ignore
  }
  // 2. Check uploaded server directory
  const uploaded = getInstallerDiskPath(platform);
  try {
    if (fs.existsSync(uploaded)) {
      const stat = fs.statSync(uploaded);
      if (stat.isFile() && stat.size > 0) {
        return {
          filePath: uploaded,
          permanent: false,
          fileName: platform === 'windows' ? 'ZiiYou-Setup.exe' : 'ZiiYou-App.apk',
          sizeBytes: stat.size,
        };
      }
    }
  } catch {
    // ignore
  }
  return null;
}

function ensureInstallersDir(): void {
  if (!fs.existsSync(INSTALLERS_DIR)) {
    fs.mkdirSync(INSTALLERS_DIR, { recursive: true });
  }
}

function sanitizeInstallerFilename(raw: string, platform: InstallerPlatform): string {
  const requiredExt = platform === 'windows' ? '.exe' : '.apk';
  const base = path.basename(raw || '').replace(/[^a-zA-Z0-9._\- ]+/g, '_').trim();
  const clean = base.replace(/\s+/g, '-').slice(0, 100);
  if (!clean || !clean.toLowerCase().endsWith(requiredExt)) {
    return platform === 'windows' ? 'ZiiYou-Setup.exe' : 'ZiiYou-App.apk';
  }
  return clean;
}

function loadInstallersMeta(): Partial<Record<InstallerPlatform, StoredInstallerMeta>> {
  try {
    if (!fs.existsSync(INSTALLERS_META_FILE)) return {};
    const parsed = JSON.parse(fs.readFileSync(INSTALLERS_META_FILE, 'utf-8')) as Partial<
      Record<InstallerPlatform, StoredInstallerMeta>
    >;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function saveInstallersMeta(meta: Partial<Record<InstallerPlatform, StoredInstallerMeta>>): void {
  ensureInstallersDir();
  fs.writeFileSync(INSTALLERS_META_FILE, JSON.stringify(meta, null, 2), 'utf-8');
}

function getPublicInstallersStatus() {
  const meta = loadInstallersMeta();
  const buildEntry = (platform: InstallerPlatform) => {
    const resolved = resolveExistingInstallerPath(platform);
    const entry = meta[platform];
    if (!resolved) {
      return {
        exists: false,
        permanent: false,
        fileName: '',
        sizeBytes: 0,
        sizeLabel: '',
        version: entry?.version || 'v1.0.0',
        uploadedAt: 0,
        downloadPath: '',
      };
    }
    const sizeBytes = resolved.permanent ? resolved.sizeBytes : (entry?.sizeBytes || resolved.sizeBytes);
    const fileName = resolved.permanent ? resolved.fileName : (entry?.fileName || resolved.fileName);
    return {
      exists: true,
      permanent: resolved.permanent,
      fileName,
      sizeBytes,
      sizeLabel: formatFileSizeServer(sizeBytes),
      version: entry?.version || 'v1.0.0',
      uploadedAt: entry?.uploadedAt || Date.now(),
      downloadPath: `/api/installers/${platform}/download`,
    };
  };
  return {
    windows: buildEntry('windows'),
    android: buildEntry('android'),
  };
}

// Dedicated Gemini TTS client using v1beta (required for speechMetadata & speechConfig)
const ttsAi = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  apiVersion: 'v1beta',
  httpOptions: {
    headers: {
      'User-Agent': 'aistudio-build',
    },
  },
});

const ALLOWED_VOICES = new Set(['Puck', 'Charon', 'Kore', 'Fenrir', 'Zephyr']);

type NetworkQualityLevel = 'good' | 'low' | 'very-low';

interface ParticipantInfo {
  id: string;
  name: string;
  camOn: boolean;
  micOn: boolean;
  screenSharing: boolean;
  handRaised?: boolean;
  networkQuality?: NetworkQualityLevel;
  joinedAt: number;
}

interface RelayedScreenFrame {
  senderId: string;
  senderName: string;
  dataUrl: string;
  width: number;
  height: number;
  fpsMode: 'static' | 'motion';
  updatedAt: number;
}

interface ParticipantConnection extends ParticipantInfo {
  ws: WebSocket;
  isAlive: boolean;
  missedPings: number;
  userUid?: string;
}

interface SharedSnapshot {
  id: string;
  senderId: string;
  senderName: string;
  title: string;
  dataUrl: string;
  updatedAt: number;
}

interface SharedDocumentMeta {
  id: string;
  senderId: string;
  senderName: string;
  title: string;
  fileType: 'pdf' | 'docx' | 'pptx' | 'xlsx' | 'html';
  totalPages: number;
  currentPage: number;
  aspectRatio: number;
  updatedAt: number;
}

interface StoredDocument extends SharedDocumentMeta {
  pages: Array<{ mime: string; buffer: Buffer }>;
}

interface AnnotationPoint {
  x: number;
  y: number;
}

interface AnnotationStroke {
  id: string;
  senderId: string;
  senderName: string;
  tool: 'pen' | 'highlighter' | 'arrow' | 'rect';
  color: string;
  width: number;
  points: AnnotationPoint[];
  scopeKey: string;
  createdAt: number;
}

interface ChatMessage {
  id: string;
  senderId: string;
  senderName: string;
  text: string;
  timestamp: number;
  hasTts?: boolean;
}

type PresentationLayoutMode = 'auto' | 'side-by-side' | 'top-bottom';

interface PresentationViewport {
  scale: number;
  offsetX: number;
  offsetY: number;
}

const DEFAULT_VIEWPORT: PresentationViewport = { scale: 1, offsetX: 0, offsetY: 0 };

function clampViewport(raw: unknown): PresentationViewport {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_VIEWPORT };
  const obj = raw as { scale?: unknown; offsetX?: unknown; offsetY?: unknown };
  const rawScale = Number(obj.scale);
  const scale = Number.isFinite(rawScale)
    ? Math.round(Math.min(3, Math.max(1, rawScale)) * 1000) / 1000
    : 1;
  if (scale <= 1.001) {
    return { ...DEFAULT_VIEWPORT };
  }
  const maxOffset = (scale - 1) / 2;
  const rawX = Number(obj.offsetX);
  const rawY = Number(obj.offsetY);
  const offsetX = Number.isFinite(rawX)
    ? Math.round(Math.min(maxOffset, Math.max(-maxOffset, rawX)) * 10000) / 10000
    : 0;
  const offsetY = Number.isFinite(rawY)
    ? Math.round(Math.min(maxOffset, Math.max(-maxOffset, rawY)) * 10000) / 10000
    : 0;
  return { scale, offsetX, offsetY };
}

interface RoomState {
  id: string;
  passwordHash: string | null;
  hostPeerId: string | null;
  creatorUid: string | null;
  participants: Map<string, ParticipantConnection>;
  watchingMap: Map<string, Set<string>>;
  screenRelay: RelayedScreenFrame | null;
  sharedSnapshot: SharedSnapshot | null;
  sharedDocument: StoredDocument | null;
  sharedDocuments: StoredDocument[];
  pendingDocClearTimer: ReturnType<typeof setTimeout> | null;
  pendingDocClearSenderId: string | null;
  pendingEmptyDeleteTimer: ReturnType<typeof setTimeout> | null;
  presentationLayout: PresentationLayoutMode;
  presentationViewport: PresentationViewport;
  annotations: AnnotationStroke[];
  messages: ChatMessage[];
}

const rooms = new Map<string, RoomState>();

function clearPendingDocTimer(room: RoomState): void {
  if (room.pendingDocClearTimer) {
    clearTimeout(room.pendingDocClearTimer);
    room.pendingDocClearTimer = null;
  }
  room.pendingDocClearSenderId = null;
}

function clearPendingEmptyTimer(room: RoomState): void {
  if (room.pendingEmptyDeleteTimer) {
    clearTimeout(room.pendingEmptyDeleteTimer);
    room.pendingEmptyDeleteTimer = null;
  }
}

function hashRoomPassword(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim().slice(0, 64);
  if (!trimmed) return null;
  return crypto.createHash('sha256').update(trimmed).digest('hex');
}

function getOrCreateRoom(roomId: string): RoomState {
  let room = rooms.get(roomId);
  if (!room) {
    room = {
      id: roomId,
      passwordHash: null,
      hostPeerId: null,
      creatorUid: null,
      participants: new Map(),
      watchingMap: new Map(),
      screenRelay: null,
      sharedSnapshot: null,
      sharedDocument: null,
      sharedDocuments: [],
      pendingDocClearTimer: null,
      pendingDocClearSenderId: null,
      pendingEmptyDeleteTimer: null,
      presentationLayout: 'auto',
      presentationViewport: { ...DEFAULT_VIEWPORT },
      annotations: [],
      messages: [],
    };
    rooms.set(roomId, room);
  }
  return room;
}

function serializeDocumentMeta(doc: StoredDocument | null): SharedDocumentMeta | null {
  if (!doc) return null;
  return {
    id: doc.id,
    senderId: doc.senderId,
    senderName: doc.senderName,
    title: doc.title,
    fileType: doc.fileType,
    totalPages: doc.totalPages,
    currentPage: doc.currentPage,
    aspectRatio: doc.aspectRatio,
    updatedAt: doc.updatedAt,
  };
}

function serializeDocumentsList(room: RoomState): SharedDocumentMeta[] {
  return room.sharedDocuments
    .map((d) => serializeDocumentMeta(d))
    .filter((d): d is SharedDocumentMeta => d !== null);
}

function serializeParticipants(room: RoomState): ParticipantInfo[] {
  return Array.from(room.participants.values()).map(
    ({ id, name, camOn, micOn, screenSharing, handRaised, networkQuality, joinedAt }) => ({
      id,
      name,
      camOn,
      micOn,
      screenSharing,
      handRaised: Boolean(handRaised),
      networkQuality: networkQuality ?? 'good',
      joinedAt,
    }),
  );
}

function isRoomPresenter(room: RoomState, peerId: string): boolean {
  const activeScreenSharers = Array.from(room.participants.values()).filter((p) => p.screenSharing);
  if (activeScreenSharers.length > 0) {
    return activeScreenSharers.some((p) => p.id === peerId);
  }
  if (room.screenRelay) return room.screenRelay.senderId === peerId;
  if (room.sharedDocument) return room.sharedDocument.senderId === peerId;
  if (room.sharedSnapshot) return room.sharedSnapshot.senderId === peerId;
  return false;
}

let totalBytesSent = 0;
let totalBytesReceived = 0;
let bytesSentLastWindow = 0;
let bytesReceivedLastWindow = 0;
let currentBandwidthOutMbps = 0.05;
let currentBandwidthInMbps = 0.02;

setInterval(() => {
  currentBandwidthOutMbps = Math.max(0.01, Number(((bytesSentLastWindow * 8) / (2 * 1_000_000)).toFixed(3)));
  currentBandwidthInMbps = Math.max(0.01, Number(((bytesReceivedLastWindow * 8) / (2 * 1_000_000)).toFixed(3)));
  bytesSentLastWindow = 0;
  bytesReceivedLastWindow = 0;
}, 2000);

function sendToSocket(ws: WebSocket, payload: unknown): void {
  if (ws.readyState !== WebSocket.OPEN) return;
  const encoded = typeof payload === 'string' ? payload : JSON.stringify(payload);
  const len = Buffer.byteLength(encoded);
  bytesSentLastWindow += len;
  totalBytesSent += len;
  ws.send(encoded);
}

function broadcastToRoom(room: RoomState, payload: unknown, excludeId?: string): void {
  const encoded = typeof payload === 'string' ? payload : JSON.stringify(payload);
  const len = Buffer.byteLength(encoded);
  for (const participant of room.participants.values()) {
    if (excludeId && participant.id === excludeId) continue;
    if (participant.ws.readyState === WebSocket.OPEN) {
      bytesSentLastWindow += len;
      totalBytesSent += len;
      participant.ws.send(encoded);
    }
  }
}

function sanitizeRoomId(raw: unknown): string {
  if (typeof raw !== 'string') return 'ziiyou-utama';
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-_]/g, '')
    .slice(0, 48);
  return cleaned || 'ziiyou-utama';
}

async function startServer(): Promise<void> {
  const app = express();
  app.use((_req, res, next) => {
    res.setHeader('Permissions-Policy', 'camera=(self), microphone=(self), display-capture=(self)');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
    next();
  });

  // Same-origin Firebase Auth reverse proxy (fixes signInWithRedirect storage partitioning in WebView2 & browsers)
  app.use(['/__/auth', '/__/firebase'], async (req, res) => {
    const upstreamUrl = `https://${FIREBASE_AUTH_DOMAIN}${req.originalUrl}`;
    try {
      const method = (req.method || 'GET').toUpperCase();
      let requestBody: Buffer | undefined;
      if (method !== 'GET' && method !== 'HEAD') {
        requestBody = await new Promise<Buffer>((resolve, reject) => {
          const chunks: Buffer[] = [];
          let total = 0;
          const limit = 2 * 1024 * 1024;
          req.on('data', (chunk: Buffer) => {
            total += chunk.length;
            if (total > limit) {
              reject(new Error('Payload too large'));
              req.destroy();
              return;
            }
            chunks.push(chunk);
          });
          req.on('end', () => resolve(Buffer.concat(chunks)));
          req.on('error', reject);
        });
      }

      const forwardHeaders = new Headers();
      const allowedForwardHeaders = [
        'accept',
        'accept-language',
        'content-type',
        'cookie',
        'user-agent',
        'cache-control',
        'pragma',
      ];
      for (const headerName of allowedForwardHeaders) {
        const val = req.headers[headerName];
        if (typeof val === 'string' && val) {
          forwardHeaders.set(headerName, val);
        } else if (Array.isArray(val) && val.length > 0) {
          forwardHeaders.set(headerName, val.join(', '));
        }
      }
      forwardHeaders.set('host', FIREBASE_AUTH_DOMAIN);
      forwardHeaders.set('accept-encoding', 'identity');

      const upstreamResp = await fetch(upstreamUrl, {
        method,
        headers: forwardHeaders,
        body: requestBody && requestBody.length > 0 ? new Uint8Array(requestBody) : undefined,
        redirect: 'manual',
      });

      const protoHeader = String(req.headers['x-forwarded-proto'] || req.protocol || 'https')
        .split(',')[0]
        .trim();
      const reqHost = String(req.headers['x-forwarded-host'] || req.headers.host || '')
        .split(',')[0]
        .trim();
      const currentOrigin = reqHost ? `${protoHeader || 'https'}://${reqHost}` : '';

      const skipHeaders = new Set([
        'content-encoding',
        'content-length',
        'transfer-encoding',
        'connection',
        'keep-alive',
        'set-cookie',
        'strict-transport-security',
      ]);

      upstreamResp.headers.forEach((value, key) => {
        const lower = key.toLowerCase();
        if (skipHeaders.has(lower)) return;
        if (lower === 'location' && currentOrigin) {
          const rewritten = value.replace(
            new RegExp(`^https://${FIREBASE_AUTH_DOMAIN.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(/__/)`, 'i'),
            `${currentOrigin}$1`,
          );
          res.setHeader(key, rewritten);
          return;
        }
        res.setHeader(key, value);
      });

      const setCookies =
        typeof (upstreamResp.headers as unknown as { getSetCookie?: () => string[] }).getSetCookie === 'function'
          ? (upstreamResp.headers as unknown as { getSetCookie: () => string[] }).getSetCookie()
          : [];
      if (setCookies.length > 0) {
        const isHttps = protoHeader === 'https';
        for (const cookieStr of setCookies) {
          let rewritten = cookieStr.replace(/;\s*Domain=[^;]+/gi, '');
          if (!isHttps) {
            rewritten = rewritten.replace(/;\s*Secure/gi, '');
          }
          res.append('set-cookie', rewritten);
        }
      }

      const buf = Buffer.from(await upstreamResp.arrayBuffer());
      res.status(upstreamResp.status).send(buf);
    } catch (err) {
      console.error('[Auth Proxy Error]', req.originalUrl, err);
      if (!res.headersSent) {
        res.status(502).send('Auth proxy unavailable');
      }
    }
  });

  app.get('/api/auth/proxy-status', (_req, res) => {
    res.json({
      proxyEnabled: true,
      defaultAuthDomain: FIREBASE_AUTH_DOMAIN,
      oAuthClientId: FIREBASE_CLIENT_CONFIG.oAuthClientId,
    });
  });

  app.post('/api/rooms/:roomId/document', express.json({ limit: '50mb' }), (req, res) => {
    const roomId = sanitizeRoomId(req.params.roomId);
    const room = rooms.get(roomId);
    if (!room) {
      res.status(404).json({ error: 'Ruangan rapat belum aktif.' });
      return;
    }

    const body = req.body as {
      peerId?: unknown;
      title?: unknown;
      fileType?: unknown;
      aspectRatio?: unknown;
      pages?: unknown;
    };

    const peerId = typeof body.peerId === 'string' ? body.peerId.trim() : '';
    const sender = peerId ? room.participants.get(peerId) : undefined;
    if (!sender) {
      res.status(403).json({ error: 'Hanya peserta aktif di ruang ini yang dapat membagikan dokumen.' });
      return;
    }

    const fileType = body.fileType;
    if (
      fileType !== 'pdf' &&
      fileType !== 'docx' &&
      fileType !== 'pptx' &&
      fileType !== 'xlsx' &&
      fileType !== 'html'
    ) {
      res.status(400).json({ error: 'Tipe dokumen harus pdf, docx, pptx, xlsx, atau html.' });
      return;
    }

    if (room.sharedDocuments.length >= 3) {
      res.status(409).json({
        error: 'Maksimal 3 file dapat dibuka bersamaan. Tutup salah satu file dari menu File terlebih dahulu.',
      });
      return;
    }

    if (!Array.isArray(body.pages) || body.pages.length === 0 || body.pages.length > 50) {
      res.status(400).json({ error: 'Jumlah halaman dokumen harus antara 1 sampai 50 halaman.' });
      return;
    }

    const decodedPages: Array<{ mime: string; buffer: Buffer }> = [];
    for (const rawPage of body.pages) {
      if (typeof rawPage !== 'string') {
        res.status(400).json({ error: 'Format halaman dokumen tidak valid.' });
        return;
      }
      const match = /^data:(image\/(?:webp|jpeg|png));base64,([A-Za-z0-9+/=]+)$/.exec(rawPage);
      if (!match) {
        res.status(400).json({ error: 'Data gambar halaman dokumen tidak valid.' });
        return;
      }
      decodedPages.push({
        mime: match[1],
        buffer: Buffer.from(match[2], 'base64'),
      });
    }

    const rawRatio = Number(body.aspectRatio);
    const aspectRatio = Number.isFinite(rawRatio) && rawRatio > 0.2 && rawRatio < 5 ? rawRatio : 16 / 9;
    const title =
      typeof body.title === 'string' && body.title.trim()
        ? body.title.trim().slice(0, 80)
        : 'Dokumen Rapat';

    const doc: StoredDocument = {
      id: crypto.randomUUID(),
      senderId: sender.id,
      senderName: sender.name,
      title,
      fileType,
      totalPages: decodedPages.length,
      currentPage: 0,
      aspectRatio,
      updatedAt: Date.now(),
      pages: decodedPages,
    };

    clearPendingDocTimer(room);
    room.sharedDocuments = [...room.sharedDocuments, doc];
    room.sharedDocument = doc;
    if (room.sharedSnapshot) {
      room.sharedSnapshot = null;
      broadcastToRoom(room, { type: 'snapshot:updated', snapshot: null });
    }
    room.presentationLayout = 'auto';
    room.presentationViewport = { ...DEFAULT_VIEWPORT };
    broadcastToRoom(room, { type: 'presentation:layout', layout: room.presentationLayout });
    broadcastToRoom(room, { type: 'presentation:viewport', viewport: room.presentationViewport });

    const meta = serializeDocumentMeta(doc)!;
    const documents = serializeDocumentsList(room);
    broadcastToRoom(room, { type: 'document:updated', document: meta, documents });
    res.json({ document: meta, documents });
  });

  app.get('/api/rooms/:roomId/document/:docId/page/:pageIndex', (req, res) => {
    const roomId = sanitizeRoomId(req.params.roomId);
    const room = rooms.get(roomId);
    if (!room) {
      res.status(404).end();
      return;
    }

    const peerId = typeof req.query.peerId === 'string' ? req.query.peerId.trim() : '';
    if (!peerId || !room.participants.has(peerId)) {
      res.status(403).end();
      return;
    }

    const doc =
      room.sharedDocuments.find((d) => d.id === req.params.docId) ||
      (room.sharedDocument?.id === req.params.docId ? room.sharedDocument : null);
    if (!doc) {
      res.status(404).end();
      return;
    }

    const pageIndex = Number(req.params.pageIndex);
    if (!Number.isInteger(pageIndex) || pageIndex < 0 || pageIndex >= doc.pages.length) {
      res.status(404).end();
      return;
    }

    const page = doc.pages[pageIndex];
    res.setHeader('Content-Type', page.mime);
    res.setHeader('Cache-Control', 'private, max-age=3600');
    res.send(page.buffer);
  });

  // Installer upload route (raw binary stream, Admin-only, strictly .exe for windows & .apk for android)
  app.post('/api/admin/installers/:platform', async (req, res) => {
    const rawPlatform = String(req.params.platform || '').toLowerCase();
    if (rawPlatform !== 'windows' && rawPlatform !== 'android') {
      res.status(400).json({ error: 'Platform tidak valid. Gunakan windows atau android.' });
      return;
    }
    const platform: InstallerPlatform = rawPlatform;

    const authCheck = await verifyAdminBearerToken(req);
    if (!authCheck.ok) {
      res.status(authCheck.status).json({ error: authCheck.error });
      return;
    }

    const rawFileName = decodeURIComponent(String(req.header('x-file-name') || ''));
    const requiredExt = platform === 'windows' ? '.exe' : '.apk';
    if (!rawFileName.toLowerCase().endsWith(requiredExt)) {
      res.status(400).json({
        error:
          platform === 'windows'
            ? 'File Windows harus berekstensi .exe.'
            : 'File Android harus berekstensi .apk.',
      });
      return;
    }

    const declaredLength = Number(req.header('content-length') || '0');
    if (declaredLength > MAX_INSTALLER_BYTES) {
      res.status(413).json({ error: 'Ukuran file maksimal 250 MB.' });
      return;
    }

    const safeName = sanitizeInstallerFilename(rawFileName, platform);
    const version = String(req.header('x-app-version') || 'v1.0.0').trim().slice(0, 40) || 'v1.0.0';

    ensureInstallersDir();
    const tmpPath = path.join(INSTALLERS_DIR, `${platform}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.tmp`);
    const finalPath = getInstallerDiskPath(platform);

    let totalBytes = 0;
    let firstBytes = Buffer.alloc(0);
    let aborted = false;
    const writeStream = fs.createWriteStream(tmpPath);

    const cleanupTmp = () => {
      try {
        if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
      } catch {
        // ignore
      }
    };

    req.on('data', (chunk: Buffer) => {
      if (aborted) return;
      totalBytes += chunk.length;
      if (totalBytes > MAX_INSTALLER_BYTES) {
        aborted = true;
        writeStream.destroy();
        cleanupTmp();
        if (!res.headersSent) {
          res.status(413).json({ error: 'Ukuran file melebihi batas maksimal 250 MB.' });
        }
        req.destroy();
        return;
      }
      if (firstBytes.length < 4) {
        const needed = 4 - firstBytes.length;
        firstBytes = Buffer.concat([firstBytes, chunk.subarray(0, needed)]);
      }
    });

    req.on('error', () => {
      aborted = true;
      writeStream.destroy();
      cleanupTmp();
      if (!res.headersSent) {
        res.status(500).json({ error: 'Upload terputus.' });
      }
    });

    writeStream.on('error', () => {
      aborted = true;
      cleanupTmp();
      if (!res.headersSent) {
        res.status(500).json({ error: 'Gagal menyimpan file di server.' });
      }
    });

    writeStream.on('finish', () => {
      if (aborted) return;
      if (totalBytes < 64) {
        cleanupTmp();
        res.status(400).json({ error: 'File kosong atau rusak.' });
        return;
      }
      // Verify file signature: PE 'MZ' for .exe, ZIP 'PK' for .apk
      const isValidSignature =
        platform === 'windows'
          ? firstBytes[0] === 0x4d && firstBytes[1] === 0x5a
          : firstBytes[0] === 0x50 && firstBytes[1] === 0x4b;
      if (!isValidSignature) {
        cleanupTmp();
        res.status(400).json({
          error:
            platform === 'windows'
              ? 'File bukan installer Windows (.exe) yang valid.'
              : 'File bukan paket Android (.apk) yang valid.',
        });
        return;
      }

      try {
        fs.renameSync(tmpPath, finalPath);
        const meta = loadInstallersMeta();
        meta[platform] = {
          platform,
          fileName: safeName,
          sizeBytes: totalBytes,
          sizeLabel: formatFileSizeServer(totalBytes),
          version,
          uploadedAt: Date.now(),
        };
        saveInstallersMeta(meta);
        res.json({ ok: true, status: getPublicInstallersStatus(), file: meta[platform] });
      } catch {
        cleanupTmp();
        res.status(500).json({ error: 'Gagal menyelesaikan penyimpanan file.' });
      }
    });

    req.pipe(writeStream);
  });

  app.delete('/api/admin/installers/:platform', async (req, res) => {
    const rawPlatform = String(req.params.platform || '').toLowerCase();
    if (rawPlatform !== 'windows' && rawPlatform !== 'android') {
      res.status(400).json({ error: 'Platform tidak valid.' });
      return;
    }
    const platform: InstallerPlatform = rawPlatform;

    const authCheck = await verifyAdminBearerToken(req);
    if (!authCheck.ok) {
      res.status(authCheck.status).json({ error: authCheck.error });
      return;
    }

    try {
      const filePath = getInstallerDiskPath(platform);
      if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
      const meta = loadInstallersMeta();
      delete meta[platform];
      saveInstallersMeta(meta);
      res.json({ ok: true, status: getPublicInstallersStatus() });
    } catch {
      res.status(500).json({ error: 'Gagal menghapus file.' });
    }
  });

  app.get('/api/installers/status', (_req, res) => {
    res.json({ ok: true, ...getPublicInstallersStatus() });
  });

  app.get('/api/installers/:platform/download', (req, res) => {
    const rawPlatform = String(req.params.platform || '').toLowerCase();
    if (rawPlatform !== 'windows' && rawPlatform !== 'android') {
      res.status(404).json({ error: 'File tidak ditemukan.' });
      return;
    }
    const platform: InstallerPlatform = rawPlatform;
    const resolved = resolveExistingInstallerPath(platform);
    if (!resolved) {
      res.status(404).json({
        error:
          platform === 'windows'
            ? 'File installer Windows (.exe) belum diunggah oleh admin.'
            : 'File aplikasi Android (.apk) belum diunggah oleh admin.',
      });
      return;
    }
    const meta = loadInstallersMeta();
    const fileName = sanitizeInstallerFilename(
      resolved.permanent ? resolved.fileName : (meta[platform]?.fileName || resolved.fileName),
      platform,
    );
    const mimeType =
      platform === 'windows'
        ? 'application/vnd.microsoft.portable-executable'
        : 'application/vnd.android.package-archive';
    res.setHeader('Content-Type', mimeType);
    res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.sendFile(resolved.filePath);
  });

  app.use(express.json({ limit: '2mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true });
  });

  app.get('/api/admin/active-rooms', async (req, res) => {
    const authCheck = await verifyAdminBearerToken(req);
    if (!authCheck.ok) {
      res.status(authCheck.status).json({ ok: false, error: authCheck.error });
      return;
    }
    const activeRooms = [];
    let totalLiveSockets = 0;
    for (const [roomId, room] of rooms.entries()) {
      if (room.participants.size > 0) {
        totalLiveSockets += room.participants.size;
        activeRooms.push({
          id: `live-${roomId}`,
          roomCode: roomId,
          title: `Ruang ${roomId}`,
          status: 'active',
          participantCount: room.participants.size,
          participants: serializeParticipants(room),
          hasPassword: Boolean(room.passwordHash),
          hasPresentation: Boolean(room.screenRelay || room.sharedDocument || room.sharedSnapshot),
          createdAt: Date.now(),
        });
      }
    }

    const currentTotalMbps = Math.max(0.04, Number((currentBandwidthOutMbps + currentBandwidthInMbps).toFixed(2)));
    const sfuStatus = getPublicSfuStatus();

    res.json({
      ok: true,
      rooms: activeRooms,
      serverStats: {
        totalConnectedSockets: totalLiveSockets,
        activeRoomsCount: activeRooms.length,
        currentBandwidthMbps: currentTotalMbps,
        currentBandwidthOutMbps,
        currentBandwidthInMbps,
        totalBytesSentMB: Number((totalBytesSent / (1024 * 1024)).toFixed(2)),
        maxCapacityGbps: 1.0,
        maxCapacityMbps: 1000,
        architecture: sfuStatus.enabled
          ? 'LiveKit SFU Hybrid (Video/Audio via LiveKit SFU, Kontrol & Materi via WebSocket)'
          : 'P2P WebRTC Mesh (Video/Audio direct peer-to-peer, signaling via WebSocket)',
        loadStatus: currentTotalMbps < 200 ? 'Sangat Optimal (Beban Ringan)' : currentTotalMbps < 700 ? 'Normal' : 'Tinggi',
      },
    });
  });

  // Server-side Analytics Snapshot Store (Admin-authenticated sync/import/export)
  interface StoredAnalyticsMeeting {
    id: string;
    ownerId: string;
    roomCode: string;
    title: string;
    status: 'scheduled' | 'active' | 'ended';
    participantCount: number;
    createdAt: number;
    updatedAt: number;
  }
  interface StoredAnalyticsUser {
    uid: string;
    displayName: string;
    photoUrl?: string;
    createdAt: number;
    updatedAt: number;
  }
  interface StoredAnalyticsStore {
    meetings: StoredAnalyticsMeeting[];
    users: StoredAnalyticsUser[];
    source: string;
    updatedAt: number;
  }

  const ANALYTICS_STORE_FILE = path.join(process.cwd(), 'uploads', 'analytics-store.json');

  const loadStoredAnalytics = (): StoredAnalyticsStore => {
    try {
      if (fs.existsSync(ANALYTICS_STORE_FILE)) {
        const parsed = JSON.parse(fs.readFileSync(ANALYTICS_STORE_FILE, 'utf-8')) as Partial<StoredAnalyticsStore>;
        return {
          meetings: Array.isArray(parsed.meetings) ? parsed.meetings : [],
          users: Array.isArray(parsed.users) ? parsed.users : [],
          source: typeof parsed.source === 'string' ? parsed.source : 'server',
          updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : 0,
        };
      }
    } catch {
      // ignore corrupt file
    }
    return { meetings: [], users: [], source: 'none', updatedAt: 0 };
  };

  const saveStoredAnalytics = (store: StoredAnalyticsStore): void => {
    try {
      const dir = path.dirname(ANALYTICS_STORE_FILE);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(ANALYTICS_STORE_FILE, JSON.stringify(store), 'utf-8');
    } catch {
      // ignore disk write errors
    }
  };

  let serverAnalyticsStore: StoredAnalyticsStore = loadStoredAnalytics();

  const sanitizeImportedMeetings = (raw: unknown): StoredAnalyticsMeeting[] => {
    if (!Array.isArray(raw)) return [];
    const out: StoredAnalyticsMeeting[] = [];
    for (const item of raw.slice(0, 5000)) {
      if (!item || typeof item !== 'object') continue;
      const obj = item as Record<string, unknown>;
      const id = String(obj.id || obj.meetingId || '').trim().slice(0, 120);
      const roomCode = String(obj.roomCode || obj.code || '').trim().slice(0, 80);
      if (!id && !roomCode) continue;
      const safeId = id || `imp-${roomCode}-${Number(obj.createdAt) || Date.now()}`;
      const rawStatus = String(obj.status || 'ended').toLowerCase();
      const status: 'scheduled' | 'active' | 'ended' =
        rawStatus === 'active' ? 'active' : rawStatus === 'scheduled' ? 'scheduled' : 'ended';
      const createdAt = Number(obj.createdAt) || Date.now();
      const updatedAt = Number(obj.updatedAt) || createdAt;
      out.push({
        id: safeId,
        ownerId: String(obj.ownerId || '').trim().slice(0, 120),
        roomCode: roomCode || safeId,
        title: String(obj.title || `Rapat ${roomCode || safeId}`).trim().slice(0, 120),
        status,
        participantCount: Math.min(500, Math.max(1, Math.round(Number(obj.participantCount) || 1))),
        createdAt: Number.isFinite(createdAt) && createdAt > 0 ? createdAt : Date.now(),
        updatedAt: Number.isFinite(updatedAt) && updatedAt > 0 ? updatedAt : Date.now(),
      });
    }
    return out;
  };

  const sanitizeImportedUsers = (raw: unknown): StoredAnalyticsUser[] => {
    if (!Array.isArray(raw)) return [];
    const out: StoredAnalyticsUser[] = [];
    for (const item of raw.slice(0, 5000)) {
      if (!item || typeof item !== 'object') continue;
      const obj = item as Record<string, unknown>;
      const uid = String(obj.uid || obj.id || '').trim().slice(0, 120);
      if (!uid) continue;
      const createdAt = Number(obj.createdAt) || Date.now();
      const updatedAt = Number(obj.updatedAt) || createdAt;
      const photoUrl = typeof obj.photoUrl === 'string' && /^https?:\/\//i.test(obj.photoUrl)
        ? obj.photoUrl.slice(0, 500)
        : undefined;
      out.push({
        uid,
        displayName: String(obj.displayName || obj.name || 'Pengguna').trim().slice(0, 100),
        ...(photoUrl ? { photoUrl } : {}),
        createdAt: Number.isFinite(createdAt) && createdAt > 0 ? createdAt : Date.now(),
        updatedAt: Number.isFinite(updatedAt) && updatedAt > 0 ? updatedAt : Date.now(),
      });
    }
    return out;
  };

  app.get('/api/admin/analytics/imported', async (req, res) => {
    const authCheck = await verifyAdminBearerToken(req);
    if (!authCheck.ok) {
      res.status(authCheck.status).json({ ok: false, error: authCheck.error });
      return;
    }
    res.json({
      ok: true,
      meetings: serverAnalyticsStore.meetings,
      users: serverAnalyticsStore.users,
      source: serverAnalyticsStore.source,
      updatedAt: serverAnalyticsStore.updatedAt,
    });
  });

  app.post('/api/admin/analytics/import', async (req, res) => {
    const authCheck = await verifyAdminBearerToken(req);
    if (!authCheck.ok) {
      res.status(authCheck.status).json({ ok: false, error: authCheck.error });
      return;
    }
    const body = (req.body || {}) as {
      meetings?: unknown;
      users?: unknown;
      source?: unknown;
      replace?: unknown;
    };
    const incomingMeetings = sanitizeImportedMeetings(body.meetings);
    const incomingUsers = sanitizeImportedUsers(body.users);
    if (incomingMeetings.length === 0 && incomingUsers.length === 0) {
      res.status(400).json({ ok: false, error: 'Tidak ada data rapat atau pengguna valid untuk diimpor.' });
      return;
    }

    const meetingMap = new Map<string, StoredAnalyticsMeeting>();
    if (!body.replace) {
      for (const m of serverAnalyticsStore.meetings) meetingMap.set(m.id, m);
    }
    for (const m of incomingMeetings) meetingMap.set(m.id, m);

    const userMap = new Map<string, StoredAnalyticsUser>();
    if (!body.replace) {
      for (const u of serverAnalyticsStore.users) userMap.set(u.uid, u);
    }
    for (const u of incomingUsers) userMap.set(u.uid, u);

    serverAnalyticsStore = {
      meetings: Array.from(meetingMap.values()).slice(0, 5000),
      users: Array.from(userMap.values()).slice(0, 5000),
      source: typeof body.source === 'string' ? body.source.slice(0, 80) : 'import',
      updatedAt: Date.now(),
    };
    saveStoredAnalytics(serverAnalyticsStore);

    res.json({
      ok: true,
      meetingsCount: serverAnalyticsStore.meetings.length,
      usersCount: serverAnalyticsStore.users.length,
      updatedAt: serverAnalyticsStore.updatedAt,
      meetings: serverAnalyticsStore.meetings,
      users: serverAnalyticsStore.users,
    });
  });

  app.delete('/api/admin/analytics/imported', async (req, res) => {
    const authCheck = await verifyAdminBearerToken(req);
    if (!authCheck.ok) {
      res.status(authCheck.status).json({ ok: false, error: authCheck.error });
      return;
    }
    serverAnalyticsStore = { meetings: [], users: [], source: 'none', updatedAt: Date.now() };
    saveStoredAnalytics(serverAnalyticsStore);
    res.json({ ok: true });
  });

  // Real Web Visitor / Pageview Counter with Admin-configurable baseline (no hardcoded fake counts)
  interface WebVisitsStore {
    baselineVisits: number;
    baselineNote: string;
    totalLiveVisits: number;
    dailyByDate: Record<string, number>;
    monthlyByMonth: Record<string, number>;
    updatedAt: number;
  }

  const WEB_VISITS_FILE = path.join(process.cwd(), 'uploads', 'web-visits.json');

  const getDateKeysNow = () => {
    const d = new Date();
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    return { dayKey: `${yyyy}-${mm}-${dd}`, monthKey: `${yyyy}-${mm}` };
  };

  const loadWebVisits = (): WebVisitsStore => {
    try {
      if (fs.existsSync(WEB_VISITS_FILE)) {
        const parsed = JSON.parse(fs.readFileSync(WEB_VISITS_FILE, 'utf-8')) as Partial<WebVisitsStore>;
        return {
          baselineVisits: Math.max(0, Math.floor(Number(parsed.baselineVisits) || 0)),
          baselineNote: typeof parsed.baselineNote === 'string' ? parsed.baselineNote.slice(0, 120) : '',
          totalLiveVisits: Math.max(0, Math.floor(Number(parsed.totalLiveVisits) || 0)),
          dailyByDate: parsed.dailyByDate && typeof parsed.dailyByDate === 'object' ? parsed.dailyByDate : {},
          monthlyByMonth:
            parsed.monthlyByMonth && typeof parsed.monthlyByMonth === 'object' ? parsed.monthlyByMonth : {},
          updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : 0,
        };
      }
    } catch {
      // ignore corrupt file
    }
    return {
      baselineVisits: 0,
      baselineNote: '',
      totalLiveVisits: 0,
      dailyByDate: {},
      monthlyByMonth: {},
      updatedAt: 0,
    };
  };

  const saveWebVisits = (store: WebVisitsStore): void => {
    try {
      const dir = path.dirname(WEB_VISITS_FILE);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      // Trim daily history to last 180 days to keep file compact
      const dayEntries = Object.entries(store.dailyByDate).sort(([a], [b]) => a.localeCompare(b));
      const trimmedDaily =
        dayEntries.length > 180 ? Object.fromEntries(dayEntries.slice(-180)) : store.dailyByDate;
      fs.writeFileSync(
        WEB_VISITS_FILE,
        JSON.stringify({ ...store, dailyByDate: trimmedDaily }),
        'utf-8',
      );
    } catch {
      // ignore disk errors
    }
  };

  let webVisitsStore: WebVisitsStore = loadWebVisits();
  let visitsSaveTimer: ReturnType<typeof setTimeout> | null = null;
  const scheduleWebVisitsSave = () => {
    if (visitsSaveTimer) return;
    visitsSaveTimer = setTimeout(() => {
      visitsSaveTimer = null;
      saveWebVisits(webVisitsStore);
    }, 1500);
  };

  const buildVisitsSummary = () => {
    const { dayKey, monthKey } = getDateKeysNow();
    return {
      baselineVisits: webVisitsStore.baselineVisits,
      baselineNote: webVisitsStore.baselineNote,
      totalLiveVisits: webVisitsStore.totalLiveVisits,
      totalCombinedVisits: webVisitsStore.baselineVisits + webVisitsStore.totalLiveVisits,
      todayVisits: webVisitsStore.dailyByDate[dayKey] || 0,
      monthVisits: webVisitsStore.monthlyByMonth[monthKey] || 0,
      dailyByDate: webVisitsStore.dailyByDate,
      monthlyByMonth: webVisitsStore.monthlyByMonth,
      updatedAt: webVisitsStore.updatedAt,
    };
  };

  app.post('/api/analytics/visit', (_req, res) => {
    const { dayKey, monthKey } = getDateKeysNow();
    webVisitsStore.totalLiveVisits += 1;
    webVisitsStore.dailyByDate[dayKey] = (webVisitsStore.dailyByDate[dayKey] || 0) + 1;
    webVisitsStore.monthlyByMonth[monthKey] = (webVisitsStore.monthlyByMonth[monthKey] || 0) + 1;
    webVisitsStore.updatedAt = Date.now();
    scheduleWebVisitsSave();
    res.json({ ok: true });
  });

  app.get('/api/admin/analytics/visits', async (req, res) => {
    const authCheck = await verifyAdminBearerToken(req);
    if (!authCheck.ok) {
      res.status(authCheck.status).json({ ok: false, error: authCheck.error });
      return;
    }
    res.json({ ok: true, visits: buildVisitsSummary() });
  });

  app.post('/api/admin/analytics/visits/baseline', async (req, res) => {
    const authCheck = await verifyAdminBearerToken(req);
    if (!authCheck.ok) {
      res.status(authCheck.status).json({ ok: false, error: authCheck.error });
      return;
    }
    const body = (req.body || {}) as { baselineVisits?: unknown; baselineNote?: unknown };
    const parsed = Math.floor(Number(body.baselineVisits));
    if (!Number.isFinite(parsed) || parsed < 0 || parsed > 100_000_000) {
      res.status(400).json({ ok: false, error: 'Masukkan angka baseline kunjungan yang valid (≥ 0).' });
      return;
    }
    webVisitsStore.baselineVisits = parsed;
    webVisitsStore.baselineNote =
      typeof body.baselineNote === 'string' ? body.baselineNote.trim().slice(0, 120) : '';
    webVisitsStore.updatedAt = Date.now();
    saveWebVisits(webVisitsStore);
    res.json({ ok: true, visits: buildVisitsSummary() });
  });

  app.get('/api/turn-config', async (_req, res) => {
    if (!activeTurnConfig && !turnConfigExplicitlySet) {
      await syncTurnConfigFromFirestore().catch(() => null);
    }
    res.json({ ok: true, turnConfig: activeTurnConfig });
  });

  app.post('/api/admin/turn-config', async (req, res) => {
    const authCheck = await verifyAdminBearerToken(req);
    if (!authCheck.ok) {
      res.status(authCheck.status).json({ ok: false, error: authCheck.error });
      return;
    }
    try {
      const body = req.body as { url?: string; username?: string; credential?: string } | undefined;
      const rawUrl = typeof body?.url === 'string' ? body.url.trim() : '';
      turnConfigExplicitlySet = true;
      if (rawUrl) {
        activeTurnConfig = {
          url: rawUrl,
          username: typeof body?.username === 'string' ? body.username.trim() : '',
          credential: typeof body?.credential === 'string' ? body.credential.trim() : '',
        };
        saveStoredTurnConfig(activeTurnConfig);
      } else {
        activeTurnConfig = null;
        saveStoredTurnConfig(null);
      }

      // Broadcast new TURN configuration to all active rooms so connected clients can renegotiate/reconnect
      for (const room of rooms.values()) {
        broadcastToRoom(room, {
          type: 'rtc:turn-config',
          turnConfig: activeTurnConfig,
        });
      }

      res.json({ ok: true, turnConfig: activeTurnConfig });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : 'Gagal menyimpan konfigurasi TURN' });
    }
  });

  const runMediaHealthCheck = async (force = false): Promise<MediaHealthState> => {
    if (mediaHealthInFlight && !force) return mediaHealthInFlight;
    const task = (async (): Promise<MediaHealthState> => {
      await syncTurnConfigFromFirestore(force).catch(() => null);
      const effective = getEffectiveLiveKitConfig();
      let sfuHealthy = true;
      let sfuStatusCode = 0;
      let sfuError = '';

      if (effective.enabled && effective.configured) {
        const check = await validateLiveKitServerAuth(
          effective.url,
          effective.apiKey,
          effective.apiSecret,
          force,
        ).catch((err: unknown) => ({
          reachable: false,
          tokenAccepted: false,
          authRejected: false,
          statusCode: 0,
          errorDetail: err instanceof Error ? err.message : 'Gagal menghubungi LiveKit',
        }));
        sfuStatusCode = check.statusCode;
        if (check.authRejected) {
          sfuHealthy = false;
          sfuError = `Kredensial ditolak (${check.statusCode || 401} ${check.errorDetail || 'invalid token'})`;
        } else if (!check.tokenAccepted) {
          sfuHealthy = false;
          sfuError = check.errorDetail || 'Server LiveKit tidak merespons';
        }
      } else if (!effective.configured && !effective.enabled) {
        sfuHealthy = true;
      }

      const turnCfg = activeTurnConfig;
      let turnHealthy = false;
      let udpOk = false;
      let tcpOk = false;
      let turnError = '';

      if (!turnCfg || !turnCfg.url) {
        turnHealthy = false;
        turnError = 'Server TURN belum dikonfigurasi.';
      } else {
        const parsed = parseTurnHostPort(turnCfg.url);
        if (!parsed) {
          turnHealthy = false;
          turnError = `Format alamat TURN tidak valid: ${turnCfg.url}`;
        } else {
          [udpOk, tcpOk] = await Promise.all([
            probeTurnUdp(parsed.host, parsed.port),
            probeTurnTcp(parsed.host, parsed.port),
          ]);
          turnHealthy = udpOk || tcpOk;
          if (!turnHealthy) {
            turnError = `Server TURN ${parsed.host}:${parsed.port} tidak merespons (UDP & TCP gagal).`;
          }
        }
      }

      const now = Date.now();
      const sfuHasIssue = effective.enabled && effective.configured && !sfuHealthy;
      const turnHasIssue = !turnHealthy;
      const next: MediaHealthState = {
        lastCheckedAt: now,
        nextCheckAt: now + MEDIA_HEALTH_INTERVAL_MS,
        intervalMs: MEDIA_HEALTH_INTERVAL_MS,
        sfu: {
          configured: effective.configured,
          enabled: effective.enabled,
          source: effective.source,
          url: effective.url,
          healthy: sfuHealthy,
          statusCode: sfuStatusCode,
          error: sfuError,
        },
        turn: {
          configured: Boolean(turnCfg?.url),
          url: turnCfg?.url || '',
          healthy: turnHealthy,
          udpOk,
          tcpOk,
          error: turnError,
        },
        hasIssue: sfuHasIssue || turnHasIssue,
      };
      mediaHealthState = next;
      return next;
    })();

    mediaHealthInFlight = task;
    try {
      return await task;
    } finally {
      if (mediaHealthInFlight === task) {
        mediaHealthInFlight = null;
      }
    }
  };

  app.get('/api/server/media-health', async (_req, res) => {
    if (mediaHealthState.lastCheckedAt === 0) {
      await runMediaHealthCheck(false).catch(() => undefined);
    }
    res.json({ ok: true, health: mediaHealthState });
  });

  app.post('/api/admin/media-health/refresh', async (req, res) => {
    const authCheck = await verifyAdminBearerToken(req);
    if (!authCheck.ok) {
      res.status(authCheck.status).json({ ok: false, error: authCheck.error });
      return;
    }
    const health = await runMediaHealthCheck(true);
    res.json({ ok: true, health });
  });

  app.get('/api/livekit/status', async (_req, res) => {
    const effective = getEffectiveLiveKitConfig();
    if (effective.enabled && effective.configured) {
      await validateLiveKitServerAuth(effective.url, effective.apiKey, effective.apiSecret).catch(
        () => undefined,
      );
    }
    res.json({ ok: true, ...getPublicSfuStatus() });
  });

  app.get('/api/admin/livekit-config', async (req, res) => {
    const authCheck = await verifyAdminBearerToken(req);
    if (!authCheck.ok) {
      res.status(authCheck.status).json({ ok: false, error: authCheck.error });
      return;
    }
    const effective = getEffectiveLiveKitConfig();
    res.json({
      ok: true,
      enabled: effective.enabled,
      configured: effective.configured,
      url: effective.url,
      apiKey: effective.apiKey,
      hasApiSecret: Boolean(effective.apiSecret),
      source: effective.source,
    });
  });

  app.post('/api/admin/livekit-config', async (req, res) => {
    const authCheck = await verifyAdminBearerToken(req);
    if (!authCheck.ok) {
      res.status(authCheck.status).json({ ok: false, error: authCheck.error });
      return;
    }

    try {
      const body = req.body as {
        enabled?: unknown;
        url?: unknown;
        apiKey?: unknown;
        apiSecret?: unknown;
        resetToEnv?: unknown;
      } | undefined;

      if (body?.resetToEnv === true) {
        adminSfuConfig = null;
        saveStoredSfuConfig(null);
      } else {
        const enabled = Boolean(body?.enabled);
        const url = typeof body?.url === 'string' ? body.url.trim().slice(0, 300) : '';
        const apiKey = typeof body?.apiKey === 'string' ? body.apiKey.trim().slice(0, 160) : '';
        const incomingSecret = typeof body?.apiSecret === 'string' ? body.apiSecret.trim().slice(0, 256) : '';
        const apiSecret = incomingSecret || adminSfuConfig?.apiSecret || '';

        if (url && !isValidLiveKitUrl(url)) {
          res.status(400).json({
            ok: false,
            error: 'URL LiveKit harus dimulai dengan wss:// atau ws:// (contoh: wss://project.livekit.cloud).',
          });
          return;
        }
        if (enabled && (!url || !apiKey || !apiSecret)) {
          res.status(400).json({
            ok: false,
            error: 'Lengkapi URL LiveKit, API Key, dan API Secret untuk mengaktifkan mode SFU.',
          });
          return;
        }

        adminSfuConfig = { enabled, url, apiKey, apiSecret };
        saveStoredSfuConfig(adminSfuConfig);
      }

      livekitValidationCache = null;
      const effective = getEffectiveLiveKitConfig();
      if (effective.enabled && effective.configured) {
        await validateLiveKitServerAuth(effective.url, effective.apiKey, effective.apiSecret, true).catch(
          () => undefined,
        );
      }

      const publicStatus = getPublicSfuStatus();
      void runMediaHealthCheck(false).catch(() => undefined);
      for (const room of rooms.values()) {
        broadcastToRoom(room, {
          type: 'rtc:sfu-status',
          sfuStatus: publicStatus,
        });
      }

      res.json({ ok: true, status: publicStatus });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Gagal menyimpan konfigurasi LiveKit SFU.',
      });
    }
  });

  app.post('/api/admin/livekit-test', async (req, res) => {
    const authCheck = await verifyAdminBearerToken(req);
    if (!authCheck.ok) {
      res.status(authCheck.status).json({ ok: false, error: authCheck.error });
      return;
    }

    try {
      const body = req.body as { url?: unknown; apiKey?: unknown; apiSecret?: unknown } | undefined;
      const effective = getEffectiveLiveKitConfig();
      const url = typeof body?.url === 'string' && body.url.trim() ? body.url.trim().slice(0, 300) : effective.url;
      const apiKey =
        typeof body?.apiKey === 'string' && body.apiKey.trim() ? body.apiKey.trim().slice(0, 160) : effective.apiKey;
      const apiSecret =
        typeof body?.apiSecret === 'string' && body.apiSecret.trim()
          ? body.apiSecret.trim().slice(0, 256)
          : effective.apiSecret;

      if (!isValidLiveKitUrl(url) || !apiKey || !apiSecret) {
        res.status(400).json({
          ok: false,
          error: 'URL LiveKit (wss://...), API Key, dan API Secret harus diisi untuk menguji token.',
        });
        return;
      }

      const check = await validateLiveKitServerAuth(url, apiKey, apiSecret, true);

      res.json({
        ok: true,
        tokenIssued: true,
        reachable: check.reachable,
        tokenAccepted: check.tokenAccepted,
        authRejected: check.authRejected,
        statusCode: check.statusCode,
        errorDetail: check.errorDetail,
        url,
      });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Gagal membuat token uji LiveKit.',
      });
    }
  });

  app.post('/api/livekit/token', async (req, res) => {
    try {
      const body = req.body as { roomId?: unknown; peerId?: unknown } | undefined;
      const cleanRoomId = sanitizeRoomId(body?.roomId);
      const cleanPeerId = typeof body?.peerId === 'string' ? body.peerId.trim().slice(0, 64) : '';

      if (!cleanPeerId) {
        res.status(400).json({ ok: false, error: 'Identitas peserta tidak valid.' });
        return;
      }

      const room = rooms.get(cleanRoomId);
      const participant = room?.participants.get(cleanPeerId);
      if (!room || !participant) {
        res.status(403).json({
          ok: false,
          error: 'Peserta belum tergabung ke ruangan WebSocket.',
        });
        return;
      }

      const effective = getEffectiveLiveKitConfig();
      if (!effective.enabled || !effective.configured) {
        res.status(503).json({
          ok: false,
          fallbackToMesh: true,
          error: 'LiveKit SFU belum diaktifkan.',
        });
        return;
      }

      const authCheck = await validateLiveKitServerAuth(
        effective.url,
        effective.apiKey,
        effective.apiSecret,
      );
      if (authCheck.authRejected) {
        res.status(503).json({
          ok: false,
          fallbackToMesh: true,
          authRejected: true,
          error: `Kredensial LiveKit SFU ditolak server (${authCheck.statusCode} ${authCheck.errorDetail}). Beralih ke P2P Mesh.`,
        });
        return;
      }

      const at = new AccessToken(effective.apiKey, effective.apiSecret, {
        identity: participant.id,
        name: participant.name,
        ttl: '6h',
      });
      at.addGrant({
        roomJoin: true,
        room: cleanRoomId,
        canPublish: true,
        canSubscribe: true,
        canPublishData: false,
      });

      const token = await at.toJwt();
      res.json({
        ok: true,
        token,
        url: effective.url,
      });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Gagal menerbitkan token LiveKit.',
      });
    }
  });

  app.post('/api/tts', async (req, res) => {
    try {
      if (!process.env.GEMINI_API_KEY) {
        res.status(503).json({
          error: 'Kunci API Gemini belum tersedia di server. Periksa panel Settings > Secrets.',
        });
        return;
      }

      const body = req.body as {
        text?: string;
        voiceName?: string;
        style?: string;
        mode?: 'single' | 'dialogue';
        speakerA?: string;
        speakerB?: string;
        voiceA?: string;
        voiceB?: string;
      };

      const rawText = typeof body.text === 'string' ? body.text.trim() : '';
      if (!rawText) {
        res.status(400).json({ error: 'Teks pengumuman tidak boleh kosong.' });
        return;
      }

      const text = rawText.slice(0, 1500);
      const mode = body.mode === 'dialogue' ? 'dialogue' : 'single';
      const voiceName = body.voiceName && ALLOWED_VOICES.has(body.voiceName) ? body.voiceName : 'Kore';
      const style = typeof body.style === 'string' && body.style.trim() ? body.style.trim().slice(0, 160) : '';

      let response;

      if (mode === 'dialogue') {
        const speakerA = (body.speakerA || 'Pembawa Acara').trim().slice(0, 32) || 'Pembawa Acara';
        const speakerB = (body.speakerB || 'Rekan').trim().slice(0, 32) || 'Rekan';
        const voiceA = body.voiceA && ALLOWED_VOICES.has(body.voiceA) ? body.voiceA : 'Puck';
        const voiceB = body.voiceB && ALLOWED_VOICES.has(body.voiceB) ? body.voiceB : 'Kore';

        // Split lines into alternating parts if formatted with newlines, else split into 2 sentences
        const lines = text
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean);

        const parts =
          lines.length >= 2
            ? lines.slice(0, 8).map((line, index) => {
                const isFirst = index % 2 === 0;
                const speaker = isFirst ? speakerA : speakerB;
                const cleanLine = line.replace(/^[^:]{1,28}:\s*/, '');
                return {
                  text: `${speaker}: ${cleanLine}`,
                  speechMetadata: {
                    speaker,
                    style: style || (isFirst ? 'Clear, warm meeting host' : 'Friendly, attentive colleague'),
                  },
                };
              })
            : [
                {
                  text: `${speakerA}: ${text}`,
                  speechMetadata: {
                    speaker: speakerA,
                    style: style || 'Clear, warm meeting host',
                  },
                },
                {
                  text: `${speakerB}: |mhm| Baik, terima kasih atas informasinya.`,
                  speechMetadata: {
                    speaker: speakerB,
                    style: 'Friendly, attentive colleague',
                  },
                },
              ];

        response = await ttsAi.models.generateContent({
          model: 'gemini-2.5-flash',
          contents: [{ role: 'user', parts }],
          config: {
            responseModalities: ['AUDIO'],
            speechConfig: {
              multiSpeakerVoiceConfig: {
                speakerVoiceConfigs: [
                  {
                    speaker: speakerA,
                    voiceConfig: { prebuiltVoiceConfig: { voiceName: voiceA } },
                  },
                  {
                    speaker: speakerB,
                    voiceConfig: { prebuiltVoiceConfig: { voiceName: voiceB } },
                  },
                ],
              },
            },
          },
        });
      } else {
        response = await ttsAi.models.generateContent({
          model: 'gemini-2.5-flash',
          contents: [
            {
              role: 'user',
              parts: [
                style
                  ? {
                      text,
                      speechMetadata: { style },
                    }
                  : { text },
              ],
            },
          ],
          config: {
            responseModalities: ['AUDIO'],
            speechConfig: {
              voiceConfig: {
                prebuiltVoiceConfig: { voiceName },
              },
            },
          },
        });
      }

      const base64Audio = response.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;
      if (!base64Audio) {
        res.status(502).json({ error: 'Model tidak menghasilkan data audio.' });
        return;
      }

      res.json({
        audioBase64: base64Audio,
        mimeType: 'audio/wav',
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Gagal membuat audio TTS.';
      console.error('[TTS Error]', err);
      res.status(500).json({ error: message });
    }
  });

  const server = http.createServer(app);

  // WebSocket server for room presence, WebRTC signaling, chat, shared screenshots, & voice announcements
  const wss = new WebSocketServer({
    server,
    path: '/ws',
    maxPayload: 15 * 1024 * 1024,
  });

  wss.on('connection', (ws: WebSocket) => {
    let currentRoomId: string | null = null;
    let currentPeerId: string | null = null;

    let intentionalLeave = false;

    const cleanupPeer = () => {
      if (!currentRoomId || !currentPeerId) return;
      const room = rooms.get(currentRoomId);
      if (!room) return;

      const existing = room.participants.get(currentPeerId);
      if (existing && existing.ws === ws) {
        room.participants.delete(currentPeerId);
        const prevWatched = room.watchingMap.get(currentPeerId);
        if (prevWatched) {
          for (const targetId of prevWatched) {
            const target = room.participants.get(targetId);
            if (target && target.ws.readyState === WebSocket.OPEN) {
              sendToSocket(target.ws, {
                type: 'rtc:watcher-update',
                watcherId: currentPeerId,
                watching: false,
              });
            }
          }
          room.watchingMap.delete(currentPeerId);
        }
        for (const set of room.watchingMap.values()) {
          set.delete(currentPeerId);
        }

        broadcastToRoom(room, {
          type: 'participant:left',
          peerId: currentPeerId,
        });

        // Clear shared relay screen, snapshot, or document if the presenter left
        let presentationEnded = existing.screenSharing;
        const wasRelayOwner = Boolean(room.screenRelay && room.screenRelay.senderId === currentPeerId);
        if (wasRelayOwner) {
          room.screenRelay = null;
          presentationEnded = true;
        }
        // Always broadcast screen:relay-stop if the departing peer was sharing screen or owned the relay
        // so all clients immediately drop any stuck screen share view
        if (wasRelayOwner || existing.screenSharing) {
          broadcastToRoom(room, {
            type: 'screen:relay-stop',
            senderId: currentPeerId,
          });
        }
        if (room.sharedSnapshot && room.sharedSnapshot.senderId === currentPeerId) {
          room.sharedSnapshot = null;
          presentationEnded = true;
          broadcastToRoom(room, {
            type: 'snapshot:updated',
            snapshot: null,
          });
        }
        if (room.sharedDocument && room.sharedDocument.senderId === currentPeerId) {
          const isExplicitHostExit = intentionalLeave && room.hostPeerId === currentPeerId;
          if (isExplicitHostExit) {
            clearPendingDocTimer(room);
            room.sharedDocument = null;
            room.sharedDocuments = [];
            room.annotations = [];
            presentationEnded = true;
            broadcastToRoom(room, {
              type: 'document:updated',
              document: null,
              documents: [],
            });
            broadcastToRoom(room, {
              type: 'annotation:cleared',
              scopeKey: null,
            });
          } else {
            // Give presenter 2 minutes (120s) grace period to auto-reconnect without losing shared document
            const capturedRoomId = currentRoomId;
            const capturedSenderId = currentPeerId;
            const capturedDocId = room.sharedDocument.id;
            clearPendingDocTimer(room);
            room.pendingDocClearSenderId = capturedSenderId;
            room.pendingDocClearTimer = setTimeout(() => {
              const targetRoom = rooms.get(capturedRoomId);
              if (!targetRoom) return;
              targetRoom.pendingDocClearTimer = null;
              targetRoom.pendingDocClearSenderId = null;
              if (targetRoom.participants.has(capturedSenderId)) return;
              if (!targetRoom.sharedDocument || targetRoom.sharedDocument.id !== capturedDocId) return;

              targetRoom.sharedDocument = null;
              targetRoom.sharedDocuments = [];
              targetRoom.annotations = [];
              broadcastToRoom(targetRoom, {
                type: 'document:updated',
                document: null,
                documents: [],
              });
              broadcastToRoom(targetRoom, {
                type: 'annotation:cleared',
                scopeKey: null,
              });
              if (
                !targetRoom.screenRelay &&
                !targetRoom.sharedSnapshot &&
                !Array.from(targetRoom.participants.values()).some((p) => p.screenSharing)
              ) {
                targetRoom.presentationLayout = 'auto';
                targetRoom.presentationViewport = { ...DEFAULT_VIEWPORT };
                broadcastToRoom(targetRoom, { type: 'presentation:layout', layout: targetRoom.presentationLayout });
                broadcastToRoom(targetRoom, { type: 'presentation:viewport', viewport: targetRoom.presentationViewport });
              }
              if (targetRoom.participants.size === 0) {
                clearPendingEmptyTimer(targetRoom);
                rooms.delete(capturedRoomId);
              }
            }, 120000);
          }
        }

        // Reassign host if current host left while other participants remain active
        if (room.hostPeerId === currentPeerId) {
          const nextHost = Array.from(room.participants.values()).sort((a, b) => a.joinedAt - b.joinedAt)[0];
          room.hostPeerId = nextHost ? nextHost.id : null;
          if (room.participants.size > 0) {
            broadcastToRoom(room, {
              type: 'room:host-changed',
              hostPeerId: room.hostPeerId,
            });
          }
        }

        if (
          presentationEnded &&
          !room.screenRelay &&
          !room.sharedSnapshot &&
          !room.sharedDocument &&
          !Array.from(room.participants.values()).some((p) => p.screenSharing)
        ) {
          room.presentationLayout = 'auto';
          room.presentationViewport = { ...DEFAULT_VIEWPORT };
          broadcastToRoom(room, { type: 'presentation:layout', layout: room.presentationLayout });
          broadcastToRoom(room, { type: 'presentation:viewport', viewport: room.presentationViewport });
        }

        if (room.participants.size === 0) {
          if (intentionalLeave && !room.sharedDocument) {
            clearPendingDocTimer(room);
            clearPendingEmptyTimer(room);
            rooms.delete(currentRoomId);
          } else {
            // Keep room state (chat, shared material, password) alive for 2 minutes on transient drops
            const capturedRoomId = currentRoomId;
            clearPendingEmptyTimer(room);
            room.pendingEmptyDeleteTimer = setTimeout(() => {
              const targetRoom = rooms.get(capturedRoomId);
              if (targetRoom && targetRoom.participants.size === 0) {
                clearPendingDocTimer(targetRoom);
                rooms.delete(capturedRoomId);
              }
            }, 120000);
          }
        }
      }
      currentRoomId = null;
      currentPeerId = null;
    };

    ws.on('pong', () => {
      if (!currentRoomId || !currentPeerId) return;
      const room = rooms.get(currentRoomId);
      const peer = room?.participants.get(currentPeerId);
      if (peer) {
        peer.isAlive = true;
        peer.missedPings = 0;
      }
    });

    ws.on('message', (rawData) => {
      const byteLen = Buffer.isBuffer(rawData) ? rawData.byteLength : Buffer.byteLength(String(rawData));
      bytesReceivedLastWindow += byteLen;
      totalBytesReceived += byteLen;

      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(rawData.toString());
      } catch {
        return;
      }

      const type = msg.type;
      if (typeof type !== 'string') return;

      if (type === 'room:join') {
        cleanupPeer();
        intentionalLeave = false;
        const roomId = sanitizeRoomId(msg.roomId);
        const peerId = typeof msg.peerId === 'string' && msg.peerId.trim() ? msg.peerId.trim().slice(0, 64) : '';
        const name = typeof msg.name === 'string' && msg.name.trim() ? msg.name.trim().slice(0, 40) : 'Peserta';
        const incomingPasswordHash = hashRoomPassword(msg.password);

        if (!peerId) return;

        const room = getOrCreateRoom(roomId);

        const isJoiningCreator = Boolean(msg.isCreator);
        const incomingUserUid =
          typeof msg.userUid === 'string' && msg.userUid.trim() ? msg.userUid.trim().slice(0, 128) : '';

        if (room.participants.size === 0) {
          room.passwordHash = incomingPasswordHash;
          room.hostPeerId = peerId;
          room.creatorUid = isJoiningCreator && incomingUserUid ? incomingUserUid : null;
        } else if (room.passwordHash !== null) {
          if (!incomingPasswordHash) {
            sendToSocket(ws, {
              type: 'room:error',
              code: 'PASSWORD_REQUIRED',
              message: `Ruangan "${roomId}" dilindungi password. Masukkan password untuk masuk.`,
            });
            return;
          }
          if (incomingPasswordHash !== room.passwordHash) {
            sendToSocket(ws, {
              type: 'room:error',
              code: 'WRONG_PASSWORD',
              message: `Password untuk ruangan "${roomId}" salah, atau nama ruangan sedang digunakan kelompok lain.`,
            });
            return;
          }
        } else if (incomingPasswordHash !== null) {
          sendToSocket(ws, {
            type: 'room:error',
            code: 'ROOM_COLLISION',
            message: `Nama ruangan "${roomId}" sudah aktif tanpa password. Gunakan nama ruangan lain atau kosongkan password untuk bergabung.`,
          });
          return;
        }

        const MAX_ROOM_PARTICIPANTS = 100;
        if (room.participants.size >= MAX_ROOM_PARTICIPANTS && !room.participants.has(peerId)) {
          sendToSocket(ws, {
            type: 'room:error',
            code: 'ROOM_FULL',
            message: `Ruangan "${roomId}" sudah penuh (maksimal ${MAX_ROOM_PARTICIPANTS} peserta).`,
          });
          return;
        }

        const rawQuality = msg.networkQuality;
        const networkQuality: NetworkQualityLevel =
          rawQuality === 'low' || rawQuality === 'very-low' ? rawQuality : 'good';

        const participant: ParticipantConnection = {
          id: peerId,
          name,
          camOn: Boolean(msg.camOn),
          micOn: Boolean(msg.micOn),
          screenSharing: Boolean(msg.screenSharing),
          handRaised: Boolean(msg.handRaised),
          networkQuality,
          joinedAt: Date.now(),
          ws,
          isAlive: true,
          missedPings: 0,
          userUid: incomingUserUid || undefined,
        };

        clearPendingEmptyTimer(room);
        if (room.pendingDocClearSenderId === peerId) {
          clearPendingDocTimer(room);
        }

        const prevPeer = room.participants.get(peerId);
        if (prevPeer && prevPeer.ws !== ws) {
          try {
            prevPeer.ws.close(4001, 'Replaced by newer connection');
          } catch {
            // ignore
          }
        }

        room.participants.set(peerId, participant);
        if (!room.hostPeerId || !room.participants.has(room.hostPeerId)) {
          room.hostPeerId = peerId;
        }
        if (isJoiningCreator && incomingUserUid && !room.creatorUid) {
          room.creatorUid = incomingUserUid;
        }
        currentRoomId = roomId;
        currentPeerId = peerId;

        sendToSocket(ws, {
          type: 'room:state',
          roomId,
          hasPassword: Boolean(room.passwordHash),
          hostPeerId: room.hostPeerId,
          participants: serializeParticipants(room),
          turnConfig: activeTurnConfig,
          sfuStatus: getPublicSfuStatus(),
          screenRelay: room.screenRelay,
          sharedSnapshot: room.sharedSnapshot,
          sharedDocument: serializeDocumentMeta(room.sharedDocument),
          sharedDocuments: serializeDocumentsList(room),
          presentationLayout: room.presentationLayout,
          presentationViewport: room.presentationViewport,
          annotations: room.annotations,
          messages: room.messages,
        });

        if (!activeTurnConfig && !turnConfigExplicitlySet) {
          void syncTurnConfigFromFirestore().then((loaded) => {
            if (loaded) {
              for (const r of rooms.values()) {
                broadcastToRoom(r, {
                  type: 'rtc:turn-config',
                  turnConfig: loaded,
                });
              }
            }
          });
        }

        broadcastToRoom(
          room,
          {
            type: 'participant:joined',
            participant: {
              id: participant.id,
              name: participant.name,
              camOn: participant.camOn,
              micOn: participant.micOn,
              screenSharing: participant.screenSharing,
              handRaised: Boolean(participant.handRaised),
              networkQuality: participant.networkQuality ?? 'good',
              joinedAt: participant.joinedAt,
            },
          },
          peerId,
        );
        return;
      }

      if (!currentRoomId || !currentPeerId) return;
      const room = rooms.get(currentRoomId);
      if (!room) return;
      const sender = room.participants.get(currentPeerId);
      if (!sender) return;

      if (type === 'room:leave') {
        intentionalLeave = true;
        cleanupPeer();
        return;
      }

      if (type === 'ping') {
        sender.isAlive = true;
        sender.missedPings = 0;
        sendToSocket(ws, {
          type: 'pong',
          ts: typeof msg.ts === 'number' ? msg.ts : Date.now(),
        });
        return;
      }

      if (type === 'participant:update') {
        const wasScreenSharing = sender.screenSharing;
        if (typeof msg.camOn === 'boolean') sender.camOn = msg.camOn;
        if (typeof msg.micOn === 'boolean') sender.micOn = msg.micOn;
        if (typeof msg.screenSharing === 'boolean') sender.screenSharing = msg.screenSharing;
        if (typeof msg.handRaised === 'boolean') sender.handRaised = msg.handRaised;
        if (typeof msg.name === 'string' && msg.name.trim()) sender.name = msg.name.trim().slice(0, 40);

        broadcastToRoom(room, {
          type: 'participant:updated',
          participant: {
            id: sender.id,
            name: sender.name,
            camOn: sender.camOn,
            micOn: sender.micOn,
            screenSharing: sender.screenSharing,
            handRaised: Boolean(sender.handRaised),
            networkQuality: sender.networkQuality ?? 'good',
            joinedAt: sender.joinedAt,
          },
        });

        if (wasScreenSharing && !sender.screenSharing && room.screenRelay?.senderId === sender.id) {
          room.screenRelay = null;
          broadcastToRoom(room, { type: 'screen:relay-stop', senderId: sender.id });
        }

        if (
          wasScreenSharing &&
          !sender.screenSharing &&
          !room.screenRelay &&
          !room.sharedSnapshot &&
          !room.sharedDocument &&
          !Array.from(room.participants.values()).some((p) => p.screenSharing)
        ) {
          room.presentationLayout = 'auto';
          room.presentationViewport = { ...DEFAULT_VIEWPORT };
          broadcastToRoom(room, { type: 'presentation:layout', layout: room.presentationLayout });
          broadcastToRoom(room, { type: 'presentation:viewport', viewport: room.presentationViewport });
        }
        return;
      }

      if (type === 'network:quality') {
        const q = msg.quality;
        if (q !== 'good' && q !== 'low' && q !== 'very-low') return;
        sender.networkQuality = q;
        broadcastToRoom(room, {
          type: 'participant:quality',
          peerId: sender.id,
          quality: q,
        });
        return;
      }

      if (type === 'rtc:visible-peers') {
        const rawIds = Array.isArray(msg.visibleIds) ? msg.visibleIds : [];
        const nextSet = new Set<string>();
        // In rooms with <= 6 participants, always keep all peers active so video is never paused with replaceTrack(null)
        if (room.participants.size <= 6) {
          for (const p of room.participants.values()) {
            if (p.id !== sender.id) {
              nextSet.add(p.id);
            }
          }
        } else {
          for (const id of rawIds) {
            if (typeof id === 'string' && id !== sender.id && room.participants.has(id)) {
              nextSet.add(id);
            }
          }
        }
        const prevSet = room.watchingMap.get(sender.id) ?? new Set<string>();
        for (const id of nextSet) {
          if (!prevSet.has(id)) {
            const target = room.participants.get(id);
            if (target && target.ws.readyState === WebSocket.OPEN) {
              sendToSocket(target.ws, {
                type: 'rtc:watcher-update',
                watcherId: sender.id,
                watching: true,
              });
            }
          }
        }
        for (const id of prevSet) {
          if (!nextSet.has(id)) {
            const target = room.participants.get(id);
            if (target && target.ws.readyState === WebSocket.OPEN) {
              sendToSocket(target.ws, {
                type: 'rtc:watcher-update',
                watcherId: sender.id,
                watching: false,
              });
            }
          }
        }
        room.watchingMap.set(sender.id, nextSet);
        return;
      }

      if (type === 'room:end-all') {
        const canEndAll = room.hostPeerId === sender.id;
        if (!canEndAll) {
          sendToSocket(ws, {
            type: 'room:error',
            code: 'NOT_HOST',
            message: 'Hanya host atau pembuat ruangan yang dapat mengakhiri rapat untuk semua peserta.',
          });
          return;
        }
        room.screenRelay = null;
        room.sharedSnapshot = null;
        room.sharedDocument = null;
        room.sharedDocuments = [];
        room.annotations = [];
        clearPendingDocTimer(room);
        clearPendingEmptyTimer(room);
        broadcastToRoom(room, {
          type: 'screen:relay-stop',
          senderId: sender.id,
        });
        broadcastToRoom(room, {
          type: 'snapshot:updated',
          snapshot: null,
        });
        broadcastToRoom(room, {
          type: 'document:updated',
          document: null,
          documents: [],
        });
        broadcastToRoom(room, {
          type: 'room:ended',
          byName: sender.name,
        });
        rooms.delete(currentRoomId);
        return;
      }

      if (type === 'host:control-participant') {
        const canModerate =
          room.hostPeerId === sender.id ||
          Boolean(room.creatorUid && sender.userUid && sender.userUid === room.creatorUid);
        if (!canModerate) {
          sendToSocket(ws, {
            type: 'room:error',
            code: 'NOT_HOST',
            message: 'Hanya host atau pembuat ruangan yang dapat mengatur mikrofon atau kamera peserta.',
          });
          return;
        }
        const targetPeerId = typeof msg.targetPeerId === 'string' ? msg.targetPeerId : '';
        const action =
          msg.action === 'mute-mic' || msg.action === 'disable-cam' ? msg.action : null;
        if (!targetPeerId || !action || targetPeerId === sender.id) return;
        const target = room.participants.get(targetPeerId);
        if (!target) return;

        if (action === 'mute-mic') {
          target.micOn = false;
        } else {
          target.camOn = false;
        }

        if (target.ws.readyState === WebSocket.OPEN) {
          sendToSocket(target.ws, {
            type: 'host:media-forced',
            action,
            byName: sender.name,
          });
        }

        broadcastToRoom(room, {
          type: 'participant:updated',
          participant: {
            id: target.id,
            name: target.name,
            camOn: target.camOn,
            micOn: target.micOn,
            screenSharing: target.screenSharing,
            handRaised: Boolean(target.handRaised),
            networkQuality: target.networkQuality ?? 'good',
            joinedAt: target.joinedAt,
          },
        });
        return;
      }

      if (type === 'recording:notice') {
        const event = msg.event === 'start' ? 'start' : msg.event === 'stop' ? 'stop' : null;
        if (!event) return;
        broadcastToRoom(
          room,
          {
            type: 'recording:notice',
            event,
            senderId: sender.id,
            senderName: sender.name,
            timestamp: Date.now(),
          },
          sender.id,
        );
        return;
      }

      if (type === 'screen:relay-frame') {
        const dataUrl = typeof msg.dataUrl === 'string' ? msg.dataUrl : '';
        if (
          !/^data:image\/(?:webp|jpeg|png);base64,[A-Za-z0-9+/=]+$/.test(dataUrl) ||
          dataUrl.length > 3_500_000
        ) {
          return;
        }
        const width = Math.max(120, Math.min(2560, Math.round(Number(msg.width) || 1280)));
        const height = Math.max(120, Math.min(2560, Math.round(Number(msg.height) || 720)));
        const fpsMode = msg.fpsMode === 'motion' ? 'motion' : 'static';
        const isNewRelaySession = !room.screenRelay || room.screenRelay.senderId !== sender.id;
        if (!sender.screenSharing) {
          sender.screenSharing = true;
          broadcastToRoom(room, {
            type: 'participant:updated',
            participant: {
              id: sender.id,
              name: sender.name,
              camOn: sender.camOn,
              micOn: sender.micOn,
              screenSharing: true,
              handRaised: Boolean(sender.handRaised),
              networkQuality: sender.networkQuality ?? 'good',
              joinedAt: sender.joinedAt,
            },
          });
        }
        if (room.sharedDocument || room.sharedDocuments.length > 0) {
          clearPendingDocTimer(room);
          room.sharedDocument = null;
          room.sharedDocuments = [];
          broadcastToRoom(room, { type: 'document:updated', document: null, documents: [] });
        }
        if (room.sharedSnapshot) {
          room.sharedSnapshot = null;
          broadcastToRoom(room, { type: 'snapshot:updated', snapshot: null });
        }
        const frame: RelayedScreenFrame = {
          senderId: sender.id,
          senderName: sender.name,
          dataUrl,
          width,
          height,
          fpsMode,
          updatedAt: Date.now(),
        };
        room.screenRelay = frame;
        if (isNewRelaySession) {
          room.presentationLayout = 'auto';
          room.presentationViewport = { ...DEFAULT_VIEWPORT };
          broadcastToRoom(room, { type: 'presentation:layout', layout: room.presentationLayout });
          broadcastToRoom(room, { type: 'presentation:viewport', viewport: room.presentationViewport });
        }
        broadcastToRoom(
          room,
          {
            type: 'screen:relay-frame',
            frame,
          },
          sender.id,
        );
        return;
      }

      if (type === 'screen:relay-stop') {
        if (room.screenRelay && room.screenRelay.senderId === sender.id) {
          room.screenRelay = null;
        }
        if (sender.screenSharing) {
          sender.screenSharing = false;
        }
        broadcastToRoom(room, {
          type: 'screen:relay-stop',
          senderId: sender.id,
        });
        if (
          !room.screenRelay &&
          !room.sharedSnapshot &&
          !room.sharedDocument &&
          !Array.from(room.participants.values()).some((p) => p.id !== sender.id && p.screenSharing)
        ) {
          room.presentationLayout = 'auto';
          room.presentationViewport = { ...DEFAULT_VIEWPORT };
          broadcastToRoom(room, { type: 'presentation:layout', layout: room.presentationLayout });
          broadcastToRoom(room, { type: 'presentation:viewport', viewport: room.presentationViewport });
        }
        return;
      }

      if (type === 'rtc:signal') {
        const targetId = typeof msg.targetId === 'string' ? msg.targetId : '';
        const target = room.participants.get(targetId);
        if (target && target.ws.readyState === WebSocket.OPEN) {
          sendToSocket(target.ws, {
            type: 'rtc:signal',
            fromId: currentPeerId,
            signal: msg.signal,
          });
        }
        return;
      }

      if (type === 'snapshot:share') {
        const dataUrl = typeof msg.dataUrl === 'string' ? msg.dataUrl : '';
        if (
          !/^data:image\/(?:webp|jpeg|png);base64,[A-Za-z0-9+/=]+$/.test(dataUrl) ||
          dataUrl.length > 5_000_000
        ) {
          return;
        }
        const snapshot: SharedSnapshot = {
          id: typeof msg.id === 'string' ? msg.id : `${Date.now()}`,
          senderId: sender.id,
          senderName: sender.name,
          title: typeof msg.title === 'string' && msg.title.trim() ? msg.title.trim().slice(0, 80) : 'Tangkapan Layar',
          dataUrl,
          updatedAt: Date.now(),
        };
        if (room.sharedDocument || room.sharedDocuments.length > 0) {
          clearPendingDocTimer(room);
          room.sharedDocument = null;
          room.sharedDocuments = [];
          broadcastToRoom(room, { type: 'document:updated', document: null, documents: [] });
        }
        room.sharedSnapshot = snapshot;
        room.presentationLayout = 'auto';
        room.presentationViewport = { ...DEFAULT_VIEWPORT };
        broadcastToRoom(room, { type: 'presentation:layout', layout: room.presentationLayout });
        broadcastToRoom(room, { type: 'presentation:viewport', viewport: room.presentationViewport });
        broadcastToRoom(room, {
          type: 'snapshot:updated',
          snapshot,
        });
        return;
      }

      if (type === 'snapshot:clear') {
        if (room.sharedSnapshot && room.sharedSnapshot.senderId !== sender.id) return;
        room.sharedSnapshot = null;
        room.annotations = room.annotations.filter((s) => !s.scopeKey.startsWith('snapshot:'));
        room.presentationLayout = 'auto';
        room.presentationViewport = { ...DEFAULT_VIEWPORT };
        broadcastToRoom(room, { type: 'presentation:layout', layout: room.presentationLayout });
        broadcastToRoom(room, { type: 'presentation:viewport', viewport: room.presentationViewport });
        broadcastToRoom(room, {
          type: 'snapshot:updated',
          snapshot: null,
        });
        return;
      }

      if (type === 'document:page') {
        const doc = room.sharedDocument;
        if (!doc) return;
        if (doc.senderId !== sender.id) return;
        if (typeof msg.docId === 'string' && msg.docId !== doc.id) return;
        const nextPage = Number(msg.pageIndex);
        if (!Number.isInteger(nextPage) || nextPage < 0 || nextPage >= doc.totalPages) return;
        doc.currentPage = nextPage;
        doc.updatedAt = Date.now();
        room.presentationViewport = { ...DEFAULT_VIEWPORT };
        broadcastToRoom(room, { type: 'presentation:viewport', viewport: room.presentationViewport });
        broadcastToRoom(room, {
          type: 'document:page',
          docId: doc.id,
          currentPage: nextPage,
        });
        return;
      }

      if (type === 'document:switch') {
        const docId = typeof msg.docId === 'string' ? msg.docId.trim() : '';
        if (!docId) return;
        const targetDoc = room.sharedDocuments.find((d) => d.id === docId);
        if (!targetDoc) return;
        const canSwitch =
          targetDoc.senderId === sender.id ||
          room.hostPeerId === sender.id ||
          (room.sharedDocument && room.sharedDocument.senderId === sender.id);
        if (!canSwitch) return;
        if (room.sharedDocument?.id === targetDoc.id) return;
        targetDoc.updatedAt = Date.now();
        room.sharedDocument = targetDoc;
        room.presentationViewport = { ...DEFAULT_VIEWPORT };
        broadcastToRoom(room, { type: 'presentation:viewport', viewport: room.presentationViewport });
        broadcastToRoom(room, {
          type: 'document:updated',
          document: serializeDocumentMeta(targetDoc),
          documents: serializeDocumentsList(room),
        });
        return;
      }

      if (type === 'document:clear') {
        const targetDocId = typeof msg.docId === 'string' && msg.docId.trim() ? msg.docId.trim() : null;
        if (targetDocId) {
          const target = room.sharedDocuments.find((d) => d.id === targetDocId);
          if (!target) return;
          const canClose = target.senderId === sender.id || room.hostPeerId === sender.id;
          if (!canClose) return;
          room.sharedDocuments = room.sharedDocuments.filter((d) => d.id !== targetDocId);
          room.annotations = room.annotations.filter((s) => !s.scopeKey.startsWith(`doc:${targetDocId}:`));
          if (room.sharedDocument?.id === targetDocId) {
            room.sharedDocument =
              room.sharedDocuments.length > 0
                ? room.sharedDocuments[room.sharedDocuments.length - 1]
                : null;
          }
          room.presentationViewport = { ...DEFAULT_VIEWPORT };
          if (!room.sharedDocument) {
            clearPendingDocTimer(room);
            room.presentationLayout = 'auto';
            broadcastToRoom(room, { type: 'presentation:layout', layout: room.presentationLayout });
          }
          broadcastToRoom(room, { type: 'presentation:viewport', viewport: room.presentationViewport });
          broadcastToRoom(room, {
            type: 'document:updated',
            document: serializeDocumentMeta(room.sharedDocument),
            documents: serializeDocumentsList(room),
          });
          return;
        }

        if (
          room.sharedDocument &&
          room.sharedDocument.senderId !== sender.id &&
          room.hostPeerId !== sender.id
        ) {
          return;
        }
        clearPendingDocTimer(room);
        room.sharedDocument = null;
        room.sharedDocuments = [];
        room.annotations = room.annotations.filter((s) => !s.scopeKey.startsWith('doc:'));
        room.presentationLayout = 'auto';
        room.presentationViewport = { ...DEFAULT_VIEWPORT };
        broadcastToRoom(room, { type: 'presentation:layout', layout: room.presentationLayout });
        broadcastToRoom(room, { type: 'presentation:viewport', viewport: room.presentationViewport });
        broadcastToRoom(room, {
          type: 'document:updated',
          document: null,
          documents: [],
        });
        return;
      }

      if (type === 'presentation:layout') {
        if (!isRoomPresenter(room, sender.id)) return;
        const nextLayout = msg.layout;
        if (nextLayout !== 'auto' && nextLayout !== 'side-by-side' && nextLayout !== 'top-bottom') {
          return;
        }
        room.presentationLayout = nextLayout;
        broadcastToRoom(room, {
          type: 'presentation:layout',
          layout: nextLayout,
        });
        return;
      }

      if (type === 'presentation:viewport') {
        if (!isRoomPresenter(room, sender.id)) return;
        const nextViewport = clampViewport(msg.viewport);
        room.presentationViewport = nextViewport;
        broadcastToRoom(
          room,
          {
            type: 'presentation:viewport',
            viewport: nextViewport,
          },
          currentPeerId,
        );
        return;
      }

      if (type === 'annotation:add') {
        if (!isRoomPresenter(room, sender.id)) return;
        const rawStroke = msg.stroke as Record<string, unknown> | undefined;
        if (!rawStroke || typeof rawStroke !== 'object') return;

        const id = typeof rawStroke.id === 'string' ? rawStroke.id.trim().slice(0, 80) : '';
        const tool = rawStroke.tool;
        if (!id || (tool !== 'pen' && tool !== 'highlighter' && tool !== 'arrow' && tool !== 'rect')) return;
        if (room.annotations.some((s) => s.id === id)) return;

        const color =
          typeof rawStroke.color === 'string' && /^#[0-9A-Fa-f]{6}$/.test(rawStroke.color)
            ? rawStroke.color
            : '#EF4444';
        const rawWidth = Number(rawStroke.width);
        const width = Number.isFinite(rawWidth) ? Math.min(40, Math.max(1, rawWidth)) : 4;
        const scopeKey =
          typeof rawStroke.scopeKey === 'string' && rawStroke.scopeKey.trim()
            ? rawStroke.scopeKey.trim().slice(0, 120)
            : 'screen';

        const rawPoints = Array.isArray(rawStroke.points) ? rawStroke.points : [];
        if (rawPoints.length === 0 || rawPoints.length > 1000) return;

        const points: AnnotationPoint[] = [];
        for (const pt of rawPoints) {
          if (!pt || typeof pt !== 'object') continue;
          const x = Number((pt as { x?: unknown }).x);
          const y = Number((pt as { y?: unknown }).y);
          if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
          points.push({
            x: Math.min(1.05, Math.max(-0.05, x)),
            y: Math.min(1.05, Math.max(-0.05, y)),
          });
        }
        if (points.length === 0) return;

        const stroke: AnnotationStroke = {
          id,
          senderId: sender.id,
          senderName: sender.name,
          tool,
          color,
          width,
          points,
          scopeKey,
          createdAt: Date.now(),
        };

        room.annotations.push(stroke);
        if (room.annotations.length > 600) {
          room.annotations.shift();
        }
        broadcastToRoom(room, {
          type: 'annotation:added',
          stroke,
        });
        return;
      }

      if (type === 'annotation:remove') {
        if (!isRoomPresenter(room, sender.id)) return;
        const strokeId = typeof msg.strokeId === 'string' ? msg.strokeId.trim() : '';
        if (!strokeId) return;
        const prevLen = room.annotations.length;
        room.annotations = room.annotations.filter((s) => s.id !== strokeId);
        if (room.annotations.length !== prevLen) {
          broadcastToRoom(room, {
            type: 'annotation:removed',
            strokeId,
          });
        }
        return;
      }

      if (type === 'annotation:clear') {
        if (!isRoomPresenter(room, sender.id)) return;
        const scopeKey = typeof msg.scopeKey === 'string' && msg.scopeKey.trim() ? msg.scopeKey.trim() : null;
        if (scopeKey) {
          room.annotations = room.annotations.filter((s) => s.scopeKey !== scopeKey);
        } else {
          room.annotations = [];
        }
        broadcastToRoom(room, {
          type: 'annotation:cleared',
          scopeKey,
        });
        return;
      }

      if (type === 'chat:send') {
        const text = typeof msg.text === 'string' ? msg.text.trim().slice(0, 1000) : '';
        if (!text) return;
        const chatMsg: ChatMessage = {
          id: typeof msg.id === 'string' ? msg.id : `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          senderId: sender.id,
          senderName: sender.name,
          text,
          timestamp: Date.now(),
          hasTts: Boolean(msg.hasTts),
        };
        room.messages.push(chatMsg);
        if (room.messages.length > 100) {
          room.messages.shift();
        }
        broadcastToRoom(room, {
          type: 'chat:message',
          message: chatMsg,
        });
        return;
      }

      if (type === 'tts:broadcast') {
        const audioBase64 = typeof msg.audioBase64 === 'string' ? msg.audioBase64 : '';
        const text = typeof msg.text === 'string' ? msg.text.slice(0, 300) : '';
        if (!audioBase64) return;
        broadcastToRoom(
          room,
          {
            type: 'tts:audio',
            senderId: sender.id,
            senderName: sender.name,
            text,
            audioBase64,
            mimeType: 'audio/wav',
          },
          currentPeerId,
        );
      }
    });

    ws.on('close', cleanupPeer);
    ws.on('error', cleanupPeer);
  });

  // Heartbeat check every 15s (allow 8 missed pings -> ~120s / 2 minutes grace so mobile downloads or app-switches do not kick users)
  const heartbeat = setInterval(() => {
    for (const room of rooms.values()) {
      for (const peer of room.participants.values()) {
        if (!peer.isAlive) {
          peer.missedPings = (peer.missedPings || 0) + 1;
          if (peer.missedPings >= 8) {
            peer.ws.terminate();
            continue;
          }
        } else {
          peer.missedPings = 0;
        }
        peer.isAlive = false;
        if (peer.ws.readyState === WebSocket.OPEN) {
          peer.ws.ping();
        }
      }
    }
  }, 15000);

  wss.on('close', () => clearInterval(heartbeat));

  app.get('/favicon.ico', (req, res) => {
    const host = String(req.headers.host || req.hostname || '').toLowerCase();
    const isZiiYou = !host.includes('rapatonline');
    const publicRoot =
      process.env.NODE_ENV === 'production'
        ? path.resolve(__dirname, 'dist')
        : path.resolve(__dirname, 'public');
    const iconPath = isZiiYou
      ? path.join(publicRoot, 'ziiyou-icon.svg')
      : path.join(publicRoot, 'assets', 'aistudio', 'rapatonline-original-logo.png');
    res.setHeader('Cache-Control', 'public, max-age=0, must-revalidate');
    res.sendFile(iconPath, (err) => {
      if (err && !res.headersSent) {
        res.status(404).end();
      }
    });
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(
      express.static(distPath, {
        setHeaders: (res, filePath) => {
          const normalized = filePath.replace(/\\/g, '/');
          if (normalized.endsWith('/index.html') || normalized.endsWith('.html')) {
            res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
          } else if (normalized.includes('/assets/') && !normalized.includes('/assets/aistudio/')) {
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          } else {
            res.setHeader('Cache-Control', 'public, max-age=0, must-revalidate');
          }
        },
      }),
    );
    app.get('*', (req, res) => {
      if (
        req.path.startsWith('/assets/') ||
        /\.(?:js|mjs|css|map|wasm|tflite|png|jpe?g|webp|svg|ico|json)$/i.test(req.path)
      ) {
        res.status(404).type('text/plain').send('Asset not found');
        return;
      }
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`Zii You! (RapatOnline) server listening on http://0.0.0.0:${PORT}`);
    void runMediaHealthCheck(true).then((health) => {
      if (health.turn.configured && health.turn.healthy) {
        console.log(`[TURN] Relay ready (${health.turn.url} | UDP:${health.turn.udpOk ? 'ok' : 'no'} TCP:${health.turn.tcpOk ? 'ok' : 'no'})`);
      } else if (health.turn.error) {
        console.warn(`[TURN] ${health.turn.error}`);
      }
      if (health.sfu.enabled && health.sfu.configured) {
        if (!health.sfu.healthy) {
          console.warn(`[LiveKit] ${health.sfu.error} — falling back cleanly to WebRTC P2P + TURN.`);
        } else {
          console.log(`[LiveKit] SFU credentials verified for ${health.sfu.url}`);
        }
      }
    });
    const healthTimer = setInterval(() => {
      void runMediaHealthCheck(true).catch(() => undefined);
    }, MEDIA_HEALTH_INTERVAL_MS);
    healthTimer.unref?.();
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
