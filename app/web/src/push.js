// Browser push notifications for new mail (work while Mail is closed, via the service worker).
import { api } from './api.js';

export const pushSupported = () => typeof window !== 'undefined' && window.isSecureContext
  && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

export const isIos = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
export const isStandalone = () => window.matchMedia?.('(display-mode: standalone)').matches || navigator.standalone === true;
/** iPhone/iPad only allow web push for apps added to the Home Screen. */
export const needsHomeScreen = () => isIos() && !isStandalone();

export const permission = () => ('Notification' in window ? Notification.permission : 'unsupported');

let registration = null;
export async function registerServiceWorker() {
  if (!('serviceWorker' in navigator) || !window.isSecureContext) return null;
  try { registration = await navigator.serviceWorker.register('/sw.js'); } catch { registration = null; }
  return registration;
}

async function ready() {
  if (!registration) await registerServiceWorker();
  return navigator.serviceWorker.ready;
}

export async function currentSubscription() {
  if (!pushSupported()) return null;
  try { return await (await ready()).pushManager.getSubscription(); } catch { return null; }
}

function keyBytes(b64) {
  const raw = atob(b64.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (b64.length % 4)) % 4));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}
const sameKey = (sub, key) => {
  const k = sub?.options?.applicationServerKey;
  if (!k) return true;
  const a = new Uint8Array(k); const b = keyBytes(key);
  return a.length === b.length && a.every((x, i) => x === b[i]);
};

function deviceName() {
  const ua = navigator.userAgent;
  const browser = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Browser';
  const os = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) || isIos() ? 'iPad' : /Android/.test(ua) ? 'Android' : /Mac OS X/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : '';
  return `${browser}${os ? ` on ${os}` : ''}${isStandalone() ? ' (app)' : ''}`;
}

/**
 * Ask for permission (must be called from a click) and sign this device up for new-mail notifications.
 * Resolves to 'on', or throws an Error whose message is 'denied' or 'dismissed' or a description.
 */
export async function enablePush() {
  if (!pushSupported()) throw new Error(window.isSecureContext ? 'unsupported' : 'insecure');
  const p = Notification.permission === 'granted' ? 'granted' : await Notification.requestPermission();
  if (p !== 'granted') throw new Error(p === 'denied' ? 'denied' : 'dismissed');
  await subscribe();
  return 'on';
}

/** Subscribe without prompting (permission already granted). */
export async function subscribe() {
  const reg = await ready();
  const { publicKey } = await api.get('/api/push/key');
  let sub = await reg.pushManager.getSubscription();
  if (sub && !sameKey(sub, publicKey)) { await sub.unsubscribe().catch(() => {}); sub = null; }
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) });
  await api.post('/api/push/subscribe', { subscription: sub.toJSON(), device: deviceName() });
  return sub;
}

export async function disablePush() {
  const sub = await currentSubscription();
  if (!sub) return;
  await api.post('/api/push/unsubscribe', { endpoint: sub.endpoint }).catch(() => {});
  await sub.unsubscribe().catch(() => {});
}

export async function testPush() {
  const sub = await currentSubscription();
  return api.post('/api/push/test', { endpoint: sub?.endpoint });
}

/** How to un-block notifications, in the words of the browser the person is using. */
export function unblockHelp() {
  const ua = navigator.userAgent;
  if (isIos()) return 'Open the iPhone/iPad Settings app → Notifications → Mail, and turn on Allow Notifications.';
  if (/Firefox\//.test(ua)) return 'Click the icon left of the address bar, then clear the "Blocked" next to Send notifications, and reload.';
  if (/Safari\//.test(ua) && !/Chrome\//.test(ua)) return 'Safari → Settings → Websites → Notifications, set this site to Allow, and reload.';
  return 'Click the icon left of the address bar → Site settings → Notifications → Allow, then reload this page.';
}
