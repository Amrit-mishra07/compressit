import { AlertTriangle, CheckCircle2, Info, Wrench, XCircle } from 'lucide-react';
import type { FileCheckReport, FormRule } from '../types';
import { formatBytes } from '../core/bytes';
import { useI18n } from '../i18n';
import type { TranslationDict } from '../i18n';

export interface CheckFilePanelProps {
  filename: string;
  report: FileCheckReport;
  rule?: FormRule;
  onFix?: () => void;
  fixDisabled?: boolean;
}

type RowTone = 'pass' | 'fail' | 'warn' | 'info';

interface CheckRow {
  key: string;
  label: string;
  value: string;
  tone: RowTone;
}

function canOfferFix(report: FileCheckReport): boolean {
  if (report.detectedFormat === 'pdf') return false;
  if (report.detectedFormat === 'gif' || report.detectedFormat === 'bmp' || report.detectedFormat === 'tiff' || report.detectedFormat === 'unknown') {
    return false;
  }
  if (report.sizeBytes === 0 || report.isCorrupt || report.isTruncated) return false;
  if (report.diagnostics.some((d) => d.code === 'exceeds-input-cap')) return false;
  return true;
}

function RowIcon({ tone }: { tone: RowTone }) {
  if (tone === 'pass') return <CheckCircle2 className="check-row-icon" aria-hidden="true" />;
  if (tone === 'fail') return <XCircle className="check-row-icon" aria-hidden="true" />;
  if (tone === 'warn') return <AlertTriangle className="check-row-icon" aria-hidden="true" />;
  return <Info className="check-row-icon" aria-hidden="true" />;
}

function toneWord(dict: TranslationDict, tone: RowTone): string {
  if (tone === 'pass') return dict.checkFile.pass;
  if (tone === 'fail') return dict.checkFile.fail;
  if (tone === 'warn') return dict.checkFile.warn;
  return dict.checkFile.info;
}

export function CheckFilePanel({
  filename,
  report,
  rule,
  onFix,
  fixDisabled = false,
}: CheckFilePanelProps) {
  const { dict, formatDiagnostic, formatTemplate } = useI18n();
  const rows: CheckRow[] = [];

  const extMismatch = report.filename.reasons.includes('ext-mismatch');
  const formatNotAllowed = report.diagnostics.some((d) => d.code === 'format-not-allowed');
  const formatUnsupported = report.diagnostics.some((d) => d.code === 'format-unsupported');
  rows.push({
    key: 'format',
    label: dict.checkFile.rowFormat,
    value: `${report.detectedFormat.toUpperCase()}${
      report.declaredExtension ? ` (extension .${report.declaredExtension})` : ''
    }`,
    tone: formatUnsupported || formatNotAllowed ? 'fail' : extMismatch ? 'warn' : 'pass',
  });

  const sizeAbove = report.diagnostics.some((d) => d.code === 'size-above-max');
  const sizeBelow = report.diagnostics.some((d) => d.code === 'size-below-min');
  const ruleSizeLabel = rule
    ? rule.minBytes !== undefined
      ? ` (limit ${formatBytes(rule.minBytes)}–${formatBytes(rule.maxBytes)})`
      : ` (limit <= ${formatBytes(rule.maxBytes)})`
    : '';
  rows.push({
    key: 'size',
    label: dict.checkFile.rowSize,
    value: `${formatBytes(report.sizeBytes)}${ruleSizeLabel}`,
    tone: report.sizeBytes === 0 || sizeAbove || sizeBelow ? 'fail' : 'pass',
  });

  if (report.width !== undefined && report.height !== undefined) {
    const dimMismatch = report.diagnostics.some((d) => d.code === 'dimension-mismatch');
    const ruleDim =
      rule?.widthPx !== undefined && rule.heightPx !== undefined
        ? ` (required ${rule.widthPx}×${rule.heightPx} px)`
        : '';
    rows.push({
      key: 'dimensions',
      label: dict.checkFile.rowDimensions,
      value: `${report.width}×${report.height} px${ruleDim}`,
      tone: dimMismatch ? 'fail' : 'pass',
    });
  }

  if (report.dpi) {
    rows.push({
      key: 'dpi',
      label: dict.checkFile.rowDpi,
      value: `${report.dpi.x}×${report.dpi.y} DPI`,
      tone: 'info',
    });
  }

  if (report.detectedFormat !== 'pdf') {
    const colorWarn = report.colorSpace === 'cmyk';
    const colorInfo = report.colorSpace === 'display-p3' || report.colorSpace === 'icc-other';
    rows.push({
      key: 'color',
      label: dict.checkFile.rowColour,
      value: `${dict.checkFile.colorSpaces[report.colorSpace]}${report.bitDepth ? `, ${report.bitDepth}-bit` : ''}`,
      tone: colorWarn ? 'warn' : colorInfo || report.bitDepth === 16 ? 'info' : 'pass',
    });
  }

  if (report.detectedFormat === 'jpeg') {
    rows.push({
      key: 'encoding',
      label: dict.checkFile.rowEncoding,
      value: report.isProgressive ? dict.checkFile.progressive : dict.checkFile.baseline,
      tone: report.isProgressive ? 'warn' : 'pass',
    });
  }

  if (report.detectedFormat !== 'pdf') {
    rows.push({
      key: 'orientation',
      label: dict.checkFile.rowOrientation,
      value:
        report.exifOrientation > 1
          ? formatTemplate(dict.checkFile.orientationRotated, { orientation: report.exifOrientation })
          : dict.checkFile.orientationNormal,
      tone: report.exifOrientation > 1 ? 'info' : 'pass',
    });

    if (report.hasTransparency !== undefined) {
      rows.push({
        key: 'transparency',
        label: dict.checkFile.rowTransparency,
        value: report.hasTransparency
          ? dict.checkFile.transparencyYes
          : dict.checkFile.transparencyNo,
        tone: report.hasTransparency ? 'info' : 'pass',
      });
    }

    if (report.isAnimated) {
      rows.push({
        key: 'animation',
        label: dict.checkFile.rowAnimation,
        value: dict.checkFile.animationYes,
        tone: 'warn',
      });
    }
  }

  if (report.pdf) {
    const pdfDetails = [
      report.pdf.encrypted ? dict.checkFile.pdfLocked : dict.checkFile.pdfUnlocked,
      report.pdf.pdfVersion
        ? formatTemplate(dict.checkFile.pdfMeta, { version: report.pdf.pdfVersion })
        : '',
      report.pdf.estimatedPages !== undefined
        ? formatTemplate(dict.checkFile.pdfPages, { count: report.pdf.estimatedPages })
        : '',
    ]
      .filter(Boolean)
      .join(' · ');

    rows.push({
      key: 'pdf',
      label: dict.checkFile.rowPdf,
      value: pdfDetails,
      tone: report.pdf.encrypted ? 'fail' : 'pass',
    });
  }

  const patternMismatch = report.filename.reasons.includes('pattern-mismatch');
  rows.push({
    key: 'filename',
    label: dict.checkFile.rowFilename,
    value: report.filename.isRisky
      ? formatTemplate(dict.checkFile.filenameRisky, { safeName: report.filename.safeAscii })
      : dict.checkFile.filenameSafe,
    tone: patternMismatch ? 'fail' : report.filename.isRisky ? 'warn' : 'pass',
  });

  const hasError = report.diagnostics.some((d) => d.severity === 'error');
  const overallTone: RowTone =
    report.passesRule === false || hasError
      ? 'fail'
      : report.passesRule === true
        ? 'pass'
        : 'info';

  const overallHeading =
    report.passesRule === true
      ? dict.checkFile.overallPass
      : report.passesRule === false || hasError
        ? dict.checkFile.overallFail
        : dict.checkFile.overallChecked;

  const showFix = Boolean(onFix) && canOfferFix(report);

  return (
    <section className="panel-card" aria-label={`${dict.checkFile.heading}: ${filename}`}>
      <div className="panel-header">
        <div className="notice-body">
          <h3 className="batch-filename">{filename}</h3>
          <div className={`limit-gauge-status ${overallTone === 'pass' ? 'limit-gauge-status--fit' : overallTone === 'fail' ? 'limit-gauge-status--over' : 'limit-gauge-status--idle'}`}>
            <RowIcon tone={overallTone} />
            <span>{overallHeading}</span>
          </div>
        </div>

        {showFix && (
          <button
            type="button"
            className="btn btn-primary"
            disabled={fixDisabled}
            onClick={onFix}
            title={dict.checkFile.fixHint}
          >
            <Wrench size={18} aria-hidden="true" />
            <span>{dict.checkFile.fixButton}</span>
          </button>
        )}
      </div>

      <ul className="check-list tabular-nums">
        {rows.map((row) => (
          <li key={row.key} className={`check-row check-row--${row.tone}`}>
            <div className="check-row-main">
              <RowIcon tone={row.tone} />
              <div>
                <span className="check-row-label">{row.label}: </span>
                <span className="check-row-value">{row.value}</span>
              </div>
            </div>
            <span className="muted-text">{toneWord(dict, row.tone)}</span>
          </li>
        ))}
      </ul>

      {report.diagnostics.length > 0 && (
        <ul className="diag-list">
          {report.diagnostics.map((diag, index) => {
            const cls =
              diag.severity === 'error'
                ? 'notice notice--error'
                : diag.severity === 'warn'
                  ? 'notice notice--warn'
                  : 'notice notice--info';
            return (
              <li key={`${diag.code}-${index}`} className={cls}>
                <RowIcon
                  tone={
                    diag.severity === 'error'
                      ? 'fail'
                      : diag.severity === 'warn'
                        ? 'warn'
                        : 'info'
                  }
                />
                <p>{formatDiagnostic(diag.code, diag.params)}</p>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
