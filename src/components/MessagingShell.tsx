import { useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AnimatePresence, motion } from 'motion/react';
import {
  Bell,
  BellOff,
  BellRing,
  Camera,
  LogOut,
  MessageSquare,
  Moon,
  Plus,
  Search,
  ShieldCheck,
  Sun,
  User as UserIcon,
  Users,
  X,
} from 'lucide-react';
import { useNotifications } from '../hooks/useNotifications';
import { formatUserError, inboxApi, uploadAvatarFile } from '../lib/api';
import { useAppStore } from '../store/useAppStore';
import type { ConversationSummary, PeerUser } from '../types/inbox';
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
  const activeConversationId = useAppStore((s) => s.activeConversationId);
  const setActiveConversationId = useAppStore((s) => s.setActiveConversationId);
  const theme = useAppStore((s) => s.theme);
  const toggleTheme = useAppStore((s) => s.toggleTheme);
  const onlineMap = useAppStore((s) => s.onlineMap);
  const typingMap = useAppStore((s) => s.typingMap);
  const updateUser = useAppStore((s) => s.updateUser);
  const clearSession = useAppStore((s) => s.clearSession);
  const addToast = useAppStore((s) => s.addToast);

  const queryClient = useQueryClient();

  const [tab, setTab] = useState<SidebarTab>('chats');
  const [chatFilter, setChatFilter] = useState('');
  const [userQuery, setUserQuery] = useState('');
  const [displayNameDraft, setDisplayNameDraft] = useState(user.displayName);
  const [savingProfile, setSavingProfile] = useState(false);
  const [uploadingAvatar, setUploadingAvatar] = useState(false);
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

  const filteredConversations = conversations.filter((c) => {
    const q = chatFilter.trim().toLowerCase();
    if (!q) return true;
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
                {notifEnabled ? <BellRing className="h-4 w-4" /> : notifPermission === 'denied' ? <BellOff className="h-4 w-4 text-slate-400" /> : <Bell className="h-4 w-4" />}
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
              onClick={() => setTab('people')}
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
              <div className="p-3">
                <div className="relative">
                  <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                  <input
                    type="text"
                    value={chatFilter}
                    onChange={(e) => setChatFilter(e.target.value)}
                    placeholder="Filter conversations..."
                    className="min-h-[42px] w-full rounded-xl border border-slate-200 bg-white pl-10 pr-3.5 text-sm outline-none focus:border-blue-600 dark:border-slate-800 dark:bg-[#161D29] dark:text-slate-100"
                  />
                </div>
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

              {filteredConversations.length === 0 ? (
                <div className="px-6 py-14 text-center">
                  <MessageSquare className="mx-auto h-9 w-9 text-slate-300 dark:text-slate-700" />
                  <p className="mt-3 text-sm font-medium text-slate-700 dark:text-slate-300">No conversations yet</p>
                  <p className="mt-1 text-xs text-slate-400">Find someone by username to send your first message.</p>
                  <button
                    type="button"
                    onClick={() => setTab('people')}
                    className="mt-4 inline-flex min-h-[42px] items-center gap-2 rounded-xl bg-blue-600 px-4 text-xs font-semibold text-white hover:bg-blue-700"
                  >
                    <Search className="h-3.5 w-3.5" />
                    <span>Find People</span>
                  </button>
                </div>
              ) : (
                <div className="divide-y divide-slate-200/70 dark:divide-slate-800/70">
                  {filteredConversations.map((conv) => {
                    const isSelected = conv.id === activeConversationId;
                    const livePresence = onlineMap[conv.peer.id];
                    const isOnline = livePresence ? livePresence.isOnline : conv.peer.isOnline;
                    const isTyping = Boolean(typingMap[conv.id]?.[conv.peer.id]);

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
                        <Avatar
                          src={conv.peer.avatarUrl}
                          name={conv.peer.displayName}
                          size="md"
                          isOnline={isOnline}
                        />

                        <div className="min-w-0 flex-1">
                          <div className="flex items-center justify-between gap-2">
                            <span className="truncate font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
                              {conv.peer.displayName}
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
                              {isTyping
                                ? 'typing...'
                                : conv.lastMessagePreview || `@${conv.peer.username}`}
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
              <div className="relative">
                <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  autoFocus
                  value={userQuery}
                  onChange={(e) => setUserQuery(e.target.value)}
                  placeholder="Search by @username or name..."
                  className="min-h-[44px] w-full rounded-xl border border-slate-200 bg-white pl-10 pr-3.5 text-sm outline-none focus:border-blue-600 dark:border-slate-800 dark:bg-[#161D29] dark:text-slate-100"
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
                  className="min-h-[44px] w-full rounded-xl border border-slate-200 bg-slate-50 px-3.5 text-sm text-slate-900 outline-none focus:border-blue-600 dark:border-slate-700 dark:bg-[#0B0E14] dark:text-slate-100"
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
                        const ok = await sendTestNotification();
                        if (!ok) {
                          addToast({ title: 'Could not display test notification', variant: 'error' });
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
                Select a conversation on the left or search by username to start a private real-time chat.
              </p>
              <button
                type="button"
                onClick={() => setTab('people')}
                className="mt-5 inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-blue-600 px-5 text-sm font-semibold text-white hover:bg-blue-700"
              >
                <Plus className="h-4 w-4" />
                <span>Start New Chat</span>
              </button>
            </div>
          )}
        </AnimatePresence>
      </main>
    </div>
  );
}
