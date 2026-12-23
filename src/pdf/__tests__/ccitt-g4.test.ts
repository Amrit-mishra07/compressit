import { PDFDocument, PDFName, PDFNumber, PDFRawStream } from '@cantoo/pdf-lib';
import UPNG from 'upng-js';
import { beforeAll, describe, expect, it } from 'vitest';
import { encodeBestLossless1Bit, encodeCcittG4, encodePacked1BitFlate } from '../ccitt-g4';
import { initGsFromDisk, loadGhostscript } from '../gsLoader';

// Standalone reference ITU-T T.6 decoder to verify exact bit-level conformance.
interface HuffmanNode {
  val?: number;
  zero?: HuffmanNode;
  one?: HuffmanNode;
}

function buildTree(entries: ReadonlyArray<readonly [number, string]>): HuffmanNode {
  const root: HuffmanNode = {};
  for (const [val, bits] of entries) {
    let cur = root;
    for (let i = 0; i < bits.length; i++) {
      const ch = bits[i];
      if (ch === '0') {
        cur.zero ??= {};
        cur = cur.zero;
      } else {
        cur.one ??= {};
        cur = cur.one;
      }
    }
    if (cur.val !== undefined) {
      throw new Error(`Duplicate prefix code at ${bits}`);
    }
    cur.val = val;
  }
  return root;
}

const WHITE_ENTRIES: ReadonlyArray<readonly [number, string]> = [
  [0, '00110101'], [1, '000111'], [2, '0111'], [3, '1000'], [4, '1011'], [5, '1100'], [6, '1110'], [7, '1111'],
  [8, '10011'], [9, '10100'], [10, '00111'], [11, '01000'], [12, '001000'], [13, '000011'], [14, '110100'], [15, '110101'],
  [16, '101010'], [17, '101011'], [18, '0100111'], [19, '0001100'], [20, '0001000'], [21, '0010111'], [22, '0000011'], [23, '0000100'],
  [24, '0101000'], [25, '0101011'], [26, '0010011'], [27, '0100100'], [28, '0011000'], [29, '00000010'], [30, '00000011'], [31, '00011010'],
  [32, '00011011'], [33, '00010010'], [34, '00010011'], [35, '00010100'], [36, '00010101'], [37, '00010110'], [38, '00010111'], [39, '00101000'],
  [40, '00101001'], [41, '00101010'], [42, '00101011'], [43, '00101100'], [44, '00101101'], [45, '00000100'], [46, '00000101'], [47, '00001010'],
  [48, '00001011'], [49, '01010010'], [50, '01010011'], [51, '01010100'], [52, '01010101'], [53, '00100100'], [54, '00100101'], [55, '01011000'],
  [56, '01011001'], [57, '01011010'], [58, '01011011'], [59, '01001010'], [60, '01001011'], [61, '00110010'], [62, '00110011'], [63, '00110100'],
  [64, '11011'], [128, '10010'], [192, '010111'], [256, '0110111'], [320, '00110110'], [384, '00110111'], [448, '01100100'], [512, '01100101'],
  [576, '01101000'], [640, '01100111'], [704, '011001100'], [768, '011001101'], [832, '011010010'], [896, '011010011'], [960, '011010100'], [1024, '011010101'],
  [1088, '011010110'], [1152, '011010111'], [1216, '011011000'], [1280, '011011001'], [1344, '011011010'], [1408, '011011011'], [1472, '010011000'], [1536, '010011001'],
  [1600, '010011010'], [1664, '011000'], [1728, '010011011'],
  [1792, '00000001000'], [1856, '00000001100'], [1920, '00000001101'], [1984, '000000010010'],
  [2048, '000000010011'], [2112, '000000010100'], [2176, '000000010101'], [2240, '000000010110'],
  [2304, '000000010111'], [2368, '000000011100'], [2432, '000000011101'], [2496, '000000011110'],
  [2560, '000000011111'],
];

const BLACK_ENTRIES: ReadonlyArray<readonly [number, string]> = [
  [0, '0000110111'], [1, '010'], [2, '11'], [3, '10'], [4, '011'], [5, '0011'], [6, '0010'], [7, '00011'],
  [8, '000101'], [9, '000100'], [10, '0000100'], [11, '0000101'], [12, '0000111'], [13, '00000100'], [14, '00000111'], [15, '000011000'],
  [16, '0000010111'], [17, '0000011000'], [18, '0000001000'], [19, '00001100111'], [20, '00001101000'], [21, '00001101100'], [22, '00000110111'], [23, '00000101000'],
  [24, '00000010111'], [25, '00000011000'], [26, '000011001010'], [27, '000011001011'], [28, '000011001100'], [29, '000011001101'], [30, '000001101000'], [31, '000001101001'],
  [32, '000001101010'], [33, '000001101011'], [34, '000011010010'], [35, '000011010011'], [36, '000011010100'], [37, '000011010101'], [38, '000011010110'], [39, '000011010111'],
  [40, '000001101100'], [41, '000001101101'], [42, '000011011010'], [43, '000011011011'], [44, '000001010100'], [45, '000001010101'], [46, '000001010110'], [47, '000001010111'],
  [48, '000001100100'], [49, '000001100101'], [50, '000001010010'], [51, '000001010011'], [52, '000000100100'], [53, '000000110111'], [54, '000000111000'], [55, '000000100111'],
  [56, '000000101000'], [57, '000001011000'], [58, '000001011001'], [59, '000000101011'], [60, '000000101100'], [61, '000001011010'], [62, '000001100110'], [63, '000001100111'],
  [64, '0000001111'], [128, '000011001000'], [192, '000011001001'], [256, '000001011011'], [320, '000000110011'], [384, '000000110100'], [448, '000000110101'], [512, '0000001101100'],
  [576, '0000001101101'], [640, '0000001001010'], [704, '0000001001011'], [768, '0000001001100'], [832, '0000001001101'], [896, '0000001110010'], [960, '0000001110011'], [1024, '0000001110100'],
  [1088, '0000001110101'], [1152, '0000001110110'], [1216, '0000001110111'], [1280, '0000001010010'], [1344, '0000001010011'], [1408, '0000001010100'], [1472, '0000001010101'], [1536, '0000001011010'],
  [1600, '0000001011011'], [1664, '0000001100100'], [1728, '0000001100101'],
  [1792, '00000001000'], [1856, '00000001100'], [1920, '00000001101'], [1984, '000000010010'],
  [2048, '000000010011'], [2112, '000000010100'], [2176, '000000010101'], [2240, '000000010110'],
  [2304, '000000010111'], [2368, '000000011100'], [2432, '000000011101'], [2496, '000000011110'],
  [2560, '000000011111'],
];

const WHITE_TREE = buildTree(WHITE_ENTRIES);
const BLACK_TREE = buildTree(BLACK_ENTRIES);
const MODE_TREE = buildTree([
  [100, '0001'], // pass
  [101, '001'], // horizontal
  [0, '1'],
  [1, '011'],
  [-1, '010'],
  [2, '000011'],
  [-2, '000010'],
  [3, '0000011'],
  [-3, '0000010'],
]);

function decodeCcittG4Reference(
  encoded: Uint8Array,
  width: number,
  height: number,
  blackIs1 = true,
): Uint8Array {
  let bitPos = 0;
  const readBit = (): number => {
    const byteIdx = bitPos >> 3;
    const shift = 7 - (bitPos & 7);
    bitPos++;
    return ((encoded[byteIdx] ?? 0) >> shift) & 1;
  };
  const decodeSym = (root: HuffmanNode): number => {
    let cur: HuffmanNode | undefined = root;
    while (cur && cur.val === undefined) {
      cur = readBit() === 0 ? cur.zero : cur.one;
    }
    if (!cur || cur.val === undefined) {
      throw new Error(`Invalid Huffman code at bit ${bitPos}`);
    }
    return cur.val;
  };
  const decodeRun = (color: 0 | 1): number => {
    const tree = color === 0 ? WHITE_TREE : BLACK_TREE;
    let total = 0;
    for (;;) {
      const v = decodeSym(tree);
      total += v;
      if (v < 64) return total;
    }
  };
  const findRefB1 = (ref: Uint8Array, a0: number, a0Color: 0 | 1): number => {
    let x = a0 < 0 ? 0 : a0 + 1;
    if (x >= width) return width;
    const prev = x === 0 ? 0 : (ref[x - 1] ?? 0);
    if ((ref[x] ?? 0) !== a0Color && prev === (ref[x] ?? 0)) {
      while (x < width && (ref[x] ?? 0) !== a0Color) x++;
    }
    while (x < width && (ref[x] ?? 0) === a0Color) x++;
    return x;
  };
  const findRefB2 = (ref: Uint8Array, b1: number): number => {
    if (b1 >= width) return width;
    const c = ref[b1] ?? 0;
    let x = b1 + 1;
    while (x < width && (ref[x] ?? 0) === c) x++;
    return x;
  };

  const out = new Uint8Array(width * height);
  let ref = new Uint8Array(width);
  let cur = new Uint8Array(width);

  for (let y = 0; y < height; y++) {
    let a0 = -1;
    let a0Color: 0 | 1 = 0;
    let fillPos = 0;

    while (fillPos < width) {
      const mode = decodeSym(MODE_TREE);
      if (mode === 100) {
        const b1 = findRefB1(ref, a0, a0Color);
        const b2 = findRefB2(ref, b1);
        cur.fill(a0Color, fillPos, Math.min(width, b2));
        fillPos = Math.min(width, b2);
        a0 = b2;
      } else if (mode === 101) {
        const run1 = decodeRun(a0Color);
        const run2 = decodeRun(a0Color === 0 ? 1 : 0);
        const end1 = Math.min(width, fillPos + run1);
        cur.fill(a0Color, fillPos, end1);
        const end2 = Math.min(width, end1 + run2);
        cur.fill(a0Color === 0 ? 1 : 0, end1, end2);
        fillPos = end2;
        a0 = end2;
      } else {
        const b1 = findRefB1(ref, a0, a0Color);
        const a1 = Math.max(fillPos, Math.min(width, b1 + mode));
        cur.fill(a0Color, fillPos, a1);
        fillPos = a1;
        a0 = a1;
        a0Color = a0Color === 0 ? 1 : 0;
      }
    }

    for (let x = 0; x < width; x++) {
      const rawBit = cur[x] ?? 0;
      out[y * width + x] = blackIs1 ? rawBit : 1 - rawBit;
    }

    const tmp = ref;
    ref = cur;
    cur = tmp;
  }

  return out;
}

async function renderPdfGrayWithGs(pdfBytes: Uint8Array, dpi = 72): Promise<{
  width: number;
  height: number;
  gray: Uint8Array;
}> {
  const gs = await loadGhostscript();
  gs.module.FS.writeFile('/in.pdf', pdfBytes);
  try {
    const rc = gs.module.callMain([
      '-sDEVICE=pnggray',
      `-r${dpi}`,
      '-dNOPAUSE',
      '-dBATCH',
      '-dSAFER',
      '-sOutputFile=/out.png',
      '/in.pdf',
    ]);
    expect(rc).toBe(0);
    const pngBytes = gs.module.FS.readFile('/out.png', { encoding: 'binary' });
    const copy = pngBytes.slice().buffer;
    const img = UPNG.decode(copy);
    const rgba = new Uint8Array(UPNG.toRGBA8(img)[0]!);
    const gray = new Uint8Array(img.width * img.height);
    for (let i = 0; i < gray.length; i++) {
      gray[i] = rgba[i * 4] ?? 0;
    }
    return { width: img.width, height: img.height, gray };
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

describe('ccitt-g4', () => {
  beforeAll(async () => {
    await initGsFromDisk();
  });

  it('round-trips patterns including odd widths, checkerboard, stripes, and runs > 2560', () => {
    const cases: Array<{ name: string; w: number; h: number; make: (x: number, y: number) => number }> = [
      { name: '1x1-white', w: 1, h: 1, make: () => 0 },
      { name: '1x1-black', w: 1, h: 1, make: () => 1 },
      { name: 'all-white-64x64', w: 64, h: 64, make: () => 0 },
      { name: 'all-black-64x64', w: 64, h: 64, make: () => 1 },
      { name: 'odd-stripes-65x33', w: 65, h: 33, make: (x, y) => ((x + y * 3) % 5 === 0 ? 1 : 0) },
      { name: 'checkerboard-63x47', w: 63, h: 47, make: (x, y) => (x + y) & 1 },
      { name: 'diagonal-128x128', w: 128, h: 128, make: (x, y) => (Math.abs(x - y) <= 2 || (x + y) % 17 === 0 ? 1 : 0) },
      { name: 'text-like-257x96', w: 257, h: 96, make: (x, y) => (y % 12 >= 2 && y % 12 <= 8 && (x % 9 < 5) && ((x * 7 + y * 13) % 5 !== 0) ? 1 : 0) },
      {
        name: 'wide-3000x8',
        w: 3000,
        h: 8,
        make: (x, y) => {
          if (y === 0) return 0;
          if (y === 1) return 1;
          if (y === 2) return x >= 2700 && x < 2740 ? 1 : 0;
          if (y === 3) return x < 2600 ? 1 : 0;
          return x % 300 < 40 ? 1 : 0;
        },
      },
    ];

    for (const tc of cases) {
      const bitmap = new Uint8Array(tc.w * tc.h);
      for (let y = 0; y < tc.h; y++) {
        for (let x = 0; x < tc.w; x++) {
          bitmap[y * tc.w + x] = tc.make(x, y);
        }
      }
      for (const blackIs1 of [true, false]) {
        const g4 = encodeCcittG4(bitmap, tc.w, tc.h, { blackIs1 });
        const decoded = decodeCcittG4Reference(g4, tc.w, tc.h, blackIs1);
        expect(decoded, `${tc.name} blackIs1=${blackIs1}`).toEqual(bitmap);
      }
    }
  });

  it('decodes in Ghostscript 10.06.0 with exact black-on-white polarity for both Image and ImageMask', async () => {
    const w = 128;
    const h = 128;
    // Left half black (ink=1), right half white (paper=0), plus white cutout box in upper-left.
    const bitmap = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const isBlack = x < 64 && !(x >= 16 && x < 32 && y >= 16 && y < 32);
        bitmap[y * w + x] = isBlack ? 1 : 0;
      }
    }

    const g4True = encodeCcittG4(bitmap, w, h, { blackIs1: true });
    const g4False = encodeCcittG4(bitmap, w, h, { blackIs1: false });

    const verifyPolarity = async (mode: 'gray-encT-pdfF' | 'gray-encT-pdfT-dec10' | 'gray-encF-pdfT' | 'mask-encT-pdfT-dec10' | 'mask-encT-pdfF-dec01' | 'flate-mask-dec10') => {
      const doc = await PDFDocument.create();
      const page = doc.addPage([w, h]);
      const isFlate = mode === 'flate-mask-dec10';
      const isMask = mode.startsWith('mask-') || isFlate;
      const data = isFlate
        ? encodePacked1BitFlate(bitmap, w, h, { blackIs1: true })
        : mode === 'gray-encF-pdfT'
          ? g4False
          : g4True;

      const dict = doc.context.obj({
        Type: PDFName.of('XObject'),
        Subtype: PDFName.of('Image'),
        Width: PDFNumber.of(w),
        Height: PDFNumber.of(h),
        BitsPerComponent: PDFNumber.of(1),
        Length: PDFNumber.of(data.byteLength),
      });

      if (isFlate) {
        dict.set(PDFName.of('Filter'), PDFName.of('FlateDecode'));
      } else {
        dict.set(PDFName.of('Filter'), PDFName.of('CCITTFaxDecode'));
        const pdfBlackIs1 =
          mode === 'gray-encT-pdfT-dec10' ||
          mode === 'gray-encF-pdfT' ||
          mode === 'mask-encT-pdfT-dec10';
        dict.set(
          PDFName.of('DecodeParms'),
          doc.context.obj({
            K: PDFNumber.of(-1),
            Columns: PDFNumber.of(w),
            Rows: PDFNumber.of(h),
            BlackIs1: pdfBlackIs1,
            EndOfBlock: true,
          }),
        );
      }

      if (isMask) {
        dict.set(PDFName.of('ImageMask'), doc.context.obj(true));
        dict.set(
          PDFName.of('Decode'),
          doc.context.obj(mode === 'mask-encT-pdfF-dec01' ? [0, 1] : [1, 0]),
        );
      } else {
        dict.set(PDFName.of('ColorSpace'), PDFName.of('DeviceGray'));
        if (mode === 'gray-encT-pdfT-dec10') {
          dict.set(PDFName.of('Decode'), doc.context.obj([1, 0]));
        }
      }

      const imgRef = doc.context.register(PDFRawStream.of(dict, data));
      page.node.set(
        PDFName.of('Resources'),
        doc.context.obj({ XObject: { Im0: imgRef } }),
      );
      const ops = isMask
        ? `1 1 1 rg 0 0 ${w} ${h} re f q ${w} 0 0 ${h} 0 0 cm 0 0 0 rg /Im0 Do Q\n`
        : `q ${w} 0 0 ${h} 0 0 cm /Im0 Do Q\n`;
      const contentRef = doc.context.register(
        doc.context.flateStream(new TextEncoder().encode(ops)),
      );
      page.node.set(PDFName.of('Contents'), contentRef);

      const pdfBytes = await doc.save();
      const rendered = await renderPdfGrayWithGs(pdfBytes, 72);
      expect(rendered.width).toBe(w);
      expect(rendered.height).toBe(h);

      // Black stripe at (x=48, y=64), white cutout at (x=24, y=24), white right side at (x=96, y=64)
      expect(rendered.gray[64 * w + 48], `${mode} black stripe`).toBeLessThan(15);
      expect(rendered.gray[24 * w + 24], `${mode} white cutout`).toBeGreaterThan(240);
      expect(rendered.gray[64 * w + 96], `${mode} white paper`).toBeGreaterThan(240);
    };

    await verifyPolarity('gray-encT-pdfF');
    await verifyPolarity('gray-encT-pdfT-dec10');
    await verifyPolarity('gray-encF-pdfT');
    await verifyPolarity('mask-encT-pdfT-dec10');
    await verifyPolarity('mask-encT-pdfF-dec01');
    await verifyPolarity('flate-mask-dec10');
  });

  it('encodeBestLossless1Bit chooses strictly smaller of CCITTFaxDecode and FlateDecode', () => {
    const w = 256;
    const h = 256;
    const scanMask = new Uint8Array(w * h);
    for (let y = 0; y < h; y += 20) {
      for (let x = 20; x < w - 20; x += 12) {
        for (let dy = 0; dy < 10; dy++) {
          scanMask[(y + dy) * w + x] = 1;
          scanMask[(y + dy) * w + x + 1] = 1;
        }
      }
    }
    const g4 = encodeCcittG4(scanMask, w, h);
    const flate = encodePacked1BitFlate(scanMask, w, h);
    const best = encodeBestLossless1Bit(scanMask, w, h);
    expect(best.bytes.byteLength).toBe(Math.min(g4.byteLength, flate.byteLength));
    expect(['CCITTFaxDecode', 'FlateDecode']).toContain(best.filter);
  });
});
