import type { QualityBand } from '../types/index.ts';

export interface ClassifyQualityBandOptions {
  lossless?: boolean;
  ssim2?: number;
  inkOverlap?: number;
  jpegQuality?: number;
  scale?: number;
}

const BAND_ORDER: readonly QualityBand[] = [
  'lossless',
  'looks-identical',
  'very-close',
  'visibly-softer',
  'heavily-compressed',
];

function downgradeBand(band: QualityBand, steps: number): QualityBand {
  if (band === 'lossless') return band;
  const idx = BAND_ORDER.indexOf(band);
  const next = Math.min(BAND_ORDER.length - 1, Math.max(1, idx + steps));
  return BAND_ORDER[next] ?? 'heavily-compressed';
}

function worstBand(a: QualityBand, b: QualityBand): QualityBand {
  return BAND_ORDER.indexOf(a) >= BAND_ORDER.indexOf(b) ? a : b;
}

/**
 * Maps SSIMULACRA2 (plus ink-overlap safeguard for text/line-art) to a typed `QualityBand`.
 * When `ssim2` is unavailable, applies a conservative fallback from quality/scale
 * without ever fabricating a numeric SSIMULACRA2 score.
 */
export function classifyQualityBand(opts: ClassifyQualityBandOptions): QualityBand {
  if (opts.lossless) {
    return 'lossless';
  }

  let band: QualityBand;
  if (opts.ssim2 !== undefined && Number.isFinite(opts.ssim2)) {
    const score = opts.ssim2;
    if (score >= 82) {
      band = 'looks-identical';
    } else if (score >= 68) {
      band = 'very-close';
    } else if (score >= 48) {
      band = 'visibly-softer';
    } else {
      band = 'heavily-compressed';
    }
  } else {
    const quality =
      opts.jpegQuality !== undefined && Number.isFinite(opts.jpegQuality)
        ? opts.jpegQuality
        : 75;
    const scale =
      opts.scale !== undefined && Number.isFinite(opts.scale) && opts.scale > 0
        ? opts.scale
        : 1;

    if (scale < 0.55 || quality < 45) {
      band = 'heavily-compressed';
    } else if (scale < 0.78 || quality < 68) {
      band = 'visibly-softer';
    } else if (scale < 0.96 || quality < 90) {
      band = 'very-close';
    } else {
      band = 'looks-identical';
    }
  }

  if (opts.inkOverlap !== undefined && Number.isFinite(opts.inkOverlap)) {
    const overlap = opts.inkOverlap;
    if (overlap < 0.72) {
      band = 'heavily-compressed';
    } else if (overlap < 0.85) {
      band = worstBand(downgradeBand(band, 1), 'visibly-softer');
    } else if (overlap < 0.92 && band === 'looks-identical') {
      band = 'very-close';
    }
  }

  return band;
}
