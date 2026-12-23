import decodeWebp, { init as initDecode } from '@jsquash/webp/decode';
import encodeWebp, { init as initEncode } from '@jsquash/webp/encode';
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
  hasAnyTransparency,
  toImageDataLike,
  toPixelBuffer,
} from './imagedata';

let decodeInitPromise: Promise<void> | null = null;
let encodeInitPromise: Promise<unknown> | null = null;

/**
 * Optional explicit initializer for Node/Vitest/bench environments.
 * In browsers/workers, `@jsquash/webp` auto-loads its `.wasm` relative to `import.meta.url`
 * and picks SIMD encoding automatically when supported.
 */
export function initWebpDecode(wasmModule?: WebAssembly.Module): Promise<void> {
  decodeInitPromise = wasmModule ? initDecode(wasmModule) : initDecode();
  return decodeInitPromise;
}

export function initWebpEncode(wasmModule?: WebAssembly.Module): Promise<unknown> {
  encodeInitPromise = wasmModule ? initEncode(wasmModule) : initEncode();
  return encodeInitPromise;
}

function peekWebpDimensions(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes.length < 30) return null;
  // RIFF....WEBP
  if (
    bytes[0] !== 0x52 ||
    bytes[1] !== 0x49 ||
    bytes[2] !== 0x46 ||
    bytes[3] !== 0x46 ||
    bytes[8] !== 0x57 ||
    bytes[9] !== 0x45 ||
    bytes[10] !== 0x42 ||
    bytes[11] !== 0x50
  ) {
    return null;
  }
  const c0 = bytes[12];
  const c1 = bytes[13];
  const c2 = bytes[14];
  const c3 = bytes[15];
  // VP8X: 24-bit width-1 at 24..26, height-1 at 27..29
  if (c0 === 0x56 && c1 === 0x50 && c2 === 0x38 && c3 === 0x58) {
    const width = 1 + ((bytes[24] ?? 0) | ((bytes[25] ?? 0) << 8) | ((bytes[26] ?? 0) << 16));
    const height = 1 + ((bytes[27] ?? 0) | ((bytes[28] ?? 0) << 8) | ((bytes[29] ?? 0) << 16));
    return { width, height };
  }
  // VP8L: signature 0x2f at byte 20, packed 14-bit width-1 & height-1 at 21..24
  if (c0 === 0x56 && c1 === 0x50 && c2 === 0x38 && c3 === 0x4c && bytes[20] === 0x2f) {
    const b0 = bytes[21] ?? 0;
    const b1 = bytes[22] ?? 0;
    const b2 = bytes[23] ?? 0;
    const b3 = bytes[24] ?? 0;
    const width = 1 + (b0 | ((b1 & 0x3f) << 8));
    const height = 1 + ((b1 >> 6) | (b2 << 2) | ((b3 & 0x0f) << 10));
    return { width, height };
  }
  // VP8 (lossy): frame tag + 0x9d 0x01 0x2a start code at 23..25
  if (
    c0 === 0x56 &&
    c1 === 0x50 &&
    c2 === 0x38 &&
    c3 === 0x20 &&
    bytes[23] === 0x9d &&
    bytes[24] === 0x01 &&
    bytes[25] === 0x2a
  ) {
    const width = ((bytes[26] ?? 0) | ((bytes[27] ?? 0) << 8)) & 0x3fff;
    const height = ((bytes[28] ?? 0) | ((bytes[29] ?? 0) << 8)) & 0x3fff;
    return { width, height };
  }
  return null;
}

function readU24LE(bytes: Uint8Array, offset: number): number {
  return (
    (bytes[offset] ?? 0) |
    ((bytes[offset + 1] ?? 0) << 8) |
    ((bytes[offset + 2] ?? 0) << 16)
  );
}

function readU32LE(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] ?? 0) |
      ((bytes[offset + 1] ?? 0) << 8) |
      ((bytes[offset + 2] ?? 0) << 16) |
      ((bytes[offset + 3] ?? 0) << 24)) >>>
    0
  );
}

function readFourCC(bytes: Uint8Array, offset: number): string {
  return String.fromCharCode(
    bytes[offset] ?? 0,
    bytes[offset + 1] ?? 0,
    bytes[offset + 2] ?? 0,
    bytes[offset + 3] ?? 0,
  );
}

function writeFourCC(out: Uint8Array, offset: number, code: string): void {
  out[offset] = code.charCodeAt(0);
  out[offset + 1] = code.charCodeAt(1);
  out[offset + 2] = code.charCodeAt(2);
  out[offset + 3] = code.charCodeAt(3);
}

function writeU24LE(out: Uint8Array, offset: number, value: number): void {
  out[offset] = value & 0xff;
  out[offset + 1] = (value >> 8) & 0xff;
  out[offset + 2] = (value >> 16) & 0xff;
}

function writeU32LE(out: Uint8Array, offset: number, value: number): void {
  out[offset] = value & 0xff;
  out[offset + 1] = (value >> 8) & 0xff;
  out[offset + 2] = (value >> 16) & 0xff;
  out[offset + 3] = (value >>> 24) & 0xff;
}

interface ExtractedWebpFrame0 {
  standaloneBytes: ArrayBuffer;
  canvasWidth: number;
  canvasHeight: number;
  frameX: number;
  frameY: number;
  frameWidth: number;
  frameHeight: number;
  doNotBlend: boolean;
  bgRgba: readonly [number, number, number, number];
}

function extractAnimatedWebpFrame0(bytes: Uint8Array): ExtractedWebpFrame0 | null {
  if (bytes.length < 30 || readFourCC(bytes, 0) !== 'RIFF' || readFourCC(bytes, 8) !== 'WEBP') {
    return null;
  }

  let canvasWidth = 0;
  let canvasHeight = 0;
  // ANIM background bytes are stored as B, G, R, A in WebP spec.
  let bgRgba: [number, number, number, number] = [0, 0, 0, 0];

  let offset = 12;
  while (offset + 8 <= bytes.length) {
    const id = readFourCC(bytes, offset);
    const size = readU32LE(bytes, offset + 4);
    const payloadStart = offset + 8;
    const payloadEnd = payloadStart + size;
    if (payloadEnd > bytes.length) break;

    if (id === 'VP8X' && size >= 10) {
      canvasWidth = 1 + readU24LE(bytes, payloadStart + 4);
      canvasHeight = 1 + readU24LE(bytes, payloadStart + 7);
    } else if (id === 'ANIM' && size >= 6) {
      bgRgba = [
        bytes[payloadStart + 2] ?? 0,
        bytes[payloadStart + 1] ?? 0,
        bytes[payloadStart] ?? 0,
        bytes[payloadStart + 3] ?? 255,
      ];
    } else if (id === 'ANMF' && size >= 16) {
      const frameX = readU24LE(bytes, payloadStart) * 2;
      const frameY = readU24LE(bytes, payloadStart + 3) * 2;
      const frameWidth = 1 + readU24LE(bytes, payloadStart + 6);
      const frameHeight = 1 + readU24LE(bytes, payloadStart + 9);
      const frameFlags = bytes[payloadStart + 15] ?? 0;
      const doNotBlend = (frameFlags & 0x02) !== 0;

      let alphChunk: Uint8Array | null = null;
      let imageChunk: Uint8Array | null = null;
      let subOffset = payloadStart + 16;
      while (subOffset + 8 <= payloadEnd) {
        const subId = readFourCC(bytes, subOffset);
        const subSize = readU32LE(bytes, subOffset + 4);
        const subEnd = subOffset + 8 + subSize;
        if (subEnd > payloadEnd) break;
        const paddedEnd = Math.min(payloadEnd, subEnd + (subSize & 1));
        if (subId === 'ALPH' && !alphChunk) {
          alphChunk = bytes.subarray(subOffset, paddedEnd);
        } else if ((subId === 'VP8 ' || subId === 'VP8L') && !imageChunk) {
          imageChunk = bytes.subarray(subOffset, paddedEnd);
        }
        subOffset = subEnd + (subSize & 1);
      }

      if (!imageChunk) {
        throw new CodecError('decode-failed', 'Animated WebP frame 0 lacks a VP8/VP8L chunk.');
      }

      const vp8lHasAlpha =
        readFourCC(imageChunk, 0) === 'VP8L' &&
        imageChunk.length > 12 &&
        ((imageChunk[12] ?? 0) & 0x10) !== 0;
      const needsVp8x = alphChunk !== null;
      const vp8xChunkSize = needsVp8x ? 18 : 0;
      const alphLen = alphChunk ? alphChunk.length + (alphChunk.length & 1) : 0;
      const imgLen = imageChunk.length + (imageChunk.length & 1);
      const riffPayloadLen = 4 + vp8xChunkSize + alphLen + imgLen;
      const standalone = new Uint8Array(8 + riffPayloadLen);

      writeFourCC(standalone, 0, 'RIFF');
      writeU32LE(standalone, 4, riffPayloadLen);
      writeFourCC(standalone, 8, 'WEBP');

      let cursor = 12;
      if (needsVp8x) {
        writeFourCC(standalone, cursor, 'VP8X');
        writeU32LE(standalone, cursor + 4, 10);
        standalone[cursor + 8] = alphChunk || vp8lHasAlpha ? 0x10 : 0x00;
        writeU24LE(standalone, cursor + 12, frameWidth - 1);
        writeU24LE(standalone, cursor + 15, frameHeight - 1);
        cursor += 18;
      }
      if (alphChunk) {
        standalone.set(alphChunk, cursor);
        cursor += alphLen;
      }
      standalone.set(imageChunk, cursor);

      return {
        standaloneBytes: standalone.buffer,
        canvasWidth: canvasWidth || frameX + frameWidth,
        canvasHeight: canvasHeight || frameY + frameHeight,
        frameX,
        frameY,
        frameWidth,
        frameHeight,
        doNotBlend,
        bgRgba,
      };
    }

    offset = payloadEnd + (size & 1);
  }

  return null;
}

function compositeFrameOntoCanvas(frame: PixelBuffer, meta: ExtractedWebpFrame0): PixelBuffer {
  const { canvasWidth, canvasHeight, frameX, frameY, doNotBlend, bgRgba } = meta;
  if (
    frameX === 0 &&
    frameY === 0 &&
    frame.width === canvasWidth &&
    frame.height === canvasHeight
  ) {
    return frame;
  }

  const out = new Uint8ClampedArray(canvasWidth * canvasHeight * 4);
  for (let i = 0; i < out.length; i += 4) {
    out[i] = bgRgba[0];
    out[i + 1] = bgRgba[1];
    out[i + 2] = bgRgba[2];
    out[i + 3] = bgRgba[3];
  }

  const copyW = Math.max(0, Math.min(frame.width, canvasWidth - frameX));
  const copyH = Math.max(0, Math.min(frame.height, canvasHeight - frameY));
  for (let y = 0; y < copyH; y++) {
    for (let x = 0; x < copyW; x++) {
      const si = (y * frame.width + x) * 4;
      const di = ((frameY + y) * canvasWidth + (frameX + x)) * 4;
      const sr = frame.data[si] ?? 0;
      const sg = frame.data[si + 1] ?? 0;
      const sb = frame.data[si + 2] ?? 0;
      const sa = frame.data[si + 3] ?? 255;

      if (doNotBlend || sa === 255) {
        out[di] = sr;
        out[di + 1] = sg;
        out[di + 2] = sb;
        out[di + 3] = sa;
      } else if (sa > 0) {
        const dstA = (out[di + 3] ?? 0) / 255;
        const srcA = sa / 255;
        const outA = srcA + dstA * (1 - srcA);
        if (outA > 0) {
          out[di] = Math.round((sr * srcA + (out[di] ?? 0) * dstA * (1 - srcA)) / outA);
          out[di + 1] = Math.round((sg * srcA + (out[di + 1] ?? 0) * dstA * (1 - srcA)) / outA);
          out[di + 2] = Math.round((sb * srcA + (out[di + 2] ?? 0) * dstA * (1 - srcA)) / outA);
          out[di + 3] = Math.round(outA * 255);
        }
      }
    }
  }

  return { data: out, width: canvasWidth, height: canvasHeight, colorSpace: 'srgb' };
}

/**
 * WebP codec adapter backed by `@jsquash/webp` wasm (libwebp).
 *
 * Orientation contract: libwebp does not apply EXIF chunk orientation,
 * so `exifOrientationApplied` is always `false`.
 *
 * Animation contract: libwebp's single-frame decoder rejects `ANIM`/`ANMF`
 * containers, so animated WebP inputs extract frame 0 into a standalone
 * `RIFF....WEBP` buffer and composite onto the `VP8X`/`ANIM` canvas.
 */
export class WebpCodec implements ImageCodec {
  readonly id = 'webp';
  readonly format = 'webp' as const;
  readonly supportedFormats = ['webp'] as const;

  async decode(data: Uint8Array, options: DecodeOptions): Promise<DecodedImage> {
    if (data.byteLength === 0) {
      throw new CodecError('zero-byte', 'WebP input is empty.');
    }
    const header = peekWebpDimensions(data);
    if (header) {
      assertWithinInputCap(header.width, header.height, options.maxInputPixels);
    }

    const animFrame0 = extractAnimatedWebpFrame0(data);
    if (animFrame0) {
      assertWithinInputCap(
        animFrame0.canvasWidth,
        animFrame0.canvasHeight,
        options.maxInputPixels,
      );
      assertWithinInputCap(
        animFrame0.frameWidth,
        animFrame0.frameHeight,
        options.maxInputPixels,
      );
    }

    if (decodeInitPromise) {
      await decodeInitPromise;
    }

    let decoded: ImageData;
    try {
      decoded = await decodeWebp(
        animFrame0 ? animFrame0.standaloneBytes : ensureExactArrayBuffer(data),
      );
    } catch (err) {
      throw new CodecError('decode-failed', 'WebP decode failed.', { cause: err });
    }

    assertWithinInputCap(decoded.width, decoded.height, options.maxInputPixels);
    const framePixels = toPixelBuffer(decoded);
    const pixels = animFrame0 ? compositeFrameOntoCanvas(framePixels, animFrame0) : framePixels;
    return {
      pixels,
      decodedVia: 'wasm-webp',
      originalWidth: pixels.width,
      originalHeight: pixels.height,
      bitDepth: 8,
      hadAlpha: hasAnyTransparency(pixels),
      exifOrientationApplied: false,
    };
  }

  async encode(pixels: PixelBuffer, options: EncodeOptions): Promise<EncodedResult> {
    if (options.format !== 'webp') {
      throw new CodecError('encode-failed', `WebpCodec cannot encode format "${options.format}".`);
    }

    if (encodeInitPromise) {
      await encodeInitPromise;
    }

    const lossless = Boolean(options.lossless);
    const quality = clampInt(options.quality, lossless ? 0 : 1, 100);
    const imageData = toImageDataLike(pixels);
    let encoded: ArrayBuffer;
    try {
      encoded = await encodeWebp(imageData, {
        quality,
        lossless: lossless ? 1 : 0,
      });
    } catch (err) {
      throw new CodecError('encode-failed', 'WebP encode failed.', { cause: err });
    }

    const bytes = new Uint8Array(new Uint8Array(encoded));
    return {
      bytes,
      mime: 'image/webp',
      format: 'webp',
    };
  }
}
