import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  consumeSharedFiles,
  isShareTargetLikelySupported,
  SHARE_TARGET_KEY,
  SHARE_TARGET_STORE_NAME,
} from '../shareTarget';

interface MockDbState {
  store: Map<string, unknown>;
  deleteCalls: number;
  getCalls: number;
  failOnGet: boolean;
  closed: boolean;
}

function installMockIndexedDb(state: MockDbState) {
  const createRequest = <T,>(run: (req: { result: T; error: Error | null; onsuccess: (() => void) | null; onerror: (() => void) | null }) => void) => {
    const req = {
      result: undefined as T,
      error: null as Error | null,
      onsuccess: null as (() => void) | null,
      onerror: null as (() => void) | null,
    };
    queueMicrotask(() => run(req));
    return req;
  };

  const mockIndexedDB = {
    open: () => {
      const openReq = {
        result: null as unknown,
        error: null as Error | null,
        onupgradeneeded: null as (() => void) | null,
        onsuccess: null as (() => void) | null,
        onerror: null as (() => void) | null,
      };

      const db = {
        objectStoreNames: {
          contains: (name: string) => name === SHARE_TARGET_STORE_NAME,
        },
        createObjectStore: () => undefined,
        close: () => {
          state.closed = true;
        },
        transaction: () => {
          const tx = {
            error: null as Error | null,
            oncomplete: null as (() => void) | null,
            onerror: null as (() => void) | null,
            onabort: null as (() => void) | null,
            objectStore: () => ({
              get: (key: string) => {
                state.getCalls += 1;
                return createRequest<unknown>((req) => {
                  if (state.failOnGet) {
                    req.error = new Error('Simulated IDB read failure');
                    req.onerror?.();
                    tx.error = req.error;
                    tx.onerror?.();
                    return;
                  }
                  req.result = state.store.get(key);
                  req.onsuccess?.();
                  queueMicrotask(() => tx.oncomplete?.());
                });
              },
              delete: (key: string) => {
                state.deleteCalls += 1;
                state.store.delete(key);
                return createRequest<undefined>((req) => {
                  req.result = undefined;
                  req.onsuccess?.();
                });
              },
            }),
          };
          return tx;
        },
      };

      queueMicrotask(() => {
        openReq.result = db;
        openReq.onsuccess?.();
      });

      return openReq;
    },
  };

  vi.stubGlobal('indexedDB', mockIndexedDB);
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('consumeSharedFiles', () => {
  it('returns empty array when indexedDB is unavailable', async () => {
    vi.stubGlobal('indexedDB', undefined);
    await expect(consumeSharedFiles('image')).resolves.toEqual([]);
  });

  it('returns matching image files and immediately deletes the stored record', async () => {
    const img = new File([new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00])], 'photo.jpg', {
      type: 'image/jpeg',
    });
    const state: MockDbState = {
      store: new Map([[SHARE_TARGET_KEY, { kind: 'image', files: [img], createdAt: Date.now() }]]),
      deleteCalls: 0,
      getCalls: 0,
      failOnGet: false,
      closed: false,
    };
    installMockIndexedDb(state);

    const files = await consumeSharedFiles('image');
    expect(files).toHaveLength(1);
    expect(files[0]?.name).toBe('photo.jpg');
    expect(state.store.has(SHARE_TARGET_KEY)).toBe(false);
    expect(state.deleteCalls).toBeGreaterThanOrEqual(1);
    expect(state.closed).toBe(true);

    // Calling again finds nothing.
    await expect(consumeSharedFiles('image')).resolves.toEqual([]);
  });

  it('returns matching pdf files and sniffs %PDF- magic bytes', async () => {
    const pdf = new File([new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37])], 'scan.bin', {
      type: 'application/octet-stream',
    });
    const notPdf = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d])], 'fake.png', {
      type: 'image/png',
    });
    const state: MockDbState = {
      store: new Map([[SHARE_TARGET_KEY, { kind: 'pdf', files: [pdf, notPdf], createdAt: Date.now() }]]),
      deleteCalls: 0,
      getCalls: 0,
      failOnGet: false,
      closed: false,
    };
    installMockIndexedDb(state);

    const files = await consumeSharedFiles('pdf');
    expect(files).toHaveLength(1);
    expect(files[0]?.name).toBe('scan.bin');
    expect(state.store.has(SHARE_TARGET_KEY)).toBe(false);
    expect(state.deleteCalls).toBeGreaterThanOrEqual(1);
  });

  it('deletes the record and returns empty array on kind mismatch', async () => {
    const pdf = new File(['%PDF-1.4'], 'doc.pdf', { type: 'application/pdf' });
    const state: MockDbState = {
      store: new Map([[SHARE_TARGET_KEY, { kind: 'pdf', files: [pdf], createdAt: Date.now() }]]),
      deleteCalls: 0,
      getCalls: 0,
      failOnGet: false,
      closed: false,
    };
    installMockIndexedDb(state);

    await expect(consumeSharedFiles('image')).resolves.toEqual([]);
    expect(state.store.has(SHARE_TARGET_KEY)).toBe(false);
    expect(state.deleteCalls).toBeGreaterThanOrEqual(1);
  });

  it('deletes the record and returns empty array on read error', async () => {
    const img = new File(['abc'], 'a.jpg', { type: 'image/jpeg' });
    const state: MockDbState = {
      store: new Map([[SHARE_TARGET_KEY, { kind: 'image', files: [img], createdAt: Date.now() }]]),
      deleteCalls: 0,
      getCalls: 0,
      failOnGet: true,
      closed: false,
    };
    installMockIndexedDb(state);

    await expect(consumeSharedFiles('image')).resolves.toEqual([]);
    expect(state.store.has(SHARE_TARGET_KEY)).toBe(false);
    expect(state.deleteCalls).toBeGreaterThanOrEqual(1);
    expect(state.closed).toBe(true);
  });
});

describe('isShareTargetLikelySupported', () => {
  it('returns true for Android Chrome and Android Edge', () => {
    expect(
      isShareTargetLikelySupported({
        userAgent:
          'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36',
      }),
    ).toBe(true);
    expect(
      isShareTargetLikelySupported({
        userAgent:
          'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36 EdgA/130.0.0.0',
      }),
    ).toBe(true);
  });

  it('returns false for desktop browsers, iOS Safari, Android Firefox, and WebViews', () => {
    expect(
      isShareTargetLikelySupported({
        userAgent:
          'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
      }),
    ).toBe(false);
    expect(
      isShareTargetLikelySupported({
        userAgent:
          'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
      }),
    ).toBe(false);
    expect(
      isShareTargetLikelySupported({
        userAgent:
          'Mozilla/5.0 (Android 14; Mobile; rv:131.0) Gecko/131.0 Firefox/131.0',
      }),
    ).toBe(false);
    expect(
      isShareTargetLikelySupported({
        userAgent:
          'Mozilla/5.0 (Linux; Android 14; Pixel 8; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/130.0.0.0 Mobile Safari/537.36',
      }),
    ).toBe(false);
  });
});
