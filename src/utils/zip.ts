import { zipSync } from 'fflate';
import { dedupeFilenames } from '../core/filename.ts';

export interface ZipEntry {
  name: string;
  bytes: Uint8Array;
}

/**
 * Bundles files into an uncompressed (store mode, level 0 / method 0) ZIP archive.
 * Deduplicates colliding names case-insensitively before packing.
 */
export function buildStoreZip(entries: readonly ZipEntry[]): Uint8Array {
  if (entries.length === 0) {
    return zipSync({}, { level: 0 });
  }
  const uniqueNames = dedupeFilenames(entries.map((entry) => entry.name || 'file'));
  const archive: Record<string, Uint8Array> = {};
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    const name = uniqueNames[i];
    if (!entry || !name) continue;
    archive[name] = entry.bytes;
  }
  return zipSync(archive, { level: 0 });
}
