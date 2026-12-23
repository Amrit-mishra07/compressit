import {
  GS_CACHE_NAME,
  GS_ESTIMATED_BYTES,
  GS_JS_URL,
  GS_WASM_URL,
} from './constants';

export interface GhostscriptFsLike {
  writeFile(path: string, data: Uint8Array): void;
  readFile(path: string, opts?: { encoding: 'binary' }): Uint8Array;
  unlink(path: string): void;
}

export interface GhostscriptModuleLike {
  callMain(args: string[]): number;
  FS: GhostscriptFsLike;
}

export interface GhostscriptModuleOptions {
  wasmBinary?: Uint8Array;
  locateFile?: (filename: string, prefix?: string) => string;
  print?: (text: string) => void;
  printErr?: (text: string) => void;
  noExitRuntime?: boolean;
}

export type GhostscriptModuleFactory = (
  opts?: GhostscriptModuleOptions,
) => Promise<GhostscriptModuleLike>;

export interface GsDownloadProgress {
  downloadedBytes: number;
  downloadTotalBytes: number;
  cached: boolean;
}

export interface LoadGsOptions {
  onProgress?: (progress: GsDownloadProgress) => void;
  abortSignal?: AbortSignal;
  print?: (text: string) => void;
  printErr?: (text: string) => void;
}

export interface GsModuleHandlers {
  print?: (text: string) => void;
  printErr?: (text: string) => void;
}

export interface PreparedGhostscript {
  cached: boolean;
  /**
   * Instantiates a brand-new Emscripten Ghostscript `Module` using the cached
   * `wasmBinary` and JS factory so repeated `callMain` invocations never share
   * mutable global heap/runtime state.
   */
  instantiate(handlers?: GsModuleHandlers): Promise<GhostscriptModuleLike>;
}

export interface LoadedGhostscript {
  module: GhostscriptModuleLike;
  cached: boolean;
  setPrintHandlers(print?: (text: string) => void, printErr?: (text: string) => void): void;
}

const WASM_MAGIC_0 = 0x00;
const WASM_MAGIC_1 = 0x61; // 'a'
const WASM_MAGIC_2 = 0x73; // 's'
const WASM_MAGIC_3 = 0x6d; // 'm'

let injectedFactory: GhostscriptModuleFactory | null = null;
let cachedFactory: GhostscriptModuleFactory | null = null;
let factoryPromise: Promise<GhostscriptModuleFactory> | null = null;
let cachedWasmBinary: Uint8Array | null = null;
let cachedWasmWasFromCache = false;
let wasmBinaryPromise: Promise<{ bytes: Uint8Array; cached: boolean }> | null = null;
let wasmAlreadyServedOnce = false;

export function hasWasmMagic(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength >= 4 &&
    bytes[0] === WASM_MAGIC_0 &&
    bytes[1] === WASM_MAGIC_1 &&
    bytes[2] === WASM_MAGIC_2 &&
    bytes[3] === WASM_MAGIC_3
  );
}

/**
 * Returns true if the Ghostscript WASM binary or initialized module is already in memory.
 */
export function isGsWasmReady(): boolean {
  return cachedWasmBinary !== null;
}

/**
 * Test seam for Vitest/Node environments: replaces the dynamic `/wasm/gs/gs.js` import.
 */
export function setGsModuleFactory(factory: GhostscriptModuleFactory | null): void {
  injectedFactory = factory;
  factoryPromise = null;
}

/**
 * Test seam for Vitest/Node environments: preloads `gs.wasm` bytes and optionally a factory.
 */
export function setGsWasmBinary(
  bytes: Uint8Array | null,
  opts?: { cached?: boolean },
): void {
  if (bytes !== null && !hasWasmMagic(bytes)) {
    throw new Error('Invalid WebAssembly binary: missing \\0asm magic header.');
  }
  cachedWasmBinary = bytes ? new Uint8Array(bytes) : null;
  cachedWasmWasFromCache = opts?.cached ?? false;
  wasmBinaryPromise = null;
  wasmAlreadyServedOnce = false;
}

/**
 * Node/Vitest convenience loader that reads `gs.js` and `gs.wasm` from disk without
 * pulling Node built-ins into the browser Vite bundle.
 */
export async function initGsFromDisk(
  jsPath = 'public/wasm/gs/gs.js',
  wasmPath = 'public/wasm/gs/gs.wasm',
): Promise<void> {
  const proc = (globalThis as { process?: { versions?: { node?: string }; cwd?: () => string } })
    .process;
  if (!proc?.versions?.node) {
    throw new Error('initGsFromDisk is only supported in Node environments.');
  }

  const fsName = 'node:fs';
  const pathName = 'node:path';
  const urlName = 'node:url';
  const fsMod = (await import(/* @vite-ignore */ fsName)) as {
    readFileSync(p: string): Uint8Array;
  };
  const pathMod = (await import(/* @vite-ignore */ pathName)) as {
    resolve(p: string): string;
  };
  const urlMod = (await import(/* @vite-ignore */ urlName)) as {
    pathToFileURL(p: string): URL;
  };

  const absWasm = pathMod.resolve(wasmPath);
  const absJs = pathMod.resolve(jsPath);
  const rawWasm = fsMod.readFileSync(absWasm);
  const wasmCopy = new Uint8Array(rawWasm.byteLength);
  wasmCopy.set(rawWasm);
  if (!hasWasmMagic(wasmCopy)) {
    throw new Error(`Invalid Ghostscript WASM binary at ${wasmPath}.`);
  }

  const jsUrl = urlMod.pathToFileURL(absJs).href;
  const mod = (await import(/* @vite-ignore */ jsUrl)) as {
    default?: GhostscriptModuleFactory;
  };
  if (typeof mod.default !== 'function') {
    throw new Error(`Ghostscript module factory missing at ${jsPath}.`);
  }

  injectedFactory = mod.default;
  cachedWasmBinary = wasmCopy;
  cachedWasmWasFromCache = false;
  wasmBinaryPromise = null;
  factoryPromise = null;
  wasmAlreadyServedOnce = false;
}

/**
 * Clears in-memory Ghostscript loader state (used by unit tests).
 */
export function resetGsLoaderForTests(): void {
  injectedFactory = null;
  cachedFactory = null;
  factoryPromise = null;
  cachedWasmBinary = null;
  cachedWasmWasFromCache = false;
  wasmBinaryPromise = null;
  wasmAlreadyServedOnce = false;
}

function getCacheStorage(): CacheStorage | null {
  try {
    if (typeof caches !== 'undefined' && caches && typeof caches.open === 'function') {
      return caches;
    }
  } catch {
    // Accessing `caches` can throw SecurityError in restricted contexts.
  }
  return null;
}

async function readWasmFromCache(): Promise<Uint8Array | null> {
  const storage = getCacheStorage();
  if (!storage) return null;
  try {
    const cache = await storage.open(GS_CACHE_NAME);
    const match = await cache.match(GS_WASM_URL);
    if (!match || !match.ok) return null;
    const ab = await match.arrayBuffer();
    const bytes = new Uint8Array(ab);
    if (!hasWasmMagic(bytes) || bytes.byteLength < 8) {
      await cache.delete(GS_WASM_URL).catch(() => undefined);
      return null;
    }
    return bytes;
  } catch {
    return null;
  }
}

async function writeWasmToCache(bytes: Uint8Array): Promise<void> {
  const storage = getCacheStorage();
  if (!storage || !hasWasmMagic(bytes)) return;
  try {
    const cache = await storage.open(GS_CACHE_NAME);
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const response = new Response(copy.buffer, {
      status: 200,
      headers: {
        'Content-Type': 'application/wasm',
        'Content-Length': String(copy.byteLength),
      },
    });
    await cache.put(GS_WASM_URL, response);
  } catch {
    // Ignore quota exceeded / eviction / private-mode cache failures.
  }
}

function createAbortError(): Error {
  const err = new Error('Ghostscript download cancelled.');
  err.name = 'AbortError';
  return err;
}

async function fetchWasmWithProgress(
  onProgress?: (progress: GsDownloadProgress) => void,
  abortSignal?: AbortSignal,
): Promise<Uint8Array> {
  if (abortSignal?.aborted) {
    throw createAbortError();
  }

  const response = await fetch(GS_WASM_URL, {
    credentials: 'same-origin',
    signal: abortSignal,
  });
  if (!response.ok) {
    throw new Error(`Failed to fetch Ghostscript WASM (${response.status}).`);
  }

  const contentLenHeader = response.headers?.get('content-length');
  const parsedLen = contentLenHeader ? Number.parseInt(contentLenHeader, 10) : Number.NaN;
  const estimatedTotal =
    Number.isFinite(parsedLen) && parsedLen > 0 ? parsedLen : GS_ESTIMATED_BYTES;

  if (!response.body || typeof response.body.getReader !== 'function') {
    const ab = await response.arrayBuffer();
    const bytes = new Uint8Array(ab);
    if (!hasWasmMagic(bytes)) {
      throw new Error('Downloaded Ghostscript WASM failed magic byte validation.');
    }
    onProgress?.({
      downloadedBytes: bytes.byteLength,
      downloadTotalBytes: bytes.byteLength,
      cached: false,
    });
    return bytes;
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let received = 0;

  try {
    for (;;) {
      if (abortSignal?.aborted) {
        await reader.cancel().catch(() => undefined);
        throw createAbortError();
      }
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      chunks.push(value);
      received += value.byteLength;
      onProgress?.({
        downloadedBytes: received,
        downloadTotalBytes: Math.max(estimatedTotal, received),
        cached: false,
      });
    }
  } finally {
    reader.releaseLock();
  }

  const merged = new Uint8Array(received);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }

  if (!hasWasmMagic(merged)) {
    throw new Error('Downloaded Ghostscript WASM failed magic byte validation.');
  }

  onProgress?.({
    downloadedBytes: merged.byteLength,
    downloadTotalBytes: merged.byteLength,
    cached: false,
  });

  return merged;
}

async function resolveWasmBinary(
  onProgress?: (progress: GsDownloadProgress) => void,
  abortSignal?: AbortSignal,
): Promise<{ bytes: Uint8Array; cached: boolean }> {
  if (cachedWasmBinary) {
    const cached = wasmAlreadyServedOnce ? true : cachedWasmWasFromCache;
    wasmAlreadyServedOnce = true;
    onProgress?.({
      downloadedBytes: cachedWasmBinary.byteLength,
      downloadTotalBytes: cachedWasmBinary.byteLength,
      cached,
    });
    return { bytes: cachedWasmBinary, cached };
  }

  if (wasmBinaryPromise) {
    const resolved = await wasmBinaryPromise;
    if (abortSignal?.aborted) {
      throw createAbortError();
    }
    const cached = wasmAlreadyServedOnce ? true : resolved.cached;
    wasmAlreadyServedOnce = true;
    onProgress?.({
      downloadedBytes: resolved.bytes.byteLength,
      downloadTotalBytes: resolved.bytes.byteLength,
      cached,
    });
    return { bytes: resolved.bytes, cached };
  }

  const pending = (async (): Promise<{ bytes: Uint8Array; cached: boolean }> => {
    const fromCache = await readWasmFromCache();
    if (fromCache) {
      cachedWasmBinary = fromCache;
      cachedWasmWasFromCache = true;
      onProgress?.({
        downloadedBytes: fromCache.byteLength,
        downloadTotalBytes: fromCache.byteLength,
        cached: true,
      });
      return { bytes: fromCache, cached: true };
    }

    const downloaded = await fetchWasmWithProgress(onProgress, abortSignal);
    await writeWasmToCache(downloaded);
    cachedWasmBinary = downloaded;
    cachedWasmWasFromCache = false;
    return { bytes: downloaded, cached: false };
  })();

  wasmBinaryPromise = pending;
  try {
    const resolved = await pending;
    wasmAlreadyServedOnce = true;
    return resolved;
  } catch (err) {
    wasmBinaryPromise = null;
    throw err;
  }
}

async function resolveModuleFactory(): Promise<GhostscriptModuleFactory> {
  if (injectedFactory) {
    return injectedFactory;
  }
  if (cachedFactory) {
    return cachedFactory;
  }
  if (factoryPromise) {
    return factoryPromise;
  }
  // Keep same-origin dynamic import opaque to Vite so it never bundles gs.js's Node branch.
  const pending = (import(/* @vite-ignore */ GS_JS_URL) as Promise<{
    default?: GhostscriptModuleFactory;
  }>).then((mod) => {
    if (typeof mod.default !== 'function') {
      throw new Error('Ghostscript loader script did not export a default Module factory.');
    }
    cachedFactory = mod.default;
    return mod.default;
  });
  factoryPromise = pending;
  try {
    return await pending;
  } catch (err) {
    factoryPromise = null;
    throw err;
  }
}

async function instantiateWithFactory(
  factory: GhostscriptModuleFactory,
  bytes: Uint8Array,
  handlers?: GsModuleHandlers,
): Promise<GhostscriptModuleLike> {
  return factory({
    wasmBinary: new Uint8Array(bytes),
    noExitRuntime: true,
    locateFile(filename: string) {
      if (filename === 'gs.wasm') return GS_WASM_URL;
      const clean = filename.replace(/^\/+/, '');
      return `/wasm/gs/${clean}`;
    },
    print(text: string) {
      handlers?.print?.(text);
    },
    printErr(text: string) {
      handlers?.printErr?.(text);
    },
  });
}

/**
 * Lazily fetches, validates, and caches `gs.wasm` + its JS factory, returning an
 * `instantiate()` handle that spins up a fresh Emscripten `Module` per `callMain`
 * invocation (~25–30 ms) to avoid global-state/heap corruption across repeated runs.
 */
export async function prepareGhostscript(
  opts: LoadGsOptions = {},
): Promise<PreparedGhostscript> {
  const { bytes, cached } = await resolveWasmBinary(opts.onProgress, opts.abortSignal);
  if (opts.abortSignal?.aborted) {
    throw createAbortError();
  }
  const factory = await resolveModuleFactory();
  if (opts.abortSignal?.aborted) {
    throw createAbortError();
  }
  return {
    cached,
    instantiate(handlers?: GsModuleHandlers) {
      return instantiateWithFactory(factory, bytes, handlers);
    },
  };
}

/**
 * Lazily loads Ghostscript WASM from same-origin `/wasm/gs/*`, streaming download
 * progress and validating `\0asm` magic bytes before caching in `compressit-gs-v1`.
 * Always returns a fresh Emscripten `Module` instance backed by the cached binary
 * and JS factory so consecutive runs cannot hit Emscripten OOB traps.
 */
export async function loadGhostscript(opts: LoadGsOptions = {}): Promise<LoadedGhostscript> {
  const prepared = await prepareGhostscript(opts);
  let localPrint = opts.print;
  let localPrintErr = opts.printErr;
  const module = await prepared.instantiate({
    print(text: string) {
      localPrint?.(text);
    },
    printErr(text: string) {
      localPrintErr?.(text);
    },
  });
  return {
    module,
    cached: prepared.cached,
    setPrintHandlers(print, printErr) {
      localPrint = print;
      localPrintErr = printErr;
    },
  };
}
