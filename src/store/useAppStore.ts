import { create } from 'zustand';
import type { ConversationSummary, GroupInviteItem, MessageItem, UserProfile } from '../types/inbox';

export interface ToastMessage {
  id: string;
  title: string;
  variant: 'info' | 'success' | 'error';
  actionLabel?: string;
  onAction?: () => void;
}

export interface HeadsUpAlert {
  id: string;
  title: string;
  body: string;
  conversationId?: string | null;
  avatarUrl?: string | null;
  isGroup?: boolean;
}

interface AppState {
  authReady: boolean;
  needsOnboarding: boolean;
  pendingGoogleUser: {
    uid: string;
    email: string;
    suggestedDisplayName: string;
    photoUrl: string | null;
  } | null;
  user: UserProfile | null;
  isAdmin: boolean;
  postLoginChoicePending: boolean;
  activeMode: 'chat' | 'admin';
  activeConversationId: string | null;
  conversations: ConversationSummary[];
  groupInvites: GroupInviteItem[];
  messagesByConv: Record<string, MessageItem[]>;
  messageLimits: Record<string, number>;
  hasMoreByConv: Record<string, boolean>;
  theme: 'light' | 'dark';
  onlineMap: Record<string, { isOnline: boolean; lastSeenAt: string }>;
  typingMap: Record<string, Record<string, boolean>>;
  toasts: ToastMessage[];
  headsUpAlerts: HeadsUpAlert[];

  setAuthReady: (ready: boolean) => void;
  setPendingGoogleOnboarding: (
    pending: { uid: string; email: string; suggestedDisplayName: string; photoUrl: string | null } | null
  ) => void;
  setSession: (payload: {
    user: UserProfile | null;
    isAdmin: boolean;
    promptAdminChoice?: boolean;
  }) => void;
  updateUser: (user: UserProfile) => void;
  setActiveMode: (mode: 'chat' | 'admin') => void;
  dismissPostLoginChoice: (choice: 'chat' | 'admin') => void;
  setActiveConversationId: (id: string | null) => void;
  setConversations: (conversations: ConversationSummary[]) => void;
  setGroupInvites: (invites: GroupInviteItem[]) => void;
  setConversationMessages: (convId: string, messages: MessageItem[], hasMore: boolean) => void;
  increaseMessageLimit: (convId: string) => void;
  toggleTheme: () => void;
  setTheme: (theme: 'light' | 'dark') => void;
  setPresence: (userId: string, isOnline: boolean, lastSeenAt: string) => void;
  setTyping: (conversationId: string, userId: string, isTyping: boolean) => void;
  addToast: (toast: Omit<ToastMessage, 'id'>) => void;
  removeToast: (id: string) => void;
  addHeadsUpAlert: (alert: Omit<HeadsUpAlert, 'id'>) => void;
  dismissHeadsUpAlert: (id: string) => void;
  clearSession: () => void;
}

function getInitialTheme(): 'light' | 'dark' {
  try {
    const saved = localStorage.getItem('inbox_theme');
    if (saved === 'dark' || saved === 'light') return saved;
  } catch {
    // ignore
  }
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

export function applyThemeClass(theme: 'light' | 'dark'): void {
  const root = document.documentElement;
  if (theme === 'dark') {
    root.classList.add('dark');
  } else {
    root.classList.remove('dark');
  }
  try {
    localStorage.setItem('inbox_theme', theme);
  } catch {
    // ignore
  }
}

export const useAppStore = create<AppState>((set, get) => ({
  authReady: false,
  needsOnboarding: false,
  pendingGoogleUser: null,
  user: null,
  isAdmin: false,
  postLoginChoicePending: false,
  activeMode: 'chat',
  activeConversationId: null,
  conversations: [],
  groupInvites: [],
  messagesByConv: {},
  messageLimits: {},
  hasMoreByConv: {},
  theme: getInitialTheme(),
  onlineMap: {},
  typingMap: {},
  toasts: [],
  headsUpAlerts: [],

  setAuthReady: (authReady) => set({ authReady }),

  setPendingGoogleOnboarding: (pending) =>
    set({
      needsOnboarding: Boolean(pending),
      pendingGoogleUser: pending,
      user: null,
      isAdmin: false,
    }),

  setSession: ({ user, isAdmin, promptAdminChoice }) =>
    set({
      user,
      isAdmin,
      needsOnboarding: false,
      pendingGoogleUser: null,
      postLoginChoicePending: Boolean(isAdmin && promptAdminChoice),
      activeMode: isAdmin ? get().activeMode : 'chat',
    }),

  updateUser: (user) => set({ user }),

  setActiveMode: (activeMode) =>
    set((s) => ({
      activeMode: s.isAdmin ? activeMode : 'chat',
    })),

  dismissPostLoginChoice: (choice) =>
    set((s) => ({
      postLoginChoicePending: false,
      activeMode: s.isAdmin ? choice : 'chat',
    })),

  setActiveConversationId: (activeConversationId) => set({ activeConversationId }),

  setConversations: (conversations) => set({ conversations }),

  setGroupInvites: (groupInvites) => set({ groupInvites }),

  setConversationMessages: (convId, messages, hasMore) =>
    set((s) => ({
      messagesByConv: { ...s.messagesByConv, [convId]: messages },
      hasMoreByConv: { ...s.hasMoreByConv, [convId]: hasMore },
    })),

  increaseMessageLimit: (convId) =>
    set((s) => ({
      messageLimits: {
        ...s.messageLimits,
        [convId]: (s.messageLimits[convId] || 30) + 30,
      },
    })),

  toggleTheme: () => {
    const next = get().theme === 'dark' ? 'light' : 'dark';
    applyThemeClass(next);
    set({ theme: next });
  },

  setTheme: (theme) => {
    applyThemeClass(theme);
    set({ theme });
  },

  setPresence: (userId, isOnline, lastSeenAt) =>
    set((s) => ({
      onlineMap: {
        ...s.onlineMap,
        [userId]: { isOnline, lastSeenAt },
      },
    })),

  setTyping: (conversationId, userId, isTyping) =>
    set((s) => ({
      typingMap: {
        ...s.typingMap,
        [conversationId]: {
          ...(s.typingMap[conversationId] || {}),
          [userId]: isTyping,
        },
      },
    })),

  addToast: (toast) => {
    const id = Math.random().toString(36).slice(2, 10);
    set((s) => ({ toasts: [...s.toasts, { ...toast, id }] }));
    setTimeout(() => {
      get().removeToast(id);
    }, 5000);
  },

  removeToast: (id) =>
    set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),

  addHeadsUpAlert: (alert) => {
    const id = Math.random().toString(36).slice(2, 10);
    set((s) => ({
      headsUpAlerts: [...s.headsUpAlerts.slice(-1), { ...alert, id }],
    }));
    setTimeout(() => {
      get().dismissHeadsUpAlert(id);
    }, 5500);
  },

  dismissHeadsUpAlert: (id) =>
    set((s) => ({ headsUpAlerts: s.headsUpAlerts.filter((a) => a.id !== id) })),

  clearSession: () =>
    set({
      needsOnboarding: false,
      pendingGoogleUser: null,
      user: null,
      isAdmin: false,
      postLoginChoicePending: false,
      activeMode: 'chat',
      activeConversationId: null,
      conversations: [],
      groupInvites: [],
      messagesByConv: {},
      messageLimits: {},
      hasMoreByConv: {},
      typingMap: {},
      headsUpAlerts: [],
    }),
}));
