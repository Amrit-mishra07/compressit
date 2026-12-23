import type {
  MetricScoreOptions,
  MetricScoreResult,
  PerceptualMetric,
  PixelBuffer,
} from '../types/codecs';
import { CodecError } from './imagedata';

interface Ssimulacra2WasmExports extends WebAssembly.Exports {
  memory: WebAssembly.Memory;
  alloc(len: number): number;
  dealloc(ptr: number, len: number): void;
  ssimulacra2_score(refPtr: number, distPtr: number, width: number, height: number): number;
  ssimulacra2_last_error(): number;
}

const MIN_DIM = 8;
// Matches compiled `wasm/ssimulacra2-wasm/src/lib.rs` `MAX_PIXELS` cap.
const MAX_SSIM2_PIXELS = 48_000_000;
const DEFAULT_TILE_SIZE = 256;

let wasmUrl = '/wasm/ssimulacra2.wasm';
let exportsPromise: Promise<Ssimulacra2WasmExports> | null = null;

function isSsimulacra2Exports(exports: WebAssembly.Exports): exports is Ssimulacra2WasmExports {
  return (
    exports.memory instanceof WebAssembly.Memory &&
    typeof exports.alloc === 'function' &&
    typeof exports.dealloc === 'function' &&
    typeof exports.ssimulacra2_score === 'function' &&
    typeof exports.ssimulacra2_last_error === 'function'
  );
}

async function instantiateFromSource(
  source: BufferSource | WebAssembly.Module,
): Promise<Ssimulacra2WasmExports> {
  const result =
    source instanceof WebAssembly.Module
      ? { instance: await WebAssembly.instantiate(source, {}) }
      : await WebAssembly.instantiate(source, {});
  const exports = result.instance.exports;
  if (!isSsimulacra2Exports(exports)) {
    throw new CodecError(
      'wasm-load-failed',
      'ssimulacra2.wasm is missing expected C-ABI exports.',
    );
  }
  return exports;
}

async function fetchAndInstantiate(url: string): Promise<Ssimulacra2WasmExports> {
  if (typeof fetch !== 'function') {
    throw new CodecError(
      'wasm-load-failed',
      'fetch is unavailable; call initSsimulacra2FromBytes().',
    );
  }
  const response = await fetch(url);
  if (!response.ok) {
    throw new CodecError(
      'wasm-load-failed',
      `Failed to fetch ssimulacra2.wasm from ${url} (HTTP ${response.status}).`,
    );
  }

  if (typeof WebAssembly.instantiateStreaming === 'function') {
    try {
      const streamed = await WebAssembly.instantiateStreaming(response.clone(), {});
      if (!isSsimulacra2Exports(streamed.instance.exports)) {
        throw new CodecError(
          'wasm-load-failed',
          'ssimulacra2.wasm is missing expected C-ABI exports.',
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

export function setSsimulacra2WasmUrl(url: string): void {
  if (url !== wasmUrl) {
    wasmUrl = url;
    exportsPromise = null;
  }
}

/**
 * Initializes `ssimulacra2.wasm` directly from bytes or a compiled `WebAssembly.Module`
 * (used by Node unit tests and `scripts/bench.ts`).
 */
export async function initSsimulacra2FromBytes(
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

export function resetSsimulacra2ForTests(): void {
  exportsPromise = null;
  wasmUrl = '/wasm/ssimulacra2.wasm';
}

async function getExports(): Promise<Ssimulacra2WasmExports> {
  if (!exportsPromise) {
    exportsPromise = fetchAndInstantiate(wasmUrl).catch((err) => {
      exportsPromise = null;
      throw err;
    });
  }
  return exportsPromise;
}

function scoreBufferPair(
  exports: Ssimulacra2WasmExports,
  refData: Uint8Array | Uint8ClampedArray,
  distData: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
): number {
  const byteLen = width * height * 4;
  let refPtr = 0;
  let distPtr = 0;
  try {
    refPtr = exports.alloc(byteLen) >>> 0;
    distPtr = exports.alloc(byteLen) >>> 0;
    if (refPtr === 0 || distPtr === 0) {
      throw new CodecError('out-of-memory', 'Failed to allocate wasm buffers for ssimulacra2.');
    }

    new Uint8Array(exports.memory.buffer, refPtr, byteLen).set(refData);
    new Uint8Array(exports.memory.buffer, distPtr, byteLen).set(distData);
    const score = exports.ssimulacra2_score(refPtr, distPtr, width, height);
    if (!Number.isFinite(score)) {
      const errCode = exports.ssimulacra2_last_error();
      throw new CodecError('internal-error', `ssimulacra2_score failed with code ${errCode}.`);
    }
    return score;
  } finally {
    if (distPtr !== 0) exports.dealloc(distPtr, byteLen);
    if (refPtr !== 0) exports.dealloc(refPtr, byteLen);
  }
}

function buildSampleTiles(
  width: number,
  height: number,
  tileW: number,
  tileH: number,
  maxTiles: number,
): { x: number; y: number }[] {
  const maxX = Math.max(0, width - tileW);
  const maxY = Math.max(0, height - tileH);
  const midX = Math.floor(maxX / 2);
  const midY = Math.floor(maxY / 2);

  // Prioritized deterministic coordinates: center first, then four corners, then edge midpoints.
  const anchors: { x: number; y: number }[] = [
    { x: midX, y: midY },
    { x: 0, y: 0 },
    { x: maxX, y: 0 },
    { x: 0, y: maxY },
    { x: maxX, y: maxY },
    { x: midX, y: 0 },
    { x: midX, y: maxY },
    { x: 0, y: midY },
    { x: maxX, y: midY },
  ];

  if (maxTiles > anchors.length) {
    const grid = Math.ceil(Math.sqrt(maxTiles));
    for (let gy = 0; gy < grid; gy++) {
      const y = grid > 1 ? Math.round((gy / (grid - 1)) * maxY) : midY;
      for (let gx = 0; gx < grid; gx++) {
        const x = grid > 1 ? Math.round((gx / (grid - 1)) * maxX) : midX;
        anchors.push({ x, y });
      }
    }
  }

  const seen = new Set<string>();
  const unique: { x: number; y: number }[] = [];
  for (const pt of anchors) {
    const key = `${pt.x},${pt.y}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(pt);
    if (unique.length >= maxTiles) break;
  }
  return unique;
}

function extractTile(
  src: Uint8ClampedArray,
  srcWidth: number,
  x: number,
  y: number,
  tileW: number,
  tileH: number,
  dst: Uint8Array,
): void {
  const rowBytes = tileW * 4;
  for (let row = 0; row < tileH; row++) {
    const srcOffset = ((y + row) * srcWidth + x) * 4;
    dst.set(src.subarray(srcOffset, srcOffset + rowBytes), row * rowBytes);
  }
}

/**
 * SSIMULACRA2 perceptual metric backed by our zero-import `public/wasm/ssimulacra2.wasm`.
 * Supports deterministic sampled tile scoring (center + corners + grid) to honor
 * the anytime optimization budget on large images.
 */
export class Ssimulacra2Metric implements PerceptualMetric {
  readonly id = 'ssimulacra2' as const;

  async isAvailable(): Promise<boolean> {
    try {
      await getExports();
      return true;
    } catch {
      return false;
    }
  }

  async score(
    reference: PixelBuffer,
    distorted: PixelBuffer,
    opts?: MetricScoreOptions,
  ): Promise<MetricScoreResult> {
    if (reference.width !== distorted.width || reference.height !== distorted.height) {
      throw new CodecError(
        'internal-error',
        `SSIMULACRA2 dimension mismatch: ${reference.width}x${reference.height} vs ${distorted.width}x${distorted.height}.`,
      );
    }
    const { width, height } = reference;
    if (width < MIN_DIM || height < MIN_DIM) {
      throw new CodecError(
        'internal-error',
        `SSIMULACRA2 requires dimensions >= ${MIN_DIM}x${MIN_DIM}, got ${width}x${height}.`,
      );
    }
    const expectedLen = width * height * 4;
    if (reference.data.byteLength !== expectedLen || distorted.data.byteLength !== expectedLen) {
      throw new CodecError('internal-error', 'SSIMULACRA2 input buffer size mismatch.');
    }

    const exports = await getExports();
    const maxTiles =
      opts?.maxTiles !== undefined && Number.isFinite(opts.maxTiles) && opts.maxTiles >= 1
        ? Math.floor(opts.maxTiles)
        : undefined;
    const requestedTile =
      opts?.tileSize !== undefined && Number.isFinite(opts.tileSize) && opts.tileSize >= MIN_DIM
        ? Math.floor(opts.tileSize)
        : DEFAULT_TILE_SIZE;

    const shouldSample =
      maxTiles !== undefined && (width > requestedTile || height > requestedTile);

    if (!shouldSample) {
      if (width * height > MAX_SSIM2_PIXELS) {
        throw new CodecError(
          'exceeds-input-cap',
          `SSIMULACRA2 full-frame size ${width}x${height} exceeds ${MAX_SSIM2_PIXELS} px.`,
        );
      }
      const value = scoreBufferPair(exports, reference.data, distorted.data, width, height);
      return {
        score: value,
        sampled: false,
        tileCount: 1,
      };
    }

    const tileW = Math.min(requestedTile, width);
    const tileH = Math.min(requestedTile, height);
    const tiles = buildSampleTiles(width, height, tileW, tileH, maxTiles);
    const tileByteLen = tileW * tileH * 4;
    const refTile = new Uint8Array(tileByteLen);
    const distTile = new Uint8Array(tileByteLen);

    let sum = 0;
    for (const tile of tiles) {
      extractTile(reference.data, width, tile.x, tile.y, tileW, tileH, refTile);
      extractTile(distorted.data, width, tile.x, tile.y, tileW, tileH, distTile);
      sum += scoreBufferPair(exports, refTile, distTile, tileW, tileH);
    }

    return {
      score: sum / tiles.length,
      sampled: true,
      tileCount: tiles.length,
    };
  }
}
