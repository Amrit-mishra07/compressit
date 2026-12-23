import {
  PDFDict,
  PDFDocument,
  PDFName,
  PDFRawStream,
  StandardFonts,
  decodePDFRawStream,
} from '@cantoo/pdf-lib';
import jpegJs from 'jpeg-js';
import UPNG from 'upng-js';
import { beforeAll, describe, expect, it } from 'vitest';
import { computeTargetBand } from '../../core/bytes';
import type { PixelBuffer } from '../../types/codecs';
import type { PdfAnalysis, PdfCompressOptions, PdfEngineContext } from '../../types/pdf';
import { initGsFromDisk, loadGhostscript } from '../gsLoader';
import {
  MrcScanEngine,
  buildMrcTextMask,
  extractInvisibleOcrBlocks,
} from '../engines/mrcScan';

function makeScanPagePixels(width: number, height: number, coloredStamp = false): PixelBuffer {
  const data = new Uint8ClampedArray(width * height * 4);
  // Uneven lighting gradient from warm light gray (245) to shadowed paper (175).
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const shade = Math.round(245 - (x / width) * 55 - (y / height) * 15);
      data[i] = shade;
      data[i + 1] = shade;
      data[i + 2] = Math.max(150, shade - 4);
      data[i + 3] = 255;
    }
  }

  // Draw sharp dark text-like horizontal lines and vertical stems.
  const drawRect = (x0: number, y0: number, w: number, h: number, r: number, g: number, b: number) => {
    for (let y = y0; y < Math.min(height, y0 + h); y++) {
      for (let x = x0; x < Math.min(width, x0 + w); x++) {
        const i = (y * width + x) * 4;
        data[i] = r;
        data[i + 1] = g;
        data[i + 2] = b;
        data[i + 3] = 255;
      }
    }
  };

  for (let row = 40; row < height - 60; row += 44) {
    for (let col = 36; col < width - 60; col += 26) {
      drawRect(col, row, 16, 4, 22, 22, 24);
      drawRect(col + 6, row, 4, 22, 22, 22, 24);
      drawRect(col, row + 18, 14, 3, 22, 22, 24);
    }
  }

  // Single-pixel dust speck (should be removed) and 3x3 nukta/dot (should be kept).
  drawRect(12, 12, 1, 1, 15, 15, 15);
  drawRect(22, 12, 3, 3, 15, 15, 15);

  if (coloredStamp) {
    drawRect(width - 140, height - 110, 90, 50, 195, 25, 28);
  }

  return { data, width, height, colorSpace: 'srgb' };
}

function makePhotoPixels(width: number, height: number): PixelBuffer {
  const data = new Uint8ClampedArray(width * height * 4);
  let seed = 4242;
  const rnd = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return (seed >>> 24) & 0xff;
  };
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const wave = 110 + 50 * Math.sin(x * 0.06) * Math.cos(y * 0.05);
      data[i] = Math.max(0, Math.min(255, Math.round(wave + (x / width) * 70 + (rnd() & 15) - 7)));
      data[i + 1] = Math.max(0, Math.min(255, Math.round(90 + (y / height) * 110 + (rnd() & 15) - 7)));
      data[i + 2] = Math.max(0, Math.min(255, Math.round(130 - (x / width) * 60 + (rnd() & 15) - 7)));
      data[i + 3] = 255;
    }
  }
  return { data, width, height, colorSpace: 'srgb' };
}

async function buildScanPdf(
  pixels: PixelBuffer,
  opts: { withOcrText?: string } = {},
): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([216, 288]); // 3 in x 4 in
  const rawJpg = jpegJs.encode({ data: pixels.data, width: pixels.width, height: pixels.height }, 96).data;
  const img = await doc.embedJpg(rawJpg);
  page.drawImage(img, { x: 0, y: 0, width: 216, height: 288 });

  if (opts.withOcrText) {
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const fontKey = 'F_OCR';
    const res = page.node.lookupMaybe(PDFName.of('Resources'), PDFDict)!;
    res.set(PDFName.of('Font'), doc.context.obj({ [fontKey]: font.ref }));
    const existingRef = page.node.get(PDFName.of('Contents'));
    const ocrOps = `q 1 0 0 1 18 240 cm BT /${fontKey} 12 Tf 3 Tr (${opts.withOcrText}) Tj ET Q\n`;
    const ocrRef = doc.context.register(doc.context.flateStream(new TextEncoder().encode(ocrOps)));
    if (existingRef) {
      page.node.set(PDFName.of('Contents'), doc.context.obj([existingRef, ocrRef]));
    }
  }

  return doc.save();
}

function makeCtx(
  bytes: Uint8Array,
  overrides: {
    analysis?: Partial<PdfAnalysis>;
    options?: Partial<PdfCompressOptions>;
    isCancelled?: () => boolean;
  } = {},
): PdfEngineContext {
  const analysis: PdfAnalysis = {
    filename: 'scan.pdf',
    pdfVersion: '1.7',
    pageCount: 1,
    docClass: 'scan',
    pages: [
      {
        index: 0,
        widthPt: 216,
        heightPt: 288,
        rotationDeg: 0,
        isGiant: false,
        isScanPage: true,
        hasText: true,
        hasInvisibleOcrText: true,
        textChars: 12,
        hasDevanagari: false,
        imageCount: 1,
      },
    ],
    bytes: {
      totalBytes: bytes.byteLength,
      imagesBytes: bytes.byteLength,
      compressibleImagesBytes: bytes.byteLength,
      passthroughImagesBytes: 0,
      fontsBytes: 0,
      attachmentsBytes: 0,
      otherBytes: 0,
      imageCount: 1,
      uniqueImageCount: 1,
      sharedImageCount: 0,
      smaskPairCount: 0,
    },
    text: {
      hasTextLayer: true,
      pagesWithText: 1,
      totalChars: 12,
      hasInvisibleOcrText: true,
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
  return {
    originalBytes: bytes,
    workingBytes: bytes,
    analysis,
    targetBand: computeTargetBand({ minBytes: 0, maxBytes: 120_000 }),
    options: {
      target: { mode: 'max', maxBytes: 120_000 },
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
      decodeImage: async () => {
        throw new Error('unused');
      },
      encodeImage: async (pixels, opts) => {
        const q = opts.format === 'jpeg' ? opts.quality : 60;
        const jpg = jpegJs.encode({ data: pixels.data, width: pixels.width, height: pixels.height }, q).data;
        return { bytes: new Uint8Array(jpg), mime: 'image/jpeg', format: 'jpeg' };
      },
      resize: async (p) => p,
      getMetric: async () => null,
    },
    isCancelled: overrides.isCancelled ?? (() => false),
    onProgress: () => undefined,
  };
}

async function renderRgbWithGs(pdfBytes: Uint8Array, dpi = 72): Promise<{
  width: number;
  height: number;
  rgba: Uint8Array;
}> {
  const gs = await loadGhostscript();
  gs.module.FS.writeFile('/in.pdf', pdfBytes);
  try {
    const rc = gs.module.callMain([
      '-sDEVICE=png16m',
      `-r${dpi}`,
      '-dNOPAUSE',
      '-dBATCH',
      '-dSAFER',
      '-sOutputFile=/out.png',
      '/in.pdf',
    ]);
    expect(rc).toBe(0);
    const pngBytes = gs.module.FS.readFile('/out.png', { encoding: 'binary' });
    const img = UPNG.decode(pngBytes.slice().buffer);
    return {
      width: img.width,
      height: img.height,
      rgba: new Uint8Array(UPNG.toRGBA8(img)[0]!),
    };
  } finally {
    try {
      gs.module.FS.unlink('/in.pdf');
    } catch {
      // ignore
    }
    try {
      gs.module.FS.unlink('/out.png');
    } catch {
      // ignore
    }
  }
}

describe('MrcScanEngine', () => {
  beforeAll(async () => {
    await initGsFromDisk();
  });

  it('removes 1px dust while keeping strokes and nukta-sized 3x3 marks', () => {
    const scan = makeScanPagePixels(240, 320, false);
    const mask = buildMrcTextMask(scan);
    expect(mask[12 * 240 + 12]).toBe(0); // 1px speck cleaned
    expect(mask[13 * 240 + 23]).toBe(1); // 3x3 nukta/dot kept
    expect(mask[41 * 240 + 40]).toBe(1); // dark text stroke kept
    expect(mask[20 * 240 + 200]).toBe(0); // paper stays 0
  });

  it('extracts invisible 3 Tr OCR blocks while dropping image Do blocks', () => {
    const src = [
      'q 216 0 0 288 0 0 cm /Im0 Do Q',
      'q 1 0 0 1 10 20 cm BT /F1 12 Tf 3 Tr (Hello OCR) Tj ET Q',
      'BT /F1 12 Tf 0 Tr (Visible) Tj ET',
    ].join('\n');
    const kept = extractInvisibleOcrBlocks(src);
    expect(kept).toContain('3 Tr');
    expect(kept).toContain('Hello OCR');
    expect(kept).not.toContain('/Im0 Do');
    expect(kept).not.toContain('Visible');
  });

  it('compresses a monochrome scan with lossless mask, preserved OCR text, and non-inverted black-on-white polarity', async () => {
    const pixels = makeScanPagePixels(450, 600, false);
    const pdfBytes = await buildScanPdf(pixels, { withOcrText: 'PRESERVED_OCR' });
    const engine = new MrcScanEngine({
      dpi: 200,
      renderPage: async () => pixels,
    });

    const out = await engine.run(makeCtx(pdfBytes));
    expect(out).not.toBeNull();
    expect(out!.engineId).toBe('mrc-scan');
    expect(out!.stats.mrcPages).toBe(1);
    expect(out!.preservesTextLayer).toBe(true);
    expect(out!.rasterized).toBe(false);

    // Ensure no lossy JBIG2 filter was emitted and verify lossless mask filter exists.
    const doc = await PDFDocument.load(out!.bytes);
    let sawLosslessMask = false;
    let sawJbig2 = false;
    for (const [, obj] of doc.context.enumerateIndirectObjects()) {
      if (obj instanceof PDFRawStream) {
        const filter = obj.dict.lookup(PDFName.of('Filter'));
        const fName = filter instanceof PDFName ? filter.decodeText() : '';
        if (fName === 'JBIG2Decode') sawJbig2 = true;
        if (obj.dict.lookup(PDFName.of('ImageMask')) && (fName === 'CCITTFaxDecode' || fName === 'FlateDecode')) {
          sawLosslessMask = true;
        }
      }
    }
    expect(sawJbig2).toBe(false);
    expect(sawLosslessMask).toBe(true);

    // Confirm invisible OCR text survived in content stream.
    const pageContentRef = doc.getPage(0).node.get(PDFName.of('Contents'));
    const streamObj = doc.context.lookup(pageContentRef) as PDFRawStream;
    const text = new TextDecoder('latin1').decode(decodePDFRawStream(streamObj).decode());
    expect(text).toContain('3 Tr');
    expect(text).toContain('PRESERVED_OCR');

    // Render with Ghostscript 10.06.0 to assert black-on-white polarity is NOT inverted!
    const rendered = await renderRgbWithGs(out!.bytes, 72);
    let brightCount = 0;
    let darkCount = 0;
    for (let i = 0; i < rendered.width * rendered.height; i++) {
      const r = rendered.rgba[i * 4] ?? 0;
      const g = rendered.rgba[i * 4 + 1] ?? 0;
      const b = rendered.rgba[i * 4 + 2] ?? 0;
      const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      if (lum > 180) brightCount++;
      if (lum < 80) darkCount++;
    }
    expect(brightCount).toBeGreaterThan(rendered.width * rendered.height * 0.65);
    expect(darkCount).toBeGreaterThan(rendered.width * rendered.height * 0.02);
  });

  it('handles colored stamp ink via masked foreground layer without inversion', async () => {
    const pixels = makeScanPagePixels(450, 600, true);
    const pdfBytes = await buildScanPdf(pixels);
    const engine = new MrcScanEngine({
      dpi: 200,
      renderPage: async () => pixels,
    });
    const out = await engine.run(makeCtx(pdfBytes));
    expect(out).not.toBeNull();

    const rendered = await renderRgbWithGs(out!.bytes, 72);
    // Stamp sits at bottom-right area; confirm red pixels stay distinctly red on bright paper.
    let redPixels = 0;
    let brightPaper = 0;
    for (let i = 0; i < rendered.width * rendered.height; i++) {
      const r = rendered.rgba[i * 4] ?? 0;
      const g = rendered.rgba[i * 4 + 1] ?? 0;
      const b = rendered.rgba[i * 4 + 2] ?? 0;
      if (r > 130 && g < 80 && b < 80) redPixels++;
      if (r > 180 && g > 180 && b > 170) brightPaper++;
    }
    expect(redPixels).toBeGreaterThan(50);
    expect(brightPaper).toBeGreaterThan(rendered.width * rendered.height * 0.6);
  });

  it('skips continuous-tone photo-only pages cleanly with pdf-mrc-skipped-photo', async () => {
    const photo = makePhotoPixels(400, 400);
    const pdfBytes = await buildScanPdf(photo);
    const engine = new MrcScanEngine({
      dpi: 200,
      renderPage: async () => photo,
    });
    const out = await engine.run(makeCtx(pdfBytes));
    expect(out).toBeNull();

    // Mixed PDF: page 0 is photo, page 1 is text scan => emits pdf-mrc-skipped-photo for page 1.
    const doc = await PDFDocument.create();
    const p0 = doc.addPage([216, 288]);
    const p1 = doc.addPage([216, 288]);
    const jpg0 = jpegJs.encode({ data: photo.data, width: photo.width, height: photo.height }, 90).data;
    const scan = makeScanPagePixels(450, 600, false);
    const jpg1 = jpegJs.encode({ data: scan.data, width: scan.width, height: scan.height }, 90).data;
    p0.drawImage(await doc.embedJpg(jpg0), { x: 0, y: 0, width: 216, height: 288 });
    p1.drawImage(await doc.embedJpg(jpg1), { x: 0, y: 0, width: 216, height: 288 });
    const mixedBytes = await doc.save();

    const mixedEngine = new MrcScanEngine({
      dpi: 200,
      renderPage: async (pageIdx) => (pageIdx === 0 ? photo : scan),
    });
    const mixedCtx = makeCtx(mixedBytes, {
      analysis: {
        pageCount: 2,
        docClass: 'scan',
        pages: [
          {
            index: 0, widthPt: 216, heightPt: 288, rotationDeg: 0, isGiant: false, isScanPage: true,
            hasText: false, hasInvisibleOcrText: false, textChars: 0, hasDevanagari: false, imageCount: 1,
          },
          {
            index: 1, widthPt: 216, heightPt: 288, rotationDeg: 0, isGiant: false, isScanPage: true,
            hasText: false, hasInvisibleOcrText: false, textChars: 0, hasDevanagari: false, imageCount: 1,
          },
        ],
      },
    });
    const mixedOut = await mixedEngine.run(mixedCtx);
    expect(mixedOut).not.toBeNull();
    expect(mixedOut!.stats.mrcPages).toBe(1);
    expect(mixedOut!.warnings.some((w) => w.code === 'pdf-mrc-skipped-photo')).toBe(true);
  });

  it('respects allowMrc and signature/form/attachment guards', () => {
    const engine = new MrcScanEngine({ renderPage: async () => makeScanPagePixels(100, 100) });
    const dummy = new Uint8Array([1, 2, 3]);
    expect(engine.checkAvailability(makeCtx(dummy, { options: { allowMrc: false } })).available).toBe(false);
    expect(
      engine.checkAvailability(
        makeCtx(dummy, {
          analysis: { signatures: { present: true, count: 1, hasByteRange: true, fieldNames: ['S'] } },
        }),
      ).available,
    ).toBe(false);
  });
});
