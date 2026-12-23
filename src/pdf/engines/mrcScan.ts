import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFNumber,
  PDFRawStream,
  PDFRef,
  PDFStream,
  decodePDFRawStream,
} from '@cantoo/pdf-lib';
import { classifyContent } from '../../optimize/classify';
import type { PixelBuffer } from '../../types/codecs';
import type {
  PdfDiagnostic,
  PdfEngine,
  PdfEngineAvailability,
  PdfEngineContext,
  PdfEngineOutput,
} from '../../types/pdf';
import { encodeBestLossless1Bit } from '../ccitt-g4';

export type PdfPageRenderer = (
  pageIndex: number,
  targetWidth: number,
  targetHeight: number,
  opts?: { password?: string },
) => Promise<PixelBuffer>;

export interface MrcScanEngineOptions {
  renderPage?: PdfPageRenderer;
  dpi?: number;
}

const DEFAULT_MRC_DPI = 220;
const MIN_MRC_DPI = 200;
const MAX_MRC_DPI = 300;
const MAX_MRC_PIXELS_MOBILE = 4_200_000;
const MAX_MRC_PIXELS_DESKTOP = 8_400_000;
const MAX_MRC_SIDE_PX = 3600;

function toGrayscaleLuma(pixels: PixelBuffer): Uint8Array {
  const { width, height, data } = pixels;
  const count = width * height;
  const gray = new Uint8Array(count);
  for (let i = 0; i < count; i++) {
    const si = i * 4;
    gray[i] = Math.round(
      0.2126 * (data[si] ?? 0) + 0.7152 * (data[si + 1] ?? 0) + 0.0722 * (data[si + 2] ?? 0),
    );
  }
  return gray;
}

/**
 * Estimates uneven paper illumination via tiled 85th-percentile brightness
 * with bilinear interpolation so shadows flatten cleanly without dark halos.
 */
function flattenUnevenLighting(gray: Uint8Array, width: number, height: number): Uint8Array {
  const tileSize = Math.max(16, Math.min(96, Math.round(Math.min(width, height) / 6)));
  const cols = Math.max(1, Math.ceil(width / tileSize));
  const rows = Math.max(1, Math.ceil(height / tileSize));
  const grid = new Float64Array(cols * rows);
  const hist = new Uint32Array(256);

  for (let ty = 0; ty < rows; ty++) {
    const y0 = ty * tileSize;
    const y1 = Math.min(height, y0 + tileSize);
    for (let tx = 0; tx < cols; tx++) {
      const x0 = tx * tileSize;
      const x1 = Math.min(width, x0 + tileSize);
      hist.fill(0);
      let count = 0;
      for (let y = y0; y < y1; y++) {
        const rowOff = y * width;
        for (let x = x0; x < x1; x++) {
          const v = gray[rowOff + x] ?? 255;
          hist[v] = (hist[v] ?? 0) + 1;
          count++;
        }
      }
      const targetRank = Math.max(1, Math.floor(count * 0.85));
      let acc = 0;
      let bgVal = 255;
      for (let v = 0; v < 256; v++) {
        acc += hist[v] ?? 0;
        if (acc >= targetRank) {
          bgVal = v;
          break;
        }
      }
      grid[ty * cols + tx] = Math.max(24, bgVal);
    }
  }

  const smoothed = new Float64Array(cols * rows);
  for (let ty = 0; ty < rows; ty++) {
    for (let tx = 0; tx < cols; tx++) {
      let sum = 0;
      let cnt = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const ny = ty + dy;
        if (ny < 0 || ny >= rows) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const nx = tx + dx;
          if (nx < 0 || nx >= cols) continue;
          sum += grid[ny * cols + nx] ?? 255;
          cnt++;
        }
      }
      smoothed[ty * cols + tx] = cnt > 0 ? sum / cnt : 255;
    }
  }

  const out = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    const gy = (y + 0.5) / tileSize - 0.5;
    const ty0 = Math.max(0, Math.min(rows - 1, Math.floor(gy)));
    const ty1 = Math.max(0, Math.min(rows - 1, ty0 + 1));
    const fy = Math.max(0, Math.min(1, gy - ty0));
    const rowOff = y * width;

    for (let x = 0; x < width; x++) {
      const gx = (x + 0.5) / tileSize - 0.5;
      const tx0 = Math.max(0, Math.min(cols - 1, Math.floor(gx)));
      const tx1 = Math.max(0, Math.min(cols - 1, tx0 + 1));
      const fx = Math.max(0, Math.min(1, gx - tx0));

      const v00 = smoothed[ty0 * cols + tx0] ?? 255;
      const v10 = smoothed[ty0 * cols + tx1] ?? 255;
      const v01 = smoothed[ty1 * cols + tx0] ?? 255;
      const v11 = smoothed[ty1 * cols + tx1] ?? 255;
      const top = v00 + (v10 - v00) * fx;
      const bot = v01 + (v11 - v01) * fx;
      const bg = Math.max(24, top + (bot - top) * fy);
      const val = gray[rowOff + x] ?? 255;
      out[rowOff + x] = Math.max(0, Math.min(255, Math.round((val * 245) / bg)));
    }
  }
  return out;
}

/**
 * O(W*H) integral-image Sauvola adaptive threshold (`1` = ink/black, `0` = paper/white).
 */
function sauvolaBinarize(
  gray: Uint8Array,
  width: number,
  height: number,
  windowSize: number,
  k = 0.22,
): Uint8Array {
  const stride = width + 1;
  const intSum = new Float64Array(stride * (height + 1));
  const intSumSq = new Float64Array(stride * (height + 1));

  for (let y = 0; y < height; y++) {
    let rowSum = 0;
    let rowSumSq = 0;
    const srcRow = y * width;
    const dstRow = (y + 1) * stride;
    const prevRow = y * stride;
    for (let x = 0; x < width; x++) {
      const v = gray[srcRow + x] ?? 0;
      rowSum += v;
      rowSumSq += v * v;
      intSum[dstRow + x + 1] = (intSum[prevRow + x + 1] ?? 0) + rowSum;
      intSumSq[dstRow + x + 1] = (intSumSq[prevRow + x + 1] ?? 0) + rowSumSq;
    }
  }

  const oddWin = Math.max(3, windowSize | 1);
  const half = oddWin >> 1;
  const mask = new Uint8Array(width * height);
  const R = 128;

  for (let y = 0; y < height; y++) {
    const y0 = Math.max(0, y - half);
    const y1 = Math.min(height - 1, y + half);
    const rowTop = y0 * stride;
    const rowBot = (y1 + 1) * stride;
    const dstRow = y * width;

    for (let x = 0; x < width; x++) {
      const x0 = Math.max(0, x - half);
      const x1 = Math.min(width - 1, x + half);
      const area = (x1 - x0 + 1) * (y1 - y0 + 1);

      const sum =
        (intSum[rowBot + x1 + 1] ?? 0) -
        (intSum[rowTop + x1 + 1] ?? 0) -
        (intSum[rowBot + x0] ?? 0) +
        (intSum[rowTop + x0] ?? 0);
      const sumSq =
        (intSumSq[rowBot + x1 + 1] ?? 0) -
        (intSumSq[rowTop + x1 + 1] ?? 0) -
        (intSumSq[rowBot + x0] ?? 0) +
        (intSumSq[rowTop + x0] ?? 0);

      const mean = sum / area;
      const variance = Math.max(0, sumSq / area - mean * mean);
      const std = Math.sqrt(variance);
      const threshold = mean * (1 + k * (std / R - 1));
      mask[dstRow + x] = (gray[dstRow + x] ?? 255) < threshold ? 1 : 0;
    }
  }
  return mask;
}

/**
 * Iterative 8-connected speck cleanup keeping `minArea` conservative so
 * punctuation, dots on `i`/`j`, and Devanagari nukta/anusvara marks survive.
 */
function removeTinySpecks(
  mask: Uint8Array,
  width: number,
  height: number,
  minArea = 3,
): void {
  if (minArea <= 1) return;
  const total = width * height;
  const visited = new Uint8Array(total);

  for (let start = 0; start < total; start++) {
    if ((mask[start] ?? 0) === 0 || (visited[start] ?? 0) !== 0) continue;

    visited[start] = 1;
    const comp: number[] = [start];
    let head = 0;
    let isLarge = false;

    while (head < comp.length) {
      const idx = comp[head++] ?? 0;
      if (comp.length >= minArea) {
        isLarge = true;
      }
      const cy = Math.floor(idx / width);
      const cx = idx - cy * width;
      for (let dy = -1; dy <= 1; dy++) {
        const ny = cy + dy;
        if (ny < 0 || ny >= height) continue;
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          const nx = cx + dx;
          if (nx < 0 || nx >= width) continue;
          const ni = ny * width + nx;
          if ((mask[ni] ?? 0) === 1 && (visited[ni] ?? 0) === 0) {
            visited[ni] = 1;
            comp.push(ni);
          }
        }
      }
    }

    if (!isLarge && comp.length < minArea) {
      for (let i = 0; i < comp.length; i++) {
        mask[comp[i] ?? 0] = 0;
      }
    }
  }
}

/**
 * Computes a clean 1-bit text mask (`1` = ink/black, `0` = paper/white).
 */
export function buildMrcTextMask(pixels: PixelBuffer): Uint8Array {
  const { width, height } = pixels;
  const flat = flattenUnevenLighting(toGrayscaleLuma(pixels), width, height);
  const windowSize = Math.max(15, Math.min(45, Math.round(Math.min(width, height) / 18) | 1));
  const mask = sauvolaBinarize(flat, width, height, windowSize, 0.22);
  // Conservative speck area preserves Devanagari nukta & anusvara marks.
  removeTinySpecks(mask, width, height, 3);
  return mask;
}

function inpaintGrid(
  rgb: Uint8Array,
  valid: Uint8Array,
  width: number,
  height: number,
  fallbackR: number,
  fallbackG: number,
  fallbackB: number,
): void {
  const total = width * height;
  const nextValid = new Uint8Array(valid);
  const maxPasses = Math.max(width, height);

  for (let pass = 0; pass < maxPasses; pass++) {
    let filledAny = false;
    for (let y = 0; y < height; y++) {
      const rowOff = y * width;
      for (let x = 0; x < width; x++) {
        const i = rowOff + x;
        if ((valid[i] ?? 0) === 1) continue;
        let sr = 0;
        let sg = 0;
        let sb = 0;
        let cnt = 0;
        if (x > 0 && (valid[i - 1] ?? 0) === 1) {
          const j = (i - 1) * 3;
          sr += rgb[j] ?? 0;
          sg += rgb[j + 1] ?? 0;
          sb += rgb[j + 2] ?? 0;
          cnt++;
        }
        if (x + 1 < width && (valid[i + 1] ?? 0) === 1) {
          const j = (i + 1) * 3;
          sr += rgb[j] ?? 0;
          sg += rgb[j + 1] ?? 0;
          sb += rgb[j + 2] ?? 0;
          cnt++;
        }
        if (y > 0 && (valid[i - width] ?? 0) === 1) {
          const j = (i - width) * 3;
          sr += rgb[j] ?? 0;
          sg += rgb[j + 1] ?? 0;
          sb += rgb[j + 2] ?? 0;
          cnt++;
        }
        if (y + 1 < height && (valid[i + width] ?? 0) === 1) {
          const j = (i + width) * 3;
          sr += rgb[j] ?? 0;
          sg += rgb[j + 1] ?? 0;
          sb += rgb[j + 2] ?? 0;
          cnt++;
        }
        if (cnt > 0) {
          const dst = i * 3;
          rgb[dst] = Math.round(sr / cnt);
          rgb[dst + 1] = Math.round(sg / cnt);
          rgb[dst + 2] = Math.round(sb / cnt);
          nextValid[i] = 1;
          filledAny = true;
        }
      }
    }
    if (!filledAny) break;
    valid.set(nextValid);
  }

  for (let i = 0; i < total; i++) {
    if ((valid[i] ?? 0) === 0) {
      const dst = i * 3;
      rgb[dst] = fallbackR;
      rgb[dst + 1] = fallbackG;
      rgb[dst + 2] = fallbackB;
    }
  }
}

function rgbGridToPixelBuffer(rgb: Uint8Array, width: number, height: number): PixelBuffer {
  const out = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const si = i * 3;
    const di = i * 4;
    out[di] = rgb[si] ?? 0;
    out[di + 1] = rgb[si + 1] ?? 0;
    out[di + 2] = rgb[si + 2] ?? 0;
    out[di + 3] = 255;
  }
  return { data: out, width, height, colorSpace: 'srgb' };
}

function buildMaskedLayerBuffer(
  pixels: PixelBuffer,
  mask: Uint8Array,
  targetVal: 0 | 1,
  layerW: number,
  layerH: number,
  fallbackRgb: readonly [number, number, number],
): PixelBuffer {
  const { width, height, data } = pixels;
  const cells = layerW * layerH;
  const sumR = new Float64Array(cells);
  const sumG = new Float64Array(cells);
  const sumB = new Float64Array(cells);
  const counts = new Uint32Array(cells);

  for (let y = 0; y < height; y++) {
    const ly = Math.min(layerH - 1, Math.floor((y * layerH) / height));
    const srcRow = y * width;
    const dstRow = ly * layerW;
    for (let x = 0; x < width; x++) {
      const i = srcRow + x;
      if ((mask[i] ?? 0) !== targetVal) continue;
      const lx = Math.min(layerW - 1, Math.floor((x * layerW) / width));
      const ci = dstRow + lx;
      const si = i * 4;
      sumR[ci] = (sumR[ci] ?? 0) + (data[si] ?? 0);
      sumG[ci] = (sumG[ci] ?? 0) + (data[si + 1] ?? 0);
      sumB[ci] = (sumB[ci] ?? 0) + (data[si + 2] ?? 0);
      counts[ci] = (counts[ci] ?? 0) + 1;
    }
  }

  const rgb = new Uint8Array(cells * 3);
  const valid = new Uint8Array(cells);
  for (let i = 0; i < cells; i++) {
    const c = counts[i] ?? 0;
    if (c > 0) {
      const di = i * 3;
      rgb[di] = Math.round((sumR[i] ?? 0) / c);
      rgb[di + 1] = Math.round((sumG[i] ?? 0) / c);
      rgb[di + 2] = Math.round((sumB[i] ?? 0) / c);
      valid[i] = 1;
    }
  }

  inpaintGrid(rgb, valid, layerW, layerH, fallbackRgb[0], fallbackRgb[1], fallbackRgb[2]);
  return rgbGridToPixelBuffer(rgb, layerW, layerH);
}

interface InkColorStats {
  isUniformMono: boolean;
  meanR: number;
  meanG: number;
  meanB: number;
  inkRatio: number;
}

function analyzeInkColors(pixels: PixelBuffer, mask: Uint8Array): InkColorStats {
  const { width, height, data } = pixels;
  const total = width * height;
  let count = 0;
  let sumR = 0;
  let sumG = 0;
  let sumB = 0;
  let highChroma = 0;
  let lumSum = 0;
  let lumSumSq = 0;

  for (let i = 0; i < total; i++) {
    if ((mask[i] ?? 0) !== 1) continue;
    const si = i * 4;
    const r = data[si] ?? 0;
    const g = data[si + 1] ?? 0;
    const b = data[si + 2] ?? 0;
    sumR += r;
    sumG += g;
    sumB += b;
    const chroma = Math.max(r, g, b) - Math.min(r, g, b);
    if (chroma > 28) highChroma++;
    const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    lumSum += lum;
    lumSumSq += lum * lum;
    count++;
  }

  if (count === 0) {
    return { isUniformMono: true, meanR: 0, meanG: 0, meanB: 0, inkRatio: 0 };
  }
  const meanLum = lumSum / count;
  const lumStd = Math.sqrt(Math.max(0, lumSumSq / count - meanLum * meanLum));
  const isUniformMono = highChroma / count < 0.03 && lumStd < 28;
  return {
    isUniformMono,
    meanR: Math.round(sumR / count),
    meanG: Math.round(sumG / count),
    meanB: Math.round(sumB / count),
    inkRatio: count / Math.max(1, total),
  };
}

/**
 * Detects continuous-tone photo-only pages that MRC binarization would damage.
 */
function isPhotoOnlyPage(pixels: PixelBuffer): boolean {
  const cls = classifyContent(pixels);
  if (cls.kind !== 'photo') return false;
  // Low white paper coverage or low bimodality strongly indicates a photograph.
  return cls.features.whiteRatio < 0.48 || cls.features.bimodality < 0.28;
}

function decodeContentStreamBytes(obj: unknown): Uint8Array | null {
  if (obj instanceof PDFRawStream) {
    try {
      return decodePDFRawStream(obj).decode();
    } catch {
      return null;
    }
  }
  if (obj instanceof PDFStream) {
    try {
      return obj.getContents();
    } catch {
      return null;
    }
  }
  return null;
}

function bytesToLatin1(bytes: Uint8Array): string {
  const chunks: string[] = [];
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    chunks.push(String.fromCharCode(...bytes.subarray(i, i + step)));
  }
  return chunks.join('');
}

function latin1ToBytes(str: string): Uint8Array {
  const out = new Uint8Array(str.length);
  for (let i = 0; i < str.length; i++) {
    out[i] = str.charCodeAt(i) & 0xff;
  }
  return out;
}

/**
 * Extracts invisible OCR text blocks (`BT ... 3 Tr ... ET`) from a page's content stream(s),
 * preserving an immediately enclosing `q ... cm` transform when no `Do` paint occurs inside it.
 */
export function extractInvisibleOcrBlocks(contentStreamText: string): string {
  const matches: string[] = [];
  const wrappedRe = /\bq\b((?:(?!\bDo\b|\bBT\b)[\s\S])*?\bBT\b[\s\S]*?\bET\b\s*\bQ\b)|\bBT\b[\s\S]*?\bET\b/g;
  let m: RegExpExecArray | null;
  while ((m = wrappedRe.exec(contentStreamText)) !== null) {
    const block = m[0];
    if (/(?:^|\s)3\s+Tr(?:\s|$)/.test(block) && !/\bDo\b/.test(block)) {
      matches.push(block);
    }
  }
  return matches.join('\n');
}

function readPageContentText(doc: PDFDocument, pageDict: PDFDict): string {
  const contentsObj = pageDict.lookup(PDFName.of('Contents'));
  if (!contentsObj) return '';
  if (contentsObj instanceof PDFStream) {
    const raw = decodeContentStreamBytes(contentsObj);
    return raw ? bytesToLatin1(raw) : '';
  }
  if (!(contentsObj instanceof PDFArray)) {
    return '';
  }
  const parts: string[] = [];
  for (let i = 0; i < contentsObj.size(); i++) {
    const item = doc.context.lookup(contentsObj.get(i));
    const raw = decodeContentStreamBytes(item);
    if (raw) parts.push(bytesToLatin1(raw));
  }
  return parts.join('\n');
}

function collectReferencedImageRefs(doc: PDFDocument, pageDict: PDFDict): PDFRef[] {
  const resources = pageDict.lookupMaybe(PDFName.of('Resources'), PDFDict);
  const xObjects = resources?.lookupMaybe(PDFName.of('XObject'), PDFDict);
  if (!xObjects) return [];
  const refs: PDFRef[] = [];
  for (const [, value] of xObjects.entries()) {
    if (!(value instanceof PDFRef)) continue;
    const obj = doc.context.lookup(value);
    if (!(obj instanceof PDFStream)) continue;
    const subtype = obj.dict.lookup(PDFName.of('Subtype'));
    if (subtype instanceof PDFName && subtype.decodeText() === 'Image') {
      refs.push(value);
    }
  }
  return refs;
}

function deleteUnreferencedRefs(doc: PDFDocument, candidateRefs: readonly PDFRef[]): void {
  if (candidateRefs.length === 0) return;
  const candidateSet = new Set(candidateRefs.map((r) => `${r.objectNumber}:${r.generationNumber}`));
  const stillReferenced = new Set<string>();

  const scan = (val: unknown): void => {
    if (val instanceof PDFRef) {
      stillReferenced.add(`${val.objectNumber}:${val.generationNumber}`);
    } else if (val instanceof PDFArray) {
      for (let i = 0; i < val.size(); i++) {
        scan(val.get(i));
      }
    } else if (val instanceof PDFDict) {
      for (const [, v] of val.entries()) {
        scan(v);
      }
    } else if (val instanceof PDFStream) {
      for (const [, v] of val.dict.entries()) {
        scan(v);
      }
    }
  };

  for (const [ref, obj] of doc.context.enumerateIndirectObjects()) {
    const key = `${ref.objectNumber}:${ref.generationNumber}`;
    if (candidateSet.has(key)) continue;
    scan(obj);
  }

  for (const ref of candidateRefs) {
    const key = `${ref.objectNumber}:${ref.generationNumber}`;
    if (!stillReferenced.has(key)) {
      doc.context.delete(ref);
    }
  }
}

function computeMrcDimensions(
  widthPt: number,
  heightPt: number,
  targetDpi: number,
  isMobile: boolean,
): { width: number; height: number } {
  const maxPixels = isMobile ? MAX_MRC_PIXELS_MOBILE : MAX_MRC_PIXELS_DESKTOP;
  const clampedDpi = Math.max(MIN_MRC_DPI, Math.min(MAX_MRC_DPI, targetDpi));
  let width = Math.max(16, Math.round((widthPt / 72) * clampedDpi));
  let height = Math.max(16, Math.round((heightPt / 72) * clampedDpi));

  const sideScale = Math.min(1, MAX_MRC_SIDE_PX / Math.max(width, height));
  const pixelScale = Math.min(1, Math.sqrt(maxPixels / Math.max(1, width * height)));
  const scale = Math.min(sideScale, pixelScale);
  width = Math.max(16, Math.round(width * scale));
  height = Math.max(16, Math.round(height * scale));
  return { width, height };
}

function formatNum(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toFixed(4).replace(/\.?0+$/, '');
}

/**
 * Computes the PDF CTM mapping unit square `[0,1]x[0,1]` (image space) onto the
 * unrotated page box so an upright rendered page image aligns cleanly under `/Rotate`.
 */
function buildUprightPlacementMatrix(
  boxX: number,
  boxY: number,
  boxW: number,
  boxH: number,
  rotationDeg: number,
): string {
  const rot = ((rotationDeg % 360) + 360) % 360;
  switch (rot) {
    case 90:
      return `0 ${formatNum(-boxH)} ${formatNum(boxW)} 0 ${formatNum(boxX)} ${formatNum(boxY + boxH)} cm`;
    case 180:
      return `${formatNum(-boxW)} 0 0 ${formatNum(-boxH)} ${formatNum(boxX + boxW)} ${formatNum(boxY + boxH)} cm`;
    case 270:
      return `0 ${formatNum(boxH)} ${formatNum(-boxW)} 0 ${formatNum(boxX + boxW)} ${formatNum(boxY)} cm`;
    case 0:
    default:
      return `${formatNum(boxW)} 0 0 ${formatNum(boxH)} ${formatNum(boxX)} ${formatNum(boxY)} cm`;
  }
}

function createMaskXObject(
  doc: PDFDocument,
  bitmap: Uint8Array,
  width: number,
  height: number,
): PDFRef {
  // Polarity contract:
  // `bitmap` uses 1 = ink/black, 0 = paper/white.
  // With `blackIs1: true`, paper encodes via short T.6 white runs (bit 0) and ink as bit 1.
  // PDF `/ImageMask true` with `/Decode [1 0]` paints sample value 1 (ink) and leaves 0 transparent.
  const encoded = encodeBestLossless1Bit(bitmap, width, height, {
    blackIs1: true,
    endOfBlock: true,
  });

  const dict = doc.context.obj({
    Type: PDFName.of('XObject'),
    Subtype: PDFName.of('Image'),
    Width: PDFNumber.of(width),
    Height: PDFNumber.of(height),
    ImageMask: true,
    BitsPerComponent: PDFNumber.of(1),
    Decode: [1, 0],
    Interpolate: false,
    Length: PDFNumber.of(encoded.bytes.byteLength),
  });

  if (encoded.filter === 'CCITTFaxDecode') {
    dict.set(PDFName.of('Filter'), PDFName.of('CCITTFaxDecode'));
    dict.set(
      PDFName.of('DecodeParms'),
      doc.context.obj({
        K: PDFNumber.of(-1),
        Columns: PDFNumber.of(width),
        Rows: PDFNumber.of(height),
        BlackIs1: true,
        EndOfBlock: true,
        EndOfLine: false,
        EncodedByteAlign: false,
      }),
    );
  } else {
    dict.set(PDFName.of('Filter'), PDFName.of('FlateDecode'));
  }

  return doc.context.register(PDFRawStream.of(dict, encoded.bytes));
}

function createJpegXObject(
  doc: PDFDocument,
  jpegBytes: Uint8Array,
  width: number,
  height: number,
  maskRef?: PDFRef,
): PDFRef {
  const dict = doc.context.obj({
    Type: PDFName.of('XObject'),
    Subtype: PDFName.of('Image'),
    Width: PDFNumber.of(width),
    Height: PDFNumber.of(height),
    ColorSpace: PDFName.of('DeviceRGB'),
    BitsPerComponent: PDFNumber.of(8),
    Filter: PDFName.of('DCTDecode'),
    Interpolate: true,
    Length: PDFNumber.of(jpegBytes.byteLength),
  });
  if (maskRef) {
    dict.set(PDFName.of('Mask'), maskRef);
  }
  return doc.context.register(PDFRawStream.of(dict, jpegBytes));
}

/**
 * Engine 4: 3-layer Mixed Raster Content (MRC) compressor for scanned PDF pages.
 * - Lossless 1-bit text mask (`CCITTFaxDecode` `/K -1` or packed `FlateDecode`, NEVER lossy JBIG2)
 * - Low-resolution inpainted background JPEG layer (halos eliminated)
 * - Solid ink fill or low-resolution dilated foreground color JPEG layer masked via `/ImageMask`
 * - Preserves invisible OCR text layer (`3 Tr`) and page geometry/links/annotations.
 */
export class MrcScanEngine implements PdfEngine {
  readonly id = 'mrc-scan' as const;
  readonly order = 4 as const;
  readonly requiresExplicitOptIn = false;
  readonly mayDownloadAssets = false;

  private readonly renderPage?: PdfPageRenderer;
  private readonly defaultDpi: number;

  constructor(opts: MrcScanEngineOptions = {}) {
    this.renderPage = opts.renderPage;
    this.defaultDpi = opts.dpi ?? DEFAULT_MRC_DPI;
  }

  checkAvailability(ctx: PdfEngineContext): PdfEngineAvailability {
    if (!ctx.options.allowMrc) {
      return { available: false };
    }
    if (!this.renderPage) {
      return { available: false };
    }
    if (ctx.analysis.signatures.present && !ctx.options.confirmBreakSignatures) {
      return { available: false, skipReason: 'pdf-gs-skipped-signatures' };
    }
    if (ctx.analysis.forms.kind !== 'none' && !ctx.options.allowFlattenForms) {
      return { available: false, skipReason: 'pdf-gs-skipped-forms' };
    }
    if (ctx.analysis.attachments.hasEmbeddedFiles && !ctx.options.allowDropAttachments) {
      return { available: false, skipReason: 'pdf-gs-skipped-attachments' };
    }
    const hasScan =
      ctx.analysis.docClass === 'scan' || ctx.analysis.pages.some((p) => p.isScanPage);
    if (!hasScan) {
      return { available: false };
    }
    return { available: true };
  }

  async run(ctx: PdfEngineContext): Promise<PdfEngineOutput | null> {
    const startMs = performance.now();
    if (!this.checkAvailability(ctx).available || !this.renderPage || ctx.isCancelled()) {
      return null;
    }

    const warnings: PdfDiagnostic[] = [];
    const doc = await PDFDocument.load(ctx.workingBytes, {
      ignoreEncryption: true,
      preserveXFA: false,
      updateMetadata: false,
    });

    const pages = doc.getPages();
    const totalPages = pages.length;
    const targetDpi =
      ctx.targetBand && ctx.targetBand.maxBytes <= 500_000
        ? MIN_MRC_DPI
        : this.defaultDpi;
    const bgQuality =
      ctx.options.qualityPreset === 'smallest'
        ? 32
        : ctx.options.qualityPreset === 'sharpest'
          ? 58
          : 44;
    const fgQuality = Math.min(68, bgQuality + 12);

    const oldImageRefs: PDFRef[] = [];
    let mrcPages = 0;

    for (let i = 0; i < totalPages; i++) {
      if (ctx.isCancelled()) return null;

      const pageInfo = ctx.analysis.pages[i];
      const shouldTryMrc = pageInfo?.isScanPage || ctx.analysis.docClass === 'scan';
      if (!shouldTryMrc) continue;

      const page = pages[i];
      if (!page) continue;
      const box = page.getCropBox() ?? page.getMediaBox();
      const rot = ((pageInfo?.rotationDeg ?? page.getRotation().angle ?? 0) % 360 + 360) % 360;
      const displayW = pageInfo?.widthPt ?? (rot === 90 || rot === 270 ? box.height : box.width);
      const displayH = pageInfo?.heightPt ?? (rot === 90 || rot === 270 ? box.width : box.height);
      const { width: rw, height: rh } = computeMrcDimensions(
        displayW,
        displayH,
        targetDpi,
        ctx.options.isMobile,
      );

      let pixels: PixelBuffer;
      try {
        pixels = await this.renderPage(i, rw, rh, { password: ctx.options.password });
      } catch {
        continue;
      }

      if (ctx.isCancelled()) return null;

      if (isPhotoOnlyPage(pixels)) {
        warnings.push({
          code: 'pdf-mrc-skipped-photo',
          severity: 'info',
          params: { page: i + 1 },
        });
        ctx.onProgress({
          engineId: 'mrc-scan',
          phase: 'running',
          fraction: (i + 1) / Math.max(1, totalPages),
          page: i + 1,
          totalPages,
        });
        continue;
      }

      const mask = buildMrcTextMask(pixels);
      const inkStats = analyzeInkColors(pixels, mask);

      const layerW = Math.max(16, Math.round(pixels.width / 3));
      const layerH = Math.max(16, Math.round(pixels.height / 3));

      // Background JPEG layer: ink pixels masked out and inpainted to prevent halos.
      const bgPixels = buildMaskedLayerBuffer(pixels, mask, 0, layerW, layerH, [255, 255, 255]);
      const bgEncoded = await ctx.codecs.encodeImage(bgPixels, {
        format: 'jpeg',
        quality: bgQuality,
        chroma: '4:2:0',
        progressive: false,
      });

      const pageDict = page.node;
      const existingContentText = readPageContentText(doc, pageDict);
      const ocrBlocks = extractInvisibleOcrBlocks(existingContentText);

      // Collect old raster XObjects so unreferenced giant scans can be dropped.
      oldImageRefs.push(...collectReferencedImageRefs(doc, pageDict));

      let resources = pageDict.lookupMaybe(PDFName.of('Resources'), PDFDict);
      if (!resources) {
        resources = doc.context.obj({});
        pageDict.set(PDFName.of('Resources'), resources);
      }

      const xObjDict = doc.context.obj({});
      const existingXObjs = resources.lookupMaybe(PDFName.of('XObject'), PDFDict);
      if (existingXObjs) {
        for (const [key, val] of existingXObjs.entries()) {
          const resolved = doc.context.lookup(val);
          if (resolved instanceof PDFStream) {
            const sub = resolved.dict.lookup(PDFName.of('Subtype'));
            if (sub instanceof PDFName && sub.decodeText() === 'Image') {
              continue;
            }
          }
          xObjDict.set(key, val);
        }
      }
      const bgName = `MrcBg${i}`;
      const bgRef = createJpegXObject(doc, bgEncoded.bytes, layerW, layerH);
      xObjDict.set(PDFName.of(bgName), bgRef);

      const cm = buildUprightPlacementMatrix(box.x, box.y, box.width, box.height, rot);
      const ops: string[] = [`q ${cm} /${bgName} Do Q`];

      if (inkStats.inkRatio > 0) {
        const maskRef = createMaskXObject(doc, mask, pixels.width, pixels.height);
        if (inkStats.isUniformMono) {
          const maskName = `MrcMask${i}`;
          xObjDict.set(PDFName.of(maskName), maskRef);
          const r = (inkStats.meanR / 255).toFixed(3);
          const g = (inkStats.meanG / 255).toFixed(3);
          const b = (inkStats.meanB / 255).toFixed(3);
          ops.push(`q ${cm} ${r} ${g} ${b} rg /${maskName} Do Q`);
        } else {
          // Dilated low-res foreground color JPEG clipped explicitly by the 1-bit `/Mask`.
          const fgPixels = buildMaskedLayerBuffer(pixels, mask, 1, layerW, layerH, [
            inkStats.meanR,
            inkStats.meanG,
            inkStats.meanB,
          ]);
          const fgEncoded = await ctx.codecs.encodeImage(fgPixels, {
            format: 'jpeg',
            quality: fgQuality,
            chroma: '4:2:0',
            progressive: false,
          });
          const fgName = `MrcFg${i}`;
          const fgRef = createJpegXObject(doc, fgEncoded.bytes, layerW, layerH, maskRef);
          xObjDict.set(PDFName.of(fgName), fgRef);
          ops.push(`q ${cm} /${fgName} Do Q`);
        }
      }

      if (ocrBlocks.length > 0) {
        ops.push(ocrBlocks);
      }

      // Replace only XObject dictionary; keep existing /Font resources for preserved `3 Tr` OCR text!
      resources.set(PDFName.of('XObject'), xObjDict);

      const contentBytes = latin1ToBytes(ops.join('\n') + '\n');
      const contentStream = doc.context.flateStream(contentBytes);
      const contentRef = doc.context.register(contentStream);
      pageDict.set(PDFName.of('Contents'), contentRef);

      mrcPages++;
      ctx.onProgress({
        engineId: 'mrc-scan',
        phase: 'encoding',
        fraction: (i + 1) / Math.max(1, totalPages),
        page: i + 1,
        totalPages,
      });
    }

    if (mrcPages === 0 || ctx.isCancelled()) {
      return null;
    }

    deleteUnreferencedRefs(doc, oldImageRefs);
    const outBytes = await doc.save({ useObjectStreams: true });

    return {
      engineId: 'mrc-scan',
      bytes: outBytes,
      warnings,
      stats: {
        mrcPages,
        chosenDpi: targetDpi,
        chosenJpegQ: bgQuality,
        elapsedMs: Math.round(performance.now() - startMs),
      },
      preservesTextLayer: true,
      preservesForms: ctx.analysis.forms.kind === 'none',
      preservesLinksAndBookmarks: true,
      droppedAttachments: false,
      rasterized: false,
    };
  }
}

export const mrcScanEngine = new MrcScanEngine();
