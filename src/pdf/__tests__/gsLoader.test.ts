import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GS_CACHE_NAME, GS_WASM_URL } from '../constants';
import {
  hasWasmMagic,
  initGsFromDisk,
  isGsWasmReady,
  loadGhostscript,
  prepareGhostscript,
  resetGsLoaderForTests,
  setGsModuleFactory,
  type GhostscriptModuleLike,
  type GsDownloadProgress,
} from '../gsLoader';

function makeValidWasmBytes(size = 64): Uint8Array {
  const bytes = new Uint8Array(size);
  bytes[0] = 0x00;
  bytes[1] = 0x61;
  bytes[2] = 0x73;
  bytes[3] = 0x6d;
  bytes[4] = 0x01;
  return bytes;
}

function makeStreamingResponse(
  bytes: Uint8Array,
  chunkSize = 16,
  contentLength = bytes.byteLength,
): Response {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (let off = 0; off < bytes.byteLength; off += chunkSize) {
        controller.enqueue(bytes.slice(off, Math.min(bytes.byteLength, off + chunkSize)));
      }
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: {
      'Content-Type': 'application/wasm',
      'Content-Length': String(contentLength),
    },
  });
}

function createFakeCacheStorage(store = new Map<string, Response>(), failPut?: Error): {
  caches: CacheStorage;
  deleted: string[];
  puts: string[];
} {
  const deleted: string[] = [];
  const puts: string[] = [];
  const cacheObj = {
    async match(key: RequestInfo | URL) {
      return store.get(String(key));
    },
    async put(key: RequestInfo | URL, res: Response) {
      if (failPut) throw failPut;
      puts.push(String(key));
      store.set(String(key), res);
    },
    async delete(key: RequestInfo | URL) {
      deleted.push(String(key));
      return store.delete(String(key));
    },
  } as unknown as Cache;

  const caches = {
    async open(name: string) {
      expect(name).toBe(GS_CACHE_NAME);
      return cacheObj;
    },
  } as unknown as CacheStorage;

  return { caches, deleted, puts };
}

function createStubModule(): GhostscriptModuleLike {
  return {
    callMain: vi.fn(() => 0),
    FS: {
      writeFile: vi.fn(),
      readFile: vi.fn(() => new Uint8Array()),
      unlink: vi.fn(),
    },
  };
}

describe('gsLoader', () => {
  const origFetch = globalThis.fetch;
  const origCaches = (globalThis as { caches?: CacheStorage }).caches;

  beforeEach(() => {
    resetGsLoaderForTests();
  });

  afterEach(() => {
    globalThis.fetch = origFetch;
    if (origCaches === undefined) {
      delete (globalThis as { caches?: CacheStorage }).caches;
    } else {
      (globalThis as { caches?: CacheStorage }).caches = origCaches;
    }
    vi.restoreAllMocks();
  });

  it('validates \\0asm magic bytes strictly', () => {
    expect(hasWasmMagic(makeValidWasmBytes())).toBe(true);
    expect(hasWasmMagic(new Uint8Array([0x00, 0x61, 0x73]))).toBe(false);
    expect(hasWasmMagic(new TextEncoder().encode('<!doctype html>'))).toBe(false);
    expect(hasWasmMagic(new Uint8Array())).toBe(false);
  });

  it('streams fetch progress, validates magic, caches in compressit-gs-v1, and hits cache on reload', async () => {
    const wasmBytes = makeValidWasmBytes(50);
    const store = new Map<string, Response>();
    const fakeCache = createFakeCacheStorage(store);
    (globalThis as { caches?: CacheStorage }).caches = fakeCache.caches;

    const fetchMock = vi.fn(async (url: string) => {
      expect(url).toBe(GS_WASM_URL);
      return makeStreamingResponse(wasmBytes, 15, wasmBytes.byteLength);
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const factoryCalls: Array<{ locate?: string; noExitRuntime?: boolean; len?: number }> = [];
    setGsModuleFactory(async (opts) => {
      factoryCalls.push({
        locate: opts?.locateFile?.('gs.wasm'),
        noExitRuntime: opts?.noExitRuntime,
        len: opts?.wasmBinary?.byteLength,
      });
      return createStubModule();
    });

    const events: GsDownloadProgress[] = [];
    expect(isGsWasmReady()).toBe(false);
    const first = await loadGhostscript({
      onProgress: (p) => events.push(p),
    });
    expect(first.cached).toBe(false);
    expect(isGsWasmReady()).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fakeCache.puts).toEqual([GS_WASM_URL]);
    expect(events.length).toBeGreaterThanOrEqual(3);
    expect(events.at(-1)).toEqual({
      downloadedBytes: 50,
      downloadTotalBytes: 50,
      cached: false,
    });
    for (let i = 1; i < events.length; i++) {
      expect(events[i]!.downloadedBytes).toBeGreaterThanOrEqual(events[i - 1]!.downloadedBytes);
    }
    expect(factoryCalls[0]).toEqual({
      locate: GS_WASM_URL,
      noExitRuntime: true,
      len: 50,
    });

    // Simulate a fresh worker instance while Cache API stays warm.
    resetGsLoaderForTests();
    setGsModuleFactory(async () => createStubModule());
    const cacheEvents: GsDownloadProgress[] = [];
    const second = await loadGhostscript({ onProgress: (p) => cacheEvents.push(p) });
    expect(second.cached).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(cacheEvents.at(-1)?.cached).toBe(true);
  });

  it('evicts corrupt cached entry and re-fetches valid wasm', async () => {
    const store = new Map<string, Response>([
      [GS_WASM_URL, new Response(new TextEncoder().encode('<html>bad</html>'), { status: 200 })],
    ]);
    const fakeCache = createFakeCacheStorage(store);
    (globalThis as { caches?: CacheStorage }).caches = fakeCache.caches;

    const valid = makeValidWasmBytes(32);
    const fetchMock = vi.fn(async () => makeStreamingResponse(valid, 32));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    setGsModuleFactory(async () => createStubModule());

    const loaded = await loadGhostscript();
    expect(loaded.cached).toBe(false);
    expect(fakeCache.deleted).toEqual([GS_WASM_URL]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('rejects non-wasm responses without caching', async () => {
    const store = new Map<string, Response>();
    const fakeCache = createFakeCacheStorage(store);
    (globalThis as { caches?: CacheStorage }).caches = fakeCache.caches;
    globalThis.fetch = vi.fn(async () =>
      new Response(new TextEncoder().encode('<!doctype html>'), { status: 200 }),
    ) as unknown as typeof fetch;
    setGsModuleFactory(async () => createStubModule());

    await expect(loadGhostscript()).rejects.toThrow(/magic/i);
    expect(fakeCache.puts).toHaveLength(0);
  });

  it('falls back cleanly when Cache API is missing or quota-exceeded', async () => {
    delete (globalThis as { caches?: CacheStorage }).caches;
    globalThis.fetch = vi.fn(async () =>
      makeStreamingResponse(makeValidWasmBytes(40), 20),
    ) as unknown as typeof fetch;
    setGsModuleFactory(async () => createStubModule());
    const a = await loadGhostscript();
    expect(a.cached).toBe(false);

    resetGsLoaderForTests();
    const fakeCache = createFakeCacheStorage(new Map(), new Error('QuotaExceededError'));
    (globalThis as { caches?: CacheStorage }).caches = fakeCache.caches;
    setGsModuleFactory(async () => createStubModule());
    const b = await loadGhostscript();
    expect(b.cached).toBe(false);
  });

  it('reuses cached wasmBinary and factory while instantiating a fresh module per call', async () => {
    const wasmBytes = makeValidWasmBytes(48);
    delete (globalThis as { caches?: CacheStorage }).caches;
    const fetchMock = vi.fn(async () => makeStreamingResponse(wasmBytes, 48));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const created: GhostscriptModuleLike[] = [];
    const seenPrint: string[] = [];
    const factory = vi.fn(async (opts?: { print?: (t: string) => void; wasmBinary?: Uint8Array }) => {
      const idx = created.length;
      const mod: GhostscriptModuleLike = {
        callMain: vi.fn(() => {
          opts?.print?.(`instance-${idx}`);
          return 0;
        }),
        FS: {
          writeFile: vi.fn(),
          readFile: vi.fn(() => new Uint8Array()),
          unlink: vi.fn(),
        },
      };
      created.push(mod);
      return mod;
    });
    setGsModuleFactory(factory);

    const a = await loadGhostscript({ print: (s) => seenPrint.push(`a:${s}`) });
    const b = await loadGhostscript({ print: (s) => seenPrint.push(`b:${s}`) });
    expect(a.cached).toBe(false);
    expect(b.cached).toBe(true);
    expect(a.module).not.toBe(b.module);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(factory).toHaveBeenCalledTimes(2);

    a.module.callMain([]);
    b.module.callMain([]);
    expect(seenPrint).toEqual(['a:instance-0', 'b:instance-1']);

    const prepared = await prepareGhostscript();
    expect(prepared.cached).toBe(true);
    const c = await prepared.instantiate();
    expect(c).not.toBe(a.module);
    expect(c).not.toBe(b.module);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(factory).toHaveBeenCalledTimes(3);
  });

  it('loads real Ghostscript 10.06.0 from disk via initGsFromDisk', async () => {
    await initGsFromDisk();
    const stdout: string[] = [];
    const gs = await loadGhostscript({ print: (s) => stdout.push(s) });
    const rc = gs.module.callMain(['--version']);
    expect(rc).toBe(0);
    expect(stdout.join('\n')).toContain('10.06.0');
  });
});
