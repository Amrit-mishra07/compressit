import { useEffect, useState } from 'react';

export type ObjectUrlSource = Blob | ArrayBuffer | Uint8Array | null | undefined;

/**
 * Creates a managed object URL for a Blob/ArrayBuffer/Uint8Array and revokes it
 * automatically whenever the source changes or the component unmounts.
 * Safe under React StrictMode double-effects.
 */
export function useObjectUrl(source: ObjectUrlSource, mime?: string): string | undefined {
  const [url, setUrl] = useState<string | undefined>(undefined);

  useEffect(() => {
    if (!source) {
      setUrl(undefined);
      return;
    }

    let blob: Blob;
    if (source instanceof Blob) {
      blob = source;
    } else if (source instanceof Uint8Array) {
      const copy = new Uint8Array(source.byteLength);
      copy.set(source);
      blob = new Blob([copy.buffer], { type: mime ?? 'application/octet-stream' });
    } else {
      blob = new Blob([source], { type: mime ?? 'application/octet-stream' });
    }

    const created = URL.createObjectURL(blob);
    setUrl(created);

    return () => {
      URL.revokeObjectURL(created);
    };
  }, [source, mime]);

  return url;
}
