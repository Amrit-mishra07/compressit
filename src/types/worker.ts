import type {
  ContentClassification,
  ErrorCode,
  FileCheckReport,
  FormRule,
  ProcessOptions,
  ProcessResult,
  SignatureCleanupOptions,
} from './index';
import type { CanvasProbeResult } from './codecs';

export type ProgressStage =
  | 'checking'
  | 'decoding'
  | 'classifying'
  | 'cleaning'
  | 'optimising'
  | 'encoding'
  | 'packaging';

/**
 * Already-decoded RGBA 8-bit sRGB pixel buffer transferred to the worker
 * (used when HEIC is decoded on the main thread via native browser support
 * or CSP-safe `heic-to/csp` with `type: 'bitmap'`).
 */
export interface PredecodedBuffer {
  width: number;
  height: number;
  data: ArrayBuffer;
  decodedVia: 'native-heic' | 'heic-to-csp';
}

export type WorkerRequest =
  | { type: 'probe'; id: string }
  | {
      type: 'check';
      id: string;
      bytes: ArrayBuffer;
      filename: string;
      mime: string;
      rule?: FormRule;
    }
  | {
      type: 'classify';
      id: string;
      bytes: ArrayBuffer;
      filename: string;
      mime: string;
      canvasTrusted: boolean;
      predecoded?: PredecodedBuffer;
    }
  | {
      type: 'cleanup-preview';
      id: string;
      bytes: ArrayBuffer;
      filename: string;
      mime: string;
      options: SignatureCleanupOptions;
      docKind: string;
      allowBinarize: boolean;
      canvasTrusted: boolean;
      predecoded?: PredecodedBuffer;
    }
  | {
      type: 'process';
      id: string;
      bytes: ArrayBuffer;
      filename: string;
      mime: string;
      options: ProcessOptions;
      canvasTrusted: boolean;
      predecoded?: PredecodedBuffer;
    }
  | { type: 'cancel'; id: string };

export type WorkerResponse =
  | { type: 'probe-result'; id: string; result: CanvasProbeResult }
  | { type: 'check-result'; id: string; result: FileCheckReport }
  | {
      type: 'classify-result';
      id: string;
      result: ContentClassification;
      previewBytes?: ArrayBuffer;
      width: number;
      height: number;
    }
  | {
      type: 'cleanup-preview-result';
      id: string;
      pngBytes: ArrayBuffer;
      width: number;
      height: number;
      inkRatio: number;
      blockedReason?: 'thumb-binarize-blocked';
    }
  | {
      type: 'progress';
      id: string;
      stage: ProgressStage;
      fraction: number;
      bestBytes?: number;
    }
  | { type: 'process-result'; id: string; result: ProcessResult } // transfer result.bytes
  | { type: 'cancelled'; id: string }
  | { type: 'error'; id: string; code: ErrorCode; detail?: string };
