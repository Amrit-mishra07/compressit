import { describe, expect, it } from 'vitest';
import { checkFilename, dedupeFilenames, sanitizeFilename } from '../filename.ts';

describe('filename', () => {
  it('flags spaces, non-ASCII, special chars, double ext, length, leading dot, pattern, and ext mismatch', () => {
    const devanagari = checkFilename('फोटो 1!.png.jpg', 'jpeg', '^[a-z0-9]+\\.jpg$');
    expect(devanagari.isRisky).toBe(true);
    expect(devanagari.reasons).toContain('spaces');
    expect(devanagari.reasons).toContain('non-ascii');
    expect(devanagari.reasons).toContain('special-chars');
    expect(devanagari.reasons).toContain('double-ext');
    expect(devanagari.reasons).toContain('pattern-mismatch');

    const mismatch = checkFilename('avatar.png', 'jpeg');
    expect(mismatch.reasons).toContain('ext-mismatch');
    expect(mismatch.safeAscii).toBe('avatar.jpg');

    const hidden = checkFilename('.hidden.jpg', 'jpeg');
    expect(hidden.reasons).toContain('leading-dot');

    const longName = checkFilename(`${'a'.repeat(65)}.jpg`, 'jpeg');
    expect(longName.reasons).toContain('too-long');
    expect(longName.safeAscii.length).toBeLessThanOrEqual(64);

    // Versioned filename should NOT trigger double-ext
    const cleanVersioned = checkFilename('my.photo.v2.jpg', 'jpeg');
    expect(cleanVersioned.isRisky).toBe(false);

    const exeDouble = checkFilename('scan.jpg.exe', 'jpeg');
    expect(exeDouble.reasons).toContain('double-ext');
    expect(exeDouble.reasons).toContain('ext-mismatch');
  });

  it('sanitizes filenames deterministically to safe ASCII slugs <= 64 chars', () => {
    expect(sanitizeFilename('फोटो.jpg', 'jpg')).toBe('image.jpg');
    expect(sanitizeFilename('फोटो.pdf', 'pdf')).toBe('document.pdf');
    expect(sanitizeFilename('Café Photo #1!.png.jpg', 'jpg')).toBe('cafe-photo-1.jpg');
    expect(sanitizeFilename(`${'x'.repeat(100)}.jpeg`, 'jpg').length).toBe(64);
  });

  it('dedupes filenames case-insensitively without colliding with existing suffixes', () => {
    expect(dedupeFilenames(['Photo.jpg', 'photo.jpg', 'photo-2.jpg', 'PHOTO.jpg'])).toEqual([
      'Photo.jpg',
      'photo-2.jpg',
      'photo-2-2.jpg',
      'PHOTO-3.jpg',
    ]);
  });
});
