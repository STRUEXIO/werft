import type { NotifyPrefsDto } from '@werft/contracts';
import { api, newOpId } from './api.js';

/**
 * Web Push on this device (P23, ADR 0026). Logging in requires network (browser push service) and permission
 * from the person – therefore directly instead of via the source basket; the opId is still created before
 * sending.
 */
export type PushSupport = 'ok' | 'install' | 'unsupported';

const isIos = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const standalone = () => window.matchMedia?.('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true;

export function pushSupport(): PushSupport {
  if ('serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window) return 'ok';
  // iPhone/iPad: Push only in the installed app (To Home screen)
  if (isIos() && !standalone()) return 'install';
  return 'unsupported';
}

export const permission = (): NotificationPermission => ('Notification' in window ? Notification.permission : 'denied');

async function registration() {
  return (await navigator.serviceWorker.getRegistration()) ?? navigator.serviceWorker.register('/sw.js');
}

export async function currentSubscription(): Promise<PushSubscription | null> {
  if (pushSupport() !== 'ok') return null;
  const reg = await navigator.serviceWorker.getRegistration();
  return (await reg?.pushManager.getSubscription()) ?? null;
}

function keyBytes(b64url: string): Uint8Array<ArrayBuffer> {
  const s = atob(b64url.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (b64url.length % 4)) % 4));
  const out = new Uint8Array(new ArrayBuffer(s.length));
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

/** Short name of the device for the list (“Chrome on Android”) */
export function deviceLabel(): string {
  const ua = navigator.userAgent;
  const browser = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Browser';
  const os = /Android/.test(ua) ? 'Android' : isIos() ? 'iPhone/iPad' : /Mac OS X/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : '';
  return os ? `${browser} auf ${os}` : browser;
}

/** Get permission, log in to the push service, enter device on the server */
export async function enablePush(vapidKey: string): Promise<NotifyPrefsDto> {
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') throw new Error('denied');
  const reg = await registration();
  await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  // Other key (server secret changed): log in again
  if (sub && sub.options.applicationServerKey) {
    const have = new Uint8Array(sub.options.applicationServerKey);
    const want = keyBytes(vapidKey);
    if (have.length !== want.length || have.some((b, i) => b !== want[i])) {
      await sub.unsubscribe();
      sub = null;
    }
  }
  sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(vapidKey) });
  const json = sub.toJSON() as { endpoint: string; keys: { p256dh: string; auth: string } };
  const opId = newOpId();
  return api.post<NotifyPrefsDto>('/api/me/push', { opId, endpoint: json.endpoint, keys: json.keys, label: deviceLabel() });
}

/** Log off this device (also when logging out of Werft: otherwise the next account would get foreign information) */
export async function disablePush(): Promise<NotifyPrefsDto | null> {
  const sub = await currentSubscription().catch(() => null);
  if (!sub) return null;
  const opId = newOpId();
  const r = await api.post<NotifyPrefsDto>('/api/me/push/remove', { opId, endpoint: sub.endpoint }).catch(() => null);
  await sub.unsubscribe().catch(() => {});
  return r;
}
