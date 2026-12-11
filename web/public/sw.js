self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

async function clearMatchingNotifications({ sessionId = null, approvalId = null, clearAll = false } = {}) {
  try {
    const notifications = await self.registration.getNotifications();
    for (const n of notifications) {
      const d = n.data || {};
      const shouldClose =
        clearAll ||
        (approvalId && d.approvalId === approvalId) ||
        (sessionId && d.sessionId === sessionId) ||
        d.type === 'done' ||
        d.type === 'info';
      if (shouldClose) {
        n.close();
      }
    }
    if (clearAll && self.navigator && typeof self.navigator.clearAppBadge === 'function') {
      await self.navigator.clearAppBadge().catch(() => {});
    }
  } catch {
    // ignore platform limitations
  }
}

self.addEventListener('push', (event) => {
  let data = {
    title: 'Kite',
    body: 'Agent 有新动态',
    tag: 'kite-default',
    url: '/',
    sessionId: null,
    approvalId: null,
    type: 'info',
  };

  if (event.data) {
    try {
      data = { ...data, ...event.data.json() };
    } catch {
      data.body = event.data.text();
    }
  }

  // iOS WebKit does not honor `renotify: true` — reusing the same `tag` silently replaces
  // an existing notification without alerting or waking the screen. Use a unique tag per event
  // for completion/error alerts so every finished turn pops up reliably on lock screen.
  const effectiveTag =
    data.type === 'done' || data.type === 'error'
      ? `${data.tag || 'kite-done'}-${data.timestamp || Date.now()}`
      : data.tag;

  // Always call showNotification() to comply strictly with Apple Web Push userVisibleOnly policy
  event.waitUntil(
    self.registration.showNotification(data.title, {
      body: data.body,
      tag: effectiveTag,
      icon: '/icon-192.png?v=3',
      badge: '/icon-192.png?v=3',
      renotify: true,
      requireInteraction: data.type === 'approval',
      data: {
        url: data.url || '/',
        sessionId: data.sessionId || null,
        approvalId: data.approvalId || null,
        type: data.type || 'info',
      },
    })
  );
});

self.addEventListener('message', (event) => {
  if (event.data?.type === 'KITE_CLEAR_NOTIFICATIONS') {
    event.waitUntil(
      clearMatchingNotifications({
        sessionId: event.data.sessionId || null,
        approvalId: event.data.approvalId || null,
        clearAll: Boolean(event.data.clearAll),
      })
    );
  }
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const payload = event.notification.data || {};
  const targetUrl = payload.url || '/';

  event.waitUntil(
    Promise.all([
      clearMatchingNotifications({
        sessionId: payload.sessionId || null,
        approvalId: payload.approvalId || null,
        clearAll: true,
      }),
      self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
        for (const client of clients) {
          if ('focus' in client) {
            client.focus();
            client.postMessage({
              type: 'KITE_FOCUS_SESSION',
              sessionId: payload.sessionId || null,
              approvalId: payload.approvalId || null,
            });
            return;
          }
        }
        if (self.clients.openWindow) {
          return self.clients.openWindow(targetUrl);
        }
      }),
    ])
  );
});
