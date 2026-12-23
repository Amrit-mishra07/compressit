import { describe, expect, it } from 'vitest';
import { concatUint8, writeU16BE, writeU32BE } from '../bin.ts';
import { checkFile } from '../checker.ts';
import { PRESETS } from '../../data/presets.ts';

function makeValidJpeg(width: number, height: number, targetLen: number, orientation = 1): Uint8Array {
  const app1 = new Uint8Array(36);
  app1[0] = 0xff;
  app1[1] = 0xe1;
  writeU16BE(app1, 2, 34);
  app1.set([0x45, 0x78, 0x69, 0x66, 0x00, 0x00, 0x4d, 0x4d], 4);
  writeU16BE(app1, 12, 42);
  writeU32BE(app1, 14, 8);
  writeU16BE(app1, 18, 1);
  writeU16BE(app1, 20, 0x0112);
  writeU16BE(app1, 22, 3);
  writeU32BE(app1, 24, 1);
  writeU16BE(app1, 28, orientation);

  const sof = new Uint8Array([
    0xff, 0xc0, 0x00, 0x11, 0x08, 0, 0, 0, 0, 0x03,
    1, 0x11, 0, 2, 0x11, 0, 3, 0x11, 0,
  ]);
  writeU16BE(sof, 5, height);
  writeU16BE(sof, 7, width);
  const sos = new Uint8Array([0xff, 0xda, 0x00, 0x08, 1, 1, 0, 0, 0x3f, 0]);
  const eoi = new Uint8Array([0xff, 0xd9]);
  const fixedLen = 2 + app1.length + sof.length + sos.length + eoi.length;
  const padLen = Math.max(0, targetLen - fixedLen);
  return concatUint8([new Uint8Array([0xff, 0xd8]), app1, sof, sos, new Uint8Array(padLen), eoi]);
}

describe('checker', () => {
  const ibpsPhoto = PRESETS.find((p) => p.id === 'ibps-po-photo')!;

  it('passes a compliant photo including rotated display dimensions', () => {
    const ok = checkFile(makeValidJpeg(200, 230, 30_000), 'photo.jpg', 'image/jpeg', ibpsPhoto);
    expect(ok.passesRule).toBe(true);
    expect(ok.detectedFormat).toBe('jpeg');
    expect(ok.width).toBe(200);
    expect(ok.height).toBe(230);

    // Header 230x200 rotated 90 CW (orientation 6) => display 200x230 passes rule
    const rotated = checkFile(makeValidJpeg(230, 200, 30_000, 6), 'photo.jpg', 'image/jpeg', ibpsPhoto);
    expect(rotated.passesRule).toBe(true);
    expect(rotated.headerWidth).toBe(230);
    expect(rotated.headerHeight).toBe(200);
    expect(rotated.width).toBe(200);
    expect(rotated.height).toBe(230);
    expect(rotated.diagnostics.some((d) => d.code === 'exif-rotated')).toBe(true);
  });

  it('reports mismatches, size bounds, locked PDF, and zero-byte errors', () => {
    const bad = checkFile(makeValidJpeg(300, 300, 10_000), 'फोटो.png', 'image/png', ibpsPhoto);
    expect(bad.passesRule).toBe(false);
    const codes = bad.diagnostics.map((d) => d.code);
    expect(codes).toContain('format-mismatch');
    expect(codes).toContain('risky-filename');
    expect(codes).toContain('size-below-min');
    expect(codes).toContain('dimension-mismatch');

    const zero = checkFile(new Uint8Array(0), 'empty.jpg', 'image/jpeg', ibpsPhoto);
    expect(zero.passesRule).toBe(false);
    expect(zero.diagnostics.some((d) => d.code === 'zero-byte')).toBe(true);

    const lockedPdf = new TextEncoder().encode('%PDF-1.7\n<< /Encrypt 1 0 R >>');
    const pdfReport = checkFile(lockedPdf, 'doc.pdf', 'application/pdf', ibpsPhoto);
    expect(pdfReport.passesRule).toBe(false);
    expect(pdfReport.diagnostics.some((d) => d.code === 'pdf-locked')).toBe(true);
    expect(pdfReport.diagnostics.some((d) => d.code === 'pdf-stage2-notice')).toBe(true);
    expect(pdfReport.diagnostics.some((d) => d.code === 'format-not-allowed')).toBe(true);
  });

  it('emits exceeds-canvas-cap info for 48 MP JPEG and warn severity for progressive JPEG', () => {
    const mp48 = makeValidJpeg(8000, 6000, 200_000);
    const mp48Report = checkFile(mp48, 'large.jpg', 'image/jpeg');
    expect(mp48Report.diagnostics.some((d) => d.code === 'exceeds-input-cap')).toBe(false);
    const canvasDiag = mp48Report.diagnostics.find((d) => d.code === 'exceeds-canvas-cap');
    expect(canvasDiag).toEqual({
      code: 'exceeds-canvas-cap',
      severity: 'info',
      params: { width: 8000, height: 6000 },
    });

    // Build progressive JPEG (SOF2 = 0xFFC2)
    const prog = makeValidJpeg(200, 230, 30_000);
    const sofIdx = prog.indexOf(0xc0);
    prog[sofIdx] = 0xc2;
    const progReport = checkFile(prog, 'prog.jpg', 'image/jpeg', ibpsPhoto);
    expect(progReport.passesRule).toBe(true);
    expect(progReport.diagnostics.find((d) => d.code === 'progressive-jpeg')).toEqual({
      code: 'progressive-jpeg',
      severity: 'warn',
    });
  });
});
