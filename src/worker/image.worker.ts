import {
  CodecError,
  MAX_CANVAS_PIXELS,
  MAX_INPUT_PIXELS,
  createCodecRegistry,
  detectCanvasNoise,
  hasAnyTransparency,
  type CodecRegistry,
  type InputDecodeFormat,
} from '../codecs/index.ts';
import { checkFile } from '../core/checker.ts';
import { applyExifOrientation, convertDisplayP3ToSrgb } from '../core/color.ts';
import { classifyContent } from '../optimize/classify.ts';
import { processImage } from '../optimize/pipeline.ts';
import { cleanSignature } from '../optimize/signature.ts';
import type { DecodedImage, PixelBuffer } from '../types/codecs.ts';
import type { DetectedFormat, DocKind, ErrorCode } from '../types/index.ts';
import type { PredecodedBuffer, WorkerRequest, WorkerResponse } from '../types/worker.ts';

interface WorkerScopeLike {
  postMessage(message: WorkerResponse, transfer?: Transferable[]): void;
  onmessage: ((event: MessageEvent<WorkerRequest>) => void) | null;
}

const scope = self as unknown as WorkerScopeLike;

let registryInstance: CodecRegistry | null = null;
const cancelledIds = new Set<string>();

function getRegistry(): CodecRegistry {
  if (!registryInstance) {
    registryInstance = createCodecRegistry();
  }
  return registryInstance;
}

function post(message: WorkerResponse, transfer?: Transferable[]): void {
  if (transfer && transfer.length > 0) {
    scope.postMessage(message, transfer);
  } else {
    scope.postMessage(message);
  }
}

function toExactArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  if (
    bytes.buffer instanceof ArrayBuffer &&
    bytes.byteOffset === 0 &&
    bytes.byteLength === bytes.buffer.byteLength
  ) {
    return bytes.buffer;
  }
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

function toDecodeFormat(detected: DetectedFormat): InputDecodeFormat | null {
  if (detected === 'jpeg') return 'jpeg';
  if (detected === 'png' || detected === 'apng') return 'png';
  if (detected === 'webp' || detected === 'webp-anim') return 'webp';
  if (detected === 'heic') return 'heic';
  return null;
}

function fromPredecoded(predecoded: PredecodedBuffer): DecodedImage {
  const expected = predecoded.width * predecoded.height * 4;
  if (predecoded.data.byteLength !== expected) {
    throw new CodecError(
      'decode-failed',
      `Predecoded buffer length ${predecoded.data.byteLength} does not match ${predecoded.width}x${predecoded.height}x4.`,
    );
  }
  const pixels: PixelBuffer = {
    data: new Uint8ClampedArray(predecoded.data),
    width: predecoded.width,
    height: predecoded.height,
    colorSpace: 'srgb',
  };
  return {
    pixels,
    decodedVia: predecoded.decodedVia,
    originalWidth: predecoded.width,
    originalHeight: predecoded.height,
    bitDepth: 8,
    hadAlpha: hasAnyTransparency(pixels),
    exifOrientationApplied: true,
  };
}

function toErrorResponse(id: string, err: unknown): WorkerResponse {
  if (err instanceof CodecError) {
    return { type: 'error', id, code: err.code, detail: err.message };
  }
  const code: ErrorCode = 'internal-error';
  const detail = err instanceof Error ? err.message : undefined;
  return { type: 'error', id, code, ...(detail ? { detail } : {}) };
}

async function decodeNormalized(
  bytes: Uint8Array,
  filename: string,
  mime: string,
  canvasTrusted: boolean,
  predecoded?: PredecodedBuffer,
): Promise<PixelBuffer> {
  const report = checkFile(bytes, filename, mime);
  let decoded: DecodedImage;
  if (predecoded) {
    decoded = fromPredecoded(predecoded);
  } else {
    const fmt = toDecodeFormat(report.detectedFormat);
    if (!fmt) {
      throw new CodecError('unsupported-format', `Unsupported format: ${report.detectedFormat}.`);
    }
    const headerPixels = (report.headerWidth ?? 0) * (report.headerHeight ?? 0);
    const allowCanvas = canvasTrusted && headerPixels <= MAX_CANVAS_PIXELS;
    decoded = await getRegistry().decodeImage(fmt, bytes, {
      allowCanvas,
      maxInputPixels: MAX_INPUT_PIXELS,
    });
  }

  let pixels = decoded.pixels;
  if (!decoded.exifOrientationApplied && report.exifOrientation > 1) {
    pixels = applyExifOrientation(pixels, report.exifOrientation);
  }
  if (report.colorSpace === 'display-p3') {
    pixels = convertDisplayP3ToSrgb(pixels);
  }
  return pixels;
}

async function handleRequest(req: WorkerRequest): Promise<void> {
  if (req.type === 'cancel') {
    cancelledIds.add(req.id);
    return;
  }

  try {
    switch (req.type) {
      case 'probe': {
        const result = detectCanvasNoise();
        post({ type: 'probe-result', id: req.id, result });
        return;
      }

      case 'check': {
        const bytes = new Uint8Array(req.bytes);
        const result = checkFile(bytes, req.filename, req.mime, req.rule);
        post({ type: 'check-result', id: req.id, result });
        return;
      }

      case 'classify': {
        const bytes = new Uint8Array(req.bytes);
        const pixels = await decodeNormalized(
          bytes,
          req.filename,
          req.mime,
          req.canvasTrusted,
          req.predecoded,
        );
        const classification = classifyContent(pixels);
        post({
          type: 'classify-result',
          id: req.id,
          result: classification,
          width: pixels.width,
          height: pixels.height,
        });
        return;
      }

      case 'cleanup-preview': {
        // Hard guard enforced at the worker boundary as well as signature.ts and UI.
        if (!req.allowBinarize || req.docKind === 'thumb' || req.docKind === 'photo') {
          const empty = new ArrayBuffer(0);
          post(
            {
              type: 'cleanup-preview-result',
              id: req.id,
              pngBytes: empty,
              width: 0,
              height: 0,
              inkRatio: 0,
              blockedReason: 'thumb-binarize-blocked',
            },
            [empty],
          );
          return;
        }

        const bytes = new Uint8Array(req.bytes);
        let pixels = await decodeNormalized(
          bytes,
          req.filename,
          req.mime,
          req.canvasTrusted,
          req.predecoded,
        );

        // Downscale oversized preview inputs so modal interactions stay responsive.
        const maxPreviewSide = 1200;
        const longSide = Math.max(pixels.width, pixels.height);
        if (longSide > maxPreviewSide) {
          const scale = maxPreviewSide / longSide;
          pixels = await getRegistry().resize(
            pixels,
            Math.max(1, Math.round(pixels.width * scale)),
            Math.max(1, Math.round(pixels.height * scale)),
            { linearRGB: false },
          );
        }

        const cleaned = cleanSignature(pixels, req.options, {
          docKind: req.docKind as DocKind,
          allowBinarize: req.allowBinarize,
        });
        if (cleaned.blocked) {
          const empty = new ArrayBuffer(0);
          post(
            {
              type: 'cleanup-preview-result',
              id: req.id,
              pngBytes: empty,
              width: 0,
              height: 0,
              inkRatio: 0,
              blockedReason: 'thumb-binarize-blocked',
            },
            [empty],
          );
          return;
        }

        const encoded = await getRegistry().encodeImage(cleaned.pixels, {
          format: 'png',
          quantized: false,
          optimizeLossless: false,
        });
        const pngBuf = toExactArrayBuffer(encoded.bytes);
        post(
          {
            type: 'cleanup-preview-result',
            id: req.id,
            pngBytes: pngBuf,
            width: cleaned.pixels.width,
            height: cleaned.pixels.height,
            inkRatio: cleaned.inkRatio,
          },
          [pngBuf],
        );
        return;
      }

      case 'process': {
        const bytes = new Uint8Array(req.bytes);
        const predecoded = req.predecoded ? fromPredecoded(req.predecoded) : undefined;
        const result = await processImage(bytes, req.filename, req.mime, req.options, {
          registry: getRegistry(),
          canvasTrusted: req.canvasTrusted,
          predecoded,
          isCancelled: () => cancelledIds.has(req.id),
          onProgress: (stage, fraction, bestBytes) => {
            post({
              type: 'progress',
              id: req.id,
              stage,
              fraction,
              ...(bestBytes !== undefined ? { bestBytes } : {}),
            });
          },
        });

        if (cancelledIds.has(req.id)) {
          post({ type: 'cancelled', id: req.id });
          return;
        }

        post({ type: 'process-result', id: req.id, result }, [result.bytes]);
        return;
      }
    }
  } catch (err) {
    if (err instanceof CodecError && err.code === 'cancelled') {
      post({ type: 'cancelled', id: req.id });
      return;
    }
    post(toErrorResponse(req.id, err));
  } finally {
    cancelledIds.delete(req.id);
  }
}

scope.onmessage = (event: MessageEvent<WorkerRequest>) => {
  void handleRequest(event.data);
};
