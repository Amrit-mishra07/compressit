import { describe, expect, it } from 'vitest';
import { PDFDocument, PDFName, PDFNumber } from '@cantoo/pdf-lib';
import {
  IDENTITY_CTM,
  PDFJS_OPS,
  collectDocumentImagePlacements,
  computeEffectiveDpi,
  measureUnitSquarePt,
  multiplyCtm,
  walkOperatorListCtm,
} from '../ctm';

function encodeAscii(str: string): Uint8Array {
  const out = new Uint8Array(str.length);
  for (let i = 0; i < str.length; i++) out[i] = str.charCodeAt(i) & 0xff;
  return out;
}

function addRawImageXObject(doc: PDFDocument, width: number, height: number) {
  const data = new Uint8Array(width * height * 3);
  const stream = doc.context.flateStream(data, {
    Type: 'XObject',
    Subtype: 'Image',
    Width: width,
    Height: height,
    ColorSpace: 'DeviceRGB',
    BitsPerComponent: 8,
  });
  return doc.context.register(stream);
}

describe('ctm', () => {
  it('computes row-vector concatenation and unit-square size with rotation and /UserUnit', () => {
    // 90-degree rotation + scale (144, 72)
    const rotated = multiplyCtm([0, 144, -72, 0, 100, 100], IDENTITY_CTM);
    const size = measureUnitSquarePt(rotated, 1);
    expect(size.widthPt).toBeCloseTo(144, 5);
    expect(size.heightPt).toBeCloseTo(72, 5);

    const doubled = measureUnitSquarePt(rotated, 2);
    expect(doubled.widthPt).toBeCloseTo(288, 5);
    expect(doubled.heightPt).toBeCloseTo(144, 5);

    const dpi = computeEffectiveDpi(600, 600, 144, 144);
    expect(dpi?.dpiX).toBeCloseTo(300, 5);
    expect(dpi?.effectiveDpi).toBeCloseTo(300, 5);
  });

  it('walks pdfjs operator lists including Form XObjects, repeat ops, and depth guard', () => {
    const ops = {
      fnArray: [
        PDFJS_OPS.save,
        PDFJS_OPS.transform,
        PDFJS_OPS.paintImageXObject,
        PDFJS_OPS.restore,
        PDFJS_OPS.paintFormXObjectBegin,
        PDFJS_OPS.paintImageXObject,
        PDFJS_OPS.paintFormXObjectEnd,
        PDFJS_OPS.paintImageXObjectRepeat,
      ],
      argsArray: [
        [],
        [72, 0, 0, 72, 0, 0], // 1in x 1in
        ['img_shared', 600, 600], // 600 DPI
        [],
        [[288, 0, 0, 288, 10, 20], [0, 0, 1, 1]], // 4in x 4in form
        ['img_shared', 600, 600], // 150 DPI -> must win!
        [],
        ['img_rep', 36, 36, [0, 0, 100, 100]], // 2 placements of 0.5in x 0.5in
      ],
    };

    const res = walkOperatorListCtm(ops, 1, { pageIndex: 0 });
    expect(res.placements.length).toBe(4);
    const shared = res.byKey.get('img_shared');
    expect(shared?.placementCount).toBe(2);
    expect(shared?.maxWidthPt).toBeCloseTo(288, 5);
    expect(shared?.effectiveDpi).toBeCloseTo(150, 5);

    const rep = res.byKey.get('img_rep');
    expect(rep?.placementCount).toBe(2);
    expect(rep?.maxWidthPt).toBeCloseTo(36, 5);
  });

  it('marks images drawn beyond max form depth as unmeasurable', () => {
    const fnArray: number[] = [];
    const argsArray: unknown[] = [];
    for (let i = 0; i < 18; i++) {
      fnArray.push(PDFJS_OPS.paintFormXObjectBegin);
      argsArray.push([[1, 0, 0, 1, 0, 0], null]);
    }
    fnArray.push(PDFJS_OPS.paintImageXObject);
    argsArray.push(['img_deep', 100, 100]);
    for (let i = 0; i < 18; i++) {
      fnArray.push(PDFJS_OPS.paintFormXObjectEnd);
      argsArray.push([]);
    }

    const res = walkOperatorListCtm({ fnArray, argsArray }, 1, { maxFormDepth: 16 });
    expect(res.unmeasurable.has('img_deep')).toBe(true);
    expect(res.maxFormDepthReached).toBe(18);
  });

  it('collects shared PDFRef placements across pages, Form XObjects, /UserUnit, and ignores strings/comments', async () => {
    const doc = await PDFDocument.create();
    const imgRef = addRawImageXObject(doc, 600, 600);

    // Form XObject drawing /Im1 at 2x2 unit -> outer 144x144 => 288x288 pt (4in x 4in = 150 DPI)
    const formStream = doc.context.flateStream(encodeAscii('q 2 0 0 2 0 0 cm /Im1 Do Q'), {
      Type: 'XObject',
      Subtype: 'Form',
      BBox: [0, 0, 2, 2],
      Matrix: [1, 0, 0, 1, 0, 0],
      Resources: doc.context.obj({
        XObject: { Im1: imgRef },
      }),
    });
    const formRef = doc.context.register(formStream);

    // Page 1: draws /Im1 small (1in x 1in = 600 DPI) plus comment/string distractors.
    const p1 = doc.addPage([612, 792]);
    const c1 = doc.context.flateStream(
      encodeAscii(
        '% 500 0 0 500 0 0 cm /Im1 Do\n' +
          '(500 0 0 500 0 0 cm /Im1 Do) Tj\n' +
          'q 72 0 0 72 10 10 cm /Im1 Do Q\n',
      ),
    );
    p1.node.set(PDFName.of('Contents'), doc.context.register(c1));
    p1.node.set(
      PDFName.of('Resources'),
      doc.context.obj({ XObject: { Im1: imgRef } }),
    );

    // Page 2: draws /Fm1 scaled 144x144 -> /Im1 becomes 288x288 pt (150 DPI).
    const p2 = doc.addPage([612, 792]);
    const c2 = doc.context.flateStream(encodeAscii('q 144 0 0 144 0 0 cm /Fm1 Do Q'));
    p2.node.set(PDFName.of('Contents'), doc.context.register(c2));
    p2.node.set(
      PDFName.of('Resources'),
      doc.context.obj({ XObject: { Fm1: formRef } }),
    );

    const report = collectDocumentImagePlacements(doc);
    const agg = report.byKey.get(imgRef.toString());
    expect(agg).toBeDefined();
    expect(agg?.placementCount).toBe(2);
    expect(agg?.maxWidthPt).toBeCloseTo(288, 5);
    expect(agg?.effectiveDpi).toBeCloseTo(150, 5);
    expect(agg?.pageIndices).toEqual([0, 1]);
    expect(agg?.unmeasurable).toBe(false);

    // Now set /UserUnit 2 on Page 2 -> 288 pt becomes 576 pt (8in -> 75 DPI).
    p2.node.set(PDFName.of('UserUnit'), PDFNumber.of(2));
    const report2 = collectDocumentImagePlacements(doc);
    const agg2 = report2.byKey.get(imgRef.toString());
    expect(agg2?.maxWidthPt).toBeCloseTo(576, 5);
    expect(agg2?.effectiveDpi).toBeCloseTo(75, 5);
  });

  it('guards against cyclic Form XObjects and marks pattern images unmeasurable', async () => {
    const doc = await PDFDocument.create();
    const cycleImg = addRawImageXObject(doc, 100, 100);
    const patImg = addRawImageXObject(doc, 100, 100);

    const formA = doc.context.flateStream(encodeAscii('q /ImC Do /FmB Do Q'), {
      Type: 'XObject',
      Subtype: 'Form',
      BBox: [0, 0, 100, 100],
    });
    const formARef = doc.context.register(formA);

    const formB = doc.context.flateStream(encodeAscii('q /FmA Do Q'), {
      Type: 'XObject',
      Subtype: 'Form',
      BBox: [0, 0, 100, 100],
    });
    const formBRef = doc.context.register(formB);

    formA.dict.set(
      PDFName.of('Resources'),
      doc.context.obj({ XObject: { ImC: cycleImg, FmB: formBRef } }),
    );
    formB.dict.set(
      PDFName.of('Resources'),
      doc.context.obj({ XObject: { FmA: formARef } }),
    );

    const patternStream = doc.context.flateStream(encodeAscii('q 10 0 0 10 0 0 cm /ImP Do Q'), {
      Type: 'Pattern',
      PatternType: 1,
      PaintType: 1,
      TilingType: 1,
      BBox: [0, 0, 10, 10],
      XStep: 10,
      YStep: 10,
      Resources: doc.context.obj({ XObject: { ImP: patImg } }),
    });
    const patRef = doc.context.register(patternStream);

    const p = doc.addPage([200, 200]);
    const content = doc.context.flateStream(encodeAscii('q 100 0 0 100 0 0 cm /FmA Do Q'));
    p.node.set(PDFName.of('Contents'), doc.context.register(content));
    p.node.set(
      PDFName.of('Resources'),
      doc.context.obj({
        XObject: { FmA: formARef },
        Pattern: { P1: patRef },
      }),
    );

    const report = collectDocumentImagePlacements(doc, { maxFormDepth: 16 });
    expect(report.unmeasurable.has(patImg.toString())).toBe(true);
    expect(report.unmeasurable.has(cycleImg.toString())).toBe(true);
  });
});
