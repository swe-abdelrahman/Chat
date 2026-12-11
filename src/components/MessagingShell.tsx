import { useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AnimatePresence, motion } from 'motion/react';
import {
  Bell,
  BellOff,
  BellRing,
  Camera,
  Check,
  Loader2,
  LogOut,
  MessageSquare,
  Moon,
  Plus,
  Search,
  ShieldCheck,
  Sun,
  User as UserIcon,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import { useNotifications } from '../hooks/useNotifications';
import { formatUserError, inboxApi, uploadAvatarFile } from '../lib/api';
import { playMessagePing, triggerNotificationVibration } from '../lib/notifications';
import { useAppStore } from '../store/useAppStore';
import type { ConversationSummary, GroupInviteItem, PeerUser } from '../types/inbox';
import { Avatar } from './Avatar';
import { ChatView } from './ChatView';
import { PWAInstallButton } from './PWAInstallButton';

interface MessagingShellProps {
  sendTyping: (conversationId: string, isTyping: boolean) => void;
}

type SidebarTab = 'chats' | 'people' | 'profile';

function formatShortTime(iso: string): string {
  try {
    const d = new Date(iso);
    const now = new Date();
    if (d.toDateString() === now.toDateString()) {
      return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    }
    return d.toLocaleDateString([], { month: 'short', day: 'numeric' });
  } catch {
    return '';
  }
}

export function MessagingShell({ sendTyping }: MessagingShellProps) {
  const user = useAppStore((s) => s.user)!;
  const isAdmin = useAppStore((s) => s.isAdmin);
  const setActiveMode = useAppStore((s) => s.setActiveMode);
  const conversations = useAppStore((s) => s.conversations);
  const groupInvites = useAppStore((s) => s.groupInvites);
  const activeConversationId = useAppStore((s) => s.activeConversationId);
  const setActiveConversationId = useAppStore((s) => s.setActiveConversationId);
  const theme = useAppStore((s) => s.theme);
  const toggleTheme = useAppStore((s) => s.toggleTheme);
  const onlineMap = useAppStore((s) => s.onlineMap);
  const typingMap = useAppStore((s) => s.typingMap);
  const updateUser = useAppStore((s) => s.updateUser);
  const clearSession = useAppStore((s) => s.clearSession);
  const addToast = useAppStore((s) => s.addToast);
  const addHeadsUpAlert = useAppStore((s) => s.addHeadsUpAlert);

  const queryClient = useQueryClient();

  const [tab, setTab] = useState<SidebarTab>('chats');
  const [chatFilter, setChatFilter] = useState('');
  const [userQuery, setUserQuery] = useState('');
  const [displayNameDraft, setDisplayNameDraft] = useState(user.displayName);
  const [savingProfile, setSavingProfile] = useState(false);
  const [uploadingAvatar, setUploadingAvatar] = useState(false);

  // Create Group modal state
  const [createGroupOpen, setCreateGroupOpen] = useState(false);
  const [groupTitle, setGroupTitle] = useState('');
  const [groupSearch, setGroupSearch] = useState('');
  const [selectedMemberIds, setSelectedMemberIds] = useState<string[]>([]);
  const [creatingGroup, setCreatingGroup] = useState(false);
  const [handlingInviteId, setHandlingInviteId] = useState<string | null>(null);

  const avatarInputRef = useRef<HTMLInputElement | null>(null);
  const {
    supported: notifSupported,
    permission: notifPermission,
    enabled: notifEnabled,
    bannerDismissed: notifBannerDismissed,
    requestAndEnable: requestNotifs,
    toggleEnabled: toggleNotifs,
    dismissBanner: dismissNotifBanner,
    sendTestNotification,
  } = useNotifications();

  const handleHeaderNotificationClick = async () => {
    if (!notifSupported) {
      addToast({ title: 'Browser notifications are not supported on this browser.', variant: 'info' });
      return;
    }
    if (notifPermission === 'denied') {
      addToast({
        title: 'Notifications are blocked in browser site settings. Allow them from the address bar lock icon.',
        variant: 'error',
      });
      return;
    }
    if (notifPermission === 'default') {
      const next = await requestNotifs();
      if (next === 'granted') {
        addToast({ title: 'Browser notifications enabled', variant: 'success' });
      }
      return;
    }
    await toggleNotifs();
    addToast({
      title: notifEnabled ? 'Notifications muted' : 'Notifications enabled',
      variant: 'info',
    });
  };

  const { data: peopleData, isLoading: loadingPeople } = useQuery({
    queryKey: ['user-search', userQuery],
    queryFn: () => inboxApi.searchUsers(userQuery),
    enabled: tab === 'people',
  });

  const { data: groupUsersData, isLoading: loadingGroupUsers } = useQuery({
    queryKey: ['create-group-users', groupSearch],
    queryFn: () => inboxApi.searchUsers(groupSearch),
    enabled: createGroupOpen,
  });

  const filteredConversations = conversations.filter((c) => {
    const q = chatFilter.trim().toLowerCase();
    if (!q) return true;
    if (c.type === 'group') {
      return (c.title || '').toLowerCase().includes(q);
    }
    return c.peer.username.toLowerCase().includes(q) || c.peer.displayName.toLowerCase().includes(q);
  });

  const activeConversation: ConversationSummary | null =
    conversations.find((c) => c.id === activeConversationId) || null;

  const totalUnread = conversations.reduce((acc, c) => acc + c.unreadCount, 0);

  const handleStartChat = async (peer: PeerUser) => {
    try {
      const { conversationId } = await inboxApi.startDirectConversation(peer.id);
      setActiveConversationId(conversationId);
      setTab('chats');
    } catch (err) {
      addToast({ title: formatUserError(err, 'Unable to start conversation'), variant: 'error' });
    }
  };

  const openCreateGroupModal = () => {
    setGroupTitle('');
    setGroupSearch('');
    setSelectedMemberIds([]);
    setCreateGroupOpen(true);
  };

  const toggleGroupMember = (memberId: string) => {
    setSelectedMemberIds((prev) => {
      if (prev.includes(memberId)) {
        return prev.filter((id) => id !== memberId);
      }
      if (prev.length >= 24) {
        addToast({ title: 'You can invite up to 24 people per group.', variant: 'info' });
        return prev;
      }
      return [...prev, memberId];
    });
  };

  const handleCreateGroup = async (e: FormEvent) => {
    e.preventDefault();
    if (creatingGroup) return;
    setCreatingGroup(true);
    try {
      const { conversationId } = await inboxApi.createGroupConversation({
        title: groupTitle,
        inviteeIds: selectedMemberIds,
        senderProfile: user,
      });
      setCreateGroupOpen(false);
      setActiveConversationId(conversationId);
      setTab('chats');
      addToast({ title: 'Group created and invitations sent', variant: 'success' });
    } catch (err) {
      addToast({ title: formatUserError(err, 'Unable to create group'), variant: 'error' });
    } finally {
      setCreatingGroup(false);
    }
  };

  const handleRespondInvite = async (invite: GroupInviteItem, accept: boolean) => {
    setHandlingInviteId(invite.id);
    try {
      const res = await inboxApi.respondToGroupInvite(invite, accept);
      if (accept && res.conversationId) {
        setActiveConversationId(res.conversationId);
        addToast({ title: `Joined "${invite.groupTitle}"`, variant: 'success' });
      } else {
        addToast({ title: 'Invitation declined', variant: 'info' });
      }
    } catch (err) {
      addToast({ title: formatUserError(err, 'Unable to respond to invitation'), variant: 'error' });
    } finally {
      setHandlingInviteId(null);
    }
  };

  const handleSaveProfile = async (e: FormEvent) => {
    e.preventDefault();
    setSavingProfile(true);
    try {
      const res = await inboxApi.updateProfile(displayNameDraft, user.avatarUrl);
      updateUser(res.user);
      addToast({ title: 'Display name updated', variant: 'success' });
    } catch (err) {
      addToast({ title: formatUserError(err, 'Update failed'), variant: 'error' });
    } finally {
      setSavingProfile(false);
    }
  };

  const handleAvatarUpload = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setUploadingAvatar(true);
    try {
      const { avatarUrl } = await uploadAvatarFile(file);
      updateUser({ ...user, avatarUrl });
      addToast({ title: 'Profile picture updated', variant: 'success' });
    } catch (err) {
      addToast({ title: formatUserError(err, 'Avatar upload failed'), variant: 'error' });
    } finally {
      setUploadingAvatar(false);
    }
  };

  const handleLogout = async () => {
    try {
      await inboxApi.logout();
    } catch {
      // ignore
    }
    queryClient.clear();
    clearSession();
  };

  return (
    <div className="flex h-dvh w-full overflow-hidden bg-white text-slate-900 dark:bg-[#0B0E14] dark:text-slate-100">
      {/* Left Sidebar */}
      <aside
        className={`flex h-full w-full flex-col border-r border-slate-200 bg-[#F7F8FA] dark:border-slate-800/80 dark:bg-[#10151E] lg:w-[360px] lg:shrink-0 ${
          activeConversation ? 'hidden lg:flex' : 'flex'
        }`}
      >
        {/* Top Bar */}
        <header className="flex h-14 shrink-0 items-center justify-between border-b border-slate-200 bg-white px-4 dark:border-slate-800/80 dark:bg-[#10151E]">
          <div className="flex items-center gap-2.5">
            <span className="font-display text-lg font-bold tracking-tight">INBOX</span>
            {totalUnread > 0 && (
              <span className="font-mono text-xs font-semibold text-blue-600 dark:text-blue-400">
                {totalUnread}
              </span>
            )}
          </div>

          <div className="flex items-center gap-1">
            <PWAInstallButton variant="compact" />
            {notifSupported && (
              <button
                type="button"
                onClick={handleHeaderNotificationClick}
                title={
                  notifEnabled
                    ? 'Notifications enabled (click to mute)'
                    : notifPermission === 'denied'
                      ? 'Notifications blocked in browser settings'
                      : 'Enable notifications'
                }
                aria-label="Toggle browser notifications"
                className={`flex h-10 w-10 items-center justify-center rounded-xl transition-colors ${
                  notifEnabled
                    ? 'text-blue-600 hover:bg-blue-50 dark:text-blue-400 dark:hover:bg-blue-950/30'
                    : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'
                }`}
              >
                {notifEnabled ? (
                  <BellRing className="h-4 w-4" />
                ) : notifPermission === 'denied' ? (
                  <BellOff className="h-4 w-4 text-slate-400" />
                ) : (
                  <Bell className="h-4 w-4" />
                )}
              </button>
            )}
            {isAdmin && (
              <button
                type="button"
                onClick={() => setActiveMode('admin')}
                title="Open Dashboard"
                className="flex h-10 items-center gap-1.5 rounded-xl px-2.5 text-xs font-semibold text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800"
              >
                <ShieldCheck className="h-4 w-4 text-blue-600 dark:text-blue-400" />
                <span className="hidden sm:inline">Console</span>
              </button>
            )}
            <button
              type="button"
              onClick={openCreateGroupModal}
              title="New Group"
              aria-label="Create group chat"
              className="flex h-10 w-10 items-center justify-center rounded-xl text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800"
            >
              <UserPlus className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => setTab('people')}
              title="New direct chat"
              aria-label="New conversation"
              className="flex h-10 w-10 items-center justify-center rounded-xl text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800"
            >
              <Plus className="h-5 w-5" />
            </button>
            <button
              type="button"
              onClick={toggleTheme}
              aria-label="Toggle theme"
              className="flex h-10 w-10 items-center justify-center rounded-xl text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </button>
          </div>
        </header>

        {/* Sidebar Body */}
        <div className="flex-1 overflow-y-auto">
          {tab === 'chats' && (
            <div className="flex flex-col">
              <div className="flex items-center gap-2 p-3">
                <div className="relative flex-1">
                  <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                  <input
                    type="text"
                    value={chatFilter}
                    onChange={(e) => setChatFilter(e.target.value)}
                    placeholder="Filter conversations..."
                    className="min-h-[42px] w-full rounded-xl border border-slate-200 bg-white pl-10 pr-3.5 text-sm text-slate-900 placeholder:text-slate-400 outline-none focus:border-blue-600 dark:border-slate-800 dark:bg-[#161D29] dark:text-slate-100 dark:placeholder:text-slate-500 dark:focus:bg-[#192130]"
                  />
                </div>
                <button
                  type="button"
                  onClick={openCreateGroupModal}
                  className="flex min-h-[42px] shrink-0 items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-50 dark:border-slate-800 dark:bg-[#161D29] dark:text-slate-200 dark:hover:bg-slate-800"
                >
                  <Users className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
                  <span>New Group</span>
                </button>
              </div>

              {notifSupported && notifPermission === 'default' && !notifBannerDismissed && (
                <div className="mx-3 mb-2 flex items-center justify-between gap-2 rounded-2xl border border-blue-200 bg-blue-50/90 px-3.5 py-2.5 dark:border-blue-900/60 dark:bg-blue-950/30">
                  <div className="flex min-w-0 items-center gap-2.5">
                    <BellRing className="h-4 w-4 shrink-0 text-blue-600 dark:text-blue-400" />
                    <div className="min-w-0">
                      <p className="truncate text-xs font-semibold text-slate-900 dark:text-slate-100">
                        Get message alerts in Chrome
                      </p>
                      <p className="truncate text-[11px] text-slate-600 dark:text-slate-400">
                        Works even when switching tabs
                      </p>
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      onClick={async () => {
                        const res = await requestNotifs();
                        if (res === 'granted') {
                          addToast({ title: 'Browser notifications enabled', variant: 'success' });
                        }
                      }}
                      className="min-h-[32px] rounded-xl bg-blue-600 px-3 text-xs font-semibold text-white hover:bg-blue-700"
                    >
                      Enable
                    </button>
                    <button
                      type="button"
                      onClick={dismissNotifBanner}
                      aria-label="Dismiss notification prompt"
                      className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 hover:bg-blue-100 dark:hover:bg-slate-800"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              )}

              {/* Pending Group Invitations */}
              {groupInvites.length > 0 && (
                <div className="mx-3 mb-2 space-y-2">
                  <div className="px-1 text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                    Group Invitations ({groupInvites.length})
                  </div>
                  {groupInvites.map((invite) => {
                    const busy = handlingInviteId === invite.id;
                    return (
                      <div
                        key={invite.id}
                        className="rounded-2xl border border-slate-200 bg-white p-3 shadow-xs dark:border-slate-800 dark:bg-[#141A24]"
                      >
                        <div className="flex items-start gap-2.5">
                          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-blue-600/10 text-blue-600 dark:bg-blue-500/15 dark:text-blue-400">
                            <Users className="h-4 w-4" />
                          </div>
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-xs font-semibold text-slate-900 dark:text-slate-100">
                              {invite.groupTitle}
                            </div>
                            <div className="truncate text-[11px] text-slate-500 dark:text-slate-400">
                              Invited by {invite.inviterDisplayName} (@{invite.inviterUsername})
                            </div>
                          </div>
                        </div>
                        <div className="mt-2.5 flex items-center gap-2">
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleRespondInvite(invite, true)}
                            className="flex min-h-[34px] flex-1 items-center justify-center gap-1 rounded-xl bg-blue-600 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
                          >
                            {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : 'Accept'}
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleRespondInvite(invite, false)}
                            className="flex min-h-[34px] flex-1 items-center justify-center rounded-xl border border-slate-200 bg-slate-50 text-xs font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:bg-[#192130] dark:text-slate-200"
                          >
                            Decline
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {filteredConversations.length === 0 ? (
                <div className="px-6 py-14 text-center">
                  <MessageSquare className="mx-auto h-9 w-9 text-slate-300 dark:text-slate-700" />
                  <p className="mt-3 text-sm font-medium text-slate-700 dark:text-slate-300">No conversations yet</p>
                  <p className="mt-1 text-xs text-slate-400">
                    Find someone by username or start a group chat.
                  </p>
                  <div className="mt-4 flex items-center justify-center gap-2">
                    <button
                      type="button"
                      onClick={() => setTab('people')}
                      className="inline-flex min-h-[42px] items-center gap-2 rounded-xl bg-blue-600 px-4 text-xs font-semibold text-white hover:bg-blue-700"
                    >
                      <Search className="h-3.5 w-3.5" />
                      <span>Find People</span>
                    </button>
                    <button
                      type="button"
                      onClick={openCreateGroupModal}
                      className="inline-flex min-h-[42px] items-center gap-2 rounded-xl border border-slate-200 bg-white px-4 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-[#161D29] dark:text-slate-200"
                    >
                      <Users className="h-3.5 w-3.5" />
                      <span>New Group</span>
                    </button>
                  </div>
                </div>
              ) : (
                <div className="divide-y divide-slate-200/70 dark:divide-slate-800/70">
                  {filteredConversations.map((conv) => {
                    const isSelected = conv.id === activeConversationId;
                    const isGroup = conv.type === 'group';
                    const livePresence = onlineMap[conv.peer.id];
                    const isOnline = livePresence ? livePresence.isOnline : conv.peer.isOnline;

                    const convTyping = typingMap[conv.id] || {};
                    const typingNames = isGroup
                      ? (conv.participants || [])
                          .filter((p) => p.id !== user.id && convTyping[p.id])
                          .map((p) => p.displayName)
                      : [];
                    const isTyping = isGroup ? typingNames.length > 0 : Boolean(convTyping[conv.peer.id]);

                    const subtitle = isTyping
                      ? isGroup
                        ? `${typingNames[0]} typing...`
                        : 'typing...'
                      : conv.lastMessagePreview ||
                        (isGroup
                          ? `${conv.participants?.length || 1} members`
                          : `@${conv.peer.username}`);

                    return (
                      <button
                        key={conv.id}
                        type="button"
                        onClick={() => setActiveConversationId(conv.id)}
                        className={`flex min-h-[70px] w-full items-center gap-3 px-4 py-3 text-left transition-colors ${
                          isSelected
                            ? 'bg-blue-50/80 dark:bg-blue-950/25'
                            : 'hover:bg-white dark:hover:bg-[#151B26]'
                        }`}
                      >
                        {isGroup ? (
                          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-blue-600/10 text-blue-600 dark:bg-blue-500/15 dark:text-blue-400">
                            <Users className="h-5 w-5" />
                          </div>
                        ) : (
                          <Avatar
                            src={conv.peer.avatarUrl}
                            name={conv.peer.displayName}
                            size="md"
                            isOnline={isOnline}
                          />
                        )}

                        <div className="min-w-0 flex-1">
                          <div className="flex items-center justify-between gap-2">
                            <span className="truncate font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
                              {isGroup ? conv.title || 'Group Chat' : conv.peer.displayName}
                            </span>
                            <span className="shrink-0 font-mono text-[11px] tabular-nums text-slate-400">
                              {formatShortTime(conv.lastMessageAt)}
                            </span>
                          </div>

                          <div className="mt-0.5 flex items-center justify-between gap-2">
                            <p
                              className={`truncate text-xs ${
                                isTyping
                                  ? 'font-medium text-blue-600 dark:text-blue-400'
                                  : conv.unreadCount > 0
                                    ? 'font-semibold text-slate-900 dark:text-slate-100'
                                    : 'text-slate-500 dark:text-slate-400'
                              }`}
                            >
                              {subtitle}
                            </p>

                            {conv.unreadCount > 0 && (
                              <span className="flex h-5 min-w-[20px] shrink-0 items-center justify-center rounded-full bg-blue-600 px-1.5 font-mono text-[11px] font-bold text-white dark:bg-blue-500">
                                {conv.unreadCount}
                              </span>
                            )}
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {tab === 'people' && (
            <div className="p-3">
              <button
                type="button"
                onClick={openCreateGroupModal}
                className="mb-3 flex min-h-[46px] w-full items-center justify-between rounded-2xl border border-blue-200 bg-blue-50/80 px-3.5 text-left transition-colors hover:bg-blue-100/70 dark:border-blue-900/50 dark:bg-blue-950/30 dark:hover:bg-blue-950/50"
              >
                <div className="flex items-center gap-2.5">
                  <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-blue-600 text-white">
                    <Users className="h-4 w-4" />
                  </div>
                  <div>
                    <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                      Create a Group Chat
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">
                      Invite multiple friends into one conversation
                    </div>
                  </div>
                </div>
                <Plus className="h-4 w-4 text-blue-600 dark:text-blue-400" />
              </button>

              <div className="relative">
                <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  autoFocus
                  value={userQuery}
                  onChange={(e) => setUserQuery(e.target.value)}
                  placeholder="Search by @username or name..."
                  className="min-h-[44px] w-full rounded-xl border border-slate-200 bg-white pl-10 pr-3.5 text-sm text-slate-900 placeholder:text-slate-400 outline-none focus:border-blue-600 dark:border-slate-800 dark:bg-[#161D29] dark:text-slate-100 dark:placeholder:text-slate-500 dark:focus:bg-[#192130]"
                />
              </div>

              <div className="mt-3 space-y-1">
                {loadingPeople ? (
                  <div className="py-8 text-center text-xs text-slate-400">Searching users...</div>
                ) : (peopleData?.users || []).length === 0 ? (
                  <div className="py-10 text-center text-xs text-slate-400">
                    No active users matched your search.
                  </div>
                ) : (
                  peopleData!.users.map((peer) => {
                    const liveOnline = onlineMap[peer.id]?.isOnline ?? peer.isOnline;
                    return (
                      <button
                        key={peer.id}
                        type="button"
                        onClick={() => handleStartChat(peer)}
                        className="flex min-h-[62px] w-full items-center gap-3 rounded-2xl px-3 py-2.5 text-left transition-colors hover:bg-white dark:hover:bg-[#151B26]"
                      >
                        <Avatar src={peer.avatarUrl} name={peer.displayName} size="md" isOnline={liveOnline} />
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-sm font-semibold text-slate-900 dark:text-slate-100">
                            {peer.displayName}
                          </div>
                          <div className="truncate text-xs text-slate-500 dark:text-slate-400">
                            @{peer.username} · {liveOnline ? 'Online' : 'Offline'}
                          </div>
                        </div>
                        <span className="shrink-0 text-xs font-semibold text-blue-600 dark:text-blue-400">Message</span>
                      </button>
                    );
                  })
                )}
              </div>
            </div>
          )}

          {tab === 'profile' && (
            <div className="space-y-6 p-4">
              <div className="flex flex-col items-center rounded-2xl border border-slate-200 bg-white p-5 text-center dark:border-slate-800 dark:bg-[#141A24]">
                <div className="relative">
                  <Avatar src={user.avatarUrl} name={user.displayName} size="xl" isOnline />
                  <input
                    ref={avatarInputRef}
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    onChange={handleAvatarUpload}
                    className="hidden"
                  />
                  <button
                    type="button"
                    disabled={uploadingAvatar}
                    onClick={() => avatarInputRef.current?.click()}
                    aria-label="Change profile picture"
                    className="absolute -bottom-1 -right-1 flex h-8 w-8 items-center justify-center rounded-full border border-slate-200 bg-white text-slate-700 shadow-sm hover:bg-slate-50 dark:border-slate-700 dark:bg-[#1C2432] dark:text-slate-200"
                  >
                    <Camera className="h-3.5 w-3.5" />
                  </button>
                </div>

                <h3 className="mt-3 font-display text-base font-bold">{user.displayName}</h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">@{user.username}</p>

                <div className="mt-3 flex flex-wrap justify-center gap-x-2 gap-y-1 text-[11px] text-slate-400">
                  <span>Status: {user.status}</span>
                  <span aria-hidden="true">·</span>
                  <span>Joined {new Date(user.createdAt).toLocaleDateString()}</span>
                </div>
              </div>

              <form onSubmit={handleSaveProfile} className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-[#141A24]">
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Display Name
                </label>
                <input
                  type="text"
                  required
                  maxLength={50}
                  value={displayNameDraft}
                  onChange={(e) => setDisplayNameDraft(e.target.value)}
                  className="min-h-[44px] w-full rounded-xl border border-slate-200 bg-slate-50 px-3.5 text-sm text-slate-900 placeholder:text-slate-400 outline-none focus:border-blue-600 focus:bg-white dark:border-slate-700 dark:bg-[#0B0E14] dark:text-slate-100 dark:placeholder:text-slate-500 dark:focus:bg-[#192130]"
                />
                <button
                  type="submit"
                  disabled={savingProfile}
                  className="min-h-[42px] w-full rounded-xl bg-blue-600 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
                >
                  {savingProfile ? 'Saving...' : 'Save Display Name'}
                </button>
              </form>

              {notifSupported && (
                <div className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-[#141A24]">
                  <div className="flex items-center justify-between gap-3">
                    <div>
                      <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                        Browser Notifications
                      </div>
                      <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                        {notifPermission === 'denied'
                          ? 'Blocked in browser settings — allow from site permissions.'
                          : notifEnabled
                            ? 'Active in browser tabs and installed app.'
                            : 'Receive message alerts while browsing other tabs.'}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={handleHeaderNotificationClick}
                      disabled={notifPermission === 'denied'}
                      className={`min-h-[36px] shrink-0 rounded-xl px-3 text-xs font-semibold transition-colors disabled:opacity-50 ${
                        notifEnabled
                          ? 'border border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-[#0B0E14] dark:text-slate-200'
                          : 'bg-blue-600 text-white hover:bg-blue-700'
                      }`}
                    >
                      {notifPermission === 'denied'
                        ? 'Blocked'
                        : notifEnabled
                          ? 'Mute'
                          : 'Enable'}
                    </button>
                  </div>

                  {notifEnabled && (
                    <button
                      type="button"
                      onClick={async () => {
                        playMessagePing();
                        triggerNotificationVibration();
                        addHeadsUpAlert({
                          title: 'INBOX Notifications Active',
                          body: 'Strong chime, vibration, and top pop-down alerts are working!',
                        });
                        const ok = await sendTestNotification();
                        if (!ok) {
                          addToast({ title: 'In-app banner shown; check browser permission for OS popup', variant: 'info' });
                        }
                      }}
                      className="min-h-[38px] w-full rounded-xl border border-slate-200 bg-slate-50 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-[#0B0E14] dark:text-slate-200 dark:hover:bg-slate-800"
                    >
                      Send Test Notification
                    </button>
                  )}
                </div>
              )}

              <PWAInstallButton variant="full" />

              {isAdmin && (
                <button
                  type="button"
                  onClick={() => setActiveMode('admin')}
                  className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl bg-slate-900 text-xs font-semibold text-white hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-900"
                >
                  <ShieldCheck className="h-4 w-4" />
                  <span>Open Dashboard</span>
                </button>
              )}

              <button
                type="button"
                onClick={handleLogout}
                className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white text-xs font-semibold text-red-600 hover:bg-red-50 dark:border-slate-800 dark:bg-[#141A24] dark:text-red-400 dark:hover:bg-red-950/30"
              >
                <LogOut className="h-4 w-4" />
                <span>Sign Out</span>
              </button>
            </div>
          )}
        </div>

        {/* Bottom Navigation Tabs */}
        <nav
          aria-label="Primary navigation"
          className="grid h-16 shrink-0 grid-cols-3 border-t border-slate-200 bg-white/95 pb-safe backdrop-blur-md dark:border-slate-800/80 dark:bg-[#10151E]/95"
        >
          <button
            type="button"
            onClick={() => setTab('chats')}
            className={`flex flex-col items-center justify-center gap-1 ${
              tab === 'chats' ? 'text-blue-600 dark:text-blue-400' : 'text-slate-500 dark:text-slate-400'
            }`}
          >
            <MessageSquare className="h-5 w-5" />
            <span className="text-[10px] font-medium">Chats</span>
          </button>

          <button
            type="button"
            onClick={() => setTab('people')}
            className={`flex flex-col items-center justify-center gap-1 ${
              tab === 'people' ? 'text-blue-600 dark:text-blue-400' : 'text-slate-500 dark:text-slate-400'
            }`}
          >
            <Users className="h-5 w-5" />
            <span className="text-[10px] font-medium">People</span>
          </button>

          <button
            type="button"
            onClick={() => setTab('profile')}
            className={`flex flex-col items-center justify-center gap-1 ${
              tab === 'profile' ? 'text-blue-600 dark:text-blue-400' : 'text-slate-500 dark:text-slate-400'
            }`}
          >
            <UserIcon className="h-5 w-5" />
            <span className="text-[10px] font-medium">Profile</span>
          </button>
        </nav>
      </aside>

      {/* Main Chat Canvas */}
      <main className={`relative h-full min-w-0 flex-1 ${activeConversation ? 'flex' : 'hidden lg:flex'}`}>
        <AnimatePresence mode="wait">
          {activeConversation ? (
            <motion.div
              key={activeConversation.id}
              initial={{ opacity: 0, x: 16 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: -16 }}
              transition={{ duration: 0.16 }}
              className="h-full w-full"
            >
              <ChatView
                conversation={activeConversation}
                onBackMobile={() => setActiveConversationId(null)}
                sendTyping={sendTyping}
              />
            </motion.div>
          ) : (
            <div className="flex h-full w-full flex-col items-center justify-center p-8 text-center">
              <div className="flex h-16 w-16 items-center justify-center rounded-3xl border border-slate-200 bg-slate-50 dark:border-slate-800 dark:bg-[#141A24]">
                <MessageSquare className="h-7 w-7 text-blue-600 dark:text-blue-400" />
              </div>
              <h2 className="mt-5 font-display text-xl font-bold text-slate-900 dark:text-slate-100">
                Your Messages
              </h2>
              <p className="mt-1.5 max-w-sm text-sm text-slate-500 dark:text-slate-400">
                Select a conversation on the left, search by username, or create a group chat.
              </p>
              <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
                <button
                  type="button"
                  onClick={() => setTab('people')}
                  className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-blue-600 px-5 text-sm font-semibold text-white hover:bg-blue-700"
                >
                  <Plus className="h-4 w-4" />
                  <span>Start New Chat</span>
                </button>
                <button
                  type="button"
                  onClick={openCreateGroupModal}
                  className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-slate-200 bg-white px-5 text-sm font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-800 dark:bg-[#141A24] dark:text-slate-200 dark:hover:bg-slate-800"
                >
                  <Users className="h-4 w-4" />
                  <span>New Group</span>
                </button>
              </div>
            </div>
          )}
        </AnimatePresence>
      </main>

      {/* Create Group Modal */}
      <AnimatePresence>
        {createGroupOpen && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-xs"
            onClick={() => setCreateGroupOpen(false)}
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.96, y: 10 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.96, y: 10 }}
              transition={{ duration: 0.16 }}
              onClick={(e) => e.stopPropagation()}
              className="flex max-h-[85dvh] w-full max-w-md flex-col overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-xl dark:border-slate-800 dark:bg-[#121721]"
            >
              <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4 dark:border-slate-800">
                <div className="flex items-center gap-2.5">
                  <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-blue-600/10 text-blue-600 dark:bg-blue-500/15 dark:text-blue-400">
                    <Users className="h-4 w-4" />
                  </div>
                  <div>
                    <h3 className="font-display text-base font-bold text-slate-900 dark:text-slate-100">
                      Create Group
                    </h3>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      Name your group and choose members to invite
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setCreateGroupOpen(false)}
                  aria-label="Close modal"
                  className="flex h-9 w-9 items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <form onSubmit={handleCreateGroup} className="flex min-h-0 flex-1 flex-col">
                <div className="space-y-4 overflow-y-auto p-5">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                      Group Name
                    </label>
                    <input
                      type="text"
                      required
                      maxLength={60}
                      autoFocus
                      value={groupTitle}
                      onChange={(e) => setGroupTitle(e.target.value)}
                      placeholder="e.g., Weekend Crew"
                      className="mt-1.5 min-h-[44px] w-full rounded-xl border border-slate-200 bg-slate-50 px-3.5 text-sm text-slate-900 placeholder:text-slate-400 outline-none focus:border-blue-600 focus:bg-white dark:border-slate-800 dark:bg-[#0B0E14] dark:text-slate-100 dark:placeholder:text-slate-500 dark:focus:border-blue-500 dark:focus:bg-[#192130]"
                    />
                  </div>

                  <div>
                    <div className="flex items-center justify-between">
                      <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                        Invite Members
                      </label>
                      <span className="text-[11px] font-medium text-blue-600 dark:text-blue-400">
                        {selectedMemberIds.length} selected
                      </span>
                    </div>

                    <div className="relative mt-1.5">
                      <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                      <input
                        type="text"
                        value={groupSearch}
                        onChange={(e) => setGroupSearch(e.target.value)}
                        placeholder="Search by @username or name..."
                        className="min-h-[42px] w-full rounded-xl border border-slate-200 bg-slate-50 pl-10 pr-3.5 text-sm text-slate-900 placeholder:text-slate-400 outline-none focus:border-blue-600 focus:bg-white dark:border-slate-800 dark:bg-[#0B0E14] dark:text-slate-100 dark:placeholder:text-slate-500 dark:focus:border-blue-500 dark:focus:bg-[#192130]"
                      />
                    </div>

                    <div className="mt-2.5 max-h-56 space-y-1 overflow-y-auto rounded-2xl border border-slate-200/80 bg-slate-50/50 p-1.5 dark:border-slate-800 dark:bg-[#0B0E14]/50">
                      {loadingGroupUsers ? (
                        <div className="py-6 text-center text-xs text-slate-400">Loading users...</div>
                      ) : (groupUsersData?.users || []).length === 0 ? (
                        <div className="py-6 text-center text-xs text-slate-400">No active users found.</div>
                      ) : (
                        groupUsersData!.users.map((candidate) => {
                          const checked = selectedMemberIds.includes(candidate.id);
                          return (
                            <button
                              key={candidate.id}
                              type="button"
                              onClick={() => toggleGroupMember(candidate.id)}
                              className={`flex min-h-[52px] w-full items-center gap-3 rounded-xl px-2.5 py-2 text-left transition-colors ${
                                checked
                                  ? 'bg-blue-50 dark:bg-blue-950/40'
                                  : 'hover:bg-white dark:hover:bg-[#161D29]'
                              }`}
                            >
                              <Avatar
                                src={candidate.avatarUrl}
                                name={candidate.displayName}
                                size="sm"
                                isOnline={onlineMap[candidate.id]?.isOnline ?? candidate.isOnline}
                              />
                              <div className="min-w-0 flex-1">
                                <div className="truncate text-xs font-semibold text-slate-900 dark:text-slate-100">
                                  {candidate.displayName}
                                </div>
                                <div className="truncate text-[11px] text-slate-500 dark:text-slate-400">
                                  @{candidate.username}
                                </div>
                              </div>
                              <span
                                className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-md border transition-colors ${
                                  checked
                                    ? 'border-blue-600 bg-blue-600 text-white dark:border-blue-500 dark:bg-blue-500'
                                    : 'border-slate-300 bg-white dark:border-slate-600 dark:bg-[#141A24]'
                                }`}
                              >
                                {checked && <Check className="h-3.5 w-3.5" />}
                              </span>
                            </button>
                          );
                        })
                      )}
                    </div>
                  </div>
                </div>

                <div className="flex items-center justify-end gap-2 border-t border-slate-200 px-5 py-3.5 dark:border-slate-800">
                  <button
                    type="button"
                    onClick={() => setCreateGroupOpen(false)}
                    className="min-h-[42px] rounded-xl px-4 text-xs font-semibold text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={creatingGroup || !groupTitle.trim() || selectedMemberIds.length === 0}
                    className="flex min-h-[42px] items-center gap-2 rounded-xl bg-blue-600 px-4 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
                  >
                    {creatingGroup && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                    <span>Create Group</span>
                  </button>
                </div>
              </form>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
