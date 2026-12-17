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
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  type Timestamp,
} from 'firebase/firestore';
import firebaseConfig from '../firebase-applet-config.json';
import type { DomainTransitionConfig, MeetingNote, MeetingRecord } from './types';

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
  return `ruang-${Math.floor(1000 + Math.random() * 9000)}`;
}

export function sanitizeDisplayName(raw: string): string {
  const trimmed = raw.trim().slice(0, 60);
  return trimmed || 'Peserta';
}

const inFlightProfileSyncs = new Map<string, Promise<void>>();
const syncedProfileSignatures = new Map<string, string>();

export async function syncUserProfile(user: User): Promise<void> {
  if (!user.uid) return;
  const displayName = sanitizeDisplayName(user.displayName || 'Pengguna RapatOnline');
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

export async function createMeetingRecord(params: {
  ownerId: string;
  roomCode: string;
  title: string;
  status?: 'scheduled' | 'active';
  participantCount?: number;
  scheduledAt?: number;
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

