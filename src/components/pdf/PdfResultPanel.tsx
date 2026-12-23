import { useEffect, useId, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Columns2,
  Download,
  Info,
  RotateCcw,
  Share2,
} from 'lucide-react';
import type {
  PdfAttemptSummary,
  PdfCompressResult,
  PdfDiagnosticCode,
  PdfTargetSpec,
} from '../../types/pdf';
import { formatBytes, percentSaved } from '../../core/bytes';
import { useI18n } from '../../i18n';
import type { TranslationDict } from '../../i18n';
import { CompareViewer } from '../CompareViewer';
import { LimitGauge } from '../LimitGauge';
import { MascotArt } from '../MascotArt';

export interface PdfComparePageData {
  pageIndex: number;
  width: number;
  height: number;
  beforeUrl: string;
  afterUrl: string;
}

export interface PdfResultPanelProps {
  result: PdfCompressResult;
  target: PdfTargetSpec;
  canShare?: boolean;
  onDownload: () => void;
  onShare?: () => void;
  onRasterizeSmallest: () => void;
  onRequestComparePage?: (pageIndex: number) => void;
  comparePage?: PdfComparePageData | null;
  compareLoading?: boolean;
  compareError?: string | null;
  pageCount?: number;
  onReset?: () => void;
  busy?: boolean;
}

interface CapabilityItem {
  key: string;
  text: string;
  tone: 'fit' | 'warn' | 'info';
}

const DEDICATED_RESULT_DIAG_CODES = new Set<PdfDiagnosticCode>([
  'pdf-target-missed',
  'pdf-unlocked-output',
  'pdf-attachments-dropped',
  'pdf-rasterize-warning',
]);

function attemptStatsParts(
  dict: TranslationDict,
  formatTemplate: (template: string, params?: Record<string, string | number | boolean>) => string,
  attempt: PdfAttemptSummary,
): string[] {
  const parts: string[] = [];
  if (
    typeof attempt.stats.imagesReplaced === 'number' &&
    typeof attempt.stats.imagesProcessed === 'number' &&
    attempt.stats.imagesProcessed > 0
  ) {
    parts.push(
      formatTemplate(dict.pdf.result.attemptStatImages, {
        replaced: attempt.stats.imagesReplaced,
        total: attempt.stats.imagesProcessed,
      }),
    );
  }
  if (typeof attempt.stats.imagesDeduped === 'number' && attempt.stats.imagesDeduped > 0) {
    parts.push(
      formatTemplate(dict.pdf.result.attemptStatDeduped, {
        count: attempt.stats.imagesDeduped,
      }),
    );
  }
  if (typeof attempt.stats.chosenDpi === 'number' && attempt.stats.chosenDpi > 0) {
    parts.push(
      formatTemplate(dict.pdf.result.attemptStatDpi, {
        dpi: Math.round(attempt.stats.chosenDpi),
      }),
    );
  }
  if (typeof attempt.stats.mrcPages === 'number' && attempt.stats.mrcPages > 0) {
    parts.push(
      formatTemplate(dict.pdf.result.attemptStatMrc, {
        count: attempt.stats.mrcPages,
      }),
    );
  }
  return parts;
}

export function PdfResultPanel({
  result,
  target,
  canShare = false,
  onDownload,
  onShare,
  onRasterizeSmallest,
  onRequestComparePage,
  comparePage = null,
  compareLoading = false,
  compareError = null,
  pageCount,
  onReset,
  busy = false,
}: PdfResultPanelProps) {
  const {
    dict,
    formatPdfDiagnostic,
    formatPdfEngineLabel,
    formatQualityBand,
    formatTemplate,
  } = useI18n();
  const pageSelectId = useId();
  const rasterCheckId = useId();

  const safePageCount = Math.max(
    1,
    pageCount ?? result.verify?.pages.length ?? 1,
  );
  const initialPage = Math.max(
    0,
    Math.min(safePageCount - 1, result.worstPageIndex ?? 0),
  );

  const [selectedPage, setSelectedPage] = useState(initialPage);
  const [compareOpen, setCompareOpen] = useState(false);
  const [rasteriseConfirmed, setRasteriseConfirmed] = useState(false);

  useEffect(() => {
    setSelectedPage(initialPage);
    setCompareOpen(false);
    setRasteriseConfirmed(false);
  }, [result, initialPage]);

  const saved = percentSaved(result.originalBytes, result.outputBytes);
  const isOverTarget = result.outcome === 'over-target' && result.gapBytes > 0;

  const capabilities: CapabilityItem[] = [
    result.preservesTextLayer
      ? { key: 'text', text: dict.pdf.result.capTextKept, tone: 'fit' }
      : { key: 'text', text: dict.pdf.result.capTextLost, tone: 'warn' },
    result.preservesForms
      ? { key: 'forms', text: dict.pdf.result.capFormsKept, tone: 'fit' }
      : { key: 'forms', text: dict.pdf.result.capFormsFlattened, tone: 'warn' },
    result.preservesLinksAndBookmarks
      ? { key: 'links', text: dict.pdf.result.capLinksKept, tone: 'fit' }
      : { key: 'links', text: dict.pdf.result.capLinksLost, tone: 'warn' },
  ];
  if (result.unlockedOutput) {
    capabilities.push({ key: 'unlocked', text: dict.pdf.result.capUnlocked, tone: 'info' });
  }
  if (result.droppedAttachments) {
    capabilities.push({
      key: 'attachments',
      text: dict.pdf.result.capAttachmentsDropped,
      tone: 'warn',
    });
  }
  if (result.usedGhostscript) {
    capabilities.push({ key: 'gs', text: dict.pdf.result.capGsUsed, tone: 'info' });
    if (result.gsDownloadCached) {
      capabilities.push({
        key: 'gs-cache',
        text: dict.pdf.result.capGsCached,
        tone: 'fit',
      });
    }
  }
  if (result.rasterized) {
    capabilities.push({
      key: 'rasterized',
      text: dict.pdf.result.capRasterised,
      tone: 'warn',
    });
  }

  const extraDiagnostics = result.diagnostics.filter(
    (diag) => !DEDICATED_RESULT_DIAG_CODES.has(diag.code),
  );

  const handleOpenCompare = () => {
    setCompareOpen(true);
    onRequestComparePage?.(selectedPage);
  };

  const rasteriseControls = (
    <div className="pdf-rasterise-box">
      <div className="pdf-rasterise-head">
        <AlertTriangle className="notice-icon" aria-hidden="true" />
        <span>{dict.pdf.result.rasteriseHeading}</span>
      </div>
      <p className="muted-text">{dict.pdf.result.rasteriseWarning}</p>
      <label className="pdf-guard-check" htmlFor={rasterCheckId}>
        <input
          id={rasterCheckId}
          type="checkbox"
          checked={rasteriseConfirmed}
          disabled={busy}
          onChange={(event) => setRasteriseConfirmed(event.target.checked)}
        />
        <span className="pdf-guard-check-copy">
          <span className="pdf-guard-check-title">{dict.pdf.result.rasteriseConfirm}</span>
        </span>
      </label>
      <div>
        <button
          type="button"
          className="btn btn-secondary"
          disabled={!rasteriseConfirmed || busy}
          onClick={onRasterizeSmallest}
        >
          <span>{dict.pdf.result.rasteriseButton}</span>
        </button>
      </div>
    </div>
  );

  return (
    <section className="panel-card" aria-labelledby="pdf-result-heading">
      <div className="panel-header">
        <div className="mascot-state-row">
          {(result.outcome === 'met-target' || result.outcome === 'no-target-ok') && (
            <MascotArt variant="success" size="sm" />
          )}
          <h2 id="pdf-result-heading" className="panel-title">
            {dict.pdf.result.heading}
          </h2>
        </div>
        <span className="status-pill">{formatPdfEngineLabel(result.chosenEngine)}</span>
      </div>

      {target.mode !== 'none' && (
        <LimitGauge
          maxBytes={target.maxBytes}
          minBytes={target.mode === 'range' ? target.minBytes : undefined}
          originalBytes={result.originalBytes}
          currentBytes={result.outputBytes}
        />
      )}

      {isOverTarget && (
        <div className="notice notice--warn" role="alert">
          <AlertTriangle className="notice-icon" aria-hidden="true" />
          <div className="notice-body">
            <p className="notice-title tabular-nums">
              {formatTemplate(dict.pdf.result.targetMissedTitle, {
                gap: formatBytes(result.gapBytes),
              })}
            </p>
            <p>{dict.pdf.result.targetMissedBody}</p>
          </div>
        </div>
      )}

      <div>
        <p className="pdf-result-size tabular-nums">
          {formatTemplate(dict.pdf.result.sizeBeforeAfter, {
            before: formatBytes(result.originalBytes),
            after: formatBytes(result.outputBytes),
          })}
        </p>
        <div className="pdf-result-stats tabular-nums">
          <span>
            {saved > 0
              ? formatTemplate(dict.pdf.result.savedPercent, { percent: saved })
              : saved < 0
                ? formatTemplate(dict.pdf.result.grewPercent, { percent: Math.abs(saved) })
                : dict.pdf.result.sameSize}
          </span>
          <span>
            {formatTemplate(dict.pdf.result.engineLabel, {
              engine: formatPdfEngineLabel(result.chosenEngine),
            })}
          </span>
          <span>
            {formatTemplate(dict.pdf.result.qualityLabel, {
              band: formatQualityBand(result.qualityBand),
            })}
          </span>
        </div>
        {!result.qualityScoreAvailable && (
          <p className="muted-text">{dict.pdf.result.qualityUnavailable}</p>
        )}
      </div>

      <div className="pdf-result-actions">
        <button
          type="button"
          className="btn btn-primary"
          disabled={busy}
          onClick={onDownload}
        >
          <Download size={18} aria-hidden="true" />
          <span>{dict.pdf.result.downloadButton}</span>
        </button>

        {canShare && onShare && (
          <button
            type="button"
            className="btn btn-secondary"
            disabled={busy}
            onClick={onShare}
          >
            <Share2 size={18} aria-hidden="true" />
            <span>{dict.pdf.result.shareButton}</span>
          </button>
        )}

        {onReset && (
          <button
            type="button"
            className="btn btn-quiet"
            disabled={busy}
            onClick={onReset}
          >
            <RotateCcw size={18} aria-hidden="true" />
            <span>{dict.pdf.result.resetButton}</span>
          </button>
        )}
      </div>

      <div className="pdf-breakdown">
        <h3 className="pdf-breakdown-heading">{dict.pdf.result.capabilitiesHeading}</h3>
        <ul className="pdf-cap-list">
          {capabilities.map((cap) => (
            <li
              key={cap.key}
              className={`pdf-cap-item ${
                cap.tone === 'fit'
                  ? 'pdf-cap-item--fit'
                  : cap.tone === 'warn'
                    ? 'pdf-cap-item--warn'
                    : ''
              }`}
            >
              {cap.tone === 'fit' ? (
                <CheckCircle2 className="pdf-cap-icon" aria-hidden="true" />
              ) : cap.tone === 'warn' ? (
                <AlertTriangle className="pdf-cap-icon" aria-hidden="true" />
              ) : (
                <Info className="pdf-cap-icon" aria-hidden="true" />
              )}
              <span>{cap.text}</span>
            </li>
          ))}
        </ul>
      </div>

      {onRequestComparePage && (
        <div className="pdf-compare-controls">
          {safePageCount > 1 && (
            <div className="field-group pdf-compare-select-wrap">
              <label className="field-label" htmlFor={pageSelectId}>
                {dict.pdf.result.comparePageLabel}
              </label>
              <select
                id={pageSelectId}
                className="select-input tabular-nums"
                value={selectedPage}
                disabled={compareLoading}
                onChange={(event) => {
                  const next = Number(event.target.value);
                  setSelectedPage(next);
                  if (compareOpen) {
                    onRequestComparePage(next);
                  }
                }}
              >
                {Array.from({ length: safePageCount }, (_item, index) => (
                  <option key={index} value={index}>
                    {formatTemplate(dict.pdf.result.comparePageOption, {
                      page: index + 1,
                      total: safePageCount,
                    })}
                  </option>
                ))}
              </select>
            </div>
          )}

          <button
            type="button"
            className="btn btn-secondary"
            disabled={compareLoading}
            onClick={handleOpenCompare}
          >
            <Columns2 size={18} aria-hidden="true" />
            <span>
              {compareLoading
                ? dict.pdf.result.compareLoading
                : dict.pdf.result.compareButton}
            </span>
          </button>
        </div>
      )}

      {compareError && (
        <div className="notice notice--error" role="alert">
          <AlertTriangle className="notice-icon" aria-hidden="true" />
          <p>{compareError}</p>
        </div>
      )}

      {extraDiagnostics.length > 0 && (
        <div className="pdf-breakdown">
          <h3 className="pdf-breakdown-heading">{dict.pdf.result.extraNotesHeading}</h3>
          <ul className="diag-list">
            {extraDiagnostics.map((diag, idx) => (
              <li
                key={`${diag.code}-${idx}`}
                className={`notice ${
                  diag.severity === 'error'
                    ? 'notice--error'
                    : diag.severity === 'warn'
                      ? 'notice--warn'
                      : 'notice--info'
                }`}
                role="note"
              >
                {diag.severity === 'info' ? (
                  <Info className="notice-icon" aria-hidden="true" />
                ) : (
                  <AlertTriangle className="notice-icon" aria-hidden="true" />
                )}
                <p>{formatPdfDiagnostic(diag.code, diag.params)}</p>
              </li>
            ))}
          </ul>
        </div>
      )}

      {!result.rasterized &&
        (isOverTarget ? (
          rasteriseControls
        ) : (
          <details className="details-panel">
            <summary className="details-summary">
              {dict.pdf.result.rasteriseCollapsedSummary}
            </summary>
            <div className="details-body">{rasteriseControls}</div>
          </details>
        ))}

      {result.attempts.length > 0 && (
        <details className="details-panel">
          <summary className="details-summary tabular-nums">
            {formatTemplate(dict.pdf.result.attemptsSummary, {
              count: result.attempts.length,
            })}
          </summary>
          <div className="details-body">
            <ul className="pdf-attempts-list">
              {result.attempts.map((attempt, index) => {
                const statusText = attempt.accepted
                  ? dict.pdf.result.attemptAccepted
                  : attempt.outputBytes > 0
                    ? dict.pdf.result.attemptRejected
                    : dict.pdf.result.attemptSkipped;
                const statusClass = attempt.accepted
                  ? 'status-tag status-tag--fit'
                  : attempt.outputBytes > 0
                    ? 'status-tag status-tag--warn'
                    : 'status-tag';
                const statsParts = attemptStatsParts(dict, formatTemplate, attempt);

                return (
                  <li key={`${attempt.engineId}-${index}`} className="pdf-attempt-row">
                    <div className="pdf-attempt-head">
                      <span className="pdf-attempt-engine">
                        {formatPdfEngineLabel(attempt.engineId)}
                      </span>
                      <span className={statusClass}>{statusText}</span>
                    </div>

                    <p className="muted-text tabular-nums">
                      {attempt.outputBytes > 0
                        ? formatBytes(attempt.outputBytes)
                        : dict.pdf.result.attemptNoOutput}
                      {statsParts.length > 0 ? ` · ${statsParts.join(' · ')}` : ''}
                    </p>

                    {attempt.skipOrRejectCodes.length > 0 && (
                      <ul className="pdf-attempt-reasons">
                        {attempt.skipOrRejectCodes.map((code, rIdx) => (
                          <li key={`${code}-${rIdx}`}>{formatPdfDiagnostic(code)}</li>
                        ))}
                      </ul>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        </details>
      )}

      {comparePage && (
        <CompareViewer
          mode="modal"
          open={compareOpen}
          onClose={() => setCompareOpen(false)}
          beforeUrl={comparePage.beforeUrl}
          afterUrl={comparePage.afterUrl}
          beforeBytes={result.originalBytes}
          afterBytes={result.outputBytes}
          width={comparePage.width}
          height={comparePage.height}
          qualityBand={result.qualityBand}
          qualityScoreAvailable={result.qualityScoreAvailable}
          title={formatTemplate(dict.pdf.result.compareDialogTitle, {
            page: comparePage.pageIndex + 1,
            total: safePageCount,
          })}
        />
      )}
    </section>
  );
}
