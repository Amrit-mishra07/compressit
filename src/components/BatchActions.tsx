import { Download, Trash2 } from 'lucide-react';
import { useI18n } from '../i18n';

export interface BatchActionsProps {
  totalCount: number;
  doneCount: number;
  processingCount: number;
  errorCount: number;
  isZipping?: boolean;
  onDownloadAll: () => void;
  onClearAll: () => void;
  statusMessage: string;
}

export function BatchActions({
  totalCount,
  doneCount,
  processingCount,
  errorCount,
  isZipping = false,
  onDownloadAll,
  onClearAll,
  statusMessage,
}: BatchActionsProps) {
  const { dict, formatTemplate } = useI18n();
  if (totalCount === 0) return null;

  return (
    <div
      className={totalCount > 1 ? 'batch-bar batch-bar--sticky' : 'batch-bar'}
      role="region"
      aria-label={dict.batch.listHeading}
    >
      <div className="batch-bar-summary tabular-nums">
        <span>
          {formatTemplate(dict.batch.summaryCounts, {
            done: doneCount,
            total: totalCount,
          })}
        </span>
        {processingCount > 0 && (
          <span className="muted-text">
            {formatTemplate(dict.batch.summaryWorking, { count: processingCount })}
          </span>
        )}
        {errorCount > 0 && (
          <span className="status-tag status-tag--error">
            {formatTemplate(dict.batch.summaryErrors, { count: errorCount })}
          </span>
        )}
      </div>

      <div className="inline-actions">
        <button
          type="button"
          className="btn btn-primary"
          disabled={doneCount === 0 || isZipping}
          onClick={onDownloadAll}
        >
          <Download size={18} aria-hidden="true" />
          <span>{isZipping ? dict.batch.zippingButton : dict.batch.downloadAllButton}</span>
        </button>

        <button type="button" className="btn btn-secondary" onClick={onClearAll}>
          <Trash2 size={18} aria-hidden="true" />
          <span>{dict.batch.clearAllButton}</span>
        </button>
      </div>

      <p className="visually-hidden" role="status" aria-live="polite">
        {statusMessage}
      </p>
    </div>
  );
}
