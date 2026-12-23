import type { CanvasProbeResult, DecodedImage, PixelBuffer } from '../types/codecs';
import { MAX_INPUT_PIXELS } from './constants';
import {
  CodecError,
  assertWithinInputCap,
  ensureExactArrayBuffer,
  hasAnyTransparency,
  toPixelBuffer,
} from './imagedata';
import { detectCanvasNoise, isCanvasAllowed } from './privacy';

type HeicToCspModule = typeof import('heic-to/csp');

export interface HeicMainDecodeDeps {
  probe?: CanvasProbeResult;
  maxInputPixels?: number;
  loadHeicTo?: () => Promise<HeicToCspModule>;
  createBitmap?: (blob: Blob) => Promise<ImageBitmap>;
}

let heicToModulePromise: Promise<HeicToCspModule> | null = null;

function defaultLoadHeicTo(): Promise<HeicToCspModule> {
  if (!heicToModulePromise) {
    // STRICT CSP: import ONLY `heic-to/csp` (zero `new Function`, zero `eval`).
    // Never import default `heic-to` or `heic-to/next`.
    // Kept in `heic-main.ts` so the Web Worker bundle never pulls in the 3.22 MB chunk.
    heicToModulePromise = import('heic-to/csp');
  }
  return heicToModulePromise;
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
  decodedVia: 'native-heic' | 'heic-to-csp',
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
      decodedVia,
      originalWidth: pixels.width,
      originalHeight: pixels.height,
      bitDepth: 8,
      hadAlpha: hasAnyTransparency(pixels),
      // Both native createImageBitmap (Safari 17+) and libheif display() apply HEIC irot orientation.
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
 * Decodes HEIC/HEIF on the browser main thread while strictly obeying CSP:
 * 1. Tries native `createImageBitmap(blob)` (Safari 17+, returns null on Chrome/Firefox).
 * 2. Lazily loads `heic-to/csp` (zero `new Function`, zero `eval`) and decodes with
 *    `{ blob, type: 'bitmap' }` so `heic-to` never touches `<canvas>`.
 * 3. Reads RGBA pixels back only if `isCanvasAllowed` passes, always zeroing canvas in `finally`.
 *
 * Import from `src/codecs/heic-main.ts` ONLY in main-thread UI code — never from a worker.
 */
export async function decodeHeicOnMainThread(
  bytes: Uint8Array,
  mime: string = 'image/heic',
  deps: HeicMainDecodeDeps = {},
): Promise<DecodedImage> {
  if (bytes.byteLength === 0) {
    throw new CodecError('zero-byte', 'HEIC input is empty.');
  }
  const maxInputPixels = deps.maxInputPixels ?? MAX_INPUT_PIXELS;
  const probe = deps.probe ?? detectCanvasNoise();
  const blob = new Blob([ensureExactArrayBuffer(bytes)], { type: mime || 'image/heic' });

  const nativeBitmap = await tryNativeBitmapDecode(blob, deps.createBitmap);
  if (nativeBitmap) {
    return bitmapToDecodedImage(nativeBitmap, 'native-heic', probe, maxInputPixels);
  }

  // `heic-to/csp` uses a Blob Worker internally and requires a browser environment.
  if (!deps.loadHeicTo && typeof document === 'undefined') {
    throw new CodecError(
      'unsupported-format',
      'HEIC decoding via heic-to/csp is only available on the browser main thread.',
    );
  }

  let bitmap: ImageBitmap;
  try {
    const mod = await (deps.loadHeicTo ?? defaultLoadHeicTo)();
    bitmap = await mod.heicTo({ blob, type: 'bitmap' });
  } catch (err) {
    if (err instanceof CodecError) throw err;
    throw new CodecError('decode-failed', 'HEIC decode via heic-to/csp failed.', { cause: err });
  }

  return bitmapToDecodedImage(bitmap, 'heic-to-csp', probe, maxInputPixels);
}
