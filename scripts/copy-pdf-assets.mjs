import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(scriptDir, '..');

const gsSrcDir = path.join(rootDir, 'node_modules', '@okathira', 'ghostpdl-wasm', 'dist');
const gsDstDir = path.join(rootDir, 'public', 'wasm', 'gs');

const pdfjsRoot = path.join(rootDir, 'node_modules', 'pdfjs-dist');
const pdfjsDstRoot = path.join(rootDir, 'public', 'pdfjs');

const WASM_EXCLUDE_PATTERNS = [
  /^quickjs-eval\./,
  /_nowasm_fallback\.js$/,
  /^LICENSE_QUICKJS$/,
  /^LICENSE_PDFJS_QUICKJS$/,
];

function isExcludedWasmFile(filename) {
  return WASM_EXCLUDE_PATTERNS.some((pattern) => pattern.test(filename));
}

function copyFileIfNeeded(src, dst) {
  const srcStat = fs.statSync(src);
  if (fs.existsSync(dst)) {
    const dstStat = fs.statSync(dst);
    if (dstStat.isFile() && dstStat.size === srcStat.size) {
      return { copied: false, bytes: srcStat.size };
    }
  }
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.copyFileSync(src, dst);
  return { copied: true, bytes: srcStat.size };
}

function copyDirectory(srcDir, dstDir, filterFn = () => true, removeExcluded = false) {
  if (!fs.existsSync(srcDir)) {
    throw new Error(`Missing required source directory: ${path.relative(rootDir, srcDir)}`);
  }
  fs.mkdirSync(dstDir, { recursive: true });

  let files = 0;
  let copied = 0;
  let removed = 0;
  let bytes = 0;

  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    if (!filterFn(entry.name)) continue;
    const result = copyFileIfNeeded(
      path.join(srcDir, entry.name),
      path.join(dstDir, entry.name),
    );
    files += 1;
    bytes += result.bytes;
    if (result.copied) copied += 1;
  }

  if (removeExcluded) {
    for (const entry of fs.readdirSync(dstDir, { withFileTypes: true })) {
      if (!entry.isFile()) continue;
      if (!filterFn(entry.name)) {
        fs.unlinkSync(path.join(dstDir, entry.name));
        removed += 1;
      }
    }
  }

  return { files, copied, removed, bytes };
}

function copyNamedFiles(srcDir, dstDir, filenames) {
  fs.mkdirSync(dstDir, { recursive: true });
  let files = 0;
  let copied = 0;
  let bytes = 0;

  for (const name of filenames) {
    const src = path.join(srcDir, name);
    if (!fs.existsSync(src)) {
      throw new Error(`Missing required source file: ${path.relative(rootDir, src)}`);
    }
    const result = copyFileIfNeeded(src, path.join(dstDir, name));
    files += 1;
    bytes += result.bytes;
    if (result.copied) copied += 1;
  }

  return { files, copied, removed: 0, bytes };
}

const groups = [
  {
    label: 'wasm/gs',
    ...copyNamedFiles(gsSrcDir, gsDstDir, ['gs.js', 'gs.wasm']),
  },
  {
    label: 'pdfjs/cmaps',
    ...copyDirectory(path.join(pdfjsRoot, 'cmaps'), path.join(pdfjsDstRoot, 'cmaps')),
  },
  {
    label: 'pdfjs/standard_fonts',
    ...copyDirectory(
      path.join(pdfjsRoot, 'standard_fonts'),
      path.join(pdfjsDstRoot, 'standard_fonts'),
    ),
  },
  {
    label: 'pdfjs/iccs',
    ...copyDirectory(path.join(pdfjsRoot, 'iccs'), path.join(pdfjsDstRoot, 'iccs')),
  },
  {
    label: 'pdfjs/wasm',
    ...copyDirectory(
      path.join(pdfjsRoot, 'wasm'),
      path.join(pdfjsDstRoot, 'wasm'),
      (name) => !isExcludedWasmFile(name),
      true,
    ),
  },
];

const totalCopied = groups.reduce((acc, g) => acc + g.copied, 0);
const totalRemoved = groups.reduce((acc, g) => acc + g.removed, 0);

if (totalCopied > 0 || totalRemoved > 0) {
  const parts = groups.map((g) => `${g.label}: ${g.files} files (${g.bytes} B, ${g.copied} copied)`);
  const extra = totalRemoved > 0 ? `, ${totalRemoved} excluded removed` : '';
  console.log(`[pdf-assets] ${parts.join('; ')}${extra}`);
} else {
  console.log('[pdf-assets] up to date');
}
