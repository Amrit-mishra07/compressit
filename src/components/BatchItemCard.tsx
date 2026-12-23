import { useId } from 'react';
import {
  AlertTriangle,
  Ban,
  Columns2,
  Crop,
  Download,
  FileImage,
  FileText,
  RotateCw,
  Share2,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import type {
  Diagnostic,
  DocKind,
  ErrorCode,
  FileCheckReport,
  FormRule,
  ProcessResult,
} from '../types';
import { formatBytes, percentSaved } from '../core/bytes';
import { useI18n } from '../i18n';
import { MascotArt } from './MascotArt';
import type { TranslationDict } from '../i18n';
import { LimitGauge } from './LimitGauge';

export type BatchItemStatus =
  | 'queued'
  | 'checking'
  | 'processing'
  | 'done'
  | 'error'
  | 'cancelled';

export interface BatchItemView {
  id: string;
  originalFilename: string;
  originalBytes: number;
  status: BatchItemStatus;
  stage?: string;
  progress?: number;
  previewUrl?: string;
  outputUrl?: string;
  result?: ProcessResult;
  report?: FileCheckReport;
  errorCode?: ErrorCode;
  errorDetail?: string;
  docKind?: DocKind;
  allowBinarize: boolean;
  canShare: boolean;
  needsCrop: boolean;
}

export interface BatchItemCardProps {
  item: BatchItemView;
  rule?: FormRule;
  activeDocKind?: DocKind;
  activeAllowBinarize?: boolean;
  onCompare?: (id: string) => void;
  onClean?: (id: string) => void;
  onCrop?: (id: string) => void;
  onShare?: (id: string) => void;
  onDownload?: (id: string) => void;
  onReprocess?: (id: string) => void;
  settingsStale?: boolean;
  onRemove: (id: string) => void;
  onCancel?: (id: string) => void;
}

interface StatusChip {
  key: string;
  text: string;
  tone: 'info' | 'warn' | 'fit';
}

function stageLabel(dict: TranslationDict, stage?: string): string {
  switch (stage) {
    case 'checking':
      return dict.batch.stageChecking;
    case 'decoding':
      return dict.batch.stageDecoding;
    case 'classifying':
      return dict.batch.stageClassifying;
    case 'cleaning':
      return dict.batch.stageCleaning;
    case 'optimising':
      return dict.batch.stageOptimising;
    case 'encoding':
      return dict.batch.stageEncoding;
    case 'packaging':
      return dict.batch.stagePackaging;
    default:
      return dict.batch.statusProcessing;
  }
}

function buildStatusChips(
  dict: TranslationDict,
  formatTemplate: (template: string, params?: Record<string, string | number | boolean>) => string,
  diagnostics: Diagnostic[],
  result?: ProcessResult,
  allowBinarize?: boolean,
  docKind?: DocKind,
): StatusChip[] {
  const chips: StatusChip[] = [];
  const seen = new Set<string>();
  const push = (key: string, text: string, tone: StatusChip['tone']) => {
    if (seen.has(key)) return;
    seen.add(key);
    chips.push({ key, text, tone });
  };

  if (result && result.paddedComBytes > 0) {
    push(
      'com-pad',
      formatTemplate(dict.batch.chipComPad, { bytes: result.paddedComBytes }),
      'info',
    );
  }
  if (result?.losslessStripOnly) {
    push('already-fit', dict.batch.chipAlreadyFit, 'fit');
  }
  if (result?.usedWasmFallback) {
    push('wasm-fallback', dict.batch.chipWasmFallback, 'info');
  }
  if (!allowBinarize && (docKind === 'thumb' || docKind === 'photo')) {
    push('thumb-blocked', dict.batch.chipThumbBlocked, 'info');
  }

  for (const diag of diagnostics) {
    switch (diag.code) {
      case 'transparent-white-fill':
        push('white-fill', dict.batch.chipWhiteFill, 'info');
        break;
      case 'animated-apng':
      case 'animated-webp':
        push('first-frame', dict.batch.chipFirstFrame, 'warn');
        break;
      case 'larger-original-kept':
        push('orig-kept', dict.batch.chipOriginalKept, 'fit');
        break;
      case 'android-cloud-hint':
      case 'cloud-file-hint':
        push('cloud-hint', dict.batch.chipCloudHint, 'warn');
        break;
      case 'aspect-crop-required':
        push('crop-req', dict.batch.chipCropRequired, 'warn');
        break;
      case 'dpi-written':
        push(
          'dpi-written',
          formatTemplate(dict.batch.chipDpiWritten, { dpi: diag.params?.dpi ?? '' }),
          'fit',
        );
        break;
      case 'dpi-unsupported-webp':
        push('dpi-webp', dict.batch.chipDpiWebp, 'warn');
        break;
      default:
        break;
    }
  }

  return chips;
}

export function BatchItemCard({
  item,
  rule,
  activeDocKind,
  activeAllowBinarize,
  onCompare,
  onClean,
  onCrop,
  onShare,
  onDownload,
  onReprocess,
  settingsStale = false,
  onRemove,
  onCancel,
}: BatchItemCardProps) {
  const { dict, formatError, formatQualityBand, formatTemplate } = useI18n();
  const progressId = useId();
  const displayName = item.result?.outputFilename ?? item.originalFilename;
  const renamed =
    item.result !== undefined && item.result.outputFilename !== item.originalFilename;
  const thumbUrl = item.outputUrl ?? item.previewUrl;
  const isPdf = item.report?.detectedFormat === 'pdf';
  const isWorking = item.status === 'checking' || item.status === 'processing';
  const saved = item.result
    ? percentSaved(item.result.originalBytes, item.result.outputBytes)
    : undefined;

  const effectiveDocKind: DocKind | undefined =
    activeDocKind === 'thumb' || activeDocKind === 'photo'
      ? activeDocKind
      : (item.docKind ?? activeDocKind);
  const effectiveAllowBinarize =
    (activeAllowBinarize ?? true) &&
    item.allowBinarize &&
    effectiveDocKind !== 'thumb' &&
    effectiveDocKind !== 'photo';

  const chips = buildStatusChips(
    dict,
    formatTemplate,
    [...(item.report?.diagnostics ?? []), ...(item.result?.diagnostics ?? [])],
    item.result,
    effectiveAllowBinarize,
    effectiveDocKind,
  );

  const canClean = !isPdf && effectiveAllowBinarize && Boolean(onClean);

  return (
    <li className="batch-card">
      <div className="batch-card-top">
        <div className="batch-thumb">
          {thumbUrl && !isPdf ? (
            <img src={thumbUrl} alt="" />
          ) : isPdf ? (
            <FileText size={24} aria-hidden="true" />
          ) : (
            <FileImage size={24} aria-hidden="true" />
          )}
        </div>

        <div className="batch-meta">
          <p className="batch-filename">{displayName}</p>
          {renamed && (
            <p className="muted-text">
              {formatTemplate(dict.batch.originalNameLabel, { name: item.originalFilename })}
            </p>
          )}

          <div className="batch-stats tabular-nums">
            {item.result ? (
              <>
                <span>
                  {formatTemplate(dict.batch.sizeBeforeAfter, {
                    before: formatBytes(item.result.originalBytes),
                    after: formatBytes(item.result.outputBytes),
                  })}
                </span>
                {saved !== undefined && (
                  <span>
                    {saved > 0
                      ? formatTemplate(dict.batch.savedPercent, { percent: saved })
                      : saved < 0
                        ? formatTemplate(dict.batch.grewPercent, { percent: Math.abs(saved) })
                        : dict.batch.sameSize}
                  </span>
                )}
                <span>
                  {formatTemplate(dict.batch.qualityLabel, {
                    band: formatQualityBand(item.result.qualityBand),
                  })}
                </span>
                <span>
                  {item.result.width}×{item.result.height} px
                </span>
              </>
            ) : (
              <>
                <span>{formatBytes(item.originalBytes)}</span>
                <span>
                  {item.status === 'queued'
                    ? dict.batch.statusQueued
                    : item.status === 'checking'
                      ? dict.batch.statusChecking
                      : item.status === 'processing'
                        ? stageLabel(dict, item.stage)
                        : item.status === 'cancelled'
                          ? dict.batch.statusCancelled
                          : item.status === 'error'
                            ? dict.batch.statusError
                            : dict.batch.statusDone}
                </span>
              </>
            )}
          </div>
        </div>

        {!isPdf && onReprocess && (
          <button
            type="button"
            className={`batch-refresh-btn${settingsStale ? ' batch-refresh-btn--stale' : ''}`}
            disabled={isWorking}
            aria-busy={isWorking}
            aria-label={`${dict.batch.reprocessTooltip}: ${displayName}`}
            title={dict.batch.reprocessTooltip}
            onClick={() => onReprocess(item.id)}
          >
            <RotateCw
              size={18}
              className={isWorking ? 'icon-spin' : undefined}
              aria-hidden="true"
            />
          </button>
        )}
      </div>

      {isWorking && (
        <div className="field-group">
          <label htmlFor={progressId} className="muted-text">
            {stageLabel(dict, item.stage)}
          </label>
          <progress
            id={progressId}
            className="app-progress"
            max={1}
            value={
              typeof item.progress === 'number' && Number.isFinite(item.progress)
                ? Math.max(0, Math.min(1, item.progress))
                : undefined
            }
          />
        </div>
      )}

      {item.status === 'error' && item.errorCode && (
        <div className="notice notice--error mascot-state-row" role="alert">
          <MascotArt variant="error" size="sm" />
          <div className="mascot-state-text">
            <AlertTriangle className="notice-icon" aria-hidden="true" />
            <p>{formatError(item.errorCode, item.errorDetail)}</p>
          </div>
        </div>
      )}

      {rule && item.status === 'done' && item.result && (
        <LimitGauge
          maxBytes={rule.maxBytes}
          minBytes={rule.minBytes}
          originalBytes={item.result.originalBytes}
          currentBytes={item.result.outputBytes}
        />
      )}

      {chips.length > 0 && (
        <ul className="tag-list">
          {chips.map((chip) => (
            <li
              key={chip.key}
              className={`status-tag ${chip.tone === 'fit' ? 'status-tag--fit' : chip.tone === 'warn' ? 'status-tag--warn' : ''}`}
            >
              {chip.key === 'thumb-blocked' && <Ban size={14} aria-hidden="true" />}
              {chip.tone === 'warn' && <AlertTriangle size={14} aria-hidden="true" />}
              <span>{chip.text}</span>
            </li>
          ))}
        </ul>
      )}

      <div className="batch-actions-row">
        {item.status === 'done' && item.result && onCompare && item.previewUrl && item.outputUrl && (
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => onCompare(item.id)}
          >
            <Columns2 size={18} aria-hidden="true" />
            <span>{dict.batch.compareButton}</span>
          </button>
        )}

        {!isPdf && item.previewUrl && onCrop && (
          <button
            type="button"
            className={item.needsCrop ? 'btn btn-primary' : 'btn btn-secondary'}
            onClick={() => onCrop(item.id)}
          >
            <Crop size={18} aria-hidden="true" />
            <span>{dict.batch.cropButton}</span>
          </button>
        )}

        {canClean && item.previewUrl && onClean && (
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => onClean(item.id)}
          >
            <Sparkles size={18} aria-hidden="true" />
            <span>{dict.batch.cleanButton}</span>
          </button>
        )}

        {item.status === 'done' && item.canShare && onShare && (
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => onShare(item.id)}
          >
            <Share2 size={18} aria-hidden="true" />
            <span>{dict.batch.shareButton}</span>
          </button>
        )}

        {item.status === 'done' && item.result && onDownload && (
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => onDownload(item.id)}
          >
            <Download size={18} aria-hidden="true" />
            <span>{dict.batch.downloadButton}</span>
          </button>
        )}

        {isWorking && onCancel && (
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => onCancel(item.id)}
          >
            <X size={18} aria-hidden="true" />
            <span>{dict.batch.cancelButton}</span>
          </button>
        )}

        <button
          type="button"
          className="btn btn-quiet"
          onClick={() => onRemove(item.id)}
          aria-label={`${dict.batch.removeButton}: ${displayName}`}
        >
          <Trash2 size={18} aria-hidden="true" />
          <span>{dict.batch.removeButton}</span>
        </button>
      </div>
    </li>
  );
}
