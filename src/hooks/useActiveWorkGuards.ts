import { useEffect } from 'react';

interface WakeLockSentinelLike {
  released?: boolean;
  release: () => Promise<void>;
  addEventListener?: (type: 'release', listener: () => void) => void;
  removeEventListener?: (type: 'release', listener: () => void) => void;
}

interface NavigatorWithWakeLock {
  wakeLock?: {
    request: (type: 'screen') => Promise<WakeLockSentinelLike>;
  };
}

/**
 * Guards active client-side compression/zip/PDF work against accidental tab close
 * (`beforeunload`) and screen sleep (Screen Wake Lock API when supported).
 * All Wake Lock errors/missing APIs fail silently.
 */
export function useActiveWorkGuards(active: boolean): void {
  useEffect(() => {
    if (!active || typeof window === 'undefined') {
      return;
    }

    let cancelled = false;
    let sentinel: WakeLockSentinelLike | null = null;

    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      // Required for cross-browser native leave-confirmation dialog.
      event.returnValue = '';
    };

    const handleSentinelRelease = () => {
      sentinel = null;
    };

    const releaseWakeLock = () => {
      const current = sentinel;
      sentinel = null;
      if (current) {
        current.removeEventListener?.('release', handleSentinelRelease);
        void current.release().catch(() => {
          // Ignore release failures (e.g. already released by UA).
        });
      }
    };

    const acquireWakeLock = () => {
      if (cancelled || sentinel) return;
      if (typeof document === 'undefined' || document.visibilityState !== 'visible') return;
      const wakeLock = (navigator as NavigatorWithWakeLock).wakeLock;
      if (!wakeLock || typeof wakeLock.request !== 'function') return;

      void wakeLock
        .request('screen')
        .then((next) => {
          if (cancelled || document.visibilityState !== 'visible') {
            void next.release().catch(() => {});
            return;
          }
          sentinel = next;
          next.addEventListener?.('release', handleSentinelRelease);
        })
        .catch(() => {
          // Silently ignore NotAllowedError, low-battery denials, or unsupported platforms.
        });
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        acquireWakeLock();
      } else {
        releaseWakeLock();
      }
    };

    window.addEventListener('beforeunload', handleBeforeUnload);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    acquireWakeLock();

    return () => {
      cancelled = true;
      window.removeEventListener('beforeunload', handleBeforeUnload);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      releaseWakeLock();
    };
  }, [active]);
}
