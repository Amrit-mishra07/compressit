import {
  PDFArray,
  PDFBool,
  PDFDict,
  PDFDocument,
  PDFForm,
  PDFName,
  PDFNumber,
  PDFRawStream,
  PDFRef,
} from '@cantoo/pdf-lib';
import { computeTargetBand } from '../core/bytes';
import type {
  PdfAnalysis,
  PdfByteBreakdown,
  PdfDiagnostic,
  PdfDocClass,
  PdfErrorCode,
  PdfFormKind,
  PdfIrreducibleFloor,
  PdfPageInfo,
  PdfTargetSpec,
} from '../types/pdf';
import { GIANT_PAGE_PT, MAX_PDF_BYTES_DESKTOP, MAX_PDF_BYTES_MOBILE } from './constants';
import { collectDocumentImagePlacements } from './ctm';
import {
  extractPageText,
  getPageSizePt,
  openPdfJsDocument,
  type OpenPdfJsOptions,
  type PDFDocumentProxy,
} from './pdfjsRuntime';
import { hasDevanagari, normalizePdfText } from './textDiff';
import { needsXrefRecovery, recoverPdfXref } from './xref-recover';

export interface AnalyzePdfOptions {
  target?: PdfTargetSpec;
  password?: string; // transient only; never stored or logged
  isMobile: boolean;
  canvasTrusted?: boolean;
  pdfjsOptions?: Partial<OpenPdfJsOptions>;
}

export class PdfAnalyzeError extends Error {
  readonly code: PdfErrorCode;
  readonly suggestDesktopOrSplit?: boolean;

  constructor(code: PdfErrorCode, message?: string, suggestDesktopOrSplit?: boolean) {
    super(message ?? code);
    this.name = 'PdfAnalyzeError';
    this.code = code;
    this.suggestDesktopOrSplit = suggestDesktopOrSplit;
  }
}

const MAX_HEADER_SEARCH = 1024;
const OPS_SAVE = 10;
const OPS_RESTORE = 11;
const OPS_SET_TEXT_RENDERING_MODE = 38;
const TEXT_SHOW_OPS = new Set([44, 45, 46, 47]);

function findPdfHeaderVersion(bytes: Uint8Array): string | null {
  const limit = Math.min(bytes.length - 5, MAX_HEADER_SEARCH);
  for (let i = 0; i <= limit; i++) {
    if (
      bytes[i] === 0x25 &&
      bytes[i + 1] === 0x50 &&
      bytes[i + 2] === 0x44 &&
      bytes[i + 3] === 0x46 &&
      bytes[i + 4] === 0x2d
    ) {
      let ver = '';
      for (let j = i + 5; j < Math.min(bytes.length, i + 10); j++) {
        const ch = String.fromCharCode(bytes[j]!);
        if (/[\d.]/.test(ch)) ver += ch;
        else break;
      }
      return ver || '1.4';
    }
  }
  return null;
}

function emptyByteBreakdown(totalBytes: number): PdfByteBreakdown {
  return {
    totalBytes,
    imagesBytes: 0,
    compressibleImagesBytes: 0,
    passthroughImagesBytes: 0,
    fontsBytes: 0,
    attachmentsBytes: 0,
    otherBytes: totalBytes,
    imageCount: 0,
    uniqueImageCount: 0,
    sharedImageCount: 0,
    smaskPairCount: 0,
  };
}

function computeIrreducibleFloor(
  breakdown: PdfByteBreakdown,
  target: PdfTargetSpec | undefined,
): PdfIrreducibleFloor {
  const floorBytes =
    breakdown.fontsBytes +
    breakdown.otherBytes +
    breakdown.passthroughImagesBytes +
    breakdown.attachmentsBytes;

  const targetMax =
    target && (target.mode === 'max' || target.mode === 'range') ? target.maxBytes : undefined;
  const exceedsTarget = targetMax !== undefined && floorBytes > targetMax;

  const contributions: {
    factor: 'fonts' | 'vectors-or-other' | 'attachments' | 'passthrough-images';
    bytes: number;
  }[] = (
    [
      { factor: 'fonts' as const, bytes: breakdown.fontsBytes },
      { factor: 'vectors-or-other' as const, bytes: breakdown.otherBytes },
      { factor: 'attachments' as const, bytes: breakdown.attachmentsBytes },
      { factor: 'passthrough-images' as const, bytes: breakdown.passthroughImagesBytes },
    ]
  ).filter((c) => c.bytes > 0);

  contributions.sort((a, b) => b.bytes - a.bytes);

  const dominantFactors: PdfIrreducibleFloor['dominantFactors'] = [];
  if (floorBytes > 0) {
    for (const c of contributions) {
      if (c.bytes / floorBytes >= 0.2) {
        dominantFactors.push(c.factor);
      }
    }
    if (dominantFactors.length === 0 && contributions[0]) {
      dominantFactors.push(contributions[0].factor);
    }
  }

  return { floorBytes, exceedsTarget, dominantFactors };
}

function getFilterNames(dict: PDFDict, doc: PDFDocument): string[] {
  const raw = doc.context.lookup(dict.get(PDFName.of('Filter')));
  if (!raw) return [];
  if (raw instanceof PDFName) return [raw.decodeText()];
  if (raw instanceof PDFArray) {
    const names: string[] = [];
    for (let i = 0; i < raw.size(); i++) {
      const item = doc.context.lookup(raw.get(i));
      if (item instanceof PDFName) names.push(item.decodeText());
    }
    return names;
  }
  return [];
}

function getColorSpaceComponents(dict: PDFDict, doc: PDFDocument): {
  kind: 'gray' | 'rgb' | 'other';
} {
  const raw = doc.context.lookup(dict.get(PDFName.of('ColorSpace')));
  if (!raw) return { kind: 'other' };

  if (raw instanceof PDFName) {
    const name = raw.decodeText();
    if (name === 'DeviceGray' || name === 'CalGray' || name === 'G') return { kind: 'gray' };
    if (name === 'DeviceRGB' || name === 'CalRGB' || name === 'RGB') return { kind: 'rgb' };
    return { kind: 'other' };
  }

  if (raw instanceof PDFArray && raw.size() >= 1) {
    const first = doc.context.lookup(raw.get(0));
    if (first instanceof PDFName) {
      const family = first.decodeText();
      if (family === 'CalGray') return { kind: 'gray' };
      if (family === 'CalRGB') return { kind: 'rgb' };
      if (family === 'ICCBased' && raw.size() >= 2) {
        const profile = doc.context.lookup(raw.get(1));
        if (profile instanceof PDFRawStream) {
          const nObj = doc.context.lookupMaybe(profile.dict.get(PDFName.of('N')), PDFNumber);
          const n = nObj?.asNumber();
          if (n === 1) return { kind: 'gray' };
          if (n === 3) return { kind: 'rgb' };
        }
      }
    }
  }

  return { kind: 'other' };
}

function isCompressibleImageStream(stream: PDFRawStream, doc: PDFDocument): boolean {
  const dict = stream.dict;
  const imgMask = doc.context.lookupMaybe(dict.get(PDFName.of('ImageMask')), PDFBool);
  if (imgMask?.asBoolean()) return false;

  const filters = getFilterNames(dict, doc);
  const singleSupportedFilter =
    filters.length === 1 && (filters[0] === 'DCTDecode' || filters[0] === 'FlateDecode');
  if (!singleSupportedFilter) return false;

  const bpcObj = doc.context.lookupMaybe(dict.get(PDFName.of('BitsPerComponent')), PDFNumber);
  const bpc = bpcObj ? bpcObj.asNumber() : filters[0] === 'DCTDecode' ? 8 : undefined;
  if (bpc !== 8) return false;

  const cs = getColorSpaceComponents(dict, doc);
  return cs.kind === 'gray' || cs.kind === 'rgb';
}

function walkNameTreeFiles(
  node: PDFDict,
  doc: PDFDocument,
  outRefs: Set<string>,
  outNames: string[],
  visited: Set<string>,
): void {
  const namesArr = doc.context.lookupMaybe(node.get(PDFName.of('Names')), PDFArray);
  if (namesArr) {
    for (let i = 0; i + 1 < namesArr.size(); i += 2) {
      const nameObj = doc.context.lookup(namesArr.get(i));
      const specObj = doc.context.lookup(namesArr.get(i + 1));
      const nameText =
        nameObj && 'decodeText' in nameObj && typeof nameObj.decodeText === 'function'
          ? String((nameObj as { decodeText: () => string }).decodeText())
          : `attachment_${outNames.length + 1}`;
      outNames.push(nameText);

      if (specObj instanceof PDFDict) {
        const ef = doc.context.lookupMaybe(specObj.get(PDFName.of('EF')), PDFDict);
        if (ef) {
          for (const efKey of ['F', 'UF', 'DOS', 'Mac', 'Unix']) {
            const efRef = ef.get(PDFName.of(efKey));
            if (efRef instanceof PDFRef) outRefs.add(efRef.toString());
          }
        }
      }
    }
  }

  const kidsArr = doc.context.lookupMaybe(node.get(PDFName.of('Kids')), PDFArray);
  if (kidsArr) {
    for (let i = 0; i < kidsArr.size(); i++) {
      const kidRef = kidsArr.get(i);
      const kidKey = kidRef instanceof PDFRef ? kidRef.toString() : `kid_${i}`;
      if (visited.has(kidKey)) continue;
      visited.add(kidKey);
      const kidDict = doc.context.lookupMaybe(kidRef, PDFDict);
      if (kidDict) walkNameTreeFiles(kidDict, doc, outRefs, outNames, visited);
    }
  }
}

function collectAttachmentInfo(
  doc: PDFDocument,
): {
  refs: Set<string>;
  names: string[];
  isPortfolio: boolean;
} {
  const refs = new Set<string>();
  const names: string[] = [];
  const catalogDict = doc.catalog;
  const isPortfolio = catalogDict.has(PDFName.of('Collection'));

  const namesDict = doc.context.lookupMaybe(catalogDict.get(PDFName.of('Names')), PDFDict);
  if (namesDict) {
    const efTree = doc.context.lookupMaybe(namesDict.get(PDFName.of('EmbeddedFiles')), PDFDict);
    if (efTree) {
      walkNameTreeFiles(efTree, doc, refs, names, new Set<string>());
    }
  }

  // Also collect any direct /Type /EmbeddedFile streams not reached via name tree.
  for (const [ref, obj] of doc.context.enumerateIndirectObjects()) {
    if (obj instanceof PDFRawStream) {
      const typeVal = doc.context.lookup(obj.dict.get(PDFName.of('Type')));
      if (typeVal instanceof PDFName && typeVal.decodeText() === 'EmbeddedFile') {
        refs.add(ref.toString());
      }
    }
  }

  return { refs, names, isPortfolio };
}

function collectFontStreamRefs(doc: PDFDocument): Set<string> {
  const refs = new Set<string>();
  for (const [, obj] of doc.context.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFDict)) continue;
    for (const key of ['FontFile', 'FontFile2', 'FontFile3']) {
      const val = obj.get(PDFName.of(key));
      if (val instanceof PDFRef) {
        refs.add(val.toString());
      }
    }
  }
  return refs;
}

function computeDisjointBreakdown(
  doc: PDFDocument,
  originalTotalBytes: number,
  attachmentRefs: Set<string>,
  placementStats: { totalPlacements: number; sharedCount: number },
): PdfByteBreakdown {
  const fontRefs = collectFontStreamRefs(doc);
  const imageRefs = new Set<string>();
  const smaskRefs = new Set<string>();
  let smaskPairCount = 0;

  for (const [ref, obj] of doc.context.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFRawStream)) continue;
    const subtype = doc.context.lookup(obj.dict.get(PDFName.of('Subtype')));
    if (subtype instanceof PDFName && subtype.decodeText() === 'Image') {
      const refStr = ref.toString();
      if (!attachmentRefs.has(refStr) && !fontRefs.has(refStr)) {
        imageRefs.add(refStr);
        const smask = obj.dict.get(PDFName.of('SMask'));
        if (smask instanceof PDFRef) {
          const smaskObj = doc.context.lookup(smask);
          if (smaskObj instanceof PDFRawStream) {
            smaskPairCount += 1;
            const sKey = smask.toString();
            if (!attachmentRefs.has(sKey) && !fontRefs.has(sKey)) {
              smaskRefs.add(sKey);
            }
          }
        }
      }
    }
  }

  let rawAttachments = 0;
  let rawFonts = 0;
  let rawCompressibleImages = 0;
  let rawPassthroughImages = 0;
  const counted = new Set<string>();

  for (const [ref, obj] of doc.context.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFRawStream)) continue;
    const refStr = ref.toString();
    if (counted.has(refStr)) continue;
    const len = obj.contents.byteLength;

    if (attachmentRefs.has(refStr)) {
      rawAttachments += len;
      counted.add(refStr);
    } else if (fontRefs.has(refStr)) {
      rawFonts += len;
      counted.add(refStr);
    } else if (imageRefs.has(refStr) || smaskRefs.has(refStr)) {
      if (isCompressibleImageStream(obj, doc)) {
        rawCompressibleImages += len;
      } else {
        rawPassthroughImages += len;
      }
      counted.add(refStr);
    }
  }

  // Clamp strictly so sum === originalTotalBytes even if object streams/xref recovery expanded bytes.
  const rawTotal = rawAttachments + rawFonts + rawCompressibleImages + rawPassthroughImages;
  let attachmentsBytes = rawAttachments;
  let fontsBytes = rawFonts;
  let compressibleImagesBytes = rawCompressibleImages;
  let passthroughImagesBytes = rawPassthroughImages;

  if (rawTotal > originalTotalBytes && rawTotal > 0) {
    const scale = originalTotalBytes / rawTotal;
    attachmentsBytes = Math.floor(rawAttachments * scale);
    fontsBytes = Math.floor(rawFonts * scale);
    compressibleImagesBytes = Math.floor(rawCompressibleImages * scale);
    passthroughImagesBytes = Math.min(
      Math.max(0, originalTotalBytes - attachmentsBytes - fontsBytes - compressibleImagesBytes),
      Math.floor(rawPassthroughImages * scale),
    );
  }

  const imagesBytes = compressibleImagesBytes + passthroughImagesBytes;
  const otherBytes = Math.max(0, originalTotalBytes - imagesBytes - fontsBytes - attachmentsBytes);

  return {
    totalBytes: originalTotalBytes,
    imagesBytes,
    compressibleImagesBytes,
    passthroughImagesBytes,
    fontsBytes,
    attachmentsBytes,
    otherBytes,
    imageCount: Math.max(placementStats.totalPlacements, imageRefs.size),
    uniqueImageCount: imageRefs.size,
    sharedImageCount: placementStats.sharedCount,
    smaskPairCount,
  };
}

function detectInvisibleOcrText(ops: {
  fnArray: ArrayLike<number>;
  argsArray: ArrayLike<unknown>;
}): boolean {
  let renderMode = 0;
  const stack: number[] = [];
  const count = Math.min(ops.fnArray.length, ops.argsArray.length);
  for (let i = 0; i < count; i++) {
    const fn = ops.fnArray[i]!;
    if (fn === OPS_SAVE) {
      stack.push(renderMode);
    } else if (fn === OPS_RESTORE) {
      if (stack.length > 0) renderMode = stack.pop()!;
    } else if (fn === OPS_SET_TEXT_RENDERING_MODE) {
      const args = ops.argsArray[i];
      if (Array.isArray(args) && typeof args[0] === 'number') {
        renderMode = args[0];
      }
    } else if (renderMode === 3 && TEXT_SHOW_OPS.has(fn)) {
      return true;
    }
  }
  return false;
}

function inspectForms(
  doc: PDFDocument,
  isPureXfa: boolean,
): PdfAnalysis['forms'] {
  const acroForm = doc.catalog.getAcroForm();
  if (!acroForm) {
    return {
      kind: isPureXfa ? 'xfa' : 'none',
      fieldCount: 0,
      hasSignatureFields: false,
      needsAppearances: false,
    };
  }

  // Use PDFForm.of directly so we NEVER call bare `doc.getForm()` (which strips XFA if load lacked preserveXFA).
  const hasXfa = isPureXfa || acroForm.dict.has(PDFName.of('XFA'));
  const needsAppearances =
    doc.context.lookupMaybe(acroForm.dict.get(PDFName.of('NeedAppearances')), PDFBool)?.asBoolean() ??
    false;

  let fieldCount = 0;
  let hasSignatureFields = false;
  try {
    const form = PDFForm.of(acroForm, doc);
    fieldCount = form.getFields().length;
    hasSignatureFields = form.getSignatureFields().length > 0;
  } catch {
    // Fallback to raw /Fields array inspection if form wrapper hits malformed field entries.
    const fieldsArr = doc.context.lookupMaybe(acroForm.dict.get(PDFName.of('Fields')), PDFArray);
    fieldCount = fieldsArr ? fieldsArr.size() : 0;
  }

  let kind: PdfFormKind = 'none';
  if (hasXfa && fieldCount > 0) kind = 'both';
  else if (hasXfa) kind = 'xfa';
  else if (fieldCount > 0) kind = 'acroform';

  return { kind, fieldCount, hasSignatureFields, needsAppearances };
}

async function inspectSignatures(
  pdfLibDoc: PDFDocument,
  pdfJsDoc: PDFDocumentProxy,
): Promise<PdfAnalysis['signatures']> {
  let sigDictCount = 0;
  let hasByteRange = false;
  const fieldNames = new Set<string>();

  for (const [, obj] of pdfLibDoc.context.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFDict)) continue;
    const typeVal = pdfLibDoc.context.lookup(obj.get(PDFName.of('Type')));
    const isSig = typeVal instanceof PDFName && typeVal.decodeText() === 'Sig';
    const hasBR = obj.has(PDFName.of('ByteRange'));
    if (isSig) sigDictCount += 1;
    if (hasBR) hasByteRange = true;
    if (isSig || hasBR) {
      const nameObj = pdfLibDoc.context.lookup(obj.get(PDFName.of('Name')));
      if (nameObj && 'decodeText' in nameObj && typeof nameObj.decodeText === 'function') {
        fieldNames.add(String((nameObj as { decodeText: () => string }).decodeText()));
      }
    }
  }

  const acroForm = pdfLibDoc.catalog.getAcroForm();
  if (acroForm) {
    try {
      const form = PDFForm.of(acroForm, pdfLibDoc);
      for (const sf of form.getSignatureFields()) {
        if (sf.name) fieldNames.add(sf.name);
      }
    } catch {
      // Ignore malformed signature fields.
    }
  }

  let pdfJsCount = 0;
  try {
    const jsSigs = await pdfJsDoc.getSignatures();
    if (Array.isArray(jsSigs) && jsSigs.length > 0) {
      pdfJsCount = jsSigs.length;
      for (const s of jsSigs) {
        if (s && typeof s === 'object') {
          const rec = s as { fieldName?: unknown; signerName?: unknown; byteRange?: unknown };
          if (Array.isArray(rec.byteRange) && rec.byteRange.length >= 4) hasByteRange = true;
          if (typeof rec.fieldName === 'string' && rec.fieldName.length > 0) {
            fieldNames.add(rec.fieldName);
          } else if (typeof rec.signerName === 'string' && rec.signerName.length > 0) {
            fieldNames.add(rec.signerName);
          }
        }
      }
    }
  } catch {
    // Ignore pdfjs signature API errors on corrupt signature dicts.
  }

  const count = Math.max(sigDictCount, pdfJsCount, fieldNames.size > 0 && hasByteRange ? 1 : 0);
  const present = count > 0 || hasByteRange;
  return {
    present,
    count: present ? Math.max(1, count) : 0,
    hasByteRange,
    fieldNames: [...fieldNames],
  };
}

function buildEncryptedStubAnalysis(
  filename: string,
  pdfVersion: string,
  totalBytes: number,
  target: PdfTargetSpec | undefined,
  xrefRecovered: boolean,
  wrongPassword: boolean,
  diagnostics: PdfDiagnostic[],
): PdfAnalysis {
  const bytes = emptyByteBreakdown(totalBytes);
  diagnostics.push({
    code: wrongPassword ? 'pdf-wrong-password' : 'pdf-open-password-required',
    severity: 'warn',
  });
  return {
    filename,
    pdfVersion,
    pageCount: 0,
    docClass: 'empty',
    pages: [],
    bytes,
    text: {
      hasTextLayer: false,
      pagesWithText: 0,
      totalChars: 0,
      hasInvisibleOcrText: false,
      hasDevanagari: false,
    },
    forms: {
      kind: 'none',
      fieldCount: 0,
      hasSignatureFields: false,
      needsAppearances: false,
    },
    signatures: {
      present: false,
      count: 0,
      hasByteRange: false,
      fieldNames: [],
    },
    attachments: {
      hasEmbeddedFiles: false,
      embeddedFileCount: 0,
      isPortfolio: false,
      names: [],
    },
    encryption: { kind: 'open-password' },
    xrefRecovered,
    floor: computeIrreducibleFloor(bytes, target),
    diagnostics,
  };
}

/**
 * Full pre-run PDF analyzer. Enforces mobile/desktop input byte caps, recovers
 * damaged xref tables when possible, detects encryption (`none` / `open-password`
 * / `restrictions-only`) without storing passwords, preserves XFA metadata, and
 * emits a strictly disjoint byte breakdown summing to `totalBytes`.
 */
export async function analyzePdf(
  bytes: Uint8Array,
  filename: string,
  opts: AnalyzePdfOptions,
): Promise<PdfAnalysis> {
  if (bytes.byteLength === 0) {
    throw new PdfAnalyzeError('zero-byte', 'PDF file is empty (0 bytes).');
  }

  const cap = opts.isMobile ? MAX_PDF_BYTES_MOBILE : MAX_PDF_BYTES_DESKTOP;
  if (bytes.byteLength > cap) {
    throw new PdfAnalyzeError(
      'exceeds-input-cap',
      `PDF size ${bytes.byteLength} bytes exceeds ${cap} byte limit.`,
      opts.isMobile,
    );
  }

  const pdfVersion = findPdfHeaderVersion(bytes);
  if (!pdfVersion) {
    throw new PdfAnalyzeError('not-pdf', 'File does not contain a valid %PDF- header.');
  }

  const diagnostics: PdfDiagnostic[] = [];
  if (opts.target?.mode === 'range') {
    const band = computeTargetBand({
      minBytes: opts.target.minBytes,
      maxBytes: opts.target.maxBytes,
    });
    if (band.kbWindowConflict) {
      diagnostics.push({ code: 'pdf-kb-window-conflict', severity: 'warn' });
    }
  }

  let workingBytes = bytes;
  let xrefRecovered = false;
  if (needsXrefRecovery(bytes)) {
    const rec = await recoverPdfXref(bytes);
    if (rec.recovered) {
      workingBytes = rec.bytes;
      xrefRecovered = true;
      diagnostics.push(...rec.warnings);
    }
  }

  let openResult = await openPdfJsDocument(workingBytes, {
    ...opts.pdfjsOptions,
    password: opts.password,
  });

  if (!openResult.ok && openResult.kind === 'corrupt' && !xrefRecovered) {
    const rec = await recoverPdfXref(bytes, { force: true });
    if (rec.recovered) {
      workingBytes = rec.bytes;
      xrefRecovered = true;
      diagnostics.push(...rec.warnings);
      openResult = await openPdfJsDocument(workingBytes, {
        ...opts.pdfjsOptions,
        password: opts.password,
      });
    }
  }

  if (!openResult.ok) {
    if (openResult.kind === 'open-password') {
      return buildEncryptedStubAnalysis(
        filename,
        pdfVersion,
        bytes.byteLength,
        opts.target,
        xrefRecovered,
        false,
        diagnostics,
      );
    }
    if (openResult.kind === 'wrong-password') {
      return buildEncryptedStubAnalysis(
        filename,
        pdfVersion,
        bytes.byteLength,
        opts.target,
        xrefRecovered,
        true,
        diagnostics,
      );
    }
    throw new PdfAnalyzeError('corrupt-pdf', openResult.message);
  }

  try {
    const pdfJsDoc = openResult.doc;
    const isRestrictionsOnly = openResult.encryptionKind === 'restrictions-only';
    const pdfLibPassword =
      opts.password !== undefined ? opts.password : isRestrictionsOnly ? '' : undefined;

    let pdfLibDoc: PDFDocument;
    try {
      pdfLibDoc = await PDFDocument.load(workingBytes, {
        preserveXFA: true,
        password: pdfLibPassword,
        ignoreEncryption: pdfLibPassword === undefined,
        throwOnInvalidObject: false,
        updateMetadata: false,
      });
    } catch {
      // Fallback: ignore encryption if password retry was needed for structural inspection only.
      try {
        pdfLibDoc = await PDFDocument.load(workingBytes, {
          preserveXFA: true,
          ignoreEncryption: true,
          throwOnInvalidObject: false,
          updateMetadata: false,
        });
      } catch (err) {
        if (!xrefRecovered) {
          const rec = await recoverPdfXref(bytes, { force: true });
          if (rec.recovered) {
            workingBytes = rec.bytes;
            xrefRecovered = true;
            diagnostics.push(...rec.warnings);
            pdfLibDoc = await PDFDocument.load(workingBytes, {
              preserveXFA: true,
              password: pdfLibPassword,
              ignoreEncryption: true,
              throwOnInvalidObject: false,
              updateMetadata: false,
            });
          } else {
            throw new PdfAnalyzeError(
              'corrupt-pdf',
              err instanceof Error ? err.message : 'Unable to parse PDF structure.',
            );
          }
        } else {
          throw new PdfAnalyzeError(
            'corrupt-pdf',
            err instanceof Error ? err.message : 'Unable to parse PDF structure.',
          );
        }
      }
    }

    const encryptionKind =
      openResult.encryptionKind === 'open-password-unlocked'
        ? 'open-password'
        : openResult.encryptionKind === 'restrictions-only' ||
            Boolean(pdfLibDoc.context.trailerInfo.Encrypt)
          ? 'restrictions-only'
          : 'none';

    if (encryptionKind === 'restrictions-only') {
      diagnostics.push({ code: 'pdf-restrictions-only', severity: 'warn' });
    } else if (openResult.encryptionKind === 'open-password-unlocked') {
      diagnostics.push({ code: 'pdf-unlocked-output', severity: 'warn' });
    }

    const ctmReport = collectDocumentImagePlacements(pdfLibDoc);
    let totalPlacements = 0;
    let sharedCount = 0;
    for (const agg of ctmReport.byKey.values()) {
      totalPlacements += agg.placementCount;
      if (agg.placementCount > 1) sharedCount += 1;
    }

    const attInfo = collectAttachmentInfo(pdfLibDoc);
    const pdfJsAtts = await pdfJsDoc.getAttachments().catch(() => null);
    const mergedNames = new Set<string>(attInfo.names);
    if (pdfJsAtts) {
      for (const name of pdfJsAtts.keys()) mergedNames.add(name);
    }
    const embeddedFileCount = Math.max(mergedNames.size, attInfo.refs.size > 0 ? 1 : 0);
    const hasEmbeddedFiles = embeddedFileCount > 0;
    if (hasEmbeddedFiles || attInfo.isPortfolio) {
      diagnostics.push({
        code: 'pdf-attachments-warning',
        severity: 'warn',
        params: { count: embeddedFileCount, isPortfolio: attInfo.isPortfolio },
      });
    }

    const breakdown = computeDisjointBreakdown(pdfLibDoc, bytes.byteLength, attInfo.refs, {
      totalPlacements,
      sharedCount,
    });

    const pages: PdfPageInfo[] = [];
    let pagesWithText = 0;
    let totalChars = 0;
    let anyInvisibleOcr = false;
    let anyDevanagari = false;
    let scanPages = 0;

    for (let i = 0; i < pdfJsDoc.numPages; i++) {
      const page = await pdfJsDoc.getPage(i + 1);
      try {
        const { widthPt, heightPt, rotationDeg } = getPageSizePt(page);
        const isGiant = Math.max(widthPt, heightPt) > GIANT_PAGE_PT;
        const rawText = await extractPageText(page);
        const normText = normalizePdfText(rawText);
        const textChars = normText.length;
        const hasText = textChars > 0;
        const pageHasDeva = hasDevanagari(normText);

        let hasInvisibleOcrText = false;
        try {
          const ops = await page.getOperatorList();
          hasInvisibleOcrText = detectInvisibleOcrText(ops);
        } catch {
          hasInvisibleOcrText = false;
        }

        const imageCount = ctmReport.pageImageCounts[i] ?? 0;
        const maxCoverage = ctmReport.pageMaxImageCoverage[i] ?? 0;
        const isScanPage =
          imageCount > 0 &&
          maxCoverage >= 0.6 &&
          (!hasText || hasInvisibleOcrText || textChars < 200);

        if (hasText) pagesWithText += 1;
        totalChars += textChars;
        if (hasInvisibleOcrText) anyInvisibleOcr = true;
        if (pageHasDeva) anyDevanagari = true;
        if (isScanPage) scanPages += 1;

        pages.push({
          index: i,
          widthPt,
          heightPt,
          rotationDeg,
          isGiant,
          isScanPage,
          hasText,
          hasInvisibleOcrText,
          textChars,
          hasDevanagari: pageHasDeva,
          imageCount,
        });
      } finally {
        try {
          page.cleanup();
        } catch {
          // Ignore cleanup errors.
        }
      }
    }

    let docClass: PdfDocClass = 'empty';
    if (pages.length > 0) {
      if (scanPages === pages.length) docClass = 'scan';
      else if (scanPages === 0) docClass = 'digital';
      else docClass = 'mixed';
    }

    const forms = inspectForms(pdfLibDoc, pdfJsDoc.isPureXfa);
    if (forms.kind === 'xfa' || forms.kind === 'both') {
      diagnostics.push({ code: 'pdf-xfa-warning', severity: 'warn' });
    }
    if (forms.kind !== 'none') {
      diagnostics.push({
        code: 'pdf-forms-preserved',
        severity: 'info',
        params: { fieldCount: forms.fieldCount },
      });
    }

    const signatures = await inspectSignatures(pdfLibDoc, pdfJsDoc);
    if (signatures.present) {
      diagnostics.push({
        code: 'pdf-signed-warning',
        severity: 'warn',
        params: { count: signatures.count },
      });
    }

    const floor = computeIrreducibleFloor(breakdown, opts.target);
    if (floor.exceedsTarget) {
      const targetMax =
        opts.target && (opts.target.mode === 'max' || opts.target.mode === 'range')
          ? opts.target.maxBytes
          : 0;
      diagnostics.push({
        code: 'pdf-irreducible-floor',
        severity: 'warn',
        params: { floorBytes: floor.floorBytes, targetMaxBytes: targetMax },
      });
    }

    return {
      filename,
      pdfVersion,
      pageCount: pages.length,
      docClass,
      pages,
      bytes: breakdown,
      text: {
        hasTextLayer: pagesWithText > 0,
        pagesWithText,
        totalChars,
        hasInvisibleOcrText: anyInvisibleOcr,
        hasDevanagari: anyDevanagari,
      },
      forms,
      signatures,
      attachments: {
        hasEmbeddedFiles,
        embeddedFileCount,
        isPortfolio: attInfo.isPortfolio,
        names: [...mergedNames],
      },
      encryption: {
        kind: encryptionKind,
        permissions: openResult.permissions,
      },
      xrefRecovered,
      floor,
      diagnostics,
    };
  } finally {
    await openResult.destroy();
  }
}
