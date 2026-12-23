import { PDFDocument } from '@cantoo/pdf-lib';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { MozJpegCodec, initJpegDecode, initJpegEncode } from '../../codecs/jpeg';
import { initResize, resizePixels } from '../../codecs/resize';
import { loadWasmBytes, loadWasmModule } from '../../codecs/__tests__/load-wasm';
import type { PixelBuffer } from '../../types/codecs';
import type { PdfImageCodecOps } from '../../types/pdf';
import * as allocator from '../allocator';
import { buildPdfFromImages } from '../imagesToPdf';

function makePhotoRgba(w: number, h: number, seed: number): PixelBuffer {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const n = ((x * (53 + seed * 17) + y * (97 + seed * 13) + (x ^ y) * 29) * 19) & 127;
      data[i] = Math.min(255, Math.round((x / w) * 180) + n);
      data[i + 1] = Math.min(255, Math.round((y / h) * 170) + ((n * 3) >> 2));
      data[i + 2] = Math.min(255, 40 + ((x * 3 + y * 5 + seed * 31) % 140) + (n >> 1));
      data[i + 3] = 255;
    }
  }
  return { data, width: w, height: h, colorSpace: 'srgb' };
}

function makeRealCodecs(): PdfImageCodecOps {
  const jpeg = new MozJpegCodec();
  return {
    decodeImage: async (format, bytes, opts) => {
      if (format !== 'jpeg') throw new Error(`Unsupported test decode ${format}`);
      return jpeg.decode(bytes, {
        allowCanvas: false,
        maxInputPixels: opts?.maxInputPixels ?? 64_000_000,
      });
    },
    encodeImage: (pixels, opts) => jpeg.encode(pixels, opts),
    resize: (pixels, width, height, opts) => resizePixels(pixels, width, height, opts),
    getMetric: async () => null,
  };
}

let sampleJpg1: Uint8Array;
let sampleJpg2: Uint8Array;
let smallJpg: Uint8Array;

beforeAll(async () => {
  await Promise.all([
    initJpegDecode(loadWasmModule('node_modules/@jsquash/jpeg/codec/dec/mozjpeg_dec.wasm')),
    initJpegEncode(loadWasmModule('node_modules/@jsquash/jpeg/codec/enc/mozjpeg_enc.wasm')),
    initResize(loadWasmBytes('node_modules/@jsquash/resize/lib/resize/pkg/squoosh_resize_bg.wasm')),
  ]);

  const jpeg = new MozJpegCodec();
  const [enc1, enc2, encSmall] = await Promise.all([
    jpeg.encode(makePhotoRgba(480, 320, 1), {
      format: 'jpeg',
      quality: 96,
      chroma: '4:4:4',
      progressive: false,
    }),
    jpeg.encode(makePhotoRgba(360, 480, 2), {
      format: 'jpeg',
      quality: 96,
      chroma: '4:4:4',
      progressive: false,
    }),
    jpeg.encode(makePhotoRgba(120, 80, 3), {
      format: 'jpeg',
      quality: 90,
      chroma: '4:2:0',
      progressive: false,
    }),
  ]);
  sampleJpg1 = enc1.bytes;
  sampleJpg2 = enc2.bytes;
  smallJpg = encSmall.bytes;
});

describe('buildPdfFromImages', () => {
  it('meets target bytes using allocateImageBudget and never upscales', async () => {
    const allocSpy = vi.spyOn(allocator, 'allocateImageBudget');
    const codecs = makeRealCodecs();
    const rawTotal = sampleJpg1.byteLength + sampleJpg2.byteLength;
    const maxBytes = Math.floor(rawTotal * 0.45);

    try {
      const result = await buildPdfFromImages(
        [
          { bytes: sampleJpg1, filename: 'photo-1.jpg', mime: 'image/jpeg' },
          { bytes: sampleJpg2, filename: 'photo-2.jpg', mime: 'image/jpeg' },
        ],
        { maxBytes, pageSize: 'fit', codecs },
      );

      expect(allocSpy).toHaveBeenCalled();
      expect(result.pageCount).toBe(2);
      expect(result.outputBytes).toBe(result.bytes.byteLength);
      expect(result.metTarget).toBe(true);
      expect(result.outputBytes).toBeLessThanOrEqual(maxBytes);
      expect(result.gapBytes).toBe(0);
      expect(result.allocations).toHaveLength(2);
      expect(result.allocations[0]!.width).toBeLessThanOrEqual(480);
      expect(result.allocations[0]!.height).toBeLessThanOrEqual(320);
      expect(result.allocations[1]!.width).toBeLessThanOrEqual(360);
      expect(result.allocations[1]!.height).toBeLessThanOrEqual(480);

      const doc = await PDFDocument.load(result.bytes);
      expect(doc.getPageCount()).toBe(2);
      const p0 = doc.getPage(0).getSize();
      const p1 = doc.getPage(1).getSize();
      expect(p0.width).toBeCloseTo(480, 1);
      expect(p0.height).toBeCloseTo(320, 1);
      expect(p1.width).toBeCloseTo(360, 1);
      expect(p1.height).toBeCloseTo(480, 1);
    } finally {
      allocSpy.mockRestore();
    }
  });

  it('centers images on A4 pages and keeps originals when budget allows', async () => {
    const codecs = makeRealCodecs();
    const maxBytes = smallJpg.byteLength + 100_000;

    const result = await buildPdfFromImages(
      [{ bytes: smallJpg, filename: 'tiny.jpg', mime: 'image/jpeg' }],
      { maxBytes, pageSize: 'a4', codecs },
    );

    expect(result.metTarget).toBe(true);
    expect(result.outputBytes).toBeLessThanOrEqual(maxBytes);
    expect(result.allocations[0]!.isOriginal).toBe(true);
    expect(result.allocations[0]!.optionId).toBe('keep-original');
    expect(result.allocations[0]!.width).toBe(120);
    expect(result.allocations[0]!.height).toBe(80);

    const doc = await PDFDocument.load(result.bytes);
    expect(doc.getPageCount()).toBe(1);
    const size = doc.getPage(0).getSize();
    expect(size.width).toBeCloseTo(595.28, 1);
    expect(size.height).toBeCloseTo(841.89, 1);
  });

  it('reports metTarget false and explicit gapBytes when target is impossible', async () => {
    const codecs = makeRealCodecs();
    const tinyLimit = 500;

    const result = await buildPdfFromImages(
      [{ bytes: sampleJpg1, filename: 'big.jpg', mime: 'image/jpeg' }],
      { maxBytes: tinyLimit, pageSize: 'fit', codecs },
    );

    expect(result.metTarget).toBe(false);
    expect(result.outputBytes).toBeGreaterThan(tinyLimit);
    expect(result.gapBytes).toBe(result.outputBytes - tinyLimit);
  });
});
