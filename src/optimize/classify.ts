import type { PixelBuffer } from '../types/codecs.ts';
import type { ContentClass, ContentClassification } from '../types/index.ts';

const MAX_SAMPLE_DIM = 256;

interface SampledGrid {
  width: number;
  height: number;
  rgb: Uint8Array;
  lum: Uint8Array;
}

function sampleGrid(pixels: PixelBuffer, maxDim = MAX_SAMPLE_DIM): SampledGrid {
  const { width: srcW, height: srcH, data } = pixels;
  const scale = Math.min(1, maxDim / Math.max(1, Math.max(srcW, srcH)));
  const width = Math.max(1, Math.round(srcW * scale));
  const height = Math.max(1, Math.round(srcH * scale));
  const count = width * height;
  const rgb = new Uint8Array(count * 3);
  const lum = new Uint8Array(count);

  for (let y = 0; y < height; y++) {
    const sy = Math.min(srcH - 1, Math.floor(((y + 0.5) * srcH) / height));
    const srcRow = sy * srcW;
    const dstRow = y * width;
    for (let x = 0; x < width; x++) {
      const sx = Math.min(srcW - 1, Math.floor(((x + 0.5) * srcW) / width));
      const si = (srcRow + sx) * 4;
      const r = data[si] ?? 0;
      const g = data[si + 1] ?? 0;
      const b = data[si + 2] ?? 0;
      const di = dstRow + x;
      const ri = di * 3;
      rgb[ri] = r;
      rgb[ri + 1] = g;
      rgb[ri + 2] = b;
      lum[di] = Math.round(0.2126 * r + 0.7152 * g + 0.0722 * b);
    }
  }

  return { width, height, rgb, lum };
}

function computeOtsuAndBimodality(hist: Uint32Array, total: number): {
  threshold: number;
  eta: number;
  bimodality: number;
} {
  if (total === 0) return { threshold: 128, eta: 0, bimodality: 0 };

  let totalSum = 0;
  for (let i = 0; i < 256; i++) {
    totalSum += i * (hist[i] ?? 0);
  }
  const totalMean = totalSum / total;
  let totalVar = 0;
  for (let i = 0; i < 256; i++) {
    const diff = i - totalMean;
    totalVar += diff * diff * (hist[i] ?? 0);
  }
  if (totalVar <= 1e-6) {
    return { threshold: Math.round(totalMean), eta: 0, bimodality: 0 };
  }

  let weightBg = 0;
  let sumBg = 0;
  let bestVar = -1;
  let threshold = 128;

  for (let t = 0; t < 256; t++) {
    const count = hist[t] ?? 0;
    weightBg += count;
    if (weightBg === 0) continue;
    const weightFg = total - weightBg;
    if (weightFg === 0) break;

    sumBg += t * count;
    const meanBg = sumBg / weightBg;
    const meanFg = (totalSum - sumBg) / weightFg;
    const betweenVar = weightBg * weightFg * (meanBg - meanFg) * (meanBg - meanFg);
    if (betweenVar > bestVar) {
      bestVar = betweenVar;
      threshold = t;
    }
  }

  const eta = Math.max(0, Math.min(1, bestVar / (total * totalVar)));

  // Smooth histogram lightly to measure valley depth between the two modes.
  const smooth = new Float64Array(256);
  for (let i = 0; i < 256; i++) {
    let acc = 0;
    let cnt = 0;
    for (let d = -2; d <= 2; d++) {
      const idx = i + d;
      if (idx >= 0 && idx < 256) {
        acc += hist[idx] ?? 0;
        cnt++;
      }
    }
    smooth[i] = acc / cnt;
  }

  let peakLowIdx = 0;
  let peakLowVal = -1;
  for (let i = 0; i <= threshold; i++) {
    const v = smooth[i] ?? 0;
    if (v > peakLowVal) {
      peakLowVal = v;
      peakLowIdx = i;
    }
  }

  let peakHighIdx = threshold;
  let peakHighVal = -1;
  for (let i = threshold; i < 256; i++) {
    const v = smooth[i] ?? 0;
    if (v > peakHighVal) {
      peakHighVal = v;
      peakHighIdx = i;
    }
  }

  let valleyScore = 0;
  const minPeak = Math.min(peakLowVal, peakHighVal);
  if (minPeak > 0 && peakHighIdx - peakLowIdx >= 20) {
    let valleyMin = minPeak;
    for (let i = peakLowIdx; i <= peakHighIdx; i++) {
      const v = smooth[i] ?? 0;
      if (v < valleyMin) valleyMin = v;
    }
    valleyScore = Math.max(0, Math.min(1, 1 - valleyMin / minPeak));
  }

  const bimodality = Math.max(0, Math.min(1, eta * (0.35 + 0.65 * valleyScore)));
  return { threshold, eta, bimodality };
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

/**
 * Detects near-neutral (monochrome / faint paper tint) images so the optimiser
 * can test single-channel grayscale candidates without affecting color photos
 * or colored-ink signatures.
 */
export function isNearNeutral(pixels: PixelBuffer): boolean {
  const { width, height, rgb } = sampleGrid(pixels, 192);
  const count = width * height;
  if (count === 0) return true;

  let chromaSum = 0;
  let highChromaCount = 0;
  for (let i = 0; i < count; i++) {
    const ri = i * 3;
    const r = rgb[ri] ?? 0;
    const g = rgb[ri + 1] ?? 0;
    const b = rgb[ri + 2] ?? 0;
    const chroma = Math.max(r, g, b) - Math.min(r, g, b);
    chromaSum += chroma;
    if (chroma > 18) {
      highChromaCount++;
    }
  }

  const meanChroma = chromaSum / count;
  const highChromaRatio = highChromaCount / count;
  return meanChroma <= 6 && highChromaRatio <= 0.02;
}

/**
 * Pure statistical content classifier (zero AI). Samples up to a 256px grid.
 */
export function classifyContent(pixels: PixelBuffer): ContentClassification {
  const { width, height, rgb, lum } = sampleGrid(pixels, MAX_SAMPLE_DIM);
  const total = width * height;
  if (total === 0) {
    return {
      kind: 'photo',
      confidence: 0,
      features: {
        edgeDensity: 0,
        uniqueColorRatio: 0,
        whiteRatio: 0,
        bimodality: 0,
        strokeDensity: 0,
      },
    };
  }

  const hist = new Uint32Array(256);
  const colorBins = new Uint8Array(32768); // 5-bit per RGB channel
  let uniqueBins = 0;
  let whiteCount = 0;
  let neutralPaperCount = 0;
  let colorSatSum = 0;
  let colorfulCount = 0;

  for (let i = 0; i < total; i++) {
    const ri = i * 3;
    const r = rgb[ri] ?? 0;
    const g = rgb[ri + 1] ?? 0;
    const b = rgb[ri + 2] ?? 0;
    const y = lum[i] ?? 0;
    hist[y] = (hist[y] ?? 0) + 1;

    const bin = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
    if ((colorBins[bin] ?? 0) === 0) {
      colorBins[bin] = 1;
      uniqueBins++;
    }

    const maxC = Math.max(r, g, b);
    const minC = Math.min(r, g, b);
    const sat = maxC > 0 ? (maxC - minC) / maxC : 0;
    colorSatSum += sat;
    if (sat > 0.28 && maxC > 40) {
      colorfulCount++;
    }
    if (y >= 220 && sat <= 0.16) {
      whiteCount++;
    }
    if (y >= 115 && sat <= 0.16) {
      neutralPaperCount++;
    }
  }

  const uniqueColorRatio = uniqueBins / total;
  const whiteRatio = whiteCount / total;
  const neutralPaperRatio = neutralPaperCount / total;
  const meanSat = colorSatSum / total;
  const colorfulRatio = colorfulCount / total;

  const { threshold: otsuT, bimodality } = computeOtsuAndBimodality(hist, total);

  // Exact neighbor runs (`d === 0`) cleanly separate digital UI / vector art from JPEG-compressed photos.
  let neighborPairs = 0;
  let exactFlatPairs = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = y * width + x;
      const ri = idx * 3;
      const r = rgb[ri] ?? 0;
      const g = rgb[ri + 1] ?? 0;
      const b = rgb[ri + 2] ?? 0;
      if (x + 1 < width) {
        neighborPairs++;
        const ni = ri + 3;
        if (r === (rgb[ni] ?? 0) && g === (rgb[ni + 1] ?? 0) && b === (rgb[ni + 2] ?? 0)) {
          exactFlatPairs++;
        }
      }
      if (y + 1 < height) {
        neighborPairs++;
        const ni = ri + width * 3;
        if (r === (rgb[ni] ?? 0) && g === (rgb[ni + 1] ?? 0) && b === (rgb[ni + 2] ?? 0)) {
          exactFlatPairs++;
        }
      }
    }
  }
  const flatRunRatio = neighborPairs > 0 ? exactFlatPairs / neighborPairs : 0;

  // Estimate 80th-percentile paper luminance so shadowed scans are judged relative to paper, not pure 255.
  let paperLum = 255;
  let histAcc = 0;
  const p80Target = Math.max(1, Math.floor(total * 0.8));
  for (let v = 0; v < 256; v++) {
    histAcc += hist[v] ?? 0;
    if (histAcc >= p80Target) {
      paperLum = v;
      break;
    }
  }
  const inkCutoff = Math.min(185, Math.max(70, Math.min(otsuT, paperLum - 35)));

  // Sobel edge density & dark-on-light stroke density
  let edgeCount = 0;
  let strokeCount = 0;
  let darkCount = 0;
  for (let i = 0; i < total; i++) {
    if ((lum[i] ?? 255) < inkCutoff) {
      darkCount++;
    }
  }
  const darkRatio = darkCount / total;

  let innerCount = 0;
  let localInkCount = 0;
  let localInkSamples = 0;
  if (width >= 3 && height >= 3) {
    for (let y = 1; y < height - 1; y++) {
      for (let x = 1; x < width - 1; x++) {
        innerCount++;
        const tl = lum[(y - 1) * width + (x - 1)] ?? 0;
        const tc = lum[(y - 1) * width + x] ?? 0;
        const tr = lum[(y - 1) * width + (x + 1)] ?? 0;
        const ml = lum[y * width + (x - 1)] ?? 0;
        const mc = lum[y * width + x] ?? 0;
        const mr = lum[y * width + (x + 1)] ?? 0;
        const bl = lum[(y + 1) * width + (x - 1)] ?? 0;
        const bc = lum[(y + 1) * width + x] ?? 0;
        const br = lum[(y + 1) * width + (x + 1)] ?? 0;

        const gx = -tl + tr - 2 * ml + 2 * mr - bl + br;
        const gy = -tl - 2 * tc - tr + bl + 2 * bc + br;
        const mag = Math.abs(gx) + Math.abs(gy);
        if (mag >= 220) {
          edgeCount++;
        }

        if (mc < inkCutoff) {
          const maxNeighbor = Math.max(tc, ml, mr, bc);
          if (maxNeighbor - mc >= 36) {
            strokeCount++;
          }
        }

        // Shadow-invariant local ink contrast (5x5 window max - center >= 36)
        if (y >= 2 && y < height - 2 && x >= 2 && x < width - 2) {
          let localMax = 0;
          for (let dy = -2; dy <= 2; dy++) {
            const rowOff = (y + dy) * width;
            for (let dx = -2; dx <= 2; dx++) {
              const v = lum[rowOff + x + dx] ?? 0;
              if (v > localMax) localMax = v;
            }
          }
          localInkSamples++;
          if (localMax - mc >= 36) {
            localInkCount++;
          }
        }
      }
    }
  }

  const edgeDensity = innerCount > 0 ? edgeCount / innerCount : 0;
  const strokeDensity = innerCount > 0 ? strokeCount / innerCount : 0;
  const localInkRatio = localInkSamples > 0 ? localInkCount / localInkSamples : darkRatio;

  let kind: ContentClass = 'photo';
  let confidence = 0.6;

  // Pure statistical decision cascade grounded in digital-flatness, chromaticity, paper-relative ink, and edge density.
  const isDigitalFlat = flatRunRatio >= 0.55 && uniqueColorRatio <= 0.22;
  const isFlatVector =
    flatRunRatio >= 0.55 &&
    uniqueColorRatio <= 0.06 &&
    (colorfulRatio >= 0.25 || (colorfulRatio >= 0.12 && neutralPaperRatio < 0.5));
  const isUiScreenshot =
    isDigitalFlat && (colorfulRatio >= 0.015 || neutralPaperRatio < 0.45);
  const isNeutralPaper = neutralPaperRatio >= 0.65 && colorfulRatio < 0.03;
  const isSparseSignature =
    isNeutralPaper &&
    localInkRatio >= 0.001 &&
    localInkRatio <= 0.14 &&
    strokeDensity >= 0.001 &&
    strokeDensity <= 0.052 &&
    edgeDensity <= 0.12;
  const isDocument =
    neutralPaperRatio >= 0.5 &&
    colorfulRatio < 0.1 &&
    (bimodality >= 0.42 || (strokeDensity >= 0.045 && edgeDensity >= 0.11));

  if (isFlatVector) {
    kind = 'flat-graphic';
    confidence = clamp01(0.58 + (1 - uniqueColorRatio * 5) * 0.22 + flatRunRatio * 0.2);
  } else if (isUiScreenshot) {
    kind = 'screenshot';
    confidence = clamp01(0.56 + flatRunRatio * 0.28 + Math.min(0.16, edgeDensity));
  } else if (isSparseSignature) {
    kind = 'signature';
    confidence = clamp01(0.56 + neutralPaperRatio * 0.24 + bimodality * 0.2);
  } else if (isDocument) {
    kind = 'document';
    confidence = clamp01(0.52 + bimodality * 0.3 + Math.min(0.18, strokeDensity * 1.8));
  } else {
    kind = 'photo';
    const photoCue =
      (1 - flatRunRatio) * 0.4 + Math.min(1, uniqueColorRatio * 3) * 0.4 + Math.min(0.2, meanSat);
    confidence = clamp01(0.45 + photoCue * 0.5);
  }

  return {
    kind,
    confidence,
    features: {
      edgeDensity,
      uniqueColorRatio,
      whiteRatio,
      bimodality,
      strokeDensity,
    },
  };
}
