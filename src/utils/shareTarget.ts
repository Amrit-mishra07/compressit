export const SHARE_TARGET_DB_NAME = 'compressit-share-target';
export const SHARE_TARGET_DB_VERSION = 1;
export const SHARE_TARGET_STORE_NAME = 'pending';
export const SHARE_TARGET_KEY = 'latest';

export interface ShareTargetRecord {
  kind: 'image' | 'pdf';
  files: File[];
  createdAt: number;
}

const PDF_MAGIC = [0x25, 0x50, 0x44, 0x46, 0x2d]; // %PDF-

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

async function sniffIsPdf(file: File): Promise<boolean> {
  if (file.type === 'application/pdf') {
    return true;
  }
  if (file.name.toLowerCase().endsWith('.pdf')) {
    return true;
  }
  try {
    if (typeof file.slice === 'function') {
      const header = new Uint8Array(await file.slice(0, 5).arrayBuffer());
      if (header.length >= 5) {
        return PDF_MAGIC.every((byte, idx) => header[idx] === byte);
      }
    }
  } catch {
    // Ignore read errors and fall through to false.
  }
  return false;
}

function isFileLike(value: unknown): value is File {
  return (
    typeof File !== 'undefined' &&
    value instanceof File
  );
}

/**
 * Reads any pending files stored by the service worker's /share-target POST
 * handler and IMMEDIATELY deletes the stored record from IndexedDB inside the
 * same transaction (and best-effort cleanup on errors) so shared files never linger.
 */
export async function consumeSharedFiles(expectedKind: 'image' | 'pdf'): Promise<File[]> {
  if (typeof indexedDB === 'undefined') {
    return [];
  }

  let db: IDBDatabase | null = null;
  let rawRecord: unknown = undefined;

  try {
    db = await openShareTargetDb();
    rawRecord = await new Promise<unknown>((resolve, reject) => {
      const tx = db!.transaction(SHARE_TARGET_STORE_NAME, 'readwrite');
      const store = tx.objectStore(SHARE_TARGET_STORE_NAME);
      let settledValue: unknown = undefined;

      const getReq = store.get(SHARE_TARGET_KEY);
      getReq.onsuccess = () => {
        settledValue = getReq.result;
        try {
          store.delete(SHARE_TARGET_KEY);
        } catch {
          // Best-effort deletion inside same transaction.
        }
      };
      getReq.onerror = () => {
        try {
          store.delete(SHARE_TARGET_KEY);
        } catch {
          // Best-effort deletion even when read fails.
        }
        reject(getReq.error ?? new Error('Failed to read pending share target record'));
      };

      tx.oncomplete = () => resolve(settledValue);
      tx.onerror = () => reject(tx.error ?? new Error('Share target read/delete transaction failed'));
      tx.onabort = () => reject(tx.error ?? new Error('Share target read/delete transaction aborted'));
    });
  } catch {
    return [];
  } finally {
    if (db) {
      try {
        const cleanupTx = db.transaction(SHARE_TARGET_STORE_NAME, 'readwrite');
        cleanupTx.objectStore(SHARE_TARGET_STORE_NAME).delete(SHARE_TARGET_KEY);
      } catch {
        // Already deleted or transaction unavailable.
      }
      try {
        db.close();
      } catch {
        // Ignore close errors.
      }
    }
  }

  if (!rawRecord || typeof rawRecord !== 'object') {
    return [];
  }

  const record = rawRecord as Partial<ShareTargetRecord>;
  if (record.kind !== expectedKind || !Array.isArray(record.files)) {
    return [];
  }

  const validFiles = record.files.filter((item): item is File => isFileLike(item) && item.size > 0);
  if (validFiles.length === 0) {
    return [];
  }

  const matched: File[] = [];
  for (const file of validFiles) {
    const isPdf = await sniffIsPdf(file);
    if (expectedKind === 'pdf' ? isPdf : !isPdf) {
      matched.push(file);
    }
  }
  return matched;
}

/**
 * Returns true only on Android Chrome/Chromium browsers (excluding WebViews),
 * where installed PWA Web Share Target is expected to be supported.
 * Used only to decide whether to show a calm helper hint.
 */
export function isShareTargetLikelySupported(nav?: { userAgent?: string } | null): boolean {
  const target = nav === undefined ? (typeof navigator !== 'undefined' ? navigator : undefined) : nav;
  const ua = target?.userAgent ?? '';
  if (!ua) {
    return false;
  }
  const isAndroid = /\bAndroid\b/i.test(ua);
  const isChromium = /\b(?:Chrome|Chromium|EdgA)\/\d+/i.test(ua);
  const isExcluded = /\b(?:Firefox|FxiOS|OPR|Opera Mini|SamsungBrowser)\b/i.test(ua) || /;\s*wv\)/i.test(ua);
  return isAndroid && isChromium && !isExcluded;
}
