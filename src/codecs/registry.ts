import type { ImageOutputFormat } from '../types/index';
import type {
  CanvasProbeResult,
  DecodeOptions,
  DecodedImage,
  EncodeOptions,
  EncodedResult,
  ImageDecoder,
  ImageEncoder,
  PerceptualMetric,
  PixelBuffer,
  PngQuantizer,
} from '../types/codecs';
import { MAX_INPUT_PIXELS } from './constants';
import { CodecError } from './imagedata';
import { MozJpegCodec } from './jpeg';
import { WebpCodec } from './webp';
import { PngCodec } from './png';
import { HeicDecoder, type HeicDecodeDeps } from './heic';
import { UpngQuantizer } from './quantizer-upng';
import { QuantetteQuantizer } from './quantizer-quantette';
import { Ssimulacra2Metric } from './metric-ssimulacra2';
import { detectCanvasNoise } from './privacy';
import { resizePixels, type ResizeOptions } from './resize';

export type InputDecodeFormat = 'jpeg' | 'png' | 'webp' | 'heic';

let cachedProbe: CanvasProbeResult | null = null;

export function getCachedCanvasProbe(): CanvasProbeResult {
  if (!cachedProbe) {
    cachedProbe = detectCanvasNoise();
  }
  return cachedProbe;
}

export function resetCanvasProbeCache(): void {
  cachedProbe = null;
}

export interface CodecRegistryOptions {
  heicDeps?: HeicDecodeDeps;
  canvasProbe?: CanvasProbeResult;
}

/**
 * Unified codec, quantizer, metric, and resize registry.
 * Enforces `MAX_INPUT_PIXELS` and canvas privacy probe across every decode call,
 * and exposes `quantette` / `ssimulacra2` only when their wasm module loads cleanly.
 */
export class CodecRegistry {
  readonly jpeg: MozJpegCodec;
  readonly webp: WebpCodec;
  readonly png: PngCodec;
  readonly heic: HeicDecoder;
  readonly upngQuantizer: UpngQuantizer;
  readonly quantetteQuantizer: QuantetteQuantizer;
  readonly ssimulacra2Metric: Ssimulacra2Metric;

  private readonly decoders: Record<InputDecodeFormat, ImageDecoder>;
  private readonly encoders: Record<ImageOutputFormat, ImageEncoder>;
  private readonly fixedProbe?: CanvasProbeResult;

  constructor(options: CodecRegistryOptions = {}) {
    this.jpeg = new MozJpegCodec();
    this.webp = new WebpCodec();
    this.png = new PngCodec();
    this.heic = new HeicDecoder(options.heicDeps);
    this.upngQuantizer = new UpngQuantizer();
    this.quantetteQuantizer = new QuantetteQuantizer();
    this.ssimulacra2Metric = new Ssimulacra2Metric();
    this.fixedProbe = options.canvasProbe;

    this.decoders = {
      jpeg: this.jpeg,
      png: this.png,
      webp: this.webp,
      heic: this.heic,
    };
    this.encoders = {
      jpeg: this.jpeg,
      png: this.png,
      webp: this.webp,
    };
  }

  probeCanvas(): CanvasProbeResult {
    return this.fixedProbe ?? getCachedCanvasProbe();
  }

  getDecoder(format: InputDecodeFormat): ImageDecoder {
    return this.decoders[format];
  }

  getEncoder(format: ImageOutputFormat): ImageEncoder {
    return this.encoders[format];
  }

  async decodeImage(
    format: InputDecodeFormat,
    bytes: Uint8Array,
    overrides: Partial<DecodeOptions> = {},
  ): Promise<DecodedImage> {
    const decoder = this.decoders[format];
    if (!decoder) {
      throw new CodecError('unsupported-format', `Unsupported decode format: ${format}.`);
    }
    const probe = this.probeCanvas();
    const options: DecodeOptions = {
      allowCanvas: overrides.allowCanvas ?? probe.trusted,
      maxInputPixels: Math.min(
        overrides.maxInputPixels ?? MAX_INPUT_PIXELS,
        MAX_INPUT_PIXELS,
      ),
    };
    return decoder.decode(bytes, options);
  }

  async encodeImage(pixels: PixelBuffer, options: EncodeOptions): Promise<EncodedResult> {
    const encoder = this.encoders[options.format];
    if (!encoder) {
      throw new CodecError('encode-failed', `Unsupported encode format: ${options.format}.`);
    }
    return encoder.encode(pixels, options);
  }

  async getQuantizers(): Promise<PngQuantizer[]> {
    const list: PngQuantizer[] = [this.upngQuantizer];
    if (await this.quantetteQuantizer.isAvailable()) {
      list.push(this.quantetteQuantizer);
    }
    return list;
  }

  async getPreferredQuantizer(
    preferred: 'auto' | 'upng' | 'quantette' = 'auto',
  ): Promise<PngQuantizer> {
    if (preferred === 'upng') {
      return this.upngQuantizer;
    }
    if (await this.quantetteQuantizer.isAvailable()) {
      return this.quantetteQuantizer;
    }
    return this.upngQuantizer;
  }

  async getMetric(): Promise<PerceptualMetric | null> {
    if (await this.ssimulacra2Metric.isAvailable()) {
      return this.ssimulacra2Metric;
    }
    return null;
  }

  resize(
    pixels: PixelBuffer,
    width: number,
    height: number,
    opts: ResizeOptions,
  ): Promise<PixelBuffer> {
    return resizePixels(pixels, width, height, opts);
  }
}

export function createCodecRegistry(options?: CodecRegistryOptions): CodecRegistry {
  return new CodecRegistry(options);
}
