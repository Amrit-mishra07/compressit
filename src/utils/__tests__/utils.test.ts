import { unzipSync } from 'fflate';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  getConcurrency,
  getMaxBatchCount,
  isAndroid,
  isIosOrIpadOs,
  isMobileDevice,
} from '../device.ts';
import {
  canShareFile,
  createTrackedUrl,
  getTrackedUrlCount,
  revokeAllTrackedUrls,
  revokeTrackedUrl,
  shareFile,
} from '../download.ts';
import { classifyQualityBand } from '../qualityWords.ts';
import { buildStoreZip } from '../zip.ts';

describe('utils/device', () => {
  it('detects iOS and iPadOS desktop-mode UA without matching touch Windows laptops', () => {
    expect(isIosOrIpadOs({ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)' })).toBe(true);
    expect(isIosOrIpadOs({ userAgent: 'Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X)' })).toBe(true);
    expect(
      isIosOrIpadOs({
        userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)',
        platform: 'MacIntel',
        maxTouchPoints: 5,
      }),
    ).toBe(true);
    // Desktop Mac (no touch)
    expect(
      isIosOrIpadOs({
        userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)',
        platform: 'MacIntel',
        maxTouchPoints: 0,
      }),
    ).toBe(false);
    // Touch Windows laptop must NOT match iOS/iPadOS
    expect(
      isIosOrIpadOs({
        userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
        platform: 'Win32',
        maxTouchPoints: 10,
      }),
    ).toBe(false);
  });

  it('computes mobile detection, batch limits, and conservative concurrency', () => {
    const ios = { userAgent: 'iPhone', deviceMemory: 8 };
    const androidLow = { userAgent: 'Linux; Android 14', deviceMemory: 4 };
    const desktopUnknown = { userAgent: 'Windows NT 10.0', platform: 'Win32' };
    const desktopHigh = { userAgent: 'Windows NT 10.0', platform: 'Win32', maxTouchPoints: 10, deviceMemory: 8 };

    expect(isAndroid(androidLow)).toBe(true);
    expect(isAndroid(ios)).toBe(false);
    expect(isMobileDevice(ios)).toBe(true);
    expect(isMobileDevice(androidLow)).toBe(true);
    expect(isMobileDevice(desktopHigh)).toBe(false);

    expect(getMaxBatchCount(ios)).toBe(15);
    expect(getMaxBatchCount(androidLow)).toBe(15);
    expect(getMaxBatchCount(desktopHigh)).toBe(30);

    expect(getConcurrency(ios)).toBe(1);
    expect(getConcurrency(androidLow)).toBe(1);
    expect(getConcurrency(desktopUnknown)).toBe(1);
    expect(getConcurrency(desktopHigh)).toBe(3);
  });
});

describe('utils/qualityWords', () => {
  it('maps lossless and SSIMULACRA2 scores cleanly', () => {
    expect(classifyQualityBand({ lossless: true, ssim2: 10 })).toBe('lossless');
    expect(classifyQualityBand({ ssim2: 88 })).toBe('looks-identical');
    expect(classifyQualityBand({ ssim2: 74 })).toBe('very-close');
    expect(classifyQualityBand({ ssim2: 55 })).toBe('visibly-softer');
    expect(classifyQualityBand({ ssim2: 35 })).toBe('heavily-compressed');
  });

  it('downgrades band when ink overlap drops for text/line-art', () => {
    expect(classifyQualityBand({ ssim2: 90, inkOverlap: 0.96 })).toBe('looks-identical');
    expect(classifyQualityBand({ ssim2: 90, inkOverlap: 0.88 })).toBe('very-close');
    expect(classifyQualityBand({ ssim2: 90, inkOverlap: 0.8 })).toBe('visibly-softer');
    expect(classifyQualityBand({ ssim2: 90, inkOverlap: 0.65 })).toBe('heavily-compressed');
  });

  it('uses conservative fallback when SSIMULACRA2 is unavailable', () => {
    expect(classifyQualityBand({ jpegQuality: 92, scale: 1 })).toBe('looks-identical');
    expect(classifyQualityBand({ jpegQuality: 78, scale: 1 })).toBe('very-close');
    expect(classifyQualityBand({ jpegQuality: 60, scale: 1 })).toBe('visibly-softer');
    expect(classifyQualityBand({ jpegQuality: 85, scale: 0.5 })).toBe('heavily-compressed');
  });
});

describe('utils/zip', () => {
  it('builds a store-mode (compressionMethod === 0) zip with deduped names', () => {
    const a = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
    const b = new Uint8Array([9, 10, 11, 12]);
    const c = new Uint8Array([13, 14, 15]);
    const zipped = buildStoreZip([
      { name: 'photo.jpg', bytes: a },
      { name: 'PHOTO.jpg', bytes: b },
      { name: 'photo.jpg', bytes: c },
    ]);

    // Verify local file header compression method (offset 8..9 LE) is 0 (STORE)
    const view = new DataView(zipped.buffer, zipped.byteOffset, zipped.byteLength);
    let offset = 0;
    let headerCount = 0;
    while (offset + 30 <= zipped.length) {
      const sig = view.getUint32(offset, true);
      if (sig !== 0x04034b50) break;
      const method = view.getUint16(offset + 8, true);
      const compSize = view.getUint32(offset + 18, true);
      const nameLen = view.getUint16(offset + 26, true);
      const extraLen = view.getUint16(offset + 28, true);
      expect(method).toBe(0);
      headerCount++;
      offset += 30 + nameLen + extraLen + compSize;
    }
    expect(headerCount).toBe(3);

    const unzipped = unzipSync(zipped);
    expect(Object.keys(unzipped)).toEqual(['photo.jpg', 'PHOTO-2.jpg', 'photo-3.jpg']);
    expect(unzipped['photo.jpg']).toEqual(a);
    expect(unzipped['PHOTO-2.jpg']).toEqual(b);
    expect(unzipped['photo-3.jpg']).toEqual(c);
  });
});

describe('utils/download', () => {
  afterEach(() => {
    revokeAllTrackedUrls();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('tracks and revokes created object URLs', () => {
    const createSpy = vi.spyOn(URL, 'createObjectURL').mockImplementation(() => `blob:test-${Math.random()}`);
    const revokeSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});

    const u1 = createTrackedUrl(new Uint8Array([1, 2, 3]), 'image/jpeg');
    const u2 = createTrackedUrl(new ArrayBuffer(4), 'image/png');
    expect(createSpy).toHaveBeenCalledTimes(2);
    expect(getTrackedUrlCount()).toBe(2);

    revokeTrackedUrl(u1);
    expect(revokeSpy).toHaveBeenCalledWith(u1);
    expect(getTrackedUrlCount()).toBe(1);

    revokeAllTrackedUrls();
    expect(revokeSpy).toHaveBeenCalledWith(u2);
    expect(getTrackedUrlCount()).toBe(0);
  });

  it('strictly guards navigator.canShare and shareFile', async () => {
    const fakeFile = new File([new Uint8Array([1])], 'a.jpg', { type: 'image/jpeg' });
    vi.stubGlobal('navigator', {});
    expect(canShareFile(fakeFile)).toBe(false);
    expect(await shareFile(fakeFile)).toBe(false);

    const canShare = vi.fn().mockReturnValue(true);
    const share = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { canShare, share });
    expect(canShareFile(fakeFile)).toBe(true);
    expect(await shareFile(fakeFile)).toBe(true);
    expect(canShare).toHaveBeenCalledWith({ files: [fakeFile] });
    expect(share).toHaveBeenCalledWith({ files: [fakeFile] });

    canShare.mockImplementation(() => {
      throw new TypeError('unsupported');
    });
    expect(canShareFile(fakeFile)).toBe(false);
  });
});
