import type { QualityPresetId } from '../../types/index';
import type {
  PdfDiagnostic,
  PdfEngine,
  PdfEngineAvailability,
  PdfEngineContext,
  PdfEngineOutput,
} from '../../types/pdf';
import { GS_ESTIMATED_BYTES } from '../constants';
import {
  isGsWasmReady,
  prepareGhostscript,
  type GhostscriptModuleLike,
  type GsModuleHandlers,
} from '../gsLoader';

export const GS_DPI_LADDER = [300, 200, 150, 120, 96, 72] as const;

const GS_IN_PATH = '/in.pdf';
const GS_OUT_PATH = '/out.pdf';
const DEFAULT_MAX_ATTEMPTS = 8;

export interface GhostscriptRunResult {
  bytes: Uint8Array;
  dpi: number;
  qFactor: number;
  jpegQ: number;
  exitCode: number;
  stdout: string[];
  stderr: string[];
}

export interface GhostscriptEngineOptions {
  maxAttempts?: number;
  dpiLadder?: readonly number[];
}

/**
 * Maps an IJG-style JPEG quality (`10..98`) to Ghostscript `setdistillerparams`
 * `/QFactor` (lower QFactor = higher quality / larger output).
 *
 * Verified empirically on Ghostscript 10.06.0: `-dJPEGQ` is ignored by `pdfwrite`,
 * whereas PostScript `setdistillerparams` `/QFactor` scales output strictly monotonically.
 */
export function jpegQToQFactor(jpegQ: number): number {
  const q = Math.max(10, Math.min(98, jpegQ));
  if (q >= 50) {
    return Number(((200 - 2 * q) / 100).toFixed(4));
  }
  return Number((50 / q).toFixed(4));
}

/**
 * Inverse mapping from Ghostscript `/QFactor` to approximate IJG JPEG quality (`10..98`).
 */
export function qFactorToJpegQ(qFactor: number): number {
  const qf = Math.max(0.04, qFactor);
  if (qf <= 1.0) {
    return Math.max(50, Math.min(98, Math.round(100 - 50 * qf)));
  }
  return Math.max(10, Math.min(50, Math.round(50 / qf)));
}

/**
 * Builds the PostScript `setdistillerparams` snippet controlling `pdfwrite` JPEG quality.
 */
export function buildDistillerParamsPs(qFactor: number): string {
  const qf = Math.max(0.04, Math.min(4.5, qFactor));
  const qfStr = qf.toFixed(4);
  const dict = `<< /QFactor ${qfStr} /Blend 1 /ColorTransform 1 >>`;
  return (
    `<< /AutoFilterColorImages true /AutoFilterGrayImages true ` +
    `/ColorImageDict ${dict} /ColorACSImageDict ${dict} ` +
    `/GrayImageDict ${dict} /GrayACSImageDict ${dict} >> setdistillerparams`
  );
}

/**
 * Builds Ghostscript `pdfwrite` CLI arguments for a single `(dpi, qFactor)` attempt.
 */
export function buildGhostscriptArgs(dpi: number, qFactor: number): string[] {
  const safeDpi = Math.max(36, Math.min(600, Math.round(dpi)));
  return [
    '-sDEVICE=pdfwrite',
    '-dNOPAUSE',
    '-dBATCH',
    '-dSAFER',
    '-dCompatibilityLevel=1.5',
    '-dPassThroughJPEGImages=false',
    '-dDownsampleColorImages=true',
    '-dDownsampleGrayImages=true',
    '-dDownsampleMonoImages=true',
    '-dColorImageDownsampleThreshold=1.0',
    '-dGrayImageDownsampleThreshold=1.0',
    '-dMonoImageDownsampleThreshold=1.0',
    '-dMonoImageResolution=200',
    '-dMonoImageDownsampleType=/Subsample',
    '-dEmbedAllFonts=true',
    '-dSubsetFonts=true',
    '-dColorImageDownsampleType=/Bicubic',
    '-dGrayImageDownsampleType=/Bicubic',
    `-dColorImageResolution=${safeDpi}`,
    `-dGrayImageResolution=${safeDpi}`,
    `-sOutputFile=${GS_OUT_PATH}`,
    '-c',
    buildDistillerParamsPs(qFactor),
    '-f',
    GS_IN_PATH,
  ];
}

const PROCESSING_PAGES_RE = /Processing pages\s+\d+\s+through\s+(\d+)\./i;
const PAGE_NUM_RE = /^Page\s+(\d+)\b/i;

/**
 * Parses Ghostscript stdout progress lines (`Processing pages 1 through N.` and `Page k`).
 */
export function parseGsProgressLine(
  line: string,
  state: { page?: number; totalPages?: number },
): boolean {
  const totalMatch = PROCESSING_PAGES_RE.exec(line);
  if (totalMatch && totalMatch[1]) {
    const total = Number.parseInt(totalMatch[1], 10);
    if (Number.isFinite(total) && total > 0) {
      state.totalPages = total;
      return true;
    }
  }
  const pageMatch = PAGE_NUM_RE.exec(line.trim());
  if (pageMatch && pageMatch[1]) {
    const page = Number.parseInt(pageMatch[1], 10);
    if (Number.isFinite(page) && page > 0) {
      state.page = page;
      return true;
    }
  }
  return false;
}

function presetParams(preset: QualityPresetId): { dpi: number; qFactor: number } {
  switch (preset) {
    case 'sharpest':
      return { dpi: 200, qFactor: 0.25 };
    case 'smallest':
      return { dpi: 120, qFactor: 1.0 };
    case 'balanced':
    default:
      return { dpi: 150, qFactor: 0.5 };
  }
}

function safeUnlink(module: GhostscriptModuleLike, path: string): void {
  try {
    module.FS.unlink(path);
  } catch {
    // File may not exist if callMain exited early.
  }
}

async function executeGsOnce(
  instantiateModule: (handlers?: GsModuleHandlers) => Promise<GhostscriptModuleLike>,
  inputBytes: Uint8Array,
  dpi: number,
  qFactor: number,
  onPageProgress?: (page: number | undefined, totalPages: number | undefined) => void,
  fallbackTotalPages?: number,
): Promise<GhostscriptRunResult | null> {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const progressState: { page?: number; totalPages?: number } = {
    totalPages: fallbackTotalPages,
  };

  let module: GhostscriptModuleLike | null = null;
  try {
    module = await instantiateModule({
      print(line) {
        stdout.push(line);
        if (parseGsProgressLine(line, progressState)) {
          onPageProgress?.(progressState.page, progressState.totalPages);
        }
      },
      printErr(line) {
        stderr.push(line);
      },
    });
    safeUnlink(module, GS_IN_PATH);
    safeUnlink(module, GS_OUT_PATH);
    module.FS.writeFile(GS_IN_PATH, inputBytes);
    const args = buildGhostscriptArgs(dpi, qFactor);
    const exitCode = module.callMain(args);
    if (exitCode !== 0) {
      return null;
    }
    const rawOut = module.FS.readFile(GS_OUT_PATH, { encoding: 'binary' });
    if (!rawOut || rawOut.byteLength === 0) {
      return null;
    }
    // Always copy out of Emscripten's heap before unlinking and dropping module refs.
    const bytes = new Uint8Array(rawOut.byteLength);
    bytes.set(rawOut);
    return {
      bytes,
      dpi,
      qFactor,
      jpegQ: qFactorToJpegQ(qFactor),
      exitCode,
      stdout,
      stderr,
    };
  } catch {
    return null;
  } finally {
    if (module) {
      safeUnlink(module, GS_IN_PATH);
      safeUnlink(module, GS_OUT_PATH);
      module = null;
    }
  }
}

function buildWarnings(ctx: PdfEngineContext): PdfDiagnostic[] {
  const warnings: PdfDiagnostic[] = [];
  if (ctx.analysis.forms.kind !== 'none') {
    warnings.push({ code: 'pdf-forms-flatten-warning', severity: 'warn' });
  }
  if (ctx.analysis.forms.kind === 'xfa' || ctx.analysis.forms.kind === 'both') {
    warnings.push({ code: 'pdf-xfa-warning', severity: 'warn' });
  }
  if (ctx.analysis.signatures.present) {
    warnings.push({ code: 'pdf-signed-warning', severity: 'warn' });
  }
  if (ctx.analysis.attachments.hasEmbeddedFiles) {
    warnings.push({ code: 'pdf-attachments-dropped', severity: 'warn' });
  }
  return warnings;
}

function isBetterUnderTarget(a: GhostscriptRunResult, b: GhostscriptRunResult): boolean {
  if (a.dpi !== b.dpi) return a.dpi > b.dpi;
  if (Math.abs(a.qFactor - b.qFactor) > 1e-4) return a.qFactor < b.qFactor;
  return a.bytes.byteLength > b.bytes.byteLength;
}

/**
 * Engine 3: Self-hosted Ghostscript `pdfwrite` with empirical `(dpi, QFactor)` search.
 * Lazily downloads `/wasm/gs/gs.wasm` only when executed.
 */
export class GhostscriptEngine implements PdfEngine {
  readonly id = 'ghostscript' as const;
  readonly order = 3 as const;
  readonly requiresExplicitOptIn = false;
  readonly mayDownloadAssets = true;

  private readonly maxAttempts: number;
  private readonly dpiLadder: readonly number[];

  constructor(opts: GhostscriptEngineOptions = {}) {
    this.maxAttempts = Math.max(1, opts.maxAttempts ?? DEFAULT_MAX_ATTEMPTS);
    this.dpiLadder = opts.dpiLadder && opts.dpiLadder.length > 0 ? opts.dpiLadder : GS_DPI_LADDER;
  }

  checkAvailability(ctx: PdfEngineContext): PdfEngineAvailability {
    if (!ctx.options.allowGhostscriptDownload) {
      return { available: false, skipReason: 'pdf-gs-download-failed' };
    }
    if (ctx.analysis.forms.kind !== 'none' && !ctx.options.allowFlattenForms) {
      return { available: false, skipReason: 'pdf-gs-skipped-forms' };
    }
    if (ctx.analysis.signatures.present && !ctx.options.confirmBreakSignatures) {
      return { available: false, skipReason: 'pdf-gs-skipped-signatures' };
    }
    if (ctx.analysis.attachments.hasEmbeddedFiles && !ctx.options.allowDropAttachments) {
      return { available: false, skipReason: 'pdf-gs-skipped-attachments' };
    }
    return {
      available: true,
      requiresDownload: !isGsWasmReady(),
      estimatedDownloadBytes: GS_ESTIMATED_BYTES,
    };
  }

  async run(ctx: PdfEngineContext): Promise<PdfEngineOutput | null> {
    const startMs = performance.now();
    if (!this.checkAvailability(ctx).available || ctx.isCancelled()) {
      return null;
    }

    let gsPrepared;
    try {
      gsPrepared = await prepareGhostscript({
        abortSignal: ctx.abortSignal,
        onProgress(dl) {
          const frac =
            dl.downloadTotalBytes > 0
              ? Math.min(1, dl.downloadedBytes / dl.downloadTotalBytes)
              : 0;
          ctx.onProgress({
            engineId: 'ghostscript',
            phase: 'gs-download',
            fraction: frac * 0.25,
            downloadedBytes: dl.downloadedBytes,
            downloadTotalBytes: dl.downloadTotalBytes,
            downloadCached: dl.cached,
          });
        },
      });
    } catch {
      return null;
    }

    if (ctx.isCancelled()) {
      return null;
    }

    const totalPages = Math.max(1, ctx.analysis.pageCount || 1);
    const inputBytes = ctx.workingBytes;
    const warnings = buildWarnings(ctx);
    let attemptsUsed = 0;
    const best: {
      under: GhostscriptRunResult | null;
      smallest: GhostscriptRunResult | null;
      inRange: GhostscriptRunResult | null;
    } = {
      under: null,
      smallest: null,
      inRange: null,
    };

    const minBytes = ctx.targetBand?.minBytes ?? 0;
    const maxBytes = ctx.targetBand?.maxBytes ?? Number.POSITIVE_INFINITY;

    const tryRun = async (dpi: number, qFactor: number): Promise<GhostscriptRunResult | null> => {
      if (ctx.isCancelled() || attemptsUsed >= this.maxAttempts) {
        return null;
      }
      const attemptIdx = attemptsUsed;
      attemptsUsed++;
      const res = await executeGsOnce(
        gsPrepared.instantiate,
        inputBytes,
        dpi,
        qFactor,
        (page, reportedTotal) => {
          const denom = reportedTotal && reportedTotal > 0 ? reportedTotal : totalPages;
          const pageFrac = page ? Math.min(1, page / denom) : 0;
          const overall = 0.25 + 0.75 * ((attemptIdx + pageFrac) / this.maxAttempts);
          ctx.onProgress({
            engineId: 'ghostscript',
            phase: 'running',
            fraction: Math.min(0.99, overall),
            page,
            totalPages: denom,
            bestBytes: (best.inRange ?? best.under ?? best.smallest)?.bytes.byteLength,
          });
        },
        totalPages,
      );
      if (!res) return null;

      if (!best.smallest || res.bytes.byteLength < best.smallest.bytes.byteLength) {
        best.smallest = res;
      }
      if (res.bytes.byteLength <= maxBytes) {
        if (!best.under || isBetterUnderTarget(res, best.under)) {
          best.under = res;
        }
        if (res.bytes.byteLength >= minBytes) {
          if (!best.inRange || isBetterUnderTarget(res, best.inRange)) {
            best.inRange = res;
          }
        }
      }
      return res;
    };

    // Binary search QFactor in log space for a given DPI where (dpi, qHi) <= maxBytes < (dpi, qLo).
    const searchQFactor = async (dpi: number, qLoInit: number, qHiInit: number): Promise<void> => {
      let lo = Math.max(0.05, qLoInit);
      let hi = Math.min(4.0, qHiInit);
      const tolerance = Math.max(2048, Math.floor(maxBytes * 0.03));

      for (let iter = 0; iter < 4; iter++) {
        if (ctx.isCancelled() || attemptsUsed >= this.maxAttempts) break;
        if (hi / lo <= 1.18) break;
        const currentBest = best.inRange ?? best.under;
        if (
          currentBest &&
          currentBest.dpi === dpi &&
          maxBytes - currentBest.bytes.byteLength <= tolerance &&
          currentBest.bytes.byteLength >= minBytes
        ) {
          break;
        }
        const mid = Math.sqrt(lo * hi);
        const res = await tryRun(dpi, mid);
        if (!res) break;
        if (res.bytes.byteLength <= maxBytes) {
          // Lower QFactor yields higher quality / larger bytes, so search [lo, mid].
          hi = mid;
        } else {
          lo = mid;
        }
      }
    };

    if (!ctx.targetBand) {
      const preset = presetParams(ctx.options.qualityPreset);
      await tryRun(preset.dpi, preset.qFactor);
    } else {
      const sortedDpis = [...this.dpiLadder].sort((a, b) => b - a);
      const startDpi = sortedDpis.includes(150)
        ? 150
        : (sortedDpis[Math.floor(sortedDpis.length / 2)] ?? 150);

      const initial = await tryRun(startDpi, 0.5);
      if (initial && initial.bytes.byteLength <= maxBytes) {
        // Already fits at mid DPI/quality: probe higher DPIs for sharper output.
        let bestFitDpi = startDpi;
        let qLo = 0.08;
        let qHi = 0.5;
        const higherDpis = sortedDpis.filter((d) => d > startDpi).sort((a, b) => a - b);
        for (const dpi of higherDpis) {
          if (ctx.isCancelled() || attemptsUsed >= this.maxAttempts) break;
          const probe = await tryRun(dpi, 0.35);
          if (!probe) break;
          if (probe.bytes.byteLength <= maxBytes) {
            bestFitDpi = dpi;
            qHi = 0.35;
            qLo = 0.08;
          } else {
            // Try one softer QFactor at this higher DPI only if we have room left.
            const soft = await tryRun(dpi, 0.85);
            if (soft && soft.bytes.byteLength <= maxBytes) {
              bestFitDpi = dpi;
              qLo = 0.35;
              qHi = 0.85;
            }
            break;
          }
        }
        await searchQFactor(bestFitDpi, qLo, qHi);
      } else if (initial) {
        // Too big at (startDpi, 0.5): check if softer quality at startDpi fits before dropping DPI.
        const soft = await tryRun(startDpi, 2.0);
        if (soft && soft.bytes.byteLength <= maxBytes) {
          await searchQFactor(startDpi, 0.5, 2.0);
        } else {
          const lowerDpis = sortedDpis.filter((d) => d < startDpi).sort((a, b) => b - a);
          for (const dpi of lowerDpis) {
            if (ctx.isCancelled() || attemptsUsed >= this.maxAttempts) break;
            const probe = await tryRun(dpi, 1.0);
            if (!probe) break;
            if (probe.bytes.byteLength <= maxBytes) {
              await searchQFactor(dpi, 0.35, 1.0);
              break;
            }
            const lowQ = await tryRun(dpi, 2.8);
            if (lowQ && lowQ.bytes.byteLength <= maxBytes) {
              await searchQFactor(dpi, 1.0, 2.8);
              break;
            }
          }
        }
      }
    }

    if (ctx.isCancelled()) {
      return null;
    }

    const chosen = best.inRange ?? best.under ?? best.smallest;
    if (!chosen) {
      return null;
    }

    ctx.onProgress({
      engineId: 'ghostscript',
      phase: 'running',
      fraction: 1,
      page: totalPages,
      totalPages,
      bestBytes: chosen.bytes.byteLength,
    });

    return {
      engineId: 'ghostscript',
      bytes: chosen.bytes,
      warnings,
      stats: {
        chosenDpi: chosen.dpi,
        chosenJpegQ: chosen.jpegQ,
        elapsedMs: Math.round(performance.now() - startMs),
      },
      preservesTextLayer: true,
      preservesForms: false,
      preservesLinksAndBookmarks: true,
      droppedAttachments: ctx.analysis.attachments.hasEmbeddedFiles,
      rasterized: false,
    };
  }
}

export const ghostscriptEngine = new GhostscriptEngine();
