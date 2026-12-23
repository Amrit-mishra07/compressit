import { PDFDocument } from '@cantoo/pdf-lib';
import { computeTargetBand, type TargetBand } from '../core/bytes';
import { sanitizeFilename } from '../core/filename';
import type { PixelBuffer } from '../types/codecs';
import type {
  PdfAnalysis,
  PdfAttemptSummary,
  PdfCompressOptions,
  PdfCompressResult,
  PdfDiagnostic,
  PdfDiagnosticCode,
  PdfEngine,
  PdfEngineContext,
  PdfEngineId,
  PdfEngineOutput,
  PdfEngineProgress,
  PdfErrorCode,
  PdfImageCodecOps,
  PdfVerifyReport,
} from '../types/pdf';
import { classifyQualityBand } from '../utils/qualityWords';
import { analyzePdf, PdfAnalyzeError } from './analyze';
import { MAX_PDF_BYTES_DESKTOP, MAX_PDF_BYTES_MOBILE } from './constants';
import { collectDocumentImagePlacements } from './ctm';
import { GhostscriptEngine } from './engines/ghostscript';
import { LosslessCleanupEngine } from './engines/losslessCleanup';
import { MrcScanEngine, type PdfPageRenderer } from './engines/mrcScan';
import { RasterizeSmallestEngine } from './engines/rasterizeSmallest';
import { SurgicalImagesEngine } from './engines/surgicalImages';
import { isGsWasmReady } from './gsLoader';
import { openPdfJsDocument, renderPageToPixels, type OpenPdfJsResult } from './pdfjsRuntime';
import { verifyPdfCandidate, type VerifyPdfOptions } from './verify';
import { recoverPdfXref, type XrefRecoverOptions, type XrefRecoverResult } from './xref-recover';

export class PdfPipelineError extends Error {
  readonly code: PdfErrorCode;
  readonly suggestDesktopOrSplit?: boolean;

  constructor(code: PdfErrorCode, message?: string, suggestDesktopOrSplit?: boolean) {
    super(message ?? code);
    this.name = 'PdfPipelineError';
    this.code = code;
    this.suggestDesktopOrSplit = suggestDesktopOrSplit;
  }
}

export type PdfPipelineStage =
  | 'analyzing'
  | 'optimising'
  | 'gs-download'
  | 'verifying'
  | 'packaging';

export interface PdfPipelineDeps {
  codecs: PdfImageCodecOps;
  cachedAnalysis?: PdfAnalysis;
  engines?: Partial<Record<PdfEngineId, PdfEngine>> | readonly PdfEngine[];
  analyzePdf?: (
    bytes: Uint8Array,
    filename: string,
    opts: {
      target?: PdfCompressOptions['target'];
      password?: string;
      isMobile: boolean;
      canvasTrusted?: boolean;
    },
  ) => Promise<PdfAnalysis>;
  recoverXref?: (bytes: Uint8Array, opts?: XrefRecoverOptions) => Promise<XrefRecoverResult>;
  verifyCandidate?: (
    originalBytes: Uint8Array,
    candidateBytes: Uint8Array,
    opts?: VerifyPdfOptions,
  ) => Promise<PdfVerifyReport>;
  renderPage?: PdfPageRenderer;
  isGsReady?: () => boolean;
  isCancelled?: () => boolean;
  abortSignal?: AbortSignal;
  onProgress?: (stage: PdfPipelineStage, update: PdfEngineProgress) => void;
}

interface VerifiedCandidate {
  output: PdfEngineOutput;
  verify: PdfVerifyReport;
  usedGsDownloadCached?: boolean;
}

export function isOutOfMemoryError(err: unknown): boolean {
  if (err instanceof RangeError) return true;
  const msg = err instanceof Error ? err.message : String(err ?? '');
  return /out of memory|\boom\b|cannot allocate|array buffer allocation|invalid array length|memory access out of bounds/i.test(
    msg,
  );
}

function isCancelledError(err: unknown): boolean {
  if (err instanceof PdfPipelineError && err.code === 'cancelled') return true;
  if (typeof err === 'object' && err !== null) {
    const rec = err as { name?: unknown; message?: unknown };
    if (rec.name === 'AbortError') return true;
    if (rec.message === 'Verification cancelled') return true;
  }
  return false;
}

function isWrongPasswordLikeError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? '');
  return /wrong password|incorrect password|invalid password/i.test(msg);
}

function toExactArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

function basenameOf(name: string): string {
  const parts = name.split(/[/\\]/);
  return parts[parts.length - 1] || 'document.pdf';
}

function resolveOutputFilename(filename: string, safeAsciiFilename: boolean): string {
  if (safeAsciiFilename) {
    return sanitizeFilename(filename, 'pdf');
  }
  const base = basenameOf(filename);
  return /\.pdf$/i.test(base) ? base : `${base}.pdf`;
}

function dedupeDiagnostics(items: PdfDiagnostic[]): PdfDiagnostic[] {
  const seen = new Set<string>();
  const out: PdfDiagnostic[] = [];
  for (const d of items) {
    const key = `${d.code}:${JSON.stringify(d.params ?? {})}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(d);
  }
  return out;
}

function resolveTargetBand(target: PdfCompressOptions['target']): TargetBand | null {
  if (target.mode === 'none') return null;
  if (target.mode === 'max') {
    return computeTargetBand({ maxBytes: target.maxBytes });
  }
  return computeTargetBand({ minBytes: target.minBytes, maxBytes: target.maxBytes });
}

function fitsTargetBand(bytes: number, band: TargetBand | null): boolean {
  if (!band || band.kbWindowConflict) return false;
  return bytes >= band.minBytes && bytes <= band.maxBytes;
}

/**
 * Computes `PDFRef -> min effective DPI` across the document for `SurgicalImagesEngine`.
 * Unmeasurable placements (patterns, deep/cyclic forms, zero-area CTMs) are omitted so
 * the engine conservatively keeps `scale = 1`.
 */
export function buildEffectiveDpiMap(pdfDoc: PDFDocument): Map<string, number> {
  const report = collectDocumentImagePlacements(pdfDoc);
  const map = new Map<string, number>();
  for (const [key, agg] of report.byKey.entries()) {
    if (
      !agg.unmeasurable &&
      !report.unmeasurable.has(key) &&
      typeof agg.effectiveDpi === 'number' &&
      Number.isFinite(agg.effectiveDpi) &&
      agg.effectiveDpi > 0
    ) {
      map.set(key, agg.effectiveDpi);
    }
  }
  return map;
}

function createLazyPdfJsRenderer(
  workingBytes: Uint8Array,
  options: PdfCompressOptions,
): { renderPage: PdfPageRenderer; destroy: () => Promise<void> } {
  let openPromise: Promise<OpenPdfJsResult> | null = null;
  let openResult: OpenPdfJsResult | null = null;

  const ensureOpen = async (password?: string): Promise<Extract<OpenPdfJsResult, { ok: true }>> => {
    if (!openPromise) {
      openPromise = openPdfJsDocument(workingBytes, {
        password: password ?? options.password,
      }).then((res) => {
        openResult = res;
        return res;
      });
    }
    const res = await openPromise;
    if (!res.ok) {
      throw new Error(res.message);
    }
    return res;
  };

  const renderPage: PdfPageRenderer = async (
    pageIndex: number,
    targetWidth: number,
    targetHeight: number,
    opts?: { password?: string },
  ): Promise<PixelBuffer> => {
    const opened = await ensureOpen(opts?.password);
    const maxPixels = Math.max(1, Math.round(targetWidth) * Math.round(targetHeight));
    const maxSidePx = Math.max(1, Math.round(Math.max(targetWidth, targetHeight)));
    const rendered = await renderPageToPixels(opened.doc, pageIndex, maxPixels, maxSidePx, {
      canvasTrusted: options.canvasTrusted,
    });
    return rendered.pixels;
  };

  const destroy = async (): Promise<void> => {
    if (openResult?.ok) {
      await openResult.destroy().catch(() => undefined);
    } else if (openPromise) {
      const res = await openPromise.catch(() => null);
      if (res?.ok) {
        await res.destroy().catch(() => undefined);
      }
    }
    openPromise = null;
    openResult = null;
  };

  return { renderPage, destroy };
}

function resolveEngineMap(
  deps: PdfPipelineDeps,
  renderPage: PdfPageRenderer,
): Record<PdfEngineId, PdfEngine> {
  const defaults: Record<PdfEngineId, PdfEngine> = {
    'lossless-cleanup': new LosslessCleanupEngine(),
    'surgical-images': new SurgicalImagesEngine({
      getEffectiveDpiMap: (pdfDoc) => buildEffectiveDpiMap(pdfDoc),
    }),
    ghostscript: new GhostscriptEngine(),
    'mrc-scan': new MrcScanEngine({ renderPage }),
    'rasterize-smallest': new RasterizeSmallestEngine({ renderPage }),
  };

  const overrides = deps.engines;
  if (!overrides) return defaults;

  if (Array.isArray(overrides)) {
    for (const eng of overrides as readonly PdfEngine[]) {
      defaults[eng.id] = eng;
    }
    return defaults;
  }

  for (const [id, eng] of Object.entries(overrides) as [PdfEngineId, PdfEngine | undefined][]) {
    if (eng) defaults[id] = eng;
  }
  return defaults;
}

function pickBestCandidate(
  candidates: readonly VerifiedCandidate[],
  targetBand: TargetBand | null,
): VerifiedCandidate | null {
  if (candidates.length === 0) return null;

  const byScoreThenSize = (a: VerifiedCandidate, b: VerifiedCandidate): number => {
    const scoreDiff = b.verify.worstPageScore - a.verify.worstPageScore;
    if (Math.abs(scoreDiff) > 1e-6) return scoreDiff;
    return a.output.bytes.byteLength - b.output.bytes.byteLength;
  };

  if (!targetBand || targetBand.kbWindowConflict) {
    return [...candidates].sort(byScoreThenSize)[0] ?? null;
  }

  const inRange = candidates.filter(
    (c) =>
      c.output.bytes.byteLength >= targetBand.minBytes &&
      c.output.bytes.byteLength <= targetBand.maxBytes,
  );
  if (inRange.length > 0) {
    return [...inRange].sort(byScoreThenSize)[0] ?? null;
  }

  const underMax = candidates.filter((c) => c.output.bytes.byteLength <= targetBand.maxBytes);
  if (underMax.length > 0) {
    return [...underMax].sort(byScoreThenSize)[0] ?? null;
  }

  // None met maxBytes: pick smallest verified candidate (tie-break: highest worst-page score).
  return (
    [...candidates].sort((a, b) => {
      const sizeDiff = a.output.bytes.byteLength - b.output.bytes.byteLength;
      if (sizeDiff !== 0) return sizeDiff;
      return b.verify.worstPageScore - a.verify.worstPageScore;
    })[0] ?? null
  );
}

function computeQualityBandForCandidate(cand: VerifiedCandidate) {
  if (cand.output.engineId === 'lossless-cleanup') {
    return classifyQualityBand({ lossless: true });
  }
  const hasRealSsim2 = cand.verify.pages.some(
    (p) => typeof p.ssim2 === 'number' && Number.isFinite(p.ssim2),
  );
  return classifyQualityBand({
    lossless: false,
    ...(hasRealSsim2 && Number.isFinite(cand.verify.worstPageScore)
      ? { ssim2: cand.verify.worstPageScore }
      : {}),
    jpegQuality: cand.output.stats.chosenJpegQ,
    scale:
      typeof cand.output.stats.chosenDpi === 'number' && cand.output.stats.chosenDpi > 0
        ? Math.min(1, cand.output.stats.chosenDpi / 200)
        : undefined,
  });
}

function emptyStats(): PdfAttemptSummary['stats'] {
  return { elapsedMs: 0 };
}

function canReuseCachedAnalysis(
  cached: PdfAnalysis | undefined,
  bytes: Uint8Array,
  filename: string,
  options: PdfCompressOptions,
): cached is PdfAnalysis {
  if (!cached) return false;
  if (cached.filename !== filename) return false;
  if (cached.bytes.totalBytes !== bytes.byteLength) return false;
  if (
    cached.encryption.kind === 'open-password' &&
    cached.pageCount === 0 &&
    Boolean(options.password && options.password.length > 0)
  ) {
    return false;
  }
  return true;
}

/**
 * Orchestrates all 5 PDF engines gentlest-first (zero-download before lazy GS download,
 * destructive Engine 5 strictly opt-in), enforcing input caps, encryption/signature/form/
 * attachment guards, never-larger rejection, per-page verification, and exact `gapBytes`.
 *
 * Passwords are used transiently in memory only and are never stored or echoed.
 */
export async function runPdfPipeline(
  bytes: Uint8Array,
  filename: string,
  options: PdfCompressOptions,
  deps: PdfPipelineDeps,
): Promise<PdfCompressResult> {
  const startMs = performance.now();
  const isCancelled = () =>
    Boolean(deps.isCancelled?.() || deps.abortSignal?.aborted);
  const checkCancelled = () => {
    if (isCancelled()) {
      throw new PdfPipelineError('cancelled', 'PDF processing was cancelled.');
    }
  };
  const emitProgress = (stage: PdfPipelineStage, update: PdfEngineProgress) => {
    deps.onProgress?.(stage, update);
  };

  const outputFilename = resolveOutputFilename(filename, options.safeAsciiFilename);
  const originalBytes = bytes.byteLength;
  const maxCap = options.isMobile ? MAX_PDF_BYTES_MOBILE : MAX_PDF_BYTES_DESKTOP;

  const lazyRenderer = deps.renderPage ? null : createLazyPdfJsRenderer(bytes, options);

  try {
    checkCancelled();

    if (originalBytes === 0) {
      throw new PdfPipelineError('zero-byte', 'PDF file is empty (0 bytes).');
    }
    if (originalBytes > maxCap) {
      throw new PdfPipelineError(
        'exceeds-input-cap',
        `PDF size ${originalBytes} bytes exceeds ${maxCap} byte limit.`,
        options.isMobile,
      );
    }

    const targetBand = resolveTargetBand(options.target);
    const diagnostics: PdfDiagnostic[] = [];
    if (targetBand?.kbWindowConflict) {
      diagnostics.push({ code: 'pdf-kb-window-conflict', severity: 'warn' });
    }

    // Step 1: Analyze (or reuse validated cached analysis).
    let analysis: PdfAnalysis;
    if (canReuseCachedAnalysis(deps.cachedAnalysis, bytes, filename, options)) {
      analysis = deps.cachedAnalysis;
    } else {
      emitProgress('analyzing', {
        engineId: 'lossless-cleanup',
        phase: 'preparing',
        fraction: 0.1,
      });
      const analyzer = deps.analyzePdf ?? analyzePdf;
      analysis = await analyzer(bytes, filename, {
        target: options.target,
        password: options.password,
        isMobile: options.isMobile,
        canvasTrusted: options.canvasTrusted,
      });
    }
    checkCancelled();

    // Step 2: Hard encryption guard for locked open-password PDFs.
    if (analysis.encryption.kind === 'open-password' && analysis.pageCount === 0) {
      const wrong = analysis.diagnostics.some((d) => d.code === 'pdf-wrong-password');
      throw new PdfPipelineError(
        wrong ? 'wrong-password' : 'password-required',
        wrong
          ? 'The password entered did not open this PDF.'
          : 'An open password is required to process this PDF.',
      );
    }

    if (analysis.encryption.kind === 'restrictions-only') {
      diagnostics.push({ code: 'pdf-restrictions-only', severity: 'warn' });
    }
    const hadEncryption = analysis.encryption.kind !== 'none';

    // Step 3: XRef recovery if analysis flagged damaged xref.
    let workingBytes = bytes;
    if (analysis.xrefRecovered) {
      const recover = deps.recoverXref ?? recoverPdfXref;
      const recovered = await recover(bytes, { force: true });
      if (recovered.recovered) {
        workingBytes = recovered.bytes;
        diagnostics.push(...recovered.warnings);
      }
      checkCancelled();
    }

    // Never report restrictions-only PDFs as corrupt when decrypting with empty/owner password.
    if (analysis.encryption.kind === 'restrictions-only' && !deps.engines) {
      try {
        const testDoc = await PDFDocument.load(workingBytes, {
          ignoreEncryption: false,
          password: options.password ?? '',
          preserveXFA: true,
          updateMetadata: false,
        });
        void testDoc;
      } catch (err) {
        if (options.password && options.password.length > 0 && isWrongPasswordLikeError(err)) {
          throw new PdfPipelineError('wrong-password', 'The owner password did not unlock this PDF.');
        }
        throw new PdfPipelineError(
          'restrictions-only',
          'This PDF has editing or printing restrictions only — it is not corrupt.',
        );
      }
    }

    const attempts: PdfAttemptSummary[] = [];
    const buildKeptOriginalResult = (
      extraDiags: PdfDiagnostic[],
      verify?: PdfVerifyReport,
    ): PdfCompressResult => {
      const mergedDiags = dedupeDiagnostics([...diagnostics, ...extraDiags]);
      const gapBytes =
        targetBand && !targetBand.kbWindowConflict
          ? Math.max(0, originalBytes - targetBand.maxBytes)
          : 0;
      if (gapBytes > 0) {
        mergedDiags.push({
          code: 'pdf-target-missed',
          severity: 'warn',
          params: { gapBytes },
        });
      }
      return {
        bytes: toExactArrayBuffer(bytes),
        outputFilename,
        originalFilename: filename,
        originalBytes,
        outputBytes: originalBytes,
        outcome: 'kept-original',
        gapBytes,
        chosenEngine: 'original',
        qualityBand: classifyQualityBand({ lossless: true }),
        qualityScoreAvailable: true,
        preservesTextLayer: true,
        preservesForms: true,
        preservesLinksAndBookmarks: true,
        droppedAttachments: false,
        rasterized: false,
        usedGhostscript: false,
        unlockedOutput: false,
        attempts,
        ...(verify ? { verify } : {}),
        diagnostics: dedupeDiagnostics(mergedDiags),
        elapsedMs: Math.max(0, Math.round(performance.now() - startMs)),
      };
    };

    // Step 4: Signed PDF guard — never touch bytes without explicit confirmation.
    if (analysis.signatures.present && !options.confirmBreakSignatures) {
      const skipIds: PdfEngineId[] = [
        'lossless-cleanup',
        'surgical-images',
        'mrc-scan',
        'ghostscript',
        'rasterize-smallest',
      ];
      for (const engineId of skipIds) {
        attempts.push({
          engineId,
          outputBytes: 0,
          accepted: false,
          verified: false,
          skipOrRejectCodes: ['pdf-signed-warning'],
          stats: emptyStats(),
        });
      }
      return buildKeptOriginalResult([
        { code: 'pdf-signed-warning', severity: 'warn' },
        { code: 'pdf-kept-original', severity: 'info' },
      ]);
    }

    // Step 5: Already fits fast-path when no strip/unlock/explicit rasterize is requested.
    if (
      (options.target.mode === 'max' || options.target.mode === 'range') &&
      targetBand !== null &&
      !targetBand.kbWindowConflict &&
      originalBytes <= targetBand.maxBytes &&
      originalBytes >= targetBand.minBytes &&
      !options.stripMetadata &&
      !hadEncryption &&
      !options.allowRasterizeSmallest
    ) {
      return buildKeptOriginalResult([{ code: 'pdf-already-fits', severity: 'info' }]);
    }

    if (analysis.forms.kind !== 'none' && !options.allowFlattenForms) {
      diagnostics.push({ code: 'pdf-forms-preserved', severity: 'info' });
    }
    if (analysis.forms.kind === 'xfa' || analysis.forms.kind === 'both') {
      diagnostics.push({ code: 'pdf-xfa-warning', severity: 'warn' });
    }

    const activeRenderer: PdfPageRenderer =
      deps.renderPage ??
      (lazyRenderer
        ? lazyRenderer.renderPage
        : async () => {
            throw new Error('No PDF page renderer available.');
          });
    const engineMap = resolveEngineMap(deps, activeRenderer);
    const verifyFn = deps.verifyCandidate ?? verifyPdfCandidate;
    const isGsReadyFn = deps.isGsReady ?? isGsWasmReady;
    const hasForms = analysis.forms.kind !== 'none';
    const hasAttachments = analysis.attachments.hasEmbeddedFiles || analysis.attachments.isPortfolio;
    const isScanHeavy =
      analysis.docClass === 'scan' || analysis.pages.some((p) => p.isScanPage);

    const verifiedCandidates: VerifiedCandidate[] = [];
    let bestBytesSeen = originalBytes;
    let seedBytes = workingBytes;
    const verifyRefBytes = analysis.xrefRecovered ? workingBytes : bytes;

    const makeCtx = (engineSeed: Uint8Array): PdfEngineContext => ({
      originalBytes: bytes,
      workingBytes: engineSeed,
      analysis,
      targetBand,
      options,
      codecs: deps.codecs,
      isCancelled,
      abortSignal: deps.abortSignal,
      onProgress: (update) => {
        const stage: PdfPipelineStage =
          update.phase === 'gs-download'
            ? 'gs-download'
            : update.phase === 'verifying'
              ? 'verifying'
              : 'optimising';
        emitProgress(stage, {
          ...update,
          bestBytes: update.bestBytes ?? (bestBytesSeen < originalBytes ? bestBytesSeen : undefined),
        });
      },
    });

    const recordSkipped = (engineId: PdfEngineId, reason?: PdfDiagnosticCode) => {
      attempts.push({
        engineId,
        outputBytes: 0,
        accepted: false,
        verified: false,
        skipOrRejectCodes: reason ? [reason] : [],
        stats: emptyStats(),
      });
    };

    const runAndVerify = async (
      engine: PdfEngine,
      engineSeed: Uint8Array,
    ): Promise<VerifiedCandidate | null> => {
      checkCancelled();
      const ctx = makeCtx(engineSeed);
      let gsSawCached: boolean | undefined;

      if (engine.id === 'ghostscript') {
        const wasReady = isGsReadyFn();
        if (wasReady) gsSawCached = true;
        const origOnProgress = ctx.onProgress;
        ctx.onProgress = (update) => {
          if (update.phase === 'gs-download' && update.downloadCached) {
            gsSawCached = true;
          }
          origOnProgress(update);
        };
      }

      const avail = engine.checkAvailability(ctx);
      if (!avail.available) {
        recordSkipped(engine.id, avail.skipReason);
        return null;
      }

      let output: PdfEngineOutput | null = null;
      try {
        output = await engine.run(ctx);
      } catch (err) {
        if (isOutOfMemoryError(err) || isCancelledError(err)) throw err;
        if (engine.id === 'ghostscript') {
          diagnostics.push({ code: 'pdf-gs-download-failed', severity: 'warn' });
          recordSkipped(engine.id, 'pdf-gs-download-failed');
          return null;
        }
        recordSkipped(engine.id);
        return null;
      }

      checkCancelled();

      if (!output) {
        if (engine.id === 'ghostscript' && !isGsReadyFn()) {
          diagnostics.push({ code: 'pdf-gs-download-failed', severity: 'warn' });
          recordSkipped(engine.id, 'pdf-gs-download-failed');
        } else {
          recordSkipped(engine.id);
        }
        return null;
      }

      // Never-larger invariant: reject any candidate that does not strictly shrink the PDF.
      if (output.bytes.byteLength >= originalBytes) {
        attempts.push({
          engineId: engine.id,
          outputBytes: output.bytes.byteLength,
          accepted: false,
          verified: false,
          skipOrRejectCodes: ['pdf-kept-original'],
          stats: output.stats,
        });
        return null;
      }

      emitProgress('verifying', {
        engineId: engine.id,
        phase: 'verifying',
        fraction: 0,
        totalPages: Math.max(1, analysis.pageCount || 1),
        bestBytes: bestBytesSeen < originalBytes ? bestBytesSeen : undefined,
      });

      const skipTextCheck =
        engine.id === 'rasterize-smallest' && options.allowRasterizeSmallest === true;

      let report: PdfVerifyReport;
      try {
        report = await verifyFn(verifyRefBytes, output.bytes, {
          password: options.password,
          skipTextCheck,
          canvasTrusted: options.canvasTrusted,
          isCancelled,
          onProgress: (pageIdx, totalPages) => {
            emitProgress('verifying', {
              engineId: engine.id,
              phase: 'verifying',
              fraction: (pageIdx + 1) / Math.max(1, totalPages),
              page: pageIdx + 1,
              totalPages,
              bestBytes: bestBytesSeen < originalBytes ? bestBytesSeen : undefined,
            });
          },
        });
      } catch (err) {
        if (isOutOfMemoryError(err) || isCancelledError(err)) throw err;
        attempts.push({
          engineId: engine.id,
          outputBytes: output.bytes.byteLength,
          accepted: false,
          verified: false,
          skipOrRejectCodes: ['pdf-verify-open-failed'],
          stats: output.stats,
        });
        return null;
      }

      checkCancelled();

      if (!report.passed) {
        attempts.push({
          engineId: engine.id,
          outputBytes: output.bytes.byteLength,
          accepted: false,
          verified: false,
          worstPageScore: report.worstPageScore,
          skipOrRejectCodes: report.rejectionCodes,
          stats: output.stats,
        });
        return null;
      }

      if (output.bytes.byteLength < bestBytesSeen) {
        bestBytesSeen = output.bytes.byteLength;
      }

      const verified: VerifiedCandidate = {
        output,
        verify: report,
        usedGsDownloadCached: gsSawCached,
      };
      verifiedCandidates.push(verified);
      attempts.push({
        engineId: engine.id,
        outputBytes: output.bytes.byteLength,
        accepted: false, // marked true on the winning candidate below
        verified: true,
        worstPageScore: report.worstPageScore,
        skipOrRejectCodes: [],
        stats: output.stats,
      });
      return verified;
    };

    const hasMetTarget = (): boolean =>
      targetBand !== null &&
      !targetBand.kbWindowConflict &&
      verifiedCandidates.some((c) => fitsTargetBand(c.output.bytes.byteLength, targetBand));

    const destructiveGuardBlockedReason = (): PdfDiagnosticCode | null => {
      if (analysis.signatures.present && !options.confirmBreakSignatures) {
        return 'pdf-gs-skipped-signatures';
      }
      if (hasForms && !options.allowFlattenForms) {
        return 'pdf-gs-skipped-forms';
      }
      if (hasAttachments && !options.allowDropAttachments) {
        return 'pdf-gs-skipped-attachments';
      }
      return null;
    };

    // 1. Engine 1: Lossless cleanup (zero download, preserves everything).
    const losslessResult = await runAndVerify(engineMap['lossless-cleanup'], workingBytes);
    if (losslessResult && losslessResult.output.bytes.byteLength < workingBytes.byteLength) {
      seedBytes = losslessResult.output.bytes;
    }

    // 2. Engine 2: Surgical image XObject compression (zero download, preserves text/forms/links/attachments).
    if (!hasMetTarget()) {
      await runAndVerify(engineMap['surgical-images'], seedBytes);
    }

    // 3. Engine 4: MRC scan layer compression (zero download, scan-heavy PDFs only, before GS).
    if (targetBand !== null && !hasMetTarget()) {
      const guardReason = destructiveGuardBlockedReason();
      if (!options.allowMrc || !isScanHeavy) {
        recordSkipped('mrc-scan');
      } else if (guardReason) {
        recordSkipped('mrc-scan', guardReason);
      } else {
        await runAndVerify(engineMap['mrc-scan'], workingBytes);
      }
    }

    // 4. Engine 3: Ghostscript pdfwrite (lazy ~15 MB download only when target still missed).
    if (targetBand !== null && !hasMetTarget()) {
      const guardReason = destructiveGuardBlockedReason();
      if (!options.allowGhostscriptDownload) {
        // Deliberate user toggle-off: skip silently without emitting a download-failed error.
        recordSkipped('ghostscript');
      } else if (guardReason) {
        recordSkipped('ghostscript', guardReason);
        diagnostics.push({ code: guardReason, severity: 'info' });
      } else {
        await runAndVerify(engineMap.ghostscript, seedBytes);
      }
    }

    // 5. Engine 5: Rasterize-Smallest (HARD explicit opt-in ONLY).
    if (options.allowRasterizeSmallest === true && !hasMetTarget()) {
      const guardReason = destructiveGuardBlockedReason();
      if (guardReason) {
        recordSkipped('rasterize-smallest', guardReason);
      } else {
        await runAndVerify(engineMap['rasterize-smallest'], workingBytes);
      }
    }

    emitProgress('packaging', {
      engineId: 'lossless-cleanup',
      phase: 'encoding',
      fraction: 1,
      bestBytes: bestBytesSeen < originalBytes ? bestBytesSeen : undefined,
    });

    const winner = pickBestCandidate(verifiedCandidates, targetBand);
    if (!winner) {
      return buildKeptOriginalResult([{ code: 'pdf-kept-original', severity: 'info' }]);
    }

    // Mark winning attempt as accepted (match by engineId + outputBytes).
    const winnerAttempt = attempts.find(
      (a) =>
        a.verified &&
        a.engineId === winner.output.engineId &&
        a.outputBytes === winner.output.bytes.byteLength,
    );
    if (winnerAttempt) {
      winnerAttempt.accepted = true;
    }

    const outBytes = winner.output.bytes.byteLength;
    const gapBytes =
      targetBand && !targetBand.kbWindowConflict
        ? Math.max(0, outBytes - targetBand.maxBytes)
        : 0;
    const outcome: PdfCompressResult['outcome'] = !targetBand
      ? 'no-target-ok'
      : fitsTargetBand(outBytes, targetBand)
        ? 'met-target'
        : 'over-target';

    const finalDiagnostics: PdfDiagnostic[] = [...diagnostics, ...winner.output.warnings];
    if (hadEncryption) {
      finalDiagnostics.push({ code: 'pdf-unlocked-output', severity: 'info' });
    }
    if (winner.output.engineId === 'rasterize-smallest') {
      finalDiagnostics.push({ code: 'pdf-rasterize-warning', severity: 'warn' });
    }
    if (gapBytes > 0) {
      finalDiagnostics.push({
        code: 'pdf-target-missed',
        severity: 'warn',
        params: { gapBytes },
      });
    }

    return {
      bytes: toExactArrayBuffer(winner.output.bytes),
      outputFilename,
      originalFilename: filename,
      originalBytes,
      outputBytes: outBytes,
      outcome,
      gapBytes,
      chosenEngine: winner.output.engineId,
      qualityBand: computeQualityBandForCandidate(winner),
      qualityScoreAvailable: Number.isFinite(winner.verify.worstPageScore),
      worstPageScore: Number.isFinite(winner.verify.worstPageScore)
        ? winner.verify.worstPageScore
        : undefined,
      worstPageIndex: winner.verify.worstPageIndex,
      preservesTextLayer: winner.output.preservesTextLayer,
      preservesForms: winner.output.preservesForms,
      preservesLinksAndBookmarks: winner.output.preservesLinksAndBookmarks,
      droppedAttachments: winner.output.droppedAttachments,
      rasterized: winner.output.rasterized,
      usedGhostscript: winner.output.engineId === 'ghostscript',
      ...(winner.output.engineId === 'ghostscript' && winner.usedGsDownloadCached !== undefined
        ? { gsDownloadCached: winner.usedGsDownloadCached }
        : {}),
      unlockedOutput: hadEncryption,
      attempts,
      verify: winner.verify,
      diagnostics: dedupeDiagnostics(finalDiagnostics),
      elapsedMs: Math.max(0, Math.round(performance.now() - startMs)),
    };
  } catch (err) {
    if (err instanceof PdfPipelineError) throw err;
    if (err instanceof PdfAnalyzeError) {
      throw new PdfPipelineError(err.code, err.message, err.suggestDesktopOrSplit);
    }
    if (isCancelledError(err)) {
      throw new PdfPipelineError('cancelled', 'PDF processing was cancelled.');
    }
    if (isOutOfMemoryError(err)) {
      throw new PdfPipelineError(
        'out-of-memory',
        err instanceof Error ? err.message : 'Out of memory while processing PDF.',
        true,
      );
    }
    throw new PdfPipelineError(
      'internal-error',
      err instanceof Error ? err.message : 'Unexpected PDF processing error.',
    );
  } finally {
    if (lazyRenderer) {
      await lazyRenderer.destroy();
    }
  }
}
