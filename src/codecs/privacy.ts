import type { CanvasProbeResult } from '../types/codecs';
import { MAX_CANVAS_PIXELS, MAX_INPUT_SIDE } from './constants';

const PROBE_SIZE = 16;

// 4x4 grid of solid opaque RGB squares (4x4 px each = 16x16 total).
// Solid integer-aligned rects avoid anti-aliasing / GPU rounding differences
// while reliably catching anti-fingerprinting canvas noise.
const PROBE_COLORS: readonly (readonly [number, number, number])[] = [
  [0, 0, 0],
  [255, 255, 255],
  [255, 0, 0],
  [0, 255, 0],
  [0, 0, 255],
  [255, 255, 0],
  [255, 0, 255],
  [0, 255, 255],
  [17, 85, 170],
  [203, 13, 97],
  [64, 192, 128],
  [128, 64, 192],
  [35, 72, 214],
  [15, 122, 85],
  [154, 91, 0],
  [20, 33, 61],
];

type AnyCanvas = HTMLCanvasElement | OffscreenCanvas;
type Any2DContext = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

function createProbeCanvas(width: number, height: number): AnyCanvas | null {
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

function get2DContext(canvas: AnyCanvas): Any2DContext | null {
  return canvas.getContext('2d', { willReadFrequently: true }) as Any2DContext | null;
}

function releaseCanvas(canvas: AnyCanvas): void {
  canvas.width = 0;
  canvas.height = 0;
}

/**
 * Draws a deterministic high-contrast 16x16 pattern and reads pixels back via
 * `getImageData` with zero tolerance to detect privacy-browser canvas noise.
 * Always zeros `canvas.width = 0; canvas.height = 0` in `finally`.
 */
export function detectCanvasNoise(): CanvasProbeResult {
  const checkedAt = Date.now();
  let canvas: AnyCanvas | null = null;
  try {
    canvas = createProbeCanvas(PROBE_SIZE, PROBE_SIZE);
    if (!canvas) {
      return { trusted: false, checkedAt, reason: 'canvas-unavailable' };
    }
    const ctx = get2DContext(canvas);
    if (!ctx) {
      return { trusted: false, checkedAt, reason: 'canvas-unavailable' };
    }

    for (let gy = 0; gy < 4; gy++) {
      for (let gx = 0; gx < 4; gx++) {
        const color = PROBE_COLORS[gy * 4 + gx];
        if (!color) continue;
        ctx.fillStyle = `rgb(${color[0]}, ${color[1]}, ${color[2]})`;
        ctx.fillRect(gx * 4, gy * 4, 4, 4);
      }
    }

    const imageData = ctx.getImageData(0, 0, PROBE_SIZE, PROBE_SIZE);
    const data = imageData.data;
    if (data.length !== PROBE_SIZE * PROBE_SIZE * 4) {
      return { trusted: false, checkedAt, reason: 'pixel-mismatch' };
    }

    for (let y = 0; y < PROBE_SIZE; y++) {
      const gy = y >> 2;
      for (let x = 0; x < PROBE_SIZE; x++) {
        const gx = x >> 2;
        const expected = PROBE_COLORS[gy * 4 + gx];
        if (!expected) continue;
        const idx = (y * PROBE_SIZE + x) * 4;
        if (
          data[idx] !== expected[0] ||
          data[idx + 1] !== expected[1] ||
          data[idx + 2] !== expected[2] ||
          data[idx + 3] !== 255
        ) {
          return { trusted: false, checkedAt, reason: 'pixel-mismatch' };
        }
      }
    }

    return { trusted: true, checkedAt };
  } catch {
    return { trusted: false, checkedAt, reason: 'canvas-unavailable' };
  } finally {
    if (canvas) {
      releaseCanvas(canvas);
    }
  }
}

export function isCanvasAllowed(
  width: number,
  height: number,
  probe: CanvasProbeResult,
): boolean {
  if (!probe.trusted) return false;
  if (!Number.isInteger(width) || !Number.isInteger(height)) return false;
  if (width <= 0 || height <= 0) return false;
  if (width > MAX_INPUT_SIDE || height > MAX_INPUT_SIDE) return false;
  return width * height <= MAX_CANVAS_PIXELS;
}
