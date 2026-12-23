import type { ErrorCode } from '../types/index';
import type { PixelBuffer } from '../types/codecs';
import { MAX_INPUT_PIXELS, MAX_INPUT_SIDE } from './constants';

export class CodecError extends Error {
  readonly code: ErrorCode;

  constructor(code: ErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'CodecError';
    this.code = code;
  }
}

/**
 * Ensures we pass a tightly sized standalone ArrayBuffer (never a SharedArrayBuffer
 * or an oversized parent buffer with non-zero byteOffset).
 */
export function ensureExactArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  if (
    bytes.buffer instanceof ArrayBuffer &&
    bytes.byteOffset === 0 &&
    bytes.byteLength === bytes.buffer.byteLength
  ) {
    return bytes.buffer;
  }
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

/**
 * Returns a tightly packed Uint8Array view or copy (byteOffset === 0 when needed
 * by wasm adapters that read `data.buffer` directly).
 */
export function ensureTightUint8Array(data: Uint8Array | Uint8ClampedArray): Uint8Array {
  if (
    data instanceof Uint8Array &&
    data.buffer instanceof ArrayBuffer &&
    data.byteOffset === 0 &&
    data.byteLength === data.buffer.byteLength
  ) {
    return data;
  }
  const copy = new Uint8Array(data.byteLength);
  copy.set(data);
  return copy;
}

/**
 * Converts a PixelBuffer to an ImageData (or structural equivalent in Node/workers
 * where global ImageData is absent).
 */
export function toImageDataLike(pixels: PixelBuffer): ImageData {
  const expected = pixels.width * pixels.height * 4;
  if (pixels.data.byteLength !== expected) {
    throw new CodecError(
      'encode-failed',
      `Pixel buffer length ${pixels.data.byteLength} does not match ${pixels.width}x${pixels.height}x4 (${expected}).`,
    );
  }
  const clamped =
    pixels.data.buffer instanceof ArrayBuffer &&
    pixels.data.byteOffset === 0 &&
    pixels.data.byteLength === pixels.data.buffer.byteLength
      ? pixels.data
      : new Uint8ClampedArray(pixels.data);

  if (typeof globalThis.ImageData === 'function') {
    return new globalThis.ImageData(
      clamped as Uint8ClampedArray<ArrayBuffer>,
      pixels.width,
      pixels.height,
      { colorSpace: 'srgb' },
    );
  }
  return {
    data: clamped,
    width: pixels.width,
    height: pixels.height,
    colorSpace: 'srgb',
  } as ImageData;
}

/**
 * Normalizes decoded ImageData-like objects into a tight PixelBuffer copy.
 */
export function toPixelBuffer(imageData: {
  data: Uint8ClampedArray | Uint8Array;
  width: number;
  height: number;
}): PixelBuffer {
  const expected = imageData.width * imageData.height * 4;
  if (imageData.data.byteLength !== expected) {
    throw new CodecError(
      'decode-failed',
      `Decoded pixel length ${imageData.data.byteLength} does not match ${imageData.width}x${imageData.height}x4 (${expected}).`,
    );
  }
  const data = new Uint8ClampedArray(expected);
  data.set(imageData.data);
  return {
    data,
    width: imageData.width,
    height: imageData.height,
    colorSpace: 'srgb',
  };
}

export function hasAnyTransparency(pixels: PixelBuffer): boolean {
  const data = pixels.data;
  for (let i = 3; i < data.length; i += 4) {
    if ((data[i] ?? 255) < 255) {
      return true;
    }
  }
  return false;
}

export function assertWithinInputCap(
  width: number,
  height: number,
  maxInputPixels: number = MAX_INPUT_PIXELS,
): void {
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width <= 0 ||
    height <= 0
  ) {
    throw new CodecError('corrupt-file', `Invalid image dimensions: ${width}x${height}.`);
  }
  const pixelCap = Math.min(maxInputPixels, MAX_INPUT_PIXELS);
  if (width > MAX_INPUT_SIDE || height > MAX_INPUT_SIDE || width * height > pixelCap) {
    throw new CodecError(
      'exceeds-input-cap',
      `Image dimensions ${width}x${height} exceed input limit (${pixelCap} px, max side ${MAX_INPUT_SIDE} px).`,
    );
  }
}

export function clampInt(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, Math.round(value)));
}
