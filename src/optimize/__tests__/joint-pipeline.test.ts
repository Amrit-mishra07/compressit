import { beforeAll, describe, expect, it } from 'vitest';
import {
  CodecError,
  createCodecRegistry,
  initJpegDecode,
  initJpegEncode,
  initOxipng,
  initQuantetteFromBytes,
  initResize,
  initSsimulacra2FromBytes,
  initWebpDecode,
  initWebpEncode,
} from '../../codecs/index.ts';
import { loadWasmBytes, loadWasmModule } from '../../codecs/__tests__/load-wasm.ts';
import { buildPngChunk, parseDpi, parseExifOrientation } from '../../core/metadata.ts';
import { scanJpegSegments } from '../../core/bin.ts';
import type { PixelBuffer } from '../../types/codecs.ts';
import { classifyContent } from '../classify.ts';
import { optimizeImage, runQualityOnlyBaseline } from '../joint.ts';
import { processImage } from '../pipeline.ts';

function makePhoto(width: number, height: number): PixelBuffer {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const w1 = Math.sin(x * 0.14) * Math.cos(y * 0.12) * 48;
      const w2 = Math.cos((x - y) * 0.09) * 32;
      const tex = ((x * 53 + y * 97 + (x ^ y) * 17) % 41) - 20;
      data[i] = Math.max(0, Math.min(255, Math.round(90 + (x / width) * 110 + w1 + tex)));
      data[i + 1] = Math.max(0, Math.min(255, Math.round(80 + (y / height) * 120 - w2 + tex)));
      data[i + 2] = Math.max(0, Math.min(255, Math.round(130 + w1 * 0.4 + w2 + tex)));
      data[i + 3] = 255;
    }
  }
  return { data, width, height, colorSpace: 'srgb' };
}

function makeSignature(width: number, height: number): PixelBuffer {
  const data = new Uint8ClampedArray(width * height * 4);
  data.fill(255);
  for (let x = Math.round(width * 0.12); x < Math.round(width * 0.88); x++) {
    const y = Math.round(height * 0.5 + Math.sin(x * 0.16) * (height * 0.22));
    for (let dy = -1; dy <= 1; dy++) {
      const yy = Math.max(0, Math.min(height - 1, y + dy));
      const i = (yy * width + x) * 4;
      data[i] = 20;
      data[i + 1] = 22;
      data[i + 2] = 25;
      data[i + 3] = 255;
    }
  }
  return { data, width, height, colorSpace: 'srgb' };
}

function insertExifOrientationApp1(jpeg: Uint8Array, orientation: number): Uint8Array {
  const app1 = new Uint8Array([
    0xff, 0xe1, 0x00, 0x22,
    0x45, 0x78, 0x69, 0x66, 0x00, 0x00,
    0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00,
    0x01, 0x00,
    0x12, 0x01, 0x03, 0x00, 0x01, 0x00, 0x00, 0x00,
    orientation & 0xff, (orientation >> 8) & 0xff, 0x00, 0x00,
    0x00, 0x00, 0x00, 0x00,
  ]);
  const out = new Uint8Array(jpeg.length + app1.length);
  out.set(jpeg.subarray(0, 2), 0);
  out.set(app1, 2);
  out.set(jpeg.subarray(2), 2 + app1.length);
  return out;
}

function insertComSegment(jpeg: Uint8Array, payload: string): Uint8Array {
  const enc = new TextEncoder().encode(payload);
  const seg = new Uint8Array(4 + enc.length);
  seg[0] = 0xff;
  seg[1] = 0xfe;
  const len = enc.length + 2;
  seg[2] = (len >> 8) & 0xff;
  seg[3] = len & 0xff;
  seg.set(enc, 4);
  const out = new Uint8Array(jpeg.length + seg.length);
  out.set(jpeg.subarray(0, 2), 0);
  out.set(seg, 2);
  out.set(jpeg.subarray(2), 2 + seg.length);
  return out;
}

const registry = createCodecRegistry({
  canvasProbe: { trusted: false, checkedAt: 0, reason: 'canvas-unavailable' },
});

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

describe('optimize/joint', () => {
  it('Mode A picks smallest candidate clearing SSIMULACRA2 floor and falls back cleanly without metric', async () => {
    const photo = makePhoto(160, 120);
    const contentClass = classifyContent(photo);

    const balanced = await optimizeImage(
      photo,
      { format: 'jpeg', qualityPreset: 'balanced', makeItUnder: false, contentClass },
      { registry },
    );
    expect(balanced.qualityScoreAvailable).toBe(true);
    expect(balanced.ssim2).toBeDefined();
    expect(balanced.ssim2!).toBeGreaterThanOrEqual(70);

    const noMetric = await optimizeImage(
      photo,
      { format: 'jpeg', qualityPreset: 'balanced', makeItUnder: false, contentClass },
      { registry, metric: null },
    );
    expect(noMetric.qualityScoreAvailable).toBe(false);
    expect(noMetric.ssim2).toBeUndefined();
    expect(noMetric.qualityBand).toBe('very-close');
  });

  it('Mode B supports tiny dimensions (140x60 & 64x64) without 300px floor and pads JPEG minBytes', async () => {
    const sig = makeSignature(140, 60);
    const sigClass = classifyContent(sig);
    const sigRes = await optimizeImage(
      sig,
      {
        format: 'jpeg',
        qualityPreset: 'balanced',
        makeItUnder: true,
        rule: { minBytes: 10240, maxBytes: 20000, widthPx: 140, heightPx: 60, formats: ['jpeg'] },
        contentClass: sigClass,
        nearNeutral: true,
        fixedDimensions: { width: 140, height: 60 },
      },
      { registry },
    );
    expect(sigRes.width).toBe(140);
    expect(sigRes.height).toBe(60);
    expect(sigRes.bytes.byteLength).toBeGreaterThanOrEqual(10240);
    expect(sigRes.bytes.byteLength).toBeLessThanOrEqual(20000);
    expect(sigRes.paddedComBytes).toBeGreaterThan(0);
    expect(sigRes.diagnostics.some((d) => d.code === 'com-padding-applied')).toBe(true);

    // Ensure COM segments sit before SOS
    const scan = scanJpegSegments(sigRes.bytes);
    expect(scan.sosOffset).not.toBeNull();
    for (const seg of scan.segments) {
      if (seg.marker === 0xfe) {
        expect(seg.markerOffset).toBeLessThan(scan.sosOffset!);
      }
    }

    // 64x64 unconstrained tiny icon works with no 300px minimum
    const icon = makePhoto(64, 64);
    const iconRes = await optimizeImage(
      icon,
      {
        format: 'webp',
        qualityPreset: 'balanced',
        makeItUnder: true,
        rule: { maxBytes: 1200, formats: ['webp'] },
        contentClass: { ...classifyContent(icon), kind: 'photo' },
        budgetMs: 2500,
      },
      { registry },
    );
    expect(iconRes.bytes.byteLength).toBeLessThanOrEqual(1200);
    expect(iconRes.width).toBeLessThanOrEqual(64);
    expect(iconRes.baseline).toBeDefined();
  });

  it('compares joint vs baseline and respects tight anytime budget', async () => {
    const photo = makePhoto(240, 180);
    const contentClass = classifyContent(photo);
    const rule = { maxBytes: 3500, formats: ['jpeg'] as ('jpeg')[] };

    const baseline = await runQualityOnlyBaseline(
      photo,
      { format: 'jpeg', rule, contentClass },
      { registry },
    );
    expect(baseline.bytes.byteLength).toBeLessThanOrEqual(3500);

    const joint = await optimizeImage(
      photo,
      {
        format: 'jpeg',
        qualityPreset: 'balanced',
        makeItUnder: true,
        rule,
        contentClass,
        budgetMs: 3000,
      },
      { registry },
    );
    expect(joint.bytes.byteLength).toBeLessThanOrEqual(3500);
    expect(joint.baseline).toBeDefined();

    // Anytime deadline: even with 0ms budget returns a valid result immediately
    const rushed = await optimizeImage(
      photo,
      {
        format: 'jpeg',
        qualityPreset: 'balanced',
        makeItUnder: true,
        rule,
        contentClass,
        budgetMs: 0,
      },
      { registry },
    );
    expect(rushed.bytes.byteLength).toBeGreaterThan(0);
    expect(rushed.timedOut).toBe(true);
  });

  it('handles non-monotonic quality-to-bytes safely by keeping best feasible candidate', async () => {
    const photo = makePhoto(32, 32);
    const contentClass = classifyContent(photo);
    const baseEncode = registry.encodeImage.bind(registry);
    const fakeRegistry = Object.create(registry) as typeof registry;
    fakeRegistry.encodeImage = async (pixels, opts) => {
      if (opts.format === 'jpeg') {
        // Monotone outer endpoints with a realistic mid-band non-monotonic bump:
        // q=15 fits (1200), q=50..69 spikes over maxBytes (2800), q=70..78 dips feasible (2200), q=95 over (5000)
        let size = 1200;
        if (opts.quality > 78) size = 5000;
        else if (opts.quality >= 70) size = 2200;
        else if (opts.quality >= 50) size = 2800;
        else if (opts.quality > 25) size = 1900;
        const real = await baseEncode(pixels, opts);
        const padded = new Uint8Array(Math.max(size, real.bytes.byteLength));
        padded.set(real.bytes);
        return { ...real, bytes: padded };
      }
      return baseEncode(pixels, opts);
    };

    const res = await optimizeImage(
      photo,
      {
        format: 'jpeg',
        qualityPreset: 'balanced',
        makeItUnder: true,
        rule: { maxBytes: 2500, formats: ['jpeg'] },
        contentClass,
        fixedDimensions: { width: 32, height: 32 },
      },
      { registry: fakeRegistry, metric: null },
    );
    expect(res.bytes.byteLength).toBeLessThanOrEqual(2500);
  });

  it('skips quantette on alpha-bearing PNGs in auto mode to avoid binarised alpha degradation', async () => {
    const transparent = makePhoto(48, 48);
    for (let y = 0; y < 48; y++) {
      for (let x = 0; x < 48; x++) {
        transparent.data[(y * 48 + x) * 4 + 3] = x < 16 ? 0 : x < 32 ? 128 : 255;
      }
    }
    let quantetteCalled = false;
    const spyQuantette = {
      id: 'quantette' as const,
      isAvailable: async () => true,
      quantize: async () => {
        quantetteCalled = true;
        throw new Error('quantette must not be called on alpha PNGs in auto mode');
      },
    };
    const res = await optimizeImage(
      transparent,
      {
        format: 'png',
        qualityPreset: 'balanced',
        makeItUnder: true,
        rule: { maxBytes: 4000, formats: ['png'] },
        contentClass: {
          kind: 'flat-graphic',
          confidence: 0.9,
          features: { edgeDensity: 0.1, uniqueColorRatio: 0.02, whiteRatio: 0.2, bimodality: 0.5, strokeDensity: 0.02 },
        },
        preferredQuantizer: 'auto',
      },
      { registry, metric: null, quantizers: [registry.upngQuantizer, spyQuantette] },
    );
    expect(quantetteCalled).toBe(false);
    expect(res.bytes.byteLength).toBeGreaterThan(0);
  });
});

describe('optimize/pipeline', () => {
  it('never double-rotates MozJPEG EXIF orientation 6 images', async () => {
    const raw = makePhoto(80, 40);
    const enc = await registry.encodeImage(raw, {
      format: 'jpeg',
      quality: 90,
      chroma: '4:2:0',
      progressive: false,
    });
    const oriented = insertExifOrientationApp1(enc.bytes, 6);
    expect(parseExifOrientation(oriented, 'jpeg')).toBe(6);

    const res = await processImage(
      oriented,
      'rotated.jpg',
      'image/jpeg',
      {
        rule: { maxBytes: 5000, formats: ['jpeg'] },
        outputFormat: 'jpeg',
        qualityPreset: 'balanced',
        makeItUnder: true,
        resize: { mode: 'none', fit: 'contain' },
        background: '#FFFFFF',
        metadataMode: 'strip-all',
        safeAsciiFilename: true,
      },
      { registry, metric: null },
    );
    // 80x40 with EXIF orientation 6 must become 40x80 (NOT rotated a second time back to 80x40!)
    expect(res.width).toBe(40);
    expect(res.height).toBe(80);
  });

  it('uses lossless strip shortcut when image already passes rule', async () => {
    const photo = makePhoto(100, 100);
    const enc = await registry.encodeImage(photo, {
      format: 'jpeg',
      quality: 85,
      chroma: '4:2:0',
      progressive: false,
    });
    const withComment = insertComSegment(enc.bytes, 'SECRET GPS METADATA');
    const res = await processImage(
      withComment,
      'already-ok.jpg',
      'image/jpeg',
      {
        rule: { maxBytes: withComment.byteLength + 5000, formats: ['jpeg'] },
        outputFormat: 'jpeg',
        qualityPreset: 'balanced',
        makeItUnder: true,
        resize: { mode: 'none', fit: 'contain' },
        background: '#FFFFFF',
        metadataMode: 'lossless-strip-keep-orientation',
        safeAsciiFilename: true,
      },
      { registry },
    );
    expect(res.losslessStripOnly).toBe(true);
    expect(res.qualityBand).toBe('lossless');
    expect(res.outputBytes).toBeLessThan(withComment.byteLength);
    expect(res.diagnostics.some((d) => d.code === 'already-fits-stripped')).toBe(true);
    const decodedStr = new TextDecoder().decode(new Uint8Array(res.bytes));
    expect(decodedStr.includes('SECRET GPS')).toBe(false);
  });

  it('blocks thumb binarisation, warns instead of silent centre-crop, writes DPI, fills alpha, and renames non-ASCII', async () => {
    const transparent = makePhoto(180, 90);
    for (let y = 0; y < 90; y++) {
      for (let x = 0; x < 45; x++) {
        transparent.data[(y * 180 + x) * 4 + 3] = 0;
      }
    }
    const pngEnc = await registry.encodeImage(transparent, {
      format: 'png',
      quantized: false,
      optimizeLossless: false,
    });

    const res = await processImage(
      pngEnc.bytes,
      'मेरा फोटो.png',
      'image/png',
      {
        rule: {
          minBytes: 10240,
          maxBytes: 25000,
          widthPx: 140,
          heightPx: 140,
          formats: ['jpeg'],
          dpi: 200,
          background: '#FFFFFF',
        },
        docKind: 'thumb',
        allowBinarize: true,
        cleanup: {
          enabled: true,
          flattenLighting: true,
          deskew: true,
          cropToInk: true,
          marginPx: 4,
        },
        outputFormat: 'jpeg',
        qualityPreset: 'balanced',
        makeItUnder: true,
        resize: { mode: 'px', widthPx: 140, heightPx: 140, fit: 'crop' },
        background: '#FFFFFF',
        metadataMode: 'strip-all',
        safeAsciiFilename: true,
      },
      { registry, metric: null },
    );

    expect(res.diagnostics.some((d) => d.code === 'thumb-binarize-blocked')).toBe(true);
    expect(res.diagnostics.some((d) => d.code === 'aspect-crop-required')).toBe(true);
    expect(res.diagnostics.some((d) => d.code === 'transparent-white-fill')).toBe(true);
    expect(res.diagnostics.some((d) => d.code === 'dpi-written')).toBe(true);
    expect(res.diagnostics.some((d) => d.code === 'filename-ascii-renamed')).toBe(true);
    expect(res.outputFilename.endsWith('.jpg')).toBe(true);
    expect(/^[\x00-\x7f]+$/.test(res.outputFilename)).toBe(true);
    expect(res.width).toBe(140);
    expect(res.height).toBe(140);
    expect(res.outputBytes).toBeGreaterThanOrEqual(10240);
    expect(res.outputBytes).toBeLessThanOrEqual(25000);
    expect(res.passesRule).toBe(true);
    expect(parseDpi(new Uint8Array(res.bytes), 'jpeg')).toEqual({ x: 200, y: 200 });

    // Ensure WebP emits dpi-unsupported-webp
    const webpRes = await processImage(
      pngEnc.bytes,
      'test.png',
      'image/png',
      {
        rule: { maxBytes: 50000, formats: ['webp'], dpi: 200 },
        outputFormat: 'webp',
        qualityPreset: 'balanced',
        makeItUnder: true,
        resize: { mode: 'none', fit: 'contain' },
        background: '#FFFFFF',
        metadataMode: 'strip-all',
        safeAsciiFilename: true,
      },
      { registry, metric: null },
    );
    expect(webpRes.diagnostics.some((d) => d.code === 'dpi-unsupported-webp')).toBe(true);
  });

  it('keeps EXIF orientation on raw larger-original fallback even under strip-all', async () => {
    const raw = makePhoto(64, 32);
    const enc = await registry.encodeImage(raw, {
      format: 'jpeg',
      quality: 75,
      chroma: '4:2:0',
      progressive: false,
    });
    const oriented = insertExifOrientationApp1(enc.bytes, 6);
    const baseEncode = registry.encodeImage.bind(registry);
    const inflatingRegistry = Object.create(registry) as typeof registry;
    inflatingRegistry.encodeImage = async (pixels, opts) => {
      const res = await baseEncode(pixels, opts);
      // Force re-encoded bytes strictly larger than original input
      const bigger = new Uint8Array(Math.max(res.bytes.byteLength, oriented.byteLength + 500));
      bigger.set(res.bytes);
      return { ...res, bytes: bigger };
    };

    const res = await processImage(
      oriented,
      'rot6.jpg',
      'image/jpeg',
      {
        outputFormat: 'jpeg',
        qualityPreset: 'balanced',
        makeItUnder: false,
        resize: { mode: 'none', fit: 'contain' },
        background: '#FFFFFF',
        metadataMode: 'strip-all',
        safeAsciiFilename: true,
      },
      { registry: inflatingRegistry, metric: null },
    );

    expect(res.diagnostics.some((d) => d.code === 'larger-original-kept')).toBe(true);
    expect(res.losslessStripOnly).toBe(true);
    expect(parseExifOrientation(new Uint8Array(res.bytes), 'jpeg')).toBe(6);
  });

  it('does not swap back to a stripped PNG original when stripping would drop below minBytes', async () => {
    const raw = makePhoto(40, 40);
    const pngEnc = await registry.encodeImage(raw, {
      format: 'png',
      quantized: false,
      optimizeLossless: false,
    });
    // Append a valid removable tEXt chunk before IEND so stripped PNG shrinks below minBytes.
    const textKey = new TextEncoder().encode('Comment\0' + 'x'.repeat(1200));
    const chunk = buildPngChunk('tEXt', textKey);
    // Insert right before the 12-byte IEND chunk
    const withText = new Uint8Array(pngEnc.bytes.length + chunk.length);
    withText.set(pngEnc.bytes.subarray(0, pngEnc.bytes.length - 12), 0);
    withText.set(chunk, pngEnc.bytes.length - 12);
    withText.set(pngEnc.bytes.subarray(pngEnc.bytes.length - 12), pngEnc.bytes.length - 12 + chunk.length);

    const minBytes = pngEnc.bytes.length + 600;
    const maxBytes = withText.length + 2000;
    expect(withText.length).toBeGreaterThanOrEqual(minBytes);
    expect(pngEnc.bytes.length).toBeLessThan(minBytes);

    const baseEncode = registry.encodeImage.bind(registry);
    const inflatingRegistry = Object.create(registry) as typeof registry;
    inflatingRegistry.encodeImage = async (pixels, opts) => {
      const res = await baseEncode(pixels, opts);
      // Force re-encode output to be >= withText.length (so fallback considers swapping back)
      // AND within [minBytes, maxBytes].
      const bigger = new Uint8Array(withText.length + 200);
      bigger.set(res.bytes);
      return { ...res, bytes: bigger };
    };

    const res = await processImage(
      withText,
      'min-png.png',
      'image/png',
      {
        rule: { minBytes, maxBytes, formats: ['png'] },
        outputFormat: 'png',
        qualityPreset: 'balanced',
        makeItUnder: true,
        resize: { mode: 'none', fit: 'contain' },
        background: '#FFFFFF',
        metadataMode: 'strip-all',
        safeAsciiFilename: true,
      },
      { registry: inflatingRegistry, metric: null },
    );

    expect(res.diagnostics.some((d) => d.code === 'larger-original-kept')).toBe(false);
    expect(res.outputBytes).toBeGreaterThanOrEqual(minBytes);
    expect(res.outputBytes).toBeLessThanOrEqual(maxBytes);
  });

  it('rejects zero-byte files cleanly', async () => {
    await expect(
      processImage(
        new Uint8Array(0),
        'empty.jpg',
        'image/jpeg',
        {
          outputFormat: 'jpeg',
          qualityPreset: 'balanced',
          makeItUnder: false,
          resize: { mode: 'none', fit: 'contain' },
          background: '#FFFFFF',
          metadataMode: 'strip-all',
          safeAsciiFilename: true,
        },
        { registry },
      ),
    ).rejects.toBeInstanceOf(CodecError);
  });
});
