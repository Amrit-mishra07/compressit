import { describe, expect, it } from 'vitest';
import { concatUint8, writeU16BE, writeU32BE, writeU32LE } from '../bin.ts';
import { detectFormat, hasPdfDigitalSignature, inspectMagicAndHeader, parsePdfSummary } from '../magic.ts';
import { buildPngChunk } from '../metadata.ts';

function makeJpeg(opts: {
  width: number;
  height: number;
  sofMarker?: number;
  components?: number;
  adobeTransform?: number;
  extraSegments?: Uint8Array[];
  includeEoi?: boolean;
  scanPayloadBytes?: number;
}): Uint8Array {
  const parts: Uint8Array[] = [new Uint8Array([0xff, 0xd8])];
  if (opts.extraSegments) parts.push(...opts.extraSegments);
  if (opts.adobeTransform !== undefined) {
    const app14 = new Uint8Array(16);
    app14[0] = 0xff;
    app14[1] = 0xee;
    writeU16BE(app14, 2, 14);
    app14.set([0x41, 0x64, 0x6f, 0x62, 0x65], 4); // "Adobe"
    app14[15] = opts.adobeTransform;
    parts.push(app14);
  }
  const components = opts.components ?? 3;
  const sofLen = 8 + components * 3;
  const sof = new Uint8Array(2 + sofLen);
  sof[0] = 0xff;
  sof[1] = opts.sofMarker ?? 0xc0;
  writeU16BE(sof, 2, sofLen);
  sof[4] = 8; // precision
  writeU16BE(sof, 5, opts.height);
  writeU16BE(sof, 7, opts.width);
  sof[9] = components;
  parts.push(sof);

  const sos = new Uint8Array([0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00]);
  parts.push(sos);
  parts.push(new Uint8Array(opts.scanPayloadBytes ?? 16).fill(0x11));
  if (opts.includeEoi !== false) {
    parts.push(new Uint8Array([0xff, 0xd9]));
  }
  return concatUint8(parts);
}

function makePng(opts: {
  width: number;
  height: number;
  bitDepth?: number;
  colorType?: number;
  extraChunksBeforeIdat?: Uint8Array[];
  includeIend?: boolean;
}): Uint8Array {
  const sig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = new Uint8Array(13);
  writeU32BE(ihdr, 0, opts.width);
  writeU32BE(ihdr, 4, opts.height);
  ihdr[8] = opts.bitDepth ?? 8;
  ihdr[9] = opts.colorType ?? 2; // RGB
  const parts: Uint8Array[] = [sig, buildPngChunk('IHDR', ihdr)];
  if (opts.extraChunksBeforeIdat) parts.push(...opts.extraChunksBeforeIdat);
  parts.push(buildPngChunk('IDAT', new Uint8Array([0x78, 0x9c, 0x03, 0x00, 0x00, 0x00, 0x00, 0x01])));
  if (opts.includeIend !== false) {
    parts.push(buildPngChunk('IEND', new Uint8Array(0)));
  }
  return concatUint8(parts);
}

function makeWebpChunk(type: string, data: Uint8Array): Uint8Array {
  const hdr = new Uint8Array(8);
  for (let i = 0; i < 4; i++) hdr[i] = type.charCodeAt(i);
  writeU32LE(hdr, 4, data.length);
  if ((data.length & 1) === 1) {
    return concatUint8([hdr, data, new Uint8Array([0])]);
  }
  return concatUint8([hdr, data]);
}

function makeWebp(chunks: Uint8Array[]): Uint8Array {
  const body = concatUint8(chunks);
  const hdr = new Uint8Array(12);
  hdr.set([0x52, 0x49, 0x46, 0x46], 0);
  writeU32LE(hdr, 4, 4 + body.length);
  hdr.set([0x57, 0x45, 0x42, 0x50], 8);
  return concatUint8([hdr, body]);
}

function makeBox(type: string, payload: Uint8Array): Uint8Array {
  const out = new Uint8Array(8 + payload.length);
  writeU32BE(out, 0, out.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(payload, 8);
  return out;
}

describe('magic', () => {
  it('detects zero-byte and unknown files', () => {
    const empty = inspectMagicAndHeader(new Uint8Array(0));
    expect(empty.isZeroByte).toBe(true);
    expect(empty.format).toBe('unknown');

    const junk = inspectMagicAndHeader(new TextEncoder().encode('hello world'));
    expect(junk.format).toBe('unknown');
    expect(junk.isZeroByte).toBe(false);
  });

  it('parses JPEG baseline, progressive, CMYK, Adobe APP14, and truncation', () => {
    const baseline = makeJpeg({ width: 200, height: 230 });
    const bInfo = inspectMagicAndHeader(baseline);
    expect(bInfo.format).toBe('jpeg');
    expect(bInfo.width).toBe(200);
    expect(bInfo.height).toBe(230);
    expect(bInfo.isProgressive).toBe(false);
    expect(bInfo.isCmyk).toBe(false);
    expect(bInfo.isTruncated).toBe(false);
    expect(bInfo.isCorrupt).toBe(false);

    const prog = inspectMagicAndHeader(makeJpeg({ width: 640, height: 480, sofMarker: 0xc2 }));
    expect(prog.isProgressive).toBe(true);

    const cmyk = inspectMagicAndHeader(makeJpeg({ width: 100, height: 100, components: 4 }));
    expect(cmyk.isCmyk).toBe(true);

    const ycck = inspectMagicAndHeader(
      makeJpeg({ width: 100, height: 100, components: 3, adobeTransform: 2 }),
    );
    expect(ycck.isCmyk).toBe(true);

    // Adobe transform=0 with 3 components is RGB, not CMYK
    const adobeRgb = inspectMagicAndHeader(
      makeJpeg({ width: 100, height: 100, components: 3, adobeTransform: 0 }),
    );
    expect(adobeRgb.isCmyk).toBe(false);

    // Truncated JPEG containing fake FF D9 inside APP1 thumbnail must still be flagged truncated
    const fakeThumbApp1 = new Uint8Array([0xff, 0xe1, 0x00, 0x06, 0xff, 0xd9, 0x00, 0x00]);
    const trunc = inspectMagicAndHeader(
      makeJpeg({
        width: 200,
        height: 230,
        extraSegments: [fakeThumbApp1],
        includeEoi: false,
      }),
    );
    expect(trunc.isTruncated).toBe(true);
  });

  it('parses PNG, APNG, 16-bit PNG, transparency, and truncated PNG', () => {
    const png16 = inspectMagicAndHeader(
      makePng({
        width: 300,
        height: 200,
        bitDepth: 16,
        colorType: 6,
      }),
    );
    expect(png16.format).toBe('png');
    expect(png16.width).toBe(300);
    expect(png16.height).toBe(200);
    expect(png16.bitDepth).toBe(16);
    expect(png16.hasTransparency).toBe(true);
    expect(png16.isTruncated).toBe(false);

    const trns = inspectMagicAndHeader(
      makePng({
        width: 64,
        height: 64,
        colorType: 3,
        extraChunksBeforeIdat: [buildPngChunk('tRNS', new Uint8Array([0]))],
      }),
    );
    expect(trns.hasTransparency).toBe(true);

    const apng = inspectMagicAndHeader(
      makePng({
        width: 64,
        height: 64,
        extraChunksBeforeIdat: [buildPngChunk('acTL', new Uint8Array(8))],
      }),
    );
    expect(apng.format).toBe('apng');
    expect(apng.isAnimated).toBe(true);

    const trunc = inspectMagicAndHeader(makePng({ width: 64, height: 64, includeIend: false }));
    expect(trunc.isTruncated).toBe(true);
  });

  it('parses WebP VP8X, VP8L, animated WebP, and alpha', () => {
    const vp8xData = new Uint8Array(10);
    vp8xData[0] = 0x10; // alpha flag
    // width = 400 => 399 (0x018F), height = 300 => 299 (0x012B)
    vp8xData[4] = 0x8f;
    vp8xData[5] = 0x01;
    vp8xData[7] = 0x2b;
    vp8xData[8] = 0x01;
    const webp = inspectMagicAndHeader(
      makeWebp([makeWebpChunk('VP8X', vp8xData), makeWebpChunk('VP8 ', new Uint8Array(12))]),
    );
    expect(webp.format).toBe('webp');
    expect(webp.width).toBe(400);
    expect(webp.height).toBe(300);
    expect(webp.hasTransparency).toBe(true);
    expect(webp.isAnimated).toBe(false);

    const vp8xAnim = vp8xData.slice();
    vp8xAnim[0] = 0x02;
    const webpAnim = inspectMagicAndHeader(
      makeWebp([makeWebpChunk('VP8X', vp8xAnim), makeWebpChunk('ANIM', new Uint8Array(6))]),
    );
    expect(webpAnim.format).toBe('webp-anim');
    expect(webpAnim.isAnimated).toBe(true);

    const vp8l = new Uint8Array(5);
    vp8l[0] = 0x2f;
    // width = 128 (127), height = 64 (63), alpha = 1
    writeU32LE(vp8l, 1, 127 | (63 << 14) | (1 << 28));
    const webpLossless = inspectMagicAndHeader(makeWebp([makeWebpChunk('VP8L', vp8l)]));
    expect(webpLossless.format).toBe('webp');
    expect(webpLossless.width).toBe(128);
    expect(webpLossless.height).toBe(64);
    expect(webpLossless.hasTransparency).toBe(true);
  });

  it('parses HEIC, GIF, BMP, TIFF, and PDF headers', () => {
    const ispePayload = new Uint8Array(12);
    writeU32BE(ispePayload, 4, 4032);
    writeU32BE(ispePayload, 8, 3024);
    const metaPayload = concatUint8([
      new Uint8Array(4), // version + flags
      makeBox('iprp', makeBox('ipco', makeBox('ispe', ispePayload))),
    ]);
    const ftyp = makeBox(
      'ftyp',
      new TextEncoder().encode('heic\x00\x00\x00\x00mif1heic'),
    );
    const heic = inspectMagicAndHeader(concatUint8([ftyp, makeBox('meta', metaPayload)]));
    expect(heic.format).toBe('heic');
    expect(heic.width).toBe(4032);
    expect(heic.height).toBe(3024);

    // GIF
    const gif = new Uint8Array(10);
    gif.set(new TextEncoder().encode('GIF89a'), 0);
    gif[6] = 120;
    gif[8] = 90;
    const gifInfo = inspectMagicAndHeader(gif);
    expect(gifInfo.format).toBe('gif');
    expect(gifInfo.width).toBe(120);
    expect(gifInfo.height).toBe(90);

    // BMP
    const bmp = new Uint8Array(54);
    bmp[0] = 0x42;
    bmp[1] = 0x4d;
    writeU32LE(bmp, 14, 40);
    writeU32LE(bmp, 18, 320);
    writeU32LE(bmp, 22, 240);
    const bmpInfo = inspectMagicAndHeader(bmp);
    expect(bmpInfo.format).toBe('bmp');
    expect(bmpInfo.width).toBe(320);
    expect(bmpInfo.height).toBe(240);

    // TIFF little-endian
    const tiff = new Uint8Array(40);
    tiff.set([0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00], 0);
    tiff[8] = 2; // 2 entries
    tiff[10] = 0x00; tiff[11] = 0x01; // ImageWidth
    tiff[12] = 0x03; tiff[14] = 0x01; // SHORT, count 1
    tiff[18] = 0x90; tiff[19] = 0x01; // 400
    tiff[22] = 0x01; tiff[23] = 0x01; // ImageLength
    tiff[24] = 0x03; tiff[26] = 0x01;
    tiff[30] = 0x2c; tiff[31] = 0x01; // 300
    const tiffInfo = inspectMagicAndHeader(tiff);
    expect(tiffInfo.format).toBe('tiff');
    expect(tiffInfo.width).toBe(400);
    expect(tiffInfo.height).toBe(300);

    // PDF
    const pdfBytes = new TextEncoder().encode(
      '%PDF-1.7\n1 0 obj << /Type /Pages /Count 2 >> endobj\n' +
        '2 0 obj << /Type /Page >> endobj\n' +
        '3 0 obj << /Type /Page >> endobj\n' +
        '4 0 obj << /Type /Sig /ByteRange [0 10 20 30] >> endobj\n' +
        'trailer << /Encrypt 5 0 R >>',
    );
    expect(detectFormat(pdfBytes)).toBe('pdf');
    const summary = parsePdfSummary(pdfBytes);
    expect(summary.pdfVersion).toBe('1.7');
    expect(summary.encrypted).toBe(true);
    expect(summary.estimatedPages).toBe(2);
    expect(hasPdfDigitalSignature(pdfBytes)).toBe(true);
  });

  it('flags header bombs while allowing real 48 MP and 50 MP JPEGs', () => {
    const mp48 = inspectMagicAndHeader(
      makeJpeg({ width: 8000, height: 6000, scanPayloadBytes: 200_000 }),
    );
    expect(mp48.exceedsInputCap).toBe(false);
    expect(mp48.isCompressionBomb).toBe(false);

    const mp50 = inspectMagicAndHeader(
      makeJpeg({ width: 8160, height: 6144, scanPayloadBytes: 250_000 }),
    );
    expect(mp50.exceedsInputCap).toBe(false);
    expect(mp50.isCompressionBomb).toBe(false);

    const overPixels = inspectMagicAndHeader(
      makeJpeg({ width: 9000, height: 8000, scanPayloadBytes: 200_000 }),
    );
    expect(overPixels.exceedsInputCap).toBe(true);

    const overSide = inspectMagicAndHeader(
      makeJpeg({ width: 20000, height: 1000, scanPayloadBytes: 200_000 }),
    );
    expect(overSide.exceedsInputCap).toBe(true);

    const jpegRatioBomb = inspectMagicAndHeader(
      makeJpeg({ width: 4000, height: 4000, scanPayloadBytes: 100 }),
    );
    expect(jpegRatioBomb.exceedsInputCap).toBe(true);
    expect(jpegRatioBomb.isCompressionBomb).toBe(true);

    const pngBomb = inspectMagicAndHeader(makePng({ width: 6000, height: 6000 }));
    expect(pngBomb.exceedsInputCap).toBe(true);
    expect(pngBomb.isCompressionBomb).toBe(true);
  });
});
