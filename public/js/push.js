// Push notification subscription (reminders 24h and 2h before deadlines).
// On iPhone this works once the app is added to the Home Screen (iOS 16.4+).
import * as db from './db.js';

const VAPID = (window.GLASSWING || {}).VAPID_PUBLIC_KEY;

export const supported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
export const status = () => !supported() ? 'unsupported' : Notification.permission; // 'default' | 'granted' | 'denied'

export async function register() {
  if (!('serviceWorker' in navigator)) return null;
  return navigator.serviceWorker.register('sw.js');
}

export async function enable(ownerId) {
  if (!supported()) throw new Error('This browser can’t show notifications. On iPhone, add the app to your Home Screen first.');
  if (db.DEMO || !VAPID) throw new Error('Notifications need the online setup (see README).');
  const reg = await register();
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') throw new Error('Notifications were not allowed.');
  const sub = (await reg.pushManager.getSubscription()) || await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64url(VAPID) });
  const j = sub.toJSON();
  await db.upsert('push_subscriptions', { endpoint: j.endpoint, owner: ownerId, p256dh: j.keys.p256dh, auth: j.keys.auth });
  return true;
}

function b64url(s) {
  const pad = '='.repeat((4 - s.length % 4) % 4);
  return Uint8Array.from(atob((s + pad).replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
}
