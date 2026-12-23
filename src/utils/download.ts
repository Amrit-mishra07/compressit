const trackedUrls = new Set<string>();

function toOwnedBlobPart(bytes: Uint8Array | ArrayBuffer): ArrayBuffer {
  if (bytes instanceof ArrayBuffer) {
    return bytes;
  }
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

export function createTrackedUrl(bytes: Uint8Array | ArrayBuffer, mime: string): string {
  const blob = new Blob([toOwnedBlobPart(bytes)], { type: mime });
  const url = URL.createObjectURL(blob);
  trackedUrls.add(url);
  return url;
}

export function revokeTrackedUrl(url: string | null | undefined): void {
  if (!url) return;
  if (trackedUrls.delete(url)) {
    URL.revokeObjectURL(url);
  }
}

export function revokeAllTrackedUrls(): void {
  for (const url of trackedUrls) {
    URL.revokeObjectURL(url);
  }
  trackedUrls.clear();
}

export function getTrackedUrlCount(): number {
  return trackedUrls.size;
}

export function canShareFile(file: File): boolean {
  if (typeof navigator === 'undefined' || typeof navigator.canShare !== 'function') {
    return false;
  }
  try {
    return Boolean(navigator.canShare({ files: [file] }));
  } catch {
    return false;
  }
}

export async function shareFile(file: File): Promise<boolean> {
  if (!canShareFile(file) || typeof navigator.share !== 'function') {
    return false;
  }
  try {
    await navigator.share({ files: [file] });
    return true;
  } catch {
    return false;
  }
}

export function triggerDownload(
  bytes: Uint8Array | ArrayBuffer,
  filename: string,
  mime: string,
  revokeDelayMs = 1000,
): void {
  if (typeof document === 'undefined') return;
  const url = createTrackedUrl(bytes, mime);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.rel = 'noopener';
  anchor.hidden = true;
  document.body.appendChild(anchor);
  try {
    anchor.click();
  } finally {
    anchor.remove();
    if (revokeDelayMs <= 0) {
      revokeTrackedUrl(url);
    } else {
      globalThis.setTimeout(() => revokeTrackedUrl(url), revokeDelayMs);
    }
  }
}
