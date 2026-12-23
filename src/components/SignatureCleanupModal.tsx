import { useEffect, useId, useRef, useState } from 'react';
import type { MouseEvent as ReactMouseEvent } from 'react';
import { Ban, X } from 'lucide-react';
import type { DocKind, SignatureCleanupOptions } from '../types';
import { useI18n } from '../i18n';

export interface SignatureCleanupModalProps {
  open: boolean;
  beforeUrl: string;
  previewUrl?: string;
  isPreviewLoading?: boolean;
  inkRatio?: number;
  docKind?: DocKind;
  allowBinarize: boolean;
  options: SignatureCleanupOptions;
  onOptionsChange: (next: SignatureCleanupOptions) => void;
  onApply: (options: SignatureCleanupOptions) => void;
  onCancel: () => void;
}

export function SignatureCleanupModal({
  open,
  beforeUrl,
  previewUrl,
  isPreviewLoading = false,
  inkRatio,
  docKind,
  allowBinarize,
  options,
  onOptionsChange,
  onApply,
  onCancel,
}: SignatureCleanupModalProps) {
  const { dict, formatTemplate } = useI18n();
  const titleId = useId();
  const descId = useId();
  const marginId = useId();
  const progressId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const pointerDownOutsideRef = useRef(false);
  const [liveMessage, setLiveMessage] = useState('');

  // Enforce hard block for thumb impressions and photographs even if caller forgets.
  const isBlocked = !allowBinarize || docKind === 'thumb' || docKind === 'photo';

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  useEffect(() => {
    if (open && isBlocked) {
      setLiveMessage(dict.cleanup.announcedBlocked);
    } else if (open && previewUrl && !isPreviewLoading) {
      setLiveMessage(dict.cleanup.announcedUpdated);
    }
  }, [open, isBlocked, previewUrl, isPreviewLoading, dict.cleanup.announcedBlocked, dict.cleanup.announcedUpdated]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const handleClose = () => {
      const value = dialog.returnValue;
      dialog.returnValue = '';
      if (value !== 'apply') {
        onCancel();
      }
    };
    dialog.addEventListener('close', handleClose);
    return () => dialog.removeEventListener('close', handleClose);
  }, [onCancel]);

  const handleBackdropPointerDown = (event: ReactMouseEvent<HTMLDialogElement>) => {
    if ('closedBy' in HTMLDialogElement.prototype) return;
    const dialog = dialogRef.current;
    if (!dialog || event.target !== dialog) {
      pointerDownOutsideRef.current = false;
      return;
    }
    const rect = dialog.getBoundingClientRect();
    const inside =
      event.clientX >= rect.left &&
      event.clientX <= rect.right &&
      event.clientY >= rect.top &&
      event.clientY <= rect.bottom;
    pointerDownOutsideRef.current = !inside;
  };

  const handleBackdropClick = (event: ReactMouseEvent<HTMLDialogElement>) => {
    if ('closedBy' in HTMLDialogElement.prototype) return;
    const dialog = dialogRef.current;
    if (dialog && event.target === dialog && pointerDownOutsideRef.current) {
      pointerDownOutsideRef.current = false;
      dialog.close('cancel');
    }
  };

  const updateField = <K extends keyof SignatureCleanupOptions>(
    key: K,
    value: SignatureCleanupOptions[K],
  ) => {
    if (isBlocked) return;
    onOptionsChange({
      ...options,
      enabled: true,
      [key]: value,
    });
  };

  return (
    <dialog
      ref={dialogRef}
      className="app-dialog"
      aria-labelledby={titleId}
      aria-describedby={descId}
      onMouseDown={handleBackdropPointerDown}
      onClick={handleBackdropClick}
    >
      <div className="dialog-header">
        <h1 id={titleId} className="dialog-title">
          {dict.cleanup.dialogTitle}
        </h1>
        <button
          type="button"
          className="btn btn-quiet btn-icon"
          aria-label={dict.cleanup.close}
          onClick={() => dialogRef.current?.close('cancel')}
        >
          <X size={20} aria-hidden="true" />
        </button>
      </div>

      <div className="dialog-body">
        <p id={descId} className="muted-text">
          {dict.cleanup.description}
        </p>

        {isBlocked && (
          <div className="notice notice--error" role="alert">
            <Ban className="notice-icon" aria-hidden="true" />
            <div className="notice-body">
              <p className="notice-title">{dict.cleanup.blockedTitle}</p>
              <p>{dict.cleanup.blockedBody}</p>
            </div>
          </div>
        )}

        <div className="cleanup-previews">
          <figure className="cleanup-frame">
            <figcaption className="field-label">{dict.cleanup.previewBefore}</figcaption>
            <div className="cleanup-img-box">
              <img src={beforeUrl} alt={dict.cleanup.previewAltBefore} />
            </div>
          </figure>

          <figure className="cleanup-frame">
            <figcaption className="field-label">{dict.cleanup.previewAfter}</figcaption>
            <div className="cleanup-img-box">
              {isBlocked ? (
                <p className="muted-text">{dict.cleanup.blockedTitle}</p>
              ) : isPreviewLoading ? (
                <div className="field-group">
                  <label htmlFor={progressId} className="muted-text">
                    {dict.cleanup.previewPending}
                  </label>
                  <progress id={progressId} className="app-progress" />
                </div>
              ) : previewUrl ? (
                <img src={previewUrl} alt={dict.cleanup.previewAltAfter} />
              ) : (
                <p className="muted-text">{dict.cleanup.previewEmpty}</p>
              )}
            </div>
            {!isBlocked && typeof inkRatio === 'number' && Number.isFinite(inkRatio) && (
              <p className="muted-text tabular-nums">
                {formatTemplate(dict.cleanup.inkRatioLabel, {
                  percent: (inkRatio * 100).toFixed(1),
                })}
              </p>
            )}
          </figure>
        </div>

        <fieldset className="cleanup-options field-fieldset" disabled={isBlocked}>
          <legend className="field-legend">{dict.cleanup.optionsLegend}</legend>

          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={options.flattenLighting}
              disabled={isBlocked}
              onChange={(event) => updateField('flattenLighting', event.target.checked)}
            />
            <span>{dict.cleanup.flattenLighting}</span>
          </label>

          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={options.deskew}
              disabled={isBlocked}
              onChange={(event) => updateField('deskew', event.target.checked)}
            />
            <span>{dict.cleanup.deskew}</span>
          </label>

          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={options.cropToInk}
              disabled={isBlocked}
              onChange={(event) => updateField('cropToInk', event.target.checked)}
            />
            <span>{dict.cleanup.cropToInk}</span>
          </label>

          <div className="field-group">
            <label className="field-label" htmlFor={marginId}>
              {dict.cleanup.marginLabel}
            </label>
            <input
              id={marginId}
              className="text-input tabular-nums"
              type="number"
              min={0}
              max={64}
              step={1}
              value={options.marginPx}
              disabled={isBlocked}
              onChange={(event) => {
                const parsed = Number(event.target.value);
                const clamped = Number.isFinite(parsed)
                  ? Math.max(0, Math.min(64, Math.round(parsed)))
                  : 0;
                updateField('marginPx', clamped);
              }}
            />
          </div>
        </fieldset>

        <p className="visually-hidden" role="status" aria-live="polite">
          {liveMessage}
        </p>
      </div>

      <div className="dialog-footer">
        <button
          type="button"
          className="btn btn-secondary"
          autoFocus
          onClick={() => dialogRef.current?.close('cancel')}
        >
          {dict.cleanup.cancel}
        </button>
        <button
          type="button"
          className="btn btn-primary"
          disabled={isBlocked}
          onClick={() => {
            if (isBlocked) return;
            onApply({ ...options, enabled: true });
            dialogRef.current?.close('apply');
          }}
        >
          {dict.cleanup.apply}
        </button>
      </div>
    </dialog>
  );
}
