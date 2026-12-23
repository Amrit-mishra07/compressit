import { describe, expect, it } from 'vitest';
import { PDFDocument, StandardFonts } from '@cantoo/pdf-lib';
import {
  Ssimulacra2Metric,
  initSsimulacra2FromBytes,
  resetSsimulacra2ForTests,
} from '../../codecs/metric-ssimulacra2';
import { loadWasmBytes } from '../../codecs/__tests__/load-wasm';
import type { PixelBuffer } from '../../types/codecs';
import { verifyPdfCandidate } from '../verify';

function makeSolidPage(w: number, h: number, r: number, g: number, b: number): PixelBuffer {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    const off = i * 4;
    data[off] = r;
    data[off + 1] = g;
    data[off + 2] = b;
    data[off + 3] = 255;
  }
  return { data, width: w, height: h, colorSpace: 'srgb' };
}

function makeDocumentLikePage(w: number, h: number, shiftX = 0, shiftY = 0, invert = false): PixelBuffer {
  const pixels = makeSolidPage(w, h, 250, 250, 250);
  // Draw crisp dark bars resembling text lines and blocks.
  for (let y = 12; y < h - 12; y += 16) {
    for (let bh = 0; bh < 5; bh++) {
      const py = y + bh + shiftY;
      if (py < 0 || py >= h) continue;
      for (let x = 14; x < w - 18; x++) {
        if ((x - 14) % 24 >= 18) continue;
        const px = x + shiftX;
        if (px < 0 || px >= w) continue;
        const off = (py * w + px) * 4;
        pixels.data[off] = 20;
        pixels.data[off + 1] = 25;
        pixels.data[off + 2] = 30;
      }
    }
  }
  if (invert) {
    for (let i = 0; i < pixels.data.length; i += 4) {
      pixels.data[i] = 255 - pixels.data[i]!;
      pixels.data[i + 1] = 255 - pixels.data[i + 1]!;
      pixels.data[i + 2] = 255 - pixels.data[i + 2]!;
    }
  }
  return pixels;
}

async function makeTextPdf(pages: string[], size: [number, number] = [300, 400]): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const text of pages) {
    const p = doc.addPage(size);
    p.drawText(text, { x: 24, y: size[1] - 48, size: 12, font });
  }
  return doc.save();
}

describe('verifyPdfCandidate', () => {
  it('passes an identical PDF using real Stage 1 ssimulacra2.wasm and reports progress', async () => {
    const wasmBytes = loadWasmBytes('public/wasm/ssimulacra2.wasm');
    await initSsimulacra2FromBytes(wasmBytes);
    try {
      const bytes = await makeTextPdf(['Page one text here', 'Page two text here']);
      const refPage = makeDocumentLikePage(128, 128);
      const progress: number[] = [];

      const report = await verifyPdfCandidate(bytes, bytes, {
        metric: new Ssimulacra2Metric(),
        renderPage: async () => refPage,
        onProgress: (idx) => progress.push(idx),
      });

      expect(report.passed).toBe(true);
      expect(report.opensCleanly).toBe(true);
      expect(report.pageCountMatches).toBe(true);
      expect(report.pageSizesMatch).toBe(true);
      expect(report.textPassed).toBe(true);
      expect(report.worstPageScore).toBeGreaterThanOrEqual(99);
      expect(report.rejectionCodes).toEqual([]);
      expect(progress).toEqual([0, 1]);
    } finally {
      resetSsimulacra2ForTests();
    }
  });

  it('rejects corrupt candidate, page count mismatch, and page size mismatch > 1 pt', async () => {
    const orig = await makeTextPdf(['Hello world']);
    const dummy = makeDocumentLikePage(64, 64);

    const corrupt = await verifyPdfCandidate(orig, new Uint8Array([1, 2, 3, 4]), {
      renderPage: async () => dummy,
      metric: null,
    });
    expect(corrupt.passed).toBe(false);
    expect(corrupt.opensCleanly).toBe(false);
    expect(corrupt.rejectionCodes).toContain('pdf-verify-open-failed');

    const twoPages = await makeTextPdf(['Hello world', 'Extra page']);
    const mismatchCount = await verifyPdfCandidate(orig, twoPages, {
      renderPage: async () => dummy,
      metric: null,
    });
    expect(mismatchCount.passed).toBe(false);
    expect(mismatchCount.pageCountMatches).toBe(false);
    expect(mismatchCount.rejectionCodes).toContain('pdf-verify-page-mismatch');

    const diffSize = await makeTextPdf(['Hello world'], [302.5, 400]);
    const mismatchSize = await verifyPdfCandidate(orig, diffSize, {
      renderPage: async () => dummy,
      metric: null,
    });
    expect(mismatchSize.passed).toBe(false);
    expect(mismatchSize.pageSizesMatch).toBe(false);
    expect(mismatchSize.rejectionCodes).toContain('pdf-verify-page-mismatch');

    // Within <= 1 pt tolerance passes.
    const withinTol = await makeTextPdf(['Hello world'], [300.8, 399.5]);
    const okTol = await verifyPdfCandidate(orig, withinTol, {
      renderPage: async () => dummy,
      metric: null,
    });
    expect(okTol.passed).toBe(true);
    expect(okTol.pageSizesMatch).toBe(true);
  });

  it('rejects blank, black, inverted, and shifted candidate pages', async () => {
    const orig = await makeTextPdf(['Document content line']);
    const refImg = makeDocumentLikePage(128, 128);
    const makeRenderer = (candImg: PixelBuffer) => {
      let calls = 0;
      return async () => {
        const out = calls % 2 === 0 ? refImg : candImg;
        calls++;
        return out;
      };
    };

    const blankRes = await verifyPdfCandidate(orig, orig, {
      renderPage: makeRenderer(makeSolidPage(128, 128, 255, 255, 255)),
      metric: null,
    });
    expect(blankRes.passed).toBe(false);
    expect(blankRes.rejectionCodes).toContain('pdf-verify-blank-page');
    expect(blankRes.pages[0]?.blankOrBlack).toBe(true);

    const blackRes = await verifyPdfCandidate(orig, orig, {
      renderPage: makeRenderer(makeSolidPage(128, 128, 0, 0, 0)),
      metric: null,
    });
    expect(blackRes.passed).toBe(false);
    expect(blackRes.rejectionCodes).toContain('pdf-verify-black-page');

    const invertedRes = await verifyPdfCandidate(orig, orig, {
      renderPage: makeRenderer(makeDocumentLikePage(128, 128, 0, 0, true)),
      metric: null,
    });
    expect(invertedRes.passed).toBe(false);
    expect(invertedRes.rejectionCodes).toContain('pdf-verify-inverted-page');

    const shiftedRes = await verifyPdfCandidate(orig, orig, {
      renderPage: makeRenderer(makeDocumentLikePage(128, 128, 10, 0, false)),
      metric: null,
    });
    expect(shiftedRes.passed).toBe(false);
    expect(shiftedRes.rejectionCodes).toContain('pdf-verify-shifted-page');
    expect((shiftedRes.pages[0]?.shiftedPx ?? 0) >= 4).toBe(true);
  });

  it('rejects broken text by default and allows skipping only when skipTextCheck is true', async () => {
    const orig = await makeTextPdf(['Application Form Number 12345']);
    const cand = await makeTextPdf(['Completely Different Garbage Text']);
    const img = makeDocumentLikePage(96, 96);

    const strict = await verifyPdfCandidate(orig, cand, {
      renderPage: async () => img,
      metric: null,
    });
    expect(strict.passed).toBe(false);
    expect(strict.textPassed).toBe(false);
    expect(strict.rejectionCodes).toContain('pdf-verify-text-broken');

    const engine5 = await verifyPdfCandidate(orig, cand, {
      skipTextCheck: true,
      renderPage: async () => img,
      metric: null,
    });
    expect(engine5.passed).toBe(true);
    expect(engine5.textPassed).toBe(true);
  });

  it('identifies worstPageIndex and rejects untrusted canvas noise', async () => {
    const orig = await makeTextPdf(['Page A', 'Page B']);
    const refImg = makeDocumentLikePage(96, 96);
    const badImg = makeSolidPage(96, 96, 255, 255, 255);
    const report = await verifyPdfCandidate(orig, orig, {
      metric: null,
      renderPage: async (_doc, pageIndex) => {
        if (pageIndex === 1) {
          // alternate ref/bad via call tracking
          return toggle() ? refImg : badImg;
        }
        return refImg;
      },
    });
    expect(report.passed).toBe(false);
    expect(report.worstPageIndex).toBe(1);

    const noisy = await verifyPdfCandidate(orig, orig, {
      canvasTrusted: false,
      metric: null,
    });
    expect(noisy.passed).toBe(false);
    expect(noisy.rejectionCodes).toContain('pdf-canvas-noise-detected');
  });
});

let flip = false;
function toggle(): boolean {
  flip = !flip;
  return flip;
}
