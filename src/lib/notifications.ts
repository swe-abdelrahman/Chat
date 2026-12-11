const PREF_ENABLED_KEY = 'inbox_notifications_enabled';
const PREF_DISMISSED_KEY = 'inbox_notifications_banner_dismissed';

export function isNotificationsSupported(): boolean {
  return typeof window !== 'undefined' && 'Notification' in window;
}

export function getNotificationPermission(): NotificationPermission | 'unsupported' {
  if (!isNotificationsSupported()) return 'unsupported';
  return Notification.permission;
}

export function getNotificationsUserEnabled(): boolean {
  try {
    const val = localStorage.getItem(PREF_ENABLED_KEY);
    return val === null ? true : val === 'true';
  } catch {
    return true;
  }
}

export function setNotificationsUserEnabled(enabled: boolean): void {
  try {
    localStorage.setItem(PREF_ENABLED_KEY, enabled ? 'true' : 'false');
  } catch {
    // ignore storage errors
  }
}

export function isNotificationBannerDismissed(): boolean {
  try {
    return localStorage.getItem(PREF_DISMISSED_KEY) === 'true';
  } catch {
    return false;
  }
}

export function dismissNotificationBanner(): void {
  try {
    localStorage.setItem(PREF_DISMISSED_KEY, 'true');
  } catch {
    // ignore
  }
}

export async function requestBrowserNotificationPermission(): Promise<NotificationPermission | 'unsupported'> {
  if (!isNotificationsSupported()) return 'unsupported';
  try {
    const result = await Notification.requestPermission();
    if (result === 'granted') {
      setNotificationsUserEnabled(true);
    }
    return result;
  } catch {
    return Notification.permission;
  }
}

export function playMessagePing(): void {
  if (typeof window === 'undefined') return;
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(740, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(980, ctx.currentTime + 0.08);
    gain.gain.setValueAtTime(0.05, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.16);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.17);
    osc.onended = () => {
      void ctx.close().catch(() => {});
    };
  } catch {
    // ignore audio autoplay restrictions
  }
}

export async function showBrowserNotification(payload: {
  title: string;
  body: string;
  tag?: string;
  conversationId?: string;
  onSelectConversation?: (conversationId: string) => void;
}): Promise<boolean> {
  if (!isNotificationsSupported()) return false;
  if (Notification.permission !== 'granted') return false;
  if (!getNotificationsUserEnabled()) return false;

  const options: NotificationOptions & { renotify?: boolean } = {
    body: payload.body,
    icon: '/pwa-192x192.png',
    badge: '/pwa-192x192.png',
    tag: payload.tag || 'inbox-message',
    renotify: true,
    data: {
      conversationId: payload.conversationId || null,
    },
  };

  // Prefer ServiceWorkerRegistration.showNotification() so Android Chrome works reliably
  if ('serviceWorker' in navigator) {
    try {
      const reg = await Promise.race([
        navigator.serviceWorker.ready,
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 1200)),
      ]);
      if (reg && 'showNotification' in reg) {
        await reg.showNotification(payload.title, options);
        return true;
      }
    } catch {
      // fall through to window.Notification
    }
  }

  try {
    const notif = new Notification(payload.title, options);
    notif.onclick = () => {
      window.focus();
      if (payload.conversationId && payload.onSelectConversation) {
        payload.onSelectConversation(payload.conversationId);
      }
      notif.close();
    };
    return true;
  } catch {
    return false;
  }
}
