import type { DetectedFormat, FilenameCheckResult } from '../types/index.ts';

const MAX_SAFE_FILENAME_LEN = 64;

const KNOWN_DOUBLE_EXTS = new Set([
  'jpg',
  'jpeg',
  'png',
  'webp',
  'gif',
  'bmp',
  'tif',
  'tiff',
  'heic',
  'heif',
  'pdf',
  'exe',
  'sh',
  'bat',
  'cmd',
  'com',
  'php',
  'js',
  'mjs',
  'html',
  'htm',
  'svg',
  'zip',
  'doc',
  'docx',
  'txt',
]);

const FORMAT_EXTENSIONS: Record<DetectedFormat, readonly string[]> = {
  jpeg: ['jpg', 'jpeg'],
  png: ['png'],
  apng: ['png', 'apng'],
  webp: ['webp'],
  'webp-anim': ['webp'],
  heic: ['heic', 'heif'],
  gif: ['gif'],
  bmp: ['bmp'],
  tiff: ['tif', 'tiff'],
  pdf: ['pdf'],
  unknown: [],
};

const DEFAULT_EXT_FOR_FORMAT: Record<DetectedFormat, string> = {
  jpeg: 'jpg',
  png: 'png',
  apng: 'png',
  webp: 'webp',
  'webp-anim': 'webp',
  heic: 'heic',
  gif: 'gif',
  bmp: 'bmp',
  tiff: 'tiff',
  pdf: 'pdf',
  unknown: 'jpg',
};

function basename(name: string): string {
  const parts = name.split(/[/\\]/);
  return parts[parts.length - 1] ?? name;
}

export function getExtension(name: string): string {
  const base = basename(name);
  const dot = base.lastIndexOf('.');
  if (dot <= 0 || dot === base.length - 1) return '';
  return base.slice(dot + 1).toLowerCase();
}

function splitStemAndExt(name: string): { stem: string; ext: string } {
  const base = basename(name);
  const dot = base.lastIndexOf('.');
  if (dot <= 0 || dot === base.length - 1) {
    return { stem: base, ext: '' };
  }
  return { stem: base.slice(0, dot), ext: base.slice(dot + 1) };
}

export function formatMatchesExtension(
  detectedFormat: DetectedFormat,
  extension: string,
): boolean {
  if (detectedFormat === 'unknown' || !extension) return true;
  const allowed = FORMAT_EXTENSIONS[detectedFormat];
  return allowed.includes(extension.toLowerCase());
}

export function checkFilename(
  name: string,
  detectedFormat: DetectedFormat,
  pattern?: string,
): FilenameCheckResult {
  const base = basename(name);
  const reasons: FilenameCheckResult['reasons'] = [];

  if (base.startsWith('.')) {
    reasons.push('leading-dot');
  }
  if (/\s/.test(base)) {
    reasons.push('spaces');
  }
  if (/[^\x00-\x7f]/.test(base)) {
    reasons.push('non-ascii');
  }
  // ASCII chars outside [A-Za-z0-9._-] and whitespace
  if (/[\x00-\x1f\x7f!"#$%&'()*+,/:;<=>?@[\\\]^`{|}~]/.test(base)) {
    reasons.push('special-chars');
  }

  // Double extension check (e.g. photo.jpg.exe or scan.png.jpg)
  const segments = base.split('.');
  if (segments.length >= 3) {
    const penultimate = (segments[segments.length - 2] ?? '').toLowerCase();
    const last = (segments[segments.length - 1] ?? '').toLowerCase();
    if (KNOWN_DOUBLE_EXTS.has(penultimate) && KNOWN_DOUBLE_EXTS.has(last)) {
      reasons.push('double-ext');
    }
  }

  if (base.length > MAX_SAFE_FILENAME_LEN) {
    reasons.push('too-long');
  }

  const ext = getExtension(base);
  if (detectedFormat !== 'unknown' && ext && !formatMatchesExtension(detectedFormat, ext)) {
    reasons.push('ext-mismatch');
  }

  if (pattern) {
    try {
      const re = new RegExp(pattern);
      if (!re.test(base)) {
        reasons.push('pattern-mismatch');
      }
    } catch {
      // Ignore invalid caller-supplied regex rather than crashing validation
    }
  }

  const targetExt =
    detectedFormat !== 'unknown' ? DEFAULT_EXT_FOR_FORMAT[detectedFormat] : ext || 'jpg';
  const safeAscii = sanitizeFilename(base, targetExt);

  return {
    original: base,
    safeAscii,
    isRisky: reasons.length > 0,
    reasons,
  };
}

export function sanitizeFilename(name: string, targetExt: string): string {
  const cleanExt = targetExt.replace(/^\.+/, '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const { stem } = splitStemAndExt(name);

  // Strip combining marks after NFKD so accented Latin maps cleanly to ASCII.
  let slug = stem
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();

  // Strip intermediate known extensions left by double extensions (e.g. "photo.png.jpg" -> "photo")
  const dotParts = slug.split('.').filter(Boolean);
  while (dotParts.length > 1) {
    const lastPart = dotParts[dotParts.length - 1] ?? '';
    if (KNOWN_DOUBLE_EXTS.has(lastPart)) {
      dotParts.pop();
    } else {
      break;
    }
  }
  slug = dotParts.join('-');

  slug = slug
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/_{2,}/g, '_')
    .replace(/^[-_]+|[-_]+$/g, '');

  if (!slug) {
    slug = cleanExt === 'pdf' ? 'document' : 'image';
  }

  const suffix = cleanExt ? `.${cleanExt}` : '';
  const maxStemLen = Math.max(1, MAX_SAFE_FILENAME_LEN - suffix.length);
  if (slug.length > maxStemLen) {
    slug = slug.slice(0, maxStemLen).replace(/[-_]+$/g, '') || 'file';
  }
  return `${slug}${suffix}`;
}

export function dedupeFilenames(names: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];

  for (const rawName of names) {
    const base = basename(rawName);
    const key = base.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      result.push(base);
      continue;
    }

    const { stem, ext } = splitStemAndExt(base);
    const suffix = ext ? `.${ext}` : '';
    let counter = 2;
    while (true) {
      const candidate = `${stem}-${counter}${suffix}`;
      const candKey = candidate.toLowerCase();
      if (!seen.has(candKey)) {
        seen.add(candKey);
        result.push(candidate);
        break;
      }
      counter++;
    }
  }

  return result;
}
