import { hasAnyTransparency } from '../codecs/imagedata.ts';
import type { CodecRegistry } from '../codecs/registry.ts';
import { computeTargetBand, formatBytes } from '../core/bytes.ts';
import { toGrayscale } from '../core/color.ts';
import { padJpegWithCom } from '../core/metadata.ts';
import type {
  PerceptualMetric,
  PixelBuffer,
  PngQuantizer,
} from '../types/codecs.ts';
import {
  QUALITY_PRESET_SSIM2 as DEFAULT_QUALITY_PRESET_SSIM2,
  type CandidateSummary,
  type ChromaSubsampling,
  type ContentClassification,
  type Diagnostic,
  type FormRule,
  type ImageOutputFormat,
  type QualityBand,
  type QualityPresetId,
} from '../types/index.ts';
import { classifyQualityBand } from '../utils/qualityWords.ts';
import { computeInkOverlap } from './inkMask.ts';

export const QUALITY_PRESET_SSIM2: Record<QualityPresetId, number> = {
  ...DEFAULT_QUALITY_PRESET_SSIM2,
};

const MAX_REFERENCE_LONG_SIDE = 1600;
const MIN_UNCONSTRAINED_SIDE = 16;
const MIN_SCALE_FLOOR = 0.04;
const MIN_METRIC_SIDE = 8;
const INK_REJECT_THRESHOLD = 0.8;
const INK_TARGET_THRESHOLD = 0.92;
const PNG_PALETTE_STEPS: readonly number[] = [256, 128, 64, 32, 16, 8, 4, 2];

export interface OptimizeDeps {
  registry: CodecRegistry;
  metric?: PerceptualMetric | null;
  quantizers?: PngQuantizer[];
  isCancelled?: () => boolean;
  onProgress?: (fraction: number, bestBytes?: number) => void;
  presetThresholds?: Partial<Record<QualityPresetId, number>>;
  now?: () => number;
}

export interface OptimizeInput {
  format: ImageOutputFormat;
  qualityPreset: QualityPresetId;
  makeItUnder: boolean;
  rule?: FormRule;
  contentClass: ContentClassification;
  nearNeutral?: boolean;
  forceGrayscale?: boolean;
  fixedDimensions?: { width: number; height: number };
  preferredQuantizer?: 'auto' | 'upng' | 'quantette';
  budgetMs?: number;
  background?: string;
  metricTileSize?: number;
  metricMaxTiles?: number;
  /** Pipeline sets this when writing a DPI header immediately after optimization to avoid double COM padding. */
  skipComPadding?: boolean;
}

export interface OptimizeOutput {
  bytes: Uint8Array;
  width: number;
  height: number;
  format: ImageOutputFormat;
  chosen: CandidateSummary;
  baseline?: CandidateSummary;
  baselineBytes?: Uint8Array;
  ssim2?: number;
  inkOverlap?: number;
  qualityBand: QualityBand;
  qualityScoreAvailable: boolean;
  paddedComBytes: number;
  evaluations: number;
  timedOut: boolean;
  diagnostics: Diagnostic[];
}

export interface BaselineOptions {
  format: ImageOutputFormat;
  rule: FormRule;
  contentClass: ContentClassification;
  forceGrayscale?: boolean;
  fixedDimensions?: { width: number; height: number };
  metricTileSize?: number;
  metricMaxTiles?: number;
  refPixels?: PixelBuffer;
}

export interface BaselineResult {
  bytes: Uint8Array;
  summary: CandidateSummary;
  ssim2?: number;
  inkOverlap?: number;
  evaluations: number;
  qualityScoreAvailable: boolean;
}

interface InternalCandidate {
  bytes: Uint8Array;
  summary: CandidateSummary;
  scale: number;
  lossless?: boolean;
}

function isTextLikeContent(contentClass: ContentClassification): boolean {
  return (
    contentClass.kind === 'document' ||
    contentClass.kind === 'signature' ||
    contentClass.kind === 'screenshot' ||
    contentClass.kind === 'flat-graphic'
  );
}

function computeReferenceDims(
  srcW: number,
  srcH: number,
  fixedDimensions?: { width: number; height: number },
): { width: number; height: number } {
  if (fixedDimensions) {
    return {
      width: Math.max(1, Math.round(fixedDimensions.width)),
      height: Math.max(1, Math.round(fixedDimensions.height)),
    };
  }
  const longSide = Math.max(srcW, srcH);
  if (longSide <= MAX_REFERENCE_LONG_SIDE) {
    return { width: srcW, height: srcH };
  }
  const scale = MAX_REFERENCE_LONG_SIDE / longSide;
  return {
    width: Math.max(1, Math.round(srcW * scale)),
    height: Math.max(1, Math.round(srcH * scale)),
  };
}

function buildScaleGrid(srcW: number, srcH: number, count = 6): number[] {
  const minDim = Math.min(srcW, srcH);
  if (minDim <= MIN_UNCONSTRAINED_SIDE) {
    return [1];
  }
  const minScale = Math.max(MIN_UNCONSTRAINED_SIDE / minDim, MIN_SCALE_FLOOR);
  if (minScale >= 0.96) {
    return [1];
  }

  const scales: number[] = [1];
  const seenDims = new Set<string>([`${srcW}x${srcH}`]);
  const ratio = Math.pow(minScale, 1 / (count - 1));

  for (let i = 1; i < count; i++) {
    const s = Math.max(minScale, Math.pow(ratio, i));
    const w = Math.max(1, Math.round(srcW * s));
    const h = Math.max(1, Math.round(srcH * s));
    const key = `${w}x${h}`;
    if (!seenDims.has(key)) {
      seenDims.add(key);
      scales.push(s);
    }
  }
  return scales;
}

/**
 * Estimates a target-aware geometric scale ladder from `maxBytes` vs pixel count
 * so huge 12–48 MP images probe achievable viewing dimensions immediately instead
 * of burning the anytime budget encoding infeasible full-resolution candidates.
 */
function buildTargetAwareScaleGrid(
  srcW: number,
  srcH: number,
  maxBytes: number,
  format: ImageOutputFormat,
  isPhoto: boolean,
  refScale: number,
): number[] {
  if (format === 'png') {
    return buildScaleGrid(srcW, srcH, 6);
  }
  const minDim = Math.min(srcW, srcH);
  if (minDim <= MIN_UNCONSTRAINED_SIDE) {
    return [1];
  }
  const totalPixels = srcW * srcH;
  const minScale = Math.max(MIN_UNCONSTRAINED_SIDE / minDim, MIN_SCALE_FLOOR);
  if (minScale >= 0.96) {
    return [1];
  }

  const bppLimit = maxBytes / Math.max(1, totalPixels);
  // For multi-megapixel inputs under tight byte caps, cap joint search at the fair viewing size (`refScale`).
  const topScale =
    refScale < 0.999 && totalPixels > 2_000_000 && bppLimit < 0.08 ? refScale : 1;

  // Empirically balanced JPEG/WebP bytes-per-pixel anchor for crisp q≈70-82 output.
  const targetBpp = format === 'webp' ? (isPhoto ? 0.1 : 0.12) : isPhoto ? 0.14 : 0.18;
  const estScale = Math.max(
    minScale,
    Math.min(topScale, Math.sqrt(maxBytes / Math.max(1, totalPixels * targetBpp))),
  );

  const rawCandidates: number[] = [];
  if (topScale >= 0.999 && bppLimit >= 0.015) {
    rawCandidates.push(1);
  } else if (refScale < 0.999 && topScale === refScale && estScale * 1.45 >= refScale * 0.92) {
    rawCandidates.push(refScale);
  }

  for (const mult of [1.45, 1.0, 0.72, 0.5, 0.34]) {
    rawCandidates.push(Math.max(minScale, Math.min(topScale, estScale * mult)));
  }

  const scales: number[] = [];
  const seenDims = new Set<string>();
  for (const s of rawCandidates) {
    const w = Math.max(1, Math.round(srcW * s));
    const h = Math.max(1, Math.round(srcH * s));
    const key = `${w}x${h}`;
    if (!seenDims.has(key)) {
      seenDims.add(key);
      scales.push(s);
    }
  }
  return scales.length > 0 ? scales : [topScale];
}

function resolveThresholdMap(
  overrides?: Partial<Record<QualityPresetId, number>>,
): Record<QualityPresetId, number> {
  return {
    smallest: overrides?.smallest ?? QUALITY_PRESET_SSIM2.smallest,
    balanced: overrides?.balanced ?? QUALITY_PRESET_SSIM2.balanced,
    sharpest: overrides?.sharpest ?? QUALITY_PRESET_SSIM2.sharpest,
  };
}

function fallbackQualityForPreset(preset: QualityPresetId): number {
  switch (preset) {
    case 'smallest':
      return 62;
    case 'balanced':
      return 78;
    case 'sharpest':
      return 90;
  }
}

async function resolveMetric(deps: OptimizeDeps): Promise<PerceptualMetric | null> {
  if (deps.metric !== undefined) {
    if (!deps.metric) return null;
    try {
      return (await deps.metric.isAvailable()) ? deps.metric : null;
    } catch {
      return null;
    }
  }
  try {
    return await deps.registry.getMetric();
  } catch {
    return null;
  }
}

async function resolveQuantizers(
  deps: OptimizeDeps,
  preferred: 'auto' | 'upng' | 'quantette' = 'auto',
  pixels?: PixelBuffer,
): Promise<PngQuantizer[]> {
  let available: PngQuantizer[];
  if (deps.quantizers !== undefined) {
    available = [];
    for (const q of deps.quantizers) {
      try {
        if (await q.isAvailable()) available.push(q);
      } catch {
        // skip unavailable quantizer
      }
    }
  } else {
    available = await deps.registry.getQuantizers();
  }

  // `quantette.wasm` currently binarises alpha, hurting semi-transparent edges severely;
  // route alpha-bearing PNGs to `upng-js` unless explicitly overridden.
  const hasAlpha = pixels ? hasAnyTransparency(pixels) : false;
  if (hasAlpha && preferred !== 'quantette') {
    const upng = available.filter((q) => q.id === 'upng');
    return upng.length > 0 ? upng : [deps.registry.upngQuantizer];
  }

  if (preferred === 'upng') {
    const upng = available.filter((q) => q.id === 'upng');
    return upng.length > 0 ? upng : [deps.registry.upngQuantizer];
  }
  if (preferred === 'quantette') {
    const quantette = available.filter((q) => q.id === 'quantette');
    if (quantette.length > 0) return quantette;
    const upng = available.filter((q) => q.id === 'upng');
    return upng.length > 0 ? upng : [deps.registry.upngQuantizer];
  }
  return available.length > 0 ? available : [deps.registry.upngQuantizer];
}

interface EvalContext {
  deps: OptimizeDeps;
  metric: PerceptualMetric | null;
  refPixels: PixelBuffer;
  isPhoto: boolean;
  isTextLike: boolean;
  metricTileSize: number;
  metricMaxTiles: number;
  evaluations: number;
  metricSucceeded: boolean;
}

async function evaluateCandidateBytes(
  ctx: EvalContext,
  format: ImageOutputFormat,
  bytes: Uint8Array,
): Promise<{ ssim2?: number; inkOverlap?: number }> {
  const canScoreMetric =
    ctx.metric !== null &&
    ctx.refPixels.width >= MIN_METRIC_SIDE &&
    ctx.refPixels.height >= MIN_METRIC_SIDE;
  const shouldScoreInk = ctx.isTextLike;

  if (!canScoreMetric && !shouldScoreInk) {
    return {};
  }

  let decodedPixels: PixelBuffer;
  try {
    const decoded = await ctx.deps.registry.decodeImage(format, bytes, {
      allowCanvas: false,
    });
    decodedPixels = decoded.pixels;
  } catch {
    return {};
  }

  let aligned = decodedPixels;
  if (
    decodedPixels.width !== ctx.refPixels.width ||
    decodedPixels.height !== ctx.refPixels.height
  ) {
    try {
      aligned = await ctx.deps.registry.resize(
        decodedPixels,
        ctx.refPixels.width,
        ctx.refPixels.height,
        { linearRGB: ctx.isPhoto },
      );
    } catch {
      return {};
    }
  }

  let ssim2: number | undefined;
  let inkOverlap: number | undefined;

  if (canScoreMetric && ctx.metric) {
    try {
      const scoreRes = await ctx.metric.score(ctx.refPixels, aligned, {
        tileSize: ctx.metricTileSize,
        maxTiles: ctx.metricMaxTiles,
      });
      if (Number.isFinite(scoreRes.score)) {
        ssim2 = scoreRes.score;
        ctx.metricSucceeded = true;
      }
    } catch {
      // keep ssim2 undefined if metric fails on this candidate
    }
  }

  if (shouldScoreInk) {
    try {
      inkOverlap = computeInkOverlap(ctx.refPixels, aligned).combined;
    } catch {
      // ignore if ink comparison fails
    }
  }

  return { ssim2, inkOverlap };
}

function candidateEffectiveScore(
  cand: InternalCandidate,
  isTextLike: boolean,
  hasMetric: boolean,
): number {
  const inkPenalty =
    isTextLike && cand.summary.inkOverlap !== undefined
      ? Math.max(0, INK_TARGET_THRESHOLD - cand.summary.inkOverlap) * 120
      : 0;

  if (hasMetric && cand.summary.ssim2 !== undefined && Number.isFinite(cand.summary.ssim2)) {
    return cand.summary.ssim2 - inkPenalty;
  }
  // Conservative proxy strictly for internal candidate ranking (never emitted as ssim2).
  return cand.summary.quality * Math.pow(cand.scale, 0.7) - inkPenalty;
}

function pickBetterFeasible(
  candidates: InternalCandidate[],
  maxBytes: number,
  minBytes: number,
  isTextLike: boolean,
): InternalCandidate | null {
  const feasible = candidates.filter((c) => c.summary.bytes <= maxBytes);
  if (feasible.length === 0) return null;

  const hasAnyMetric = feasible.some(
    (c) => c.summary.ssim2 !== undefined && Number.isFinite(c.summary.ssim2),
  );
  // Avoid breaking thin text/line strokes whenever any stroke-preserving feasible candidate exists.
  const strokeSafe = isTextLike
    ? feasible.filter(
        (c) => c.summary.inkOverlap === undefined || c.summary.inkOverlap >= INK_REJECT_THRESHOLD,
      )
    : feasible;
  const pool = strokeSafe.length > 0 ? strokeSafe : feasible;

  let best = pool[0]!;
  let bestScore = candidateEffectiveScore(best, isTextLike, hasAnyMetric);

  for (let i = 1; i < pool.length; i++) {
    const cand = pool[i]!;
    const score = candidateEffectiveScore(cand, isTextLike, hasAnyMetric);
    const diff = score - bestScore;
    if (diff > 0.15) {
      best = cand;
      bestScore = score;
    } else if (Math.abs(diff) <= 0.15) {
      const candMeetsMin = cand.summary.bytes >= minBytes;
      const bestMeetsMin = best.summary.bytes >= minBytes;
      if (candMeetsMin && !bestMeetsMin) {
        best = cand;
        bestScore = score;
      } else if (candMeetsMin === bestMeetsMin) {
        if (candMeetsMin && cand.summary.bytes < best.summary.bytes) {
          best = cand;
          bestScore = score;
        } else if (!candMeetsMin && cand.summary.bytes > best.summary.bytes) {
          best = cand;
          bestScore = score;
        }
      }
    }
  }

  return best;
}

function pickSmallestCandidate(candidates: InternalCandidate[]): InternalCandidate | null {
  if (candidates.length === 0) return null;
  let best = candidates[0]!;
  for (let i = 1; i < candidates.length; i++) {
    const cand = candidates[i]!;
    if (cand.summary.bytes < best.summary.bytes) {
      best = cand;
    }
  }
  return best;
}

async function encodeSingle(
  ctx: EvalContext,
  pixels: PixelBuffer,
  scale: number,
  format: ImageOutputFormat,
  quality: number,
  label: 'baseline' | 'joint',
  opts: {
    chroma?: ChromaSubsampling;
    grayscale?: boolean;
    lossless?: boolean;
    isQualityOnlyBaseline?: boolean;
    skipScore?: boolean;
  },
): Promise<InternalCandidate> {
  const chroma: ChromaSubsampling | undefined =
    format === 'jpeg' ? (opts.chroma ?? '4:2:0') : undefined;
  const grayscale = Boolean(opts.grayscale);

  const encoded =
    format === 'jpeg'
      ? await ctx.deps.registry.encodeImage(pixels, {
          format: 'jpeg',
          quality,
          chroma: chroma ?? '4:2:0',
          progressive: false,
          grayscale,
        })
      : format === 'webp'
        ? await ctx.deps.registry.encodeImage(pixels, {
            format: 'webp',
            quality,
            lossless: opts.lossless,
          })
        : await ctx.deps.registry.encodeImage(pixels, {
            format: 'png',
            quantized: false,
            optimizeLossless: true,
          });

  ctx.evaluations++;
  const scored = opts.skipScore
    ? {}
    : await evaluateCandidateBytes(ctx, format, encoded.bytes);

  return {
    bytes: encoded.bytes,
    scale,
    lossless: format === 'png' ? true : Boolean(opts.lossless),
    summary: {
      label,
      format,
      width: pixels.width,
      height: pixels.height,
      quality,
      ...(chroma ? { chroma } : {}),
      grayscale,
      bytes: encoded.bytes.byteLength,
      ...(scored.ssim2 !== undefined ? { ssim2: scored.ssim2 } : {}),
      ...(scored.inkOverlap !== undefined ? { inkOverlap: scored.inkOverlap } : {}),
      ...(scale < 0.999 ? { scaled: true } : {}),
      ...(opts.isQualityOnlyBaseline ? { isQualityOnlyBaseline: true } : {}),
    },
  };
}

interface SearchQualityParams {
  ctx: EvalContext;
  pixels: PixelBuffer;
  scale: number;
  format: 'jpeg' | 'webp';
  maxBytes: number;
  targetBytes: number;
  chroma?: ChromaSubsampling;
  grayscale?: boolean;
  label: 'baseline' | 'joint';
  isQualityOnlyBaseline?: boolean;
  canContinue: () => boolean;
  maxSteps?: number;
  scoreIntermediate?: boolean;
}

/**
 * Secant search on `ln(bytes)` vs `quality` with bisection safeguard.
 * Non-monotonic safety: collects every candidate evaluated and returns all of them.
 */
async function searchQualityForBudget(params: SearchQualityParams): Promise<{
  candidates: InternalCandidate[];
  bestFeasible: InternalCandidate | null;
}> {
  const {
    ctx,
    pixels,
    scale,
    format,
    maxBytes,
    targetBytes,
    chroma,
    grayscale,
    label,
    isQualityOnlyBaseline,
    canContinue,
  } = params;
  const maxSteps = params.maxSteps ?? 7;
  const scoreMid = params.scoreIntermediate ?? false;

  const evaluated = new Map<number, InternalCandidate>();
  const allCandidates: InternalCandidate[] = [];
  let bestFeasible: InternalCandidate | null = null;

  const evalQ = async (q: number, skipScore: boolean): Promise<InternalCandidate> => {
    const clampedQ = Math.max(1, Math.min(100, Math.round(q)));
    const existing = evaluated.get(clampedQ);
    if (existing) {
      if (!skipScore && existing.summary.ssim2 === undefined && ctx.metric) {
        const rescored = await evaluateCandidateBytes(
          ctx,
          format,
          existing.bytes,
        );
        if (rescored.ssim2 !== undefined) existing.summary.ssim2 = rescored.ssim2;
        if (rescored.inkOverlap !== undefined) existing.summary.inkOverlap = rescored.inkOverlap;
      }
      return existing;
    }

    const cand = await encodeSingle(ctx, pixels, scale, format, clampedQ, label, {
      chroma,
      grayscale,
      isQualityOnlyBaseline,
      skipScore,
    });
    evaluated.set(clampedQ, cand);
    allCandidates.push(cand);
    if (cand.summary.bytes <= maxBytes) {
      if (!bestFeasible || cand.summary.quality > bestFeasible.summary.quality) {
        bestFeasible = cand;
      }
    }
    return cand;
  };

  const bppLimit = maxBytes / Math.max(1, pixels.width * pixels.height);
  const scoreBestFeasible = async () => {
    if (bestFeasible) {
      const bf: InternalCandidate = bestFeasible;
      if (bf.summary.ssim2 === undefined && (ctx.metric || ctx.isTextLike)) {
        const scored = await evaluateCandidateBytes(ctx, format, bf.bytes);
        if (scored.ssim2 !== undefined) bf.summary.ssim2 = scored.ssim2;
        if (scored.inkOverlap !== undefined) bf.summary.inkOverlap = scored.inkOverlap;
      }
    }
  };

  let qLo = 15;
  let qHi = 95;
  let cLo: InternalCandidate;
  let cHi: InternalCandidate;
  let steps = 0;

  if (bppLimit < 0.008) {
    // Extremely tight byte-per-pixel target (e.g. 48 MP -> 100 KB): probe q=1 first to fail fast!
    qLo = 1;
    cLo = await evalQ(1, !scoreMid);
    steps = 1;
    if (cLo.summary.bytes > maxBytes || !canContinue()) {
      return { candidates: allCandidates, bestFeasible };
    }
    qHi = 20;
    cHi = await evalQ(qHi, !scoreMid);
    steps = 2;
    if (cHi.summary.bytes <= maxBytes) {
      qLo = qHi;
      cLo = cHi;
      qHi = 95;
      if (!canContinue()) {
        await scoreBestFeasible();
        return { candidates: allCandidates, bestFeasible };
      }
      cHi = await evalQ(qHi, !scoreMid);
      steps = 3;
      if (cHi.summary.bytes <= maxBytes) {
        await scoreBestFeasible();
        return { candidates: allCandidates, bestFeasible };
      }
    }
  } else if (bppLimit < 0.025) {
    // Tight target (e.g. 12 MP -> 50/100 KB): skip useless q=95 probe and start at q=15.
    cLo = await evalQ(qLo, !scoreMid);
    steps = 1;
    if (cLo.summary.bytes > maxBytes) {
      if (canContinue()) {
        qLo = 1;
        cLo = await evalQ(1, true);
        steps = 2;
      }
      if (cLo.summary.bytes > maxBytes || !canContinue()) {
        await scoreBestFeasible();
        return { candidates: allCandidates, bestFeasible };
      }
      qHi = 15;
      cHi = evaluated.get(15)!;
    } else {
      if (!canContinue()) {
        await scoreBestFeasible();
        return { candidates: allCandidates, bestFeasible };
      }
      qHi = 55;
      cHi = await evalQ(qHi, !scoreMid);
      steps = 2;
      if (cHi.summary.bytes <= maxBytes && canContinue()) {
        qLo = qHi;
        cLo = cHi;
        qHi = 95;
        cHi = await evalQ(qHi, !scoreMid);
        steps = 3;
        if (cHi.summary.bytes <= maxBytes) {
          await scoreBestFeasible();
          return { candidates: allCandidates, bestFeasible };
        }
      }
    }
  } else {
    cHi = await evalQ(qHi, !scoreMid);
    steps = 1;
    if (cHi.summary.bytes <= maxBytes) {
      // Already fits at q=95; probe q=100 if below target for maximum headroom.
      if (cHi.summary.bytes < targetBytes && canContinue()) {
        await evalQ(100, true);
      }
      await scoreBestFeasible();
      return { candidates: allCandidates, bestFeasible };
    }

    if (!canContinue()) {
      return { candidates: allCandidates, bestFeasible };
    }

    cLo = await evalQ(qLo, !scoreMid);
    steps = 2;
    if (cLo.summary.bytes > maxBytes) {
      // Fast-fail infeasible scale: check q=1 immediately; probe q=5 only if q=1 fits.
      if (canContinue()) {
        qLo = 1;
        cLo = await evalQ(1, true);
        steps = 3;
      }
      if (cLo.summary.bytes > maxBytes || !canContinue()) {
        await scoreBestFeasible();
        return { candidates: allCandidates, bestFeasible };
      }
      qHi = 15;
      cHi = evaluated.get(15)!;
    }
  }

  const lnTarget = Math.log(Math.max(1, targetBytes));

  while (qHi - qLo > 2 && steps < maxSteps && canContinue()) {
    const lnLo = Math.log(Math.max(1, cLo.summary.bytes));
    const lnHi = Math.log(Math.max(1, cHi.summary.bytes));
    let qNext: number;

    if (lnHi > lnLo && Number.isFinite(lnLo) && Number.isFinite(lnHi)) {
      const interpolated = qLo + ((lnTarget - lnLo) * (qHi - qLo)) / (lnHi - lnLo);
      qNext = Math.round(interpolated);
    } else {
      qNext = Math.floor((qLo + qHi) / 2);
    }

    // Bisection safeguard if secant step stalls or leaves bracket.
    if (qNext <= qLo || qNext >= qHi || evaluated.has(qNext)) {
      qNext = Math.floor((qLo + qHi) / 2);
    }
    if (evaluated.has(qNext)) {
      break;
    }

    const cand = await evalQ(qNext, !scoreMid);
    steps++;

    if (cand.summary.bytes <= maxBytes) {
      qLo = cand.summary.quality;
      cLo = cand;
    } else {
      qHi = cand.summary.quality;
      cHi = cand;
    }
  }

  if (bestFeasible) {
    const bf: InternalCandidate = bestFeasible;
    if (bf.summary.ssim2 === undefined && (ctx.metric || ctx.isTextLike)) {
      const scored = await evaluateCandidateBytes(ctx, format, bf.bytes);
      if (scored.ssim2 !== undefined) bf.summary.ssim2 = scored.ssim2;
      if (scored.inkOverlap !== undefined) bf.summary.inkOverlap = scored.inkOverlap;
    }
  }

  return { candidates: allCandidates, bestFeasible };
}

async function searchPngCandidates(
  ctx: EvalContext,
  pixels: PixelBuffer,
  scale: number,
  maxBytes: number,
  quantizers: PngQuantizer[],
  label: 'baseline' | 'joint',
  canContinue: () => boolean,
  isQualityOnlyBaseline = false,
): Promise<{ candidates: InternalCandidate[]; bestFeasible: InternalCandidate | null }> {
  const candidates: InternalCandidate[] = [];
  let bestFeasible: InternalCandidate | null = null;

  const track = (cand: InternalCandidate) => {
    candidates.push(cand);
    if (cand.summary.bytes <= maxBytes) {
      if (!bestFeasible || cand.summary.quality > bestFeasible.summary.quality) {
        bestFeasible = cand;
      }
    }
  };

  // Evaluate lossless PNG first.
  const lossless = await encodeSingle(ctx, pixels, scale, 'png', 100, label, {
    isQualityOnlyBaseline,
    skipScore: false,
  });
  track(lossless);
  if (lossless.summary.bytes <= maxBytes) {
    return { candidates, bestFeasible };
  }

  for (const quantizer of quantizers) {
    if (!canContinue()) break;
    for (const colors of PNG_PALETTE_STEPS) {
      if (!canContinue()) break;
      try {
        const res = await quantizer.quantize(pixels, colors, 0);
        ctx.evaluations++;
        const fits = res.bytes.byteLength <= maxBytes;
        const scored = fits
          ? await evaluateCandidateBytes(ctx, 'png', res.bytes)
          : {};
        const cand: InternalCandidate = {
          bytes: res.bytes,
          scale,
          lossless: false,
          summary: {
            label,
            format: 'png',
            width: pixels.width,
            height: pixels.height,
            quality: Math.round((Math.log2(Math.max(2, colors)) / 8) * 100),
            grayscale: false,
            bytes: res.bytes.byteLength,
            quantizer: quantizer.id,
            ...(scored.ssim2 !== undefined ? { ssim2: scored.ssim2 } : {}),
            ...(scored.inkOverlap !== undefined ? { inkOverlap: scored.inkOverlap } : {}),
            ...(scale < 0.999 ? { scaled: true } : {}),
            ...(isQualityOnlyBaseline ? { isQualityOnlyBaseline: true } : {}),
          },
        };
        track(cand);
        if (fits) {
          // Highest palette count fitting maxBytes found for this quantizer.
          break;
        }
      } catch {
        // skip quantizer failure on this palette size
      }
    }
  }

  return { candidates, bestFeasible };
}

/**
 * Plain quality-only baseline (fixed dimensions, JPEG 4:2:0, no scale sweep).
 * Exported directly so `scripts/bench.ts` can compare baseline vs joint optimisation fairly.
 */
export async function runQualityOnlyBaseline(
  inputPixels: PixelBuffer,
  options: BaselineOptions,
  deps: OptimizeDeps,
): Promise<BaselineResult> {
  const isPhoto = options.contentClass.kind === 'photo';
  const isTextLike = isTextLikeContent(options.contentClass);
  const metric = await resolveMetric(deps);

  const workPixels =
    options.fixedDimensions &&
    (inputPixels.width !== options.fixedDimensions.width ||
      inputPixels.height !== options.fixedDimensions.height)
      ? await deps.registry.resize(
          inputPixels,
          options.fixedDimensions.width,
          options.fixedDimensions.height,
          { linearRGB: isPhoto },
        )
      : inputPixels;

  const refDims = computeReferenceDims(
    inputPixels.width,
    inputPixels.height,
    options.fixedDimensions,
  );
  const refPixels =
    options.refPixels ??
    (inputPixels.width === refDims.width && inputPixels.height === refDims.height
      ? inputPixels
      : await deps.registry.resize(inputPixels, refDims.width, refDims.height, {
          linearRGB: isPhoto,
        }));

  const ctx: EvalContext = {
    deps,
    metric,
    refPixels,
    isPhoto,
    isTextLike,
    metricTileSize: options.metricTileSize ?? 256,
    metricMaxTiles: options.metricMaxTiles ?? 6,
    evaluations: 0,
    metricSucceeded: false,
  };

  const canContinue = () => !(deps.isCancelled?.() ?? false);
  const band = computeTargetBand(options.rule);
  const maxBytes = band.maxBytes;
  const targetBytes = band.idealBytes > 0 ? band.idealBytes : maxBytes;

  let chosen: InternalCandidate | null = null;

  if (options.format === 'png') {
    const res = await searchPngCandidates(
      ctx,
      workPixels,
      1,
      maxBytes,
      [deps.registry.upngQuantizer],
      'baseline',
      canContinue,
      true,
    );
    chosen =
      res.bestFeasible ?? pickSmallestCandidate(res.candidates);
  } else {
    const res = await searchQualityForBudget({
      ctx,
      pixels: workPixels,
      scale: 1,
      format: options.format,
      maxBytes,
      targetBytes,
      chroma: options.format === 'jpeg' ? '4:2:0' : undefined,
      grayscale: Boolean(options.forceGrayscale),
      label: 'baseline',
      isQualityOnlyBaseline: true,
      canContinue,
      maxSteps: 8,
    });
    chosen =
      res.bestFeasible ?? pickSmallestCandidate(res.candidates);
  }

  if (!chosen) {
    chosen = await encodeSingle(ctx, workPixels, 1, options.format, 50, 'baseline', {
      chroma: options.format === 'jpeg' ? '4:2:0' : undefined,
      grayscale: Boolean(options.forceGrayscale),
      isQualityOnlyBaseline: true,
    });
  } else if (chosen.summary.ssim2 === undefined && (metric || isTextLike)) {
    const scored = await evaluateCandidateBytes(
      ctx,
      options.format,
      chosen.bytes,
    );
    if (scored.ssim2 !== undefined) chosen.summary.ssim2 = scored.ssim2;
    if (scored.inkOverlap !== undefined) chosen.summary.inkOverlap = scored.inkOverlap;
  }

  return {
    bytes: chosen.bytes,
    summary: chosen.summary,
    ssim2: chosen.summary.ssim2,
    inkOverlap: chosen.summary.inkOverlap,
    evaluations: ctx.evaluations,
    qualityScoreAvailable: chosen.summary.ssim2 !== undefined,
  };
}

async function optimizePresetMode(
  input: OptimizeInput,
  deps: OptimizeDeps,
  ctx: EvalContext,
  workPixels: PixelBuffer,
  canContinue: () => boolean,
): Promise<{ chosen: InternalCandidate; diagnostics: Diagnostic[] }> {
  const diagnostics: Diagnostic[] = [];
  const thresholds = resolveThresholdMap(deps.presetThresholds);
  const floor = thresholds[input.qualityPreset];
  const preferredChroma: ChromaSubsampling = ctx.isPhoto ? '4:2:0' : '4:4:4';
  const colorVariants: boolean[] = input.forceGrayscale
    ? [true]
    : input.nearNeutral
      ? [false, true]
      : [false];

  const allCandidates: InternalCandidate[] = [];
  const canUseMetric =
    ctx.metric !== null &&
    ctx.refPixels.width >= MIN_METRIC_SIDE &&
    ctx.refPixels.height >= MIN_METRIC_SIDE;

  const grayCache = new Map<string, PixelBuffer>();
  const getVariantPixels = (gray: boolean): PixelBuffer => {
    if (!gray) return workPixels;
    const cached = grayCache.get('gray');
    if (cached) return cached;
    const converted = toGrayscale(workPixels);
    grayCache.set('gray', converted);
    return converted;
  };

  if (input.format === 'png') {
    const lossless = await encodeSingle(ctx, workPixels, 1, 'png', 100, 'joint', {});
    allCandidates.push(lossless);

    const quantizers = await resolveQuantizers(deps, input.preferredQuantizer, workPixels);
    if (canUseMetric) {
      for (const quantizer of quantizers) {
        if (!canContinue()) break;
        // Try palette sizes ascending to find smallest output clearing the SSIMULACRA2 floor.
        for (const colors of [...PNG_PALETTE_STEPS].reverse()) {
          if (!canContinue()) break;
          if (colors < 8 && input.qualityPreset === 'sharpest') continue;
          try {
            const res = await quantizer.quantize(workPixels, colors, 0);
            ctx.evaluations++;
            const scored = await evaluateCandidateBytes(
              ctx,
              'png',
              res.bytes,
            );
            const cand: InternalCandidate = {
              bytes: res.bytes,
              scale: 1,
              lossless: false,
              summary: {
                label: 'joint',
                format: 'png',
                width: workPixels.width,
                height: workPixels.height,
                quality: Math.round((Math.log2(Math.max(2, colors)) / 8) * 100),
                grayscale: false,
                bytes: res.bytes.byteLength,
                quantizer: quantizer.id,
                ...(scored.ssim2 !== undefined ? { ssim2: scored.ssim2 } : {}),
                ...(scored.inkOverlap !== undefined ? { inkOverlap: scored.inkOverlap } : {}),
              },
            };
            allCandidates.push(cand);
            const inkOk =
              !ctx.isTextLike ||
              cand.summary.inkOverlap === undefined ||
              cand.summary.inkOverlap >= 0.9;
            if (cand.summary.ssim2 !== undefined && cand.summary.ssim2 >= floor && inkOk) {
              break;
            }
          } catch {
            // continue with next palette size
          }
        }
      }
    } else if (input.qualityPreset === 'smallest' && ctx.isTextLike) {
      const quantizer = quantizers[0];
      if (quantizer) {
        try {
          const res = await quantizer.quantize(workPixels, 256, 0);
          ctx.evaluations++;
          const scored = await evaluateCandidateBytes(
            ctx,
            'png',
            res.bytes,
          );
          allCandidates.push({
            bytes: res.bytes,
            scale: 1,
            lossless: false,
            summary: {
              label: 'joint',
              format: 'png',
              width: workPixels.width,
              height: workPixels.height,
              quality: 100,
              grayscale: false,
              bytes: res.bytes.byteLength,
              quantizer: quantizer.id,
              ...(scored.inkOverlap !== undefined ? { inkOverlap: scored.inkOverlap } : {}),
            },
          });
        } catch {
          // keep lossless
        }
      }
    }

    if (canUseMetric) {
      const meeting = allCandidates.filter((c) => {
        const inkOk =
          !ctx.isTextLike ||
          c.summary.inkOverlap === undefined ||
          c.summary.inkOverlap >= 0.9;
        return c.summary.ssim2 !== undefined && c.summary.ssim2 >= floor && inkOk;
      });
      if (meeting.length > 0) {
        return { chosen: pickSmallestCandidate(meeting)!, diagnostics };
      }
    }
    if (input.qualityPreset === 'smallest' && !canUseMetric) {
      const smallest = pickSmallestCandidate(allCandidates);
      if (smallest) return { chosen: smallest, diagnostics };
    }
    return { chosen: lossless, diagnostics };
  }

  // JPEG / WebP preset mode
  if (!canUseMetric) {
    const q = fallbackQualityForPreset(input.qualityPreset);
    for (const gray of colorVariants) {
      if (!canContinue()) break;
      const cand = await encodeSingle(
        ctx,
        getVariantPixels(gray),
        1,
        input.format,
        q,
        'joint',
        { chroma: preferredChroma, grayscale: gray },
      );
      allCandidates.push(cand);
    }
    const chosen = pickSmallestCandidate(allCandidates) ?? allCandidates[0]!;
    return { chosen, diagnostics };
  }

  for (const gray of colorVariants) {
    if (!canContinue()) break;
    const varPixels = getVariantPixels(gray);
    let qLo = 15;
    let qHi = 96;
    let bestMeeting: InternalCandidate | null = null;
    let steps = 0;

    while (qLo <= qHi && steps < 7 && canContinue()) {
      const qMid = steps === 0 ? fallbackQualityForPreset(input.qualityPreset) : Math.floor((qLo + qHi) / 2);
      const cand = await encodeSingle(ctx, varPixels, 1, input.format, qMid, 'joint', {
        chroma: preferredChroma,
        grayscale: gray,
      });
      allCandidates.push(cand);
      steps++;

      const inkOk =
        !ctx.isTextLike ||
        cand.summary.inkOverlap === undefined ||
        cand.summary.inkOverlap >= 0.9;
      if (cand.summary.ssim2 !== undefined && cand.summary.ssim2 >= floor && inkOk) {
        bestMeeting = cand;
        qHi = qMid - 1;
      } else {
        qLo = qMid + 1;
      }
      if (qHi - qLo < 2) break;
    }

    if (!bestMeeting && canContinue()) {
      const high = await encodeSingle(ctx, varPixels, 1, input.format, 96, 'joint', {
        chroma: preferredChroma,
        grayscale: gray,
      });
      allCandidates.push(high);
    }
  }

  const meeting = allCandidates.filter((c) => {
    const inkOk =
      !ctx.isTextLike ||
      c.summary.inkOverlap === undefined ||
      c.summary.inkOverlap >= 0.9;
    return c.summary.ssim2 !== undefined && c.summary.ssim2 >= floor && inkOk;
  });

  if (meeting.length > 0) {
    return { chosen: pickSmallestCandidate(meeting)!, diagnostics };
  }

  // No candidate met the floor — pick highest scoring candidate seen.
  let best = allCandidates[0]!;
  let bestScore = candidateEffectiveScore(best, ctx.isTextLike, true);
  for (let i = 1; i < allCandidates.length; i++) {
    const cand = allCandidates[i]!;
    const score = candidateEffectiveScore(cand, ctx.isTextLike, true);
    if (score > bestScore) {
      best = cand;
      bestScore = score;
    }
  }
  return { chosen: best, diagnostics };
}

/**
 * Unified content-aware image optimiser supporting:
 * - Mode A (`!makeItUnder && !rule`): smallest output meeting the SSIMULACRA2 preset floor.
 * - Mode B (`makeItUnder || rule`): joint search over `(scale, quality, chroma, grayscale, quantizer)`
 *   with secant + bisection on `ln(bytes)`, fair reference-size evaluation, anytime budget,
 *   quality-only baseline comparison, and `minBytes` uplift + JPEG COM padding.
 */
export async function optimizeImage(
  inputPixels: PixelBuffer,
  input: OptimizeInput,
  deps: OptimizeDeps,
): Promise<OptimizeOutput> {
  const now = deps.now ?? (() => performance.now());
  const budgetMs = input.budgetMs ?? 3000;
  const deadline = now() + budgetMs;
  const canContinue = () => !(deps.isCancelled?.() ?? false) && now() < deadline;

  const isPhoto = input.contentClass.kind === 'photo';
  const isTextLike = isTextLikeContent(input.contentClass);
  const metric = await resolveMetric(deps);

  const workPixels =
    input.fixedDimensions &&
    (inputPixels.width !== input.fixedDimensions.width ||
      inputPixels.height !== input.fixedDimensions.height)
      ? await deps.registry.resize(
          inputPixels,
          input.fixedDimensions.width,
          input.fixedDimensions.height,
          { linearRGB: isPhoto },
        )
      : inputPixels;

  const refDims = computeReferenceDims(
    inputPixels.width,
    inputPixels.height,
    input.fixedDimensions,
  );
  const refPixels =
    inputPixels.width === refDims.width && inputPixels.height === refDims.height
      ? inputPixels
      : await deps.registry.resize(inputPixels, refDims.width, refDims.height, {
          linearRGB: isPhoto,
        });

  const ctx: EvalContext = {
    deps,
    metric,
    refPixels,
    isPhoto,
    isTextLike,
    metricTileSize: input.metricTileSize ?? 256,
    metricMaxTiles: input.metricMaxTiles ?? 6,
    evaluations: 0,
    metricSucceeded: false,
  };

  deps.onProgress?.(0.05);

  // Mode A: Preset without size limit
  if (!input.makeItUnder && !input.rule) {
    const presetRes = await optimizePresetMode(
      input,
      deps,
      ctx,
      workPixels,
      canContinue,
    );
    const chosen = presetRes.chosen;
    const scoreAvailable = chosen.summary.ssim2 !== undefined;
    const qualityBand = classifyQualityBand({
      lossless: chosen.lossless,
      ssim2: chosen.summary.ssim2,
      inkOverlap: chosen.summary.inkOverlap,
      jpegQuality: chosen.summary.quality,
      scale: chosen.scale,
    });
    deps.onProgress?.(1, chosen.summary.bytes);
    return {
      bytes: chosen.bytes,
      width: chosen.summary.width,
      height: chosen.summary.height,
      format: input.format,
      chosen: chosen.summary,
      ssim2: chosen.summary.ssim2,
      inkOverlap: chosen.summary.inkOverlap,
      qualityBand,
      qualityScoreAvailable: scoreAvailable,
      paddedComBytes: 0,
      evaluations: ctx.evaluations,
      timedOut: now() >= deadline,
      diagnostics: presetRes.diagnostics,
    };
  }

  // Mode B: "Make it under" / Rule target search
  const rule: FormRule = input.rule ?? {
    maxBytes: Math.max(1024, 100_000),
    formats: [input.format],
  };
  const band = computeTargetBand(rule);
  const maxBytes = band.maxBytes;
  const minBytes = band.minBytes;
  const targetBytes = band.idealBytes > 0 ? band.idealBytes : maxBytes;
  const diagnostics: Diagnostic[] = [];

  if (band.kbWindowConflict) {
    diagnostics.push({
      code: 'rule-kb-window-conflict',
      severity: 'warn',
      params: { minBytes, maxBytes },
    });
  }

  // For zero budget, emit a single quick encode and return immediately.
  if (budgetMs <= 0) {
    const single = await encodeSingle(
      ctx,
      workPixels,
      1,
      input.format,
      fallbackQualityForPreset(input.qualityPreset),
      'baseline',
      {
        chroma: input.format === 'jpeg' ? (isPhoto ? '4:2:0' : '4:4:4') : undefined,
        grayscale: Boolean(input.forceGrayscale),
        skipScore: true,
      },
    );
    return {
      bytes: single.bytes,
      width: single.summary.width,
      height: single.summary.height,
      format: input.format,
      chosen: single.summary,
      baseline: single.summary,
      baselineBytes: single.bytes,
      qualityBand: classifyQualityBand({
        lossless: single.lossless,
        jpegQuality: single.summary.quality,
        scale: 1,
      }),
      qualityScoreAvailable: false,
      paddedComBytes: 0,
      evaluations: ctx.evaluations,
      timedOut: true,
      diagnostics,
    };
  }

  // Always compute plain quality-only baseline first for fair comparison & benchmarking.
  const baselineRes = await runQualityOnlyBaseline(
    inputPixels,
    {
      format: input.format,
      rule,
      contentClass: input.contentClass,
      forceGrayscale: input.forceGrayscale,
      fixedDimensions: input.fixedDimensions,
      metricTileSize: ctx.metricTileSize,
      metricMaxTiles: ctx.metricMaxTiles,
      refPixels,
    },
    deps,
  );
  ctx.evaluations += baselineRes.evaluations;

  const baselineCandidate: InternalCandidate = {
    bytes: baselineRes.bytes,
    summary: baselineRes.summary,
    scale: 1,
    lossless: input.format === 'png' && baselineRes.summary.quantizer === undefined,
  };
  const allCandidates: InternalCandidate[] = [baselineCandidate];
  let bestBytesSoFar =
    baselineCandidate.summary.bytes <= maxBytes ? baselineCandidate.summary.bytes : undefined;
  deps.onProgress?.(0.25, bestBytesSoFar);

  const refScale =
    workPixels.width > 0
      ? Math.min(1, refPixels.width / workPixels.width)
      : 1;

  // Ensure the joint search still gets a slice to probe target-aware downscales
  // when a multi-megapixel baseline either failed OR only fit at low quality (<75 / ssim2 < 78).
  const baselineWeakOrFailed =
    baselineCandidate.summary.bytes > maxBytes ||
    (baselineCandidate.summary.ssim2 !== undefined
      ? baselineCandidate.summary.ssim2 < 78
      : baselineCandidate.summary.quality < 65);
  const jointDeadline =
    !input.fixedDimensions && baselineWeakOrFailed
      ? Math.max(deadline, now() + Math.min(budgetMs, 1500))
      : deadline;
  const canContinueJoint = () => !(deps.isCancelled?.() ?? false) && now() < jointDeadline;

  const resizeCache = new Map<string, PixelBuffer>();
  resizeCache.set(`${workPixels.width}x${workPixels.height}:0`, workPixels);
  if (refScale < 0.999) {
    resizeCache.set(`${refPixels.width}x${refPixels.height}:0`, refPixels);
  }

  const getScaledPixels = async (scale: number, grayscale: boolean): Promise<PixelBuffer> => {
    const targetW =
      scale >= 0.999 ? workPixels.width : Math.max(1, Math.round(workPixels.width * scale));
    const targetH =
      scale >= 0.999 ? workPixels.height : Math.max(1, Math.round(workPixels.height * scale));
    const key = `${targetW}x${targetH}:${grayscale ? 1 : 0}`;
    const existing = resizeCache.get(key);
    if (existing) return existing;

    const baseKey = `${targetW}x${targetH}:0`;
    let base = resizeCache.get(baseKey);
    if (!base) {
      // Hierarchical resize: downscale from cached `refPixels` (<=1600px) instead of 12-48 MP source!
      const resizeSrc =
        refScale < 0.999 &&
        targetW <= refPixels.width &&
        targetH <= refPixels.height
          ? refPixels
          : workPixels;
      base = await deps.registry.resize(resizeSrc, targetW, targetH, {
        linearRGB: isPhoto,
      });
      resizeCache.set(baseKey, base);
    }
    if (!grayscale) return base;
    const gray = toGrayscale(base);
    resizeCache.set(key, gray);
    return gray;
  };

  // For near-neutral text/documents, test grayscale first so tight targets preserve crisp 4:4:4 edges faster.
  const grayChoices: boolean[] = input.forceGrayscale
    ? [true]
    : input.nearNeutral
      ? isTextLike
        ? [true, false]
        : [false, true]
      : [false];

  const chromaChoices: ChromaSubsampling[] =
    input.format === 'jpeg'
      ? isPhoto
        ? ['4:2:0']
        : ['4:4:4', '4:2:0']
      : ['4:2:0'];

  // Skip deep scale sweeps only when baseline is already near-perfect at full resolution.
  const baselineAlreadyHigh =
    baselineCandidate.summary.bytes <= maxBytes &&
    (baselineCandidate.summary.ssim2 !== undefined
      ? baselineCandidate.summary.ssim2 >= 85
      : baselineCandidate.summary.quality >= 88);

  const scales = input.fixedDimensions
    ? [1]
    : baselineAlreadyHigh
      ? [1]
      : buildTargetAwareScaleGrid(
          workPixels.width,
          workPixels.height,
          maxBytes,
          input.format,
          isPhoto,
          refScale,
        );

  const quantizers =
    input.format === 'png'
      ? await resolveQuantizers(deps, input.preferredQuantizer, workPixels)
      : [];

  let scaleIdx = 0;
  for (const scale of scales) {
    if (!canContinueJoint()) break;
    scaleIdx++;

    if (input.format === 'png') {
      const scaled = await getScaledPixels(scale, Boolean(input.forceGrayscale));
      const res = await searchPngCandidates(
        ctx,
        scaled,
        scale,
        maxBytes,
        quantizers,
        'joint',
        canContinueJoint,
      );
      allCandidates.push(...res.candidates);
      if (
        res.bestFeasible &&
        (bestBytesSoFar === undefined || res.bestFeasible.summary.bytes <= maxBytes)
      ) {
        bestBytesSoFar = res.bestFeasible.summary.bytes;
      }
    } else {
      for (const gray of grayChoices) {
        if (!canContinueJoint()) break;
        const scaled = await getScaledPixels(scale, gray);
        for (const chroma of chromaChoices) {
          if (!canContinueJoint()) break;
          // Avoid re-running exact baseline config on scale 1 when baseline already ran.
          if (
            scale >= 0.999 &&
            input.format === 'jpeg' &&
            chroma === '4:2:0' &&
            gray === Boolean(input.forceGrayscale)
          ) {
            continue;
          }
          if (
            scale >= 0.999 &&
            input.format === 'webp' &&
            gray === Boolean(input.forceGrayscale)
          ) {
            continue;
          }
          const res = await searchQualityForBudget({
            ctx,
            pixels: scaled,
            scale,
            format: input.format,
            maxBytes,
            targetBytes,
            chroma: input.format === 'jpeg' ? chroma : undefined,
            grayscale: gray,
            label: 'joint',
            canContinue: canContinueJoint,
            maxSteps: 6,
          });
          allCandidates.push(...res.candidates);
          if (res.bestFeasible) {
            bestBytesSoFar = res.bestFeasible.summary.bytes;
          }
        }
      }
    }

    deps.onProgress?.(0.25 + 0.55 * (scaleIdx / Math.max(1, scales.length)), bestBytesSoFar);
  }

  // Refine around best scale midpoint when unconstrained and time remains.
  if (!input.fixedDimensions && scales.length >= 2 && canContinueJoint()) {
    const prelim = pickBetterFeasible(allCandidates, maxBytes, minBytes, isTextLike);
    if (prelim && input.format !== 'png') {
      const idx = scales.findIndex((s) => Math.abs(s - prelim.scale) < 0.001);
      const neighborScales: number[] = [];
      if (idx > 0) {
        neighborScales.push(Math.sqrt(scales[idx]! * scales[idx - 1]!));
      }
      if (idx >= 0 && idx < scales.length - 1) {
        neighborScales.push(Math.sqrt(scales[idx]! * scales[idx + 1]!));
      }
      for (const ns of neighborScales) {
        if (!canContinueJoint()) break;
        const scaled = await getScaledPixels(ns, prelim.summary.grayscale);
        const res = await searchQualityForBudget({
          ctx,
          pixels: scaled,
          scale: ns,
          format: input.format,
          maxBytes,
          targetBytes,
          chroma: input.format === 'jpeg' ? prelim.summary.chroma : undefined,
          grayscale: prelim.summary.grayscale,
          label: 'joint',
          canContinue: canContinueJoint,
          maxSteps: 5,
        });
        allCandidates.push(...res.candidates);
      }
    }
  }

  let winner =
    pickBetterFeasible(allCandidates, maxBytes, minBytes, isTextLike) ??
    pickSmallestCandidate(allCandidates) ??
    baselineCandidate;

  // Explicitly prefer baseline when it is feasible and ties or beats the joint winner.
  if (
    baselineCandidate.summary.bytes <= maxBytes &&
    winner.summary.label === 'joint'
  ) {
    const hasMetric =
      baselineCandidate.summary.ssim2 !== undefined &&
      winner.summary.ssim2 !== undefined;
    const baseScore = candidateEffectiveScore(baselineCandidate, isTextLike, hasMetric);
    const winScore = candidateEffectiveScore(winner, isTextLike, hasMetric);
    if (baseScore >= winScore - 0.05) {
      winner = baselineCandidate;
    }
  }

  if (winner.summary.label === 'baseline') {
    diagnostics.push({ code: 'baseline-used', severity: 'info' });
  }

  // Minimum file size uplift (never alter required pixel dimensions!).
  let paddedComBytes = 0;
  let finalBytes = winner.bytes;
  if (minBytes > 0 && !band.kbWindowConflict && finalBytes.byteLength < minBytes) {
    if (input.format === 'jpeg' || input.format === 'webp') {
      const liftTrials: { chroma?: ChromaSubsampling; grayscale: boolean }[] = [];
      if (winner.summary.quality < 100) {
        liftTrials.push({
          chroma: input.format === 'jpeg' ? winner.summary.chroma : undefined,
          grayscale: winner.summary.grayscale,
        });
      }
      if (input.format === 'jpeg' && winner.summary.chroma !== '4:4:4') {
        liftTrials.push({ chroma: '4:4:4', grayscale: winner.summary.grayscale });
      }
      if (input.format === 'jpeg' && winner.summary.grayscale && !input.forceGrayscale) {
        liftTrials.push({ chroma: '4:4:4', grayscale: false });
      }

      for (const trial of liftTrials) {
        if (!canContinue() || finalBytes.byteLength >= minBytes) break;
        const liftPixels = await getScaledPixels(winner.scale, trial.grayscale);
        for (const q of [96, 98, 100]) {
          if (!canContinue()) break;
          const lifted = await encodeSingle(ctx, liftPixels, winner.scale, input.format, q, 'joint', {
            chroma: trial.chroma,
            grayscale: trial.grayscale,
            skipScore: true,
          });
          if (lifted.summary.bytes <= maxBytes && lifted.summary.bytes > finalBytes.byteLength) {
            winner = lifted;
            finalBytes = lifted.bytes;
          }
          if (finalBytes.byteLength >= minBytes) break;
        }
      }
    }

    if (finalBytes.byteLength < minBytes && input.format === 'jpeg' && !input.skipComPadding) {
      const padRes = padJpegWithCom(finalBytes, minBytes, maxBytes);
      if (padRes.paddedBytes > 0) {
        finalBytes = padRes.bytes;
        paddedComBytes = padRes.paddedBytes;
        winner = {
          ...winner,
          bytes: finalBytes,
          summary: {
            ...winner.summary,
            bytes: finalBytes.byteLength,
            paddedBytes: paddedComBytes,
          },
        };
        diagnostics.push({
          code: 'com-padding-applied',
          severity: 'info',
          params: { bytes: paddedComBytes },
        });
      }
    }
  }

  if (finalBytes.byteLength > maxBytes) {
    diagnostics.push({
      code: 'size-above-max',
      severity: 'error',
      params: {
        size: formatBytes(finalBytes.byteLength),
        max: formatBytes(maxBytes),
        actualBytes: finalBytes.byteLength,
        maxBytes,
      },
    });
  } else if (!input.skipComPadding && minBytes > 0 && !band.kbWindowConflict && finalBytes.byteLength < minBytes) {
    diagnostics.push({
      code: 'size-below-min',
      severity: 'error',
      params: {
        size: formatBytes(finalBytes.byteLength),
        min: formatBytes(minBytes),
        actualBytes: finalBytes.byteLength,
        minBytes,
      },
    });
  }

  const qualityScoreAvailable = winner.summary.ssim2 !== undefined;
  const qualityBand = classifyQualityBand({
    lossless: winner.lossless,
    ssim2: winner.summary.ssim2,
    inkOverlap: winner.summary.inkOverlap,
    jpegQuality: winner.summary.quality,
    scale: winner.scale,
  });

  deps.onProgress?.(1, finalBytes.byteLength);

  return {
    bytes: finalBytes,
    width: winner.summary.width,
    height: winner.summary.height,
    format: input.format,
    chosen: winner.summary,
    baseline: baselineRes.summary,
    baselineBytes: baselineRes.bytes,
    ssim2: winner.summary.ssim2,
    inkOverlap: winner.summary.inkOverlap,
    qualityBand,
    qualityScoreAvailable,
    paddedComBytes,
    evaluations: ctx.evaluations,
    timedOut: now() >= deadline,
    diagnostics,
  };
}
