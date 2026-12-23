import { PDFDocument } from '@cantoo/pdf-lib';
import { buildStoreZip } from '../utils/zip';

export interface SplitPdfProgress {
  phase: 'loading' | 'splitting';
  fraction: number;
  page?: number;
  totalPages?: number;
  partsCreated?: number;
}

export interface SplitPdfOptions {
  maxBytes: number;
  password?: string;
  isCancelled?: () => boolean;
  onProgress?: (progress: SplitPdfProgress) => void;
}

export interface SplitPdfPart {
  filename: string;
  pageStart: number; // 1-based inclusive
  pageEnd: number; // 1-based inclusive
  pageCount: number;
  bytes: Uint8Array;
  oversizedSinglePage: boolean;
  gapBytes: number;
}

export interface SplitPdfResult {
  parts: SplitPdfPart[];
  totalPages: number;
  allFit: boolean;
}

function stripPdfExtension(filename: string): string {
  const base = filename.split(/[/\\]/).pop() ?? filename;
  const trimmed = base.replace(/\.pdf$/i, '').trim();
  return trimmed.length > 0 ? trimmed : 'document';
}

function formatPartFilename(stem: string, partIndex: number, totalParts: number): string {
  const width = Math.max(1, String(totalParts).length);
  const num = String(partIndex + 1).padStart(width, '0');
  return `${stem}-part-${num}.pdf`;
}

async function buildChunk(
  srcDoc: PDFDocument,
  startIdx: number,
  endIdxExclusive: number,
): Promise<Uint8Array> {
  const dstDoc = await PDFDocument.create({ updateMetadata: false });
  const indices: number[] = [];
  for (let i = startIdx; i < endIdxExclusive; i++) {
    indices.push(i);
  }
  const copied = await dstDoc.copyPages(srcDoc, indices);
  for (const page of copied) {
    dstDoc.addPage(page);
  }
  return dstDoc.save({ useObjectStreams: true });
}

function assertNotCancelled(isCancelled?: () => boolean): void {
  if (isCancelled?.()) {
    throw new Error('cancelled');
  }
}

/**
 * Splits a PDF into contiguous page chunks so each part fits within `opts.maxBytes`
 * (measuring real serialized `save({ useObjectStreams: true })` output bytes).
 *
 * If a single page alone exceeds `opts.maxBytes`, it is emitted standalone with
 * `oversizedSinglePage: true` and an explicit `gapBytes`.
 */
export async function splitPdfToLimit(
  pdfBytes: Uint8Array,
  baseFilename: string,
  opts: SplitPdfOptions,
): Promise<SplitPdfResult> {
  const maxBytes = Number.isFinite(opts.maxBytes) ? Math.max(0, Math.floor(opts.maxBytes)) : 0;

  opts.onProgress?.({ phase: 'loading', fraction: 0 });
  assertNotCancelled(opts.isCancelled);

  const srcDoc = await PDFDocument.load(pdfBytes, {
    preserveXFA: true,
    updateMetadata: false,
    ...(opts.password !== undefined ? { password: opts.password } : {}),
  });

  const totalPages = srcDoc.getPageCount();
  if (totalPages === 0) {
    return { parts: [], totalPages: 0, allFit: true };
  }

  interface RawPart {
    startIdx: number;
    endIdxExclusive: number;
    bytes: Uint8Array;
    oversizedSinglePage: boolean;
    gapBytes: number;
  }

  const rawParts: RawPart[] = [];
  let cursor = 0;

  while (cursor < totalPages) {
    assertNotCancelled(opts.isCancelled);

    // First verify whether the entire remaining range fits in a single part.
    const remainingCount = totalPages - cursor;
    if (remainingCount > 1) {
      const fullBytes = await buildChunk(srcDoc, cursor, totalPages);
      if (fullBytes.byteLength <= maxBytes) {
        rawParts.push({
          startIdx: cursor,
          endIdxExclusive: totalPages,
          bytes: fullBytes,
          oversizedSinglePage: false,
          gapBytes: 0,
        });
        cursor = totalPages;
        opts.onProgress?.({
          phase: 'splitting',
          fraction: 1,
          page: cursor,
          totalPages,
          partsCreated: rawParts.length,
        });
        break;
      }
    }

    // Check single page at cursor.
    const singleBytes = await buildChunk(srcDoc, cursor, cursor + 1);
    if (singleBytes.byteLength > maxBytes) {
      rawParts.push({
        startIdx: cursor,
        endIdxExclusive: cursor + 1,
        bytes: singleBytes,
        oversizedSinglePage: true,
        gapBytes: singleBytes.byteLength - maxBytes,
      });
      cursor += 1;
      opts.onProgress?.({
        phase: 'splitting',
        fraction: cursor / totalPages,
        page: cursor,
        totalPages,
        partsCreated: rawParts.length,
      });
      continue;
    }

    // Binary search for the largest endIdxExclusive in [cursor + 1, totalPages - 1] that fits.
    let bestEnd = cursor + 1;
    let bestBytes = singleBytes;
    let lo = cursor + 2;
    let hi = totalPages - 1;

    while (lo <= hi) {
      assertNotCancelled(opts.isCancelled);
      const mid = (lo + hi) >> 1;
      const candBytes = await buildChunk(srcDoc, cursor, mid);
      if (candBytes.byteLength <= maxBytes) {
        bestEnd = mid;
        bestBytes = candBytes;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }

    rawParts.push({
      startIdx: cursor,
      endIdxExclusive: bestEnd,
      bytes: bestBytes,
      oversizedSinglePage: false,
      gapBytes: 0,
    });
    cursor = bestEnd;
    opts.onProgress?.({
      phase: 'splitting',
      fraction: cursor / totalPages,
      page: cursor,
      totalPages,
      partsCreated: rawParts.length,
    });
  }

  const stem = stripPdfExtension(baseFilename);
  const parts: SplitPdfPart[] = rawParts.map((raw, idx) => ({
    filename: formatPartFilename(stem, idx, rawParts.length),
    pageStart: raw.startIdx + 1,
    pageEnd: raw.endIdxExclusive,
    pageCount: raw.endIdxExclusive - raw.startIdx,
    bytes: raw.bytes,
    oversizedSinglePage: raw.oversizedSinglePage,
    gapBytes: raw.gapBytes,
  }));

  const allFit = parts.every((p) => !p.oversizedSinglePage && p.gapBytes === 0);
  return { parts, totalPages, allFit };
}

/**
 * Bundles split PDF parts into an uncompressed (store mode) ZIP archive
 * reusing `buildStoreZip` from `src/utils/zip.ts`.
 */
export function zipSplitParts(
  parts: readonly Pick<SplitPdfPart, 'filename' | 'bytes'>[],
): Uint8Array {
  return buildStoreZip(
    parts.map((part) => ({
      name: part.filename,
      bytes: part.bytes,
    })),
  );
}
