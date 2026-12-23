import { describe, expect, it } from 'vitest';
import { concatUint8, scanJpegSegments, scanPngChunks, scanWebpChunks, writeU16BE, writeU32BE, writeU32LE } from '../bin.ts';
import {
  buildMinimalOrientationApp1,
  buildPngChunk,
  crc32,
  padJpegWithCom,
  parseDpi,
  parseExifOrientation,
  stripMetadata,
  writeDpiHeader,
} from '../metadata.ts';

function makeExifApp1(opts: {
  orientation: number;
  littleEndian: boolean;
  dpi?: { x: number; y: number; unit: 2 | 3 };
  extraGps?: boolean;
}): Uint8Array {
  const le = opts.littleEndian;
  const write16 = (buf: Uint8Array, off: number, val: number) => {
    if (le) {
      buf[off] = val & 0xff;
      buf[off + 1] = (val >>> 8) & 0xff;
    } else {
      buf[off] = (val >>> 8) & 0xff;
      buf[off + 1] = val & 0xff;
    }
  };
  const write32 = (buf: Uint8Array, off: number, val: number) => {
    if (le) {
      writeU32LE(buf, off, val);
    } else {
      writeU32BE(buf, off, val);
    }
  };

  const entryCount = opts.dpi ? 4 : 1;
  const afterIfd = 8 + 2 + entryCount * 12 + 4;
  const tiffLen = afterIfd + (opts.dpi ? 16 : 0) + (opts.extraGps ? 16 : 0);
  const tiff = new Uint8Array(tiffLen);
  tiff[0] = le ? 0x49 : 0x4d;
  tiff[1] = le ? 0x49 : 0x4d;
  write16(tiff, 2, 42);
  write32(tiff, 4, 8);
  write16(tiff, 8, entryCount);

  let pos = 10;
  write16(tiff, pos, 0x0112); // Orientation
  write16(tiff, pos + 2, 3);
  write32(tiff, pos + 4, 1);
  write16(tiff, pos + 8, opts.orientation);
  pos += 12;

  if (opts.dpi) {
    const xOff = afterIfd;
    const yOff = afterIfd + 8;
    write16(tiff, pos, 0x011a);
    write16(tiff, pos + 2, 5);
    write32(tiff, pos + 4, 1);
    write32(tiff, pos + 8, xOff);
    pos += 12;

    write16(tiff, pos, 0x011b);
    write16(tiff, pos + 2, 5);
    write32(tiff, pos + 4, 1);
    write32(tiff, pos + 8, yOff);
    pos += 12;

    write16(tiff, pos, 0x0128);
    write16(tiff, pos + 2, 3);
    write32(tiff, pos + 4, 1);
    write16(tiff, pos + 8, opts.dpi.unit);

    write32(tiff, xOff, opts.dpi.x);
    write32(tiff, xOff + 4, 1);
    write32(tiff, yOff, opts.dpi.y);
    write32(tiff, yOff + 4, 1);
  }

  if (opts.extraGps) {
    tiff.set(new TextEncoder().encode('GPS-SECRET-DATA!'), tiffLen - 16);
  }

  const header = new Uint8Array(10);
  header[0] = 0xff;
  header[1] = 0xe1;
  writeU16BE(header, 2, 8 + tiff.length);
  header.set([0x45, 0x78, 0x69, 0x66, 0x00, 0x00], 4);
  return concatUint8([header, tiff]);
}

function makeSimpleJpeg(segments: Uint8Array[], scanBytes = 32): Uint8Array {
  const sof = new Uint8Array([
    0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x10, 0x00, 0x10, 0x03,
    0x01, 0x11, 0x00, 0x02, 0x11, 0x00, 0x03, 0x11, 0x00,
  ]);
  const sos = new Uint8Array([0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00]);
  return concatUint8([
    new Uint8Array([0xff, 0xd8]),
    ...segments,
    sof,
    sos,
    new Uint8Array(scanBytes).fill(0x22),
    new Uint8Array([0xff, 0xd9]),
  ]);
}

function makeSimplePng(extraChunks: Uint8Array[]): Uint8Array {
  const sig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = new Uint8Array(13);
  writeU32BE(ihdr, 0, 10);
  writeU32BE(ihdr, 4, 10);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return concatUint8([
    sig,
    buildPngChunk('IHDR', ihdr),
    ...extraChunks,
    buildPngChunk('IDAT', new Uint8Array([1, 2, 3, 4])),
    buildPngChunk('IEND', new Uint8Array(0)),
  ]);
}

describe('metadata', () => {
  it('computes standard IEEE CRC-32', () => {
    const check = crc32(new TextEncoder().encode('123456789'));
    expect(check).toBe(0xcbf43926);
  });

  it('parses EXIF orientation in both little-endian and big-endian TIFF and rejects hostile offsets', () => {
    for (const le of [true, false]) {
      for (let o = 1; o <= 8; o++) {
        const jpeg = makeSimpleJpeg([makeExifApp1({ orientation: o, littleEndian: le })]);
        expect(parseExifOrientation(jpeg, 'jpeg')).toBe(o);
      }
    }

    const hostile = new Uint8Array([
      0xff, 0xd8, 0xff, 0xe1, 0x00, 0x18,
      0x45, 0x78, 0x69, 0x66, 0x00, 0x00,
      0x49, 0x49, 0x2a, 0x00,
      0xff, 0xff, 0xff, 0xff, // hostile IFD0 offset
      0xff, 0xff, 0x00, 0x00,
      0xff, 0x00, 0x00, 0x00,
      0xff, 0xda, 0x00, 0x02, 0xff, 0xd9,
    ]);
    expect(parseExifOrientation(hostile, 'jpeg')).toBe(1);
  });

  it('parses and writes DPI headers for JPEG and PNG', () => {
    const jpegWithExifDpi = makeSimpleJpeg([
      makeExifApp1({ orientation: 1, littleEndian: true, dpi: { x: 200, y: 200, unit: 2 } }),
    ]);
    expect(parseDpi(jpegWithExifDpi, 'jpeg')).toEqual({ x: 200, y: 200 });

    const jpegCmDpi = makeSimpleJpeg([
      makeExifApp1({ orientation: 1, littleEndian: false, dpi: { x: 100, y: 100, unit: 3 } }),
    ]);
    expect(parseDpi(jpegCmDpi, 'jpeg')).toEqual({ x: 254, y: 254 });

    const plainJpeg = makeSimpleJpeg([]);
    const withDpi = writeDpiHeader(plainJpeg, 300, 'jpeg');
    expect(parseDpi(withDpi, 'jpeg')).toEqual({ x: 300, y: 300 });
    const updatedDpi = writeDpiHeader(withDpi, 200, 'jpeg');
    expect(parseDpi(updatedDpi, 'jpeg')).toEqual({ x: 200, y: 200 });

    const plainPng = makeSimplePng([]);
    const pngWithDpi = writeDpiHeader(plainPng, 200, 'png');
    expect(parseDpi(pngWithDpi, 'png')).toEqual({ x: 200, y: 200 });
    // Verify CRC of written pHYs chunk
    const chunks = scanPngChunks(pngWithDpi).chunks;
    const phys = chunks.find((c) => c.type === 'pHYs');
    expect(phys).toBeDefined();
    const expectedCrc = crc32(pngWithDpi, phys!.offset + 4, phys!.dataOffset + phys!.length);
    const storedCrc =
      (((pngWithDpi[phys!.endOffset - 4] ?? 0) << 24) |
        ((pngWithDpi[phys!.endOffset - 3] ?? 0) << 16) |
        ((pngWithDpi[phys!.endOffset - 2] ?? 0) << 8) |
        (pngWithDpi[phys!.endOffset - 1] ?? 0)) >>>
      0;
    expect(storedCrc).toBe(expectedCrc);
  });

  it('losslessly strips JPEG metadata while preserving orientation and optional ICC', () => {
    const iccApp2 = concatUint8([
      new Uint8Array([0xff, 0xe2, 0x00, 0x14]),
      new TextEncoder().encode('ICC_PROFILE\0\x01\x01ABCD'),
    ]);
    const app13 = new Uint8Array([0xff, 0xed, 0x00, 0x06, 1, 2, 3, 4]);
    const com = new Uint8Array([0xff, 0xfe, 0x00, 0x06, 0x41, 0x42, 0x43, 0x44]);
    const jpeg = makeSimpleJpeg([
      makeExifApp1({ orientation: 6, littleEndian: true, extraGps: true }),
      iccApp2,
      app13,
      com,
    ]);

    const stripped = stripMetadata(jpeg, { keepOrientation: true, keepIcc: true });
    expect(new TextDecoder().decode(stripped)).not.toContain('GPS-SECRET-DATA!');
    expect(parseExifOrientation(stripped, 'jpeg')).toBe(6);
    const segs = scanJpegSegments(stripped).segments;
    expect(segs.some((s) => s.marker === 0xe2)).toBe(true);
    expect(segs.some((s) => s.marker === 0xed)).toBe(false);
    expect(segs.some((s) => s.marker === 0xfe)).toBe(false);
    // Minimal orientation-only APP1 is exactly 36 bytes
    expect(buildMinimalOrientationApp1(6).length).toBe(36);

    const stripIccToo = stripMetadata(jpeg, { keepOrientation: false, keepIcc: false });
    const segs2 = scanJpegSegments(stripIccToo).segments;
    expect(segs2.some((s) => s.marker === 0xe1)).toBe(false);
    expect(segs2.some((s) => s.marker === 0xe2)).toBe(false);
  });

  it('losslessly strips PNG text/eXIf/tIME chunks and keeps color/pHYs chunks', () => {
    const png = makeSimplePng([
      buildPngChunk('tEXt', new TextEncoder().encode('Author\0Alice')),
      buildPngChunk('iTXt', new TextEncoder().encode('Comment\0\0\0\0\0Hi')),
      buildPngChunk('zTXt', new Uint8Array([65, 0, 0, 1])),
      buildPngChunk('eXIf', new Uint8Array([1, 2, 3, 4])),
      buildPngChunk('tIME', new Uint8Array(7)),
      buildPngChunk('sRGB', new Uint8Array([0])),
      buildPngChunk('iCCP', new Uint8Array([80, 0, 0, 1])),
    ]);
    const stripped = stripMetadata(png, { keepIcc: true });
    const types = scanPngChunks(stripped).chunks.map((c) => c.type);
    expect(types).toEqual(['IHDR', 'sRGB', 'iCCP', 'IDAT', 'IEND']);

    const strippedNoIcc = stripMetadata(png, { keepIcc: false });
    const types2 = scanPngChunks(strippedNoIcc).chunks.map((c) => c.type);
    expect(types2).toEqual(['IHDR', 'sRGB', 'IDAT', 'IEND']);
  });

  it('strips WebP EXIF and XMP chunks and updates VP8X flags and RIFF size', () => {
    const makeChunk = (t: string, d: Uint8Array) => {
      const h = new Uint8Array(8);
      for (let i = 0; i < 4; i++) h[i] = t.charCodeAt(i);
      writeU32LE(h, 4, d.length);
      return (d.length & 1) === 1 ? concatUint8([h, d, new Uint8Array([0])]) : concatUint8([h, d]);
    };
    const vp8x = new Uint8Array(10);
    vp8x[0] = 0x20 | 0x08 | 0x04 | 0x10; // ICCP + EXIF + XMP + Alpha
    const body = concatUint8([
      makeChunk('VP8X', vp8x),
      makeChunk('ICCP', new Uint8Array(16)),
      makeChunk('VP8 ', new Uint8Array(11)), // odd length!
      makeChunk('EXIF', new Uint8Array(10)),
      makeChunk('XMP ', new Uint8Array(12)),
    ]);
    const hdr = new Uint8Array(12);
    hdr.set([0x52, 0x49, 0x46, 0x46], 0);
    writeU32LE(hdr, 4, 4 + body.length);
    hdr.set([0x57, 0x45, 0x42, 0x50], 8);
    const webp = concatUint8([hdr, body]);

    const out = stripMetadata(webp, { keepIcc: true });
    const scan = scanWebpChunks(out);
    expect(scan.riffSize).toBe(out.length - 8);
    expect(scan.chunks.map((c) => c.type)).toEqual(['VP8X', 'ICCP', 'VP8 ']);
    expect(out[scan.chunks[0]!.dataOffset]).toBe(0x20 | 0x10);
  });

  it('pads JPEG with legal COM segments strictly before SOS and handles deficits 1..3 & multi-chunk splits', () => {
    // Include fake FF DA inside APP1 payload to prove marker walker doesn't get fooled
    const fakeSosApp1 = new Uint8Array([0xff, 0xe1, 0x00, 0x06, 0xff, 0xda, 0x00, 0x00]);
    const base = makeSimpleJpeg([fakeSosApp1], 40);
    const origSos = scanJpegSegments(base).sosOffset!;

    // Deficit 2 with headroom >= 4 => emits 4-byte 0-payload COM (FF FE 00 02)
    const d2 = padJpegWithCom(base, base.length + 2, base.length + 10);
    expect(d2.paddedBytes).toBe(4);
    expect(d2.segmentCount).toBe(1);
    expect(d2.bytes.length).toBe(base.length + 4);
    expect(d2.bytes[origSos]).toBe(0xff);
    expect(d2.bytes[origSos + 1]).toBe(0xfe);
    expect(d2.bytes[origSos + 2]).toBe(0x00);
    expect(d2.bytes[origSos + 3]).toBe(0x02);
    expect(d2.bytes[d2.bytes.length - 2]).toBe(0xff);
    expect(d2.bytes[d2.bytes.length - 1]).toBe(0xd9);

    // Deficit 2 with headroom < 4 => must NOT exceed maxBytes
    const tight = padJpegWithCom(base, base.length + 2, base.length + 2);
    expect(tight.paddedBytes).toBe(0);
    expect(tight.segmentCount).toBe(0);
    expect(tight.bytes.length).toBe(base.length);

    // Multi-segment pad leaving remainder 2 (65537 + 2 = 65539) => splits into (65533, 6)
    const multi = padJpegWithCom(base, base.length + 65539, base.length + 70000);
    expect(multi.paddedBytes).toBe(65539);
    expect(multi.segmentCount).toBe(2);
    expect(multi.bytes.length).toBe(base.length + 65539);
    const comSegs = scanJpegSegments(multi.bytes).segments.filter((s) => s.marker === 0xfe);
    expect(comSegs.map((s) => s.dataLength + 4)).toEqual([65533, 6]);
    expect(scanJpegSegments(multi.bytes).sosOffset).toBe(origSos + 65539);
  });
});
