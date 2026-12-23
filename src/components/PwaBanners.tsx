import { Download, RefreshCw, X } from 'lucide-react';

export interface PwaBannerLabels {
  updateTitle: string;
  updateBody: string;
  updateAction: string;
  updateLater: string;
  updateDeferredWhileBusy: string;
  installTitle: string;
  installBody: string;
  installAction: string;
  installDismiss: string;
}

export interface PwaBannersProps {
  labels: PwaBannerLabels;
  showUpdatePrompt: boolean;
  isBusy: boolean;
  onApplyUpdate: () => void;
  onDismissUpdate: () => void;
  showInstallPrompt: boolean;
  onPromptInstall: () => void;
  onDismissInstall: () => void;
}

export function PwaBanners({
  labels,
  showUpdatePrompt,
  isBusy,
  onApplyUpdate,
  onDismissUpdate,
  showInstallPrompt,
  onPromptInstall,
  onDismissInstall,
}: PwaBannersProps) {
  if (!showUpdatePrompt && !showInstallPrompt) {
    return null;
  }

  return (
    <div className="pwa-banner-stack">
      {showUpdatePrompt && (
        <aside className="pwa-banner pwa-banner--update" role="status" aria-live="polite">
          <div className="pwa-banner-content">
            <RefreshCw size={18} aria-hidden="true" />
            <div className="pwa-banner-text">
              <strong className="pwa-banner-title">{labels.updateTitle}</strong>
              <p className="pwa-banner-body">
                {isBusy ? labels.updateDeferredWhileBusy : labels.updateBody}
              </p>
            </div>
          </div>
          <div className="pwa-banner-actions">
            <button
              type="button"
              className="btn btn-primary"
              onClick={onApplyUpdate}
              disabled={isBusy}
            >
              {labels.updateAction}
            </button>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={onDismissUpdate}
            >
              {labels.updateLater}
            </button>
          </div>
        </aside>
      )}

      {showInstallPrompt && !showUpdatePrompt && (
        <aside className="pwa-banner pwa-banner--install" role="status" aria-live="polite">
          <div className="pwa-banner-content">
            <Download size={18} aria-hidden="true" />
            <div className="pwa-banner-text">
              <strong className="pwa-banner-title">{labels.installTitle}</strong>
              <p className="pwa-banner-body">{labels.installBody}</p>
            </div>
          </div>
          <div className="pwa-banner-actions">
            <button
              type="button"
              className="btn btn-primary"
              onClick={onPromptInstall}
            >
              {labels.installAction}
            </button>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={onDismissInstall}
              aria-label={labels.installDismiss}
            >
              <X size={18} aria-hidden="true" />
            </button>
          </div>
        </aside>
      )}
    </div>
  );
}
