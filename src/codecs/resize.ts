import initResizeWasm, {
  resize as wasmResize,
  type InitInput,
  type InitOutput,
} from '@jsquash/resize/lib/resize/pkg/squoosh_resize.js';
import type { CanvasProbeResult, PixelBuffer } from '../types/codecs';
import { MAX_INPUT_PIXELS } from './constants';
import {
  CodecError,
  assertWithinInputCap,
  ensureTightUint8Array,
  toImageDataLike,
  toPixelBuffer,
} from './imagedata';
import { isCanvasAllowed } from './privacy';

export type ResizeMethod = 'lanczos3' | 'mitchell' | 'catrom' | 'triangle';

// Matches `@jsquash/resize` internal enum ordering.
const METHOD_INDEX: Record<ResizeMethod, number> = {
  triangle: 0,
  catrom: 1,
  mitchell: 2,
  lanczos3: 3,
};

let resizeInitPromise: Promise<InitOutput> | null = null;

/**
 * Optional explicit initializer for Node/Vitest/bench environments.
 * In browsers/workers, `@jsquash/resize` auto-loads its `.wasm` relative to `import.meta.url`.
 */
export function initResize(moduleOrPath?: InitInput): Promise<InitOutput> {
  if (!resizeInitPromise || moduleOrPath !== undefined) {
    resizeInitPromise = initResizeWasm(moduleOrPath);
  }
  return resizeInitPromise;
}

export interface ResizeOptions {
  /** Use `true` for photos; `false` for text, line art, and signatures so thin strokes do not fade. */
  linearRGB: boolean;
  method?: ResizeMethod;
  premultiply?: boolean;
}

/**
 * Pure-wasm image resize backed by `@jsquash/resize`.
 * Safe in Node, Web Workers, and browsers with untrusted canvas / images > MAX_CANVAS_PIXELS.
 */
export async function resizePixels(
  pixels: PixelBuffer,
  width: number,
  height: number,
  opts: ResizeOptions,
): Promise<PixelBuffer> {
  assertWithinInputCap(pixels.width, pixels.height, MAX_INPUT_PIXELS);
  assertWithinInputCap(width, height, MAX_INPUT_PIXELS);

  if (width === pixels.width && height === pixels.height) {
    return {
      data: new Uint8ClampedArray(pixels.data),
      width,
      height,
      colorSpace: 'srgb',
    };
  }

  await initResize();
  const inputBytes = ensureTightUint8Array(pixels.data);
  const method = opts.method ?? 'lanczos3';
  const premultiply = opts.premultiply ?? true;
  const result = wasmResize(
    inputBytes,
    pixels.width,
    pixels.height,
    width,
    height,
    METHOD_INDEX[method],
    premultiply,
    opts.linearRGB,
  );

  const out = new Uint8ClampedArray(width * height * 4);
  out.set(result);
  return {
    data: out,
    width,
    height,
    colorSpace: 'srgb',
  };
}

type AnyCanvas = HTMLCanvasElement | OffscreenCanvas;
type Any2DContext = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

function createCanvas(width: number, height: number): AnyCanvas | null {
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

/**
 * Optional canvas resize path strictly gated by `isCanvasAllowed` on both source
 * and destination dimensions (`<= MAX_CANVAS_PIXELS` and trusted probe).
 * Always zeros canvas dimensions in `finally`.
 */
export function resizeWithTrustedCanvas(
  pixels: PixelBuffer,
  width: number,
  height: number,
  probe: CanvasProbeResult,
): PixelBuffer {
  if (!isCanvasAllowed(pixels.width, pixels.height, probe) || !isCanvasAllowed(width, height, probe)) {
    throw new CodecError(
      'exceeds-input-cap',
      `Canvas resize disallowed for ${pixels.width}x${pixels.height} -> ${width}x${height}.`,
    );
  }

  let srcCanvas: AnyCanvas | null = null;
  let dstCanvas: AnyCanvas | null = null;
  try {
    srcCanvas = createCanvas(pixels.width, pixels.height);
    dstCanvas = createCanvas(width, height);
    if (!srcCanvas || !dstCanvas) {
      throw new CodecError('encode-failed', 'Canvas API unavailable.');
    }
    const srcCtx = srcCanvas.getContext('2d') as Any2DContext | null;
    const dstCtx = dstCanvas.getContext('2d', { willReadFrequently: true }) as Any2DContext | null;
    if (!srcCtx || !dstCtx) {
      throw new CodecError('encode-failed', 'Could not create 2D canvas context.');
    }
    srcCtx.putImageData(toImageDataLike(pixels), 0, 0);
    dstCtx.imageSmoothingEnabled = true;
    dstCtx.imageSmoothingQuality = 'high';
    dstCtx.drawImage(srcCanvas as CanvasImageSource, 0, 0, width, height);
    return toPixelBuffer(dstCtx.getImageData(0, 0, width, height));
  } finally {
    if (srcCanvas) {
      srcCanvas.width = 0;
      srcCanvas.height = 0;
    }
    if (dstCanvas) {
      dstCanvas.width = 0;
      dstCanvas.height = 0;
    }
  }
}
