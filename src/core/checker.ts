import { MAX_CANVAS_PIXELS } from '../types/codecs.ts';
import type {
  DetectedFormat,
  Diagnostic,
  FileCheckReport,
  FormRule,
  SupportedFormat,
} from '../types/index.ts';
import { formatBytes } from './bytes.ts';
import { detectColorSpace } from './color.ts';
import { checkFilename, getExtension } from './filename.ts';
import { inspectMagicAndHeader } from './magic.ts';
import { parseDpi, parseExifOrientation } from './metadata.ts';

function mimeToFormat(mime: string): DetectedFormat | null {
  const norm = mime.split(';')[0]?.trim().toLowerCase() ?? '';
  if (!norm || norm === 'application/octet-stream') return null;
  if (norm === 'image/jpeg' || norm === 'image/jpg' || norm === 'image/pjpeg') return 'jpeg';
  if (norm === 'image/png' || norm === 'image/x-png') return 'png';
  if (norm === 'image/apng') return 'apng';
  if (norm === 'image/webp') return 'webp';
  if (norm === 'image/heic' || norm === 'image/heif' || norm === 'image/heic-sequence' || norm === 'image/heif-sequence') {
    return 'heic';
  }
  if (norm === 'image/gif') return 'gif';
  if (norm === 'image/bmp' || norm === 'image/x-ms-bmp') return 'bmp';
  if (norm === 'image/tiff') return 'tiff';
  if (norm === 'application/pdf') return 'pdf';
  return null;
}

function isMimeCompatible(detected: DetectedFormat, declared: DetectedFormat | null): boolean {
  if (!declared || detected === 'unknown') return true;
  if (detected === declared) return true;
  if (detected === 'apng' && declared === 'png') return true;
  if (detected === 'webp-anim' && declared === 'webp') return true;
  return false;
}

function toSupportedFormat(detected: DetectedFormat): SupportedFormat | null {
  if (detected === 'jpeg') return 'jpeg';
  if (detected === 'png' || detected === 'apng') return 'png';
  if (detected === 'webp' || detected === 'webp-anim') return 'webp';
  if (detected === 'pdf') return 'pdf';
  return null;
}

export function checkFile(
  bytes: Uint8Array,
  filename: string,
  declaredMime: string,
  rule?: FormRule,
): FileCheckReport {
  const inspection = inspectMagicAndHeader(bytes);
  const declaredExtension = getExtension(filename);
  const diagnostics: Diagnostic[] = [];

  const exifOrientation =
    inspection.format === 'jpeg' ||
    inspection.format === 'png' ||
    inspection.format === 'apng' ||
    inspection.format === 'webp' ||
    inspection.format === 'webp-anim'
      ? parseExifOrientation(bytes, inspection.format)
      : 1;

  const dpi =
    inspection.format === 'jpeg' ||
    inspection.format === 'png' ||
    inspection.format === 'apng'
      ? parseDpi(bytes, inspection.format)
      : undefined;

  const colorSpace =
    inspection.format === 'jpeg' ||
    inspection.format === 'png' ||
    inspection.format === 'apng' ||
    inspection.format === 'webp' ||
    inspection.format === 'webp-anim'
      ? detectColorSpace(bytes, inspection.format)
      : 'unknown';

  const fnReport = checkFilename(filename, inspection.format, rule?.filenamePattern);

  const headerWidth = inspection.width;
  const headerHeight = inspection.height;
  const swapDims = exifOrientation >= 5 && exifOrientation <= 8;
  const width = swapDims ? headerHeight : headerWidth;
  const height = swapDims ? headerWidth : headerHeight;

  let ruleFailed = false;

  if (inspection.isZeroByte) {
    diagnostics.push({ code: 'zero-byte', severity: 'error' });
    ruleFailed = true;
  }

  if (inspection.exceedsInputCap) {
    diagnostics.push({
      code: 'exceeds-input-cap',
      severity: 'error',
      params: {
        ...(headerWidth !== undefined ? { width: headerWidth } : {}),
        ...(headerHeight !== undefined ? { height: headerHeight } : {}),
        compressionBomb: inspection.isCompressionBomb,
      },
    });
    ruleFailed = true;
  } else if (
    headerWidth !== undefined &&
    headerHeight !== undefined &&
    headerWidth * headerHeight > MAX_CANVAS_PIXELS
  ) {
    diagnostics.push({
      code: 'exceeds-canvas-cap',
      severity: 'info',
      params: { width: headerWidth, height: headerHeight },
    });
  }

  if (inspection.isTruncated) {
    diagnostics.push({ code: 'truncated-file', severity: 'error' });
    ruleFailed = true;
  }

  if (inspection.isCorrupt) {
    diagnostics.push({ code: 'corrupt-header', severity: 'error' });
    ruleFailed = true;
  }

  if (inspection.format === 'apng') {
    diagnostics.push({ code: 'animated-apng', severity: 'warn' });
  } else if (inspection.format === 'webp-anim') {
    diagnostics.push({ code: 'animated-webp', severity: 'warn' });
  } else if (
    !inspection.isZeroByte &&
    (inspection.format === 'gif' ||
      inspection.format === 'bmp' ||
      inspection.format === 'tiff' ||
      inspection.format === 'unknown')
  ) {
    diagnostics.push({
      code: 'format-unsupported',
      severity: 'error',
      params: { detected: inspection.format },
    });
    ruleFailed = true;
  } else if (inspection.format === 'pdf') {
    if (inspection.pdf?.encrypted) {
      diagnostics.push({ code: 'pdf-locked', severity: 'error' });
      diagnostics.push({ code: 'pdf-encrypted-notice', severity: 'info' });
      ruleFailed = true;
    }
    diagnostics.push({ code: 'pdf-stage2-notice', severity: 'info' });
  }

  // Extension or declared MIME disagrees with magic bytes
  const mimeFormat = mimeToFormat(declaredMime);
  const extMismatch = fnReport.reasons.includes('ext-mismatch');
  const mimeMismatch = !isMimeCompatible(inspection.format, mimeFormat);
  if (!inspection.isZeroByte && inspection.format !== 'unknown' && (extMismatch || mimeMismatch)) {
    diagnostics.push({
      code: 'format-mismatch',
      severity: 'warn',
      params: {
        detected: inspection.format,
        declared: declaredExtension || declaredMime,
        ...(declaredExtension ? { declaredExt: declaredExtension } : {}),
        ...(declaredMime ? { declaredMime } : {}),
      },
    });
  }

  if (inspection.isCmyk) {
    diagnostics.push({ code: 'cmyk-jpeg', severity: 'warn' });
  }

  if (
    inspection.bitDepth === 16 &&
    (inspection.format === 'png' || inspection.format === 'apng')
  ) {
    diagnostics.push({ code: 'png-16bit', severity: 'warn' });
  }

  if (inspection.isProgressive) {
    diagnostics.push({ code: 'progressive-jpeg', severity: 'warn' });
  }

  if (exifOrientation >= 2 && exifOrientation <= 8) {
    diagnostics.push({
      code: 'exif-rotated',
      severity: 'info',
      params: { orientation: exifOrientation },
    });
  }

  if (colorSpace === 'display-p3') {
    diagnostics.push({
      code: 'wide-gamut-icc',
      severity: 'info',
      params: { profile: colorSpace },
    });
  } else if (colorSpace === 'icc-other') {
    diagnostics.push({
      code: 'icc-conversion-approx',
      severity: 'info',
      params: { profile: colorSpace },
    });
  }

  if (inspection.hasTransparency) {
    diagnostics.push({ code: 'has-transparency', severity: 'info' });
  }

  const hygieneReasons = fnReport.reasons.filter(
    (r) => r !== 'ext-mismatch' && r !== 'pattern-mismatch',
  );
  if (hygieneReasons.length > 0) {
    diagnostics.push({
      code: 'risky-filename',
      severity: 'warn',
      params: { reasons: hygieneReasons.join(',') },
    });
  }

  if (fnReport.reasons.includes('pattern-mismatch')) {
    diagnostics.push({
      code: 'filename-pattern-mismatch',
      severity: 'error',
      params: {
        ...(rule?.filenamePattern ? { pattern: rule.filenamePattern } : {}),
      },
    });
    ruleFailed = true;
  }

  let passesRule: boolean | undefined;
  if (rule) {
    if (rule.minBytes !== undefined && rule.minBytes > rule.maxBytes) {
      diagnostics.push({
        code: 'rule-kb-window-conflict',
        severity: 'warn',
        params: { minBytes: rule.minBytes, maxBytes: rule.maxBytes },
      });
    }

    const supported = toSupportedFormat(inspection.format);
    if (!supported || !rule.formats.includes(supported)) {
      diagnostics.push({
        code: 'format-not-allowed',
        severity: 'error',
        params: {
          detected: inspection.format,
          allowed: rule.formats.join(','),
        },
      });
      ruleFailed = true;
    }

    if (rule.minBytes !== undefined && bytes.length < rule.minBytes) {
      diagnostics.push({
        code: 'size-below-min',
        severity: 'error',
        params: {
          size: formatBytes(bytes.length),
          min: formatBytes(rule.minBytes),
          actualBytes: bytes.length,
          minBytes: rule.minBytes,
        },
      });
      ruleFailed = true;
    }

    if (bytes.length > rule.maxBytes) {
      diagnostics.push({
        code: 'size-above-max',
        severity: 'error',
        params: {
          size: formatBytes(bytes.length),
          max: formatBytes(rule.maxBytes),
          actualBytes: bytes.length,
          maxBytes: rule.maxBytes,
        },
      });
      ruleFailed = true;
    }

    if (
      rule.widthPx !== undefined &&
      rule.heightPx !== undefined &&
      width !== undefined &&
      height !== undefined &&
      (width !== rule.widthPx || height !== rule.heightPx)
    ) {
      diagnostics.push({
        code: 'dimension-mismatch',
        severity: 'error',
        params: {
          width,
          height,
          targetW: rule.widthPx,
          targetH: rule.heightPx,
        },
      });
      ruleFailed = true;
    }

    passesRule = !ruleFailed;
  }

  return {
    detectedFormat: inspection.format,
    declaredExtension,
    declaredMime,
    sizeBytes: bytes.length,
    width,
    height,
    headerWidth,
    headerHeight,
    dpi,
    colorSpace,
    bitDepth: inspection.bitDepth,
    isProgressive: inspection.isProgressive,
    isAnimated: inspection.isAnimated,
    hasTransparency: inspection.hasTransparency,
    exifOrientation,
    isTruncated: inspection.isTruncated,
    isCorrupt: inspection.isCorrupt,
    filename: fnReport,
    pdf: inspection.pdf,
    diagnostics,
    passesRule,
  };
}
