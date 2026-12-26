'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ApiClientError,
  getPushPublicKey,
  subscribePush,
  unsubscribePush,
  type BrowserPushSubscription,
} from '@/lib/api';

export type PushStatus = 'loading' | 'unsupported' | 'unconfigured' | 'off' | 'on' | 'denied';

export interface PushActionResult {
  ok: boolean;
  message?: string;
  needAuth?: boolean;
}

function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64);
  const buffer = new ArrayBuffer(raw.length);
  const output = new Uint8Array(buffer);
  for (let i = 0; i < raw.length; i += 1) output[i] = raw.charCodeAt(i);
  return output;
}

function bufferToBase64Url(buffer: ArrayBuffer | null): string | null {
  if (!buffer) return null;
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

/**
 * Browsers can leave `pushManager.subscribe()` pending indefinitely when the push service is
 * unreachable (offline, restricted network, private/incognito windows). Always bound it so the
 * bell never spins forever.
 */
function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

function serializerSubscription(sub: PushSubscription): BrowserPushSubscription | null {
  const json = sub.toJSON();
  let p256dh = json.keys?.p256dh ?? null;
  let auth = json.keys?.auth ?? null;
  // Safari/older browsers may omit `toJSON().keys` but still expose raw key material.
  if (!p256dh) p256dh = bufferToBase64Url(sub.getKey('p256dh'));
  if (!auth) auth = bufferToBase64Url(sub.getKey('auth'));
  if (!p256dh || !auth) return null;
  return { endpoint: sub.endpoint, keys: { p256dh, auth } };
}

/**
 * Web Push subscription state for "Enable wicket alerts".
 *
 * - Checks feature support + `GET /api/push/public-key` (server enabled with VAPID keys).
 * - `enable()` asks for notification permission, subscribes via the service worker's
 *   PushManager, then registers the subscription with `POST /api/push/subscribe` (Bearer JWT).
 * - `disable()` unsubscribes locally and deletes the server row.
 */
export function usePushNotifications(token: string | null) {
  const [status, setStatus] = useState<PushStatus>('loading');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const publicKeyRef = useRef<string | null>(null);

  const refresh = useCallback(async (): Promise<void> => {
    if (typeof window === 'undefined') return;
    const supported =
      'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
    if (!supported) {
      setStatus('unsupported');
      return;
    }
    try {
      const cfg = await getPushPublicKey();
      if (!cfg.enabled || !cfg.publicKey) {
        setStatus('unconfigured');
        return;
      }
      publicKeyRef.current = cfg.publicKey;
      if (Notification.permission === 'denied') {
        setStatus('denied');
        return;
      }
      const reg = await navigator.serviceWorker.getRegistration('/');
      const sub = reg ? await reg.pushManager.getSubscription() : null;
      setStatus(sub ? 'on' : 'off');
    } catch {
      setStatus('unconfigured');
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const enable = useCallback(async (): Promise<PushActionResult> => {
    if (!token) return { ok: false, needAuth: true };
    if (busy) return { ok: false };
    setError(null);
    const supported =
      'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
    if (!supported) return { ok: false, message: 'Push notifications are not supported in this browser.' };
    if (!publicKeyRef.current) return { ok: false, message: 'Wicket alerts are not configured on this server.' };

    setBusy(true);
    try {
      const permission = await Notification.requestPermission();
      if (permission !== 'granted') {
        setStatus('denied');
        const message =
          permission === 'denied'
            ? 'Notifications are blocked — allow them for this site in browser settings and try again.'
            : 'Notification permission was dismissed. Tap the bell again when you are ready.';
        setError(message);
        return { ok: false, message };
      }

      if (process.env.NODE_ENV !== 'production') {
        const message = 'Wicket alerts need the production build (service worker is disabled in dev).';
        setError(message);
        return { ok: false, message };
      }

      let reg = await navigator.serviceWorker.getRegistration('/');
      if (!reg) {
        try {
          reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
        } catch {
          reg = undefined;
        }
      }
      if (!reg) {
        const message = 'Service worker is not ready yet — reload once and try again.';
        setError(message);
        return { ok: false, message };
      }
      if (!reg.active) {
        await Promise.race([
          navigator.serviceWorker.ready.then(() => undefined),
          new Promise<void>((resolve) => setTimeout(resolve, 4000)),
        ]);
      }

      let subscription = await reg.pushManager.getSubscription();
      if (!subscription) {
        subscription = await withTimeout(
          reg.pushManager.subscribe({
            userVisibleOnly: true,
            applicationServerKey: urlBase64ToUint8Array(publicKeyRef.current),
          }),
          12_000,
          'push service timed out',
        );
      }
      const serialized = serializerSubscription(subscription);
      if (!serialized) {
        const message = 'The browser returned an incomplete push subscription. Please try again.';
        setError(message);
        return { ok: false, message };
      }
      await subscribePush(token, serialized);
      setStatus('on');
      return { ok: true, message: 'Wicket alerts are on — we will ping you when a wicket falls.' };
    } catch (err) {
      let message = 'Could not enable wicket alerts. Please try again.';
      if (err instanceof ApiClientError) {
        if (err.status === 401) {
          message = 'Sign in again to enable wicket alerts.';
        } else if (err.code === 'PUSH_NOT_CONFIGURED') {
          message = 'Wicket alerts are not configured on this server.';
        } else if (err.status !== 0) {
          message = err.message;
        }
      } else if (err instanceof Error) {
        if (Notification.permission === 'denied') {
          message = 'Notification permission was denied in the browser.';
        } else if (/push service|registration failed|permission|denied|abort|timed out/i.test(err.message)) {
          message =
            'This browser window could not register for push (incognito/private mode or push service unavailable) — try a normal window.';
        }
      }
      setError(message);
      return { ok: false, message };
    } finally {
      setBusy(false);
    }
  }, [busy, token]);

  const disable = useCallback(async (): Promise<PushActionResult> => {
    if (busy) return { ok: false };
    setBusy(true);
    setError(null);
    try {
      let endpoint: string | null = null;
      if ('serviceWorker' in navigator) {
        const reg = await navigator.serviceWorker.getRegistration('/');
        const sub = reg ? await reg.pushManager.getSubscription() : null;
        if (sub) {
          endpoint = sub.endpoint;
          await sub.unsubscribe().catch(() => undefined);
        }
      }
      if (token && endpoint) {
        await unsubscribePush(token, endpoint).catch(() => undefined);
      }
      setStatus('off');
      return { ok: true, message: 'Wicket alerts are off.' };
    } catch {
      const message = 'Could not turn off wicket alerts. Please try again.';
      setError(message);
      return { ok: false, message };
    } finally {
      setBusy(false);
    }
  }, [busy, token]);

  return { status, busy, error, enable, disable, refresh };
}
