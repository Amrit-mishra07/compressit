import { useId } from 'react';
import { CheckCircle2, Download, X } from 'lucide-react';
import type { PdfEngineProgress, PdfWorkerResponse } from '../../types/pdf';
import { formatBytes } from '../../core/bytes';
import { useI18n } from '../../i18n';
import type { TranslationDict } from '../../i18n';

export type PdfProgressStage = Extract<PdfWorkerResponse, { type: 'progress' }>['stage'];

export interface PdfProgressPanelProps {
  stage: PdfProgressStage;
  update?: PdfEngineProgress | null;
  onCancel: () => void;
  cancelling?: boolean;
}

function getStageLabel(dict: TranslationDict, stage: PdfProgressStage): string {
  switch (stage) {
    case 'analyzing':
      return dict.pdf.progress.stageAnalyzing;
    case 'optimising':
      return dict.pdf.progress.stageOptimising;
    case 'gs-download':
      return dict.pdf.progress.stageGsDownload;
    case 'verifying':
      return dict.pdf.progress.stageVerifying;
    case 'packaging':
      return dict.pdf.progress.stagePackaging;
  }
}

export function PdfProgressPanel({
  stage,
  update = null,
  onCancel,
  cancelling = false,
}: PdfProgressPanelProps) {
  const { dict, formatPdfEngineLabel, formatTemplate } = useI18n();
  const mainProgressId = useId();
  const downloadProgressId = useId();

  const isDownloading = stage === 'gs-download' || update?.phase === 'gs-download';
  const showCachedDownload = Boolean(update?.downloadCached);
  const downloadedBytes = update?.downloadedBytes;
  const downloadTotalBytes = update?.downloadTotalBytes;
  const hasDownloadCounts =
    typeof downloadedBytes === 'number' &&
    typeof downloadTotalBytes === 'number' &&
    downloadTotalBytes > 0;

  const fraction =
    typeof update?.fraction === 'number' && Number.isFinite(update.fraction)
      ? Math.max(0, Math.min(1, update.fraction))
      : undefined;

  const hasPageProgress =
    typeof update?.page === 'number' &&
    typeof update?.totalPages === 'number' &&
    update.totalPages > 0;

  return (
    <section className="panel-card" aria-labelledby="pdf-progress-heading">
      <div className="panel-header">
        <h2 id="pdf-progress-heading" className="panel-title">
          {dict.pdf.progress.heading}
        </h2>
      </div>

      <div className="pdf-progress-live" role="status" aria-live="polite">
        <label htmlFor={mainProgressId} className="pdf-breakdown-heading">
          {getStageLabel(dict, stage)}
        </label>
        {update?.engineId && (
          <p className="muted-text">
            {formatTemplate(dict.pdf.progress.engineLabel, {
              engine: formatPdfEngineLabel(update.engineId),
            })}
          </p>
        )}
      </div>

      <progress
        id={mainProgressId}
        className="app-progress"
        max={1}
        value={!isDownloading && fraction !== undefined && fraction > 0 ? fraction : undefined}
      />

      <div className="pdf-progress-meta tabular-nums">
        <span>
          {hasPageProgress
            ? formatTemplate(dict.pdf.progress.pageProgress, {
                page: update?.page ?? 1,
                total: update?.totalPages ?? 1,
              })
            : update?.phase === 'preparing'
              ? dict.pdf.progress.phasePreparing
              : update?.phase === 'encoding'
                ? dict.pdf.progress.phaseEncoding
                : dict.pdf.progress.phaseRunning}
        </span>

        {typeof update?.bestBytes === 'number' && update.bestBytes > 0 && (
          <span>
            {formatTemplate(dict.pdf.progress.bestSoFar, {
              size: formatBytes(update.bestBytes),
            })}
          </span>
        )}
      </div>

      {(isDownloading || showCachedDownload) && (
        <div className="pdf-progress-download">
          <div className="pdf-progress-download-row">
            <span className="dropzone-paste-line">
              {showCachedDownload ? (
                <CheckCircle2 size={18} aria-hidden="true" />
              ) : (
                <Download size={18} aria-hidden="true" />
              )}
              <label htmlFor={downloadProgressId}>
                {dict.pdf.progress.downloadTitle}
              </label>
            </span>
            <span className="tabular-nums">
              {showCachedDownload
                ? dict.pdf.progress.downloadCached
                : hasDownloadCounts
                  ? formatTemplate(dict.pdf.progress.downloadProgress, {
                      loaded: formatBytes(downloadedBytes),
                      total: formatBytes(downloadTotalBytes),
                    })
                  : dict.pdf.progress.downloadStarting}
            </span>
          </div>

          {!showCachedDownload && (
            <progress
              id={downloadProgressId}
              className="app-progress"
              max={hasDownloadCounts ? downloadTotalBytes : 1}
              value={hasDownloadCounts ? Math.min(downloadedBytes, downloadTotalBytes) : undefined}
            />
          )}
        </div>
      )}

      <div>
        <button
          type="button"
          className="btn btn-secondary"
          disabled={cancelling}
          onClick={onCancel}
        >
          <X size={18} aria-hidden="true" />
          <span>
            {cancelling ? dict.pdf.progress.cancellingButton : dict.pdf.progress.cancelButton}
          </span>
        </button>
      </div>
    </section>
  );
}
