import {
  createUserWithEmailAndPassword,
  deleteUser,
  getRedirectResult,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signInWithPopup,
  signInWithRedirect,
  signOut,
  type User,
} from 'firebase/auth';
import {
  Timestamp,
  collection,
  collectionGroup,
  doc,
  getCountFromServer,
  getDoc,
  getDocs,
  increment,
  limit,
  orderBy,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import { OperationType, auth, db, googleProvider, handleFirestoreError } from './firebase';
import type {
  AdminOverviewData,
  AdminUserRow,
  AppSettingsData,
  AuditLogRow,
  GroupInviteItem,
  MessageItem,
  PeerUser,
  ReplyPreview,
  UnsentArchiveRow,
  UserProfile,
  ViewOnceAdminRow,
} from '../types/inbox';

const ADMIN_BOOTSTRAP_EMAIL = 'man9000442@gmail.com';

let registrationInFlight = false;
export function isRegistrationInFlight(): boolean {
  return registrationInFlight;
}

function mapFirebaseAuthError(err: unknown, fallback: string): Error {
  const code = typeof err === 'object' && err !== null && 'code' in err ? String((err as any).code) : '';
  switch (code) {
    case 'auth/operation-not-allowed':
      return new Error(
        'Email & password sign-in is not enabled yet in Firebase Authentication (Sign-in method).'
      );
    case 'auth/email-already-in-use':
      return new Error('An account with this email already exists.');
    case 'auth/invalid-email':
      return new Error('Please enter a valid email address.');
    case 'auth/weak-password':
      return new Error('Password must be at least 8 characters.');
    case 'auth/invalid-credential':
    case 'auth/wrong-password':
    case 'auth/user-not-found':
      return new Error('Invalid username, email, or password.');
    case 'auth/too-many-requests':
      return new Error('Too many attempts. Please wait a moment and try again.');
    case 'auth/user-disabled':
      return new Error('This account is currently unavailable.');
    default:
      return err instanceof Error ? err : new Error(fallback);
  }
}

export function tsToIso(val: unknown): string {
  if (!val) return new Date().toISOString();
  if (val instanceof Timestamp) return val.toDate().toISOString();
  if (typeof val === 'object' && val !== null && 'toDate' in val && typeof (val as any).toDate === 'function') {
    return (val as any).toDate().toISOString();
  }
  if (typeof val === 'string') return val;
  return new Date().toISOString();
}

export function formatUserError(err: unknown, fallback: string): string {
  if (!(err instanceof Error)) return fallback;
  try {
    const parsed = JSON.parse(err.message);
    if (parsed && typeof parsed.error === 'string') {
      return parsed.error;
    }
  } catch {
    // not JSON
  }
  return err.message || fallback;
}

export async function checkIsAdmin(fbUser: User): Promise<boolean> {
  return (
    fbUser.email?.toLowerCase() === ADMIN_BOOTSTRAP_EMAIL &&
    fbUser.emailVerified === true
  );
}

export async function fetchUserProfile(uid: string): Promise<UserProfile | null> {
  const path = `profiles/${uid}`;
  try {
    const snap = await getDoc(doc(db, 'profiles', uid));
    if (!snap.exists()) return null;
    const d = snap.data();
    return {
      id: d.uid,
      username: d.username,
      displayName: d.displayName,
      avatarUrl: d.avatarUrl ?? null,
      status: d.status,
      createdAt: tsToIso(d.createdAt),
      lastActiveAt: tsToIso(d.lastActiveAt),
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, path);
  }
}

const CHUNK_BYTE_SIZE = 450_000;
const MAX_SERVERLESS_MEDIA_BYTES = 14 * 1024 * 1024;
const ALLOWED_MEDIA_MIMES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'video/mp4',
  'video/webm',
  'video/quicktime',
]);

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + step)));
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

async function prepareAvatarFile(file: File): Promise<{ dataUrl: string; mimeType: 'image/webp' | 'image/jpeg' }> {
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
    throw new Error('Profile photo must be JPG, PNG, or WebP.');
  }
  const bitmap = await createImageBitmap(file);
  try {
    const maxDim = 320;
    let width = bitmap.width;
    let height = bitmap.height;
    if (width > maxDim || height > maxDim) {
      const scale = maxDim / Math.max(width, height);
      width = Math.max(1, Math.round(width * scale));
      height = Math.max(1, Math.round(height * scale));
    }
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Unable to process avatar image');
    ctx.drawImage(bitmap, 0, 0, width, height);

    for (const quality of [0.82, 0.68, 0.52]) {
      const dataUrl = canvas.toDataURL('image/webp', quality);
      if (dataUrl.startsWith('data:image/webp') && dataUrl.length <= 450_000) {
        return { dataUrl, mimeType: 'image/webp' };
      }
      const jpgUrl = canvas.toDataURL('image/jpeg', quality);
      if (jpgUrl.length <= 450_000) {
        return { dataUrl: jpgUrl, mimeType: 'image/jpeg' };
      }
    }
    throw new Error('Avatar image is too large even after compression.');
  } finally {
    bitmap.close();
  }
}

export async function fetchAvatarDataUrl(uid: string): Promise<string | null> {
  if (!auth.currentUser) return null;
  try {
    const snap = await getDoc(doc(db, 'avatars', uid));
    if (!snap.exists()) return null;
    const dataUrl = snap.data().dataUrl;
    return typeof dataUrl === 'string' ? dataUrl : null;
  } catch {
    return null;
  }
}

function inferMediaMimeType(file: File): string {
  const raw = (file.type || '').toLowerCase().trim();
  if (raw === 'image/jpg') return 'image/jpeg';
  if (raw === 'video/m4v' || raw === 'video/x-m4v') return 'video/mp4';
  if (raw) return raw;
  const name = file.name.toLowerCase();
  if (name.endsWith('.jpg') || name.endsWith('.jpeg')) return 'image/jpeg';
  if (name.endsWith('.png')) return 'image/png';
  if (name.endsWith('.webp')) return 'image/webp';
  if (name.endsWith('.mp4')) return 'video/mp4';
  if (name.endsWith('.webm')) return 'video/webm';
  if (name.endsWith('.mov')) return 'video/quicktime';
  return '';
}

// Client-side image compression before serverless Firestore chunk upload
export async function prepareMediaFile(file: File): Promise<{
  blob: Blob;
  mimeType: string;
  mediaKind: 'image' | 'video';
}> {
  const mimeType = inferMediaMimeType(file);
  if (!ALLOWED_MEDIA_MIMES.has(mimeType)) {
    throw new Error('Unsupported format. Allowed: JPG, PNG, WebP, MP4, WebM, MOV.');
  }

  if (mimeType.startsWith('image/')) {
    try {
      const bitmap = await createImageBitmap(file);
      const maxDim = 1600;
      let width = bitmap.width;
      let height = bitmap.height;
      if (width > maxDim || height > maxDim) {
        const scale = maxDim / Math.max(width, height);
        width = Math.max(1, Math.round(width * scale));
        height = Math.max(1, Math.round(height * scale));
      }
      if (file.size > 350_000 || bitmap.width > maxDim || bitmap.height > maxDim || mimeType !== 'image/webp') {
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.drawImage(bitmap, 0, 0, width, height);
          for (const targetMime of ['image/webp', 'image/jpeg'] as const) {
            for (const q of [0.84, 0.72]) {
              const compressed = await new Promise<Blob | null>((resolve) =>
                canvas.toBlob(resolve, targetMime, q)
              );
              const outMime = compressed?.type || targetMime;
              if (
                compressed &&
                ALLOWED_MEDIA_MIMES.has(outMime) &&
                (compressed.size < file.size || compressed.size <= 450_000)
              ) {
                bitmap.close();
                return { blob: compressed, mimeType: outMime, mediaKind: 'image' };
              }
            }
          }
        }
      }
      bitmap.close();
      return { blob: file, mimeType, mediaKind: 'image' };
    } catch {
      return { blob: file, mimeType, mediaKind: 'image' };
    }
  }

  if (file.size > MAX_SERVERLESS_MEDIA_BYTES) {
    throw new Error('Video must be 14 MB or smaller.');
  }
  return { blob: file, mimeType, mediaKind: 'video' };
}

export async function uploadMediaWithProgress(
  file: File,
  context: { conversationId: string; recipientId: string },
  onProgress: (pct: number) => void,
  signal: AbortSignal
): Promise<{ uploadId: string; mimeType: string; mediaKind: 'image' | 'video'; byteSize: number }> {
  const currentUser = auth.currentUser;
  if (!currentUser) {
    throw new Error('Sign in required to upload media');
  }
  if (signal.aborted) {
    throw new Error('Upload cancelled');
  }

  onProgress(5);
  const prepared = await prepareMediaFile(file);
  if (signal.aborted) throw new Error('Upload cancelled');

  if (prepared.blob.size > MAX_SERVERLESS_MEDIA_BYTES) {
    throw new Error('Media exceeds 14 MB limit after compression.');
  }

  const buffer = await prepared.blob.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  if (bytes.byteLength === 0) {
    throw new Error('Empty media file.');
  }

  const chunkCount = Math.ceil(bytes.byteLength / CHUNK_BYTE_SIZE);
  const mediaId = makeDocId();

  try {
    await setDoc(doc(db, 'media_assets', mediaId), {
      id: mediaId,
      conversationId: context.conversationId,
      uploaderId: currentUser.uid,
      recipientId: context.recipientId,
      mimeType: prepared.mimeType,
      mediaKind: prepared.mediaKind,
      byteSize: bytes.byteLength,
      chunkCount,
      isViewOnce: false,
      consumed: false,
      isUnsent: false,
      createdAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `media_assets/${mediaId}`);
  }

  for (let i = 0; i < chunkCount; i++) {
    if (signal.aborted) {
      throw new Error('Upload cancelled');
    }
    const start = i * CHUNK_BYTE_SIZE;
    const end = Math.min(bytes.byteLength, start + CHUNK_BYTE_SIZE);
    const b64 = bytesToBase64(bytes.subarray(start, end));
    try {
      await setDoc(doc(db, 'media_assets', mediaId, 'chunks', String(i)), {
        index: i,
        data: b64,
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, `media_assets/${mediaId}/chunks/${i}`);
    }
    onProgress(Math.round(((i + 1) / chunkCount) * 100));
  }

  return {
    uploadId: mediaId,
    mimeType: prepared.mimeType,
    mediaKind: prepared.mediaKind,
    byteSize: bytes.byteLength,
  };
}

export async function uploadAvatarFile(file: File): Promise<{ avatarUrl: string }> {
  const currentUser = auth.currentUser;
  if (!currentUser) throw new Error('Authentication required');
  const prepared = await prepareAvatarFile(file);
  const avatarUrl = `fb-avatar://${currentUser.uid}?v=${Date.now()}`;

  try {
    await setDoc(doc(db, 'avatars', currentUser.uid), {
      uid: currentUser.uid,
      dataUrl: prepared.dataUrl,
      mimeType: prepared.mimeType,
      updatedAt: serverTimestamp(),
    });
    await updateDoc(doc(db, 'profiles', currentUser.uid), {
      avatarUrl,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `avatars/${currentUser.uid}`);
  }

  return { avatarUrl };
}

async function loadMediaAssetObjectUrl(
  mediaId: string
): Promise<{ signedUrl: string; mimeType: string; mediaKind: 'image' | 'video' }> {
  try {
    const assetSnap = await getDoc(doc(db, 'media_assets', mediaId));
    if (!assetSnap.exists()) {
      throw new Error('Media is unavailable');
    }
    const asset = assetSnap.data();
    const chunksSnap = await getDocs(collection(db, 'media_assets', mediaId, 'chunks'));
    const parts = chunksSnap.docs
      .map((d) => ({ index: Number(d.data().index), bytes: base64ToBytes(String(d.data().data)) }))
      .sort((a, b) => a.index - b.index);

    if (parts.length === 0) {
      throw new Error('Media payload missing');
    }

    const totalLen = parts.reduce((sum, p) => sum + p.bytes.byteLength, 0);
    const combined = new Uint8Array(totalLen);
    let offset = 0;
    for (const p of parts) {
      combined.set(p.bytes, offset);
      offset += p.bytes.byteLength;
    }

    const blob = new Blob([combined], { type: asset.mimeType || 'application/octet-stream' });
    return {
      signedUrl: URL.createObjectURL(blob),
      mimeType: asset.mimeType || 'image/webp',
      mediaKind: asset.mediaKind === 'video' ? 'video' : 'image',
    };
  } catch (err) {
    if (err instanceof Error && !err.message.toLowerCase().includes('permission')) {
      throw err;
    }
    handleFirestoreError(err, OperationType.GET, `media_assets/${mediaId}`);
  }
}

function makeDocId(): string {
  return crypto.randomUUID().replace(/-/g, '');
}

export const inboxApi = {
  async signInWithGoogle() {
    const cred = await signInWithPopup(auth, googleProvider);
    return cred.user;
  },

  async signInWithGoogleRedirect() {
    await signInWithRedirect(auth, googleProvider);
  },

  async checkGoogleRedirectError(): Promise<unknown | null> {
    try {
      await getRedirectResult(auth);
      return null;
    } catch (err) {
      return err;
    }
  },

  async loginWithEmail(rawIdentifier: string, password: string): Promise<{ user: UserProfile; isAdmin: boolean }> {
    const trimmed = rawIdentifier.trim();
    if (!trimmed || !password) {
      throw new Error('Username or email and password are required.');
    }

    let authEmail: string;
    const withoutLeadingAt = trimmed.startsWith('@') ? trimmed.slice(1) : trimmed;
    if (withoutLeadingAt.includes('@')) {
      const cleanEmail = withoutLeadingAt.toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
        throw new Error('Please enter a valid username or email address.');
      }
      authEmail = cleanEmail;
    } else {
      const cleanUsername = withoutLeadingAt.toLowerCase();
      if (!/^[a-z0-9_]{3,24}$/.test(cleanUsername)) {
        throw new Error('Please enter a valid username (3–24 letters, numbers, or underscores) or email.');
      }
      authEmail = `${cleanUsername}@users.inbox.local`;
    }

    try {
      const cred = await signInWithEmailAndPassword(auth, authEmail, password);
      const profile = await fetchUserProfile(cred.user.uid);
      if (!profile) {
        throw new Error('Profile setup incomplete. Please finish setting up your username.');
      }
      if (profile.status !== 'active') {
        await signOut(auth);
        throw new Error('This account is currently unavailable.');
      }
      const isAdmin = await checkIsAdmin(cred.user);
      return { user: profile, isAdmin };
    } catch (err) {
      throw mapFirebaseAuthError(err, 'Unable to sign in.');
    }
  },

  async registerWithEmail(payload: {
    email?: string;
    username: string;
    displayName: string;
    password: string;
    confirmPassword: string;
    avatarUrl?: string | null;
  }): Promise<{ user: UserProfile; isAdmin: boolean }> {
    const optionalEmail = (payload.email || '').trim().toLowerCase();
    const username = payload.username.trim().toLowerCase();
    const displayName = payload.displayName.trim();
    const password = payload.password;
    const confirmPassword = payload.confirmPassword;

    if (optionalEmail && (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(optionalEmail) || optionalEmail.length > 254)) {
      throw new Error('Please enter a valid email address or leave email blank.');
    }
    if (!/^[a-z0-9_]{3,24}$/.test(username)) {
      throw new Error('Username must be 3–24 characters using lowercase letters, numbers, or underscores.');
    }
    if (displayName.length < 1 || displayName.length > 50) {
      throw new Error('Display name must be 1–50 characters.');
    }
    if (password.length < 8) {
      throw new Error('Password must be at least 8 characters.');
    }
    if (password !== confirmPassword) {
      throw new Error('Passwords do not match.');
    }

    const authEmail = `${username}@users.inbox.local`;

    registrationInFlight = true;
    let createdAuthUser: User | null = null;
    try {
      let cred;
      try {
        cred = await createUserWithEmailAndPassword(auth, authEmail, password);
      } catch (authErr: unknown) {
        const code =
          typeof authErr === 'object' && authErr !== null && 'code' in authErr
            ? String((authErr as any).code)
            : '';
        if (code === 'auth/email-already-in-use') {
          throw new Error('This username is already taken.');
        }
        throw authErr;
      }
      createdAuthUser = cred.user;

      try {
        const settingsSnap = await getDoc(doc(db, 'app_settings', 'global'));
        if (settingsSnap.exists() && settingsSnap.data().allowRegistration === false) {
          throw new Error('New registrations are currently disabled.');
        }

        const usernameRef = doc(db, 'usernames', username);
        const profileRef = doc(db, 'profiles', cred.user.uid);
        const privateRef = doc(db, 'profiles_private', cred.user.uid);

        await runTransaction(db, async (tx) => {
          const unameSnap = await tx.get(usernameRef);
          if (unameSnap.exists()) {
            throw new Error('This username is already taken.');
          }
          tx.set(usernameRef, {
            uid: cred.user.uid,
            createdAt: serverTimestamp(),
          });
          tx.set(profileRef, {
            uid: cred.user.uid,
            username,
            displayName,
            avatarUrl: payload.avatarUrl || null,
            status: 'active',
            isOnline: true,
            lastActiveAt: serverTimestamp(),
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
          tx.set(privateRef, {
            uid: cred.user.uid,
            email: optionalEmail || null,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        });
      } catch (innerErr) {
        if (createdAuthUser) {
          await deleteUser(createdAuthUser).catch(() => {});
        }
        throw innerErr;
      }

      const created = await fetchUserProfile(cred.user.uid);
      if (!created) throw new Error('Unable to load created profile.');
      const isAdmin = await checkIsAdmin(cred.user);
      return { user: created, isAdmin };
    } catch (err) {
      throw mapFirebaseAuthError(err, 'Unable to create account.');
    } finally {
      registrationInFlight = false;
    }
  },

  async sendPasswordReset(rawEmail: string): Promise<void> {
    const email = rawEmail.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw new Error('Please enter a valid email address.');
    }
    try {
      await sendPasswordResetEmail(auth, email);
    } catch (err) {
      throw mapFirebaseAuthError(err, 'Unable to send password reset email.');
    }
  },

  async completeGoogleOnboarding(
    rawUsername: string,
    rawDisplayName: string,
    avatarUrl: string | null
  ): Promise<UserProfile> {
    const fbUser = auth.currentUser;
    if (!fbUser) throw new Error('Google authentication required');

    const username = rawUsername.trim().toLowerCase();
    const displayName = rawDisplayName.trim();
    if (!/^[a-z0-9_]{3,24}$/.test(username)) {
      throw new Error('Username must be 3–24 characters using lowercase letters, numbers, or underscores.');
    }
    if (displayName.length < 1 || displayName.length > 50) {
      throw new Error('Display name must be 1–50 characters.');
    }

    const usernameRef = doc(db, 'usernames', username);
    const profileRef = doc(db, 'profiles', fbUser.uid);
    const privateRef = doc(db, 'profiles_private', fbUser.uid);

    try {
      await runTransaction(db, async (tx) => {
        const unameSnap = await tx.get(usernameRef);
        if (unameSnap.exists()) {
          throw new Error('This username is already taken.');
        }
        const profSnap = await tx.get(profileRef);
        if (profSnap.exists()) {
          throw new Error('Profile already exists.');
        }

        tx.set(usernameRef, {
          uid: fbUser.uid,
          createdAt: serverTimestamp(),
        });

        tx.set(profileRef, {
          uid: fbUser.uid,
          username,
          displayName,
          avatarUrl: avatarUrl || null,
          status: 'active',
          isOnline: true,
          lastActiveAt: serverTimestamp(),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });

        tx.set(privateRef, {
          uid: fbUser.uid,
          email: fbUser.email || '',
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      });
    } catch (err) {
      if (err instanceof Error && (err.message.includes('already taken') || err.message.includes('already exists'))) {
        throw err;
      }
      handleFirestoreError(err, OperationType.WRITE, `profiles/${fbUser.uid}`);
    }

    const created = await fetchUserProfile(fbUser.uid);
    if (!created) throw new Error('Unable to load created profile');
    return created;
  },

  async logout(): Promise<void> {
    const uid = auth.currentUser?.uid;
    if (uid) {
      try {
        await updateDoc(doc(db, 'profiles', uid), {
          isOnline: false,
          lastActiveAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      } catch {
        // ignore presence cleanup error on logout
      }
    }
    await signOut(auth);
  },

  async updateProfile(displayNameRaw: string, avatarUrl?: string | null): Promise<{ user: UserProfile }> {
    const fbUser = auth.currentUser;
    if (!fbUser) throw new Error('Authentication required');
    const displayName = displayNameRaw.trim();
    if (displayName.length < 1 || displayName.length > 50) {
      throw new Error('Display name must be 1–50 characters.');
    }

    const path = `profiles/${fbUser.uid}`;
    try {
      await updateDoc(doc(db, 'profiles', fbUser.uid), {
        displayName,
        avatarUrl: avatarUrl ?? null,
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, path);
    }

    const updated = await fetchUserProfile(fbUser.uid);
    if (!updated) throw new Error('Profile not found');
    return { user: updated };
  },

  async searchUsers(q: string): Promise<{ users: PeerUser[] }> {
    const uid = auth.currentUser?.uid;
    if (!uid) return { users: [] };
    const needle = q.trim().toLowerCase();

    try {
      const snap = await getDocs(
        query(collection(db, 'profiles'), where('status', '==', 'active'), limit(50))
      );
      const list: PeerUser[] = [];
      snap.forEach((docSnap) => {
        const d = docSnap.data();
        if (d.uid === uid) return;
        const uname = String(d.username || '').toLowerCase();
        const dname = String(d.displayName || '').toLowerCase();
        if (!needle || uname.includes(needle) || dname.includes(needle)) {
          list.push({
            id: d.uid,
            username: d.username,
            displayName: d.displayName,
            avatarUrl: d.avatarUrl ?? null,
            status: d.status,
            isOnline: Boolean(d.isOnline),
            lastSeenAt: tsToIso(d.lastActiveAt),
          });
        }
      });
      list.sort((a, b) => Number(b.isOnline) - Number(a.isOnline) || a.username.localeCompare(b.username));
      return { users: list.slice(0, 25) };
    } catch (err) {
      handleFirestoreError(err, OperationType.LIST, 'profiles');
    }
  },

  async startDirectConversation(targetUserId: string): Promise<{ conversationId: string }> {
    const myUid = auth.currentUser?.uid;
    if (!myUid) throw new Error('Authentication required');
    if (!targetUserId || targetUserId === myUid) throw new Error('Invalid target user');

    const sorted = [myUid, targetUserId].sort();
    const convId = `${sorted[0]}_${sorted[1]}`;
    const convRef = doc(db, 'conversations', convId);

    try {
      const existing = await getDoc(convRef);
      if (existing.exists()) {
        return { conversationId: convId };
      }

      await setDoc(convRef, {
        id: convId,
        type: 'direct',
        title: null,
        participantIds: sorted,
        createdBy: myUid,
        lastMessageAt: serverTimestamp(),
        lastMessagePreview: null,
        unreadCounts: { [sorted[0]]: 0, [sorted[1]]: 0 },
        typingUsers: { [sorted[0]]: false, [sorted[1]]: false },
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      return { conversationId: convId };
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `conversations/${convId}`);
    }
  },

  async createGroupConversation(payload: {
    title: string;
    inviteeIds: string[];
    senderProfile: UserProfile;
  }): Promise<{ conversationId: string }> {
    const myUid = auth.currentUser?.uid;
    if (!myUid) throw new Error('Authentication required');
    const title = payload.title.trim();
    if (title.length < 1 || title.length > 60) {
      throw new Error('Group name must be 1–60 characters.');
    }
    const uniqueInvitees = Array.from(new Set(payload.inviteeIds)).filter((id) => id && id !== myUid);
    if (uniqueInvitees.length === 0) {
      throw new Error('Select at least one person to invite.');
    }
    if (uniqueInvitees.length > 24) {
      throw new Error('You can invite up to 24 people per group.');
    }

    const convId = makeDocId();
    const batch = writeBatch(db);
    batch.set(doc(db, 'conversations', convId), {
      id: convId,
      type: 'group',
      title,
      participantIds: [myUid],
      createdBy: myUid,
      lastMessageAt: serverTimestamp(),
      lastMessagePreview: `Group created · ${uniqueInvitees.length} invite${uniqueInvitees.length > 1 ? 's' : ''} sent`,
      unreadCounts: { [myUid]: 0 },
      typingUsers: { [myUid]: false },
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    for (const inviteeId of uniqueInvitees) {
      const inviteId = `${convId}_${inviteeId}`;
      batch.set(doc(db, 'group_invites', inviteId), {
        id: inviteId,
        conversationId: convId,
        groupTitle: title,
        inviterId: myUid,
        inviterUsername: payload.senderProfile.username,
        inviterDisplayName: payload.senderProfile.displayName,
        inviteeId,
        status: 'pending',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }

    try {
      await batch.commit();
      return { conversationId: convId };
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `conversations/${convId}`);
    }
  },

  async sendGroupInvites(payload: {
    conversationId: string;
    groupTitle: string;
    inviteeIds: string[];
    senderProfile: UserProfile;
  }): Promise<{ sentCount: number }> {
    const myUid = auth.currentUser?.uid;
    if (!myUid) throw new Error('Authentication required');
    const uniqueInvitees = Array.from(new Set(payload.inviteeIds)).filter((id) => id && id !== myUid);
    if (uniqueInvitees.length === 0) return { sentCount: 0 };

    const batch = writeBatch(db);
    let sentCount = 0;

    try {
      const existingSnaps = await Promise.all(
        uniqueInvitees.map((id) => getDoc(doc(db, 'group_invites', `${payload.conversationId}_${id}`)))
      );

      for (let i = 0; i < uniqueInvitees.length; i++) {
        const inviteeId = uniqueInvitees[i];
        const inviteId = `${payload.conversationId}_${inviteeId}`;
        const snap = existingSnaps[i];
        if (!snap.exists()) {
          batch.set(doc(db, 'group_invites', inviteId), {
            id: inviteId,
            conversationId: payload.conversationId,
            groupTitle: payload.groupTitle,
            inviterId: myUid,
            inviterUsername: payload.senderProfile.username,
            inviterDisplayName: payload.senderProfile.displayName,
            inviteeId,
            status: 'pending',
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
          sentCount += 1;
        } else if (snap.data().status === 'declined') {
          batch.update(doc(db, 'group_invites', inviteId), {
            inviterId: myUid,
            inviterUsername: payload.senderProfile.username,
            inviterDisplayName: payload.senderProfile.displayName,
            groupTitle: payload.groupTitle,
            status: 'pending',
            updatedAt: serverTimestamp(),
          });
          sentCount += 1;
        }
      }

      if (sentCount > 0) {
        await batch.commit();
      }
      return { sentCount };
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `group_invites/${payload.conversationId}`);
    }
  },

  async respondToGroupInvite(invite: GroupInviteItem, accept: boolean): Promise<{ conversationId: string | null }> {
    const myUid = auth.currentUser?.uid;
    if (!myUid) throw new Error('Authentication required');

    const inviteRef = doc(db, 'group_invites', invite.id);
    if (!accept) {
      try {
        await updateDoc(inviteRef, {
          status: 'declined',
          updatedAt: serverTimestamp(),
        });
        return { conversationId: null };
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, `group_invites/${invite.id}`);
      }
    }

    const convRef = doc(db, 'conversations', invite.conversationId);
    try {
      await runTransaction(db, async (tx) => {
        const [invSnap, convSnap] = await Promise.all([tx.get(inviteRef), tx.get(convRef)]);
        if (!invSnap.exists()) throw new Error('Invite no longer exists.');
        if (invSnap.data().status !== 'pending') {
          throw new Error('This invitation was already handled.');
        }
        if (!convSnap.exists()) throw new Error('Group conversation no longer exists.');

        const cData = convSnap.data();
        const existingParticipants = Array.isArray(cData.participantIds) ? (cData.participantIds as string[]) : [];
        if (existingParticipants.length >= 25) {
          throw new Error('This group has reached its maximum size.');
        }
        const nextParticipants = existingParticipants.includes(myUid)
          ? existingParticipants
          : [...existingParticipants, myUid];

        tx.update(inviteRef, {
          status: 'accepted',
          updatedAt: serverTimestamp(),
        });

        tx.update(convRef, {
          participantIds: nextParticipants,
          [`unreadCounts.${myUid}`]: 0,
          [`typingUsers.${myUid}`]: false,
          updatedAt: serverTimestamp(),
        });
      });
      return { conversationId: invite.conversationId };
    } catch (err) {
      if (err instanceof Error && !err.message.toLowerCase().includes('permission')) {
        throw err;
      }
      handleFirestoreError(err, OperationType.WRITE, `group_invites/${invite.id}`);
    }
  },

  async leaveGroupConversation(conversationId: string): Promise<void> {
    const myUid = auth.currentUser?.uid;
    if (!myUid) throw new Error('Authentication required');
    const convRef = doc(db, 'conversations', conversationId);
    try {
      await runTransaction(db, async (tx) => {
        const snap = await tx.get(convRef);
        if (!snap.exists()) return;
        const cData = snap.data();
        const existing = Array.isArray(cData.participantIds) ? (cData.participantIds as string[]) : [];
        if (existing.length <= 1) {
          throw new Error('You are the last member of this group.');
        }
        tx.update(convRef, {
          participantIds: existing.filter((id) => id !== myUid),
          updatedAt: serverTimestamp(),
        });
      });
    } catch (err) {
      if (err instanceof Error && !err.message.toLowerCase().includes('permission')) {
        throw err;
      }
      handleFirestoreError(err, OperationType.UPDATE, `conversations/${conversationId}`);
    }
  },

  async sendMessage(
    conversationId: string,
    recipientId: string,
    payload: {
      body?: string;
      media?: { uploadId: string; mimeType: string; mediaKind: 'image' | 'video'; byteSize: number } | null;
      isViewOnce?: boolean;
      participantIds?: string[];
      replyTo?: ReplyPreview | null;
    }
  ): Promise<void> {
    const myUid = auth.currentUser?.uid;
    if (!myUid) throw new Error('Authentication required');

    const bodyText = payload.body?.trim() || null;
    const media = payload.media || null;
    const isViewOnce = Boolean(payload.isViewOnce && media);
    if (!bodyText && !media) throw new Error('Message text or media attachment is required');
    if (bodyText && bodyText.length > 4000) throw new Error('Message exceeds 4,000 characters');

    const sanitizedReplyTo: ReplyPreview | null = payload.replyTo
      ? {
          messageId: payload.replyTo.messageId,
          senderId: payload.replyTo.senderId,
          senderName: (payload.replyTo.senderName || 'User').trim().slice(0, 60) || 'User',
          messageType: payload.replyTo.messageType,
          preview: (payload.replyTo.preview || '').replace(/\s+/g, ' ').trim().slice(0, 140),
        }
      : null;

    const msgId = makeDocId();
    const messageType: 'text' | 'image' | 'video' = media ? media.mediaKind : 'text';
    const preview = isViewOnce
      ? media?.mediaKind === 'video'
        ? 'View once video'
        : 'View once photo'
      : media
        ? media.mediaKind === 'video'
          ? 'Sent a video'
          : 'Sent a photo'
        : (bodyText || '').slice(0, 80);

    const expiresAt = Timestamp.fromDate(new Date(Date.now() + 72 * 3600 * 1000));
    const batch = writeBatch(db);
    const msgRef = doc(db, 'conversations', conversationId, 'messages', msgId);

    batch.set(msgRef, {
      id: msgId,
      conversationId,
      senderId: myUid,
      recipientId,
      messageType,
      body: bodyText,
      mediaId: media?.uploadId ?? null,
      mimeType: media?.mimeType ?? null,
      mediaKind: media?.mediaKind ?? null,
      byteSize: media?.byteSize ?? null,
      isViewOnce,
      viewOnceStatus: isViewOnce ? 'unopened' : null,
      firstOpenedAt: null,
      consumedBy: null,
      expiresAt: isViewOnce ? expiresAt : null,
      isUnsent: false,
      unsentAt: null,
      receiptStatus: 'sent',
      replyTo: sanitizedReplyTo,
      createdAt: serverTimestamp(),
    });

    if (media && isViewOnce) {
      batch.update(doc(db, 'media_assets', media.uploadId), {
        isViewOnce: true,
      });
      batch.set(doc(db, 'view_once_records', msgId), {
        messageId: msgId,
        conversationId,
        senderId: myUid,
        recipientId,
        mediaKind: media.mediaKind,
        status: 'unopened',
        firstOpenedAt: null,
        expiresAt,
        createdAt: serverTimestamp(),
      });
    }

    const convUpdate: Record<string, unknown> = {
      lastMessageAt: serverTimestamp(),
      lastMessagePreview: preview,
      [`typingUsers.${myUid}`]: false,
      updatedAt: serverTimestamp(),
    };

    if (recipientId === 'group') {
      const others = (payload.participantIds || []).filter((id) => id && id !== myUid);
      for (const pid of others) {
        convUpdate[`unreadCounts.${pid}`] = increment(1);
      }
    } else {
      convUpdate[`unreadCounts.${recipientId}`] = increment(1);
    }

    batch.update(doc(db, 'conversations', conversationId), convUpdate);

    try {
      await batch.commit();
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `conversations/${conversationId}/messages/${msgId}`);
    }
  },

  async markConversationRead(conversationId: string, unreadMessages: MessageItem[]): Promise<void> {
    const myUid = auth.currentUser?.uid;
    if (!myUid) return;

    const batch = writeBatch(db);
    batch.update(doc(db, 'conversations', conversationId), {
      [`unreadCounts.${myUid}`]: 0,
      updatedAt: serverTimestamp(),
    });

    for (const m of unreadMessages) {
      const isRecipient = m.recipientId === myUid || (m.recipientId === 'group' && m.senderId !== myUid);
      if (isRecipient && m.receiptStatus !== 'read') {
        batch.update(doc(db, 'conversations', conversationId, 'messages', m.id), {
          receiptStatus: 'read',
        });
      }
    }

    try {
      await batch.commit();
    } catch {
      // ignore non-critical read cursor races
    }
  },

  async setTypingStatus(conversationId: string, isTyping: boolean): Promise<void> {
    const myUid = auth.currentUser?.uid;
    if (!myUid) return;
    try {
      await updateDoc(doc(db, 'conversations', conversationId), {
        [`typingUsers.${myUid}`]: isTyping,
        updatedAt: serverTimestamp(),
      });
    } catch {
      // ignore typing indicator transient errors
    }
  },

  async unsendMessage(conversationId: string, messageId: string): Promise<void> {
    const myUid = auth.currentUser?.uid;
    if (!myUid) throw new Error('Authentication required');

    const msgRef = doc(db, 'conversations', conversationId, 'messages', messageId);
    const archiveRef = doc(db, 'unsent_archive', messageId);

    try {
      await runTransaction(db, async (tx) => {
        const snap = await tx.get(msgRef);
        if (!snap.exists()) throw new Error('Message not found');
        const m = snap.data();
        if (m.senderId !== myUid) throw new Error('Only the sender can unsend this message');
        if (m.isUnsent) return;

        const assetRef = m.mediaId ? doc(db, 'media_assets', m.mediaId) : null;
        const assetSnap = assetRef ? await tx.get(assetRef) : null;

        tx.set(archiveRef, {
          originalMessageId: messageId,
          conversationId,
          senderId: m.senderId,
          recipientId: m.recipientId,
          messageType: m.messageType,
          originalBody: m.body ?? null,
          originalMediaId: m.mediaId ?? null,
          originalMimeType: m.mimeType ?? null,
          originalCreatedAt: m.createdAt,
          unsendActorId: myUid,
          unsentAt: serverTimestamp(),
        });

        tx.update(msgRef, {
          isUnsent: true,
          body: null,
          mediaId: null,
          unsentAt: serverTimestamp(),
        });

        if (assetRef && assetSnap?.exists()) {
          tx.update(assetRef, { isUnsent: true });
        }
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `conversations/${conversationId}/messages/${messageId}`);
    }
  },

  async consumeViewOnce(
    conversationId: string,
    messageId: string
  ): Promise<{ signedUrl: string; mimeType: string; mediaKind: 'image' | 'video' }> {
    const myUid = auth.currentUser?.uid;
    if (!myUid) throw new Error('Authentication required');

    const msgRef = doc(db, 'conversations', conversationId, 'messages', messageId);
    const voRef = doc(db, 'view_once_records', messageId);

    const preSnap = await getDoc(msgRef);
    if (!preSnap.exists()) throw new Error('Message not found');
    const pre = preSnap.data();
    if (pre.isUnsent) throw new Error('Message is no longer available');
    if (!pre.isViewOnce) throw new Error('Not a View Once message');
    if (pre.senderId === myUid || (pre.recipientId !== myUid && pre.recipientId !== 'group')) {
      throw new Error('Only the recipient can open View Once media');
    }
    if (pre.viewOnceStatus !== 'unopened') throw new Error('This View Once media has already been opened');
    if (!pre.mediaId) throw new Error('Media unavailable');

    const loaded = await loadMediaAssetObjectUrl(pre.mediaId);

    try {
      await runTransaction(db, async (tx) => {
        const snap = await tx.get(msgRef);
        if (!snap.exists()) throw new Error('Message not found');
        const m = snap.data();
        if (m.isUnsent) throw new Error('Message is no longer available');
        if (!m.isViewOnce) throw new Error('Not a View Once message');
        if (m.viewOnceStatus !== 'unopened') throw new Error('This View Once media has already been opened');

        const voSnap = await tx.get(voRef);
        const assetRef = doc(db, 'media_assets', m.mediaId);
        const assetSnap = await tx.get(assetRef);

        tx.update(msgRef, {
          viewOnceStatus: 'opened',
          firstOpenedAt: serverTimestamp(),
          consumedBy: myUid,
        });

        if (voSnap.exists()) {
          tx.update(voRef, {
            status: 'opened',
            firstOpenedAt: serverTimestamp(),
          });
        }

        if (assetSnap.exists()) {
          tx.update(assetRef, {
            consumed: true,
          });
        }
      });
    } catch (err) {
      URL.revokeObjectURL(loaded.signedUrl);
      if (err instanceof Error && !err.message.toLowerCase().includes('permission')) {
        throw err;
      }
      handleFirestoreError(err, OperationType.UPDATE, `conversations/${conversationId}/messages/${messageId}`);
    }

    return loaded;
  },

  async getSignedMediaUrl(mediaId: string): Promise<{ signedUrl: string }> {
    const loaded = await loadMediaAssetObjectUrl(mediaId);
    return { signedUrl: loaded.signedUrl };
  },

  async submitReport(payload: {
    reportedUserId: string;
    conversationId?: string;
    messageId?: string;
    reason: string;
  }): Promise<void> {
    const myUid = auth.currentUser?.uid;
    if (!myUid) throw new Error('Authentication required');
    const reason = payload.reason.trim();
    if (reason.length < 3 || reason.length > 1000) {
      throw new Error('Report reason must be 3–1000 characters');
    }

    const id = makeDocId();
    try {
      await setDoc(doc(db, 'reports', id), {
        id,
        reporterId: myUid,
        reportedUserId: payload.reportedUserId,
        conversationId: payload.conversationId ?? null,
        messageId: payload.messageId ?? null,
        reason,
        status: 'open',
        createdAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, `reports/${id}`);
    }
  },

  // ADMIN ENDPOINTS (Strict Firestore RBAC)
  admin: {
    async logAudit(
      adminUsername: string,
      action: string,
      targetType: string,
      targetId: string,
      reason: string,
      metadata?: Record<string, unknown>
    ) {
      const uid = auth.currentUser?.uid;
      if (!uid) throw new Error('Authentication required');
      const id = makeDocId();
      await setDoc(doc(db, 'admin_audit_logs', id), {
        id,
        adminId: uid,
        adminUsername,
        action,
        targetType,
        targetId,
        reason,
        ...(metadata ? { metadata } : {}),
        createdAt: serverTimestamp(),
      });
    },

    async getOverview(): Promise<AdminOverviewData> {
      try {
        const [
          totalUsersAgg,
          activeUsersAgg,
          onlineUsersAgg,
          convsAgg,
          unsentAgg,
          voOpenedAgg,
          voUnopenedAgg,
          voExpiredAgg,
          recentMsgsSnap,
        ] = await Promise.all([
          getCountFromServer(collection(db, 'profiles')),
          getCountFromServer(query(collection(db, 'profiles'), where('status', '==', 'active'))),
          getCountFromServer(query(collection(db, 'profiles'), where('isOnline', '==', true))),
          getCountFromServer(collection(db, 'conversations')),
          getCountFromServer(collection(db, 'unsent_archive')),
          getCountFromServer(query(collection(db, 'view_once_records'), where('status', '==', 'opened'))),
          getCountFromServer(query(collection(db, 'view_once_records'), where('status', '==', 'unopened'))),
          getCountFromServer(query(collection(db, 'view_once_records'), where('status', '==', 'expired'))),
          getDocs(query(collectionGroup(db, 'messages'), orderBy('createdAt', 'desc'), limit(200))),
        ]);

        let messagesToday = 0;
        let imagesUploaded = 0;
        let videosUploaded = 0;
        const todayStr = new Date().toISOString().slice(0, 10);
        const byDay = new Map<string, { messages: number; media: number }>();

        recentMsgsSnap.forEach((docSnap) => {
          const d = docSnap.data();
          const day = tsToIso(d.createdAt).slice(0, 10);
          if (day === todayStr) messagesToday += 1;
          if (d.messageType === 'image') imagesUploaded += 1;
          if (d.messageType === 'video') videosUploaded += 1;
          const prev = byDay.get(day) || { messages: 0, media: 0 };
          prev.messages += 1;
          if (d.messageType === 'image' || d.messageType === 'video') prev.media += 1;
          byDay.set(day, prev);
        });

        const dailySeries = Array.from(byDay.entries())
          .sort(([a], [b]) => a.localeCompare(b))
          .slice(-7)
          .map(([day, counts]) => ({ day, ...counts }));

        return {
          stats: {
            totalUsers: totalUsersAgg.data().count,
            activeUsers: activeUsersAgg.data().count,
            onlineUsers: onlineUsersAgg.data().count,
            totalConversations: convsAgg.data().count,
            totalMessages: recentMsgsSnap.size,
            messagesToday,
            imagesUploaded,
            videosUploaded,
            unsentCount: unsentAgg.data().count,
            viewOnce: {
              opened: voOpenedAgg.data().count,
              unopened: voUnopenedAgg.data().count,
              expired: voExpiredAgg.data().count,
            },
          },
          dailySeries,
        };
      } catch (err) {
        handleFirestoreError(err, OperationType.LIST, 'admin/overview');
      }
    },

    async listUsers(q = ''): Promise<{ users: AdminUserRow[] }> {
      try {
        const snap = await getDocs(query(collection(db, 'profiles'), orderBy('createdAt', 'desc'), limit(100)));
        const needle = q.trim().toLowerCase();
        const users: AdminUserRow[] = [];
        snap.forEach((docSnap) => {
          const d = docSnap.data();
          if (
            !needle ||
            String(d.username || '').toLowerCase().includes(needle) ||
            String(d.displayName || '').toLowerCase().includes(needle)
          ) {
            users.push({
              id: d.uid,
              username: d.username,
              displayName: d.displayName,
              avatarUrl: d.avatarUrl ?? null,
              status: d.status,
              createdAt: tsToIso(d.createdAt),
              lastActiveAt: tsToIso(d.lastActiveAt),
              isOnline: Boolean(d.isOnline),
              messageCount: 0,
            });
          }
        });
        return { users };
      } catch (err) {
        handleFirestoreError(err, OperationType.LIST, 'profiles');
      }
    },

    async suspendUser(targetUid: string, reason: string, adminUsername: string) {
      try {
        await updateDoc(doc(db, 'profiles', targetUid), {
          status: 'suspended',
          isOnline: false,
          updatedAt: serverTimestamp(),
        });
        await this.logAudit(adminUsername, 'suspend_user', 'profile', targetUid, reason);
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, `profiles/${targetUid}`);
      }
    },

    async reactivateUser(targetUid: string, reason: string, adminUsername: string) {
      try {
        await updateDoc(doc(db, 'profiles', targetUid), {
          status: 'active',
          updatedAt: serverTimestamp(),
        });
        await this.logAudit(adminUsername, 'reactivate_user', 'profile', targetUid, reason);
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, `profiles/${targetUid}`);
      }
    },

    async deleteUser(targetUid: string, reason: string, adminUsername: string) {
      try {
        await updateDoc(doc(db, 'profiles', targetUid), {
          status: 'deleted',
          displayName: 'Deleted User',
          avatarUrl: null,
          isOnline: false,
          updatedAt: serverTimestamp(),
        });
        await this.logAudit(adminUsername, 'delete_user', 'profile', targetUid, reason);
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, `profiles/${targetUid}`);
      }
    },

    async getUserActivity(targetUid: string) {
      try {
        const [msgsSnap, auditSnap] = await Promise.all([
          getDocs(
            query(
              collectionGroup(db, 'messages'),
              where('senderId', '==', targetUid),
              orderBy('createdAt', 'desc'),
              limit(20)
            )
          ),
          getDocs(
            query(
              collection(db, 'admin_audit_logs'),
              where('targetId', '==', targetUid),
              orderBy('createdAt', 'desc'),
              limit(20)
            )
          ),
        ]);
        return {
          recentMessages: msgsSnap.docs.map((d) => ({
            id: d.id,
            message_type: d.data().messageType,
            is_view_once: d.data().isViewOnce,
            is_unsent: d.data().isUnsent,
            created_at: tsToIso(d.data().createdAt),
          })),
          auditLogs: auditSnap.docs.map((d) => ({
            id: d.id,
            action: d.data().action,
            reason: d.data().reason,
            created_at: tsToIso(d.data().createdAt),
          })),
        };
      } catch (err) {
        handleFirestoreError(err, OperationType.LIST, 'admin/user-activity');
      }
    },

    async listConversations(q = '') {
      try {
        const [convsSnap, profilesSnap] = await Promise.all([
          getDocs(query(collection(db, 'conversations'), orderBy('lastMessageAt', 'desc'), limit(50))),
          getDocs(query(collection(db, 'profiles'), limit(200))),
        ]);
        const pMap = new Map<string, { id: string; username: string; displayName: string }>();
        profilesSnap.forEach((p) => {
          const d = p.data();
          pMap.set(d.uid, { id: d.uid, username: d.username, displayName: d.displayName });
        });
        const needle = q.trim().toLowerCase();
        const list: any[] = [];
        convsSnap.forEach((c) => {
          const d = c.data();
          const participants = (d.participantIds as string[]).map(
            (id) => pMap.get(id) || { id, username: id.slice(0, 8), displayName: 'User' }
          );
          const matches =
            !needle ||
            participants.some(
              (p) => p.username.toLowerCase().includes(needle) || p.displayName.toLowerCase().includes(needle)
            );
          if (matches) {
            list.push({
              id: c.id,
              lastMessageAt: tsToIso(d.lastMessageAt),
              lastMessagePreview: d.lastMessagePreview ?? null,
              createdAt: tsToIso(d.createdAt),
              participants,
            });
          }
        });
        return { conversations: list };
      } catch (err) {
        handleFirestoreError(err, OperationType.LIST, 'conversations');
      }
    },

    async inspectConversation(
      convId: string,
      payload: { reason: string; type?: string; search?: string; date?: string; adminUsername: string }
    ) {
      try {
        await this.logAudit(payload.adminUsername, 'inspect_conversation', 'conversation', convId, payload.reason);
        const [convSnap, msgsSnap, profilesSnap, unsentSnap] = await Promise.all([
          getDoc(doc(db, 'conversations', convId)),
          getDocs(query(collection(db, 'conversations', convId, 'messages'), orderBy('createdAt', 'asc'), limit(150))),
          getDocs(query(collection(db, 'profiles'), limit(200))),
          getDocs(query(collection(db, 'unsent_archive'), where('conversationId', '==', convId), limit(100))),
        ]);
        const pMap = new Map<string, string>();
        profilesSnap.forEach((p) => pMap.set(p.data().uid, p.data().username));

        const unsentBodyMap = new Map<string, { body: string | null; mediaId: string | null }>();
        unsentSnap.forEach((u) => {
          unsentBodyMap.set(u.id, { body: u.data().originalBody ?? null, mediaId: u.data().originalMediaId ?? null });
        });

        const messages: any[] = [];
        for (const docSnap of msgsSnap.docs) {
          const m = docSnap.data();
          const archived = unsentBodyMap.get(m.id);
          const body = m.isUnsent ? archived?.body ?? null : m.body ?? null;
          const mediaId = m.isUnsent ? archived?.mediaId ?? null : m.mediaId ?? null;
          const createdIso = tsToIso(m.createdAt);

          if (payload.type && m.messageType !== payload.type) continue;
          if (payload.date && !createdIso.startsWith(payload.date)) continue;
          if (payload.search && !String(body || '').toLowerCase().includes(payload.search.toLowerCase())) continue;

          let mediaUrl: string | null = null;
          if (mediaId) {
            try {
              const signed = await loadMediaAssetObjectUrl(mediaId);
              mediaUrl = signed.signedUrl;
            } catch {
              mediaUrl = null;
            }
          }

          messages.push({
            id: m.id,
            senderId: m.senderId,
            senderUsername: pMap.get(m.senderId) || m.senderId.slice(0, 8),
            messageType: m.messageType,
            body,
            isViewOnce: Boolean(m.isViewOnce),
            isUnsent: Boolean(m.isUnsent),
            createdAt: createdIso,
            mediaUrl,
          });
        }

        return {
          participants: convSnap.exists() ? convSnap.data().participantIds : [],
          messages,
        };
      } catch (err) {
        handleFirestoreError(err, OperationType.LIST, `conversations/${convId}/messages`);
      }
    },

    async listMessages(q = '', typeFilter = '') {
      try {
        const [msgsSnap, profilesSnap] = await Promise.all([
          getDocs(query(collectionGroup(db, 'messages'), orderBy('createdAt', 'desc'), limit(100))),
          getDocs(query(collection(db, 'profiles'), limit(200))),
        ]);
        const pMap = new Map<string, string>();
        profilesSnap.forEach((p) => pMap.set(p.data().uid, p.data().username));
        const needle = q.trim().toLowerCase();

        const messages: any[] = [];
        msgsSnap.forEach((docSnap) => {
          const d = docSnap.data();
          const senderUsername = pMap.get(d.senderId) || d.senderId;
          if (typeFilter && d.messageType !== typeFilter) return;
          if (
            needle &&
            !String(d.body || '').toLowerCase().includes(needle) &&
            !senderUsername.toLowerCase().includes(needle)
          ) {
            return;
          }
          messages.push({
            id: d.id,
            conversation_id: d.conversationId,
            sender_username: senderUsername,
            message_type: d.messageType,
            body: d.body,
            is_view_once: d.isViewOnce,
            is_unsent: d.isUnsent,
            created_at: tsToIso(d.createdAt),
          });
        });
        return { messages };
      } catch (err) {
        handleFirestoreError(err, OperationType.LIST, 'messages');
      }
    },

    async listUnsent(): Promise<{ records: UnsentArchiveRow[] }> {
      try {
        const [snap, profilesSnap] = await Promise.all([
          getDocs(query(collection(db, 'unsent_archive'), orderBy('unsentAt', 'desc'), limit(100))),
          getDocs(query(collection(db, 'profiles'), limit(200))),
        ]);
        const pMap = new Map<string, string>();
        profilesSnap.forEach((p) => pMap.set(p.data().uid, p.data().username));
        return {
          records: snap.docs.map((docSnap) => {
            const d = docSnap.data();
            return {
              id: docSnap.id,
              original_message_id: d.originalMessageId,
              conversation_id: d.conversationId,
              message_type: d.messageType,
              original_created_at: tsToIso(d.originalCreatedAt),
              unsent_at: tsToIso(d.unsentAt),
              original_mime_type: d.originalMimeType ?? null,
              original_body: d.originalBody ?? null,
              original_media_id: d.originalMediaId ?? null,
              sender_username: pMap.get(d.senderId) || d.senderId,
              recipient_username: pMap.get(d.recipientId) || d.recipientId,
              actor_username: pMap.get(d.unsendActorId) || d.unsendActorId,
            };
          }),
        };
      } catch (err) {
        handleFirestoreError(err, OperationType.LIST, 'unsent_archive');
      }
    },

    async inspectUnsent(record: UnsentArchiveRow, reason: string, adminUsername: string) {
      try {
        await this.logAudit(adminUsername, 'inspect_unsent_message', 'unsent_archive', record.id, reason);
        let signedUrl: string | null = null;
        if (record.original_media_id) {
          const signed = await loadMediaAssetObjectUrl(record.original_media_id);
          signedUrl = signed.signedUrl;
        }
        return {
          originalBody: record.original_body,
          originalMimeType: record.original_mime_type,
          signedUrl,
        };
      } catch (err) {
        handleFirestoreError(err, OperationType.GET, `unsent_archive/${record.id}`);
      }
    },

    async listViewOnce(): Promise<{ records: ViewOnceAdminRow[] }> {
      try {
        const [snap, profilesSnap] = await Promise.all([
          getDocs(query(collection(db, 'view_once_records'), orderBy('createdAt', 'desc'), limit(100))),
          getDocs(query(collection(db, 'profiles'), limit(200))),
        ]);
        const pMap = new Map<string, string>();
        profilesSnap.forEach((p) => pMap.set(p.data().uid, p.data().username));
        return {
          records: snap.docs.map((docSnap) => {
            const d = docSnap.data();
            return {
              message_id: d.messageId,
              conversation_id: d.conversationId,
              sender_id: d.senderId,
              recipient_id: d.recipientId,
              media_kind: d.mediaKind,
              status: d.status,
              first_opened_at: d.firstOpenedAt ? tsToIso(d.firstOpenedAt) : null,
              expires_at: tsToIso(d.expiresAt),
              created_at: tsToIso(d.createdAt),
              sender_username: pMap.get(d.senderId) || d.senderId,
              recipient_username: pMap.get(d.recipientId) || d.recipientId,
            };
          }),
        };
      } catch (err) {
        handleFirestoreError(err, OperationType.LIST, 'view_once_records');
      }
    },

    async inspectViewOnce(vo: ViewOnceAdminRow, reason: string, adminUsername: string) {
      try {
        await this.logAudit(adminUsername, 'inspect_view_once_media', 'view_once_records', vo.message_id, reason);
        const msgSnap = await getDoc(doc(db, 'conversations', vo.conversation_id, 'messages', vo.message_id));
        const msgData = msgSnap.exists() ? msgSnap.data() : null;
        const mediaId = msgData?.mediaId ?? null;
        if (!mediaId) throw new Error('Media has been unsent or removed');
        const signed = await loadMediaAssetObjectUrl(mediaId);
        return {
          signedUrl: signed.signedUrl,
          mimeType: msgData?.mimeType || 'image/webp',
          mediaKind: vo.media_kind,
        };
      } catch (err) {
        handleFirestoreError(err, OperationType.GET, `view_once_records/${vo.message_id}`);
      }
    },

    async listMedia() {
      try {
        const [msgsSnap, profilesSnap] = await Promise.all([
          getDocs(
            query(
              collectionGroup(db, 'messages'),
              where('messageType', 'in', ['image', 'video']),
              orderBy('createdAt', 'desc'),
              limit(40)
            )
          ),
          getDocs(query(collection(db, 'profiles'), limit(200))),
        ]);
        const pMap = new Map<string, string>();
        profilesSnap.forEach((p) => pMap.set(p.data().uid, p.data().username));

        const items: any[] = [];
        for (const docSnap of msgsSnap.docs) {
          const d = docSnap.data();
          let previewUrl: string | null = null;
          if (!d.isViewOnce && !d.isUnsent && d.mediaId) {
            try {
              const signed = await loadMediaAssetObjectUrl(d.mediaId);
              previewUrl = signed.signedUrl;
            } catch {
              previewUrl = null;
            }
          }
          items.push({
            id: d.id,
            uploader_username: pMap.get(d.senderId) || d.senderId,
            mime_type: d.mimeType || d.messageType,
            media_kind: d.mediaKind || d.messageType,
            byte_size: d.byteSize || 0,
            isViewOnce: Boolean(d.isViewOnce),
            isUnsent: Boolean(d.isUnsent),
            previewUrl,
          });
        }
        return { items };
      } catch (err) {
        handleFirestoreError(err, OperationType.LIST, 'media');
      }
    },

    async listReports() {
      try {
        const [snap, profilesSnap] = await Promise.all([
          getDocs(query(collection(db, 'reports'), orderBy('createdAt', 'desc'), limit(100))),
          getDocs(query(collection(db, 'profiles'), limit(200))),
        ]);
        const pMap = new Map<string, string>();
        profilesSnap.forEach((p) => pMap.set(p.data().uid, p.data().username));
        return {
          reports: snap.docs.map((docSnap) => {
            const d = docSnap.data();
            return {
              id: docSnap.id,
              reporter_username: pMap.get(d.reporterId) || d.reporterId,
              reported_username: pMap.get(d.reportedUserId) || d.reportedUserId,
              reason: d.reason,
              status: d.status,
              created_at: tsToIso(d.createdAt),
            };
          }),
        };
      } catch (err) {
        handleFirestoreError(err, OperationType.LIST, 'reports');
      }
    },

    async updateReportStatus(reportId: string, status: string, reason: string, adminUsername: string) {
      const uid = auth.currentUser?.uid;
      if (!uid) throw new Error('Authentication required');
      try {
        await updateDoc(doc(db, 'reports', reportId), {
          status,
          reviewedBy: uid,
          updatedAt: serverTimestamp(),
        });
        await this.logAudit(adminUsername, 'update_report_status', 'reports', reportId, reason, { status });
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, `reports/${reportId}`);
      }
    },

    async listAuditLogs(): Promise<{ logs: AuditLogRow[] }> {
      try {
        const snap = await getDocs(query(collection(db, 'admin_audit_logs'), orderBy('createdAt', 'desc'), limit(150)));
        return {
          logs: snap.docs.map((docSnap) => {
            const d = docSnap.data();
            return {
              id: docSnap.id,
              admin_id: d.adminId,
              admin_username: d.adminUsername,
              action: d.action,
              target_type: d.targetType,
              target_id: d.targetId,
              reason: d.reason,
              created_at: tsToIso(d.createdAt),
            };
          }),
        };
      } catch (err) {
        handleFirestoreError(err, OperationType.LIST, 'admin_audit_logs');
      }
    },

    async getSettings(): Promise<{ settings: AppSettingsData }> {
      try {
        const snap = await getDoc(doc(db, 'app_settings', 'global'));
        if (!snap.exists()) {
          return {
            settings: {
              viewOnceRetentionHours: 72,
              maxUploadMb: 20,
              allowRegistration: true,
            },
          };
        }
        const d = snap.data();
        return {
          settings: {
            viewOnceRetentionHours: Number(d.viewOnceRetentionHours ?? 72),
            maxUploadMb: Number(d.maxUploadMb ?? 20),
            allowRegistration: Boolean(d.allowRegistration ?? true),
          },
        };
      } catch (err) {
        handleFirestoreError(err, OperationType.GET, 'app_settings/global');
      }
    },

    async updateSettings(payload: AppSettingsData & { reason: string; adminUsername: string }) {
      const uid = auth.currentUser?.uid;
      if (!uid) throw new Error('Authentication required');
      try {
        await setDoc(doc(db, 'app_settings', 'global'), {
          viewOnceRetentionHours: Math.round(payload.viewOnceRetentionHours),
          maxUploadMb: Math.round(payload.maxUploadMb),
          allowRegistration: payload.allowRegistration,
          updatedBy: uid,
          updatedAt: serverTimestamp(),
        });
        await this.logAudit(payload.adminUsername, 'update_settings', 'app_settings', 'global', payload.reason);
      } catch (err) {
        handleFirestoreError(err, OperationType.WRITE, 'app_settings/global');
      }
    },
  },
};
