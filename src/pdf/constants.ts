import { kbToMaxBytes } from '../core/bytes';

export const MAX_PDF_BYTES_MOBILE = 30 * 1024 * 1024;
export const MAX_PDF_BYTES_DESKTOP = 150 * 1024 * 1024;

export interface PdfTargetPreset {
  id: string;
  label: string;
  value: number;
  unit: 'kb' | 'mb';
  kbValue: number;
  maxBytes: number;
}

/**
 * Safety-first decimal target presets matching `kbToMaxBytes` in `src/core/bytes.ts`
 * (e.g. 1 MB => 1,000,000 B so outputs pass both decimal and binary portal limits).
 */
export const PDF_TARGET_PRESETS: readonly PdfTargetPreset[] = [
  { id: '100kb', label: '100 KB', value: 100, unit: 'kb', kbValue: 100, maxBytes: kbToMaxBytes(100) },
  { id: '200kb', label: '200 KB', value: 200, unit: 'kb', kbValue: 200, maxBytes: kbToMaxBytes(200) },
  { id: '500kb', label: '500 KB', value: 500, unit: 'kb', kbValue: 500, maxBytes: kbToMaxBytes(500) },
  { id: '1mb', label: '1 MB', value: 1, unit: 'mb', kbValue: 1000, maxBytes: kbToMaxBytes(1000) },
  { id: '2mb', label: '2 MB', value: 2, unit: 'mb', kbValue: 2000, maxBytes: kbToMaxBytes(2000) },
  { id: '5mb', label: '5 MB', value: 5, unit: 'mb', kbValue: 5000, maxBytes: kbToMaxBytes(5000) },
];

export const GS_CACHE_NAME = 'compressit-gs-v1';
export const GS_WASM_URL = '/wasm/gs/gs.wasm';
export const GS_JS_URL = '/wasm/gs/gs.js';
export const GS_ESTIMATED_BYTES = 15_533_045;

export const PDFJS_CMAPS_URL = '/pdfjs/cmaps/';
export const PDFJS_STANDARD_FONTS_URL = '/pdfjs/standard_fonts/';
export const PDFJS_ICCS_URL = '/pdfjs/iccs/';
export const PDFJS_WASM_URL = '/pdfjs/wasm/';

export const VERIFY_MAX_SIDE_PX = 1400;
export const VERIFY_MIN_PAGE_PIXELS = 120_000;
export const VERIFY_MAX_PAGE_PIXELS = 1_000_000;
export const VERIFY_TOTAL_PIXEL_BUDGET = 24_000_000;

export interface VerifyRenderBudget {
  maxPixels: number;
  maxSidePx: number;
}

/**
 * Per-page render pixel budget scaled inversely with total page count so
 * 200+ page and giant-sheet PDFs stay within worker memory limits.
 */
export function computeVerifyRenderBudget(pageCount: number): VerifyRenderBudget {
  const safePages = Math.max(1, Number.isFinite(pageCount) ? Math.floor(pageCount) : 1);
  const perPage = Math.floor(VERIFY_TOTAL_PIXEL_BUDGET / safePages);
  const maxPixels = Math.min(VERIFY_MAX_PAGE_PIXELS, Math.max(VERIFY_MIN_PAGE_PIXELS, perPage));
  return { maxPixels, maxSidePx: VERIFY_MAX_SIDE_PX };
}

export const TEXT_SIMILARITY_MIN = 0.985;
export const DEVANAGARI_RECALL_MIN = 0.995;
export const INK_OVERLAP_MIN = 0.85;
export const GIANT_PAGE_PT = 1728; // 24 in at 72 pt/in
