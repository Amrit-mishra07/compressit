import { PDFDict, PDFDocument, PDFName, PDFRawStream, PDFString } from '@cantoo/pdf-lib';
import { describe, expect, it } from 'vitest';
import type { PdfAnalysis, PdfEngineContext } from '../../types/pdf';
import {
  LosslessCleanupEngine,
  collectReachableRefs,
  deduplicateStreams,
  pruneUnreachableObjects,
} from '../engines/losslessCleanup';

function makeMinimalAnalysis(bytes: number, overrides: Partial<PdfAnalysis> = {}): PdfAnalysis {
  return {
    filename: 'sample.pdf',
    pdfVersion: '1.7',
    pageCount: 1,
    docClass: 'digital',
    pages: [],
    bytes: {
      totalBytes: bytes,
      imagesBytes: 0,
      compressibleImagesBytes: 0,
      passthroughImagesBytes: 0,
      fontsBytes: 0,
      attachmentsBytes: 0,
      otherBytes: bytes,
      imageCount: 0,
      uniqueImageCount: 0,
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
    floor: { floorBytes: bytes, exceedsTarget: false, dominantFactors: [] },
    diagnostics: [],
    ...overrides,
  };
}

function makeCtx(
  workingBytes: Uint8Array,
  overrides: Partial<PdfEngineContext> = {},
): PdfEngineContext {
  return {
    originalBytes: workingBytes,
    workingBytes,
    analysis: makeMinimalAnalysis(workingBytes.byteLength),
    targetBand: null,
    options: {
      target: { mode: 'none' },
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
    codecs: {
      decodeImage: async () => {
        throw new Error('not expected');
      },
      encodeImage: async () => {
        throw new Error('not expected');
      },
      resize: async () => {
        throw new Error('not expected');
      },
      getMetric: async () => null,
    },
    isCancelled: () => false,
    onProgress: () => undefined,
    ...overrides,
  };
}

describe('LosslessCleanupEngine', () => {
  it('prunes unreachable orphan objects and shrinks saved PDF', async () => {
    const doc = await PDFDocument.create();
    doc.addPage([200, 200]);
    const orphanBytes = new Uint8Array(12_000);
    for (let i = 0; i < orphanBytes.length; i++) orphanBytes[i] = (i * 29 + 17) & 255;
    const orphan = PDFRawStream.of(doc.context.obj({ Subtype: 'Image' }), orphanBytes);
    const orphanRef = doc.context.register(orphan);

    const bloatedBytes = await doc.save({ useObjectStreams: false });
    expect(bloatedBytes.byteLength).toBeGreaterThan(12_000);

    const engine = new LosslessCleanupEngine();
    const out = await engine.run(makeCtx(bloatedBytes));
    expect(out).not.toBeNull();
    expect(out!.bytes.byteLength).toBeLessThan(2_500);
    expect(out!.preservesTextLayer).toBe(true);
    expect(out!.preservesForms).toBe(true);
    expect(out!.preservesLinksAndBookmarks).toBe(true);

    const reloaded = await PDFDocument.load(out!.bytes);
    expect(reloaded.getPageCount()).toBe(1);
    expect(reloaded.context.lookup(orphanRef)).toBeUndefined();
  });

  it('handles cyclic indirect references safely in reachability GC', async () => {
    const doc = await PDFDocument.create();
    doc.addPage([100, 100]);
    const a = doc.context.obj({});
    const b = doc.context.obj({});
    const refA = doc.context.register(a);
    const refB = doc.context.register(b);
    a.set(PDFName.of('Next'), refB);
    b.set(PDFName.of('Prev'), refA);
    doc.catalog.set(PDFName.of('CycleTest'), refA);

    const orphan = doc.context.register(doc.context.obj({ Orphan: true }));
    const reachable = collectReachableRefs(doc.context);
    expect(reachable.has(refA.toString())).toBe(true);
    expect(reachable.has(refB.toString())).toBe(true);
    expect(reachable.has(orphan.toString())).toBe(false);

    expect(pruneUnreachableObjects(doc.context)).toBe(1);
  });

  it('deduplicates identical image streams AND layered SMask pairs, never merging differing dicts', async () => {
    const doc = await PDFDocument.create();
    const page1 = doc.addPage([200, 200]);
    const page2 = doc.addPage([200, 200]);

    const imgBytes = new Uint8Array(6_000);
    for (let i = 0; i < imgBytes.length; i++) imgBytes[i] = (i * 53 + 7) & 255;
    const maskBytes = new Uint8Array(2_000);
    for (let i = 0; i < maskBytes.length; i++) maskBytes[i] = (i * 19 + 3) & 255;

    const mask1 = doc.context.register(
      PDFRawStream.of(
        doc.context.obj({ Type: 'XObject', Subtype: 'Image', Width: 10, Height: 10, BitsPerComponent: 8, ColorSpace: 'DeviceGray' }),
        maskBytes.slice(),
      ),
    );
    const mask2 = doc.context.register(
      PDFRawStream.of(
        doc.context.obj({ Type: 'XObject', Subtype: 'Image', Width: 10, Height: 10, BitsPerComponent: 8, ColorSpace: 'DeviceGray' }),
        maskBytes.slice(),
      ),
    );
    const img1 = doc.context.register(
      PDFRawStream.of(
        doc.context.obj({ Type: 'XObject', Subtype: 'Image', Width: 10, Height: 10, BitsPerComponent: 8, ColorSpace: 'DeviceRGB', SMask: mask1 }),
        imgBytes.slice(),
      ),
    );
    const img2 = doc.context.register(
      PDFRawStream.of(
        doc.context.obj({ Type: 'XObject', Subtype: 'Image', Width: 10, Height: 10, BitsPerComponent: 8, ColorSpace: 'DeviceRGB', SMask: mask2 }),
        imgBytes.slice(),
      ),
    );
    // Same raw bytes as imgBytes, but different ColorSpace -> MUST NOT merge!
    const imgDiffCs = doc.context.register(
      PDFRawStream.of(
        doc.context.obj({ Type: 'XObject', Subtype: 'Image', Width: 10, Height: 10, BitsPerComponent: 8, ColorSpace: 'DeviceGray' }),
        imgBytes.slice(),
      ),
    );

    const res1 = doc.context.obj({ XObject: doc.context.obj({ Im1: img1, ImDiff: imgDiffCs }) });
    const res2 = doc.context.obj({ XObject: doc.context.obj({ Im2: img2 }) });
    page1.node.set(PDFName.of('Resources'), res1);
    page2.node.set(PDFName.of('Resources'), res2);

    const rawPdf = await doc.save({ useObjectStreams: false });
    const engine = new LosslessCleanupEngine();
    const out = await engine.run(makeCtx(rawPdf));
    expect(out).not.toBeNull();
    expect(out!.stats.imagesDeduped).toBe(2); // mask2 -> mask1, then img2 -> img1
    expect(out!.bytes.byteLength).toBeLessThan(rawPdf.byteLength - 7_000);

    const reloaded = await PDFDocument.load(out!.bytes);
    const p1XObj = reloaded.getPage(0).node.lookupMaybe(PDFName.of('Resources'), PDFDict);
    expect(p1XObj).toBeDefined();
    const countImages = reloaded.context
      .enumerateIndirectObjects()
      .filter(
        ([, o]) =>
          o instanceof PDFRawStream &&
          o.dict.lookupMaybe(PDFName.of('Subtype'), PDFName)?.toString() === '/Image',
      ).length;
    // Only 3 image objects should remain: mask1, img1, imgDiffCs.
    expect(countImages).toBe(3);

    // Direct call smoke check on zero-duplicate doc
    expect((await deduplicateStreams(reloaded.context)).streamsDeduped).toBe(0);
  });

  it('guards unconfirmed signed PDFs and preserves forms/metadata appropriately', async () => {
    const doc = await PDFDocument.create();
    doc.addPage([200, 200]);
    doc.setTitle('KeepMe');
    const form = doc.getForm();
    const tf = form.createTextField('fullName');
    tf.setText('Asha');

    const baseBytes = await doc.save({ useObjectStreams: false });
    const engine = new LosslessCleanupEngine();

    // Unconfirmed signature blocks engine.
    const signedCtx = makeCtx(baseBytes, {
      analysis: makeMinimalAnalysis(baseBytes.byteLength, {
        signatures: { present: true, count: 1, hasByteRange: true, fieldNames: ['Sig1'] },
      }),
    });
    expect(engine.checkAvailability(signedCtx)).toEqual({
      available: false,
      skipReason: 'pdf-signed-warning',
    });

    // Confirmed signature runs and emits warning.
    const confirmedCtx = makeCtx(baseBytes, {
      analysis: makeMinimalAnalysis(baseBytes.byteLength, {
        signatures: { present: true, count: 1, hasByteRange: true, fieldNames: ['Sig1'] },
      }),
      options: { ...signedCtx.options, confirmBreakSignatures: true },
    });
    expect(engine.checkAvailability(confirmedCtx).available).toBe(true);
    const outSigned = await engine.run(confirmedCtx);
    expect(outSigned?.warnings.some((w) => w.code === 'pdf-signed-warning')).toBe(true);

    // Keep metadata when stripMetadata=false; drop /Info when stripMetadata=true.
    const keptMeta = await engine.run(makeCtx(baseBytes));
    const reloadedKept = await PDFDocument.load(keptMeta!.bytes, { updateMetadata: false });
    expect(reloadedKept.getTitle()).toBe('KeepMe');
    expect(reloadedKept.getForm().getTextField('fullName').getText()).toBe('Asha');

    const strippedMeta = await engine.run(
      makeCtx(baseBytes, { options: { ...signedCtx.options, stripMetadata: true } }),
    );
    const strippedAscii = new TextDecoder('latin1').decode(strippedMeta!.bytes);
    expect(strippedAscii).not.toContain('KeepMe');
    expect(strippedAscii).not.toContain('/Info');
    const reloadedStripped = await PDFDocument.load(strippedMeta!.bytes, { updateMetadata: false });
    expect(reloadedStripped.getTitle()).toBeUndefined();
  });

  it('flattens incremental revisions into a single xref save', async () => {
    const doc = await PDFDocument.create();
    doc.addPage([200, 200]);
    const rev1 = await doc.save({ useObjectStreams: false });
    // Append a second %%EOF marker simulating an incremental update revision.
    const tail = new TextEncoder().encode('\n% incremental revision\nstartxref\n0\n%%EOF\n');
    const twoRev = new Uint8Array(rev1.byteLength + tail.byteLength);
    twoRev.set(rev1, 0);
    twoRev.set(tail, rev1.byteLength);
    expect(new TextDecoder('latin1').decode(twoRev).match(/%%EOF/g)?.length).toBe(2);

    const out = await new LosslessCleanupEngine().run(makeCtx(twoRev));
    expect(out).not.toBeNull();
    const outText = new TextDecoder('latin1').decode(out!.bytes);
    expect(outText.match(/%%EOF/g)?.length).toBe(1);
    const reloaded = await PDFDocument.load(out!.bytes);
    expect(reloaded.getPageCount()).toBe(1);
  });

  it('returns null when cancelled', async () => {
    const doc = await PDFDocument.create();
    doc.addPage([100, 100]);
    const bytes = await doc.save();
    const engine = new LosslessCleanupEngine();
    const res = await engine.run(makeCtx(bytes, { isCancelled: () => true }));
    expect(res).toBeNull();
  });

  it('preserves XFA entry on load/save when preserveXFA is used', async () => {
    const doc = await PDFDocument.create();
    doc.addPage([200, 200]);
    const xfaStream = doc.context.register(
      PDFRawStream.of(doc.context.obj({}), new Uint8Array([60, 120, 62])),
    );
    const acro = doc.context.obj({ Fields: [], XFA: xfaStream });
    doc.catalog.set(PDFName.of('AcroForm'), doc.context.register(acro));
    doc.catalog.set(PDFName.of('CustomLink'), PDFString.of('https://example.com'));

    const bytes = await doc.save({ useObjectStreams: false });
    const out = await new LosslessCleanupEngine().run(makeCtx(bytes));
    expect(out).not.toBeNull();

    const reloaded = await PDFDocument.load(out!.bytes, { preserveXFA: true });
    expect(reloaded.getForm().hasXFA()).toBe(true);
    expect(reloaded.catalog.has(PDFName.of('CustomLink'))).toBe(true);
  });
});
