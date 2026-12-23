import { useEffect, useState } from 'react';
import { ExternalLink, X } from 'lucide-react';
import { detectInAppBrowser, type InAppBrowserKind } from '../utils/browser';

export interface InAppBrowserBannerLabels {
  title?: string;
  body: string;
  copyLink: string;
  copied: string;
  copyFailed?: string;
  dismiss: string;
}

export interface InAppBrowserBannerProps {
  labels: InAppBrowserBannerLabels;
  /** Optional UA override for testing; defaults to navigator.userAgent. */
  userAgent?: string;
  /** Optional sessionStorage key; defaults to 'compressit:inapp-dismissed'. */
  storageKey?: string;
  /** Optional callback fired when an in-app browser is detected. */
  onDetected?: (kind: InAppBrowserKind) => void;
}

const DEFAULT_STORAGE_KEY = 'compressit:inapp-dismissed';

function readSessionDismissed(key: string): boolean {
  try {
    return typeof window !== 'undefined' && window.sessionStorage?.getItem(key) === '1';
  } catch {
    return false;
  }
}

function writeSessionDismissed(key: string): void {
  try {
    if (typeof window !== 'undefined') {
      window.sessionStorage?.setItem(key, '1');
    }
  } catch {
    // Private browsing or blocked storage — keep dismissal in memory only.
  }
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to execCommand fallback below.
    }
  }

  if (typeof document === 'undefined' || !document.body) {
    return false;
  }

  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', '');
  textarea.style.position = 'fixed';
  textarea.style.opacity = '0';
  textarea.style.pointerEvents = 'none';
  document.body.appendChild(textarea);
  textarea.select();
  try {
    return typeof document.execCommand === 'function' && document.execCommand('copy');
  } catch {
    return false;
  } finally {
    document.body.removeChild(textarea);
  }
}

export function InAppBrowserBanner({
  labels,
  userAgent,
  storageKey = DEFAULT_STORAGE_KEY,
  onDetected,
}: InAppBrowserBannerProps) {
  const [detected, setDetected] = useState<InAppBrowserKind | null>(null);
  const [dismissed, setDismissed] = useState(false);
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle');

  useEffect(() => {
    if (readSessionDismissed(storageKey)) {
      setDismissed(true);
      return;
    }
    const kind = detectInAppBrowser(userAgent);
    setDetected(kind);
    if (kind && onDetected) {
      onDetected(kind);
    }
  }, [userAgent, storageKey, onDetected]);

  if (!detected || dismissed) {
    return null;
  }

  const handleDismiss = () => {
    setDismissed(true);
    writeSessionDismissed(storageKey);
  };

  const handleCopyLink = async () => {
    const href = typeof window !== 'undefined' ? window.location.href : '';
    if (!href) return;
    const ok = await copyTextToClipboard(href);
    setCopyState(ok ? 'copied' : 'failed');
  };

  return (
    <aside className="inapp-banner" role="note" data-inapp-browser={detected}>
      <div className="inapp-banner-content">
        <ExternalLink className="notice-icon inapp-banner-icon" aria-hidden="true" />
        <div className="inapp-banner-text">
          {labels.title ? <p className="inapp-banner-title">{labels.title}</p> : null}
          <p className="inapp-banner-body">{labels.body}</p>
        </div>
      </div>
      <div className="inapp-banner-actions">
        <button
          type="button"
          className="btn btn-secondary inapp-banner-copy"
          onClick={() => void handleCopyLink()}
        >
          {copyState === 'copied'
            ? labels.copied
            : copyState === 'failed'
              ? (labels.copyFailed ?? labels.copyLink)
              : labels.copyLink}
        </button>
        <button
          type="button"
          className="btn btn-quiet btn-icon inapp-banner-dismiss"
          aria-label={labels.dismiss}
          onClick={handleDismiss}
        >
          <X size={18} aria-hidden="true" />
        </button>
      </div>
    </aside>
  );
}
