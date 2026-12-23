import type { PixelBuffer } from '../types/codecs.ts';

export interface InkMask {
  mask: Uint8Array;
  width: number;
  height: number;
  inkCount: number;
  bgLuminance: number;
  darkForeground: boolean;
}

export interface InkMaskOptions {
  threshold?: number;
  chromaThreshold?: number;
}

export interface InkOverlapResult {
  dice: number;
  iou: number;
  recall: number;
  precision: number;
  combined: number;
  refInkCount: number;
  distInkCount: number;
}

function estimateBackgroundLuminance(lum: Uint8Array): { bgLum: number; otsuThreshold: number } {
  const hist = new Uint32Array(256);
  const total = lum.length;
  for (let i = 0; i < total; i++) {
    const v = lum[i] ?? 0;
    hist[v] = (hist[v] ?? 0) + 1;
  }

  // Dominant histogram mode is typically the paper/UI background.
  let modeLum = 255;
  let modeCount = -1;
  for (let i = 0; i < 256; i++) {
    const c = hist[i] ?? 0;
    if (c >= modeCount) {
      modeCount = c;
      modeLum = i;
    }
  }

  // Quick Otsu split to scale foreground separation adaptively.
  let totalSum = 0;
  for (let i = 0; i < 256; i++) totalSum += i * (hist[i] ?? 0);
  let weightBg = 0;
  let sumBg = 0;
  let bestVar = -1;
  let otsuThreshold = 128;
  for (let t = 0; t < 256; t++) {
    const c = hist[t] ?? 0;
    weightBg += c;
    if (weightBg === 0) continue;
    const weightFg = total - weightBg;
    if (weightFg === 0) break;
    sumBg += t * c;
    const m0 = sumBg / weightBg;
    const m1 = (totalSum - sumBg) / weightFg;
    const between = weightBg * weightFg * (m0 - m1) * (m0 - m1);
    if (between > bestVar) {
      bestVar = between;
      otsuThreshold = t;
    }
  }

  return { bgLum: modeLum, otsuThreshold };
}

/**
 * Extracts foreground ink/stroke mask (dark ink on light paper, or light ink on dark UI).
 */
export function extractInkMask(pixels: PixelBuffer, opts: InkMaskOptions = {}): InkMask {
  const { width, height, data } = pixels;
  const count = width * height;
  const lum = new Uint8Array(count);
  for (let i = 0; i < count; i++) {
    const si = i * 4;
    const r = data[si] ?? 0;
    const g = data[si + 1] ?? 0;
    const b = data[si + 2] ?? 0;
    lum[i] = Math.round(0.2126 * r + 0.7152 * g + 0.0722 * b);
  }

  const { bgLum, otsuThreshold } = estimateBackgroundLuminance(lum);
  const darkForeground = bgLum >= 100;
  const lumThreshold =
    opts.threshold ??
    Math.max(40, Math.min(88, Math.round(Math.abs(bgLum - otsuThreshold) * 0.75) || 52));
  const chromaThreshold = opts.chromaThreshold ?? 48;

  const mask = new Uint8Array(count);
  let inkCount = 0;

  for (let i = 0; i < count; i++) {
    const si = i * 4;
    const r = data[si] ?? 0;
    const g = data[si + 1] ?? 0;
    const b = data[si + 2] ?? 0;
    const y = lum[i] ?? 0;
    const chroma = Math.max(r, g, b) - Math.min(r, g, b);

    const lumDiff = darkForeground ? bgLum - y : y - bgLum;
    if (lumDiff >= lumThreshold || chroma >= chromaThreshold) {
      mask[i] = 1;
      inkCount++;
    }
  }

  return { mask, width, height, inkCount, bgLuminance: bgLum, darkForeground };
}

/**
 * Compares foreground ink masks at aligned dimensions using Dice, IoU, recall, and precision.
 * Uses the reference mask's background polarity so faded strokes cannot invert the comparison.
 */
export function computeInkOverlap(
  refPixels: PixelBuffer,
  distPixels: PixelBuffer,
  opts: InkMaskOptions = {},
): InkOverlapResult {
  if (refPixels.width !== distPixels.width || refPixels.height !== distPixels.height) {
    throw new Error(
      `Ink overlap dimension mismatch: ${refPixels.width}x${refPixels.height} vs ${distPixels.width}x${distPixels.height}`,
    );
  }

  const ref = extractInkMask(refPixels, opts);
  const { width, height, data } = distPixels;
  const count = width * height;
  const bgLum = ref.bgLuminance;
  const darkForeground = ref.darkForeground;
  const chromaThreshold = opts.chromaThreshold ?? 48;

  // Match luminance contrast cutoff from reference distribution.
  let lumDiffSum = 0;
  if (opts.threshold === undefined) {
    let refMin = 255;
    let refMax = 0;
    for (let i = 0; i < count; i++) {
      const si = i * 4;
      const y = Math.round(
        0.2126 * (refPixels.data[si] ?? 0) +
          0.7152 * (refPixels.data[si + 1] ?? 0) +
          0.0722 * (refPixels.data[si + 2] ?? 0),
      );
      if (y < refMin) refMin = y;
      if (y > refMax) refMax = y;
    }
    const span = darkForeground ? Math.max(0, bgLum - refMin) : Math.max(0, refMax - bgLum);
    lumDiffSum = Math.max(40, Math.min(88, Math.round(span * 0.32) || 52));
  }
  const lumThreshold = opts.threshold ?? lumDiffSum;

  let refInk = 0;
  let distInk = 0;
  let intersection = 0;

  // Re-evaluate reference and distorted with the exact same luminance threshold for symmetry.
  for (let i = 0; i < count; i++) {
    const si = i * 4;
    const rr = refPixels.data[si] ?? 0;
    const rg = refPixels.data[si + 1] ?? 0;
    const rb = refPixels.data[si + 2] ?? 0;
    const ry = Math.round(0.2126 * rr + 0.7152 * rg + 0.0722 * rb);
    const rChroma = Math.max(rr, rg, rb) - Math.min(rr, rg, rb);
    const rDiff = darkForeground ? bgLum - ry : ry - bgLum;
    const rIsInk = rDiff >= lumThreshold || rChroma >= chromaThreshold;

    const dr = data[si] ?? 0;
    const dg = data[si + 1] ?? 0;
    const db = data[si + 2] ?? 0;
    const dy = Math.round(0.2126 * dr + 0.7152 * dg + 0.0722 * db);
    const dChroma = Math.max(dr, dg, db) - Math.min(dr, dg, db);
    const dDiff = darkForeground ? bgLum - dy : dy - bgLum;
    const dIsInk = dDiff >= lumThreshold || dChroma >= chromaThreshold;

    if (rIsInk) refInk++;
    if (dIsInk) distInk++;
    if (rIsInk && dIsInk) intersection++;
  }

  if (refInk === 0 && distInk === 0) {
    return {
      dice: 1,
      iou: 1,
      recall: 1,
      precision: 1,
      combined: 1,
      refInkCount: 0,
      distInkCount: 0,
    };
  }

  const dice = refInk + distInk > 0 ? (2 * intersection) / (refInk + distInk) : 0;
  const union = refInk + distInk - intersection;
  const iou = union > 0 ? intersection / union : 0;
  const recall = refInk > 0 ? intersection / refInk : 1;
  const precision = distInk > 0 ? intersection / distInk : 0;
  const combined = Math.min(1, 0.5 * dice + 0.5 * recall);

  return {
    dice,
    iou,
    recall,
    precision,
    combined,
    refInkCount: refInk,
    distInkCount: distInk,
  };
}
