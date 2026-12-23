import { PDFDocument } from '@cantoo/pdf-lib';
import jpegJs from 'jpeg-js';
import { beforeAll, describe, expect, it } from 'vitest';
import { computeTargetBand } from '../../core/bytes';
import type { PdfAnalysis, PdfCompressOptions, PdfEngineContext, PdfEngineProgress } from '../../types/pdf';
import {
  initGsFromDisk,
  loadGhostscript,
  prepareGhostscript,
  setGsModuleFactory,
  type GhostscriptModuleFactory,
} from '../gsLoader';
import {
  GhostscriptEngine,
  buildGhostscriptArgs,
  jpegQToQFactor,
  parseGsProgressLine,
  qFactorToJpegQ,
} from '../engines/ghostscript';

async function buildPhotoPdf(pageCount = 2, dim = 640): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  for (let p = 0; p < pageCount; p++) {
    const data = new Uint8Array(dim * dim * 4);
    let seed = (12345 + p * 997) >>> 0;
    const rnd = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return (seed >>> 24) & 0xff;
    };
    for (let y = 0; y < dim; y++) {
      for (let x = 0; x < dim; x++) {
        const i = (y * dim + x) * 4;
        const wave = Math.floor(
          127 + 75 * Math.sin(x * 0.09 + y * 0.05 + p) + 45 * Math.cos(x * 0.04 - y * 0.1),
        );
        const noise = (rnd() & 31) - 16;
        data[i] = Math.max(0, Math.min(255, Math.round((x / dim) * 140 + wave * 0.45 + noise)));
        data[i + 1] = Math.max(0, Math.min(255, Math.round((y / dim) * 140 + wave * 0.45 + noise)));
        data[i + 2] = Math.max(
          0,
          Math.min(255, Math.round(((dim - x) / dim) * 140 + wave * 0.45 + noise)),
        );
        data[i + 3] = 255;
      }
    }
    const jpg = jpegJs.encode({ data, width: dim, height: dim }, 98).data;
    const img = await doc.embedJpg(jpg);
    const page = doc.addPage([250, 250]);
    // 640px drawn at 200pt => ~230 DPI
    page.drawImage(img, { x: 25, y: 25, width: 200, height: 200 });
  }
  return doc.save();
}

function makeCtx(
  bytes: Uint8Array,
  overrides: {
    analysis?: Partial<PdfAnalysis>;
    options?: Partial<PdfCompressOptions>;
    targetMaxBytes?: number | null;
    isCancelled?: () => boolean;
    onProgress?: (u: PdfEngineProgress) => void;
  } = {},
): PdfEngineContext {
  const analysis: PdfAnalysis = {
    filename: 'sample.pdf',
    pdfVersion: '1.7',
    pageCount: 2,
    docClass: 'scan',
    pages: [],
    bytes: {
      totalBytes: bytes.byteLength,
      imagesBytes: bytes.byteLength,
      compressibleImagesBytes: bytes.byteLength,
      passthroughImagesBytes: 0,
      fontsBytes: 0,
      attachmentsBytes: 0,
      otherBytes: 0,
      imageCount: 2,
      uniqueImageCount: 2,
      sharedImageCount: 0,
      smaskPairCount: 0,
    },
    text: {
      hasTextLayer: false,
      pagesWithText: 0,
      totalChars: 0,
      hasInvisibleOcrText: false,
      hasDevanagari: false,
    },
    forms: { kind: 'none', fieldCount: 0, hasSignatureFields: false, needsAppearances: false },
    signatures: { present: false, count: 0, hasByteRange: false, fieldNames: [] },
    attachments: { hasEmbeddedFiles: false, embeddedFileCount: 0, isPortfolio: false, names: [] },
    encryption: { kind: 'none' },
    xrefRecovered: false,
    floor: { floorBytes: 0, exceedsTarget: false, dominantFactors: [] },
    diagnostics: [],
    ...overrides.analysis,
  };
  const options: PdfCompressOptions = {
    target:
      overrides.targetMaxBytes === null
        ? { mode: 'none' }
        : { mode: 'max', maxBytes: overrides.targetMaxBytes ?? 60_000 },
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
  };
  return {
    originalBytes: bytes,
    workingBytes: bytes,
    analysis,
    targetBand:
      overrides.targetMaxBytes === null
        ? null
        : computeTargetBand({ minBytes: 0, maxBytes: overrides.targetMaxBytes ?? 60_000 }),
    options,
    codecs: {
      decodeImage: async () => {
        throw new Error('unused');
      },
      encodeImage: async () => {
        throw new Error('unused');
      },
      resize: async () => {
        throw new Error('unused');
      },
      getMetric: async () => null,
    },
    isCancelled: overrides.isCancelled ?? (() => false),
    onProgress: overrides.onProgress ?? (() => undefined),
  };
}

describe('GhostscriptEngine', () => {
  let samplePdf: Uint8Array;

  beforeAll(async () => {
    await initGsFromDisk();
    samplePdf = await buildPhotoPdf(2, 640);
  });

  it('enforces availability guards for download, forms, signatures, and attachments', () => {
    const engine = new GhostscriptEngine();

    expect(
      engine.checkAvailability(makeCtx(samplePdf, { options: { allowGhostscriptDownload: false } })),
    ).toEqual({ available: false, skipReason: 'pdf-gs-download-failed' });

    expect(
      engine.checkAvailability(
        makeCtx(samplePdf, {
          analysis: {
            forms: { kind: 'acroform', fieldCount: 2, hasSignatureFields: false, needsAppearances: false },
          },
          options: { allowFlattenForms: false },
        }),
      ),
    ).toEqual({ available: false, skipReason: 'pdf-gs-skipped-forms' });

    expect(
      engine.checkAvailability(
        makeCtx(samplePdf, {
          analysis: {
            signatures: { present: true, count: 1, hasByteRange: true, fieldNames: ['Sig1'] },
          },
          options: { confirmBreakSignatures: false },
        }),
      ),
    ).toEqual({ available: false, skipReason: 'pdf-gs-skipped-signatures' });

    expect(
      engine.checkAvailability(
        makeCtx(samplePdf, {
          analysis: {
            attachments: { hasEmbeddedFiles: true, embeddedFileCount: 1, isPortfolio: false, names: ['a.txt'] },
          },
          options: { allowDropAttachments: false },
        }),
      ),
    ).toEqual({ available: false, skipReason: 'pdf-gs-skipped-attachments' });

    expect(engine.checkAvailability(makeCtx(samplePdf)).available).toBe(true);
  });

  it('builds required pdfwrite args, parses progress lines, and round-trips QFactor mapping', () => {
    const args = buildGhostscriptArgs(150, 0.5);
    expect(args).toContain('-sDEVICE=pdfwrite');
    expect(args).toContain('-dNOPAUSE');
    expect(args).toContain('-dBATCH');
    expect(args).toContain('-dSAFER');
    expect(args).toContain('-dCompatibilityLevel=1.5');
    expect(args).toContain('-dPassThroughJPEGImages=false');
    expect(args).toContain('-dDownsampleColorImages=true');
    expect(args).toContain('-dDownsampleGrayImages=true');
    expect(args).toContain('-dDownsampleMonoImages=true');
    expect(args).toContain('-dColorImageDownsampleThreshold=1.0');
    expect(args).toContain('-dGrayImageDownsampleThreshold=1.0');
    expect(args).toContain('-dMonoImageDownsampleThreshold=1.0');
    expect(args).toContain('-dMonoImageResolution=200');
    expect(args).toContain('-dMonoImageDownsampleType=/Subsample');
    expect(args).toContain('-dEmbedAllFonts=true');
    expect(args).toContain('-dSubsetFonts=true');
    expect(args.join(' ')).toContain('setdistillerparams');
    expect(args.join(' ')).toContain('/QFactor 0.5000');

    expect(qFactorToJpegQ(jpegQToQFactor(75))).toBe(75);
    expect(qFactorToJpegQ(jpegQToQFactor(30))).toBe(30);

    const state: { page?: number; totalPages?: number } = {};
    expect(parseGsProgressLine('Processing pages 1 through 4.', state)).toBe(true);
    expect(state.totalPages).toBe(4);
    expect(parseGsProgressLine('Page 2', state)).toBe(true);
    expect(state.page).toBe(2);
    expect(parseGsProgressLine('GPL Ghostscript 10.06.0', state)).toBe(false);
  });

  it('empirically proves setdistillerparams QFactor is monotonic while -dJPEGQ is ignored in GS 10.06.0', async () => {
    const { PDFName, PDFRawStream } = await import('@cantoo/pdf-lib');
    const sumImageStreamBytes = async (pdfBytes: Uint8Array): Promise<number> => {
      const doc = await PDFDocument.load(pdfBytes);
      let total = 0;
      for (const [, obj] of doc.context.enumerateIndirectObjects()) {
        if (
          obj instanceof PDFRawStream &&
          obj.dict.lookupMaybe(PDFName.of('Subtype'), PDFName)?.toString() === '/Image'
        ) {
          total += obj.getContents().byteLength;
        }
      }
      return total;
    };

    const runRaw = async (extra: string[]): Promise<number> => {
      const gs = await loadGhostscript();
      gs.module.FS.writeFile('/in.pdf', samplePdf);
      try {
        const rc = gs.module.callMain([
          '-sDEVICE=pdfwrite',
          '-dNOPAUSE',
          '-dBATCH',
          '-dSAFER',
          '-dCompatibilityLevel=1.5',
          '-dPassThroughJPEGImages=false',
          '-dDownsampleColorImages=true',
          '-dColorImageDownsampleThreshold=1.0',
          '-dColorImageResolution=150',
          '-sOutputFile=/out.pdf',
          ...extra,
          '/in.pdf',
        ]);
        expect(rc).toBe(0);
        const raw = gs.module.FS.readFile('/out.pdf', { encoding: 'binary' });
        const copy = new Uint8Array(raw.byteLength);
        copy.set(raw);
        return sumImageStreamBytes(copy);
      } finally {
        try {
          gs.module.FS.unlink('/in.pdf');
        } catch {
          // ignore
        }
        try {
          gs.module.FS.unlink('/out.pdf');
        } catch {
          // ignore
        }
      }
    };

    const jpegQSizes = [];
    for (const q of [90, 50, 15]) {
      jpegQSizes.push(await runRaw([`-dJPEGQ=${q}`]));
    }
    // Empirical GS 10.06.0 result: -dJPEGQ has no effect on pdfwrite image compression
    // (compare image streams directly so wall-clock PDF metadata timestamps cannot flake).
    expect(jpegQSizes[0]).toBeGreaterThan(0);
    expect(jpegQSizes[0]).toBe(jpegQSizes[1]);
    expect(jpegQSizes[1]).toBe(jpegQSizes[2]);

    const qFactorSizes = [];
    for (const qf of [0.15, 0.4, 0.9, 2.0]) {
      const args = buildGhostscriptArgs(150, qf);
      qFactorSizes.push(await runRaw(args.slice(args.indexOf('-c'), args.indexOf('/in.pdf'))));
    }
    for (let i = 1; i < qFactorSizes.length; i++) {
      expect(qFactorSizes[i]!).toBeLessThan(qFactorSizes[i - 1]!);
    }
  });

  it('compresses a real 2-page PDF to fit targetBand, emits page progress, and unlinks MEMFS on each fresh instance', async () => {
    const fsName = 'node:fs';
    const pathName = 'node:path';
    const urlName = 'node:url';
    const fsMod = (await import(/* @vite-ignore */ fsName)) as { existsSync(p: string): boolean };
    const pathMod = (await import(/* @vite-ignore */ pathName)) as { resolve(p: string): string };
    const urlMod = (await import(/* @vite-ignore */ urlName)) as { pathToFileURL(p: string): URL };
    const realJsMod = (await import(
      /* @vite-ignore */ urlMod.pathToFileURL(pathMod.resolve('public/wasm/gs/gs.js')).href
    )) as { default: GhostscriptModuleFactory };
    expect(fsMod.existsSync(pathMod.resolve('public/wasm/gs/gs.wasm'))).toBe(true);

    const seenModules = new Set<object>();
    const unlinkedPaths: string[][] = [];
    let instanceCount = 0;

    setGsModuleFactory(async (opts) => {
      const mod = await realJsMod.default(opts);
      instanceCount++;
      seenModules.add(mod);
      const calls: string[] = [];
      unlinkedPaths.push(calls);
      const origUnlink = mod.FS.unlink.bind(mod.FS);
      mod.FS.unlink = (path: string) => {
        calls.push(path);
        return origUnlink(path);
      };
      return mod;
    });

    try {
      const engine = new GhostscriptEngine();
      const progress: PdfEngineProgress[] = [];
      const targetMax = 55_000;
      expect(samplePdf.byteLength).toBeGreaterThan(targetMax);

      const out = await engine.run(
        makeCtx(samplePdf, {
          targetMaxBytes: targetMax,
          onProgress: (u) => progress.push(u),
        }),
      );

      expect(out).not.toBeNull();
      expect(out!.engineId).toBe('ghostscript');
      expect(out!.bytes.byteLength).toBeLessThanOrEqual(targetMax);
      expect(out!.stats.chosenDpi).toBeDefined();
      expect(out!.stats.chosenJpegQ).toBeDefined();
      expect(out!.preservesTextLayer).toBe(true);
      expect(out!.preservesForms).toBe(false);
      expect(out!.rasterized).toBe(false);

      const pageEvents = progress.filter((p) => p.phase === 'running' && typeof p.page === 'number');
      expect(pageEvents.some((p) => p.page === 1)).toBe(true);
      expect(pageEvents.some((p) => p.page === 2)).toBe(true);

      const reloaded = await PDFDocument.load(out!.bytes);
      expect(reloaded.getPageCount()).toBe(2);

      // Every callMain attempt got its own fresh Emscripten module and unlinked MEMFS in finally.
      expect(instanceCount).toBeGreaterThanOrEqual(2);
      expect(seenModules.size).toBe(instanceCount);
      for (const calls of unlinkedPaths) {
        expect(calls).toContain('/in.pdf');
        expect(calls).toContain('/out.pdf');
      }
    } finally {
      await initGsFromDisk();
    }
  });

  it('survives 26 consecutive real Ghostscript pdfwrite runs without memory access out of bounds', async () => {
    const prepared = await prepareGhostscript();
    const dpis = [150, 120, 96, 72];
    const qFactors = [0.4, 0.8, 1.5, 2.2];
    const modules = new Set<object>();

    for (let i = 0; i < 26; i++) {
      const dpi = dpis[i % dpis.length]!;
      const qf = qFactors[Math.floor(i / dpis.length) % qFactors.length]!;
      const mod = await prepared.instantiate({ print: () => undefined, printErr: () => undefined });
      modules.add(mod);
      mod.FS.writeFile('/in.pdf', samplePdf);
      try {
        const rc = mod.callMain(buildGhostscriptArgs(dpi, qf));
        expect(rc, `GS run ${i} failed`).toBe(0);
        const out = mod.FS.readFile('/out.pdf', { encoding: 'binary' });
        expect(out.byteLength, `GS run ${i} produced empty output`).toBeGreaterThan(100);
        expect(out[0]).toBe(0x25); // '%'
        expect(out[1]).toBe(0x50); // 'P'
      } finally {
        try {
          mod.FS.unlink('/in.pdf');
        } catch {
          // ignore
        }
        try {
          mod.FS.unlink('/out.pdf');
        } catch {
          // ignore
        }
      }
    }

    expect(modules.size).toBe(26);
  }, 60_000);

  it('returns null immediately when cancelled', async () => {
    const engine = new GhostscriptEngine();
    const out = await engine.run(makeCtx(samplePdf, { isCancelled: () => true }));
    expect(out).toBeNull();
  });
});
