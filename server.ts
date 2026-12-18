import 'dotenv/config';
import crypto from 'crypto';
import express from 'express';
import http from 'http';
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
}

const ADMIN_EMAIL = 'ahmadghazi413@gmail.com';
const SFU_CONFIG_FILE = path.join(process.cwd(), 'sfu-config.json');

function loadFirebaseWebApiKey(): string {
  try {
    const cfgPath = path.join(__dirname, 'firebase-applet-config.json');
    if (fs.existsSync(cfgPath)) {
      const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf-8')) as { apiKey?: unknown };
      if (typeof parsed.apiKey === 'string' && parsed.apiKey.trim()) {
        return parsed.apiKey.trim();
      }
    }
  } catch {
    // ignore
  }
  return '';
}

const FIREBASE_WEB_API_KEY = loadFirebaseWebApiKey();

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
  return {
    enabled: effective.enabled && effective.configured,
    configured: effective.configured,
    url: effective.enabled && effective.configured ? effective.url : '',
    source: effective.source,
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
  fileType: 'pdf' | 'docx' | 'pptx' | 'xlsx';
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
  participants: Map<string, ParticipantConnection>;
  watchingMap: Map<string, Set<string>>;
  screenRelay: RelayedScreenFrame | null;
  sharedSnapshot: SharedSnapshot | null;
  sharedDocument: StoredDocument | null;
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
      participants: new Map(),
      watchingMap: new Map(),
      screenRelay: null,
      sharedSnapshot: null,
      sharedDocument: null,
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
    next();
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
    if (fileType !== 'pdf' && fileType !== 'docx' && fileType !== 'pptx' && fileType !== 'xlsx') {
      res.status(400).json({ error: 'Tipe dokumen harus pdf, docx, pptx, atau xlsx.' });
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
    room.sharedDocument = doc;
    if (room.sharedSnapshot) {
      room.sharedSnapshot = null;
      broadcastToRoom(room, { type: 'snapshot:updated', snapshot: null });
    }
    room.annotations = [];
    room.presentationLayout = 'auto';
    room.presentationViewport = { ...DEFAULT_VIEWPORT };
    broadcastToRoom(room, { type: 'annotation:cleared', scopeKey: null });
    broadcastToRoom(room, { type: 'presentation:layout', layout: room.presentationLayout });
    broadcastToRoom(room, { type: 'presentation:viewport', viewport: room.presentationViewport });

    const meta = serializeDocumentMeta(doc)!;
    broadcastToRoom(room, { type: 'document:updated', document: meta });
    res.json({ document: meta });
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

    const doc = room.sharedDocument;
    if (!doc || doc.id !== req.params.docId) {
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

  app.use(express.json({ limit: '2mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true });
  });

  app.get('/api/admin/active-rooms', (_req, res) => {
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

  app.get('/api/turn-config', (_req, res) => {
    res.json({ ok: true, turnConfig: activeTurnConfig });
  });

  app.post('/api/admin/turn-config', (req, res) => {
    try {
      const body = req.body as { url?: string; username?: string; credential?: string } | undefined;
      const rawUrl = typeof body?.url === 'string' ? body.url.trim() : '';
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

  app.get('/api/livekit/status', (_req, res) => {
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

      const publicStatus = getPublicSfuStatus();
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

      const at = new AccessToken(apiKey, apiSecret, {
        identity: 'admin-healthcheck',
        name: 'Admin Healthcheck',
        ttl: '5m',
      });
      at.addGrant({
        roomJoin: true,
        room: 'healthcheck-room',
        canPublish: false,
        canSubscribe: false,
      });
      const jwt = await at.toJwt();

      let reachable = false;
      try {
        const parsed = new URL(url);
        const httpUrl = `${parsed.protocol === 'wss:' ? 'https:' : 'http:'}//${parsed.host}`;
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 4500);
        const pingRes = await fetch(httpUrl, { method: 'GET', signal: controller.signal });
        clearTimeout(timer);
        reachable = pingRes.status > 0 && pingRes.status < 500;
      } catch {
        reachable = false;
      }

      res.json({
        ok: true,
        tokenIssued: Boolean(jwt),
        reachable,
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
        if (room.screenRelay && room.screenRelay.senderId === currentPeerId) {
          room.screenRelay = null;
          presentationEnded = true;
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
          // Give the presenter 30 seconds grace period to auto-reconnect (common on low-spec laptops
          // when uploading large PPT files or experiencing brief network hiccups).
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
            targetRoom.annotations = [];
            broadcastToRoom(targetRoom, {
              type: 'document:updated',
              document: null,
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
          }, 30000);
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
          if (room.sharedDocument && room.pendingDocClearTimer) {
            const capturedRoomId = currentRoomId;
            clearPendingEmptyTimer(room);
            room.pendingEmptyDeleteTimer = setTimeout(() => {
              const targetRoom = rooms.get(capturedRoomId);
              if (targetRoom && targetRoom.participants.size === 0) {
                clearPendingDocTimer(targetRoom);
                rooms.delete(capturedRoomId);
              }
            }, 32000);
          } else {
            clearPendingDocTimer(room);
            clearPendingEmptyTimer(room);
            rooms.delete(currentRoomId);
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
        const roomId = sanitizeRoomId(msg.roomId);
        const peerId = typeof msg.peerId === 'string' && msg.peerId.trim() ? msg.peerId.trim().slice(0, 64) : '';
        const name = typeof msg.name === 'string' && msg.name.trim() ? msg.name.trim().slice(0, 40) : 'Peserta';
        const incomingPasswordHash = hashRoomPassword(msg.password);

        if (!peerId) return;

        const room = getOrCreateRoom(roomId);

        if (room.participants.size === 0) {
          room.passwordHash = incomingPasswordHash;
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
        currentRoomId = roomId;
        currentPeerId = peerId;

        sendToSocket(ws, {
          type: 'room:state',
          roomId,
          hasPassword: Boolean(room.passwordHash),
          participants: serializeParticipants(room),
          turnConfig: activeTurnConfig,
          sfuStatus: getPublicSfuStatus(),
          screenRelay: room.screenRelay,
          sharedSnapshot: room.sharedSnapshot,
          sharedDocument: serializeDocumentMeta(room.sharedDocument),
          presentationLayout: room.presentationLayout,
          presentationViewport: room.presentationViewport,
          annotations: room.annotations,
          messages: room.messages,
        });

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
        if (room.sharedDocument) {
          clearPendingDocTimer(room);
          room.sharedDocument = null;
          broadcastToRoom(room, { type: 'document:updated', document: null });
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
          broadcastToRoom(room, {
            type: 'screen:relay-stop',
            senderId: sender.id,
          });
          if (
            !room.sharedSnapshot &&
            !room.sharedDocument &&
            !Array.from(room.participants.values()).some((p) => p.id !== sender.id && p.screenSharing)
          ) {
            room.presentationLayout = 'auto';
            room.presentationViewport = { ...DEFAULT_VIEWPORT };
            broadcastToRoom(room, { type: 'presentation:layout', layout: room.presentationLayout });
            broadcastToRoom(room, { type: 'presentation:viewport', viewport: room.presentationViewport });
          }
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
        if (room.sharedDocument) {
          clearPendingDocTimer(room);
          room.sharedDocument = null;
          broadcastToRoom(room, { type: 'document:updated', document: null });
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

      if (type === 'document:clear') {
        if (room.sharedDocument && room.sharedDocument.senderId !== sender.id) return;
        clearPendingDocTimer(room);
        room.sharedDocument = null;
        room.annotations = room.annotations.filter((s) => !s.scopeKey.startsWith('doc:'));
        room.presentationLayout = 'auto';
        room.presentationViewport = { ...DEFAULT_VIEWPORT };
        broadcastToRoom(room, { type: 'presentation:layout', layout: room.presentationLayout });
        broadcastToRoom(room, { type: 'presentation:viewport', viewport: room.presentationViewport });
        broadcastToRoom(room, {
          type: 'document:updated',
          document: null,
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

  // Heartbeat check every 25s (allow 2 missed pings so low-spec laptops busy parsing don't get dropped)
  const heartbeat = setInterval(() => {
    for (const room of rooms.values()) {
      for (const peer of room.participants.values()) {
        if (!peer.isAlive) {
          peer.missedPings = (peer.missedPings || 0) + 1;
          if (peer.missedPings >= 2) {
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
  }, 25000);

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
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
