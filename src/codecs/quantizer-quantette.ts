import type { PixelBuffer, PngQuantizer, QuantizeResult } from '../types/codecs';
import { CodecError, clampInt } from './imagedata';
import { encodeIndexedPng } from './indexed-png';

interface QuantetteWasmExports extends WebAssembly.Exports {
  memory: WebAssembly.Memory;
  alloc(len: number): number;
  dealloc(ptr: number, len: number): void;
  quantize_rgba(
    rgbaPtr: number,
    width: number,
    height: number,
    maxColors: number,
    dither: number,
    outPalettePtr: number,
    outIndicesPtr: number,
  ): number;
  quantette_last_error(): number;
}

let wasmUrl = '/wasm/quantette.wasm';
let exportsPromise: Promise<QuantetteWasmExports> | null = null;

function isQuantetteExports(exports: WebAssembly.Exports): exports is QuantetteWasmExports {
  return (
    exports.memory instanceof WebAssembly.Memory &&
    typeof exports.alloc === 'function' &&
    typeof exports.dealloc === 'function' &&
    typeof exports.quantize_rgba === 'function' &&
    typeof exports.quantette_last_error === 'function'
  );
}

async function instantiateFromSource(
  source: BufferSource | WebAssembly.Module,
): Promise<QuantetteWasmExports> {
  const result =
    source instanceof WebAssembly.Module
      ? { instance: await WebAssembly.instantiate(source, {}) }
      : await WebAssembly.instantiate(source, {});
  const exports = result.instance.exports;
  if (!isQuantetteExports(exports)) {
    throw new CodecError('wasm-load-failed', 'quantette.wasm is missing expected C-ABI exports.');
  }
  return exports;
}

async function fetchAndInstantiate(url: string): Promise<QuantetteWasmExports> {
  if (typeof fetch !== 'function') {
    throw new CodecError('wasm-load-failed', 'fetch is unavailable; call initQuantetteFromBytes().');
  }
  const response = await fetch(url);
  if (!response.ok) {
    throw new CodecError(
      'wasm-load-failed',
      `Failed to fetch quantette.wasm from ${url} (HTTP ${response.status}).`,
    );
  }

  if (typeof WebAssembly.instantiateStreaming === 'function') {
    try {
      const streamed = await WebAssembly.instantiateStreaming(response.clone(), {});
      if (!isQuantetteExports(streamed.instance.exports)) {
        throw new CodecError(
          'wasm-load-failed',
          'quantette.wasm is missing expected C-ABI exports.',
        );
      }
      return streamed.instance.exports;
    } catch (err) {
      if (err instanceof CodecError) throw err;
      // Fall through to arrayBuffer instantiation when MIME type blocks streaming.
    }
  }

  const bytes = await response.arrayBuffer();
  return instantiateFromSource(bytes);
}

export function setQuantetteWasmUrl(url: string): void {
  if (url !== wasmUrl) {
    wasmUrl = url;
    exportsPromise = null;
  }
}

/**
 * Initializes `quantette.wasm` directly from bytes or a compiled `WebAssembly.Module`
 * (used by Node unit tests and `scripts/bench.ts`).
 */
export async function initQuantetteFromBytes(
  bytes: BufferSource | WebAssembly.Module,
): Promise<void> {
  const promise = instantiateFromSource(bytes);
  exportsPromise = promise;
  try {
    await promise;
  } catch (err) {
    exportsPromise = null;
    throw err;
  }
}

export function resetQuantetteForTests(): void {
  exportsPromise = null;
  wasmUrl = '/wasm/quantette.wasm';
}

async function getExports(): Promise<QuantetteWasmExports> {
  if (!exportsPromise) {
    exportsPromise = fetchAndInstantiate(wasmUrl).catch((err) => {
      exportsPromise = null;
      throw err;
    });
  }
  return exportsPromise;
}

const PALETTE_BUF_LEN = 256 * 4;
// Matches compiled `wasm/quantette-wasm/src/lib.rs` `MAX_PIXELS` cap.
const MAX_QUANTETTE_PIXELS = 48_000_000;

/**
 * OKLab k-means PNG quantizer backed by our zero-import `public/wasm/quantette.wasm`.
 */
export class QuantetteQuantizer implements PngQuantizer {
  readonly id = 'quantette' as const;

  async isAvailable(): Promise<boolean> {
    try {
      await getExports();
      return true;
    } catch {
      return false;
    }
  }

  async quantize(
    pixels: PixelBuffer,
    maxColors: number,
    dither: number = 0,
  ): Promise<QuantizeResult> {
    const start = performance.now();
    const { width, height, data } = pixels;
    const pixelCount = width * height;
    if (
      !Number.isInteger(width) ||
      !Number.isInteger(height) ||
      width <= 0 ||
      height <= 0 ||
      pixelCount > MAX_QUANTETTE_PIXELS
    ) {
      throw new CodecError(
        'exceeds-input-cap',
        `Invalid quantette dimensions: ${width}x${height}.`,
      );
    }
    const rgbaLen = pixelCount * 4;
    if (data.byteLength !== rgbaLen) {
      throw new CodecError(
        'encode-failed',
        `Pixel buffer length ${data.byteLength} does not match ${width}x${height}x4.`,
      );
    }

    const exports = await getExports();
    const clampedColors = clampInt(maxColors, 1, 256);
    const safeDither = Number.isFinite(dither) && dither > 0 ? Math.min(1, dither) : 0;

    let rgbaPtr = 0;
    let palettePtr = 0;
    let indicesPtr = 0;
    let paletteCopy: Uint8Array;
    let indicesCopy: Uint8Array;
    let colorCount: number;

    try {
      rgbaPtr = exports.alloc(rgbaLen) >>> 0;
      palettePtr = exports.alloc(PALETTE_BUF_LEN) >>> 0;
      indicesPtr = exports.alloc(pixelCount) >>> 0;
      if (rgbaPtr === 0 || palettePtr === 0 || indicesPtr === 0) {
        throw new CodecError('out-of-memory', 'Failed to allocate wasm buffers for quantette.');
      }

      new Uint8Array(exports.memory.buffer, rgbaPtr, rgbaLen).set(data);
      colorCount = exports.quantize_rgba(
        rgbaPtr,
        width,
        height,
        clampedColors,
        safeDither,
        palettePtr,
        indicesPtr,
      ) >>> 0;

      if (colorCount === 0 || colorCount > clampedColors || colorCount > 256) {
        const errCode = exports.quantette_last_error();
        throw new CodecError(
          'encode-failed',
          `quantette_rgba failed with code ${errCode} (colorCount=${colorCount}).`,
        );
      }

      // Re-read memory.buffer after wasm call in case linear memory grew.
      const mem = new Uint8Array(exports.memory.buffer);
      paletteCopy = mem.slice(palettePtr, palettePtr + colorCount * 4);
      indicesCopy = mem.slice(indicesPtr, indicesPtr + pixelCount);
    } finally {
      if (indicesPtr !== 0) exports.dealloc(indicesPtr, pixelCount);
      if (palettePtr !== 0) exports.dealloc(palettePtr, PALETTE_BUF_LEN);
      if (rgbaPtr !== 0) exports.dealloc(rgbaPtr, rgbaLen);
    }

    const bytes = encodeIndexedPng(width, height, paletteCopy, colorCount, indicesCopy);
    const elapsedMs = performance.now() - start;
    return {
      bytes,
      paletteSize: colorCount,
      elapsedMs,
    };
  }
}
