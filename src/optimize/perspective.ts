import type { PixelBuffer } from '../types/codecs.ts';

export interface Point2D {
  x: number;
  y: number;
}

/** Ordered quadrilateral corners: [TL, TR, BR, BL]. */
export type QuadCorners = [Point2D, Point2D, Point2D, Point2D];

/** Row-major 3×3 homography matrix `[h00, h01, h02, h10, h11, h12, h20, h21, h22]`. */
export type HomographyMatrix = [
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
];

export interface PerspectiveOptions {
  outputWidth?: number;
  outputHeight?: number;
  background?: string;
}

export interface PerspectiveResult {
  pixels: PixelBuffer;
  width: number;
  height: number;
  homography: HomographyMatrix;
  inverseHomography: HomographyMatrix;
}

const DEFAULT_MAX_SIDE = 4096;
const BOUND_EPS = 1e-6;
const PIVOT_EPS = 1e-10;
const COLLINEAR_COS_EPS = 1e-4;
const MIN_EDGE_LEN_SQ = 1e-6;
const MIN_AREA = 1e-2;

function isFinitePoint(p: Point2D): boolean {
  return Number.isFinite(p.x) && Number.isFinite(p.y);
}

function dist(a: Point2D, b: Point2D): number {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

function cross2D(a: Point2D, b: Point2D, c: Point2D): number {
  return (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
}

function orient2D(a: Point2D, b: Point2D, c: Point2D): number {
  return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
}

function segmentsIntersect(a: Point2D, b: Point2D, c: Point2D, d: Point2D): boolean {
  const o1 = orient2D(a, b, c);
  const o2 = orient2D(a, b, d);
  const o3 = orient2D(c, d, a);
  const o4 = orient2D(c, d, b);
  return ((o1 > 0 && o2 < 0) || (o1 < 0 && o2 > 0)) && ((o3 > 0 && o4 < 0) || (o3 < 0 && o4 > 0));
}

function parseHexRgba(hexColor: string): [number, number, number, number] {
  const raw = hexColor.trim().toLowerCase();
  if (raw === 'transparent') return [0, 0, 0, 0];
  const hex = raw.replace(/^#/, '');
  if (/^[0-9a-f]{3}$/.test(hex)) {
    return [
      parseInt((hex[0] ?? 'f') + (hex[0] ?? 'f'), 16),
      parseInt((hex[1] ?? 'f') + (hex[1] ?? 'f'), 16),
      parseInt((hex[2] ?? 'f') + (hex[2] ?? 'f'), 16),
      255,
    ];
  }
  if (/^[0-9a-f]{6}$/.test(hex)) {
    return [
      parseInt(hex.slice(0, 2), 16),
      parseInt(hex.slice(2, 4), 16),
      parseInt(hex.slice(4, 6), 16),
      255,
    ];
  }
  if (/^[0-9a-f]{8}$/.test(hex)) {
    return [
      parseInt(hex.slice(0, 2), 16),
      parseInt(hex.slice(2, 4), 16),
      parseInt(hex.slice(4, 6), 16),
      parseInt(hex.slice(6, 8), 16),
    ];
  }
  return [255, 255, 255, 255];
}

/**
 * Sorts 4 points into canonical clockwise image-space order: `[TL, TR, BR, BL]`.
 *
 * Uses polar ordering around the centroid so skewed or ~45°-rotated quads never
 * produce duplicate corner assignments, then rotates the cycle so the corner
 * closest to top-left comes first.
 */
export function orderQuadCorners(pts: Point2D[]): QuadCorners {
  if (pts.length !== 4) {
    throw new Error(`orderQuadCorners expects exactly 4 points, got ${pts.length}`);
  }
  const cloned = pts.map((p) => {
    if (!isFinitePoint(p)) {
      throw new Error('orderQuadCorners received non-finite point coordinates');
    }
    return { x: p.x, y: p.y };
  });

  let cx = 0;
  let cy = 0;
  for (const p of cloned) {
    cx += p.x;
    cy += p.y;
  }
  cx /= 4;
  cy /= 4;

  // In image coordinates (+y downward), ascending atan2 around centroid is clockwise.
  cloned.sort((a, b) => Math.atan2(a.y - cy, a.x - cx) - Math.atan2(b.y - cy, b.x - cx));

  let startIdx = 0;
  for (let i = 1; i < 4; i++) {
    const cur = cloned[i]!;
    const best = cloned[startIdx]!;
    const curSum = cur.x + cur.y;
    const bestSum = best.x + best.y;
    if (
      curSum < bestSum - 1e-9 ||
      (Math.abs(curSum - bestSum) <= 1e-9 &&
        (cur.y < best.y - 1e-9 || (Math.abs(cur.y - best.y) <= 1e-9 && cur.x < best.x)))
    ) {
      startIdx = i;
    }
  }

  return [
    cloned[startIdx % 4]!,
    cloned[(startIdx + 1) % 4]!,
    cloned[(startIdx + 2) % 4]!,
    cloned[(startIdx + 3) % 4]!,
  ];
}

/**
 * Validates that a quad is finite, non-degenerate, non-collinear, strictly convex,
 * and non-self-intersecting.
 */
export function isValidConvexQuad(quad: QuadCorners): boolean {
  if (quad.length !== 4) return false;
  for (const p of quad) {
    if (!isFinitePoint(p)) return false;
  }

  const edgeLens: number[] = [];
  for (let i = 0; i < 4; i++) {
    const a = quad[i]!;
    const b = quad[(i + 1) % 4]!;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const lenSq = dx * dx + dy * dy;
    if (lenSq < MIN_EDGE_LEN_SQ) return false;
    edgeLens.push(Math.sqrt(lenSq));
  }

  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const a = quad[i]!;
    const b = quad[(i + 1) % 4]!;
    const c = quad[(i + 2) % 4]!;
    const cross = cross2D(a, b, c);
    const scale = edgeLens[i]! * edgeLens[(i + 1) % 4]!;
    if (Math.abs(cross) <= COLLINEAR_COS_EPS * scale) {
      return false;
    }
    const curSign = cross > 0 ? 1 : -1;
    if (sign === 0) {
      sign = curSign;
    } else if (curSign !== sign) {
      return false;
    }
  }

  // Reject self-intersecting opposite edges (bowtie quads).
  if (
    segmentsIntersect(quad[0], quad[1], quad[2], quad[3]) ||
    segmentsIntersect(quad[1], quad[2], quad[3], quad[0])
  ) {
    return false;
  }

  // Shoelace area check.
  let area2 = 0;
  for (let i = 0; i < 4; i++) {
    const a = quad[i]!;
    const b = quad[(i + 1) % 4]!;
    area2 += a.x * b.y - b.x * a.y;
  }
  return Math.abs(area2) * 0.5 > MIN_AREA;
}

/**
 * Estimates upright output dimensions from the maximum opposite edge lengths,
 * proportionally clamped so the longest side does not exceed `maxSide`.
 */
export function estimateOutputSize(
  quad: QuadCorners,
  maxSide = DEFAULT_MAX_SIDE,
): { width: number; height: number } {
  const [tl, tr, br, bl] = quad;
  if (!isFinitePoint(tl) || !isFinitePoint(tr) || !isFinitePoint(br) || !isFinitePoint(bl)) {
    return { width: 1, height: 1 };
  }

  const rawWidth = Math.max(dist(tl, tr), dist(bl, br));
  const rawHeight = Math.max(dist(tl, bl), dist(tr, br));
  if (rawWidth <= 0 || rawHeight <= 0) {
    return { width: 1, height: 1 };
  }

  const cap = Number.isFinite(maxSide) && maxSide >= 1 ? Math.floor(maxSide) : DEFAULT_MAX_SIDE;
  const maxDim = Math.max(rawWidth, rawHeight);
  const scale = maxDim > cap ? cap / maxDim : 1;

  return {
    width: Math.max(1, Math.min(cap, Math.round(rawWidth * scale))),
    height: Math.max(1, Math.min(cap, Math.round(rawHeight * scale))),
  };
}

interface Normalization {
  points: QuadCorners;
  cx: number;
  cy: number;
  scale: number;
}

function normalizeQuad(quad: QuadCorners): Normalization | null {
  let cx = 0;
  let cy = 0;
  for (const p of quad) {
    if (!isFinitePoint(p)) return null;
    cx += p.x;
    cy += p.y;
  }
  cx /= 4;
  cy /= 4;

  let meanDist = 0;
  for (const p of quad) {
    meanDist += Math.hypot(p.x - cx, p.y - cy);
  }
  meanDist /= 4;
  if (meanDist < 1e-12) return null;

  const scale = Math.SQRT2 / meanDist;
  const points = quad.map((p) => ({
    x: (p.x - cx) * scale,
    y: (p.y - cy) * scale,
  })) as QuadCorners;

  return { points, cx, cy, scale };
}

function multiply3x3(a: HomographyMatrix, b: HomographyMatrix): HomographyMatrix {
  return [
    a[0] * b[0] + a[1] * b[3] + a[2] * b[6],
    a[0] * b[1] + a[1] * b[4] + a[2] * b[7],
    a[0] * b[2] + a[1] * b[5] + a[2] * b[8],
    a[3] * b[0] + a[4] * b[3] + a[5] * b[6],
    a[3] * b[1] + a[4] * b[4] + a[5] * b[7],
    a[3] * b[2] + a[4] * b[5] + a[5] * b[8],
    a[6] * b[0] + a[7] * b[3] + a[8] * b[6],
    a[6] * b[1] + a[7] * b[4] + a[8] * b[7],
    a[6] * b[2] + a[7] * b[5] + a[8] * b[8],
  ];
}

function solveLinear8x8(matrix: number[][], rhs: number[]): number[] | null {
  const n = 8;
  const aug = matrix.map((row, i) => [...row, rhs[i]!]);

  for (let col = 0; col < n; col++) {
    let pivotRow = col;
    let pivotAbs = Math.abs(aug[col]![col]!);
    for (let row = col + 1; row < n; row++) {
      const candidate = Math.abs(aug[row]![col]!);
      if (candidate > pivotAbs) {
        pivotAbs = candidate;
        pivotRow = row;
      }
    }
    if (pivotAbs < PIVOT_EPS) {
      return null;
    }

    if (pivotRow !== col) {
      const tmp = aug[col]!;
      aug[col] = aug[pivotRow]!;
      aug[pivotRow] = tmp;
    }

    const pivotVal = aug[col]![col]!;
    for (let row = col + 1; row < n; row++) {
      const factor = aug[row]![col]! / pivotVal;
      if (factor === 0) continue;
      aug[row]![col] = 0;
      for (let k = col + 1; k <= n; k++) {
        aug[row]![k] = aug[row]![k]! - factor * aug[col]![k]!;
      }
    }
  }

  const sol = new Array<number>(n).fill(0);
  for (let row = n - 1; row >= 0; row--) {
    let sum = aug[row]![n]!;
    for (let k = row + 1; k < n; k++) {
      sum -= aug[row]![k]! * sol[k]!;
    }
    const val = sum / aug[row]![row]!;
    if (!Number.isFinite(val)) return null;
    sol[row] = val;
  }

  return sol;
}

/**
 * Computes the exact projective homography mapping `src` corners to `dst` corners
 * via an 8×8 Gaussian elimination solve with partial pivoting (and Hartley point
 * normalization for numerical stability). Returns `null` if the system is singular.
 */
export function computeHomography(src: QuadCorners, dst: QuadCorners): HomographyMatrix | null {
  const normSrc = normalizeQuad(src);
  const normDst = normalizeQuad(dst);
  if (!normSrc || !normDst) return null;

  const A: number[][] = [];
  const b: number[] = [];

  for (let i = 0; i < 4; i++) {
    const { x, y } = normSrc.points[i]!;
    const { x: u, y: v } = normDst.points[i]!;
    A.push([x, y, 1, 0, 0, 0, -x * u, -y * u]);
    b.push(u);
    A.push([0, 0, 0, x, y, 1, -x * v, -y * v]);
    b.push(v);
  }

  const h = solveLinear8x8(A, b);
  if (!h) return null;

  const hNorm: HomographyMatrix = [h[0]!, h[1]!, h[2]!, h[3]!, h[4]!, h[5]!, h[6]!, h[7]!, 1];

  // Denormalize: H = T_dst^-1 * H_norm * T_src
  const tSrc: HomographyMatrix = [
    normSrc.scale,
    0,
    -normSrc.scale * normSrc.cx,
    0,
    normSrc.scale,
    -normSrc.scale * normSrc.cy,
    0,
    0,
    1,
  ];
  const invDstScale = 1 / normDst.scale;
  const tDstInv: HomographyMatrix = [
    invDstScale,
    0,
    normDst.cx,
    0,
    invDstScale,
    normDst.cy,
    0,
    0,
    1,
  ];

  const raw = multiply3x3(tDstInv, multiply3x3(hNorm, tSrc));
  const w = raw[8];
  if (!Number.isFinite(w) || Math.abs(w) < 1e-12) {
    return null;
  }

  const normalized: HomographyMatrix = [
    raw[0] / w,
    raw[1] / w,
    raw[2] / w,
    raw[3] / w,
    raw[4] / w,
    raw[5] / w,
    raw[6] / w,
    raw[7] / w,
    1,
  ];

  for (const val of normalized) {
    if (!Number.isFinite(val)) return null;
  }
  return normalized;
}

/**
 * Applies a homography matrix to a 2D point. Returns `null` if the point maps to infinity.
 */
export function projectPoint(h: HomographyMatrix, p: Point2D): Point2D | null {
  const w = h[6] * p.x + h[7] * p.y + h[8];
  if (!Number.isFinite(w) || Math.abs(w) < 1e-12) return null;
  const x = (h[0] * p.x + h[1] * p.y + h[2]) / w;
  const y = (h[3] * p.x + h[4] * p.y + h[5]) / w;
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  return { x, y };
}

/**
 * Warps the region inside `quad` (`[TL, TR, BR, BL]`) into an upright rectangle using
 * inverse homography mapping and bilinear interpolation. Uses pure typed arrays with
 * zero canvas allocations so it works safely when `canvasTrusted === false`.
 */
export function warpPerspective(
  pixels: PixelBuffer,
  quad: QuadCorners,
  opts: PerspectiveOptions = {},
): PerspectiveResult {
  if (!isValidConvexQuad(quad)) {
    throw new Error('warpPerspective requires a valid convex non-degenerate quad');
  }

  const estimated = estimateOutputSize(quad);
  const width = Math.max(
    1,
    Math.round(
      opts.outputWidth !== undefined && Number.isFinite(opts.outputWidth)
        ? opts.outputWidth
        : estimated.width,
    ),
  );
  const height = Math.max(
    1,
    Math.round(
      opts.outputHeight !== undefined && Number.isFinite(opts.outputHeight)
        ? opts.outputHeight
        : estimated.height,
    ),
  );

  // Align outer corners to exact pixel centers for lossless identity warps.
  const dstMaxX = width >= 2 ? width - 1 : width;
  const dstMaxY = height >= 2 ? height - 1 : height;
  const dst: QuadCorners = [
    { x: 0, y: 0 },
    { x: dstMaxX, y: 0 },
    { x: dstMaxX, y: dstMaxY },
    { x: 0, y: dstMaxY },
  ];

  const homography = computeHomography(quad, dst);
  const inverseHomography = computeHomography(dst, quad);
  if (!homography || !inverseHomography) {
    throw new Error('warpPerspective failed to compute a non-singular homography');
  }

  const [bgR, bgG, bgB, bgA] = parseHexRgba(opts.background ?? '#FFFFFF');
  const srcW = pixels.width;
  const srcH = pixels.height;
  const maxSrcX = srcW - 1;
  const maxSrcY = srcH - 1;
  const srcData = pixels.data;
  const out = new Uint8ClampedArray(width * height * 4);

  const [m0, m1, m2, m3, m4, m5, m6, m7, m8] = inverseHomography;

  for (let dy = 0; dy < height; dy++) {
    const rowOutBase = dy * width * 4;
    const m1y2 = m1 * dy + m2;
    const m4y5 = m4 * dy + m5;
    const m7y8 = m7 * dy + m8;

    for (let dx = 0; dx < width; dx++) {
      const di = rowOutBase + dx * 4;
      const w = m6 * dx + m7y8;
      if (Math.abs(w) < 1e-12) {
        out[di] = bgR;
        out[di + 1] = bgG;
        out[di + 2] = bgB;
        out[di + 3] = bgA;
        continue;
      }

      const invW = 1 / w;
      let sx = (m0 * dx + m1y2) * invW;
      let sy = (m3 * dx + m4y5) * invW;

      if (sx < -BOUND_EPS || sy < -BOUND_EPS || sx > maxSrcX + BOUND_EPS || sy > maxSrcY + BOUND_EPS) {
        out[di] = bgR;
        out[di + 1] = bgG;
        out[di + 2] = bgB;
        out[di + 3] = bgA;
        continue;
      }

      if (sx < 0) sx = 0;
      else if (sx > maxSrcX) sx = maxSrcX;
      if (sy < 0) sy = 0;
      else if (sy > maxSrcY) sy = maxSrcY;

      const x0 = Math.floor(sx);
      const y0 = Math.floor(sy);
      const x1 = x0 < maxSrcX ? x0 + 1 : x0;
      const y1 = y0 < maxSrcY ? y0 + 1 : y0;
      const fx = sx - x0;
      const fy = sy - y0;
      const ifx = 1 - fx;
      const ify = 1 - fy;

      const w00 = ifx * ify;
      const w10 = fx * ify;
      const w01 = ifx * fy;
      const w11 = fx * fy;

      const i00 = (y0 * srcW + x0) * 4;
      const i10 = (y0 * srcW + x1) * 4;
      const i01 = (y1 * srcW + x0) * 4;
      const i11 = (y1 * srcW + x1) * 4;

      out[di] = Math.round(
        srcData[i00]! * w00 + srcData[i10]! * w10 + srcData[i01]! * w01 + srcData[i11]! * w11,
      );
      out[di + 1] = Math.round(
        srcData[i00 + 1]! * w00 +
          srcData[i10 + 1]! * w10 +
          srcData[i01 + 1]! * w01 +
          srcData[i11 + 1]! * w11,
      );
      out[di + 2] = Math.round(
        srcData[i00 + 2]! * w00 +
          srcData[i10 + 2]! * w10 +
          srcData[i01 + 2]! * w01 +
          srcData[i11 + 2]! * w11,
      );
      out[di + 3] = Math.round(
        srcData[i00 + 3]! * w00 +
          srcData[i10 + 3]! * w10 +
          srcData[i01 + 3]! * w01 +
          srcData[i11 + 3]! * w11,
      );
    }
  }

  return {
    pixels: {
      data: out,
      width,
      height,
      colorSpace: 'srgb',
    },
    width,
    height,
    homography,
    inverseHomography,
  };
}
