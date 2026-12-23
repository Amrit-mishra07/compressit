import { describe, expect, it } from 'vitest';
import { IBPS_PDF_METADATA_DATE, IBPS_SOURCE_URL, IBPS_VERIFIED_ON, PRESETS, getPresetById } from '../presets.ts';

describe('presets', () => {
  it('defines verified IBPS CRP PO/MT-XVI presets with safety KB bounds and hard binarize guards', () => {
    const photo = getPresetById('ibps-po-photo')!;
    expect(photo.widthPx).toBe(200);
    expect(photo.heightPx).toBe(230);
    expect(photo.minBytes).toBe(20 * 1024);
    expect(photo.maxBytes).toBe(50 * 1000);
    expect(photo.dpi).toBe(200);
    expect(photo.background).toBe('#FFFFFF');
    expect(photo.allowBinarize).toBe(false);
    expect(photo.sourceUrl).toBe(IBPS_SOURCE_URL);
    expect(photo.verifiedOn).toBe(IBPS_VERIFIED_ON);
    expect(IBPS_PDF_METADATA_DATE).toBe('2026-06-30');

    const sig = getPresetById('ibps-po-signature')!;
    expect(sig.widthPx).toBe(140);
    expect(sig.heightPx).toBe(60);
    expect(sig.minBytes).toBe(10 * 1024);
    expect(sig.maxBytes).toBe(20 * 1000);
    expect(sig.allowBinarize).toBe(true);

    const thumb = getPresetById('ibps-po-thumb')!;
    expect(thumb.widthPx).toBe(240);
    expect(thumb.heightPx).toBe(240);
    expect(thumb.minBytes).toBe(20 * 1024);
    expect(thumb.maxBytes).toBe(50 * 1000);
    expect(thumb.allowBinarize).toBe(false);

    const decl = getPresetById('ibps-po-declaration')!;
    expect(decl.widthPx).toBe(800);
    expect(decl.heightPx).toBe(400);
    expect(decl.minBytes).toBe(50 * 1024);
    expect(decl.maxBytes).toBe(100 * 1000);
    expect(decl.allowBinarize).toBe(true);
  });

  it('defines generic presets without fake sourceUrl or verification dates', () => {
    const generics = PRESETS.filter((p) => p.group === 'generic');
    expect(generics.length).toBe(3);
    for (const g of generics) {
      expect(g.sourceUrl).toBeUndefined();
      expect(g.verifiedOn).toBeUndefined();
    }
    expect(getPresetById('generic-form-photo')?.maxBytes).toBe(100 * 1000);
    expect(getPresetById('generic-signature')?.maxBytes).toBe(20 * 1000);
    expect(getPresetById('generic-email')?.maxBytes).toBe(1_000_000);
    expect(getPresetById('generic-email')?.formats).toEqual(['jpeg', 'png', 'webp']);
  });
});
