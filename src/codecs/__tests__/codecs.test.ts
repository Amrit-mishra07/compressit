import { zlibSync } from 'fflate';
import { beforeAll, afterEach, describe, expect, it, vi } from 'vitest';
import type { PixelBuffer } from '../../types/codecs';
import { loadWasmBytes, loadWasmModule, readRepoText } from './load-wasm';
import {
  CodecError,
  HeicDecoder,
  MAX_CANVAS_PIXELS,
  MAX_INPUT_PIXELS,
  MAX_INPUT_SIDE,
  MozJpegCodec,
  PngCodec,
  WebpCodec,
  detectCanvasNoise,
  initJpegDecode,
  initJpegEncode,
  initOxipng,
  initResize,
  initWebpDecode,
  initWebpEncode,
  isCanvasAllowed,
  resizePixels,
  resizeWithTrustedCanvas,
} from '../index';
import { decodeHeicOnMainThread } from '../heic-main';

function makeTestPattern(width: number, height: number, withAlpha = false): PixelBuffer {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      data[i] = Math.round((x / Math.max(1, width - 1)) * 255);
      data[i + 1] = Math.round((y / Math.max(1, height - 1)) * 255);
      data[i + 2] = ((x ^ y) * 7) & 255;
      data[i + 3] = withAlpha && x < width / 4 && y < height / 4 ? 0 : 255;
    }
  }
  return { data, width, height, colorSpace: 'srgb' };
}

function parseJpegSof(bytes: Uint8Array): {
  marker: number;
  width: number;
  height: number;
  components: number;
  ySampling: number;
} {
  let offset = 2;
  while (offset + 4 < bytes.length) {
    if (bytes[offset] !== 0xff) {
      offset++;
      continue;
    }
    while (offset < bytes.length && bytes[offset] === 0xff) offset++;
    const marker = bytes[offset++] ?? 0;
    if (marker === 0xda) break;
    const len = ((bytes[offset] ?? 0) << 8) | (bytes[offset + 1] ?? 0);
    if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
      const height = ((bytes[offset + 3] ?? 0) << 8) | (bytes[offset + 4] ?? 0);
      const width = ((bytes[offset + 5] ?? 0) << 8) | (bytes[offset + 6] ?? 0);
      const components = bytes[offset + 7] ?? 0;
      const ySampling = bytes[offset + 9] ?? 0;
      return { marker, width, height, components, ySampling };
    }
    offset += len;
  }
  throw new Error('No SOF marker found in JPEG');
}

function insertJpegExifOrientation(jpeg: Uint8Array, orientation: number): Uint8Array {
  // Minimal APP1 Exif TIFF header (little-endian) containing only tag 0x0112 (Orientation).
  const app1 = new Uint8Array([
    0xff, 0xe1, 0x00, 0x22, // APP1, len = 34
    0x45, 0x78, 0x69, 0x66, 0x00, 0x00, // "Exif\0\0"
    0x49, 0x49, // little-endian "II"
    0x2a, 0x00, // magic 42
    0x08, 0x00, 0x00, 0x00, // IFD0 offset = 8
    0x01, 0x00, // 1 entry
    0x12, 0x01, // tag 0x0112 Orientation
    0x03, 0x00, // SHORT
    0x01, 0x00, 0x00, 0x00, // count = 1
    orientation & 0xff, (orientation >> 8) & 0xff, 0x00, 0x00, // value
    0x00, 0x00, 0x00, 0x00, // next IFD = 0
  ]);
  const out = new Uint8Array(jpeg.length + app1.length);
  out.set(jpeg.subarray(0, 2), 0);
  out.set(app1, 2);
  out.set(jpeg.subarray(2), 2 + app1.length);
  return out;
}

function crc32(type: string, data: Uint8Array): number {
  let c = 0xffffffff;
  const bytes = new Uint8Array(4 + data.length);
  for (let i = 0; i < 4; i++) bytes[i] = type.charCodeAt(i);
  bytes.set(data, 4);
  for (let i = 0; i < bytes.length; i++) {
    c ^= bytes[i] ?? 0;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length, false);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(type, data), false);
  return out;
}

function make16BitRgbPng(width: number, height: number): Uint8Array {
  const sig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = new Uint8Array(13);
  const iv = new DataView(ihdr.buffer);
  iv.setUint32(0, width, false);
  iv.setUint32(4, height, false);
  ihdr[8] = 16; // 16-bit depth
  ihdr[9] = 2; // RGB
  const rowBytes = width * 6;
  const raw = new Uint8Array(height * (1 + rowBytes));
  for (let y = 0; y < height; y++) {
    const base = y * (1 + rowBytes) + 1;
    for (let x = 0; x < width; x++) {
      const idx = base + x * 6;
      const r16 = x === 0 ? 0xffff : 0x1234;
      const g16 = 0x8000;
      const b16 = y === 0 ? 0x0000 : 0xfe00;
      raw[idx] = r16 >> 8;
      raw[idx + 1] = r16 & 0xff;
      raw[idx + 2] = g16 >> 8;
      raw[idx + 3] = g16 & 0xff;
      raw[idx + 4] = b16 >> 8;
      raw[idx + 5] = b16 & 0xff;
    }
  }
  const chunks = [sig, pngChunk('IHDR', ihdr), pngChunk('IDAT', zlibSync(raw)), pngChunk('IEND', new Uint8Array(0))];
  const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.length;
  }
  return out;
}

function makeMinimalApng(basePng: Uint8Array, width: number, height: number): Uint8Array {
  // Insert acTL + fcTL before first IDAT so UPNG sees an animated PNG.
  const idatIdx = 8 + 25; // signature (8) + IHDR chunk (25)
  const actl = new Uint8Array(8);
  const av = new DataView(actl.buffer);
  av.setUint32(0, 1, false); // num_frames = 1
  av.setUint32(4, 0, false); // loop forever
  const fctl = new Uint8Array(26);
  const fv = new DataView(fctl.buffer);
  fv.setUint32(0, 0, false); // seq
  fv.setUint32(4, width, false);
  fv.setUint32(8, height, false);
  fv.setUint32(12, 0, false);
  fv.setUint32(16, 0, false);
  fv.setUint16(20, 1, false);
  fv.setUint16(22, 10, false);
  fctl[24] = 0;
  fctl[25] = 0;
  const actlChunk = pngChunk('acTL', actl);
  const fctlChunk = pngChunk('fcTL', fctl);
  const out = new Uint8Array(basePng.length + actlChunk.length + fctlChunk.length);
  out.set(basePng.subarray(0, idatIdx), 0);
  out.set(actlChunk, idatIdx);
  out.set(fctlChunk, idatIdx + actlChunk.length);
  out.set(basePng.subarray(idatIdx), idatIdx + actlChunk.length + fctlChunk.length);
  return out;
}

function makePngBomb(width: number, height: number): Uint8Array {
  const sig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = new Uint8Array(13);
  const iv = new DataView(ihdr.buffer);
  iv.setUint32(0, width, false);
  iv.setUint32(4, height, false);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const c1 = pngChunk('IHDR', ihdr);
  const c2 = pngChunk('IEND', new Uint8Array(0));
  const out = new Uint8Array(sig.length + c1.length + c2.length);
  out.set(sig, 0);
  out.set(c1, sig.length);
  out.set(c2, sig.length + c1.length);
  return out;
}

function createFakeOffscreenCanvas(
  mutatePixel?: (data: Uint8ClampedArray) => void,
  throwOnGetImageData?: boolean,
) {
  const created: FakeOffscreenCanvas[] = [];
  class FakeOffscreenCanvas {
    width: number;
    height: number;
    private pixels: Uint8ClampedArray;

    constructor(width: number, height: number) {
      this.width = width;
      this.height = height;
      this.pixels = new Uint8ClampedArray(width * height * 4);
      created.push(this);
    }

    getContext(_type: string) {
      const state = { r: 0, g: 0, b: 0 };
      return {
        imageSmoothingEnabled: true,
        imageSmoothingQuality: 'high',
        set fillStyle(val: string) {
          const m = /rgb\((\d+),\s*(\d+),\s*(\d+)\)/.exec(val);
          if (m) {
            state.r = Number(m[1]);
            state.g = Number(m[2]);
            state.b = Number(m[3]);
          }
        },
        fillRect: (x: number, y: number, w: number, h: number) => {
          for (let yy = y; yy < y + h; yy++) {
            for (let xx = x; xx < x + w; xx++) {
              const i = (yy * this.width + xx) * 4;
              this.pixels[i] = state.r;
              this.pixels[i + 1] = state.g;
              this.pixels[i + 2] = state.b;
              this.pixels[i + 3] = 255;
            }
          }
        },
        putImageData: (img: { data: Uint8ClampedArray }) => {
          this.pixels.set(img.data);
        },
        drawImage: (_src: unknown, _x: number, _y: number, w?: number, h?: number) => {
          const len = (w ?? this.width) * (h ?? this.height) * 4;
          for (let i = 0; i < Math.min(this.pixels.length, len); i += 4) {
            this.pixels[i] = 100;
            this.pixels[i + 1] = 150;
            this.pixels[i + 2] = 200;
            this.pixels[i + 3] = 255;
          }
        },
        getImageData: (_x: number, _y: number, w: number, h: number) => {
          if (throwOnGetImageData) throw new Error('boom');
          const copy = new Uint8ClampedArray(this.pixels.subarray(0, w * h * 4));
          mutatePixel?.(copy);
          return { data: copy, width: w, height: h };
        },
      };
    }
  }
  return { FakeOffscreenCanvas, created };
}

beforeAll(async () => {
  await Promise.all([
    initJpegDecode(loadWasmModule('node_modules/@jsquash/jpeg/codec/dec/mozjpeg_dec.wasm')),
    initJpegEncode(loadWasmModule('node_modules/@jsquash/jpeg/codec/enc/mozjpeg_enc.wasm')),
    initWebpDecode(loadWasmModule('node_modules/@jsquash/webp/codec/dec/webp_dec.wasm')),
    initWebpEncode(loadWasmModule('node_modules/@jsquash/webp/codec/enc/webp_enc_simd.wasm')),
    initOxipng(loadWasmBytes('node_modules/@jsquash/oxipng/codec/pkg/squoosh_oxipng_bg.wasm')),
    initResize(loadWasmBytes('node_modules/@jsquash/resize/lib/resize/pkg/squoosh_resize_bg.wasm')),
  ]);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('privacy canvas noise probe & caps', () => {
  it('returns canvas-unavailable when no canvas exists in Node', () => {
    const result = detectCanvasNoise();
    expect(result.trusted).toBe(false);
    expect(result.reason).toBe('canvas-unavailable');
  });

  it('trusts deterministic exact pixels and zeros canvas dimensions', () => {
    const { FakeOffscreenCanvas, created } = createFakeOffscreenCanvas();
    vi.stubGlobal('OffscreenCanvas', FakeOffscreenCanvas);
    const result = detectCanvasNoise();
    expect(result.trusted).toBe(true);
    expect(result.reason).toBeUndefined();
    expect(created).toHaveLength(1);
    expect(created[0]?.width).toBe(0);
    expect(created[0]?.height).toBe(0);
  });

  it('flags pixel-mismatch on 1-bit anti-fingerprinting noise and zeros canvas', () => {
    const { FakeOffscreenCanvas, created } = createFakeOffscreenCanvas((data) => {
      data[0] = (data[0] ?? 0) ^ 1;
    });
    vi.stubGlobal('OffscreenCanvas', FakeOffscreenCanvas);
    const result = detectCanvasNoise();
    expect(result.trusted).toBe(false);
    expect(result.reason).toBe('pixel-mismatch');
    expect(created[0]?.width).toBe(0);
    expect(created[0]?.height).toBe(0);
  });

  it('zeros canvas even when getImageData throws', () => {
    const { FakeOffscreenCanvas, created } = createFakeOffscreenCanvas(undefined, true);
    vi.stubGlobal('OffscreenCanvas', FakeOffscreenCanvas);
    const result = detectCanvasNoise();
    expect(result.trusted).toBe(false);
    expect(result.reason).toBe('canvas-unavailable');
    expect(created[0]?.width).toBe(0);
    expect(created[0]?.height).toBe(0);
  });

  it('enforces MAX_CANVAS_PIXELS and MAX_INPUT_SIDE in isCanvasAllowed', () => {
    const trusted = { trusted: true, checkedAt: Date.now() };
    const untrusted = { trusted: false, checkedAt: Date.now(), reason: 'pixel-mismatch' as const };
    expect(isCanvasAllowed(4096, 4096, trusted)).toBe(true);
    expect(4096 * 4096).toBe(MAX_CANVAS_PIXELS);
    expect(isCanvasAllowed(4097, 4096, trusted)).toBe(false);
    expect(isCanvasAllowed(MAX_INPUT_SIDE + 1, 1, trusted)).toBe(false);
    expect(isCanvasAllowed(64, 64, untrusted)).toBe(false);
    expect(isCanvasAllowed(0, 64, trusted)).toBe(false);
  });
});

describe('MozJpegCodec', () => {
  const jpeg = new MozJpegCodec();
  const opts = { allowCanvas: false, maxInputPixels: MAX_INPUT_PIXELS };

  it('encodes baseline sequential JPEG (SOF0, never progressive) with explicit 4:2:0, 4:4:4, and grayscale', async () => {
    const pixels = makeTestPattern(64, 48);

    const enc420 = await jpeg.encode(pixels, {
      format: 'jpeg',
      quality: 80,
      chroma: '4:2:0',
      progressive: false,
    });
    const sof420 = parseJpegSof(enc420.bytes);
    expect(sof420.marker).toBe(0xc0); // SOF0 baseline sequential
    expect(sof420.components).toBe(3);
    expect(sof420.ySampling).toBe(0x22);

    const enc444 = await jpeg.encode(pixels, {
      format: 'jpeg',
      quality: 80,
      chroma: '4:4:4',
      progressive: false,
    });
    const sof444 = parseJpegSof(enc444.bytes);
    expect(sof444.marker).toBe(0xc0);
    expect(sof444.components).toBe(3);
    expect(sof444.ySampling).toBe(0x11);

    const encGray = await jpeg.encode(pixels, {
      format: 'jpeg',
      quality: 80,
      chroma: '4:2:0',
      progressive: false,
      grayscale: true,
    });
    const sofGray = parseJpegSof(encGray.bytes);
    expect(sofGray.marker).toBe(0xc0);
    expect(sofGray.components).toBe(1);

    const decoded = await jpeg.decode(enc420.bytes, opts);
    expect(decoded.decodedVia).toBe('wasm-jpeg');
    expect(decoded.pixels.width).toBe(64);
    expect(decoded.pixels.height).toBe(48);
    expect(decoded.exifOrientationApplied).toBe(true);
    expect(decoded.hadAlpha).toBe(false);
  });

  it('applies EXIF orientation via preserveOrientation=true and marks exifOrientationApplied=true', async () => {
    const pixels = makeTestPattern(64, 32);
    const enc = await jpeg.encode(pixels, {
      format: 'jpeg',
      quality: 85,
      chroma: '4:2:0',
      progressive: false,
    });
    const rotated = insertJpegExifOrientation(enc.bytes, 6);
    const decoded = await jpeg.decode(rotated, opts);
    // In @jsquash/jpeg, preserveOrientation: true rotates pixels to upright display orientation
    // (64x32 with Orientation=6 -> 32x64), so exifOrientationApplied MUST be true.
    expect(decoded.pixels.width).toBe(32);
    expect(decoded.pixels.height).toBe(64);
    expect(decoded.exifOrientationApplied).toBe(true);
  });

  it('rejects zero-byte input and oversized SOF headers', async () => {
    await expect(jpeg.decode(new Uint8Array(0), opts)).rejects.toMatchObject({ code: 'zero-byte' });
    const fakeHeader = new Uint8Array([
      0xff, 0xd8,
      0xff, 0xc0, 0x00, 0x11, 0x08,
      0x27, 0x10, // height = 10000
      0x27, 0x10, // width = 10000 (100 MP > 64 MP)
      0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01,
    ]);
    await expect(jpeg.decode(fakeHeader, opts)).rejects.toMatchObject({ code: 'exceeds-input-cap' });
  });

  it('decodes 4-channel Adobe YCCK photo-cmyk.jpg accurately via jpeg-js fallback', async () => {
    const cmykBytes = loadWasmBytes('tests/fixtures/generated/photo-cmyk.jpg');
    const decoded = await jpeg.decode(cmykBytes, opts);
    expect(decoded.pixels.width).toBe(480);
    expect(decoded.pixels.height).toBe(320);
    expect(decoded.exifOrientationApplied).toBe(false);
    expect(decoded.hadAlpha).toBe(false);

    const sample = (x: number, y: number) => {
      const i = (y * decoded.pixels.width + x) * 4;
      return Array.from(decoded.pixels.data.subarray(i, i + 4));
    };
    // Compare against ImageMagick `-colorspace sRGB` reference patches (tolerance <= 2).
    const refs: [number, number, [number, number, number, number]][] = [
      [40, 40, [1, 255, 255, 255]],
      [200, 40, [255, 0, 254, 255]],
      [360, 40, [10, 10, 10, 255]],
      [40, 200, [225, 40, 40, 255]],
      [200, 200, [34, 185, 69, 255]],
      [360, 200, [132, 132, 132, 255]],
    ];
    for (const [x, y, expected] of refs) {
      const actual = sample(x, y);
      for (let c = 0; c < 4; c++) {
        expect(Math.abs((actual[c] ?? 0) - expected[c]!)).toBeLessThanOrEqual(2);
      }
    }
  });
});

describe('WebpCodec', () => {
  const webp = new WebpCodec();
  const opts = { allowCanvas: false, maxInputPixels: MAX_INPUT_PIXELS };

  it('round-trips lossy and lossless WebP with alpha preservation', async () => {
    const pixels = makeTestPattern(48, 32, true);
    const lossless = await webp.encode(pixels, { format: 'webp', quality: 75, lossless: true });
    expect(lossless.mime).toBe('image/webp');
    const decodedLossless = await webp.decode(lossless.bytes, opts);
    expect(decodedLossless.decodedVia).toBe('wasm-webp');
    expect(decodedLossless.hadAlpha).toBe(true);
    expect(decodedLossless.pixels.data[3]).toBe(0);
    expect(decodedLossless.pixels.data[(31 * 48 + 47) * 4 + 3]).toBe(255);
    expect(decodedLossless.exifOrientationApplied).toBe(false);

    const lossy = await webp.encode(pixels, { format: 'webp', quality: 70, lossless: false });
    const decodedLossy = await webp.decode(lossy.bytes, opts);
    expect(decodedLossy.pixels.width).toBe(48);
    expect(decodedLossy.pixels.height).toBe(32);
  });

  it('decodes real animated.webp corpus fixture by extracting frame 0', async () => {
    const animatedBytes = loadWasmBytes('tests/fixtures/generated/animated.webp');
    const dec = await webp.decode(animatedBytes, opts);
    expect(dec.decodedVia).toBe('wasm-webp');
    expect(dec.pixels.width).toBe(128);
    expect(dec.pixels.height).toBe(128);
    expect(dec.exifOrientationApplied).toBe(false);
    // Confirm frame 0 has non-trivial RGB content (not all zeros).
    let nonZero = 0;
    for (let i = 0; i < dec.pixels.data.length; i += 4) {
      if ((dec.pixels.data[i] ?? 0) + (dec.pixels.data[i + 1] ?? 0) + (dec.pixels.data[i + 2] ?? 0) > 0) {
        nonZero++;
      }
    }
    expect(nonZero).toBeGreaterThan(100);
  });

  it('composites sub-rect animated WebP frame 0 onto ANIM canvas background', async () => {
    // Encode an 8x8 solid green image as lossless WebP, extract its VP8L chunk, wrap in VP8X+ANIM+ANMF.
    const green = new Uint8ClampedArray(8 * 8 * 4);
    for (let i = 0; i < green.length; i += 4) {
      green[i] = 0;
      green[i + 1] = 200;
      green[i + 2] = 0;
      green[i + 3] = 255;
    }
    const base = await webp.encode({ data: green, width: 8, height: 8, colorSpace: 'srgb' }, {
      format: 'webp',
      quality: 100,
      lossless: true,
    });
    // base is RIFF(4)+len(4)+WEBP(4)+VP8L(...)
    const vp8lChunk = base.bytes.subarray(12);
    const vp8lPad = vp8lChunk.length & 1;

    const canvasW = 16;
    const canvasH = 16;
    const anmfPayloadLen = 16 + vp8lChunk.length + vp8lPad;
    const riffLen = 4 + 18 + 14 + 8 + anmfPayloadLen;
    const out = new Uint8Array(8 + riffLen);
    const dv = new DataView(out.buffer);
    const w4 = (off: number, s: string) => {
      for (let i = 0; i < 4; i++) out[off + i] = s.charCodeAt(i);
    };
    const w24 = (off: number, v: number) => {
      out[off] = v & 0xff;
      out[off + 1] = (v >> 8) & 0xff;
      out[off + 2] = (v >> 16) & 0xff;
    };
    w4(0, 'RIFF');
    dv.setUint32(4, riffLen, true);
    w4(8, 'WEBP');
    // VP8X (18 bytes)
    w4(12, 'VP8X');
    dv.setUint32(16, 10, true);
    out[20] = 0x02; // animation flag
    w24(24, canvasW - 1);
    w24(27, canvasH - 1);
    // ANIM (14 bytes): BGRA = [20, 40, 200, 255] -> RGBA (200, 40, 20, 255)
    w4(30, 'ANIM');
    dv.setUint32(34, 6, true);
    out[38] = 20;
    out[39] = 40;
    out[40] = 200;
    out[41] = 255;
    dv.setUint16(42, 0, true);
    // ANMF placed at (4, 6), size 8x8
    w4(44, 'ANMF');
    dv.setUint32(48, anmfPayloadLen, true);
    w24(52, 4 / 2); // frameX / 2
    w24(55, 6 / 2); // frameY / 2
    w24(58, 8 - 1);
    w24(61, 8 - 1);
    w24(64, 100);
    out[67] = 0x02;
    out.set(vp8lChunk, 68);

    const dec = await webp.decode(out, opts);
    expect(dec.pixels.width).toBe(16);
    expect(dec.pixels.height).toBe(16);
    // Corner (0,0) gets ANIM background RGBA (200, 40, 20, 255)
    expect(Array.from(dec.pixels.data.subarray(0, 4))).toEqual([200, 40, 20, 255]);
    // Inside frame (4,6) gets green (0, 200, 0, 255)
    const fi = (6 * 16 + 4) * 4;
    expect(Array.from(dec.pixels.data.subarray(fi, fi + 4))).toEqual([0, 200, 0, 255]);
  });
});

describe('PngCodec', () => {
  const png = new PngCodec();
  const opts = { allowCanvas: false, maxInputPixels: MAX_INPUT_PIXELS };

  it('round-trips lossless RGBA and quantized PNG with oxipng', async () => {
    const pixels = makeTestPattern(40, 30, true);
    const lossless = await png.encode(pixels, { format: 'png', optimizeLossless: true });
    const dec = await png.decode(lossless.bytes, opts);
    expect(dec.decodedVia).toBe('wasm-png');
    expect(dec.bitDepth).toBe(8);
    expect(dec.hadAlpha).toBe(true);
    expect(Array.from(dec.pixels.data)).toEqual(Array.from(pixels.data));

    const quant = await png.encode(pixels, {
      format: 'png',
      quantized: true,
      colors: 8,
      optimizeLossless: true,
    });
    const decQuant = await png.decode(quant.bytes, opts);
    expect(decQuant.pixels.width).toBe(40);
    expect(decQuant.pixels.height).toBe(30);
  });

  it('decodes genuine 16-bit PNG cleanly without canvas', async () => {
    const raw16 = make16BitRgbPng(4, 2);
    const dec = await png.decode(raw16, opts);
    expect(dec.bitDepth).toBe(16);
    expect(dec.pixels.width).toBe(4);
    expect(dec.pixels.height).toBe(2);
    expect(dec.pixels.data[0]).toBe(0xff);
    expect(dec.pixels.data[1]).toBe(0x80);
    expect(dec.pixels.data[2]).toBe(0x00);
    expect(dec.pixels.data[4]).toBe(0x12);
    expect(dec.pixels.data[(4 + 1) * 4 + 2]).toBe(0xfe);
  });

  it('decodes APNG first frame and rejects IHDR dimension bombs', async () => {
    const base = await png.encode(makeTestPattern(16, 16), { format: 'png', optimizeLossless: false });
    const apng = makeMinimalApng(base.bytes, 16, 16);
    const dec = await png.decode(apng, opts);
    expect(dec.pixels.width).toBe(16);
    expect(dec.pixels.height).toBe(16);

    const bomb = makePngBomb(30_000, 30_000);
    await expect(png.decode(bomb, opts)).rejects.toMatchObject({ code: 'exceeds-input-cap' });
  });
});

describe('HeicDecoder & CSP safety', () => {
  it('isolates heic-to/csp to heic-main.ts and never imports default heic-to or heic-to/next', () => {
    const workerSource = readRepoText('src/codecs/heic.ts');
    const mainSource = readRepoText('src/codecs/heic-main.ts');
    expect(workerSource).not.toMatch(/import\(\s*['"]heic-to/);
    expect(mainSource).not.toMatch(/import\(\s*['"]heic-to['"]\s*\)/);
    expect(mainSource).not.toMatch(/import\(\s*['"]heic-to\/next['"]\s*\)/);
    expect(mainSource).toMatch(/import\(\s*['"]heic-to\/csp['"]\s*\)/);
  });

  it('uses native createImageBitmap first and falls back to heic-to/csp bitmap mode', async () => {
    const { FakeOffscreenCanvas, created } = createFakeOffscreenCanvas();
    vi.stubGlobal('OffscreenCanvas', FakeOffscreenCanvas);
    const trusted = { trusted: true, checkedAt: Date.now() };
    const closeSpy = vi.fn();
    const fakeBitmap = { width: 8, height: 6, close: closeSpy } as unknown as ImageBitmap;

    const nativeRes = await decodeHeicOnMainThread(new Uint8Array([1, 2, 3]), 'image/heic', {
      probe: trusted,
      createBitmap: async () => fakeBitmap,
    });
    expect(nativeRes.decodedVia).toBe('native-heic');
    expect(nativeRes.exifOrientationApplied).toBe(true);
    expect(closeSpy).toHaveBeenCalledTimes(1);
    expect(created[0]?.width).toBe(0);

    const heicToSpy = vi.fn(async () => fakeBitmap);
    const fallbackRes = await decodeHeicOnMainThread(new Uint8Array([1, 2, 3]), 'image/heic', {
      probe: trusted,
      createBitmap: async () => {
        throw new Error('unsupported');
      },
      loadHeicTo: async () => ({
        heicTo: heicToSpy as unknown as typeof import('heic-to/csp').heicTo,
        isHeic: async () => true,
      }),
    });
    expect(fallbackRes.decodedVia).toBe('heic-to-csp');
    expect(heicToSpy).toHaveBeenCalledWith(expect.objectContaining({ type: 'bitmap' }));
    expect(closeSpy).toHaveBeenCalledTimes(2);
    expect(created[1]?.width).toBe(0);
  });

  it('blocks untrusted canvas, oversized bitmaps, and worker-only heic-to fallback', async () => {
    const { FakeOffscreenCanvas } = createFakeOffscreenCanvas();
    vi.stubGlobal('OffscreenCanvas', FakeOffscreenCanvas);
    const fakeBitmap = { width: 8, height: 8, close: vi.fn() } as unknown as ImageBitmap;

    await expect(
      decodeHeicOnMainThread(new Uint8Array([1, 2, 3]), 'image/heic', {
        probe: { trusted: false, checkedAt: Date.now(), reason: 'pixel-mismatch' },
        createBitmap: async () => fakeBitmap,
      }),
    ).rejects.toBeInstanceOf(CodecError);

    const bigBitmap = { width: 5000, height: 5000, close: vi.fn() } as unknown as ImageBitmap;
    await expect(
      decodeHeicOnMainThread(new Uint8Array([1, 2, 3]), 'image/heic', {
        probe: { trusted: true, checkedAt: Date.now() },
        createBitmap: async () => bigBitmap,
      }),
    ).rejects.toBeInstanceOf(CodecError);

    const decoder = new HeicDecoder();
    await expect(
      decoder.decode(new Uint8Array([1, 2, 3]), {
        allowCanvas: true,
        maxInputPixels: MAX_INPUT_PIXELS,
      }),
    ).rejects.toThrow(/decodeHeicOnMainThread/);
  });
});

describe('resizePixels & resizeWithTrustedCanvas', () => {
  it('resizes via wasm cleanly, handles subarray byteOffset, and honors linearRGB=false for thin strokes', async () => {
    // White 64x64 image with a 1px vertical black line.
    const lineData = new Uint8ClampedArray(64 * 64 * 4).fill(255);
    for (let y = 0; y < 64; y++) {
      const i = (y * 64 + 32) * 4;
      lineData[i] = 0;
      lineData[i + 1] = 0;
      lineData[i + 2] = 0;
    }
    const line: PixelBuffer = { data: lineData, width: 64, height: 64, colorSpace: 'srgb' };
    const linear = await resizePixels(line, 32, 32, { linearRGB: true, method: 'lanczos3' });
    const gamma = await resizePixels(line, 32, 32, { linearRGB: false, method: 'lanczos3' });

    const minChannel = (buf: PixelBuffer) => {
      let min = 255;
      for (let i = 0; i < buf.data.length; i += 4) min = Math.min(min, buf.data[i] ?? 255);
      return min;
    };
    // Gamma-space downscaling keeps dark thin strokes darker than linearRGB.
    expect(minChannel(gamma)).toBeLessThanOrEqual(minChannel(linear));

    // Subarray input with non-zero byteOffset must match tight buffer exactly.
    const padded = new Uint8ClampedArray(lineData.length + 16);
    padded.set(lineData, 16);
    const sub = padded.subarray(16, 16 + lineData.length);
    const fromSub = await resizePixels(
      { data: sub, width: 64, height: 64, colorSpace: 'srgb' },
      32,
      32,
      { linearRGB: false },
    );
    expect(Array.from(fromSub.data)).toEqual(Array.from(gamma.data));
  });

  it('guards resizeWithTrustedCanvas and zeros both canvases', () => {
    const { FakeOffscreenCanvas, created } = createFakeOffscreenCanvas();
    vi.stubGlobal('OffscreenCanvas', FakeOffscreenCanvas);
    const pixels = makeTestPattern(16, 16);

    expect(() =>
      resizeWithTrustedCanvas(pixels, 8, 8, {
        trusted: false,
        checkedAt: Date.now(),
        reason: 'pixel-mismatch',
      }),
    ).toThrow(CodecError);

    const out = resizeWithTrustedCanvas(pixels, 8, 8, { trusted: true, checkedAt: Date.now() });
    expect(out.width).toBe(8);
    expect(out.height).toBe(8);
    expect(created).toHaveLength(2);
    expect(created[0]?.width).toBe(0);
    expect(created[1]?.width).toBe(0);
  });
});
