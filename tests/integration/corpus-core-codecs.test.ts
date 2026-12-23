import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import { scanJpegSegments } from '../../src/core/bin';
import { checkFile } from '../../src/core/checker';
import {
  compositeOntoBackground,
  convertDisplayP3ToSrgb,
  detectColorSpace,
} from '../../src/core/color';
import { inspectMagicAndHeader } from '../../src/core/magic';
import { stripMetadata } from '../../src/core/metadata';
import {
  CodecError,
  MAX_CANVAS_PIXELS,
  MAX_INPUT_PIXELS,
  MozJpegCodec,
  PngCodec,
  QuantetteQuantizer,
  Ssimulacra2Metric,
  UpngQuantizer,
  initJpegDecode,
  initJpegEncode,
  initOxipng,
  initQuantetteFromBytes,
  initResize,
  initSsimulacra2FromBytes,
  initWebpDecode,
  initWebpEncode,
  isCanvasAllowed,
  readPngPaletteSize,
} from '../../src/codecs/index';
import { loadWasmBytes, loadWasmModule } from '../../src/codecs/__tests__/load-wasm';
import type { PixelBuffer } from '../../src/types/codecs';

interface ManifestFixture {
  filename: string;
  path: string;
  bytes: number;
  width: number | null;
  height: number | null;
  format: string;
  exifOrientation?: number;
  encrypted?: boolean;
  p3ToSrgbMeanDelta?: number;
}

interface CorpusManifest {
  fixtureCount: number;
  fixtures: ManifestFixture[];
}

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const FIXTURES_DIR = path.join(REPO_ROOT, 'tests', 'fixtures', 'generated');
const MANIFEST_PATH = path.join(REPO_ROOT, 'tests', 'corpus', 'manifest.json');

const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8')) as CorpusManifest;

function readFixture(filename: string): Uint8Array {
  return new Uint8Array(fs.readFileSync(path.join(FIXTURES_DIR, filename)));
}

function meanAbsRgbDiff(a: PixelBuffer, b: PixelBuffer): number {
  let sum = 0;
  let channels = 0;
  const len = Math.min(a.data.length, b.data.length);
  for (let i = 0; i < len; i += 4) {
    sum += Math.abs((a.data[i] ?? 0) - (b.data[i] ?? 0));
    sum += Math.abs((a.data[i + 1] ?? 0) - (b.data[i + 1] ?? 0));
    sum += Math.abs((a.data[i + 2] ?? 0) - (b.data[i + 2] ?? 0));
    channels += 3;
  }
  return channels > 0 ? sum / channels : 0;
}

function diagnosticCodes(report: ReturnType<typeof checkFile>): string[] {
  return report.diagnostics.map((d) => d.code);
}

describe('corpus integration: core + codecs + real wasm', () => {
  const jpeg = new MozJpegCodec();
  const png = new PngCodec();
  const quantette = new QuantetteQuantizer();
  const upng = new UpngQuantizer();
  const ssim2 = new Ssimulacra2Metric();
  const decodeOpts = { allowCanvas: false, maxInputPixels: MAX_INPUT_PIXELS };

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

  it('manifest matches all 50 generated corpus fixtures on disk', () => {
    expect(manifest.fixtureCount).toBe(50);
    expect(manifest.fixtures).toHaveLength(50);
    for (const fixture of manifest.fixtures) {
      const fullPath = path.join(REPO_ROOT, fixture.path);
      expect(fs.existsSync(fullPath), `missing fixture: ${fixture.filename}`).toBe(true);
      const stat = fs.statSync(fullPath);
      expect(stat.size, `size mismatch: ${fixture.filename}`).toBe(fixture.bytes);
    }
  });

  it('photo-12mp.jpg passes header check and decodes via MozJPEG', async () => {
    const bytes = readFixture('photo-12mp.jpg');
    const header = inspectMagicAndHeader(bytes);
    expect(header.format).toBe('jpeg');
    expect(header.width).toBe(4000);
    expect(header.height).toBe(3000);
    expect(header.exceedsInputCap).toBe(false);
    expect(header.isCompressionBomb).toBe(false);

    const decoded = await jpeg.decode(bytes, decodeOpts);
    expect(decoded.decodedVia).toBe('wasm-jpeg');
    expect(decoded.pixels.width).toBe(4000);
    expect(decoded.pixels.height).toBe(3000);
  });

  it('photo-48mp.jpg passes input cap (<= 64 MP) and flags exceeds-canvas-cap (> 16.7 MP)', () => {
    const bytes = readFixture('photo-48mp.jpg');
    const header = inspectMagicAndHeader(bytes);
    expect(header.format).toBe('jpeg');
    expect(header.width).toBe(8000);
    expect(header.height).toBe(6000);
    expect(8000 * 6000).toBeLessThanOrEqual(MAX_INPUT_PIXELS);
    expect(8000 * 6000).toBeGreaterThan(MAX_CANVAS_PIXELS);
    expect(header.exceedsInputCap).toBe(false);
    expect(header.isCompressionBomb).toBe(false);
    expect(
      isCanvasAllowed(8000, 6000, { trusted: true, checkedAt: Date.now() }),
    ).toBe(false);

    const report = checkFile(bytes, 'photo-48mp.jpg', 'image/jpeg');
    const codes = diagnosticCodes(report);
    expect(codes).not.toContain('exceeds-input-cap');
    expect(codes).toContain('exceeds-canvas-cap');
  });

  it('all 8 exif-orient-1..8.jpg decode upright via MozJPEG with zero double rotation', async () => {
    const refBytes = readFixture('exif-orient-1.jpg');
    const refDecoded = await jpeg.decode(refBytes, decodeOpts);
    expect(refDecoded.exifOrientationApplied).toBe(true);
    expect(refDecoded.pixels.width).toBe(240);
    expect(refDecoded.pixels.height).toBe(160);

    for (let orient = 1; orient <= 8; orient++) {
      const name = `exif-orient-${orient}.jpg`;
      const bytes = readFixture(name);
      const report = checkFile(bytes, name, 'image/jpeg');
      expect(report.exifOrientation, name).toBe(orient);
      expect(report.width, `${name} report.width`).toBe(240);
      expect(report.height, `${name} report.height`).toBe(160);
      if (orient >= 5) {
        expect(report.headerWidth, `${name} report.headerWidth`).toBe(160);
        expect(report.headerHeight, `${name} report.headerHeight`).toBe(240);
      } else {
        expect(report.headerWidth, `${name} report.headerWidth`).toBe(240);
        expect(report.headerHeight, `${name} report.headerHeight`).toBe(160);
      }

      const decoded = await jpeg.decode(bytes, decodeOpts);
      expect(decoded.exifOrientationApplied, `${name} exifOrientationApplied`).toBe(true);
      expect(decoded.pixels.width, `${name} decoded.width`).toBe(240);
      expect(decoded.pixels.height, `${name} decoded.height`).toBe(160);

      // All 8 upright-decoded frames should visually match orientation 1 (no double rotation / bad flip).
      const diff = meanAbsRgbDiff(refDecoded.pixels, decoded.pixels);
      expect(diff, `${name} meanAbsRgbDiff vs orient-1`).toBeLessThan(8);
    }
  });

  it('photo-display-p3.png and .jpg detect display-p3 ICC and convertDisplayP3ToSrgb shifts out-of-gamut pixels', async () => {
    const p3PngBytes = readFixture('photo-display-p3.png');
    expect(detectColorSpace(p3PngBytes)).toBe('display-p3');
    const p3PngReport = checkFile(p3PngBytes, 'photo-display-p3.png', 'image/png');
    expect(p3PngReport.colorSpace).toBe('display-p3');
    expect(diagnosticCodes(p3PngReport)).toContain('wide-gamut-icc');

    const p3PngDecoded = await png.decode(p3PngBytes, decodeOpts);
    const p3PngConverted = convertDisplayP3ToSrgb(p3PngDecoded.pixels);
    const pngDelta = meanAbsRgbDiff(p3PngDecoded.pixels, p3PngConverted);
    expect(pngDelta).toBeGreaterThan(1);
    const expectedPngDelta = manifest.fixtures.find((f) => f.filename === 'photo-display-p3.png')?.p3ToSrgbMeanDelta;
    if (expectedPngDelta !== undefined) {
      expect(Math.abs(pngDelta - expectedPngDelta)).toBeLessThan(3);
    }

    const p3JpgBytes = readFixture('photo-display-p3.jpg');
    expect(detectColorSpace(p3JpgBytes)).toBe('display-p3');
    const p3JpgReport = checkFile(p3JpgBytes, 'photo-display-p3.jpg', 'image/jpeg');
    expect(p3JpgReport.colorSpace).toBe('display-p3');
    expect(diagnosticCodes(p3JpgReport)).toContain('wide-gamut-icc');

    const p3JpgDecoded = await jpeg.decode(p3JpgBytes, decodeOpts);
    const p3JpgConverted = convertDisplayP3ToSrgb(p3JpgDecoded.pixels);
    const jpgDelta = meanAbsRgbDiff(p3JpgDecoded.pixels, p3JpgConverted);
    expect(jpgDelta).toBeGreaterThan(1);
    const expectedJpgDelta = manifest.fixtures.find((f) => f.filename === 'photo-display-p3.jpg')?.p3ToSrgbMeanDelta;
    if (expectedJpgDelta !== undefined) {
      expect(Math.abs(jpgDelta - expectedJpgDelta)).toBeLessThan(3);
    }
  });

  it('photo-cmyk.jpg detects CMYK', () => {
    const bytes = readFixture('photo-cmyk.jpg');
    const header = inspectMagicAndHeader(bytes);
    expect(header.isCmyk).toBe(true);
    expect(detectColorSpace(bytes)).toBe('cmyk');
    const report = checkFile(bytes, 'photo-cmyk.jpg', 'image/jpeg');
    const diag = report.diagnostics.find((d) => d.code === 'cmyk-jpeg');
    expect(diag).toBeDefined();
    expect(diag?.severity).toBe('warn');
  });

  it('photo-progressive.jpg detects progressive JPEG (warn, not error)', () => {
    const bytes = readFixture('photo-progressive.jpg');
    const header = inspectMagicAndHeader(bytes);
    expect(header.isProgressive).toBe(true);
    const report = checkFile(bytes, 'photo-progressive.jpg', 'image/jpeg');
    expect(report.isProgressive).toBe(true);
    const diag = report.diagnostics.find((d) => d.code === 'progressive-jpeg');
    expect(diag).toBeDefined();
    expect(diag?.severity).not.toBe('error');
    expect(diag?.severity).toBe('warn');
  });

  it('photo-gps-meta.jpg lossless stripMetadata removes GPS/EXIF/XMP/COM markers', async () => {
    const bytes = readFixture('photo-gps-meta.jpg');
    const beforeScan = scanJpegSegments(bytes);
    expect(beforeScan.segments.some((s) => s.marker === 0xe1)).toBe(true);
    expect(beforeScan.segments.some((s) => s.marker === 0xfe)).toBe(true);

    const stripped = stripMetadata(bytes, { keepOrientation: true, keepIcc: true });
    expect(stripped.byteLength).toBeLessThan(bytes.byteLength);
    const afterScan = scanJpegSegments(stripped);
    expect(afterScan.segments.some((s) => s.marker === 0xe1)).toBe(false);
    expect(afterScan.segments.some((s) => s.marker === 0xfe)).toBe(false);

    const text = new TextDecoder('latin1').decode(stripped);
    expect(text).not.toContain('http://ns.adobe.com/xap/');

    const decoded = await jpeg.decode(stripped, decodeOpts);
    expect(decoded.pixels.width).toBe(800);
    expect(decoded.pixels.height).toBe(600);
  });

  it('png-16bit.png detects 16-bit depth and decodes cleanly via PngCodec', async () => {
    const bytes = readFixture('png-16bit.png');
    const report = checkFile(bytes, 'png-16bit.png', 'image/png');
    expect(report.bitDepth).toBe(16);
    expect(diagnosticCodes(report)).toContain('png-16bit');

    const decoded = await png.decode(bytes, decodeOpts);
    expect(decoded.bitDepth).toBe(16);
    expect(decoded.pixels.width).toBe(512);
    expect(decoded.pixels.height).toBe(512);
  });

  it('animated.apng and animated.webp flag animated warnings', () => {
    const apngBytes = readFixture('animated.apng');
    const apngReport = checkFile(apngBytes, 'animated.apng', 'image/png');
    expect(apngReport.detectedFormat).toBe('apng');
    expect(apngReport.isAnimated).toBe(true);
    const apngDiag = apngReport.diagnostics.find((d) => d.code === 'animated-apng');
    expect(apngDiag?.severity).toBe('warn');

    const webpBytes = readFixture('animated.webp');
    const webpReport = checkFile(webpBytes, 'animated.webp', 'image/webp');
    expect(webpReport.detectedFormat).toBe('webp-anim');
    expect(webpReport.isAnimated).toBe(true);
    const webpDiag = webpReport.diagnostics.find((d) => d.code === 'animated-webp');
    expect(webpDiag?.severity).toBe('warn');
  });

  it('bomb-dims.png (66 B, 30000x30000) is refused safely before decoding', async () => {
    const bytes = readFixture('bomb-dims.png');
    expect(bytes.byteLength).toBe(66);

    const header = inspectMagicAndHeader(bytes);
    expect(header.width).toBe(30000);
    expect(header.height).toBe(30000);
    expect(header.exceedsInputCap).toBe(true);
    expect(header.isCompressionBomb).toBe(true);

    const report = checkFile(bytes, 'bomb-dims.png', 'image/png', {
      maxBytes: 200_000,
      formats: ['png'],
    });
    expect(report.passesRule).toBe(false);
    expect(diagnosticCodes(report)).toContain('exceeds-input-cap');

    await expect(png.decode(bytes, decodeOpts)).rejects.toThrow(CodecError);
    await expect(png.decode(bytes, decodeOpts)).rejects.toMatchObject({
      code: 'exceeds-input-cap',
    });
  });

  it('zero-byte, truncated, and corrupt files produce specific errors', () => {
    const zeroReport = checkFile(readFixture('zero-byte.jpg'), 'zero-byte.jpg', 'image/jpeg');
    expect(diagnosticCodes(zeroReport)).toContain('zero-byte');

    const truncJpg = checkFile(readFixture('truncated.jpg'), 'truncated.jpg', 'image/jpeg');
    expect(truncJpg.isTruncated).toBe(true);
    expect(diagnosticCodes(truncJpg)).toContain('truncated-file');

    const truncPng = checkFile(readFixture('truncated.png'), 'truncated.png', 'image/png');
    expect(truncPng.isTruncated).toBe(true);
    expect(diagnosticCodes(truncPng)).toContain('truncated-file');

    const corrupt = checkFile(readFixture('corrupt-random.jpg'), 'corrupt-random.jpg', 'image/jpeg');
    const corruptCodes = diagnosticCodes(corrupt);
    expect(
      corruptCodes.includes('corrupt-header') || corruptCodes.includes('format-unsupported'),
    ).toBe(true);
    expect(corrupt.diagnostics.some((d) => d.severity === 'error')).toBe(true);
  });

  it('png-renamed-as.jpg and fake-heic-renamed.jpg flag format mismatch', () => {
    const pngAsJpg = checkFile(readFixture('png-renamed-as.jpg'), 'png-renamed-as.jpg', 'image/jpeg');
    expect(pngAsJpg.detectedFormat).toBe('png');
    expect(pngAsJpg.filename.reasons).toContain('ext-mismatch');
    expect(diagnosticCodes(pngAsJpg)).toContain('format-mismatch');

    const heicAsJpg = checkFile(
      readFixture('fake-heic-renamed.jpg'),
      'fake-heic-renamed.jpg',
      'image/jpeg',
    );
    expect(heicAsJpg.detectedFormat).toBe('heic');
    expect(heicAsJpg.filename.reasons).toContain('ext-mismatch');
    expect(diagnosticCodes(heicAsJpg)).toContain('format-mismatch');
  });

  it('Devanagari long filename flags risky filename and produces clean ASCII name', () => {
    const name = 'आवेदन_फ़ोटो_बहुत_लंबा_नाम_2026.jpg';
    const report = checkFile(readFixture(name), name, 'image/jpeg');
    expect(report.filename.isRisky).toBe(true);
    expect(report.filename.reasons).toContain('non-ascii');
    expect(diagnosticCodes(report)).toContain('risky-filename');
    expect(report.filename.safeAscii).toMatch(/^[a-z0-9._-]+\.jpg$/);
    expect(report.filename.safeAscii.length).toBeLessThanOrEqual(64);
  });

  it('pdf-locked.pdf detects encrypted=true (pdf-locked); pdf-unlocked.pdf detects encrypted=false', () => {
    const locked = checkFile(readFixture('pdf-locked.pdf'), 'pdf-locked.pdf', 'application/pdf');
    expect(locked.detectedFormat).toBe('pdf');
    expect(locked.pdf?.encrypted).toBe(true);
    expect(diagnosticCodes(locked)).toContain('pdf-locked');

    const unlocked = checkFile(readFixture('pdf-unlocked.pdf'), 'pdf-unlocked.pdf', 'application/pdf');
    expect(unlocked.detectedFormat).toBe('pdf');
    expect(unlocked.pdf?.encrypted).toBe(false);
    expect(diagnosticCodes(unlocked)).not.toContain('pdf-locked');
  });

  it('transparent-logo.png detects transparency and compositeOntoBackground fills opaque white', async () => {
    const bytes = readFixture('transparent-logo.png');
    const report = checkFile(bytes, 'transparent-logo.png', 'image/png');
    expect(report.hasTransparency).toBe(true);
    expect(diagnosticCodes(report)).toContain('has-transparency');

    const decoded = await png.decode(bytes, decodeOpts);
    expect(decoded.hadAlpha).toBe(true);

    const composited = compositeOntoBackground(decoded.pixels, '#FFFFFF');
    expect(composited.hadAlpha).toBe(true);
    expect(composited.pixels.width).toBe(512);
    expect(composited.pixels.height).toBe(512);

    let allOpaque = true;
    for (let i = 3; i < composited.pixels.data.length; i += 4) {
      if (composited.pixels.data[i] !== 255) {
        allOpaque = false;
        break;
      }
    }
    expect(allOpaque).toBe(true);
    // Corner pixel of transparent logo is alpha=0 in source -> pure white after compositing.
    expect(decoded.pixels.data[3]).toBe(0);
    expect(composited.pixels.data[0]).toBe(255);
    expect(composited.pixels.data[1]).toBe(255);
    expect(composited.pixels.data[2]).toBe(255);
    expect(composited.pixels.data[3]).toBe(255);
  });

  it('quantette.wasm and upng-js quantize flat-graphic.png & screenshot-ui.png and ssimulacra2.wasm scores them', async () => {
    expect(await quantette.isAvailable()).toBe(true);
    expect(await upng.isAvailable()).toBe(true);
    expect(await ssim2.isAvailable()).toBe(true);

    for (const filename of ['flat-graphic.png', 'screenshot-ui.png'] as const) {
      const refDecoded = await png.decode(readFixture(filename), decodeOpts);
      const qRes = await quantette.quantize(refDecoded.pixels, 64, 0);
      const uRes = await upng.quantize(refDecoded.pixels, 64);

      expect(qRes.paletteSize, `${filename} quantette palette`).toBeLessThanOrEqual(64);
      expect(readPngPaletteSize(qRes.bytes), `${filename} quantette PLTE`).toBeLessThanOrEqual(64);
      expect(uRes.paletteSize, `${filename} upng palette`).toBeLessThanOrEqual(64);

      const qDecoded = await png.decode(qRes.bytes, decodeOpts);
      const uDecoded = await png.decode(uRes.bytes, decodeOpts);
      expect(qDecoded.pixels.width).toBe(refDecoded.pixels.width);
      expect(qDecoded.pixels.height).toBe(refDecoded.pixels.height);
      expect(uDecoded.pixels.width).toBe(refDecoded.pixels.width);
      expect(uDecoded.pixels.height).toBe(refDecoded.pixels.height);

      const qScore = await ssim2.score(refDecoded.pixels, qDecoded.pixels, {
        tileSize: 256,
        maxTiles: 5,
      });
      const uScore = await ssim2.score(refDecoded.pixels, uDecoded.pixels, {
        tileSize: 256,
        maxTiles: 5,
      });

      expect(Number.isFinite(qScore.score), `${filename} quantette ssim2`).toBe(true);
      expect(qScore.score).toBeLessThanOrEqual(100);
      expect(Number.isFinite(uScore.score), `${filename} upng ssim2`).toBe(true);
      expect(uScore.score).toBeLessThanOrEqual(100);
    }
  }, 30_000);
});
