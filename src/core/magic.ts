import { MAX_INPUT_PIXELS, MAX_INPUT_SIDE } from '../types/codecs.ts';
import type { DetectedFormat, PdfCheckSummary } from '../types/index.ts';
import {
  PNG_SIGNATURE,
  matchAscii,
  matchBytes,
  readAscii,
  readI32LE,
  readU16,
  readU16BE,
  readU16LE,
  readU24LE,
  readU32,
  readU32BE,
  readU32LE,
  scanJpegSegments,
  scanPngChunks,
  scanWebpChunks,
} from './bin.ts';

const HEIC_BRANDS = new Set([
  'heic',
  'heix',
  'hevc',
  'hevx',
  'heim',
  'heis',
  'hevm',
  'hevs',
  'mif1',
  'msf1',
]);

const SOF_MARKERS = new Set([
  0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf,
]);

const PROGRESSIVE_SOF_MARKERS = new Set([0xc2, 0xc6, 0xca, 0xce]);

export interface MagicInspection {
  format: DetectedFormat;
  width?: number;
  height?: number;
  bitDepth?: number;
  isProgressive: boolean;
  isAnimated: boolean;
  hasTransparency: boolean;
  isCmyk: boolean;
  adobeTransform?: number;
  isTruncated: boolean;
  isCorrupt: boolean;
  isZeroByte: boolean;
  exceedsInputCap: boolean;
  isCompressionBomb: boolean;
  pdf?: PdfCheckSummary;
}

function isHeicFtyp(bytes: Uint8Array): boolean {
  if (bytes.length < 12 || !matchAscii(bytes, 4, 'ftyp')) return false;
  const rawSize = readU32BE(bytes, 0);
  const boxEnd = rawSize === 0 ? bytes.length : Math.min(bytes.length, rawSize);
  if (rawSize > 0 && rawSize < 12) return false;
  const majorBrand = readAscii(bytes, 8, 4).toLowerCase();
  if (HEIC_BRANDS.has(majorBrand)) return true;
  // Compatible brands start at offset 16 (after 4-byte minor_version)
  for (let offset = 16; offset + 4 <= boxEnd; offset += 4) {
    const brand = readAscii(bytes, offset, 4).toLowerCase();
    if (HEIC_BRANDS.has(brand)) return true;
  }
  return false;
}

function hasJpegEoi(bytes: Uint8Array): boolean {
  // Check strict end of stream; allow up to 16 trailing 0x00 fill bytes sometimes emitted by cameras.
  let end = bytes.length;
  let zeros = 0;
  while (end > 2 && bytes[end - 1] === 0x00 && zeros < 16) {
    end--;
    zeros++;
  }
  return end >= 2 && bytes[end - 2] === 0xff && bytes[end - 1] === 0xd9;
}

export function detectFormat(bytes: Uint8Array): DetectedFormat {
  if (bytes.length === 0) return 'unknown';
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'jpeg';
  }
  if (matchBytes(bytes, 0, PNG_SIGNATURE)) {
    const { chunks } = scanPngChunks(bytes);
    for (const chunk of chunks) {
      if (chunk.type === 'IDAT') break;
      if (chunk.type === 'acTL') return 'apng';
    }
    return 'png';
  }
  if (
    bytes.length >= 12 &&
    matchAscii(bytes, 0, 'RIFF') &&
    matchAscii(bytes, 8, 'WEBP')
  ) {
    const { chunks } = scanWebpChunks(bytes);
    for (const chunk of chunks) {
      if (chunk.type === 'ANIM') return 'webp-anim';
      if (chunk.type === 'VP8X' && chunk.length >= 1) {
        const flags = bytes[chunk.dataOffset] ?? 0;
        if ((flags & 0x02) !== 0) return 'webp-anim';
      }
    }
    return 'webp';
  }
  if (isHeicFtyp(bytes)) {
    return 'heic';
  }
  if (matchAscii(bytes, 0, 'GIF87a') || matchAscii(bytes, 0, 'GIF89a')) {
    return 'gif';
  }
  if (bytes.length >= 26 && bytes[0] === 0x42 && bytes[1] === 0x4d) {
    return 'bmp';
  }
  if (
    bytes.length >= 4 &&
    ((bytes[0] === 0x49 && bytes[1] === 0x49 && bytes[2] === 0x2a && bytes[3] === 0x00) ||
      (bytes[0] === 0x4d && bytes[1] === 0x4d && bytes[2] === 0x00 && bytes[3] === 0x2a))
  ) {
    return 'tiff';
  }
  if (matchAscii(bytes, 0, '%PDF-')) {
    return 'pdf';
  }
  return 'unknown';
}

function checkHeaderBomb(
  format: DetectedFormat,
  byteLength: number,
  width?: number,
  height?: number,
): { exceedsInputCap: boolean; isCompressionBomb: boolean } {
  if (width === undefined || height === undefined || width <= 0 || height <= 0) {
    return { exceedsInputCap: false, isCompressionBomb: false };
  }
  const pixels = width * height;
  const exceedsDim =
    width > MAX_INPUT_SIDE || height > MAX_INPUT_SIDE || pixels > MAX_INPUT_PIXELS;
  const isCompressionBomb =
    (pixels > 1_000_000 && byteLength < pixels / 1000 && format !== 'png') ||
    (pixels > 25_000_000 && byteLength < 2048);
  return {
    exceedsInputCap: exceedsDim || isCompressionBomb,
    isCompressionBomb,
  };
}

function parseHeicDimensions(bytes: Uint8Array): {
  width?: number;
  height?: number;
  corrupt: boolean;
} {
  if (bytes.length < 12) return { corrupt: true };
  const ftypSize = readU32BE(bytes, 0);
  if (ftypSize !== 0 && (ftypSize < 12 || ftypSize > bytes.length)) {
    return { corrupt: true };
  }

  let bestW = 0;
  let bestH = 0;
  let visited = 0;
  const maxVisited = 512;

  const walkBoxes = (start: number, end: number, depth: number): void => {
    if (depth > 8 || start >= end) return;
    let pos = start;
    while (pos + 8 <= end && visited < maxVisited) {
      visited++;
      let boxSize = readU32BE(bytes, pos);
      const boxType = readAscii(bytes, pos + 4, 4);
      let headerSize = 8;

      if (boxSize === 1) {
        if (pos + 16 > end) break;
        const hi = readU32BE(bytes, pos + 8);
        const lo = readU32BE(bytes, pos + 12);
        // Reject sizes exceeding safe JS integer range or container bounds
        if (hi > 0x001fffff) break;
        boxSize = hi * 0x100000000 + lo;
        headerSize = 16;
      } else if (boxSize === 0) {
        boxSize = end - pos;
      }

      if (boxSize < headerSize || pos + boxSize > end) break;
      const bodyStart = pos + headerSize;
      const bodyEnd = pos + boxSize;

      if (boxType === 'meta') {
        // FullBox: 4-byte version + flags before child boxes
        if (bodyStart + 4 <= bodyEnd) {
          walkBoxes(bodyStart + 4, bodyEnd, depth + 1);
        }
      } else if (boxType === 'iprp' || boxType === 'ipco') {
        walkBoxes(bodyStart, bodyEnd, depth + 1);
      } else if (boxType === 'ispe') {
        if (bodyStart + 12 <= bodyEnd) {
          const w = readU32BE(bytes, bodyStart + 4);
          const h = readU32BE(bytes, bodyStart + 8);
          if (w > 0 && h > 0 && w * h > bestW * bestH) {
            bestW = w;
            bestH = h;
          }
        }
      }

      pos = bodyEnd;
    }
  };

  walkBoxes(0, bytes.length, 0);
  if (bestW > 0 && bestH > 0) {
    return { width: bestW, height: bestH, corrupt: false };
  }
  return { corrupt: false };
}

function parseTiffDimensions(bytes: Uint8Array): {
  width?: number;
  height?: number;
  corrupt: boolean;
} {
  if (bytes.length < 8) return { corrupt: true };
  const littleEndian = bytes[0] === 0x49 && bytes[1] === 0x49;
  const magic = readU16(bytes, 2, littleEndian);
  if (magic !== 42) return { corrupt: true };
  const ifdOffset = readU32(bytes, 4, littleEndian);
  if (ifdOffset + 2 > bytes.length) return { corrupt: true };
  const entryCount = readU16(bytes, ifdOffset, littleEndian);
  if (entryCount === 0 || ifdOffset + 2 + entryCount * 12 > bytes.length) {
    return { corrupt: true };
  }
  let width: number | undefined;
  let height: number | undefined;
  for (let i = 0; i < entryCount; i++) {
    const entryOffset = ifdOffset + 2 + i * 12;
    const tag = readU16(bytes, entryOffset, littleEndian);
    const type = readU16(bytes, entryOffset + 2, littleEndian);
    const count = readU32(bytes, entryOffset + 4, littleEndian);
    if (count !== 1) continue;
    let value: number | undefined;
    if (type === 3) {
      value = readU16(bytes, entryOffset + 8, littleEndian);
    } else if (type === 4) {
      value = readU32(bytes, entryOffset + 8, littleEndian);
    }
    if (value !== undefined && value > 0) {
      if (tag === 0x0100) width = value;
      if (tag === 0x0101) height = value;
    }
  }
  if (!width || !height) return { corrupt: true };
  return { width, height, corrupt: false };
}

function bytesToLatin1Window(bytes: Uint8Array): string {
  const maxFullScan = 8 * 1024 * 1024;
  if (bytes.length <= maxFullScan) {
    return decodeLatin1Slice(bytes, 0, bytes.length);
  }
  const head = decodeLatin1Slice(bytes, 0, 2 * 1024 * 1024);
  const tail = decodeLatin1Slice(bytes, bytes.length - 2 * 1024 * 1024, bytes.length);
  return `${head}\n${tail}`;
}

function decodeLatin1Slice(bytes: Uint8Array, start: number, end: number): string {
  const chunkSize = 0x8000;
  let result = '';
  for (let i = start; i < end; i += chunkSize) {
    const sliceEnd = Math.min(end, i + chunkSize);
    result += String.fromCharCode(...bytes.subarray(i, sliceEnd));
  }
  return result;
}

export function parsePdfSummary(bytes: Uint8Array): PdfCheckSummary {
  const header = readAscii(bytes, 0, Math.min(16, bytes.length));
  const versionMatch = /^%PDF-(\d+\.\d+)/.exec(header);
  const text = bytesToLatin1Window(bytes);
  const encrypted = /\/Encrypt(?=\s|\d|<<|\[|\(|\/|$)/.test(text);
  const pageMatches = text.match(/\/Type\s*\/Page(?![sA-Za-z0-9])/g);
  const estimatedPages = pageMatches && pageMatches.length > 0 ? pageMatches.length : undefined;
  return {
    encrypted,
    pdfVersion: versionMatch?.[1],
    estimatedPages,
  };
}

export function hasPdfDigitalSignature(bytes: Uint8Array): boolean {
  const text = bytesToLatin1Window(bytes);
  return /\/Type\s*\/Sig(?![A-Za-z0-9])/.test(text) || /\/ByteRange\s*\[/.test(text);
}

export function inspectMagicAndHeader(bytes: Uint8Array): MagicInspection {
  if (bytes.length === 0) {
    return {
      format: 'unknown',
      isProgressive: false,
      isAnimated: false,
      hasTransparency: false,
      isCmyk: false,
      isTruncated: false,
      isCorrupt: false,
      isZeroByte: true,
      exceedsInputCap: false,
      isCompressionBomb: false,
    };
  }

  const baseFormat = detectFormat(bytes);

  if (baseFormat === 'jpeg') {
    const scan = scanJpegSegments(bytes);
    let width: number | undefined;
    let height: number | undefined;
    let bitDepth: number | undefined;
    let components: number | undefined;
    let isProgressive = false;
    let adobeTransform: number | undefined;

    for (const seg of scan.segments) {
      if (seg.marker === 0xee && seg.dataLength >= 12 && matchAscii(bytes, seg.dataOffset, 'Adobe')) {
        adobeTransform = bytes[seg.dataOffset + 11];
      } else if (SOF_MARKERS.has(seg.marker) && seg.dataLength >= 6) {
        bitDepth = bytes[seg.dataOffset];
        height = readU16BE(bytes, seg.dataOffset + 1);
        width = readU16BE(bytes, seg.dataOffset + 3);
        components = bytes[seg.dataOffset + 5];
        if (PROGRESSIVE_SOF_MARKERS.has(seg.marker)) {
          isProgressive = true;
        }
      }
    }

    const isCmyk =
      components === 4 ||
      adobeTransform === 2 ||
      (adobeTransform === 0 && components !== 3);
    const hasEoi = hasJpegEoi(bytes);
    const missingDims = width === undefined || height === undefined || width === 0 || height === 0;
    const isTruncated = scan.truncatedHeader || !hasEoi;
    const isCorrupt = scan.corruptMarker || (missingDims && !scan.truncatedHeader) || width === 0 || height === 0;
    const bomb = checkHeaderBomb('jpeg', bytes.length, width, height);

    return {
      format: 'jpeg',
      width: width && width > 0 ? width : undefined,
      height: height && height > 0 ? height : undefined,
      bitDepth,
      isProgressive,
      isAnimated: false,
      hasTransparency: false,
      isCmyk,
      adobeTransform,
      isTruncated,
      isCorrupt,
      isZeroByte: false,
      exceedsInputCap: bomb.exceedsInputCap,
      isCompressionBomb: bomb.isCompressionBomb,
    };
  }

  if (baseFormat === 'png' || baseFormat === 'apng') {
    const scan = scanPngChunks(bytes);
    let width: number | undefined;
    let height: number | undefined;
    let bitDepth: number | undefined;
    let colorType: number | undefined;
    let isAnimated = baseFormat === 'apng';
    let hasTransparency = false;
    let seenIdat = false;
    let isCorrupt = scan.invalid;

    const first = scan.chunks[0];
    if (!first || first.type !== 'IHDR' || first.length !== 13) {
      isCorrupt = true;
    } else {
      width = readU32BE(bytes, first.dataOffset);
      height = readU32BE(bytes, first.dataOffset + 4);
      bitDepth = bytes[first.dataOffset + 8];
      colorType = bytes[first.dataOffset + 9];
      if (width === 0 || height === 0) isCorrupt = true;
      if (colorType === 4 || colorType === 6) hasTransparency = true;
    }

    for (const chunk of scan.chunks) {
      if (chunk.type === 'IDAT') {
        seenIdat = true;
      } else if (chunk.type === 'acTL' && !seenIdat) {
        isAnimated = true;
      } else if (chunk.type === 'tRNS') {
        hasTransparency = true;
      }
    }

    const isTruncated = scan.truncated;
    if (!seenIdat && !isTruncated) isCorrupt = true;
    const format: DetectedFormat = isAnimated ? 'apng' : 'png';
    const bomb = checkHeaderBomb(format, bytes.length, width, height);

    return {
      format,
      width: width && width > 0 ? width : undefined,
      height: height && height > 0 ? height : undefined,
      bitDepth,
      isProgressive: false,
      isAnimated,
      hasTransparency,
      isCmyk: false,
      isTruncated,
      isCorrupt,
      isZeroByte: false,
      exceedsInputCap: bomb.exceedsInputCap,
      isCompressionBomb: bomb.isCompressionBomb,
    };
  }

  if (baseFormat === 'webp' || baseFormat === 'webp-anim') {
    const scan = scanWebpChunks(bytes);
    let width: number | undefined;
    let height: number | undefined;
    let isAnimated = baseFormat === 'webp-anim';
    let hasTransparency = false;
    let isCorrupt = scan.invalid;

    for (const chunk of scan.chunks) {
      if (chunk.type === 'VP8X' && chunk.length >= 10) {
        const flags = bytes[chunk.dataOffset] ?? 0;
        if ((flags & 0x02) !== 0) isAnimated = true;
        if ((flags & 0x10) !== 0) hasTransparency = true;
        width = 1 + readU24LE(bytes, chunk.dataOffset + 4);
        height = 1 + readU24LE(bytes, chunk.dataOffset + 7);
      } else if (chunk.type === 'ANIM') {
        isAnimated = true;
      } else if (chunk.type === 'ALPH') {
        hasTransparency = true;
      } else if (chunk.type === 'VP8 ' && chunk.length >= 10) {
        const isKeyframe = ((bytes[chunk.dataOffset] ?? 1) & 1) === 0;
        const startCodeOk =
          bytes[chunk.dataOffset + 3] === 0x9d &&
          bytes[chunk.dataOffset + 4] === 0x01 &&
          bytes[chunk.dataOffset + 5] === 0x2a;
        if (isKeyframe && startCodeOk && width === undefined) {
          width = readU16LE(bytes, chunk.dataOffset + 6) & 0x3fff;
          height = readU16LE(bytes, chunk.dataOffset + 8) & 0x3fff;
        }
      } else if (chunk.type === 'VP8L' && chunk.length >= 5) {
        if (bytes[chunk.dataOffset] === 0x2f) {
          const bits = readU32LE(bytes, chunk.dataOffset + 1);
          if (width === undefined) {
            width = (bits & 0x3fff) + 1;
            height = ((bits >>> 14) & 0x3fff) + 1;
          }
          if (((bits >>> 28) & 1) !== 0) {
            hasTransparency = true;
          }
        }
      }
    }

    if (!width || !height) {
      if (!scan.truncated) isCorrupt = true;
    }
    const format: DetectedFormat = isAnimated ? 'webp-anim' : 'webp';
    const bomb = checkHeaderBomb(format, bytes.length, width, height);

    return {
      format,
      width: width && width > 0 ? width : undefined,
      height: height && height > 0 ? height : undefined,
      isProgressive: false,
      isAnimated,
      hasTransparency,
      isCmyk: false,
      isTruncated: scan.truncated,
      isCorrupt,
      isZeroByte: false,
      exceedsInputCap: bomb.exceedsInputCap,
      isCompressionBomb: bomb.isCompressionBomb,
    };
  }

  if (baseFormat === 'heic') {
    const { width, height, corrupt } = parseHeicDimensions(bytes);
    const bomb = checkHeaderBomb('heic', bytes.length, width, height);
    return {
      format: 'heic',
      width,
      height,
      isProgressive: false,
      isAnimated: false,
      hasTransparency: false,
      isCmyk: false,
      isTruncated: false,
      isCorrupt: corrupt,
      isZeroByte: false,
      exceedsInputCap: bomb.exceedsInputCap,
      isCompressionBomb: bomb.isCompressionBomb,
    };
  }

  if (baseFormat === 'gif') {
    const corrupt = bytes.length < 10;
    const width = corrupt ? undefined : readU16LE(bytes, 6);
    const height = corrupt ? undefined : readU16LE(bytes, 8);
    const bomb = checkHeaderBomb('gif', bytes.length, width, height);
    return {
      format: 'gif',
      width: width && width > 0 ? width : undefined,
      height: height && height > 0 ? height : undefined,
      isProgressive: false,
      isAnimated: false,
      hasTransparency: false,
      isCmyk: false,
      isTruncated: false,
      isCorrupt: corrupt || width === 0 || height === 0,
      isZeroByte: false,
      exceedsInputCap: bomb.exceedsInputCap,
      isCompressionBomb: bomb.isCompressionBomb,
    };
  }

  if (baseFormat === 'bmp') {
    const dibSize = readU32LE(bytes, 14);
    let width: number | undefined;
    let height: number | undefined;
    let corrupt = dibSize < 12;
    if (dibSize === 12 && bytes.length >= 26) {
      width = readU16LE(bytes, 18);
      height = readU16LE(bytes, 20);
    } else if (dibSize >= 40 && bytes.length >= 26) {
      width = readI32LE(bytes, 18);
      height = Math.abs(readI32LE(bytes, 22));
    } else {
      corrupt = true;
    }
    if (!width || !height || width <= 0 || height <= 0) corrupt = true;
    const bomb = checkHeaderBomb('bmp', bytes.length, width, height);
    return {
      format: 'bmp',
      width: width && width > 0 ? width : undefined,
      height: height && height > 0 ? height : undefined,
      isProgressive: false,
      isAnimated: false,
      hasTransparency: false,
      isCmyk: false,
      isTruncated: false,
      isCorrupt: corrupt,
      isZeroByte: false,
      exceedsInputCap: bomb.exceedsInputCap,
      isCompressionBomb: bomb.isCompressionBomb,
    };
  }

  if (baseFormat === 'tiff') {
    const { width, height, corrupt } = parseTiffDimensions(bytes);
    const bomb = checkHeaderBomb('tiff', bytes.length, width, height);
    return {
      format: 'tiff',
      width,
      height,
      isProgressive: false,
      isAnimated: false,
      hasTransparency: false,
      isCmyk: false,
      isTruncated: false,
      isCorrupt: corrupt,
      isZeroByte: false,
      exceedsInputCap: bomb.exceedsInputCap,
      isCompressionBomb: bomb.isCompressionBomb,
    };
  }

  if (baseFormat === 'pdf') {
    return {
      format: 'pdf',
      isProgressive: false,
      isAnimated: false,
      hasTransparency: false,
      isCmyk: false,
      isTruncated: false,
      isCorrupt: false,
      isZeroByte: false,
      exceedsInputCap: false,
      isCompressionBomb: false,
      pdf: parsePdfSummary(bytes),
    };
  }

  return {
    format: 'unknown',
    isProgressive: false,
    isAnimated: false,
    hasTransparency: false,
    isCmyk: false,
    isTruncated: false,
    isCorrupt: false,
    isZeroByte: false,
    exceedsInputCap: false,
    isCompressionBomb: false,
  };
}
