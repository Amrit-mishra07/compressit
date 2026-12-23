import type { PdfDiagnostic } from '../types/pdf';

export interface XrefRecoverResult {
  bytes: Uint8Array;
  recovered: boolean;
  objectCount: number;
  warnings: PdfDiagnostic[];
}

export interface XrefRecoverOptions {
  force?: boolean;
}

interface ScannedObject {
  objNum: number;
  genNum: number;
  startOffset: number;
  bodyStart: number;
  bodyEnd: number;
  isXrefStream: boolean;
}

interface TrailerRefs {
  root?: string;
  info?: string;
  encrypt?: string;
  id?: string;
}

const MAX_HEADER_SEARCH = 1024;
const MAX_XREF_CHAIN_DEPTH = 32;
const MAX_XREF_ENTRY_CHECKS = 4096;
const MAX_XREF_SUBSECTION_COUNT = 1_000_000;
const OBJ_HEADER_RE = /(?:^|[\r\n\t \f\0])(\d+)\s+(\d+)\s+obj(?=\s|<<|\[|\(|\/|%|$)/g;
const ENDSTREAM_BYTES = [0x65, 0x6e, 0x64, 0x73, 0x74, 0x72, 0x65, 0x61, 0x6d]; // "endstream"
const ENDOBJ_BYTES = [0x65, 0x6e, 0x64, 0x6f, 0x62, 0x6a]; // "endobj"
const STREAM_BYTES = [0x73, 0x74, 0x72, 0x65, 0x61, 0x6d]; // "stream"

function decodeLatin1(bytes: Uint8Array, start = 0, end = bytes.length): string {
  const chunkSize = 0x8000;
  let out = '';
  for (let i = start; i < end; i += chunkSize) {
    const sliceEnd = Math.min(end, i + chunkSize);
    out += String.fromCharCode(...bytes.subarray(i, sliceEnd));
  }
  return out;
}

function encodeAscii(str: string): Uint8Array {
  const out = new Uint8Array(str.length);
  for (let i = 0; i < str.length; i++) {
    out[i] = str.charCodeAt(i) & 0xff;
  }
  return out;
}

function findBytes(
  haystack: Uint8Array,
  needle: readonly number[],
  from: number,
  limit = haystack.length,
): number {
  const end = Math.min(limit, haystack.length) - needle.length;
  const first = needle[0]!;
  for (let i = Math.max(0, from); i <= end; i++) {
    if (haystack[i] !== first) continue;
    let matched = true;
    for (let j = 1; j < needle.length; j++) {
      if (haystack[i + j] !== needle[j]) {
        matched = false;
        break;
      }
    }
    if (matched) return i;
  }
  return -1;
}

function isWhitespace(b: number): boolean {
  return b === 0x20 || b === 0x0a || b === 0x0d || b === 0x09 || b === 0x0c || b === 0x00;
}

function isDelimiterOrWs(b: number): boolean {
  return (
    isWhitespace(b) ||
    b === 0x28 || // (
    b === 0x29 || // )
    b === 0x3c || // <
    b === 0x3e || // >
    b === 0x5b || // [
    b === 0x5d || // ]
    b === 0x7b || // {
    b === 0x7d || // }
    b === 0x2f || // /
    b === 0x25 // %
  );
}

function findPdfHeaderOffset(bytes: Uint8Array): number {
  const limit = Math.min(bytes.length - 5, MAX_HEADER_SEARCH);
  for (let i = 0; i <= limit; i++) {
    if (
      bytes[i] === 0x25 && // %
      bytes[i + 1] === 0x50 && // P
      bytes[i + 2] === 0x44 && // D
      bytes[i + 3] === 0x46 && // F
      bytes[i + 4] === 0x2d // -
    ) {
      return i;
    }
  }
  return -1;
}

function skipWsAndComments(bytes: Uint8Array, start: number, end = bytes.length): number {
  let pos = start;
  while (pos < end) {
    const b = bytes[pos]!;
    if (isWhitespace(b)) {
      pos++;
      continue;
    }
    if (b === 0x25) {
      while (pos < end && bytes[pos] !== 0x0a && bytes[pos] !== 0x0d) pos++;
      continue;
    }
    break;
  }
  return pos;
}

function parseAsciiUint(
  bytes: Uint8Array,
  start: number,
  end = bytes.length,
): { value: number; nextPos: number } | null {
  let pos = start;
  if (pos >= end) return null;
  const first = bytes[pos]!;
  if (first < 0x30 || first > 0x39) return null;

  let value = 0;
  while (pos < end) {
    const b = bytes[pos]!;
    if (b < 0x30 || b > 0x39) break;
    value = value * 10 + (b - 0x30);
    if (!Number.isSafeInteger(value)) return null;
    pos++;
  }
  return { value, nextPos: pos };
}

function matchKeywordAt(
  bytes: Uint8Array,
  pos: number,
  keyword: string,
  allowAngleAfter = false,
): boolean {
  const end = pos + keyword.length;
  if (end > bytes.length) return false;
  for (let i = 0; i < keyword.length; i++) {
    if (bytes[pos + i] !== keyword.charCodeAt(i)) return false;
  }
  if (end === bytes.length) return true;
  const next = bytes[end]!;
  return isWhitespace(next) || (allowAngleAfter && next === 0x3c);
}

function matchesObjHeaderAt(
  bytes: Uint8Array,
  offset: number,
  expectedObjNum: number,
  expectedGenNum: number,
): boolean {
  if (!Number.isInteger(offset) || offset < 0 || offset >= bytes.length) return false;
  let pos = skipWsAndComments(bytes, offset, bytes.length);

  const objParsed = parseAsciiUint(bytes, pos, bytes.length);
  if (!objParsed || objParsed.value !== expectedObjNum) return false;
  pos = objParsed.nextPos;
  if (pos >= bytes.length || !isWhitespace(bytes[pos]!)) return false;
  pos = skipWsAndComments(bytes, pos, bytes.length);

  const genParsed = parseAsciiUint(bytes, pos, bytes.length);
  if (!genParsed || genParsed.value !== expectedGenNum) return false;
  pos = genParsed.nextPos;
  if (pos >= bytes.length || !isWhitespace(bytes[pos]!)) return false;
  pos = skipWsAndComments(bytes, pos, bytes.length);

  if (
    pos + 3 > bytes.length ||
    bytes[pos] !== 0x6f || // o
    bytes[pos + 1] !== 0x62 || // b
    bytes[pos + 2] !== 0x6a // j
  ) {
    return false;
  }
  const afterObj = pos + 3;
  return afterObj === bytes.length || isDelimiterOrWs(bytes[afterObj]!);
}

function isXrefStreamAt(bytes: Uint8Array, offset: number): { valid: boolean; hasRoot: boolean } {
  const head = decodeLatin1(bytes, offset, Math.min(bytes.length, offset + 64));
  if (!/^\d+\s+\d+\s+obj(?:\s|<<|\/)/.test(head)) {
    return { valid: false, hasRoot: false };
  }
  const objHead = decodeLatin1(bytes, offset, Math.min(bytes.length, offset + 512));
  const valid = /\/Type\s*\/XRef(?![A-Za-z0-9])/.test(objHead);
  const hasRoot = valid && /\/Root\s+\d+\s+\d+\s+R/.test(objHead);
  return { valid, hasRoot };
}

function isValidXrefChainAt(bytes: Uint8Array, startOffset: number): boolean {
  const visited = new Set<number>();
  let nextOffset: number | null = startOffset;
  let depth = 0;
  let checkedInUse = 0;
  let hasRoot = false;

  while (nextOffset !== null) {
    if (depth++ >= MAX_XREF_CHAIN_DEPTH) return false;
    if (!Number.isInteger(nextOffset) || nextOffset < 0 || nextOffset >= bytes.length) {
      return false;
    }
    if (visited.has(nextOffset)) return false;
    visited.add(nextOffset);

    let pos = skipWsAndComments(bytes, nextOffset, bytes.length);
    if (pos >= bytes.length) return false;

    if (!matchKeywordAt(bytes, pos, 'xref', false)) {
      if (depth > 1) {
        const streamCheck = isXrefStreamAt(bytes, pos);
        if (streamCheck.valid) {
          return hasRoot || streamCheck.hasRoot;
        }
      }
      return false;
    }

    pos = skipWsAndComments(bytes, pos + 4, bytes.length);
    let subsections = 0;

    while (pos < bytes.length) {
      pos = skipWsAndComments(bytes, pos, bytes.length);
      if (matchKeywordAt(bytes, pos, 'trailer', true)) break;

      const firstObjParsed = parseAsciiUint(bytes, pos, bytes.length);
      if (!firstObjParsed) return false;
      pos = firstObjParsed.nextPos;
      if (pos >= bytes.length || !isWhitespace(bytes[pos]!)) return false;
      pos = skipWsAndComments(bytes, pos, bytes.length);

      const countParsed = parseAsciiUint(bytes, pos, bytes.length);
      if (!countParsed || countParsed.value > MAX_XREF_SUBSECTION_COUNT) return false;
      pos = countParsed.nextPos;

      subsections++;
      const firstObj = firstObjParsed.value;
      const count = countParsed.value;

      for (let i = 0; i < count; i++) {
        pos = skipWsAndComments(bytes, pos, bytes.length);
        const offsetParsed = parseAsciiUint(bytes, pos, bytes.length);
        if (!offsetParsed) return false;
        pos = offsetParsed.nextPos;
        if (pos >= bytes.length || !isWhitespace(bytes[pos]!)) return false;
        pos = skipWsAndComments(bytes, pos, bytes.length);

        const genParsed = parseAsciiUint(bytes, pos, bytes.length);
        if (!genParsed) return false;
        pos = genParsed.nextPos;
        if (pos >= bytes.length || !isWhitespace(bytes[pos]!)) return false;
        pos = skipWsAndComments(bytes, pos, bytes.length);

        if (pos >= bytes.length) return false;
        const flag = bytes[pos]!;
        if (flag !== 0x6e && flag !== 0x66) return false;
        pos++;
        if (pos < bytes.length && !isWhitespace(bytes[pos]!)) return false;

        if (flag === 0x6e) {
          if (offsetParsed.value < 0 || offsetParsed.value >= bytes.length) return false;
          if (checkedInUse < MAX_XREF_ENTRY_CHECKS) {
            checkedInUse++;
            if (!matchesObjHeaderAt(bytes, offsetParsed.value, firstObj + i, genParsed.value)) {
              return false;
            }
          }
        }
      }
    }

    if (!matchKeywordAt(bytes, pos, 'trailer', true)) return false;
    pos = skipWsAndComments(bytes, pos + 7, bytes.length);
    if (pos + 1 >= bytes.length || bytes[pos] !== 0x3c || bytes[pos + 1] !== 0x3c) {
      return false;
    }

    const dictEnd = skipPdfStringAndComments(bytes, pos, bytes.length);
    const trailerText = decodeLatin1(bytes, pos, Math.min(bytes.length, dictEnd));
    if (/\/Root\s+\d+\s+\d+\s+R/.test(trailerText)) {
      hasRoot = true;
    }

    const prevMatch = /\/Prev\s+(\d+)/.exec(trailerText);
    if (subsections === 0 && !prevMatch) return false;
    nextOffset = prevMatch ? Number(prevMatch[1]) : null;
  }

  return hasRoot;
}

/**
 * Fast structural heuristic checking whether a PDF has an obvious xref, trailer,
 * header-offset, invalid xref entry offset, or EOF defect requiring recovery.
 */
export function needsXrefRecovery(bytes: Uint8Array): boolean {
  if (bytes.length < 32) return true;
  const headerOffset = findPdfHeaderOffset(bytes);
  if (headerOffset !== 0) return true;

  const tailStart = Math.max(0, bytes.length - 2048);
  const tail = decodeLatin1(bytes, tailStart, bytes.length);
  if (!tail.includes('%%EOF')) return true;

  const startXrefMatch = /startxref\s+(\d+)/g;
  let lastOffset = -1;
  let m: RegExpExecArray | null;
  while ((m = startXrefMatch.exec(tail)) !== null) {
    lastOffset = Number(m[1]);
  }
  if (!Number.isInteger(lastOffset) || lastOffset < 0 || lastOffset >= bytes.length) {
    return true;
  }

  // Skip leading whitespace and comments at `startxref` target.
  const pos = skipWsAndComments(bytes, lastOffset, bytes.length);
  if (pos >= bytes.length) return true;

  if (matchKeywordAt(bytes, pos, 'xref', false)) {
    return !isValidXrefChainAt(bytes, pos);
  }
  // XRef stream starts with `<num> <gen> obj`.
  const streamCheck = isXrefStreamAt(bytes, pos);
  if (streamCheck.valid) return false;
  return true;
}

function skipPdfStringAndComments(bytes: Uint8Array, start: number, end: number): number {
  let pos = start;
  let dictDepth = 0;
  while (pos < end) {
    const b = bytes[pos]!;
    if (b === 0x25) {
      // Comment until EOL
      while (pos < end && bytes[pos] !== 0x0a && bytes[pos] !== 0x0d) pos++;
      continue;
    }
    if (b === 0x28) {
      // Literal string with nested parens and escapes
      let depth = 1;
      pos++;
      while (pos < end && depth > 0) {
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
    if (b === 0x3c && bytes[pos + 1] === 0x3c) {
      dictDepth++;
      pos += 2;
      continue;
    }
    if (b === 0x3e && bytes[pos + 1] === 0x3e) {
      if (dictDepth > 0) dictDepth--;
      pos += 2;
      if (dictDepth === 0) return pos;
      continue;
    }
    if (dictDepth === 0 && b === 0x73) {
      // Potential `stream` keyword right after direct object dict.
      break;
    }
    if (dictDepth === 0 && b === 0x65) {
      break;
    }
    pos++;
  }
  return pos;
}

function parseDirectLength(dictText: string): number | null {
  const m = /\/Length\s+(\d+)(?!\s+\d+\s+R)/.exec(dictText);
  if (!m) return null;
  const val = Number(m[1]);
  return Number.isInteger(val) && val >= 0 ? val : null;
}

function findObjectEnd(bytes: Uint8Array, bodyStart: number): { bodyEnd: number; nextPos: number } {
  const len = bytes.length;
  let pos = bodyStart;
  while (pos < len && isWhitespace(bytes[pos]!)) pos++;

  const isDictStart = pos + 1 < len && bytes[pos] === 0x3c && bytes[pos + 1] === 0x3c;
  if (isDictStart) {
    const dictEnd = skipPdfStringAndComments(bytes, pos, len);
    const dictText = decodeLatin1(bytes, pos, Math.min(len, dictEnd));
    let afterDict = dictEnd;
    while (afterDict < len && isWhitespace(bytes[afterDict]!)) afterDict++;

    // Check for `stream` keyword immediately following dictionary.
    if (
      afterDict + 6 <= len &&
      bytes[afterDict] === STREAM_BYTES[0] &&
      bytes[afterDict + 1] === STREAM_BYTES[1] &&
      bytes[afterDict + 2] === STREAM_BYTES[2] &&
      bytes[afterDict + 3] === STREAM_BYTES[3] &&
      bytes[afterDict + 4] === STREAM_BYTES[4] &&
      bytes[afterDict + 5] === STREAM_BYTES[5] &&
      (afterDict + 6 === len || bytes[afterDict + 6] === 0x0a || bytes[afterDict + 6] === 0x0d)
    ) {
      let dataStart = afterDict + 6;
      if (bytes[dataStart] === 0x0d && bytes[dataStart + 1] === 0x0a) dataStart += 2;
      else if (bytes[dataStart] === 0x0a || bytes[dataStart] === 0x0d) dataStart += 1;

      const directLen = parseDirectLength(dictText);
      let endStreamPos = -1;

      if (directLen !== null && dataStart + directLen <= len) {
        let probe = dataStart + directLen;
        if (bytes[probe] === 0x0d && bytes[probe + 1] === 0x0a) probe += 2;
        else if (bytes[probe] === 0x0a || bytes[probe] === 0x0d) probe += 1;
        if (findBytes(bytes, ENDSTREAM_BYTES, probe, probe + 9) === probe) {
          endStreamPos = probe;
        }
      }

      if (endStreamPos === -1) {
        endStreamPos = findBytes(bytes, ENDSTREAM_BYTES, dataStart);
      }

      if (endStreamPos !== -1) {
        let searchEndObj = endStreamPos + ENDSTREAM_BYTES.length;
        while (searchEndObj < len && isWhitespace(bytes[searchEndObj]!)) searchEndObj++;
        if (findBytes(bytes, ENDOBJ_BYTES, searchEndObj, searchEndObj + 6) === searchEndObj) {
          return { bodyEnd: searchEndObj, nextPos: searchEndObj + ENDOBJ_BYTES.length };
        }
        const nextEndObj = findBytes(bytes, ENDOBJ_BYTES, searchEndObj, Math.min(len, searchEndObj + 64));
        if (nextEndObj !== -1) {
          return { bodyEnd: nextEndObj, nextPos: nextEndObj + ENDOBJ_BYTES.length };
        }
        return { bodyEnd: endStreamPos + ENDSTREAM_BYTES.length, nextPos: endStreamPos + ENDSTREAM_BYTES.length };
      }

      // Truncated stream with missing `endstream`.
      return { bodyEnd: len, nextPos: len };
    }

    // Non-stream dictionary object: search `endobj` from afterDict.
    const endObjPos = findBytes(bytes, ENDOBJ_BYTES, afterDict);
    if (endObjPos !== -1) {
      return { bodyEnd: endObjPos, nextPos: endObjPos + ENDOBJ_BYTES.length };
    }
    return { bodyEnd: len, nextPos: len };
  }

  // Non-dict indirect object (array, number, name, string, etc.).
  const endObjPos = findBytes(bytes, ENDOBJ_BYTES, pos);
  if (endObjPos !== -1) {
    return { bodyEnd: endObjPos, nextPos: endObjPos + ENDOBJ_BYTES.length };
  }
  return { bodyEnd: len, nextPos: len };
}

function scanObjects(bytes: Uint8Array, startOffset: number): Map<number, ScannedObject> {
  const objects = new Map<number, ScannedObject>();
  const len = bytes.length;
  let pos = Math.max(0, startOffset);

  // Use a local regex search bounded to the latin-1 string, skipping stream bodies
  // so literals like `1 0 obj` inside binary streams never corrupt the map.
  const fullText = decodeLatin1(bytes, 0, len);

  while (pos < len) {
    OBJ_HEADER_RE.lastIndex = pos;
    const match = OBJ_HEADER_RE.exec(fullText);
    if (!match) break;

    const matchStr = match[0];
    const objNumStr = match[1]!;
    const genNumStr = match[2]!;
    const leadOffset = matchStr.search(/\d/);
    const objStart = match.index + (leadOffset > 0 ? leadOffset : 0);
    const bodyStart = match.index + matchStr.length;

    const objNum = Number(objNumStr);
    const genNum = Number(genNumStr);
    if (!Number.isInteger(objNum) || objNum <= 0 || !Number.isInteger(genNum) || genNum < 0) {
      pos = bodyStart;
      continue;
    }

    // Ensure token after `obj` is valid delimiter/whitespace or end of buffer.
    if (bodyStart < len && !isDelimiterOrWs(bytes[bodyStart]!)) {
      pos = bodyStart;
      continue;
    }

    const { bodyEnd, nextPos } = findObjectEnd(bytes, bodyStart);
    const peekEnd = Math.min(bodyEnd, bodyStart + 512);
    const headText = fullText.slice(bodyStart, peekEnd);
    const isXrefStream = /\/Type\s*\/XRef(?![A-Za-z0-9])/.test(headText);

    const existing = objects.get(objNum);
    if (
      !existing ||
      genNum > existing.genNum ||
      (genNum === existing.genNum && objStart >= existing.startOffset)
    ) {
      // Only overwrite if non-empty body (guard against dangling truncated tail stub).
      const trimmedLen = bodyEnd - bodyStart;
      if (trimmedLen > 0) {
        objects.set(objNum, {
          objNum,
          genNum,
          startOffset: objStart,
          bodyStart,
          bodyEnd,
          isXrefStream,
        });
      }
    }

    pos = Math.max(nextPos, bodyStart + 1);
  }

  return objects;
}

function extractTrailerRefs(bytes: Uint8Array, objects: Map<number, ScannedObject>): TrailerRefs {
  const refs: TrailerRefs = {};
  const text = decodeLatin1(bytes);

  // Scan classic `trailer << ... >>` dicts (latest wins).
  const trailerRe = /trailer\s*<<([\s\S]*?)>>/g;
  let tm: RegExpExecArray | null;
  while ((tm = trailerRe.exec(text)) !== null) {
    const dict = tm[1]!;
    const rootM = /\/Root\s+(\d+\s+\d+\s+R)/.exec(dict);
    if (rootM) refs.root = rootM[1];
    const infoM = /\/Info\s+(\d+\s+\d+\s+R)/.exec(dict);
    if (infoM) refs.info = infoM[1];
    const encM = /\/Encrypt\s+(\d+\s+\d+\s+R)/.exec(dict);
    if (encM) refs.encrypt = encM[1];
    const idM = /\/ID\s*(\[[\s\S]*?\])/.exec(dict);
    if (idM) refs.id = idM[1];
  }

  // Also check any `/Type /XRef` stream dicts (latest wins if not overridden).
  const sortedXrefs = [...objects.values()]
    .filter((o) => o.isXrefStream)
    .sort((a, b) => a.startOffset - b.startOffset);
  for (const xObj of sortedXrefs) {
    const head = text.slice(xObj.bodyStart, Math.min(xObj.bodyEnd, xObj.bodyStart + 1024));
    const rootM = /\/Root\s+(\d+\s+\d+\s+R)/.exec(head);
    if (rootM && !refs.root) refs.root = rootM[1];
    const infoM = /\/Info\s+(\d+\s+\d+\s+R)/.exec(head);
    if (infoM && !refs.info) refs.info = infoM[1];
    const encM = /\/Encrypt\s+(\d+\s+\d+\s+R)/.exec(head);
    if (encM && !refs.encrypt) refs.encrypt = encM[1];
    const idM = /\/ID\s*(\[[\s\S]*?\])/.exec(head);
    if (idM && !refs.id) refs.id = idM[1];
  }

  // Fallback: locate `/Type /Catalog` object directly if trailer lacked `/Root`.
  if (!refs.root) {
    const sorted = [...objects.values()]
      .filter((o) => !o.isXrefStream)
      .sort((a, b) => b.startOffset - a.startOffset);
    for (const obj of sorted) {
      const head = text.slice(obj.bodyStart, Math.min(obj.bodyEnd, obj.bodyStart + 1024));
      if (/\/Type\s*\/Catalog(?![A-Za-z0-9])/.test(head)) {
        refs.root = `${obj.objNum} ${obj.genNum} R`;
        break;
      }
    }
  }

  return refs;
}

function refObjExists(refStr: string | undefined, objects: Map<number, ScannedObject>): boolean {
  if (!refStr) return false;
  const m = /^(\d+)\s+(\d+)\s+R$/.exec(refStr.trim());
  if (!m) return false;
  const obj = objects.get(Number(m[1]));
  return Boolean(obj && !obj.isXrefStream);
}

function trimBodyBounds(bytes: Uint8Array, start: number, end: number): [number, number] {
  let s = start;
  let e = end;
  while (s < e && isWhitespace(bytes[s]!)) s++;
  while (e > s && isWhitespace(bytes[e - 1]!)) e--;
  return [s, e];
}

function concatChunks(chunks: Uint8Array[], totalLength: number): Uint8Array {
  const out = new Uint8Array(totalLength);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

function detectVersionHeader(bytes: Uint8Array, headerOffset: number): string {
  const slice = decodeLatin1(bytes, headerOffset, Math.min(bytes.length, headerOffset + 16));
  const m = /^%PDF-(\d\.\d)/.exec(slice);
  return m ? m[1]! : '1.4';
}

/**
 * Tolerant object/xref scanner and rebuilder for damaged PDFs (broken or shifted
 * cross-reference tables, truncated trailers, incremental updates with corrupt
 * tail, or leading garbage before `%PDF-`).
 */
export async function recoverPdfXref(
  bytes: Uint8Array,
  opts: XrefRecoverOptions = {},
): Promise<XrefRecoverResult> {
  if (!opts.force && !needsXrefRecovery(bytes)) {
    return {
      bytes,
      recovered: false,
      objectCount: 0,
      warnings: [],
    };
  }

  const headerOffset = findPdfHeaderOffset(bytes);
  if (headerOffset === -1) {
    return {
      bytes,
      recovered: false,
      objectCount: 0,
      warnings: [],
    };
  }

  const version = detectVersionHeader(bytes, headerOffset);
  const objects = scanObjects(bytes, headerOffset);
  const liveObjects = [...objects.values()]
    .filter((o) => !o.isXrefStream)
    .sort((a, b) => a.objNum - b.objNum);

  if (liveObjects.length === 0) {
    return {
      bytes,
      recovered: false,
      objectCount: 0,
      warnings: [],
    };
  }

  const trailerRefs = extractTrailerRefs(bytes, objects);
  if (!refObjExists(trailerRefs.root, objects)) {
    return {
      bytes,
      recovered: false,
      objectCount: liveObjects.length,
      warnings: [],
    };
  }

  const chunks: Uint8Array[] = [];
  let cursor = 0;
  const pushBytes = (chunk: Uint8Array): void => {
    chunks.push(chunk);
    cursor += chunk.byteLength;
  };

  // Standard PDF header + 4 high-bit binary comment marker.
  pushBytes(encodeAscii(`%PDF-${version}\n`));
  pushBytes(new Uint8Array([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]));

  const offsets = new Map<number, { offset: number; genNum: number }>();
  for (const obj of liveObjects) {
    const [bStart, bEnd] = trimBodyBounds(bytes, obj.bodyStart, obj.bodyEnd);
    if (bEnd <= bStart) continue;
    offsets.set(obj.objNum, { offset: cursor, genNum: obj.genNum });
    pushBytes(encodeAscii(`${obj.objNum} ${obj.genNum} obj\n`));
    pushBytes(bytes.subarray(bStart, bEnd));
    pushBytes(encodeAscii('\nendobj\n'));
  }

  if (offsets.size === 0 || !refObjExists(trailerRefs.root, objects)) {
    return {
      bytes,
      recovered: false,
      objectCount: 0,
      warnings: [],
    };
  }

  const maxObjNum = Math.max(...offsets.keys());
  const xrefOffset = cursor;
  pushBytes(encodeAscii('xref\n'));

  // Always emit entry 0 as free head (`0000000000 65535 f \r\n`, 20 bytes per entry).
  const sortedNums = [...offsets.keys()].sort((a, b) => a - b);
  let i = 0;
  pushBytes(encodeAscii('0 1\n0000000000 65535 f \r\n'));

  while (i < sortedNums.length) {
    const startNum = sortedNums[i]!;
    let endIdx = i;
    while (endIdx + 1 < sortedNums.length && sortedNums[endIdx + 1] === sortedNums[endIdx]! + 1) {
      endIdx++;
    }
    const count = endIdx - i + 1;
    pushBytes(encodeAscii(`${startNum} ${count}\n`));
    for (let k = i; k <= endIdx; k++) {
      const num = sortedNums[k]!;
      const entry = offsets.get(num)!;
      const offStr = String(entry.offset).padStart(10, '0');
      const genStr = String(Math.min(65535, entry.genNum)).padStart(5, '0');
      pushBytes(encodeAscii(`${offStr} ${genStr} n \r\n`));
    }
    i = endIdx + 1;
  }

  const trailerParts: string[] = [`/Size ${maxObjNum + 1}`, `/Root ${trailerRefs.root}`];
  if (refObjExists(trailerRefs.info, objects)) {
    trailerParts.push(`/Info ${trailerRefs.info}`);
  }
  if (refObjExists(trailerRefs.encrypt, objects)) {
    trailerParts.push(`/Encrypt ${trailerRefs.encrypt}`);
  }
  if (trailerRefs.id) {
    trailerParts.push(`/ID ${trailerRefs.id}`);
  }

  pushBytes(
    encodeAscii(
      `trailer\n<< ${trailerParts.join(' ')} >>\nstartxref\n${xrefOffset}\n%%EOF\n`,
    ),
  );

  const rebuilt = concatChunks(chunks, cursor);
  const warnings: PdfDiagnostic[] = [
    {
      code: 'pdf-xref-recovered',
      severity: 'warn',
      params: { objectCount: offsets.size },
    },
  ];

  return {
    bytes: rebuilt,
    recovered: true,
    objectCount: offsets.size,
    warnings,
  };
}
