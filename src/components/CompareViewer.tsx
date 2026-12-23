import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { MouseEvent as ReactMouseEvent } from 'react';
import { X, ZoomIn, ZoomOut } from 'lucide-react';
import type { QualityBand } from '../types';
import { formatBytesDisplay, useI18n } from '../i18n';

export type CompareZoom = 1 | 2 | 4;

export interface CompareViewerProps {
  beforeUrl: string;
  afterUrl: string;
  beforeBytes: number;
  afterBytes: number;
  width?: number;
  height?: number;
  qualityBand: QualityBand;
  qualityScoreAvailable: boolean;
  mode?: 'inline' | 'modal';
  open?: boolean;
  onClose?: () => void;
  title?: string;
}

const ZOOM_LEVELS: readonly CompareZoom[] = [1, 2, 4];

export function CompareViewer({
  beforeUrl,
  afterUrl,
  beforeBytes,
  afterBytes,
  width,
  height,
  qualityBand,
  qualityScoreAvailable,
  mode = 'inline',
  open = true,
  onClose,
  title,
}: CompareViewerProps) {
  const { dict, formatQualityBand, formatTemplate } = useI18n();
  const sliderId = useId();
  const titleId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const rangeRef = useRef<HTMLInputElement>(null);
  const pointerDownOutsideRef = useRef(false);

  const [position, setPosition] = useState(50);
  const [zoom, setZoom] = useState<CompareZoom>(1);
  const [naturalAspect, setNaturalAspect] = useState<number | null>(null);

  const propAspect =
    typeof width === 'number' &&
    typeof height === 'number' &&
    Number.isFinite(width) &&
    Number.isFinite(height) &&
    width > 0 &&
    height > 0
      ? width / height
      : null;
  const aspect = propAspect ?? naturalAspect;

  useEffect(() => {
    setNaturalAspect(null);
  }, [beforeUrl]);

  useLayoutEffect(() => {
    const pct = `${position}%`;
    const stage = stageRef.current;
    if (stage) {
      stage.style.setProperty('--compare-pos', pct);
      if (aspect !== null) {
        stage.style.setProperty('--compare-aspect', String(aspect));
      } else {
        stage.style.removeProperty('--compare-aspect');
      }
    }
    const range = rangeRef.current;
    if (range) {
      range.style.setProperty('--attr-min', '0');
      range.style.setProperty('--attr-max', '100');
      range.style.setProperty('--control-value', String(position));
      range.style.setProperty('--range-pct', pct);
    }
  }, [position, open, mode, aspect]);

  useEffect(() => {
    if (mode !== 'modal') return;
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (open && !dialog.open) {
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [mode, open]);

  useEffect(() => {
    if (mode !== 'modal') return;
    const dialog = dialogRef.current;
    if (!dialog) return;

    const handleClose = () => {
      dialog.returnValue = '';
      onClose?.();
    };
    dialog.addEventListener('close', handleClose);
    return () => dialog.removeEventListener('close', handleClose);
  }, [mode, onClose]);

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
      dialog.close();
    }
  };

  const content = (
    <div className="compare-panel" aria-label={mode === 'inline' ? dict.compare.inlineLabel : undefined}>
      <div className="compare-toolbar">
        <div className="compare-summary tabular-nums">
          <span>
            {formatTemplate(dict.compare.sizeChange, {
              before: formatBytesDisplay(beforeBytes),
              after: formatBytesDisplay(afterBytes),
            })}
            {typeof width === 'number' && typeof height === 'number'
              ? ` · ${formatTemplate(dict.compare.dimensions, { width, height })}`
              : ''}
          </span>
          <span className="muted-text">
            {qualityScoreAvailable
              ? formatTemplate(dict.compare.qualityLabel, {
                  band: formatQualityBand(qualityBand),
                })
              : `${formatTemplate(dict.compare.qualityLabel, {
                  band: formatQualityBand(qualityBand),
                })} · ${dict.compare.qualityUnavailable}`}
          </span>
        </div>

        <div className="compare-zoom-group" role="group" aria-label={dict.compare.zoomGroupLabel}>
          <button
            type="button"
            className="btn btn-secondary btn-icon"
            disabled={zoom === 1}
            aria-label={dict.compare.zoomOutLabel}
            onClick={() => setZoom((z) => (z === 4 ? 2 : 1))}
          >
            <ZoomOut size={18} aria-hidden="true" />
          </button>
          {ZOOM_LEVELS.map((level) => (
            <button
              key={level}
              type="button"
              className={`btn btn-secondary tabular-nums ${zoom === level ? 'btn-active' : ''}`}
              aria-pressed={zoom === level}
              onClick={() => setZoom(level)}
            >
              {level === 1 ? dict.compare.zoom1x : level === 2 ? dict.compare.zoom2x : dict.compare.zoom4x}
            </button>
          ))}
          <button
            type="button"
            className="btn btn-secondary btn-icon"
            disabled={zoom === 4}
            aria-label={dict.compare.zoomInLabel}
            onClick={() => setZoom((z) => (z === 1 ? 2 : 4))}
          >
            <ZoomIn size={18} aria-hidden="true" />
          </button>
        </div>
      </div>

      <div className="compare-labels">
        <span>{dict.compare.afterLabel}</span>
        <span>{dict.compare.beforeLabel}</span>
      </div>

      <div className="compare-viewport" tabIndex={zoom > 1 ? 0 : undefined}>
        <div ref={stageRef} className={`compare-stage compare-stage--zoom-${zoom}`}>
          <img
            className="compare-image compare-image--before"
            src={beforeUrl}
            alt={dict.compare.altBefore}
            draggable={false}
            onLoad={(event) => {
              if (propAspect !== null) return;
              const img = event.currentTarget;
              if (img.naturalWidth > 0 && img.naturalHeight > 0) {
                setNaturalAspect(img.naturalWidth / img.naturalHeight);
              }
            }}
          />
          <img
            className="compare-image compare-image--after"
            src={afterUrl}
            alt={dict.compare.altAfter}
            draggable={false}
          />
          <div className="compare-divider" aria-hidden="true" />
        </div>
      </div>

      {zoom > 1 && <p className="muted-text">{dict.compare.panHint}</p>}

      <div className="compare-slider-row">
        <div className="compare-slider-label-row tabular-nums">
          <label htmlFor={sliderId}>{dict.compare.sliderLabel}</label>
          <span aria-hidden="true">{position}%</span>
        </div>
        <input
          ref={rangeRef}
          id={sliderId}
          className="compare-range"
          type="range"
          min={0}
          max={100}
          step={1}
          value={position}
          aria-valuetext={formatTemplate(dict.compare.sliderValueText, { percent: position })}
          onChange={(event) => setPosition(Number(event.target.value))}
        />
      </div>
    </div>
  );

  if (mode === 'inline') {
    return content;
  }

  return (
    <dialog
      ref={dialogRef}
      className="app-dialog compare-dialog"
      aria-labelledby={titleId}
      onMouseDown={handleBackdropPointerDown}
      onClick={handleBackdropClick}
    >
      <div className="dialog-header">
        <h1 id={titleId} className="dialog-title">
          {title ?? dict.compare.dialogTitle}
        </h1>
        <button
          type="button"
          className="btn btn-quiet btn-icon"
          aria-label={dict.compare.close}
          autoFocus
          onClick={() => dialogRef.current?.close()}
        >
          <X size={20} aria-hidden="true" />
        </button>
      </div>
      <div className="dialog-body">{content}</div>
      <div className="dialog-footer">
        <button
          type="button"
          className="btn btn-secondary"
          onClick={() => dialogRef.current?.close()}
        >
          {dict.compare.close}
        </button>
      </div>
    </dialog>
  );
}
