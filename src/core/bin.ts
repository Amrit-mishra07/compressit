export interface JpegSegment {
  marker: number; // second byte, e.g. 0xE0 for APP0, 0xDA for SOS
  markerOffset: number; // index of 0xFF
  dataOffset: number; // start of payload after length field
  dataLength: number; // payload bytes (excludes 2-byte length field)
  endOffset: number; // index right after payload
}

export interface PngChunk {
  type: string;
  offset: number; // start of length field
  dataOffset: number;
  length: number;
  endOffset: number; // after 4-byte CRC
}

export interface RiffChunk {
  type: string;
  offset: number; // start of FourCC
  dataOffset: number;
  length: number;
  paddedLength: number;
  endOffset: number; // after optional pad byte
}

export function readU16BE(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset] ?? 0) << 8) | (bytes[offset + 1] ?? 0);
}

export function readU32BE(bytes: Uint8Array, offset: number): number {
  return (
    (((bytes[offset] ?? 0) << 24) |
      ((bytes[offset + 1] ?? 0) << 16) |
      ((bytes[offset + 2] ?? 0) << 8) |
      (bytes[offset + 3] ?? 0)) >>>
    0
  );
}

export function readU16LE(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] ?? 0) | ((bytes[offset + 1] ?? 0) << 8);
}

export function readU24LE(bytes: Uint8Array, offset: number): number {
  return (
    (bytes[offset] ?? 0) |
    ((bytes[offset + 1] ?? 0) << 8) |
    ((bytes[offset + 2] ?? 0) << 16)
  );
}

export function readU32LE(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] ?? 0) |
      ((bytes[offset + 1] ?? 0) << 8) |
      ((bytes[offset + 2] ?? 0) << 16) |
      ((bytes[offset + 3] ?? 0) << 24)) >>>
    0
  );
}

export function readI32LE(bytes: Uint8Array, offset: number): number {
  return readU32LE(bytes, offset) | 0;
}

export function writeU16BE(out: Uint8Array, offset: number, value: number): void {
  out[offset] = (value >>> 8) & 0xff;
  out[offset + 1] = value & 0xff;
}

export function writeU32BE(out: Uint8Array, offset: number, value: number): void {
  out[offset] = (value >>> 24) & 0xff;
  out[offset + 1] = (value >>> 16) & 0xff;
  out[offset + 2] = (value >>> 8) & 0xff;
  out[offset + 3] = value & 0xff;
}

export function writeU32LE(out: Uint8Array, offset: number, value: number): void {
  out[offset] = value & 0xff;
  out[offset + 1] = (value >>> 8) & 0xff;
  out[offset + 2] = (value >>> 16) & 0xff;
  out[offset + 3] = (value >>> 24) & 0xff;
}

export function readU16(bytes: Uint8Array, offset: number, littleEndian: boolean): number {
  return littleEndian ? readU16LE(bytes, offset) : readU16BE(bytes, offset);
}

export function readU32(bytes: Uint8Array, offset: number, littleEndian: boolean): number {
  return littleEndian ? readU32LE(bytes, offset) : readU32BE(bytes, offset);
}

export function readAscii(bytes: Uint8Array, offset: number, length: number): string {
  const end = Math.min(bytes.length, offset + length);
  let out = '';
  for (let i = Math.max(0, offset); i < end; i++) {
    out += String.fromCharCode(bytes[i] ?? 0);
  }
  return out;
}

export function matchAscii(bytes: Uint8Array, offset: number, text: string): boolean {
  if (offset < 0 || offset + text.length > bytes.length) return false;
  for (let i = 0; i < text.length; i++) {
    if ((bytes[offset + i] ?? -1) !== text.charCodeAt(i)) return false;
  }
  return true;
}

export function matchBytes(bytes: Uint8Array, offset: number, pattern: readonly number[]): boolean {
  if (offset < 0 || offset + pattern.length > bytes.length) return false;
  for (let i = 0; i < pattern.length; i++) {
    if ((bytes[offset + i] ?? -1) !== pattern[i]) return false;
  }
  return true;
}

export function concatUint8(chunks: readonly Uint8Array[]): Uint8Array {
  let total = 0;
  for (const chunk of chunks) total += chunk.length;
  const out = new Uint8Array(total);
  let pos = 0;
  for (const chunk of chunks) {
    out.set(chunk, pos);
    pos += chunk.length;
  }
  return out;
}

/**
 * Walk JPEG header marker segments before SOS (0xDA) or EOI (0xD9).
 */
export function scanJpegSegments(bytes: Uint8Array): {
  segments: JpegSegment[];
  sosOffset: number | null;
  eoiOffset: number | null;
  truncatedHeader: boolean;
  corruptMarker: boolean;
} {
  const segments: JpegSegment[] = [];
  if (bytes.length < 2 || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
    return {
      segments,
      sosOffset: null,
      eoiOffset: null,
      truncatedHeader: bytes.length < 2,
      corruptMarker: true,
    };
  }

  let pos = 2;
  while (pos < bytes.length) {
    // Expect 0xFF marker prefix; skip fill bytes
    if (bytes[pos] !== 0xff) {
      return {
        segments,
        sosOffset: null,
        eoiOffset: null,
        truncatedHeader: false,
        corruptMarker: true,
      };
    }
    const markerOffset = pos;
    while (pos < bytes.length && bytes[pos] === 0xff) {
      pos++;
    }
    if (pos >= bytes.length) {
      return {
        segments,
        sosOffset: null,
        eoiOffset: null,
        truncatedHeader: true,
        corruptMarker: false,
      };
    }
    const marker = bytes[pos] ?? 0;
    pos++;

    // Stuffed/tem/RST/SOI standalone markers
    if (marker === 0x00 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
      continue;
    }
    if (marker === 0xd9) {
      return {
        segments,
        sosOffset: null,
        eoiOffset: markerOffset,
        truncatedHeader: false,
        corruptMarker: false,
      };
    }
    if (marker === 0xda) {
      return {
        segments,
        sosOffset: markerOffset,
        eoiOffset: null,
        truncatedHeader: false,
        corruptMarker: false,
      };
    }

    if (pos + 2 > bytes.length) {
      return {
        segments,
        sosOffset: null,
        eoiOffset: null,
        truncatedHeader: true,
        corruptMarker: false,
      };
    }
    const segLen = readU16BE(bytes, pos);
    if (segLen < 2) {
      return {
        segments,
        sosOffset: null,
        eoiOffset: null,
        truncatedHeader: false,
        corruptMarker: true,
      };
    }
    const dataOffset = pos + 2;
    const dataLength = segLen - 2;
    const endOffset = pos + segLen;
    if (endOffset > bytes.length) {
      return {
        segments,
        sosOffset: null,
        eoiOffset: null,
        truncatedHeader: true,
        corruptMarker: false,
      };
    }
    segments.push({ marker, markerOffset, dataOffset, dataLength, endOffset });
    pos = endOffset;
  }

  return {
    segments,
    sosOffset: null,
    eoiOffset: null,
    truncatedHeader: true,
    corruptMarker: false,
  };
}

export const PNG_SIGNATURE: readonly number[] = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

export function scanPngChunks(bytes: Uint8Array): {
  chunks: PngChunk[];
  truncated: boolean;
  invalid: boolean;
} {
  const chunks: PngChunk[] = [];
  if (!matchBytes(bytes, 0, PNG_SIGNATURE)) {
    return { chunks, truncated: bytes.length < 8, invalid: true };
  }
  let pos = 8;
  while (pos < bytes.length) {
    if (bytes.length - pos < 12) {
      return { chunks, truncated: true, invalid: false };
    }
    const length = readU32BE(bytes, pos);
    if (length > bytes.length - pos - 12) {
      return { chunks, truncated: true, invalid: false };
    }
    const type = readAscii(bytes, pos + 4, 4);
    const dataOffset = pos + 8;
    const endOffset = dataOffset + length + 4;
    chunks.push({ type, offset: pos, dataOffset, length, endOffset });
    pos = endOffset;
    if (type === 'IEND') {
      return { chunks, truncated: false, invalid: length !== 0 };
    }
  }
  return { chunks, truncated: true, invalid: false };
}

export function scanWebpChunks(bytes: Uint8Array): {
  chunks: RiffChunk[];
  riffSize: number;
  truncated: boolean;
  invalid: boolean;
} {
  const chunks: RiffChunk[] = [];
  if (
    bytes.length < 12 ||
    !matchAscii(bytes, 0, 'RIFF') ||
    !matchAscii(bytes, 8, 'WEBP')
  ) {
    return { chunks, riffSize: 0, truncated: bytes.length < 12, invalid: true };
  }
  const riffSize = readU32LE(bytes, 4);
  if (riffSize < 4) {
    return { chunks, riffSize, truncated: false, invalid: true };
  }
  const containerEnd = Math.min(bytes.length, 8 + riffSize);
  let truncated = 8 + riffSize > bytes.length;
  let pos = 12;
  while (pos < containerEnd) {
    if (containerEnd - pos < 8) {
      truncated = true;
      break;
    }
    const type = readAscii(bytes, pos, 4);
    const length = readU32LE(bytes, pos + 4);
    const dataOffset = pos + 8;
    const paddedLength = length + (length & 1);
    if (length > bytes.length - dataOffset) {
      truncated = true;
      break;
    }
    // Some encoders omit the final trailing pad byte on the last odd-length chunk;
    // clamp endOffset safely to bytes.length without losing the chunk payload.
    const endOffset = Math.min(bytes.length, dataOffset + paddedLength);
    chunks.push({ type, offset: pos, dataOffset, length, paddedLength, endOffset });
    pos = dataOffset + paddedLength;
  }
  return { chunks, riffSize, truncated, invalid: false };
}
