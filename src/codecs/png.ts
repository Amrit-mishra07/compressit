import UPNG from 'upng-js';
import initOxipngWasm, {
  optimise as oxipngOptimise,
  type InitInput,
  type InitOutput,
} from '@jsquash/oxipng/codec/pkg/squoosh_oxipng.js';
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
  ensureTightUint8Array,
  hasAnyTransparency,
} from './imagedata';

let oxipngInitPromise: Promise<InitOutput> | null = null;

/**
 * Initializes the single-threaded oxipng wasm module (avoids COOP/COEP thread-pool
 * requirements and works identically in browsers, workers, and Node).
 */
export function initOxipng(moduleOrPath?: InitInput): Promise<InitOutput> {
  if (!oxipngInitPromise || moduleOrPath !== undefined) {
    oxipngInitPromise = initOxipngWasm(moduleOrPath);
  }
  return oxipngInitPromise;
}

/**
 * Optimizes an existing PNG byte buffer losslessly using oxipng (non-interlaced),
 * keeping whichever buffer is smaller.
 */
export async function optimizePngLossless(
  pngBytes: Uint8Array,
  level: number = 2,
): Promise<Uint8Array> {
  await initOxipng();
  const safeLevel = clampInt(level, 0, 6);
  const optimized = oxipngOptimise(pngBytes, safeLevel, false, false);
  return optimized.byteLength < pngBytes.byteLength
    ? new Uint8Array(optimized)
    : pngBytes;
}

function peekPngDimensions(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes.length < 24) return null;
  if (
    bytes[0] !== 0x89 ||
    bytes[1] !== 0x50 ||
    bytes[2] !== 0x4e ||
    bytes[3] !== 0x47 ||
    bytes[4] !== 0x0d ||
    bytes[5] !== 0x0a ||
    bytes[6] !== 0x1a ||
    bytes[7] !== 0x0a
  ) {
    return null;
  }
  if (
    bytes[12] !== 0x49 ||
    bytes[13] !== 0x48 ||
    bytes[14] !== 0x44 ||
    bytes[15] !== 0x52
  ) {
    return null;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return {
    width: view.getUint32(16, false),
    height: view.getUint32(20, false),
  };
}

/**
 * Pure-JS PNG decoder (`upng-js`) + encoder (`upng-js` + optional single-threaded
 * `@jsquash/oxipng` lossless pass).
 *
 * Canvas-free: immune to browser canvas privacy noise and handles 16-bit PNG,
 * indexed PNG, grayscale+alpha, and APNG first frame directly.
 */
export class PngCodec implements ImageCodec {
  readonly id = 'png-upng-oxipng';
  readonly format = 'png' as const;
  readonly supportedFormats = ['png'] as const;

  async decode(data: Uint8Array, options: DecodeOptions): Promise<DecodedImage> {
    if (data.byteLength === 0) {
      throw new CodecError('zero-byte', 'PNG input is empty.');
    }
    const header = peekPngDimensions(data);
    if (!header) {
      throw new CodecError('corrupt-file', 'Input does not have a valid PNG IHDR header.');
    }
    assertWithinInputCap(header.width, header.height, options.maxInputPixels);

    let decoded: ReturnType<typeof UPNG.decode>;
    let frame0Buf: ArrayBuffer | undefined;
    try {
      decoded = UPNG.decode(ensureExactArrayBuffer(data));
      assertWithinInputCap(decoded.width, decoded.height, options.maxInputPixels);
      // Avoid decoding extra APNG frames when frame 0 already spans the full canvas.
      if (decoded.tabs.acTL != null && decoded.frames.length > 1) {
        const first = decoded.frames[0];
        if (
          first &&
          first.rect.x === 0 &&
          first.rect.y === 0 &&
          first.rect.width === decoded.width &&
          first.rect.height === decoded.height
        ) {
          decoded.frames = [first];
        }
      }
      const frames = UPNG.toRGBA8(decoded);
      frame0Buf = frames[0];
    } catch (err) {
      if (err instanceof CodecError) throw err;
      throw new CodecError('decode-failed', 'PNG decode failed.', { cause: err });
    }

    if (!frame0Buf) {
      throw new CodecError('decode-failed', 'PNG produced no decodable image frames.');
    }

    const expected = decoded.width * decoded.height * 4;
    if (frame0Buf.byteLength !== expected) {
      throw new CodecError(
        'decode-failed',
        `PNG frame byte length ${frame0Buf.byteLength} does not match ${decoded.width}x${decoded.height}x4.`,
      );
    }

    const pixelData = new Uint8ClampedArray(expected);
    pixelData.set(new Uint8Array(frame0Buf));
    const pixels: PixelBuffer = {
      data: pixelData,
      width: decoded.width,
      height: decoded.height,
      colorSpace: 'srgb',
    };

    return {
      pixels,
      decodedVia: 'wasm-png',
      originalWidth: decoded.width,
      originalHeight: decoded.height,
      bitDepth: decoded.depth,
      hadAlpha: hasAnyTransparency(pixels),
      exifOrientationApplied: false,
    };
  }

  async encode(pixels: PixelBuffer, options: EncodeOptions): Promise<EncodedResult> {
    if (options.format !== 'png') {
      throw new CodecError('encode-failed', `PngCodec cannot encode format "${options.format}".`);
    }

    const rgbaBuf = ensureExactArrayBuffer(ensureTightUint8Array(pixels.data));
    const colorCount = options.quantized ? clampInt(options.colors ?? 256, 2, 256) : 0;

    let encoded: Uint8Array;
    try {
      const upngBuf = UPNG.encode([rgbaBuf], pixels.width, pixels.height, colorCount);
      encoded = new Uint8Array(upngBuf);
    } catch (err) {
      throw new CodecError('encode-failed', 'PNG encode failed.', { cause: err });
    }

    if (options.optimizeLossless !== false) {
      encoded = await optimizePngLossless(encoded, 2);
    }

    return {
      bytes: encoded,
      mime: 'image/png',
      format: 'png',
    };
  }
}
