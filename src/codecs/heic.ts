import type {
  CanvasProbeResult,
  DecodeOptions,
  DecodedImage,
  ImageDecoder,
  PixelBuffer,
} from '../types/codecs';
import {
  CodecError,
  assertWithinInputCap,
  ensureExactArrayBuffer,
  hasAnyTransparency,
  toPixelBuffer,
} from './imagedata';
import { isCanvasAllowed } from './privacy';

/**
 * Worker-safe dependency overrides for `HeicDecoder`.
 * Note: `heic-to/csp` is intentionally NOT imported here — import `decodeHeicOnMainThread`
 * from `./heic-main` on the main thread so Vite does not duplicate the 3.22 MB chunk
 * inside the Web Worker bundle.
 */
export interface HeicDecodeDeps {
  probe?: CanvasProbeResult;
  createBitmap?: (blob: Blob) => Promise<ImageBitmap>;
  decodeFallback?: (bytes: Uint8Array, mime: string, options: DecodeOptions) => Promise<DecodedImage>;
}

type AnyCanvas = HTMLCanvasElement | OffscreenCanvas;
type Any2DContext = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

function createReadbackCanvas(width: number, height: number): AnyCanvas | null {
  if (typeof OffscreenCanvas === 'function') {
    return new OffscreenCanvas(width, height);
  }
  if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    return canvas;
  }
  return null;
}

async function tryNativeBitmapDecode(
  blob: Blob,
  createBitmap?: (blob: Blob) => Promise<ImageBitmap>,
): Promise<ImageBitmap | null> {
  const fn =
    createBitmap ??
    (typeof globalThis.createImageBitmap === 'function'
      ? (b: Blob) => globalThis.createImageBitmap(b)
      : null);
  if (!fn) return null;
  try {
    return await fn(blob);
  } catch {
    return null;
  }
}

function bitmapToDecodedImage(
  bitmap: ImageBitmap,
  probe: CanvasProbeResult,
  maxInputPixels: number,
): DecodedImage {
  let canvas: AnyCanvas | null = null;
  try {
    assertWithinInputCap(bitmap.width, bitmap.height, maxInputPixels);
    if (!isCanvasAllowed(bitmap.width, bitmap.height, probe)) {
      throw new CodecError(
        'decode-failed',
        probe.trusted
          ? `HEIC dimensions ${bitmap.width}x${bitmap.height} exceed safe canvas pixel cap.`
          : 'HEIC bitmap readback blocked because browser canvas privacy noise was detected.',
      );
    }

    canvas = createReadbackCanvas(bitmap.width, bitmap.height);
    if (!canvas) {
      throw new CodecError('decode-failed', 'No canvas API available to read decoded HEIC bitmap.');
    }
    const ctx = canvas.getContext('2d', { willReadFrequently: true }) as Any2DContext | null;
    if (!ctx) {
      throw new CodecError('decode-failed', 'Could not create 2D context for HEIC bitmap readback.');
    }

    ctx.drawImage(bitmap, 0, 0);
    const imageData = ctx.getImageData(0, 0, bitmap.width, bitmap.height);
    const pixels: PixelBuffer = toPixelBuffer(imageData);

    return {
      pixels,
      decodedVia: 'native-heic',
      originalWidth: pixels.width,
      originalHeight: pixels.height,
      bitDepth: 8,
      hadAlpha: hasAnyTransparency(pixels),
      exifOrientationApplied: true,
    };
  } finally {
    if (canvas) {
      canvas.width = 0;
      canvas.height = 0;
    }
    if (typeof bitmap.close === 'function') {
      bitmap.close();
    }
  }
}

/**
 * Worker-safe `ImageDecoder` adapter for HEIC/HEIF.
 * Tries native `createImageBitmap` when canvas readback is allowed; otherwise delegates
 * to `deps.decodeFallback` if injected, or throws a structured error instructing callers
 * to run `decodeHeicOnMainThread()` from `src/codecs/heic-main.ts` and pass `predecoded`.
 */
export class HeicDecoder implements ImageDecoder {
  readonly id = 'heic-csp';
  readonly supportedFormats = ['heic'] as const;
  private readonly deps: HeicDecodeDeps;

  constructor(deps: HeicDecodeDeps = {}) {
    this.deps = deps;
  }

  async decode(data: Uint8Array, options: DecodeOptions): Promise<DecodedImage> {
    if (data.byteLength === 0) {
      throw new CodecError('zero-byte', 'HEIC input is empty.');
    }
    if (!options.allowCanvas) {
      throw new CodecError(
        'decode-failed',
        'HEIC bitmap decoding requires trusted canvas readback within MAX_CANVAS_PIXELS.',
      );
    }

    const probe: CanvasProbeResult = this.deps.probe ?? {
      trusted: options.allowCanvas,
      checkedAt: Date.now(),
    };

    const blob = new Blob([ensureExactArrayBuffer(data)], { type: 'image/heic' });
    const nativeBitmap = await tryNativeBitmapDecode(blob, this.deps.createBitmap);
    if (nativeBitmap) {
      return bitmapToDecodedImage(nativeBitmap, probe, options.maxInputPixels);
    }

    if (this.deps.decodeFallback) {
      return this.deps.decodeFallback(data, 'image/heic', options);
    }

    throw new CodecError(
      'decode-failed',
      'HEIC requires main-thread predecode via decodeHeicOnMainThread() and passing predecoded to the worker.',
    );
  }
}
