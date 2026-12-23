import { Unzlib } from 'fflate';
import type { PixelBuffer } from '../types/codecs.ts';
import type { ColorSpaceKind, DetectedFormat } from '../types/index.ts';
import {
  concatUint8,
  matchAscii,
  readAscii,
  readU16BE,
  readU32BE,
  scanJpegSegments,
  scanPngChunks,
  scanWebpChunks,
} from './bin.ts';
import { detectFormat, inspectMagicAndHeader } from './magic.ts';
import { parseExifColorSpace } from './metadata.ts';

const MAX_ICCP_INFLATE_BYTES = 256 * 1024;
const MAX_ICC_CHUNKS = 64;
const MAX_ICC_TAGS = 256;

export function classifyColorSpaceName(name: string): ColorSpaceKind | null {
  const norm = name.toLowerCase().replace(/[\s_-]+/g, ' ').trim();
  if (!norm) return null;
  if (
    norm.includes('display p3') ||
    norm.includes('p3 d65') ||
    norm.includes('apple p3') ||
    norm.includes('smpte rp 432') ||
    norm.includes('dcip3') ||
    norm.includes('dci p3') ||
    norm.includes('kcgcolorspacedisplayp3')
  ) {
    return 'display-p3';
  }
  if (
    norm.includes('cmyk') ||
    norm.includes('swop') ||
    norm.includes('fogra') ||
    norm.includes('gracol') ||
    norm.includes('japan color') ||
    norm.includes('euroscale') ||
    norm.includes('coated') && norm.includes('iso')
  ) {
    return 'cmyk';
  }
  if (
    norm.includes('srgb') ||
    norm.includes('iec 61966 2 1') ||
    norm.includes('iec61966 2.1') ||
    norm.includes('iec 61966-2-1') ||
    norm.includes('iec61966-2-1')
  ) {
    return 'srgb';
  }
  return null;
}

function readIccTagText(icc: Uint8Array, offset: number, size: number): string {
  if (offset < 0 || size < 8 || offset + size > icc.length) return '';
  const typeSig = readAscii(icc, offset, 4);
  if (typeSig === 'desc' && size >= 12) {
    // ICC v2 textDescriptionType: u32 ASCII length at offset+8
    const asciiLen = readU32BE(icc, offset + 8);
    const maxLen = Math.min(asciiLen, size - 12);
    if (maxLen > 0) {
      let text = readAscii(icc, offset + 12, maxLen);
      const nul = text.indexOf('\0');
      if (nul >= 0) text = text.slice(0, nul);
      return text;
    }
  }
  if (typeSig === 'mluc' && size >= 16) {
    // ICC v4 multiLocalizedUnicodeType
    const recordCount = readU32BE(icc, offset + 8);
    const recordSize = readU32BE(icc, offset + 12);
    if (recordCount > 0 && recordSize >= 12 && offset + 16 + recordSize <= icc.length) {
      const strLen = readU32BE(icc, offset + 16 + 4);
      const strOff = readU32BE(icc, offset + 16 + 8);
      if (strOff + strLen <= size && offset + strOff + strLen <= icc.length) {
        let out = '';
        for (let i = 0; i + 1 < strLen; i += 2) {
          out += String.fromCharCode(readU16BE(icc, offset + strOff + i));
        }
        return out;
      }
    }
  }
  if (typeSig === 'text' && size > 8) {
    let text = readAscii(icc, offset + 8, size - 8);
    const nul = text.indexOf('\0');
    if (nul >= 0) text = text.slice(0, nul);
    return text;
  }
  return '';
}

export function classifyIccProfile(icc: Uint8Array): ColorSpaceKind {
  if (icc.length < 128) return 'unknown';

  // Header bytes 16..20: data color space signature
  const dataColorSpace = readAscii(icc, 16, 4);
  if (dataColorSpace === 'CMYK') return 'cmyk';

  if (icc.length >= 132) {
    const tagCount = Math.min(readU32BE(icc, 128), MAX_ICC_TAGS);
    for (let i = 0; i < tagCount; i++) {
      const entry = 132 + i * 12;
      if (entry + 12 > icc.length) break;
      const sig = readAscii(icc, entry, 4);
      if (sig === 'desc' || sig === 'cprt') {
        const tagOff = readU32BE(icc, entry + 4);
        const tagSize = readU32BE(icc, entry + 8);
        const text = readIccTagText(icc, tagOff, tagSize);
        const hit = classifyColorSpaceName(text);
        if (hit) return hit;
      }
    }
  }

  return 'icc-other';
}

function inflateBoundedZlib(compressed: Uint8Array, maxBytes: number): Uint8Array | null {
  const chunks: Uint8Array[] = [];
  let total = 0;
  let overflow = false;
  let failed = false;

  const stream = new Unzlib((chunk) => {
    if (overflow || failed) return;
    if (total + chunk.length > maxBytes) {
      overflow = true;
      return;
    }
    chunks.push(chunk.slice());
    total += chunk.length;
  });

  try {
    const step = 4096;
    for (let offset = 0; offset < compressed.length; offset += step) {
      if (overflow || failed) break;
      const end = Math.min(compressed.length, offset + step);
      stream.push(compressed.subarray(offset, end), end === compressed.length);
    }
  } catch {
    failed = true;
  }

  if (overflow || failed || total === 0) return null;
  return concatUint8(chunks);
}

export interface ExtractedIcc {
  profile?: Uint8Array;
  profileName?: string;
}

export function extractIccProfile(
  bytes: Uint8Array,
  format?: DetectedFormat,
): ExtractedIcc {
  const fmt = format ?? detectFormat(bytes);

  if (fmt === 'jpeg') {
    const { segments } = scanJpegSegments(bytes);
    const parts = new Map<number, Uint8Array>();
    let expectedTotal: number | undefined;

    for (const seg of segments) {
      if (
        seg.marker === 0xe2 &&
        seg.dataLength >= 14 &&
        matchAscii(bytes, seg.dataOffset, 'ICC_PROFILE\0')
      ) {
        const seqNum = bytes[seg.dataOffset + 12] ?? 0;
        const total = bytes[seg.dataOffset + 13] ?? 0;
        if (seqNum < 1 || total < 1 || total > MAX_ICC_CHUNKS || seqNum > total) continue;
        if (expectedTotal === undefined) expectedTotal = total;
        if (total !== expectedTotal) continue;
        if (!parts.has(seqNum)) {
          parts.set(seqNum, bytes.subarray(seg.dataOffset + 14, seg.endOffset));
        }
      }
    }

    if (expectedTotal !== undefined && parts.size === expectedTotal) {
      const ordered: Uint8Array[] = [];
      for (let i = 1; i <= expectedTotal; i++) {
        const part = parts.get(i);
        if (!part) return {};
        ordered.push(part);
      }
      return { profile: concatUint8(ordered) };
    }
    return {};
  }

  if (fmt === 'png' || fmt === 'apng') {
    const { chunks } = scanPngChunks(bytes);
    for (const chunk of chunks) {
      if (chunk.type === 'iCCP' && chunk.length > 2) {
        const end = chunk.dataOffset + chunk.length;
        let nul = -1;
        const maxName = Math.min(end, chunk.dataOffset + 80);
        for (let i = chunk.dataOffset; i < maxName; i++) {
          if (bytes[i] === 0) {
            nul = i;
            break;
          }
        }
        if (nul < 0 || nul + 2 > end) continue;
        const profileName = readAscii(bytes, chunk.dataOffset, nul - chunk.dataOffset);
        const compressionMethod = bytes[nul + 1];
        if (compressionMethod !== 0) return { profileName };
        const inflated = inflateBoundedZlib(
          bytes.subarray(nul + 2, end),
          MAX_ICCP_INFLATE_BYTES,
        );
        return { profileName, profile: inflated ?? undefined };
      }
    }
    return {};
  }

  if (fmt === 'webp' || fmt === 'webp-anim') {
    const { chunks } = scanWebpChunks(bytes);
    for (const chunk of chunks) {
      if (chunk.type === 'ICCP' && chunk.length >= 128) {
        return {
          profile: bytes.subarray(chunk.dataOffset, chunk.dataOffset + chunk.length).slice(),
        };
      }
    }
  }

  return {};
}

export function detectColorSpace(
  bytes: Uint8Array,
  format?: DetectedFormat,
): ColorSpaceKind {
  const fmt = format ?? detectFormat(bytes);

  if (fmt === 'jpeg') {
    const info = inspectMagicAndHeader(bytes);
    if (info.isCmyk) return 'cmyk';

    const { profile } = extractIccProfile(bytes, 'jpeg');
    if (profile) {
      return classifyIccProfile(profile);
    }

    const exifCs = parseExifColorSpace(bytes);
    if (exifCs === 1) return 'srgb';
    return 'unknown';
  }

  if (fmt === 'png' || fmt === 'apng') {
    const { profileName, profile } = extractIccProfile(bytes, fmt);
    if (profile) {
      const fromProfile = classifyIccProfile(profile);
      if (fromProfile !== 'icc-other' && fromProfile !== 'unknown') {
        return fromProfile;
      }
      if (profileName) {
        const fromName = classifyColorSpaceName(profileName);
        if (fromName) return fromName;
      }
      return fromProfile;
    }
    if (profileName) {
      return classifyColorSpaceName(profileName) ?? 'icc-other';
    }
    const { chunks } = scanPngChunks(bytes);
    for (const chunk of chunks) {
      if (chunk.type === 'sRGB') return 'srgb';
    }
    return 'unknown';
  }

  if (fmt === 'webp' || fmt === 'webp-anim') {
    const { profile } = extractIccProfile(bytes, fmt);
    if (profile) return classifyIccProfile(profile);
    return 'unknown';
  }

  return 'unknown';
}

export function srgbToLinear(c: number): number {
  const v = Math.max(0, Math.min(1, c));
  return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
}

export function linearToSrgb(c: number): number {
  const v = Math.max(0, Math.min(1, c));
  return v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;
}

function clampByte(v: number): number {
  if (v <= 0) return 0;
  if (v >= 255) return 255;
  return Math.round(v);
}

/**
 * Exact Display P3 (D65) -> sRGB (D65) linear-light 3x3 matrix conversion.
 * Preserves alpha channel verbatim and clamps out-of-gamut sRGB values to [0, 255].
 */
export function convertDisplayP3ToSrgb(pixels: PixelBuffer): PixelBuffer {
  const src = pixels.data;
  const out = new Uint8ClampedArray(src.length);

  for (let i = 0; i < src.length; i += 4) {
    const rP3 = srgbToLinear((src[i] ?? 0) / 255);
    const gP3 = srgbToLinear((src[i + 1] ?? 0) / 255);
    const bP3 = srgbToLinear((src[i + 2] ?? 0) / 255);

    const rLin = 1.2249401762805596 * rP3 - 0.22494017628055984 * gP3;
    const gLin = -0.042056954709688066 * rP3 + 1.042056954709688 * gP3;
    const bLin =
      -0.019637554590334436 * rP3 -
      0.07863604555063179 * gP3 +
      1.0982736001409663 * bP3;

    out[i] = clampByte(linearToSrgb(rLin) * 255);
    out[i + 1] = clampByte(linearToSrgb(gLin) * 255);
    out[i + 2] = clampByte(linearToSrgb(bLin) * 255);
    out[i + 3] = src[i + 3] ?? 255;
  }

  return {
    data: out,
    width: pixels.width,
    height: pixels.height,
    colorSpace: 'srgb',
  };
}

/**
 * Convert packed CMYK samples (length === width * height * 4) to opaque RGBA sRGB.
 * When `inverted` is true (Adobe JPEG convention: 0 = full ink, 255 = no ink),
 * channel values represent reflectance directly.
 */
export function cmykToRgba(
  cmykData: Uint8Array,
  width: number,
  height: number,
  inverted = false,
): PixelBuffer {
  const pixelCount = width * height;
  const out = new Uint8ClampedArray(pixelCount * 4);
  for (let i = 0; i < pixelCount; i++) {
    const o = i * 4;
    const c = (cmykData[o] ?? 0) / 255;
    const m = (cmykData[o + 1] ?? 0) / 255;
    const y = (cmykData[o + 2] ?? 0) / 255;
    const k = (cmykData[o + 3] ?? 0) / 255;

    const r = inverted ? c * k : (1 - c) * (1 - k);
    const g = inverted ? m * k : (1 - m) * (1 - k);
    const b = inverted ? y * k : (1 - y) * (1 - k);

    out[o] = clampByte(r * 255);
    out[o + 1] = clampByte(g * 255);
    out[o + 2] = clampByte(b * 255);
    out[o + 3] = 255;
  }
  return { data: out, width, height, colorSpace: 'srgb' };
}

/**
 * Invert RGB channels when a decoder returns inverted Adobe CMYK channels mapped as RGB.
 */
export function applyInvertedCmykFix(pixels: PixelBuffer): PixelBuffer {
  const src = pixels.data;
  const out = new Uint8ClampedArray(src.length);
  for (let i = 0; i < src.length; i += 4) {
    out[i] = 255 - (src[i] ?? 0);
    out[i + 1] = 255 - (src[i + 1] ?? 0);
    out[i + 2] = 255 - (src[i + 2] ?? 0);
    out[i + 3] = src[i + 3] ?? 255;
  }
  return { data: out, width: pixels.width, height: pixels.height, colorSpace: 'srgb' };
}

/**
 * Convert 16-bit unsigned samples (0..65535) to 8-bit (0..255) with exact rounding.
 */
export function convert16BitTo8Bit(data16: Uint16Array): Uint8Array {
  const out = new Uint8Array(data16.length);
  for (let i = 0; i < data16.length; i++) {
    out[i] = Math.round((data16[i] ?? 0) / 257);
  }
  return out;
}

function parseHexColor(hexColor: string): [number, number, number] {
  const raw = hexColor.trim().replace(/^#/, '');
  if (/^[0-9a-fA-F]{3}$/.test(raw)) {
    const r = parseInt((raw[0] ?? 'f') + (raw[0] ?? 'f'), 16);
    const g = parseInt((raw[1] ?? 'f') + (raw[1] ?? 'f'), 16);
    const b = parseInt((raw[2] ?? 'f') + (raw[2] ?? 'f'), 16);
    return [r, g, b];
  }
  if (/^[0-9a-fA-F]{6}$/.test(raw)) {
    const r = parseInt(raw.slice(0, 2), 16);
    const g = parseInt(raw.slice(2, 4), 16);
    const b = parseInt(raw.slice(4, 6), 16);
    return [r, g, b];
  }
  return [255, 255, 255];
}

export function compositeOntoBackground(
  pixels: PixelBuffer,
  hexColor = '#FFFFFF',
): { pixels: PixelBuffer; hadAlpha: boolean } {
  const [bgR, bgG, bgB] = parseHexColor(hexColor);
  const src = pixels.data;
  const out = new Uint8ClampedArray(src.length);
  let hadAlpha = false;

  for (let i = 0; i < src.length; i += 4) {
    const a = src[i + 3] ?? 255;
    if (a < 255) {
      hadAlpha = true;
      const alpha = a / 255;
      const inv = 1 - alpha;
      out[i] = clampByte((src[i] ?? 0) * alpha + bgR * inv);
      out[i + 1] = clampByte((src[i + 1] ?? 0) * alpha + bgG * inv);
      out[i + 2] = clampByte((src[i + 2] ?? 0) * alpha + bgB * inv);
      out[i + 3] = 255;
    } else {
      out[i] = src[i] ?? 0;
      out[i + 1] = src[i + 1] ?? 0;
      out[i + 2] = src[i + 2] ?? 0;
      out[i + 3] = 255;
    }
  }

  return {
    pixels: { data: out, width: pixels.width, height: pixels.height, colorSpace: 'srgb' },
    hadAlpha,
  };
}

/**
 * Convert RGBA pixels to BT.709 luminance grayscale, keeping alpha unchanged.
 */
export function toGrayscale(pixels: PixelBuffer): PixelBuffer {
  const src = pixels.data;
  const out = new Uint8ClampedArray(src.length);
  for (let i = 0; i < src.length; i += 4) {
    const r = src[i] ?? 0;
    const g = src[i + 1] ?? 0;
    const b = src[i + 2] ?? 0;
    const y = clampByte(0.2126 * r + 0.7152 * g + 0.0722 * b);
    out[i] = y;
    out[i + 1] = y;
    out[i + 2] = y;
    out[i + 3] = src[i + 3] ?? 255;
  }
  return {
    data: out,
    width: pixels.width,
    height: pixels.height,
    colorSpace: 'srgb',
  };
}

/**
 * Apply exact lossless pixel transform for all 8 EXIF orientations (1..8),
 * returning a normalized orientation=1 PixelBuffer.
 */
export function applyExifOrientation(pixels: PixelBuffer, orientation: number): PixelBuffer {
  const { width: w, height: h, data: src } = pixels;
  if (orientation <= 1 || orientation > 8 || !Number.isInteger(orientation)) {
    return {
      data: new Uint8ClampedArray(src),
      width: w,
      height: h,
      colorSpace: 'srgb',
    };
  }

  const swap = orientation >= 5;
  const dstW = swap ? h : w;
  const dstH = swap ? w : h;
  const out = new Uint8ClampedArray(src.length);

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let dx: number;
      let dy: number;
      switch (orientation) {
        case 2: // flip horizontal
          dx = w - 1 - x;
          dy = y;
          break;
        case 3: // rotate 180
          dx = w - 1 - x;
          dy = h - 1 - y;
          break;
        case 4: // flip vertical
          dx = x;
          dy = h - 1 - y;
          break;
        case 5: // transpose
          dx = y;
          dy = x;
          break;
        case 6: // rotate 90 CW
          dx = h - 1 - y;
          dy = x;
          break;
        case 7: // transverse
          dx = h - 1 - y;
          dy = w - 1 - x;
          break;
        case 8: // rotate 270 CW (90 CCW)
          dx = y;
          dy = w - 1 - x;
          break;
        default:
          dx = x;
          dy = y;
      }

      const si = (y * w + x) * 4;
      const di = (dy * dstW + dx) * 4;
      out[di] = src[si] ?? 0;
      out[di + 1] = src[si + 1] ?? 0;
      out[di + 2] = src[si + 2] ?? 0;
      out[di + 3] = src[si + 3] ?? 255;
    }
  }

  return {
    data: out,
    width: dstW,
    height: dstH,
    colorSpace: 'srgb',
  };
}
