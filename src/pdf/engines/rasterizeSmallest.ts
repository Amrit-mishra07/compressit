import { PDFDocument } from '@cantoo/pdf-lib';
import type { PixelBuffer } from '../../types/codecs';
import type {
  PdfDiagnostic,
  PdfEngine,
  PdfEngineAvailability,
  PdfEngineContext,
  PdfEngineOutput,
} from '../../types/pdf';
import type { PdfPageRenderer } from './mrcScan';

export const RASTERIZE_DPI_LADDER = [150, 120, 96, 72] as const;

const MAX_PAGE_PIXELS_MOBILE = 2_400_000;
const MAX_PAGE_PIXELS_DESKTOP = 4_000_000;
const MAX_PAGE_SIDE_PX = 2400;

export interface RasterizeSmallestEngineOptions {
  renderPage?: PdfPageRenderer;
  dpiLadder?: readonly number[];
}

function computePageRenderSize(
  widthPt: number,
  heightPt: number,
  dpi: number,
  isMobile: boolean,
): { width: number; height: number } {
  const maxPixels = isMobile ? MAX_PAGE_PIXELS_MOBILE : MAX_PAGE_PIXELS_DESKTOP;
  let width = Math.max(8, Math.round((widthPt / 72) * dpi));
  let height = Math.max(8, Math.round((heightPt / 72) * dpi));
  const sideScale = Math.min(1, MAX_PAGE_SIDE_PX / Math.max(width, height));
  const pxScale = Math.min(1, Math.sqrt(maxPixels / Math.max(1, width * height)));
  const scale = Math.min(sideScale, pxScale);
  width = Math.max(8, Math.round(width * scale));
  height = Math.max(8, Math.round(height * scale));
  return { width, height };
}

function buildWarnings(ctx: PdfEngineContext): PdfDiagnostic[] {
  const warnings: PdfDiagnostic[] = [{ code: 'pdf-rasterize-warning', severity: 'warn' }];
  if (ctx.analysis.forms.kind !== 'none') {
    warnings.push({ code: 'pdf-forms-flatten-warning', severity: 'warn' });
  }
  if (ctx.analysis.signatures.present) {
    warnings.push({ code: 'pdf-signed-warning', severity: 'warn' });
  }
  if (ctx.analysis.attachments.hasEmbeddedFiles) {
    warnings.push({ code: 'pdf-attachments-dropped', severity: 'warn' });
  }
  return warnings;
}

/**
 * Engine 5: Explicit opt-in destructive rasterizer (`pdfjs` render -> MozJPEG -> `pdf-lib` rebuild).
 * HARD GUARD: returns `null` immediately unless `ctx.options.allowRasterizeSmallest === true`.
 */
export class RasterizeSmallestEngine implements PdfEngine {
  readonly id = 'rasterize-smallest' as const;
  readonly order = 5 as const;
  readonly requiresExplicitOptIn = true;
  readonly mayDownloadAssets = false;

  private readonly renderPage?: PdfPageRenderer;
  private readonly dpiLadder: readonly number[];

  constructor(opts: RasterizeSmallestEngineOptions = {}) {
    this.renderPage = opts.renderPage;
    this.dpiLadder =
      opts.dpiLadder && opts.dpiLadder.length > 0 ? opts.dpiLadder : RASTERIZE_DPI_LADDER;
  }

  checkAvailability(ctx: PdfEngineContext): PdfEngineAvailability {
    if (ctx.options.allowRasterizeSmallest !== true) {
      return { available: false };
    }
    if (!this.renderPage) {
      return { available: false };
    }
    if (ctx.analysis.signatures.present && !ctx.options.confirmBreakSignatures) {
      return { available: false, skipReason: 'pdf-gs-skipped-signatures' };
    }
    if (ctx.analysis.forms.kind !== 'none' && !ctx.options.allowFlattenForms) {
      return { available: false, skipReason: 'pdf-gs-skipped-forms' };
    }
    if (ctx.analysis.attachments.hasEmbeddedFiles && !ctx.options.allowDropAttachments) {
      return { available: false, skipReason: 'pdf-gs-skipped-attachments' };
    }
    return { available: true };
  }

  async run(ctx: PdfEngineContext): Promise<PdfEngineOutput | null> {
    // HARD GUARD: never execute without explicit user opt-in.
    if (ctx.options.allowRasterizeSmallest !== true) {
      return null;
    }

    const startMs = performance.now();
    if (!this.renderPage || ctx.isCancelled()) {
      return null;
    }
    if (ctx.analysis.signatures.present && !ctx.options.confirmBreakSignatures) {
      return null;
    }
    if (ctx.analysis.forms.kind !== 'none' && !ctx.options.allowFlattenForms) {
      return null;
    }
    if (ctx.analysis.attachments.hasEmbeddedFiles && !ctx.options.allowDropAttachments) {
      return null;
    }

    const pagesMeta = ctx.analysis.pages;
    const totalPages = pagesMeta.length;
    if (totalPages === 0) return null;

    const totalArea = pagesMeta.reduce(
      (sum, p) => sum + Math.max(1, p.widthPt * p.heightPt),
      0,
    );
    const maxBytes = ctx.targetBand?.maxBytes ?? Number.POSITIVE_INFINITY;
    const minBytes = ctx.targetBand?.minBytes ?? 0;
    const overheadBytes = 1536 + totalPages * 600;
    const jpegBudgetTotal = Number.isFinite(maxBytes)
      ? Math.max(totalPages * 512, maxBytes - overheadBytes)
      : Number.POSITIVE_INFINITY;

    const presetBaseQ =
      ctx.options.qualityPreset === 'sharpest'
        ? 82
        : ctx.options.qualityPreset === 'smallest'
          ? 42
          : 62;

    const encodeForDpi = async (
      dpi: number,
      fixedQ: number | null,
      attemptIdx: number,
      totalAttempts: number,
    ): Promise<{ bytes: Uint8Array; chosenQ: number } | null> => {
      const outDoc = await PDFDocument.create();
      let qSum = 0;

      for (let i = 0; i < totalPages; i++) {
        if (ctx.isCancelled()) return null;
        const pageMeta = pagesMeta[i];
        if (!pageMeta) continue;

        const { width, height } = computePageRenderSize(
          pageMeta.widthPt,
          pageMeta.heightPt,
          dpi,
          ctx.options.isMobile,
        );

        let pixels: PixelBuffer;
        try {
          pixels = await this.renderPage!(i, width, height, {
            password: ctx.options.password,
          });
        } catch {
          return null;
        }
        if (ctx.isCancelled()) return null;

        const pageShare = (Math.max(1, pageMeta.widthPt * pageMeta.heightPt) / totalArea) * jpegBudgetTotal;
        let chosenBytes: Uint8Array;
        let chosenQ: number;

        if (fixedQ !== null || !Number.isFinite(pageShare)) {
          chosenQ = fixedQ ?? presetBaseQ;
          const res = await ctx.codecs.encodeImage(pixels, {
            format: 'jpeg',
            quality: chosenQ,
            chroma: '4:2:0',
            progressive: false,
          });
          chosenBytes = res.bytes;
        } else {
          // Binary search JPEG quality per page to match area-weighted byte budget.
          let lo = 12;
          let hi = 90;
          let bestUnder: { bytes: Uint8Array; q: number } | null = null;
          let smallest: { bytes: Uint8Array; q: number } | null = null;

          for (let step = 0; step < 5; step++) {
            const q = step === 0 ? Math.min(hi, Math.max(lo, presetBaseQ)) : Math.round((lo + hi) / 2);
            const enc = await ctx.codecs.encodeImage(pixels, {
              format: 'jpeg',
              quality: q,
              chroma: '4:2:0',
              progressive: false,
            });
            if (!smallest || enc.bytes.byteLength < smallest.bytes.byteLength) {
              smallest = { bytes: enc.bytes, q };
            }
            if (enc.bytes.byteLength <= pageShare) {
              if (!bestUnder || q > bestUnder.q) {
                bestUnder = { bytes: enc.bytes, q };
              }
              lo = q + 1;
            } else {
              hi = q - 1;
            }
            if (lo > hi) break;
          }

          const picked = bestUnder ?? smallest!;
          chosenBytes = picked.bytes;
          chosenQ = picked.q;
        }

        qSum += chosenQ;
        const embedded = await outDoc.embedJpg(chosenBytes);
        const page = outDoc.addPage([pageMeta.widthPt, pageMeta.heightPt]);
        page.drawImage(embedded, {
          x: 0,
          y: 0,
          width: pageMeta.widthPt,
          height: pageMeta.heightPt,
        });

        ctx.onProgress({
          engineId: 'rasterize-smallest',
          phase: 'encoding',
          fraction: Math.min(0.99, (attemptIdx + (i + 1) / totalPages) / totalAttempts),
          page: i + 1,
          totalPages,
        });
      }

      const bytes = await outDoc.save({ useObjectStreams: true });
      return { bytes, chosenQ: Math.round(qSum / totalPages) };
    };

    const sortedDpis = [...this.dpiLadder].sort((a, b) => b - a);
    const warnings = buildWarnings(ctx);
    let bestUnder: { bytes: Uint8Array; dpi: number; q: number } | null = null;
    let bestSmallest: { bytes: Uint8Array; dpi: number; q: number } | null = null;
    let bestInRange: { bytes: Uint8Array; dpi: number; q: number } | null = null;

    const dpisToTry = ctx.targetBand
      ? sortedDpis
      : [sortedDpis.includes(120) ? 120 : (sortedDpis[0] ?? 120)];

    for (let idx = 0; idx < dpisToTry.length; idx++) {
      if (ctx.isCancelled()) return null;
      const dpi = dpisToTry[idx] ?? 120;
      const res = await encodeForDpi(dpi, ctx.targetBand ? null : presetBaseQ, idx, dpisToTry.length);
      if (!res) continue;

      const cand = { bytes: res.bytes, dpi, q: res.chosenQ };
      if (!bestSmallest || cand.bytes.byteLength < bestSmallest.bytes.byteLength) {
        bestSmallest = cand;
      }
      if (cand.bytes.byteLength <= maxBytes) {
        if (!bestUnder || cand.dpi > bestUnder.dpi || (cand.dpi === bestUnder.dpi && cand.q > bestUnder.q)) {
          bestUnder = cand;
        }
        if (cand.bytes.byteLength >= minBytes) {
          bestInRange = cand;
          // Highest DPI meeting target band already found; stop immediately.
          break;
        }
      }
    }

    const chosen = bestInRange ?? bestUnder ?? bestSmallest;
    if (!chosen || ctx.isCancelled()) {
      return null;
    }

    ctx.onProgress({
      engineId: 'rasterize-smallest',
      phase: 'encoding',
      fraction: 1,
      page: totalPages,
      totalPages,
      bestBytes: chosen.bytes.byteLength,
    });

    return {
      engineId: 'rasterize-smallest',
      bytes: chosen.bytes,
      warnings,
      stats: {
        chosenDpi: chosen.dpi,
        chosenJpegQ: chosen.q,
        elapsedMs: Math.round(performance.now() - startMs),
      },
      preservesTextLayer: false,
      preservesForms: false,
      preservesLinksAndBookmarks: false,
      droppedAttachments: ctx.analysis.attachments.hasEmbeddedFiles,
      rasterized: true,
    };
  }
}

export const rasterizeSmallestEngine = new RasterizeSmallestEngine();
