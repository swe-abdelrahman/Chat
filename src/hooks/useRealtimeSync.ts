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
import {
  initNotificationAudioUnlock,
  playMessagePing,
  showBrowserNotification,
  triggerNotificationVibration,
} from '../lib/notifications';
import { useAppStore } from '../store/useAppStore';
import type { ConversationSummary, GroupInviteItem, MessageItem, PeerUser } from '../types/inbox';

export function useRealtimeSync() {
  const authReady = useAppStore((s) => s.authReady);
  const user = useAppStore((s) => s.user);
  const activeConversationId = useAppStore((s) => s.activeConversationId);
  const msgLimit = useAppStore((s) => (s.activeConversationId ? s.messageLimits[s.activeConversationId] || 30 : 30));

  const setAuthReady = useAppStore((s) => s.setAuthReady);
  const setSession = useAppStore((s) => s.setSession);
  const setPendingGoogleOnboarding = useAppStore((s) => s.setPendingGoogleOnboarding);
  const setConversations = useAppStore((s) => s.setConversations);
  const setGroupInvites = useAppStore((s) => s.setGroupInvites);
  const setConversationMessages = useAppStore((s) => s.setConversationMessages);
  const setPresence = useAppStore((s) => s.setPresence);
  const setTyping = useAppStore((s) => s.setTyping);
  const setActiveConversationId = useAppStore((s) => s.setActiveConversationId);
  const clearSession = useAppStore((s) => s.clearSession);
  const addToast = useAppStore((s) => s.addToast);
  const addHeadsUpAlert = useAppStore((s) => s.addHeadsUpAlert);

  const peerCacheRef = useRef<Map<string, PeerUser>>(new Map());
  const typingCooldownRef = useRef<number>(0);
  const seenInviteIdsRef = useRef<Set<string>>(new Set());
  const invitesBootedRef = useRef(false);
  const convBootedRef = useRef(false);
  const prevConvStateRef = useRef<Map<string, { unreadCount: number; lastMessageAt: string }>>(new Map());

  // 0. Handle notification click navigation (from Service Worker message or ?conv= query param)
  useEffect(() => {
    try {
      const params = new URLSearchParams(window.location.search);
      const convParam = params.get('conv');
      if (convParam) {
        setActiveConversationId(convParam);
        params.delete('conv');
        const nextUrl = `${window.location.pathname}${params.toString() ? `?${params.toString()}` : ''}`;
        window.history.replaceState({}, '', nextUrl);
      }
    } catch {
      // ignore URL errors
    }

    if (!('serviceWorker' in navigator)) return;
    const handleSwMessage = (event: MessageEvent) => {
      if (event.data?.type === 'OPEN_CONVERSATION' && typeof event.data.conversationId === 'string') {
        setActiveConversationId(event.data.conversationId);
      }
    };
    navigator.serviceWorker.addEventListener('message', handleSwMessage);
    return () => {
      navigator.serviceWorker.removeEventListener('message', handleSwMessage);
    };
  }, [setActiveConversationId]);

  useEffect(() => {
    return initNotificationAudioUnlock();
  }, []);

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
          const emailPrefix = fbUser.email && !fbUser.email.endsWith('@users.inbox.local')
            ? fbUser.email.split('@')[0]
            : undefined;
          setPendingGoogleOnboarding({
            uid: fbUser.uid,
            email: fbUser.email || '',
            suggestedDisplayName: fbUser.displayName || emailPrefix || 'User',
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
          const pIds = (data.participantIds as string[]) || [];
          for (const pid of pIds) {
            if (pid && pid !== myUid && !peerCacheRef.current.has(pid)) {
              missingPeerIds.add(pid);
            }
            if (pid && pid !== myUid && data.typingUsers) {
              setTyping(d.id, pid, Boolean(data.typingUsers[pid]));
            }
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

        const selfPeer: PeerUser = {
          id: user.id,
          username: user.username,
          displayName: user.displayName,
          avatarUrl: user.avatarUrl,
          status: user.status,
          isOnline: true,
          lastSeenAt: new Date().toISOString(),
        };

        const list: ConversationSummary[] = docs.map((docSnap) => {
          const d = docSnap.data();
          const pIds = (d.participantIds as string[]) || [];
          const convType: 'direct' | 'group' = d.type === 'group' ? 'group' : 'direct';
          const otherIds = pIds.filter((id) => id !== myUid);
          const participants: PeerUser[] = pIds.map((pid) => {
            if (pid === myUid) return selfPeer;
            return (
              peerCacheRef.current.get(pid) || {
                id: pid,
                username: 'user',
                displayName: 'INBOX User',
                avatarUrl: null,
                isOnline: false,
                lastSeenAt: new Date().toISOString(),
              }
            );
          });
          const primaryOtherId = otherIds[0] || myUid;
          const peer =
            primaryOtherId === myUid
              ? selfPeer
              : peerCacheRef.current.get(primaryOtherId) || {
                  id: primaryOtherId,
                  username: 'user',
                  displayName: convType === 'group' ? d.title || 'Group' : 'INBOX User',
                  avatarUrl: null,
                  isOnline: false,
                  lastSeenAt: new Date().toISOString(),
                };
          return {
            id: docSnap.id,
            type: convType,
            title: d.title ?? null,
            createdBy: d.createdBy ?? myUid,
            participants,
            lastMessageAt: tsToIso(d.lastMessageAt),
            lastMessagePreview: d.lastMessagePreview ?? null,
            unreadCount: Number(d.unreadCounts?.[myUid] ?? 0),
            peer,
          };
        });

        setConversations(list);

        // Trigger real-time browser notifications for newly arrived unread messages
        if (!convBootedRef.current) {
          const initMap = new Map<string, { unreadCount: number; lastMessageAt: string }>();
          for (const c of list) {
            initMap.set(c.id, { unreadCount: c.unreadCount, lastMessageAt: c.lastMessageAt });
          }
          prevConvStateRef.current = initMap;
          convBootedRef.current = true;
        } else {
          const currentActiveId = useAppStore.getState().activeConversationId;
          const isTabFocused =
            typeof document !== 'undefined' &&
            document.visibilityState === 'visible' &&
            document.hasFocus();

          const nextMap = new Map<string, { unreadCount: number; lastMessageAt: string }>();
          for (const c of list) {
            const prev = prevConvStateRef.current.get(c.id);
            nextMap.set(c.id, { unreadCount: c.unreadCount, lastMessageAt: c.lastMessageAt });

            const unreadIncreased = prev
              ? c.unreadCount > prev.unreadCount
              : c.unreadCount > 0;

            const currentMode = useAppStore.getState().activeMode;
            const isViewingThisChat = isTabFocused && currentMode === 'chat' && c.id === currentActiveId;

            if (unreadIncreased && !isViewingThisChat) {
              const title = c.type === 'group' ? (c.title || 'Group Chat') : c.peer.displayName;
              const body = c.lastMessagePreview || 'Sent you a message';
              playMessagePing();
              triggerNotificationVibration();
              addHeadsUpAlert({
                title,
                body,
                conversationId: c.id,
                avatarUrl: c.type === 'group' ? undefined : c.peer.avatarUrl,
                isGroup: c.type === 'group',
              });
              void showBrowserNotification({
                title,
                body,
                tag: `conv-${c.id}-${Date.now()}`,
                conversationId: c.id,
                onSelectConversation: setActiveConversationId,
              });
            }
          }
          prevConvStateRef.current = nextMap;
        }
      },
      (err) => {
        handleFirestoreError(err, OperationType.LIST, 'conversations');
      }
    );

    return () => {
      unsub();
      convBootedRef.current = false;
      prevConvStateRef.current.clear();
    };
  }, [authReady, user?.id]);

  // 4b. Live Group Invites Listener
  useEffect(() => {
    if (!authReady || !user?.id) {
      invitesBootedRef.current = false;
      seenInviteIdsRef.current.clear();
      return;
    }
    const myUid = user.id;
    const invQuery = query(
      collection(db, 'group_invites'),
      where('inviteeId', '==', myUid),
      where('status', '==', 'pending'),
      limit(30)
    );

    const unsub = onSnapshot(
      invQuery,
      (snapshot) => {
        const items: GroupInviteItem[] = snapshot.docs
          .map((docSnap) => {
            const d = docSnap.data();
            return {
              id: docSnap.id,
              conversationId: d.conversationId,
              groupTitle: d.groupTitle,
              inviterId: d.inviterId,
              inviterUsername: d.inviterUsername || 'user',
              inviterDisplayName: d.inviterDisplayName || 'INBOX User',
              inviteeId: d.inviteeId,
              status: d.status,
              createdAt: tsToIso(d.createdAt),
            };
          })
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

        if (invitesBootedRef.current) {
          for (const inv of items) {
            if (!seenInviteIdsRef.current.has(inv.id)) {
              playMessagePing();
              triggerNotificationVibration();
              addHeadsUpAlert({
                title: `Group Invite · ${inv.groupTitle}`,
                body: `${inv.inviterDisplayName} (@${inv.inviterUsername}) invited you to join`,
                isGroup: true,
              });
              void showBrowserNotification({
                title: 'Group Invitation',
                body: `${inv.inviterDisplayName} invited you to "${inv.groupTitle}"`,
                tag: `invite-${inv.id}`,
              });
            }
          }
        }
        seenInviteIdsRef.current = new Set(items.map((i) => i.id));
        invitesBootedRef.current = true;
        setGroupInvites(items);
      },
      (err) => {
        handleFirestoreError(err, OperationType.LIST, 'group_invites');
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
                replyTo: d.replyTo
                  ? {
                      messageId: String(d.replyTo.messageId || ''),
                      senderId: String(d.replyTo.senderId || ''),
                      senderName: String(d.replyTo.senderName || 'User'),
                      messageType: d.replyTo.messageType || 'text',
                      preview: String(d.replyTo.preview || ''),
                    }
                  : null,
              };
            })
            .reverse();

        setConversationMessages(convId, items, snapshot.docs.length >= msgLimit);

        // Mark incoming unread messages read when viewing conversation
        const hasUnread = items.some(
          (m) =>
            (m.recipientId === myUid || (m.recipientId === 'group' && m.senderId !== myUid)) &&
            m.receiptStatus !== 'read'
        );
        if (hasUnread) {
          void inboxApi.markConversationRead(convId, items);
        }
      },
      (err) => {
        handleFirestoreError(err, OperationType.LIST, `conversations/${convId}/messages`);
      }
    );

    const activeConv = useAppStore.getState().conversations.find((c) => c.id === convId);
    const isDirect = !activeConv || activeConv.type === 'direct';
    const peerId = isDirect ? activeConv?.peer?.id : undefined;
    let unsubPeer: (() => void) | undefined;
    if (peerId && peerId !== myUid) {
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
