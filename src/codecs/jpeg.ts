import decodeJpeg, { init as initDecode } from '@jsquash/jpeg/decode';
import encodeJpeg, { init as initEncode } from '@jsquash/jpeg/encode';
import type {
  DecodeOptions,
  DecodedImage,
  EncodeOptions,
  EncodedResult,
  ImageCodec,
  PixelBuffer,
} from '../types/codecs';
import {
  CodecError,
  assertWithinInputCap,
  clampInt,
  ensureExactArrayBuffer,
  toImageDataLike,
  toPixelBuffer,
} from './imagedata';

let decodeInitPromise: Promise<void> | null = null;
let encodeInitPromise: Promise<void> | null = null;

/**
 * Optional explicit initializer for Node/Vitest/bench environments.
 * In browsers/workers, `@jsquash/jpeg` auto-loads its `.wasm` relative to `import.meta.url`.
 */
export function initJpegDecode(wasmModule?: WebAssembly.Module): Promise<void> {
  decodeInitPromise = wasmModule ? initDecode(wasmModule) : initDecode();
  return decodeInitPromise;
}

export function initJpegEncode(wasmModule?: WebAssembly.Module): Promise<void> {
  encodeInitPromise = wasmModule ? initEncode(wasmModule) : initEncode();
  return encodeInitPromise;
}

interface JpegHeaderInfo {
  width: number;
  height: number;
  components: number;
  isCmykOrYcck: boolean;
}

function peekJpegHeader(bytes: Uint8Array): JpegHeaderInfo | null {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let offset = 2;
  let adobeTransform: number | null = null;
  while (offset + 3 < bytes.length) {
    if (bytes[offset] !== 0xff) {
      offset++;
      continue;
    }
    while (offset < bytes.length && bytes[offset] === 0xff) offset++;
    if (offset >= bytes.length) break;
    const marker = bytes[offset] ?? 0;
    offset++;
    if (marker === 0xd8 || marker === 0xd9 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      continue;
    }
    if (marker === 0xda) break; // SOS
    if (offset + 2 > bytes.length) break;
    const segLen = ((bytes[offset] ?? 0) << 8) | (bytes[offset + 1] ?? 0);
    if (segLen < 2 || offset + segLen > bytes.length) break;
    // Adobe APP14 ("Adobe\0" + 5 bytes + color transform byte at payload offset 11)
    if (
      marker === 0xee &&
      segLen >= 14 &&
      bytes[offset + 2] === 0x41 && // 'A'
      bytes[offset + 3] === 0x64 && // 'd'
      bytes[offset + 4] === 0x6f && // 'o'
      bytes[offset + 5] === 0x62 && // 'b'
      bytes[offset + 6] === 0x65 && // 'e'
      bytes[offset + 7] === 0x00
    ) {
      adobeTransform = bytes[offset + 13] ?? null;
    }
    // SOF0..SOF3, SOF5..SOF7, SOF9..SOF11, SOF13..SOF15
    if (
      (marker >= 0xc0 && marker <= 0xc3) ||
      (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) ||
      (marker >= 0xcd && marker <= 0xcf)
    ) {
      if (offset + 8 <= bytes.length) {
        const height = ((bytes[offset + 3] ?? 0) << 8) | (bytes[offset + 4] ?? 0);
        const width = ((bytes[offset + 5] ?? 0) << 8) | (bytes[offset + 6] ?? 0);
        const components = bytes[offset + 7] ?? 0;
        const isCmykOrYcck =
          components === 4 || adobeTransform === 0 || adobeTransform === 2;
        return { width, height, components, isCmykOrYcck };
      }
      break;
    }
    offset += segLen;
  }
  return null;
}

type JpegJsDecodeFn = (
  jpegData: Uint8Array,
  opts: {
    useTArray: true;
    colorTransform?: boolean;
    formatAsRGBA?: boolean;
    maxResolutionInMP?: number;
  },
) => { width: number; height: number; data: Uint8Array };

async function decodeCmykWithJpegJs(
  data: Uint8Array,
  maxInputPixels: number,
): Promise<DecodedImage> {
  let decodeFn: JpegJsDecodeFn;
  try {
    const mod = (await import('jpeg-js')) as unknown as {
      decode?: JpegJsDecodeFn;
      default?: { decode?: JpegJsDecodeFn };
    };
    const candidate = mod.decode ?? mod.default?.decode;
    if (typeof candidate !== 'function') {
      throw new Error('jpeg-js decode export missing');
    }
    decodeFn = candidate;
  } catch (err) {
    throw new CodecError('decode-failed', 'Failed to load CMYK JPEG decoder (jpeg-js).', {
      cause: err,
    });
  }

  let decoded: { width: number; height: number; data: Uint8Array };
  try {
    decoded = decodeFn(data, {
      useTArray: true,
      formatAsRGBA: true,
      colorTransform: true,
      maxResolutionInMP: Math.ceil(maxInputPixels / 1_000_000),
    });
  } catch (err) {
    throw new CodecError('decode-failed', 'CMYK JPEG decode failed.', { cause: err });
  }

  assertWithinInputCap(decoded.width, decoded.height, maxInputPixels);
  const pixels = toPixelBuffer(decoded);
  return {
    pixels,
    decodedVia: 'wasm-jpeg',
    originalWidth: pixels.width,
    originalHeight: pixels.height,
    bitDepth: 8,
    hadAlpha: false,
    // jpeg-js does NOT apply EXIF orientation tags; pipeline applies orientation once.
    exifOrientationApplied: false,
  };
}

/**
 * MozJPEG codec adapter backed by `@jsquash/jpeg` wasm (plus lazy pure-JS `jpeg-js`
 * fallback for 4-channel CMYK / Adobe YCCK JPEGs that Squoosh's MozJPEG build rejects).
 *
 * Orientation contract:
 * - Standard JPEGs decoded via MozJPEG pass `{ preserveOrientation: true }`, which
 *   applies EXIF orientation tags 1..8 during decode (verified across all 8 values)
 *   and sets `exifOrientationApplied: true`.
 * - CMYK / YCCK JPEGs decoded via `jpeg-js` do NOT apply EXIF orientation and return
 *   `exifOrientationApplied: false` so the pipeline rotates once if needed.
 *
 * Encoding contract: always outputs baseline sequential JPEG (`baseline: true,
 * progressive: false`) with explicit chroma subsampling (`auto_subsample: false`,
 * `chroma_subsample: 1` for 4:4:4 or `2` for 4:2:0) and color space (`1` grayscale,
 * `3` YCbCr).
 */
export class MozJpegCodec implements ImageCodec {
  readonly id = 'mozjpeg';
  readonly format = 'jpeg' as const;
  readonly supportedFormats = ['jpeg'] as const;

  async decode(data: Uint8Array, options: DecodeOptions): Promise<DecodedImage> {
    if (data.byteLength === 0) {
      throw new CodecError('zero-byte', 'JPEG input is empty.');
    }
    const header = peekJpegHeader(data);
    if (header) {
      assertWithinInputCap(header.width, header.height, options.maxInputPixels);
      if (header.isCmykOrYcck) {
        return decodeCmykWithJpegJs(data, options.maxInputPixels);
      }
    }

    if (decodeInitPromise) {
      await decodeInitPromise;
    }

    let decoded: ImageData;
    try {
      decoded = await decodeJpeg(ensureExactArrayBuffer(data), {
        preserveOrientation: true,
      });
    } catch (err) {
      throw new CodecError('decode-failed', 'MozJPEG decode failed.', { cause: err });
    }

    assertWithinInputCap(decoded.width, decoded.height, options.maxInputPixels);
    const pixels = toPixelBuffer(decoded);
    return {
      pixels,
      decodedVia: 'wasm-jpeg',
      originalWidth: pixels.width,
      originalHeight: pixels.height,
      bitDepth: 8,
      hadAlpha: false,
      exifOrientationApplied: true,
    };
  }

  async encode(pixels: PixelBuffer, options: EncodeOptions): Promise<EncodedResult> {
    if (options.format !== 'jpeg') {
      throw new CodecError('encode-failed', `MozJpegCodec cannot encode format "${options.format}".`);
    }

    if (encodeInitPromise) {
      await encodeInitPromise;
    }

    const quality = clampInt(options.quality, 1, 100);
    const imageData = toImageDataLike(pixels);
    let encoded: ArrayBuffer;
    try {
      encoded = await encodeJpeg(imageData, {
        quality,
        baseline: true,
        progressive: false,
        auto_subsample: false,
        chroma_subsample: options.chroma === '4:4:4' ? 1 : 2,
        color_space: options.grayscale ? 1 : 3, // MozJpegColorSpace: GRAYSCALE=1, YCbCr=3
      });
    } catch (err) {
      throw new CodecError('encode-failed', 'MozJPEG encode failed.', { cause: err });
    }

    // Copy out into an owned Uint8Array so caller never retains a shared wasm view.
    const bytes = new Uint8Array(new Uint8Array(encoded));
    return {
      bytes,
      mime: 'image/jpeg',
      format: 'jpeg',
    };
  }
}
