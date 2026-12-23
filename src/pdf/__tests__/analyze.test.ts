import { describe, expect, it } from 'vitest';
import { PDFDocument, PDFName, StandardFonts } from '@cantoo/pdf-lib';
import { MAX_PDF_BYTES_MOBILE } from '../constants';
import { PdfAnalyzeError, analyzePdf } from '../analyze';

function encodeAscii(str: string): Uint8Array {
  const out = new Uint8Array(str.length);
  for (let i = 0; i < str.length; i++) out[i] = str.charCodeAt(i) & 0xff;
  return out;
}

describe('analyzePdf', () => {
  it('rejects zero-byte, non-PDF, and oversized mobile inputs', async () => {
    await expect(
      analyzePdf(new Uint8Array(0), 'empty.pdf', { isMobile: false }),
    ).rejects.toMatchObject({ code: 'zero-byte' } satisfies Partial<PdfAnalyzeError>);

    await expect(
      analyzePdf(encodeAscii('hello world'), 'bad.pdf', { isMobile: false }),
    ).rejects.toMatchObject({ code: 'not-pdf' } satisfies Partial<PdfAnalyzeError>);

    const oversized = new Uint8Array(MAX_PDF_BYTES_MOBILE + 1024);
    oversized.set(encodeAscii('%PDF-1.4\n'), 0);
    await expect(
      analyzePdf(oversized, 'huge.pdf', { isMobile: true }),
    ).rejects.toMatchObject({ code: 'exceeds-input-cap' } satisfies Partial<PdfAnalyzeError>);
  });

  it('analyzes a digital PDF with disjoint byte breakdown, rotation, giant page, and does not detach caller buffer', async () => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const p1 = doc.addPage([595, 842]);
    p1.drawText('Hello digital PDF document 2026', { x: 50, y: 780, size: 14, font });

    const p2 = doc.addPage([2000, 1000]);
    p2.setRotation({ type: 'degrees', angle: 90 } as never);
    p2.drawText('Giant rotated sheet', { x: 40, y: 500, size: 20, font });

    const bytes = await doc.save();
    const originalLen = bytes.byteLength;
    const analysis = await analyzePdf(bytes, 'digital.pdf', { isMobile: false });

    // Caller buffer must never be detached by pdf.js transfer.
    expect(bytes.byteLength).toBe(originalLen);
    expect(analysis.pageCount).toBe(2);
    expect(analysis.docClass).toBe('digital');
    expect(analysis.text.hasTextLayer).toBe(true);
    expect(analysis.text.pagesWithText).toBe(2);
    expect(analysis.encryption.kind).toBe('none');

    // Disjoint breakdown must sum strictly to totalBytes.
    const b = analysis.bytes;
    expect(b.imagesBytes).toBe(b.compressibleImagesBytes + b.passthroughImagesBytes);
    expect(b.imagesBytes + b.fontsBytes + b.attachmentsBytes + b.otherBytes).toBe(b.totalBytes);
    expect(b.totalBytes).toBe(originalLen);

    // Rotated giant page swaps width/height and sets isGiant.
    expect(analysis.pages[1]?.rotationDeg).toBe(90);
    expect(analysis.pages[1]?.widthPt).toBeCloseTo(1000, 1);
    expect(analysis.pages[1]?.heightPt).toBeCloseTo(2000, 1);
    expect(analysis.pages[1]?.isGiant).toBe(true);
  });

  it('classifies compressible images + SMask, passthrough CMYK images, attachments, and portfolio', async () => {
    const doc = await PDFDocument.create();
    const rgbData = new Uint8Array(64 * 64 * 3).fill(120);
    const smaskData = new Uint8Array(64 * 64).fill(200);
    const cmykData = new Uint8Array(32 * 32 * 4).fill(50);

    const smaskRef = doc.context.register(
      doc.context.flateStream(smaskData, {
        Type: 'XObject',
        Subtype: 'Image',
        Width: 64,
        Height: 64,
        ColorSpace: 'DeviceGray',
        BitsPerComponent: 8,
      }),
    );
    const rgbRef = doc.context.register(
      doc.context.flateStream(rgbData, {
        Type: 'XObject',
        Subtype: 'Image',
        Width: 64,
        Height: 64,
        ColorSpace: 'DeviceRGB',
        BitsPerComponent: 8,
        SMask: smaskRef,
      }),
    );
    const cmykRef = doc.context.register(
      doc.context.flateStream(cmykData, {
        Type: 'XObject',
        Subtype: 'Image',
        Width: 32,
        Height: 32,
        ColorSpace: 'DeviceCMYK',
        BitsPerComponent: 8,
      }),
    );

    const page = doc.addPage([400, 400]);
    const content = doc.context.flateStream(
      encodeAscii('q 350 0 0 350 20 20 cm /Im1 Do Q q 50 0 0 50 0 0 cm /Im2 Do Q'),
    );
    page.node.set(PDFName.of('Contents'), doc.context.register(content));
    page.node.set(
      PDFName.of('Resources'),
      doc.context.obj({ XObject: { Im1: rgbRef, Im2: cmykRef } }),
    );

    await doc.attach(new Uint8Array(512).fill(42), 'notes.bin', {
      mimeType: 'application/octet-stream',
    });
    doc.catalog.set(PDFName.of('Collection'), doc.context.obj({ View: 'D' }));

    const bytes = await doc.save();
    const analysis = await analyzePdf(bytes, 'mixed-att.pdf', {
      isMobile: false,
      target: { mode: 'max', maxBytes: 100 }, // forces irreducible floor exceeded
    });

    const b = analysis.bytes;
    expect(b.imagesBytes + b.fontsBytes + b.attachmentsBytes + b.otherBytes).toBe(b.totalBytes);
    expect(b.imagesBytes).toBe(b.compressibleImagesBytes + b.passthroughImagesBytes);
    expect(b.compressibleImagesBytes).toBeGreaterThan(0);
    expect(b.passthroughImagesBytes).toBeGreaterThan(0);
    expect(b.attachmentsBytes).toBeGreaterThan(0);
    expect(b.smaskPairCount).toBe(1);

    expect(analysis.attachments.hasEmbeddedFiles).toBe(true);
    expect(analysis.attachments.isPortfolio).toBe(true);
    expect(analysis.diagnostics.some((d) => d.code === 'pdf-attachments-warning')).toBe(true);

    expect(analysis.floor.exceedsTarget).toBe(true);
    expect(analysis.floor.dominantFactors.length).toBeGreaterThan(0);
    expect(analysis.diagnostics.some((d) => d.code === 'pdf-irreducible-floor')).toBe(true);
  });

  it('detects invisible OCR text (3 Tr) and scan page classification', async () => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const imgRef = doc.context.register(
      doc.context.flateStream(new Uint8Array(40 * 40 * 3).fill(240), {
        Type: 'XObject',
        Subtype: 'Image',
        Width: 40,
        Height: 40,
        ColorSpace: 'DeviceRGB',
        BitsPerComponent: 8,
      }),
    );

    const page = doc.addPage([400, 600]);
    const fontRef = page.node.normalizedEntries().Font;
    expect(font).toBeDefined();
    const content = doc.context.flateStream(
      encodeAscii('q 400 0 0 600 0 0 cm /Im1 Do Q\nBT /F1 12 Tf 3 Tr 20 50 Td (OCR text) Tj ET\n'),
    );
    page.node.set(PDFName.of('Contents'), doc.context.register(content));
    page.node.set(
      PDFName.of('Resources'),
      doc.context.obj({
        XObject: { Im1: imgRef },
        Font: fontRef ?? { F1: font.ref },
      }),
    );

    const bytes = await doc.save();
    const analysis = await analyzePdf(bytes, 'scan-ocr.pdf', { isMobile: false });
    expect(analysis.pages[0]?.hasInvisibleOcrText).toBe(true);
    expect(analysis.pages[0]?.isScanPage).toBe(true);
    expect(analysis.docClass).toBe('scan');
    expect(analysis.text.hasInvisibleOcrText).toBe(true);
  });

  it('detects AcroForm + XFA (without stripping XFA) and digital signatures', async () => {
    const doc = await PDFDocument.create();
    doc.addPage([300, 400]);
    const form = doc.getForm();
    const tf = form.createTextField('applicant_name');
    tf.setText('Ravi');
    const baseBytes = await doc.save();

    // Reload with preserveXFA: true before injecting /XFA so pdf-lib save() keeps /XFA intact.
    const xfaDoc = await PDFDocument.load(baseBytes, { preserveXFA: true });
    const xfaStream = xfaDoc.context.flateStream(encodeAscii('<template/>'));
    xfaDoc.catalog.getAcroForm()!.dict.set(PDFName.of('XFA'), xfaDoc.context.register(xfaStream));

    const sigDict = xfaDoc.context.obj({
      Type: 'Sig',
      Filter: 'Adobe.PPKLite',
      ByteRange: [0, 100, 200, 50],
      Name: 'SignerOne',
    });
    xfaDoc.context.register(sigDict);

    const bytes = await xfaDoc.save();
    const analysis = await analyzePdf(bytes, 'form-sig.pdf', { isMobile: false });
    expect(analysis.forms.kind).toBe('both');
    expect(analysis.forms.fieldCount).toBe(1);
    expect(analysis.diagnostics.some((d) => d.code === 'pdf-xfa-warning')).toBe(true);
    expect(analysis.diagnostics.some((d) => d.code === 'pdf-forms-preserved')).toBe(true);
    expect(analysis.signatures.present).toBe(true);
    expect(analysis.signatures.hasByteRange).toBe(true);
    expect(analysis.diagnostics.some((d) => d.code === 'pdf-signed-warning')).toBe(true);
  });

  it('distinguishes open-password, wrong-password, unlocked open-password, and restrictions-only without storing passwords', async () => {
    const dOpen = await PDFDocument.create();
    dOpen.addPage([200, 300]);
    dOpen.encrypt({
      userPassword: 'top-secret-password',
      ownerPassword: 'owner-password',
      permissions: { printing: 'highResolution', copying: false, modifying: false, annotating: false },
    });
    const openBytes = await dOpen.save();

    const noPw = await analyzePdf(openBytes, 'enc.pdf', { isMobile: false });
    expect(noPw.encryption.kind).toBe('open-password');
    expect(noPw.diagnostics.some((d) => d.code === 'pdf-open-password-required')).toBe(true);

    const wrongPw = await analyzePdf(openBytes, 'enc.pdf', {
      isMobile: false,
      password: 'incorrect-guess-xyz-999',
    });
    expect(wrongPw.encryption.kind).toBe('open-password');
    expect(wrongPw.diagnostics.some((d) => d.code === 'pdf-wrong-password')).toBe(true);
    expect(JSON.stringify(wrongPw)).not.toContain('incorrect-guess-xyz-999');

    const rightPw = await analyzePdf(openBytes, 'enc.pdf', {
      isMobile: false,
      password: 'top-secret-password',
    });
    expect(rightPw.pageCount).toBe(1);
    expect(rightPw.encryption.kind).toBe('open-password');
    expect(rightPw.diagnostics.some((d) => d.code === 'pdf-unlocked-output')).toBe(true);
    expect(JSON.stringify(rightPw)).not.toContain('top-secret-password');

    const dRestr = await PDFDocument.create();
    dRestr.addPage([200, 300]);
    dRestr.encrypt({
      ownerPassword: 'owner-only',
      permissions: { printing: 'highResolution', copying: false, modifying: false, annotating: false },
    });
    const restrBytes = await dRestr.save();

    const restr = await analyzePdf(restrBytes, 'restr.pdf', { isMobile: false });
    expect(restr.pageCount).toBe(1);
    expect(restr.encryption.kind).toBe('restrictions-only');
    expect(restr.encryption.permissions?.print).toBe(true);
    expect(restr.encryption.permissions?.copy).toBe(false);
    expect(restr.diagnostics.some((d) => d.code === 'pdf-restrictions-only')).toBe(true);
  });

  it('auto-recovers damaged xref and reports kbWindowConflict on conflicting range targets', async () => {
    const doc = await PDFDocument.create();
    doc.addPage([300, 400]);
    const healthy = await doc.save({ useObjectStreams: false });
    let str = '';
    for (let i = 0; i < healthy.length; i++) str += String.fromCharCode(healthy[i]!);
    const truncated = encodeAscii(str.slice(0, str.lastIndexOf('\nxref')));

    const analysis = await analyzePdf(truncated, 'broken.pdf', {
      isMobile: false,
      target: { mode: 'range', minBytes: 5000, maxBytes: 1000 },
    });
    expect(analysis.xrefRecovered).toBe(true);
    expect(analysis.pageCount).toBe(1);
    expect(analysis.diagnostics.some((d) => d.code === 'pdf-xref-recovered')).toBe(true);
    expect(analysis.diagnostics.some((d) => d.code === 'pdf-kb-window-conflict')).toBe(true);
  });
});
