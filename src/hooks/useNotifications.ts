import { useCallback, useEffect, useState } from 'react';
import {
  dismissNotificationBanner,
  getNotificationPermission,
  getNotificationsUserEnabled,
  isNotificationBannerDismissed,
  isNotificationsSupported,
  requestBrowserNotificationPermission,
  setNotificationsUserEnabled,
  showBrowserNotification,
} from '../lib/notifications';

export function useNotifications() {
  const [supported] = useState(() => isNotificationsSupported());
  const [permission, setPermission] = useState<NotificationPermission | 'unsupported'>(() =>
    getNotificationPermission()
  );
  const [enabled, setEnabled] = useState<boolean>(() => getNotificationsUserEnabled());
  const [bannerDismissed, setBannerDismissed] = useState<boolean>(() => isNotificationBannerDismissed());

  useEffect(() => {
    const syncPermission = () => {
      setPermission(getNotificationPermission());
    };
    window.addEventListener('focus', syncPermission);
    document.addEventListener('visibilitychange', syncPermission);
    return () => {
      window.removeEventListener('focus', syncPermission);
      document.removeEventListener('visibilitychange', syncPermission);
    };
  }, []);

  const requestAndEnable = useCallback(async (): Promise<NotificationPermission | 'unsupported'> => {
    const next = await requestBrowserNotificationPermission();
    setPermission(next);
    if (next === 'granted') {
      setEnabled(true);
    }
    return next;
  }, []);

  const toggleEnabled = useCallback(async () => {
    if (permission === 'default') {
      await requestAndEnable();
      return;
    }
    if (permission === 'granted') {
      const next = !enabled;
      setNotificationsUserEnabled(next);
      setEnabled(next);
    }
  }, [permission, enabled, requestAndEnable]);

  const dismissBanner = useCallback(() => {
    dismissNotificationBanner();
    setBannerDismissed(true);
  }, []);

  const sendTestNotification = useCallback(async () => {
    const perm = permission === 'granted' ? 'granted' : await requestAndEnable();
    if (perm !== 'granted') return false;
    return showBrowserNotification({
      title: 'INBOX Notifications Active',
      body: 'Strong chime, vibration, and top pop-down alerts are now active.',
      tag: `inbox-test-${Date.now()}`,
    });
  }, [permission, requestAndEnable]);

  return {
    supported,
    permission,
    enabled: permission === 'granted' && enabled,
    bannerDismissed,
    requestAndEnable,
    toggleEnabled,
    dismissBanner,
    sendTestNotification,
  };
}
