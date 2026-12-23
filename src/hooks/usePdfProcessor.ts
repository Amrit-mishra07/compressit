import { useCallback, useEffect, useRef, useState } from 'react';
import type { PdfComparePageData } from '../components/pdf/PdfResultPanel';
import type { PdfProgressStage } from '../components/pdf/PdfProgressPanel';
import { MAX_PDF_BYTES_DESKTOP, MAX_PDF_BYTES_MOBILE } from '../pdf/constants';
import type {
  PdfAnalysis,
  PdfCompressOptions,
  PdfCompressResult,
  PdfEngineProgress,
  PdfErrorCode,
  PdfTargetSpec,
  PdfWorkerRequest,
  PdfWorkerResponse,
} from '../types/pdf';
import { isMobileDevice } from '../utils/device';
import { createTrackedUrl, revokeTrackedUrl } from '../utils/download';

export interface PdfProcessorError {
  code: PdfErrorCode;
  detail?: string;
  suggestDesktopOrSplit?: boolean;
}

export interface UsePdfProcessorOptions {
  /** Override mobile detection (e.g. unit tests). */
  isMobile?: boolean;
  /** Worker factory seam for unit tests; production spawns a fresh module worker per run. */
  createWorker?: () => Worker;
}

function defaultCreateWorker(): Worker {
  return new Worker(new URL('../worker/pdf.worker.ts', import.meta.url), {
    type: 'module',
  });
}

function nextRequestId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `pdf-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Single-run PDF worker controller.
 * - NEVER pools workers: spawns a fresh module worker per `analyze`, `compress`, or `render-pair`
 *   and always calls `worker.terminate()` in `finally` (and immediately on `cancel()`).
 * - Re-reads `file.arrayBuffer()` per run, mapping cloud-backed read failures to `android-cloud-read`.
 * - Enforces 30 MB mobile / 150 MB desktop limits upfront and never stores passwords in React state.
 */
export function usePdfProcessor(options: UsePdfProcessorOptions = {}) {
  const isMobile = options.isMobile ?? isMobileDevice();
  const maxBytes = isMobile ? MAX_PDF_BYTES_MOBILE : MAX_PDF_BYTES_DESKTOP;
  const createWorkerRef = useRef(options.createWorker ?? defaultCreateWorker);
  createWorkerRef.current = options.createWorker ?? defaultCreateWorker;

  const activeWorkerRef = useRef<Worker | null>(null);
  const activeRejectRef = useRef<((err: PdfProcessorError) => void) | null>(null);
  const activeRunIdRef = useRef(0);
  const compareUrlsRef = useRef<{ before?: string; after?: string }>({});
  const resultRef = useRef<PdfCompressResult | null>(null);

  const [busy, setBusy] = useState(false);
  const [busyKind, setBusyKind] = useState<'analyze' | 'compress' | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [progressStage, setProgressStage] = useState<PdfProgressStage>('analyzing');
  const [progressUpdate, setProgressUpdate] = useState<PdfEngineProgress | null>(null);
  const [analysis, setAnalysis] = useState<PdfAnalysis | null>(null);
  const [result, setResult] = useState<PdfCompressResult | null>(null);
  const [error, setError] = useState<PdfProcessorError | null>(null);
  const [comparePage, setComparePage] = useState<PdfComparePageData | null>(null);
  const [compareLoading, setCompareLoading] = useState(false);
  const [compareError, setCompareError] = useState<string | null>(null);

  const revokeCompareUrls = useCallback(() => {
    if (compareUrlsRef.current.before) {
      revokeTrackedUrl(compareUrlsRef.current.before);
    }
    if (compareUrlsRef.current.after) {
      revokeTrackedUrl(compareUrlsRef.current.after);
    }
    compareUrlsRef.current = {};
  }, []);

  const terminateActiveWorker = useCallback(() => {
    const rejectPending = activeRejectRef.current;
    activeRejectRef.current = null;
    if (rejectPending) {
      rejectPending({ code: 'cancelled' });
    }
    const worker = activeWorkerRef.current;
    activeWorkerRef.current = null;
    if (worker) {
      try {
        worker.terminate();
      } catch {
        // Ignore termination failures.
      }
    }
  }, []);

  useEffect(() => {
    return () => {
      activeRunIdRef.current += 1;
      terminateActiveWorker();
      revokeCompareUrls();
    };
  }, [terminateActiveWorker, revokeCompareUrls]);

  const validateFileUpfront = useCallback(
    (file: File): PdfProcessorError | null => {
      if (file.size === 0) {
        return { code: 'zero-byte' };
      }
      if (file.size > maxBytes) {
        return { code: 'exceeds-input-cap', suggestDesktopOrSplit: isMobile };
      }
      return null;
    },
    [isMobile, maxBytes],
  );

  const readFileBytes = useCallback(async (file: File): Promise<ArrayBuffer> => {
    try {
      return await file.arrayBuffer();
    } catch (err) {
      const detail = err instanceof Error ? err.message : undefined;
      const errObj: PdfProcessorError = {
        code: 'android-cloud-read',
        ...(detail ? { detail } : {}),
      };
      throw errObj;
    }
  }, []);

  const runSingleWorker = useCallback(
    async <T extends PdfWorkerResponse>(
      request: PdfWorkerRequest,
      transfer: Transferable[],
      onProgress?: (stage: PdfProgressStage, update: PdfEngineProgress) => void,
    ): Promise<T> => {
      const runId = ++activeRunIdRef.current;
      terminateActiveWorker();
      const worker = createWorkerRef.current();
      activeWorkerRef.current = worker;

      try {
        return await new Promise<T>((resolve, reject) => {
          const settleReject = (err: PdfProcessorError) => {
            if (activeRejectRef.current === settleReject) {
              activeRejectRef.current = null;
            }
            reject(err);
          };
          activeRejectRef.current = settleReject;

          worker.onmessage = (event: MessageEvent<PdfWorkerResponse>) => {
            if (activeRunIdRef.current !== runId) {
              settleReject({ code: 'cancelled' });
              return;
            }
            const msg = event.data;
            if (!msg || msg.id !== request.id) return;
            if (msg.type === 'progress') {
              onProgress?.(msg.stage, msg.update);
              return;
            }
            if (msg.type === 'error') {
              settleReject({
                code: msg.code,
                detail: msg.detail,
                suggestDesktopOrSplit: msg.suggestDesktopOrSplit,
              });
              return;
            }
            if (activeRejectRef.current === settleReject) {
              activeRejectRef.current = null;
            }
            resolve(msg as T);
          };

          worker.onerror = (event: ErrorEvent) => {
            if (activeRunIdRef.current !== runId) return;
            settleReject({
              code: 'internal-error',
              detail: event.message || 'Worker execution failed.',
            });
          };

          worker.onmessageerror = () => {
            if (activeRunIdRef.current !== runId) return;
            settleReject({
              code: 'internal-error',
              detail: 'Failed to receive message from PDF worker.',
            });
          };

          try {
            worker.postMessage(request, transfer);
          } catch (err) {
            settleReject({
              code: 'internal-error',
              detail: err instanceof Error ? err.message : 'Failed to send PDF to worker.',
            });
          }
        });
      } finally {
        if (activeWorkerRef.current === worker) {
          activeWorkerRef.current = null;
          activeRejectRef.current = null;
        }
        try {
          worker.terminate();
        } catch {
          // Ignore termination errors.
        }
      }
    },
    [terminateActiveWorker],
  );

  const cancel = useCallback(() => {
    setCancelling(true);
    activeRunIdRef.current += 1;
    terminateActiveWorker();
    setBusy(false);
    setBusyKind(null);
    setCompareLoading(false);
    setCancelling(false);
    setError({ code: 'cancelled' });
  }, [terminateActiveWorker]);

  const reset = useCallback(() => {
    activeRunIdRef.current += 1;
    terminateActiveWorker();
    revokeCompareUrls();
    resultRef.current = null;
    setBusy(false);
    setBusyKind(null);
    setCancelling(false);
    setProgressStage('analyzing');
    setProgressUpdate(null);
    setAnalysis(null);
    setResult(null);
    setError(null);
    setComparePage(null);
    setCompareLoading(false);
    setCompareError(null);
  }, [terminateActiveWorker, revokeCompareUrls]);

  const analyze = useCallback(
    async (
      file: File,
      target: PdfTargetSpec,
      transientPassword?: string,
    ): Promise<PdfAnalysis | null> => {
      const checkErr = validateFileUpfront(file);
      if (checkErr) {
        setError(checkErr);
        setAnalysis(null);
        return null;
      }

      setError(null);
      setResult(null);
      resultRef.current = null;
      revokeCompareUrls();
      setComparePage(null);
      setCompareError(null);
      setBusy(true);
      setBusyKind('analyze');
      setProgressStage('analyzing');
      setProgressUpdate({
        engineId: 'lossless-cleanup',
        phase: 'preparing',
        fraction: 0.05,
      });

      const runToken = activeRunIdRef.current + 1;
      try {
        const buffer = await readFileBytes(file);
        const req: PdfWorkerRequest = {
          type: 'analyze',
          id: nextRequestId(),
          bytes: buffer,
          filename: file.name,
          target,
          ...(transientPassword ? { password: transientPassword } : {}),
          isMobile,
          canvasTrusted: true,
        };
        const resp = await runSingleWorker<
          Extract<PdfWorkerResponse, { type: 'analyze-result' }>
        >(req, [buffer], (stage, update) => {
          setProgressStage(stage);
          setProgressUpdate(update);
        });
        setAnalysis(resp.analysis);
        return resp.analysis;
      } catch (err) {
        const mapped = err as PdfProcessorError;
        if (mapped.code === 'cancelled') return null;
        if (activeRunIdRef.current === runToken || activeRunIdRef.current === runToken - 1) {
          setError({
            code: mapped.code ?? 'internal-error',
            detail: mapped.detail,
            suggestDesktopOrSplit: mapped.suggestDesktopOrSplit,
          });
        }
        return null;
      } finally {
        setBusy(false);
        setBusyKind(null);
      }
    },
    [validateFileUpfront, readFileBytes, runSingleWorker, isMobile, revokeCompareUrls],
  );

  const compress = useCallback(
    async (
      file: File,
      compressOptions: Omit<PdfCompressOptions, 'isMobile' | 'canvasTrusted' | 'password'>,
      transientPassword?: string,
      cachedAnalysis?: PdfAnalysis,
    ): Promise<PdfCompressResult | null> => {
      const checkErr = validateFileUpfront(file);
      if (checkErr) {
        setError(checkErr);
        return null;
      }

      setError(null);
      revokeCompareUrls();
      setComparePage(null);
      setCompareError(null);
      setBusy(true);
      setBusyKind('compress');
      setProgressStage('optimising');
      setProgressUpdate({
        engineId: 'lossless-cleanup',
        phase: 'preparing',
        fraction: 0.05,
      });

      try {
        const buffer = await readFileBytes(file);
        const req: PdfWorkerRequest = {
          type: 'compress',
          id: nextRequestId(),
          bytes: buffer,
          filename: file.name,
          options: {
            ...compressOptions,
            ...(transientPassword ? { password: transientPassword } : {}),
            isMobile,
            canvasTrusted: true,
          },
          ...(cachedAnalysis ? { cachedAnalysis } : {}),
        };
        const resp = await runSingleWorker<
          Extract<PdfWorkerResponse, { type: 'compress-result' }>
        >(req, [buffer], (stage, update) => {
          setProgressStage(stage);
          setProgressUpdate(update);
        });
        resultRef.current = resp.result;
        setResult(resp.result);
        return resp.result;
      } catch (err) {
        const mapped = err as PdfProcessorError;
        if (mapped.code === 'cancelled') return null;
        setError({
          code: mapped.code ?? 'internal-error',
          detail: mapped.detail,
          suggestDesktopOrSplit: mapped.suggestDesktopOrSplit,
        });
        return null;
      } finally {
        setBusy(false);
        setBusyKind(null);
      }
    },
    [validateFileUpfront, readFileBytes, runSingleWorker, isMobile, revokeCompareUrls],
  );

  const renderComparePage = useCallback(
    async (
      file: File,
      pageIndex: number,
      maxSidePx = 1000,
      transientPassword?: string,
    ): Promise<PdfComparePageData | null> => {
      const currentResult = resultRef.current;
      if (!currentResult) return null;

      setCompareLoading(true);
      setCompareError(null);

      try {
        const origBuffer = await readFileBytes(file);
        // Copy so transferring to the render worker never detaches `result.bytes` for Download/Share.
        const compBuffer = currentResult.bytes.slice(0);
        const req: PdfWorkerRequest = {
          type: 'render-pair',
          id: nextRequestId(),
          originalBytes: origBuffer,
          compressedBytes: compBuffer,
          pageIndex,
          maxSidePx,
          ...(transientPassword ? { password: transientPassword } : {}),
        };
        const resp = await runSingleWorker<
          Extract<PdfWorkerResponse, { type: 'render-pair-result' }>
        >(req, [origBuffer, compBuffer]);
        revokeCompareUrls();
        const beforeUrl = createTrackedUrl(resp.beforePng, 'image/png');
        const afterUrl = createTrackedUrl(resp.afterPng, 'image/png');
        compareUrlsRef.current = { before: beforeUrl, after: afterUrl };
        const data: PdfComparePageData = {
          pageIndex: resp.pageIndex,
          width: resp.width,
          height: resp.height,
          beforeUrl,
          afterUrl,
        };
        setComparePage(data);
        return data;
      } catch (err) {
        const mapped = err as PdfProcessorError;
        if (mapped.code === 'cancelled') return null;
        setCompareError(mapped.detail || mapped.code || 'Could not render page preview.');
        return null;
      } finally {
        setCompareLoading(false);
      }
    },
    [readFileBytes, runSingleWorker, revokeCompareUrls],
  );

  return {
    isMobile,
    maxBytes,
    busy,
    busyKind,
    cancelling,
    progressStage,
    progressUpdate,
    analysis,
    result,
    error,
    comparePage,
    compareLoading,
    compareError,
    analyze,
    compress,
    renderComparePage,
    cancel,
    reset,
    clearError: useCallback(() => setError(null), []),
  };
}
