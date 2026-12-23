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

export type CtmMatrix = [number, number, number, number, number, number];

export const IDENTITY_CTM: CtmMatrix = [1, 0, 0, 1, 0, 0];
export const DEFAULT_MAX_FORM_DEPTH = 16;

// Matches `pdfjs-dist@6.5.438` `OPS` numeric codes so unit tests need no pdfjs import.
export const PDFJS_OPS = {
  save: 10,
  restore: 11,
  transform: 12,
  paintFormXObjectBegin: 74,
  paintFormXObjectEnd: 75,
  paintImageMaskXObject: 83,
  paintImageMaskXObjectGroup: 84,
  paintImageXObject: 85,
  paintInlineImageXObject: 86,
  paintInlineImageXObjectGroup: 87,
  paintImageXObjectRepeat: 88,
  paintImageMaskXObjectRepeat: 89,
} as const;

export interface ImagePlacement {
  key: string; // PDFRef string ("12 0 R") for pdf-lib walk, or pdfjs objId
  pageIndex: number;
  widthPt: number; // drawn box width in PDF points (includes UserUnit)
  heightPt: number; // drawn box height in PDF points (includes UserUnit)
  pixelWidth?: number;
  pixelHeight?: number;
  dpiX?: number;
  dpiY?: number;
  effectiveDpi?: number; // min(dpiX, dpiY) for this placement
  inFormDepth: number;
}

export interface AggregatedImagePlacement {
  key: string;
  placementCount: number;
  maxWidthPt: number; // largest drawn box width across all placements
  maxHeightPt: number; // largest drawn box height across all placements
  maxAreaPt2: number;
  pixelWidth?: number;
  pixelHeight?: number;
  effectiveDpi?: number; // minimum effective DPI across all placements (never blurs shared image)
  pageIndices: number[];
  unmeasurable: boolean;
}

export interface OperatorListWalkResult {
  placements: ImagePlacement[];
  byKey: Map<string, AggregatedImagePlacement>;
  unmeasurable: Set<string>;
  inlineImageCount: number;
  maxFormDepthReached: number;
}

export interface DocumentCtmReport {
  placements: ImagePlacement[];
  byKey: Map<string, AggregatedImagePlacement>;
  unmeasurable: Set<string>;
  pageImageCounts: number[];
  pageMaxImageCoverage: number[]; // fraction of page area covered by largest image (0..1+)
}

/**
 * Row-vector PDF affine matrix concatenation: `next = m × ctm`.
 * Applies `m` first (local coordinates), then `ctm` (outer coordinates).
 */
export function multiplyCtm(m: CtmMatrix, ctm: CtmMatrix): CtmMatrix {
  const [ma, mb, mc, md, me, mf] = m;
  const [ca, cb, cc, cd, ce, cf] = ctm;
  return [
    ma * ca + mb * cc,
    ma * cb + mb * cd,
    mc * ca + md * cc,
    mc * cb + md * cd,
    me * ca + mf * cc + ce,
    me * cb + mf * cd + cf,
  ];
}

export function isValidMatrix(m: unknown): m is CtmMatrix {
  if (!Array.isArray(m) || m.length !== 6) return false;
  for (let i = 0; i < 6; i++) {
    const v = m[i];
    if (typeof v !== 'number' || !Number.isFinite(v)) return false;
  }
  return true;
}

/**
 * Measures the drawn width and height (in PDF points) of the image unit square
 * `[0,0]..[1,1]` under `ctm` scaled by `userUnit`.
 */
export function measureUnitSquarePt(
  ctm: CtmMatrix,
  userUnit = 1,
): { widthPt: number; heightPt: number } {
  const u = Number.isFinite(userUnit) && userUnit > 0 ? userUnit : 1;
  const widthPt = Math.hypot(ctm[0], ctm[1]) * u;
  const heightPt = Math.hypot(ctm[2], ctm[3]) * u;
  return { widthPt, heightPt };
}

export function computeEffectiveDpi(
  pixelWidth: number,
  pixelHeight: number,
  widthPt: number,
  heightPt: number,
): { dpiX: number; dpiY: number; effectiveDpi: number } | null {
  if (
    !Number.isFinite(pixelWidth) ||
    !Number.isFinite(pixelHeight) ||
    pixelWidth <= 0 ||
    pixelHeight <= 0 ||
    !Number.isFinite(widthPt) ||
    !Number.isFinite(heightPt) ||
    widthPt <= 0.01 ||
    heightPt <= 0.01
  ) {
    return null;
  }
  const dpiX = pixelWidth / (widthPt / 72);
  const dpiY = pixelHeight / (heightPt / 72);
  // Use the coarser axis so asymmetric scaling never blurs either direction.
  return { dpiX, dpiY, effectiveDpi: Math.min(dpiX, dpiY) };
}

function recordPlacement(
  placements: ImagePlacement[],
  byKey: Map<string, AggregatedImagePlacement>,
  unmeasurable: Set<string>,
  p: ImagePlacement,
): void {
  placements.push(p);
  const existing = byKey.get(p.key);
  const area = p.widthPt * p.heightPt;
  if (!existing) {
    byKey.set(p.key, {
      key: p.key,
      placementCount: 1,
      maxWidthPt: p.widthPt,
      maxHeightPt: p.heightPt,
      maxAreaPt2: area,
      pixelWidth: p.pixelWidth,
      pixelHeight: p.pixelHeight,
      effectiveDpi: p.effectiveDpi,
      pageIndices: [p.pageIndex],
      unmeasurable: unmeasurable.has(p.key),
    });
    return;
  }

  existing.placementCount += 1;
  if (p.widthPt > existing.maxWidthPt) existing.maxWidthPt = p.widthPt;
  if (p.heightPt > existing.maxHeightPt) existing.maxHeightPt = p.heightPt;
  if (area > existing.maxAreaPt2) existing.maxAreaPt2 = area;
  if (p.pixelWidth !== undefined && existing.pixelWidth === undefined) {
    existing.pixelWidth = p.pixelWidth;
  }
  if (p.pixelHeight !== undefined && existing.pixelHeight === undefined) {
    existing.pixelHeight = p.pixelHeight;
  }
  // For shared images, minimum effective DPI (= largest drawn box) governs downsampling.
  if (p.effectiveDpi !== undefined) {
    existing.effectiveDpi =
      existing.effectiveDpi === undefined
        ? p.effectiveDpi
        : Math.min(existing.effectiveDpi, p.effectiveDpi);
  }
  if (!existing.pageIndices.includes(p.pageIndex)) {
    existing.pageIndices.push(p.pageIndex);
  }
  if (unmeasurable.has(p.key)) {
    existing.unmeasurable = true;
  }
}

export interface WalkOperatorListOptions {
  pageIndex?: number;
  maxFormDepth?: number;
  initialCtm?: CtmMatrix;
  unmeasurableKeys?: Iterable<string>;
}

/**
 * Walks a `pdfjs-dist` operator list (`page.getOperatorList()`) tracking `save`,
 * `restore`, `transform`, `paintFormXObjectBegin`/`End` (with depth guard), and
 * image paint ops scaled by `/UserUnit`.
 */
export function walkOperatorListCtm(
  ops: { fnArray: ArrayLike<number>; argsArray: ArrayLike<unknown> },
  userUnit = 1,
  opts: WalkOperatorListOptions = {},
): OperatorListWalkResult {
  const pageIndex = opts.pageIndex ?? 0;
  const maxDepth = opts.maxFormDepth ?? DEFAULT_MAX_FORM_DEPTH;
  const placements: ImagePlacement[] = [];
  const byKey = new Map<string, AggregatedImagePlacement>();
  const unmeasurable = new Set<string>(opts.unmeasurableKeys);
  let inlineImageCount = 0;
  let maxFormDepthReached = 0;

  let ctm: CtmMatrix = opts.initialCtm ? [...opts.initialCtm] : [...IDENTITY_CTM];
  const stack: CtmMatrix[] = [];
  let formDepth = 0;

  const pushPlacement = (
    key: string,
    localCtm: CtmMatrix,
    pixelW?: number,
    pixelH?: number,
  ): void => {
    const { widthPt, heightPt } = measureUnitSquarePt(localCtm, userUnit);
    if (!Number.isFinite(widthPt) || !Number.isFinite(heightPt) || widthPt <= 0.01 || heightPt <= 0.01) {
      unmeasurable.add(key);
      return;
    }
    const dpiInfo =
      pixelW !== undefined && pixelH !== undefined
        ? computeEffectiveDpi(pixelW, pixelH, widthPt, heightPt)
        : null;
    recordPlacement(placements, byKey, unmeasurable, {
      key,
      pageIndex,
      widthPt,
      heightPt,
      pixelWidth: pixelW,
      pixelHeight: pixelH,
      dpiX: dpiInfo?.dpiX,
      dpiY: dpiInfo?.dpiY,
      effectiveDpi: dpiInfo?.effectiveDpi,
      inFormDepth: formDepth,
    });
  };

  const count = Math.min(ops.fnArray.length, ops.argsArray.length);
  for (let i = 0; i < count; i++) {
    const fn = ops.fnArray[i];
    const args = ops.argsArray[i];

    switch (fn) {
      case PDFJS_OPS.save:
        stack.push([...ctm]);
        break;
      case PDFJS_OPS.restore:
        if (stack.length > 0) {
          ctm = stack.pop()!;
        }
        break;
      case PDFJS_OPS.transform:
        if (isValidMatrix(args)) {
          ctm = multiplyCtm(args, ctm);
        }
        break;
      case PDFJS_OPS.paintFormXObjectBegin: {
        stack.push([...ctm]);
        formDepth += 1;
        if (formDepth > maxFormDepthReached) maxFormDepthReached = formDepth;
        if (Array.isArray(args) && isValidMatrix(args[0])) {
          ctm = multiplyCtm(args[0], ctm);
        }
        break;
      }
      case PDFJS_OPS.paintFormXObjectEnd:
        if (stack.length > 0) {
          ctm = stack.pop()!;
        }
        if (formDepth > 0) formDepth -= 1;
        break;
      case PDFJS_OPS.paintImageXObject: {
        if (!Array.isArray(args) || typeof args[0] !== 'string') break;
        const objId = args[0];
        if (formDepth > maxDepth) {
          unmeasurable.add(objId);
          break;
        }
        const pw = typeof args[1] === 'number' && args[1] > 0 ? args[1] : undefined;
        const ph = typeof args[2] === 'number' && args[2] > 0 ? args[2] : undefined;
        pushPlacement(objId, ctm, pw, ph);
        break;
      }
      case PDFJS_OPS.paintImageMaskXObject: {
        if (!Array.isArray(args) || args.length === 0) break;
        const arg0 = args[0];
        if (typeof arg0 === 'string') {
          if (formDepth > maxDepth) {
            unmeasurable.add(arg0);
            break;
          }
          pushPlacement(arg0, ctm);
        } else if (arg0 && typeof arg0 === 'object') {
          const rec = arg0 as { objId?: unknown; width?: unknown; height?: unknown };
          const key = typeof rec.objId === 'string' ? rec.objId : `mask_${i}`;
          if (formDepth > maxDepth) {
            unmeasurable.add(key);
            break;
          }
          const pw = typeof rec.width === 'number' && rec.width > 0 ? rec.width : undefined;
          const ph = typeof rec.height === 'number' && rec.height > 0 ? rec.height : undefined;
          pushPlacement(key, ctm, pw, ph);
        }
        break;
      }
      case PDFJS_OPS.paintInlineImageXObject:
      case PDFJS_OPS.paintInlineImageXObjectGroup:
        inlineImageCount += 1;
        break;
      case PDFJS_OPS.paintImageXObjectRepeat:
      case PDFJS_OPS.paintImageMaskXObjectRepeat: {
        if (!Array.isArray(args) || typeof args[0] !== 'string') break;
        const objId = args[0];
        if (formDepth > maxDepth) {
          unmeasurable.add(objId);
          break;
        }
        const scaleX = typeof args[1] === 'number' ? args[1] : 1;
        const scaleY = typeof args[2] === 'number' ? args[2] : 1;
        const positions = args[3];
        if (Array.isArray(positions) && positions.length >= 2) {
          for (let p = 0; p + 1 < positions.length; p += 2) {
            const x = positions[p];
            const y = positions[p + 1];
            if (typeof x !== 'number' || typeof y !== 'number') continue;
            const local = multiplyCtm([scaleX, 0, 0, scaleY, x, y], ctm);
            pushPlacement(objId, local);
          }
        } else {
          const local = multiplyCtm([scaleX, 0, 0, scaleY, 0, 0], ctm);
          pushPlacement(objId, local);
        }
        break;
      }
      default:
        break;
    }
  }

  for (const key of unmeasurable) {
    const agg = byKey.get(key);
    if (agg) agg.unmeasurable = true;
  }

  return {
    placements,
    byKey,
    unmeasurable,
    inlineImageCount,
    maxFormDepthReached,
  };
}

// ============================================================================
// Pure PDF content-stream + Form XObject CTM walker (maps to exact PDFRef keys)
// ============================================================================

type ContentToken =
  | { kind: 'num'; value: number }
  | { kind: 'name'; value: string }
  | { kind: 'op'; value: string };

function isTokenWs(b: number): boolean {
  return b === 0x20 || b === 0x0a || b === 0x0d || b === 0x09 || b === 0x0c || b === 0x00;
}

function isTokenDelim(b: number): boolean {
  return (
    isTokenWs(b) ||
    b === 0x28 ||
    b === 0x29 ||
    b === 0x3c ||
    b === 0x3e ||
    b === 0x5b ||
    b === 0x5d ||
    b === 0x7b ||
    b === 0x7d ||
    b === 0x2f ||
    b === 0x25
  );
}

function skipInlineImage(bytes: Uint8Array, start: number): number {
  // Scan past `ID` whitespace, then binary payload until whitespace + `EI` + delimiter/EOF.
  const len = bytes.length;
  let pos = start;
  while (pos + 1 < len) {
    if (bytes[pos] === 0x49 && bytes[pos + 1] === 0x44 && (pos + 2 >= len || isTokenWs(bytes[pos + 2]!))) {
      pos += 2;
      if (pos < len && isTokenWs(bytes[pos]!)) pos += 1;
      break;
    }
    pos++;
  }
  while (pos + 2 <= len) {
    if (
      bytes[pos] === 0x45 &&
      bytes[pos + 1] === 0x49 &&
      (pos === 0 || isTokenWs(bytes[pos - 1]!)) &&
      (pos + 2 >= len || isTokenDelim(bytes[pos + 2]!))
    ) {
      return pos + 2;
    }
    pos++;
  }
  return len;
}

function tokenizeContentStream(bytes: Uint8Array): ContentToken[] {
  const tokens: ContentToken[] = [];
  const len = bytes.length;
  let pos = 0;

  while (pos < len) {
    const b = bytes[pos]!;
    if (isTokenWs(b)) {
      pos++;
      continue;
    }
    if (b === 0x25) {
      // Comment
      while (pos < len && bytes[pos] !== 0x0a && bytes[pos] !== 0x0d) pos++;
      continue;
    }
    if (b === 0x28) {
      // Literal string `(...)`
      let depth = 1;
      pos++;
      while (pos < len && depth > 0) {
        const sb = bytes[pos]!;
        if (sb === 0x5c) {
          pos += 2;
          continue;
        }
        if (sb === 0x28) depth++;
        else if (sb === 0x29) depth--;
        pos++;
      }
      continue;
    }
    if (b === 0x3c) {
      if (bytes[pos + 1] === 0x3c) {
        // Dict `<< ... >>`
        let depth = 1;
        pos += 2;
        while (pos < len && depth > 0) {
          if (bytes[pos] === 0x3c && bytes[pos + 1] === 0x3c) {
            depth++;
            pos += 2;
          } else if (bytes[pos] === 0x3e && bytes[pos + 1] === 0x3e) {
            depth--;
            pos += 2;
          } else {
            pos++;
          }
        }
      } else {
        // Hex string `<...>`
        pos++;
        while (pos < len && bytes[pos] !== 0x3e) pos++;
        if (pos < len) pos++;
      }
      continue;
    }
    if (b === 0x5b || b === 0x5d) {
      pos++;
      continue;
    }
    if (b === 0x2f) {
      // Name `/Foo`
      pos++;
      let name = '';
      while (pos < len && !isTokenDelim(bytes[pos]!)) {
        name += String.fromCharCode(bytes[pos]!);
        pos++;
      }
      tokens.push({ kind: 'name', value: name });
      continue;
    }

    // Number or operator word.
    const wordStart = pos;
    while (pos < len && !isTokenDelim(bytes[pos]!)) pos++;
    if (pos === wordStart) {
      pos++;
      continue;
    }
    let word = '';
    for (let i = wordStart; i < pos; i++) {
      word += String.fromCharCode(bytes[i]!);
    }

    if (word === 'BI') {
      pos = skipInlineImage(bytes, pos);
      continue;
    }

    const num = Number(word);
    if (word.length > 0 && /^[-+]?(?:\d+\.?\d*|\.\d+)$/.test(word) && Number.isFinite(num)) {
      tokens.push({ kind: 'num', value: num });
    } else {
      tokens.push({ kind: 'op', value: word });
    }
  }

  return tokens;
}

function decodeStreamBytes(obj: unknown): Uint8Array | null {
  if (obj instanceof PDFRawStream) {
    try {
      return decodePDFRawStream(obj).decode();
    } catch {
      return obj.contents;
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

function readMatrixFromDict(dict: PDFDict, key: string, doc: PDFDocument): CtmMatrix | null {
  const arr = doc.context.lookupMaybe(dict.get(PDFName.of(key)), PDFArray);
  if (!arr || arr.size() !== 6) return null;
  const nums: number[] = [];
  for (let i = 0; i < 6; i++) {
    const n = doc.context.lookupMaybe(arr.get(i), PDFNumber);
    if (!n) return null;
    nums.push(n.asNumber());
  }
  return isValidMatrix(nums) ? nums : null;
}

function readNumberFromDict(dict: PDFDict, key: string, doc: PDFDocument): number | undefined {
  const n = doc.context.lookupMaybe(dict.get(PDFName.of(key)), PDFNumber);
  return n ? n.asNumber() : undefined;
}

function readPageContentBytes(pageDict: PDFDict, doc: PDFDocument): Uint8Array {
  const contentsRaw = pageDict.get(PDFName.of('Contents'));
  if (!contentsRaw) return new Uint8Array(0);
  const resolved = doc.context.lookup(contentsRaw);
  const chunks: Uint8Array[] = [];
  if (resolved instanceof PDFArray) {
    for (let i = 0; i < resolved.size(); i++) {
      const part = doc.context.lookup(resolved.get(i));
      const decoded = decodeStreamBytes(part);
      if (decoded && decoded.byteLength > 0) chunks.push(decoded);
    }
  } else {
    const decoded = decodeStreamBytes(resolved);
    if (decoded && decoded.byteLength > 0) chunks.push(decoded);
  }
  if (chunks.length === 0) return new Uint8Array(0);
  if (chunks.length === 1) return chunks[0]!;
  let total = 0;
  for (const c of chunks) total += c.byteLength + 1;
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.byteLength;
    out[off++] = 0x0a;
  }
  return out;
}

function collectPatternUnmeasurableImages(
  resources: PDFDict | undefined,
  doc: PDFDocument,
  unmeasurable: Set<string>,
  visitedPatterns: Set<string>,
  depth: number,
): void {
  if (!resources || depth > DEFAULT_MAX_FORM_DEPTH) return;
  const patternsDict = doc.context.lookupMaybe(resources.get(PDFName.of('Pattern')), PDFDict);
  if (!patternsDict) return;

  for (const key of patternsDict.keys()) {
    const patVal = patternsDict.get(key);
    const patKey = patVal instanceof PDFRef ? patVal.toString() : `pat_${key.decodeText()}`;
    if (visitedPatterns.has(patKey)) continue;
    visitedPatterns.add(patKey);

    const patObj = doc.context.lookup(patVal);
    if (!(patObj instanceof PDFRawStream)) continue;
    const patResources = doc.context.lookupMaybe(patObj.dict.get(PDFName.of('Resources')), PDFDict);
    if (!patResources) continue;
    const xobjs = doc.context.lookupMaybe(patResources.get(PDFName.of('XObject')), PDFDict);
    if (xobjs) {
      for (const xKey of xobjs.keys()) {
        const xVal = xobjs.get(xKey);
        if (xVal instanceof PDFRef) {
          const xObj = doc.context.lookup(xVal);
          if (xObj instanceof PDFRawStream) {
            const subtype = xObj.dict.get(PDFName.of('Subtype'));
            if (subtype instanceof PDFName && subtype.decodeText() === 'Image') {
              unmeasurable.add(xVal.toString());
            } else if (subtype instanceof PDFName && subtype.decodeText() === 'Form') {
              const subRes = doc.context.lookupMaybe(xObj.dict.get(PDFName.of('Resources')), PDFDict);
              collectPatternUnmeasurableImages(subRes, doc, unmeasurable, visitedPatterns, depth + 1);
            }
          }
        }
      }
    }
    collectPatternUnmeasurableImages(patResources, doc, unmeasurable, visitedPatterns, depth + 1);
  }
}

function resolveInheritedPageEntry(pageDict: PDFDict, key: string, doc: PDFDocument): unknown {
  let curr: PDFDict | undefined = pageDict;
  let guard = 0;
  while (curr && guard < 32) {
    const val = curr.get(PDFName.of(key));
    if (val !== undefined) return val;
    curr = doc.context.lookupMaybe(curr.get(PDFName.of('Parent')), PDFDict);
    guard++;
  }
  return undefined;
}

/**
 * Walks all pages and nested Form XObjects in a `@cantoo/pdf-lib` document,
 * resolving exact `PDFRef.toString()` keys, `/Matrix`, `q`/`Q`/`cm`/`Do`,
 * `/UserUnit`, cycle guard (`maxDepth = 16`), and tiling-pattern images marked
 * `unmeasurable`.
 */
export function collectDocumentImagePlacements(
  doc: PDFDocument,
  opts: { maxFormDepth?: number } = {},
): DocumentCtmReport {
  const maxDepth = opts.maxFormDepth ?? DEFAULT_MAX_FORM_DEPTH;
  const placements: ImagePlacement[] = [];
  const byKey = new Map<string, AggregatedImagePlacement>();
  const unmeasurable = new Set<string>();
  const visitedPatterns = new Set<string>();
  const pages = doc.getPages();
  const pageImageCounts: number[] = [];
  const pageMaxImageCoverage: number[] = [];

  for (let pageIndex = 0; pageIndex < pages.length; pageIndex++) {
    const page = pages[pageIndex]!;
    const pageDict = page.node;
    const rawUserUnit = readNumberFromDict(pageDict, 'UserUnit', doc);
    const userUnit = rawUserUnit && rawUserUnit > 0 ? rawUserUnit : 1;

    const { width: pageW, height: pageH } = page.getSize();
    const pageArea = Math.max(1, pageW * userUnit * (pageH * userUnit));

    const resourcesObj = resolveInheritedPageEntry(pageDict, 'Resources', doc);
    const resources = doc.context.lookupMaybe(
      resourcesObj as Parameters<typeof doc.context.lookupMaybe>[0],
      PDFDict,
    );
    collectPatternUnmeasurableImages(resources, doc, unmeasurable, visitedPatterns, 0);

    let pageImages = 0;
    let maxCoverage = 0;

    const walkStream = (
      streamBytes: Uint8Array,
      resDict: PDFDict | undefined,
      initialCtm: CtmMatrix,
      formDepth: number,
      activeRefs: Set<string>,
    ): void => {
      if (formDepth > maxDepth || !resDict) return;
      const xobjs = doc.context.lookupMaybe(resDict.get(PDFName.of('XObject')), PDFDict);
      const tokens = tokenizeContentStream(streamBytes);

      let ctm: CtmMatrix = [...initialCtm];
      const ctmStack: CtmMatrix[] = [];
      let operands: ContentToken[] = [];

      for (const tok of tokens) {
        if (tok.kind !== 'op') {
          operands.push(tok);
          continue;
        }
        const op = tok.value;
        if (op === 'q') {
          ctmStack.push([...ctm]);
        } else if (op === 'Q') {
          if (ctmStack.length > 0) ctm = ctmStack.pop()!;
        } else if (op === 'cm') {
          if (operands.length >= 6) {
            const tail = operands.slice(-6);
            if (tail.every((t) => t.kind === 'num')) {
              const m = tail.map((t) => (t as { kind: 'num'; value: number }).value) as CtmMatrix;
              if (isValidMatrix(m)) {
                ctm = multiplyCtm(m, ctm);
              }
            }
          }
        } else if (op === 'Do' && xobjs && operands.length >= 1) {
          const last = operands[operands.length - 1]!;
          if (last.kind === 'name') {
            const xVal = xobjs.get(PDFName.of(last.value));
            const xKey = xVal instanceof PDFRef ? xVal.toString() : `inline_${pageIndex}_${last.value}`;
            const xObj = doc.context.lookup(xVal);
            if (xObj instanceof PDFRawStream) {
              const subtype = xObj.dict.get(PDFName.of('Subtype'));
              const subtypeName = subtype instanceof PDFName ? subtype.decodeText() : '';
              if (subtypeName === 'Image') {
                pageImages += 1;
                const { widthPt, heightPt } = measureUnitSquarePt(ctm, userUnit);
                if (widthPt <= 0.01 || heightPt <= 0.01 || !Number.isFinite(widthPt) || !Number.isFinite(heightPt)) {
                  unmeasurable.add(xKey);
                } else {
                  const coverage = (widthPt * heightPt) / pageArea;
                  if (coverage > maxCoverage) maxCoverage = coverage;
                  const pw = readNumberFromDict(xObj.dict, 'Width', doc);
                  const ph = readNumberFromDict(xObj.dict, 'Height', doc);
                  const dpiInfo =
                    pw !== undefined && ph !== undefined
                      ? computeEffectiveDpi(pw, ph, widthPt, heightPt)
                      : null;
                  recordPlacement(placements, byKey, unmeasurable, {
                    key: xKey,
                    pageIndex,
                    widthPt,
                    heightPt,
                    pixelWidth: pw,
                    pixelHeight: ph,
                    dpiX: dpiInfo?.dpiX,
                    dpiY: dpiInfo?.dpiY,
                    effectiveDpi: dpiInfo?.effectiveDpi,
                    inFormDepth: formDepth,
                  });
                }
              } else if (subtypeName === 'Form') {
                // Cycle guard & depth guard.
                if (activeRefs.has(xKey) || formDepth + 1 > maxDepth) {
                  // Mark any images directly inside this form unmeasurable so we never downsample blindly.
                  const formRes = doc.context.lookupMaybe(xObj.dict.get(PDFName.of('Resources')), PDFDict);
                  const formXobjs = formRes
                    ? doc.context.lookupMaybe(formRes.get(PDFName.of('XObject')), PDFDict)
                    : undefined;
                  if (formXobjs) {
                    for (const fk of formXobjs.keys()) {
                      const fv = formXobjs.get(fk);
                      if (fv instanceof PDFRef) unmeasurable.add(fv.toString());
                    }
                  }
                } else {
                  const formMatrix = readMatrixFromDict(xObj.dict, 'Matrix', doc) ?? IDENTITY_CTM;
                  const nextCtm = multiplyCtm(formMatrix, ctm);
                  const formRes =
                    doc.context.lookupMaybe(xObj.dict.get(PDFName.of('Resources')), PDFDict) ?? resDict;
                  collectPatternUnmeasurableImages(formRes, doc, unmeasurable, visitedPatterns, formDepth + 1);
                  const decoded = decodeStreamBytes(xObj);
                  if (decoded && decoded.byteLength > 0) {
                    activeRefs.add(xKey);
                    walkStream(decoded, formRes, nextCtm, formDepth + 1, activeRefs);
                    activeRefs.delete(xKey);
                  }
                }
              }
            }
          }
        }
        operands = [];
      }
    };

    const contentBytes = readPageContentBytes(pageDict, doc);
    if (contentBytes.byteLength > 0 && resources) {
      walkStream(contentBytes, resources, IDENTITY_CTM, 0, new Set<string>());
    }
    pageImageCounts.push(pageImages);
    pageMaxImageCoverage.push(maxCoverage);
  }

  for (const key of unmeasurable) {
    const agg = byKey.get(key);
    if (agg) agg.unmeasurable = true;
  }

  return {
    placements,
    byKey,
    unmeasurable,
    pageImageCounts,
    pageMaxImageCoverage,
  };
}
