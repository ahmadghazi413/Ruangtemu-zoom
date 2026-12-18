import { initializeApp } from 'firebase/app';
import {
  GoogleAuthProvider,
  getAuth,
  signInWithPopup,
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
  limit,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  type Timestamp,
} from 'firebase/firestore';
import firebaseConfig from '../firebase-applet-config.json';
import type {
  AnnouncementDisplayMode,
  AnnouncementTargetSite,
  DomainTransitionConfig,
  MeetingNote,
  MeetingRecord,
  SfuConfig,
  SiteAnnouncementConfig,
  TurnConfig,
  UserProfileRecord,
} from './types';

const app = initializeApp(firebaseConfig);
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
export const auth = getAuth(app);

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

export async function signInWithGoogle(): Promise<User> {
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  const result = await signInWithPopup(auth, provider);
  await syncUserProfile(result.user);
  return result.user;
}

export async function signOutGoogle(): Promise<void> {
  syncedProfileSignatures.clear();
  await signOut(auth);
}

export async function fetchUserMeetings(uid: string): Promise<MeetingRecord[]> {
  const path = 'meetings';
  try {
    const q = query(
      collection(db, path),
      where('ownerId', '==', uid),
      limit(25),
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
      const aTime = a.status === 'scheduled' && a.scheduledAt ? a.scheduledAt : a.updatedAt;
      const bTime = b.status === 'scheduled' && b.scheduledAt ? b.scheduledAt : b.updatedAt;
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

export async function fetchSiteAnnouncementConfig(): Promise<SiteAnnouncementConfig | null> {
  try {
    const snap = await getDoc(doc(db, 'appSettings', 'siteAnnouncement'));
    if (!snap.exists()) return null;
    const data = snap.data();
    const displayMode: AnnouncementDisplayMode =
      data.displayMode === 'fullscreen' ? 'fullscreen' : 'popup';
    const targetSite: AnnouncementTargetSite =
      data.targetSite === 'rapatonline' || data.targetSite === 'ziiyou' ? data.targetSite : 'both';
    return {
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
  } catch {
    return null;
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
    return {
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
  } catch (error) {
    if (error instanceof Error && error.message.toLowerCase().includes('permission')) {
      handleFirestoreError(error, OperationType.GET, path);
    }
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


