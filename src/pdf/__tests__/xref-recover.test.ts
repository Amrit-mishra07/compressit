import { describe, expect, it } from 'vitest';
import { PDFDocument, PDFName } from '@cantoo/pdf-lib';
import { openPdfJsDocument } from '../pdfjsRuntime';
import { needsXrefRecovery, recoverPdfXref } from '../xref-recover';

function encodeAscii(str: string): Uint8Array {
  const out = new Uint8Array(str.length);
  for (let i = 0; i < str.length; i++) out[i] = str.charCodeAt(i) & 0xff;
  return out;
}

function decodeLatin1(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) out += String.fromCharCode(bytes[i]!);
  return out;
}

async function makeHealthyPdf(pages = 2): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pages; i++) {
    const page = doc.addPage([300, 400]);
    page.drawText(`Page ${i + 1}`, { x: 40, y: 350, size: 14 });
  }
  return doc.save({ useObjectStreams: false });
}

describe('xref-recover', () => {
  it('leaves a healthy classic PDF untouched', async () => {
    const healthy = await makeHealthyPdf(2);
    expect(needsXrefRecovery(healthy)).toBe(false);
    const res = await recoverPdfXref(healthy);
    expect(res.recovered).toBe(false);
    expect(res.warnings).toEqual([]);
    expect(res.bytes).toBe(healthy);
  });

  it('recovers a PDF with corrupted xref offsets and bad startxref', async () => {
    const healthy = await makeHealthyPdf(2);
    const text = decodeLatin1(healthy);
    const damagedText = text
      .replace(/startxref\s+\d+/, 'startxref\n999999')
      .replace(/\b00000000\d\d 00000 n/g, '0000000012 00000 n');
    const damaged = encodeAscii(damagedText);

    expect(needsXrefRecovery(damaged)).toBe(true);
    const res = await recoverPdfXref(damaged);
    expect(res.recovered).toBe(true);
    expect(res.objectCount).toBeGreaterThanOrEqual(4);
    expect(res.warnings.some((w) => w.code === 'pdf-xref-recovered')).toBe(true);
    expect(needsXrefRecovery(res.bytes)).toBe(false);

    const loaded = await PDFDocument.load(res.bytes, { preserveXFA: true });
    expect(loaded.getPageCount()).toBe(2);

    const pdfjs = await openPdfJsDocument(res.bytes);
    expect(pdfjs.ok).toBe(true);
    if (pdfjs.ok) {
      expect(pdfjs.doc.numPages).toBe(2);
      await pdfjs.destroy();
    }
  });

  it('recovers a PDF with truncated trailer using /Type /Catalog fallback', async () => {
    const healthy = await makeHealthyPdf(1);
    const text = decodeLatin1(healthy);
    const xrefIdx = text.lastIndexOf('\nxref');
    expect(xrefIdx).toBeGreaterThan(0);
    const truncated = encodeAscii(text.slice(0, xrefIdx));

    expect(needsXrefRecovery(truncated)).toBe(true);
    const res = await recoverPdfXref(truncated);
    expect(res.recovered).toBe(true);
    expect(res.warnings[0]?.code).toBe('pdf-xref-recovered');

    const loaded = await PDFDocument.load(res.bytes, { preserveXFA: true });
    expect(loaded.getPageCount()).toBe(1);
  });

  it('recovers a PDF with leading garbage bytes before %PDF-', async () => {
    const healthy = await makeHealthyPdf(1);
    const junk = encodeAscii('GARBAGE_PREFIX_12345\n');
    const prefixed = new Uint8Array(junk.length + healthy.length);
    prefixed.set(junk, 0);
    prefixed.set(healthy, junk.length);

    expect(needsXrefRecovery(prefixed)).toBe(true);
    const res = await recoverPdfXref(prefixed);
    expect(res.recovered).toBe(true);
    expect(decodeLatin1(res.bytes.subarray(0, 5))).toBe('%PDF-');

    const loaded = await PDFDocument.load(res.bytes, { preserveXFA: true });
    expect(loaded.getPageCount()).toBe(1);
  });

  it('selects highest generation (and latest offset on tie) and ignores fake obj headers inside streams', async () => {
    const streamPayload = 'hello\n99 0 obj\n<< /Fake true >>\nendobj\nworld';
    const raw =
      '%PDF-1.4\n' +
      '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n' +
      '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n' +
      '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] >>\nendobj\n' +
      '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 250 350] >>\nendobj\n' +
      `4 0 obj\n<< /Length ${streamPayload.length} >>\nstream\n${streamPayload}\nendstream\nendobj\n` +
      '5 0 obj\n<< /Info (old) >>\nendobj\n' +
      '5 1 obj\n<< /Info (newgen) >>\nendobj\n' +
      '5 0 obj\n<< /Info (stale_gen_0) >>\nendobj\n';

    const damaged = encodeAscii(raw);
    const res = await recoverPdfXref(damaged);
    expect(res.recovered).toBe(true);

    const loaded = await PDFDocument.load(res.bytes, { preserveXFA: true });
    expect(loaded.getPageCount()).toBe(1);
    const size = loaded.getPage(0).getSize();
    expect(size.width).toBe(250);
    expect(size.height).toBe(350);

    // Fake `99 0 obj` inside stream 4 must not appear as an indirect object.
    const obj99 = loaded.context.lookup(loaded.context.obj(99));
    expect(obj99).toBeDefined();
    let hasObj99 = false;
    let obj5Info = '';
    for (const [ref, obj] of loaded.context.enumerateIndirectObjects()) {
      if (ref.objectNumber === 99) hasObj99 = true;
      if (ref.objectNumber === 5 && 'get' in obj && typeof obj.get === 'function') {
        const info = obj.get(PDFName.of('Info'));
        obj5Info = info ? String(info) : '';
      }
    }
    expect(hasObj99).toBe(false);
    expect(obj5Info).toContain('newgen');
  });

  it('returns recovered: false for non-PDF garbage bytes', async () => {
    const res = await recoverPdfXref(encodeAscii('not a pdf at all'));
    expect(res.recovered).toBe(false);
  });

  it('detects and recovers classic xref with valid startxref/trailer but wrong entry byte offsets', async () => {
    const healthy = await makeHealthyPdf(2);
    const text = decodeLatin1(healthy);
    // Keep startxref and trailer intact, only shift in-use entry byte offsets.
    const shiftedText = text.replace(/(\d{10}) 00000 n/g, (_m, offStr: string) => {
      const shifted = Math.min(text.length - 1, Number(offStr) + 120);
      return `${String(shifted).padStart(10, '0')} 00000 n`;
    });
    const damaged = encodeAscii(shiftedText);

    expect(needsXrefRecovery(damaged)).toBe(true);
    const res = await recoverPdfXref(damaged);
    expect(res.recovered).toBe(true);
    expect(res.warnings.some((w) => w.code === 'pdf-xref-recovered')).toBe(true);
    expect(needsXrefRecovery(res.bytes)).toBe(false);

    const loaded = await PDFDocument.load(res.bytes, { preserveXFA: true });
    expect(loaded.getPageCount()).toBe(2);
  });
});
