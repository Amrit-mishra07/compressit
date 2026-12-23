import { useLayoutEffect, useRef } from 'react';
import {
  AlertTriangle,
  FileText,
  Info,
  Lock,
  Paperclip,
  ShieldAlert,
  Wrench,
} from 'lucide-react';
import type { PdfAnalysis, PdfDiagnosticCode, PdfTargetSpec } from '../../types/pdf';
import { formatBytes } from '../../core/bytes';
import { useI18n } from '../../i18n';
import type { TranslationDict } from '../../i18n';

export interface PdfAnalysisPanelProps {
  analysis: PdfAnalysis;
  target?: PdfTargetSpec;
  allowDropAttachments?: boolean;
}

interface BreakdownSegment {
  key: 'compressible' | 'passthrough' | 'fonts' | 'attachments' | 'other';
  label: string;
  bytes: number;
  percent: number;
  segClass: string;
  swatchClass: string;
}

const DEDICATED_DIAG_CODES = new Set<PdfDiagnosticCode>([
  'pdf-irreducible-floor',
  'pdf-xref-recovered',
  'pdf-signed-warning',
  'pdf-open-password-required',
  'pdf-restrictions-only',
  'pdf-forms-flatten-warning',
  'pdf-xfa-warning',
  'pdf-attachments-warning',
  'pdf-kb-window-conflict',
]);

function roundPercent(part: number, total: number): number {
  if (!Number.isFinite(part) || !Number.isFinite(total) || total <= 0 || part <= 0) {
    return 0;
  }
  return Math.min(100, Math.round((part / total) * 1000) / 10);
}

function docClassLabel(dict: TranslationDict, docClass: PdfAnalysis['docClass']): string {
  switch (docClass) {
    case 'scan':
      return dict.pdf.analysis.docClassScan;
    case 'mixed':
      return dict.pdf.analysis.docClassMixed;
    case 'digital':
      return dict.pdf.analysis.docClassDigital;
    case 'empty':
      return dict.pdf.analysis.docClassEmpty;
  }
}

export function PdfAnalysisPanel({
  analysis,
  target,
  allowDropAttachments = false,
}: PdfAnalysisPanelProps) {
  const { dict, formatPdfDiagnostic, formatTemplate } = useI18n();
  const segRefs = useRef<(HTMLSpanElement | null)[]>([]);

  const totalBytes = Math.max(0, analysis.bytes.totalBytes);
  const segments: BreakdownSegment[] = [
    {
      key: 'compressible',
      label: dict.pdf.analysis.segCompressibleImages,
      bytes: Math.max(0, analysis.bytes.compressibleImagesBytes),
      percent: roundPercent(analysis.bytes.compressibleImagesBytes, totalBytes),
      segClass: 'pdf-breakdown-seg pdf-breakdown-seg--compressible',
      swatchClass: 'pdf-swatch pdf-swatch--compressible',
    },
    {
      key: 'passthrough',
      label: dict.pdf.analysis.segPassthroughImages,
      bytes: Math.max(0, analysis.bytes.passthroughImagesBytes),
      percent: roundPercent(analysis.bytes.passthroughImagesBytes, totalBytes),
      segClass: 'pdf-breakdown-seg pdf-breakdown-seg--passthrough',
      swatchClass: 'pdf-swatch pdf-swatch--passthrough',
    },
    {
      key: 'fonts',
      label: dict.pdf.analysis.segFonts,
      bytes: Math.max(0, analysis.bytes.fontsBytes),
      percent: roundPercent(analysis.bytes.fontsBytes, totalBytes),
      segClass: 'pdf-breakdown-seg pdf-breakdown-seg--fonts',
      swatchClass: 'pdf-swatch pdf-swatch--fonts',
    },
    {
      key: 'attachments',
      label: dict.pdf.analysis.segAttachments,
      bytes: Math.max(0, analysis.bytes.attachmentsBytes),
      percent: roundPercent(analysis.bytes.attachmentsBytes, totalBytes),
      segClass: 'pdf-breakdown-seg pdf-breakdown-seg--attachments',
      swatchClass: 'pdf-swatch pdf-swatch--attachments',
    },
    {
      key: 'other',
      label: dict.pdf.analysis.segOther,
      bytes: Math.max(0, analysis.bytes.otherBytes),
      percent: roundPercent(analysis.bytes.otherBytes, totalBytes),
      segClass: 'pdf-breakdown-seg pdf-breakdown-seg--other',
      swatchClass: 'pdf-swatch pdf-swatch--other',
    },
  ];

  const barSum = segments.reduce((acc, seg) => acc + seg.bytes, 0) || totalBytes || 1;

  useLayoutEffect(() => {
    segments.forEach((seg, index) => {
      const el = segRefs.current[index];
      if (!el) return;
      const widthPct = seg.bytes > 0 ? Math.max(0, (seg.bytes / barSum) * 100) : 0;
      el.style.setProperty('--pdf-seg-w', `${widthPct.toFixed(2)}%`);
    });
  }, [barSum, segments]);

  const targetMaxBytes = target && target.mode !== 'none' ? target.maxBytes : undefined;
  const floorExceeds =
    analysis.floor.exceedsTarget ||
    (typeof targetMaxBytes === 'number' &&
      targetMaxBytes > 0 &&
      analysis.floor.floorBytes > targetMaxBytes);
  const floorGap =
    typeof targetMaxBytes === 'number' && analysis.floor.floorBytes > targetMaxBytes
      ? analysis.floor.floorBytes - targetMaxBytes
      : 0;
  const factorLabels = analysis.floor.dominantFactors.map(
    (factor) => dict.pdf.analysis.floorFactors[factor],
  );

  const giantPagesCount = analysis.pages.filter((page) => page.isGiant).length;
  const extraDiagnostics = analysis.diagnostics.filter(
    (diag) => !DEDICATED_DIAG_CODES.has(diag.code),
  );

  const breakdownSummary = segments
    .filter((seg) => seg.bytes > 0)
    .map((seg) => `${seg.label}: ${formatBytes(seg.bytes)} (${seg.percent}%)`)
    .join(', ');

  return (
    <section className="panel-card" aria-labelledby="pdf-analysis-heading">
      <div className="panel-header">
        <h2 id="pdf-analysis-heading" className="panel-title">
          {dict.pdf.analysis.heading}
        </h2>
        <span className="status-pill tabular-nums">
          <FileText size={16} aria-hidden="true" />
          <span>
            {formatTemplate(dict.pdf.analysis.versionLabel, { version: analysis.pdfVersion })}
          </span>
        </span>
      </div>

      {floorExceeds && (
        <div className="notice notice--warn" role="alert">
          <AlertTriangle className="notice-icon" aria-hidden="true" />
          <div className="notice-body">
            <p className="notice-title">{dict.pdf.analysis.floorTitle}</p>
            <p className="tabular-nums">
              {typeof targetMaxBytes === 'number' && floorGap > 0
                ? formatTemplate(dict.pdf.analysis.floorBody, {
                    floor: formatBytes(analysis.floor.floorBytes),
                    gap: formatBytes(floorGap),
                    target: formatBytes(targetMaxBytes),
                    factors:
                      factorLabels.length > 0
                        ? factorLabels.join(', ')
                        : dict.pdf.analysis.floorFactors['vectors-or-other'],
                  })
                : formatTemplate(dict.pdf.analysis.floorBodyNoTarget, {
                    floor: formatBytes(analysis.floor.floorBytes),
                  })}
            </p>
            {analysis.attachments.hasEmbeddedFiles &&
              !allowDropAttachments &&
              analysis.bytes.attachmentsBytes > 0 && (
                <p className="tabular-nums">
                  {formatTemplate(dict.pdf.analysis.floorAttachmentsHint, {
                    size: formatBytes(analysis.bytes.attachmentsBytes),
                  })}
                </p>
              )}
          </div>
        </div>
      )}

      {analysis.xrefRecovered && (
        <div className="notice notice--info" role="note">
          <Wrench className="notice-icon" aria-hidden="true" />
          <div className="notice-body">
            <p className="notice-title">{dict.pdf.analysis.xrefRecoveredTitle}</p>
            <p>{dict.pdf.analysis.xrefRecoveredBody}</p>
          </div>
        </div>
      )}

      <div className="pdf-breakdown">
        <p className="pdf-breakdown-heading tabular-nums">
          {formatTemplate(dict.pdf.analysis.breakdownHeading, {
            total: formatBytes(totalBytes),
          })}
        </p>

        <div
          className="pdf-breakdown-bar"
          role="img"
          aria-label={formatTemplate(dict.pdf.analysis.breakdownAria, {
            summary: breakdownSummary || formatBytes(totalBytes),
          })}
        >
          {segments.map((seg, index) => (
            <span
              key={seg.key}
              ref={(node) => {
                segRefs.current[index] = node;
              }}
              className={seg.segClass}
              hidden={seg.bytes <= 0}
            />
          ))}
        </div>

        <ul className="pdf-breakdown-legend">
          {segments.map((seg) => (
            <li key={seg.key} className="pdf-breakdown-item">
              <span className="pdf-breakdown-label">
                <span className={seg.swatchClass} aria-hidden="true" />
                <span>{seg.label}</span>
              </span>
              <span className="pdf-breakdown-value tabular-nums">
                {formatTemplate(dict.pdf.analysis.valueWithPercent, {
                  size: formatBytes(seg.bytes),
                  percent: seg.percent,
                })}
              </span>
            </li>
          ))}
        </ul>

        {analysis.bytes.imageCount > 0 && (
          <p className="muted-text tabular-nums">
            {formatTemplate(dict.pdf.analysis.imageStatsNote, {
              total: analysis.bytes.imageCount,
              unique: analysis.bytes.uniqueImageCount,
              shared: analysis.bytes.sharedImageCount,
              smask: analysis.bytes.smaskPairCount,
            })}
          </p>
        )}
      </div>

      <dl className="pdf-facts-list">
        <div className="pdf-fact-item">
          <dt className="pdf-fact-term">{dict.pdf.analysis.pagesLabel}</dt>
          <dd className="pdf-fact-detail tabular-nums">
            {analysis.pageCount === 1
              ? dict.pdf.analysis.pageCountSingle
              : formatTemplate(dict.pdf.analysis.pageCountPlural, {
                  count: analysis.pageCount,
                })}
            {giantPagesCount > 0 && (
              <div className="pdf-fact-meta">
                <span className="status-tag status-tag--warn">
                  <AlertTriangle size={14} aria-hidden="true" />
                  <span>
                    {formatTemplate(dict.pdf.analysis.giantPagesNote, {
                      count: giantPagesCount,
                    })}
                  </span>
                </span>
              </div>
            )}
          </dd>
        </div>

        <div className="pdf-fact-item">
          <dt className="pdf-fact-term">{dict.pdf.analysis.docClassLabel}</dt>
          <dd className="pdf-fact-detail">
            <span className="status-tag">{docClassLabel(dict, analysis.docClass)}</span>
          </dd>
        </div>

        <div className="pdf-fact-item">
          <dt className="pdf-fact-term">{dict.pdf.analysis.textLabel}</dt>
          <dd className="pdf-fact-detail tabular-nums">
            {analysis.text.hasTextLayer
              ? formatTemplate(dict.pdf.analysis.textPresent, {
                  pages: analysis.text.pagesWithText,
                  chars: analysis.text.totalChars.toLocaleString('en-US'),
                })
              : dict.pdf.analysis.textAbsent}
            {(analysis.text.hasInvisibleOcrText || analysis.text.hasDevanagari) && (
              <div className="pdf-fact-meta">
                {analysis.text.hasInvisibleOcrText && (
                  <span className="status-tag">{dict.pdf.analysis.textInvisibleOcr}</span>
                )}
                {analysis.text.hasDevanagari && (
                  <span className="status-tag status-tag--fit">
                    {dict.pdf.analysis.textDevanagari}
                  </span>
                )}
              </div>
            )}
          </dd>
        </div>

        <div className="pdf-fact-item">
          <dt className="pdf-fact-term">{dict.pdf.analysis.formsLabel}</dt>
          <dd className="pdf-fact-detail tabular-nums">
            {analysis.forms.kind === 'none'
              ? dict.pdf.analysis.formsNone
              : analysis.forms.kind === 'acroform'
                ? formatTemplate(dict.pdf.analysis.formsAcroform, {
                    count: analysis.forms.fieldCount,
                  })
                : analysis.forms.kind === 'xfa'
                  ? formatTemplate(dict.pdf.analysis.formsXfa, {
                      count: analysis.forms.fieldCount,
                    })
                  : formatTemplate(dict.pdf.analysis.formsBoth, {
                      count: analysis.forms.fieldCount,
                    })}
            {analysis.forms.hasSignatureFields && (
              <div className="pdf-fact-meta">
                <span className="status-tag status-tag--warn">
                  <ShieldAlert size={14} aria-hidden="true" />
                  <span>{dict.pdf.analysis.formsSignatureFields}</span>
                </span>
              </div>
            )}
          </dd>
        </div>

        <div className="pdf-fact-item">
          <dt className="pdf-fact-term">{dict.pdf.analysis.signaturesLabel}</dt>
          <dd className="pdf-fact-detail tabular-nums">
            {analysis.signatures.present ? (
              <span className="status-tag status-tag--warn">
                <ShieldAlert size={14} aria-hidden="true" />
                <span>
                  {formatTemplate(dict.pdf.analysis.signaturesPresent, {
                    count: analysis.signatures.count,
                  })}
                </span>
              </span>
            ) : (
              dict.pdf.analysis.signaturesNone
            )}
          </dd>
        </div>

        <div className="pdf-fact-item">
          <dt className="pdf-fact-term">{dict.pdf.analysis.attachmentsLabel}</dt>
          <dd className="pdf-fact-detail tabular-nums">
            {analysis.attachments.hasEmbeddedFiles || analysis.attachments.isPortfolio ? (
              <span className="status-tag status-tag--warn">
                <Paperclip size={14} aria-hidden="true" />
                <span>
                  {analysis.attachments.isPortfolio
                    ? formatTemplate(dict.pdf.analysis.attachmentsPortfolio, {
                        count: analysis.attachments.embeddedFileCount,
                      })
                    : formatTemplate(dict.pdf.analysis.attachmentsPresent, {
                        count: analysis.attachments.embeddedFileCount,
                      })}
                </span>
              </span>
            ) : (
              dict.pdf.analysis.attachmentsNone
            )}
          </dd>
        </div>

        <div className="pdf-fact-item">
          <dt className="pdf-fact-term">{dict.pdf.analysis.encryptionLabel}</dt>
          <dd className="pdf-fact-detail">
            {analysis.encryption.kind === 'none' ? (
              dict.pdf.analysis.encryptionNone
            ) : analysis.encryption.kind === 'open-password' ? (
              <span className="status-tag status-tag--warn">
                <Lock size={14} aria-hidden="true" />
                <span>{dict.pdf.analysis.encryptionOpenPassword}</span>
              </span>
            ) : analysis.encryption.kind === 'restrictions-only' ? (
              <span className="status-tag">
                <Lock size={14} aria-hidden="true" />
                <span>{dict.pdf.analysis.encryptionRestrictionsOnly}</span>
              </span>
            ) : (
              dict.pdf.analysis.encryptionUnknown
            )}
          </dd>
        </div>
      </dl>

      {extraDiagnostics.length > 0 && (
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
      )}
    </section>
  );
}
