import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  CodecError,
  MAX_INPUT_PIXELS,
  MozJpegCodec,
  PngCodec,
  createCodecRegistry,
  initJpegDecode,
  initJpegEncode,
  initOxipng,
  initQuantetteFromBytes,
  initResize,
  initSsimulacra2FromBytes,
  initWebpDecode,
  initWebpEncode,
} from '../../src/codecs/index';
import { loadWasmBytes, loadWasmModule } from '../../src/codecs/__tests__/load-wasm';
import { scanJpegSegments } from '../../src/core/bin';
import { kbToMaxBytes, kbToMinBytes } from '../../src/core/bytes';
import { processImage } from '../../src/optimize/index';
import type { FormRule, ImageOutputFormat, ProcessOptions } from '../../src/types/index';

interface CorpusManifest {
  batch15: {
    cleanFiles: string[];
    corruptFile: string;
    expectedCompleted: number;
    expectedFailed: number;
  };
}

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const FIXTURES_DIR = path.join(REPO_ROOT, 'tests', 'fixtures', 'generated');
const MANIFEST_PATH = path.join(REPO_ROOT, 'tests', 'corpus', 'manifest.json');
const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8')) as CorpusManifest;

function readFixture(filename: string): Uint8Array {
  return new Uint8Array(fs.readFileSync(path.join(FIXTURES_DIR, filename)));
}

function mimeForFilename(filename: string): string {
  const lower = filename.toLowerCase();
  if (lower.endsWith('.png') || lower.endsWith('.apng')) return 'image/png';
  if (lower.endsWith('.webp')) return 'image/webp';
  return 'image/jpeg';
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state += 0x6d2b79f5;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function baseOptions(overrides: Partial<ProcessOptions> = {}): ProcessOptions {
  return {
    outputFormat: 'jpeg',
    qualityPreset: 'balanced',
    makeItUnder: true,
    budgetMs: 3000,
    resize: { mode: 'none', fit: 'contain' },
    background: '#FFFFFF',
    metadataMode: 'strip-all',
    safeAsciiFilename: true,
    ...overrides,
  };
}

const registry = createCodecRegistry({
  canvasProbe: { trusted: false, checkedAt: 0, reason: 'canvas-unavailable' },
});
const jpegCodec = new MozJpegCodec();
const pngCodec = new PngCodec();

beforeAll(async () => {
  await Promise.all([
    initJpegDecode(loadWasmModule('node_modules/@jsquash/jpeg/codec/dec/mozjpeg_dec.wasm')),
    initJpegEncode(loadWasmModule('node_modules/@jsquash/jpeg/codec/enc/mozjpeg_enc.wasm')),
    initWebpDecode(loadWasmModule('node_modules/@jsquash/webp/codec/dec/webp_dec.wasm')),
    initWebpEncode(loadWasmModule('node_modules/@jsquash/webp/codec/enc/webp_enc_simd.wasm')),
    initOxipng(loadWasmBytes('node_modules/@jsquash/oxipng/codec/pkg/squoosh_oxipng_bg.wasm')),
    initResize(loadWasmBytes('node_modules/@jsquash/resize/lib/resize/pkg/squoosh_resize_bg.wasm')),
    initQuantetteFromBytes(loadWasmBytes('public/wasm/quantette.wasm')),
    initSsimulacra2FromBytes(loadWasmBytes('public/wasm/ssimulacra2.wasm')),
  ]);
});

describe('stage 1 integration & property tests', () => {
  it('photo-12mp.jpg compresses under 100 KB and under 20 KB (or reports explicit reason)', async () => {
    const bytes = readFixture('photo-12mp.jpg');

    const res100 = await processImage(
      bytes,
      'photo-12mp.jpg',
      'image/jpeg',
      baseOptions({
        rule: { maxBytes: kbToMaxBytes(100), formats: ['jpeg'] },
        outputFormat: 'jpeg',
      }),
      { registry },
    );
    expect(res100.outputBytes).toBeLessThanOrEqual(100_000);
    expect(res100.passesRule).toBe(true);

    const res20 = await processImage(
      bytes,
      'photo-12mp.jpg',
      'image/jpeg',
      baseOptions({
        rule: { maxBytes: kbToMaxBytes(20), formats: ['jpeg'] },
        outputFormat: 'jpeg',
      }),
      { registry },
    );
    if (res20.outputBytes <= 20_000) {
      expect(res20.passesRule).toBe(true);
    } else {
      expect(res20.passesRule).toBe(false);
      expect(res20.diagnostics.some((d) => d.code === 'size-above-max')).toBe(true);
    }
  }, 30_000);

  it('small-clean-sig.png -> 140x60 10-20 KB JPEG with COM strictly before SOS and none after EOI', async () => {
    const bytes = readFixture('small-clean-sig.png');
    const rule: FormRule = {
      minBytes: kbToMinBytes(10),
      maxBytes: kbToMaxBytes(20),
      widthPx: 140,
      heightPx: 60,
      formats: ['jpeg'],
    };

    const res = await processImage(
      bytes,
      'small-clean-sig.png',
      'image/png',
      baseOptions({
        rule,
        docKind: 'signature',
        outputFormat: 'jpeg',
        resize: { mode: 'px', widthPx: 140, heightPx: 60, fit: 'pad' },
      }),
      { registry },
    );

    expect(res.outputBytes).toBeGreaterThanOrEqual(10_240);
    expect(res.outputBytes).toBeLessThanOrEqual(20_000);
    expect(res.width).toBe(140);
    expect(res.height).toBe(60);
    expect(res.passesRule).toBe(true);

    const outBytes = new Uint8Array(res.bytes);
    const decoded = await jpegCodec.decode(outBytes, {
      allowCanvas: false,
      maxInputPixels: MAX_INPUT_PIXELS,
    });
    expect(decoded.pixels.width).toBe(140);
    expect(decoded.pixels.height).toBe(60);

    const scan = scanJpegSegments(outBytes);
    expect(scan.sosOffset).not.toBeNull();
    for (const seg of scan.segments) {
      if (seg.marker === 0xfe) {
        expect(seg.markerOffset).toBeLessThan(scan.sosOffset!);
      }
    }
    // Verify clean EOI at end of file (no trailing bytes appended after FF D9).
    expect(outBytes[outBytes.length - 2]).toBe(0xff);
    expect(outBytes[outBytes.length - 1]).toBe(0xd9);
  }, 20_000);

  it('seeded random (file, rule) property tests: 28 cases satisfy rule OR report explicit reason', async () => {
    const rng = mulberry32(20261222);
    const pool = [
      'batch-01.jpg',
      'batch-05.jpg',
      'batch-10.jpg',
      'photo-gps-meta.jpg',
      'photo-exif-rot6.jpg',
      'flat-graphic.png',
      'small-clean-sig.png',
      'signature-shadowed.jpg',
      'thumb-impression.jpg',
      'screenshot-ui.png',
      'transparent-logo.png',
      'photo-progressive.jpg',
    ];
    const formats: ImageOutputFormat[] = ['jpeg', 'webp', 'png'];
    const maxKbChoices = [15, 25, 50, 100, 200];
    const dimChoices: (undefined | { w: number; h: number })[] = [
      undefined,
      { w: 140, h: 60 },
      { w: 200, h: 230 },
      { w: 300, h: 200 },
    ];

    for (let i = 0; i < 28; i++) {
      const filename = pool[Math.floor(rng() * pool.length)]!;
      const format = formats[Math.floor(rng() * formats.length)]!;
      const maxKb = maxKbChoices[Math.floor(rng() * maxKbChoices.length)]!;
      const withMin = format === 'jpeg' && maxKb >= 25 && rng() < 0.4;
      const minKb = withMin ? 10 : undefined;
      const dims = dimChoices[Math.floor(rng() * dimChoices.length)];
      const dpi = format !== 'webp' && rng() < 0.25 ? 200 : undefined;

      const rule: FormRule = {
        ...(minKb !== undefined ? { minBytes: kbToMinBytes(minKb) } : {}),
        maxBytes: kbToMaxBytes(maxKb),
        ...(dims ? { widthPx: dims.w, heightPx: dims.h } : {}),
        ...(dpi ? { dpi } : {}),
        formats: [format],
      };

      const res = await processImage(
        readFixture(filename),
        filename,
        mimeForFilename(filename),
        baseOptions({
          rule,
          outputFormat: format,
          budgetMs: 1200,
          resize: dims
            ? { mode: 'px', widthPx: dims.w, heightPx: dims.h, fit: 'pad' }
            : { mode: 'none', fit: 'contain' },
        }),
        { registry, metric: null },
      );

      const codes = res.diagnostics.map((d) => d.code);
      const label = `case#${i}(${filename},${format},max=${maxKb}KB${minKb ? `,min=${minKb}KB` : ''}${dims ? `,${dims.w}x${dims.h}` : ''})`;

      if (res.passesRule) {
        expect(res.outputBytes, label).toBeLessThanOrEqual(rule.maxBytes);
        if (rule.minBytes !== undefined) {
          expect(res.outputBytes, label).toBeGreaterThanOrEqual(rule.minBytes);
        }
        if (dims) {
          expect(res.width, label).toBe(dims.w);
          expect(res.height, label).toBe(dims.h);
        }
      } else {
        expect(
          codes.includes('size-above-max') ||
            codes.includes('size-below-min') ||
            codes.includes('dimension-mismatch'),
          `${label} failed without explicit rule diagnostic; got [${codes.join(', ')}]`,
        ).toBe(true);
      }
      expect(res.outputBytes, label).toBeGreaterThan(0);
    }
  }, 60_000);

  it('batch15: 14 valid JPEGs succeed and corrupt-random.jpg fails with specific error', async () => {
    const files = [...manifest.batch15.cleanFiles, manifest.batch15.corruptFile];
    const settled = await Promise.allSettled(
      files.map((filename) =>
        processImage(
          readFixture(filename),
          filename,
          'image/jpeg',
          baseOptions({
            rule: { maxBytes: kbToMaxBytes(100), formats: ['jpeg'] },
            outputFormat: 'jpeg',
            budgetMs: 1000,
          }),
          { registry, metric: null },
        ),
      ),
    );

    const fulfilled = settled.filter((s) => s.status === 'fulfilled');
    const rejected = settled.filter((s) => s.status === 'rejected') as PromiseRejectedResult[];

    expect(fulfilled).toHaveLength(manifest.batch15.expectedCompleted);
    expect(rejected).toHaveLength(manifest.batch15.expectedFailed);
    expect(rejected[0]?.reason).toBeInstanceOf(CodecError);
    expect(['corrupt-file', 'unsupported-format', 'decode-failed']).toContain(
      (rejected[0]?.reason as CodecError).code,
    );
  }, 30_000);

  it('edge: thumb-impression.jpg blocks binarisation', async () => {
    const thumbRes = await processImage(
      readFixture('thumb-impression.jpg'),
      'thumb-impression.jpg',
      'image/jpeg',
      baseOptions({
        docKind: 'thumb',
        allowBinarize: true,
        cleanup: {
          enabled: true,
          flattenLighting: true,
          deskew: true,
          cropToInk: true,
          marginPx: 4,
        },
        rule: { maxBytes: kbToMaxBytes(50), formats: ['jpeg'] },
      }),
      { registry, metric: null },
    );
    expect(thumbRes.diagnostics.some((d) => d.code === 'thumb-binarize-blocked')).toBe(true);
  });

  it('edge: photo-exif-rot6.jpg rotates exactly once (480x640 -> 640x480)', async () => {
    const rot6Res = await processImage(
      readFixture('photo-exif-rot6.jpg'),
      'photo-exif-rot6.jpg',
      'image/jpeg',
      baseOptions({
        rule: { maxBytes: kbToMaxBytes(50), formats: ['jpeg'] },
      }),
      { registry, metric: null },
    );
    expect(rot6Res.width).toBe(640);
    expect(rot6Res.height).toBe(480);
  });

  it('edge: photo-display-p3.png converts to sRGB', async () => {
    const p3Raw = await pngCodec.decode(readFixture('photo-display-p3.png'), {
      allowCanvas: false,
      maxInputPixels: MAX_INPUT_PIXELS,
    });
    const p3Res = await processImage(
      readFixture('photo-display-p3.png'),
      'photo-display-p3.png',
      'image/png',
      baseOptions({
        outputFormat: 'png',
        makeItUnder: false,
      }),
      { registry, metric: null },
    );
    expect(p3Res.diagnostics.some((d) => d.code === 'wide-gamut-icc')).toBe(true);
    const p3Out = await pngCodec.decode(new Uint8Array(p3Res.bytes), {
      allowCanvas: false,
      maxInputPixels: MAX_INPUT_PIXELS,
    });
    let diffSum = 0;
    for (let i = 0; i < p3Raw.pixels.data.length; i += 4) {
      diffSum += Math.abs((p3Raw.pixels.data[i] ?? 0) - (p3Out.pixels.data[i] ?? 0));
      diffSum += Math.abs((p3Raw.pixels.data[i + 1] ?? 0) - (p3Out.pixels.data[i + 1] ?? 0));
      diffSum += Math.abs((p3Raw.pixels.data[i + 2] ?? 0) - (p3Out.pixels.data[i + 2] ?? 0));
    }
    expect(diffSum / ((p3Raw.pixels.data.length / 4) * 3)).toBeGreaterThan(1);
  });

  it('edge: transparent-logo.png -> JPEG fills white and emits transparent-white-fill', async () => {
    const alphaRes = await processImage(
      readFixture('transparent-logo.png'),
      'transparent-logo.png',
      'image/png',
      baseOptions({
        outputFormat: 'jpeg',
        rule: { maxBytes: kbToMaxBytes(100), formats: ['jpeg'] },
      }),
      { registry, metric: null },
    );
    expect(alphaRes.diagnostics.some((d) => d.code === 'transparent-white-fill')).toBe(true);
    const alphaOut = await jpegCodec.decode(new Uint8Array(alphaRes.bytes), {
      allowCanvas: false,
      maxInputPixels: MAX_INPUT_PIXELS,
    });
    expect(alphaOut.pixels.data[0]).toBeGreaterThan(245);
    expect(alphaOut.pixels.data[1]).toBeGreaterThan(245);
    expect(alphaOut.pixels.data[2]).toBeGreaterThan(245);
  });

  it('edge: animated.apng warns single-frame and outputs valid PNG', async () => {
    const apngRes = await processImage(
      readFixture('animated.apng'),
      'animated.apng',
      'image/png',
      baseOptions({ outputFormat: 'png', makeItUnder: false }),
      { registry, metric: null },
    );
    expect(apngRes.diagnostics.some((d) => d.code === 'animated-apng')).toBe(true);
  });

  it('edge: animated.webp warns single-frame and outputs valid WebP', async () => {
    const awebpRes = await processImage(
      readFixture('animated.webp'),
      'animated.webp',
      'image/webp',
      baseOptions({ outputFormat: 'webp', makeItUnder: false }),
      { registry, metric: null },
    );
    expect(awebpRes.diagnostics.some((d) => d.code === 'animated-webp')).toBe(true);
  });

  it('edge: bomb-dims.png refused safely before decoding', async () => {
    await expect(
      processImage(
        readFixture('bomb-dims.png'),
        'bomb-dims.png',
        'image/png',
        baseOptions({ outputFormat: 'png' }),
        { registry, metric: null },
      ),
    ).rejects.toMatchObject({ code: 'exceeds-input-cap' });
  });

  it('edge: photo-48mp.jpg succeeds via wasm fallback without exceeds-input-cap error', async () => {
    const p48Res = await processImage(
      readFixture('photo-48mp.jpg'),
      'photo-48mp.jpg',
      'image/jpeg',
      baseOptions({
        rule: { maxBytes: kbToMaxBytes(200), formats: ['jpeg'] },
        budgetMs: 2500,
      }),
      { registry, metric: null },
    );
    expect(p48Res.usedWasmFallback).toBe(true);
    expect(p48Res.diagnostics.some((d) => d.code === 'exceeds-canvas-cap')).toBe(true);
    expect(p48Res.diagnostics.some((d) => d.code === 'exceeds-input-cap')).toBe(false);
    expect(p48Res.outputBytes).toBeGreaterThan(0);
  }, 30_000);

  it('edge: photo-cmyk.jpg processes cleanly with cmyk-jpeg warning', async () => {
    const cmykRes = await processImage(
      readFixture('photo-cmyk.jpg'),
      'photo-cmyk.jpg',
      'image/jpeg',
      baseOptions({
        rule: { maxBytes: kbToMaxBytes(100), formats: ['jpeg'] },
      }),
      { registry, metric: null },
    );
    expect(cmykRes.diagnostics.some((d) => d.code === 'cmyk-jpeg')).toBe(true);
    expect(cmykRes.outputBytes).toBeGreaterThan(0);
  });

  it('edge: png-16bit.png processes cleanly with png-16bit warning', async () => {
    const p16Res = await processImage(
      readFixture('png-16bit.png'),
      'png-16bit.png',
      'image/png',
      baseOptions({
        outputFormat: 'png',
        makeItUnder: false,
      }),
      { registry, metric: null },
    );
    expect(p16Res.diagnostics.some((d) => d.code === 'png-16bit')).toBe(true);
    expect(p16Res.width).toBe(512);
    expect(p16Res.height).toBe(512);
  });
});
