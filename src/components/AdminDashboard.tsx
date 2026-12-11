import { useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Activity,
  ArchiveRestore,
  BarChart3,
  Eye,
  EyeOff,
  FileText,
  Flag,
  Image as ImageIcon,
  Menu,
  MessageCircle,
  MessageSquare,
  Moon,
  Search,
  Settings,
  ShieldAlert,
  Sun,
  Trash2,
  UserCheck,
  UserX,
  Users,
  X,
} from 'lucide-react';
import { inboxApi } from '../lib/api';
import { useAppStore } from '../store/useAppStore';
import type { AdminUserRow, UnsentArchiveRow } from '../types/inbox';
import { ConfirmDialog } from './ConfirmDialog';

type AdminSection =
  | 'overview'
  | 'users'
  | 'conversations'
  | 'messages'
  | 'unsent'
  | 'view_once'
  | 'media'
  | 'reports'
  | 'audit'
  | 'settings';

const NAV_ITEMS: Array<{ id: AdminSection; label: string; icon: typeof BarChart3 }> = [
  { id: 'overview', label: 'Overview', icon: BarChart3 },
  { id: 'users', label: 'Users', icon: Users },
  { id: 'conversations', label: 'Conversations', icon: MessageSquare },
  { id: 'messages', label: 'Messages', icon: MessageCircle },
  { id: 'unsent', label: 'Unsent Messages', icon: ArchiveRestore },
  { id: 'view_once', label: 'View Once Records', icon: EyeOff },
  { id: 'media', label: 'Media Library', icon: ImageIcon },
  { id: 'reports', label: 'Reports', icon: Flag },
  { id: 'audit', label: 'Audit Logs', icon: FileText },
  { id: 'settings', label: 'Settings', icon: Settings },
];

export function AdminDashboard() {
  const user = useAppStore((s) => s.user);
  const isAdmin = useAppStore((s) => s.isAdmin);
  const setActiveMode = useAppStore((s) => s.setActiveMode);
  const theme = useAppStore((s) => s.theme);
  const toggleTheme = useAppStore((s) => s.toggleTheme);
  const addToast = useAppStore((s) => s.addToast);
  const queryClient = useQueryClient();

  const [section, setSection] = useState<AdminSection>('overview');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  // Filters
  const [userSearch, setUserSearch] = useState('');
  const [convSearch, setConvSearch] = useState('');
  const [msgSearch, setMsgSearch] = useState('');
  const [msgTypeFilter, setMsgTypeFilter] = useState('');

  // Selected User Drawer
  const [selectedUser, setSelectedUser] = useState<AdminUserRow | null>(null);

  // Conversation Inspector state
  const [inspectConvId, setInspectConvId] = useState<string | null>(null);
  const [inspectedConvData, setInspectedConvData] = useState<{ participants: any[]; messages: any[] } | null>(null);
  const [convReason, setConvReason] = useState('');
  const [convTypeFilter, setConvTypeFilter] = useState('');
  const [convTextFilter, setConvTextFilter] = useState('');
  const [convDateFilter, setConvDateFilter] = useState('');

  // Unsent / View Once revealed inspection state
  const [revealedUnsent, setRevealedUnsent] = useState<
    Record<string, { originalBody: string | null; originalMimeType: string | null; signedUrl: string | null }>
  >({});
  const [revealedViewOnce, setRevealedViewOnce] = useState<
    Record<string, { signedUrl: string; mimeType: string; mediaKind: string }>
  >({});

  // Reason Modal state
  const [pendingAction, setPendingAction] = useState<{
    title: string;
    description: string;
    confirmLabel: string;
    danger?: boolean;
    onConfirm: (reason: string) => Promise<void>;
  } | null>(null);
  const [actionLoading, setActionLoading] = useState(false);

  // Settings draft
  const [retentionHours, setRetentionHours] = useState(72);
  const [maxUploadMb, setMaxUploadMb] = useState(20);
  const [allowRegistration, setAllowRegistration] = useState(true);
  const [settingsReason, setSettingsReason] = useState('');

  if (!isAdmin || !user) {
    return null;
  }

  const overviewQuery = useQuery({
    queryKey: ['admin-overview'],
    queryFn: () => inboxApi.admin.getOverview(),
    enabled: section === 'overview',
  });

  const usersQuery = useQuery({
    queryKey: ['admin-users', userSearch],
    queryFn: () => inboxApi.admin.listUsers(userSearch),
    enabled: section === 'users',
  });

  const userActivityQuery = useQuery({
    queryKey: ['admin-user-activity', selectedUser?.id],
    queryFn: () => inboxApi.admin.getUserActivity(selectedUser!.id),
    enabled: Boolean(selectedUser),
  });

  const convsQuery = useQuery({
    queryKey: ['admin-conversations', convSearch],
    queryFn: () => inboxApi.admin.listConversations(convSearch),
    enabled: section === 'conversations',
  });

  const messagesQuery = useQuery({
    queryKey: ['admin-messages', msgSearch, msgTypeFilter],
    queryFn: () => inboxApi.admin.listMessages(msgSearch, msgTypeFilter),
    enabled: section === 'messages',
  });

  const unsentQuery = useQuery({
    queryKey: ['admin-unsent'],
    queryFn: () => inboxApi.admin.listUnsent(),
    enabled: section === 'unsent',
  });

  const viewOnceQuery = useQuery({
    queryKey: ['admin-view-once'],
    queryFn: () => inboxApi.admin.listViewOnce(),
    enabled: section === 'view_once',
  });

  const mediaQuery = useQuery({
    queryKey: ['admin-media'],
    queryFn: () => inboxApi.admin.listMedia(),
    enabled: section === 'media',
  });

  const reportsQuery = useQuery({
    queryKey: ['admin-reports'],
    queryFn: () => inboxApi.admin.listReports(),
    enabled: section === 'reports',
  });

  const auditQuery = useQuery({
    queryKey: ['admin-audit'],
    queryFn: () => inboxApi.admin.listAuditLogs(),
    enabled: section === 'audit',
  });

  const settingsQuery = useQuery({
    queryKey: ['admin-settings'],
    queryFn: async () => {
      const res = await inboxApi.admin.getSettings();
      setRetentionHours(res.settings.viewOnceRetentionHours);
      setMaxUploadMb(res.settings.maxUploadMb);
      setAllowRegistration(Boolean(res.settings.allowRegistration));
      return res;
    },
    enabled: section === 'settings',
  });

  const executeConfirmAction = async (reason?: string) => {
    if (!pendingAction || !reason) return;
    setActionLoading(true);
    try {
      await pendingAction.onConfirm(reason);
      setPendingAction(null);
    } catch (err) {
      addToast({ title: err instanceof Error ? err.message : 'Action failed', variant: 'error' });
    } finally {
      setActionLoading(false);
    }
  };

  const handleInspectConversation = async (convId: string, reason: string) => {
    const res = await inboxApi.admin.inspectConversation(convId, {
      reason,
      type: convTypeFilter,
      search: convTextFilter,
      date: convDateFilter,
      adminUsername: user.username,
    });
    setInspectConvId(convId);
    setConvReason(reason);
    setInspectedConvData(res);
    queryClient.invalidateQueries({ queryKey: ['admin-audit'] });
  };

  const handleSaveSettings = async (e: FormEvent) => {
    e.preventDefault();
    if (settingsReason.trim().length < 3) {
      addToast({ title: 'Audit reason (min 3 chars) required', variant: 'error' });
      return;
    }
    try {
      await inboxApi.admin.updateSettings({
        viewOnceRetentionHours: retentionHours,
        maxUploadMb,
        allowRegistration,
        reason: settingsReason.trim(),
        adminUsername: user.username,
      });
      setSettingsReason('');
      addToast({ title: 'System settings saved and logged', variant: 'success' });
      queryClient.invalidateQueries({ queryKey: ['admin-audit'] });
    } catch (err) {
      addToast({ title: err instanceof Error ? err.message : 'Failed to update settings', variant: 'error' });
    }
  };

  const currentNavLabel = NAV_ITEMS.find((n) => n.id === section)?.label || 'Overview';

  return (
    <div className="flex h-dvh w-full overflow-hidden bg-[#F7F8FA] text-slate-900 dark:bg-[#0B0E14] dark:text-slate-100">
      {/* Sidebar */}
      <aside
        className={`fixed inset-y-0 left-0 z-50 flex w-60 flex-col border-r border-slate-200 bg-white dark:border-slate-800 dark:bg-[#10151E] lg:static ${
          mobileMenuOpen ? 'flex' : 'hidden lg:flex'
        }`}
      >
        <div className="flex h-14 items-center justify-between border-b border-slate-200 px-4 dark:border-slate-800">
          <div className="flex items-center gap-2">
            <span className="font-display text-base font-bold tracking-tight">INBOX Admin</span>
          </div>
          <button
            type="button"
            onClick={() => setMobileMenuOpen(false)}
            className="flex h-9 w-9 items-center justify-center rounded-lg text-slate-500 lg:hidden"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <nav className="flex-1 space-y-0.5 overflow-y-auto p-3">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = section === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setSection(item.id);
                  setMobileMenuOpen(false);
                }}
                className={`flex min-h-[40px] w-full items-center gap-3 rounded-xl px-3 text-left text-sm font-medium transition-colors ${
                  active
                    ? 'bg-slate-900 text-white dark:bg-blue-600 dark:text-white'
                    : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800/70 dark:hover:text-slate-100'
                }`}
              >
                <Icon className="h-4 w-4 shrink-0" />
                <span className="truncate">{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="border-t border-slate-200 p-3 dark:border-slate-800">
          <p className="mb-2 px-2 text-[11px] text-slate-400">@{user.username}</p>
          <button
            type="button"
            onClick={() => setActiveMode('chat')}
            className="flex min-h-[40px] w-full items-center justify-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 text-xs font-semibold text-slate-800 transition-colors hover:bg-slate-100 dark:border-slate-700 dark:bg-[#141A24] dark:text-slate-200 dark:hover:bg-slate-800"
          >
            <MessageCircle className="h-3.5 w-3.5" />
            <span>Back to Messaging</span>
          </button>
        </div>
      </aside>

      {/* Main Content */}
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        <header className="flex h-14 shrink-0 items-center justify-between border-b border-slate-200 bg-white px-4 dark:border-slate-800 dark:bg-[#10151E] sm:px-6">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Open menu"
              className="flex h-10 w-10 items-center justify-center rounded-xl text-slate-600 hover:bg-slate-100 lg:hidden dark:text-slate-300 dark:hover:bg-slate-800"
            >
              <Menu className="h-5 w-5" />
            </button>
            <div className="flex items-center gap-2 text-sm">
              <span className="text-slate-400">Admin</span>
              <span className="text-slate-300 dark:text-slate-700">/</span>
              <span className="font-display font-semibold text-slate-900 dark:text-slate-100">{currentNavLabel}</span>
            </div>
          </div>

          <button
            type="button"
            onClick={toggleTheme}
            aria-label="Toggle theme"
            className="flex h-10 w-10 items-center justify-center rounded-xl border border-slate-200 text-slate-600 hover:bg-slate-50 dark:border-slate-800 dark:text-slate-300 dark:hover:bg-slate-800"
          >
            {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
          </button>
        </header>

        <main className="flex-1 overflow-y-auto p-4 sm:p-6">
          {/* 1. OVERVIEW */}
          {section === 'overview' && (
            <div className="mx-auto max-w-6xl space-y-6">
              {overviewQuery.isLoading ? (
                <div className="grid grid-cols-2 gap-4 lg:grid-cols-5">
                  {Array.from({ length: 10 }).map((_, i) => (
                    <div key={i} className="h-24 animate-pulse rounded-2xl bg-white dark:bg-[#141A24]" />
                  ))}
                </div>
              ) : overviewQuery.data ? (
                <>
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
                    {[
                      { label: 'Total Users', value: overviewQuery.data.stats.totalUsers },
                      { label: 'Active Users', value: overviewQuery.data.stats.activeUsers },
                      { label: 'Online Now', value: overviewQuery.data.stats.onlineUsers },
                      { label: 'Conversations', value: overviewQuery.data.stats.totalConversations },
                      { label: 'Total Messages', value: overviewQuery.data.stats.totalMessages },
                      { label: 'Messages Today', value: overviewQuery.data.stats.messagesToday },
                      { label: 'Images Uploaded', value: overviewQuery.data.stats.imagesUploaded },
                      { label: 'Videos Uploaded', value: overviewQuery.data.stats.videosUploaded },
                      { label: 'Unsent Archived', value: overviewQuery.data.stats.unsentCount },
                      {
                        label: 'View Once Opened',
                        value: `${overviewQuery.data.stats.viewOnce.opened} / ${
                          overviewQuery.data.stats.viewOnce.opened +
                          overviewQuery.data.stats.viewOnce.unopened +
                          overviewQuery.data.stats.viewOnce.expired
                        }`,
                      },
                    ].map((kpi) => (
                      <div
                        key={kpi.label}
                        className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-[#141A24]"
                      >
                        <div className="text-xs text-slate-500 dark:text-slate-400">{kpi.label}</div>
                        <div className="mt-2 font-mono text-2xl font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                          {kpi.value}
                        </div>
                      </div>
                    ))}
                  </div>

                  {/* Charts */}
                  <div className="grid gap-6 lg:grid-cols-3">
                    <div className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-[#141A24] lg:col-span-2">
                      <h3 className="font-display text-sm font-semibold">7-Day Messaging Volume</h3>
                      <p className="mt-0.5 text-xs text-slate-500">Daily total messages vs media attachments</p>
                      <div className="mt-5 flex h-44 items-end gap-3">
                        {overviewQuery.data.dailySeries.length === 0 ? (
                          <div className="flex h-full w-full items-center justify-center text-xs text-slate-400">
                            No message activity in the past 7 days yet.
                          </div>
                        ) : (
                          overviewQuery.data.dailySeries.map((pt) => {
                            const maxVal = Math.max(
                              1,
                              ...overviewQuery.data.dailySeries.map((d) => d.messages)
                            );
                            const hPct = Math.max(8, Math.round((pt.messages / maxVal) * 100));
                            return (
                              <div key={pt.day} className="flex flex-1 flex-col items-center gap-2">
                                <span className="font-mono text-[11px] tabular-nums text-slate-500">{pt.messages}</span>
                                <div className="flex h-32 w-full max-w-[44px] items-end rounded-lg bg-slate-100 p-1 dark:bg-slate-800/60">
                                  <div
                                    style={{ height: `${hPct}%` }}
                                    className="w-full rounded-md bg-blue-600 dark:bg-blue-500"
                                  />
                                </div>
                                <span className="font-mono text-[10px] text-slate-400">{pt.day.slice(5)}</span>
                              </div>
                            );
                          })
                        )}
                      </div>
                    </div>

                    <div className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-[#141A24]">
                      <h3 className="font-display text-sm font-semibold">View Once Breakdown</h3>
                      <p className="mt-0.5 text-xs text-slate-500">Consumption state across ephemeral media</p>
                      <div className="mt-6 space-y-4">
                        {[
                          { label: 'Opened (Consumed)', count: overviewQuery.data.stats.viewOnce.opened, color: 'bg-blue-600' },
                          { label: 'Unopened (Pending)', count: overviewQuery.data.stats.viewOnce.unopened, color: 'bg-amber-500' },
                          { label: 'Expired', count: overviewQuery.data.stats.viewOnce.expired, color: 'bg-slate-400' },
                        ].map((row) => {
                          const total = Math.max(
                            1,
                            overviewQuery.data.stats.viewOnce.opened +
                              overviewQuery.data.stats.viewOnce.unopened +
                              overviewQuery.data.stats.viewOnce.expired
                          );
                          const pct = Math.round((row.count / total) * 100);
                          return (
                            <div key={row.label}>
                              <div className="flex items-center justify-between text-xs">
                                <span className="text-slate-600 dark:text-slate-300">{row.label}</span>
                                <span className="font-mono tabular-nums font-semibold">{row.count}</span>
                              </div>
                              <div className="mt-1.5 h-2 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
                                <div className={`h-full ${row.color}`} style={{ width: `${pct}%` }} />
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                </>
              ) : null}
            </div>
          )}

          {/* 2. USERS */}
          {section === 'users' && (
            <div className="mx-auto max-w-6xl space-y-4">
              <div className="relative max-w-sm">
                <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  value={userSearch}
                  onChange={(e) => setUserSearch(e.target.value)}
                  placeholder="Search by username or display name..."
                  className="min-h-[42px] w-full rounded-xl border border-slate-200 bg-white pl-10 pr-3.5 text-sm outline-none focus:border-blue-600 dark:border-slate-800 dark:bg-[#141A24]"
                />
              </div>

              <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-[#141A24]">
                <table className="w-full text-left text-sm">
                  <thead className="border-b border-slate-200 text-xs text-slate-500 dark:border-slate-800">
                    <tr>
                      <th className="px-4 py-3 font-medium">User</th>
                      <th className="px-4 py-3 font-medium">Status</th>
                      <th className="px-4 py-3 font-medium">Registered</th>
                      <th className="px-4 py-3 text-right font-medium">Messages</th>
                      <th className="px-4 py-3 text-right font-medium">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200/70 dark:divide-slate-800/70">
                    {(usersQuery.data?.users || []).map((u) => (
                      <tr key={u.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/30">
                        <td className="px-4 py-3">
                          <div className="font-medium text-slate-900 dark:text-slate-100">{u.displayName}</div>
                          <div className="text-xs text-slate-500">
                            @{u.username}
                          </div>
                        </td>
                        <td className="px-4 py-3 text-xs">
                          <span
                            className={`font-medium ${
                              u.status === 'active'
                                ? 'text-emerald-600 dark:text-emerald-400'
                                : u.status === 'suspended'
                                  ? 'text-amber-600 dark:text-amber-400'
                                  : 'text-red-600'
                            }`}
                          >
                            {u.status}
                          </span>
                          {u.isOnline && <span className="ml-1.5 text-slate-400">· online</span>}
                        </td>
                        <td className="px-4 py-3 font-mono text-xs tabular-nums text-slate-500">
                          {new Date(u.createdAt).toLocaleDateString()}
                        </td>
                        <td className="px-4 py-3 text-right font-mono text-xs tabular-nums">{u.messageCount}</td>
                        <td className="px-4 py-3 text-right">
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => setSelectedUser(u)}
                              title="Inspect profile & activity"
                              className="rounded-lg px-2.5 py-1.5 text-xs font-medium text-blue-600 hover:bg-blue-50 dark:text-blue-400 dark:hover:bg-blue-950/30"
                            >
                              Inspect
                            </button>
                            {u.status === 'active' ? (
                              <button
                                type="button"
                                onClick={() =>
                                  setPendingAction({
                                    title: `Suspend @${u.username}?`,
                                    description: 'Active sessions will be terminated immediately.',
                                    confirmLabel: 'Suspend User',
                                    danger: true,
                                    onConfirm: async (reason) => {
                                      await inboxApi.admin.suspendUser(u.id, reason, user.username);
                                      queryClient.invalidateQueries({ queryKey: ['admin-users'] });
                                      addToast({ title: `@${u.username} suspended`, variant: 'info' });
                                    },
                                  })
                                }
                                className="rounded-lg p-1.5 text-amber-600 hover:bg-amber-50 dark:hover:bg-amber-950/30"
                                title="Suspend user"
                              >
                                <UserX className="h-4 w-4" />
                              </button>
                            ) : u.status === 'suspended' ? (
                              <button
                                type="button"
                                onClick={() =>
                                  setPendingAction({
                                    title: `Reactivate @${u.username}?`,
                                    description: 'This user will regain access to INBOX.',
                                    confirmLabel: 'Reactivate User',
                                    onConfirm: async (reason) => {
                                      await inboxApi.admin.reactivateUser(u.id, reason, user.username);
                                      queryClient.invalidateQueries({ queryKey: ['admin-users'] });
                                      addToast({ title: `@${u.username} reactivated`, variant: 'success' });
                                    },
                                  })
                                }
                                className="rounded-lg p-1.5 text-emerald-600 hover:bg-emerald-50 dark:hover:bg-emerald-950/30"
                                title="Reactivate user"
                              >
                                <UserCheck className="h-4 w-4" />
                              </button>
                            ) : null}

                            {u.status !== 'deleted' && (
                              <button
                                type="button"
                                onClick={() =>
                                  setPendingAction({
                                    title: `Permanently delete @${u.username}?`,
                                    description: 'This anonymizes the user profile and revokes all access permanently.',
                                    confirmLabel: 'Delete Account',
                                    danger: true,
                                    onConfirm: async (reason) => {
                                      await inboxApi.admin.deleteUser(u.id, reason, user.username);
                                      queryClient.invalidateQueries({ queryKey: ['admin-users'] });
                                      addToast({ title: 'Account deleted', variant: 'info' });
                                    },
                                  })
                                }
                                className="rounded-lg p-1.5 text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30"
                                title="Delete user"
                              >
                                <Trash2 className="h-4 w-4" />
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {selectedUser && (
                <div className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-[#141A24]">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <Activity className="h-4 w-4 text-blue-600" />
                      <h4 className="font-display text-sm font-semibold">
                        Activity Log · @{selectedUser.username}
                      </h4>
                    </div>
                    <button
                      type="button"
                      onClick={() => setSelectedUser(null)}
                      className="text-xs text-slate-400 hover:text-slate-600"
                    >
                      Close
                    </button>
                  </div>
                  <div className="mt-3 grid gap-4 md:grid-cols-2">
                    <div>
                      <div className="text-xs font-medium text-slate-500">Recent Messages</div>
                      <div className="mt-2 space-y-1.5 text-xs">
                        {(userActivityQuery.data?.recentMessages || []).map((m: any) => (
                          <div key={m.id} className="flex justify-between font-mono text-slate-600 dark:text-slate-300">
                            <span>{m.message_type}{m.is_view_once ? ' (View Once)' : ''}{m.is_unsent ? ' [Unsent]' : ''}</span>
                            <span>{new Date(m.created_at).toLocaleString()}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                    <div>
                      <div className="text-xs font-medium text-slate-500">Moderation History</div>
                      <div className="mt-2 space-y-1.5 text-xs">
                        {(userActivityQuery.data?.auditLogs || []).map((l: any) => (
                          <div key={l.id} className="text-slate-600 dark:text-slate-300">
                            <span className="font-semibold">{l.action}</span> — {l.reason}
                          </div>
                        ))}
                      </div>
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* 3. CONVERSATIONS */}
          {section === 'conversations' && (
            <div className="mx-auto max-w-6xl space-y-4">
              <div className="relative max-w-sm">
                <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  value={convSearch}
                  onChange={(e) => setConvSearch(e.target.value)}
                  placeholder="Search conversations by participant..."
                  className="min-h-[42px] w-full rounded-xl border border-slate-200 bg-white pl-10 pr-3.5 text-sm outline-none dark:border-slate-800 dark:bg-[#141A24]"
                />
              </div>

              <div className="grid gap-4 lg:grid-cols-12">
                <div className="space-y-2 lg:col-span-5">
                  {(convsQuery.data?.conversations || []).map((c: any) => (
                    <div
                      key={c.id}
                      className="flex items-center justify-between rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-[#141A24]"
                    >
                      <div className="min-w-0">
                        <div className="truncate text-sm font-semibold">
                          {c.participants.map((p: any) => `@${p.username}`).join(' · ')}
                        </div>
                        <div className="mt-0.5 truncate font-mono text-xs text-slate-400">
                          {c.lastMessagePreview || 'Conversation'} · {new Date(c.lastMessageAt).toLocaleDateString()}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          setPendingAction({
                            title: 'Inspect Private Conversation',
                            description: 'Viewing private conversation history creates an immutable audit log entry.',
                            confirmLabel: 'Open Conversation',
                            onConfirm: async (reason) => {
                              await handleInspectConversation(c.id, reason);
                            },
                          })
                        }
                        className="shrink-0 rounded-xl bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white dark:bg-blue-600"
                      >
                        Inspect
                      </button>
                    </div>
                  ))}
                </div>

                <div className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-[#141A24] lg:col-span-7">
                  {!inspectedConvData ? (
                    <div className="py-16 text-center text-xs text-slate-400">
                      Select a conversation and enter an audit reason to browse messages chronologically.
                    </div>
                  ) : (
                    <div className="space-y-4">
                      <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 pb-3 dark:border-slate-800">
                        <select
                          value={convTypeFilter}
                          onChange={(e) => setConvTypeFilter(e.target.value)}
                          className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-[#0B0E14]"
                        >
                          <option value="">All types</option>
                          <option value="text">Text</option>
                          <option value="image">Image</option>
                          <option value="video">Video</option>
                        </select>
                        <input
                          type="date"
                          value={convDateFilter}
                          onChange={(e) => setConvDateFilter(e.target.value)}
                          className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-[#0B0E14]"
                        />
                        <input
                          type="text"
                          value={convTextFilter}
                          onChange={(e) => setConvTextFilter(e.target.value)}
                          placeholder="Search message text..."
                          className="min-w-[140px] flex-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-[#0B0E14]"
                        />
                        <button
                          type="button"
                          onClick={() => inspectConvId && handleInspectConversation(inspectConvId, convReason)}
                          className="rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white"
                        >
                          Apply
                        </button>
                      </div>

                      <div className="max-h-[460px] space-y-2.5 overflow-y-auto">
                        {inspectedConvData.messages.map((m) => (
                          <div key={m.id} className="rounded-xl border border-slate-100 p-3 text-xs dark:border-slate-800">
                            <div className="flex items-center justify-between text-slate-400">
                              <span className="font-semibold text-slate-800 dark:text-slate-200">
                                @{m.senderUsername}
                                {m.isUnsent ? ' · [UNSENT ARCHIVED]' : ''}
                                {m.isViewOnce ? ' · [VIEW ONCE]' : ''}
                              </span>
                              <span className="font-mono">{new Date(m.createdAt).toLocaleString()}</span>
                            </div>
                            {m.body && <p className="mt-1.5 text-sm text-slate-900 dark:text-slate-100">{m.body}</p>}
                            {m.mediaUrl && m.messageType === 'image' && (
                              <img src={m.mediaUrl} alt="Audited media" className="mt-2 max-h-48 rounded-lg object-cover" />
                            )}
                            {m.mediaUrl && m.messageType === 'video' && (
                              <video src={m.mediaUrl} controls className="mt-2 max-h-48 rounded-lg" />
                            )}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* 4. MESSAGES */}
          {section === 'messages' && (
            <div className="mx-auto max-w-6xl space-y-4">
              <div className="flex flex-wrap gap-3">
                <input
                  type="text"
                  value={msgSearch}
                  onChange={(e) => setMsgSearch(e.target.value)}
                  placeholder="Search message text or sender..."
                  className="min-h-[42px] w-full max-w-xs rounded-xl border border-slate-200 bg-white px-3.5 text-sm dark:border-slate-800 dark:bg-[#141A24]"
                />
                <select
                  value={msgTypeFilter}
                  onChange={(e) => setMsgTypeFilter(e.target.value)}
                  className="min-h-[42px] rounded-xl border border-slate-200 bg-white px-3 text-sm dark:border-slate-800 dark:bg-[#141A24]"
                >
                  <option value="">All types</option>
                  <option value="text">Text</option>
                  <option value="image">Image</option>
                  <option value="video">Video</option>
                </select>
              </div>

              <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-[#141A24]">
                <table className="w-full text-left text-sm">
                  <thead className="border-b border-slate-200 text-xs text-slate-500 dark:border-slate-800">
                    <tr>
                      <th className="px-4 py-3 font-medium">Sender</th>
                      <th className="px-4 py-3 font-medium">Type</th>
                      <th className="px-4 py-3 font-medium">Preview</th>
                      <th className="px-4 py-3 font-medium">State</th>
                      <th className="px-4 py-3 font-medium">Created</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200/70 dark:divide-slate-800/70">
                    {(messagesQuery.data?.messages || []).map((m: any) => (
                      <tr key={m.id}>
                        <td className="px-4 py-2.5 text-xs font-medium">@{m.sender_username}</td>
                        <td className="px-4 py-2.5 text-xs text-slate-500">{m.message_type}</td>
                        <td className="max-w-xs truncate px-4 py-2.5 text-xs">
                          {m.is_unsent ? '[Archived in Unsent Vault]' : m.body || '[Media attachment]'}
                        </td>
                        <td className="px-4 py-2.5 text-xs text-slate-500">
                          {m.is_unsent ? 'Unsent' : m.is_view_once ? 'View Once' : 'Active'}
                        </td>
                        <td className="px-4 py-2.5 font-mono text-xs tabular-nums text-slate-400">
                          {new Date(m.created_at).toLocaleString()}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* 5. UNSENT MESSAGES ARCHIVE */}
          {section === 'unsent' && (
            <div className="mx-auto max-w-6xl space-y-4">
              <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                <ShieldAlert className="h-4 w-4 text-amber-500" />
                <span>Protected archive. Revealing original unsent text or media requires an audit reason.</span>
              </div>

              <div className="space-y-3">
                {(unsentQuery.data?.records || []).length === 0 ? (
                  <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-400 dark:border-slate-800 dark:bg-[#141A24]">
                    No unsent messages archived yet.
                  </div>
                ) : (
                  unsentQuery.data!.records.map((rec: UnsentArchiveRow) => {
                    const revealed = revealedUnsent[rec.id];
                    return (
                      <div
                        key={rec.id}
                        className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-[#141A24]"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="text-xs">
                            <span className="font-semibold">@{rec.sender_username}</span>
                            <span className="text-slate-400"> → @{rec.recipient_username || 'unknown'}</span>
                            <span className="text-slate-400"> · {rec.message_type}</span>
                            <span className="text-slate-400"> · Unsent by @{rec.actor_username}</span>
                          </div>
                          <div className="font-mono text-[11px] tabular-nums text-slate-400">
                            Sent {new Date(rec.original_created_at).toLocaleString()} · Unsent{' '}
                            {new Date(rec.unsent_at).toLocaleString()}
                          </div>
                        </div>

                        {revealed ? (
                          <div className="mt-3 rounded-xl border border-slate-200 bg-slate-50 p-3 dark:border-slate-700 dark:bg-[#0B0E14]">
                            {revealed.originalBody && <p className="text-sm">{revealed.originalBody}</p>}
                            {revealed.signedUrl && rec.message_type === 'image' && (
                              <img src={revealed.signedUrl} alt="Archived unsent media" className="mt-2 max-h-60 rounded-lg" />
                            )}
                            {revealed.signedUrl && rec.message_type === 'video' && (
                              <video src={revealed.signedUrl} controls className="mt-2 max-h-60 rounded-lg" />
                            )}
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() =>
                              setPendingAction({
                                title: 'Inspect Unsent Message Content',
                                description: 'Provide a reason for inspecting this archived unsent message. This action is logged.',
                                confirmLabel: 'Reveal Content',
                                onConfirm: async (reason) => {
                                  const data = await inboxApi.admin.inspectUnsent(rec, reason, user.username);
                                  setRevealedUnsent((prev) => ({ ...prev, [rec.id]: data }));
                                  queryClient.invalidateQueries({ queryKey: ['admin-audit'] });
                                },
                              })
                            }
                            className="mt-3 inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white dark:bg-blue-600"
                          >
                            <Eye className="h-3.5 w-3.5" />
                            <span>Inspect Original Content</span>
                          </button>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          )}

          {/* 6. VIEW ONCE RECORDS */}
          {section === 'view_once' && (
            <div className="mx-auto max-w-6xl space-y-3">
              {(viewOnceQuery.data?.records || []).length === 0 ? (
                <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-400 dark:border-slate-800 dark:bg-[#141A24]">
                  No View Once records yet.
                </div>
              ) : (
                viewOnceQuery.data!.records.map((vo) => {
                  const revealed = revealedViewOnce[vo.message_id];
                  return (
                    <div
                      key={vo.message_id}
                      className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-[#141A24]"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <div>
                          <span className="font-semibold">@{vo.sender_username}</span> →{' '}
                          <span className="font-semibold">@{vo.recipient_username}</span> · {vo.media_kind} ·{' '}
                          <span className="font-medium capitalize">{vo.status}</span>
                        </div>
                        <div className="font-mono text-[11px] tabular-nums text-slate-400">
                          Sent {new Date(vo.created_at).toLocaleString()}
                          {vo.first_opened_at ? ` · Opened ${new Date(vo.first_opened_at).toLocaleString()}` : ''}
                          {` · Expires ${new Date(vo.expires_at).toLocaleDateString()}`}
                        </div>
                      </div>

                      {revealed ? (
                        <div className="mt-3">
                          {revealed.mediaKind === 'image' ? (
                            <img src={revealed.signedUrl} alt="Audited View Once" className="max-h-64 rounded-xl" />
                          ) : (
                            <video src={revealed.signedUrl} controls className="max-h-64 rounded-xl" />
                          )}
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() =>
                            setPendingAction({
                              title: 'Inspect View Once Media',
                              description: 'Controlled admin media inspection requires an audit reason and is permanently logged.',
                              confirmLabel: 'Inspect Media',
                              onConfirm: async (reason) => {
                                const res = await inboxApi.admin.inspectViewOnce(vo, reason, user.username);
                                setRevealedViewOnce((prev) => ({ ...prev, [vo.message_id]: res }));
                                queryClient.invalidateQueries({ queryKey: ['admin-audit'] });
                              },
                            })
                          }
                          className="mt-3 inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white dark:bg-blue-600"
                        >
                          <Eye className="h-3.5 w-3.5" />
                          <span>Inspect Media</span>
                        </button>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          )}

          {/* 7. MEDIA LIBRARY */}
          {section === 'media' && (
            <div className="mx-auto grid max-w-6xl grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4">
              {(mediaQuery.data?.items || []).map((item: any) => (
                <div
                  key={item.id}
                  className="overflow-hidden rounded-2xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-[#141A24]"
                >
                  <div className="flex aspect-square items-center justify-center bg-slate-100 dark:bg-[#0B0E14]">
                    {item.previewUrl ? (
                      item.media_kind === 'image' ? (
                        <img src={item.previewUrl} alt="Uploaded asset" className="h-full w-full object-cover" />
                      ) : (
                        <video src={item.previewUrl} controls className="h-full w-full object-cover" />
                      )
                    ) : (
                      <div className="px-3 text-center text-xs text-slate-400">
                        {item.isUnsent ? 'Unsent (Inspect in Archive)' : 'View Once (Inspect in Records)'}
                      </div>
                    )}
                  </div>
                  <div className="p-3 text-xs">
                    <div className="font-medium">@{item.uploader_username}</div>
                    <div className="mt-0.5 font-mono text-[11px] text-slate-400">
                      {item.mime_type} · {(item.byte_size / 1024).toFixed(0)} KB
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* 8. REPORTS */}
          {section === 'reports' && (
            <div className="mx-auto max-w-5xl space-y-3">
              {(reportsQuery.data?.reports || []).length === 0 ? (
                <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-400 dark:border-slate-800 dark:bg-[#141A24]">
                  No user reports submitted.
                </div>
              ) : (
                reportsQuery.data!.reports.map((r: any) => (
                  <div
                    key={r.id}
                    className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-[#141A24]"
                  >
                    <div>
                      <div className="text-sm font-semibold">
                        @{r.reporter_username} reported @{r.reported_username}
                      </div>
                      <p className="mt-1 text-xs text-slate-600 dark:text-slate-300">{r.reason}</p>
                      <div className="mt-1 font-mono text-[11px] text-slate-400">
                        Status: {r.status} · {new Date(r.created_at).toLocaleString()}
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      {(['resolved', 'dismissed'] as const).map((nextStatus) => (
                        <button
                          key={nextStatus}
                          type="button"
                          onClick={() =>
                            setPendingAction({
                              title: `Mark report as ${nextStatus}`,
                              description: 'Record a moderation decision note.',
                              confirmLabel: `Mark ${nextStatus}`,
                              onConfirm: async (reason) => {
                                await inboxApi.admin.updateReportStatus(r.id, nextStatus, reason, user.username);
                                queryClient.invalidateQueries({ queryKey: ['admin-reports'] });
                                queryClient.invalidateQueries({ queryKey: ['admin-audit'] });
                              },
                            })
                          }
                          className="rounded-xl border border-slate-200 px-3 py-1.5 text-xs font-medium capitalize hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800"
                        >
                          {nextStatus}
                        </button>
                      ))}
                    </div>
                  </div>
                ))
              )}
            </div>
          )}

          {/* 9. AUDIT LOGS */}
          {section === 'audit' && (
            <div className="mx-auto max-w-6xl overflow-x-auto rounded-2xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-[#141A24]">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-slate-200 text-xs text-slate-500 dark:border-slate-800">
                  <tr>
                    <th className="px-4 py-3 font-medium">Admin</th>
                    <th className="px-4 py-3 font-medium">Action</th>
                    <th className="px-4 py-3 font-medium">Target</th>
                    <th className="px-4 py-3 font-medium">Reason</th>
                    <th className="px-4 py-3 font-medium">Timestamp</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200/70 dark:divide-slate-800/70">
                  {(auditQuery.data?.logs || []).map((log) => (
                    <tr key={log.id}>
                      <td className="px-4 py-2.5 text-xs font-semibold">@{log.admin_username}</td>
                      <td className="px-4 py-2.5 font-mono text-xs">{log.action}</td>
                      <td className="px-4 py-2.5 font-mono text-xs text-slate-500">
                        {log.target_type}:{log.target_id.slice(0, 8)}
                      </td>
                      <td className="max-w-sm px-4 py-2.5 text-xs text-slate-700 dark:text-slate-300">{log.reason}</td>
                      <td className="px-4 py-2.5 font-mono text-xs tabular-nums text-slate-400">
                        {new Date(log.created_at).toLocaleString()}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {/* 10. SETTINGS */}
          {section === 'settings' && (
            <div className="mx-auto max-w-lg rounded-2xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-[#141A24]">
              <h3 className="font-display text-base font-semibold">Platform Configuration</h3>
              {settingsQuery.isLoading ? (
                <div className="mt-4 h-40 animate-pulse rounded-xl bg-slate-100 dark:bg-slate-800" />
              ) : (
                <form onSubmit={handleSaveSettings} className="mt-5 space-y-4">
                  <div>
                    <label className="block text-xs font-medium text-slate-600 dark:text-slate-300">
                      View Once Expiration Retention (Hours)
                    </label>
                    <input
                      type="number"
                      min={1}
                      max={720}
                      value={retentionHours}
                      onChange={(e) => setRetentionHours(Number(e.target.value))}
                      className="mt-1.5 min-h-[42px] w-full rounded-xl border border-slate-200 bg-slate-50 px-3 text-sm dark:border-slate-700 dark:bg-[#0B0E14]"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-600 dark:text-slate-300">
                      Max Upload Size (MB)
                    </label>
                    <input
                      type="number"
                      min={1}
                      max={50}
                      value={maxUploadMb}
                      onChange={(e) => setMaxUploadMb(Number(e.target.value))}
                      className="mt-1.5 min-h-[42px] w-full rounded-xl border border-slate-200 bg-slate-50 px-3 text-sm dark:border-slate-700 dark:bg-[#0B0E14]"
                    />
                  </div>
                  <label className="flex items-center gap-2.5 text-sm">
                    <input
                      type="checkbox"
                      checked={allowRegistration}
                      onChange={(e) => setAllowRegistration(e.target.checked)}
                      className="h-4 w-4 rounded border-slate-300 text-blue-600"
                    />
                    <span>Allow new user registration</span>
                  </label>
                  <div>
                    <label className="block text-xs font-medium text-slate-600 dark:text-slate-300">
                      Audit Reason for Change
                    </label>
                    <input
                      type="text"
                      required
                      minLength={3}
                      value={settingsReason}
                      onChange={(e) => setSettingsReason(e.target.value)}
                      placeholder="Explain why settings are being updated..."
                      className="mt-1.5 min-h-[42px] w-full rounded-xl border border-slate-200 bg-slate-50 px-3 text-sm dark:border-slate-700 dark:bg-[#0B0E14]"
                    />
                  </div>
                  <button
                    type="submit"
                    className="min-h-[44px] w-full rounded-xl bg-blue-600 text-sm font-semibold text-white hover:bg-blue-700"
                  >
                    Save Settings
                  </button>
                </form>
              )}
            </div>
          )}
        </main>
      </div>

      <ConfirmDialog
        open={Boolean(pendingAction)}
        title={pendingAction?.title || ''}
        description={pendingAction?.description || ''}
        confirmLabel={pendingAction?.confirmLabel || 'Confirm'}
        danger={pendingAction?.danger}
        requireReason
        loading={actionLoading}
        onCancel={() => setPendingAction(null)}
        onConfirm={executeConfirmAction}
      />
    </div>
  );
}
