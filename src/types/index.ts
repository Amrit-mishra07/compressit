export type AssetKind = 'image' | 'pdf';
export type ImageOutputFormat = 'jpeg' | 'png' | 'webp';
export type SupportedFormat = ImageOutputFormat | 'pdf'; // Stage 2 seam
export type DetectedFormat =
  | ImageOutputFormat
  | 'heic'
  | 'apng'
  | 'webp-anim'
  | 'gif'
  | 'bmp'
  | 'tiff'
  | 'pdf'
  | 'unknown';
export type DocKind = 'photo' | 'signature' | 'thumb' | 'declaration' | 'document' | 'other';
export type ContentClass = 'photo' | 'document' | 'signature' | 'screenshot' | 'flat-graphic';
export type QualityPresetId = 'smallest' | 'balanced' | 'sharpest';
export type ChromaSubsampling = '4:2:0' | '4:4:4';
export type FitMode = 'crop' | 'pad' | 'contain' | 'stretch';
export type MetadataMode = 'strip-all' | 'keep-orientation' | 'lossless-strip-keep-orientation';
export type ColorSpaceKind = 'srgb' | 'display-p3' | 'cmyk' | 'icc-other' | 'unknown';
export type DiagnosticSeverity = 'info' | 'warn' | 'error';

export const QUALITY_PRESET_SSIM2: Record<QualityPresetId, number> = {
  smallest: 50,
  balanced: 70,
  sharpest: 85,
};

export interface FormRule {
  minBytes?: number;
  maxBytes: number;
  widthPx?: number;
  heightPx?: number;
  formats: SupportedFormat[];
  dpi?: number;
  grayscale?: boolean;
  background?: string; // hex e.g. '#FFFFFF'
  filenamePattern?: string; // regex source string
  sourceUrl?: string;
  verifiedOn?: string; // ISO YYYY-MM-DD
}

export interface PresetRule extends FormRule {
  id: string;
  group: string;
  labelKey: string; // key in src/i18n/en.ts
  docKind: DocKind;
  allowBinarize: boolean; // HARD false for 'thumb' and 'photo'
  minKbOriginal?: number;
  maxKbOriginal: number;
}

export type DiagnosticCode =
  | 'format-mismatch'
  | 'format-unsupported'
  | 'format-not-allowed'
  | 'animated-apng'
  | 'animated-webp'
  | 'cmyk-jpeg'
  | 'png-16bit'
  | 'progressive-jpeg'
  | 'exif-rotated'
  | 'wide-gamut-icc'
  | 'icc-conversion-approx'
  | 'has-transparency'
  | 'transparent-white-fill'
  | 'risky-filename'
  | 'filename-pattern-mismatch'
  | 'filename-ascii-renamed'
  | 'pdf-locked'
  | 'pdf-encrypted-notice'
  | 'pdf-stage2-notice'
  | 'zero-byte'
  | 'truncated-file'
  | 'corrupt-header'
  | 'exceeds-input-cap'
  | 'exceeds-canvas-cap'
  | 'upscale-warning'
  | 'aspect-crop-required'
  | 'thumb-binarize-blocked'
  | 'rule-kb-window-conflict'
  | 'rule-dimension-order-ambiguous'
  | 'size-below-min'
  | 'size-above-max'
  | 'dimension-mismatch'
  | 'dpi-written'
  | 'dpi-unsupported-webp'
  | 'canvas-noise-detected'
  | 'heic-fallback-used'
  | 'android-cloud-hint'
  | 'cloud-file-hint'
  | 'batch-limit-exceeded'
  | 'com-padding-applied'
  | 'already-fits-stripped'
  | 'larger-original-kept'
  | 'format-conversion-larger'
  | 'baseline-used';

export interface Diagnostic {
  code: DiagnosticCode;
  severity: DiagnosticSeverity;
  params?: Record<string, string | number | boolean>;
}

export interface ParsedRuleResult {
  rule: Partial<FormRule> & { minKb?: number; maxKb?: number };
  matchedClauses: string[];
  warnings: Diagnostic[];
  kbWindowConflict: boolean;
  unparsedHints: string[];
}

export interface FilenameCheckResult {
  original: string;
  safeAscii: string;
  isRisky: boolean;
  reasons: (
    | 'spaces'
    | 'non-ascii'
    | 'special-chars'
    | 'double-ext'
    | 'too-long'
    | 'leading-dot'
    | 'pattern-mismatch'
    | 'ext-mismatch'
  )[];
}

export interface PdfCheckSummary {
  // Stage 2 seam
  encrypted: boolean;
  pdfVersion?: string;
  estimatedPages?: number;
}

export interface FileCheckReport {
  detectedFormat: DetectedFormat;
  declaredExtension: string;
  declaredMime: string;
  sizeBytes: number;
  width?: number;
  height?: number;
  headerWidth?: number;
  headerHeight?: number;
  dpi?: { x: number; y: number };
  colorSpace: ColorSpaceKind;
  bitDepth?: number;
  isProgressive?: boolean;
  isAnimated?: boolean;
  hasTransparency?: boolean;
  exifOrientation: number; // 1..8
  isTruncated: boolean;
  isCorrupt: boolean;
  filename: FilenameCheckResult;
  pdf?: PdfCheckSummary;
  diagnostics: Diagnostic[];
  passesRule?: boolean;
}

export interface CropRect {
  x: number;
  y: number;
  width: number;
  height: number;
} // source px

export interface ResizeSpec {
  mode: 'none' | 'px' | 'cm-dpi';
  widthPx?: number;
  heightPx?: number;
  widthCm?: number;
  heightCm?: number;
  dpi?: number;
  fit: FitMode;
}

export interface SignatureCleanupOptions {
  enabled: boolean;
  flattenLighting: boolean;
  sauvolaWindow?: number; // odd px, default auto
  sauvolaK?: number; // default 0.25
  minSpeckArea?: number; // px^2
  deskew: boolean;
  cropToInk: boolean;
  marginPx: number;
}

export interface ContentClassification {
  kind: ContentClass;
  confidence: number; // 0..1
  features: {
    edgeDensity: number;
    uniqueColorRatio: number;
    whiteRatio: number;
    bimodality: number;
    strokeDensity: number;
  };
}

export interface ProcessOptions {
  rule?: FormRule;
  sourceRuleName?: string;
  docKind?: DocKind;
  allowBinarize?: boolean; // enforced false when docKind === 'thumb' | 'photo'
  outputFormat: ImageOutputFormat;
  qualityPreset: QualityPresetId;
  makeItUnder: boolean;
  budgetMs?: number; // default 3000
  resize: ResizeSpec;
  crop?: CropRect; // explicit user crop; never silent centre-crop
  grayscale?: boolean;
  background: string; // default '#FFFFFF'
  metadataMode: MetadataMode;
  cleanup?: SignatureCleanupOptions;
  safeAsciiFilename: boolean;
  preferredQuantizer?: 'auto' | 'upng' | 'quantette';
}

export interface CandidateSummary {
  label: 'baseline' | 'joint';
  format: ImageOutputFormat;
  width: number;
  height: number;
  quality: number;
  chroma?: ChromaSubsampling;
  grayscale: boolean;
  bytes: number;
  ssim2?: number;
  inkOverlap?: number;
  quantizer?: 'upng' | 'quantette';
  paddedBytes?: number;
  scaled?: boolean;
  isQualityOnlyBaseline?: boolean;
}

export type QualityBand =
  | 'lossless'
  | 'looks-identical'
  | 'very-close'
  | 'visibly-softer'
  | 'heavily-compressed';

export interface ProcessResult {
  bytes: ArrayBuffer;
  mime: string;
  extension: string;
  outputFilename: string;
  originalFilename: string;
  originalBytes: number;
  outputBytes: number;
  width: number;
  height: number;
  dpi?: number;
  format: ImageOutputFormat;
  contentClass: ContentClassification;
  chosen: CandidateSummary;
  baseline?: CandidateSummary;
  ssim2?: number;
  inkOverlap?: number;
  qualityBand: QualityBand;
  qualityScoreAvailable: boolean;
  usedWasmFallback: boolean;
  paddedComBytes: number;
  elapsedMs: number;
  diagnostics: Diagnostic[];
  passesRule?: boolean;
  losslessStripOnly?: boolean;
}

export type ErrorCode =
  | 'zero-byte'
  | 'corrupt-file'
  | 'truncated-file'
  | 'unsupported-format'
  | 'exceeds-input-cap'
  | 'decode-failed'
  | 'encode-failed'
  | 'wasm-load-failed'
  | 'android-cloud-read'
  | 'out-of-memory'
  | 'impossible-rule'
  | 'cancelled'
  | 'internal-error';
