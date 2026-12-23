/// <reference lib="webworker" />

import type { WorkboxPlugin } from 'workbox-core';
import { ExpirationPlugin } from 'workbox-expiration';
import {
  cleanupOutdatedCaches,
  matchPrecache,
  precacheAndRoute,
  type PrecacheEntry,
} from 'workbox-precaching';
import { NavigationRoute, registerRoute } from 'workbox-routing';
import { CacheFirst } from 'workbox-strategies';

declare const self: ServiceWorkerGlobalScope & {
  __WB_MANIFEST: Array<PrecacheEntry | string>;
};

const RUNTIME_ASSETS_CACHE = 'compressit-runtime-assets-v1';
const PDFJS_ASSETS_CACHE = 'compressit-pdfjs-v1';
const SHARE_TARGET_DB_NAME = 'compressit-share-target';
const SHARE_TARGET_DB_VERSION = 1;
const SHARE_TARGET_STORE_NAME = 'pending';
const SHARE_TARGET_KEY = 'latest';
const THIRTY_DAYS_SECONDS = 30 * 24 * 60 * 60;

const PDF_MAGIC = [0x25, 0x50, 0x44, 0x46, 0x2d]; // %PDF-

const networkFallbackOnCacheError: WorkboxPlugin = {
  handlerDidError: async ({ request }) => {
    return fetch(request);
  },
};

cleanupOutdatedCaches();
precacheAndRoute(self.__WB_MANIFEST);

// Runtime CacheFirst for codec WASM, heic-to, pdf.js workers/chunks, and local Rust WASM.
// Intentionally excludes /wasm/gs/* so src/pdf/gsLoader.ts (compressit-gs-v1) remains the single owner of gs.wasm.
registerRoute(
  ({ url, request }) => {
    if (request.method !== 'GET' || url.origin !== self.location.origin) {
      return false;
    }
    const { pathname } = url;
    if (pathname.startsWith('/wasm/gs/')) {
      return false;
    }
    if (pathname === '/wasm/quantette.wasm' || pathname === '/wasm/ssimulacra2.wasm') {
      return true;
    }
    if (pathname.startsWith('/assets/')) {
      return (
        pathname.endsWith('.wasm') ||
        /^\/assets\/heic-to-.*\.js$/.test(pathname) ||
        /^\/assets\/hi-.*\.js$/.test(pathname) ||
        /^\/assets\/jpeg-js-.*\.js$/.test(pathname) ||
        /^\/assets\/webp_enc.*\.js$/.test(pathname) ||
        /^\/assets\/workbox-window.*\.js$/.test(pathname) ||
        /^\/assets\/pdf\.worker-.*\.js$/.test(pathname) ||
        /^\/assets\/pdf-.*\.js$/.test(pathname)
      );
    }
    return false;
  },
  new CacheFirst({
    cacheName: RUNTIME_ASSETS_CACHE,
    plugins: [
      new ExpirationPlugin({
        maxEntries: 40,
        maxAgeSeconds: THIRTY_DAYS_SECONDS,
        purgeOnQuotaError: true,
      }),
      networkFallbackOnCacheError,
    ],
  }),
);

// Runtime CacheFirst for PDF.js static assets (cmaps, standard_fonts, iccs, wasm).
registerRoute(
  ({ url, request }) => {
    if (request.method !== 'GET' || url.origin !== self.location.origin) {
      return false;
    }
    return /^\/pdfjs\/(?:cmaps|standard_fonts|iccs|wasm)\//.test(url.pathname);
  },
  new CacheFirst({
    cacheName: PDFJS_ASSETS_CACHE,
    plugins: [
      new ExpirationPlugin({
        maxEntries: 220,
        maxAgeSeconds: THIRTY_DAYS_SECONDS,
        purgeOnQuotaError: true,
      }),
      networkFallbackOnCacheError,
    ],
  }),
);

// Navigation handler: network-first for same-origin navigations so prerendered
// route HTML and <meta name="description"> are always served when online,
// falling back to precached route HTML -> /index.html when offline.
registerRoute(
  new NavigationRoute(
    async ({ request, url }) => {
      if (url.origin === self.location.origin) {
        try {
          return await fetch(request);
        } catch {
          // Offline or network error; fall back to precached HTML below.
        }
      } else {
        return fetch(request);
      }

      const normalized =
        url.pathname.length > 1 ? url.pathname.replace(/\/+$/, '') : '/';
      const candidates =
        normalized === '/'
          ? ['/index.html']
          : [`${normalized}/index.html`, `${normalized}.html`, normalized, '/index.html'];

      for (const candidate of candidates) {
        try {
          const cached = await matchPrecache(candidate);
          if (cached) {
            return cached;
          }
        } catch {
          // Cache evicted or unavailable; continue to next candidate.
        }
      }

      return Response.error();
    },
    {
      denylist: [
        /^\/share-target(?:\/|$)/,
        /^\/wasm\//,
        /^\/pdfjs\//,
        /^\/assets\//,
      ],
    },
  ),
);

interface ShareTargetRecord {
  kind: 'image' | 'pdf';
  files: File[];
  createdAt: number;
}

async function isPdfFile(file: File): Promise<boolean> {
  if (file.type === 'application/pdf') {
    return true;
  }
  if (file.name.toLowerCase().endsWith('.pdf')) {
    return true;
  }
  try {
    const header = new Uint8Array(await file.slice(0, 5).arrayBuffer());
    if (header.length < 5) {
      return false;
    }
    return PDF_MAGIC.every((byte, idx) => header[idx] === byte);
  } catch {
    return false;
  }
}

function openShareTargetDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(SHARE_TARGET_DB_NAME, SHARE_TARGET_DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(SHARE_TARGET_STORE_NAME)) {
        db.createObjectStore(SHARE_TARGET_STORE_NAME);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Failed to open share target DB'));
  });
}

async function writePendingShare(record: ShareTargetRecord | null): Promise<void> {
  const db = await openShareTargetDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(SHARE_TARGET_STORE_NAME, 'readwrite');
      const store = tx.objectStore(SHARE_TARGET_STORE_NAME);
      if (record === null) {
        store.delete(SHARE_TARGET_KEY);
      } else {
        store.put(record, SHARE_TARGET_KEY);
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('Share target IDB transaction failed'));
      tx.onabort = () => reject(tx.error ?? new Error('Share target IDB transaction aborted'));
    });
  } finally {
    db.close();
  }
}

async function handleShareTarget(request: Request): Promise<Response> {
  let targetPath = '/image?shared=1';

  try {
    const formData = await request.formData();
    const rawEntries = formData.getAll('files');
    const files: File[] = [];

    for (const entry of rawEntries) {
      if (entry instanceof File && entry.size > 0) {
        files.push(entry);
      }
    }

    if (files.length === 0) {
      await writePendingShare(null).catch(() => undefined);
    } else {
      const pdfFlags = await Promise.all(files.map((file) => isPdfFile(file)));
      const firstIsPdf = pdfFlags[0] === true;
      const kind: 'image' | 'pdf' = firstIsPdf ? 'pdf' : 'image';
      const matchingFiles = files.filter((_, idx) => (kind === 'pdf' ? pdfFlags[idx] : !pdfFlags[idx]));
      targetPath = kind === 'pdf' ? '/pdf?shared=1' : '/image?shared=1';

      if (matchingFiles.length > 0) {
        await writePendingShare({
          kind,
          files: matchingFiles,
          createdAt: Date.now(),
        });
      } else {
        await writePendingShare(null).catch(() => undefined);
      }
    }
  } catch {
    await writePendingShare(null).catch(() => undefined);
  }

  return Response.redirect(new URL(targetPath, self.location.origin).toString(), 303);
}

// Intercept Web Share Target POST locally before router; zero bytes leave the device.
self.addEventListener('fetch', (event: FetchEvent) => {
  const { request } = event;
  if (request.method !== 'POST') {
    return;
  }
  const url = new URL(request.url);
  if (url.origin === self.location.origin && (url.pathname === '/share-target' || url.pathname === '/share-target/')) {
    event.respondWith(handleShareTarget(request));
  }
});

// Explicit prompt-only SW activation when the user clicks Update.
self.addEventListener('message', (event: ExtendableMessageEvent) => {
  const data = event.data as { type?: unknown } | null | undefined;
  if (data && data.type === 'SKIP_WAITING') {
    void self.skipWaiting();
  }
});
