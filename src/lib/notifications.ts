const PREF_ENABLED_KEY = 'inbox_notifications_enabled';
const PREF_DISMISSED_KEY = 'inbox_notifications_banner_dismissed';

let sharedAudioCtx: AudioContext | null = null;
let audioUnlockWired = false;

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) return null;
  if (!sharedAudioCtx || sharedAudioCtx.state === 'closed') {
    sharedAudioCtx = new AudioCtx();
  }
  return sharedAudioCtx;
}

export function initNotificationAudioUnlock(): () => void {
  if (typeof window === 'undefined' || audioUnlockWired) return () => {};
  audioUnlockWired = true;

  const unlock = () => {
    const ctx = getAudioContext();
    if (ctx && ctx.state === 'suspended') {
      void ctx.resume().catch(() => {});
    }
  };

  window.addEventListener('pointerdown', unlock, { passive: true });
  window.addEventListener('keydown', unlock, { passive: true });

  return () => {
    window.removeEventListener('pointerdown', unlock);
    window.removeEventListener('keydown', unlock);
    audioUnlockWired = false;
  };
}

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

export function triggerNotificationVibration(): void {
  if (typeof navigator === 'undefined') return;
  try {
    if (typeof navigator.vibrate === 'function') {
      navigator.vibrate([220, 80, 260]);
    }
  } catch {
    // ignore vibration errors
  }
}

export function playMessagePing(): void {
  if (typeof window === 'undefined') return;
  if (!getNotificationsUserEnabled()) return;
  try {
    const ctx = getAudioContext();
    if (!ctx) return;
    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => {});
    }

    const now = ctx.currentTime;

    // Clear, strong two-note messenger chime (A5 -> E6)
    const notes = [
      { freq: 880, start: 0, duration: 0.14, peak: 0.34 },
      { freq: 1318.5, start: 0.11, duration: 0.24, peak: 0.38 },
    ];

    for (const note of notes) {
      const osc = ctx.createOscillator();
      const harmonic = ctx.createOscillator();
      const gain = ctx.createGain();

      osc.type = 'triangle';
      osc.frequency.setValueAtTime(note.freq, now + note.start);

      harmonic.type = 'sine';
      harmonic.frequency.setValueAtTime(note.freq * 2, now + note.start);

      const harmonicGain = ctx.createGain();
      harmonicGain.gain.setValueAtTime(0.18, now + note.start);

      gain.gain.setValueAtTime(0.0001, now + note.start);
      gain.gain.linearRampToValueAtTime(note.peak, now + note.start + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + note.start + note.duration);

      osc.connect(gain);
      harmonic.connect(harmonicGain);
      harmonicGain.connect(gain);
      gain.connect(ctx.destination);

      osc.start(now + note.start);
      harmonic.start(now + note.start);
      osc.stop(now + note.start + note.duration + 0.02);
      harmonic.stop(now + note.start + note.duration + 0.02);
    }
  } catch {
    // ignore audio restrictions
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

  const options: NotificationOptions & {
    renotify?: boolean;
    vibrate?: number[];
    actions?: Array<{ action: string; title: string }>;
  } = {
    body: payload.body,
    icon: '/pwa-192x192.png',
    badge: '/pwa-192x192.png',
    tag: payload.tag || `inbox-msg-${Date.now()}`,
    renotify: true,
    silent: false,
    requireInteraction: true,
    vibrate: [240, 100, 240, 100, 320],
    actions: payload.conversationId ? [{ action: 'open', title: 'Open Chat' }] : undefined,
    data: {
      conversationId: payload.conversationId || null,
    },
  };

  // Prefer ServiceWorkerRegistration.showNotification() so Android Chrome shows rich interactive alerts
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
