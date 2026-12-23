import { describe, expect, it } from 'vitest';
import type { PixelBuffer } from '../../types/codecs.ts';
import {
  computeHomography,
  estimateOutputSize,
  isValidConvexQuad,
  orderQuadCorners,
  projectPoint,
  warpPerspective,
  type Point2D,
  type QuadCorners,
} from '../perspective.ts';

function makeSolidBuffer(
  width: number,
  height: number,
  r: number,
  g: number,
  b: number,
  a = 255,
): PixelBuffer {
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
): void {
  for (let y = Math.max(0, y0); y < Math.min(buf.height, y0 + h); y++) {
    for (let x = Math.max(0, x0); x < Math.min(buf.width, x0 + w); x++) {
      const i = (y * buf.width + x) * 4;
      buf.data[i] = r;
      buf.data[i + 1] = g;
      buf.data[i + 2] = b;
      buf.data[i + 3] = 255;
    }
  }
}

function computeMAE(a: PixelBuffer, b: PixelBuffer): number {
  expect(a.width).toBe(b.width);
  expect(a.height).toBe(b.height);
  let sum = 0;
  for (let i = 0; i < a.data.length; i++) {
    sum += Math.abs(a.data[i]! - b.data[i]!);
  }
  return sum / a.data.length;
}

function pixelAt(buf: PixelBuffer, x: number, y: number): [number, number, number, number] {
  const i = (y * buf.width + x) * 4;
  return [buf.data[i]!, buf.data[i + 1]!, buf.data[i + 2]!, buf.data[i + 3]!];
}

function expectPointClose(actual: Point2D | null, expected: Point2D, tol = 1e-6): void {
  expect(actual).not.toBeNull();
  expect(Math.abs(actual!.x - expected.x)).toBeLessThanOrEqual(tol);
  expect(Math.abs(actual!.y - expected.y)).toBeLessThanOrEqual(tol);
}

describe('optimize/perspective', () => {
  it('orders arbitrarily permuted corners into [TL, TR, BR, BL]', () => {
    const expected: QuadCorners = [
      { x: 40, y: 30 },
      { x: 210, y: 20 },
      { x: 235, y: 155 },
      { x: 25, y: 170 },
    ];
    const shuffled = [expected[2], expected[0], expected[3], expected[1]];
    expect(orderQuadCorners(shuffled)).toEqual(expected);

    // Diamond (~45° rotation) should not duplicate corners
    const diamond = orderQuadCorners([
      { x: 50, y: 100 },
      { x: 100, y: 50 },
      { x: 0, y: 50 },
      { x: 50, y: 0 },
    ]);
    expect(diamond).toEqual([
      { x: 50, y: 0 },
      { x: 100, y: 50 },
      { x: 50, y: 100 },
      { x: 0, y: 50 },
    ]);

    expect(() => orderQuadCorners([{ x: 0, y: 0 }])).toThrow();
  });

  it('validates convex quads and rejects concave, self-intersecting, collinear, and degenerate quads', () => {
    // Valid rectangle
    expect(
      isValidConvexQuad([
        { x: 0, y: 0 },
        { x: 100, y: 0 },
        { x: 100, y: 60 },
        { x: 0, y: 60 },
      ]),
    ).toBe(true);

    // Valid skewed trapezoid
    expect(
      isValidConvexQuad([
        { x: 20, y: 10 },
        { x: 180, y: 25 },
        { x: 210, y: 140 },
        { x: 5, y: 125 },
      ]),
    ).toBe(true);

    // Concave (dart)
    expect(
      isValidConvexQuad([
        { x: 0, y: 0 },
        { x: 100, y: 0 },
        { x: 40, y: 40 },
        { x: 0, y: 100 },
      ]),
    ).toBe(false);

    // Self-intersecting (bowtie)
    expect(
      isValidConvexQuad([
        { x: 0, y: 0 },
        { x: 100, y: 100 },
        { x: 100, y: 0 },
        { x: 0, y: 100 },
      ]),
    ).toBe(false);

    // Collinear points
    expect(
      isValidConvexQuad([
        { x: 0, y: 0 },
        { x: 50, y: 0 },
        { x: 100, y: 0 },
        { x: 100, y: 50 },
      ]),
    ).toBe(false);

    // Degenerate zero-area quad
    expect(
      isValidConvexQuad([
        { x: 10, y: 10 },
        { x: 10, y: 10 },
        { x: 20, y: 20 },
        { x: 10, y: 20 },
      ]),
    ).toBe(false);
  });

  it('estimates output size from max opposite edge lengths and respects maxSide clamping', () => {
    const quad: QuadCorners = [
      { x: 30, y: 10 },
      { x: 130, y: 10 }, // top = 100
      { x: 160, y: 90 }, // right = sqrt(900 + 6400) ≈ 85.44
      { x: 0, y: 90 }, // bottom = 160, left = sqrt(900 + 6400) ≈ 85.44
    ];
    expect(estimateOutputSize(quad)).toEqual({ width: 160, height: 85 });
    expect(estimateOutputSize(quad, 80)).toEqual({ width: 80, height: 43 });
  });

  it('computes exact identity homography, roundtrip projections, and returns null for singular quads', () => {
    const rect: QuadCorners = [
      { x: 0, y: 0 },
      { x: 199, y: 0 },
      { x: 199, y: 119 },
      { x: 0, y: 119 },
    ];
    const identity = computeHomography(rect, rect);
    expect(identity).not.toBeNull();
    const expectedId = [1, 0, 0, 0, 1, 0, 0, 0, 1];
    for (let i = 0; i < 9; i++) {
      expect(identity![i]).toBeCloseTo(expectedId[i]!, 9);
    }

    const tilted: QuadCorners = [
      { x: 52, y: 28 },
      { x: 214, y: 14 },
      { x: 238, y: 146 },
      { x: 18, y: 162 },
    ];
    const fwd = computeHomography(tilted, rect);
    const inv = computeHomography(rect, tilted);
    expect(fwd).not.toBeNull();
    expect(inv).not.toBeNull();

    for (let i = 0; i < 4; i++) {
      const mapped = projectPoint(fwd!, tilted[i]!);
      expectPointClose(mapped, rect[i]!, 1e-6);
      expectPointClose(projectPoint(inv!, mapped!), tilted[i]!, 1e-6);
    }

    // Interior roundtrip point
    const interior = { x: 123.5, y: 87.25 };
    const mappedInterior = projectPoint(fwd!, interior);
    expect(mappedInterior).not.toBeNull();
    expectPointClose(projectPoint(inv!, mappedInterior!), interior, 1e-6);

    // Collinear quad must return null
    const collinear: QuadCorners = [
      { x: 0, y: 0 },
      { x: 50, y: 0 },
      { x: 100, y: 0 },
      { x: 50, y: 50 },
    ];
    expect(computeHomography(collinear, rect)).toBeNull();
  });

  it('performs lossless identity warp with zero MAE', () => {
    const src = makeSolidBuffer(64, 48, 240, 242, 245);
    fillRect(src, 8, 6, 20, 14, 220, 40, 40);
    fillRect(src, 36, 24, 18, 16, 30, 120, 220);

    const fullQuad: QuadCorners = [
      { x: 0, y: 0 },
      { x: 63, y: 0 },
      { x: 63, y: 47 },
      { x: 0, y: 47 },
    ];
    const res = warpPerspective(src, fullQuad, { outputWidth: 64, outputHeight: 48 });
    expect(res.width).toBe(64);
    expect(res.height).toBe(48);
    expect(computeMAE(res.pixels, src)).toBe(0);
  });

  it('rectifies a tilted synthetic white card with colored corner markers back to upright with tight MAE', () => {
    const cardW = 160;
    const cardH = 100;
    const marker = 20;

    // Reference upright white card with distinct colored corner squares
    const card = makeSolidBuffer(cardW, cardH, 255, 255, 255);
    fillRect(card, 0, 0, marker, marker, 220, 20, 20); // TL: red
    fillRect(card, cardW - marker, 0, marker, marker, 20, 180, 40); // TR: green
    fillRect(card, cardW - marker, cardH - marker, marker, marker, 25, 70, 220); // BR: blue
    fillRect(card, 0, cardH - marker, marker, marker, 240, 200, 20); // BL: yellow

    // Project card forward onto a dark scene via exact homography (inverse-sampled for clean edges)
    const sceneW = 280;
    const sceneH = 220;
    const scene = makeSolidBuffer(sceneW, sceneH, 20, 22, 28);
    const cardQuad: QuadCorners = [
      { x: 0, y: 0 },
      { x: cardW - 1, y: 0 },
      { x: cardW - 1, y: cardH - 1 },
      { x: 0, y: cardH - 1 },
    ];
    const tiltedQuad: QuadCorners = orderQuadCorners([
      { x: 224, y: 158 }, // BR
      { x: 46, y: 34 }, // TL
      { x: 30, y: 176 }, // BL
      { x: 204, y: 22 }, // TR
    ]);

    const sceneToCard = computeHomography(tiltedQuad, cardQuad);
    expect(sceneToCard).not.toBeNull();
    for (let sy = 0; sy < sceneH; sy++) {
      for (let sx = 0; sx < sceneW; sx++) {
        const mapped = projectPoint(sceneToCard!, { x: sx, y: sy });
        if (!mapped) continue;
        if (mapped.x < 0 || mapped.y < 0 || mapped.x > cardW - 1 || mapped.y > cardH - 1) continue;
        const cx = Math.min(cardW - 1, Math.max(0, Math.round(mapped.x)));
        const cy = Math.min(cardH - 1, Math.max(0, Math.round(mapped.y)));
        const [r, g, b, a] = pixelAt(card, cx, cy);
        const si = (sy * sceneW + sx) * 4;
        scene.data[si] = r;
        scene.data[si + 1] = g;
        scene.data[si + 2] = b;
        scene.data[si + 3] = a;
      }
    }

    // Rectify back to upright
    const rectified = warpPerspective(scene, tiltedQuad, {
      outputWidth: cardW,
      outputHeight: cardH,
      background: '#000000',
    });

    const mae = computeMAE(rectified.pixels, card);
    expect(mae).toBeLessThan(2.5);

    // Check center is pure white and all 4 corner markers align accurately
    expect(pixelAt(rectified.pixels, 80, 50)).toEqual([255, 255, 255, 255]);
    const tl = pixelAt(rectified.pixels, 6, 6);
    const tr = pixelAt(rectified.pixels, cardW - 7, 6);
    const br = pixelAt(rectified.pixels, cardW - 7, cardH - 7);
    const bl = pixelAt(rectified.pixels, 6, cardH - 7);

    expect(tl[0]).toBeGreaterThan(200);
    expect(tl[1]).toBeLessThan(40);
    expect(tr[1]).toBeGreaterThan(160);
    expect(tr[0]).toBeLessThan(40);
    expect(br[2]).toBeGreaterThan(200);
    expect(br[0]).toBeLessThan(45);
    expect(bl[0]).toBeGreaterThan(220);
    expect(bl[1]).toBeGreaterThan(180);
    expect(bl[2]).toBeLessThan(40);
  });

  it('fills out-of-bounds pixels with the configured background color and rejects invalid quads', () => {
    const src = makeSolidBuffer(40, 40, 120, 140, 160);
    const res = warpPerspective(
      src,
      [
        { x: -10, y: -10 },
        { x: 50, y: -10 },
        { x: 50, y: 50 },
        { x: -10, y: 50 },
      ],
      { outputWidth: 60, outputHeight: 60, background: '#112233' },
    );
    expect(pixelAt(res.pixels, 0, 0)).toEqual([0x11, 0x22, 0x33, 255]);
    expect(pixelAt(res.pixels, 30, 30)).toEqual([120, 140, 160, 255]);

    expect(() =>
      warpPerspective(src, [
        { x: 0, y: 0 },
        { x: 40, y: 40 },
        { x: 40, y: 0 },
        { x: 0, y: 40 },
      ]),
    ).toThrow();
  });
});
