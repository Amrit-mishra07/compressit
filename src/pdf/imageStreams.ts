import {
  PDFArray,
  PDFBool,
  PDFContext,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFNull,
  PDFNumber,
  PDFObject,
  PDFRawStream,
  PDFRef,
  PDFStream,
  PDFString,
} from '@cantoo/pdf-lib';
import { unzlibSync, zlibSync } from 'fflate';
import { MAX_INPUT_PIXELS, MAX_INPUT_SIDE, type PixelBuffer } from '../types/codecs';
import type { PdfImageCodecOps } from '../types/pdf';

export type SupportedColorSpace = 'DeviceGray' | 'DeviceRGB';
export type SupportedImageFilter = 'DCTDecode' | 'FlateDecode';

export type ImageSkipReason =
  | 'not-image-xobject'
  | 'invalid-dimensions'
  | 'exceeds-pixel-cap'
  | 'unsupported-bits-per-component'
  | 'unsupported-color-space'
  | 'unsupported-filter'
  | 'image-mask'
  | 'color-key-mask'
  | 'non-identity-decode'
  | 'unsupported-decode-parms'
  | 'inline-smask'
  | 'smask-matte'
  | 'smask-not-gray-8bit'
  | 'smask-dimension-mismatch'
  | 'smask-chain'
  | 'member-not-compressible';

export interface ParsedDecodeParms {
  predictor: number; // 1, 2, or 10..15
  colors: number;
  bitsPerComponent: number;
  columns: number;
}

export interface PdfImageStreamInfo {
  ref: PDFRef;
  refKey: string;
  stream: PDFRawStream;
  dict: PDFDict;
  width: number;
  height: number;
  bitsPerComponent: number | null;
  colorSpace: SupportedColorSpace | null;
  components: 1 | 3 | null;
  filter: SupportedImageFilter | null;
  decodeParms: ParsedDecodeParms | null;
  hasSMask: boolean;
  smaskRef: PDFRef | null;
  rawBytes: Uint8Array;
  compressible: boolean;
  skipReason?: ImageSkipReason;
}

export interface ImageStreamGroup {
  key: string;
  bases: PdfImageStreamInfo[];
  smasks: PdfImageStreamInfo[];
  isPaired: boolean;
  compressible: boolean;
  totalRawBytes: number;
  skipReason?: ImageSkipReason;
}

export interface JpegHeaderInfo {
  marker: number;
  width: number;
  height: number;
  components: number;
  isCmykOrYcck: boolean;
}

export interface FlateEncodeResult {
  bytes: Uint8Array;
  predictor?: 12;
  decodeParms?: {
    predictor: 12;
    colors: 1 | 3;
    bitsPerComponent: 8;
    columns: number;
  };
}

export interface ImageStreamReplacement {
  ref: PDFRef;
  bytes: Uint8Array;
  width: number;
  height: number;
  bitsPerComponent: 8;
  colorSpace: SupportedColorSpace;
  filter: SupportedImageFilter;
  decodeParms?: {
    predictor: number;
    colors: 1 | 3;
    bitsPerComponent: 8;
    columns: number;
  };
}

export interface StreamSnapshot {
  ref: PDFRef;
  dictEntries: [PDFName, PDFObject][];
  rawBytes: Uint8Array;
}

const HARD_MAX_FLATE_BYTES = 200 * 1024 * 1024;
const textEncoder = new TextEncoder();

function toOwnedArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

/**
 * Computes lowercase hex SHA-256 via Web Crypto (`globalThis.crypto.subtle`).
 */
export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error('Web Crypto subtle.digest is unavailable for SHA-256 hashing.');
  }
  const digest = new Uint8Array(await subtle.digest('SHA-256', toOwnedArrayBuffer(bytes)));
  let hex = '';
  for (let i = 0; i < digest.length; i++) {
    hex += (digest[i] ?? 0).toString(16).padStart(2, '0');
  }
  return hex;
}

function serializePdfValue(
  obj: PDFObject | undefined,
  context: PDFContext | undefined,
  visitedRefs: Set<string>,
  depth: number,
): string {
  if (!obj) return 'undef';
  if (depth > 12) return 'max-depth';

  if (obj instanceof PDFRef) {
    const key = obj.toString();
    if (visitedRefs.has(key)) return `R:${obj.objectNumber}:${obj.generationNumber}`;
    if (!context) return `R:${obj.objectNumber}:${obj.generationNumber}`;
    const target = context.lookup(obj);
    // Keep stream references distinct (e.g. /SMask, /Mask) so streams pointing to
    // different mask/resource stream objects are never falsely deduplicated together.
    if (!target || target instanceof PDFStream) {
      return `R:${obj.objectNumber}:${obj.generationNumber}`;
    }
    visitedRefs.add(key);
    const inner = serializePdfValue(target, context, visitedRefs, depth + 1);
    visitedRefs.delete(key);
    return `IR(${inner})`;
  }
  if (obj instanceof PDFName) {
    return `N:${obj.toString()}`;
  }
  if (obj instanceof PDFNumber) {
    return `Num:${obj.toString()}`;
  }
  if (obj instanceof PDFBool) {
    return `B:${obj.asBoolean() ? 1 : 0}`;
  }
  if (obj === PDFNull) {
    return 'null';
  }
  if (obj instanceof PDFHexString) {
    return `H:${obj.toString()}`;
  }
  if (obj instanceof PDFString) {
    const bytes = obj.asBytes();
    let hex = '';
    for (let i = 0; i < bytes.length; i++) {
      hex += (bytes[i] ?? 0).toString(16).padStart(2, '0');
    }
    return `S:${hex}`;
  }
  if (obj instanceof PDFArray) {
    const parts: string[] = [];
    for (let i = 0; i < obj.size(); i++) {
      parts.push(serializePdfValue(obj.get(i), context, visitedRefs, depth + 1));
    }
    return `[${parts.join(',')}]`;
  }
  if (obj instanceof PDFDict) {
    const entries = obj
      .entries()
      .map(([k, v]) => [k.toString(), v] as const)
      .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
    const parts = entries.map(
      ([k, v]) => `${k}=${serializePdfValue(v, context, visitedRefs, depth + 1)}`,
    );
    return `{${parts.join(';')}}`;
  }
  return `O:${obj.toString()}`;
}

/**
 * Computes a collision-resistant canonical SHA-256 key over all semantic stream
 * dictionary entries (everything except `/Length`) plus `'\0'` and raw stream bytes.
 * Streams differing in `/Width`, `/Height`, `/ColorSpace`, `/DecodeParms`, `/SMask`,
 * `/Mask`, or `/Subtype` can never collide.
 */
export async function computeCanonicalStreamHash(
  dict: PDFDict,
  rawBytes: Uint8Array,
  context?: PDFContext,
): Promise<string> {
  const entries = dict
    .entries()
    .map(([k, v]) => [k.toString(), v] as const)
    .filter(([k]) => k !== '/Length')
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));

  const canonicalParts: string[] = [];
  for (const [k, v] of entries) {
    canonicalParts.push(`${k}=${serializePdfValue(v, context, new Set<string>(), 0)}`);
  }
  const headerBytes = textEncoder.encode(`${canonicalParts.join('|')}\0`);
  const payload = new Uint8Array(headerBytes.byteLength + rawBytes.byteLength);
  payload.set(headerBytes, 0);
  payload.set(rawBytes, headerBytes.byteLength);
  return sha256Hex(payload);
}

/**
 * Parses JPEG SOF header metadata safely with full bounds checks.
 */
export function parseJpegHeaderInfo(bytes: Uint8Array): JpegHeaderInfo | null {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let offset = 2;
  let adobeTransform: number | null = null;

  while (offset + 3 < bytes.length) {
    if (bytes[offset] !== 0xff) {
      offset++;
      continue;
    }
    while (offset < bytes.length && bytes[offset] === 0xff) offset++;
    if (offset >= bytes.length) break;
    const marker = bytes[offset] ?? 0;
    offset++;

    if (
      marker === 0xd8 ||
      marker === 0xd9 ||
      marker === 0x01 ||
      (marker >= 0xd0 && marker <= 0xd7)
    ) {
      continue;
    }
    if (marker === 0xda) break; // SOS
    if (offset + 2 > bytes.length) break;
    const segLen = ((bytes[offset] ?? 0) << 8) | (bytes[offset + 1] ?? 0);
    if (segLen < 2 || offset + segLen > bytes.length) break;

    if (
      marker === 0xee &&
      segLen >= 14 &&
      bytes[offset + 2] === 0x41 &&
      bytes[offset + 3] === 0x64 &&
      bytes[offset + 4] === 0x6f &&
      bytes[offset + 5] === 0x62 &&
      bytes[offset + 6] === 0x65 &&
      bytes[offset + 7] === 0x00
    ) {
      adobeTransform = bytes[offset + 13] ?? null;
    }

    if (
      (marker >= 0xc0 && marker <= 0xc3) ||
      (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) ||
      (marker >= 0xcd && marker <= 0xcf)
    ) {
      if (offset + 8 <= bytes.length) {
        const height = ((bytes[offset + 3] ?? 0) << 8) | (bytes[offset + 4] ?? 0);
        const width = ((bytes[offset + 5] ?? 0) << 8) | (bytes[offset + 6] ?? 0);
        const components = bytes[offset + 7] ?? 0;
        const isCmykOrYcck =
          components === 4 || adobeTransform === 0 || adobeTransform === 2;
        return { marker, width, height, components, isCmykOrYcck };
      }
      break;
    }
    offset += segLen;
  }
  return null;
}

/**
 * Returns the component count declared by the JPEG SOF marker (`1` for grayscale,
 * `3` for YCbCr/RGB, `4` for CMYK/YCCK), or `null` if invalid/truncated.
 */
export function parseJpegSofComponents(bytes: Uint8Array): number | null {
  const info = parseJpegHeaderInfo(bytes);
  return info ? info.components : null;
}

/**
 * Bounded zlib decompression guard for `FlateDecode` image streams.
 * Allocates strictly `maxOutputBytes + 1` bytes via `fflate.unzlibSync`'s `out` buffer
 * so zlib bombs cannot expand unboundedly in memory.
 */
export function inflateWithLimit(
  compressed: Uint8Array,
  maxOutputBytes: number,
): Uint8Array {
  if (compressed.byteLength === 0) {
    throw new Error('FlateDecode stream is empty.');
  }
  const safeMax = Math.min(
    HARD_MAX_FLATE_BYTES,
    Math.max(0, Math.floor(maxOutputBytes)),
  );
  const out = new Uint8Array(safeMax + 1);
  const inflated = unzlibSync(compressed, { out });
  if (inflated.byteLength > safeMax) {
    throw new Error(
      `FlateDecode output exceeded safety limit of ${safeMax} bytes.`,
    );
  }
  return inflated.slice();
}

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

/**
 * Reverses TIFF Predictor 2 (8-bit horizontal differencing) in-place-equivalent copy.
 */
export function reverseTiffPredictor2(
  data: Uint8Array,
  width: number,
  height: number,
  components: number,
): Uint8Array {
  const rowBytes = width * components;
  const expected = rowBytes * height;
  if (data.byteLength < expected) {
    throw new Error(
      `TIFF Predictor 2 buffer too short: got ${data.byteLength}, expected ${expected}.`,
    );
  }
  const out = new Uint8Array(expected);
  for (let y = 0; y < height; y++) {
    const rowOff = y * rowBytes;
    for (let x = 0; x < rowBytes; x++) {
      const cur = data[rowOff + x] ?? 0;
      const left = x >= components ? (out[rowOff + x - components] ?? 0) : 0;
      out[rowOff + x] = (cur + left) & 0xff;
    }
  }
  return out;
}

/**
 * Reverses PNG row predictors (`10..15`, row filter types `0..4`) for 8-bit samples.
 */
export function reversePngPredictor(
  data: Uint8Array,
  width: number,
  height: number,
  components: number,
): Uint8Array {
  const rowBytes = width * components;
  const stride = rowBytes + 1;
  const expectedInput = stride * height;
  if (data.byteLength < expectedInput) {
    throw new Error(
      `PNG Predictor buffer too short: got ${data.byteLength}, expected ${expectedInput}.`,
    );
  }
  const out = new Uint8Array(rowBytes * height);

  for (let y = 0; y < height; y++) {
    const srcRow = y * stride;
    const dstRow = y * rowBytes;
    const prevRow = (y - 1) * rowBytes;
    const filter = data[srcRow] ?? 0;

    switch (filter) {
      case 0: // None
        out.set(data.subarray(srcRow + 1, srcRow + 1 + rowBytes), dstRow);
        break;
      case 1: // Sub
        for (let x = 0; x < rowBytes; x++) {
          const raw = data[srcRow + 1 + x] ?? 0;
          const left = x >= components ? (out[dstRow + x - components] ?? 0) : 0;
          out[dstRow + x] = (raw + left) & 0xff;
        }
        break;
      case 2: // Up
        for (let x = 0; x < rowBytes; x++) {
          const raw = data[srcRow + 1 + x] ?? 0;
          const up = y > 0 ? (out[prevRow + x] ?? 0) : 0;
          out[dstRow + x] = (raw + up) & 0xff;
        }
        break;
      case 3: // Average
        for (let x = 0; x < rowBytes; x++) {
          const raw = data[srcRow + 1 + x] ?? 0;
          const left = x >= components ? (out[dstRow + x - components] ?? 0) : 0;
          const up = y > 0 ? (out[prevRow + x] ?? 0) : 0;
          out[dstRow + x] = (raw + ((left + up) >> 1)) & 0xff;
        }
        break;
      case 4: // Paeth
        for (let x = 0; x < rowBytes; x++) {
          const raw = data[srcRow + 1 + x] ?? 0;
          const left = x >= components ? (out[dstRow + x - components] ?? 0) : 0;
          const up = y > 0 ? (out[prevRow + x] ?? 0) : 0;
          const upLeft =
            x >= components && y > 0 ? (out[prevRow + x - components] ?? 0) : 0;
          out[dstRow + x] = (raw + paethPredictor(left, up, upLeft)) & 0xff;
        }
        break;
      default:
        throw new Error(`Unsupported PNG row filter byte: ${filter}`);
    }
  }
  return out;
}

/**
 * Encodes 8-bit gray (`components = 1`) or RGB (`components = 3`) raw samples losslessly
 * with `FlateDecode`, comparing plain zlib vs PNG Up filter (`/Predictor 12`) and
 * returning the smaller encoding.
 */
export function encodeFlateImage(
  raw: Uint8Array,
  width: number,
  height: number,
  components: 1 | 3,
): FlateEncodeResult {
  const rowBytes = width * components;
  const plain = zlibSync(raw, { level: 9 });

  const filtered = new Uint8Array(height * (rowBytes + 1));
  for (let y = 0; y < height; y++) {
    const srcRow = y * rowBytes;
    const dstRow = y * (rowBytes + 1);
    filtered[dstRow] = 2; // PNG Up
    const prevRow = (y - 1) * rowBytes;
    for (let x = 0; x < rowBytes; x++) {
      const cur = raw[srcRow + x] ?? 0;
      const up = y > 0 ? (raw[prevRow + x] ?? 0) : 0;
      filtered[dstRow + 1 + x] = (cur - up) & 0xff;
    }
  }
  const withUp = zlibSync(filtered, { level: 9 });

  if (withUp.byteLength + 32 < plain.byteLength) {
    return {
      bytes: withUp,
      predictor: 12,
      decodeParms: {
        predictor: 12,
        colors: components,
        bitsPerComponent: 8,
        columns: width,
      },
    };
  }
  return { bytes: plain };
}

export function rawChannelsToRgba(
  raw: Uint8Array,
  width: number,
  height: number,
  colorSpace: SupportedColorSpace,
): PixelBuffer {
  const count = width * height;
  const rgba = new Uint8ClampedArray(count * 4);
  if (colorSpace === 'DeviceGray') {
    for (let i = 0; i < count; i++) {
      const v = raw[i] ?? 0;
      const di = i * 4;
      rgba[di] = v;
      rgba[di + 1] = v;
      rgba[di + 2] = v;
      rgba[di + 3] = 255;
    }
  } else {
    for (let i = 0; i < count; i++) {
      const si = i * 3;
      const di = i * 4;
      rgba[di] = raw[si] ?? 0;
      rgba[di + 1] = raw[si + 1] ?? 0;
      rgba[di + 2] = raw[si + 2] ?? 0;
      rgba[di + 3] = 255;
    }
  }
  return { data: rgba, width, height, colorSpace: 'srgb' };
}

export function rgbaToRawChannels(
  pixels: PixelBuffer,
  colorSpace: SupportedColorSpace,
): Uint8Array {
  const count = pixels.width * pixels.height;
  if (colorSpace === 'DeviceGray') {
    const out = new Uint8Array(count);
    for (let i = 0; i < count; i++) {
      const si = i * 4;
      const r = pixels.data[si] ?? 0;
      const g = pixels.data[si + 1] ?? 0;
      const b = pixels.data[si + 2] ?? 0;
      out[i] = r === g && g === b ? r : Math.round(0.2126 * r + 0.7152 * g + 0.0722 * b);
    }
    return out;
  }
  const out = new Uint8Array(count * 3);
  for (let i = 0; i < count; i++) {
    const si = i * 4;
    const di = i * 3;
    out[di] = pixels.data[si] ?? 0;
    out[di + 1] = pixels.data[si + 1] ?? 0;
    out[di + 2] = pixels.data[si + 2] ?? 0;
  }
  return out;
}

/**
 * Composites a base image against an 8-bit linear alpha SMask over opaque white.
 */
export function compositeRgbaOverWhite(
  base: PixelBuffer,
  smaskAlpha: Uint8Array,
): PixelBuffer {
  const count = base.width * base.height;
  if (smaskAlpha.byteLength < count) {
    throw new Error(
      `SMask length mismatch: got ${smaskAlpha.byteLength}, expected ${count}.`,
    );
  }
  const out = new Uint8ClampedArray(count * 4);
  for (let i = 0; i < count; i++) {
    const a = (smaskAlpha[i] ?? 255) / 255;
    const inv = 1 - a;
    const si = i * 4;
    out[si] = Math.round((base.data[si] ?? 0) * a + 255 * inv);
    out[si + 1] = Math.round((base.data[si + 1] ?? 0) * a + 255 * inv);
    out[si + 2] = Math.round((base.data[si + 2] ?? 0) * a + 255 * inv);
    out[si + 3] = 255;
  }
  return { data: out, width: base.width, height: base.height, colorSpace: 'srgb' };
}

function parseColorSpace(
  dict: PDFDict,
): { colorSpace: SupportedColorSpace; components: 1 | 3 } | null {
  const cs = dict.lookup(PDFName.of('ColorSpace'));
  if (!cs) return null;
  let name: string | null = null;
  if (cs instanceof PDFName) {
    name = cs.toString();
  } else if (cs instanceof PDFArray && cs.size() === 1) {
    const first = dict.context.lookup(cs.get(0));
    if (first instanceof PDFName) {
      name = first.toString();
    }
  }
  if (name === '/DeviceGray') return { colorSpace: 'DeviceGray', components: 1 };
  if (name === '/DeviceRGB') return { colorSpace: 'DeviceRGB', components: 3 };
  return null;
}

function parseSingleFilter(dict: PDFDict): SupportedImageFilter | null {
  const filter = dict.lookup(PDFName.of('Filter'));
  if (!filter) return null;
  let name: string | null = null;
  if (filter instanceof PDFName) {
    name = filter.toString();
  } else if (filter instanceof PDFArray && filter.size() === 1) {
    const first = dict.context.lookup(filter.get(0));
    if (first instanceof PDFName) {
      name = first.toString();
    }
  }
  if (name === '/DCTDecode') return 'DCTDecode';
  if (name === '/FlateDecode') return 'FlateDecode';
  return null;
}

function isIdentityDecodeArray(dict: PDFDict, components: 1 | 3): boolean {
  const decode = dict.lookup(PDFName.of('Decode'));
  if (!decode) return true;
  if (!(decode instanceof PDFArray)) return false;
  if (decode.size() !== components * 2) return false;
  for (let i = 0; i < components; i++) {
    const dMin = dict.context.lookup(decode.get(i * 2));
    const dMax = dict.context.lookup(decode.get(i * 2 + 1));
    if (!(dMin instanceof PDFNumber) || !(dMax instanceof PDFNumber)) return false;
    if (Math.abs(dMin.asNumber() - 0) > 1e-6 || Math.abs(dMax.asNumber() - 1) > 1e-6) {
      return false;
    }
  }
  return true;
}

function parseDecodeParms(
  dict: PDFDict,
  filter: SupportedImageFilter,
  components: 1 | 3,
  width: number,
): { ok: true; parms: ParsedDecodeParms | null } | { ok: false } {
  const rawParms = dict.lookup(PDFName.of('DecodeParms'));
  if (!rawParms || rawParms === PDFNull) {
    return { ok: true, parms: null };
  }
  let parmsDict: PDFDict | null = null;
  if (rawParms instanceof PDFDict) {
    parmsDict = rawParms;
  } else if (rawParms instanceof PDFArray && rawParms.size() === 1) {
    const first = dict.context.lookup(rawParms.get(0));
    if (!first || first === PDFNull) {
      return { ok: true, parms: null };
    }
    if (first instanceof PDFDict) {
      parmsDict = first;
    } else {
      return { ok: false };
    }
  } else {
    return { ok: false };
  }

  if (filter === 'DCTDecode') {
    const ct = parmsDict.lookupMaybe(PDFName.of('ColorTransform'), PDFNumber);
    if (ct && ct.asNumber() !== 0 && ct.asNumber() !== 1) {
      return { ok: false };
    }
    return { ok: true, parms: null };
  }

  const predictor = parmsDict.lookupMaybe(PDFName.of('Predictor'), PDFNumber)?.asNumber() ?? 1;
  const supported =
    predictor === 1 || predictor === 2 || (predictor >= 10 && predictor <= 15);
  if (!supported) {
    return { ok: false };
  }

  const bpc = parmsDict.lookupMaybe(PDFName.of('BitsPerComponent'), PDFNumber)?.asNumber() ?? 8;
  if (bpc !== 8) {
    return { ok: false };
  }

  const colorsNum = parmsDict.lookupMaybe(PDFName.of('Colors'), PDFNumber);
  const colors = colorsNum ? colorsNum.asNumber() : 1;
  if (predictor !== 1 && colors !== components) {
    return { ok: false };
  }

  const columnsNum = parmsDict.lookupMaybe(PDFName.of('Columns'), PDFNumber);
  const columns = columnsNum ? columnsNum.asNumber() : 1;
  if (predictor !== 1 && columns !== width) {
    return { ok: false };
  }

  return {
    ok: true,
    parms: {
      predictor,
      colors,
      bitsPerComponent: bpc,
      columns,
    },
  };
}

function inspectImageStream(ref: PDFRef, stream: PDFRawStream): PdfImageStreamInfo {
  const dict = stream.dict;
  const rawBytes = stream.getContents();
  const base: PdfImageStreamInfo = {
    ref,
    refKey: ref.toString(),
    stream,
    dict,
    width: 0,
    height: 0,
    bitsPerComponent: null,
    colorSpace: null,
    components: null,
    filter: null,
    decodeParms: null,
    hasSMask: dict.has(PDFName.of('SMask')),
    smaskRef: null,
    rawBytes,
    compressible: false,
  };

  const subtype = dict.lookupMaybe(PDFName.of('Subtype'), PDFName)?.toString();
  if (subtype !== '/Image') {
    base.skipReason = 'not-image-xobject';
    return base;
  }

  const rawSmask = dict.get(PDFName.of('SMask'));
  if (rawSmask instanceof PDFRef) {
    base.smaskRef = rawSmask;
  } else if (rawSmask && rawSmask !== PDFNull) {
    base.skipReason = 'inline-smask';
    return base;
  }

  const width = dict.lookupMaybe(PDFName.of('Width'), PDFNumber)?.asNumber() ?? 0;
  const height = dict.lookupMaybe(PDFName.of('Height'), PDFNumber)?.asNumber() ?? 0;
  base.width = width;
  base.height = height;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    base.skipReason = 'invalid-dimensions';
    return base;
  }
  if (
    width > MAX_INPUT_SIDE ||
    height > MAX_INPUT_SIDE ||
    width * height > MAX_INPUT_PIXELS
  ) {
    base.skipReason = 'exceeds-pixel-cap';
    return base;
  }

  const imageMask = dict.lookupMaybe(PDFName.of('ImageMask'), PDFBool)?.asBoolean() ?? false;
  if (imageMask) {
    base.skipReason = 'image-mask';
    return base;
  }

  if (dict.has(PDFName.of('Mask'))) {
    base.skipReason = 'color-key-mask';
    return base;
  }

  const bpc = dict.lookupMaybe(PDFName.of('BitsPerComponent'), PDFNumber)?.asNumber() ?? null;
  base.bitsPerComponent = bpc;
  if (bpc !== 8) {
    base.skipReason = 'unsupported-bits-per-component';
    return base;
  }

  const cs = parseColorSpace(dict);
  if (!cs) {
    base.skipReason = 'unsupported-color-space';
    return base;
  }
  base.colorSpace = cs.colorSpace;
  base.components = cs.components;

  if (!isIdentityDecodeArray(dict, cs.components)) {
    base.skipReason = 'non-identity-decode';
    return base;
  }

  const filter = parseSingleFilter(dict);
  if (!filter) {
    base.skipReason = 'unsupported-filter';
    return base;
  }
  base.filter = filter;

  const parmsRes = parseDecodeParms(dict, filter, cs.components, width);
  if (!parmsRes.ok) {
    base.skipReason = 'unsupported-decode-parms';
    return base;
  }
  base.decodeParms = parmsRes.parms;

  if (filter === 'DCTDecode') {
    const jpegHeader = parseJpegHeaderInfo(rawBytes);
    if (!jpegHeader || jpegHeader.isCmykOrYcck || jpegHeader.components !== cs.components) {
      base.skipReason = 'unsupported-color-space';
      return base;
    }
  }

  base.compressible = true;
  return base;
}

class UnionFind {
  private parent: Map<string, string> = new Map();

  add(x: string): void {
    if (!this.parent.has(x)) this.parent.set(x, x);
  }

  find(x: string): string {
    this.add(x);
    let root = x;
    while (this.parent.get(root) !== root) {
      root = this.parent.get(root)!;
    }
    let cur = x;
    while (cur !== root) {
      const next = this.parent.get(cur)!;
      this.parent.set(cur, root);
      cur = next;
    }
    return root;
  }

  union(a: string, b: string): void {
    const ra = this.find(a);
    const rb = this.find(b);
    if (ra !== rb) this.parent.set(rb, ra);
  }
}

/**
 * Collects all indirect image XObjects in `pdfDoc` and groups `(base, smask)` pairs
 * via union-find (handles shared masks cleanly).
 * Groups are passed through untouched (`compressible: false`) when any member fails
 * the strict allowlist, dimensions mismatch, `/Matte` is present, or masks chain.
 */
export function collectImageGroups(pdfDoc: PDFDocument): ImageStreamGroup[] {
  const byRef = new Map<string, PdfImageStreamInfo>();
  const smaskRoleRefs = new Set<string>();
  const baseWithSmaskRefs = new Set<string>();

  for (const [ref, obj] of pdfDoc.context.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFRawStream)) continue;
    const typeName = obj.dict.lookupMaybe(PDFName.of('Type'), PDFName)?.toString();
    if (typeName && typeName !== '/XObject') continue;
    const subtype = obj.dict.lookupMaybe(PDFName.of('Subtype'), PDFName)?.toString();
    if (subtype !== '/Image') continue;

    const info = inspectImageStream(ref, obj);
    byRef.set(info.refKey, info);
  }

  const uf = new UnionFind();
  for (const info of byRef.values()) {
    uf.add(info.refKey);
  }

  const brokenRoots = new Map<string, ImageSkipReason>();
  for (const info of byRef.values()) {
    if (info.smaskRef) {
      const smaskKey = info.smaskRef.toString();
      const target = byRef.get(smaskKey);
      baseWithSmaskRefs.add(info.refKey);
      if (target) {
        uf.union(info.refKey, smaskKey);
        smaskRoleRefs.add(smaskKey);
      } else {
        brokenRoots.set(info.refKey, 'member-not-compressible');
      }
    }
  }

  const buckets = new Map<string, PdfImageStreamInfo[]>();
  for (const info of byRef.values()) {
    const root = uf.find(info.refKey);
    const list = buckets.get(root);
    if (list) {
      list.push(info);
    } else {
      buckets.set(root, [info]);
    }
  }

  const groups: ImageStreamGroup[] = [];
  for (const members of buckets.values()) {
    members.sort((a, b) => a.ref.objectNumber - b.ref.objectNumber);
    const bases: PdfImageStreamInfo[] = [];
    const smasks: PdfImageStreamInfo[] = [];
    let hasChain = false;

    for (const m of members) {
      const isSmask = smaskRoleRefs.has(m.refKey);
      const isBaseWithMask = baseWithSmaskRefs.has(m.refKey);
      if (isSmask && isBaseWithMask) hasChain = true;
      if (isSmask) {
        smasks.push(m);
      } else {
        bases.push(m);
      }
    }

    const totalRawBytes = members.reduce((sum, m) => sum + m.rawBytes.byteLength, 0);
    const key = members.map((m) => m.refKey).join('+');
    const isPaired = smasks.length > 0;

    let compressible = true;
    let skipReason: ImageSkipReason | undefined;

    if (hasChain || bases.length === 0) {
      compressible = false;
      skipReason = 'smask-chain';
    } else {
      for (const m of members) {
        const broken = brokenRoots.get(m.refKey);
        if (broken) {
          compressible = false;
          skipReason = broken;
          break;
        }
        if (!m.compressible) {
          compressible = false;
          skipReason = m.skipReason ?? 'member-not-compressible';
          break;
        }
      }
    }

    if (compressible && isPaired) {
      const refW = bases[0]!.width;
      const refH = bases[0]!.height;
      for (const s of smasks) {
        if (s.dict.has(PDFName.of('Matte'))) {
          compressible = false;
          skipReason = 'smask-matte';
          break;
        }
        if (s.colorSpace !== 'DeviceGray' || s.bitsPerComponent !== 8) {
          compressible = false;
          skipReason = 'smask-not-gray-8bit';
          break;
        }
        if (s.width !== refW || s.height !== refH) {
          compressible = false;
          skipReason = 'smask-dimension-mismatch';
          break;
        }
      }
      if (compressible) {
        for (const b of bases) {
          if (b.width !== refW || b.height !== refH) {
            compressible = false;
            skipReason = 'smask-dimension-mismatch';
            break;
          }
        }
      }
    }

    groups.push({
      key,
      bases,
      smasks,
      isPaired,
      compressible,
      totalRawBytes,
      ...(skipReason ? { skipReason } : {}),
    });
  }

  groups.sort((a, b) => a.key.localeCompare(b.key));
  return groups;
}

/**
 * Decodes a validated 8-bit `DeviceGray` or `DeviceRGB` `FlateDecode` image stream
 * into interleaved raw channel bytes (applying zlib-bomb limits and predictor reversal).
 */
export function decodeFlateImageRaw(info: PdfImageStreamInfo): Uint8Array {
  if (info.filter !== 'FlateDecode' || !info.components) {
    throw new Error(`Stream ${info.refKey} is not a supported FlateDecode image.`);
  }
  const predictor = info.decodeParms?.predictor ?? 1;
  const rowBytes = info.width * info.components;
  const expectedDecoded =
    predictor >= 10 && predictor <= 15
      ? info.height * (rowBytes + 1)
      : info.height * rowBytes;

  // Small slack allows trailing newline/EOF bytes without opening a zlib-bomb vector.
  const inflated = inflateWithLimit(info.rawBytes, expectedDecoded + 16);

  if (predictor === 1) {
    if (inflated.byteLength < expectedDecoded) {
      throw new Error(
        `FlateDecode stream ${info.refKey} truncated: got ${inflated.byteLength}, expected ${expectedDecoded}.`,
      );
    }
    return inflated.subarray(0, expectedDecoded);
  }
  if (predictor === 2) {
    return reverseTiffPredictor2(inflated, info.width, info.height, info.components);
  }
  return reversePngPredictor(inflated, info.width, info.height, info.components);
}

/**
 * Decodes a compressible image XObject (`DCTDecode` or `FlateDecode`) into an RGBA `PixelBuffer`.
 */
export async function decodeImageStreamToRgba(
  info: PdfImageStreamInfo,
  codecs: PdfImageCodecOps,
): Promise<PixelBuffer> {
  if (!info.compressible || !info.colorSpace || !info.filter) {
    throw new Error(`Stream ${info.refKey} is not compressible (${info.skipReason ?? 'unknown'}).`);
  }
  if (info.filter === 'FlateDecode') {
    const raw = decodeFlateImageRaw(info);
    return rawChannelsToRgba(raw, info.width, info.height, info.colorSpace);
  }
  const decoded = await codecs.decodeImage('jpeg', info.rawBytes, {
    allowCanvas: false,
    maxInputPixels: MAX_INPUT_PIXELS,
  });
  if (decoded.pixels.width !== info.width || decoded.pixels.height !== info.height) {
    throw new Error(
      `Decoded JPEG dimensions (${decoded.pixels.width}x${decoded.pixels.height}) do not match PDF dict (${info.width}x${info.height}).`,
    );
  }
  return decoded.pixels;
}

/**
 * Decodes an 8-bit `DeviceGray` SMask stream into a single-channel `Uint8Array`.
 */
export async function decodeSmaskAlpha(
  info: PdfImageStreamInfo,
  codecs: PdfImageCodecOps,
): Promise<Uint8Array> {
  if (info.filter === 'FlateDecode') {
    return decodeFlateImageRaw(info);
  }
  const rgba = await decodeImageStreamToRgba(info, codecs);
  return rgbaToRawChannels(rgba, 'DeviceGray');
}

/**
 * Resizes an 8-bit linear alpha SMask without gamma transfer distortion.
 */
export async function resizeSmaskAlpha(
  alpha: Uint8Array,
  srcWidth: number,
  srcHeight: number,
  dstWidth: number,
  dstHeight: number,
  codecs: PdfImageCodecOps,
): Promise<Uint8Array> {
  if (srcWidth === dstWidth && srcHeight === dstHeight) {
    return alpha.slice();
  }
  const packed = rawChannelsToRgba(alpha, srcWidth, srcHeight, 'DeviceGray');
  const resized = await codecs.resize(packed, dstWidth, dstHeight, { linearRGB: false });
  return rgbaToRawChannels(resized, 'DeviceGray');
}

/**
 * Captures the original dictionary entries and raw bytes of an image stream so
 * feedback retry loops can cleanly switch back to `keep-original` or another codec.
 */
export function snapshotImageStream(info: PdfImageStreamInfo): StreamSnapshot {
  return {
    ref: info.ref,
    dictEntries: info.dict.entries().map(([k, v]) => [k, v]),
    rawBytes: info.rawBytes.slice(),
  };
}

/**
 * Restores an image stream to a previously captured snapshot.
 */
export function restoreImageStreamSnapshot(
  pdfDoc: PDFDocument,
  snapshot: StreamSnapshot,
): void {
  const stream = pdfDoc.context.lookup(snapshot.ref);
  if (!(stream instanceof PDFRawStream)) return;
  for (const key of stream.dict.keys()) {
    stream.dict.delete(key);
  }
  for (const [k, v] of snapshot.dictEntries) {
    stream.dict.set(k, v);
  }
  stream.updateContents(snapshot.rawBytes.slice());
}

/**
 * Writes a replaced image stream with exact PDF metadata and cleans up stale
 * `/DecodeParms` (critical when switching `FlateDecode` -> `DCTDecode`).
 */
export function applyReplacedImageStream(
  pdfDoc: PDFDocument,
  replacement: ImageStreamReplacement,
): void {
  const stream = pdfDoc.context.lookup(replacement.ref);
  if (!(stream instanceof PDFRawStream)) {
    throw new Error(`Target image stream ref ${replacement.ref.toString()} not found.`);
  }
  const dict = stream.dict;
  dict.set(PDFName.of('Type'), PDFName.of('XObject'));
  dict.set(PDFName.of('Subtype'), PDFName.of('Image'));
  dict.set(PDFName.of('Width'), PDFNumber.of(replacement.width));
  dict.set(PDFName.of('Height'), PDFNumber.of(replacement.height));
  dict.set(PDFName.of('BitsPerComponent'), PDFNumber.of(replacement.bitsPerComponent));
  dict.set(PDFName.of('ColorSpace'), PDFName.of(replacement.colorSpace));
  dict.set(PDFName.of('Filter'), PDFName.of(replacement.filter));
  dict.delete(PDFName.of('Decode'));
  dict.delete(PDFName.of('ColorTransform'));

  if (replacement.decodeParms) {
    const parms = pdfDoc.context.obj({
      Predictor: replacement.decodeParms.predictor,
      Colors: replacement.decodeParms.colors,
      BitsPerComponent: replacement.decodeParms.bitsPerComponent,
      Columns: replacement.decodeParms.columns,
    });
    dict.set(PDFName.of('DecodeParms'), parms);
  } else {
    dict.delete(PDFName.of('DecodeParms'));
  }

  stream.updateContents(replacement.bytes);
}
