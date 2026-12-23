import type { PdfDiagnosticCode } from '../types/pdf';
import { DEVANAGARI_RECALL_MIN, TEXT_SIMILARITY_MIN } from './constants';

const LIGATURE_MAP: Record<string, string> = {
  '\uFB00': 'ff',
  '\uFB01': 'fi',
  '\uFB02': 'fl',
  '\uFB03': 'ffi',
  '\uFB04': 'ffl',
  '\uFB05': 'st',
  '\uFB06': 'st',
};

const LIGATURE_RE = /[\uFB00-\uFB06]/g;
const SOFT_HYPHEN_RE = /\u00AD/g;
// Collapse horizontal/vertical whitespace (including NBSP) while preserving ZWNJ/ZWJ (\u200C/\u200D).
const PDF_WHITESPACE_RE = /[\t\n\r\f\v \u00A0\u2000-\u200A\u2028\u2029\u202F\u205F\u3000]+/g;

const DEVANAGARI_RE = /[\u0900-\u097F]/;
const DEVANAGARI_MARK_RE = /[\u093A-\u094F\u0951-\u0957\u0962-\u0963]/;
const REPLACEMENT_CHAR = 0xfffd;
const PUA_START = 0xe000;
const PUA_END = 0xf8ff;

export interface PageTextDiffResult {
  passed: boolean;
  similarity: number; // min(charSimilarity, tokenSimilarity) in 0..1
  charSimilarity: number;
  tokenSimilarity: number;
  hasDevanagari: boolean;
  devanagariRecall?: number;
  newReplacementChars: number;
  newPuaChars: number;
  rejectionCodes: PdfDiagnosticCode[];
}

/**
 * Normalizes extracted PDF text using **NFC only** (never NFKD/NFKC).
 * In Unicode NFC, precomposed Devanagari nukta letters (e.g. `\u0958` `क़`)
 * canonically normalize to base + nukta (`\u0915\u093C` `क़`).
 */
export function normalizePdfText(input: string): string {
  return input
    .replace(SOFT_HYPHEN_RE, '')
    .replace(LIGATURE_RE, (ch) => LIGATURE_MAP[ch] ?? ch)
    .normalize('NFC')
    .replace(PDF_WHITESPACE_RE, ' ')
    .trim();
}

export function hasDevanagari(text: string): boolean {
  return DEVANAGARI_RE.test(text);
}

function countSpecialChars(text: string): { replacement: number; pua: number } {
  let replacement = 0;
  let pua = 0;
  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    if (cp === REPLACEMENT_CHAR) replacement++;
    else if (cp >= PUA_START && cp <= PUA_END) pua++;
  }
  return { replacement, pua };
}

function buildMultiset(items: readonly string[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const item of items) {
    counts.set(item, (counts.get(item) ?? 0) + 1);
  }
  return counts;
}

function multisetIntersectionSize(a: Map<string, number>, b: Map<string, number>): number {
  let inter = 0;
  for (const [k, countA] of a) {
    const countB = b.get(k);
    if (countB !== undefined) {
      inter += countA < countB ? countA : countB;
    }
  }
  return inter;
}

function tokenMultisetSimilarity(origTokens: string[], candTokens: string[]): number {
  if (origTokens.length === 0 && candTokens.length === 0) return 1;
  if (origTokens.length === 0 || candTokens.length === 0) return 0;
  const mapA = buildMultiset(origTokens);
  const mapB = buildMultiset(candTokens);
  const inter = multisetIntersectionSize(mapA, mapB);
  return (2 * inter) / (origTokens.length + candTokens.length);
}

/**
 * Exact banded Levenshtein similarity for moderate strings (`<= 2000` chars) and
 * linear-time char + bigram multiset similarity for very large strings.
 */
function charSequenceSimilarity(origChars: string[], candChars: string[]): number {
  const n = origChars.length;
  const m = candChars.length;
  if (n === 0 && m === 0) return 1;
  if (n === 0 || m === 0) return 0;

  // Fast exact equality check.
  if (n === m) {
    let same = true;
    for (let i = 0; i < n; i++) {
      if (origChars[i] !== candChars[i]) {
        same = false;
        break;
      }
    }
    if (same) return 1;
  }

  const maxLen = Math.max(n, m);
  if (Math.abs(n - m) / maxLen > 0.25) {
    // Quickly bound obvious massive truncation/expansion.
    return Math.max(0, 1 - Math.abs(n - m) / maxLen);
  }

  if (maxLen <= 2000) {
    // Banded edit distance with band covering up to 5% divergence + slack.
    const band = Math.min(maxLen, Math.max(32, Math.ceil(maxLen * 0.06)));
    const INF = maxLen + 1;
    let prev = new Int32Array(m + 1);
    let curr = new Int32Array(m + 1);
    for (let j = 0; j <= m; j++) prev[j] = j;

    for (let i = 1; i <= n; i++) {
      curr.fill(INF);
      const jStart = Math.max(0, i - band);
      const jEnd = Math.min(m, i + band);
      if (jStart === 0) curr[0] = i;
      const aChar = origChars[i - 1];
      for (let j = Math.max(1, jStart); j <= jEnd; j++) {
        const cost = aChar === candChars[j - 1] ? 0 : 1;
        const del = prev[j]! + 1;
        const ins = curr[j - 1]! + 1;
        const sub = prev[j - 1]! + cost;
        curr[j] = Math.min(del, ins, sub);
      }
      const tmp = prev;
      prev = curr;
      curr = tmp;
    }

    const dist = Math.min(prev[m]!, maxLen);
    return 1 - dist / maxLen;
  }

  // Very large pages: combine char-multiset and bigram-multiset Dice similarity.
  const charInter = multisetIntersectionSize(buildMultiset(origChars), buildMultiset(candChars));
  const charDice = (2 * charInter) / (n + m);

  const origBigrams: string[] = [];
  for (let i = 0; i < n - 1; i++) origBigrams.push(origChars[i]! + origChars[i + 1]!);
  const candBigrams: string[] = [];
  for (let i = 0; i < m - 1; i++) candBigrams.push(candChars[i]! + candChars[i + 1]!);
  const bgInter = multisetIntersectionSize(buildMultiset(origBigrams), buildMultiset(candBigrams));
  const bgDice =
    origBigrams.length + candBigrams.length > 0
      ? (2 * bgInter) / (origBigrams.length + candBigrams.length)
      : 1;

  return Math.min(charDice, bgDice);
}

function computeDevanagariRecall(origNorm: string, candNorm: string): number {
  const origAll: string[] = [];
  const origMarks: string[] = [];
  for (const ch of origNorm) {
    if (DEVANAGARI_RE.test(ch)) origAll.push(ch);
    if (DEVANAGARI_MARK_RE.test(ch)) origMarks.push(ch);
  }
  if (origAll.length === 0) return 1;

  const candAll: string[] = [];
  const candMarks: string[] = [];
  for (const ch of candNorm) {
    if (DEVANAGARI_RE.test(ch)) candAll.push(ch);
    if (DEVANAGARI_MARK_RE.test(ch)) candMarks.push(ch);
  }

  const allInter = multisetIntersectionSize(buildMultiset(origAll), buildMultiset(candAll));
  const allRecall = allInter / origAll.length;

  if (origMarks.length === 0) return allRecall;
  const markInter = multisetIntersectionSize(buildMultiset(origMarks), buildMultiset(candMarks));
  const markRecall = markInter / origMarks.length;

  // Enforce both overall Devanagari code-point recall and matra/virama/nukta recall.
  return Math.min(allRecall, markRecall);
}

/**
 * Compares extracted original and candidate page text after `NFC` normalization.
 * - Rejects any newly introduced `\uFFFD` or PUA (`\uE000-\uF8FF`).
 * - Evaluates both space-insensitive char sequence and token multiset (`>= 0.985`).
 * - For Devanagari pages (`\u0900-\u097F`), requires char + matra + virama recall `>= 0.995`.
 */
export function comparePageText(origText: string, candText: string): PageTextDiffResult {
  const origNorm = normalizePdfText(origText);
  const candNorm = normalizePdfText(candText);

  const origSpecial = countSpecialChars(origNorm);
  const candSpecial = countSpecialChars(candNorm);
  const newReplacementChars = Math.max(0, candSpecial.replacement - origSpecial.replacement);
  const newPuaChars = Math.max(0, candSpecial.pua - origSpecial.pua);

  const origNoSpaces = [...origNorm.replace(/ /g, '')];
  const candNoSpaces = [...candNorm.replace(/ /g, '')];
  const charSimilarity = charSequenceSimilarity(origNoSpaces, candNoSpaces);

  const origTokens = origNorm.length > 0 ? origNorm.split(' ') : [];
  const candTokens = candNorm.length > 0 ? candNorm.split(' ') : [];
  const tokenSimilarity = tokenMultisetSimilarity(origTokens, candTokens);

  const similarity = Math.min(charSimilarity, tokenSimilarity);
  const origHasDeva = hasDevanagari(origNorm);
  const devanagariRecall = origHasDeva
    ? computeDevanagariRecall(origNorm, candNorm)
    : undefined;

  const rejectionCodes: PdfDiagnosticCode[] = [];
  if (newReplacementChars > 0 || newPuaChars > 0 || similarity < TEXT_SIMILARITY_MIN) {
    rejectionCodes.push('pdf-verify-text-broken');
  }
  if (
    origHasDeva &&
    (newReplacementChars > 0 ||
      newPuaChars > 0 ||
      (devanagariRecall !== undefined && devanagariRecall < DEVANAGARI_RECALL_MIN))
  ) {
    rejectionCodes.push('pdf-verify-devanagari-broken');
  }

  return {
    passed: rejectionCodes.length === 0,
    similarity,
    charSimilarity,
    tokenSimilarity,
    hasDevanagari: origHasDeva,
    devanagariRecall,
    newReplacementChars,
    newPuaChars,
    rejectionCodes,
  };
}
