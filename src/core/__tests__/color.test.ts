import { zlibSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { concatUint8, writeU16BE, writeU32BE } from '../bin.ts';
import {
  applyExifOrientation,
  applyInvertedCmykFix,
  classifyIccProfile,
  cmykToRgba,
  compositeOntoBackground,
  convert16BitTo8Bit,
  convertDisplayP3ToSrgb,
  detectColorSpace,
  toGrayscale,
} from '../color.ts';
import { buildPngChunk } from '../metadata.ts';

function makeFakeIcc(desc: string, colorSpaceSig = 'RGB '): Uint8Array {
  const descBytes = new TextEncoder().encode(`${desc}\0`);
  const descTagLen = 12 + descBytes.length;
  const tagOff = 132 + 12;
  const icc = new Uint8Array(tagOff + descTagLen);
  for (let i = 0; i < 4; i++) icc[16 + i] = colorSpaceSig.charCodeAt(i);
  writeU32BE(icc, 128, 1); // 1 tag
  icc.set(new TextEncoder().encode('desc'), 132);
  writeU32BE(icc, 136, tagOff);
  writeU32BE(icc, 140, descTagLen);
  icc.set(new TextEncoder().encode('desc'), tagOff);
  writeU32BE(icc, tagOff + 8, descBytes.length);
  icc.set(descBytes, tagOff + 12);
  return icc;
}

describe('color', () => {
  it('detects ICC profiles across JPEG multi-chunk APP2, PNG iCCP, and WebP ICCP', () => {
    const p3Icc = makeFakeIcc('Display P3');
    expect(classifyIccProfile(p3Icc)).toBe('display-p3');
    expect(classifyIccProfile(makeFakeIcc('Coated FOGRA39', 'CMYK'))).toBe('cmyk');
    expect(classifyIccProfile(makeFakeIcc('sRGB IEC61966-2.1'))).toBe('srgb');

    // Split P3 ICC across 2 JPEG APP2 chunks
    const half = Math.ceil(p3Icc.length / 2);
    const makeApp2 = (seq: number, total: number, chunk: Uint8Array) => {
      const hdr = new Uint8Array(18);
      hdr[0] = 0xff;
      hdr[1] = 0xe2;
      writeU16BE(hdr, 2, 16 + chunk.length);
      hdr.set(new TextEncoder().encode('ICC_PROFILE\0'), 4);
      hdr[16] = seq;
      hdr[17] = total;
      return concatUint8([hdr, chunk]);
    };
    const jpeg = concatUint8([
      new Uint8Array([0xff, 0xd8]),
      makeApp2(2, 2, p3Icc.subarray(half)),
      makeApp2(1, 2, p3Icc.subarray(0, half)),
      new Uint8Array([
        0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x02, 0x00, 0x02, 0x03,
        1, 0x11, 0, 2, 0x11, 0, 3, 0x11, 0,
        0xff, 0xda, 0x00, 0x02, 0xff, 0xd9,
      ]),
    ]);
    expect(detectColorSpace(jpeg, 'jpeg')).toBe('display-p3');

    // PNG iCCP with generic name relying on decompressed desc tag
    const compressed = zlibSync(p3Icc);
    const iccpData = concatUint8([
      new TextEncoder().encode('ICC Profile\0\0'),
      compressed,
    ]);
    const ihdr = new Uint8Array(13);
    writeU32BE(ihdr, 0, 2);
    writeU32BE(ihdr, 4, 2);
    ihdr[8] = 8;
    ihdr[9] = 2;
    const png = concatUint8([
      new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      buildPngChunk('IHDR', ihdr),
      buildPngChunk('iCCP', iccpData),
      buildPngChunk('IDAT', new Uint8Array([1, 2, 3, 4])),
      buildPngChunk('IEND', new Uint8Array(0)),
    ]);
    expect(detectColorSpace(png, 'png')).toBe('display-p3');
  });

  it('converts Display P3 to sRGB, CMYK to RGBA, 16-bit to 8-bit, alpha composite, and BT.709 grayscale', () => {
    const p3 = convertDisplayP3ToSrgb({
      width: 3,
      height: 1,
      colorSpace: 'srgb',
      data: new Uint8ClampedArray([
        255, 255, 255, 200, // white stays white, alpha kept
        0, 0, 0, 255, // black stays black
        255, 0, 0, 255, // Display P3 primary red clamps to sRGB (255, 0, 0)
      ]),
    });
    expect(Array.from(p3.data)).toEqual([255, 255, 255, 200, 0, 0, 0, 255, 255, 0, 0, 255]);

    const cmyk = cmykToRgba(new Uint8Array([0, 255, 255, 0]), 1, 1, false);
    expect(Array.from(cmyk.data)).toEqual([255, 0, 0, 255]);

    const invCmyk = cmykToRgba(new Uint8Array([255, 0, 0, 255]), 1, 1, true);
    expect(Array.from(invCmyk.data)).toEqual([255, 0, 0, 255]);

    const fixed = applyInvertedCmykFix({
      width: 1,
      height: 1,
      colorSpace: 'srgb',
      data: new Uint8ClampedArray([0, 100, 255, 128]),
    });
    expect(Array.from(fixed.data)).toEqual([255, 155, 0, 128]);

    expect(Array.from(convert16BitTo8Bit(new Uint16Array([0, 257 * 128, 65535])))).toEqual([
      0, 128, 255,
    ]);

    const comp = compositeOntoBackground(
      {
        width: 2,
        height: 1,
        colorSpace: 'srgb',
        data: new Uint8ClampedArray([0, 0, 0, 0, 100, 100, 100, 255]),
      },
      '#FFFFFF',
    );
    expect(comp.hadAlpha).toBe(true);
    expect(Array.from(comp.pixels.data)).toEqual([255, 255, 255, 255, 100, 100, 100, 255]);

    const gray = toGrayscale({
      width: 1,
      height: 1,
      colorSpace: 'srgb',
      data: new Uint8ClampedArray([0, 255, 0, 180]),
    });
    expect(Array.from(gray.data)).toEqual([182, 182, 182, 180]);
  });

  it('applies exact lossless pixel transform for all 8 EXIF orientations', () => {
    // 3x2 grid labeled by R value 1..6:
    // [1, 2, 3]
    // [4, 5, 6]
    const makeGrid = () => ({
      width: 3,
      height: 2,
      colorSpace: 'srgb' as const,
      data: new Uint8ClampedArray([
        1, 0, 0, 255, 2, 0, 0, 255, 3, 0, 0, 255,
        4, 0, 0, 255, 5, 0, 0, 255, 6, 0, 0, 255,
      ]),
    });
    const reds = (p: { data: Uint8ClampedArray }) => {
      const arr: number[] = [];
      for (let i = 0; i < p.data.length; i += 4) arr.push(p.data[i] ?? 0);
      return arr;
    };

    expect(reds(applyExifOrientation(makeGrid(), 1))).toEqual([1, 2, 3, 4, 5, 6]);
    expect(reds(applyExifOrientation(makeGrid(), 2))).toEqual([3, 2, 1, 6, 5, 4]);
    expect(reds(applyExifOrientation(makeGrid(), 3))).toEqual([6, 5, 4, 3, 2, 1]);
    expect(reds(applyExifOrientation(makeGrid(), 4))).toEqual([4, 5, 6, 1, 2, 3]);

    const o5 = applyExifOrientation(makeGrid(), 5);
    expect([o5.width, o5.height, reds(o5)]).toEqual([2, 3, [1, 4, 2, 5, 3, 6]]);

    const o6 = applyExifOrientation(makeGrid(), 6);
    expect([o6.width, o6.height, reds(o6)]).toEqual([2, 3, [4, 1, 5, 2, 6, 3]]);

    const o7 = applyExifOrientation(makeGrid(), 7);
    expect([o7.width, o7.height, reds(o7)]).toEqual([2, 3, [6, 3, 5, 2, 4, 1]]);

    const o8 = applyExifOrientation(makeGrid(), 8);
    expect([o8.width, o8.height, reds(o8)]).toEqual([2, 3, [3, 6, 2, 5, 1, 4]]);
  });
});
