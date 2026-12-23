import UPNG from 'upng-js';
import type { PixelBuffer, PngQuantizer, QuantizeResult } from '../types/codecs';
import {
  CodecError,
  clampInt,
  ensureExactArrayBuffer,
  ensureTightUint8Array,
} from './imagedata';
import { readPngPaletteSize } from './indexed-png';

/**
 * Pure-JS PNG quantizer backed by `upng-js` (`UPNG.encode` k-means quantization).
 * Always available in both browser workers and Node without external `.wasm`.
 */
export class UpngQuantizer implements PngQuantizer {
  readonly id = 'upng' as const;

  async isAvailable(): Promise<boolean> {
    return true;
  }

  async quantize(
    pixels: PixelBuffer,
    maxColors: number,
    _dither?: number,
  ): Promise<QuantizeResult> {
    const start = performance.now();
    // UPNG treats cnum=0 as lossless; clamp quantized palette requests to 2..256.
    const cnum = clampInt(maxColors, 2, 256);
    const rgbaBuf = ensureExactArrayBuffer(ensureTightUint8Array(pixels.data));

    let encoded: Uint8Array;
    try {
      const outBuf = UPNG.encode([rgbaBuf], pixels.width, pixels.height, cnum);
      encoded = new Uint8Array(outBuf);
    } catch (err) {
      throw new CodecError('encode-failed', 'upng-js quantization failed.', { cause: err });
    }

    const parsedPalette = readPngPaletteSize(encoded);
    const elapsedMs = performance.now() - start;
    return {
      bytes: encoded,
      paletteSize: parsedPalette > 0 ? parsedPalette : cnum,
      elapsedMs,
    };
  }
}
