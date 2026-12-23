import {
  CodecError,
  createCodecRegistry,
  detectCanvasNoise,
  type CodecRegistry,
} from '../codecs/index.ts';
import { analyzePdf, PdfAnalyzeError } from '../pdf/analyze.ts';
import { openPdfJsDocument, PageRenderError, renderPageToPixels } from '../pdf/pdfjsRuntime.ts';
import { isOutOfMemoryError, PdfPipelineError, runPdfPipeline } from '../pdf/pipeline.ts';
import type { PdfErrorCode, PdfWorkerRequest, PdfWorkerResponse } from '../types/pdf.ts';

interface WorkerScopeLike {
  postMessage(message: PdfWorkerResponse, transfer?: Transferable[]): void;
  onmessage: ((event: MessageEvent<PdfWorkerRequest>) => void) | null;
}

const scope = self as unknown as WorkerScopeLike;

let registryInstance: CodecRegistry | null = null;

function getRegistry(): CodecRegistry {
  if (!registryInstance) {
    registryInstance = createCodecRegistry();
  }
  return registryInstance;
}

function post(message: PdfWorkerResponse, transfer?: Transferable[]): void {
  if (transfer && transfer.length > 0) {
    scope.postMessage(message, transfer);
  } else {
    scope.postMessage(message);
  }
}

function toExactArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

function mapErrorResponse(id: string, err: unknown): PdfWorkerResponse {
  if (err instanceof PdfPipelineError || err instanceof PdfAnalyzeError) {
    return {
      type: 'error',
      id,
      code: err.code,
      detail: err.message,
      ...(err.suggestDesktopOrSplit ? { suggestDesktopOrSplit: true } : {}),
    };
  }
  if (err instanceof CodecError) {
    const code: PdfErrorCode =
      err.code === 'wasm-load-failed'
        ? 'wasm-load-failed'
        : err.code === 'cancelled'
          ? 'cancelled'
          : 'internal-error';
    return { type: 'error', id, code, detail: err.message };
  }
  if (err instanceof PageRenderError) {
    return {
      type: 'error',
      id,
      code: 'internal-error',
      detail: err.message,
    };
  }
  if (isOutOfMemoryError(err)) {
    return {
      type: 'error',
      id,
      code: 'out-of-memory',
      detail: err instanceof Error ? err.message : 'Out of memory while processing PDF.',
      suggestDesktopOrSplit: true,
    };
  }
  return {
    type: 'error',
    id,
    code: 'internal-error',
    detail: err instanceof Error ? err.message : undefined,
  };
}

/**
 * Single-run module Web Worker for PDF operations.
 * Hosts pdfjs in fake-worker mode (zero nested workers) and initializes Stage 1
 * WASM codecs lazily per call. Main thread terminates this worker in `finally`.
 */
async function handleRequest(req: PdfWorkerRequest): Promise<void> {
  const probe = detectCanvasNoise();

  try {
    switch (req.type) {
      case 'analyze': {
        const bytes = new Uint8Array(req.bytes);
        const canvasTrusted = req.canvasTrusted && probe.trusted;
        post({
          type: 'progress',
          id: req.id,
          stage: 'analyzing',
          update: {
            engineId: 'lossless-cleanup',
            phase: 'preparing',
            fraction: 0.1,
          },
        });
        const analysis = await analyzePdf(bytes, req.filename, {
          target: req.target,
          password: req.password,
          isMobile: req.isMobile,
          canvasTrusted,
        });
        if (!probe.trusted && probe.reason !== 'canvas-unavailable') {
          const exists = analysis.diagnostics.some(
            (d) => d.code === 'pdf-canvas-noise-detected',
          );
          if (!exists) {
            analysis.diagnostics.push({
              code: 'pdf-canvas-noise-detected',
              severity: 'warn',
            });
          }
        }
        post({ type: 'analyze-result', id: req.id, analysis });
        return;
      }

      case 'compress': {
        const bytes = new Uint8Array(req.bytes);
        const canvasTrusted = req.options.canvasTrusted && probe.trusted;
        const result = await runPdfPipeline(
          bytes,
          req.filename,
          { ...req.options, canvasTrusted },
          {
            codecs: getRegistry(),
            cachedAnalysis: req.cachedAnalysis,
            onProgress: (stage, update) => {
              post({ type: 'progress', id: req.id, stage, update });
            },
          },
        );
        post({ type: 'compress-result', id: req.id, result }, [result.bytes]);
        return;
      }

      case 'render-pair': {
        const origBytes = new Uint8Array(req.originalBytes);
        const compBytes = new Uint8Array(req.compressedBytes);
        const origOpen = await openPdfJsDocument(origBytes, { password: req.password });
        if (!origOpen.ok) {
          const code: PdfErrorCode =
            origOpen.kind === 'wrong-password'
              ? 'wrong-password'
              : origOpen.kind === 'open-password'
                ? 'password-required'
                : 'corrupt-pdf';
          post({ type: 'error', id: req.id, code, detail: origOpen.message });
          return;
        }

        const compOpen = await openPdfJsDocument(compBytes, { password: req.password });
        if (!compOpen.ok) {
          await origOpen.destroy().catch(() => undefined);
          post({
            type: 'error',
            id: req.id,
            code: 'corrupt-pdf',
            detail: compOpen.message,
          });
          return;
        }

        try {
          const maxSidePx = Math.max(128, Math.min(2000, Math.round(req.maxSidePx || 1000)));
          const maxPixels = maxSidePx * maxSidePx;
          const renderOpts = {
            canvasTrusted: probe.trusted,
            skipNoiseCheck: false,
          };
          const [before, after] = await Promise.all([
            renderPageToPixels(origOpen.doc, req.pageIndex, maxPixels, maxSidePx, renderOpts),
            renderPageToPixels(compOpen.doc, req.pageIndex, maxPixels, maxSidePx, renderOpts),
          ]);
          const registry = getRegistry();
          const [beforeEnc, afterEnc] = await Promise.all([
            registry.encodeImage(before.pixels, {
              format: 'png',
              quantized: false,
              optimizeLossless: false,
            }),
            registry.encodeImage(after.pixels, {
              format: 'png',
              quantized: false,
              optimizeLossless: false,
            }),
          ]);
          const beforePng = toExactArrayBuffer(beforeEnc.bytes);
          const afterPng = toExactArrayBuffer(afterEnc.bytes);
          post(
            {
              type: 'render-pair-result',
              id: req.id,
              pageIndex: req.pageIndex,
              width: Math.max(before.width, after.width),
              height: Math.max(before.height, after.height),
              beforePng,
              afterPng,
            },
            [beforePng, afterPng],
          );
          return;
        } finally {
          await Promise.all([
            origOpen.destroy().catch(() => undefined),
            compOpen.destroy().catch(() => undefined),
          ]);
        }
      }
    }
  } catch (err) {
    post(mapErrorResponse(req.id, err));
  }
}

scope.onmessage = (event: MessageEvent<PdfWorkerRequest>) => {
  void handleRequest(event.data);
};
