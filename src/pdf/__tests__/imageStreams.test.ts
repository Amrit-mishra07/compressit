import { PDFDocument, PDFName, PDFNumber, PDFRawStream } from '@cantoo/pdf-lib';
import { zlibSync } from 'fflate';
import { beforeAll, describe, expect, it } from 'vitest';
import { MozJpegCodec, initJpegEncode } from '../../codecs/jpeg';
import { loadWasmModule } from '../../codecs/__tests__/load-wasm';
import type { PixelBuffer } from '../../types/codecs';
import {
  applyReplacedImageStream,
  collectImageGroups,
  compositeRgbaOverWhite,
  computeCanonicalStreamHash,
  decodeFlateImageRaw,
  encodeFlateImage,
  inflateWithLimit,
  parseJpegSofComponents,
  reversePngPredictor,
  reverseTiffPredictor2,
} from '../imageStreams';

function makeGradientRgba(w: number, h: number): PixelBuffer {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      data[i] = (x * 17) & 255;
      data[i + 1] = (y * 23) & 255;
      data[i + 2] = ((x + y) * 11) & 255;
      data[i + 3] = 255;
    }
  }
  return { data, width: w, height: h, colorSpace: 'srgb' };
}

function registerImage(
  doc: PDFDocument,
  extra: Record<string, unknown>,
  rawBytes: Uint8Array,
) {
  const dict = doc.context.obj({
    Type: 'XObject',
    Subtype: 'Image',
    ...extra,
  });
  const stream = PDFRawStream.of(dict, rawBytes);
  return { ref: doc.context.register(stream), stream };
}

beforeAll(async () => {
  await initJpegEncode(loadWasmModule('node_modules/@jsquash/jpeg/codec/enc/mozjpeg_enc.wasm'));
});

describe('imageStreams', () => {
  it('enforces zlib-bomb output limit in inflateWithLimit', () => {
    const valid = zlibSync(new Uint8Array(256).fill(42), { level: 9 });
    const inflated = inflateWithLimit(valid, 256);
    expect(inflated.length).toBe(256);
    expect(inflated[0]).toBe(42);

    const bomb = zlibSync(new Uint8Array(2_000_000).fill(65), { level: 9 });
    expect(bomb.length).toBeLessThan(10_000);
    expect(() => inflateWithLimit(bomb, 4096)).toThrow(/safety limit/i);
  });

  it('reverses TIFF Predictor 2 and PNG Predictors (filters 0..4) accurately', () => {
    const w = 6;
    const h = 5;
    const comp = 3;
    const rowBytes = w * comp;
    const expected = new Uint8Array(w * h * comp);
    for (let i = 0; i < expected.length; i++) {
      expected[i] = (i * 37 + (i % 7) * 13) & 255;
    }

    // Encode TIFF Predictor 2
    const tiff = new Uint8Array(expected.length);
    for (let y = 0; y < h; y++) {
      const r = y * rowBytes;
      for (let x = 0; x < rowBytes; x++) {
        const cur = expected[r + x]!;
        const left = x >= comp ? expected[r + x - comp]! : 0;
        tiff[r + x] = (cur - left) & 0xff;
      }
    }
    expect(Array.from(reverseTiffPredictor2(tiff, w, h, comp))).toEqual(Array.from(expected));

    // Encode PNG with filter 0, 1, 2, 3, 4 on rows 0..4
    const pngRows = new Uint8Array(h * (rowBytes + 1));
    const paeth = (a: number, b: number, c: number) => {
      const p = a + b - c;
      const pa = Math.abs(p - a);
      const pb = Math.abs(p - b);
      const pc = Math.abs(p - c);
      if (pa <= pb && pa <= pc) return a;
      return pb <= pc ? b : c;
    };
    for (let y = 0; y < h; y++) {
      const filter = y % 5;
      const src = y * rowBytes;
      const dst = y * (rowBytes + 1);
      pngRows[dst] = filter;
      for (let x = 0; x < rowBytes; x++) {
        const cur = expected[src + x]!;
        const left = x >= comp ? expected[src + x - comp]! : 0;
        const up = y > 0 ? expected[(y - 1) * rowBytes + x]! : 0;
        const upLeft = x >= comp && y > 0 ? expected[(y - 1) * rowBytes + x - comp]! : 0;
        let pred = 0;
        if (filter === 1) pred = left;
        else if (filter === 2) pred = up;
        else if (filter === 3) pred = (left + up) >> 1;
        else if (filter === 4) pred = paeth(left, up, upLeft);
        pngRows[dst + 1 + x] = (cur - pred) & 0xff;
      }
    }
    expect(Array.from(reversePngPredictor(pngRows, w, h, comp))).toEqual(Array.from(expected));

    // Round-trip encodeFlateImage via decodeFlateImageRaw
    const encoded = encodeFlateImage(expected, w, h, 3);
    const decoded = encoded.decodeParms
      ? reversePngPredictor(inflateWithLimit(encoded.bytes, pngRows.length), w, h, 3)
      : inflateWithLimit(encoded.bytes, expected.length);
    expect(Array.from(decoded)).toEqual(Array.from(expected));
  });

  it('parses JPEG SOF component counts accurately for gray and RGB MozJPEG output', async () => {
    const codec = new MozJpegCodec();
    const px = makeGradientRgba(16, 16);
    const gray = await codec.encode(px, {
      format: 'jpeg',
      quality: 80,
      chroma: '4:2:0',
      progressive: false,
      grayscale: true,
    });
    const rgb = await codec.encode(px, {
      format: 'jpeg',
      quality: 80,
      chroma: '4:2:0',
      progressive: false,
      grayscale: false,
    });
    expect(parseJpegSofComponents(gray.bytes)).toBe(1);
    expect(parseJpegSofComponents(rgb.bytes)).toBe(3);
    expect(parseJpegSofComponents(new Uint8Array([1, 2, 3]))).toBeNull();
  });

  it('applies strict allowlist for compressible image XObjects', async () => {
    const doc = await PDFDocument.create();
    const codec = new MozJpegCodec();
    const rgbJpg = (
      await codec.encode(makeGradientRgba(8, 8), {
        format: 'jpeg',
        quality: 80,
        chroma: '4:2:0',
        progressive: false,
      })
    ).bytes;
    const grayJpg = (
      await codec.encode(makeGradientRgba(8, 8), {
        format: 'jpeg',
        quality: 80,
        chroma: '4:2:0',
        progressive: false,
        grayscale: true,
      })
    ).bytes;
    const rawRgb = zlibSync(new Uint8Array(8 * 8 * 3).fill(120));

    const okRgb = registerImage(doc, { Width: 8, Height: 8, BitsPerComponent: 8, ColorSpace: 'DeviceRGB', Filter: 'DCTDecode' }, rgbJpg);
    const okGrayArr = registerImage(doc, { Width: 8, Height: 8, BitsPerComponent: 8, ColorSpace: ['DeviceGray'], Filter: ['DCTDecode'] }, grayJpg);
    const okDecode = registerImage(doc, { Width: 8, Height: 8, BitsPerComponent: 8, ColorSpace: 'DeviceRGB', Filter: 'FlateDecode', Decode: [0, 1, 0, 1, 0, 1] }, rawRgb);

    const badCmyk = registerImage(doc, { Width: 8, Height: 8, BitsPerComponent: 8, ColorSpace: 'DeviceCMYK', Filter: 'DCTDecode' }, rgbJpg);
    const badBpc = registerImage(doc, { Width: 8, Height: 8, BitsPerComponent: 16, ColorSpace: 'DeviceRGB', Filter: 'FlateDecode' }, rawRgb);
    const badImgMask = registerImage(doc, { Width: 8, Height: 8, BitsPerComponent: 8, ColorSpace: 'DeviceGray', Filter: 'FlateDecode', ImageMask: true }, rawRgb);
    const badKeyMask = registerImage(doc, { Width: 8, Height: 8, BitsPerComponent: 8, ColorSpace: 'DeviceRGB', Filter: 'FlateDecode', Mask: [0, 10, 0, 10, 0, 10] }, rawRgb);
    const badDecode = registerImage(doc, { Width: 8, Height: 8, BitsPerComponent: 8, ColorSpace: 'DeviceGray', Filter: 'FlateDecode', Decode: [1, 0] }, rawRgb);
    const badChain = registerImage(doc, { Width: 8, Height: 8, BitsPerComponent: 8, ColorSpace: 'DeviceRGB', Filter: ['ASCII85Decode', 'FlateDecode'] }, rawRgb);
    const badJpx = registerImage(doc, { Width: 8, Height: 8, BitsPerComponent: 8, ColorSpace: 'DeviceRGB', Filter: 'JPXDecode' }, rawRgb);

    const groups = collectImageGroups(doc);
    const byBaseRef = new Map(groups.map((g) => [g.bases[0]!.refKey, g]));

    expect(byBaseRef.get(okRgb.ref.toString())?.compressible).toBe(true);
    expect(byBaseRef.get(okGrayArr.ref.toString())?.compressible).toBe(true);
    expect(byBaseRef.get(okDecode.ref.toString())?.compressible).toBe(true);

    expect(byBaseRef.get(badCmyk.ref.toString())?.skipReason).toBe('unsupported-color-space');
    expect(byBaseRef.get(badBpc.ref.toString())?.skipReason).toBe('unsupported-bits-per-component');
    expect(byBaseRef.get(badImgMask.ref.toString())?.skipReason).toBe('image-mask');
    expect(byBaseRef.get(badKeyMask.ref.toString())?.skipReason).toBe('color-key-mask');
    expect(byBaseRef.get(badDecode.ref.toString())?.skipReason).toBe('non-identity-decode');
    expect(byBaseRef.get(badChain.ref.toString())?.skipReason).toBe('unsupported-filter');
    expect(byBaseRef.get(badJpx.ref.toString())?.skipReason).toBe('unsupported-filter');

    // Verify decodeFlateImageRaw decodes okDecode cleanly.
    const okDecodeInfo = byBaseRef.get(okDecode.ref.toString())!.bases[0]!;
    expect(decodeFlateImageRaw(okDecodeInfo).length).toBe(8 * 8 * 3);
  });

  it('pairs SMasks via union-find (shared mask, /Matte skip, dimension mismatch skip)', async () => {
    const doc = await PDFDocument.create();
    const rawRgb = zlibSync(new Uint8Array(8 * 8 * 3).fill(100));
    const rawGray = zlibSync(new Uint8Array(8 * 8).fill(128));
    const rawGraySmall = zlibSync(new Uint8Array(4 * 4).fill(128));

    // Shared mask across b1 and b2 -> 1 group with 2 bases, 1 smask
    const sharedMask = registerImage(doc, { Width: 8, Height: 8, BitsPerComponent: 8, ColorSpace: 'DeviceGray', Filter: 'FlateDecode' }, rawGray);
    registerImage(doc, { Width: 8, Height: 8, BitsPerComponent: 8, ColorSpace: 'DeviceRGB', Filter: 'FlateDecode', SMask: sharedMask.ref }, rawRgb);
    registerImage(doc, { Width: 8, Height: 8, BitsPerComponent: 8, ColorSpace: 'DeviceRGB', Filter: 'FlateDecode', SMask: sharedMask.ref }, rawRgb);

    // Matte mask -> skipped
    const matteMask = registerImage(doc, { Width: 8, Height: 8, BitsPerComponent: 8, ColorSpace: 'DeviceGray', Filter: 'FlateDecode', Matte: [1, 1, 1] }, rawGray);
    registerImage(doc, { Width: 8, Height: 8, BitsPerComponent: 8, ColorSpace: 'DeviceRGB', Filter: 'FlateDecode', SMask: matteMask.ref }, rawRgb);

    // Dimension mismatch -> skipped
    const mismatchMask = registerImage(doc, { Width: 4, Height: 4, BitsPerComponent: 8, ColorSpace: 'DeviceGray', Filter: 'FlateDecode' }, rawGraySmall);
    registerImage(doc, { Width: 8, Height: 8, BitsPerComponent: 8, ColorSpace: 'DeviceRGB', Filter: 'FlateDecode', SMask: mismatchMask.ref }, rawRgb);

    const groups = collectImageGroups(doc);
    expect(groups).toHaveLength(3);

    const shared = groups.find((g) => g.smasks[0]?.refKey === sharedMask.ref.toString())!;
    expect(shared.compressible).toBe(true);
    expect(shared.isPaired).toBe(true);
    expect(shared.bases).toHaveLength(2);
    expect(shared.smasks).toHaveLength(1);

    const matte = groups.find((g) => g.smasks[0]?.refKey === matteMask.ref.toString())!;
    expect(matte.compressible).toBe(false);
    expect(matte.skipReason).toBe('smask-matte');

    const mismatch = groups.find((g) => g.smasks[0]?.refKey === mismatchMask.ref.toString())!;
    expect(mismatch.compressible).toBe(false);
    expect(mismatch.skipReason).toBe('smask-dimension-mismatch');
  });

  it('composites RGBA over white accurately', () => {
    const base: PixelBuffer = {
      width: 2,
      height: 1,
      colorSpace: 'srgb',
      data: new Uint8ClampedArray([0, 0, 200, 255, 0, 0, 200, 255]),
    };
    const alpha = new Uint8Array([0, 128]);
    const comp = compositeRgbaOverWhite(base, alpha);
    expect(Array.from(comp.data.subarray(0, 4))).toEqual([255, 255, 255, 255]);
    expect(comp.data[4]).toBe(127);
    expect(comp.data[5]).toBe(127);
    expect(comp.data[6]).toBe(227);
    expect(comp.data[7]).toBe(255);
  });

  it('hashes semantic dict entries + raw bytes so differing metadata never collides', async () => {
    const doc = await PDFDocument.create();
    const raw = new Uint8Array([1, 2, 3, 4, 5]);
    const d1 = doc.context.obj({ Subtype: 'Image', Width: 10, Height: 10, ColorSpace: 'DeviceRGB', Length: 5 });
    const d2 = doc.context.obj({ Subtype: 'Image', Width: 10, Height: 10, ColorSpace: 'DeviceRGB', Length: 999 });
    const dDiffW = doc.context.obj({ Subtype: 'Image', Width: 20, Height: 10, ColorSpace: 'DeviceRGB' });
    const dDiffCs = doc.context.obj({ Subtype: 'Image', Width: 10, Height: 10, ColorSpace: 'DeviceGray' });
    const dDiffSub = doc.context.obj({ Subtype: 'Form', Width: 10, Height: 10, ColorSpace: 'DeviceRGB' });
    const dDiffParms = doc.context.obj({ Subtype: 'Image', Width: 10, Height: 10, ColorSpace: 'DeviceRGB', DecodeParms: { Predictor: 12 } });
    const maskA = doc.context.register(PDFRawStream.of(doc.context.obj({ Subtype: 'Image' }), new Uint8Array([1])));
    const maskB = doc.context.register(PDFRawStream.of(doc.context.obj({ Subtype: 'Image' }), new Uint8Array([1])));
    const dMaskA = doc.context.obj({ Subtype: 'Image', Width: 10, Height: 10, ColorSpace: 'DeviceRGB', SMask: maskA });
    const dMaskB = doc.context.obj({ Subtype: 'Image', Width: 10, Height: 10, ColorSpace: 'DeviceRGB', SMask: maskB });
    const dKeyMask = doc.context.obj({ Subtype: 'Image', Width: 10, Height: 10, ColorSpace: 'DeviceRGB', Mask: [0, 1] });

    const h1 = await computeCanonicalStreamHash(d1, raw, doc.context);
    const h2 = await computeCanonicalStreamHash(d2, raw, doc.context);
    expect(h1).toBe(h2); // /Length ignored

    const others = [dDiffW, dDiffCs, dDiffSub, dDiffParms, dMaskA, dMaskB, dKeyMask];
    const hashes = new Set<string>([h1]);
    for (const d of others) {
      const h = await computeCanonicalStreamHash(d, raw, doc.context);
      expect(hashes.has(h)).toBe(false);
      hashes.add(h);
    }
  });

  it('drops stale /DecodeParms when replacing FlateDecode with DCTDecode', async () => {
    const doc = await PDFDocument.create();
    const { ref, stream } = registerImage(
      doc,
      {
        Width: 4,
        Height: 4,
        BitsPerComponent: 8,
        ColorSpace: 'DeviceRGB',
        Filter: 'FlateDecode',
        DecodeParms: { Predictor: 12, Colors: 3, BitsPerComponent: 8, Columns: 4 },
        Decode: [0, 1, 0, 1, 0, 1],
      },
      new Uint8Array([1, 2, 3]),
    );
    applyReplacedImageStream(doc, {
      ref,
      bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xd9]),
      width: 2,
      height: 2,
      bitsPerComponent: 8,
      colorSpace: 'DeviceGray',
      filter: 'DCTDecode',
    });
    expect(stream.dict.has(PDFName.of('DecodeParms'))).toBe(false);
    expect(stream.dict.has(PDFName.of('Decode'))).toBe(false);
    expect(stream.dict.lookupMaybe(PDFName.of('Filter'), PDFName)?.toString()).toBe('/DCTDecode');
    expect(stream.dict.lookupMaybe(PDFName.of('ColorSpace'), PDFName)?.toString()).toBe('/DeviceGray');
    expect(stream.dict.lookupMaybe(PDFName.of('Width'), PDFNumber)?.asNumber()).toBe(2);
    expect(stream.getContentsSize()).toBe(4);
  });
});
