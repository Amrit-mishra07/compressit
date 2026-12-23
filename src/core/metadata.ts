import type { DetectedFormat } from '../types/index.ts';
import {
  concatUint8,
  matchAscii,
  readU16,
  readU16BE,
  readU32,
  readU32BE,
  scanJpegSegments,
  scanPngChunks,
  scanWebpChunks,
  writeU16BE,
  writeU32BE,
  writeU32LE,
} from './bin.ts';
import { detectFormat } from './magic.ts';

const CRC32_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let bit = 0; bit < 8; bit++) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC32_TABLE[i] = c >>> 0;
}

export function crc32(bytes: Uint8Array, start = 0, end = bytes.length): number {
  let crc = 0xffffffff;
  const clampedStart = Math.max(0, start);
  const clampedEnd = Math.min(bytes.length, end);
  for (let i = clampedStart; i < clampedEnd; i++) {
    const idx = (crc ^ (bytes[i] ?? 0)) & 0xff;
    crc = (CRC32_TABLE[idx] ?? 0) ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export function buildPngChunk(type: string, data: Uint8Array): Uint8Array {
  const chunk = new Uint8Array(12 + data.length);
  writeU32BE(chunk, 0, data.length);
  for (let i = 0; i < 4; i++) {
    chunk[4 + i] = type.charCodeAt(i);
  }
  chunk.set(data, 8);
  const sum = crc32(chunk, 4, 8 + data.length);
  writeU32BE(chunk, 8 + data.length, sum);
  return chunk;
}

interface TiffExifInfo {
  orientation: number;
  dpi?: { x: number; y: number };
  exifColorSpace?: number;
}

function readRational(
  bytes: Uint8Array,
  offset: number,
  end: number,
  littleEndian: boolean,
): number | undefined {
  if (offset < 0 || offset + 8 > end) return undefined;
  const num = readU32(bytes, offset, littleEndian);
  const den = readU32(bytes, offset + 4, littleEndian);
  if (den === 0) return undefined;
  const value = num / den;
  return Number.isFinite(value) && value > 0 ? value : undefined;
}

function parseTiffExif(
  bytes: Uint8Array,
  tiffStart: number,
  tiffEnd: number,
): TiffExifInfo {
  const result: TiffExifInfo = { orientation: 1 };
  if (tiffStart < 0 || tiffEnd > bytes.length || tiffEnd - tiffStart < 8) {
    return result;
  }

  const b0 = bytes[tiffStart];
  const b1 = bytes[tiffStart + 1];
  let littleEndian: boolean;
  if (b0 === 0x49 && b1 === 0x49) {
    littleEndian = true;
  } else if (b0 === 0x4d && b1 === 0x4d) {
    littleEndian = false;
  } else {
    return result;
  }

  if (readU16(bytes, tiffStart + 2, littleEndian) !== 42) return result;
  const ifd0Rel = readU32(bytes, tiffStart + 4, littleEndian);
  if (ifd0Rel < 8 || ifd0Rel >= tiffEnd - tiffStart) return result;

  const ifd0 = tiffStart + ifd0Rel;
  if (ifd0 + 2 > tiffEnd) return result;
  const entryCount = readU16(bytes, ifd0, littleEndian);
  const maxEntries = Math.min(entryCount, Math.floor((tiffEnd - (ifd0 + 2)) / 12));

  let xRes: number | undefined;
  let yRes: number | undefined;
  let resUnit = 2; // EXIF default: inches
  let exifSubIfdRel: number | undefined;

  for (let i = 0; i < maxEntries; i++) {
    const entry = ifd0 + 2 + i * 12;
    const tag = readU16(bytes, entry, littleEndian);
    const type = readU16(bytes, entry + 2, littleEndian);
    const count = readU32(bytes, entry + 4, littleEndian);

    if (tag === 0x0112 && type === 3 && count >= 1) {
      const orient = readU16(bytes, entry + 8, littleEndian);
      if (orient >= 1 && orient <= 8) {
        result.orientation = orient;
      }
    } else if (tag === 0x011a && type === 5 && count >= 1) {
      const valRel = readU32(bytes, entry + 8, littleEndian);
      xRes = readRational(bytes, tiffStart + valRel, tiffEnd, littleEndian);
    } else if (tag === 0x011b && type === 5 && count >= 1) {
      const valRel = readU32(bytes, entry + 8, littleEndian);
      yRes = readRational(bytes, tiffStart + valRel, tiffEnd, littleEndian);
    } else if (tag === 0x0128 && type === 3 && count >= 1) {
      resUnit = readU16(bytes, entry + 8, littleEndian);
    } else if (tag === 0x8769 && (type === 4 || type === 3) && count >= 1) {
      exifSubIfdRel = readU32(bytes, entry + 8, littleEndian);
    }
  }

  if (xRes !== undefined && yRes !== undefined) {
    if (resUnit === 2) {
      const x = Math.round(xRes);
      const y = Math.round(yRes);
      if (x > 0 && y > 0) result.dpi = { x, y };
    } else if (resUnit === 3) {
      const x = Math.round(xRes * 2.54);
      const y = Math.round(yRes * 2.54);
      if (x > 0 && y > 0) result.dpi = { x, y };
    }
  }

  if (exifSubIfdRel !== undefined && exifSubIfdRel >= 8 && exifSubIfdRel < tiffEnd - tiffStart) {
    const sub = tiffStart + exifSubIfdRel;
    if (sub + 2 <= tiffEnd) {
      const subCount = readU16(bytes, sub, littleEndian);
      const maxSub = Math.min(subCount, Math.floor((tiffEnd - (sub + 2)) / 12));
      for (let i = 0; i < maxSub; i++) {
        const entry = sub + 2 + i * 12;
        const tag = readU16(bytes, entry, littleEndian);
        const type = readU16(bytes, entry + 2, littleEndian);
        if (tag === 0xa001 && type === 3) {
          result.exifColorSpace = readU16(bytes, entry + 8, littleEndian);
          break;
        }
      }
    }
  }

  return result;
}

export function parseExifOrientationFromTiff(tiffBytes: Uint8Array): number {
  return parseTiffExif(tiffBytes, 0, tiffBytes.length).orientation;
}

export function parseExifColorSpace(bytes: Uint8Array): number | undefined {
  const { segments } = scanJpegSegments(bytes);
  for (const seg of segments) {
    if (
      seg.marker === 0xe1 &&
      seg.dataLength > 14 &&
      matchAscii(bytes, seg.dataOffset, 'Exif\0\0')
    ) {
      const info = parseTiffExif(bytes, seg.dataOffset + 6, seg.endOffset);
      if (info.exifColorSpace !== undefined) return info.exifColorSpace;
    }
  }
  return undefined;
}

export function parseExifOrientation(bytes: Uint8Array, format?: DetectedFormat): number {
  const fmt = format ?? detectFormat(bytes);
  if (fmt === 'jpeg') {
    const { segments } = scanJpegSegments(bytes);
    for (const seg of segments) {
      if (
        seg.marker === 0xe1 &&
        seg.dataLength >= 14 &&
        matchAscii(bytes, seg.dataOffset, 'Exif\0\0')
      ) {
        return parseTiffExif(bytes, seg.dataOffset + 6, seg.endOffset).orientation;
      }
    }
    return 1;
  }
  if (fmt === 'webp' || fmt === 'webp-anim') {
    const { chunks } = scanWebpChunks(bytes);
    for (const chunk of chunks) {
      if (chunk.type === 'EXIF' && chunk.length >= 8) {
        const start = matchAscii(bytes, chunk.dataOffset, 'Exif\0\0')
          ? chunk.dataOffset + 6
          : chunk.dataOffset;
        return parseTiffExif(bytes, start, chunk.dataOffset + chunk.length).orientation;
      }
    }
    return 1;
  }
  if (fmt === 'png' || fmt === 'apng') {
    const { chunks } = scanPngChunks(bytes);
    for (const chunk of chunks) {
      if (chunk.type === 'eXIf' && chunk.length >= 8) {
        return parseTiffExif(bytes, chunk.dataOffset, chunk.dataOffset + chunk.length).orientation;
      }
    }
  }
  return 1;
}

export function parseDpi(
  bytes: Uint8Array,
  format?: DetectedFormat,
): { x: number; y: number } | undefined {
  const fmt = format ?? detectFormat(bytes);

  if (fmt === 'jpeg') {
    const { segments } = scanJpegSegments(bytes);
    let jfifDpi: { x: number; y: number } | undefined;
    let exifDpi: { x: number; y: number } | undefined;

    for (const seg of segments) {
      if (
        seg.marker === 0xe0 &&
        seg.dataLength >= 12 &&
        matchAscii(bytes, seg.dataOffset, 'JFIF\0')
      ) {
        const units = bytes[seg.dataOffset + 7] ?? 0;
        const rawX = readU16BE(bytes, seg.dataOffset + 8);
        const rawY = readU16BE(bytes, seg.dataOffset + 10);
        if (rawX > 0 && rawY > 0) {
          if (units === 1) {
            jfifDpi = { x: rawX, y: rawY };
          } else if (units === 2) {
            jfifDpi = {
              x: Math.round(rawX * 2.54),
              y: Math.round(rawY * 2.54),
            };
          }
        }
      } else if (
        seg.marker === 0xe1 &&
        seg.dataLength >= 14 &&
        matchAscii(bytes, seg.dataOffset, 'Exif\0\0')
      ) {
        const info = parseTiffExif(bytes, seg.dataOffset + 6, seg.endOffset);
        if (info.dpi) exifDpi = info.dpi;
      }
    }
    return exifDpi ?? jfifDpi;
  }

  if (fmt === 'png' || fmt === 'apng') {
    const { chunks } = scanPngChunks(bytes);
    for (const chunk of chunks) {
      if (chunk.type === 'pHYs' && chunk.length === 9) {
        const ppuX = readU32BE(bytes, chunk.dataOffset);
        const ppuY = readU32BE(bytes, chunk.dataOffset + 4);
        const unit = bytes[chunk.dataOffset + 8];
        if (unit === 1 && ppuX > 0 && ppuY > 0) {
          return {
            x: Math.round(ppuX * 0.0254),
            y: Math.round(ppuY * 0.0254),
          };
        }
      }
    }
  }

  return undefined;
}

/**
 * Minimal 36-byte JPEG APP1 segment (length field 34) carrying ONLY the EXIF Orientation tag (0x0112).
 * Strips all GPS, camera make/model, thumbnails, timestamps, and comments.
 */
export function buildMinimalOrientationApp1(orientation: number): Uint8Array {
  const clamped = orientation >= 1 && orientation <= 8 ? Math.trunc(orientation) : 1;
  // Marker(2) + Len(2) + "Exif\0\0"(6) + TIFF header(8) + IFD0 count(2) + Entry(12) + nextIFD(4) = 36 bytes
  const seg = new Uint8Array(36);
  seg[0] = 0xff;
  seg[1] = 0xe1;
  writeU16BE(seg, 2, 34); // length excludes marker (2 bytes)
  // "Exif\0\0"
  seg[4] = 0x45;
  seg[5] = 0x78;
  seg[6] = 0x69;
  seg[7] = 0x66;
  seg[8] = 0x00;
  seg[9] = 0x00;
  // TIFF header (big-endian "MM", magic 42, IFD0 offset 8)
  seg[10] = 0x4d;
  seg[11] = 0x4d;
  writeU16BE(seg, 12, 42);
  writeU32BE(seg, 14, 8);
  // IFD0: 1 entry
  writeU16BE(seg, 18, 1);
  // Tag 0x0112 (Orientation), Type 3 (SHORT), Count 1, Value (inline big-endian u16)
  writeU16BE(seg, 20, 0x0112);
  writeU16BE(seg, 22, 3);
  writeU32BE(seg, 24, 1);
  writeU16BE(seg, 28, clamped);
  // Next IFD offset = 0
  writeU32BE(seg, 32, 0);
  return seg;
}

export interface StripMetadataOptions {
  keepOrientation?: boolean; // default true
  keepIcc?: boolean; // default true (keep ICC on lossless strip unless converted)
  keepColorChunks?: boolean; // default true (PNG gAMA/sRGB/cHRM)
  keepDpi?: boolean; // default true
}

const PNG_STRIP_TYPES = new Set(['tEXt', 'iTXt', 'zTXt', 'eXIf', 'tIME']);
const PNG_COLOR_TYPES = new Set(['gAMA', 'sRGB', 'cHRM']);

export function stripMetadata(
  bytes: Uint8Array,
  options: StripMetadataOptions = {},
): Uint8Array {
  const keepOrientation = options.keepOrientation ?? true;
  const keepIcc = options.keepIcc ?? true;
  const keepColorChunks = options.keepColorChunks ?? true;
  const keepDpi = options.keepDpi ?? true;

  const fmt = detectFormat(bytes);

  if (fmt === 'jpeg') {
    const scan = scanJpegSegments(bytes);
    if (scan.sosOffset === null) return bytes;

    const parts: Uint8Array[] = [bytes.subarray(0, 2)]; // SOI
    let orientationToKeep: number | null = null;
    let emittedOrientation = false;

    if (keepOrientation) {
      const orient = parseExifOrientation(bytes, 'jpeg');
      if (orient >= 2 && orient <= 8) {
        orientationToKeep = orient;
      }
    }

    for (const seg of scan.segments) {
      const marker = seg.marker;
      if (marker === 0xe1) {
        // APP1 (EXIF/XMP/GPS): replace with minimal orientation-only APP1 when needed
        if (orientationToKeep !== null && !emittedOrientation) {
          parts.push(buildMinimalOrientationApp1(orientationToKeep));
          emittedOrientation = true;
        }
        continue;
      }
      if (marker === 0xe2) {
        // APP2: keep ICC_PROFILE\0 only when keepIcc === true
        if (keepIcc && matchAscii(bytes, seg.dataOffset, 'ICC_PROFILE\0')) {
          parts.push(bytes.subarray(seg.markerOffset, seg.endOffset));
        }
        continue;
      }
      if (marker >= 0xe3 && marker <= 0xef) {
        // Preserve Adobe APP14 marker required to decode CMYK/YCCK JPEGs correctly
        if (marker === 0xee && matchAscii(bytes, seg.dataOffset, 'Adobe')) {
          parts.push(bytes.subarray(seg.markerOffset, seg.endOffset));
        }
        continue;
      }
      if (marker === 0xfe) {
        // COM comment marker
        continue;
      }
      parts.push(bytes.subarray(seg.markerOffset, seg.endOffset));
    }

    if (orientationToKeep !== null && !emittedOrientation) {
      parts.push(buildMinimalOrientationApp1(orientationToKeep));
    }

    // Preserve scan header + entropy data + EOI verbatim
    parts.push(bytes.subarray(scan.sosOffset));
    return concatUint8(parts);
  }

  if (fmt === 'png' || fmt === 'apng') {
    const scan = scanPngChunks(bytes);
    if (scan.chunks.length === 0) return bytes;

    const parts: Uint8Array[] = [bytes.subarray(0, 8)];
    for (const chunk of scan.chunks) {
      if (PNG_STRIP_TYPES.has(chunk.type)) continue;
      if (chunk.type === 'iCCP' && !keepIcc) continue;
      if (PNG_COLOR_TYPES.has(chunk.type) && !keepColorChunks) continue;
      if (chunk.type === 'pHYs' && !keepDpi) continue;
      parts.push(bytes.subarray(chunk.offset, chunk.endOffset));
    }
    return concatUint8(parts);
  }

  if (fmt === 'webp' || fmt === 'webp-anim') {
    const scan = scanWebpChunks(bytes);
    if (scan.invalid || scan.chunks.length === 0) return bytes;

    const kept: { type: string; data: Uint8Array }[] = [];
    let hasIccp = false;

    for (const chunk of scan.chunks) {
      if (chunk.type === 'EXIF' || chunk.type === 'XMP ') continue;
      if (chunk.type === 'ICCP' && !keepIcc) continue;
      if (chunk.type === 'ICCP') hasIccp = true;
      kept.push({
        type: chunk.type,
        data: bytes.subarray(chunk.dataOffset, chunk.dataOffset + chunk.length).slice(),
      });
    }

    // Update VP8X flags so EXIF/XMP (and ICCP if stripped) match the output chunks
    for (const item of kept) {
      if (item.type === 'VP8X' && item.data.length >= 1) {
        let flags = item.data[0] ?? 0;
        flags &= ~(0x08 | 0x04); // clear EXIF (0x08) and XMP (0x04)
        if (hasIccp) {
          flags |= 0x20;
        } else {
          flags &= ~0x20;
        }
        item.data[0] = flags;
      }
    }

    const parts: Uint8Array[] = [];
    const header = new Uint8Array(12);
    header.set([0x52, 0x49, 0x46, 0x46], 0); // "RIFF"
    header.set([0x57, 0x45, 0x42, 0x50], 8); // "WEBP"
    parts.push(header);

    let bodySize = 4; // "WEBP"
    for (const item of kept) {
      const chunkHeader = new Uint8Array(8);
      for (let i = 0; i < 4; i++) chunkHeader[i] = item.type.charCodeAt(i);
      writeU32LE(chunkHeader, 4, item.data.length);
      parts.push(chunkHeader, item.data);
      bodySize += 8 + item.data.length;
      if ((item.data.length & 1) === 1) {
        parts.push(new Uint8Array([0x00]));
        bodySize += 1;
      }
    }

    writeU32LE(header, 4, bodySize);
    return concatUint8(parts);
  }

  return bytes;
}

export function writeDpiHeader(
  bytes: Uint8Array,
  dpi: number,
  format?: DetectedFormat,
): Uint8Array {
  if (!Number.isFinite(dpi) || dpi <= 0) return bytes;
  const clampedDpi = Math.max(1, Math.min(65535, Math.round(dpi)));
  const fmt = format ?? detectFormat(bytes);

  if (fmt === 'jpeg') {
    const scan = scanJpegSegments(bytes);
    if (scan.corruptMarker && scan.segments.length === 0) return bytes;

    for (const seg of scan.segments) {
      if (
        seg.marker === 0xe0 &&
        seg.dataLength >= 14 &&
        matchAscii(bytes, seg.dataOffset, 'JFIF\0')
      ) {
        const out = bytes.slice();
        out[seg.dataOffset + 7] = 1; // dots per inch
        writeU16BE(out, seg.dataOffset + 8, clampedDpi);
        writeU16BE(out, seg.dataOffset + 10, clampedDpi);
        return out;
      }
    }

    // No JFIF APP0 found — insert a clean 18-byte JFIF 1.01 APP0 right after SOI
    const jfif = new Uint8Array(18);
    jfif[0] = 0xff;
    jfif[1] = 0xe0;
    writeU16BE(jfif, 2, 16);
    jfif[4] = 0x4a; // J
    jfif[5] = 0x46; // F
    jfif[6] = 0x49; // I
    jfif[7] = 0x46; // F
    jfif[8] = 0x00;
    jfif[9] = 1; // version major
    jfif[10] = 1; // version minor
    jfif[11] = 1; // density units = inch
    writeU16BE(jfif, 12, clampedDpi);
    writeU16BE(jfif, 14, clampedDpi);
    jfif[16] = 0; // thumb width
    jfif[17] = 0; // thumb height
    return concatUint8([bytes.subarray(0, 2), jfif, bytes.subarray(2)]);
  }

  if (fmt === 'png' || fmt === 'apng') {
    const scan = scanPngChunks(bytes);
    if (scan.chunks.length === 0) return bytes;

    const ppm = Math.round(clampedDpi / 0.0254);
    const physData = new Uint8Array(9);
    writeU32BE(physData, 0, ppm);
    writeU32BE(physData, 4, ppm);
    physData[8] = 1; // meters
    const physChunk = buildPngChunk('pHYs', physData);

    const parts: Uint8Array[] = [bytes.subarray(0, 8)];
    let inserted = false;

    for (const chunk of scan.chunks) {
      if (chunk.type === 'pHYs') {
        if (!inserted) {
          parts.push(physChunk);
          inserted = true;
        }
        continue;
      }
      if (chunk.type === 'IDAT' && !inserted) {
        parts.push(physChunk);
        inserted = true;
      }
      parts.push(bytes.subarray(chunk.offset, chunk.endOffset));
    }

    if (!inserted) {
      return bytes;
    }
    return concatUint8(parts);
  }

  return bytes;
}

export interface ComPadResult {
  bytes: Uint8Array;
  paddedBytes: number;
  segmentCount: number;
}

const MAX_COM_TOTAL = 65537; // 2 marker + 2 length + 65533 payload
const MIN_COM_TOTAL = 4; // 2 marker + 2 length + 0 payload

/**
 * Pad a JPEG using legal COM (FF FE) segments inserted strictly BEFORE the first SOS (FF DA).
 * Never exceeds maxBytes. Handles deficits 1..3 safely via 0-payload COM or splitting prior chunk.
 */
export function padJpegWithCom(
  bytes: Uint8Array,
  targetMinBytes: number,
  maxBytes: number,
): ComPadResult {
  if (
    !Number.isFinite(targetMinBytes) ||
    !Number.isFinite(maxBytes) ||
    bytes.length >= targetMinBytes ||
    bytes.length >= maxBytes ||
    maxBytes - bytes.length < MIN_COM_TOTAL
  ) {
    return { bytes, paddedBytes: 0, segmentCount: 0 };
  }

  const scan = scanJpegSegments(bytes);
  if (scan.sosOffset === null) {
    return { bytes, paddedBytes: 0, segmentCount: 0 };
  }

  const desiredDeficit = Math.ceil(targetMinBytes) - bytes.length;
  const maxHeadroom = Math.floor(maxBytes) - bytes.length;

  let totalPad: number;
  if (desiredDeficit < MIN_COM_TOTAL) {
    // Deficit 1..3 requires at least a 4-byte 0-payload COM (FF FE 00 02)
    if (maxHeadroom < MIN_COM_TOTAL) {
      return { bytes, paddedBytes: 0, segmentCount: 0 };
    }
    totalPad = MIN_COM_TOTAL;
  } else {
    totalPad = Math.min(desiredDeficit, maxHeadroom);
  }

  const segSizes: number[] = [];
  let remaining = totalPad;
  while (remaining > 0) {
    if (remaining >= MAX_COM_TOTAL) {
      segSizes.push(MAX_COM_TOTAL);
      remaining -= MAX_COM_TOTAL;
    } else if (remaining >= MIN_COM_TOTAL) {
      segSizes.push(remaining);
      remaining = 0;
    } else {
      // Remainder is 1..3: shrink prior max segment by 4 so both segments are >= 4 bytes
      const prevIdx = segSizes.length - 1;
      if (prevIdx < 0) {
        return { bytes, paddedBytes: 0, segmentCount: 0 };
      }
      segSizes[prevIdx] = (segSizes[prevIdx] ?? 0) - MIN_COM_TOTAL;
      segSizes.push(remaining + MIN_COM_TOTAL);
      remaining = 0;
    }
  }

  const comChunks: Uint8Array[] = [];
  let actualPad = 0;
  for (const totalSegSize of segSizes) {
    const payloadLen = totalSegSize - 4;
    const seg = new Uint8Array(totalSegSize);
    seg[0] = 0xff;
    seg[1] = 0xfe;
    writeU16BE(seg, 2, payloadLen + 2);
    if (payloadLen > 0) {
      seg.fill(0x20, 4); // benign ASCII space payload, never contains 0xFF
    }
    comChunks.push(seg);
    actualPad += totalSegSize;
  }

  const out = concatUint8([
    bytes.subarray(0, scan.sosOffset),
    ...comChunks,
    bytes.subarray(scan.sosOffset),
  ]);

  return {
    bytes: out,
    paddedBytes: actualPad,
    segmentCount: comChunks.length,
  };
}
