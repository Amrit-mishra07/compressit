import { Ssimulacra2Metric } from '../codecs/metric-ssimulacra2';
import { computeInkOverlap } from '../optimize/inkMask';
import type { PerceptualMetric, PixelBuffer } from '../types/codecs';
import type {
  PdfDiagnosticCode,
  PdfPageVerifyReport,
  PdfVerifyReport,
} from '../types/pdf';
import { INK_OVERLAP_MIN, computeVerifyRenderBudget } from './constants';
import {
  PageRenderError,
  extractPageText,
  getPageSizePt,
  openPdfJsDocument,
  renderPageToPixels,
  type OpenPdfJsOptions,
  type PDFDocumentProxy,
} from './pdfjsRuntime';
import { comparePageText } from './textDiff';

export interface VerifyPdfOptions {
  password?: string;
  skipTextCheck?: boolean; // true ONLY for explicit Engine 5 (rasterize-smallest)
  canvasTrusted?: boolean;
  minSsim2?: number;
  minInkOverlap?: number;
  metric?: PerceptualMetric | null;
  renderPage?: (
    doc: PDFDocumentProxy,
    pageIndex: number,
    maxPixels: number,
    maxSidePx: number,
  ) => Promise<PixelBuffer>;
  onProgress?: (pageIndex: number, totalPages: number) => void;
  pdfjsOptions?: Partial<OpenPdfJsOptions>;
  isCancelled?: () => boolean;
}

const DEFAULT_MIN_SSIM2 = 30;
const PAGE_SIZE_TOLERANCE_PT = 1.0;
const MAX_SHIFT_SEARCH_PX = 24;

interface LumStats {
  lum: Float32Array;
  mean: number;
  std: number;
}

function computeLumStats(pixels: PixelBuffer): LumStats {
  const count = pixels.width * pixels.height;
  const data = pixels.data;
  const lum = new Float32Array(count);
  let sum = 0;
  for (let i = 0; i < count; i++) {
    const si = i * 4;
    const y =
      0.2126 * (data[si] ?? 0) +
      0.7152 * (data[si + 1] ?? 0) +
      0.0722 * (data[si + 2] ?? 0);
    lum[i] = y;
    sum += y;
  }
  const mean = count > 0 ? sum / count : 0;
  let sq = 0;
  for (let i = 0; i < count; i++) {
    const d = lum[i]! - mean;
    sq += d * d;
  }
  const std = count > 0 ? Math.sqrt(sq / count) : 0;
  return { lum, mean, std };
}

function computeCorrelation(a: Float32Array, meanA: number, stdA: number, b: Float32Array, meanB: number, stdB: number): number {
  const n = Math.min(a.length, b.length);
  if (n === 0 || stdA < 1e-6 || stdB < 1e-6) return 0;
  let cov = 0;
  for (let i = 0; i < n; i++) {
    cov += (a[i]! - meanA) * (b[i]! - meanB);
  }
  return cov / (n * stdA * stdB);
}

function computeProfileShift(
  refLum: Float32Array,
  candLum: Float32Array,
  width: number,
  height: number,
): number {
  if (width < 16 || height < 16) return 0;

  const profileCorr = (a: Float64Array, b: Float64Array, shift: number): number => {
    const len = a.length;
    const start = Math.max(0, -shift);
    const end = Math.min(len, len - shift);
    const n = end - start;
    if (n < 8) return 0;
    let sumA = 0;
    let sumB = 0;
    for (let i = start; i < end; i++) {
      sumA += a[i]!;
      sumB += b[i + shift]!;
    }
    const mA = sumA / n;
    const mB = sumB / n;
    let num = 0;
    let denA = 0;
    let denB = 0;
    for (let i = start; i < end; i++) {
      const da = a[i]! - mA;
      const db = b[i + shift]! - mB;
      num += da * db;
      denA += da * da;
      denB += db * db;
    }
    const den = Math.sqrt(denA * denB);
    return den > 1e-9 ? num / den : 0;
  };

  // Horizontal & vertical gradient energy profiles localize page translation fast in O(W*H).
  const refCol = new Float64Array(width);
  const candCol = new Float64Array(width);
  const refRow = new Float64Array(height);
  const candRow = new Float64Array(height);

  for (let y = 0; y < height; y++) {
    const rowOff = y * width;
    for (let x = 0; x < width; x++) {
      const idx = rowOff + x;
      const rRight = x + 1 < width ? refLum[idx + 1]! : refLum[idx]!;
      const cRight = x + 1 < width ? candLum[idx + 1]! : candLum[idx]!;
      const rDown = y + 1 < height ? refLum[idx + width]! : refLum[idx]!;
      const cDown = y + 1 < height ? candLum[idx + width]! : candLum[idx]!;
      const rGx = Math.abs(rRight - refLum[idx]!);
      const cGx = Math.abs(cRight - candLum[idx]!);
      const rGy = Math.abs(rDown - refLum[idx]!);
      const cGy = Math.abs(cDown - candLum[idx]!);
      refCol[x] = refCol[x]! + rGx;
      candCol[x] = candCol[x]! + cGx;
      refRow[y] = refRow[y]! + rGy;
      candRow[y] = candRow[y]! + cGy;
    }
  }

  const maxDx = Math.min(MAX_SHIFT_SEARCH_PX, Math.floor(width / 4));
  const zeroX = profileCorr(refCol, candCol, 0);
  let bestDx = 0;
  let bestCorrX = zeroX;
  for (let dx = -maxDx; dx <= maxDx; dx++) {
    if (dx === 0) continue;
    const c = profileCorr(refCol, candCol, dx);
    if (c > bestCorrX) {
      bestCorrX = c;
      bestDx = dx;
    }
  }

  const maxDy = Math.min(MAX_SHIFT_SEARCH_PX, Math.floor(height / 4));
  const zeroY = profileCorr(refRow, candRow, 0);
  let bestDy = 0;
  let bestCorrY = zeroY;
  for (let dy = -maxDy; dy <= maxDy; dy++) {
    if (dy === 0) continue;
    const c = profileCorr(refRow, candRow, dy);
    if (c > bestCorrY) {
      bestCorrY = c;
      bestDy = dy;
    }
  }

  const shiftedX = Math.abs(bestDx) >= 4 && zeroX < 0.85 && bestCorrX - zeroX > 0.12 ? Math.abs(bestDx) : 0;
  const shiftedY = Math.abs(bestDy) >= 4 && zeroY < 0.85 && bestCorrY - zeroY > 0.12 ? Math.abs(bestDy) : 0;
  return Math.hypot(shiftedX, shiftedY);
}

/**
 * Fallback perceptual score in `-100..100` when `ssimulacra2.wasm` is unavailable
 * (e.g. isolated unit tests without wasm initialization). Identical frames score 100.
 */
function fallbackPixelScore(ref: PixelBuffer, cand: PixelBuffer): number {
  const n = Math.min(ref.data.length, cand.data.length);
  if (n === 0) return 100;
  let sse = 0;
  let count = 0;
  for (let i = 0; i < n; i += 4) {
    const dr = (ref.data[i] ?? 0) - (cand.data[i] ?? 0);
    const dg = (ref.data[i + 1] ?? 0) - (cand.data[i + 1] ?? 0);
    const db = (ref.data[i + 2] ?? 0) - (cand.data[i + 2] ?? 0);
    sse += dr * dr + dg * dg + db * db;
    count += 3;
  }
  const mse = sse / Math.max(1, count);
  if (mse <= 1e-6) return 100;
  const rmse = Math.sqrt(mse);
  // Maps RMSE=0 -> 100, RMSE=10 -> ~76, RMSE=25 -> ~40, RMSE=60 -> ~-44.
  return Math.max(-100, Math.min(100, 100 - rmse * 2.4));
}

function alignToMinDimensions(a: PixelBuffer, b: PixelBuffer): [PixelBuffer, PixelBuffer] {
  if (a.width === b.width && a.height === b.height) return [a, b];
  const w = Math.min(a.width, b.width);
  const h = Math.min(a.height, b.height);
  const crop = (src: PixelBuffer): PixelBuffer => {
    const out = new Uint8ClampedArray(w * h * 4);
    const rowBytes = w * 4;
    for (let y = 0; y < h; y++) {
      const sOff = y * src.width * 4;
      out.set(src.data.subarray(sOff, sOff + rowBytes), y * rowBytes);
    }
    return { data: out, width: w, height: h, colorSpace: 'srgb' };
  };
  return [crop(a), crop(b)];
}

function dedupeCodes(codes: PdfDiagnosticCode[]): PdfDiagnosticCode[] {
  return [...new Set(codes)];
}

/**
 * Verifies a compressed PDF candidate against the original PDF:
 * - opens cleanly, matching page count and page sizes (`<= 1 pt`)
 * - per-page pixel-budgeted render comparison (never retains all bitmaps)
 * - rejects blank, black, inverted (polarity flip), shifted, low-score, or
 *   text/Devanagari-broken pages (`skipTextCheck: true` ONLY for Engine 5).
 */
export async function verifyPdfCandidate(
  originalBytes: Uint8Array,
  candidateBytes: Uint8Array,
  opts: VerifyPdfOptions = {},
): Promise<PdfVerifyReport> {
  const minSsim2 = opts.minSsim2 ?? DEFAULT_MIN_SSIM2;
  const minInkOverlap = opts.minInkOverlap ?? INK_OVERLAP_MIN;
  const skipTextCheck = opts.skipTextCheck === true;

  const origOpen = await openPdfJsDocument(originalBytes, {
    ...opts.pdfjsOptions,
    password: opts.password,
  });
  if (!origOpen.ok) {
    return {
      passed: false,
      opensCleanly: false,
      pageCountMatches: false,
      pageSizesMatch: false,
      worstPageScore: -Infinity,
      worstPageIndex: 0,
      meanPageScore: -Infinity,
      textPassed: false,
      pages: [],
      rejectionCodes: ['pdf-verify-open-failed'],
    };
  }

  const candOpen = await openPdfJsDocument(candidateBytes, {
    ...opts.pdfjsOptions,
    password: opts.password,
  });
  if (!candOpen.ok) {
    await origOpen.destroy();
    return {
      passed: false,
      opensCleanly: false,
      pageCountMatches: false,
      pageSizesMatch: false,
      worstPageScore: -Infinity,
      worstPageIndex: 0,
      meanPageScore: -Infinity,
      textPassed: false,
      pages: [],
      rejectionCodes: ['pdf-verify-open-failed'],
    };
  }

  try {
    const origDoc = origOpen.doc;
    const candDoc = candOpen.doc;
    const pageCount = origDoc.numPages;

    if (candDoc.numPages !== pageCount) {
      return {
        passed: false,
        opensCleanly: true,
        pageCountMatches: false,
        pageSizesMatch: false,
        worstPageScore: -Infinity,
        worstPageIndex: 0,
        meanPageScore: -Infinity,
        textPassed: false,
        pages: [],
        rejectionCodes: ['pdf-verify-page-mismatch'],
      };
    }

    const budget = computeVerifyRenderBudget(pageCount);
    let activeMetric: PerceptualMetric | null = null;
    if (opts.metric !== undefined) {
      activeMetric = opts.metric;
    } else {
      const candidate = new Ssimulacra2Metric();
      if (await candidate.isAvailable()) {
        activeMetric = candidate;
      }
    }

    const pages: PdfPageVerifyReport[] = [];
    const globalRejections: PdfDiagnosticCode[] = [];
    let pageSizesMatch = true;
    let textPassed = true;
    let worstPageScore = Infinity;
    let worstPageIndex = 0;
    let scoreSum = 0;
    let scoredCount = 0;

    for (let i = 0; i < pageCount; i++) {
      if (opts.isCancelled?.()) {
        throw new Error('Verification cancelled');
      }

      const pageRejections: PdfDiagnosticCode[] = [];
      let ssim2: number | undefined;
      let inkOverlap: number | undefined;
      let textSimilarity: number | undefined;
      let devanagariRecall: number | undefined;
      let shiftedPx: number | undefined;
      let blankOrBlack = false;

      const origPage = await origDoc.getPage(i + 1);
      const candPage = await candDoc.getPage(i + 1);

      try {
        const origSize = getPageSizePt(origPage);
        const candSize = getPageSizePt(candPage);
        if (
          Math.abs(origSize.widthPt - candSize.widthPt) > PAGE_SIZE_TOLERANCE_PT ||
          Math.abs(origSize.heightPt - candSize.heightPt) > PAGE_SIZE_TOLERANCE_PT
        ) {
          pageSizesMatch = false;
          pageRejections.push('pdf-verify-page-mismatch');
        }

        if (!skipTextCheck) {
          const [origText, candText] = await Promise.all([
            extractPageText(origPage),
            extractPageText(candPage),
          ]);
          const diff = comparePageText(origText, candText);
          textSimilarity = diff.similarity;
          devanagariRecall = diff.devanagariRecall;
          if (!diff.passed) {
            textPassed = false;
            pageRejections.push(...diff.rejectionCodes);
          }
        }
      } finally {
        try {
          origPage.cleanup();
        } catch {
          // Ignore cleanup errors.
        }
        try {
          candPage.cleanup();
        } catch {
          // Ignore cleanup errors.
        }
      }

      // Render one page pair at a time and release immediately after scoring.
      let origPixels: PixelBuffer | null = null;
      let candPixels: PixelBuffer | null = null;
      try {
        if (opts.renderPage) {
          origPixels = await opts.renderPage(origDoc, i, budget.maxPixels, budget.maxSidePx);
          candPixels = await opts.renderPage(candDoc, i, budget.maxPixels, budget.maxSidePx);
        } else {
          const rOrig = await renderPageToPixels(origDoc, i, budget.maxPixels, budget.maxSidePx, {
            canvasTrusted: opts.canvasTrusted,
          });
          const rCand = await renderPageToPixels(candDoc, i, budget.maxPixels, budget.maxSidePx, {
            canvasTrusted: opts.canvasTrusted,
          });
          origPixels = rOrig.pixels;
          candPixels = rCand.pixels;
        }
      } catch (err) {
        if (err instanceof PageRenderError) {
          if (err.kind === 'canvas-noise') {
            pageRejections.push('pdf-canvas-noise-detected');
          } else {
            pageRejections.push('pdf-verify-low-score');
          }
        } else {
          pageRejections.push('pdf-verify-low-score');
        }
      }

      if (origPixels && candPixels) {
        const [refAligned, candAligned] = alignToMinDimensions(origPixels, candPixels);
        const origStats = computeLumStats(refAligned);
        const candStats = computeLumStats(candAligned);

        // Blank page: candidate collapsed to nearly uniform white while original had content.
        if (candStats.mean >= 252 && candStats.std <= 2.5 && origStats.std >= 6) {
          blankOrBlack = true;
          pageRejections.push('pdf-verify-blank-page');
        }
        // Black page: candidate collapsed to nearly uniform black while original was not black.
        else if (candStats.mean <= 5 && candStats.std <= 3.5 && origStats.mean >= 20) {
          blankOrBlack = true;
          pageRejections.push('pdf-verify-black-page');
        }

        // Polarity flip / inverted page (e.g. CMYK / `/BlackIs1` inversion).
        if (!blankOrBlack && origStats.std >= 10 && candStats.std >= 10) {
          const corr = computeCorrelation(
            origStats.lum,
            origStats.mean,
            origStats.std,
            candStats.lum,
            candStats.mean,
            candStats.std,
          );
          if (corr < -0.5) {
            pageRejections.push('pdf-verify-inverted-page');
          }
        }

        // Page translation / shift check via edge-gradient profile cross-correlation.
        if (!blankOrBlack) {
          shiftedPx = computeProfileShift(
            origStats.lum,
            candStats.lum,
            refAligned.width,
            refAligned.height,
          );
          if (shiftedPx >= 4) {
            pageRejections.push('pdf-verify-shifted-page');
          }
        }

        // Ink mask overlap (Stage 1 helper).
        if (!blankOrBlack && refAligned.width >= 4 && refAligned.height >= 4) {
          const overlap = computeInkOverlap(refAligned, candAligned);
          inkOverlap = overlap.combined;
          if (overlap.refInkCount > 0 && overlap.combined < minInkOverlap) {
            pageRejections.push('pdf-verify-low-score');
          }
        }

        // SSIMULACRA2 score (with deterministic pixel fallback when wasm is unavailable).
        if (activeMetric && refAligned.width >= 8 && refAligned.height >= 8) {
          try {
            const metricRes = await activeMetric.score(refAligned, candAligned);
            ssim2 = metricRes.score;
          } catch {
            ssim2 = fallbackPixelScore(refAligned, candAligned);
          }
        } else {
          ssim2 = fallbackPixelScore(refAligned, candAligned);
        }

        if (ssim2 < minSsim2 && !blankOrBlack) {
          pageRejections.push('pdf-verify-low-score');
        }
      }

      const uniquePageRejects = dedupeCodes(pageRejections);
      const effectiveScore = blankOrBlack ? -100 : (ssim2 ?? -100);
      if (effectiveScore < worstPageScore) {
        worstPageScore = effectiveScore;
        worstPageIndex = i;
      }
      scoreSum += effectiveScore;
      scoredCount += 1;

      globalRejections.push(...uniquePageRejects);
      pages.push({
        pageIndex: i,
        passed: uniquePageRejects.length === 0,
        ssim2,
        inkOverlap,
        textSimilarity,
        devanagariRecall,
        shiftedPx,
        blankOrBlack,
        rejectionCodes: uniquePageRejects,
      });

      opts.onProgress?.(i, pageCount);
    }

    const finalWorst = scoredCount > 0 ? worstPageScore : 100;
    const meanPageScore = scoredCount > 0 ? scoreSum / scoredCount : 100;
    const rejectionCodes = dedupeCodes(globalRejections);
    const passed =
      pageSizesMatch && textPassed && pages.every((p) => p.passed) && rejectionCodes.length === 0;

    return {
      passed,
      opensCleanly: true,
      pageCountMatches: true,
      pageSizesMatch,
      worstPageScore: finalWorst,
      worstPageIndex,
      meanPageScore,
      textPassed,
      pages,
      rejectionCodes,
    };
  } finally {
    await Promise.all([origOpen.destroy(), candOpen.destroy()]);
  }
}
