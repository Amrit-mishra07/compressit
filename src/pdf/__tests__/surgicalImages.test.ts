import { PDFDocument, PDFName, PDFNumber, PDFRawStream, PDFString, StandardFonts } from '@cantoo/pdf-lib';
import { zlibSync } from 'fflate';
import { beforeAll, describe, expect, it } from 'vitest';
import { MozJpegCodec, initJpegDecode, initJpegEncode } from '../../codecs/jpeg';
import { Ssimulacra2Metric, initSsimulacra2FromBytes } from '../../codecs/metric-ssimulacra2';
import { initResize, resizePixels } from '../../codecs/resize';
import { loadWasmBytes, loadWasmModule } from '../../codecs/__tests__/load-wasm';
import type { MetricScoreOptions, PerceptualMetric, PixelBuffer } from '../../types/codecs';
import type { PdfAnalysis, PdfEngineContext, PdfImageCodecOps } from '../../types/pdf';
import { SurgicalImagesEngine } from '../engines/surgicalImages';
import { parseJpegSofComponents } from '../imageStreams';

function makePhotoRgba(w: number, h: number): PixelBuffer {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const n = ((x * 73 + y * 139 + (x ^ y) * 31) * 19) & 63;
      data[i] = Math.min(255, Math.round((x / w) * 200) + n);
      data[i + 1] = Math.min(255, Math.round((y / h) * 190) + ((n * 3) >> 2));
      data[i + 2] = Math.min(255, 80 + ((x + y) % 120) + (n >> 1));
      data[i + 3] = 255;
    }
  }
  return { data, width: w, height: h, colorSpace: 'srgb' };
}

function makeGrayBytes(w: number, h: number): Uint8Array {
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      out[y * w + x] = (((x * 37 + y * 91) ^ (x * y)) + (y >> 1)) & 255;
    }
  }
  return out;
}

function makeRealCodecs(): PdfImageCodecOps {
  const jpeg = new MozJpegCodec();
  return {
    decodeImage: async (format, bytes, opts) => {
      if (format !== 'jpeg') throw new Error(`Unsupported test decode ${format}`);
      return jpeg.decode(bytes, { allowCanvas: false, maxInputPixels: opts?.maxInputPixels ?? 64_000_000 });
    },
    encodeImage: (pixels, opts) => jpeg.encode(pixels, opts),
    resize: (pixels, width, height, opts) => resizePixels(pixels, width, height, opts),
    getMetric: async () => null,
  };
}

function makeAnalysis(bytes: number, imageCount = 1, sig = false): PdfAnalysis {
  return {
    filename: 'doc.pdf',
    pdfVersion: '1.7',
    pageCount: 1,
    docClass: 'mixed',
    pages: [],
    bytes: {
      totalBytes: bytes,
      imagesBytes: bytes,
      compressibleImagesBytes: bytes,
      passthroughImagesBytes: 0,
      fontsBytes: 0,
      attachmentsBytes: 0,
      otherBytes: 0,
      imageCount,
      uniqueImageCount: imageCount,
      sharedImageCount: 0,
      smaskPairCount: 0,
    },
    text: {
      hasTextLayer: true,
      pagesWithText: 1,
      totalChars: 20,
      hasInvisibleOcrText: false,
      hasDevanagari: false,
    },
    forms: { kind: 'none', fieldCount: 0, hasSignatureFields: false, needsAppearances: false },
    signatures: { present: sig, count: sig ? 1 : 0, hasByteRange: sig, fieldNames: sig ? ['S1'] : [] },
    attachments: { hasEmbeddedFiles: false, embeddedFileCount: 0, isPortfolio: false, names: [] },
    encryption: { kind: 'none' },
    xrefRecovered: false,
    floor: { floorBytes: 0, exceedsTarget: false, dominantFactors: [] },
    diagnostics: [],
  };
}

function makeCtx(
  workingBytes: Uint8Array,
  targetMaxBytes: number | null,
  codecs: PdfImageCodecOps,
  overrides: Partial<PdfEngineContext> = {},
): PdfEngineContext {
  return {
    originalBytes: workingBytes,
    workingBytes,
    analysis: makeAnalysis(workingBytes.byteLength),
    targetBand:
      targetMaxBytes === null
        ? null
        : {
            minBytes: 0,
            maxBytes: targetMaxBytes,
            targetMinBytes: Math.floor(targetMaxBytes * 0.9),
            targetMaxBytes: Math.floor(targetMaxBytes * 0.97),
            idealBytes: Math.floor(targetMaxBytes * 0.935),
            kbWindowConflict: false,
          },
    options: {
      target: targetMaxBytes === null ? { mode: 'none' } : { mode: 'max', maxBytes: targetMaxBytes },
      qualityPreset: 'balanced',
      stripMetadata: false,
      safeAsciiFilename: false,
      confirmBreakSignatures: false,
      allowFlattenForms: false,
      allowDropAttachments: false,
      allowGhostscriptDownload: false,
      allowMrc: false,
      allowRasterizeSmallest: false,
      isMobile: false,
      canvasTrusted: false,
    },
    codecs,
    isCancelled: () => false,
    onProgress: () => undefined,
    ...overrides,
  };
}

beforeAll(async () => {
  await Promise.all([
    initJpegDecode(loadWasmModule('node_modules/@jsquash/jpeg/codec/dec/mozjpeg_dec.wasm')),
    initJpegEncode(loadWasmModule('node_modules/@jsquash/jpeg/codec/enc/mozjpeg_enc.wasm')),
    initResize(loadWasmBytes('node_modules/@jsquash/resize/lib/resize/pkg/squoosh_resize_bg.wasm')),
    initSsimulacra2FromBytes(loadWasmBytes('public/wasm/ssimulacra2.wasm')),
  ]);
});

describe('SurgicalImagesEngine', () => {
  it('replaces compressible images under target while preserving text, links, outlines, and forms', async () => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const page = doc.addPage([400, 400]);
    page.drawText('Preserved text layer', { x: 20, y: 360, font, size: 14 });

    // Add link annotation
    const annot = doc.context.obj({
      Type: 'Annot',
      Subtype: 'Link',
      Rect: [20, 340, 120, 360],
      A: { S: 'URI', URI: PDFString.of('https://example.org') },
    });
    page.node.set(PDFName.of('Annots'), doc.context.obj([doc.context.register(annot)]));

    // Add bookmark outline
    const outlineItem = doc.context.register(
      doc.context.obj({ Title: PDFString.of('Section 1'), Dest: [page.ref, PDFName.of('Fit')] }),
    );
    const outlines = doc.context.register(
      doc.context.obj({ Type: 'Outlines', First: outlineItem, Last: outlineItem, Count: 1 }),
    );
    doc.catalog.set(PDFName.of('Outlines'), outlines);

    // Add AcroForm field
    const field = doc.getForm().createTextField('applicant');
    field.setText('Ravi');

    // Add compressible high-quality RGB JPEG image
    const codecs = makeRealCodecs();
    const jpg = await codecs.encodeImage(makePhotoRgba(240, 180), {
      format: 'jpeg',
      quality: 98,
      chroma: '4:4:4',
      progressive: false,
    });
    const imgRef = doc.context.register(
      PDFRawStream.of(
        doc.context.obj({
          Type: 'XObject',
          Subtype: 'Image',
          Width: 240,
          Height: 180,
          BitsPerComponent: 8,
          ColorSpace: 'DeviceRGB',
          Filter: 'DCTDecode',
        }),
        jpg.bytes,
      ),
    );
    page.node.set(PDFName.of('Resources'), doc.context.obj({ XObject: { Photo: imgRef } }));

    const origBytes = await doc.save({ useObjectStreams: true });
    const targetMax = Math.max(12_000, Math.floor(origBytes.byteLength * 0.65));

    const engine = new SurgicalImagesEngine();
    const out = await engine.run(makeCtx(origBytes, targetMax, codecs));
    expect(out).not.toBeNull();
    expect(out!.bytes.byteLength).toBeLessThan(origBytes.byteLength);
    expect(out!.stats.imagesReplaced).toBe(1);
    expect(out!.preservesTextLayer).toBe(true);
    expect(out!.preservesForms).toBe(true);
    expect(out!.preservesLinksAndBookmarks).toBe(true);

    const reloaded = await PDFDocument.load(out!.bytes);
    expect(reloaded.getPageCount()).toBe(1);
    expect(reloaded.catalog.has(PDFName.of('Outlines'))).toBe(true);
    expect(reloaded.getPage(0).node.has(PDFName.of('Annots'))).toBe(true);
    expect(reloaded.getForm().getTextField('applicant').getText()).toBe('Ravi');
  });

  it('enforces DeviceGray SOF0=1 invariant and switches to DeviceRGB if encoder outputs 3 channels', async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([200, 200]);
    const grayRaw = makeGrayBytes(128, 128);
    const flateGray = zlibSync(grayRaw, { level: 1 });
    const grayRef = doc.context.register(
      PDFRawStream.of(
        doc.context.obj({
          Type: 'XObject',
          Subtype: 'Image',
          Width: 128,
          Height: 128,
          BitsPerComponent: 8,
          ColorSpace: 'DeviceGray',
          Filter: 'FlateDecode',
        }),
        flateGray,
      ),
    );
    page.node.set(PDFName.of('Resources'), doc.context.obj({ XObject: { G: grayRef } }));
    const origBytes = await doc.save({ useObjectStreams: true });

    // Real MozJPEG grayscale MUST emit 1-component SOF0 + /DeviceGray.
    const realCodecs = makeRealCodecs();
    const realOut = await new SurgicalImagesEngine().run(
      makeCtx(origBytes, Math.floor(origBytes.byteLength * 0.6), realCodecs),
    );
    expect(realOut).not.toBeNull();
    const rDoc = await PDFDocument.load(realOut!.bytes);
    const rStream = rDoc.context.lookup(grayRef) as PDFRawStream;
    expect(rStream.dict.lookupMaybe(PDFName.of('Filter'), PDFName)?.toString()).toBe('/DCTDecode');
    expect(rStream.dict.lookupMaybe(PDFName.of('ColorSpace'), PDFName)?.toString()).toBe('/DeviceGray');
    expect(parseJpegSofComponents(rStream.getContents())).toBe(1);

    // Faulty encoder returning 3-component JPEG when grayscale=true MUST NOT label it /DeviceGray.
    const faultyCodecs: PdfImageCodecOps = {
      ...realCodecs,
      encodeImage: (pixels, opts) => {
        if (opts.format !== 'jpeg') return realCodecs.encodeImage(pixels, opts);
        return realCodecs.encodeImage(pixels, { ...opts, grayscale: false });
      },
    };
    const safeOut = await new SurgicalImagesEngine().run(
      makeCtx(origBytes, Math.floor(origBytes.byteLength * 0.6), faultyCodecs),
    );
    expect(safeOut).not.toBeNull();
    const sDoc = await PDFDocument.load(safeOut!.bytes);
    const sStream = sDoc.context.lookup(grayRef) as PDFRawStream;
    if (sStream.dict.lookupMaybe(PDFName.of('Filter'), PDFName)?.toString() === '/DCTDecode') {
      const sof = parseJpegSofComponents(sStream.getContents());
      const cs = sStream.dict.lookupMaybe(PDFName.of('ColorSpace'), PDFName)?.toString();
      expect(cs).toBe(sof === 1 ? '/DeviceGray' : '/DeviceRGB');
    }
  });

  it('resizes paired SMask identically, keeps SMask Flate gray, and drops stale /DecodeParms', async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([200, 200]);

    const w = 160;
    const h = 120;
    const photo = makePhotoRgba(w, h);
    const rgbRaw = new Uint8Array(w * h * 3);
    for (let i = 0; i < w * h; i++) {
      rgbRaw[i * 3] = photo.data[i * 4]!;
      rgbRaw[i * 3 + 1] = photo.data[i * 4 + 1]!;
      rgbRaw[i * 3 + 2] = photo.data[i * 4 + 2]!;
    }
    const alphaRaw = new Uint8Array(w * h);
    for (let i = 0; i < w * h; i++) {
      alphaRaw[i] = i % w < w / 2 ? 255 : 64;
    }

    const maskRef = doc.context.register(
      PDFRawStream.of(
        doc.context.obj({
          Type: 'XObject',
          Subtype: 'Image',
          Width: w,
          Height: h,
          BitsPerComponent: 8,
          ColorSpace: 'DeviceGray',
          Filter: 'FlateDecode',
        }),
        zlibSync(alphaRaw, { level: 1 }),
      ),
    );
    const baseRef = doc.context.register(
      PDFRawStream.of(
        doc.context.obj({
          Type: 'XObject',
          Subtype: 'Image',
          Width: w,
          Height: h,
          BitsPerComponent: 8,
          ColorSpace: 'DeviceRGB',
          Filter: 'FlateDecode',
          DecodeParms: { Predictor: 1, Colors: 3, BitsPerComponent: 8, Columns: w },
          SMask: maskRef,
        }),
        zlibSync(rgbRaw, { level: 1 }),
      ),
    );
    page.node.set(PDFName.of('Resources'), doc.context.obj({ XObject: { Pair: baseRef } }));
    const origBytes = await doc.save({ useObjectStreams: true });

    const codecs = makeRealCodecs();
    const out = await new SurgicalImagesEngine().run(
      makeCtx(origBytes, Math.floor(origBytes.byteLength * 0.35), codecs),
    );
    expect(out).not.toBeNull();
    expect(out!.stats.smaskPairsHandled).toBe(1);

    const reloaded = await PDFDocument.load(out!.bytes);
    const baseStream = reloaded.context.lookup(baseRef) as PDFRawStream;
    const maskStream = reloaded.context.lookup(maskRef) as PDFRawStream;

    const bw = baseStream.dict.lookupMaybe(PDFName.of('Width'), PDFNumber)?.asNumber();
    const bh = baseStream.dict.lookupMaybe(PDFName.of('Height'), PDFNumber)?.asNumber();
    const mw = maskStream.dict.lookupMaybe(PDFName.of('Width'), PDFNumber)?.asNumber();
    const mh = maskStream.dict.lookupMaybe(PDFName.of('Height'), PDFNumber)?.asNumber();
    expect(mw).toBe(bw);
    expect(mh).toBe(bh);
    expect(maskStream.dict.lookupMaybe(PDFName.of('Filter'), PDFName)?.toString()).toBe('/FlateDecode');
    expect(maskStream.dict.lookupMaybe(PDFName.of('ColorSpace'), PDFName)?.toString()).toBe('/DeviceGray');
    if (baseStream.dict.lookupMaybe(PDFName.of('Filter'), PDFName)?.toString() === '/DCTDecode') {
      expect(baseStream.dict.has(PDFName.of('DecodeParms'))).toBe(false);
    }
  });

  it('does not downsample unmeasurable images when an effectiveDpiMap is supplied', async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([200, 200]);
    const codecs = makeRealCodecs();
    const jpg = await codecs.encodeImage(makePhotoRgba(160, 120), {
      format: 'jpeg',
      quality: 96,
      chroma: '4:4:4',
      progressive: false,
    });
    const imgRef = doc.context.register(
      PDFRawStream.of(
        doc.context.obj({
          Type: 'XObject',
          Subtype: 'Image',
          Width: 160,
          Height: 120,
          BitsPerComponent: 8,
          ColorSpace: 'DeviceRGB',
          Filter: 'DCTDecode',
        }),
        jpg.bytes,
      ),
    );
    page.node.set(PDFName.of('Resources'), doc.context.obj({ XObject: { Im: imgRef } }));
    const origBytes = await doc.save({ useObjectStreams: true });

    // Empty DPI map -> image transform unknown -> dimensions must stay 160x120!
    const engine = new SurgicalImagesEngine({ effectiveDpiMap: new Map() });
    const out = await engine.run(makeCtx(origBytes, 4000, codecs));
    expect(out).not.toBeNull();
    const reloaded = await PDFDocument.load(out!.bytes);
    const s = reloaded.context.lookup(imgRef) as PDFRawStream;
    expect(s.dict.lookupMaybe(PDFName.of('Width'), PDFNumber)?.asNumber()).toBe(160);
    expect(s.dict.lookupMaybe(PDFName.of('Height'), PDFNumber)?.asNumber()).toBe(120);
  });

  it('leaves passthrough images (CMYK, /ImageMask, color-key /Mask) untouched', async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([200, 200]);
    const codecs = makeRealCodecs();
    const rgbJpg = (
      await codecs.encodeImage(makePhotoRgba(64, 64), {
        format: 'jpeg',
        quality: 90,
        chroma: '4:2:0',
        progressive: false,
      })
    ).bytes;
    const raw = zlibSync(new Uint8Array(64 * 64).fill(85));

    const cmykRef = doc.context.register(
      PDFRawStream.of(
        doc.context.obj({ Type: 'XObject', Subtype: 'Image', Width: 64, Height: 64, BitsPerComponent: 8, ColorSpace: 'DeviceCMYK', Filter: 'DCTDecode' }),
        rgbJpg.slice(),
      ),
    );
    const maskRef = doc.context.register(
      PDFRawStream.of(
        doc.context.obj({ Type: 'XObject', Subtype: 'Image', Width: 64, Height: 64, BitsPerComponent: 8, ColorSpace: 'DeviceGray', Filter: 'FlateDecode', Mask: [0, 5] }),
        raw.slice(),
      ),
    );
    page.node.set(PDFName.of('Resources'), doc.context.obj({ XObject: { C: cmykRef, M: maskRef } }));
    const origBytes = await doc.save({ useObjectStreams: true });

    const out = await new SurgicalImagesEngine().run(makeCtx(origBytes, 5000, codecs));
    expect(out).toBeNull();
  });

  it('skips unconfirmed signed PDFs and returns null when cancelled', async () => {
    const doc = await PDFDocument.create();
    doc.addPage([100, 100]);
    const bytes = await doc.save();
    const codecs = makeRealCodecs();
    const engine = new SurgicalImagesEngine();

    const signedCtx = makeCtx(bytes, 10_000, codecs, {
      analysis: makeAnalysis(bytes.byteLength, 1, true),
    });
    expect(engine.checkAvailability(signedCtx)).toEqual({
      available: false,
      skipReason: 'pdf-signed-warning',
    });

    const cancelled = await engine.run(makeCtx(bytes, 10_000, codecs, { isCancelled: () => true }));
    expect(cancelled).toBeNull();
  });

  it('scores on a single capped comparison proxy and skips ssimulacra2 on identical buffers', async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([400, 300]);
    const codecs = makeRealCodecs();
    const jpg = await codecs.encodeImage(makePhotoRgba(640, 480), {
      format: 'jpeg',
      quality: 96,
      chroma: '4:4:4',
      progressive: false,
    });
    const imgRef = doc.context.register(
      PDFRawStream.of(
        doc.context.obj({
          Type: 'XObject',
          Subtype: 'Image',
          Width: 640,
          Height: 480,
          BitsPerComponent: 8,
          ColorSpace: 'DeviceRGB',
          Filter: 'DCTDecode',
        }),
        jpg.bytes,
      ),
    );
    page.node.set(PDFName.of('Resources'), doc.context.obj({ XObject: { P: imgRef } }));
    const origBytes = await doc.save({ useObjectStreams: true });

    const calls: Array<{ w: number; h: number; opts?: MetricScoreOptions }> = [];
    const spyMetric: PerceptualMetric = {
      id: 'ssimulacra2',
      isAvailable: async () => true,
      score: async (ref, _dist, opts) => {
        calls.push({ w: ref.width, h: ref.height, opts });
        return { score: 85, sampled: false, tileCount: 1 };
      },
    };
    const spyCodecs: PdfImageCodecOps = {
      ...codecs,
      getMetric: async () => spyMetric,
    };

    const out = await new SurgicalImagesEngine().run(
      makeCtx(origBytes, Math.floor(origBytes.byteLength * 0.5), spyCodecs),
    );
    expect(out).not.toBeNull();
    expect(calls.length).toBeGreaterThan(0);
    for (const call of calls) {
      const longSide = Math.max(call.w, call.h);
      expect(longSide).toBeLessThanOrEqual(320);
      expect(call.opts?.maxTiles).toBe(1);
      expect(call.opts?.tileSize).toBeGreaterThanOrEqual(longSide);
    }

    // Identical decoded pixels must skip metric.score entirely.
    let identicalMetricCalls = 0;
    const basePx = makePhotoRgba(128, 96);
    const identicalDoc = await PDFDocument.create();
    const identicalPage = identicalDoc.addPage([200, 150]);
    const idJpg = await codecs.encodeImage(basePx, {
      format: 'jpeg',
      quality: 96,
      chroma: '4:4:4',
      progressive: false,
    });
    const idRef = identicalDoc.context.register(
      PDFRawStream.of(
        identicalDoc.context.obj({
          Type: 'XObject',
          Subtype: 'Image',
          Width: 128,
          Height: 96,
          BitsPerComponent: 8,
          ColorSpace: 'DeviceRGB',
          Filter: 'DCTDecode',
        }),
        idJpg.bytes,
      ),
    );
    identicalPage.node.set(PDFName.of('Resources'), identicalDoc.context.obj({ XObject: { I: idRef } }));
    const idBytes = await identicalDoc.save({ useObjectStreams: true });
    const identicalCodecs: PdfImageCodecOps = {
      ...codecs,
      decodeImage: async () => ({
        pixels: { data: new Uint8ClampedArray(basePx.data), width: 128, height: 96, colorSpace: 'srgb' },
        decodedVia: 'wasm-jpeg',
        originalWidth: 128,
        originalHeight: 96,
        bitDepth: 8,
        hadAlpha: false,
        exifOrientationApplied: false,
      }),
      getMetric: async () => ({
        id: 'ssimulacra2',
        isAvailable: async () => true,
        score: async () => {
          identicalMetricCalls++;
          return { score: 90, sampled: false, tileCount: 1 };
        },
      }),
    };
    await new SurgicalImagesEngine().run(makeCtx(idBytes, Math.floor(idBytes.byteLength * 0.5), identicalCodecs));
    expect(identicalMetricCalls).toBe(0);
  });

  it('compresses photo-heavy.pdf under 500 KB and 200 KB in well under 10s with real ssimulacra2', async () => {
    const photoBytes = loadWasmBytes('tests/fixtures/pdf/generated/photo-heavy.pdf');
    const realMetric = new Ssimulacra2Metric();
    const codecs: PdfImageCodecOps = {
      ...makeRealCodecs(),
      getMetric: async () => realMetric,
    };
    const engine = new SurgicalImagesEngine();

    const t500 = performance.now();
    const out500 = await engine.run(makeCtx(photoBytes, 500_000, codecs));
    const ms500 = Math.round(performance.now() - t500);
    expect(out500).not.toBeNull();
    expect(out500!.bytes.byteLength).toBeLessThanOrEqual(500_000);
    expect(ms500).toBeLessThan(10_000);
    expect((await PDFDocument.load(out500!.bytes)).getPageCount()).toBe(4);

    const t200 = performance.now();
    const out200 = await engine.run(makeCtx(photoBytes, 200_000, codecs));
    const ms200 = Math.round(performance.now() - t200);
    expect(out200).not.toBeNull();
    expect(out200!.bytes.byteLength).toBeLessThanOrEqual(200_000);
    expect(ms200).toBeLessThan(10_000);
    expect((await PDFDocument.load(out200!.bytes)).getPageCount()).toBe(4);
  }, 30_000);
});
