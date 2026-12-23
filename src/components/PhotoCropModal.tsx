import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type {
  KeyboardEvent as ReactKeyboardEvent,
  MouseEvent as ReactMouseEvent,
  PointerEvent as ReactPointerEvent,
} from 'react';
import {
  AlertTriangle,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  RotateCcw,
  X,
} from 'lucide-react';
import type { CropRect } from '../types';
import { useI18n } from '../i18n';

export interface PhotoCropModalProps {
  open: boolean;
  imageUrl: string;
  sourceWidth: number;
  sourceHeight: number;
  targetWidthPx?: number;
  targetHeightPx?: number;
  initialCrop?: CropRect;
  showHeadGuideDefault?: boolean;
  onApply: (crop: CropRect) => void;
  onCancel: () => void;
}

type HandleKind = 'move' | 'nw' | 'ne' | 'sw' | 'se';

const MIN_CROP_SIDE = 16;

function buildDefaultCrop(
  sourceWidth: number,
  sourceHeight: number,
  targetAspect?: number,
): CropRect {
  const sw = Math.max(1, Math.round(sourceWidth));
  const sh = Math.max(1, Math.round(sourceHeight));
  if (!targetAspect || targetAspect <= 0) {
    return { x: 0, y: 0, width: sw, height: sh };
  }
  const srcAspect = sw / sh;
  if (srcAspect > targetAspect) {
    const width = Math.max(1, Math.min(sw, Math.round(sh * targetAspect)));
    return { x: Math.round((sw - width) / 2), y: 0, width, height: sh };
  }
  const height = Math.max(1, Math.min(sh, Math.round(sw / targetAspect)));
  return { x: 0, y: Math.round((sh - height) / 2), width: sw, height };
}

function clampCrop(
  rect: CropRect,
  sourceWidth: number,
  sourceHeight: number,
  targetAspect?: number,
): CropRect {
  const sw = Math.max(1, Math.round(sourceWidth));
  const sh = Math.max(1, Math.round(sourceHeight));
  const minW = Math.min(MIN_CROP_SIDE, sw);
  const minH = Math.min(MIN_CROP_SIDE, sh);

  let w = Math.max(minW, Math.min(sw, Math.round(rect.width)));
  let h = Math.max(minH, Math.min(sh, Math.round(rect.height)));

  if (targetAspect && targetAspect > 0) {
    h = Math.round(w / targetAspect);
    if (h > sh) {
      h = sh;
      w = Math.round(h * targetAspect);
    }
    if (w > sw) {
      w = sw;
      h = Math.round(w / targetAspect);
    }
    if (h < minH) {
      h = minH;
      w = Math.min(sw, Math.max(minW, Math.round(h * targetAspect)));
    }
    if (w < minW) {
      w = minW;
      h = Math.min(sh, Math.max(minH, Math.round(w / targetAspect)));
    }
  }

  const maxX = Math.max(0, sw - w);
  const maxY = Math.max(0, sh - h);
  const x = Math.max(0, Math.min(maxX, Math.round(rect.x)));
  const y = Math.max(0, Math.min(maxY, Math.round(rect.y)));

  return { x, y, width: w, height: h };
}

function cropsEqual(a: CropRect, b: CropRect): boolean {
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

export function PhotoCropModal({
  open,
  imageUrl,
  sourceWidth,
  sourceHeight,
  targetWidthPx,
  targetHeightPx,
  initialCrop,
  showHeadGuideDefault = true,
  onApply,
  onCancel,
}: PhotoCropModalProps) {
  const { dict, formatTemplate } = useI18n();
  const titleId = useId();
  const descId = useId();
  const xId = useId();
  const yId = useId();
  const wId = useId();
  const hId = useId();

  const dialogRef = useRef<HTMLDialogElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const selectionRef = useRef<HTMLDivElement>(null);
  const pointerDownOutsideRef = useRef(false);
  const dragStateRef = useRef<{
    handle: HandleKind;
    pointerId: number;
    startClientX: number;
    startClientY: number;
    startCrop: CropRect;
    stageWidth: number;
    stageHeight: number;
  } | null>(null);

  const targetAspect =
    typeof targetWidthPx === 'number' &&
    typeof targetHeightPx === 'number' &&
    targetWidthPx > 0 &&
    targetHeightPx > 0
      ? targetWidthPx / targetHeightPx
      : undefined;

  const baseInitial = initialCrop
    ? clampCrop(initialCrop, sourceWidth, sourceHeight, targetAspect)
    : buildDefaultCrop(sourceWidth, sourceHeight, targetAspect);

  const [crop, setCrop] = useState<CropRect>(baseInitial);
  const [savedCrop, setSavedCrop] = useState<CropRect>(baseInitial);
  const [showGuide, setShowGuide] = useState(showHeadGuideDefault);
  const [liveMessage, setLiveMessage] = useState('');

  useEffect(() => {
    if (!open) return;
    const next = initialCrop
      ? clampCrop(initialCrop, sourceWidth, sourceHeight, targetAspect)
      : buildDefaultCrop(sourceWidth, sourceHeight, targetAspect);
    setCrop(next);
    setSavedCrop(next);
    setLiveMessage('');
  }, [open, initialCrop, sourceWidth, sourceHeight, targetAspect]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  const isDirty = !cropsEqual(crop, savedCrop);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    const handleCancel = (event: Event) => {
      if (isDirty) {
        event.preventDefault();
        if (window.confirm(dict.crop.discardConfirm)) {
          setLiveMessage(dict.crop.announcedCanceled);
          dialog.close('cancel');
        }
      }
    };

    const handleClose = () => {
      const val = dialog.returnValue;
      dialog.returnValue = '';
      if (val !== 'apply') {
        onCancel();
      }
    };

    dialog.addEventListener('cancel', handleCancel);
    dialog.addEventListener('close', handleClose);
    return () => {
      dialog.removeEventListener('cancel', handleCancel);
      dialog.removeEventListener('close', handleClose);
    };
  }, [isDirty, onCancel, dict.crop.discardConfirm, dict.crop.announcedCanceled]);

  const sw = Math.max(1, sourceWidth);
  const sh = Math.max(1, sourceHeight);
  const pctX = (crop.x / sw) * 100;
  const pctY = (crop.y / sh) * 100;
  const pctW = (crop.width / sw) * 100;
  const pctH = (crop.height / sh) * 100;

  useLayoutEffect(() => {
    const sel = selectionRef.current;
    if (!sel) return;
    sel.style.setProperty('--crop-x', `${pctX.toFixed(4)}%`);
    sel.style.setProperty('--crop-y', `${pctY.toFixed(4)}%`);
    sel.style.setProperty('--crop-w', `${pctW.toFixed(4)}%`);
    sel.style.setProperty('--crop-h', `${pctH.toFixed(4)}%`);
  }, [pctX, pctY, pctW, pctH, open]);

  const updateCropClamped = useCallback(
    (next: CropRect, announce?: 'move' | 'resize') => {
      const clamped = clampCrop(next, sourceWidth, sourceHeight, targetAspect);
      setCrop(clamped);
      if (announce === 'move') {
        setLiveMessage(
          formatTemplate(dict.crop.announcedMoved, { x: clamped.x, y: clamped.y }),
        );
      } else if (announce === 'resize') {
        setLiveMessage(
          formatTemplate(dict.crop.announcedResized, {
            width: clamped.width,
            height: clamped.height,
          }),
        );
      }
    },
    [sourceWidth, sourceHeight, targetAspect, dict.crop.announcedMoved, dict.crop.announcedResized, formatTemplate],
  );

  const computeDragCrop = (
    handle: HandleKind,
    start: CropRect,
    dxPx: number,
    dyPx: number,
  ): CropRect => {
    if (handle === 'move') {
      return { ...start, x: start.x + dxPx, y: start.y + dyPx };
    }
    let x = start.x;
    let y = start.y;
    let w = start.width;
    let h = start.height;

    const driveFromHeight = Math.abs(dxPx) < 0.001 && Math.abs(dyPx) > 0;

    if (handle === 'nw') {
      x = start.x + dxPx;
      y = start.y + dyPx;
      w = start.width - dxPx;
      h = start.height - dyPx;
      if (targetAspect) {
        if (driveFromHeight) {
          w = h * targetAspect;
          x = start.x + (start.width - w);
        } else {
          h = w / targetAspect;
          y = start.y + (start.height - h);
        }
      }
    } else if (handle === 'ne') {
      y = start.y + dyPx;
      w = start.width + dxPx;
      h = start.height - dyPx;
      if (targetAspect) {
        if (driveFromHeight) {
          w = h * targetAspect;
        } else {
          h = w / targetAspect;
          y = start.y + (start.height - h);
        }
      }
    } else if (handle === 'sw') {
      x = start.x + dxPx;
      w = start.width - dxPx;
      h = start.height + dyPx;
      if (targetAspect) {
        if (driveFromHeight) {
          w = h * targetAspect;
          x = start.x + (start.width - w);
        } else {
          h = w / targetAspect;
        }
      }
    } else if (handle === 'se') {
      w = start.width + dxPx;
      h = start.height + dyPx;
      if (targetAspect) {
        if (driveFromHeight) {
          w = h * targetAspect;
        } else {
          h = w / targetAspect;
        }
      }
    }

    return { x, y, width: w, height: h };
  };

  const handlePointerDown = (handle: HandleKind) => (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0) return;
    const stage = stageRef.current;
    if (!stage) return;
    const rect = stage.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    dragStateRef.current = {
      handle,
      pointerId: event.pointerId,
      startClientX: event.clientX,
      startClientY: event.clientY,
      startCrop: crop,
      stageWidth: rect.width,
      stageHeight: rect.height,
    };
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const drag = dragStateRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const dxPx = ((event.clientX - drag.startClientX) / drag.stageWidth) * sourceWidth;
    const dyPx = ((event.clientY - drag.startClientY) / drag.stageHeight) * sourceHeight;
    const next = computeDragCrop(drag.handle, drag.startCrop, dxPx, dyPx);
    setCrop(clampCrop(next, sourceWidth, sourceHeight, targetAspect));
  };

  const handlePointerUp = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const drag = dragStateRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    dragStateRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    const dxPx = ((event.clientX - drag.startClientX) / drag.stageWidth) * sourceWidth;
    const dyPx = ((event.clientY - drag.startClientY) / drag.stageHeight) * sourceHeight;
    const finalCrop = clampCrop(
      computeDragCrop(drag.handle, drag.startCrop, dxPx, dyPx),
      sourceWidth,
      sourceHeight,
      targetAspect,
    );
    setCrop(finalCrop);
    setLiveMessage(
      drag.handle === 'move'
        ? formatTemplate(dict.crop.announcedMoved, { x: finalCrop.x, y: finalCrop.y })
        : formatTemplate(dict.crop.announcedResized, {
            width: finalCrop.width,
            height: finalCrop.height,
          }),
    );
  };

  const handleKeyDown = (handle: HandleKind) => (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    const step = event.shiftKey ? Math.max(10, Math.round(Math.min(sourceWidth, sourceHeight) * 0.05)) : 4;
    let dx = 0;
    let dy = 0;
    if (event.key === 'ArrowLeft') dx = -step;
    else if (event.key === 'ArrowRight') dx = step;
    else if (event.key === 'ArrowUp') dy = -step;
    else if (event.key === 'ArrowDown') dy = step;
    else return;

    event.preventDefault();
    const next = computeDragCrop(handle, crop, dx, dy);
    updateCropClamped(next, handle === 'move' ? 'move' : 'resize');
  };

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
      if (!isDirty || window.confirm(dict.crop.discardConfirm)) {
        dialog.close('cancel');
      }
    }
  };

  const isUpscaling =
    (typeof targetWidthPx === 'number' && crop.width < targetWidthPx) ||
    (typeof targetHeightPx === 'number' && crop.height < targetHeightPx);

  const maskPath = `M0,0 H100 V100 H0 Z M${pctX},${pctY} H${pctX + pctW} V${pctY + pctH} H${pctX} Z`;
  const headCx = pctX + pctW * 0.5;
  const headCy = pctY + pctH * 0.38;
  const headRx = pctW * 0.23;
  const headRy = pctH * 0.23;
  const shoulderY1 = pctY + pctH * 0.92;
  const shoulderY2 = pctY + pctH * 0.68;

  const nudgeStep = Math.max(4, Math.round(Math.min(sourceWidth, sourceHeight) * 0.02));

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
          {dict.crop.dialogTitle}
        </h1>
        <button
          type="button"
          className="btn btn-quiet btn-icon"
          aria-label={dict.crop.cancel}
          onClick={() => {
            if (!isDirty || window.confirm(dict.crop.discardConfirm)) {
              setLiveMessage(dict.crop.announcedCanceled);
              dialogRef.current?.close('cancel');
            }
          }}
        >
          <X size={20} aria-hidden="true" />
        </button>
      </div>

      <div className="dialog-body">
        <p id={descId} className="muted-text">
          {dict.crop.description}
        </p>

        {isUpscaling && typeof targetWidthPx === 'number' && typeof targetHeightPx === 'number' && (
          <div className="notice notice--warn" role="status">
            <AlertTriangle className="notice-icon" aria-hidden="true" />
            <div className="notice-body">
              <p className="notice-title">{dict.crop.upscaleWarningTitle}</p>
              <p className="tabular-nums">
                {formatTemplate(dict.crop.upscaleWarningBody, {
                  cropW: crop.width,
                  cropH: crop.height,
                  targetW: targetWidthPx,
                  targetH: targetHeightPx,
                })}
              </p>
            </div>
          </div>
        )}

        <div className="crop-stage-wrap">
          <div ref={stageRef} className="crop-stage">
            <img className="crop-stage-image" src={imageUrl} alt={dict.crop.frameAlt} draggable={false} />

            <svg
              className="crop-overlay-svg"
              viewBox="0 0 100 100"
              preserveAspectRatio="none"
              aria-hidden="true"
            >
              <path className="crop-mask-path" fillRule="evenodd" d={maskPath} />
              {showGuide && (
                <g>
                  <ellipse
                    className="crop-guide-stroke"
                    cx={headCx}
                    cy={headCy}
                    rx={headRx}
                    ry={headRy}
                  />
                  <path
                    className="crop-guide-stroke"
                    d={`M${pctX + pctW * 0.14},${shoulderY1} Q${headCx},${shoulderY2} ${pctX + pctW * 0.86},${shoulderY1}`}
                  />
                </g>
              )}
            </svg>

            <div ref={selectionRef} className="crop-selection">
              <button
                type="button"
                className="crop-move-handle"
                aria-label={dict.crop.moveHandleLabel}
                onPointerDown={handlePointerDown('move')}
                onPointerMove={handlePointerMove}
                onPointerUp={handlePointerUp}
                onLostPointerCapture={() => {
                  dragStateRef.current = null;
                }}
                onKeyDown={handleKeyDown('move')}
              />

              <button
                type="button"
                className="crop-corner-handle crop-corner-handle--nw"
                aria-label={formatTemplate(dict.crop.resizeHandleLabel, { corner: dict.crop.cornerNw })}
                onPointerDown={handlePointerDown('nw')}
                onPointerMove={handlePointerMove}
                onPointerUp={handlePointerUp}
                onLostPointerCapture={() => {
                  dragStateRef.current = null;
                }}
                onKeyDown={handleKeyDown('nw')}
              />
              <button
                type="button"
                className="crop-corner-handle crop-corner-handle--ne"
                aria-label={formatTemplate(dict.crop.resizeHandleLabel, { corner: dict.crop.cornerNe })}
                onPointerDown={handlePointerDown('ne')}
                onPointerMove={handlePointerMove}
                onPointerUp={handlePointerUp}
                onLostPointerCapture={() => {
                  dragStateRef.current = null;
                }}
                onKeyDown={handleKeyDown('ne')}
              />
              <button
                type="button"
                className="crop-corner-handle crop-corner-handle--sw"
                aria-label={formatTemplate(dict.crop.resizeHandleLabel, { corner: dict.crop.cornerSw })}
                onPointerDown={handlePointerDown('sw')}
                onPointerMove={handlePointerMove}
                onPointerUp={handlePointerUp}
                onLostPointerCapture={() => {
                  dragStateRef.current = null;
                }}
                onKeyDown={handleKeyDown('sw')}
              />
              <button
                type="button"
                className="crop-corner-handle crop-corner-handle--se"
                aria-label={formatTemplate(dict.crop.resizeHandleLabel, { corner: dict.crop.cornerSe })}
                onPointerDown={handlePointerDown('se')}
                onPointerMove={handlePointerMove}
                onPointerUp={handlePointerUp}
                onLostPointerCapture={() => {
                  dragStateRef.current = null;
                }}
                onKeyDown={handleKeyDown('se')}
              />
            </div>
          </div>
        </div>

        <label className="checkbox-row">
          <input
            type="checkbox"
            checked={showGuide}
            onChange={(event) => setShowGuide(event.target.checked)}
          />
          <span>{dict.crop.guideToggle}</span>
        </label>

        <fieldset className="field-fieldset">
          <legend className="field-legend">{dict.crop.coordsLegend}</legend>
          <div className="crop-controls-grid tabular-nums">
            <div className="field-group">
              <label className="field-label" htmlFor={xId}>
                {dict.crop.xLabel}
              </label>
              <input
                id={xId}
                className="text-input"
                type="number"
                min={0}
                max={sourceWidth}
                value={crop.x}
                onChange={(event) =>
                  updateCropClamped({ ...crop, x: Number(event.target.value) || 0 }, 'move')
                }
              />
            </div>

            <div className="field-group">
              <label className="field-label" htmlFor={yId}>
                {dict.crop.yLabel}
              </label>
              <input
                id={yId}
                className="text-input"
                type="number"
                min={0}
                max={sourceHeight}
                value={crop.y}
                onChange={(event) =>
                  updateCropClamped({ ...crop, y: Number(event.target.value) || 0 }, 'move')
                }
              />
            </div>

            <div className="field-group">
              <label className="field-label" htmlFor={wId}>
                {dict.crop.widthLabel}
              </label>
              <input
                id={wId}
                className="text-input"
                type="number"
                min={Math.min(MIN_CROP_SIDE, sourceWidth)}
                max={sourceWidth}
                value={crop.width}
                onChange={(event) =>
                  updateCropClamped(
                    { ...crop, width: Number(event.target.value) || MIN_CROP_SIDE },
                    'resize',
                  )
                }
              />
            </div>

            <div className="field-group">
              <label className="field-label" htmlFor={hId}>
                {dict.crop.heightLabel}
              </label>
              <input
                id={hId}
                className="text-input"
                type="number"
                min={Math.min(MIN_CROP_SIDE, sourceHeight)}
                max={sourceHeight}
                value={crop.height}
                onChange={(event) =>
                  updateCropClamped(
                    { ...crop, height: Number(event.target.value) || MIN_CROP_SIDE },
                    'resize',
                  )
                }
              />
            </div>
          </div>
        </fieldset>

        <div className="nudge-row">
          <div className="nudge-buttons" role="group" aria-label={dict.crop.nudgeLegend}>
            <button
              type="button"
              className="btn btn-secondary btn-icon"
              aria-label={dict.crop.nudgeLeft}
              onClick={() => updateCropClamped({ ...crop, x: crop.x - nudgeStep }, 'move')}
            >
              <ChevronLeft size={18} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="btn btn-secondary btn-icon"
              aria-label={dict.crop.nudgeUp}
              onClick={() => updateCropClamped({ ...crop, y: crop.y - nudgeStep }, 'move')}
            >
              <ChevronUp size={18} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="btn btn-secondary btn-icon"
              aria-label={dict.crop.nudgeDown}
              onClick={() => updateCropClamped({ ...crop, y: crop.y + nudgeStep }, 'move')}
            >
              <ChevronDown size={18} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="btn btn-secondary btn-icon"
              aria-label={dict.crop.nudgeRight}
              onClick={() => updateCropClamped({ ...crop, x: crop.x + nudgeStep }, 'move')}
            >
              <ChevronRight size={18} aria-hidden="true" />
            </button>
          </div>

          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => {
              const resetRect = buildDefaultCrop(sourceWidth, sourceHeight, targetAspect);
              setCrop(resetRect);
              setLiveMessage(dict.crop.announcedReset);
            }}
          >
            <RotateCcw size={18} aria-hidden="true" />
            <span>{dict.crop.reset}</span>
          </button>
        </div>

        <p className="visually-hidden" role="status" aria-live="polite">
          {liveMessage}
        </p>
      </div>

      <div className="dialog-footer">
        <button
          type="button"
          className="btn btn-secondary"
          autoFocus
          onClick={() => {
            if (!isDirty || window.confirm(dict.crop.discardConfirm)) {
              setLiveMessage(dict.crop.announcedCanceled);
              dialogRef.current?.close('cancel');
            }
          }}
        >
          {dict.crop.cancel}
        </button>
        <button
          type="button"
          className="btn btn-primary"
          onClick={() => {
            setLiveMessage(
              formatTemplate(dict.crop.announcedApplied, {
                width: crop.width,
                height: crop.height,
              }),
            );
            onApply(crop);
            dialogRef.current?.close('apply');
          }}
        >
          {dict.crop.apply}
        </button>
      </div>
    </dialog>
  );
}
