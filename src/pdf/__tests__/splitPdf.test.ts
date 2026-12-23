import { PDFDocument } from '@cantoo/pdf-lib';
import { unzipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { loadWasmBytes } from '../../codecs/__tests__/load-wasm';
import { splitPdfToLimit, zipSplitParts } from '../splitPdf';

function loadPhotoHeavyPdf(): Uint8Array {
  return loadWasmBytes('tests/fixtures/pdf/generated/photo-heavy.pdf');
}

describe('splitPdfToLimit', () => {
  it('splits photo-heavy.pdf into parts <= 600 KB (or flags oversized single pages) with matching page totals', async () => {
    const pdfBytes = loadPhotoHeavyPdf();
    const maxBytes = 600 * 1024;

    const result = await splitPdfToLimit(pdfBytes, 'photo-heavy.pdf', { maxBytes });

    expect(result.totalPages).toBe(4);
    expect(result.parts.length).toBeGreaterThanOrEqual(2);

    let coveredPages = 0;
    let expectedStart = 1;
    for (const part of result.parts) {
      expect(part.pageStart).toBe(expectedStart);
      expect(part.pageEnd).toBe(part.pageStart + part.pageCount - 1);
      expectedStart = part.pageEnd + 1;
      coveredPages += part.pageCount;

      const parsed = await PDFDocument.load(part.bytes);
      expect(parsed.getPageCount()).toBe(part.pageCount);

      if (part.oversizedSinglePage) {
        expect(part.pageCount).toBe(1);
        expect(part.bytes.byteLength).toBeGreaterThan(maxBytes);
        expect(part.gapBytes).toBe(part.bytes.byteLength - maxBytes);
      } else {
        expect(part.bytes.byteLength).toBeLessThanOrEqual(maxBytes);
        expect(part.gapBytes).toBe(0);
      }
    }

    expect(coveredPages).toBe(result.totalPages);
    expect(result.allFit).toBe(result.parts.every((p) => !p.oversizedSinglePage));

    const zipBytes = zipSplitParts(result.parts);
    const unzipped = unzipSync(zipBytes);
    expect(Object.keys(unzipped).sort()).toEqual(result.parts.map((p) => p.filename).sort());
    for (const part of result.parts) {
      expect(unzipped[part.filename]?.byteLength).toBe(part.bytes.byteLength);
    }
  });

  it('flags an oversized single page explicitly when maxBytes is smaller than one page', async () => {
    const pdfBytes = loadPhotoHeavyPdf();
    const tinyMax = 10_000;

    const result = await splitPdfToLimit(pdfBytes, 'photo-heavy.pdf', { maxBytes: tinyMax });

    expect(result.totalPages).toBe(4);
    expect(result.parts).toHaveLength(4);
    expect(result.allFit).toBe(false);
    for (let i = 0; i < result.parts.length; i++) {
      const part = result.parts[i]!;
      expect(part.pageStart).toBe(i + 1);
      expect(part.pageEnd).toBe(i + 1);
      expect(part.pageCount).toBe(1);
      expect(part.oversizedSinglePage).toBe(true);
      expect(part.gapBytes).toBe(part.bytes.byteLength - tinyMax);
    }
  });

  it('emits a single part when the entire PDF fits within maxBytes', async () => {
    const pdfBytes = loadPhotoHeavyPdf();
    const generousMax = pdfBytes.byteLength * 2;

    const result = await splitPdfToLimit(pdfBytes, 'photo-heavy.pdf', { maxBytes: generousMax });

    expect(result.totalPages).toBe(4);
    expect(result.parts).toHaveLength(1);
    expect(result.allFit).toBe(true);
    expect(result.parts[0]!.pageStart).toBe(1);
    expect(result.parts[0]!.pageEnd).toBe(4);
    expect(result.parts[0]!.pageCount).toBe(4);
    expect(result.parts[0]!.oversizedSinglePage).toBe(false);
    expect(result.parts[0]!.gapBytes).toBe(0);
    expect(result.parts[0]!.bytes.byteLength).toBeLessThanOrEqual(generousMax);
  });
});
