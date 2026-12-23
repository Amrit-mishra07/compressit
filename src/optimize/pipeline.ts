import {
  CodecError,
  MAX_CANVAS_PIXELS,
  MAX_INPUT_PIXELS,
  hasAnyTransparency,
  type CodecRegistry,
  type InputDecodeFormat,
} from '../codecs/index.ts';
import { formatBytes } from '../core/bytes.ts';
import { checkFile } from '../core/checker.ts';
import {
  applyExifOrientation,
  compositeOntoBackground,
  convertDisplayP3ToSrgb,
  toGrayscale,
} from '../core/color.ts';
import { sanitizeFilename } from '../core/filename.ts';
import { padJpegWithCom, stripMetadata, writeDpiHeader } from '../core/metadata.ts';
import type {
  DecodedImage,
  PerceptualMetric,
  PixelBuffer,
  PngQuantizer,
} from '../types/codecs.ts';
import type {
  ContentClassification,
  DetectedFormat,
  Diagnostic,
  ImageOutputFormat,
  ProcessOptions,
  ProcessResult,
  QualityPresetId,
} from '../types/index.ts';
import type { ProgressStage } from '../types/worker.ts';
import { classifyContent, isNearNeutral } from './classify.ts';
import {
  applyCrop,
  checkUpscaleWarning,
  computeContainDimensions,
  needsExplicitCrop,
  padToDimensions,
} from './crop.ts';
import { optimizeImage } from './joint.ts';
import { cleanSignature } from './signature.ts';

export interface PipelineDeps {
  registry: CodecRegistry;
  metric?: PerceptualMetric | null;
  quantizers?: PngQuantizer[];
  canvasTrusted?: boolean;
  predecoded?: DecodedImage;
  isCancelled?: () => boolean;
  onProgress?: (stage: ProgressStage, fraction: number, bestBytes?: number) => void;
  presetThresholds?: Partial<Record<QualityPresetId, number>>;
  now?: () => number;
}

function outputExtForFormat(format: ImageOutputFormat): string {
  return format === 'jpeg' ? 'jpg' : format;
}

function outputMimeForFormat(format: ImageOutputFormat): string {
  switch (format) {
    case 'jpeg':
      return 'image/jpeg';
    case 'png':
      return 'image/png';
    case 'webp':
      return 'image/webp';
  }
}

function toDecodeFormat(detected: DetectedFormat): InputDecodeFormat | null {
  if (detected === 'jpeg') return 'jpeg';
  if (detected === 'png' || detected === 'apng') return 'png';
  if (detected === 'webp' || detected === 'webp-anim') return 'webp';
  if (detected === 'heic') return 'heic';
  return null;
}

function ensureOwnedArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  if (
    bytes.buffer instanceof ArrayBuffer &&
    bytes.byteOffset === 0 &&
    bytes.byteLength === bytes.buffer.byteLength
  ) {
    return bytes.buffer;
  }
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

function pushDiagnosticUnique(list: Diagnostic[], diag: Diagnostic): void {
  if (!list.some((existing) => existing.code === diag.code)) {
    list.push(diag);
  }
}

function resolveTargetDimensions(options: ProcessOptions): { width: number; height: number } | null {
  if (options.resize.mode === 'px') {
    if (options.resize.widthPx && options.resize.heightPx) {
      return {
        width: Math.max(1, Math.round(options.resize.widthPx)),
        height: Math.max(1, Math.round(options.resize.heightPx)),
      };
    }
  } else if (options.resize.mode === 'cm-dpi') {
    const dpi = options.resize.dpi ?? options.rule?.dpi;
    if (dpi && dpi > 0 && options.resize.widthCm && options.resize.heightCm) {
      return {
        width: Math.max(1, Math.round((options.resize.widthCm / 2.54) * dpi)),
        height: Math.max(1, Math.round((options.resize.heightCm / 2.54) * dpi)),
      };
    }
  }
  if (options.rule?.widthPx && options.rule?.heightPx) {
    return {
      width: Math.max(1, Math.round(options.rule.widthPx)),
      height: Math.max(1, Math.round(options.rule.heightPx)),
    };
  }
  return null;
}

function resolveOutputFilename(
  originalFilename: string,
  outputFormat: ImageOutputFormat,
  safeAscii: boolean,
  diagnostics: Diagnostic[],
): string {
  const targetExt = outputExtForFormat(outputFormat);
  if (safeAscii) {
    const safeName = sanitizeFilename(originalFilename, targetExt);
    if (safeName !== originalFilename) {
      diagnostics.push({
        code: 'filename-ascii-renamed',
        severity: 'info',
        params: { safeName },
      });
    }
    return safeName;
  }
  const slashIdx = Math.max(originalFilename.lastIndexOf('/'), originalFilename.lastIndexOf('\\'));
  const base = slashIdx >= 0 ? originalFilename.slice(slashIdx + 1) : originalFilename;
  const dotIdx = base.lastIndexOf('.');
  if (dotIdx <= 0) {
    return `${base}.${targetExt}`;
  }
  const currentExt = base.slice(dotIdx + 1).toLowerCase();
  if (outputFormat === 'jpeg' && (currentExt === 'jpg' || currentExt === 'jpeg')) {
    return base;
  }
  if (currentExt === targetExt) {
    return base;
  }
  return `${base.slice(0, dotIdx)}.${targetExt}`;
}

function assertNotCancelled(deps: PipelineDeps): void {
  if (deps.isCancelled?.()) {
    throw new CodecError('cancelled', 'Processing cancelled.');
  }
}

/**
 * Full Stage 1 on-device image processing pipeline.
 * Enforces:
 * - pre-decode magic/header/bomb checks
 * - lossless strip shortcut when an image already satisfies its rule
 * - single EXIF orientation application (never double-rotating MozJPEG output)
 * - Display P3 -> sRGB conversion
 * - hard binarisation guard for `thumb` and `photo`
 * - explicit crop safety (never silently centre-cropping!)
 * - same-format larger-original retention
 * - DPI header write followed by single COM padding pass for JPEG `minBytes`
 */
export async function processImage(
  bytes: Uint8Array,
  filename: string,
  mime: string,
  options: ProcessOptions,
  deps: PipelineDeps,
): Promise<ProcessResult> {
  const now = deps.now ?? (() => performance.now());
  const startedAt = now();

  deps.onProgress?.('checking', 0.02);
  assertNotCancelled(deps);

  const report = checkFile(bytes, filename, mime, options.rule);
  const diagnostics: Diagnostic[] = [...report.diagnostics];

  if (bytes.byteLength === 0) {
    throw new CodecError('zero-byte', 'Input file is empty.');
  }
  if (report.diagnostics.some((d) => d.code === 'exceeds-input-cap')) {
    throw new CodecError('exceeds-input-cap', 'Input dimensions exceed safety cap.');
  }
  if (report.isTruncated) {
    throw new CodecError('truncated-file', 'Input file appears truncated.');
  }
  if (report.isCorrupt) {
    throw new CodecError('corrupt-file', 'Input file header is corrupt.');
  }

  const decodeFormat = toDecodeFormat(report.detectedFormat);
  if (!decodeFormat && !deps.predecoded) {
    throw new CodecError('unsupported-format', `Unsupported format: ${report.detectedFormat}.`);
  }

  const headerPixels = (report.headerWidth ?? 0) * (report.headerHeight ?? 0);
  const exceedsCanvasCap = headerPixels > MAX_CANVAS_PIXELS;
  let usedWasmFallback = exceedsCanvasCap;
  if (exceedsCanvasCap) {
    pushDiagnosticUnique(diagnostics, {
      code: 'exceeds-canvas-cap',
      severity: 'info',
    });
  }

  const targetDpi =
    options.resize.mode === 'cm-dpi'
      ? options.resize.dpi ?? options.rule?.dpi
      : options.rule?.dpi;
  const targetDims = resolveTargetDimensions(options);
  const sameFormat = report.detectedFormat === options.outputFormat;
  const dpiAlreadyMatches =
    targetDpi === undefined ||
    (report.dpi !== undefined &&
      Math.abs(report.dpi.x - targetDpi) <= 1 &&
      Math.abs(report.dpi.y - targetDpi) <= 1);
  const needsGrayscale = Boolean(options.grayscale || options.rule?.grayscale);
  const needsColorOrFormatWork =
    !sameFormat ||
    Boolean(report.isProgressive) ||
    Boolean(report.isAnimated) ||
    report.bitDepth === 16 ||
    report.colorSpace === 'display-p3' ||
    report.colorSpace === 'cmyk' ||
    (Boolean(report.hasTransparency) && options.outputFormat === 'jpeg');

  // Shortcut: image already passes rule with no transform requested -> lossless metadata strip ONLY.
  if (
    options.rule &&
    report.passesRule === true &&
    !options.crop &&
    options.resize.mode === 'none' &&
    !options.cleanup?.enabled &&
    !needsGrayscale &&
    dpiAlreadyMatches &&
    !needsColorOrFormatWork
  ) {
    let stripped = stripMetadata(bytes, {
      keepOrientation: true,
      keepIcc: true,
      keepColorChunks: true,
      keepDpi: true,
    });
    let paddedComBytes = 0;
    if (
      options.outputFormat === 'jpeg' &&
      options.rule.minBytes !== undefined &&
      stripped.byteLength < options.rule.minBytes
    ) {
      const padRes = padJpegWithCom(stripped, options.rule.minBytes, options.rule.maxBytes);
      if (padRes.paddedBytes > 0) {
        stripped = padRes.bytes;
        paddedComBytes = padRes.paddedBytes;
        pushDiagnosticUnique(diagnostics, {
          code: 'com-padding-applied',
          severity: 'info',
          params: { bytes: paddedComBytes },
        });
      }
    }

    const shortcutMeetsMin =
      options.rule.minBytes === undefined ||
      options.rule.minBytes > options.rule.maxBytes ||
      stripped.byteLength >= options.rule.minBytes;
    if (shortcutMeetsMin || options.outputFormat === 'jpeg') {
      pushDiagnosticUnique(diagnostics, {
        code: 'already-fits-stripped',
        severity: 'info',
      });

    const outFilename = resolveOutputFilename(
      filename,
      options.outputFormat,
      options.safeAsciiFilename,
      diagnostics,
    );
    const outW = report.width ?? 0;
    const outH = report.height ?? 0;
    const neutralClass: ContentClassification = {
      kind: options.docKind === 'signature' || options.docKind === 'declaration' ? options.docKind === 'signature' ? 'signature' : 'document' : 'photo',
      confidence: 0,
      features: {
        edgeDensity: 0,
        uniqueColorRatio: 0,
        whiteRatio: 0,
        bimodality: 0,
        strokeDensity: 0,
      },
    };
    const passesFinal =
      stripped.byteLength <= options.rule.maxBytes &&
      (options.rule.minBytes === undefined || stripped.byteLength >= options.rule.minBytes);

    return {
      bytes: ensureOwnedArrayBuffer(stripped),
      mime: outputMimeForFormat(options.outputFormat),
      extension: outputExtForFormat(options.outputFormat),
      outputFilename: outFilename,
      originalFilename: filename,
      originalBytes: bytes.byteLength,
      outputBytes: stripped.byteLength,
      width: outW,
      height: outH,
      dpi: report.dpi?.x,
      format: options.outputFormat,
      contentClass: neutralClass,
      chosen: {
        label: 'baseline',
        format: options.outputFormat,
        width: outW,
        height: outH,
        quality: 100,
        grayscale: false,
        bytes: stripped.byteLength,
        ...(paddedComBytes > 0 ? { paddedBytes: paddedComBytes } : {}),
      },
      qualityBand: 'lossless',
      qualityScoreAvailable: false,
      usedWasmFallback,
      paddedComBytes,
      elapsedMs: now() - startedAt,
      diagnostics,
      passesRule: passesFinal,
      losslessStripOnly: true,
    };
    }
  }

  // Decode
  deps.onProgress?.('decoding', 0.1);
  assertNotCancelled(deps);

  const probeTrusted = deps.canvasTrusted ?? deps.registry.probeCanvas().trusted;
  if (!probeTrusted) {
    usedWasmFallback = true;
    pushDiagnosticUnique(diagnostics, {
      code: 'canvas-noise-detected',
      severity: 'info',
    });
  }
  const allowCanvas = probeTrusted && !exceedsCanvasCap;

  const decoded: DecodedImage =
    deps.predecoded ??
    (await deps.registry.decodeImage(decodeFormat!, bytes, {
      allowCanvas,
      maxInputPixels: MAX_INPUT_PIXELS,
    }));

  if (report.detectedFormat === 'heic' && decoded.decodedVia === 'heic-to-csp') {
    pushDiagnosticUnique(diagnostics, {
      code: 'heic-fallback-used',
      severity: 'info',
    });
  }

  let pixels: PixelBuffer = decoded.pixels;

  // Apply EXIF orientation EXACTLY ONCE.
  if (!decoded.exifOrientationApplied && report.exifOrientation > 1) {
    pixels = applyExifOrientation(pixels, report.exifOrientation);
  }

  // Color space normalization
  if (report.colorSpace === 'display-p3') {
    pixels = convertDisplayP3ToSrgb(pixels);
  } else if (report.colorSpace === 'icc-other') {
    pushDiagnosticUnique(diagnostics, {
      code: 'icc-conversion-approx',
      severity: 'info',
      params: { profile: report.colorSpace },
    });
  }

  // Composite transparency onto background color when outputting JPEG
  let hadAlphaComposite = false;
  const bg = options.rule?.background || options.background || '#FFFFFF';
  if (options.outputFormat === 'jpeg' && (decoded.hadAlpha || hasAnyTransparency(pixels))) {
    pixels = compositeOntoBackground(pixels, bg).pixels;
    hadAlphaComposite = true;
    pushDiagnosticUnique(diagnostics, {
      code: 'transparent-white-fill',
      severity: 'info',
      params: { background: bg },
    });
  }

  // Classify content
  deps.onProgress?.('classifying', 0.22);
  assertNotCancelled(deps);
  const contentClass = classifyContent(pixels);
  const nearNeutral = isNearNeutral(pixels);

  // Optional signature cleanup (enforcing hard guard against thumb/photo binarisation)
  let cleanupApplied = false;
  if (options.cleanup?.enabled) {
    deps.onProgress?.('cleaning', 0.3);
    assertNotCancelled(deps);
    const effectiveAllowBinarize =
      Boolean(options.allowBinarize) &&
      options.docKind !== 'thumb' &&
      options.docKind !== 'photo';
    const cleaned = cleanSignature(pixels, options.cleanup, {
      docKind: options.docKind,
      allowBinarize: effectiveAllowBinarize,
    });
    if (cleaned.blocked) {
      pushDiagnosticUnique(diagnostics, {
        code: 'thumb-binarize-blocked',
        severity: 'warn',
      });
    } else {
      pixels = cleaned.pixels;
      cleanupApplied = true;
    }
  }

  // Explicit crop & resize handling
  const linearRGB = contentClass.kind === 'photo';
  if (options.crop) {
    pixels = applyCrop(pixels, options.crop);
  }

  let fixedDimensions: { width: number; height: number } | undefined;
  if (targetDims) {
    const { width: targetW, height: targetH } = targetDims;
    if (checkUpscaleWarning(pixels.width, pixels.height, targetW, targetH)) {
      pushDiagnosticUnique(diagnostics, {
        code: 'upscale-warning',
        severity: 'warn',
        params: { targetW, targetH },
      });
    }

    const aspectMismatch = needsExplicitCrop(pixels.width, pixels.height, targetW, targetH);
    const fit = options.resize.fit;

    if (aspectMismatch && !options.crop && fit === 'crop') {
      // NEVER silently centre-crop: warn and preserve full subject by fitting + padding cleanly.
      pushDiagnosticUnique(diagnostics, {
        code: 'aspect-crop-required',
        severity: 'warn',
        params: { targetW, targetH },
      });
      const contained = computeContainDimensions(pixels.width, pixels.height, targetW, targetH);
      const resized = await deps.registry.resize(pixels, contained.width, contained.height, {
        linearRGB,
      });
      pixels = padToDimensions(resized, targetW, targetH, bg);
      fixedDimensions = { width: targetW, height: targetH };
    } else if (fit === 'pad') {
      const contained = computeContainDimensions(pixels.width, pixels.height, targetW, targetH);
      const resized = await deps.registry.resize(pixels, contained.width, contained.height, {
        linearRGB,
      });
      pixels = padToDimensions(resized, targetW, targetH, bg);
      fixedDimensions = { width: targetW, height: targetH };
    } else if (fit === 'contain') {
      const contained = computeContainDimensions(pixels.width, pixels.height, targetW, targetH);
      pixels = await deps.registry.resize(pixels, contained.width, contained.height, {
        linearRGB,
      });
      fixedDimensions = { width: contained.width, height: contained.height };
    } else {
      // fit === 'stretch', aspect matches within 1%, or user supplied explicit crop rect
      pixels = await deps.registry.resize(pixels, targetW, targetH, { linearRGB });
      fixedDimensions = { width: targetW, height: targetH };
    }
  }

  // Optional forced grayscale
  if (needsGrayscale) {
    pixels = toGrayscale(pixels);
  }

  // Optimize
  deps.onProgress?.('optimising', 0.35);
  assertNotCancelled(deps);
  const willWriteJpegDpi =
    targetDpi !== undefined && targetDpi > 0 && options.outputFormat === 'jpeg';

  const optResult = await optimizeImage(
    pixels,
    {
      format: options.outputFormat,
      qualityPreset: options.qualityPreset,
      makeItUnder: options.makeItUnder,
      rule: options.rule,
      contentClass,
      nearNeutral,
      forceGrayscale: needsGrayscale,
      fixedDimensions,
      preferredQuantizer: options.preferredQuantizer,
      budgetMs: options.budgetMs,
      background: bg,
      skipComPadding: willWriteJpegDpi,
    },
    {
      registry: deps.registry,
      metric: deps.metric,
      quantizers: deps.quantizers,
      isCancelled: deps.isCancelled,
      onProgress: (frac, bestBytes) => {
        deps.onProgress?.('optimising', 0.35 + frac * 0.55, bestBytes);
      },
      presetThresholds: deps.presetThresholds,
      now,
    },
  );

  for (const diag of optResult.diagnostics) {
    pushDiagnosticUnique(diagnostics, diag);
  }

  let outputBytes = optResult.bytes;
  let paddedComBytes = optResult.paddedComBytes;
  let losslessStripOnly = false;
  let qualityBand = optResult.qualityBand;
  let qualityScoreAvailable = optResult.qualityScoreAvailable;

  const transformed =
    Boolean(options.crop) ||
    Boolean(fixedDimensions) ||
    cleanupApplied ||
    needsGrayscale ||
    !sameFormat ||
    !dpiAlreadyMatches ||
    report.colorSpace === 'display-p3' ||
    report.colorSpace === 'cmyk' ||
    Boolean(report.isProgressive) ||
    Boolean(report.isAnimated) ||
    report.bitDepth === 16 ||
    hadAlphaComposite;

  // Retain original (losslessly stripped) when same-format re-encode grew larger and no transform was asked.
  if (!transformed && outputBytes.byteLength >= bytes.byteLength) {
    // Raw unrotated bytes must always keep EXIF orientation (even under 'strip-all') so display stays upright.
    const stripped = stripMetadata(bytes, {
      keepOrientation: report.exifOrientation > 1 || options.metadataMode !== 'strip-all',
      keepIcc: true,
      keepColorChunks: true,
      keepDpi: true,
    });
    const withinMax = !options.rule || stripped.byteLength <= options.rule.maxBytes;
    const withinMin =
      !options.rule ||
      options.rule.minBytes === undefined ||
      options.rule.minBytes > options.rule.maxBytes ||
      stripped.byteLength >= options.rule.minBytes;
    if (stripped.byteLength <= bytes.byteLength && withinMax && withinMin) {
      outputBytes = stripped;
      paddedComBytes = 0;
      losslessStripOnly = true;
      qualityBand = 'lossless';
      qualityScoreAvailable = false;
      pushDiagnosticUnique(diagnostics, {
        code: 'larger-original-kept',
        severity: 'info',
      });
    }
  } else if (!sameFormat && outputBytes.byteLength > bytes.byteLength) {
    pushDiagnosticUnique(diagnostics, {
      code: 'format-conversion-larger',
      severity: 'info',
      params: { format: options.outputFormat.toUpperCase() },
    });
  }

  // Write DPI header if requested.
  deps.onProgress?.('encoding', 0.92);
  if (targetDpi !== undefined && targetDpi > 0) {
    if (options.outputFormat === 'webp') {
      pushDiagnosticUnique(diagnostics, {
        code: 'dpi-unsupported-webp',
        severity: 'warn',
      });
    } else {
      const roundedDpi = Math.round(targetDpi);
      outputBytes = writeDpiHeader(outputBytes, roundedDpi, options.outputFormat);
      pushDiagnosticUnique(diagnostics, {
        code: 'dpi-written',
        severity: 'info',
        params: { dpi: roundedDpi },
      });
    }
  }

  // Single COM padding pass after DPI header so minBytes is exact without double COM markers.
  if (
    options.outputFormat === 'jpeg' &&
    options.rule?.minBytes !== undefined &&
    options.rule.minBytes <= options.rule.maxBytes &&
    outputBytes.byteLength < options.rule.minBytes &&
    paddedComBytes === 0
  ) {
    const padRes = padJpegWithCom(outputBytes, options.rule.minBytes, options.rule.maxBytes);
    if (padRes.paddedBytes > 0) {
      outputBytes = padRes.bytes;
      paddedComBytes = padRes.paddedBytes;
      pushDiagnosticUnique(diagnostics, {
        code: 'com-padding-applied',
        severity: 'info',
        params: { bytes: paddedComBytes },
      });
    }
  }

  // Re-evaluate final rule pass/fail on final output bytes.
  let passesRule: boolean | undefined;
  if (options.rule) {
    const overMax = outputBytes.byteLength > options.rule.maxBytes;
    const underMin =
      options.rule.minBytes !== undefined &&
      options.rule.minBytes <= options.rule.maxBytes &&
      outputBytes.byteLength < options.rule.minBytes;
    const dimMismatch =
      options.rule.widthPx !== undefined &&
      options.rule.heightPx !== undefined &&
      (optResult.width !== options.rule.widthPx || optResult.height !== options.rule.heightPx);
    const fmtAllowed = options.rule.formats.includes(options.outputFormat);

    if (overMax) {
      pushDiagnosticUnique(diagnostics, {
        code: 'size-above-max',
        severity: 'error',
        params: {
          size: formatBytes(outputBytes.byteLength),
          max: formatBytes(options.rule.maxBytes),
          actualBytes: outputBytes.byteLength,
          maxBytes: options.rule.maxBytes,
        },
      });
    }
    if (underMin) {
      pushDiagnosticUnique(diagnostics, {
        code: 'size-below-min',
        severity: 'error',
        params: {
          size: formatBytes(outputBytes.byteLength),
          min: formatBytes(options.rule.minBytes!),
          actualBytes: outputBytes.byteLength,
          minBytes: options.rule.minBytes!,
        },
      });
    }
    if (dimMismatch) {
      pushDiagnosticUnique(diagnostics, {
        code: 'dimension-mismatch',
        severity: 'error',
        params: {
          width: optResult.width,
          height: optResult.height,
          targetW: options.rule.widthPx!,
          targetH: options.rule.heightPx!,
        },
      });
    }
    passesRule = !overMax && !underMin && !dimMismatch && fmtAllowed;
  }

  const outputFilename = resolveOutputFilename(
    filename,
    options.outputFormat,
    options.safeAsciiFilename,
    diagnostics,
  );

  deps.onProgress?.('packaging', 1, outputBytes.byteLength);

  return {
    bytes: ensureOwnedArrayBuffer(outputBytes),
    mime: outputMimeForFormat(options.outputFormat),
    extension: outputExtForFormat(options.outputFormat),
    outputFilename,
    originalFilename: filename,
    originalBytes: bytes.byteLength,
    outputBytes: outputBytes.byteLength,
    width: optResult.width,
    height: optResult.height,
    dpi:
      targetDpi !== undefined && targetDpi > 0 && options.outputFormat !== 'webp'
        ? Math.round(targetDpi)
        : report.dpi?.x,
    format: options.outputFormat,
    contentClass,
    chosen: {
      ...optResult.chosen,
      bytes: outputBytes.byteLength,
      ...(paddedComBytes > 0 ? { paddedBytes: paddedComBytes } : {}),
    },
    baseline: optResult.baseline,
    ssim2: optResult.ssim2,
    inkOverlap: optResult.inkOverlap,
    qualityBand,
    qualityScoreAvailable,
    usedWasmFallback,
    paddedComBytes,
    elapsedMs: now() - startedAt,
    diagnostics,
    passesRule,
    ...(losslessStripOnly ? { losslessStripOnly: true } : {}),
  };
}
