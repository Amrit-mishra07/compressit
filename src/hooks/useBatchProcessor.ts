import { useCallback, useEffect, useRef, useState } from 'react';
import { CodecError } from '../codecs/imagedata';
import { decodeHeicOnMainThread } from '../codecs/heic-main';
import { detectFormat } from '../core/magic';
import { needsExplicitCrop } from '../optimize/crop';
import type {
  CropRect,
  DocKind,
  ErrorCode,
  FileCheckReport,
  FormRule,
  ImageOutputFormat,
  ProcessOptions,
  ProcessResult,
  SignatureCleanupOptions,
} from '../types';
import type { CanvasProbeResult } from '../types/codecs';
import type { PredecodedBuffer } from '../types/worker';
import { WorkerPool } from '../worker/pool';
import {
  getMaxBatchCount,
  isAndroid,
  isMobileDevice,
} from '../utils/device';
import {
  canShareFile,
  shareFile,
  triggerDownload,
} from '../utils/download';
import { buildStoreZip } from '../utils/zip';
import type { QualityControlsState } from '../components/QualityControls';
import type { BatchItemStatus, BatchItemView } from '../components/BatchItemCard';
import { formatBytesDisplay, useI18n } from '../i18n';

interface InternalBatchItem {
  id: string;
  file: File;
  bytes?: Uint8Array;
  predecoded?: PredecodedBuffer;
  originalFilename: string;
  originalBytes: number;
  status: BatchItemStatus;
  stage?: string;
  progress?: number;
  previewUrl?: string;
  outputUrl?: string;
  report?: FileCheckReport;
  result?: ProcessResult;
  errorCode?: ErrorCode;
  errorDetail?: string;
  docKind?: DocKind;
  allowBinarize: boolean;
  canShare: boolean;
  needsCrop: boolean;
  crop?: CropRect;
  cleanup?: SignatureCleanupOptions;
  taskId?: string;
}

export interface AddFilesConfig {
  mode: 'compress' | 'check';
  rule?: FormRule;
  sourceRuleName?: string;
  docKind?: DocKind;
  allowBinarize: boolean;
  quality: QualityControlsState;
}

export interface CleanupPreviewResponse {
  url?: string;
  inkRatio?: number;
  blockedReason?: 'thumb-binarize-blocked';
}

let itemSeq = 0;

function nextItemId(): string {
  itemSeq += 1;
  return `item-${itemSeq}`;
}

function chooseOutputFormat(
  choice: QualityControlsState['outputFormat'],
  report: FileCheckReport | undefined,
  rule?: FormRule,
): ImageOutputFormat {
  if (choice !== 'auto') {
    if (rule && rule.formats.length > 0 && !rule.formats.includes(choice)) {
      const firstRuleImg = rule.formats.find(
        (f): f is ImageOutputFormat => f === 'jpeg' || f === 'png' || f === 'webp',
      );
      if (firstRuleImg) return firstRuleImg;
    }
    return choice;
  }
  if (rule && rule.formats.length > 0) {
    const firstRuleImg = rule.formats.find(
      (f): f is ImageOutputFormat => f === 'jpeg' || f === 'png' || f === 'webp',
    );
    if (firstRuleImg) return firstRuleImg;
  }
  if (report?.detectedFormat === 'png' || report?.detectedFormat === 'apng') return 'png';
  if (report?.detectedFormat === 'webp' || report?.detectedFormat === 'webp-anim') return 'webp';
  return 'jpeg';
}

function isFatalReport(report: FileCheckReport): ErrorCode | null {
  if (report.sizeBytes === 0) return 'zero-byte';
  if (report.diagnostics.some((d) => d.code === 'exceeds-input-cap')) return 'exceeds-input-cap';
  if (report.isTruncated) return 'truncated-file';
  if (report.isCorrupt) return 'corrupt-file';
  if (report.detectedFormat === 'pdf') return null;
  if (
    report.detectedFormat === 'gif' ||
    report.detectedFormat === 'bmp' ||
    report.detectedFormat === 'tiff' ||
    report.detectedFormat === 'unknown'
  ) {
    return 'unsupported-format';
  }
  return null;
}

function toPredecodedBuffer(decoded: Awaited<ReturnType<typeof decodeHeicOnMainThread>>): PredecodedBuffer {
  const bytes = new Uint8Array(decoded.pixels.data.byteLength);
  bytes.set(decoded.pixels.data);
  return {
    width: decoded.pixels.width,
    height: decoded.pixels.height,
    data: bytes.buffer,
    decodedVia:
      decoded.decodedVia === 'native-heic' ? 'native-heic' : 'heic-to-csp',
  };
}

function toView(item: InternalBatchItem): BatchItemView {
  return {
    id: item.id,
    originalFilename: item.originalFilename,
    originalBytes: item.originalBytes,
    status: item.status,
    stage: item.stage,
    progress: item.progress,
    previewUrl: item.previewUrl,
    outputUrl: item.outputUrl,
    result: item.result,
    report: item.report,
    errorCode: item.errorCode,
    errorDetail: item.errorDetail,
    docKind: item.docKind,
    allowBinarize: item.allowBinarize,
    canShare: item.canShare,
    needsCrop: item.needsCrop,
  };
}

function revokeUrl(url?: string): void {
  if (url) {
    URL.revokeObjectURL(url);
  }
}

export function useBatchProcessor() {
  const { dict, formatDiagnostic, formatTemplate } = useI18n();
  const dictRef = useRef(dict);
  const formatDiagnosticRef = useRef(formatDiagnostic);
  const formatTemplateRef = useRef(formatTemplate);
  dictRef.current = dict;
  formatDiagnosticRef.current = formatDiagnostic;
  formatTemplateRef.current = formatTemplate;

  const poolRef = useRef<WorkerPool | null>(null);
  const probeRef = useRef<CanvasProbeResult>({ trusted: true, checkedAt: 0 });
  const itemsRef = useRef<Map<string, InternalBatchItem>>(new Map());
  const orderRef = useRef<string[]>([]);

  const [views, setViews] = useState<BatchItemView[]>([]);
  const [canvasTrusted, setCanvasTrusted] = useState(true);
  const [canvasNoiseDetected, setCanvasNoiseDetected] = useState(false);
  const [batchNotice, setBatchNotice] = useState<string | null>(null);
  const [liveStatus, setLiveStatus] = useState('');
  const [isZipping, setIsZipping] = useState(false);

  const isMobile = isMobileDevice();
  const maxBatchCount = getMaxBatchCount();
  const [concurrency, setConcurrency] = useState(1);

  const syncViews = useCallback(() => {
    const next: BatchItemView[] = [];
    for (const id of orderRef.current) {
      const rec = itemsRef.current.get(id);
      if (rec) next.push(toView(rec));
    }
    setViews(next);
  }, []);

  const ensurePool = useCallback((): WorkerPool => {
    if (!poolRef.current) {
      const pool = new WorkerPool();
      poolRef.current = pool;
      setConcurrency(pool.concurrency);
    }
    return poolRef.current;
  }, []);

  useEffect(() => {
    const pool = ensurePool();
    let cancelled = false;
    void pool
      .probe()
      .then((res) => {
        if (cancelled) return;
        probeRef.current = res;
        setCanvasTrusted(res.trusted);
        setCanvasNoiseDetected(!res.trusted);
      })
      .catch(() => {
        // Leave default until actual worker call surfaces any issue.
      });

    return () => {
      cancelled = true;
      poolRef.current?.dispose();
      poolRef.current = null;
      for (const rec of itemsRef.current.values()) {
        revokeUrl(rec.previewUrl);
        revokeUrl(rec.outputUrl);
      }
      itemsRef.current.clear();
      orderRef.current = [];
    };
  }, [ensurePool]);

  const updateItem = useCallback(
    (id: string, patch: Partial<InternalBatchItem>) => {
      const rec = itemsRef.current.get(id);
      if (!rec) return;
      Object.assign(rec, patch);
      syncViews();
    },
    [syncViews],
  );

  const runProcessForItem = useCallback(
    async (
      id: string,
      config: AddFilesConfig,
      overrides?: { crop?: CropRect; cleanup?: SignatureCleanupOptions },
    ) => {
      const rec = itemsRef.current.get(id);
      if (!rec || !rec.bytes) return;

      if (rec.taskId) {
        poolRef.current?.cancel(rec.taskId);
        rec.taskId = undefined;
      }

      const pool = ensurePool();
      const effectiveRule = config.rule;
      const effectiveDocKind: DocKind | undefined =
        config.docKind === 'thumb' || config.docKind === 'photo'
          ? config.docKind
          : (rec.docKind ?? config.docKind);
      const effectiveAllowBinarize =
        rec.allowBinarize &&
        config.allowBinarize &&
        effectiveDocKind !== 'thumb' &&
        effectiveDocKind !== 'photo';

      const crop = overrides?.crop ?? rec.crop;
      const cleanup = effectiveAllowBinarize ? (overrides?.cleanup ?? rec.cleanup) : undefined;
      if (overrides?.crop !== undefined) rec.crop = overrides.crop;
      if (overrides?.cleanup !== undefined && effectiveAllowBinarize) {
        rec.cleanup = overrides.cleanup;
      }

      const resize =
        effectiveRule?.widthPx && effectiveRule?.heightPx
          ? {
              mode: 'px' as const,
              widthPx: effectiveRule.widthPx,
              heightPx: effectiveRule.heightPx,
              fit: crop ? ('crop' as const) : config.quality.resize.fit,
            }
          : config.quality.resize;

      const outputFormat = chooseOutputFormat(config.quality.outputFormat, rec.report, effectiveRule);

      const processOptions: ProcessOptions = {
        ...(effectiveRule ? { rule: effectiveRule } : {}),
        ...(config.sourceRuleName ? { sourceRuleName: config.sourceRuleName } : {}),
        ...(effectiveDocKind ? { docKind: effectiveDocKind } : {}),
        allowBinarize: effectiveAllowBinarize,
        outputFormat,
        qualityPreset: config.quality.qualityPreset,
        makeItUnder: Boolean(effectiveRule) && config.quality.makeItUnder,
        resize,
        ...(crop ? { crop } : {}),
        grayscale: config.quality.grayscale || Boolean(effectiveRule?.grayscale),
        background: effectiveRule?.background ?? '#FFFFFF',
        metadataMode: config.quality.stripMetadata
          ? 'lossless-strip-keep-orientation'
          : 'keep-orientation',
        ...(cleanup ? { cleanup } : {}),
        safeAsciiFilename: config.quality.safeAsciiFilename,
      };

      const needsCropFlag =
        !crop &&
        effectiveRule?.widthPx !== undefined &&
        effectiveRule?.heightPx !== undefined &&
        rec.report?.width !== undefined &&
        rec.report?.height !== undefined &&
        needsExplicitCrop(
          rec.report.width,
          rec.report.height,
          effectiveRule.widthPx,
          effectiveRule.heightPx,
        );

      updateItem(id, {
        status: 'processing',
        stage: 'decoding',
        progress: 0.08,
        errorCode: undefined,
        errorDetail: undefined,
        needsCrop: needsCropFlag,
      });

      let currentTaskId: string | undefined;
      try {
        let predecoded = rec.predecoded;
        if (rec.report?.detectedFormat === 'heic' && !predecoded) {
          const decoded = await decodeHeicOnMainThread(rec.bytes, rec.file.type || 'image/heic', {
            probe: probeRef.current,
          });
          predecoded = toPredecodedBuffer(decoded);
          rec.predecoded = predecoded;
        }

        const handle = pool.process(
          rec.bytes,
          rec.originalFilename,
          rec.file.type,
          processOptions,
          probeRef.current.trusted,
          (update) => {
            const current = itemsRef.current.get(id);
            if (!current || current.taskId !== handle.id) return;
            updateItem(id, {
              stage: update.stage,
              progress: update.fraction,
            });
          },
          predecoded,
        );

        currentTaskId = handle.id;
        rec.taskId = handle.id;
        const result = await handle.promise;
        const currentAfter = itemsRef.current.get(id);
        if (!currentAfter || currentAfter.taskId !== handle.id) return;

        revokeUrl(rec.outputUrl);
        const outputBlob = new Blob([result.bytes], { type: result.mime });
        const outputUrl = URL.createObjectURL(outputBlob);
        const outputFile = new File([outputBlob], result.outputFilename, { type: result.mime });
        const shareSupported = canShareFile(outputFile);

        updateItem(id, {
          status: 'done',
          stage: undefined,
          progress: 1,
          taskId: undefined,
          result,
          outputUrl,
          canShare: shareSupported,
          needsCrop: result.diagnostics.some((d) => d.code === 'aspect-crop-required'),
        });

        setLiveStatus(
          formatTemplateRef.current(dictRef.current.batch.announcedDone, {
            name: result.outputFilename,
            after: formatBytesDisplay(result.outputBytes),
          }),
        );
      } catch (err) {
        const currentErr = itemsRef.current.get(id);
        if (!currentErr || currentErr.taskId !== currentTaskId) return;
        const code: ErrorCode =
          err instanceof CodecError ? err.code : 'internal-error';
        if (code === 'cancelled') {
          updateItem(id, { status: 'cancelled', taskId: undefined, stage: undefined });
          return;
        }
        updateItem(id, {
          status: 'error',
          taskId: undefined,
          stage: undefined,
          errorCode: code,
          errorDetail: err instanceof Error ? err.message : undefined,
        });
        setLiveStatus(
          formatTemplateRef.current(dictRef.current.batch.announcedError, { name: rec.originalFilename }),
        );
      }
    },
    [ensurePool, updateItem],
  );

  const addFiles = useCallback(
    async (incoming: File[], config: AddFilesConfig) => {
      if (incoming.length === 0) return;
      const pool = ensurePool();

      const remainingSlots = Math.max(0, maxBatchCount - orderRef.current.length);
      if (remainingSlots === 0 || incoming.length > remainingSlots) {
        setBatchNotice(
          formatDiagnosticRef.current('batch-limit-exceeded', { max: maxBatchCount }),
        );
      } else {
        setBatchNotice(null);
      }

      const accepted = incoming.slice(0, remainingSlots);
      if (accepted.length === 0) return;

      const createdIds: string[] = [];
      for (const file of accepted) {
        const id = nextItemId();
        const isImageHint = file.type.startsWith('image/');
        const previewUrl =
          isImageHint && file.size > 0 ? URL.createObjectURL(file) : undefined;
        const record: InternalBatchItem = {
          id,
          file,
          originalFilename: file.name || 'image',
          originalBytes: file.size,
          status: 'checking',
          stage: 'checking',
          previewUrl,
          docKind: config.docKind,
          allowBinarize:
            config.allowBinarize &&
            config.docKind !== 'thumb' &&
            config.docKind !== 'photo',
          canShare: false,
          needsCrop: false,
        };
        itemsRef.current.set(id, record);
        orderRef.current.push(id);
        createdIds.push(id);
      }
      syncViews();
      setLiveStatus(
        formatTemplateRef.current(dictRef.current.batch.announcedBatchAdded, { count: createdIds.length }),
      );

      for (const id of createdIds) {
        const rec = itemsRef.current.get(id);
        if (!rec) continue;

        let arrayBuffer: ArrayBuffer;
        try {
          if (rec.file.size === 0) {
            updateItem(id, {
              status: 'error',
              stage: undefined,
              errorCode: isAndroid() ? 'android-cloud-read' : 'zero-byte',
            });
            continue;
          }
          arrayBuffer = await rec.file.arrayBuffer();
        } catch (err) {
          updateItem(id, {
            status: 'error',
            stage: undefined,
            errorCode: isAndroid() ? 'android-cloud-read' : 'internal-error',
            errorDetail: err instanceof Error ? err.message : undefined,
          });
          continue;
        }

        if (!itemsRef.current.has(id)) continue;
        const bytes = new Uint8Array(arrayBuffer);
        rec.bytes = bytes;

        const detected = detectFormat(bytes);
        if (detected === 'pdf' && rec.previewUrl) {
          revokeUrl(rec.previewUrl);
          rec.previewUrl = undefined;
        } else if (!rec.previewUrl && bytes.byteLength > 0) {
          const detectedMime =
            detected === 'jpeg'
              ? 'image/jpeg'
              : detected === 'png' || detected === 'apng'
                ? 'image/png'
                : detected === 'webp' || detected === 'webp-anim'
                  ? 'image/webp'
                  : detected === 'gif'
                    ? 'image/gif'
                    : detected === 'bmp'
                      ? 'image/bmp'
                      : null;
          if (detectedMime) {
            rec.previewUrl = URL.createObjectURL(new Blob([bytes], { type: detectedMime }));
          }
        }

        let report: FileCheckReport;
        try {
          report = await pool.check(
            bytes,
            rec.originalFilename,
            rec.file.type,
            config.rule,
          );
        } catch (err) {
          updateItem(id, {
            status: 'error',
            stage: undefined,
            errorCode: err instanceof CodecError ? err.code : 'internal-error',
            errorDetail: err instanceof Error ? err.message : undefined,
          });
          continue;
        }

        if (!itemsRef.current.has(id)) continue;
        const fatal = isFatalReport(report);
        const needsCropFlag =
          report.detectedFormat !== 'pdf' &&
          config.rule?.widthPx !== undefined &&
          config.rule?.heightPx !== undefined &&
          report.width !== undefined &&
          report.height !== undefined &&
          needsExplicitCrop(
            report.width,
            report.height,
            config.rule.widthPx,
            config.rule.heightPx,
          );

        updateItem(id, {
          report,
          originalBytes: bytes.byteLength,
          needsCrop: needsCropFlag,
        });

        if (fatal) {
          updateItem(id, {
            status: 'error',
            stage: undefined,
            errorCode: fatal,
          });
          continue;
        }

        if (report.detectedFormat === 'pdf' || config.mode === 'check') {
          updateItem(id, {
            status: 'done',
            stage: undefined,
            progress: 1,
          });
          continue;
        }

        void runProcessForItem(id, config);
      }
    },
    [ensurePool, maxBatchCount, runProcessForItem, syncViews, updateItem],
  );

  const requestCleanupPreview = useCallback(
    async (
      id: string,
      options: SignatureCleanupOptions,
      activeMeta?: { docKind?: DocKind; allowBinarize?: boolean },
    ): Promise<CleanupPreviewResponse | null> => {
      const rec = itemsRef.current.get(id);
      if (!rec || !rec.bytes) return null;
      const pool = ensurePool();

      const docKind: DocKind =
        activeMeta?.docKind === 'thumb' || activeMeta?.docKind === 'photo'
          ? activeMeta.docKind
          : (rec.docKind ?? activeMeta?.docKind ?? 'other');
      const allowBinarize =
        (activeMeta?.allowBinarize ?? true) &&
        rec.allowBinarize &&
        docKind !== 'thumb' &&
        docKind !== 'photo';

      if (!allowBinarize) {
        return { blockedReason: 'thumb-binarize-blocked' };
      }

      let predecoded = rec.predecoded;
      if (rec.report?.detectedFormat === 'heic' && !predecoded) {
        const decoded = await decodeHeicOnMainThread(rec.bytes, rec.file.type || 'image/heic', {
          probe: probeRef.current,
        });
        predecoded = toPredecodedBuffer(decoded);
        rec.predecoded = predecoded;
      }

      const res = await pool.cleanupPreview(
        rec.bytes,
        rec.originalFilename,
        rec.file.type,
        options,
        docKind,
        allowBinarize,
        probeRef.current.trusted,
        predecoded,
      );

      if (res.blockedReason) {
        return { blockedReason: res.blockedReason };
      }

      const url = URL.createObjectURL(new Blob([res.pngBytes], { type: 'image/png' }));
      return { url, inkRatio: res.inkRatio };
    },
    [ensurePool],
  );

  const cancelItem = useCallback(
    (id: string) => {
      const rec = itemsRef.current.get(id);
      if (!rec || !rec.taskId) return;
      poolRef.current?.cancel(rec.taskId);
      updateItem(id, { status: 'cancelled', taskId: undefined, stage: undefined });
    },
    [updateItem],
  );

  const removeItem = useCallback(
    (id: string) => {
      const rec = itemsRef.current.get(id);
      if (!rec) return;
      if (rec.taskId) {
        poolRef.current?.cancel(rec.taskId);
      }
      revokeUrl(rec.previewUrl);
      revokeUrl(rec.outputUrl);
      itemsRef.current.delete(id);
      orderRef.current = orderRef.current.filter((itemId) => itemId !== id);
      syncViews();
      setLiveStatus(
        formatTemplateRef.current(dictRef.current.batch.announcedRemoved, { name: rec.originalFilename }),
      );
    },
    [syncViews],
  );

  const clearAll = useCallback(() => {
    for (const rec of itemsRef.current.values()) {
      if (rec.taskId) {
        poolRef.current?.cancel(rec.taskId);
      }
      revokeUrl(rec.previewUrl);
      revokeUrl(rec.outputUrl);
    }
    itemsRef.current.clear();
    orderRef.current = [];
    setBatchNotice(null);
    syncViews();
    setLiveStatus(dictRef.current.batch.announcedCleared);
  }, [syncViews]);

  const downloadItem = useCallback((id: string) => {
    const rec = itemsRef.current.get(id);
    if (!rec?.result) return;
    triggerDownload(rec.result.bytes, rec.result.outputFilename, rec.result.mime);
  }, []);

  const shareItem = useCallback(async (id: string) => {
    const rec = itemsRef.current.get(id);
    if (!rec?.result) return;
    const file = new File([rec.result.bytes], rec.result.outputFilename, {
      type: rec.result.mime,
    });
    await shareFile(file);
  }, []);

  const downloadAllZip = useCallback(() => {
    const entries = orderRef.current
      .map((id) => itemsRef.current.get(id)?.result)
      .filter((r): r is ProcessResult => Boolean(r))
      .map((r) => ({
        name: r.outputFilename,
        bytes: new Uint8Array(r.bytes),
      }));

    if (entries.length === 0) return;
    setIsZipping(true);
    try {
      const zipBytes = buildStoreZip(entries);
      triggerDownload(zipBytes, 'compressit-files.zip', 'application/zip');
      setLiveStatus(
        formatTemplateRef.current(dictRef.current.batch.announcedZipReady, { count: entries.length }),
      );
    } finally {
      setIsZipping(false);
    }
  }, []);

  const getItemDetails = useCallback((id: string) => {
    const rec = itemsRef.current.get(id);
    if (!rec) return null;
    return {
      crop: rec.crop,
      cleanup: rec.cleanup,
      docKind: rec.docKind,
      allowBinarize: rec.allowBinarize,
      previewUrl: rec.previewUrl,
      outputUrl: rec.outputUrl,
      report: rec.report,
      result: rec.result,
    };
  }, []);

  return {
    items: views,
    isMobile,
    maxBatchCount,
    concurrency,
    canvasTrusted,
    canvasNoiseDetected,
    batchNotice,
    liveStatus,
    isZipping,
    addFiles,
    reprocessItem: runProcessForItem,
    requestCleanupPreview,
    cancelItem,
    removeItem,
    clearAll,
    downloadItem,
    shareItem,
    downloadAllZip,
    getItemDetails,
  };
}
