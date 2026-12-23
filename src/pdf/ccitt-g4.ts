import { zlibSync } from 'fflate';

export interface CcittG4Options {
  /**
   * Controls PDF `/BlackIs1` polarity matching. Input `bitmap` always uses
   * `1` (or non-zero) = ink/black, `0` = paper/white.
   * - When `true` (default): encodes paper as T.6 white (short codes) and ink as T.6 black.
   * - When `false`: encodes inverted polarity for PDF decoders using default `/BlackIs1 false`.
   */
  blackIs1?: boolean;
  /** Append 24-bit EOFB (two EOLs) at end of stream. Defaults to `true`. */
  endOfBlock?: boolean;
}

export interface Lossless1BitResult {
  filter: 'CCITTFaxDecode' | 'FlateDecode';
  bytes: Uint8Array;
  blackIs1: boolean;
}

interface BitWriter {
  writeBits(code: number, len: number): void;
  finish(): Uint8Array;
}

function createBitWriter(initialCapacity = 256): BitWriter {
  let buf = new Uint8Array(Math.max(16, initialCapacity));
  let bytePos = 0;
  let bitBuf = 0;
  let bitCount = 0;

  const ensureCapacity = (extraBytes: number): void => {
    if (bytePos + extraBytes <= buf.length) return;
    let nextLen = buf.length * 2;
    while (nextLen < bytePos + extraBytes) nextLen *= 2;
    const grown = new Uint8Array(nextLen);
    grown.set(buf.subarray(0, bytePos));
    buf = grown;
  };

  return {
    writeBits(code: number, len: number): void {
      bitBuf = (bitBuf << len) | (code & ((1 << len) - 1));
      bitCount += len;
      if (bitCount >= 8) {
        ensureCapacity(4);
        while (bitCount >= 8) {
          bitCount -= 8;
          buf[bytePos++] = (bitBuf >>> bitCount) & 0xff;
        }
        bitBuf &= (1 << bitCount) - 1;
      }
    },
    finish(): Uint8Array {
      if (bitCount > 0) {
        ensureCapacity(1);
        buf[bytePos++] = (bitBuf << (8 - bitCount)) & 0xff;
        bitBuf = 0;
        bitCount = 0;
      }
      return buf.slice(0, bytePos);
    },
  };
}

type CodeEntry = readonly [number, number]; // [code, bitLength]

function parseCodes(bitsList: readonly string[]): readonly CodeEntry[] {
  return bitsList.map((s) => [Number.parseInt(s, 2), s.length] as const);
}

// ITU-T T.4 Table 2 — White terminating run lengths 0..63
const WHITE_TERM: readonly CodeEntry[] = parseCodes([
  '00110101', '000111', '0111', '1000', '1011', '1100', '1110', '1111',
  '10011', '10100', '00111', '01000', '001000', '000011', '110100', '110101',
  '101010', '101011', '0100111', '0001100', '0001000', '0010111', '0000011', '0000100',
  '0101000', '0101011', '0010011', '0100100', '0011000', '00000010', '00000011', '00011010',
  '00011011', '00010010', '00010011', '00010100', '00010101', '00010110', '00010111', '00101000',
  '00101001', '00101010', '00101011', '00101100', '00101101', '00000100', '00000101', '00001010',
  '00001011', '01010010', '01010011', '01010100', '01010101', '00100100', '00100101', '01011000',
  '01011001', '01011010', '01011011', '01001010', '01001011', '00110010', '00110011', '00110100',
]);

// ITU-T T.4 Table 2 — Black terminating run lengths 0..63
const BLACK_TERM: readonly CodeEntry[] = parseCodes([
  '0000110111', '010', '11', '10', '011', '0011', '0010', '00011',
  '000101', '000100', '0000100', '0000101', '0000111', '00000100', '00000111', '000011000',
  '0000010111', '0000011000', '0000001000', '00001100111', '00001101000', '00001101100', '00000110111', '00000101000',
  '00000010111', '00000011000', '000011001010', '000011001011', '000011001100', '000011001101', '000001101000', '000001101001',
  '000001101010', '000001101011', '000011010010', '000011010011', '000011010100', '000011010101', '000011010110', '000011010111',
  '000001101100', '000001101101', '000011011010', '000011011011', '000001010100', '000001010101', '000001010110', '000001010111',
  '000001100100', '000001100101', '000001010010', '000001010011', '000000100100', '000000110111', '000000111000', '000000100111',
  '000000101000', '000001011000', '000001011001', '000000101011', '000000101100', '000001011010', '000001100110', '000001100111',
]);

// ITU-T T.4 Table 3 — Extended make-up codes 1792..2560 (shared white & black)
const EXT_MAKEUP: readonly string[] = [
  '00000001000', '00000001100', '00000001101', '000000010010',
  '000000010011', '000000010100', '000000010101', '000000010110',
  '000000010111', '000000011100', '000000011101', '000000011110',
  '000000011111',
];

// Index 0 corresponds to run 64, index 39 corresponds to run 2560.
const WHITE_MAKEUP: readonly CodeEntry[] = parseCodes([
  '11011', '10010', '010111', '0110111', '00110110', '00110111', '01100100', '01100101',
  '01101000', '01100111', '011001100', '011001101', '011010010', '011010011', '011010100', '011010101',
  '011010110', '011010111', '011011000', '011011001', '011011010', '011011011', '010011000', '010011001',
  '010011010', '011000', '010011011',
  ...EXT_MAKEUP,
]);

const BLACK_MAKEUP: readonly CodeEntry[] = parseCodes([
  '0000001111', '000011001000', '000011001001', '000001011011', '000000110011', '000000110100', '000000110101', '0000001101100',
  '0000001101101', '0000001001010', '0000001001011', '0000001001100', '0000001001101', '0000001110010', '0000001110011', '0000001110100',
  '0000001110101', '0000001110110', '0000001110111', '0000001010010', '0000001010011', '0000001010100', '0000001010101', '0000001011010',
  '0000001011011', '0000001100100', '0000001100101',
  ...EXT_MAKEUP,
]);

const MAKEUP_2560_INDEX = 39;

function writeRun(writer: BitWriter, runLength: number, color: 0 | 1): void {
  const makeup = color === 0 ? WHITE_MAKEUP : BLACK_MAKEUP;
  const term = color === 0 ? WHITE_TERM : BLACK_TERM;
  let rem = runLength;

  const entry2560 = makeup[MAKEUP_2560_INDEX];
  if (entry2560) {
    while (rem >= 2560) {
      writer.writeBits(entry2560[0], entry2560[1]);
      rem -= 2560;
    }
  }
  if (rem >= 64) {
    const idx = Math.floor(rem / 64) - 1;
    const entry = makeup[idx];
    if (entry) {
      writer.writeBits(entry[0], entry[1]);
    }
    rem &= 63;
  }
  const tEntry = term[rem];
  if (tEntry) {
    writer.writeBits(tEntry[0], tEntry[1]);
  }
}

function findNextChange(line: Uint8Array, startX: number, width: number): number {
  if (startX >= width) return width;
  const val = line[startX] ?? 0;
  let x = startX + 1;
  while (x < width && (line[x] ?? 0) === val) {
    x++;
  }
  return x;
}

function findB1(
  refLine: Uint8Array,
  a0: number,
  a0Color: 0 | 1,
  width: number,
): number {
  let x = a0 < 0 ? 0 : a0 + 1;
  if (x >= width) return width;

  // Skip an initial non-changing run that already has the opposite color.
  const prevRef = x === 0 ? 0 : (refLine[x - 1] ?? 0);
  if ((refLine[x] ?? 0) !== a0Color && prevRef === (refLine[x] ?? 0)) {
    while (x < width && (refLine[x] ?? 0) !== a0Color) {
      x++;
    }
  }
  while (x < width && (refLine[x] ?? 0) === a0Color) {
    x++;
  }
  return x;
}

/**
 * Pure-TypeScript lossless ITU-T T.6 (CCITT Group 4) bi-level encoder.
 *
 * Input `bitmap` holds 1 byte per pixel (`width * height`): non-zero = black/ink, `0` = white/paper.
 * Verified empirically against Ghostscript 10.06.0 `CCITTFaxDecode` (`/K -1`):
 * - For `/DeviceGray` with `blackIs1: true` (short white runs for paper): set PDF `BlackIs1: false`
 *   (default `/Decode [0 1]`) **or** `BlackIs1: true` with `/Decode [1 0]`.
 * - For `/ImageMask true` with `blackIs1: true`: set PDF `BlackIs1: true` with `/Decode [1 0]`
 *   (matches packed 1-bit `FlateDecode` with `pack1BitRows(..., true)` + `/Decode [1 0]`).
 */
export function encodeCcittG4(
  bitmap: Uint8Array,
  width: number,
  height: number,
  opts: CcittG4Options = {},
): Uint8Array {
  if (width <= 0 || height <= 0) {
    throw new Error(`Invalid CCITT G4 dimensions: ${width}x${height}`);
  }
  if (bitmap.length < width * height) {
    throw new Error(
      `CCITT G4 bitmap too small: got ${bitmap.length}, need ${width * height}`,
    );
  }

  const blackIs1 = opts.blackIs1 !== false;
  const endOfBlock = opts.endOfBlock !== false;

  const writer = createBitWriter(Math.max(64, Math.ceil((width * height) / 16)));
  let refLine = new Uint8Array(width); // imaginary all-white row above row 0
  let curLine = new Uint8Array(width);

  for (let y = 0; y < height; y++) {
    const rowOff = y * width;
    for (let x = 0; x < width; x++) {
      const isInk = (bitmap[rowOff + x] ?? 0) !== 0;
      curLine[x] = blackIs1 ? (isInk ? 1 : 0) : (isInk ? 0 : 1);
    }

    let a0 = -1;
    let a0Color: 0 | 1 = 0; // imaginary white pel at x = -1

    while (a0 < width) {
      let a1: number;
      if (a0 < 0) {
        a1 = 0;
        while (a1 < width && (curLine[a1] ?? 0) === 0) {
          a1++;
        }
      } else {
        a1 = a0 + 1;
        while (a1 < width && (curLine[a1] ?? 0) === a0Color) {
          a1++;
        }
      }

      const b1 = findB1(refLine, a0, a0Color, width);
      const b2 = b1 < width ? findNextChange(refLine, b1, width) : width;

      if (b2 < a1) {
        // Pass mode: 0001. Color of a0 remains unchanged.
        writer.writeBits(0b0001, 4);
        a0 = b2;
      } else {
        const diff = a1 - b1;
        if (diff >= -3 && diff <= 3) {
          switch (diff) {
            case 0:
              writer.writeBits(0b1, 1);
              break;
            case 1:
              writer.writeBits(0b011, 3);
              break;
            case -1:
              writer.writeBits(0b010, 3);
              break;
            case 2:
              writer.writeBits(0b000011, 6);
              break;
            case -2:
              writer.writeBits(0b000010, 6);
              break;
            case 3:
              writer.writeBits(0b0000011, 7);
              break;
            case -3:
              writer.writeBits(0b0000010, 7);
              break;
          }
          a0 = a1;
          a0Color = a0Color === 0 ? 1 : 0;
        } else {
          // Horizontal mode: 001 + M(a0a1) + M(a1a2). Color of a0 stays unchanged.
          writer.writeBits(0b001, 3);
          const a2 = a1 < width ? findNextChange(curLine, a1, width) : width;
          const run1 = a0 < 0 ? a1 : a1 - a0;
          const run2 = a2 - a1;
          writeRun(writer, run1, a0Color);
          writeRun(writer, run2, a0Color === 0 ? 1 : 0);
          a0 = a2;
        }
      }
    }

    const tmp = refLine;
    refLine = curLine;
    curLine = tmp;
  }

  if (endOfBlock) {
    // EOFB = two consecutive EOLs (000000000001 x 2)
    writer.writeBits(0b000000000001, 12);
    writer.writeBits(0b000000000001, 12);
  }

  return writer.finish();
}

/**
 * Packs a 1-byte-per-pixel mask (`non-zero` = ink, `0` = paper) into MSB-first
 * row-aligned 1-bit bytes suitable for PDF `FlateDecode` (`BitsPerComponent: 1`).
 */
export function pack1BitRows(
  bitmap: Uint8Array,
  width: number,
  height: number,
  blackIs1 = true,
): Uint8Array {
  const rowBytes = Math.ceil(width / 8);
  const packed = new Uint8Array(rowBytes * height);

  for (let y = 0; y < height; y++) {
    const srcOff = y * width;
    const dstOff = y * rowBytes;
    for (let x = 0; x < width; x++) {
      const isInk = (bitmap[srcOff + x] ?? 0) !== 0;
      const bit = blackIs1 ? (isInk ? 1 : 0) : (isInk ? 0 : 1);
      if (bit === 1) {
        const idx = dstOff + (x >> 3);
        packed[idx] = (packed[idx] ?? 0) | (0x80 >> (x & 7));
      }
    }
  }
  return packed;
}

/**
 * Encodes a 1-bit mask using packed MSB-first rows + zlib `FlateDecode` (level 9).
 */
export function encodePacked1BitFlate(
  bitmap: Uint8Array,
  width: number,
  height: number,
  opts: { blackIs1?: boolean } = {},
): Uint8Array {
  const packed = pack1BitRows(bitmap, width, height, opts.blackIs1 !== false);
  return zlibSync(packed, { level: 9 });
}

/**
 * Encodes a 1-bit mask losslessly using whichever of ITU-T T.6 (`CCITTFaxDecode` `/K -1`)
 * or packed 1-bit `FlateDecode` is strictly smaller. Never uses lossy JBIG2.
 */
export function encodeBestLossless1Bit(
  bitmap: Uint8Array,
  width: number,
  height: number,
  opts: CcittG4Options = {},
): Lossless1BitResult {
  const blackIs1 = opts.blackIs1 !== false;
  const g4 = encodeCcittG4(bitmap, width, height, {
    blackIs1,
    endOfBlock: opts.endOfBlock ?? true,
  });
  const flate = encodePacked1BitFlate(bitmap, width, height, { blackIs1 });

  if (flate.byteLength < g4.byteLength) {
    return { filter: 'FlateDecode', bytes: flate, blackIs1 };
  }
  return { filter: 'CCITTFaxDecode', bytes: g4, blackIs1 };
}
