import type { PixelBuffer } from '../types/codecs.ts';
import type { CropRect } from '../types/index.ts';

function parseHexRgb(hexColor: string): [number, number, number] {
  const raw = hexColor.trim().replace(/^#/, '');
  if (/^[0-9a-fA-F]{3}$/.test(raw)) {
    return [
      parseInt((raw[0] ?? 'f') + (raw[0] ?? 'f'), 16),
      parseInt((raw[1] ?? 'f') + (raw[1] ?? 'f'), 16),
      parseInt((raw[2] ?? 'f') + (raw[2] ?? 'f'), 16),
    ];
  }
  if (/^[0-9a-fA-F]{6}$/.test(raw)) {
    return [
      parseInt(raw.slice(0, 2), 16),
      parseInt(raw.slice(2, 4), 16),
      parseInt(raw.slice(4, 6), 16),
    ];
  }
  return [255, 255, 255];
}

export function clampCropRect(rect: CropRect, srcW: number, srcH: number): CropRect {
  const maxW = Math.max(1, Math.floor(srcW));
  const maxH = Math.max(1, Math.floor(srcH));
  const x = Math.max(0, Math.min(maxW - 1, Math.round(rect.x)));
  const y = Math.max(0, Math.min(maxH - 1, Math.round(rect.y)));
  const width = Math.max(1, Math.min(maxW - x, Math.round(rect.width)));
  const height = Math.max(1, Math.min(maxH - y, Math.round(rect.height)));
  return { x, y, width, height };
}

/**
 * Returns the largest centered rectangle inside `(srcW, srcH)` matching `targetW / targetH`.
 * Used to initialize explicit user crop controls — never applied silently by the pipeline.
 */
export function fitRectForAspect(
  srcW: number,
  srcH: number,
  targetW: number,
  targetH: number,
): CropRect {
  if (srcW <= 0 || srcH <= 0 || targetW <= 0 || targetH <= 0) {
    return { x: 0, y: 0, width: Math.max(1, srcW), height: Math.max(1, srcH) };
  }
  const srcAspect = srcW / srcH;
  const targetAspect = targetW / targetH;
  if (srcAspect > targetAspect) {
    const width = Math.max(1, Math.min(srcW, Math.round(srcH * targetAspect)));
    const x = Math.floor((srcW - width) / 2);
    return { x, y: 0, width, height: srcH };
  }
  const height = Math.max(1, Math.min(srcH, Math.round(srcW / targetAspect)));
  const y = Math.floor((srcH - height) / 2);
  return { x: 0, y, width: srcW, height };
}

export function checkUpscaleWarning(
  srcW: number,
  srcH: number,
  targetW: number,
  targetH: number,
): boolean {
  return srcW < targetW || srcH < targetH;
}

/**
 * Returns true when source and target aspect ratios differ by more than `tolerance` (default 1%).
 */
export function needsExplicitCrop(
  srcW: number,
  srcH: number,
  targetW: number,
  targetH: number,
  tolerance = 0.01,
): boolean {
  if (srcW <= 0 || srcH <= 0 || targetW <= 0 || targetH <= 0) return false;
  const srcAspect = srcW / srcH;
  const targetAspect = targetW / targetH;
  return Math.abs(srcAspect - targetAspect) / targetAspect > tolerance;
}

export function applyCrop(pixels: PixelBuffer, rect: CropRect): PixelBuffer {
  const safe = clampCropRect(rect, pixels.width, pixels.height);
  const out = new Uint8ClampedArray(safe.width * safe.height * 4);
  const rowBytes = safe.width * 4;
  for (let row = 0; row < safe.height; row++) {
    const srcOffset = ((safe.y + row) * pixels.width + safe.x) * 4;
    out.set(pixels.data.subarray(srcOffset, srcOffset + rowBytes), row * rowBytes);
  }
  return {
    data: out,
    width: safe.width,
    height: safe.height,
    colorSpace: 'srgb',
  };
}

/**
 * Computes aspect-preserving dimensions that fit strictly inside `(maxW, maxH)`.
 */
export function computeContainDimensions(
  srcW: number,
  srcH: number,
  maxW: number,
  maxH: number,
): { width: number; height: number } {
  if (srcW <= 0 || srcH <= 0 || maxW <= 0 || maxH <= 0) {
    return { width: Math.max(1, maxW), height: Math.max(1, maxH) };
  }
  const scale = Math.min(maxW / srcW, maxH / srcH);
  return {
    width: Math.max(1, Math.min(maxW, Math.round(srcW * scale))),
    height: Math.max(1, Math.min(maxH, Math.round(srcH * scale))),
  };
}

export function padToDimensions(
  pixels: PixelBuffer,
  targetW: number,
  targetH: number,
  hexBg = '#FFFFFF',
): PixelBuffer {
  const width = Math.max(1, Math.round(targetW));
  const height = Math.max(1, Math.round(targetH));
  const [bgR, bgG, bgB] = parseHexRgb(hexBg);
  const out = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < out.length; i += 4) {
    out[i] = bgR;
    out[i + 1] = bgG;
    out[i + 2] = bgB;
    out[i + 3] = 255;
  }

  const offsetX = Math.floor((width - pixels.width) / 2);
  const offsetY = Math.floor((height - pixels.height) / 2);
  const copyStartSrcX = Math.max(0, -offsetX);
  const copyStartSrcY = Math.max(0, -offsetY);
  const copyStartDstX = Math.max(0, offsetX);
  const copyStartDstY = Math.max(0, offsetY);
  const copyW = Math.min(pixels.width - copyStartSrcX, width - copyStartDstX);
  const copyH = Math.min(pixels.height - copyStartSrcY, height - copyStartDstY);

  for (let row = 0; row < copyH; row++) {
    const srcOffset = ((copyStartSrcY + row) * pixels.width + copyStartSrcX) * 4;
    const dstOffset = ((copyStartDstY + row) * width + copyStartDstX) * 4;
    for (let col = 0; col < copyW; col++) {
      const si = srcOffset + col * 4;
      const di = dstOffset + col * 4;
      const a = (pixels.data[si + 3] ?? 255) / 255;
      const inv = 1 - a;
      out[di] = Math.round((pixels.data[si] ?? 0) * a + bgR * inv);
      out[di + 1] = Math.round((pixels.data[si + 1] ?? 0) * a + bgG * inv);
      out[di + 2] = Math.round((pixels.data[si + 2] ?? 0) * a + bgB * inv);
      out[di + 3] = 255;
    }
  }

  return {
    data: out,
    width,
    height,
    colorSpace: 'srgb',
  };
}
