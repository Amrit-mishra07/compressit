// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import { usePdfProcessor } from '../../hooks/usePdfProcessor';
import type {
  PdfAnalysis,
  PdfCompressOptions,
  PdfEngine,
  PdfEngineId,
  PdfImageCodecOps,
  PdfVerifyReport,
  PdfWorkerRequest,
  PdfWorkerResponse,
} from '../../types/pdf';
import { MAX_PDF_BYTES_DESKTOP, MAX_PDF_BYTES_MOBILE } from '../constants';
import { PdfPipelineError, runPdfPipeline } from '../pipeline';

function makeAnalysis(overrides: Partial<PdfAnalysis> = {}): PdfAnalysis {
  return {
    filename: 'doc.pdf',
    pdfVersion: '1.7',
    pageCount: 2,
    docClass: 'scan',
    pages: [
      {
        index: 0,
        widthPt: 595,
        heightPt: 842,
        rotationDeg: 0,
        isGiant: false,
        isScanPage: true,
        hasText: true,
        hasInvisibleOcrText: false,
        textChars: 120,
        hasDevanagari: false,
        imageCount: 1,
      },
      {
        index: 1,
        widthPt: 595,
        heightPt: 842,
        rotationDeg: 0,
        isGiant: false,
        isScanPage: true,
        hasText: true,
        hasInvisibleOcrText: false,
        textChars: 80,
        hasDevanagari: false,
        imageCount: 1,
      },
    ],
    bytes: {
      totalBytes: 1000,
      imagesBytes: 800,
      compressibleImagesBytes: 800,
      passthroughImagesBytes: 0,
      fontsBytes: 100,
      attachmentsBytes: 0,
      otherBytes: 100,
      imageCount: 2,
      uniqueImageCount: 2,
      sharedImageCount: 0,
      smaskPairCount: 0,
    },
    text: {
      hasTextLayer: true,
      pagesWithText: 2,
      totalChars: 200,
      hasInvisibleOcrText: false,
      hasDevanagari: false,
    },
    forms: {
      kind: 'none',
      fieldCount: 0,
      hasSignatureFields: false,
      needsAppearances: false,
    },
    signatures: {
      present: false,
      count: 0,
      hasByteRange: false,
      fieldNames: [],
    },
    attachments: {
      hasEmbeddedFiles: false,
      embeddedFileCount: 0,
      isPortfolio: false,
      names: [],
    },
    encryption: { kind: 'none' },
    xrefRecovered: false,
    floor: {
      floorBytes: 200,
      exceedsTarget: false,
      dominantFactors: [],
    },
    diagnostics: [],
    ...overrides,
  };
}

function makeOptions(overrides: Partial<PdfCompressOptions> = {}): PdfCompressOptions {
  return {
    target: { mode: 'max', maxBytes: 500 },
    qualityPreset: 'balanced',
    stripMetadata: false,
    safeAsciiFilename: true,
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

function makeBytes(len: number): Uint8Array<ArrayBuffer> {
  const b = new Uint8Array(new ArrayBuffer(len));
  b.set([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34]); // %PDF-1.4
  return b;
}

const dummyCodecs: PdfImageCodecOps = {
  decodeImage: vi.fn(),
  encodeImage: vi.fn(),
  resize: vi.fn(),
  getMetric: vi.fn(async () => null),
};

function makePassReport(worstPageScore: number, worstPageIndex = 0): PdfVerifyReport {
  return {
    passed: true,
    opensCleanly: true,
    pageCountMatches: true,
    pageSizesMatch: true,
    worstPageScore,
    worstPageIndex,
    meanPageScore: worstPageScore,
    textPassed: true,
    pages: [{ pageIndex: worstPageIndex, passed: true, ssim2: worstPageScore, rejectionCodes: [] }],
    rejectionCodes: [],
  };
}

function makeStubEngine(
  id: PdfEngineId,
  order: 1 | 2 | 3 | 4 | 5,
  runFn: PdfEngine['run'],
  opts?: Partial<Pick<PdfEngine, 'requiresExplicitOptIn' | 'mayDownloadAssets'>>,
): PdfEngine {
  return {
    id,
    order,
    requiresExplicitOptIn: opts?.requiresExplicitOptIn ?? id === 'rasterize-smallest',
    mayDownloadAssets: opts?.mayDownloadAssets ?? id === 'ghostscript',
    checkAvailability: () => ({ available: true }),
    run: runFn,
  };
}

describe('runPdfPipeline', () => {
  it('enforces mobile (30 MB) and desktop (150 MB) input caps upfront', async () => {
    const mobileOver = new Uint8Array(MAX_PDF_BYTES_MOBILE + 1);
    await expect(
      runPdfPipeline(mobileOver, 'big.pdf', makeOptions({ isMobile: true }), {
        codecs: dummyCodecs,
      }),
    ).rejects.toMatchObject({ code: 'exceeds-input-cap', suggestDesktopOrSplit: true });

    const desktopOver = new Uint8Array(MAX_PDF_BYTES_DESKTOP + 1);
    await expect(
      runPdfPipeline(desktopOver, 'huge.pdf', makeOptions({ isMobile: false }), {
        codecs: dummyCodecs,
      }),
    ).rejects.toMatchObject({ code: 'exceeds-input-cap' });
  });

  it('rejects open-password PDFs with password-required / wrong-password and never stores password', async () => {
    const input = makeBytes(1000);
    await expect(
      runPdfPipeline(input, 'locked.pdf', makeOptions({ password: 'secret-value' }), {
        codecs: dummyCodecs,
        cachedAnalysis: makeAnalysis({
          filename: 'locked.pdf',
          pageCount: 0,
          encryption: { kind: 'open-password' },
          diagnostics: [{ code: 'pdf-open-password-required', severity: 'warn' }],
        }),
        analyzePdf: async () =>
          makeAnalysis({
            filename: 'locked.pdf',
            pageCount: 0,
            encryption: { kind: 'open-password' },
            diagnostics: [{ code: 'pdf-open-password-required', severity: 'warn' }],
          }),
      }),
    ).rejects.toMatchObject({ code: 'password-required' });

    let caught: unknown;
    try {
      await runPdfPipeline(input, 'locked.pdf', makeOptions({ password: 'bad-pw' }), {
        codecs: dummyCodecs,
        analyzePdf: async () =>
          makeAnalysis({
            filename: 'locked.pdf',
            pageCount: 0,
            encryption: { kind: 'open-password' },
            diagnostics: [{ code: 'pdf-wrong-password', severity: 'warn' }],
          }),
      });
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(PdfPipelineError);
    expect((caught as PdfPipelineError).code).toBe('wrong-password');
    expect((caught as PdfPipelineError).message).not.toContain('bad-pw');
  });

  it('handles restrictions-only PDFs without reporting corrupt', async () => {
    const input = makeBytes(1000);
    const engines: Record<PdfEngineId, PdfEngine> = {
      'lossless-cleanup': makeStubEngine('lossless-cleanup', 1, async () => ({
        engineId: 'lossless-cleanup',
        bytes: makeBytes(400),
        warnings: [],
        stats: { elapsedMs: 5 },
        preservesTextLayer: true,
        preservesForms: true,
        preservesLinksAndBookmarks: true,
        droppedAttachments: false,
        rasterized: false,
      })),
      'surgical-images': makeStubEngine('surgical-images', 2, async () => null),
      ghostscript: makeStubEngine('ghostscript', 3, async () => null),
      'mrc-scan': makeStubEngine('mrc-scan', 4, async () => null),
      'rasterize-smallest': makeStubEngine('rasterize-smallest', 5, async () => null),
    };

    const res = await runPdfPipeline(input, 'restricted.pdf', makeOptions(), {
      codecs: dummyCodecs,
      cachedAnalysis: makeAnalysis({
        filename: 'restricted.pdf',
        encryption: { kind: 'restrictions-only' },
      }),
      engines,
      verifyCandidate: async () => makePassReport(95),
    });

    expect(res.outcome).toBe('met-target');
    expect(res.unlockedOutput).toBe(true);
    expect(res.diagnostics.some((d) => d.code === 'pdf-restrictions-only')).toBe(true);
  });

  it('keeps original untouched when PDF is signed and confirmBreakSignatures is false', async () => {
    const runSpy = vi.fn(async () => null);
    const engines: Record<PdfEngineId, PdfEngine> = {
      'lossless-cleanup': makeStubEngine('lossless-cleanup', 1, runSpy),
      'surgical-images': makeStubEngine('surgical-images', 2, runSpy),
      ghostscript: makeStubEngine('ghostscript', 3, runSpy),
      'mrc-scan': makeStubEngine('mrc-scan', 4, runSpy),
      'rasterize-smallest': makeStubEngine('rasterize-smallest', 5, runSpy),
    };

    const res = await runPdfPipeline(
      makeBytes(1000),
      'signed.pdf',
      makeOptions({ confirmBreakSignatures: false }),
      {
        codecs: dummyCodecs,
        cachedAnalysis: makeAnalysis({
          filename: 'signed.pdf',
          signatures: { present: true, count: 1, hasByteRange: true, fieldNames: ['Sig1'] },
        }),
        engines,
      },
    );

    expect(runSpy).not.toHaveBeenCalled();
    expect(res.chosenEngine).toBe('original');
    expect(res.outcome).toBe('kept-original');
    expect(res.outputBytes).toBe(1000);
    expect(res.diagnostics.some((d) => d.code === 'pdf-signed-warning')).toBe(true);
  });

  it('skips destructive Engines 3/4/5 when forms or attachments are protected', async () => {
    const gsSpy = vi.fn(async () => null);
    const mrcSpy = vi.fn(async () => null);
    const rastSpy = vi.fn(async () => null);

    const engines: Record<PdfEngineId, PdfEngine> = {
      'lossless-cleanup': makeStubEngine('lossless-cleanup', 1, async () => null),
      'surgical-images': makeStubEngine('surgical-images', 2, async () => null),
      ghostscript: makeStubEngine('ghostscript', 3, gsSpy),
      'mrc-scan': makeStubEngine('mrc-scan', 4, mrcSpy),
      'rasterize-smallest': makeStubEngine('rasterize-smallest', 5, rastSpy),
    };

    const formRes = await runPdfPipeline(
      makeBytes(1000),
      'form.pdf',
      makeOptions({ allowFlattenForms: false, allowRasterizeSmallest: true }),
      {
        codecs: dummyCodecs,
        cachedAnalysis: makeAnalysis({
          filename: 'form.pdf',
          forms: { kind: 'xfa', fieldCount: 3, hasSignatureFields: false, needsAppearances: false },
        }),
        engines,
      },
    );
    expect(gsSpy).not.toHaveBeenCalled();
    expect(mrcSpy).not.toHaveBeenCalled();
    expect(rastSpy).not.toHaveBeenCalled();
    expect(formRes.attempts.find((a) => a.engineId === 'ghostscript')?.skipOrRejectCodes).toContain(
      'pdf-gs-skipped-forms',
    );

    const attRes = await runPdfPipeline(
      makeBytes(1000),
      'att.pdf',
      makeOptions({ allowDropAttachments: false, allowRasterizeSmallest: true }),
      {
        codecs: dummyCodecs,
        cachedAnalysis: makeAnalysis({
          filename: 'att.pdf',
          attachments: {
            hasEmbeddedFiles: true,
            embeddedFileCount: 1,
            isPortfolio: false,
            names: ['a.txt'],
          },
        }),
        engines,
      },
    );
    expect(gsSpy).not.toHaveBeenCalled();
    expect(mrcSpy).not.toHaveBeenCalled();
    expect(rastSpy).not.toHaveBeenCalled();
    expect(attRes.attempts.find((a) => a.engineId === 'ghostscript')?.skipOrRejectCodes).toContain(
      'pdf-gs-skipped-attachments',
    );
  });

  it('returns kept-original / pdf-already-fits when input already satisfies target with no strip/unlock', async () => {
    const runSpy = vi.fn(async () => null);
    const res = await runPdfPipeline(
      makeBytes(400),
      'small.pdf',
      makeOptions({ target: { mode: 'max', maxBytes: 500 }, stripMetadata: false }),
      {
        codecs: dummyCodecs,
        cachedAnalysis: makeAnalysis({
          filename: 'small.pdf',
          bytes: {
            totalBytes: 400,
            imagesBytes: 200,
            compressibleImagesBytes: 200,
            passthroughImagesBytes: 0,
            fontsBytes: 100,
            attachmentsBytes: 0,
            otherBytes: 100,
            imageCount: 1,
            uniqueImageCount: 1,
            sharedImageCount: 0,
            smaskPairCount: 0,
          },
        }),
        engines: {
          'lossless-cleanup': makeStubEngine('lossless-cleanup', 1, runSpy),
          'surgical-images': makeStubEngine('surgical-images', 2, runSpy),
          ghostscript: makeStubEngine('ghostscript', 3, runSpy),
          'mrc-scan': makeStubEngine('mrc-scan', 4, runSpy),
          'rasterize-smallest': makeStubEngine('rasterize-smallest', 5, runSpy),
        },
      },
    );
    expect(runSpy).not.toHaveBeenCalled();
    expect(res.outcome).toBe('kept-original');
    expect(res.chosenEngine).toBe('original');
    expect(res.gapBytes).toBe(0);
    expect(res.diagnostics.some((d) => d.code === 'pdf-already-fits')).toBe(true);
  });

  it('rejects candidates >= originalBytes (never-larger rule) and picks highest worstPageScore under maxBytes', async () => {
    const engines: Record<PdfEngineId, PdfEngine> = {
      'lossless-cleanup': makeStubEngine('lossless-cleanup', 1, async () => ({
        engineId: 'lossless-cleanup',
        bytes: makeBytes(1200), // larger -> must be rejected
        warnings: [],
        stats: { elapsedMs: 1 },
        preservesTextLayer: true,
        preservesForms: true,
        preservesLinksAndBookmarks: true,
        droppedAttachments: false,
        rasterized: false,
      })),
      // Slightly over target (600 > 500) so pipeline continues to mrc-scan (480) & gs (420).
      'surgical-images': makeStubEngine('surgical-images', 2, async () => ({
        engineId: 'surgical-images',
        bytes: makeBytes(600),
        warnings: [],
        stats: { elapsedMs: 2 },
        preservesTextLayer: true,
        preservesForms: true,
        preservesLinksAndBookmarks: true,
        droppedAttachments: false,
        rasterized: false,
      })),
      // Engine 4 misses target slightly? No, make Engine 4 pass at 480 with score 84,
      // and use a custom scenario where two candidates <= 500 exist (both evaluated when range misses minBytes).
      'mrc-scan': makeStubEngine('mrc-scan', 4, async () => ({
        engineId: 'mrc-scan',
        bytes: makeBytes(480),
        warnings: [],
        stats: { elapsedMs: 3 },
        preservesTextLayer: true,
        preservesForms: true,
        preservesLinksAndBookmarks: true,
        droppedAttachments: false,
        rasterized: false,
      })),
      ghostscript: makeStubEngine('ghostscript', 3, async () => ({
        engineId: 'ghostscript',
        bytes: makeBytes(350),
        warnings: [],
        stats: { elapsedMs: 4 },
        preservesTextLayer: true,
        preservesForms: false,
        preservesLinksAndBookmarks: true,
        droppedAttachments: false,
        rasterized: false,
      })),
      'rasterize-smallest': makeStubEngine('rasterize-smallest', 5, async () => null),
    };

    const res = await runPdfPipeline(
      makeBytes(1000),
      'doc.pdf',
      makeOptions({ target: { mode: 'range', minBytes: 490, maxBytes: 500 } }),
      {
        codecs: dummyCodecs,
        cachedAnalysis: makeAnalysis(),
        engines,
        verifyCandidate: async (_orig, cand) => {
          if (cand.byteLength === 480) return makePassReport(84, 1);
          if (cand.byteLength === 350) return makePassReport(62, 0);
          return makePassReport(90, 0);
        },
      },
    );

    expect(res.attempts[0]?.accepted).toBe(false);
    expect(res.attempts[0]?.skipOrRejectCodes).toContain('pdf-kept-original');
    expect(res.chosenEngine).toBe('mrc-scan');
    expect(res.outputBytes).toBe(480);
    expect(res.worstPageIndex).toBe(1);
    expect(res.qualityBand).toBe('looks-identical');
  });

  it('returns smallest verified candidate with exact gapBytes on target miss', async () => {
    const engines: Record<PdfEngineId, PdfEngine> = {
      'lossless-cleanup': makeStubEngine('lossless-cleanup', 1, async () => ({
        engineId: 'lossless-cleanup',
        bytes: makeBytes(900),
        warnings: [],
        stats: { elapsedMs: 1 },
        preservesTextLayer: true,
        preservesForms: true,
        preservesLinksAndBookmarks: true,
        droppedAttachments: false,
        rasterized: false,
      })),
      'surgical-images': makeStubEngine('surgical-images', 2, async () => ({
        engineId: 'surgical-images',
        bytes: makeBytes(700),
        warnings: [],
        stats: { elapsedMs: 2 },
        preservesTextLayer: true,
        preservesForms: true,
        preservesLinksAndBookmarks: true,
        droppedAttachments: false,
        rasterized: false,
      })),
      'mrc-scan': makeStubEngine('mrc-scan', 4, async () => ({
        engineId: 'mrc-scan',
        bytes: makeBytes(650),
        warnings: [],
        stats: { elapsedMs: 3 },
        preservesTextLayer: true,
        preservesForms: true,
        preservesLinksAndBookmarks: true,
        droppedAttachments: false,
        rasterized: false,
      })),
      ghostscript: makeStubEngine('ghostscript', 3, async () => ({
        engineId: 'ghostscript',
        bytes: makeBytes(750),
        warnings: [],
        stats: { elapsedMs: 4 },
        preservesTextLayer: true,
        preservesForms: false,
        preservesLinksAndBookmarks: true,
        droppedAttachments: false,
        rasterized: false,
      })),
      'rasterize-smallest': makeStubEngine('rasterize-smallest', 5, async () => null),
    };

    const res = await runPdfPipeline(
      makeBytes(1000),
      'doc.pdf',
      makeOptions({ target: { mode: 'max', maxBytes: 500 } }),
      {
        codecs: dummyCodecs,
        cachedAnalysis: makeAnalysis(),
        engines,
        verifyCandidate: async (_orig, cand) => makePassReport(cand.byteLength === 650 ? 55 : 80),
      },
    );

    expect(res.outcome).toBe('over-target');
    expect(res.chosenEngine).toBe('mrc-scan');
    expect(res.outputBytes).toBe(650);
    expect(res.gapBytes).toBe(150);
    expect(res.diagnostics.some((d) => d.code === 'pdf-target-missed')).toBe(true);
  });

  it('gates Engine 5 behind explicit allowRasterizeSmallest === true and skips text check only for it', async () => {
    const rastSpy = vi.fn(async () => ({
      engineId: 'rasterize-smallest' as const,
      bytes: makeBytes(400),
      warnings: [{ code: 'pdf-rasterize-warning' as const, severity: 'warn' as const }],
      stats: { elapsedMs: 2 },
      preservesTextLayer: false,
      preservesForms: false,
      preservesLinksAndBookmarks: false,
      droppedAttachments: false,
      rasterized: true,
    }));
    const skipFlags: { size: number; skipTextCheck?: boolean }[] = [];

    const engines: Record<PdfEngineId, PdfEngine> = {
      'lossless-cleanup': makeStubEngine('lossless-cleanup', 1, async () => null),
      'surgical-images': makeStubEngine('surgical-images', 2, async () => ({
        engineId: 'surgical-images',
        bytes: makeBytes(700),
        warnings: [],
        stats: { elapsedMs: 1 },
        preservesTextLayer: true,
        preservesForms: true,
        preservesLinksAndBookmarks: true,
        droppedAttachments: false,
        rasterized: false,
      })),
      'mrc-scan': makeStubEngine('mrc-scan', 4, async () => null),
      ghostscript: makeStubEngine('ghostscript', 3, async () => null),
      'rasterize-smallest': makeStubEngine('rasterize-smallest', 5, rastSpy),
    };

    await runPdfPipeline(
      makeBytes(1000),
      'doc.pdf',
      makeOptions({ allowRasterizeSmallest: false, allowGhostscriptDownload: false }),
      {
        codecs: dummyCodecs,
        cachedAnalysis: makeAnalysis(),
        engines,
        verifyCandidate: async (_orig, cand, opts) => {
          skipFlags.push({ size: cand.byteLength, skipTextCheck: opts?.skipTextCheck });
          return makePassReport(75);
        },
      },
    );
    expect(rastSpy).not.toHaveBeenCalled();
    expect(skipFlags).toEqual([{ size: 700, skipTextCheck: false }]);

    skipFlags.length = 0;
    const optInRes = await runPdfPipeline(
      makeBytes(1000),
      'doc.pdf',
      makeOptions({ allowRasterizeSmallest: true, allowGhostscriptDownload: false }),
      {
        codecs: dummyCodecs,
        cachedAnalysis: makeAnalysis(),
        engines,
        verifyCandidate: async (_orig, cand, opts) => {
          skipFlags.push({ size: cand.byteLength, skipTextCheck: opts?.skipTextCheck });
          return makePassReport(50);
        },
      },
    );
    expect(rastSpy).toHaveBeenCalledTimes(1);
    expect(skipFlags).toEqual([
      { size: 700, skipTextCheck: false },
      { size: 400, skipTextCheck: true },
    ]);
    expect(optInRes.chosenEngine).toBe('rasterize-smallest');
    expect(optInRes.rasterized).toBe(true);
    expect(optInRes.diagnostics.some((d) => d.code === 'pdf-rasterize-warning')).toBe(true);
  });

  it('maps RangeError / allocation failures to out-of-memory with desktop/split suggestion', async () => {
    const resPromise = runPdfPipeline(makeBytes(1000), 'doc.pdf', makeOptions(), {
      codecs: dummyCodecs,
      cachedAnalysis: makeAnalysis(),
      engines: {
        'lossless-cleanup': makeStubEngine('lossless-cleanup', 1, async () => {
          throw new RangeError('Array buffer allocation failed');
        }),
        'surgical-images': makeStubEngine('surgical-images', 2, async () => null),
        ghostscript: makeStubEngine('ghostscript', 3, async () => null),
        'mrc-scan': makeStubEngine('mrc-scan', 4, async () => null),
        'rasterize-smallest': makeStubEngine('rasterize-smallest', 5, async () => null),
      },
    });

    await expect(resPromise).rejects.toMatchObject({
      code: 'out-of-memory',
      suggestDesktopOrSplit: true,
    });
  });
});

interface MockWorkerRecord {
  terminated: boolean;
  terminate: ReturnType<typeof vi.fn>;
  postMessage: ReturnType<typeof vi.fn>;
  onmessage: ((event: MessageEvent<PdfWorkerResponse>) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
  onmessageerror: (() => void) | null;
}

describe('usePdfProcessor', () => {
  function mountHook(createWorker: () => Worker) {
    let api!: ReturnType<typeof usePdfProcessor>;
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    function Harness() {
      api = usePdfProcessor({ isMobile: false, createWorker });
      return null;
    }

    act(() => {
      root.render(createElement(Harness));
    });

    return {
      getApi: () => api,
      unmount: () => {
        act(() => {
          root.unmount();
        });
        container.remove();
      },
    };
  }

  it('spawns a fresh worker per run, terminates on finish, and terminates immediately on cancel', async () => {
    const workers: MockWorkerRecord[] = [];
    const createWorker = () => {
      const rec: MockWorkerRecord = {
        terminated: false,
        terminate: vi.fn(() => {
          rec.terminated = true;
        }),
        onmessage: null,
        onerror: null,
        onmessageerror: null,
        postMessage: vi.fn((req: PdfWorkerRequest) => {
          if (req.type === 'analyze') {
            queueMicrotask(() => {
              rec.onmessage?.({
                data: {
                  type: 'analyze-result',
                  id: req.id,
                  analysis: makeAnalysis({ filename: req.filename }),
                },
              } as MessageEvent<PdfWorkerResponse>);
            });
          }
        }),
      };
      workers.push(rec);
      return rec as unknown as Worker;
    };

    const mounted = mountHook(createWorker);
    const file = new File([makeBytes(1000)], 'doc.pdf', { type: 'application/pdf' });

    await act(async () => {
      await mounted.getApi().analyze(file, { mode: 'max', maxBytes: 500 });
    });

    expect(workers).toHaveLength(1);
    expect(workers[0]?.terminate).toHaveBeenCalledTimes(1);

    // Second run spawns a brand-new worker (never pooled), and cancel() terminates it immediately.
    let compressPromise!: Promise<unknown>;
    await act(async () => {
      compressPromise = mounted.getApi().compress(file, {
        target: { mode: 'max', maxBytes: 500 },
        qualityPreset: 'balanced',
        stripMetadata: true,
        safeAsciiFilename: true,
        confirmBreakSignatures: false,
        allowFlattenForms: false,
        allowDropAttachments: false,
        allowGhostscriptDownload: true,
        allowMrc: true,
        allowRasterizeSmallest: false,
      });
      await Promise.resolve();
    });
    expect(workers).toHaveLength(2);
    expect(workers[1]?.terminated).toBe(false);

    await act(async () => {
      mounted.getApi().cancel();
      await compressPromise;
    });
    expect(workers[1]?.terminate).toHaveBeenCalled();

    mounted.unmount();
  });

  it('maps file.arrayBuffer() failures to android-cloud-read', async () => {
    const createWorker = vi.fn(() => {
      throw new Error('should not spawn worker on read failure');
    });
    const mounted = mountHook(createWorker as unknown as () => Worker);
    const badFile = new File([makeBytes(100)], 'cloud.pdf', { type: 'application/pdf' });
    Object.defineProperty(badFile, 'arrayBuffer', {
      value: () => Promise.reject(new DOMException('Cloud read failed', 'NotReadableError')),
    });

    await act(async () => {
      await mounted.getApi().analyze(badFile, { mode: 'max', maxBytes: 500 });
    });

    expect(createWorker).not.toHaveBeenCalled();
    expect(mounted.getApi().error?.code).toBe('android-cloud-read');
    mounted.unmount();
  });
});
