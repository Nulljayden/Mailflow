// Mailflow service worker: shows new-mail notifications even when no Mail tab is open.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('push', (event) => {
  let d = {};
  try { d = event.data ? event.data.json() : {}; } catch { d = { body: event.data?.text() || '' }; }
  event.waitUntil((async () => {
    // App icon badge (installed app on desktop / phone home screen)
    if (typeof d.unread === 'number' && self.navigator.setAppBadge) {
      try { if (d.unread > 0) await self.navigator.setAppBadge(d.unread); else await self.navigator.clearAppBadge(); } catch { /* unsupported */ }
    }
    await self.registration.showNotification(d.title || 'New mail', {
      body: d.body || '',
      icon: '/icon-192.png',
      badge: '/badge-96.png',
      tag: d.tag || undefined,
      renotify: !!d.tag,
      timestamp: d.timestamp || Date.now(),
      data: { url: d.url || '/' },
    });
    // Let open tabs refresh their message list right away.
    const tabs = await self.clients.matchAll({ type: 'window' });
    for (const t of tabs) t.postMessage({ type: 'mailflow:newmail' });
  })());
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = new URL(event.notification.data?.url || '/', self.location.origin).href;
  event.waitUntil((async () => {
    const tabs = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const t of tabs) {
      if (new URL(t.url).origin === self.location.origin) {
        await t.focus();
        t.postMessage({ type: 'mailflow:open', url });
        return;
      }
    }
    await self.clients.openWindow(url);
  })());
});

// The browser rotated the subscription: register the new one (uses the signed-in session cookie).
self.addEventListener('pushsubscriptionchange', (event) => {
  event.waitUntil((async () => {
    const { publicKey } = await (await fetch('/api/push/key', { credentials: 'same-origin' })).json();
    const raw = atob(publicKey.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (publicKey.length % 4)) % 4));
    const sub = await self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: Uint8Array.from(raw, (c) => c.charCodeAt(0)) });
    await fetch('/api/push/subscribe', {
      method: 'POST', credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', 'X-Mailflow': '1' },
      body: JSON.stringify({ subscription: sub.toJSON(), device: 'renewed subscription' }),
    });
  })());
});
