import { useLayoutEffect, useRef } from 'react';
import { AlertTriangle, CheckCircle2, Info } from 'lucide-react';
import { formatBytesDisplay, useI18n } from '../i18n';

export interface LimitGaugeProps {
  maxBytes: number;
  minBytes?: number;
  currentBytes?: number;
  originalBytes?: number;
  label?: string;
}

type GaugeState = 'idle' | 'fit' | 'over' | 'under';

function clampFraction(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

export function LimitGauge({
  maxBytes,
  minBytes,
  currentBytes,
  originalBytes,
  label,
}: LimitGaugeProps) {
  const { dict, formatTemplate } = useI18n();
  const trackRef = useRef<HTMLDivElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const prevFractionRef = useRef<number | null>(null);

  const safeMax = Math.max(1, maxBytes);
  const hasMin = typeof minBytes === 'number' && minBytes > 0;
  const safeMin = hasMin ? Math.max(0, minBytes) : 0;

  let state: GaugeState = 'idle';
  if (typeof currentBytes === 'number' && Number.isFinite(currentBytes)) {
    if (currentBytes > safeMax) state = 'over';
    else if (hasMin && currentBytes < safeMin) state = 'under';
    else state = 'fit';
  }

  const maxScale = Math.max(
    safeMax * 1.25,
    safeMin * 1.25,
    originalBytes ?? 0,
    typeof currentBytes === 'number' ? currentBytes * 1.05 : 0,
    1,
  );

  const limitFraction = clampFraction(safeMax / maxScale);
  const minFraction = hasMin ? clampFraction(safeMin / maxScale) : 0;
  const targetFraction =
    typeof currentBytes === 'number' ? clampFraction(currentBytes / maxScale) : 0;
  const startFraction =
    prevFractionRef.current !== null
      ? prevFractionRef.current
      : typeof originalBytes === 'number' && originalBytes > 0
        ? clampFraction(originalBytes / maxScale)
        : targetFraction;

  const shouldAnimate =
    typeof currentBytes === 'number' && Math.abs(startFraction - targetFraction) > 0.004;

  useLayoutEffect(() => {
    const track = trackRef.current;
    const bar = barRef.current;
    if (track) {
      track.style.setProperty('--limit-pos', `${(limitFraction * 100).toFixed(2)}%`);
      track.style.setProperty('--min-pos', `${(minFraction * 100).toFixed(2)}%`);
      track.style.setProperty('--band-start', `${(minFraction * 100).toFixed(2)}%`);
      track.style.setProperty(
        '--band-width',
        `${(Math.max(0, limitFraction - minFraction) * 100).toFixed(2)}%`,
      );
    }
    if (bar) {
      bar.style.setProperty('--gauge-from', startFraction.toFixed(4));
      bar.style.setProperty('--gauge-to', targetFraction.toFixed(4));
      if (shouldAnimate) {
        bar.classList.remove('limit-gauge-bar--animate');
        void bar.offsetWidth;
        bar.classList.add('limit-gauge-bar--animate');
      } else {
        bar.classList.remove('limit-gauge-bar--animate');
      }
    }
    if (typeof currentBytes === 'number') {
      prevFractionRef.current = targetFraction;
    } else {
      prevFractionRef.current = null;
    }
  }, [currentBytes, limitFraction, minFraction, shouldAnimate, startFraction, targetFraction]);

  const formattedMax = formatBytesDisplay(safeMax);
  const formattedMin = hasMin ? formatBytesDisplay(safeMin) : '';

  let statusText: string;
  if (state === 'fit') {
    statusText = hasMin
      ? formatTemplate(dict.gauge.fitsRange, { min: formattedMin, max: formattedMax })
      : formatTemplate(dict.gauge.fitsUnder, { max: formattedMax });
  } else if (state === 'over' && typeof currentBytes === 'number') {
    statusText = formatTemplate(dict.gauge.overBy, {
      diff: formatBytesDisplay(currentBytes - safeMax),
    });
  } else if (state === 'under' && typeof currentBytes === 'number') {
    statusText = formatTemplate(dict.gauge.underMinBy, {
      diff: formatBytesDisplay(safeMin - currentBytes),
    });
  } else {
    statusText = hasMin
      ? formatTemplate(dict.gauge.waitingForRange, { min: formattedMin, max: formattedMax })
      : formatTemplate(dict.gauge.waitingForFile, { max: formattedMax });
  }

  const statusClass =
    state === 'fit'
      ? 'limit-gauge-status limit-gauge-status--fit'
      : state === 'over' || state === 'under'
        ? 'limit-gauge-status limit-gauge-status--over'
        : 'limit-gauge-status limit-gauge-status--idle';

  const barClass =
    state === 'fit'
      ? 'limit-gauge-bar limit-gauge-bar--fit'
      : state === 'over' || state === 'under'
        ? 'limit-gauge-bar limit-gauge-bar--over'
        : 'limit-gauge-bar';

  return (
    <section className="limit-gauge" aria-label={dict.gauge.ariaLabel}>
      <div className="limit-gauge-header">
        <div className={`${statusClass} tabular-nums`}>
          {state === 'fit' && <CheckCircle2 size={20} aria-hidden="true" />}
          {(state === 'over' || state === 'under') && (
            <AlertTriangle size={20} aria-hidden="true" />
          )}
          {state === 'idle' && <Info size={20} aria-hidden="true" />}
          <span>{statusText}</span>
        </div>
        {label && <span className="limit-gauge-label">{label}</span>}
      </div>

      <div
        ref={trackRef}
        className="limit-gauge-track"
        role="img"
        aria-label={
          typeof currentBytes === 'number'
            ? `${statusText}. ${formatTemplate(dict.gauge.outputLabel, { size: formatBytesDisplay(currentBytes) })}`
            : statusText
        }
      >
        <div className="limit-gauge-band" />
        <div ref={barRef} className={barClass} />
        {hasMin && <div className="limit-gauge-marker limit-gauge-marker--min" />}
        <div className="limit-gauge-marker limit-gauge-marker--max" />
      </div>

      <div className="limit-gauge-meta tabular-nums">
        <span>
          {typeof originalBytes === 'number'
            ? formatTemplate(dict.gauge.originalLabel, { size: formatBytesDisplay(originalBytes) })
            : hasMin
              ? formatTemplate(dict.gauge.minMarker, { min: formattedMin })
              : dict.gauge.emptyState}
        </span>
        <span>
          {typeof currentBytes === 'number'
            ? formatTemplate(dict.gauge.outputLabel, { size: formatBytesDisplay(currentBytes) })
            : formatTemplate(dict.gauge.maxMarker, { max: formattedMax })}
        </span>
      </div>
    </section>
  );
}
