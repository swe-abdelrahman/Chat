import { useCallback, useEffect, useRef } from 'react';
import { onAuthStateChanged, signOut } from 'firebase/auth';
import {
  collection,
  doc,
  getDoc,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  updateDoc,
  where,
} from 'firebase/firestore';
import { OperationType, auth, db, handleFirestoreError } from '../lib/firebase';
import { checkIsAdmin, fetchUserProfile, inboxApi, isRegistrationInFlight, tsToIso } from '../lib/api';
import { useAppStore } from '../store/useAppStore';
import type { ConversationSummary, MessageItem, PeerUser } from '../types/inbox';

export function useRealtimeSync() {
  const authReady = useAppStore((s) => s.authReady);
  const user = useAppStore((s) => s.user);
  const activeConversationId = useAppStore((s) => s.activeConversationId);
  const msgLimit = useAppStore((s) => (s.activeConversationId ? s.messageLimits[s.activeConversationId] || 30 : 30));

  const setAuthReady = useAppStore((s) => s.setAuthReady);
  const setSession = useAppStore((s) => s.setSession);
  const setPendingGoogleOnboarding = useAppStore((s) => s.setPendingGoogleOnboarding);
  const setConversations = useAppStore((s) => s.setConversations);
  const setConversationMessages = useAppStore((s) => s.setConversationMessages);
  const setPresence = useAppStore((s) => s.setPresence);
  const setTyping = useAppStore((s) => s.setTyping);
  const clearSession = useAppStore((s) => s.clearSession);
  const addToast = useAppStore((s) => s.addToast);

  const peerCacheRef = useRef<Map<string, PeerUser>>(new Map());
  const typingCooldownRef = useRef<number>(0);

  // 1. Auth Readiness Gate
  useEffect(() => {
    const unsub = onAuthStateChanged(auth, async (fbUser) => {
      if (isRegistrationInFlight()) {
        return;
      }

      if (!fbUser) {
        clearSession();
        setAuthReady(true);
        return;
      }

      try {
        const profile = await fetchUserProfile(fbUser.uid);
        if (!profile) {
          setPendingGoogleOnboarding({
            uid: fbUser.uid,
            email: fbUser.email || '',
            suggestedDisplayName: fbUser.displayName || fbUser.email?.split('@')[0] || 'User',
            photoUrl: fbUser.photoURL ?? null,
          });
          setAuthReady(true);
          return;
        }

        if (profile.status !== 'active') {
          await signOut(auth);
          clearSession();
          addToast({ title: 'This account is currently unavailable.', variant: 'error' });
          setAuthReady(true);
          return;
        }

        const isAdmin = await checkIsAdmin(fbUser);
        setSession({
          user: profile,
          isAdmin,
          promptAdminChoice: isAdmin,
        });

        // Mark online once on sign-in
        updateDoc(doc(db, 'profiles', fbUser.uid), {
          isOnline: true,
          lastActiveAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }).catch(() => {});
      } catch {
        clearSession();
      } finally {
        setAuthReady(true);
      }
    });

    return unsub;
  }, []);

  // 2. Presence cleanup on unload / visibility change
  useEffect(() => {
    if (!authReady || !user?.id) return;
    const uid = user.id;

    const handleVisibility = () => {
      const online = document.visibilityState === 'visible';
      updateDoc(doc(db, 'profiles', uid), {
        isOnline: online,
        lastActiveAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      }).catch(() => {});
    };

    const handleBeforeUnload = () => {
      updateDoc(doc(db, 'profiles', uid), {
        isOnline: false,
        lastActiveAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      }).catch(() => {});
    };

    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('beforeunload', handleBeforeUnload);
    };
  }, [authReady, user?.id]);

  // 3. Watch own profile status (immediate session revocation if suspended)
  useEffect(() => {
    if (!authReady || !user?.id) return;
    const uid = user.id;
    const unsub = onSnapshot(
      doc(db, 'profiles', uid),
      (snap) => {
        if (!snap.exists()) return;
        const d = snap.data();
        if (d.status !== 'active') {
          signOut(auth).catch(() => {});
          clearSession();
        }
      },
      (err) => {
        handleFirestoreError(err, OperationType.GET, `profiles/${uid}`);
      }
    );
    return unsub;
  }, [authReady, user?.id]);

  // 4. Live Conversations List Listener
  useEffect(() => {
    if (!authReady || !user?.id) return;
    const myUid = user.id;
    const q = query(
      collection(db, 'conversations'),
      where('participantIds', 'array-contains', myUid),
      orderBy('lastMessageAt', 'desc'),
      limit(40)
    );

    const unsub = onSnapshot(
      q,
      async (snapshot) => {
        const docs = snapshot.docs;
        const missingPeerIds = new Set<string>();

        for (const d of docs) {
          const data = d.data();
          const peerId = (data.participantIds as string[]).find((id) => id !== myUid);
          if (peerId && !peerCacheRef.current.has(peerId)) {
            missingPeerIds.add(peerId);
          }
          if (peerId && data.typingUsers) {
            setTyping(d.id, peerId, Boolean(data.typingUsers[peerId]));
          }
        }

        await Promise.all(
          Array.from(missingPeerIds).map(async (peerId) => {
            try {
              const pSnap = await getDoc(doc(db, 'profiles', peerId));
              if (pSnap.exists()) {
                const pd = pSnap.data();
                const peerObj: PeerUser = {
                  id: pd.uid,
                  username: pd.username,
                  displayName: pd.displayName,
                  avatarUrl: pd.avatarUrl ?? null,
                  status: pd.status,
                  isOnline: Boolean(pd.isOnline),
                  lastSeenAt: tsToIso(pd.lastActiveAt),
                };
                peerCacheRef.current.set(peerId, peerObj);
                setPresence(peerId, peerObj.isOnline, peerObj.lastSeenAt);
              }
            } catch {
              // ignore unavailable peer
            }
          })
        );

        const list: ConversationSummary[] = docs.map((docSnap) => {
          const d = docSnap.data();
          const peerId = (d.participantIds as string[]).find((id) => id !== myUid) || '';
          const peer = peerCacheRef.current.get(peerId) || {
            id: peerId,
            username: 'user',
            displayName: 'INBOX User',
            avatarUrl: null,
            isOnline: false,
            lastSeenAt: new Date().toISOString(),
          };
          return {
            id: docSnap.id,
            lastMessageAt: tsToIso(d.lastMessageAt),
            lastMessagePreview: d.lastMessagePreview ?? null,
            unreadCount: Number(d.unreadCounts?.[myUid] ?? 0),
            peer,
          };
        });

        setConversations(list);
      },
      (err) => {
        handleFirestoreError(err, OperationType.LIST, 'conversations');
      }
    );

    return unsub;
  }, [authReady, user?.id]);

  // 5. Active Conversation Messages & Peer Presence Live Listeners
  useEffect(() => {
    if (!authReady || !user?.id || !activeConversationId) return;
    const myUid = user.id;
    const convId = activeConversationId;

    const msgQuery = query(
      collection(db, 'conversations', convId, 'messages'),
      where('isUnsent', '==', false),
      orderBy('createdAt', 'desc'),
      limit(msgLimit)
    );

    const unsubMsgs = onSnapshot(
      msgQuery,
      (snapshot) => {
        const items: MessageItem[] = snapshot.docs
          .map((docSnap) => {
            const d = docSnap.data();
            return {
              id: d.id,
              conversationId: d.conversationId,
              senderId: d.senderId,
              recipientId: d.recipientId,
              messageType: d.messageType,
              body: d.body ?? null,
              isViewOnce: Boolean(d.isViewOnce),
              createdAt: tsToIso(d.createdAt),
              receiptStatus: d.receiptStatus || 'sent',
              media: d.mediaId
                ? {
                    id: d.mediaId,
                    mimeType: d.mimeType || 'image/webp',
                    mediaKind: d.mediaKind || (d.messageType === 'video' ? 'video' : 'image'),
                    byteSize: Number(d.byteSize || 0),
                  }
                : null,
              viewOnce: d.isViewOnce
                ? {
                    status: d.viewOnceStatus || 'unopened',
                    firstOpenedAt: d.firstOpenedAt ? tsToIso(d.firstOpenedAt) : null,
                    expiresAt: d.expiresAt ? tsToIso(d.expiresAt) : null,
                  }
                : null,
            };
          })
          .reverse();

        setConversationMessages(convId, items, snapshot.docs.length >= msgLimit);

        // Mark incoming unread messages read when viewing conversation
        const hasUnread = items.some((m) => m.recipientId === myUid && m.receiptStatus !== 'read');
        if (hasUnread) {
          void inboxApi.markConversationRead(convId, items);
        }
      },
      (err) => {
        handleFirestoreError(err, OperationType.LIST, `conversations/${convId}/messages`);
      }
    );

    const peerId = convId.split('_').find((id) => id !== myUid);
    let unsubPeer: (() => void) | undefined;
    if (peerId) {
      unsubPeer = onSnapshot(
        doc(db, 'profiles', peerId),
        (snap) => {
          if (!snap.exists()) return;
          const pd = snap.data();
          const lastSeen = tsToIso(pd.lastActiveAt);
          setPresence(peerId, Boolean(pd.isOnline), lastSeen);
          peerCacheRef.current.set(peerId, {
            id: pd.uid,
            username: pd.username,
            displayName: pd.displayName,
            avatarUrl: pd.avatarUrl ?? null,
            status: pd.status,
            isOnline: Boolean(pd.isOnline),
            lastSeenAt: lastSeen,
          });
        },
        () => {}
      );
    }

    return () => {
      unsubMsgs();
      if (unsubPeer) unsubPeer();
    };
  }, [authReady, user?.id, activeConversationId, msgLimit]);

  const sendTyping = useCallback((conversationId: string, isTyping: boolean) => {
    const now = Date.now();
    if (isTyping && now - typingCooldownRef.current < 1200) return;
    typingCooldownRef.current = now;
    void inboxApi.setTypingStatus(conversationId, isTyping);
  }, []);

  return { sendTyping };
}
