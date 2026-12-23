import { beforeAll, describe, expect, it } from 'vitest';
import type { PixelBuffer } from '../../types/codecs';
import { loadWasmBytes, loadWasmModule } from './load-wasm';
import {
  CodecError,
  MozJpegCodec,
  PngCodec,
  QuantetteQuantizer,
  Ssimulacra2Metric,
  UpngQuantizer,
  createCodecRegistry,
  encodeIndexedPng,
  initJpegDecode,
  initJpegEncode,
  initQuantetteFromBytes,
  initSsimulacra2FromBytes,
  readPngPaletteSize,
} from '../index';
import { resetQuantetteForTests } from '../quantizer-quantette';
import { resetSsimulacra2ForTests } from '../metric-ssimulacra2';

function makeGradient(width: number, height: number): PixelBuffer {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      data[i] = Math.round((x / Math.max(1, width - 1)) * 255);
      data[i + 1] = Math.round((y / Math.max(1, height - 1)) * 255);
      data[i + 2] = Math.round(((x + y) / Math.max(1, width + height - 2)) * 255);
      data[i + 3] = 255;
    }
  }
  return { data, width, height, colorSpace: 'srgb' };
}

function makeFlatFourColor(width: number, height: number, withAlpha = false): PixelBuffer {
  const palette: [number, number, number, number][] = [
    withAlpha ? [0, 0, 0, 0] : [20, 33, 61, 255],
    [35, 72, 214, 255],
    [15, 122, 85, 255],
    [154, 91, 0, 255],
  ];
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const q = (y < height / 2 ? 0 : 2) + (x < width / 2 ? 0 : 1);
      const color = palette[q]!;
      const i = (y * width + x) * 4;
      data[i] = color[0];
      data[i + 1] = color[1];
      data[i + 2] = color[2];
      data[i + 3] = color[3];
    }
  }
  return { data, width, height, colorSpace: 'srgb' };
}

beforeAll(async () => {
  await Promise.all([
    initJpegDecode(loadWasmModule('node_modules/@jsquash/jpeg/codec/dec/mozjpeg_dec.wasm')),
    initJpegEncode(loadWasmModule('node_modules/@jsquash/jpeg/codec/enc/mozjpeg_enc.wasm')),
  ]);
});

describe('encodeIndexedPng sub-byte packing', () => {
  const png = new PngCodec();

  it.each([2, 4, 16, 256])('encodes and decodes valid PNG for paletteSize=%i', async (paletteSize) => {
    const palette = new Uint8Array(paletteSize * 4);
    for (let i = 0; i < paletteSize; i++) {
      palette[i * 4] = i;
      palette[i * 4 + 1] = 255 - i;
      palette[i * 4 + 2] = (i * 3) & 255;
      palette[i * 4 + 3] = i === 0 ? 0 : 255;
    }
    const w = 16;
    const h = 16;
    const indices = new Uint8Array(w * h);
    for (let i = 0; i < indices.length; i++) indices[i] = i % paletteSize;

    const encoded = encodeIndexedPng(w, h, palette, paletteSize, indices);
    expect(readPngPaletteSize(encoded)).toBe(paletteSize);
    const decoded = await png.decode(encoded, { allowCanvas: false, maxInputPixels: 1_000_000 });
    expect(decoded.pixels.width).toBe(w);
    expect(decoded.pixels.height).toBe(h);
    expect(decoded.hadAlpha).toBe(true);
    expect(decoded.pixels.data[3]).toBe(0);
    expect(decoded.pixels.data[4]).toBe(1);
    expect(decoded.pixels.data[7]).toBe(255);
  });
});

describe('quantizers, ssimulacra2 metric, and registry', () => {
  const png = new PngCodec();
  const jpeg = new MozJpegCodec();

  it('registry hides unavailable wasm quantette/ssimulacra2 and falls back to upng', async () => {
    resetQuantetteForTests();
    resetSsimulacra2ForTests();

    const registry = createCodecRegistry({
      canvasProbe: { trusted: false, checkedAt: Date.now(), reason: 'pixel-mismatch' },
    });
    const quantizers = await registry.getQuantizers();
    expect(quantizers.map((q) => q.id)).toEqual(['upng']);
    expect((await registry.getPreferredQuantizer('auto')).id).toBe('upng');
    expect(await registry.getMetric()).toBeNull();
  });

  it('UpngQuantizer produces valid quantized PNGs', async () => {
    const upng = new UpngQuantizer();
    expect(await upng.isAvailable()).toBe(true);
    const grad = makeGradient(64, 64);
    const res = await upng.quantize(grad, 16);
    expect(res.paletteSize).toBeLessThanOrEqual(16);
    expect(res.elapsedMs).toBeGreaterThanOrEqual(0);
    const dec = await png.decode(res.bytes, { allowCanvas: false, maxInputPixels: 1_000_000 });
    expect(dec.pixels.width).toBe(64);
    expect(dec.pixels.height).toBe(64);
  });

  it('QuantetteQuantizer loads real wasm, preserves transparency, and reconstructs flat colors', async () => {
    const wasmBytes = loadWasmBytes('public/wasm/quantette.wasm');
    await initQuantetteFromBytes(wasmBytes);

    const quantette = new QuantetteQuantizer();
    expect(await quantette.isAvailable()).toBe(true);

    const grad = makeGradient(64, 64);
    const q16 = await quantette.quantize(grad, 16, 0);
    const q16b = await quantette.quantize(grad, 16, 0);
    expect(q16.paletteSize).toBeLessThanOrEqual(16);
    expect(Array.from(q16.bytes)).toEqual(Array.from(q16b.bytes)); // deterministic

    const qDither = await quantette.quantize(grad, 16, 0.5);
    expect(qDither.paletteSize).toBeLessThanOrEqual(16);

    const flat = makeFlatFourColor(32, 32, false);
    const qFlat = await quantette.quantize(flat, 16, 0);
    expect(qFlat.paletteSize).toBe(4);
    const decFlat = await png.decode(qFlat.bytes, { allowCanvas: false, maxInputPixels: 1_000_000 });
    expect(Array.from(decFlat.pixels.data)).toEqual(Array.from(flat.data));

    const alphaFlat = makeFlatFourColor(32, 32, true);
    const qAlpha = await quantette.quantize(alphaFlat, 16, 0);
    expect(qAlpha.paletteSize).toBe(4);
    const decAlpha = await png.decode(qAlpha.bytes, { allowCanvas: false, maxInputPixels: 1_000_000 });
    expect(decAlpha.hadAlpha).toBe(true);
    expect(decAlpha.pixels.data[3]).toBe(0);
    expect(decAlpha.pixels.data[(16 * 32 + 16) * 4 + 3]).toBe(255);
  });

  it('Ssimulacra2Metric loads real wasm, orders quality properly, and samples deterministically', async () => {
    const wasmBytes = loadWasmBytes('public/wasm/ssimulacra2.wasm');
    await initSsimulacra2FromBytes(wasmBytes);

    const metric = new Ssimulacra2Metric();
    expect(await metric.isAvailable()).toBe(true);

    const ref = makeGradient(64, 64);
    const identical = await metric.score(ref, ref);
    expect(identical.sampled).toBe(false);
    expect(identical.tileCount).toBe(1);
    expect(identical.score).toBeCloseTo(100, 3);

    const enc90 = await jpeg.encode(ref, { format: 'jpeg', quality: 90, chroma: '4:2:0', progressive: false });
    const enc40 = await jpeg.encode(ref, { format: 'jpeg', quality: 40, chroma: '4:2:0', progressive: false });
    const dec90 = (await jpeg.decode(enc90.bytes, { allowCanvas: false, maxInputPixels: 1_000_000 })).pixels;
    const dec40 = (await jpeg.decode(enc40.bytes, { allowCanvas: false, maxInputPixels: 1_000_000 })).pixels;
    const s90 = await metric.score(ref, dec90);
    const s40 = await metric.score(ref, dec40);
    expect(s40.score).toBeLessThan(s90.score);
    expect(s90.score).toBeLessThanOrEqual(100);

    // Sampled tiles on larger image.
    const big = makeGradient(600, 400);
    const sample1 = await metric.score(big, big, { tileSize: 128, maxTiles: 5 });
    const sample2 = await metric.score(big, big, { tileSize: 128, maxTiles: 5 });
    expect(sample1.sampled).toBe(true);
    expect(sample1.tileCount).toBe(5);
    expect(sample1.score).toBeCloseTo(100, 3);
    expect(sample1.score).toBe(sample2.score);

    // Rejects dims < 8x8.
    const tiny = makeGradient(4, 4);
    await expect(metric.score(tiny, tiny)).rejects.toBeInstanceOf(CodecError);

    // Registry now exposes both quantizers and metric.
    const registry = createCodecRegistry({
      canvasProbe: { trusted: true, checkedAt: Date.now() },
    });
    expect((await registry.getQuantizers()).map((q) => q.id)).toEqual(['upng', 'quantette']);
    expect((await registry.getPreferredQuantizer('auto')).id).toBe('quantette');
    expect((await registry.getPreferredQuantizer('upng')).id).toBe('upng');
    expect((await registry.getMetric())?.id).toBe('ssimulacra2');
  });
});
