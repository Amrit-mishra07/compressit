import type {
  DocumentInitParameters,
  PDFDocumentLoadingTask,
  PDFDocumentProxy,
  PDFPageProxy,
} from 'pdfjs-dist/types/src/display/api';
import { detectCanvasNoise } from '../codecs/privacy';
import type { PixelBuffer } from '../types/codecs';
import type { PdfDiagnostic } from '../types/pdf';
import {
  PDFJS_CMAPS_URL,
  PDFJS_ICCS_URL,
  PDFJS_STANDARD_FONTS_URL,
  PDFJS_WASM_URL,
} from './constants';

export type { PDFDocumentLoadingTask, PDFDocumentProxy, PDFPageProxy };

type PdfJsModule = typeof import('pdfjs-dist/legacy/build/pdf.mjs');

type AnyCanvas = HTMLCanvasElement | OffscreenCanvas;
type Any2DContext = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

interface CanvasAndContext {
  canvas: AnyCanvas | null;
  context: Any2DContext | null;
}

export interface PdfPermissions {
  print: boolean;
  copy: boolean;
  modify: boolean;
  annotate: boolean;
}

export interface OpenPdfJsOptions {
  password?: string;
  cMapUrl?: string;
  standardFontDataUrl?: string;
  iccUrl?: string;
  wasmUrl?: string;
  useWorkerFetch?: boolean;
  disableFontFace?: boolean;
  useSystemFonts?: boolean;
  enableXfa?: boolean;
  stopAtErrors?: boolean;
  verbosity?: number;
}

export type OpenPdfJsResult =
  | {
      ok: true;
      doc: PDFDocumentProxy;
      task: PDFDocumentLoadingTask;
      encryptionKind: 'none' | 'restrictions-only' | 'open-password-unlocked';
      permissions?: PdfPermissions;
      destroy: () => Promise<void>;
    }
  | {
      ok: false;
      kind: 'open-password' | 'wrong-password' | 'corrupt';
      message: string;
    };

export interface RenderedPageResult {
  pixels: PixelBuffer;
  width: number;
  height: number;
  warnings: PdfDiagnostic[];
}

export interface RenderPageOptions {
  canvasTrusted?: boolean;
  skipNoiseCheck?: boolean;
}

export type PageRenderErrorKind = 'canvas-unavailable' | 'canvas-noise' | 'render-failed';

export class PageRenderError extends Error {
  readonly kind: PageRenderErrorKind;
  readonly warnings: PdfDiagnostic[];

  constructor(kind: PageRenderErrorKind, message: string, warnings: PdfDiagnostic[] = []) {
    super(message);
    this.name = 'PageRenderError';
    this.kind = kind;
    this.warnings = warnings;
  }
}

let cachedPdfJsPromise: Promise<PdfJsModule> | null = null;

function isHttpOrigin(): boolean {
  try {
    const loc = globalThis.location;
    return (
      typeof loc !== 'undefined' &&
      typeof loc.origin === 'string' &&
      (loc.origin.startsWith('http://') || loc.origin.startsWith('https://'))
    );
  } catch {
    return false;
  }
}

function resolveSelfHostedUrl(pathOrUrl: string): string {
  if (/^https?:\/\//.test(pathOrUrl)) return pathOrUrl;
  if (isHttpOrigin()) {
    return new URL(pathOrUrl, globalThis.location.origin).href;
  }
  return pathOrUrl;
}

function createCanvas(width: number, height: number): AnyCanvas {
  if (typeof OffscreenCanvas === 'function') {
    return new OffscreenCanvas(width, height);
  }
  if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    return canvas;
  }
  throw new PageRenderError(
    'canvas-unavailable',
    'No OffscreenCanvas or DOM canvas available for PDF page rendering.',
  );
}

function releaseCanvas(canvas: AnyCanvas): void {
  canvas.width = 0;
  canvas.height = 0;
}

/**
 * Worker-safe canvas factory for pdfjs-dist v6: prefers OffscreenCanvas so
 * pdfjs never touches `document.createElement('canvas')` inside a Web Worker.
 */
export class OffscreenCanvasFactory {
  create(width: number, height: number): CanvasAndContext {
    if (width <= 0 || height <= 0) {
      throw new Error(`Invalid canvas size: ${width}x${height}`);
    }
    const canvas = createCanvas(width, height);
    const context = canvas.getContext('2d', { willReadFrequently: true }) as Any2DContext | null;
    if (!context) {
      releaseCanvas(canvas);
      throw new PageRenderError('canvas-unavailable', '2D canvas context unavailable.');
    }
    return { canvas, context };
  }

  reset(canvasAndContext: CanvasAndContext, width: number, height: number): void {
    const { canvas } = canvasAndContext;
    if (!canvas) {
      throw new Error('Canvas is not specified.');
    }
    if (width <= 0 || height <= 0) {
      throw new Error(`Invalid canvas size: ${width}x${height}`);
    }
    canvas.width = width;
    canvas.height = height;
  }

  destroy(canvasAndContext: CanvasAndContext): void {
    const { canvas } = canvasAndContext;
    if (!canvas) return;
    releaseCanvas(canvas);
    canvasAndContext.canvas = null;
    canvasAndContext.context = null;
  }
}

/**
 * No-op SVG filter factory so pdfjs-dist v6 never touches `document.createElementNS`
 * when running inside a Web Worker or Node.
 */
export class NoopFilterFactory {
  addFilter(_maps?: unknown): string {
    return 'none';
  }
  addHCMFilter(_fgColor?: unknown, _bgColor?: unknown): string {
    return 'none';
  }
  addAlphaFilter(_map?: unknown): string {
    return 'none';
  }
  addLuminosityFilter(_map?: unknown): string {
    return 'none';
  }
  addKnockoutFilter(_alpha?: number): string {
    return 'none';
  }
  addHighlightHCMFilter(
    _filterName?: unknown,
    _fgColor?: unknown,
    _bgColor?: unknown,
    _newFgColor?: unknown,
    _newBgColor?: unknown,
  ): string {
    return 'none';
  }
  addSelectionHCMFilter(_fgColor?: unknown, _bgColor?: unknown): string {
    return 'none';
  }
  addSelectionFilter(): string {
    return 'none';
  }
  createSelectionStyle(_pageColors?: unknown): null {
    return null;
  }
  destroy(_keepHCM?: boolean): void {
    // Nothing allocated.
  }
}

/**
 * Lazily loads `pdfjs-dist` v6.5.438 legacy build in single-thread fake-worker
 * mode (NO nested Web Workers, NO scripting).
 *
 * Importing `pdf.worker.mjs` registers `globalThis.pdfjsWorker.WorkerMessageHandler`,
 * which pdf.js checks before ever calling `new Worker(...)`.
 */
export async function loadPdfJs(): Promise<PdfJsModule> {
  if (!cachedPdfJsPromise) {
    cachedPdfJsPromise = (async () => {
      const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
      const g = globalThis as typeof globalThis & {
        pdfjsWorker?: { WorkerMessageHandler?: unknown };
      };
      if (!g.pdfjsWorker?.WorkerMessageHandler) {
        // @ts-expect-error pdfjs-dist ships no .d.mts for legacy/build/pdf.worker.mjs
        const workerMod = (await import('pdfjs-dist/legacy/build/pdf.worker.mjs')) as {
          WorkerMessageHandler: unknown;
        };
        g.pdfjsWorker = { WorkerMessageHandler: workerMod.WorkerMessageHandler };
      }
      return pdfjs;
    })().catch((err) => {
      cachedPdfJsPromise = null;
      throw err;
    });
  }
  return cachedPdfJsPromise;
}

function buildDocumentParams(
  bytes: Uint8Array,
  password: string | undefined,
  opts: OpenPdfJsOptions,
): DocumentInitParameters {
  const hasHttp = isHttpOrigin();
  const hasExplicitUrls =
    opts.cMapUrl !== undefined ||
    opts.standardFontDataUrl !== undefined ||
    opts.iccUrl !== undefined ||
    opts.wasmUrl !== undefined;
  const useWorkerFetch = opts.useWorkerFetch ?? hasHttp;

  const params: DocumentInitParameters = {
    // Always copy so pdf.js transport transfer never detaches caller's buffer.
    data: bytes.slice(),
    password,
    cMapPacked: true,
    useWorkerFetch,
    useWasm: true,
    disableFontFace: opts.disableFontFace ?? (typeof document === 'undefined' || !hasHttp),
    useSystemFonts: opts.useSystemFonts ?? false,
    disableWorkerRendering: true,
    disableRange: true,
    disableStream: true,
    disableAutoFetch: true,
    enableXfa: opts.enableXfa ?? false,
    stopAtErrors: opts.stopAtErrors ?? false,
    isOffscreenCanvasSupported: typeof OffscreenCanvas === 'function',
    CanvasFactory: OffscreenCanvasFactory,
    FilterFactory: NoopFilterFactory,
    verbosity: opts.verbosity ?? 0,
  };

  if (hasHttp || hasExplicitUrls) {
    params.cMapUrl = resolveSelfHostedUrl(opts.cMapUrl ?? PDFJS_CMAPS_URL);
    params.standardFontDataUrl = resolveSelfHostedUrl(
      opts.standardFontDataUrl ?? PDFJS_STANDARD_FONTS_URL,
    );
    params.iccUrl = resolveSelfHostedUrl(opts.iccUrl ?? PDFJS_ICCS_URL);
    params.wasmUrl = resolveSelfHostedUrl(opts.wasmUrl ?? PDFJS_WASM_URL);
  }

  return params;
}

function mapPermissions(
  perms: Set<number> | null,
  flags: PdfJsModule['PermissionFlag'],
): PdfPermissions | undefined {
  if (!perms) return undefined;
  return {
    print: perms.has(flags.PRINT) || perms.has(flags.PRINT_HIGH_QUALITY),
    copy: perms.has(flags.COPY) || perms.has(flags.COPY_FOR_ACCESSIBILITY),
    modify: perms.has(flags.MODIFY_CONTENTS) || perms.has(flags.ASSEMBLE),
    annotate: perms.has(flags.MODIFY_ANNOTATIONS) || perms.has(flags.FILL_INTERACTIVE_FORMS),
  };
}

function isPasswordError(
  err: unknown,
): { code: number; message: string } | null {
  if (typeof err !== 'object' || err === null) return null;
  const candidate = err as { name?: unknown; code?: unknown; message?: unknown };
  if (candidate.name === 'PasswordException' && typeof candidate.code === 'number') {
    return {
      code: candidate.code,
      message: typeof candidate.message === 'string' ? candidate.message : 'Password required',
    };
  }
  return null;
}

async function tryOpenOnce(
  pdfjs: PdfJsModule,
  bytes: Uint8Array,
  password: string | undefined,
  opts: OpenPdfJsOptions,
): Promise<{ doc: PDFDocumentProxy; task: PDFDocumentLoadingTask }> {
  const params = buildDocumentParams(bytes, password, opts);
  const task = pdfjs.getDocument(params);
  try {
    const doc = await task.promise;
    return { doc, task };
  } catch (err) {
    await task.destroy().catch(() => {});
    throw err;
  }
}

/**
 * Opens a PDF via in-thread pdfjs-dist v6 without spawning nested workers.
 * Distinguishes `open-password`, `wrong-password`, and `restrictions-only`
 * (including retrying with empty password `''` when `NEED_PASSWORD` is raised).
 * Never stores or logs passwords.
 */
export async function openPdfJsDocument(
  bytes: Uint8Array,
  opts: OpenPdfJsOptions = {},
): Promise<OpenPdfJsResult> {
  const pdfjs = await loadPdfJs();
  const { PasswordResponses, PermissionFlag } = pdfjs;

  const finishSuccess = async (
    doc: PDFDocumentProxy,
    task: PDFDocumentLoadingTask,
    usedNonEmptyPassword: boolean,
  ): Promise<OpenPdfJsResult> => {
    const rawPerms = await doc.getPermissions().catch(() => null);
    const permissions = mapPermissions(rawPerms, PermissionFlag);
    let encryptionKind: 'none' | 'restrictions-only' | 'open-password-unlocked' = 'none';
    if (permissions !== undefined) {
      encryptionKind = usedNonEmptyPassword ? 'open-password-unlocked' : 'restrictions-only';
    } else if (usedNonEmptyPassword) {
      encryptionKind = 'open-password-unlocked';
    }
    return {
      ok: true,
      doc,
      task,
      encryptionKind,
      permissions,
      destroy: async () => {
        try {
          await doc.cleanup(false);
        } catch {
          // Ignore cleanup errors during teardown.
        }
        try {
          await task.destroy();
        } catch {
          // Ignore teardown errors.
        }
      },
    };
  };

  try {
    const opened = await tryOpenOnce(pdfjs, bytes, opts.password, opts);
    return await finishSuccess(opened.doc, opened.task, Boolean(opts.password && opts.password.length > 0));
  } catch (err) {
    const pwErr = isPasswordError(err);
    if (!pwErr) {
      const msg = err instanceof Error ? err.message : String(err);
      return { ok: false, kind: 'corrupt', message: msg };
    }

    if (pwErr.code === PasswordResponses.INCORRECT_PASSWORD) {
      return { ok: false, kind: 'wrong-password', message: pwErr.message };
    }

    if (pwErr.code === PasswordResponses.NEED_PASSWORD) {
      // Retry explicitly with empty password to distinguish restrictions-only PDFs.
      if (opts.password === undefined) {
        try {
          const opened = await tryOpenOnce(pdfjs, bytes, '', opts);
          return await finishSuccess(opened.doc, opened.task, false);
        } catch (retryErr) {
          const retryPwErr = isPasswordError(retryErr);
          if (retryPwErr) {
            return {
              ok: false,
              kind: 'open-password',
              message: retryPwErr.message,
            };
          }
          const msg = retryErr instanceof Error ? retryErr.message : String(retryErr);
          return { ok: false, kind: 'corrupt', message: msg };
        }
      }
      return { ok: false, kind: 'open-password', message: pwErr.message };
    }

    return { ok: false, kind: 'corrupt', message: pwErr.message };
  }
}

export function computeScaledViewportSize(
  widthPt: number,
  heightPt: number,
  maxPixels: number,
  maxSidePx: number,
): { scale: number; width: number; height: number } {
  const safeW = Math.max(1, Number.isFinite(widthPt) ? widthPt : 1);
  const safeH = Math.max(1, Number.isFinite(heightPt) ? heightPt : 1);
  const safeMaxSide = Math.max(1, Math.floor(maxSidePx));
  const safeMaxPixels = Math.max(1, Math.floor(maxPixels));

  const sideScale = safeMaxSide / Math.max(safeW, safeH);
  const areaScale = Math.sqrt(safeMaxPixels / (safeW * safeH));
  let scale = Math.min(sideScale, areaScale, 4);
  if (!Number.isFinite(scale) || scale <= 0) scale = 1;

  let width = Math.max(1, Math.floor(safeW * scale));
  let height = Math.max(1, Math.floor(safeH * scale));

  // Clamp rounding edge cases so budget is never exceeded.
  if (width > safeMaxSide) {
    const k = safeMaxSide / width;
    width = safeMaxSide;
    height = Math.max(1, Math.floor(height * k));
    scale *= k;
  }
  if (height > safeMaxSide) {
    const k = safeMaxSide / height;
    height = safeMaxSide;
    width = Math.max(1, Math.floor(width * k));
    scale *= k;
  }
  if (width * height > safeMaxPixels) {
    const k = Math.sqrt(safeMaxPixels / (width * height));
    width = Math.max(1, Math.floor(width * k));
    height = Math.max(1, Math.floor(height * k));
    scale *= k;
  }

  return { scale, width, height };
}

/**
 * Returns visible rotated page dimensions in PDF points (`widthPt`, `heightPt`),
 * accounting for `/CropBox ∩ /MediaBox` (`page.view`), `/UserUnit`, and `/Rotate`.
 */
export function getPageSizePt(page: PDFPageProxy): {
  widthPt: number;
  heightPt: number;
  rotationDeg: 0 | 90 | 180 | 270;
} {
  const view = page.view;
  const x0 = view[0] ?? 0;
  const y0 = view[1] ?? 0;
  const x1 = view[2] ?? 0;
  const y1 = view[3] ?? 0;
  const userUnit = Number.isFinite(page.userUnit) && page.userUnit > 0 ? page.userUnit : 1;
  const rawW = Math.abs(x1 - x0) * userUnit;
  const rawH = Math.abs(y1 - y0) * userUnit;
  const norm = (((Math.round(page.rotate / 90) * 90) % 360) + 360) % 360;
  const rotationDeg: 0 | 90 | 180 | 270 =
    norm === 90 ? 90 : norm === 180 ? 180 : norm === 270 ? 270 : 0;
  if (rotationDeg === 90 || rotationDeg === 270) {
    return { widthPt: rawH, heightPt: rawW, rotationDeg };
  }
  return { widthPt: rawW, heightPt: rawH, rotationDeg };
}

/**
 * Extracts text content string from a single pdfjs page.
 */
export async function extractPageText(page: PDFPageProxy): Promise<string> {
  const content = await page.getTextContent({ disableNormalization: false });
  const parts: string[] = [];
  for (const item of content.items) {
    if ('str' in item && typeof item.str === 'string') {
      parts.push(item.str);
      if (item.hasEOL) {
        parts.push('\n');
      } else {
        parts.push(' ');
      }
    }
  }
  return parts.join('');
}

/**
 * Renders one PDF page to an RGBA `PixelBuffer` within `maxPixels` and `maxSidePx`.
 * Enforces `detectCanvasNoise()` and zeroes `canvas.width = canvas.height = 0`
 * and calls `page.cleanup()` in `finally` so bitmaps are never retained across pages.
 *
 * Throws `PageRenderError('canvas-unavailable', ...)` when no OffscreenCanvas or
 * DOM canvas exists (clean seam for main-thread RPC fallback or Node unit tests).
 */
export async function renderPageToPixels(
  doc: PDFDocumentProxy,
  pageIndex: number,
  maxPixels: number,
  maxSidePx: number,
  opts: RenderPageOptions = {},
): Promise<RenderedPageResult> {
  const warnings: PdfDiagnostic[] = [];

  if (opts.canvasTrusted === false) {
    const diag: PdfDiagnostic = { code: 'pdf-canvas-noise-detected', severity: 'warn' };
    throw new PageRenderError(
      'canvas-noise',
      'Canvas readback is untrusted (anti-fingerprinting noise detected).',
      [diag],
    );
  }

  if (!opts.skipNoiseCheck) {
    const probe = detectCanvasNoise();
    if (!probe.trusted) {
      if (probe.reason === 'canvas-unavailable') {
        throw new PageRenderError(
          'canvas-unavailable',
          'Canvas API unavailable in current runtime for PDF rendering.',
        );
      }
      const diag: PdfDiagnostic = { code: 'pdf-canvas-noise-detected', severity: 'warn' };
      throw new PageRenderError(
        'canvas-noise',
        'Canvas anti-fingerprinting noise detected during PDF render probe.',
        [diag],
      );
    }
  }

  let page: PDFPageProxy | null = null;
  let canvas: AnyCanvas | null = null;

  try {
    page = await doc.getPage(pageIndex + 1);
    const baseViewport = page.getViewport({ scale: 1 });
    const { scale, width, height } = computeScaledViewportSize(
      baseViewport.width,
      baseViewport.height,
      maxPixels,
      maxSidePx,
    );
    const viewport = page.getViewport({ scale });
    const renderW = Math.max(1, Math.min(maxSidePx, Math.round(viewport.width) || width));
    const renderH = Math.max(1, Math.min(maxSidePx, Math.round(viewport.height) || height));
    const finalW = renderW * renderH > maxPixels ? width : renderW;
    const finalH = renderW * renderH > maxPixels ? height : renderH;

    canvas = createCanvas(finalW, finalH);
    const ctx = canvas.getContext('2d', { willReadFrequently: true }) as Any2DContext | null;
    if (!ctx) {
      throw new PageRenderError('canvas-unavailable', '2D canvas context unavailable.');
    }

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, finalW, finalH);

    const task = page.render({
      canvas: null,
      canvasContext: ctx as unknown as CanvasRenderingContext2D,
      viewport,
      background: 'rgb(255,255,255)',
    });
    await task.promise;

    const imageData = ctx.getImageData(0, 0, finalW, finalH);
    const copy = new Uint8ClampedArray(imageData.data.length);
    copy.set(imageData.data);

    return {
      pixels: {
        data: copy,
        width: finalW,
        height: finalH,
        colorSpace: 'srgb',
      },
      width: finalW,
      height: finalH,
      warnings,
    };
  } catch (err) {
    if (err instanceof PageRenderError) throw err;
    const msg = err instanceof Error ? err.message : String(err);
    throw new PageRenderError('render-failed', msg, warnings);
  } finally {
    if (canvas) {
      releaseCanvas(canvas);
    }
    if (page) {
      try {
        page.cleanup();
      } catch {
        // Ignore cleanup errors.
      }
    }
  }
}
