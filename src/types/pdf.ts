import type {
  DecodeOptions,
  DecodedImage,
  EncodeOptions,
  EncodedResult,
  PerceptualMetric,
  PixelBuffer,
} from './codecs';
import type { QualityBand, QualityPresetId } from './index';
import type { TargetBand } from '../core/bytes';

export type PdfEngineId =
  | 'lossless-cleanup'
  | 'surgical-images'
  | 'ghostscript'
  | 'mrc-scan'
  | 'rasterize-smallest';

export type PdfDiagnosticSeverity = 'info' | 'warn' | 'error';
export type PdfDiagnosticCode =
  | 'pdf-exceeds-size-cap'
  | 'pdf-irreducible-floor'
  | 'pdf-kb-window-conflict'
  | 'pdf-signed-warning'
  | 'pdf-open-password-required'
  | 'pdf-wrong-password'
  | 'pdf-unlocked-output'
  | 'pdf-restrictions-only'
  | 'pdf-forms-preserved'
  | 'pdf-forms-flatten-warning'
  | 'pdf-xfa-warning'
  | 'pdf-attachments-warning'
  | 'pdf-attachments-dropped'
  | 'pdf-xref-recovered'
  | 'pdf-canvas-noise-detected'
  | 'pdf-gs-download-failed'
  | 'pdf-gs-skipped-forms'
  | 'pdf-gs-skipped-signatures'
  | 'pdf-gs-skipped-attachments'
  | 'pdf-mrc-skipped-photo'
  | 'pdf-rasterize-warning'
  | 'pdf-target-missed'
  | 'pdf-already-fits'
  | 'pdf-kept-original'
  | 'pdf-verify-open-failed'
  | 'pdf-verify-page-mismatch'
  | 'pdf-verify-blank-page'
  | 'pdf-verify-black-page'
  | 'pdf-verify-inverted-page'
  | 'pdf-verify-shifted-page'
  | 'pdf-verify-text-broken'
  | 'pdf-verify-devanagari-broken'
  | 'pdf-verify-low-score';

export interface PdfDiagnostic {
  code: PdfDiagnosticCode;
  severity: PdfDiagnosticSeverity;
  params?: Record<string, string | number | boolean>;
}

export type PdfErrorCode =
  | 'zero-byte'
  | 'not-pdf'
  | 'exceeds-input-cap'
  | 'password-required'
  | 'wrong-password'
  | 'restrictions-only'
  | 'corrupt-pdf'
  | 'android-cloud-read'
  | 'out-of-memory'
  | 'wasm-load-failed'
  | 'cancelled'
  | 'internal-error';

export type PdfTargetSpec =
  | { mode: 'max'; maxBytes: number; kbValue?: number; unit?: 'kb' | 'mb' }
  | { mode: 'range'; minBytes: number; maxBytes: number; minKb?: number; maxKb?: number }
  | { mode: 'none' }; // gentle preset-driven compression only

export type PdfEncryptionKind = 'none' | 'open-password' | 'restrictions-only' | 'unknown';
export type PdfDocClass = 'scan' | 'mixed' | 'digital' | 'empty';
export type PdfFormKind = 'none' | 'acroform' | 'xfa' | 'both';

export interface PdfPageInfo {
  index: number; // 0-based
  widthPt: number; // visible CropBox∩MediaBox adjusted for /Rotate
  heightPt: number;
  rotationDeg: number; // 0 | 90 | 180 | 270
  isGiant: boolean; // max(wPt,hPt) > 1728 pt (24 in)
  isScanPage: boolean;
  hasText: boolean;
  hasInvisibleOcrText: boolean;
  textChars: number;
  hasDevanagari: boolean;
  imageCount: number;
}

export interface PdfByteBreakdown {
  totalBytes: number;
  imagesBytes: number; // includes SMask streams; disjoint from fonts/other
  compressibleImagesBytes: number; // 8-bit gray/RGB DCTDecode or FlateDecode
  passthroughImagesBytes: number; // CMYK, JPX, JBIG2, 1/16-bit, Indexed/Sep/DeviceN/Mask
  fontsBytes: number; // /FontFile, /FontFile2, /FontFile3 streams
  attachmentsBytes: number; // /EmbeddedFiles stream payloads
  otherBytes: number; // content streams, vectors, dicts, xref, metadata (sum = totalBytes)
  imageCount: number;
  uniqueImageCount: number;
  sharedImageCount: number;
  smaskPairCount: number;
}

export interface PdfIrreducibleFloor {
  floorBytes: number; // fonts + other + passthroughImages (+ attachments if not droppable)
  exceedsTarget: boolean;
  dominantFactors: ('fonts' | 'vectors-or-other' | 'attachments' | 'passthrough-images')[];
}

export interface PdfAnalysis {
  filename: string;
  pdfVersion: string;
  pageCount: number;
  docClass: PdfDocClass;
  pages: PdfPageInfo[];
  bytes: PdfByteBreakdown;
  text: {
    hasTextLayer: boolean;
    pagesWithText: number;
    totalChars: number;
    hasInvisibleOcrText: boolean;
    hasDevanagari: boolean;
  };
  forms: {
    kind: PdfFormKind;
    fieldCount: number;
    hasSignatureFields: boolean;
    needsAppearances: boolean;
  };
  signatures: {
    present: boolean;
    count: number;
    hasByteRange: boolean;
    fieldNames: string[];
  };
  attachments: {
    hasEmbeddedFiles: boolean;
    embeddedFileCount: number;
    isPortfolio: boolean;
    names: string[];
  };
  encryption: {
    kind: PdfEncryptionKind;
    permissions?: { print: boolean; copy: boolean; modify: boolean; annotate: boolean };
  };
  xrefRecovered: boolean;
  floor: PdfIrreducibleFloor;
  diagnostics: PdfDiagnostic[];
}

export interface PdfCompressOptions {
  target: PdfTargetSpec;
  qualityPreset: QualityPresetId;
  stripMetadata: boolean;
  safeAsciiFilename: boolean;
  password?: string; // transient in-memory only (open or owner password)
  confirmBreakSignatures: boolean;
  allowFlattenForms: boolean;
  allowDropAttachments: boolean;
  allowGhostscriptDownload: boolean; // default true (lazy only when needed)
  allowMrc: boolean; // default true for scan pages
  allowRasterizeSmallest: boolean; // HARD default false — explicit opt-in only
  isMobile: boolean;
  canvasTrusted: boolean;
  verifyMaxPagesFullRes?: number;
}

export interface PdfImageCodecOps {
  decodeImage(
    format: 'jpeg' | 'png' | 'webp' | 'heic',
    bytes: Uint8Array,
    opts?: Partial<DecodeOptions>,
  ): Promise<DecodedImage>;
  encodeImage(pixels: PixelBuffer, opts: EncodeOptions): Promise<EncodedResult>;
  resize(
    pixels: PixelBuffer,
    width: number,
    height: number,
    opts: { linearRGB: boolean },
  ): Promise<PixelBuffer>;
  getMetric(): Promise<PerceptualMetric | null>;
}

export interface PdfEngineProgress {
  engineId: PdfEngineId;
  phase: 'preparing' | 'running' | 'gs-download' | 'encoding' | 'verifying';
  fraction: number; // 0..1 within engine
  page?: number;
  totalPages?: number;
  downloadedBytes?: number;
  downloadTotalBytes?: number;
  downloadCached?: boolean;
  bestBytes?: number;
}

export interface PdfEngineContext {
  originalBytes: Uint8Array;
  workingBytes: Uint8Array; // decrypted (and xref-recovered if needed), or lossless-cleaned seed
  analysis: PdfAnalysis;
  targetBand: TargetBand | null; // null when target.mode === 'none'
  options: PdfCompressOptions;
  codecs: PdfImageCodecOps;
  isCancelled: () => boolean;
  onProgress: (update: PdfEngineProgress) => void;
  abortSignal?: AbortSignal;
}

export interface PdfEngineAvailability {
  available: boolean;
  requiresDownload?: boolean;
  estimatedDownloadBytes?: number;
  skipReason?: PdfDiagnosticCode;
}

export interface PdfEngineStats {
  imagesProcessed?: number;
  imagesReplaced?: number;
  imagesDeduped?: number;
  smaskPairsHandled?: number;
  chosenDpi?: number;
  chosenJpegQ?: number;
  mrcPages?: number;
  elapsedMs: number;
}

export interface PdfEngineOutput {
  engineId: PdfEngineId;
  bytes: Uint8Array;
  warnings: PdfDiagnostic[];
  stats: PdfEngineStats;
  preservesTextLayer: boolean;
  preservesForms: boolean;
  preservesLinksAndBookmarks: boolean;
  droppedAttachments: boolean;
  rasterized: boolean;
}

export interface PdfEngine {
  readonly id: PdfEngineId;
  readonly order: 1 | 2 | 3 | 4 | 5;
  readonly requiresExplicitOptIn: boolean;
  readonly mayDownloadAssets: boolean;
  checkAvailability(ctx: PdfEngineContext): PdfEngineAvailability;
  run(ctx: PdfEngineContext): Promise<PdfEngineOutput | null>;
}

export interface PdfPageVerifyReport {
  pageIndex: number;
  passed: boolean;
  ssim2?: number;
  inkOverlap?: number;
  textSimilarity?: number;
  devanagariRecall?: number;
  shiftedPx?: number;
  blankOrBlack?: boolean;
  rejectionCodes: PdfDiagnosticCode[];
}

export interface PdfVerifyReport {
  passed: boolean;
  opensCleanly: boolean;
  pageCountMatches: boolean;
  pageSizesMatch: boolean;
  worstPageScore: number; // min effective score across pages (-inf..100)
  worstPageIndex: number;
  meanPageScore: number;
  textPassed: boolean;
  pages: PdfPageVerifyReport[];
  rejectionCodes: PdfDiagnosticCode[];
}

export interface PdfAttemptSummary {
  engineId: PdfEngineId;
  outputBytes: number;
  accepted: boolean;
  verified: boolean;
  worstPageScore?: number;
  skipOrRejectCodes: PdfDiagnosticCode[];
  stats: PdfEngineStats;
}

export interface PdfCompressResult {
  bytes: ArrayBuffer; // transferred from worker
  outputFilename: string;
  originalFilename: string;
  originalBytes: number;
  outputBytes: number;
  outcome: 'met-target' | 'over-target' | 'no-target-ok' | 'kept-original';
  gapBytes: number; // max(0, outputBytes - targetMaxBytes)
  chosenEngine: PdfEngineId | 'original';
  qualityBand: QualityBand;
  qualityScoreAvailable: boolean;
  worstPageScore?: number;
  worstPageIndex?: number;
  preservesTextLayer: boolean;
  preservesForms: boolean;
  preservesLinksAndBookmarks: boolean;
  droppedAttachments: boolean;
  rasterized: boolean;
  usedGhostscript: boolean;
  gsDownloadCached?: boolean;
  unlockedOutput: boolean;
  attempts: PdfAttemptSummary[];
  verify?: PdfVerifyReport;
  diagnostics: PdfDiagnostic[];
  elapsedMs: number;
}

export type PdfWorkerRequest =
  | {
      type: 'analyze';
      id: string;
      bytes: ArrayBuffer; // transferred copy
      filename: string;
      target: PdfTargetSpec;
      password?: string; // transient; never stored/logged
      isMobile: boolean;
      canvasTrusted: boolean;
    }
  | {
      type: 'compress';
      id: string;
      bytes: ArrayBuffer; // transferred copy
      filename: string;
      options: PdfCompressOptions;
      cachedAnalysis?: PdfAnalysis; // avoids double analyze when unchanged
    }
  | {
      type: 'render-pair';
      id: string;
      originalBytes: ArrayBuffer;
      compressedBytes: ArrayBuffer;
      pageIndex: number;
      maxSidePx: number;
      password?: string;
    };

export type PdfWorkerResponse =
  | {
      type: 'progress';
      id: string;
      stage: 'analyzing' | 'optimising' | 'gs-download' | 'verifying' | 'packaging';
      update: PdfEngineProgress;
    }
  | { type: 'analyze-result'; id: string; analysis: PdfAnalysis }
  | { type: 'compress-result'; id: string; result: PdfCompressResult } // transfer [result.bytes]
  | {
      type: 'render-pair-result';
      id: string;
      pageIndex: number;
      width: number;
      height: number;
      beforePng: ArrayBuffer;
      afterPng: ArrayBuffer;
    } // transfer both
  | {
      type: 'error';
      id: string;
      code: PdfErrorCode;
      detail?: string;
      suggestDesktopOrSplit?: boolean;
    };
