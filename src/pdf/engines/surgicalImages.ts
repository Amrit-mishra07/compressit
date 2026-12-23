import { PDFDocument } from '@cantoo/pdf-lib';
import { classifyContent, isNearNeutral } from '../../optimize/classify';
import { computeInkOverlap } from '../../optimize/inkMask';
import type { PerceptualMetric, PixelBuffer } from '../../types/codecs';
import { QUALITY_PRESET_SSIM2, type QualityPresetId } from '../../types/index';
import type {
  PdfDiagnostic,
  PdfEngine,
  PdfEngineAvailability,
  PdfEngineContext,
  PdfEngineOutput,
  PdfImageCodecOps,
} from '../../types/pdf';
import {
  allocateImageBudget,
  computeAvailableImageBudget,
  prunePareto,
  type ImageBudgetGroup,
  type ImageParetoOption,
} from '../allocator';
import { INK_OVERLAP_MIN } from '../constants';
import {
  applyReplacedImageStream,
  collectImageGroups,
  compositeRgbaOverWhite,
  decodeImageStreamToRgba,
  decodeSmaskAlpha,
  encodeFlateImage,
  parseJpegSofComponents,
  resizeSmaskAlpha,
  restoreImageStreamSnapshot,
  rgbaToRawChannels,
  snapshotImageStream,
  type ImageStreamGroup,
  type ImageStreamReplacement,
  type StreamSnapshot,
  type SupportedColorSpace,
} from '../imageStreams';

export interface SurgicalImagesEngineOptions {
  /** Precomputed effective DPI keyed by PDF image ref string (e.g. "12 0 R"). */
  effectiveDpiMap?: ReadonlyMap<string, number>;
  /** Optional lazy resolver (e.g. wired to `src/pdf/ctm.ts`) invoked after loading the PDF. */
  getEffectiveDpiMap?: (
    pdfDoc: PDFDocument,
    ctx: PdfEngineContext,
  ) => ReadonlyMap<string, number> | Promise<ReadonlyMap<string, number>>;
}

interface CandidateMeta {
  replacements: ImageStreamReplacement[];
  isOriginal: boolean;
}

interface PreparedGroup {
  group: ImageStreamGroup;
  snapshots: StreamSnapshot[];
  isTextLike: boolean;
  options: ImageParetoOption<CandidateMeta>[];
  originalBytes: number;
}

const MAX_PHOTO_REF_LONG_SIDE = 320;
const MAX_TEXT_REF_LONG_SIDE = 384;
const MIN_IMAGE_SIDE = 8;
const MIN_METRIC_SIDE = 8;
const INK_TARGET_THRESHOLD = 0.92;
const MAX_FEEDBACK_RETRIES = 2;

function isTextLikeKind(kind: string): boolean {
  return (
    kind === 'document' ||
    kind === 'signature' ||
    kind === 'screenshot' ||
    kind === 'flat-graphic'
  );
}

function minTargetDpi(preset: QualityPresetId, isTextLike: boolean, hasTarget: boolean): number {
  if (hasTarget) {
    return isTextLike ? 120 : 96;
  }
  switch (preset) {
    case 'sharpest':
      return isTextLike ? 200 : 150;
    case 'balanced':
      return isTextLike ? 150 : 110;
    case 'smallest':
      return isTextLike ? 120 : 90;
  }
}

function buildScaleLadder(
  width: number,
  height: number,
  minDpi: number | null,
  preset: QualityPresetId,
  isTextLike: boolean,
  hasTarget: boolean,
  hasDpiMap: boolean,
): number[] {
  const minDim = Math.min(width, height);
  if (minDim <= MIN_IMAGE_SIDE) return [1];

  // Unmeasurable transform when a DPI map was provided: never downsample aggressively.
  if (hasDpiMap && (minDpi === null || !Number.isFinite(minDpi) || minDpi <= 0)) {
    return [1];
  }

  let minScale = hasTarget ? (isTextLike ? 0.4 : 0.3) : 0.75;
  if (minDpi !== null && Number.isFinite(minDpi) && minDpi > 0) {
    const floorDpi = minTargetDpi(preset, isTextLike, hasTarget);
    minScale = Math.min(1, floorDpi / minDpi);
  }
  minScale = Math.max(MIN_IMAGE_SIDE / minDim, Math.min(1, minScale));

  if (minScale >= 0.97) return [1];

  const baseSteps = hasTarget
    ? [1, 0.72, 0.5, 0.35]
    : [1, 0.85, 0.7];
  const rawScales = [...baseSteps.filter((s) => s >= minScale), minScale];

  const out: number[] = [];
  const seen = new Set<string>();
  for (const s of rawScales) {
    const clamped = Math.max(minScale, Math.min(1, s));
    const tw = Math.max(1, Math.round(width * clamped));
    const th = Math.max(1, Math.round(height * clamped));
    const key = `${tw}x${th}`;
    if (!seen.has(key)) {
      const prev = out[out.length - 1];
      if (prev !== undefined && prev / clamped < 1.08 && clamped !== minScale) {
        continue;
      }
      seen.add(key);
      out.push(clamped);
    }
  }
  return out.length > 0 ? out : [1];
}

function qualityLadder(
  preset: QualityPresetId,
  isTextLike: boolean,
  hasTarget: boolean,
): number[] {
  if (!hasTarget) {
    switch (preset) {
      case 'sharpest':
        return [92, 85];
      case 'balanced':
        return [82, 74, 65];
      case 'smallest':
        return [72, 62, 50];
    }
  }
  return isTextLike ? [84, 70, 54, 40] : [82, 66, 48, 30];
}

function fallbackPresetThreshold(preset: QualityPresetId): number {
  switch (preset) {
    case 'sharpest':
      return 85;
    case 'balanced':
      return 74;
    case 'smallest':
      return 62;
  }
}

async function safeGetMetric(codecs: PdfImageCodecOps): Promise<PerceptualMetric | null> {
  try {
    const m = await codecs.getMetric();
    if (!m) return null;
    return (await m.isAvailable()) ? m : null;
  } catch {
    return null;
  }
}

async function buildReferenceBuffer(
  pixels: PixelBuffer,
  codecs: PdfImageCodecOps,
  isTextLike: boolean,
): Promise<PixelBuffer> {
  const maxLongSide = isTextLike ? MAX_TEXT_REF_LONG_SIDE : MAX_PHOTO_REF_LONG_SIDE;
  const longSide = Math.max(pixels.width, pixels.height);
  if (longSide <= maxLongSide) return pixels;
  const s = maxLongSide / longSide;
  const rw = Math.max(1, Math.round(pixels.width * s));
  const rh = Math.max(1, Math.round(pixels.height * s));
  // Use fast sRGB-domain resize for comparison proxies only; output resizes keep linearRGB.
  return codecs.resize(pixels, rw, rh, { linearRGB: false });
}

function areBuffersIdentical(a: PixelBuffer, b: PixelBuffer): boolean {
  if (a.width !== b.width || a.height !== b.height) return false;
  if (a.data.byteLength !== b.data.byteLength) return false;
  if (a.data === b.data) return true;
  const len = a.data.length;
  for (let i = 0; i < len; i++) {
    if (a.data[i] !== b.data[i]) return false;
  }
  return true;
}

async function scoreCandidateComposite(
  refPixels: PixelBuffer,
  candPixels: PixelBuffer,
  codecs: PdfImageCodecOps,
  metric: PerceptualMetric | null,
  isTextLike: boolean,
  quality: number,
  scale: number,
): Promise<{ score: number; inkOverlap?: number }> {
  let aligned = candPixels;
  if (candPixels.width !== refPixels.width || candPixels.height !== refPixels.height) {
    aligned = await codecs.resize(candPixels, refPixels.width, refPixels.height, {
      linearRGB: false,
    });
  }

  if (areBuffersIdentical(refPixels, aligned)) {
    return { score: 99.99, ...(isTextLike ? { inkOverlap: 1 } : {}) };
  }

  let ssim2: number | undefined;
  if (
    metric &&
    refPixels.width >= MIN_METRIC_SIDE &&
    refPixels.height >= MIN_METRIC_SIDE
  ) {
    try {
      // Score the capped comparison proxy in a single full-frame pass instead of
      // splitting it into overlapping 256x256 tiles.
      const proxyLongSide = Math.max(refPixels.width, refPixels.height);
      const res = await metric.score(refPixels, aligned, {
        tileSize: proxyLongSide,
        maxTiles: 1,
      });
      if (Number.isFinite(res.score)) {
        ssim2 = res.score;
      }
    } catch {
      // fall through to conservative proxy
    }
  }

  let inkOverlap: number | undefined;
  if (isTextLike) {
    try {
      inkOverlap = computeInkOverlap(refPixels, aligned).combined;
    } catch {
      // keep undefined if ink scoring fails
    }
  }

  const inkPenalty =
    isTextLike && inkOverlap !== undefined
      ? Math.max(0, INK_TARGET_THRESHOLD - inkOverlap) * 120
      : 0;
  const baseScore =
    ssim2 !== undefined ? ssim2 : quality * Math.pow(scale, 0.7);
  // Clamp lossy scores strictly below 100 so they never displace lossless keep-original unfairly.
  const score = Math.min(99.99, baseScore - inkPenalty);
  return { score, ...(inkOverlap !== undefined ? { inkOverlap } : {}) };
}

function selectPresetOption(
  options: ImageParetoOption<CandidateMeta>[],
  preset: QualityPresetId,
  hasMetric: boolean,
): ImageParetoOption<CandidateMeta> {
  const pruned = prunePareto(options);
  const threshold = hasMetric
    ? QUALITY_PRESET_SSIM2[preset]
    : fallbackPresetThreshold(preset);

  for (const opt of pruned) {
    if (opt.score >= threshold) return opt;
  }
  return pruned[pruned.length - 1]!;
}

/**
 * Engine 2 (`order: 2`): surgical image XObject replacement.
 * - Replaces ONLY compressible 8-bit `DeviceGray`/`DeviceRGB` image XObjects (and
 *   paired `/SMask` groups via union-find) so text, links, bookmarks, and forms survive
 *   with zero Ghostscript download.
 * - Builds `(bytes, score, inkOverlap)` Pareto frontiers per unique image group.
 * - Runs the exact max-min + marginal upgrade allocator (`allocator.ts`) with a
 *   serialized-size feedback loop (up to 2 retries when over `targetMaxBytes`).
 */
export class SurgicalImagesEngine implements PdfEngine {
  readonly id = 'surgical-images' as const;
  readonly order = 2 as const;
  readonly requiresExplicitOptIn = false;
  readonly mayDownloadAssets = false;

  private readonly engineOpts: SurgicalImagesEngineOptions;

  constructor(opts: SurgicalImagesEngineOptions = {}) {
    this.engineOpts = opts;
  }

  checkAvailability(ctx: PdfEngineContext): PdfEngineAvailability {
    if (ctx.analysis.signatures.present && !ctx.options.confirmBreakSignatures) {
      return { available: false, skipReason: 'pdf-signed-warning' };
    }
    return { available: true };
  }

  private resolveMinGroupDpi(
    group: ImageStreamGroup,
    dpiMap: ReadonlyMap<string, number> | null,
  ): number | null {
    if (!dpiMap) return null;
    let minDpi: number | null = null;
    for (const base of group.bases) {
      const val = dpiMap.get(base.refKey);
      if (val === undefined || !Number.isFinite(val) || val <= 0) {
        return null; // unmeasurable transform -> conservative no-downsample
      }
      if (minDpi === null || val < minDpi) minDpi = val;
    }
    return minDpi;
  }

  private async prepareGroup(
    group: ImageStreamGroup,
    ctx: PdfEngineContext,
    metric: PerceptualMetric | null,
    dpiMap: ReadonlyMap<string, number> | null,
    globalImageBudget: number | null,
    fairShareBytes: number | null,
  ): Promise<PreparedGroup | null> {
    if (!group.compressible) return null;

    const snapshots = [...group.bases, ...group.smasks].map(snapshotImageStream);
    const baseDecoded: { info: typeof group.bases[number]; pixels: PixelBuffer; nearNeutral: boolean }[] = [];
    const smaskDecoded: { info: typeof group.smasks[number]; alpha: Uint8Array }[] = [];

    try {
      for (const base of group.bases) {
        const pixels = await decodeImageStreamToRgba(base, ctx.codecs);
        const neutral =
          base.colorSpace === 'DeviceGray' ? true : isNearNeutral(pixels);
        baseDecoded.push({ info: base, pixels, nearNeutral: neutral });
      }
      for (const smask of group.smasks) {
        const alpha = await decodeSmaskAlpha(smask, ctx.codecs);
        smaskDecoded.push({ info: smask, alpha });
      }
    } catch {
      return null;
    }

    const firstBase = baseDecoded[0]!;
    const smaskDecodedByRef = new Map<string, Uint8Array>();
    for (const s of smaskDecoded) {
      smaskDecodedByRef.set(s.info.refKey, s.alpha);
    }
    const primaryAlpha = firstBase.info.smaskRef
      ? (smaskDecodedByRef.get(firstBase.info.smaskRef.toString()) ?? null)
      : null;
    const primaryComposite = primaryAlpha
      ? compositeRgbaOverWhite(firstBase.pixels, primaryAlpha)
      : firstBase.pixels;
    const classification = classifyContent(primaryComposite);
    const isTextLike = isTextLikeKind(classification.kind);

    const refBuffers: PixelBuffer[] = [];
    for (let i = 0; i < baseDecoded.length; i++) {
      const b = baseDecoded[i]!;
      const alpha = b.info.smaskRef
        ? (smaskDecodedByRef.get(b.info.smaskRef.toString()) ?? null)
        : null;
      const comp = alpha ? compositeRgbaOverWhite(b.pixels, alpha) : b.pixels;
      refBuffers.push(await buildReferenceBuffer(comp, ctx.codecs, isTextLike));
    }

    const originalBytes = group.totalRawBytes;
    const options: ImageParetoOption<CandidateMeta>[] = [
      {
        id: 'keep-original',
        bytes: originalBytes,
        score: 100,
        inkOverlap: 1,
        isOriginal: true,
        isLossless: true,
        meta: { replacements: [], isOriginal: true },
      },
    ];

    // Try lossless Flate recompression for Flate bases or small DCT bases (e.g. screenshots).
    const tryLosslessFlate = baseDecoded.every(
      (b) => b.info.filter === 'FlateDecode' || b.info.width * b.info.height <= 262_144,
    );
    if (tryLosslessFlate) try {
      const losslessReplacements: ImageStreamReplacement[] = [];
      let losslessBytes = 0;
      for (const b of baseDecoded) {
        const cs = b.info.colorSpace!;
        const raw = rgbaToRawChannels(b.pixels, cs);
        const enc = encodeFlateImage(raw, b.info.width, b.info.height, b.info.components!);
        losslessBytes += enc.bytes.byteLength;
        losslessReplacements.push({
          ref: b.info.ref,
          bytes: enc.bytes,
          width: b.info.width,
          height: b.info.height,
          bitsPerComponent: 8,
          colorSpace: cs,
          filter: 'FlateDecode',
          ...(enc.decodeParms ? { decodeParms: enc.decodeParms } : {}),
        });
      }
      for (const s of smaskDecoded) {
        const enc = encodeFlateImage(s.alpha, s.info.width, s.info.height, 1);
        losslessBytes += enc.bytes.byteLength;
        losslessReplacements.push({
          ref: s.info.ref,
          bytes: enc.bytes,
          width: s.info.width,
          height: s.info.height,
          bitsPerComponent: 8,
          colorSpace: 'DeviceGray',
          filter: 'FlateDecode',
          ...(enc.decodeParms ? { decodeParms: enc.decodeParms } : {}),
        });
      }
      if (losslessBytes < originalBytes) {
        options.push({
          id: 'flate-lossless',
          bytes: losslessBytes,
          score: 100,
          inkOverlap: 1,
          isLossless: true,
          meta: { replacements: losslessReplacements, isOriginal: false },
        });
      }
    } catch {
      // lossless Flate optional; continue with JPEG ladder
    }

    const hasTarget = ctx.targetBand !== null;
    const minDpi = this.resolveMinGroupDpi(group, dpiMap);
    const scales = buildScaleLadder(
      firstBase.info.width,
      firstBase.info.height,
      minDpi,
      ctx.options.qualityPreset,
      isTextLike,
      hasTarget,
      dpiMap !== null,
    );
    const qualities = qualityLadder(ctx.options.qualityPreset, isTextLike, hasTarget);

    let hasLossyCandidate = false;
    let bestSmallHighQualityFound = false;
    const earlyStopBytes =
      fairShareBytes !== null ? fairShareBytes * 0.5 : null;
    const earlyStopScore = isTextLike ? 86 : 82;
    const maxScoredBytes =
      globalImageBudget !== null
        ? fairShareBytes !== null
          ? Math.min(globalImageBudget * 1.05, fairShareBytes * 3.0)
          : globalImageBudget * 1.05
        : null;

    for (const scale of scales) {
      if (ctx.isCancelled()) return null;
      if (bestSmallHighQualityFound && scale < 0.7) {
        break;
      }

      const targetW = Math.max(1, Math.round(firstBase.info.width * scale));
      const targetH = Math.max(1, Math.round(firstBase.info.height * scale));

      const resizedBases: { info: typeof group.bases[number]; pixels: PixelBuffer; nearNeutral: boolean }[] = [];
      const resizedSmasks: { info: typeof group.smasks[number]; alpha: Uint8Array; encBytes: Uint8Array; decodeParms?: ImageStreamReplacement['decodeParms'] }[] = [];
      let smaskBytesTotal = 0;

      try {
        for (const b of baseDecoded) {
          const bw = Math.max(1, Math.round(b.info.width * scale));
          const bh = Math.max(1, Math.round(b.info.height * scale));
          const px =
            bw === b.pixels.width && bh === b.pixels.height
              ? b.pixels
              : await ctx.codecs.resize(b.pixels, bw, bh, { linearRGB: !isTextLike });
          resizedBases.push({ info: b.info, pixels: px, nearNeutral: b.nearNeutral });
        }

        for (const s of smaskDecoded) {
          const alpha = await resizeSmaskAlpha(
            s.alpha,
            s.info.width,
            s.info.height,
            targetW,
            targetH,
            ctx.codecs,
          );
          const enc = encodeFlateImage(alpha, targetW, targetH, 1);
          smaskBytesTotal += enc.bytes.byteLength;
          resizedSmasks.push({
            info: s.info,
            alpha,
            encBytes: enc.bytes,
            ...(enc.decodeParms ? { decodeParms: enc.decodeParms } : {}),
          });
        }
      } catch {
        continue;
      }

      const smaskReplacements: ImageStreamReplacement[] = resizedSmasks.map((s) => ({
        ref: s.info.ref,
        bytes: s.encBytes,
        width: targetW,
        height: targetH,
        bitsPerComponent: 8,
        colorSpace: 'DeviceGray',
        filter: 'FlateDecode',
        ...(s.decodeParms ? { decodeParms: s.decodeParms } : {}),
      }));
      const resizedAlphaByRef = new Map<string, Uint8Array>();
      for (const s of resizedSmasks) {
        resizedAlphaByRef.set(s.info.refKey, s.alpha);
      }

      for (let qIdx = 0; qIdx < qualities.length; qIdx++) {
        const q = qualities[qIdx]!;
        if (ctx.isCancelled()) return null;

        const replacements: ImageStreamReplacement[] = [...smaskReplacements];
        const encodedBases: { bytes: Uint8Array; info: typeof group.bases[number]; width: number; height: number }[] = [];
        let totalBytes = smaskBytesTotal;
        let valid = true;

        for (let i = 0; i < resizedBases.length; i++) {
          const b = resizedBases[i]!;
          const wantGray = b.info.colorSpace === 'DeviceGray' || b.nearNeutral;
          try {
            const encoded = await ctx.codecs.encodeImage(b.pixels, {
              format: 'jpeg',
              quality: q,
              chroma: isTextLike && !wantGray ? '4:4:4' : '4:2:0',
              progressive: false,
              grayscale: wantGray,
            });

            // DeviceGray JPEG invariant: never declare /DeviceGray unless SOF reports 1 component.
            const sofComponents = parseJpegSofComponents(encoded.bytes);
            let outputColorSpace: SupportedColorSpace;
            if (wantGray) {
              if (sofComponents === 1) {
                outputColorSpace = 'DeviceGray';
              } else if (sofComponents === 3) {
                outputColorSpace = 'DeviceRGB';
              } else {
                valid = false;
                break;
              }
            } else {
              if (sofComponents !== 3) {
                valid = false;
                break;
              }
              outputColorSpace = 'DeviceRGB';
            }

            totalBytes += encoded.bytes.byteLength;
            encodedBases.push({
              bytes: encoded.bytes,
              info: b.info,
              width: b.pixels.width,
              height: b.pixels.height,
            });
            replacements.push({
              ref: b.info.ref,
              bytes: encoded.bytes,
              width: b.pixels.width,
              height: b.pixels.height,
              bitsPerComponent: 8,
              colorSpace: outputColorSpace,
              filter: 'DCTDecode',
            });
          } catch {
            valid = false;
            break;
          }
        }

        if (!valid) continue;

        // Lossy candidates can never beat keep-original (score 100) at >= originalBytes.
        if (totalBytes >= originalBytes) continue;
        // Skip expensive decode/resize/SSIMULACRA2 when clearly over the global image budget.
        if (
          maxScoredBytes !== null &&
          totalBytes > maxScoredBytes &&
          (hasLossyCandidate || qIdx < qualities.length - 1)
        ) {
          continue;
        }

        let worstScore = Infinity;
        let worstInk: number | undefined;
        for (let i = 0; i < encodedBases.length; i++) {
          const eb = encodedBases[i]!;
          try {
            const decodedCand = await ctx.codecs.decodeImage('jpeg', eb.bytes, {
              allowCanvas: false,
            });
            const candAlpha = eb.info.smaskRef
              ? (resizedAlphaByRef.get(eb.info.smaskRef.toString()) ?? null)
              : null;
            const candComposite = candAlpha
              ? compositeRgbaOverWhite(decodedCand.pixels, candAlpha)
              : decodedCand.pixels;

            const scored = await scoreCandidateComposite(
              refBuffers[i]!,
              candComposite,
              ctx.codecs,
              metric,
              isTextLike,
              q,
              scale,
            );
            if (scored.score < worstScore) worstScore = scored.score;
            if (scored.inkOverlap !== undefined) {
              worstInk =
                worstInk === undefined
                  ? scored.inkOverlap
                  : Math.min(worstInk, scored.inkOverlap);
            }
          } catch {
            valid = false;
            break;
          }
        }

        if (!valid || !Number.isFinite(worstScore)) continue;
        hasLossyCandidate = true;
        if (
          earlyStopBytes !== null &&
          totalBytes <= earlyStopBytes &&
          worstScore >= earlyStopScore
        ) {
          bestSmallHighQualityFound = true;
        }
        options.push({
          id: `s=${scale.toFixed(3)}:q=${q}`,
          bytes: totalBytes,
          score: worstScore,
          ...(worstInk !== undefined ? { inkOverlap: worstInk } : {}),
          meta: { replacements, isOriginal: false },
        });
      }
    }

    return {
      group,
      snapshots,
      isTextLike,
      options: prunePareto(options),
      originalBytes,
    };
  }

  private applySelections(
    pdfDoc: PDFDocument,
    prepared: PreparedGroup[],
    selectedByKey: ReadonlyMap<string, ImageParetoOption<CandidateMeta>>,
  ): number {
    let replacedCount = 0;
    for (const item of prepared) {
      for (const snap of item.snapshots) {
        restoreImageStreamSnapshot(pdfDoc, snap);
      }
      const chosen = selectedByKey.get(item.group.key);
      if (!chosen || chosen.meta?.isOriginal || chosen.isOriginal) continue;
      for (const repl of chosen.meta?.replacements ?? []) {
        applyReplacedImageStream(pdfDoc, repl);
      }
      replacedCount += item.group.bases.length;
    }
    return replacedCount;
  }

  async run(ctx: PdfEngineContext): Promise<PdfEngineOutput | null> {
    const startMs = performance.now();
    if (ctx.isCancelled()) return null;

    ctx.onProgress({ engineId: this.id, phase: 'preparing', fraction: 0.05 });

    const password =
      ctx.options.password !== undefined
        ? ctx.options.password
        : ctx.analysis.encryption.kind === 'restrictions-only'
          ? ''
          : undefined;

    let pdfDoc: PDFDocument;
    try {
      pdfDoc = await PDFDocument.load(ctx.workingBytes, {
        ignoreEncryption: false,
        ...(password !== undefined ? { password } : {}),
        preserveXFA: true,
        updateMetadata: false,
        warnOnInvalidObjects: true,
      });
    } catch {
      return null;
    }

    if (ctx.isCancelled()) return null;

    const allGroups = collectImageGroups(pdfDoc);
    const compressibleGroups = allGroups.filter((g) => g.compressible);
    if (compressibleGroups.length === 0) {
      return null;
    }

    let dpiMap: ReadonlyMap<string, number> | null =
      this.engineOpts.effectiveDpiMap ?? null;
    if (!dpiMap && this.engineOpts.getEffectiveDpiMap) {
      try {
        dpiMap = await this.engineOpts.getEffectiveDpiMap(pdfDoc, ctx);
      } catch {
        dpiMap = null;
      }
    }

    const metric = await safeGetMetric(ctx.codecs);
    const targetMaxBytes = ctx.targetBand?.maxBytes ?? null;
    const totalCompressibleBytes = compressibleGroups.reduce((s, g) => s + g.totalRawBytes, 0);
    const estimatedFixedBytes = Math.max(0, ctx.workingBytes.byteLength - totalCompressibleBytes);
    const globalImageBudget =
      targetMaxBytes !== null
        ? computeAvailableImageBudget(targetMaxBytes, estimatedFixedBytes)
        : null;
    const prepared: PreparedGroup[] = [];
    let smaskPairsHandled = 0;

    for (let i = 0; i < compressibleGroups.length; i++) {
      if (ctx.isCancelled()) return null;
      const g = compressibleGroups[i]!;
      const fairShareBytes =
        globalImageBudget !== null && totalCompressibleBytes > 0
          ? globalImageBudget * (g.totalRawBytes / totalCompressibleBytes)
          : null;
      const prep = await this.prepareGroup(
        g,
        ctx,
        metric,
        dpiMap,
        globalImageBudget,
        fairShareBytes,
      );
      if (prep) {
        prepared.push(prep);
        if (g.isPaired) smaskPairsHandled++;
      }
      ctx.onProgress({
        engineId: this.id,
        phase: 'running',
        fraction: 0.1 + 0.65 * ((i + 1) / compressibleGroups.length),
      });
    }

    if (prepared.length === 0 || ctx.isCancelled()) return null;

    const totalReplaceableBytes = prepared.reduce((s, p) => s + p.originalBytes, 0);
    const fixedNonImageBytes = Math.max(
      0,
      ctx.workingBytes.byteLength - totalReplaceableBytes,
    );

    let bestBytes: Uint8Array | null = null;
    let bestReplacedCount = 0;

    ctx.onProgress({ engineId: this.id, phase: 'encoding', fraction: 0.8 });

    if (targetMaxBytes === null) {
      const selectedMap = new Map<string, ImageParetoOption<CandidateMeta>>();
      for (const item of prepared) {
        const chosen = selectPresetOption(
          item.options,
          ctx.options.qualityPreset,
          metric !== null,
        );
        selectedMap.set(item.group.key, chosen);
      }
      const replacedCount = this.applySelections(pdfDoc, prepared, selectedMap);
      if (replacedCount === 0) return null;
      bestBytes = await pdfDoc.save({
        useObjectStreams: true,
        updateFieldAppearances: false,
        addDefaultPage: false,
      });
      bestReplacedCount = replacedCount;
    } else {
      const budgetGroups: ImageBudgetGroup<CandidateMeta>[] = prepared.map((p) => ({
        key: p.group.key,
        isTextLike: p.isTextLike,
        options: p.options,
      }));
      let budgetBytes = computeAvailableImageBudget(targetMaxBytes, fixedNonImageBytes);

      for (let attempt = 0; attempt <= MAX_FEEDBACK_RETRIES; attempt++) {
        if (ctx.isCancelled()) return null;
        const alloc = allocateImageBudget(budgetGroups, budgetBytes, {
          inkOverlapMin: INK_OVERLAP_MIN,
          enforceInkFloor: true,
        });
        const selectedMap = new Map<string, ImageParetoOption<CandidateMeta>>();
        for (const sel of alloc.selections) {
          selectedMap.set(sel.groupKey, sel.option);
        }

        const replacedCount = this.applySelections(pdfDoc, prepared, selectedMap);
        const saved = await pdfDoc.save({
          useObjectStreams: true,
          updateFieldAppearances: false,
          addDefaultPage: false,
        });

        if (!bestBytes || saved.byteLength < bestBytes.byteLength) {
          bestBytes = saved;
          bestReplacedCount = replacedCount;
        }

        if (saved.byteLength <= targetMaxBytes || budgetBytes <= 0) {
          break;
        }
        const overshoot = saved.byteLength - targetMaxBytes;
        budgetBytes = Math.max(0, budgetBytes - overshoot - 1024);
      }
    }

    if (!bestBytes || ctx.isCancelled()) return null;

    const warnings: PdfDiagnostic[] = [];
    if (ctx.analysis.signatures.present && ctx.options.confirmBreakSignatures) {
      warnings.push({ code: 'pdf-signed-warning', severity: 'warn' });
    }
    if (ctx.analysis.encryption.kind !== 'none') {
      warnings.push({ code: 'pdf-unlocked-output', severity: 'info' });
    }

    ctx.onProgress({
      engineId: this.id,
      phase: 'encoding',
      fraction: 1,
      bestBytes: bestBytes.byteLength,
    });

    return {
      engineId: this.id,
      bytes: bestBytes,
      warnings,
      stats: {
        imagesProcessed: prepared.reduce((s, p) => s + p.group.bases.length, 0),
        imagesReplaced: bestReplacedCount,
        smaskPairsHandled,
        elapsedMs: Math.max(0, Math.round(performance.now() - startMs)),
      },
      preservesTextLayer: true,
      preservesForms: true,
      preservesLinksAndBookmarks: true,
      droppedAttachments: false,
      rasterized: false,
    };
  }
}
