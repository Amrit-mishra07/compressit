import {
  PDFArray,
  PDFContext,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFObject,
  PDFRawStream,
  PDFRef,
  PDFStream,
} from '@cantoo/pdf-lib';
import type {
  PdfDiagnostic,
  PdfEngine,
  PdfEngineAvailability,
  PdfEngineContext,
  PdfEngineOutput,
} from '../../types/pdf';
import { computeCanonicalStreamHash } from '../imageStreams';

function isSignatureDict(dict: PDFDict): boolean {
  if (dict.has(PDFName.of('ByteRange'))) return true;
  const type = dict.lookupMaybe(PDFName.of('Type'), PDFName)?.toString();
  return type === '/Sig' || type === '/DocTimeStamp';
}

function shouldSkipDedupStream(stream: PDFRawStream): boolean {
  const dict = stream.dict;
  if (isSignatureDict(dict)) return true;
  const type = dict.lookupMaybe(PDFName.of('Type'), PDFName)?.toString();
  if (type === '/ObjStm' || type === '/XRef') return true;
  return false;
}

/**
 * Traverses all `PDFRef`s reachable from the PDF trailer (`/Root`, `/Info`, etc.)
 * with cycle guards for both indirect refs and cyclic direct objects.
 */
export function collectReachableRefs(context: PDFContext): Set<string> {
  const visitedRefs = new Set<string>();
  const visitedObjs = new WeakSet<object>();
  const stack: PDFObject[] = [];

  for (const val of Object.values(context.trailerInfo)) {
    if (val) stack.push(val);
  }

  while (stack.length > 0) {
    const cur = stack.pop();
    if (!cur) continue;

    if (cur instanceof PDFRef) {
      const key = cur.toString();
      if (visitedRefs.has(key)) continue;
      visitedRefs.add(key);
      const target = context.lookup(cur);
      if (target) stack.push(target);
      continue;
    }

    if (typeof cur === 'object') {
      if (visitedObjs.has(cur)) continue;
      visitedObjs.add(cur);
    }

    if (cur instanceof PDFDict) {
      for (const value of cur.values()) {
        if (value) stack.push(value);
      }
    } else if (cur instanceof PDFArray) {
      for (let i = 0; i < cur.size(); i++) {
        const item = cur.get(i);
        if (item) stack.push(item);
      }
    } else if (cur instanceof PDFStream) {
      stack.push(cur.dict);
    }
  }

  return visitedRefs;
}

/**
 * Deletes unreachable indirect objects from `context` so `@cantoo/pdf-lib`'s
 * `save()` drops orphans instead of serializing them.
 */
export function pruneUnreachableObjects(context: PDFContext): number {
  const reachable = collectReachableRefs(context);
  const toDelete: PDFRef[] = [];

  for (const [ref] of context.enumerateIndirectObjects()) {
    if (!reachable.has(ref.toString())) {
      toDelete.push(ref);
    }
  }

  for (const ref of toDelete) {
    context.delete(ref);
  }
  return toDelete.length;
}

function remapReferences(context: PDFContext, remap: ReadonlyMap<string, PDFRef>): number {
  if (remap.size === 0) return 0;
  let replaced = 0;
  const visitedRefs = new Set<string>();
  const visitedObjs = new WeakSet<object>();
  const stack: PDFObject[] = [];

  for (const val of Object.values(context.trailerInfo)) {
    if (val) stack.push(val);
  }

  while (stack.length > 0) {
    const cur = stack.pop();
    if (!cur) continue;

    if (cur instanceof PDFRef) {
      const key = cur.toString();
      if (visitedRefs.has(key)) continue;
      visitedRefs.add(key);
      const target = context.lookup(cur);
      if (target) stack.push(target);
      continue;
    }

    if (typeof cur === 'object') {
      if (visitedObjs.has(cur)) continue;
      visitedObjs.add(cur);
    }

    if (cur instanceof PDFDict) {
      if (isSignatureDict(cur)) continue; // never rewrite refs inside signature dicts
      const updates: [PDFName, PDFRef][] = [];
      for (const [k, v] of cur.entries()) {
        if (v instanceof PDFRef) {
          const mapped = remap.get(v.toString());
          if (mapped && mapped.toString() !== v.toString()) {
            updates.push([k, mapped]);
          } else {
            stack.push(v);
          }
        } else if (v) {
          stack.push(v);
        }
      }
      for (const [k, mapped] of updates) {
        cur.set(k, mapped);
        replaced++;
      }
    } else if (cur instanceof PDFArray) {
      for (let i = 0; i < cur.size(); i++) {
        const item = cur.get(i);
        if (item instanceof PDFRef) {
          const mapped = remap.get(item.toString());
          if (mapped && mapped.toString() !== item.toString()) {
            cur.set(i, mapped);
            replaced++;
          } else {
            stack.push(item);
          }
        } else if (item) {
          stack.push(item);
        }
      }
    } else if (cur instanceof PDFStream) {
      stack.push(cur.dict);
    }
  }

  return replaced;
}

/**
 * Deduplicates reachable identical `PDFRawStream` objects using canonical SHA-256
 * keys (dict metadata + `'\0'` + raw bytes). Fixpoint loop handles layered streams
 * such as identical SMasks unlocking deduplication of parent Image XObjects.
 */
export async function deduplicateStreams(
  context: PDFContext,
  isCancelled: () => boolean = () => false,
): Promise<{ streamsDeduped: number; imagesDeduped: number }> {
  let streamsDeduped = 0;
  let imagesDeduped = 0;

  for (let pass = 0; pass < 3; pass++) {
    if (isCancelled()) break;
    const reachable = collectReachableRefs(context);
    const seenByHash = new Map<string, PDFRef>();
    const remap = new Map<string, PDFRef>();
    const dedupedImageRefs = new Set<string>();

    const objects = context
      .enumerateIndirectObjects()
      .filter(([ref, obj]) => obj instanceof PDFRawStream && reachable.has(ref.toString()))
      .sort(([a], [b]) => a.objectNumber - b.objectNumber || a.generationNumber - b.generationNumber);

    for (const [ref, obj] of objects) {
      if (isCancelled()) break;
      const stream = obj as PDFRawStream;
      if (shouldSkipDedupStream(stream)) continue;

      const hash = await computeCanonicalStreamHash(
        stream.dict,
        stream.getContents(),
        context,
      );
      const keeper = seenByHash.get(hash);
      if (keeper) {
        remap.set(ref.toString(), keeper);
        const subtype = stream.dict.lookupMaybe(PDFName.of('Subtype'), PDFName)?.toString();
        if (subtype === '/Image') {
          dedupedImageRefs.add(ref.toString());
        }
      } else {
        seenByHash.set(hash, ref);
      }
    }

    if (remap.size === 0 || isCancelled()) break;
    remapReferences(context, remap);
    pruneUnreachableObjects(context);
    streamsDeduped += remap.size;
    imagesDeduped += dedupedImageRefs.size;
  }

  return { streamsDeduped, imagesDeduped };
}

/**
 * Engine 1 (`order: 1`): lossless PDF cleanup.
 * - Drops unreachable orphan objects explicitly before save (pdf-lib does not GC).
 * - Deduplicates identical reachable streams via canonical SHA-256 keys.
 * - Flattens incremental revisions via a fresh object-stream save (`useObjectStreams: true`).
 * - Preserves XFA (`preserveXFA: true`), AcroForm appearances (`updateFieldAppearances: false`),
 *   text layer, links, bookmarks, and attachments.
 */
export class LosslessCleanupEngine implements PdfEngine {
  readonly id = 'lossless-cleanup' as const;
  readonly order = 1 as const;
  readonly requiresExplicitOptIn = false;
  readonly mayDownloadAssets = false;

  checkAvailability(ctx: PdfEngineContext): PdfEngineAvailability {
    if (ctx.analysis.signatures.present && !ctx.options.confirmBreakSignatures) {
      return { available: false, skipReason: 'pdf-signed-warning' };
    }
    return { available: true };
  }

  async run(ctx: PdfEngineContext): Promise<PdfEngineOutput | null> {
    const startMs = performance.now();
    if (ctx.isCancelled()) return null;

    ctx.onProgress({ engineId: this.id, phase: 'preparing', fraction: 0.05 });

    const password =
      ctx.options.password !== undefined
        ? ctx.options.password
        : ctx.analysis.encryption.kind === 'restrictions-only'
          ? ''
          : undefined;

    let pdfDoc: PDFDocument;
    try {
      pdfDoc = await PDFDocument.load(ctx.workingBytes, {
        ignoreEncryption: false,
        ...(password !== undefined ? { password } : {}),
        preserveXFA: true,
        updateMetadata: false,
        warnOnInvalidObjects: true,
      });
    } catch {
      return null;
    }

    if (ctx.isCancelled()) return null;
    ctx.onProgress({ engineId: this.id, phase: 'running', fraction: 0.25 });

    if (ctx.options.stripMetadata) {
      pdfDoc.catalog.delete(PDFName.of('Metadata'));
      delete pdfDoc.context.trailerInfo.Info;
    }

    // Initial orphan drop reduces work before hashing streams.
    pruneUnreachableObjects(pdfDoc.context);
    if (ctx.isCancelled()) return null;

    const { imagesDeduped } = await deduplicateStreams(pdfDoc.context, ctx.isCancelled);
    if (ctx.isCancelled()) return null;

    ctx.onProgress({ engineId: this.id, phase: 'encoding', fraction: 0.75 });
    pruneUnreachableObjects(pdfDoc.context);

    const saved = await pdfDoc.save({
      useObjectStreams: true,
      updateFieldAppearances: false,
      addDefaultPage: false,
    });
    if (ctx.isCancelled()) return null;

    const warnings: PdfDiagnostic[] = [];
    if (ctx.analysis.signatures.present && ctx.options.confirmBreakSignatures) {
      warnings.push({ code: 'pdf-signed-warning', severity: 'warn' });
    }
    if (ctx.analysis.encryption.kind !== 'none') {
      warnings.push({ code: 'pdf-unlocked-output', severity: 'info' });
    }

    ctx.onProgress({
      engineId: this.id,
      phase: 'encoding',
      fraction: 1,
      bestBytes: saved.byteLength,
    });

    return {
      engineId: this.id,
      bytes: saved,
      warnings,
      stats: {
        imagesDeduped,
        elapsedMs: Math.max(0, Math.round(performance.now() - startMs)),
      },
      preservesTextLayer: true,
      preservesForms: true,
      preservesLinksAndBookmarks: true,
      droppedAttachments: false,
      rasterized: false,
    };
  }
}
