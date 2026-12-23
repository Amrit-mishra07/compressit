import { describe, expect, it } from 'vitest';
import type { PixelBuffer } from '../../types/codecs.ts';
import { classifyContent, isNearNeutral } from '../classify.ts';
import {
  applyCrop,
  checkUpscaleWarning,
  clampCropRect,
  computeContainDimensions,
  fitRectForAspect,
  needsExplicitCrop,
  padToDimensions,
} from '../crop.ts';
import { computeInkOverlap, extractInkMask } from '../inkMask.ts';
import { cleanSignature } from '../signature.ts';

function makeCanvas(width: number, height: number, r = 255, g = 255, b = 255, a = 255): PixelBuffer {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = r;
    data[i + 1] = g;
    data[i + 2] = b;
    data[i + 3] = a;
  }
  return { data, width, height, colorSpace: 'srgb' };
}

function fillRect(
  buf: PixelBuffer,
  x0: number,
  y0: number,
  w: number,
  h: number,
  r: number,
  g: number,
  b: number,
  a = 255,
): void {
  for (let y = Math.max(0, y0); y < Math.min(buf.height, y0 + h); y++) {
    for (let x = Math.max(0, x0); x < Math.min(buf.width, x0 + w); x++) {
      const i = (y * buf.width + x) * 4;
      buf.data[i] = r;
      buf.data[i + 1] = g;
      buf.data[i + 2] = b;
      buf.data[i + 3] = a;
    }
  }
}

describe('optimize/classify', () => {
  it('distinguishes synthetic photo, signature, document, flat-graphic, and screenshot', () => {
    // Photo: continuous smooth color variation + deterministic micro-texture
    const photo = makeCanvas(200, 150);
    for (let y = 0; y < photo.height; y++) {
      for (let x = 0; x < photo.width; x++) {
        const i = (y * photo.width + x) * 4;
        const wave = Math.sin(x * 0.13) * Math.cos(y * 0.11) * 40;
        const grain = ((x * 73 + y * 151) % 29) - 14;
        photo.data[i] = Math.max(0, Math.min(255, Math.round(80 + x * 0.7 + wave + grain)));
        photo.data[i + 1] = Math.max(0, Math.min(255, Math.round(90 + y * 0.8 - wave * 0.5 + grain)));
        photo.data[i + 2] = Math.max(0, Math.min(255, Math.round(140 + Math.sin((x + y) * 0.08) * 60 + grain)));
        photo.data[i + 3] = 255;
      }
    }
    expect(classifyContent(photo).kind).toBe('photo');

    // Signature: white canvas with sparse dark cursive-like stroke
    const sig = makeCanvas(280, 120, 252, 252, 250);
    for (let x = 40; x < 240; x++) {
      const y = Math.round(60 + Math.sin(x * 0.09) * 18 + Math.cos(x * 0.21) * 6);
      fillRect(sig, x, y, 2, 2, 20, 22, 26);
    }
    expect(classifyContent(sig).kind).toBe('signature');

    // Document: white paper with dense dark horizontal text-like glyph blocks
    const doc = makeCanvas(240, 200, 250, 250, 248);
    for (let row = 16; row < 184; row += 12) {
      for (let x = 14; x < 226; x += 6) {
        if ((x + row) % 18 !== 0) {
          fillRect(doc, x, row, 4, 6, 25, 25, 28);
          fillRect(doc, x + 1, row + 2, 2, 2, 250, 250, 248);
        }
      }
    }
    expect(classifyContent(doc).kind).toBe('document');

    // Flat graphic: few saturated solid geometric shapes
    const flat = makeCanvas(200, 200, 25, 65, 145);
    fillRect(flat, 20, 20, 75, 160, 235, 180, 35);
    fillRect(flat, 105, 40, 75, 120, 220, 65, 55);
    expect(classifyContent(flat).kind).toBe('flat-graphic');

    // Screenshot: white UI background + subtle colored accent button + crisp dark text bars
    const ui = makeCanvas(256, 160, 250, 251, 252);
    fillRect(ui, 0, 0, 256, 20, 34, 92, 200);
    for (let y = 36; y < 140; y += 16) {
      for (let x = 16; x < 220; x += 12) {
        fillRect(ui, x, y, 8, 5, 35, 38, 42);
      }
    }
    expect(classifyContent(ui).kind).toBe('screenshot');

    // Shadowed signature: uneven mid-gray paper gradient with sparse dark stroke
    const shadowedSig = makeCanvas(240, 100);
    for (let y = 0; y < shadowedSig.height; y++) {
      for (let x = 0; x < shadowedSig.width; x++) {
        const bg = Math.round(145 + (x / (shadowedSig.width - 1)) * 75);
        const i = (y * shadowedSig.width + x) * 4;
        shadowedSig.data[i] = bg;
        shadowedSig.data[i + 1] = bg;
        shadowedSig.data[i + 2] = bg;
        shadowedSig.data[i + 3] = 255;
      }
    }
    for (let x = 32; x < 208; x++) {
      const y = Math.round(50 + Math.sin(x * 0.11) * 14);
      fillRect(shadowedSig, x, y, 2, 2, 22, 22, 24);
    }
    expect(classifyContent(shadowedSig).kind).toBe('signature');
  });

  it('detects near-neutral images without misclassifying color photos', () => {
    const gray = makeCanvas(80, 80, 245, 243, 241);
    fillRect(gray, 10, 30, 60, 4, 24, 24, 24);
    expect(isNearNeutral(gray)).toBe(true);

    const color = makeCanvas(80, 80, 245, 245, 245);
    fillRect(color, 10, 10, 40, 40, 220, 40, 40);
    expect(isNearNeutral(color)).toBe(false);
  });
});

describe('optimize/inkMask', () => {
  it('scores identical masks as 1 and drops recall when thin strokes fade', () => {
    const ref = makeCanvas(80, 40, 255, 255, 255);
    fillRect(ref, 10, 18, 60, 2, 10, 10, 10);

    const same = computeInkOverlap(ref, ref);
    expect(same.dice).toBe(1);
    expect(same.iou).toBe(1);
    expect(same.recall).toBe(1);
    expect(same.combined).toBe(1);

    const faded = makeCanvas(80, 40, 255, 255, 255);
    fillRect(faded, 10, 18, 25, 2, 10, 10, 10);
    fillRect(faded, 35, 18, 35, 2, 240, 240, 240);
    const partial = computeInkOverlap(ref, faded);
    expect(partial.recall).toBeLessThan(0.5);
    expect(partial.combined).toBeLessThan(0.65);

    // Light ink on dark UI background
    const darkUi = makeCanvas(60, 40, 18, 22, 28);
    fillRect(darkUi, 10, 18, 40, 3, 240, 245, 250);
    const mask = extractInkMask(darkUi);
    expect(mask.darkForeground).toBe(false);
    expect(mask.inkCount).toBe(120);
  });

  it('throws on dimension mismatch', () => {
    expect(() => computeInkOverlap(makeCanvas(10, 10), makeCanvas(20, 20))).toThrow();
  });
});

describe('optimize/crop', () => {
  it('clamps, checks upscale and 1% aspect tolerance, crops, and pads onto background', () => {
    expect(clampCropRect({ x: -5, y: 80, width: 200, height: 100 }, 100, 100)).toEqual({
      x: 0,
      y: 80,
      width: 100,
      height: 20,
    });
    expect(fitRectForAspect(400, 200, 200, 200)).toEqual({ x: 100, y: 0, width: 200, height: 200 });
    expect(checkUpscaleWarning(180, 230, 200, 230)).toBe(true);
    expect(checkUpscaleWarning(400, 460, 200, 230)).toBe(false);
    expect(needsExplicitCrop(200, 230, 200, 230)).toBe(false);
    expect(needsExplicitCrop(201, 230, 200, 230)).toBe(false);
    expect(needsExplicitCrop(300, 230, 200, 230)).toBe(true);

    const src = makeCanvas(20, 10, 255, 0, 0);
    fillRect(src, 5, 2, 4, 4, 0, 0, 255);
    const cropped = applyCrop(src, { x: 5, y: 2, width: 4, height: 4 });
    expect(cropped.width).toBe(4);
    expect(cropped.height).toBe(4);
    expect(cropped.data[2]).toBe(255);

    expect(computeContainDimensions(400, 200, 100, 100)).toEqual({ width: 100, height: 50 });
    const padded = padToDimensions(makeCanvas(10, 10, 0, 0, 0), 20, 20, '#FFFFFF');
    expect(padded.width).toBe(20);
    expect(padded.height).toBe(20);
    // Top-left corner is white padding
    expect(padded.data[0]).toBe(255);
    expect(padded.data[1]).toBe(255);
    expect(padded.data[2]).toBe(255);
    // Center pixel is black subject
    const mid = (10 * 20 + 10) * 4;
    expect(padded.data[mid]).toBe(0);
  });
});

describe('optimize/signature', () => {
  it('enforces hard guard against thumb impressions, photos, and allowBinarize=false', () => {
    const sample = makeCanvas(64, 64, 240, 240, 240);
    fillRect(sample, 10, 20, 40, 6, 30, 30, 30);

    const thumbRes = cleanSignature(
      sample,
      { enabled: true, flattenLighting: true, deskew: true, cropToInk: true, marginPx: 4 },
      { docKind: 'thumb', allowBinarize: true },
    );
    expect(thumbRes.blocked).toBe(true);
    expect(thumbRes.reason).toBe('thumb-binarize-blocked');
    expect(thumbRes.pixels).toBe(sample);

    const photoRes = cleanSignature(
      sample,
      { enabled: true, flattenLighting: true, deskew: true, cropToInk: true, marginPx: 4 },
      { docKind: 'photo', allowBinarize: true },
    );
    expect(photoRes.blocked).toBe(true);
    expect(photoRes.reason).toBe('thumb-binarize-blocked');

    const disallowedRes = cleanSignature(
      sample,
      { enabled: true, flattenLighting: true, deskew: true, cropToInk: true, marginPx: 4 },
      { docKind: 'signature', allowBinarize: false },
    );
    expect(disallowedRes.blocked).toBe(true);
  });

  it('flattens uneven shadows, removes specks, deskews tilted stroke, and crops to ink', () => {
    const w = 220;
    const h = 120;
    const buf = makeCanvas(w, h);

    // Uneven shadow ramp: left paper ~130, right paper ~250
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const bg = Math.round(130 + (x / (w - 1)) * 120);
        const i = (y * w + x) * 4;
        buf.data[i] = bg;
        buf.data[i + 1] = bg;
        buf.data[i + 2] = bg;
        buf.data[i + 3] = 255;
      }
    }

    // Tilted ink stroke (+6 deg) crossing shadow & bright sides
    const rad = (6 * Math.PI) / 180;
    for (let x = 40; x < 180; x++) {
      const y = Math.round(60 + (x - 110) * Math.tan(rad));
      fillRect(buf, x, y - 1, 2, 3, 25, 25, 25);
    }

    // Add 3 isolated specks (2x1 = 2px each)
    fillRect(buf, 12, 12, 2, 1, 10, 10, 10);
    fillRect(buf, 200, 16, 1, 2, 10, 10, 10);
    fillRect(buf, 24, 102, 2, 1, 10, 10, 10);

    const result = cleanSignature(
      buf,
      {
        enabled: true,
        flattenLighting: true,
        minSpeckArea: 6,
        deskew: true,
        cropToInk: true,
        marginPx: 6,
      },
      { docKind: 'signature', allowBinarize: true },
    );

    expect(result.blocked).toBe(false);
    expect(result.specksRemoved).toBeGreaterThanOrEqual(3);
    expect(Math.abs(result.deskewAngleDeg - 6)).toBeLessThan(1.5);
    expect(result.pixels.width).toBeLessThan(w);
    expect(result.pixels.height).toBeLessThan(h);
    expect(result.inkRatio).toBeGreaterThan(0.02);
    expect(result.inkRatio).toBeLessThan(0.4);
  });
});
