// Node-only Vitest helper (keeps `@types/node` out of the browser app build).
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-expect-error node built-in available under Vitest Node runner
import fs from 'node:fs';
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-expect-error node built-in available under Vitest Node runner
import path from 'node:path';
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-expect-error node built-in available under Vitest Node runner
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

export function loadWasmBytes(relPath: string): Uint8Array<ArrayBuffer> {
  const buf = fs.readFileSync(path.join(ROOT, relPath)) as Uint8Array;
  const copy = new Uint8Array(buf.byteLength);
  copy.set(buf);
  return copy;
}

export function loadWasmModule(relPath: string): WebAssembly.Module {
  return new WebAssembly.Module(loadWasmBytes(relPath));
}

export function readRepoText(relPath: string): string {
  return fs.readFileSync(path.join(ROOT, relPath), 'utf8') as string;
}
