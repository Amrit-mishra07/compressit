import type { PixelBuffer } from '../types/codecs.ts';
import type { CropRect, DocKind, SignatureCleanupOptions } from '../types/index.ts';

export interface SignatureCleanupMeta {
  docKind?: DocKind;
  allowBinarize: boolean;
}

export interface SignatureCleanupResult {
  blocked: boolean;
  reason?: 'thumb-binarize-blocked';
  pixels: PixelBuffer;
  inkRatio: number;
  deskewAngleDeg: number;
  specksRemoved: number;
  cropRect?: CropRect;
}

function toGrayscaleLuma(pixels: PixelBuffer): Uint8Array {
  const { width, height, data } = pixels;
  const count = width * height;
  const gray = new Uint8Array(count);
  for (let i = 0; i < count; i++) {
    const si = i * 4;
    const r = data[si] ?? 0;
    const g = data[si + 1] ?? 0;
    const b = data[si + 2] ?? 0;
    gray[i] = Math.round(0.2126 * r + 0.7152 * g + 0.0722 * b);
  }
  return gray;
}

/**
 * Estimates uneven paper illumination via tiled upper-percentile brightness
 * with bilinear interpolation between tile centers (prevents dark ink haloing).
 */
function flattenUnevenLighting(gray: Uint8Array, width: number, height: number): Uint8Array {
  const tileSize = Math.max(16, Math.min(96, Math.round(Math.min(width, height) / 6)));
  const cols = Math.max(1, Math.ceil(width / tileSize));
  const rows = Math.max(1, Math.ceil(height / tileSize));
  const grid = new Float64Array(cols * rows);
  const hist = new Uint32Array(256);

  for (let ty = 0; ty < rows; ty++) {
    const y0 = ty * tileSize;
    const y1 = Math.min(height, y0 + tileSize);
    for (let tx = 0; tx < cols; tx++) {
      const x0 = tx * tileSize;
      const x1 = Math.min(width, x0 + tileSize);
      hist.fill(0);
      let count = 0;
      for (let y = y0; y < y1; y++) {
        const rowOff = y * width;
        for (let x = x0; x < x1; x++) {
          const v = gray[rowOff + x] ?? 255;
          hist[v] = (hist[v] ?? 0) + 1;
          count++;
        }
      }
      // 85th percentile picks paper illumination even when ink fills a tile.
      const targetRank = Math.max(1, Math.floor(count * 0.85));
      let acc = 0;
      let bgVal = 255;
      for (let v = 0; v < 256; v++) {
        acc += hist[v] ?? 0;
        if (acc >= targetRank) {
          bgVal = v;
          break;
        }
      }
      grid[ty * cols + tx] = Math.max(24, bgVal);
    }
  }

  // Smooth tile grid lightly with 3x3 average so sharp shadow transitions blend smoothly.
  const smoothed = new Float64Array(cols * rows);
  for (let ty = 0; ty < rows; ty++) {
    for (let tx = 0; tx < cols; tx++) {
      let sum = 0;
      let cnt = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const ny = ty + dy;
        if (ny < 0 || ny >= rows) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const nx = tx + dx;
          if (nx < 0 || nx >= cols) continue;
          sum += grid[ny * cols + nx] ?? 255;
          cnt++;
        }
      }
      smoothed[ty * cols + tx] = cnt > 0 ? sum / cnt : 255;
    }
  }

  const out = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    const gy = (y + 0.5) / tileSize - 0.5;
    const ty0 = Math.max(0, Math.min(rows - 1, Math.floor(gy)));
    const ty1 = Math.max(0, Math.min(rows - 1, ty0 + 1));
    const fy = Math.max(0, Math.min(1, gy - ty0));
    const rowOff = y * width;

    for (let x = 0; x < width; x++) {
      const gx = (x + 0.5) / tileSize - 0.5;
      const tx0 = Math.max(0, Math.min(cols - 1, Math.floor(gx)));
      const tx1 = Math.max(0, Math.min(cols - 1, tx0 + 1));
      const fx = Math.max(0, Math.min(1, gx - tx0));

      const v00 = smoothed[ty0 * cols + tx0] ?? 255;
      const v10 = smoothed[ty0 * cols + tx1] ?? 255;
      const v01 = smoothed[ty1 * cols + tx0] ?? 255;
      const v11 = smoothed[ty1 * cols + tx1] ?? 255;

      const top = v00 + (v10 - v00) * fx;
      const bot = v01 + (v11 - v01) * fx;
      const bg = Math.max(24, top + (bot - top) * fy);
      const val = gray[rowOff + x] ?? 255;
      out[rowOff + x] = Math.max(0, Math.min(255, Math.round((val * 245) / bg)));
    }
  }

  return out;
}

/**
 * O(W*H) Sauvola adaptive binarization via integral sum and sum-of-squares tables.
 * Returns `1` for ink pixels and `0` for paper/background pixels.
 */
function sauvolaBinarize(
  gray: Uint8Array,
  width: number,
  height: number,
  windowSize: number,
  k: number,
): Uint8Array {
  const stride = width + 1;
  const intSum = new Float64Array(stride * (height + 1));
  const intSumSq = new Float64Array(stride * (height + 1));

  for (let y = 0; y < height; y++) {
    let rowSum = 0;
    let rowSumSq = 0;
    const srcRow = y * width;
    const dstRow = (y + 1) * stride;
    const prevRow = y * stride;
    for (let x = 0; x < width; x++) {
      const v = gray[srcRow + x] ?? 0;
      rowSum += v;
      rowSumSq += v * v;
      intSum[dstRow + x + 1] = (intSum[prevRow + x + 1] ?? 0) + rowSum;
      intSumSq[dstRow + x + 1] = (intSumSq[prevRow + x + 1] ?? 0) + rowSumSq;
    }
  }

  const oddWin = Math.max(3, windowSize | 1);
  const half = oddWin >> 1;
  const mask = new Uint8Array(width * height);
  const R = 128;

  for (let y = 0; y < height; y++) {
    const y0 = Math.max(0, y - half);
    const y1 = Math.min(height - 1, y + half);
    const rowTop = y0 * stride;
    const rowBot = (y1 + 1) * stride;
    const dstRow = y * width;

    for (let x = 0; x < width; x++) {
      const x0 = Math.max(0, x - half);
      const x1 = Math.min(width - 1, x + half);
      const area = (x1 - x0 + 1) * (y1 - y0 + 1);

      const sum =
        (intSum[rowBot + x1 + 1] ?? 0) -
        (intSum[rowTop + x1 + 1] ?? 0) -
        (intSum[rowBot + x0] ?? 0) +
        (intSum[rowTop + x0] ?? 0);
      const sumSq =
        (intSumSq[rowBot + x1 + 1] ?? 0) -
        (intSumSq[rowTop + x1 + 1] ?? 0) -
        (intSumSq[rowBot + x0] ?? 0) +
        (intSumSq[rowTop + x0] ?? 0);

      const mean = sum / area;
      const variance = Math.max(0, sumSq / area - mean * mean);
      const std = Math.sqrt(variance);
      const threshold = mean * (1 + k * (std / R - 1));
      const val = gray[dstRow + x] ?? 255;
      mask[dstRow + x] = val < threshold ? 1 : 0;
    }
  }

  return mask;
}

/**
 * Iterative 8-connected component speck removal (safe on large images without recursion).
 */
function removeSpecks(
  mask: Uint8Array,
  width: number,
  height: number,
  minArea: number,
): number {
  if (minArea <= 1) return 0;
  const total = width * height;
  const visited = new Uint8Array(total);
  let specksRemoved = 0;

  for (let start = 0; start < total; start++) {
    if ((mask[start] ?? 0) === 0 || (visited[start] ?? 0) !== 0) continue;

    // Drain the full connected component so a large ink stroke is never split into fake specks.
    const queue: number[] = [start];
    let head = 0;
    let isLarge = false;
    visited[start] = 1;

    while (head < queue.length) {
      const idx = queue[head++] ?? 0;
      if (queue.length >= minArea) {
        isLarge = true;
      }
      const cy = Math.floor(idx / width);
      const cx = idx - cy * width;
      for (let dy = -1; dy <= 1; dy++) {
        const ny = cy + dy;
        if (ny < 0 || ny >= height) continue;
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          const nx = cx + dx;
          if (nx < 0 || nx >= width) continue;
          const ni = ny * width + nx;
          if ((mask[ni] ?? 0) === 1 && (visited[ni] ?? 0) === 0) {
            visited[ni] = 1;
            queue.push(ni);
          }
        }
      }
    }

    if (!isLarge && queue.length < minArea) {
      for (const idx of queue) {
        mask[idx] = 0;
      }
      specksRemoved++;
    }
  }

  return specksRemoved;
}

function estimateSkewAngle(mask: Uint8Array, width: number, height: number): number {
  const maxDim = 220;
  const scale = Math.min(1, maxDim / Math.max(1, Math.max(width, height)));
  const sw = Math.max(1, Math.round(width * scale));
  const sh = Math.max(1, Math.round(height * scale));
  const inkPtsX: number[] = [];
  const inkPtsY: number[] = [];

  for (let y = 0; y < sh; y++) {
    const sy = Math.min(height - 1, Math.floor(((y + 0.5) * height) / sh));
    for (let x = 0; x < sw; x++) {
      const sx = Math.min(width - 1, Math.floor(((x + 0.5) * width) / sw));
      if ((mask[sy * width + sx] ?? 0) === 1) {
        inkPtsX.push(x - sw / 2);
        inkPtsY.push(y - sh / 2);
      }
    }
  }

  if (inkPtsX.length < 20) return 0;

  const projSize = Math.ceil(Math.hypot(sw, sh)) + 4;
  const projOffset = Math.floor(projSize / 2);
  const bins = new Uint32Array(projSize);

  const scoreAngle = (deg: number): number => {
    bins.fill(0);
    const rad = (-deg * Math.PI) / 180;
    const sinA = Math.sin(rad);
    const cosA = Math.cos(rad);
    for (let i = 0; i < inkPtsX.length; i++) {
      const x = inkPtsX[i] ?? 0;
      const y = inkPtsY[i] ?? 0;
      const ry = Math.round(x * sinA + y * cosA) + projOffset;
      if (ry >= 0 && ry < projSize) {
        bins[ry] = (bins[ry] ?? 0) + 1;
      }
    }
    let energy = 0;
    for (let i = 0; i < projSize; i++) {
      const c = bins[i] ?? 0;
      energy += c * c;
    }
    return energy;
  };

  const zeroScore = scoreAngle(0);
  let bestDeg = 0;
  let bestScore = zeroScore;

  // Coarse search: -12..+12 deg step 1.0 deg
  for (let deg = -12; deg <= 12; deg += 1) {
    const score = scoreAngle(deg);
    if (score > bestScore) {
      bestScore = score;
      bestDeg = deg;
    }
  }

  // Fine search around coarse winner
  const coarseWinner = bestDeg;
  for (let deg = coarseWinner - 1.5; deg <= coarseWinner + 1.5; deg += 0.25) {
    if (deg < -12 || deg > 12) continue;
    const score = scoreAngle(deg);
    if (score > bestScore) {
      bestScore = score;
      bestDeg = deg;
    }
  }

  // Require meaningful variance gain over 0 deg to avoid jittering already straight scans.
  if (Math.abs(bestDeg) < 0.35 || bestScore < zeroScore * 1.015) {
    return 0;
  }
  return Math.round(bestDeg * 100) / 100;
}

function rotateBinaryMask(
  mask: Uint8Array,
  width: number,
  height: number,
  deskewDeg: number,
): Uint8Array {
  const out = new Uint8Array(width * height);
  const rad = (-deskewDeg * Math.PI) / 180;
  const cosA = Math.cos(-rad);
  const sinA = Math.sin(-rad);
  const cx = (width - 1) / 2;
  const cy = (height - 1) / 2;

  for (let y = 0; y < height; y++) {
    const dy = y - cy;
    const dstRow = y * width;
    for (let x = 0; x < width; x++) {
      const dx = x - cx;
      const sx = Math.round(dx * cosA - dy * sinA + cx);
      const sy = Math.round(dx * sinA + dy * cosA + cy);
      if (sx >= 0 && sx < width && sy >= 0 && sy < height) {
        out[dstRow + x] = mask[sy * width + sx] ?? 0;
      }
    }
  }
  return out;
}

function findInkBoundingBox(
  mask: Uint8Array,
  width: number,
  height: number,
  marginPx: number,
): CropRect | null {
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;

  for (let y = 0; y < height; y++) {
    const rowOff = y * width;
    for (let x = 0; x < width; x++) {
      if ((mask[rowOff + x] ?? 0) === 1) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (maxX < minX || maxY < minY) return null;
  const m = Math.max(0, Math.round(marginPx));
  const x = Math.max(0, minX - m);
  const y = Math.max(0, minY - m);
  const xEnd = Math.min(width, maxX + 1 + m);
  const yEnd = Math.min(height, maxY + 1 + m);
  return {
    x,
    y,
    width: Math.max(1, xEnd - x),
    height: Math.max(1, yEnd - y),
  };
}

/**
 * Cleans handwritten signatures and declarations using illumination flattening,
 * integral-image Sauvola adaptive thresholding, speck removal, deskew, and ink crop.
 *
 * HARD GUARD: Never binarizes thumb impressions or photographs.
 */
export function cleanSignature(
  pixels: PixelBuffer,
  options: SignatureCleanupOptions,
  meta: SignatureCleanupMeta,
): SignatureCleanupResult {
  if (!meta.allowBinarize || meta.docKind === 'thumb' || meta.docKind === 'photo') {
    return {
      blocked: true,
      reason: 'thumb-binarize-blocked',
      pixels,
      inkRatio: 0,
      deskewAngleDeg: 0,
      specksRemoved: 0,
    };
  }

  const { width, height } = pixels;
  let gray = toGrayscaleLuma(pixels);
  if (options.flattenLighting) {
    gray = flattenUnevenLighting(gray, width, height);
  }

  const autoWindow = Math.max(15, Math.min(51, Math.round(Math.min(width, height) / 14) | 1));
  const windowSize =
    options.sauvolaWindow !== undefined && Number.isFinite(options.sauvolaWindow)
      ? Math.max(3, Math.round(options.sauvolaWindow) | 1)
      : autoWindow;
  const sauvolaK =
    options.sauvolaK !== undefined && Number.isFinite(options.sauvolaK)
      ? options.sauvolaK
      : 0.25;

  let mask = sauvolaBinarize(gray, width, height, windowSize, sauvolaK);

  const defaultSpeck = Math.max(4, Math.min(40, Math.round(width * height * 0.00004)));
  const minSpeckArea =
    options.minSpeckArea !== undefined && Number.isFinite(options.minSpeckArea)
      ? Math.max(0, Math.round(options.minSpeckArea))
      : defaultSpeck;
  const specksRemoved = removeSpecks(mask, width, height, minSpeckArea);

  let deskewAngleDeg = 0;
  if (options.deskew) {
    deskewAngleDeg = estimateSkewAngle(mask, width, height);
    if (deskewAngleDeg !== 0) {
      mask = rotateBinaryMask(mask, width, height, deskewAngleDeg);
    }
  }

  let cropRect: CropRect = { x: 0, y: 0, width, height };
  if (options.cropToInk) {
    const found = findInkBoundingBox(mask, width, height, options.marginPx);
    if (found) {
      cropRect = found;
    }
  }

  const outW = cropRect.width;
  const outH = cropRect.height;
  const outData = new Uint8ClampedArray(outW * outH * 4);
  let inkPixels = 0;

  for (let row = 0; row < outH; row++) {
    const srcRow = (cropRect.y + row) * width + cropRect.x;
    const dstRow = row * outW * 4;
    for (let col = 0; col < outW; col++) {
      const isInk = (mask[srcRow + col] ?? 0) === 1;
      const v = isInk ? 0 : 255;
      if (isInk) inkPixels++;
      const di = dstRow + col * 4;
      outData[di] = v;
      outData[di + 1] = v;
      outData[di + 2] = v;
      outData[di + 3] = 255;
    }
  }

  const outPixels: PixelBuffer = {
    data: outData,
    width: outW,
    height: outH,
    colorSpace: 'srgb',
  };

  return {
    blocked: false,
    pixels: outPixels,
    inkRatio: outW * outH > 0 ? inkPixels / (outW * outH) : 0,
    deskewAngleDeg,
    specksRemoved,
    cropRect,
  };
}
