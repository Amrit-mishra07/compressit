import { PDFDocument } from '@cantoo/pdf-lib';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { loadWasmModule } from '../../codecs/__tests__/load-wasm';
import { MozJpegCodec, initJpegEncode } from '../../codecs/jpeg';
import { computeTargetBand } from '../../core/bytes';
import type { PixelBuffer } from '../../types/codecs';
import type { PdfAnalysis, PdfCompressOptions, PdfEngineContext, PdfEngineProgress } from '../../types/pdf';
import { RasterizeSmallestEngine } from '../engines/rasterizeSmallest';

function makeSyntheticPage(width: number, height: number, seedBase: number): PixelBuffer {
  const data = new Uint8ClampedArray(width * height * 4);
  let seed = seedBase >>> 0;
  const rnd = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return (seed >>> 24) & 0xff;
  };
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const band = ((y >> 4) & 1) === 0 ? 230 : 200;
      const n = (rnd() & 15) - 7;
      data[i] = Math.max(0, Math.min(255, Math.round(band - (x / width) * 50 + n)));
      data[i + 1] = Math.max(0, Math.min(255, Math.round(band - (y / height) * 40 + n)));
      data[i + 2] = Math.max(0, Math.min(255, Math.round(band - 20 + n)));
      data[i + 3] = 255;
    }
  }
  return { data, width, height, colorSpace: 'srgb' };
}

function makeCtx(
  codec: MozJpegCodec,
  overrides: {
    analysis?: Partial<PdfAnalysis>;
    options?: Partial<PdfCompressOptions>;
    targetMaxBytes?: number | null;
    isCancelled?: () => boolean;
    onProgress?: (u: PdfEngineProgress) => void;
  } = {},
): PdfEngineContext {
  const dummy = new Uint8Array([0x25, 0x50, 0x44, 0x46]);
  const analysis: PdfAnalysis = {
    filename: 'doc.pdf',
    pdfVersion: '1.7',
    pageCount: 2,
    docClass: 'mixed',
    pages: [
      {
        index: 0,
        widthPt: 300,
        heightPt: 400,
        rotationDeg: 0,
        isGiant: false,
        isScanPage: false,
        hasText: true,
        hasInvisibleOcrText: false,
        textChars: 100,
        hasDevanagari: false,
        imageCount: 1,
      },
      {
        index: 1,
        widthPt: 200,
        heightPt: 300,
        rotationDeg: 0,
        isGiant: false,
        isScanPage: false,
        hasText: true,
        hasInvisibleOcrText: false,
        textChars: 80,
        hasDevanagari: false,
        imageCount: 1,
      },
    ],
    bytes: {
      totalBytes: 500_000,
      imagesBytes: 400_000,
      compressibleImagesBytes: 400_000,
      passthroughImagesBytes: 0,
      fontsBytes: 50_000,
      attachmentsBytes: 0,
      otherBytes: 50_000,
      imageCount: 2,
      uniqueImageCount: 2,
      sharedImageCount: 0,
      smaskPairCount: 0,
    },
    text: {
      hasTextLayer: true,
      pagesWithText: 2,
      totalChars: 180,
      hasInvisibleOcrText: false,
      hasDevanagari: false,
    },
    forms: { kind: 'none', fieldCount: 0, hasSignatureFields: false, needsAppearances: false },
    signatures: { present: false, count: 0, hasByteRange: false, fieldNames: [] },
    attachments: { hasEmbeddedFiles: false, embeddedFileCount: 0, isPortfolio: false, names: [] },
    encryption: { kind: 'none' },
    xrefRecovered: false,
    floor: { floorBytes: 100_000, exceedsTarget: false, dominantFactors: [] },
    diagnostics: [],
    ...overrides.analysis,
  };
  return {
    originalBytes: dummy,
    workingBytes: dummy,
    analysis,
    targetBand:
      overrides.targetMaxBytes === null
        ? null
        : computeTargetBand({ minBytes: 0, maxBytes: overrides.targetMaxBytes ?? 28_000 }),
    options: {
      target:
        overrides.targetMaxBytes === null
          ? { mode: 'none' }
          : { mode: 'max', maxBytes: overrides.targetMaxBytes ?? 28_000 },
      qualityPreset: 'balanced',
      stripMetadata: false,
      safeAsciiFilename: false,
      confirmBreakSignatures: false,
      allowFlattenForms: false,
      allowDropAttachments: false,
      allowGhostscriptDownload: true,
      allowMrc: true,
      allowRasterizeSmallest: false,
      isMobile: false,
      canvasTrusted: true,
      ...overrides.options,
    },
    codecs: {
      decodeImage: (_fmt, bytes, opts) =>
        codec.decode(bytes, { allowCanvas: false, maxInputPixels: opts?.maxInputPixels ?? 64_000_000 }),
      encodeImage: (pixels, opts) => codec.encode(pixels, opts),
      resize: async (p) => p,
      getMetric: async () => null,
    },
    isCancelled: overrides.isCancelled ?? (() => false),
    onProgress: overrides.onProgress ?? (() => undefined),
  };
}

describe('RasterizeSmallestEngine', () => {
  let mozjpeg: MozJpegCodec;

  beforeAll(async () => {
    await initJpegEncode(
      loadWasmModule('node_modules/@jsquash/jpeg/codec/enc/mozjpeg_enc.wasm'),
    );
    mozjpeg = new MozJpegCodec();
  });

  it('HARD GUARD: returns null and never calls renderPage unless allowRasterizeSmallest === true', async () => {
    const renderPage = vi.fn(async (_i: number, w: number, h: number) => makeSyntheticPage(w, h, 1));
    const engine = new RasterizeSmallestEngine({ renderPage });

    const ctxDefault = makeCtx(mozjpeg, { options: { allowRasterizeSmallest: false } });
    expect(engine.requiresExplicitOptIn).toBe(true);
    expect(engine.checkAvailability(ctxDefault).available).toBe(false);
    expect(await engine.run(ctxDefault)).toBeNull();
    expect(renderPage).not.toHaveBeenCalled();
  });

  it('blocks signed, form, or attachment PDFs without explicit confirmation', async () => {
    const renderPage = vi.fn(async (_i: number, w: number, h: number) => makeSyntheticPage(w, h, 1));
    const engine = new RasterizeSmallestEngine({ renderPage });

    expect(
      engine.checkAvailability(
        makeCtx(mozjpeg, {
          options: { allowRasterizeSmallest: true, confirmBreakSignatures: false },
          analysis: { signatures: { present: true, count: 1, hasByteRange: true, fieldNames: ['S1'] } },
        }),
      ),
    ).toEqual({ available: false, skipReason: 'pdf-gs-skipped-signatures' });

    expect(
      engine.checkAvailability(
        makeCtx(mozjpeg, {
          options: { allowRasterizeSmallest: true, allowFlattenForms: false },
          analysis: {
            forms: { kind: 'acroform', fieldCount: 1, hasSignatureFields: false, needsAppearances: false },
          },
        }),
      ),
    ).toEqual({ available: false, skipReason: 'pdf-gs-skipped-forms' });
  });

  it('rasterizes via MozJPEG preserving exact page sizes, warning, and targetBand', async () => {
    const renderPage = vi.fn(async (idx: number, w: number, h: number) =>
      makeSyntheticPage(w, h, 100 + idx * 77),
    );
    const progress: PdfEngineProgress[] = [];
    const engine = new RasterizeSmallestEngine({ renderPage });
    const targetMax = 25_000;

    const out = await engine.run(
      makeCtx(mozjpeg, {
        options: { allowRasterizeSmallest: true },
        targetMaxBytes: targetMax,
        onProgress: (u) => progress.push(u),
      }),
    );

    expect(out).not.toBeNull();
    expect(out!.engineId).toBe('rasterize-smallest');
    expect(out!.rasterized).toBe(true);
    expect(out!.preservesTextLayer).toBe(false);
    expect(out!.preservesForms).toBe(false);
    expect(out!.preservesLinksAndBookmarks).toBe(false);
    expect(out!.warnings.some((w) => w.code === 'pdf-rasterize-warning')).toBe(true);
    expect(out!.bytes.byteLength).toBeLessThanOrEqual(targetMax);
    expect(progress.some((p) => p.page === 1 && p.totalPages === 2)).toBe(true);
    expect(progress.some((p) => p.page === 2 && p.totalPages === 2)).toBe(true);

    const rebuilt = await PDFDocument.load(out!.bytes);
    expect(rebuilt.getPageCount()).toBe(2);
    const p0 = rebuilt.getPage(0).getSize();
    const p1 = rebuilt.getPage(1).getSize();
    expect(Math.abs(p0.width - 300)).toBeLessThan(0.1);
    expect(Math.abs(p0.height - 400)).toBeLessThan(0.1);
    expect(Math.abs(p1.width - 200)).toBeLessThan(0.1);
    expect(Math.abs(p1.height - 300)).toBeLessThan(0.1);
  });

  it('respects cancellation mid-run', async () => {
    let calls = 0;
    const engine = new RasterizeSmallestEngine({
      renderPage: async (_i, w, h) => {
        calls++;
        return makeSyntheticPage(w, h, 7);
      },
    });
    const out = await engine.run(
      makeCtx(mozjpeg, {
        options: { allowRasterizeSmallest: true },
        isCancelled: () => calls >= 1,
      }),
    );
    expect(out).toBeNull();
  });
});
