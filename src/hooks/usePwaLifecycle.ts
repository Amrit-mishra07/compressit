import { useCallback, useEffect, useState } from 'react';
import { useRegisterSW } from 'virtual:pwa-register/react';
import { useWorkStatus } from './useWorkStatus';

const INSTALL_DISMISSED_SESSION_KEY = 'compressit_install_dismissed';

export interface BeforeInstallPromptEvent extends Event {
  readonly platforms: string[];
  readonly userChoice: Promise<{
    outcome: 'accepted' | 'dismissed';
    platform: string;
  }>;
  prompt(): Promise<void>;
}

export interface PwaLifecycleState {
  isBusy: boolean;
  isStandalone: boolean;
  needRefresh: boolean;
  offlineReady: boolean;
  showUpdatePrompt: boolean;
  canApplyUpdate: boolean;
  applyUpdate: () => void;
  dismissUpdate: () => void;
  showInstallPrompt: boolean;
  promptInstall: () => Promise<'accepted' | 'dismissed' | 'unavailable'>;
  dismissInstall: () => void;
}

function detectStandalone(): boolean {
  if (typeof window === 'undefined') {
    return false;
  }
  try {
    if (window.matchMedia?.('(display-mode: standalone)').matches) {
      return true;
    }
  } catch {
    // Ignore matchMedia errors.
  }
  const nav = window.navigator as Navigator & { standalone?: boolean };
  return nav.standalone === true;
}

function readInstallDismissed(): boolean {
  try {
    return typeof sessionStorage !== 'undefined' && sessionStorage.getItem(INSTALL_DISMISSED_SESSION_KEY) === '1';
  } catch {
    return false;
  }
}

function writeInstallDismissed(): void {
  try {
    if (typeof sessionStorage !== 'undefined') {
      sessionStorage.setItem(INSTALL_DISMISSED_SESSION_KEY, '1');
    }
  } catch {
    // Ignore storage errors.
  }
}

export function usePwaLifecycle(): PwaLifecycleState {
  const { isBusy, hasCompletedSuccess } = useWorkStatus();
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [isStandalone, setIsStandalone] = useState<boolean>(detectStandalone);
  const [installDismissed, setInstallDismissed] = useState<boolean>(readInstallDismissed);
  const [updateDismissed, setUpdateDismissed] = useState<boolean>(false);

  const {
    needRefresh: [needRefresh],
    offlineReady: [offlineReady],
    updateServiceWorker,
  } = useRegisterSW({
    immediate: true,
    onNeedRefresh() {
      setUpdateDismissed(false);
    },
  });

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }

    const handleBeforeInstallPrompt = (event: Event) => {
      event.preventDefault();
      setDeferredPrompt(event as BeforeInstallPromptEvent);
    };

    const handleAppInstalled = () => {
      setDeferredPrompt(null);
      setIsStandalone(true);
    };

    window.addEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
    window.addEventListener('appinstalled', handleAppInstalled);

    let mediaQuery: MediaQueryList | null = null;
    const handleDisplayModeChange = (event: MediaQueryListEvent) => {
      if (event.matches) {
        setIsStandalone(true);
        setDeferredPrompt(null);
      }
    };
    try {
      mediaQuery = window.matchMedia('(display-mode: standalone)');
      mediaQuery.addEventListener('change', handleDisplayModeChange);
    } catch {
      mediaQuery = null;
    }

    return () => {
      window.removeEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
      window.removeEventListener('appinstalled', handleAppInstalled);
      mediaQuery?.removeEventListener('change', handleDisplayModeChange);
    };
  }, []);

  const applyUpdate = useCallback(() => {
    if (isBusy) {
      return;
    }
    void updateServiceWorker(true);
  }, [isBusy, updateServiceWorker]);

  const dismissUpdate = useCallback(() => {
    setUpdateDismissed(true);
  }, []);

  const promptInstall = useCallback(async (): Promise<'accepted' | 'dismissed' | 'unavailable'> => {
    if (!deferredPrompt) {
      return 'unavailable';
    }
    try {
      await deferredPrompt.prompt();
      const choice = await deferredPrompt.userChoice;
      setDeferredPrompt(null);
      if (choice.outcome === 'accepted') {
        setIsStandalone(true);
      }
      return choice.outcome;
    } catch {
      setDeferredPrompt(null);
      return 'unavailable';
    }
  }, [deferredPrompt]);

  const dismissInstall = useCallback(() => {
    setInstallDismissed(true);
    writeInstallDismissed();
  }, []);

  const showUpdatePrompt = needRefresh && !updateDismissed;
  const canApplyUpdate = needRefresh && !isBusy;
  const showInstallPrompt = Boolean(
    deferredPrompt && hasCompletedSuccess && !installDismissed && !isStandalone,
  );

  return {
    isBusy,
    isStandalone,
    needRefresh,
    offlineReady,
    showUpdatePrompt,
    canApplyUpdate,
    applyUpdate,
    dismissUpdate,
    showInstallPrompt,
    promptInstall,
    dismissInstall,
  };
}
