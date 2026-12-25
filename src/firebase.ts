import { initializeApp } from 'firebase/app';
import {
  GoogleAuthProvider,
  browserLocalPersistence,
  getAuth,
  getRedirectResult,
  setPersistence,
  signInWithPopup,
  signInWithRedirect,
  signOut,
  type User,
} from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  getFirestore,
  increment,
  limit,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  type Timestamp,
} from 'firebase/firestore';
import {
  deleteObject,
  getDownloadURL,
  getStorage,
  ref as storageRef,
  uploadBytesResumable,
} from 'firebase/storage';
import firebaseConfig from '../firebase-applet-config.json';
import { clearDriveToken } from './utils/googleDrive';
import type {
  AnnouncementDisplayMode,
  AnnouncementTargetSite,
  AppDownloadsConfig,
  DomainTransitionConfig,
  MeetingNote,
  MeetingRecord,
  SfuConfig,
  SiteAnnouncementConfig,
  TurnConfig,
  UserProfileRecord,
} from './types';

function isEmbeddedIframe(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
}

function resolveEffectiveAuthDomain(): string {
  if (typeof window === 'undefined') return firebaseConfig.authDomain;
  try {
    const custom = window.localStorage.getItem('ziiyou_custom_auth_domain');
    if (custom && custom.trim()) {
      return custom.trim();
    }
  } catch {
    // ignore
  }
  const host = window.location.host;
  const hostname = window.location.hostname.toLowerCase();
  const isHttps = window.location.protocol === 'https:';
  const isLocal = hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]';
  if (isHttps && !isLocal && !isEmbeddedIframe() && host && host !== firebaseConfig.authDomain) {
    return host;
  }
  return firebaseConfig.authDomain;
}

const effectiveFirebaseConfig = {
  ...firebaseConfig,
  authDomain: resolveEffectiveAuthDomain(),
};

const app = initializeApp(effectiveFirebaseConfig);
const configuredDatabaseId = firebaseConfig.firestoreDatabaseId?.trim();
export const db =
  configuredDatabaseId && configuredDatabaseId !== '(default)'
    ? getFirestore(app, configuredDatabaseId)
    : getFirestore(app);
export const auth = getAuth(app);
export const storage = getStorage(app);

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null,
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

async function testConnection(): Promise<void> {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}

void testConnection();

function toMillis(ts: unknown): number {
  if (ts && typeof (ts as Timestamp).toMillis === 'function') {
    return (ts as Timestamp).toMillis();
  }
  return Date.now();
}

export function sanitizeRoomCodeForDb(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\-_]/g, '')
    .slice(0, 48);
  if (cleaned.length >= 3) return cleaned;
  return `ziiyou-${Math.floor(1000 + Math.random() * 9000)}`;
}

export function sanitizeDisplayName(raw: string): string {
  const trimmed = raw.trim().slice(0, 60);
  return trimmed || 'Peserta';
}

const inFlightProfileSyncs = new Map<string, Promise<void>>();
const syncedProfileSignatures = new Map<string, string>();

export async function syncUserProfile(user: User): Promise<void> {
  if (!user.uid) return;
  const fallbackBrandUser =
    typeof window === 'undefined' || !window.location.hostname.toLowerCase().includes('rapatonline')
      ? 'Pengguna Zii You!'
      : 'Pengguna RapatOnline';
  const displayName = sanitizeDisplayName(user.displayName || fallbackBrandUser);
  const photoUrl = user.photoURL && user.photoURL.length <= 500 ? user.photoURL : undefined;
  const signature = `${displayName}|${photoUrl ?? ''}`;

  if (syncedProfileSignatures.get(user.uid) === signature) {
    return;
  }

  const existingPromise = inFlightProfileSyncs.get(user.uid);
  if (existingPromise) {
    return existingPromise;
  }

  const task = (async () => {
    const path = `users/${user.uid}`;
    const userRef = doc(db, 'users', user.uid);

    try {
      await user.getIdToken();
      const existing = await getDoc(userRef);
      if (!existing.exists()) {
        const payload: Record<string, unknown> = {
          uid: user.uid,
          displayName,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        };
        if (photoUrl) payload.photoUrl = photoUrl;
        await setDoc(userRef, payload);
      } else {
        const data = existing.data();
        const prevPhoto = typeof data.photoUrl === 'string' ? data.photoUrl : undefined;
        if (data.displayName !== displayName || prevPhoto !== photoUrl) {
          const updates: Record<string, unknown> = {
            displayName,
            updatedAt: serverTimestamp(),
          };
          if (photoUrl) updates.photoUrl = photoUrl;
          await updateDoc(userRef, updates);
        }
      }
      syncedProfileSignatures.set(user.uid, signature);
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, path);
    } finally {
      inFlightProfileSyncs.delete(user.uid);
    }
  })();

  inFlightProfileSyncs.set(user.uid, task);
  return task;
}

const GOOGLE_REDIRECT_PENDING_KEY = 'ziiyou_google_redirect_pending_v1';
const GOOGLE_REDIRECT_PENDING_TTL_MS = 5 * 60 * 1000;

function markGoogleRedirectPending(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(
      GOOGLE_REDIRECT_PENDING_KEY,
      JSON.stringify({ ts: Date.now(), host: window.location.host }),
    );
  } catch {
    // ignore storage errors
  }
}

export function clearGoogleRedirectPending(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(GOOGLE_REDIRECT_PENDING_KEY);
  } catch {
    // ignore
  }
}

export function isGoogleRedirectPending(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const raw = window.localStorage.getItem(GOOGLE_REDIRECT_PENDING_KEY);
    if (!raw) return false;
    const parsed = JSON.parse(raw) as { ts?: unknown };
    if (typeof parsed.ts === 'number' && Date.now() - parsed.ts < GOOGLE_REDIRECT_PENDING_TTL_MS) {
      return true;
    }
    window.localStorage.removeItem(GOOGLE_REDIRECT_PENDING_KEY);
  } catch {
    // ignore
  }
  return false;
}

export function formatGoogleAuthError(err: unknown, lang: 'id' | 'en' = 'id'): string {
  const code = (err as { code?: string } | null)?.code || '';
  const host = typeof window !== 'undefined' ? window.location.host : '';
  const origin = typeof window !== 'undefined' ? window.location.origin : '';

  if (code === 'auth/unauthorized-domain') {
    return lang === 'en'
      ? `Domain "${host}" is not yet authorized in Firebase Authentication -> Settings -> Authorized domains.`
      : `Domain "${host}" belum didaftarkan di Firebase Authentication -> Settings -> Authorized domains.`;
  }
  if (code === 'auth/operation-not-allowed') {
    return lang === 'en'
      ? 'Google sign-in provider is not enabled in Firebase Authentication.'
      : 'Provider login Google belum diaktifkan di Firebase Authentication.';
  }
  if (code === 'auth/web-storage-unsupported') {
    return lang === 'en'
      ? 'Browser or WebView storage/cookies are disabled. Enable cookies & local storage to sign in.'
      : 'Penyimpanan/cookie browser atau WebView sedang diblokir. Aktifkan cookie & penyimpanan lokal untuk login.';
  }
  if (code === 'auth/network-request-failed') {
    return lang === 'en'
      ? 'Network error while connecting to Google sign-in. Check your internet connection.'
      : 'Koneksi bermasalah saat menghubungi login Google. Periksa internet Anda.';
  }
  if (code === 'auth/popup-blocked') {
    return lang === 'en'
      ? 'Browser blocked the sign-in window. Please allow popups or open directly in a browser tab.'
      : 'Jendela login diblokir browser. Buka langsung di tab browser utama atau izinkan jendela login.';
  }
  if (err instanceof Error && err.message) {
    if (err.message.includes('redirect_uri_mismatch')) {
      return lang === 'en'
        ? `OAuth redirect URI mismatch. Add "${origin}/__/auth/handler" to Google Cloud Console Authorized redirect URIs.`
        : `URI redirect OAuth belum terdaftar. Tambahkan "${origin}/__/auth/handler" ke Authorized redirect URIs di Google Cloud Console.`;
    }
    return err.message;
  }
  return lang === 'en' ? 'Failed to sign in with Google.' : 'Gagal masuk dengan Google.';
}

let redirectCompletionPromise: Promise<User | null> | null = null;

export async function signInWithGoogle(): Promise<'popup' | 'redirect'> {
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });

  await setPersistence(auth, browserLocalPersistence).catch(() => undefined);

  if (isEmbeddedIframe()) {
    const cred = await signInWithPopup(auth, provider);
    if (cred.user) {
      await syncUserProfile(cred.user).catch(() => undefined);
    }
    return 'popup';
  }

  markGoogleRedirectPending();
  await signInWithRedirect(auth, provider);
  return 'redirect';
}

export async function completeGoogleRedirectSignIn(): Promise<User | null> {
  if (redirectCompletionPromise) {
    return redirectCompletionPromise;
  }
  redirectCompletionPromise = (async () => {
    const wasPending = isGoogleRedirectPending();
    try {
      await auth.authStateReady();
      const result = await getRedirectResult(auth);
      clearGoogleRedirectPending();
      if (result?.user) {
        await syncUserProfile(result.user).catch(() => undefined);
        return result.user;
      }
      if (
        wasPending &&
        !auth.currentUser &&
        typeof document !== 'undefined' &&
        /(?:firebaseapp\.com|accounts\.google\.com)/i.test(document.referrer || '')
      ) {
        const origin = typeof window !== 'undefined' ? window.location.origin : '';
        throw new Error(
          `Login Google kembali tanpa sesi. Pastikan "${origin}/__/auth/handler" sudah terdaftar di Authorized redirect URIs Google Cloud Console project ziiyou-app, dan domain ini terdaftar di Firebase Authentication -> Authorized domains.`,
        );
      }
      return null;
    } catch (err) {
      clearGoogleRedirectPending();
      throw err;
    }
  })();
  return redirectCompletionPromise;
}

export async function signOutGoogle(): Promise<void> {
  clearGoogleRedirectPending();
  syncedProfileSignatures.clear();
  clearDriveToken();
  await signOut(auth);
}

export async function fetchUserMeetings(uid: string): Promise<MeetingRecord[]> {
  const path = 'meetings';
  try {
    const q = query(
      collection(db, path),
      where('ownerId', '==', uid),
      where('status', '==', 'scheduled'),
      limit(50),
    );
    const snap = await getDocs(q);
    const rows: MeetingRecord[] = snap.docs.map((d) => {
      const data = d.data();
      const status: MeetingRecord['status'] =
        data.status === 'ended' ? 'ended' : data.status === 'scheduled' ? 'scheduled' : 'active';
      return {
        id: d.id,
        ownerId: String(data.ownerId || uid),
        roomCode: String(data.roomCode || ''),
        title: String(data.title || 'Rapat'),
        status,
        participantCount: Number(data.participantCount || 1),
        scheduledAt: typeof data.scheduledAt === 'number' ? data.scheduledAt : undefined,
        scheduledEndAt: typeof data.scheduledEndAt === 'number' ? data.scheduledEndAt : undefined,
        hasPassword: typeof data.hasPassword === 'boolean' ? data.hasPassword : undefined,
        passcode: typeof data.passcode === 'string' ? data.passcode : undefined,
        createdAt: toMillis(data.createdAt),
        updatedAt: toMillis(data.updatedAt),
      };
    });
    rows.sort((a, b) => {
      const aTime = a.scheduledAt || a.updatedAt;
      const bTime = b.scheduledAt || b.updatedAt;
      return bTime - aTime;
    });
    return rows;
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function fetchAllActiveMeetings(): Promise<MeetingRecord[]> {
  const path = 'meetings';
  try {
    const q = query(collection(db, path), limit(60));
    const snap = await getDocs(q);
    const rows: MeetingRecord[] = snap.docs.map((d) => {
      const data = d.data();
      const status: MeetingRecord['status'] =
        data.status === 'ended' ? 'ended' : data.status === 'scheduled' ? 'scheduled' : 'active';
      return {
        id: d.id,
        ownerId: String(data.ownerId || ''),
        roomCode: String(data.roomCode || ''),
        title: String(data.title || 'Rapat'),
        status,
        participantCount: Number(data.participantCount || 1),
        scheduledAt: typeof data.scheduledAt === 'number' ? data.scheduledAt : undefined,
        scheduledEndAt: typeof data.scheduledEndAt === 'number' ? data.scheduledEndAt : undefined,
        hasPassword: typeof data.hasPassword === 'boolean' ? data.hasPassword : undefined,
        passcode: typeof data.passcode === 'string' ? data.passcode : undefined,
        createdAt: toMillis(data.createdAt),
        updatedAt: toMillis(data.updatedAt),
      };
    });
    rows.sort((a, b) => b.updatedAt - a.updatedAt);
    return rows;
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function fetchAnalyticsMeetings(maxDocs = 500): Promise<MeetingRecord[]> {
  const path = 'meetings';
  try {
    const q = query(collection(db, path), orderBy('createdAt', 'desc'), limit(maxDocs));
    const snap = await getDocs(q);
    return snap.docs.map((d) => {
      const data = d.data();
      const status: MeetingRecord['status'] =
        data.status === 'ended' ? 'ended' : data.status === 'scheduled' ? 'scheduled' : 'active';
      return {
        id: d.id,
        ownerId: String(data.ownerId || ''),
        roomCode: String(data.roomCode || ''),
        title: String(data.title || 'Rapat'),
        status,
        participantCount: Number(data.participantCount || 1),
        scheduledAt: typeof data.scheduledAt === 'number' ? data.scheduledAt : undefined,
        scheduledEndAt: typeof data.scheduledEndAt === 'number' ? data.scheduledEndAt : undefined,
        hasPassword: typeof data.hasPassword === 'boolean' ? data.hasPassword : undefined,
        passcode: typeof data.passcode === 'string' ? data.passcode : undefined,
        createdAt: toMillis(data.createdAt),
        updatedAt: toMillis(data.updatedAt),
      };
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function fetchAnalyticsUsers(maxDocs = 500): Promise<UserProfileRecord[]> {
  const path = 'users';
  try {
    const q = query(collection(db, path), orderBy('updatedAt', 'desc'), limit(maxDocs));
    const snap = await getDocs(q);
    return snap.docs.map((d) => {
      const data = d.data();
      return {
        uid: String(data.uid || d.id),
        displayName: String(data.displayName || 'Pengguna'),
        photoUrl: typeof data.photoUrl === 'string' ? data.photoUrl : undefined,
        createdAt: toMillis(data.createdAt),
        updatedAt: toMillis(data.updatedAt),
      };
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function createMeetingRecord(params: {
  ownerId: string;
  roomCode: string;
  title: string;
  status?: 'scheduled' | 'active';
  participantCount?: number;
  scheduledAt?: number;
  scheduledEndAt?: number;
  passcode?: string;
}): Promise<MeetingRecord> {
  const path = 'meetings';
  const docRef = doc(collection(db, path));
  const cleanCode = sanitizeRoomCodeForDb(params.roomCode);
  const cleanTitle = (params.title.trim() || `Rapat ${cleanCode}`).slice(0, 80);
  const status = params.status === 'scheduled' ? 'scheduled' : 'active';
  const participantCount = Math.min(100, Math.max(1, Math.round(params.participantCount ?? 1)));
  const cleanPasscode = params.passcode?.trim().slice(0, 64) || '';
  const hasPassword = cleanPasscode.length > 0;
  const scheduledAt =
    typeof params.scheduledAt === 'number' && Number.isFinite(params.scheduledAt) && params.scheduledAt > 0
      ? Math.round(params.scheduledAt)
      : undefined;
  const scheduledEndAt =
    typeof params.scheduledEndAt === 'number' &&
    Number.isFinite(params.scheduledEndAt) &&
    params.scheduledEndAt > 0
      ? Math.round(params.scheduledEndAt)
      : undefined;

  const payload: Record<string, unknown> = {
    ownerId: params.ownerId,
    roomCode: cleanCode,
    title: cleanTitle,
    status,
    participantCount,
    hasPassword,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };
  if (scheduledAt !== undefined) {
    payload.scheduledAt = scheduledAt;
  }
  if (scheduledEndAt !== undefined) {
    payload.scheduledEndAt = scheduledEndAt;
  }
  if (hasPassword) {
    payload.passcode = cleanPasscode;
  }

  try {
    await setDoc(docRef, payload);
    const now = Date.now();
    return {
      id: docRef.id,
      ownerId: params.ownerId,
      roomCode: cleanCode,
      title: cleanTitle,
      status,
      participantCount,
      scheduledAt,
      scheduledEndAt,
      hasPassword,
      passcode: hasPassword ? cleanPasscode : undefined,
      createdAt: now,
      updatedAt: now,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, `${path}/${docRef.id}`);
  }
}

export async function activateScheduledMeeting(
  meetingId: string,
  passcode?: string,
): Promise<void> {
  const path = `meetings/${meetingId}`;
  const cleanPasscode = passcode?.trim().slice(0, 64) || '';
  const updates: Record<string, unknown> = {
    status: 'active',
    participantCount: 1,
    hasPassword: cleanPasscode.length > 0,
    updatedAt: serverTimestamp(),
  };
  if (cleanPasscode.length > 0) {
    updates.passcode = cleanPasscode;
  }
  try {
    await updateDoc(doc(db, 'meetings', meetingId), updates);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function updateMeetingParticipantCount(
  meetingId: string,
  participantCount: number,
): Promise<void> {
  const path = `meetings/${meetingId}`;
  const clamped = Math.min(100, Math.max(1, Math.round(participantCount)));
  try {
    await updateDoc(doc(db, 'meetings', meetingId), {
      participantCount: clamped,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function endMeetingRecord(meetingId: string): Promise<void> {
  const path = `meetings/${meetingId}`;
  try {
    await updateDoc(doc(db, 'meetings', meetingId), {
      status: 'ended',
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function deleteMeetingRecord(meetingId: string): Promise<void> {
  const path = `meetings/${meetingId}`;
  try {
    await auth.currentUser?.getIdToken();
    await deleteDoc(doc(db, 'meetings', meetingId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function fetchMeetingNotes(meetingId: string): Promise<MeetingNote[]> {
  const path = `meetings/${meetingId}/notes`;
  try {
    const q = query(collection(db, 'meetings', meetingId, 'notes'), limit(50));
    const snap = await getDocs(q);
    const notes: MeetingNote[] = snap.docs.map((d) => {
      const data = d.data();
      return {
        id: d.id,
        authorId: String(data.authorId || ''),
        authorName: String(data.authorName || 'Peserta'),
        content: String(data.content || ''),
        createdAt: toMillis(data.createdAt),
        updatedAt: toMillis(data.updatedAt),
      };
    });
    notes.sort((a, b) => a.createdAt - b.createdAt);
    return notes;
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function addMeetingNote(params: {
  meetingId: string;
  authorId: string;
  authorName: string;
  content: string;
}): Promise<MeetingNote> {
  const colPath = `meetings/${params.meetingId}/notes`;
  const noteRef = doc(collection(db, 'meetings', params.meetingId, 'notes'));
  const cleanName = sanitizeDisplayName(params.authorName);
  const cleanContent = params.content.trim().slice(0, 1000);
  if (!cleanContent) {
    throw new Error('Catatan tidak boleh kosong.');
  }

  try {
    await setDoc(noteRef, {
      authorId: params.authorId,
      authorName: cleanName,
      content: cleanContent,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    const now = Date.now();
    return {
      id: noteRef.id,
      authorId: params.authorId,
      authorName: cleanName,
      content: cleanContent,
      createdAt: now,
      updatedAt: now,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, `${colPath}/${noteRef.id}`);
  }
}

export async function deleteMeetingNote(meetingId: string, noteId: string): Promise<void> {
  const path = `meetings/${meetingId}/notes/${noteId}`;
  try {
    await deleteDoc(doc(db, 'meetings', meetingId, 'notes', noteId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export const DEFAULT_DOMAIN_TRANSITION: DomainTransitionConfig = {
  enabled: false,
  oldBrandName: 'RapatOnline',
  newBrandName: 'Zii You!',
  newDomain: 'ziiyou.com',
  startedAt: Date.now(),
  durationDays: 30,
};

export function sanitizeDomainHostname(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .split('/')[0]
    .split(':')[0]
    .replace(/[^a-z0-9.-]/g, '')
    .slice(0, 120);
}

export async function fetchDomainTransitionConfig(): Promise<DomainTransitionConfig | null> {
  const path = 'appSettings/domainTransition';
  try {
    const snap = await getDoc(doc(db, 'appSettings', 'domainTransition'));
    if (!snap.exists()) return null;
    const data = snap.data();
    return {
      enabled: Boolean(data.enabled),
      oldBrandName: typeof data.oldBrandName === 'string' && data.oldBrandName.trim() ? data.oldBrandName.trim().slice(0, 40) : 'RapatOnline',
      newBrandName: typeof data.newBrandName === 'string' && data.newBrandName.trim() ? data.newBrandName.trim().slice(0, 40) : 'Zii You!',
      newDomain: sanitizeDomainHostname(String(data.newDomain || 'ziiyou.com')) || 'ziiyou.com',
      startedAt: typeof data.startedAt === 'number' && Number.isFinite(data.startedAt) && data.startedAt >= 0 ? Math.round(data.startedAt) : Date.now(),
      durationDays: typeof data.durationDays === 'number' && Number.isFinite(data.durationDays) ? Math.min(90, Math.max(1, Math.round(data.durationDays))) : 30,
      updatedAt: toMillis(data.updatedAt),
    };
  } catch {
    return null;
  }
}

export async function saveDomainTransitionConfig(
  config: DomainTransitionConfig,
): Promise<DomainTransitionConfig> {
  const path = 'appSettings/domainTransition';
  const cleanDomain = sanitizeDomainHostname(config.newDomain);
  if (cleanDomain.length < 3 || !/^[a-zA-Z0-9.-]+$/.test(cleanDomain)) {
    throw new Error('Nama domain baru tidak valid (contoh: ziiyou.com).');
  }
  const cleanOldBrand = (config.oldBrandName.trim() || 'RapatOnline').slice(0, 40);
  const cleanNewBrand = (config.newBrandName.trim() || 'Zii You!').slice(0, 40);
  const cleanStartedAt = Math.max(0, Math.round(config.startedAt || Date.now()));
  const cleanDurationDays = Math.min(90, Math.max(1, Math.round(config.durationDays || 30)));

  try {
    await auth.currentUser?.getIdToken();
    await setDoc(doc(db, 'appSettings', 'domainTransition'), {
      enabled: Boolean(config.enabled),
      oldBrandName: cleanOldBrand,
      newBrandName: cleanNewBrand,
      newDomain: cleanDomain,
      startedAt: cleanStartedAt,
      durationDays: cleanDurationDays,
      updatedAt: serverTimestamp(),
    });
    return {
      enabled: Boolean(config.enabled),
      oldBrandName: cleanOldBrand,
      newBrandName: cleanNewBrand,
      newDomain: cleanDomain,
      startedAt: cleanStartedAt,
      durationDays: cleanDurationDays,
      updatedAt: Date.now(),
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export const DEFAULT_SITE_ANNOUNCEMENT: SiteAnnouncementConfig = {
  enabled: false,
  showTransitionLogo: true,
  transitionBadgeText: 'Sementara masih transisi',
  title: '',
  message: '',
  displayMode: 'popup',
  targetSite: 'both',
  buttonUrl: '',
  buttonText: '',
};

export function sanitizeAnnouncementUrl(raw: string): string {
  const trimmed = raw.trim().slice(0, 500);
  if (!trimmed) return '';
  if (/^(javascript|data|vbscript|file):/i.test(trimmed)) return '';
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) return trimmed;
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        return parsed.toString();
      }
    } catch {
      return '';
    }
    return '';
  }
  if (/^[a-zA-Z0-9][a-zA-Z0-9.-]*\.[a-zA-Z]{2,}([/?#].*)?$/.test(trimmed)) {
    try {
      const parsed = new URL(`https://${trimmed}`);
      return parsed.toString();
    } catch {
      return '';
    }
  }
  return '';
}

const SITE_ANNOUNCEMENT_CACHE_KEY = 'ziiyou_site_announcement_cache_v1';
const APP_DOWNLOADS_CACHE_KEY = 'ziiyou_app_downloads_cache_v1';

function readCachedJson<T>(key: string): T | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function writeCachedJson(key: string, value: unknown): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // ignore storage quota errors
  }
}

export async function fetchSiteAnnouncementConfig(): Promise<SiteAnnouncementConfig | null> {
  try {
    const snap = await getDoc(doc(db, 'appSettings', 'siteAnnouncement'));
    if (!snap.exists()) return null;
    const data = snap.data();
    const displayMode: AnnouncementDisplayMode =
      data.displayMode === 'fullscreen' ? 'fullscreen' : 'popup';
    const targetSite: AnnouncementTargetSite =
      data.targetSite === 'rapatonline' || data.targetSite === 'ziiyou' ? data.targetSite : 'both';
    const result: SiteAnnouncementConfig = {
      enabled: Boolean(data.enabled),
      showTransitionLogo: data.showTransitionLogo !== false,
      transitionBadgeText:
        typeof data.transitionBadgeText === 'string'
          ? data.transitionBadgeText.slice(0, 60)
          : 'Sementara masih transisi',
      title: typeof data.title === 'string' ? data.title.slice(0, 120) : '',
      message: typeof data.message === 'string' ? data.message.slice(0, 2000) : '',
      displayMode,
      targetSite,
      buttonUrl: typeof data.buttonUrl === 'string' ? data.buttonUrl.slice(0, 500) : '',
      buttonText: typeof data.buttonText === 'string' ? data.buttonText.slice(0, 60) : '',
      updatedAt: toMillis(data.updatedAt),
    };
    writeCachedJson(SITE_ANNOUNCEMENT_CACHE_KEY, result);
    return result;
  } catch {
    return readCachedJson<SiteAnnouncementConfig>(SITE_ANNOUNCEMENT_CACHE_KEY);
  }
}

export async function saveSiteAnnouncementConfig(
  config: SiteAnnouncementConfig,
): Promise<SiteAnnouncementConfig> {
  const path = 'appSettings/siteAnnouncement';
  const cleanTitle = config.title.trim().slice(0, 120);
  const cleanMessage = config.message.trim().slice(0, 2000);
  if (config.enabled && !cleanTitle && !cleanMessage) {
    throw new Error('Isi judul atau pesan pengumuman terlebih dahulu sebelum mengaktifkan.');
  }
  const cleanBadge = config.transitionBadgeText.trim().slice(0, 60);
  const rawUrl = config.buttonUrl.trim().slice(0, 500);
  const cleanUrl = rawUrl ? sanitizeAnnouncementUrl(rawUrl) : '';
  if (rawUrl && !cleanUrl) {
    throw new Error('Format link tidak valid. Gunakan https://... atau nama domain (misal ziiyou.com).');
  }
  const cleanButtonText = config.buttonText.trim().slice(0, 60);
  const displayMode: AnnouncementDisplayMode =
    config.displayMode === 'fullscreen' ? 'fullscreen' : 'popup';
  const targetSite: AnnouncementTargetSite =
    config.targetSite === 'rapatonline' || config.targetSite === 'ziiyou' ? config.targetSite : 'both';

  try {
    await auth.currentUser?.getIdToken();
    await setDoc(doc(db, 'appSettings', 'siteAnnouncement'), {
      enabled: Boolean(config.enabled),
      showTransitionLogo: Boolean(config.showTransitionLogo),
      transitionBadgeText: cleanBadge,
      title: cleanTitle,
      message: cleanMessage,
      displayMode,
      targetSite,
      buttonUrl: cleanUrl,
      buttonText: cleanButtonText,
      updatedAt: serverTimestamp(),
    });
    const saved: SiteAnnouncementConfig = {
      enabled: Boolean(config.enabled),
      showTransitionLogo: Boolean(config.showTransitionLogo),
      transitionBadgeText: cleanBadge,
      title: cleanTitle,
      message: cleanMessage,
      displayMode,
      targetSite,
      buttonUrl: cleanUrl,
      buttonText: cleanButtonText,
      updatedAt: Date.now(),
    };
    writeCachedJson(SITE_ANNOUNCEMENT_CACHE_KEY, saved);
    return saved;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function fetchTurnServerConfig(): Promise<TurnConfig | null> {
  const path = 'turnSettings/default';
  try {
    const snap = await getDoc(doc(db, 'turnSettings', 'default'));
    if (!snap.exists()) return null;
    const data = snap.data();
    const url = typeof data.url === 'string' ? data.url.trim().slice(0, 500) : '';
    if (!url) return null;
    return {
      url,
      username: typeof data.username === 'string' ? data.username.trim().slice(0, 160) : '',
      credential: typeof data.credential === 'string' ? data.credential.trim().slice(0, 160) : '',
    };
  } catch {
    return null;
  }
}

export async function saveTurnServerConfig(config: TurnConfig): Promise<TurnConfig> {
  const path = 'turnSettings/default';
  const cleanUrl = config.url.trim().slice(0, 500);
  const cleanUsername = config.username.trim().slice(0, 160);
  const cleanCredential = config.credential.trim().slice(0, 160);

  try {
    await auth.currentUser?.getIdToken();
    await setDoc(doc(db, 'turnSettings', 'default'), {
      url: cleanUrl,
      username: cleanUsername,
      credential: cleanCredential,
      updatedAt: serverTimestamp(),
    });
    return {
      url: cleanUrl,
      username: cleanUsername,
      credential: cleanCredential,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function fetchSfuServerConfig(): Promise<SfuConfig | null> {
  const path = 'sfuSettings/default';
  try {
    const snap = await getDoc(doc(db, 'sfuSettings', 'default'));
    if (!snap.exists()) return null;
    const data = snap.data();
    return {
      enabled: Boolean(data.enabled),
      url: typeof data.url === 'string' ? data.url.trim().slice(0, 300) : '',
      apiKey: typeof data.apiKey === 'string' ? data.apiKey.trim().slice(0, 160) : '',
      apiSecret: typeof data.apiSecret === 'string' ? data.apiSecret.trim().slice(0, 256) : '',
      updatedAt: toMillis(data.updatedAt),
    };
  } catch (error) {
    if (error instanceof Error && error.message.toLowerCase().includes('permission')) {
      handleFirestoreError(error, OperationType.GET, path);
    }
    return null;
  }
}

export async function saveSfuServerConfig(config: SfuConfig): Promise<SfuConfig> {
  const path = 'sfuSettings/default';
  const cleanUrl = config.url.trim().slice(0, 300);
  const cleanApiKey = config.apiKey.trim().slice(0, 160);
  const cleanApiSecret = config.apiSecret.trim().slice(0, 256);

  try {
    await auth.currentUser?.getIdToken();
    await setDoc(doc(db, 'sfuSettings', 'default'), {
      enabled: Boolean(config.enabled),
      url: cleanUrl,
      apiKey: cleanApiKey,
      apiSecret: cleanApiSecret,
      updatedAt: serverTimestamp(),
    });
    return {
      enabled: Boolean(config.enabled),
      url: cleanUrl,
      apiKey: cleanApiKey,
      apiSecret: cleanApiSecret,
      updatedAt: Date.now(),
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export const DEFAULT_APP_DOWNLOADS: AppDownloadsConfig = {
  enabled: false,
  windowsUrl: '',
  windowsVersion: 'v1.0.0',
  windowsFileSize: '~65 MB',
  androidUrl: '',
  androidVersion: 'v1.0.0',
  androidFileSize: '~25 MB',
};

export async function fetchAppDownloadsConfig(): Promise<AppDownloadsConfig | null> {
  try {
    const snap = await getDoc(doc(db, 'appSettings', 'appDownloads'));
    if (!snap.exists()) return null;
    const data = snap.data();
    const result: AppDownloadsConfig = {
      enabled: Boolean(data.enabled),
      windowsUrl: typeof data.windowsUrl === 'string' ? data.windowsUrl.trim().slice(0, 500) : '',
      windowsVersion: typeof data.windowsVersion === 'string' ? data.windowsVersion.trim().slice(0, 40) : 'v1.0.0',
      windowsFileSize: typeof data.windowsFileSize === 'string' ? data.windowsFileSize.trim().slice(0, 40) : '~65 MB',
      androidUrl: typeof data.androidUrl === 'string' ? data.androidUrl.trim().slice(0, 500) : '',
      androidVersion: typeof data.androidVersion === 'string' ? data.androidVersion.trim().slice(0, 40) : 'v1.0.0',
      androidFileSize: typeof data.androidFileSize === 'string' ? data.androidFileSize.trim().slice(0, 40) : '~25 MB',
      updatedAt: toMillis(data.updatedAt),
    };
    writeCachedJson(APP_DOWNLOADS_CACHE_KEY, result);
    return result;
  } catch {
    return readCachedJson<AppDownloadsConfig>(APP_DOWNLOADS_CACHE_KEY);
  }
}

export async function saveAppDownloadsConfig(
  config: AppDownloadsConfig,
): Promise<AppDownloadsConfig> {
  const path = 'appSettings/appDownloads';
  const cleanWinUrl = config.windowsUrl.trim().slice(0, 500);
  const cleanWinVer = (config.windowsVersion.trim() || 'v1.0.0').slice(0, 40);
  const cleanWinSize = (config.windowsFileSize.trim() || '~65 MB').slice(0, 40);
  const cleanAndUrl = config.androidUrl.trim().slice(0, 500);
  const cleanAndVer = (config.androidVersion.trim() || 'v1.0.0').slice(0, 40);
  const cleanAndSize = (config.androidFileSize.trim() || '~25 MB').slice(0, 40);

  try {
    await auth.currentUser?.getIdToken();
    await setDoc(doc(db, 'appSettings', 'appDownloads'), {
      enabled: Boolean(config.enabled),
      windowsUrl: cleanWinUrl,
      windowsVersion: cleanWinVer,
      windowsFileSize: cleanWinSize,
      androidUrl: cleanAndUrl,
      androidVersion: cleanAndVer,
      androidFileSize: cleanAndSize,
      updatedAt: serverTimestamp(),
    });
    const saved: AppDownloadsConfig = {
      enabled: Boolean(config.enabled),
      windowsUrl: cleanWinUrl,
      windowsVersion: cleanWinVer,
      windowsFileSize: cleanWinSize,
      androidUrl: cleanAndUrl,
      androidVersion: cleanAndVer,
      androidFileSize: cleanAndSize,
      updatedAt: Date.now(),
    };
    writeCachedJson(APP_DOWNLOADS_CACHE_KEY, saved);
    return saved;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

function formatBytesClient(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function isFirebaseStorageUrl(url?: string | null): boolean {
  return Boolean(url && url.startsWith('https://firebasestorage.googleapis.com/'));
}

export async function uploadInstallerToFirebaseStorage(
  platform: 'windows' | 'android',
  file: File,
  onProgress?: (percent: number) => void,
): Promise<{ downloadUrl: string; sizeLabel: string; fileName: string }> {
  const ext = platform === 'windows' ? 'exe' : 'apk';
  const targetRef = storageRef(storage, `installers/${platform}/app.${ext}`);
  const contentType =
    platform === 'windows'
      ? 'application/vnd.microsoft.portable-executable'
      : 'application/vnd.android.package-archive';

  const task = uploadBytesResumable(targetRef, file, {
    contentType,
    contentDisposition: `attachment; filename="${file.name.replace(/"/g, '')}"`,
  });

  await new Promise<void>((resolve, reject) => {
    task.on(
      'state_changed',
      (snap) => {
        if (snap.totalBytes > 0) {
          onProgress?.(Math.round((snap.bytesTransferred / snap.totalBytes) * 100));
        }
      },
      (err) => reject(err),
      () => resolve(),
    );
  });

  const downloadUrl = await getDownloadURL(task.snapshot.ref);
  return {
    downloadUrl,
    sizeLabel: formatBytesClient(file.size),
    fileName: file.name,
  };
}

export async function deleteInstallerFromFirebaseStorage(
  platform: 'windows' | 'android',
): Promise<void> {
  const ext = platform === 'windows' ? 'exe' : 'apk';
  const targetRef = storageRef(storage, `installers/${platform}/app.${ext}`);
  await deleteObject(targetRef);
}

export interface WebVisitsSummary {
  baselineVisits: number;
  baselineNote: string;
  totalLiveVisits: number;
  totalCombinedVisits: number;
  todayVisits: number;
  monthVisits: number;
  dailyByDate: Record<string, number>;
  updatedAt: number;
  source?: 'firestore' | 'server';
}

function getVisitDateKeysNow(): { dayKey: string; monthKey: string } {
  const d = new Date();
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return { dayKey: `${yyyy}-${mm}-${dd}`, monthKey: `${yyyy}-${mm}` };
}

function isFirestoreNotFoundError(err: unknown): boolean {
  const code = (err as { code?: string } | null)?.code;
  return code === 'not-found';
}

export async function recordWebVisitInFirestore(): Promise<boolean> {
  const { dayKey, monthKey } = getVisitDateKeysNow();
  const metaRef = doc(db, 'analyticsMeta', 'webVisits');
  const dailyRef = doc(db, 'analyticsDaily', dayKey);

  let ok = false;

  try {
    await updateDoc(metaRef, {
      totalLiveVisits: increment(1),
      updatedAt: serverTimestamp(),
    });
    ok = true;
  } catch (err) {
    if (isFirestoreNotFoundError(err)) {
      try {
        await setDoc(metaRef, {
          baselineVisits: 0,
          baselineNote: '',
          totalLiveVisits: 1,
          updatedAt: serverTimestamp(),
        });
        ok = true;
      } catch {
        // ignore if another visitor created it first or rules aren't deployed yet
      }
    }
  }

  try {
    await updateDoc(dailyRef, {
      count: increment(1),
      updatedAt: serverTimestamp(),
    });
    ok = true;
  } catch (err) {
    if (isFirestoreNotFoundError(err)) {
      try {
        await setDoc(dailyRef, {
          dayKey,
          monthKey,
          count: 1,
          updatedAt: serverTimestamp(),
        });
        ok = true;
      } catch {
        // ignore if another visitor created it first or rules aren't deployed yet
      }
    }
  }

  return ok;
}

export async function fetchWebVisitsSummaryFromFirestore(): Promise<WebVisitsSummary> {
  const { dayKey, monthKey } = getVisitDateKeysNow();
  const metaPath = 'analyticsMeta/webVisits';
  const dailyPath = 'analyticsDaily';

  try {
    await auth.currentUser?.getIdToken();
    const [metaSnap, dailySnap] = await Promise.all([
      getDoc(doc(db, 'analyticsMeta', 'webVisits')),
      getDocs(query(collection(db, dailyPath), orderBy('dayKey', 'desc'), limit(62))),
    ]);

    const metaData = metaSnap.exists() ? metaSnap.data() : null;
    const baselineVisits = Math.max(0, Math.floor(Number(metaData?.baselineVisits) || 0));
    const baselineNote = typeof metaData?.baselineNote === 'string' ? metaData.baselineNote : '';
    const totalLiveVisits = Math.max(0, Math.floor(Number(metaData?.totalLiveVisits) || 0));
    const updatedAt = metaData?.updatedAt ? toMillis(metaData.updatedAt) : 0;

    const dailyByDate: Record<string, number> = {};
    let monthVisits = 0;

    for (const d of dailySnap.docs) {
      const data = d.data();
      const dk = typeof data.dayKey === 'string' ? data.dayKey : d.id;
      const mk = typeof data.monthKey === 'string' ? data.monthKey : dk.slice(0, 7);
      const count = Math.max(0, Math.floor(Number(data.count) || 0));
      dailyByDate[dk] = count;
      if (mk === monthKey) {
        monthVisits += count;
      }
    }

    return {
      baselineVisits,
      baselineNote,
      totalLiveVisits,
      totalCombinedVisits: baselineVisits + totalLiveVisits,
      todayVisits: dailyByDate[dayKey] || 0,
      monthVisits,
      dailyByDate,
      updatedAt,
      source: 'firestore',
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, metaPath);
  }
}

export async function saveWebVisitBaselineInFirestore(
  baselineVisits: number,
  baselineNote: string,
): Promise<WebVisitsSummary> {
  const path = 'analyticsMeta/webVisits';
  const cleanBaseline = Math.min(100_000_000, Math.max(0, Math.floor(Number(baselineVisits) || 0)));
  const cleanNote = (baselineNote || 'Baseline AI Studio Analytics').trim().slice(0, 120);

  try {
    await auth.currentUser?.getIdToken();
    const metaRef = doc(db, 'analyticsMeta', 'webVisits');
    const existingSnap = await getDoc(metaRef);
    const currentLive = existingSnap.exists()
      ? Math.max(0, Math.floor(Number(existingSnap.data().totalLiveVisits) || 0))
      : 0;

    if (existingSnap.exists()) {
      await updateDoc(metaRef, {
        baselineVisits: cleanBaseline,
        baselineNote: cleanNote,
        totalLiveVisits: currentLive,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(metaRef, {
        baselineVisits: cleanBaseline,
        baselineNote: cleanNote,
        totalLiveVisits: currentLive,
        updatedAt: serverTimestamp(),
      });
    }

    return await fetchWebVisitsSummaryFromFirestore();
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}



