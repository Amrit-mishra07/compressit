import { PDFDocument } from '@cantoo/pdf-lib';
import { detectFormat } from '../core/magic';
import type { PerceptualMetric, PixelBuffer } from '../types/codecs';
import type { PdfImageCodecOps } from '../types/pdf';
import {
  allocateImageBudget,
  computeAvailableImageBudget,
  type AllocationSelection,
  type ImageBudgetGroup,
  type ImageParetoOption,
} from './allocator';
import { compositeRgbaOverWhite } from './imageStreams';

export type ImagesToPdfPageSize = 'fit' | 'a4';

export interface ImagePdfInput {
  bytes: Uint8Array;
  filename: string;
  mime?: string;
}

export interface ImagesToPdfProgress {
  phase: 'decoding' | 'optimizing' | 'assembling';
  fraction: number;
  imageIndex?: number;
  totalImages?: number;
  attempt?: number;
}

export interface ImagesToPdfOptions {
  maxBytes: number;
  pageSize?: ImagesToPdfPageSize;
  codecs: PdfImageCodecOps;
  isCancelled?: () => boolean;
  onProgress?: (progress: ImagesToPdfProgress) => void;
}

export interface ImagePdfCandidateMeta {
  imageIndex: number;
  filename: string;
  bytes: Uint8Array;
  embedFormat: 'jpeg' | 'png';
  width: number;
  height: number;
  scale: number;
  quality?: number;
  isOriginal: boolean;
}

export interface ImagePdfAllocationSummary {
  imageIndex: number;
  filename: string;
  optionId: string;
  bytes: number;
  score: number;
  width: number;
  height: number;
  scale: number;
  quality?: number;
  isOriginal: boolean;
}

export interface ImagesToPdfResult {
  bytes: Uint8Array;
  pageCount: number;
  outputBytes: number;
  metTarget: boolean;
  gapBytes: number;
  worstScore: number;
  allocations: ImagePdfAllocationSummary[];
}

const A4_WIDTH_PT = 595.28;
const A4_HEIGHT_PT = 841.89;
const MIN_IMAGE_SIDE = 16;
const MIN_METRIC_SIDE = 8;
const MAX_REF_LONG_SIDE = 320;
const MAX_FEEDBACK_RETRIES = 2;

const SCALE_LADDER = [1, 0.75, 0.5, 0.35] as const;
const QUALITY_LADDER = [86, 72, 56, 40, 26] as const;

type SupportedDecodeFormat = 'jpeg' | 'png' | 'webp' | 'heic';

function resolveDecodeFormat(input: ImagePdfInput): SupportedDecodeFormat {
  const detected = detectFormat(input.bytes);
  if (
    detected === 'jpeg' ||
    detected === 'png' ||
    detected === 'webp' ||
    detected === 'heic'
  ) {
    return detected;
  }
  const mime = (input.mime ?? '').toLowerCase();
  if (mime === 'image/jpeg' || mime === 'image/jpg') return 'jpeg';
  if (mime === 'image/png') return 'png';
  if (mime === 'image/webp') return 'webp';
  if (mime === 'image/heic' || mime === 'image/heif') return 'heic';
  throw new Error(
    `Unsupported image format for "${input.filename}" (detected: ${detected}, mime: ${input.mime ?? 'unknown'}).`,
  );
}

function flattenAlphaOverWhite(pixels: PixelBuffer): PixelBuffer {
  const count = pixels.width * pixels.height;
  const alpha = new Uint8Array(count);
  for (let i = 0; i < count; i++) {
    alpha[i] = pixels.data[i * 4 + 3] ?? 255;
  }
  return compositeRgbaOverWhite(pixels, alpha);
}

function assertNotCancelled(isCancelled?: () => boolean): void {
  if (isCancelled?.()) {
    throw new Error('cancelled');
  }
}

async function safeGetMetric(codecs: PdfImageCodecOps): Promise<PerceptualMetric | null> {
  try {
    const metric = await codecs.getMetric();
    if (!metric) return null;
    return (await metric.isAvailable()) ? metric : null;
  } catch {
    return null;
  }
}

async function buildRefProxy(
  pixels: PixelBuffer,
  codecs: PdfImageCodecOps,
): Promise<PixelBuffer> {
  const longSide = Math.max(pixels.width, pixels.height);
  if (longSide <= MAX_REF_LONG_SIDE) return pixels;
  const s = MAX_REF_LONG_SIDE / longSide;
  const rw = Math.max(1, Math.round(pixels.width * s));
  const rh = Math.max(1, Math.round(pixels.height * s));
  return codecs.resize(pixels, rw, rh, { linearRGB: false });
}

function buildScaleLadder(width: number, height: number): number[] {
  const minDim = Math.min(width, height);
  if (minDim <= MIN_IMAGE_SIDE) return [1];
  const minScale = Math.min(1, MIN_IMAGE_SIDE / minDim);
  const scales: number[] = [];
  const seen = new Set<string>();
  for (const s of SCALE_LADDER) {
    const clamped = Math.max(minScale, Math.min(1, s));
    const tw = Math.min(width, Math.max(1, Math.round(width * clamped)));
    const th = Math.min(height, Math.max(1, Math.round(height * clamped)));
    const key = `${tw}x${th}`;
    if (!seen.has(key)) {
      seen.add(key);
      scales.push(clamped);
    }
  }
  return scales.length > 0 ? scales : [1];
}

async function scoreCandidate(
  refPixels: PixelBuffer,
  candPixels: PixelBuffer,
  codecs: PdfImageCodecOps,
  metric: PerceptualMetric | null,
  quality: number,
  scale: number,
): Promise<number> {
  if (
    metric &&
    refPixels.width >= MIN_METRIC_SIDE &&
    refPixels.height >= MIN_METRIC_SIDE
  ) {
    try {
      const aligned =
        candPixels.width === refPixels.width && candPixels.height === refPixels.height
          ? candPixels
          : await codecs.resize(candPixels, refPixels.width, refPixels.height, {
              linearRGB: false,
            });
      const proxyLongSide = Math.max(refPixels.width, refPixels.height);
      const res = await metric.score(refPixels, aligned, {
        tileSize: proxyLongSide,
        maxTiles: 1,
      });
      if (Number.isFinite(res.score)) {
        return Math.min(99.99, res.score);
      }
    } catch {
      // fall through to proxy score
    }
  }
  return Math.min(99.99, quality * Math.pow(scale, 0.7));
}

interface PreparedPageImage {
  originalWidth: number;
  originalHeight: number;
  group: ImageBudgetGroup<ImagePdfCandidateMeta>;
}

async function assemblePdf(
  prepared: readonly PreparedPageImage[],
  selections: readonly AllocationSelection<ImagePdfCandidateMeta>[],
  pageSize: ImagesToPdfPageSize,
): Promise<Uint8Array> {
  const doc = await PDFDocument.create({ updateMetadata: false });

  for (let i = 0; i < selections.length; i++) {
    const pageInfo = prepared[i]!;
    const meta = selections[i]!.option.meta;
    if (!meta) {
      throw new Error(`Missing candidate metadata for page ${i + 1}.`);
    }

    const embedded =
      meta.embedFormat === 'png'
        ? await doc.embedPng(meta.bytes)
        : await doc.embedJpg(meta.bytes);

    const origW = Math.max(1, pageInfo.originalWidth);
    const origH = Math.max(1, pageInfo.originalHeight);

    if (pageSize === 'a4') {
      const page = doc.addPage([A4_WIDTH_PT, A4_HEIGHT_PT]);
      // Scale down to fit A4 while preserving aspect ratio; never upscale beyond pixel size.
      const fitScale = Math.min(1, A4_WIDTH_PT / origW, A4_HEIGHT_PT / origH);
      const drawW = origW * fitScale;
      const drawH = origH * fitScale;
      const x = (A4_WIDTH_PT - drawW) / 2;
      const y = (A4_HEIGHT_PT - drawH) / 2;
      page.drawImage(embedded, { x, y, width: drawW, height: drawH });
    } else {
      const page = doc.addPage([origW, origH]);
      page.drawImage(embedded, { x: 0, y: 0, width: origW, height: origH });
    }
  }

  return doc.save({ useObjectStreams: true });
}

function summarizeAllocations(
  selections: readonly AllocationSelection<ImagePdfCandidateMeta>[],
): ImagePdfAllocationSummary[] {
  return selections.map((sel) => {
    const meta = sel.option.meta!;
    return {
      imageIndex: meta.imageIndex,
      filename: meta.filename,
      optionId: sel.option.id,
      bytes: sel.option.bytes,
      score: sel.option.score,
      width: meta.width,
      height: meta.height,
      scale: meta.scale,
      ...(meta.quality !== undefined ? { quality: meta.quality } : {}),
      isOriginal: meta.isOriginal,
    };
  });
}

function estimateStructuralOverhead(pageCount: number): number {
  return 1024 + pageCount * 512;
}

/**
 * Builds a single PDF from input images under `opts.maxBytes`.
 *
 * - Decodes via `opts.codecs.decodeImage`, never upscales.
 * - Generates a compact `(bytes, score)` Pareto frontier per image (including
 *   `keep-original` when embeddable directly as JPEG/PNG).
 * - Allocates byte budget max-min across pages using Stage 2 `allocateImageBudget()`
 *   and `computeAvailableImageBudget()`.
 * - Verifies actual serialized PDF bytes and shrinks the budget up to 2 retries
 *   if over `opts.maxBytes`.
 */
export async function buildPdfFromImages(
  images: readonly ImagePdfInput[],
  opts: ImagesToPdfOptions,
): Promise<ImagesToPdfResult> {
  if (images.length === 0) {
    throw new Error('At least one image is required to build a PDF.');
  }

  const maxBytes = Number.isFinite(opts.maxBytes) ? Math.max(0, Math.floor(opts.maxBytes)) : 0;
  const pageSize: ImagesToPdfPageSize = opts.pageSize ?? 'fit';
  const metric = await safeGetMetric(opts.codecs);

  const prepared: PreparedPageImage[] = [];

  for (let i = 0; i < images.length; i++) {
    assertNotCancelled(opts.isCancelled);
    const input = images[i]!;
    const format = resolveDecodeFormat(input);

    opts.onProgress?.({
      phase: 'decoding',
      fraction: i / images.length,
      imageIndex: i,
      totalImages: images.length,
    });

    const decoded = await opts.codecs.decodeImage(format, input.bytes, {
      allowCanvas: false,
    });
    const basePixels: PixelBuffer = decoded.hadAlpha
      ? flattenAlphaOverWhite(decoded.pixels)
      : decoded.pixels;

    const origW = basePixels.width;
    const origH = basePixels.height;
    const refPixels = metric ? await buildRefProxy(basePixels, opts.codecs) : basePixels;

    const options: ImageParetoOption<ImagePdfCandidateMeta>[] = [];

    // Include keep-original directly when pdf-lib supports native embedding.
    if (format === 'jpeg' || format === 'png') {
      options.push({
        id: 'keep-original',
        bytes: input.bytes.byteLength,
        score: 100,
        isOriginal: true,
        isLossless: true,
        meta: {
          imageIndex: i,
          filename: input.filename,
          bytes: input.bytes,
          embedFormat: format,
          width: origW,
          height: origH,
          scale: 1,
          isOriginal: true,
        },
      });
    }

    const scales = buildScaleLadder(origW, origH);
    const encodedCache = new Map<string, PixelBuffer>();

    for (const scale of scales) {
      assertNotCancelled(opts.isCancelled);
      const targetW = Math.min(origW, Math.max(1, Math.round(origW * scale)));
      const targetH = Math.min(origH, Math.max(1, Math.round(origH * scale)));
      const dimKey = `${targetW}x${targetH}`;

      let scaled = encodedCache.get(dimKey);
      if (!scaled) {
        scaled =
          targetW === origW && targetH === origH
            ? basePixels
            : await opts.codecs.resize(basePixels, targetW, targetH, { linearRGB: true });
        encodedCache.set(dimKey, scaled);
      }

      for (const quality of QUALITY_LADDER) {
        assertNotCancelled(opts.isCancelled);
        const encoded = await opts.codecs.encodeImage(scaled, {
          format: 'jpeg',
          quality,
          chroma: '4:2:0',
          progressive: false,
        });

        let score: number;
        if (metric) {
          try {
            const roundtrip = await opts.codecs.decodeImage('jpeg', encoded.bytes, {
              allowCanvas: false,
            });
            score = await scoreCandidate(
              refPixels,
              roundtrip.pixels,
              opts.codecs,
              metric,
              quality,
              scale,
            );
          } catch {
            score = Math.min(99.99, quality * Math.pow(scale, 0.7));
          }
        } else {
          score = Math.min(99.99, quality * Math.pow(scale, 0.7));
        }

        options.push({
          id: `s${Math.round(scale * 100)}-q${quality}`,
          bytes: encoded.bytes.byteLength,
          score,
          isOriginal: false,
          meta: {
            imageIndex: i,
            filename: input.filename,
            bytes: encoded.bytes,
            embedFormat: 'jpeg',
            width: targetW,
            height: targetH,
            scale,
            quality,
            isOriginal: false,
          },
        });
      }
    }

    prepared.push({
      originalWidth: origW,
      originalHeight: origH,
      group: {
        key: `${i}:${input.filename}`,
        isTextLike: false,
        options,
      },
    });
  }

  const groups = prepared.map((p) => p.group);
  const fixedOverhead = estimateStructuralOverhead(images.length);
  let budget = computeAvailableImageBudget(maxBytes, fixedOverhead);

  let bestResult: ImagesToPdfResult | null = null;
  let lastSelectionKey = '';

  for (let attempt = 0; attempt <= MAX_FEEDBACK_RETRIES; attempt++) {
    assertNotCancelled(opts.isCancelled);
    opts.onProgress?.({
      phase: attempt === 0 ? 'optimizing' : 'assembling',
      fraction: 0.7 + (attempt / (MAX_FEEDBACK_RETRIES + 1)) * 0.3,
      totalImages: images.length,
      attempt,
    });

    const allocation = allocateImageBudget(groups, budget, { enforceInkFloor: false });
    const selectionKey = allocation.selections.map((s) => s.option.id).join('|');
    if (attempt > 0 && selectionKey === lastSelectionKey && bestResult) {
      break;
    }
    lastSelectionKey = selectionKey;

    const pdfBytes = await assemblePdf(prepared, allocation.selections, pageSize);
    const outputBytes = pdfBytes.byteLength;
    const metTarget = outputBytes <= maxBytes;
    const candidate: ImagesToPdfResult = {
      bytes: pdfBytes,
      pageCount: images.length,
      outputBytes,
      metTarget,
      gapBytes: Math.max(0, outputBytes - maxBytes),
      worstScore: allocation.worstScore,
      allocations: summarizeAllocations(allocation.selections),
    };

    if (
      !bestResult ||
      (candidate.metTarget && !bestResult.metTarget) ||
      (candidate.metTarget === bestResult.metTarget &&
        (candidate.metTarget
          ? candidate.worstScore > bestResult.worstScore
          : candidate.outputBytes < bestResult.outputBytes))
    ) {
      bestResult = candidate;
    }

    if (metTarget) {
      break;
    }

    const overshoot = outputBytes - maxBytes;
    const nextBudget = Math.max(
      0,
      Math.floor(Math.min(budget - overshoot - 1024, budget * 0.9)),
    );
    if (nextBudget >= budget) {
      break;
    }
    budget = nextBudget;
  }

  return bestResult!;
}
