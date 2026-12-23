import { describe, expect, it } from 'vitest';
import {
  en,
  formatDiagnostic,
  formatError,
  formatPdfDiagnostic,
  formatPdfEngineLabel,
  formatPdfError,
  formatQualityBand,
  getPresetGroupLabel,
  getPresetLabel,
} from '../en';
import { hi } from '../hi';
import {
  getLocaleFromPathname,
  isPdfPathname,
  stripLocalePrefix,
  toLocalizedPath,
} from '../index';

function extractPlaceholders(value: string): string[] {
  const matches = value.match(/\{([a-zA-Z0-9_]+)\}/g) ?? [];
  return [...new Set(matches)].sort();
}

function collectParityIssues(
  enNode: unknown,
  hiNode: unknown,
  path: string,
  issues: string[],
): void {
  if (typeof enNode === 'string') {
    if (typeof hiNode !== 'string') {
      issues.push(`${path}: expected string in hi, got ${typeof hiNode}`);
      return;
    }
    if (enNode.trim().length === 0) {
      issues.push(`${path}: empty string in en`);
    }
    if (hiNode.trim().length === 0) {
      issues.push(`${path}: empty string in hi`);
    }
    const enParams = extractPlaceholders(enNode);
    const hiParams = extractPlaceholders(hiNode);
    if (JSON.stringify(enParams) !== JSON.stringify(hiParams)) {
      issues.push(
        `${path}: placeholder mismatch — en=${JSON.stringify(enParams)} hi=${JSON.stringify(hiParams)}`,
      );
    }
    return;
  }

  if (Array.isArray(enNode)) {
    if (!Array.isArray(hiNode)) {
      issues.push(`${path}: expected array in hi`);
      return;
    }
    if (enNode.length !== hiNode.length) {
      issues.push(`${path}: array length mismatch — en=${enNode.length} hi=${hiNode.length}`);
      return;
    }
    for (let i = 0; i < enNode.length; i += 1) {
      collectParityIssues(enNode[i], hiNode[i], `${path}[${i}]`, issues);
    }
    return;
  }

  if (enNode !== null && typeof enNode === 'object') {
    if (hiNode === null || typeof hiNode !== 'object' || Array.isArray(hiNode)) {
      issues.push(`${path}: expected object in hi`);
      return;
    }
    const enRecord = enNode as Record<string, unknown>;
    const hiRecord = hiNode as Record<string, unknown>;
    const enKeys = Object.keys(enRecord).sort();
    const hiKeys = Object.keys(hiRecord).sort();

    for (const key of enKeys) {
      if (!(key in hiRecord)) {
        issues.push(`${path}.${key}: missing in hi`);
      }
    }
    for (const key of hiKeys) {
      if (!(key in enRecord)) {
        issues.push(`${path}.${key}: extra key in hi`);
      }
    }
    for (const key of enKeys) {
      if (key in hiRecord) {
        collectParityIssues(enRecord[key], hiRecord[key], path ? `${path}.${key}` : key, issues);
      }
    }
    return;
  }

  if (typeof enNode !== typeof hiNode) {
    issues.push(`${path}: type mismatch — en=${typeof enNode} hi=${typeof hiNode}`);
  }
}

describe('i18n en/hi dictionary parity', () => {
  it('matches all keys, array lengths, placeholders, and non-empty strings', () => {
    const issues: string[] = [];
    collectParityIssues(en, hi, '', issues);
    expect(issues).toEqual([]);
  });

  it('keeps brand name lowercase Latin compressit in Hindi', () => {
    expect(en.brand.name).toBe('compressit');
    expect(hi.brand.name).toBe('compressit');
  });

  it('keeps Stage 3 required sections populated and non-identical where translated', () => {
    expect(en.inAppBrowser.title).toBe('Open in Chrome or Safari');
    expect(hi.inAppBrowser.title).not.toBe(en.inAppBrowser.title);
    expect(hi.langSwitcher.hi).toBe('हिन्दी');
    expect(en.infoImage.howItWorksHeading).not.toBe(en.infoPdf.howItWorksHeading);
    expect(hi.infoImage.howItWorksHeading).not.toBe(hi.infoPdf.howItWorksHeading);
    expect(hi.seo.compressPdf200kb.headline).not.toBe(en.seo.compressPdf200kb.headline);
  });

  it('supports optional dict parameter on pure format helpers', () => {
    expect(formatQualityBand('lossless')).toBe('lossless');
    expect(formatQualityBand('lossless', hi)).toBe(hi.qualityBand.lossless);
    expect(formatDiagnostic('dpi-written', { dpi: 200 }, hi)).toContain('200');
    expect(formatError('zero-byte', 'bad', hi)).toContain('(bad)');
    expect(getPresetLabel('generic.signature', hi)).toBe(hi.presets.labels['generic.signature']);
    expect(getPresetGroupLabel('presetGroup.ibps', hi)).toBe(hi.presets.groups['presetGroup.ibps']);
    expect(formatPdfDiagnostic('pdf-already-fits', undefined, hi)).toBe(
      hi.pdf.diagnostics['pdf-already-fits'],
    );
    expect(formatPdfError('not-pdf', undefined, hi)).toBe(hi.pdf.errors['not-pdf']);
    expect(formatPdfEngineLabel('original', hi)).toBe(hi.pdf.engines.original);
  });
});

describe('locale pathname helpers', () => {
  it('detects locale from pathname', () => {
    expect(getLocaleFromPathname('/')).toBe('en');
    expect(getLocaleFromPathname('/image')).toBe('en');
    expect(getLocaleFromPathname('/pdf')).toBe('en');
    expect(getLocaleFromPathname('/compress-image-to-20kb')).toBe('en');
    expect(getLocaleFromPathname('/hi')).toBe('hi');
    expect(getLocaleFromPathname('/hi/')).toBe('hi');
    expect(getLocaleFromPathname('/hi/image')).toBe('hi');
    expect(getLocaleFromPathname('/hi/compress-pdf-to-200kb')).toBe('hi');
    expect(getLocaleFromPathname('/hindi')).toBe('en');
  });

  it('converts routes cleanly between en and hi while preserving query/hash', () => {
    expect(toLocalizedPath('/', 'hi')).toBe('/hi');
    expect(toLocalizedPath('/', 'en')).toBe('/');
    expect(toLocalizedPath('/image', 'hi')).toBe('/hi/image');
    expect(toLocalizedPath('/pdf', 'hi')).toBe('/hi/pdf');
    expect(toLocalizedPath('/compress-image-to-20kb', 'hi')).toBe('/hi/compress-image-to-20kb');
    expect(toLocalizedPath('/hi/image', 'en')).toBe('/image');
    expect(toLocalizedPath('/hi/image', 'hi')).toBe('/hi/image');
    expect(toLocalizedPath('/hi/compress-pdf-to-200kb', 'en')).toBe('/compress-pdf-to-200kb');
    expect(toLocalizedPath('/hi/compress-pdf-to-200kb', 'hi')).toBe('/hi/compress-pdf-to-200kb');
    expect(toLocalizedPath('/image?shared=1#top', 'hi')).toBe('/hi/image?shared=1#top');
    expect(toLocalizedPath('/hi/pdf?shared=1#faq', 'en')).toBe('/pdf?shared=1#faq');
  });

  it('strips locale prefix and identifies PDF routes', () => {
    expect(stripLocalePrefix('/hi/image')).toBe('/image');
    expect(stripLocalePrefix('/hi')).toBe('/');
    expect(stripLocalePrefix('/compress-pdf-to-200kb')).toBe('/compress-pdf-to-200kb');
    expect(isPdfPathname('/pdf')).toBe(true);
    expect(isPdfPathname('/hi/pdf')).toBe(true);
    expect(isPdfPathname('/compress-pdf-to-200kb')).toBe(true);
    expect(isPdfPathname('/hi/compress-pdf-to-200kb')).toBe(true);
    expect(isPdfPathname('/image')).toBe(false);
    expect(isPdfPathname('/hi/compress-image-to-50kb')).toBe(false);
  });
});
