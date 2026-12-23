import { zlibSync } from 'fflate';
import { CodecError } from './imagedata';

const PNG_SIGNATURE = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(typeBytes: Uint8Array, data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < typeBytes.length; i++) {
    c = (CRC32_TABLE[(c ^ (typeBytes[i] ?? 0)) & 0xff] ?? 0) ^ (c >>> 8);
  }
  for (let i = 0; i < data.length; i++) {
    c = (CRC32_TABLE[(c ^ (data[i] ?? 0)) & 0xff] ?? 0) ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length, false);
  const typeBytes = new Uint8Array([
    type.charCodeAt(0),
    type.charCodeAt(1),
    type.charCodeAt(2),
    type.charCodeAt(3),
  ]);
  out.set(typeBytes, 4);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(typeBytes, data), false);
  return out;
}

function pickBitDepth(paletteSize: number): 1 | 2 | 4 | 8 {
  if (paletteSize <= 2) return 1;
  if (paletteSize <= 4) return 2;
  if (paletteSize <= 16) return 4;
  return 8;
}

/**
 * Encodes an indexed RGBA palette + pixel index matrix into a valid spec-compliant
 * PNG (`colorType = 3`, minimal bit depth 1/2/4/8, `PLTE`, optional `tRNS`, `IDAT`, `IEND`).
 */
export function encodeIndexedPng(
  width: number,
  height: number,
  paletteRgba: Uint8Array,
  paletteSize: number,
  indices: Uint8Array,
  zlibLevel: 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 = 6,
): Uint8Array {
  if (width <= 0 || height <= 0 || paletteSize < 1 || paletteSize > 256) {
    throw new CodecError(
      'encode-failed',
      `Invalid indexed PNG arguments: ${width}x${height}, paletteSize=${paletteSize}.`,
    );
  }
  if (paletteRgba.length < paletteSize * 4) {
    throw new CodecError('encode-failed', 'Palette RGBA buffer is smaller than paletteSize * 4.');
  }
  if (indices.length !== width * height) {
    throw new CodecError('encode-failed', 'Index buffer length does not match width * height.');
  }

  const bitDepth = pickBitDepth(paletteSize);
  const ihdr = new Uint8Array(13);
  const ihdrView = new DataView(ihdr.buffer);
  ihdrView.setUint32(0, width, false);
  ihdrView.setUint32(4, height, false);
  ihdr[8] = bitDepth;
  ihdr[9] = 3; // indexed color
  ihdr[10] = 0; // deflate
  ihdr[11] = 0; // adaptive filter
  ihdr[12] = 0; // no interlace

  const plte = new Uint8Array(paletteSize * 3);
  let lastAlphaIndex = -1;
  for (let i = 0; i < paletteSize; i++) {
    plte[i * 3] = paletteRgba[i * 4] ?? 0;
    plte[i * 3 + 1] = paletteRgba[i * 4 + 1] ?? 0;
    plte[i * 3 + 2] = paletteRgba[i * 4 + 2] ?? 0;
    if ((paletteRgba[i * 4 + 3] ?? 255) < 255) {
      lastAlphaIndex = i;
    }
  }

  const chunks: Uint8Array[] = [
    PNG_SIGNATURE,
    makeChunk('IHDR', ihdr),
    makeChunk('PLTE', plte),
  ];

  if (lastAlphaIndex >= 0) {
    const trns = new Uint8Array(lastAlphaIndex + 1);
    for (let i = 0; i <= lastAlphaIndex; i++) {
      trns[i] = paletteRgba[i * 4 + 3] ?? 255;
    }
    chunks.push(makeChunk('tRNS', trns));
  }

  // Pack scanlines with filter byte 0 (None).
  const rowBytes = Math.ceil((width * bitDepth) / 8);
  const raw = new Uint8Array(height * (1 + rowBytes));
  for (let y = 0; y < height; y++) {
    const rowOut = y * (1 + rowBytes);
    raw[rowOut] = 0;
    const rowIn = y * width;
    if (bitDepth === 8) {
      raw.set(indices.subarray(rowIn, rowIn + width), rowOut + 1);
    } else if (bitDepth === 4) {
      for (let x = 0; x < width; x++) {
        const idx = (indices[rowIn + x] ?? 0) & 0x0f;
        const bytePos = rowOut + 1 + (x >> 1);
        raw[bytePos] = (raw[bytePos] ?? 0) | ((x & 1) === 0 ? idx << 4 : idx);
      }
    } else if (bitDepth === 2) {
      for (let x = 0; x < width; x++) {
        const idx = (indices[rowIn + x] ?? 0) & 0x03;
        const shift = 6 - ((x & 3) << 1);
        const bytePos = rowOut + 1 + (x >> 2);
        raw[bytePos] = (raw[bytePos] ?? 0) | (idx << shift);
      }
    } else {
      for (let x = 0; x < width; x++) {
        const idx = (indices[rowIn + x] ?? 0) & 0x01;
        const shift = 7 - (x & 7);
        const bytePos = rowOut + 1 + (x >> 3);
        raw[bytePos] = (raw[bytePos] ?? 0) | (idx << shift);
      }
    }
  }

  const compressed = zlibSync(raw, { level: zlibLevel });
  chunks.push(makeChunk('IDAT', compressed));
  chunks.push(makeChunk('IEND', new Uint8Array(0)));

  let total = 0;
  for (const chunk of chunks) total += chunk.length;
  const result = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.length;
  }
  return result;
}

/**
 * Reads palette size from a PNG buffer's PLTE chunk, or returns 0 if absent.
 */
export function readPngPaletteSize(pngBytes: Uint8Array): number {
  if (pngBytes.length < 24) return 0;
  const view = new DataView(pngBytes.buffer, pngBytes.byteOffset, pngBytes.byteLength);
  let offset = 8;
  while (offset + 8 <= pngBytes.length) {
    const length = view.getUint32(offset, false);
    const t0 = pngBytes[offset + 4];
    const t1 = pngBytes[offset + 5];
    const t2 = pngBytes[offset + 6];
    const t3 = pngBytes[offset + 7];
    if (t0 === 0x50 && t1 === 0x4c && t2 === 0x54 && t3 === 0x45) {
      return Math.floor(length / 3);
    }
    if (t0 === 0x49 && t1 === 0x44 && t2 === 0x41 && t3 === 0x54) {
      return 0;
    }
    offset += 12 + length;
  }
  return 0;
}
