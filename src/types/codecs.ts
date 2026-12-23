import type { ChromaSubsampling, ImageOutputFormat } from './index';

/**
 * Pixel & dimension safety caps (shared contract across core, codecs, optimize, worker).
 * - Accepts real 48 MP / 50 MP smartphone photos (e.g. 8160x6144 = 50.1 MP).
 * - Pair with a compression-ratio bomb check in magic/header inspection.
 * - Canvas operations stay strictly bounded at MAX_CANVAS_PIXELS (4096x4096 = 16.7 MP);
 *   larger images decode/resize through wasm only and never allocate a canvas.
 */
export const MAX_INPUT_PIXELS = 64_000_000;
export const MAX_INPUT_SIDE = 16_384;
export const MAX_CANVAS_PIXELS = 16_777_216;

export interface PixelBuffer {
  data: Uint8ClampedArray; // length === width * height * 4 (RGBA 8-bit sRGB)
  width: number;
  height: number;
  colorSpace: 'srgb';
}

export interface CanvasProbeResult {
  trusted: boolean;
  checkedAt: number;
  reason?: 'pixel-mismatch' | 'canvas-unavailable';
}

export interface DecodeOptions {
  allowCanvas: boolean; // false when canvasProbe.trusted === false or > MAX_CANVAS_PIXELS
  maxInputPixels: number; // default MAX_INPUT_PIXELS (64_000_000)
}

export interface DecodedImage {
  pixels: PixelBuffer;
  decodedVia:
    | 'canvas'
    | 'wasm-jpeg'
    | 'wasm-webp'
    | 'wasm-png'
    | 'wasm-heic'
    | 'heic-to-csp'
    | 'native-heic';
  originalWidth: number;
  originalHeight: number;
  bitDepth: number;
  hadAlpha: boolean;
  exifOrientationApplied: boolean;
}

export interface JpegEncodeOptions {
  format: 'jpeg';
  quality: number; // 1..100
  chroma: ChromaSubsampling;
  progressive: false; // Stage 1 default: baseline sequential for portal compatibility
  grayscale?: boolean;
}

export interface WebpEncodeOptions {
  format: 'webp';
  quality: number; // 1..100
  lossless?: boolean;
}

export interface PngEncodeOptions {
  format: 'png';
  quantized?: boolean;
  colors?: number; // 2..256
  optimizeLossless?: boolean;
}

export type EncodeOptions = JpegEncodeOptions | WebpEncodeOptions | PngEncodeOptions;

export interface EncodedResult {
  bytes: Uint8Array;
  mime: string;
  format: ImageOutputFormat;
}

export interface ImageDecoder {
  readonly id: string;
  readonly supportedFormats: readonly ('jpeg' | 'png' | 'webp' | 'heic')[];
  decode(data: Uint8Array, options: DecodeOptions): Promise<DecodedImage>;
}

export interface ImageEncoder {
  readonly id: string;
  readonly format: ImageOutputFormat;
  encode(pixels: PixelBuffer, options: EncodeOptions): Promise<EncodedResult>;
}

export interface ImageCodec extends ImageDecoder, ImageEncoder {}

export interface QuantizeResult {
  bytes: Uint8Array; // PNG bytes (indexed or optimized RGBA)
  paletteSize: number;
  elapsedMs: number;
}

export interface PngQuantizer {
  readonly id: 'upng' | 'quantette';
  isAvailable(): Promise<boolean>;
  quantize(pixels: PixelBuffer, maxColors: number, dither?: number): Promise<QuantizeResult>;
}

export interface MetricScoreOptions {
  tileSize?: number; // e.g. 256
  maxTiles?: number; // sampled tiles for anytime budget
}

export interface MetricScoreResult {
  score: number; // SSIMULACRA2 score (-inf..100)
  sampled: boolean;
  tileCount: number;
}

export interface PerceptualMetric {
  readonly id: 'ssimulacra2';
  isAvailable(): Promise<boolean>;
  score(
    reference: PixelBuffer,
    distorted: PixelBuffer,
    opts?: MetricScoreOptions,
  ): Promise<MetricScoreResult>;
}
