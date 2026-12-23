import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { PDFDocument, PDFName, PDFRawStream, PDFRef } from '@cantoo/pdf-lib';
import {
  createCanvas,
  DOMMatrix as NapiDOMMatrix,
  ImageData as NapiImageData,
  Path2D as NapiPath2D,
} from '@napi-rs/canvas';
import {
  MozJpegCodec,
  Ssimulacra2Metric,
  createCodecRegistry,
  detectCanvasNoise,
  initJpegDecode,
  initJpegEncode,
  initOxipng,
  initQuantetteFromBytes,
  initResize,
  initSsimulacra2FromBytes,
  initWebpDecode,
  initWebpEncode,
  resetCanvasProbeCache,
} from '../../src/codecs/index';
import { loadWasmBytes, loadWasmModule } from '../../src/codecs/__tests__/load-wasm';
import { computeTargetBand, kbToMaxBytes } from '../../src/core/bytes';
import {
  GhostscriptEngine,
  LosslessCleanupEngine,
  MrcScanEngine,
  PdfAnalyzeError,
  PdfPipelineError,
  RasterizeSmallestEngine,
  SurgicalImagesEngine,
  analyzePdf,
  comparePageText,
  extractPageText,
  initGsFromDisk,
  isGsWasmReady,
  openPdfJsDocument,
  parseJpegSofComponents,
  renderPageToPixels,
  resetGsLoaderForTests,
  runPdfPipeline,
  verifyPdfCandidate,
} from '../../src/pdf/index';
import type { PdfCompressOptions, PdfEngineContext, PdfEngineProgress } from '../../src/types/pdf';

interface PdfManifestFixture {
  filename: string;
  path: string;
  role: string;
  pages: number;
  bytes: number;
  flags: string[];
  sha256: string;
  password?: string;
  ownerPassword?: string;
  userPassword?: string;
  verified?: Record<string, unknown>;
}

interface PdfCorpusManifest {
  schemaVersion: number;
  fixtureCount: number;
  fixtures: PdfManifestFixture[];
}

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const FIXTURES_DIR = path.join(REPO_ROOT, 'tests', 'fixtures', 'pdf', 'generated');
const MANIFEST_PATH = path.join(REPO_ROOT, 'tests', 'corpus', 'pdf-manifest.json');
const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8')) as PdfCorpusManifest;

function readFixture(filename: string): Uint8Array {
  return new Uint8Array(fs.readFileSync(path.join(FIXTURES_DIR, filename)));
}

function defaultOptions(overrides: Partial<PdfCompressOptions> = {}): PdfCompressOptions {
  return {
    target: { mode: 'max', maxBytes: kbToMaxBytes(500), kbValue: 500, unit: 'kb' },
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
    ...overrides,
  };
}

interface BenchmarkRow {
  fixture: string;
  target: string;
  origBytes: number;
  outBytes: number;
  ratioPct: string;
  engine: string;
  outcome: string;
  worstSsim2: number | null;
  elapsedMs: number;
  verifyPassed: boolean | null;
}

const benchmarkRows: BenchmarkRow[] = [];

function recordBenchmark(
  fixture: string,
  target: string,
  res: {
    originalBytes: number;
    outputBytes: number;
    chosenEngine: string;
    outcome: string;
    worstPageScore?: number;
    elapsedMs: number;
    verify?: { passed: boolean };
  },
): void {
  benchmarkRows.push({
    fixture,
    target,
    origBytes: res.originalBytes,
    outBytes: res.outputBytes,
    ratioPct: `${((res.outputBytes / Math.max(1, res.originalBytes)) * 100).toFixed(1)}%`,
    engine: res.chosenEngine,
    outcome: res.outcome,
    worstSsim2:
      typeof res.worstPageScore === 'number' && Number.isFinite(res.worstPageScore)
        ? Number(res.worstPageScore.toFixed(2))
        : null,
    elapsedMs: res.elapsedMs,
    verifyPassed: res.verify ? res.verify.passed : null,
  });
}

async function countSmaskPairs(bytes: Uint8Array): Promise<number> {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false, preserveXFA: true });
  let pairs = 0;
  for (const [, obj] of doc.context.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFRawStream)) continue;
    const subtype = doc.context.lookup(obj.dict.get(PDFName.of('Subtype')));
    if (subtype instanceof PDFName && subtype.decodeText() === 'Image') {
      const smask = obj.dict.get(PDFName.of('SMask'));
      if (smask instanceof PDFRef && doc.context.lookup(smask) instanceof PDFRawStream) {
        pairs += 1;
      }
    }
  }
  return pairs;
}

async function inspectImageXObjects(bytes: Uint8Array): Promise<
  {
    ref: string;
    width: number | undefined;
    height: number | undefined;
    colorSpace: string;
    filter: string;
    sofComponents: number | null;
    rawLen: number;
  }[]
> {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false, preserveXFA: true });
  const out: {
    ref: string;
    width: number | undefined;
    height: number | undefined;
    colorSpace: string;
    filter: string;
    sofComponents: number | null;
    rawLen: number;
  }[] = [];
  for (const [ref, obj] of doc.context.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFRawStream)) continue;
    const subtype = doc.context.lookup(obj.dict.get(PDFName.of('Subtype')));
    if (!(subtype instanceof PDFName) || subtype.decodeText() !== 'Image') continue;
    const filterObj = doc.context.lookup(obj.dict.get(PDFName.of('Filter')));
    const filter = filterObj instanceof PDFName ? filterObj.decodeText() : String(filterObj ?? '');
    const csObj = doc.context.lookup(obj.dict.get(PDFName.of('ColorSpace')));
    const colorSpace = csObj instanceof PDFName ? csObj.decodeText() : String(csObj ?? '');
    const wObj = obj.dict.get(PDFName.of('Width'));
    const hObj = obj.dict.get(PDFName.of('Height'));
    const width = wObj && 'asNumber' in wObj ? Number((wObj as { asNumber: () => number }).asNumber()) : undefined;
    const height = hObj && 'asNumber' in hObj ? Number((hObj as { asNumber: () => number }).asNumber()) : undefined;
    const sofComponents = filter === 'DCTDecode' ? parseJpegSofComponents(obj.contents) : null;
    out.push({
      ref: ref.toString(),
      width,
      height,
      colorSpace,
      filter,
      sofComponents,
      rawLen: obj.contents.byteLength,
    });
  }
  return out;
}

async function hasInvisible3TrTextOnPage(bytes: Uint8Array, pageIndex: number): Promise<boolean> {
  const opened = await openPdfJsDocument(bytes);
  if (!opened.ok) return false;
  try {
    const page = await opened.doc.getPage(pageIndex + 1);
    try {
      const ops = await page.getOperatorList();
      let renderMode = 0;
      const stack: number[] = [];
      const textOps = new Set([44, 45, 46, 47]);
      for (let i = 0; i < Math.min(ops.fnArray.length, ops.argsArray.length); i++) {
        const fn = ops.fnArray[i]!;
        if (fn === 10) stack.push(renderMode);
        else if (fn === 11) renderMode = stack.pop() ?? 0;
        else if (fn === 38) {
          const args = ops.argsArray[i];
          if (Array.isArray(args) && typeof args[0] === 'number') renderMode = args[0];
        } else if (renderMode === 3 && textOps.has(fn)) {
          return true;
        }
      }
      return false;
    } finally {
      page.cleanup();
    }
  } finally {
    await opened.destroy();
  }
}

async function extractAllPageTexts(bytes: Uint8Array, password?: string): Promise<string[]> {
  const opened = await openPdfJsDocument(bytes, { password });
  if (!opened.ok) {
    throw new Error(`Failed to open PDF for text extraction: ${opened.kind} ${opened.message}`);
  }
  try {
    const texts: string[] = [];
    for (let i = 0; i < opened.doc.numPages; i++) {
      const page = await opened.doc.getPage(i + 1);
      try {
        texts.push(await extractPageText(page));
      } finally {
        page.cleanup();
      }
    }
    return texts;
  } finally {
    await opened.destroy();
  }
}

const savedGlobals: Record<string, unknown> = {};

function installNodeCanvasGlobals(): void {
  const g = globalThis as Record<string, unknown>;
  for (const key of ['OffscreenCanvas', 'document', 'DOMMatrix', 'Path2D', 'ImageData']) {
    savedGlobals[key] = g[key];
  }
  // Delete OffscreenCanvas so pdfjs sets isOffscreenCanvasSupported=false in Node;
  // wrapping @napi-rs/canvas as OffscreenCanvas drops Flate/scan/JPEG image draws in pdfjs v6.
  delete g.OffscreenCanvas;
  g.DOMMatrix = g.DOMMatrix ?? NapiDOMMatrix;
  g.Path2D = g.Path2D ?? NapiPath2D;
  g.ImageData = g.ImageData ?? NapiImageData;
  g.document = {
    createElement(tag: string) {
      if (tag === 'canvas') {
        return createCanvas(1, 1);
      }
      throw new Error(`Unsupported createElement(${tag}) in Node canvas shim`);
    },
  };
}

function restoreNodeCanvasGlobals(): void {
  const g = globalThis as Record<string, unknown>;
  for (const [key, val] of Object.entries(savedGlobals)) {
    if (val === undefined) {
      delete g[key];
    } else {
      g[key] = val;
    }
  }
}

describe('Stage 2 PDF corpus integration (19 real fixtures + real WASM + GS 10.06.0)', () => {
  let codecs: ReturnType<typeof createCodecRegistry>;
  let gsReady = false;

  async function ensureGs(): Promise<void> {
    if (!gsReady) {
      await initGsFromDisk('public/wasm/gs/gs.js', 'public/wasm/gs/gs.wasm');
      gsReady = true;
    }
  }

  beforeAll(async () => {
    installNodeCanvasGlobals();
    resetCanvasProbeCache();
    resetGsLoaderForTests();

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

    const probe = detectCanvasNoise();
    expect(probe.trusted, `Expected napi-rs/canvas to pass detectCanvasNoise(): ${JSON.stringify(probe)}`).toBe(true);

    codecs = createCodecRegistry({ canvasProbe: probe });
    expect(await codecs.getMetric()).toBeInstanceOf(Ssimulacra2Metric);
    expect(codecs.jpeg).toBeInstanceOf(MozJpegCodec);
  }, 60_000);

  afterAll(() => {
    console.log('\n=== STAGE 2 BENCHMARK SUMMARY ===');
    console.log(JSON.stringify(benchmarkRows, null, 2));
    resetGsLoaderForTests();
    restoreNodeCanvasGlobals();
  });

  it('manifest matches all 19 generated PDF fixtures on disk', () => {
    expect(manifest.fixtureCount).toBe(19);
    expect(manifest.fixtures).toHaveLength(19);
    for (const fixture of manifest.fixtures) {
      const fullPath = path.join(REPO_ROOT, fixture.path);
      expect(fs.existsSync(fullPath), `missing fixture: ${fixture.filename}`).toBe(true);
      expect(fs.statSync(fullPath).size, `size mismatch: ${fixture.filename}`).toBe(fixture.bytes);
    }
  });

  it('photo-heavy.pdf: compresses under 500 KB and 200 KB via Engine 2 with zero GS fetch', async () => {
    const bytes = readFixture('photo-heavy.pdf');
    expect(isGsWasmReady()).toBe(false);

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(() => {
      throw new Error('Unexpected fetch during Engine 2 surgical-images run!');
    });

    try {
      const analysis = await analyzePdf(bytes, 'photo-heavy.pdf', {
        target: { mode: 'max', maxBytes: kbToMaxBytes(500) },
        isMobile: false,
        canvasTrusted: true,
      });
      expect(analysis.pageCount).toBe(4);
      expect(analysis.bytes.sharedImageCount).toBeGreaterThanOrEqual(1);

      // 500 KB target
      const res500 = await runPdfPipeline(
        bytes,
        'photo-heavy.pdf',
        defaultOptions({
          target: { mode: 'max', maxBytes: kbToMaxBytes(500), kbValue: 500, unit: 'kb' },
          allowGhostscriptDownload: true,
        }),
        { codecs, cachedAnalysis: analysis },
      );
      recordBenchmark('photo-heavy.pdf', '500 KB', res500);
      expect(res500.chosenEngine).toBe('surgical-images');
      expect(res500.usedGhostscript).toBe(false);
      expect(res500.outputBytes).toBeLessThanOrEqual(500_000);
      expect(res500.outcome).toBe('met-target');
      expect(res500.verify?.passed).toBe(true);
      expect(res500.verify?.pageCountMatches).toBe(true);
      expect(res500.verify?.pageSizesMatch).toBe(true);
      expect(res500.verify?.pages).toHaveLength(4);
      expect(isGsWasmReady()).toBe(false);

      // 200 KB target
      const res200 = await runPdfPipeline(
        bytes,
        'photo-heavy.pdf',
        defaultOptions({
          target: { mode: 'max', maxBytes: kbToMaxBytes(200), kbValue: 200, unit: 'kb' },
          allowGhostscriptDownload: true,
        }),
        { codecs, cachedAnalysis: analysis },
      );
      recordBenchmark('photo-heavy.pdf', '200 KB', res200);
      expect(res200.chosenEngine).toBe('surgical-images');
      expect(res200.usedGhostscript).toBe(false);
      expect(res200.outputBytes).toBeLessThanOrEqual(200_000);
      expect(res200.outcome).toBe('met-target');
      expect(res200.verify?.passed).toBe(true);
      expect(res200.verify?.pageCountMatches).toBe(true);
      expect(res200.verify?.pageSizesMatch).toBe(true);
      expect(res200.verify?.pages).toHaveLength(4);
      expect(isGsWasmReady()).toBe(false);
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
    }
  }, 240_000);

  it('smask-image.pdf: compresses cleanly preserving paired /SMask (no blank/black/inverted page)', async () => {
    const bytes = readFixture('smask-image.pdf');
    const origPairs = await countSmaskPairs(bytes);
    expect(origPairs).toBe(1);

    const analysis = await analyzePdf(bytes, 'smask-image.pdf', {
      target: { mode: 'max', maxBytes: kbToMaxBytes(200) },
      isMobile: false,
      canvasTrusted: true,
    });
    expect(analysis.bytes.smaskPairCount).toBe(1);

    const res = await runPdfPipeline(
      bytes,
      'smask-image.pdf',
      defaultOptions({
        target: { mode: 'max', maxBytes: kbToMaxBytes(200), kbValue: 200, unit: 'kb' },
        allowGhostscriptDownload: false,
      }),
      { codecs, cachedAnalysis: analysis },
    );
    recordBenchmark('smask-image.pdf', '200 KB', res);

    expect(res.outputBytes).toBeLessThan(res.originalBytes);
    expect(res.chosenEngine).toBe('surgical-images');
    expect(res.verify?.passed).toBe(true);
    expect(res.verify?.rejectionCodes).toEqual([]);
    expect(res.verify?.pages[0]?.blankOrBlack).toBe(false);
    expect(res.verify?.pages[0]?.rejectionCodes).toEqual([]);
    expect(await countSmaskPairs(new Uint8Array(res.bytes))).toBe(1);
  }, 120_000);

  it('long-scan.pdf (12p, 2.6 MB): compresses cleanly, emits per-page progress, verify passes all 12 pages', async () => {
    const bytes = readFixture('long-scan.pdf');
    const progressEvents: { stage: string; update: PdfEngineProgress }[] = [];

    const analysis = await analyzePdf(bytes, 'long-scan.pdf', {
      target: { mode: 'max', maxBytes: kbToMaxBytes(500) },
      isMobile: false,
      canvasTrusted: true,
    });
    expect(analysis.pageCount).toBe(12);

    const res = await runPdfPipeline(
      bytes,
      'long-scan.pdf',
      defaultOptions({
        target: { mode: 'max', maxBytes: kbToMaxBytes(500), kbValue: 500, unit: 'kb' },
        allowGhostscriptDownload: false,
      }),
      {
        codecs,
        cachedAnalysis: analysis,
        onProgress: (stage, update) => progressEvents.push({ stage, update }),
      },
    );
    recordBenchmark('long-scan.pdf', '500 KB', res);

    expect(res.outputBytes).toBeLessThan(res.originalBytes);
    expect(res.verify?.passed).toBe(true);
    expect(res.verify?.pageCountMatches).toBe(true);
    expect(res.verify?.pageSizesMatch).toBe(true);
    expect(res.verify?.pages).toHaveLength(12);
    expect(res.verify?.pages.every((p) => p.passed)).toBe(true);

    const verifyPages = new Set(
      progressEvents
        .filter((e) => e.stage === 'verifying' && typeof e.update.page === 'number')
        .map((e) => e.update.page),
    );
    expect(verifyPages.size).toBe(12);
  }, 240_000);

  it('ocr-scan.pdf (2p): Engine 4 MRC runs and preserves OCR-TEST-2026 invisible 3 Tr text on both pages', async () => {
    const bytes = readFixture('ocr-scan.pdf');
    const analysis = await analyzePdf(bytes, 'ocr-scan.pdf', {
      target: { mode: 'max', maxBytes: kbToMaxBytes(100) },
      isMobile: false,
      canvasTrusted: true,
    });
    expect(analysis.pageCount).toBe(2);
    expect(analysis.text.hasInvisibleOcrText).toBe(true);
    expect(analysis.docClass).toBe('scan');

    const origTexts = await extractAllPageTexts(bytes);
    expect(origTexts[0]).toContain('OCR-TEST-2026');
    expect(origTexts[1]).toContain('OCR-TEST-2026');
    expect(await hasInvisible3TrTextOnPage(bytes, 0)).toBe(true);
    expect(await hasInvisible3TrTextOnPage(bytes, 1)).toBe(true);

    // Run Engine 4 MRC directly against ocr-scan.pdf using real pdfjs page renderer
    const opened = await openPdfJsDocument(bytes);
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;
    let mrcOutBytes: Uint8Array | null = null;
    try {
      const mrcEngine = new MrcScanEngine({
        renderPage: async (pageIndex, targetW, targetH) => {
          const rendered = await renderPageToPixels(
            opened.doc,
            pageIndex,
            Math.max(1, targetW * targetH),
            Math.max(1, Math.max(targetW, targetH)),
            { canvasTrusted: true },
          );
          return rendered.pixels;
        },
      });
      const mrcCtx: PdfEngineContext = {
        originalBytes: bytes,
        workingBytes: bytes,
        analysis,
        targetBand: computeTargetBand({ maxBytes: kbToMaxBytes(100) }),
        options: defaultOptions({
          target: { mode: 'max', maxBytes: kbToMaxBytes(100) },
          allowGhostscriptDownload: false,
          allowMrc: true,
        }),
        codecs,
        isCancelled: () => false,
        onProgress: () => undefined,
      };
      expect(mrcEngine.checkAvailability(mrcCtx).available).toBe(true);
      const mrcOutput = await mrcEngine.run(mrcCtx);
      expect(mrcOutput, 'Expected MrcScanEngine to produce output for ocr-scan.pdf').not.toBeNull();
      if (mrcOutput) {
        mrcOutBytes = mrcOutput.bytes;
        expect(mrcOutput.engineId).toBe('mrc-scan');
        expect(mrcOutput.preservesTextLayer).toBe(true);
        expect(mrcOutput.stats.mrcPages).toBe(2);

        const mrcTexts = await extractAllPageTexts(mrcOutput.bytes);
        expect(mrcTexts[0]).toContain('OCR-TEST-2026');
        expect(mrcTexts[1]).toContain('OCR-TEST-2026');
        expect(await hasInvisible3TrTextOnPage(mrcOutput.bytes, 0)).toBe(true);
        expect(await hasInvisible3TrTextOnPage(mrcOutput.bytes, 1)).toBe(true);

        const mrcVerify = await verifyPdfCandidate(bytes, mrcOutput.bytes, { canvasTrusted: true });
        console.log('OCR MRC DIRECT:', {
          origBytes: bytes.byteLength,
          mrcBytes: mrcOutput.bytes.byteLength,
          mrcPages: mrcOutput.stats.mrcPages,
          verifyPassed: mrcVerify.passed,
          worstPageScore: mrcVerify.worstPageScore,
          rejectionCodes: mrcVerify.rejectionCodes,
        });
      }
    } finally {
      await opened.destroy();
    }

    // Also run full pipeline
    const res = await runPdfPipeline(
      bytes,
      'ocr-scan.pdf',
      defaultOptions({
        target: { mode: 'max', maxBytes: kbToMaxBytes(100), kbValue: 100, unit: 'kb' },
        allowGhostscriptDownload: false,
        allowMrc: true,
      }),
      { codecs, cachedAnalysis: analysis },
    );
    recordBenchmark('ocr-scan.pdf', '100 KB', res);

    const outTexts = await extractAllPageTexts(new Uint8Array(res.bytes));
    expect(outTexts[0]).toContain('OCR-TEST-2026');
    expect(outTexts[1]).toContain('OCR-TEST-2026');
    expect(await hasInvisible3TrTextOnPage(new Uint8Array(res.bytes), 0)).toBe(true);
    expect(await hasInvisible3TrTextOnPage(new Uint8Array(res.bytes), 1)).toBe(true);
    // If target was not yet met by Engine 2, pipeline must attempt Engine 4 MRC.
    if (res.outcome !== 'met-target') {
      expect(res.attempts.some((a) => a.engineId === 'mrc-scan')).toBe(true);
    } else {
      expect(res.chosenEngine).toBe('surgical-images');
    }
    if (res.verify) {
      expect(res.verify.passed).toBe(true);
    }
    expect(mrcOutBytes).not.toBeNull();
  }, 180_000);

  it('digital-vector.pdf: Engine 3 Ghostscript 10.06.0 runs cleanly (zero crash, valid PDF)', async () => {
    await ensureGs();
    const bytes = readFixture('digital-vector.pdf');
    const analysis = await analyzePdf(bytes, 'digital-vector.pdf', {
      target: { mode: 'max', maxBytes: kbToMaxBytes(25) },
      isMobile: false,
      canvasTrusted: true,
    });
    expect(analysis.docClass).toBe('digital');
    expect(analysis.pageCount).toBe(2);

    const gsEngine = new GhostscriptEngine();
    const gsCtx: PdfEngineContext = {
      originalBytes: bytes,
      workingBytes: bytes,
      analysis,
      targetBand: computeTargetBand({ maxBytes: kbToMaxBytes(25) }),
      options: defaultOptions({
        target: { mode: 'max', maxBytes: kbToMaxBytes(25) },
        allowGhostscriptDownload: true,
      }),
      codecs,
      isCancelled: () => false,
      onProgress: () => undefined,
    };
    const gsOut = await gsEngine.run(gsCtx);
    expect(gsOut, 'Expected GhostscriptEngine output for digital-vector.pdf').not.toBeNull();
    if (gsOut) {
      const opened = await openPdfJsDocument(gsOut.bytes);
      expect(opened.ok).toBe(true);
      if (opened.ok) {
        expect(opened.doc.numPages).toBe(2);
        await opened.destroy();
      }
      const gsVerify = await verifyPdfCandidate(bytes, gsOut.bytes, { canvasTrusted: true });
      console.log('DIGITAL-VECTOR GS DIRECT:', {
        origBytes: bytes.byteLength,
        gsBytes: gsOut.bytes.byteLength,
        verifyPassed: gsVerify.passed,
        worstPageScore: gsVerify.worstPageScore,
        rejectionCodes: gsVerify.rejectionCodes,
        elapsedMs: gsOut.stats.elapsedMs,
      });
    }

    const res = await runPdfPipeline(
      bytes,
      'digital-vector.pdf',
      defaultOptions({
        target: { mode: 'max', maxBytes: kbToMaxBytes(25), kbValue: 25, unit: 'kb' },
        allowGhostscriptDownload: true,
      }),
      { codecs, cachedAnalysis: analysis },
    );
    recordBenchmark('digital-vector.pdf', '25 KB', res);
    expect(res.outputBytes).toBeLessThanOrEqual(res.originalBytes);
    const outOpen = await openPdfJsDocument(new Uint8Array(res.bytes));
    expect(outOpen.ok).toBe(true);
    if (outOpen.ok) {
      expect(outOpen.doc.numPages).toBe(2);
      await outOpen.destroy();
    }
    if (res.verify) {
      expect(res.verify.passed).toBe(true);
    }
  }, 120_000);

  it('hindi-text.pdf: detects hasDevanagari, tests Ghostscript Devanagari conjunct hazard, and verifies textDiff/verifyPdfCandidate catches broken output', async () => {
    // Reuse initialized gsLoader cache directly (verifies fresh-Module-per-call fix after digital-vector.pdf).
    await ensureGs();
    const bytes = readFixture('hindi-text.pdf');
    const analysis = await analyzePdf(bytes, 'hindi-text.pdf', {
      target: { mode: 'max', maxBytes: kbToMaxBytes(15) },
      isMobile: false,
      canvasTrusted: true,
    });
    expect(analysis.pageCount).toBe(1);
    expect(analysis.text.hasDevanagari).toBe(true);
    expect(analysis.pages[0]?.hasDevanagari).toBe(true);

    const [origText] = await extractAllPageTexts(bytes);
    expect(origText).toBeTruthy();

    // Run Ghostscript 10.06.0 directly on hindi-text.pdf
    const gsEngine = new GhostscriptEngine();
    const gsOut = await gsEngine.run({
      originalBytes: bytes,
      workingBytes: bytes,
      analysis,
      targetBand: null, // single pass balanced
      options: defaultOptions({
        target: { mode: 'none' },
        allowGhostscriptDownload: true,
      }),
      codecs,
      isCancelled: () => false,
      onProgress: () => undefined,
    });
    expect(gsOut).not.toBeNull();

    const [gsText] = await extractAllPageTexts(gsOut!.bytes);
    const diff = comparePageText(origText!, gsText!);
    const verifyReport = await verifyPdfCandidate(bytes, gsOut!.bytes, { canvasTrusted: true });

    console.log('HINDI GS CHECK:', {
      origBytes: bytes.byteLength,
      gsBytes: gsOut!.bytes.byteLength,
      origSample: origText!.slice(0, 120),
      gsSample: gsText!.slice(0, 120),
      diffPassed: diff.passed,
      similarity: diff.similarity,
      charSimilarity: diff.charSimilarity,
      tokenSimilarity: diff.tokenSimilarity,
      devanagariRecall: diff.devanagariRecall,
      newReplacementChars: diff.newReplacementChars,
      newPuaChars: diff.newPuaChars,
      diffRejectionCodes: diff.rejectionCodes,
      verifyPassed: verifyReport.passed,
      verifyRejectionCodes: verifyReport.rejectionCodes,
      worstPageScore: verifyReport.worstPageScore,
    });

    // If GS mangled Devanagari (different extracted text), verifyPdfCandidate & textDiff MUST catch & reject it!
    const gsChangedText = origText!.trim() !== gsText!.trim();
    if (gsChangedText) {
      expect(diff.passed, 'Expected comparePageText to reject mangled GS Devanagari output').toBe(false);
      expect(diff.rejectionCodes).toContain('pdf-verify-devanagari-broken');
      expect(verifyReport.passed, 'Expected verifyPdfCandidate to reject mangled GS Devanagari output').toBe(false);
      expect(verifyReport.rejectionCodes).toContain('pdf-verify-devanagari-broken');
    }

    // Also run full pipeline with aggressive target so GS is attempted, and confirm broken GS is never accepted.
    const pipeRes = await runPdfPipeline(
      bytes,
      'hindi-text.pdf',
      defaultOptions({
        target: { mode: 'max', maxBytes: kbToMaxBytes(10), kbValue: 10, unit: 'kb' },
        allowGhostscriptDownload: true,
      }),
      { codecs, cachedAnalysis: analysis },
    );
    const gsAttempt = pipeRes.attempts.find((a) => a.engineId === 'ghostscript');
    console.log('HINDI PIPELINE RESULT:', {
      chosenEngine: pipeRes.chosenEngine,
      outcome: pipeRes.outcome,
      origBytes: pipeRes.originalBytes,
      outBytes: pipeRes.outputBytes,
      gsAttempt,
    });
    if (!verifyReport.passed) {
      expect(pipeRes.chosenEngine).not.toBe('ghostscript');
    }
    if (pipeRes.verify) {
      expect(pipeRes.verify.textPassed).toBe(true);
    }
  }, 120_000);

  it('signed-pdf.pdf: detected signed, blocks modification without confirmBreakSignatures, warns when confirmed', async () => {
    await ensureGs();
    const bytes = readFixture('signed-pdf.pdf');
    const analysis = await analyzePdf(bytes, 'signed-pdf.pdf', {
      target: { mode: 'max', maxBytes: kbToMaxBytes(5) },
      isMobile: false,
      canvasTrusted: true,
    });
    expect(analysis.signatures.present).toBe(true);
    expect(analysis.signatures.hasByteRange).toBe(true);
    expect(analysis.diagnostics.some((d) => d.code === 'pdf-signed-warning')).toBe(true);

    // Without confirmBreakSignatures: bytes MUST be untouched!
    const blocked = await runPdfPipeline(
      bytes,
      'signed-pdf.pdf',
      defaultOptions({
        target: { mode: 'max', maxBytes: kbToMaxBytes(5), kbValue: 5, unit: 'kb' },
        confirmBreakSignatures: false,
      }),
      { codecs, cachedAnalysis: analysis },
    );
    expect(blocked.outcome).toBe('kept-original');
    expect(blocked.chosenEngine).toBe('original');
    expect(Buffer.from(blocked.bytes).equals(Buffer.from(bytes))).toBe(true);
    expect(blocked.diagnostics.some((d) => d.code === 'pdf-signed-warning')).toBe(true);

    // With confirmBreakSignatures: engines are allowed to run and must still emit pdf-signed-warning if modified
    const confirmed = await runPdfPipeline(
      bytes,
      'signed-pdf.pdf',
      defaultOptions({
        target: { mode: 'max', maxBytes: kbToMaxBytes(5), kbValue: 5, unit: 'kb' },
        confirmBreakSignatures: true,
        allowFlattenForms: true,
      }),
      { codecs, cachedAnalysis: analysis },
    );
    console.log('SIGNED CONFIRMED:', {
      chosenEngine: confirmed.chosenEngine,
      outcome: confirmed.outcome,
      origBytes: confirmed.originalBytes,
      outBytes: confirmed.outputBytes,
      diagnostics: confirmed.diagnostics.map((d) => d.code),
      attempts: confirmed.attempts.map((a) => ({ id: a.engineId, bytes: a.outputBytes, verified: a.verified, reasons: a.skipOrRejectCodes })),
    });
    // Regardless of whether output shrank, if modified it must warn!
    if (confirmed.chosenEngine !== 'original') {
      expect(confirmed.diagnostics.some((d) => d.code === 'pdf-signed-warning')).toBe(true);
    } else {
      // Check that engines actually ran (not blocked by pdf-signed-warning)
      expect(confirmed.attempts.every((a) => !a.skipOrRejectCodes.includes('pdf-signed-warning'))).toBe(true);
    }
  }, 120_000);

  it('locked-open.pdf: password-required without pw, wrong-password on wrong pw, succeeds with test-open-123 (unlockedOutput: true)', async () => {
    const bytes = readFixture('locked-open.pdf');

    await expect(
      runPdfPipeline(bytes, 'locked-open.pdf', defaultOptions(), { codecs }),
    ).rejects.toMatchObject({
      name: PdfPipelineError.name,
      code: 'password-required',
    });

    await expect(
      runPdfPipeline(bytes, 'locked-open.pdf', defaultOptions({ password: 'wrong-password-xyz' }), {
        codecs,
      }),
    ).rejects.toMatchObject({
      name: PdfPipelineError.name,
      code: 'wrong-password',
    });

    const okAnalysis = await analyzePdf(bytes, 'locked-open.pdf', {
      password: 'test-open-123',
      target: { mode: 'max', maxBytes: kbToMaxBytes(500) },
      isMobile: false,
      canvasTrusted: true,
    });
    expect(okAnalysis.encryption.kind).toBe('open-password');
    expect(okAnalysis.pageCount).toBe(1);

    const res = await runPdfPipeline(
      bytes,
      'locked-open.pdf',
      defaultOptions({
        password: 'test-open-123',
        target: { mode: 'max', maxBytes: kbToMaxBytes(1), kbValue: 1, unit: 'kb' },
        allowGhostscriptDownload: false,
      }),
      { codecs, cachedAnalysis: okAnalysis },
    );
    console.log('LOCKED-OPEN UNLOCKED:', {
      chosenEngine: res.chosenEngine,
      outcome: res.outcome,
      origBytes: res.originalBytes,
      outBytes: res.outputBytes,
      unlockedOutput: res.unlockedOutput,
      diagnostics: res.diagnostics.map((d) => d.code),
      attempts: res.attempts.map((a) => ({ id: a.engineId, bytes: a.outputBytes, verified: a.verified, reasons: a.skipOrRejectCodes })),
    });
    expect(res.unlockedOutput).toBe(true);
    expect(res.diagnostics.some((d) => d.code === 'pdf-unlocked-output')).toBe(true);
  }, 120_000);

  it('restrictions-only.pdf: detected restrictions-only (never corrupt, never open-password)', async () => {
    const bytes = readFixture('restrictions-only.pdf');
    const analysis = await analyzePdf(bytes, 'restrictions-only.pdf', {
      target: { mode: 'max', maxBytes: kbToMaxBytes(500) },
      isMobile: false,
      canvasTrusted: true,
    });
    expect(analysis.encryption.kind).toBe('restrictions-only');
    expect(analysis.pageCount).toBe(1);
    expect(analysis.diagnostics.some((d) => d.code === 'pdf-restrictions-only')).toBe(true);

    const res = await runPdfPipeline(
      bytes,
      'restrictions-only.pdf',
      defaultOptions({
        target: { mode: 'max', maxBytes: kbToMaxBytes(1), kbValue: 1, unit: 'kb' },
        allowGhostscriptDownload: false,
      }),
      { codecs, cachedAnalysis: analysis },
    );
    expect(res.diagnostics.some((d) => d.code === 'pdf-restrictions-only')).toBe(true);
    expect(res.outputBytes).toBeLessThanOrEqual(res.originalBytes);
  }, 120_000);

  it('fillable-form.pdf & xfa-form.pdf: detected accurately and NEVER silently flattened', async () => {
    await ensureGs();

    // fillable-form.pdf
    const fillableBytes = readFixture('fillable-form.pdf');
    const fillableAnalysis = await analyzePdf(fillableBytes, 'fillable-form.pdf', {
      target: { mode: 'max', maxBytes: kbToMaxBytes(2) },
      isMobile: false,
      canvasTrusted: true,
    });
    expect(fillableAnalysis.forms.kind).toBe('acroform');
    expect(fillableAnalysis.forms.fieldCount).toBe(3);

    const fillableRes = await runPdfPipeline(
      fillableBytes,
      'fillable-form.pdf',
      defaultOptions({
        target: { mode: 'max', maxBytes: kbToMaxBytes(2), kbValue: 2, unit: 'kb' },
        allowFlattenForms: false,
        allowGhostscriptDownload: true,
      }),
      { codecs, cachedAnalysis: fillableAnalysis },
    );
    expect(fillableRes.preservesForms).toBe(true);
    expect(fillableRes.diagnostics.some((d) => d.code === 'pdf-forms-preserved')).toBe(true);
    const gsFillableAttempt = fillableRes.attempts.find((a) => a.engineId === 'ghostscript');
    expect(gsFillableAttempt?.accepted).toBe(false);
    expect(gsFillableAttempt?.skipOrRejectCodes).toContain('pdf-gs-skipped-forms');
    const fillableOutDoc = await PDFDocument.load(new Uint8Array(fillableRes.bytes), {
      preserveXFA: true,
      updateMetadata: false,
    });
    expect(fillableOutDoc.getForm().getFields().length).toBe(3);

    // xfa-form.pdf
    const xfaBytes = readFixture('xfa-form.pdf');
    const xfaAnalysis = await analyzePdf(xfaBytes, 'xfa-form.pdf', {
      target: { mode: 'max', maxBytes: kbToMaxBytes(1) },
      isMobile: false,
      canvasTrusted: true,
    });
    expect(xfaAnalysis.forms.kind === 'xfa' || xfaAnalysis.forms.kind === 'both').toBe(true);
    expect(xfaAnalysis.diagnostics.some((d) => d.code === 'pdf-xfa-warning')).toBe(true);

    const xfaRes = await runPdfPipeline(
      xfaBytes,
      'xfa-form.pdf',
      defaultOptions({
        target: { mode: 'max', maxBytes: kbToMaxBytes(1), kbValue: 1, unit: 'kb' },
        allowFlattenForms: false,
        allowGhostscriptDownload: true,
      }),
      { codecs, cachedAnalysis: xfaAnalysis },
    );
    expect(xfaRes.preservesForms).toBe(true);
    expect(xfaRes.diagnostics.some((d) => d.code === 'pdf-xfa-warning')).toBe(true);
    const gsXfaAttempt = xfaRes.attempts.find((a) => a.engineId === 'ghostscript');
    expect(gsXfaAttempt?.accepted).toBe(false);
    expect(gsXfaAttempt?.skipOrRejectCodes).toContain('pdf-gs-skipped-forms');
    const xfaOutDoc = await PDFDocument.load(new Uint8Array(xfaRes.bytes), {
      preserveXFA: true,
      updateMetadata: false,
    });
    expect(xfaOutDoc.catalog.getAcroForm()?.dict.has(PDFName.of('XFA'))).toBe(true);
  }, 120_000);

  it('with-attachments.pdf: detected accurately and warns before dropping', async () => {
    await ensureGs();
    const bytes = readFixture('with-attachments.pdf');
    const analysis = await analyzePdf(bytes, 'with-attachments.pdf', {
      target: { mode: 'max', maxBytes: kbToMaxBytes(1) },
      isMobile: false,
      canvasTrusted: true,
    });
    expect(analysis.attachments.hasEmbeddedFiles).toBe(true);
    expect(analysis.attachments.embeddedFileCount).toBe(1);
    expect(analysis.attachments.names).toContain('synthetic-notes.csv');
    expect(analysis.diagnostics.some((d) => d.code === 'pdf-attachments-warning')).toBe(true);

    const res = await runPdfPipeline(
      bytes,
      'with-attachments.pdf',
      defaultOptions({
        target: { mode: 'max', maxBytes: kbToMaxBytes(1), kbValue: 1, unit: 'kb' },
        allowDropAttachments: false,
        allowGhostscriptDownload: true,
      }),
      { codecs, cachedAnalysis: analysis },
    );
    expect(res.droppedAttachments).toBe(false);
    const gsAttempt = res.attempts.find((a) => a.engineId === 'ghostscript');
    expect(gsAttempt?.accepted).toBe(false);
    expect(gsAttempt?.skipOrRejectCodes).toContain('pdf-gs-skipped-attachments');
    // Attachments survive when allowDropAttachments is false
    const opened = await openPdfJsDocument(new Uint8Array(res.bytes));
    expect(opened.ok).toBe(true);
    if (opened.ok) {
      const atts = await opened.doc.getAttachments();
      expect(atts?.has('synthetic-notes.csv')).toBe(true);
      await opened.destroy();
    }
  }, 120_000);

  it('damaged-xref.pdf: recovered cleanly (xrefRecovered: true, 2 pages)', async () => {
    const bytes = readFixture('damaged-xref.pdf');
    const analysis = await analyzePdf(bytes, 'damaged-xref.pdf', {
      target: { mode: 'max', maxBytes: kbToMaxBytes(500) },
      isMobile: false,
      canvasTrusted: true,
    });
    expect(analysis.xrefRecovered).toBe(true);
    expect(analysis.pageCount).toBe(2);
    expect(analysis.diagnostics.some((d) => d.code === 'pdf-xref-recovered')).toBe(true);

    // Run pipeline against damaged-xref.pdf as well
    const res = await runPdfPipeline(
      bytes,
      'damaged-xref.pdf',
      defaultOptions({
        target: { mode: 'max', maxBytes: kbToMaxBytes(500), kbValue: 500, unit: 'kb' },
        allowGhostscriptDownload: false,
      }),
      { codecs, cachedAnalysis: analysis },
    );
    expect(res.outputBytes).toBeLessThanOrEqual(res.originalBytes);
  }, 60_000);

  it('giant-page.pdf: isGiant === true and capped render succeeds cleanly', async () => {
    const bytes = readFixture('giant-page.pdf');
    const analysis = await analyzePdf(bytes, 'giant-page.pdf', {
      target: { mode: 'max', maxBytes: kbToMaxBytes(500) },
      isMobile: false,
      canvasTrusted: true,
    });
    expect(analysis.pageCount).toBe(1);
    expect(analysis.pages[0]?.isGiant).toBe(true);
    expect(analysis.pages[0]?.widthPt).toBeGreaterThan(1728);
    expect(analysis.pages[0]?.heightPt).toBeGreaterThan(1728);

    const opened = await openPdfJsDocument(bytes);
    expect(opened.ok).toBe(true);
    if (opened.ok) {
      const rendered = await renderPageToPixels(opened.doc, 0, 1_000_000, 1400, {
        canvasTrusted: true,
      });
      expect(rendered.width).toBeLessThanOrEqual(1400);
      expect(rendered.height).toBeLessThanOrEqual(1400);
      expect(rendered.width * rendered.height).toBeLessThanOrEqual(1_000_000);
      await opened.destroy();
    }

    const report = await verifyPdfCandidate(bytes, bytes, { canvasTrusted: true });
    expect(report.passed).toBe(true);
  }, 60_000);

  it('tiny-already-small.pdf: never returns a larger file', async () => {
    const bytes = readFixture('tiny-already-small.pdf');

    // Fits under 500 KB -> fast path kept-original
    const fitRes = await runPdfPipeline(
      bytes,
      'tiny-already-small.pdf',
      defaultOptions({
        target: { mode: 'max', maxBytes: kbToMaxBytes(500), kbValue: 500, unit: 'kb' },
      }),
      { codecs },
    );
    expect(fitRes.outcome).toBe('kept-original');
    expect(fitRes.outputBytes).toBe(bytes.byteLength);
    expect(fitRes.diagnostics.some((d) => d.code === 'pdf-already-fits')).toBe(true);

    // Even under impossible 1 KB target -> never larger
    const tightRes = await runPdfPipeline(
      bytes,
      'tiny-already-small.pdf',
      defaultOptions({
        target: { mode: 'max', maxBytes: kbToMaxBytes(1), kbValue: 1, unit: 'kb' },
        allowGhostscriptDownload: true,
      }),
      { codecs },
    );
    expect(tightRes.outputBytes).toBeLessThanOrEqual(bytes.byteLength);
  }, 60_000);

  it('zero-byte.pdf & corrupt-random.pdf: fail with specific error codes', async () => {
    const zeroBytes = readFixture('zero-byte.pdf');
    expect(zeroBytes.byteLength).toBe(0);

    await expect(
      analyzePdf(zeroBytes, 'zero-byte.pdf', { isMobile: false }),
    ).rejects.toMatchObject({ name: PdfAnalyzeError.name, code: 'zero-byte' });
    await expect(
      runPdfPipeline(zeroBytes, 'zero-byte.pdf', defaultOptions(), { codecs }),
    ).rejects.toMatchObject({ name: PdfPipelineError.name, code: 'zero-byte' });

    const corruptBytes = readFixture('corrupt-random.pdf');
    await expect(
      analyzePdf(corruptBytes, 'corrupt-random.pdf', { isMobile: false }),
    ).rejects.toMatchObject({ name: PdfAnalyzeError.name, code: 'not-pdf' });
    await expect(
      runPdfPipeline(corruptBytes, 'corrupt-random.pdf', defaultOptions(), { codecs }),
    ).rejects.toMatchObject({ name: PdfPipelineError.name, code: 'not-pdf' });
  });

  it('non-ascii-नाम-दस्तावेज़.pdf: sanitizes output filename to safe ASCII', async () => {
    const filename = 'non-ascii-नाम-दस्तावेज़.pdf';
    const bytes = readFixture(filename);
    const res = await runPdfPipeline(
      bytes,
      filename,
      defaultOptions({
        safeAsciiFilename: true,
        target: { mode: 'max', maxBytes: kbToMaxBytes(500), kbValue: 500, unit: 'kb' },
      }),
      { codecs },
    );
    expect(res.outputFilename).toMatch(/^[a-z0-9_-]+\.pdf$/);
    expect(res.outputFilename).not.toMatch(/[^\x00-\x7f]/);
    expect(res.originalFilename).toBe(filename);
  });

  it('gray-flate.pdf: handles 8-bit DeviceGray FlateDecode cleanly and preserves SOF/ColorSpace invariant', async () => {
    const bytes = readFixture('gray-flate.pdf');
    const analysis = await analyzePdf(bytes, 'gray-flate.pdf', {
      target: { mode: 'max', maxBytes: kbToMaxBytes(30) },
      isMobile: false,
      canvasTrusted: true,
    });
    expect(analysis.bytes.compressibleImagesBytes).toBeGreaterThan(0);

    const res = await runPdfPipeline(
      bytes,
      'gray-flate.pdf',
      defaultOptions({
        target: { mode: 'max', maxBytes: kbToMaxBytes(30), kbValue: 30, unit: 'kb' },
        allowGhostscriptDownload: false,
      }),
      { codecs, cachedAnalysis: analysis },
    );
    recordBenchmark('gray-flate.pdf', '30 KB', res);

    expect(res.outputBytes).toBeLessThan(res.originalBytes);
    expect(res.chosenEngine).toBe('surgical-images');
    expect(res.verify?.passed).toBe(true);

    const imgs = await inspectImageXObjects(new Uint8Array(res.bytes));
    expect(imgs.length).toBeGreaterThanOrEqual(1);
    for (const img of imgs) {
      if (img.filter === 'DCTDecode') {
        expect(
          img.colorSpace === 'DeviceGray'
            ? img.sofComponents === 1
            : img.colorSpace === 'DeviceRGB' && (img.sofComponents === 1 || img.sofComponents === 3),
          `Invalid ColorSpace/SOF pair: ${JSON.stringify(img)}`,
        ).toBe(true);
      }
    }
    console.log('GRAY-FLATE OUTPUT IMAGES:', imgs);
  }, 60_000);

  it('all 5 engines verified: Engine 1 lossless-cleanup and Engine 5 rasterize-smallest (strict opt-in)', async () => {
    const photoBytes = readFixture('photo-heavy.pdf');
    const analysis = await analyzePdf(photoBytes, 'photo-heavy.pdf', {
      target: { mode: 'max', maxBytes: kbToMaxBytes(200) },
      isMobile: false,
      canvasTrusted: true,
    });

    // Engine 1: LosslessCleanupEngine direct run
    const lossless = new LosslessCleanupEngine();
    const lOut = await lossless.run({
      originalBytes: photoBytes,
      workingBytes: photoBytes,
      analysis,
      targetBand: computeTargetBand({ maxBytes: kbToMaxBytes(200) }),
      options: defaultOptions(),
      codecs,
      isCancelled: () => false,
      onProgress: () => undefined,
    });
    expect(lOut).not.toBeNull();
    expect(lOut!.engineId).toBe('lossless-cleanup');
    expect(lOut!.preservesTextLayer).toBe(true);

    // Engine 5: RasterizeSmallestEngine strictly refused when allowRasterizeSmallest === false
    const raster = new RasterizeSmallestEngine({
      renderPage: async () => {
        throw new Error('Should not render when opt-in is false');
      },
    });
    expect(
      raster.checkAvailability({
        originalBytes: photoBytes,
        workingBytes: photoBytes,
        analysis,
        targetBand: computeTargetBand({ maxBytes: kbToMaxBytes(100) }),
        options: defaultOptions({ allowRasterizeSmallest: false }),
        codecs,
        isCancelled: () => false,
        onProgress: () => undefined,
      }).available,
    ).toBe(false);

    // Engine 5: RasterizeSmallestEngine runs cleanly with real pdfjs renderer when opted in
    const opened = await openPdfJsDocument(photoBytes);
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;
    try {
      const optInRaster = new RasterizeSmallestEngine({
        renderPage: async (pageIndex, targetW, targetH) => {
          const r = await renderPageToPixels(
            opened.doc,
            pageIndex,
            Math.max(1, targetW * targetH),
            Math.max(1, Math.max(targetW, targetH)),
            { canvasTrusted: true },
          );
          return r.pixels;
        },
      });
      const rOut = await optInRaster.run({
        originalBytes: photoBytes,
        workingBytes: photoBytes,
        analysis,
        targetBand: computeTargetBand({ maxBytes: kbToMaxBytes(150) }),
        options: defaultOptions({
          target: { mode: 'max', maxBytes: kbToMaxBytes(150) },
          allowRasterizeSmallest: true,
        }),
        codecs,
        isCancelled: () => false,
        onProgress: () => undefined,
      });
      expect(rOut).not.toBeNull();
      expect(rOut!.engineId).toBe('rasterize-smallest');
      expect(rOut!.rasterized).toBe(true);
      expect(rOut!.preservesTextLayer).toBe(false);
      const rVerify = await verifyPdfCandidate(photoBytes, rOut!.bytes, {
        skipTextCheck: true,
        canvasTrusted: true,
      });
      console.log('ENGINE 5 RASTERIZE DIRECT:', {
        origBytes: photoBytes.byteLength,
        outBytes: rOut!.bytes.byteLength,
        chosenDpi: rOut!.stats.chosenDpi,
        chosenJpegQ: rOut!.stats.chosenJpegQ,
        verifyPassed: rVerify.passed,
        worstPageScore: rVerify.worstPageScore,
        rejectionCodes: rVerify.rejectionCodes,
      });
      expect(rVerify.passed).toBe(true);
    } finally {
      await opened.destroy();
    }
  }, 120_000);
});
