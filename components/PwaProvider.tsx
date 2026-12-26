'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

interface PwaContextValue {
  /** True when the browser fired `beforeinstallprompt` and the app is not already installed. */
  installAvailable: boolean;
  /** Triggers the native install prompt (no-op when unavailable). */
  promptInstall: () => Promise<'accepted' | 'dismissed' | 'unavailable'>;
  isStandalone: boolean;
  online: boolean;
}

const DEFAULT_CONTEXT: PwaContextValue = {
  installAvailable: false,
  promptInstall: async () => 'unavailable',
  isStandalone: false,
  online: true,
};

const PwaContext = createContext<PwaContextValue>(DEFAULT_CONTEXT);

export function usePwa(): PwaContextValue {
  return useContext(PwaContext);
}

function detectStandalone(): boolean {
  if (typeof window === 'undefined') return false;
  const iosStandalone = (window.navigator as Navigator & { standalone?: boolean }).standalone === true;
  return window.matchMedia?.('(display-mode: standalone)').matches === true || iosStandalone;
}

/**
 * Registers the service worker (production builds) and tracks PWA installability + connectivity.
 * The push toggle and offline snapshot live in their own hooks/components — this provider only
 * handles the shell pieces shared by the Header and the rest of the app.
 */
export function PwaProvider({ children }: { children: ReactNode }) {
  const [installAvailable, setInstallAvailable] = useState(false);
  const [isStandalone, setIsStandalone] = useState(false);
  const [online, setOnline] = useState(true);
  const deferredPrompt = useDeferredPrompt();

  useEffect(() => {
    setIsStandalone(detectStandalone());
    setOnline(typeof navigator === 'undefined' ? true : navigator.onLine !== false);

    const onInstallPrompt = (event: Event): void => {
      event.preventDefault();
      deferredPrompt.current = event as BeforeInstallPromptEvent;
      setInstallAvailable(true);
    };
    const onInstalled = (): void => {
      deferredPrompt.current = null;
      setInstallAvailable(false);
      setIsStandalone(true);
    };
    const onOnline = (): void => setOnline(true);
    const onOffline = (): void => setOnline(false);

    window.addEventListener('beforeinstallprompt', onInstallPrompt);
    window.addEventListener('appinstalled', onInstalled);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);

    // Register the service worker only in production builds so dev HMR is never cached.
    if (process.env.NODE_ENV === 'production' && 'serviceWorker' in navigator) {
      const register = (): void => {
        navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch((err) => {
          console.warn('[pwa] service worker registration failed:', err);
        });
      };
      if (document.readyState === 'complete') register();
      else window.addEventListener('load', register, { once: true });
    }

    return () => {
      window.removeEventListener('beforeinstallprompt', onInstallPrompt);
      window.removeEventListener('appinstalled', onInstalled);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, [deferredPrompt]);

  const promptInstall = useCallback(async (): Promise<'accepted' | 'dismissed' | 'unavailable'> => {
    const event = deferredPrompt.current;
    if (!event) return 'unavailable';
    deferredPrompt.current = null;
    try {
      await event.prompt();
      const choice = await event.userChoice;
      if (choice.outcome === 'accepted') {
        setInstallAvailable(false);
        return 'accepted';
      }
      return 'dismissed';
    } catch {
      return 'unavailable';
    }
  }, [deferredPrompt]);

  const value = useMemo<PwaContextValue>(
    () => ({ installAvailable, promptInstall, isStandalone, online }),
    [installAvailable, promptInstall, isStandalone, online],
  );

  return <PwaContext.Provider value={value}>{children}</PwaContext.Provider>;
}

// Kept in a tiny helper so the ref survives re-renders without re-running the provider effect.
function useDeferredPrompt() {
  return useRef<BeforeInstallPromptEvent | null>(null);
}
