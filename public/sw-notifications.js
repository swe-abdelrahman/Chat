self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const data = event.notification.data || {};
  const conversationId = data.conversationId || null;

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      for (const client of clientList) {
        if ('focus' in client) {
          client.focus();
          if (conversationId) {
            client.postMessage({ type: 'OPEN_CONVERSATION', conversationId });
          }
          return;
        }
      }
      if (self.clients.openWindow) {
        const targetUrl = conversationId ? `/?conv=${encodeURIComponent(conversationId)}` : '/';
        return self.clients.openWindow(targetUrl);
      }
    })
  );
});
