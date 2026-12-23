import { CodecError } from '../codecs/imagedata.ts';
import type { CanvasProbeResult } from '../types/codecs.ts';
import type {
  ContentClassification,
  FileCheckReport,
  FormRule,
  ProcessOptions,
  ProcessResult,
  SignatureCleanupOptions,
} from '../types/index.ts';
import type {
  PredecodedBuffer,
  ProgressStage,
  WorkerRequest,
  WorkerResponse,
} from '../types/worker.ts';
import { getConcurrency } from '../utils/device.ts';

export type ProgressCallback = (update: {
  stage: ProgressStage;
  fraction: number;
  bestBytes?: number;
}) => void;

export interface ClassifyTaskResult {
  classification: ContentClassification;
  previewBytes?: ArrayBuffer;
  width: number;
  height: number;
}

export interface CleanupPreviewTaskResult {
  pngBytes: ArrayBuffer;
  width: number;
  height: number;
  inkRatio: number;
  blockedReason?: 'thumb-binarize-blocked';
}

export interface WorkerLike {
  postMessage(message: WorkerRequest, transfer?: Transferable[]): void;
  terminate(): void;
  onmessage: ((event: MessageEvent<WorkerResponse>) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
}

export interface WorkerPoolOptions {
  maxConcurrency?: number;
  createWorker?: () => WorkerLike;
}

interface PendingTask {
  id: string;
  request: WorkerRequest;
  transfer: Transferable[];
  onProgress?: ProgressCallback;
  resolve: (value: WorkerResponse) => void;
  reject: (err: CodecError) => void;
}

interface WorkerSlot {
  worker: WorkerLike;
  activeTask: PendingTask | null;
}

function defaultCreateWorker(): WorkerLike {
  return new Worker(new URL('./image.worker.ts', import.meta.url), {
    type: 'module',
  }) as unknown as WorkerLike;
}

function toExactOwnedArrayBuffer(bytes: Uint8Array | ArrayBuffer): ArrayBuffer {
  if (bytes instanceof ArrayBuffer) {
    return bytes.slice(0);
  }
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

function clonePredecoded(predecoded?: PredecodedBuffer): PredecodedBuffer | undefined {
  if (!predecoded) return undefined;
  return {
    width: predecoded.width,
    height: predecoded.height,
    data: predecoded.data.slice(0),
    decodedVia: predecoded.decodedVia,
  };
}

let taskCounter = 0;

function nextTaskId(): string {
  taskCounter++;
  return `task-${taskCounter}`;
}

/**
 * Concurrency-capped Web Worker pool for image inspection and optimisation.
 * Enforces `getConcurrency()` (`1` on iOS/iPadOS, `deviceMemory <= 4`, or unknown; else `3`),
 * transfers `ArrayBuffer`s cleanly, and terminates/respawns workers on cancel or fatal error.
 */
export class WorkerPool {
  readonly concurrency: number;
  private readonly createWorker: () => WorkerLike;
  private readonly slots: WorkerSlot[] = [];
  private readonly queue: PendingTask[] = [];
  private disposed = false;

  constructor(options: WorkerPoolOptions = {}) {
    const requested = options.maxConcurrency ?? getConcurrency();
    this.concurrency = Math.max(1, Math.floor(requested));
    this.createWorker = options.createWorker ?? defaultCreateWorker;
  }

  private ensureSlot(): WorkerSlot | null {
    for (const slot of this.slots) {
      if (!slot.activeTask) return slot;
    }
    if (this.slots.length < this.concurrency) {
      const slot = this.spawnSlot();
      this.slots.push(slot);
      return slot;
    }
    return null;
  }

  private spawnSlot(): WorkerSlot {
    const worker = this.createWorker();
    const slot: WorkerSlot = { worker, activeTask: null };
    this.attachListeners(slot);
    return slot;
  }

  private attachListeners(slot: WorkerSlot): void {
    slot.worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
      const msg = event.data;
      const task = slot.activeTask;
      if (!task || msg.id !== task.id) return;

      if (msg.type === 'progress') {
        task.onProgress?.({
          stage: msg.stage,
          fraction: msg.fraction,
          bestBytes: msg.bestBytes,
        });
        return;
      }

      slot.activeTask = null;
      if (msg.type === 'error') {
        task.reject(new CodecError(msg.code, msg.detail ?? msg.code));
      } else if (msg.type === 'cancelled') {
        task.reject(new CodecError('cancelled', 'Task cancelled.'));
      } else {
        task.resolve(msg);
      }
      this.pump();
    };

    slot.worker.onerror = (event: ErrorEvent) => {
      const task = slot.activeTask;
      slot.activeTask = null;
      if (!this.disposed) {
        this.respawnSlot(slot);
      }
      if (task) {
        task.reject(new CodecError('internal-error', event.message || 'Worker error.'));
      }
      this.pump();
    };
  }

  private respawnSlot(slot: WorkerSlot): void {
    try {
      slot.worker.terminate();
    } catch {
      // ignore terminate error
    }
    if (this.disposed) return;
    slot.worker = this.createWorker();
    this.attachListeners(slot);
  }

  private enqueue(
    request: WorkerRequest,
    transfer: Transferable[],
    onProgress?: ProgressCallback,
  ): Promise<WorkerResponse> {
    if (this.disposed) {
      return Promise.reject(new CodecError('cancelled', 'Worker pool has been disposed.'));
    }
    return new Promise<WorkerResponse>((resolve, reject) => {
      this.queue.push({ id: request.id, request, transfer, onProgress, resolve, reject });
      this.pump();
    });
  }

  private pump(): void {
    if (this.disposed) return;
    while (this.queue.length > 0) {
      const slot = this.ensureSlot();
      if (!slot) break;
      const task = this.queue.shift();
      if (!task) break;
      slot.activeTask = task;
      try {
        slot.worker.postMessage(task.request, task.transfer);
      } catch (err) {
        slot.activeTask = null;
        this.respawnSlot(slot);
        task.reject(
          new CodecError(
            'internal-error',
            err instanceof Error ? err.message : 'Failed to post message to worker.',
          ),
        );
      }
    }
  }

  probe(taskId?: string): Promise<CanvasProbeResult> {
    const id = taskId ?? nextTaskId();
    return this.enqueue({ type: 'probe', id }, []).then((res) => {
      if (res.type !== 'probe-result') {
        throw new CodecError('internal-error', `Unexpected worker response: ${res.type}`);
      }
      return res.result;
    });
  }

  check(
    bytes: Uint8Array | ArrayBuffer,
    filename: string,
    mime: string,
    rule?: FormRule,
    taskId?: string,
  ): Promise<FileCheckReport> {
    const id = taskId ?? nextTaskId();
    const buf = toExactOwnedArrayBuffer(bytes);
    return this.enqueue(
      { type: 'check', id, bytes: buf, filename, mime, rule },
      [buf],
    ).then((res) => {
      if (res.type !== 'check-result') {
        throw new CodecError('internal-error', `Unexpected worker response: ${res.type}`);
      }
      return res.result;
    });
  }

  classify(
    bytes: Uint8Array | ArrayBuffer,
    filename: string,
    mime: string,
    canvasTrusted: boolean,
    predecoded?: PredecodedBuffer,
    taskId?: string,
  ): Promise<ClassifyTaskResult> {
    const id = taskId ?? nextTaskId();
    const buf = toExactOwnedArrayBuffer(bytes);
    const clonedPre = clonePredecoded(predecoded);
    const transfer: Transferable[] = [buf];
    if (clonedPre) transfer.push(clonedPre.data);

    return this.enqueue(
      {
        type: 'classify',
        id,
        bytes: buf,
        filename,
        mime,
        canvasTrusted,
        ...(clonedPre ? { predecoded: clonedPre } : {}),
      },
      transfer,
    ).then((res) => {
      if (res.type !== 'classify-result') {
        throw new CodecError('internal-error', `Unexpected worker response: ${res.type}`);
      }
      return {
        classification: res.result,
        previewBytes: res.previewBytes,
        width: res.width,
        height: res.height,
      };
    });
  }

  cleanupPreview(
    bytes: Uint8Array | ArrayBuffer,
    filename: string,
    mime: string,
    options: SignatureCleanupOptions,
    docKind: string,
    allowBinarize: boolean,
    canvasTrusted: boolean,
    predecoded?: PredecodedBuffer,
    taskId?: string,
  ): Promise<CleanupPreviewTaskResult> {
    const id = taskId ?? nextTaskId();
    const buf = toExactOwnedArrayBuffer(bytes);
    const clonedPre = clonePredecoded(predecoded);
    const transfer: Transferable[] = [buf];
    if (clonedPre) transfer.push(clonedPre.data);

    return this.enqueue(
      {
        type: 'cleanup-preview',
        id,
        bytes: buf,
        filename,
        mime,
        options,
        docKind,
        allowBinarize,
        canvasTrusted,
        ...(clonedPre ? { predecoded: clonedPre } : {}),
      },
      transfer,
    ).then((res) => {
      if (res.type !== 'cleanup-preview-result') {
        throw new CodecError('internal-error', `Unexpected worker response: ${res.type}`);
      }
      return {
        pngBytes: res.pngBytes,
        width: res.width,
        height: res.height,
        inkRatio: res.inkRatio,
        blockedReason: res.blockedReason,
      };
    });
  }

  process(
    bytes: Uint8Array | ArrayBuffer,
    filename: string,
    mime: string,
    options: ProcessOptions,
    canvasTrusted: boolean,
    onProgress?: ProgressCallback,
    predecoded?: PredecodedBuffer,
    taskId?: string,
  ): { id: string; promise: Promise<ProcessResult>; cancel: () => void } {
    const id = taskId ?? nextTaskId();
    const buf = toExactOwnedArrayBuffer(bytes);
    const clonedPre = clonePredecoded(predecoded);
    const transfer: Transferable[] = [buf];
    if (clonedPre) transfer.push(clonedPre.data);

    const promise = this.enqueue(
      {
        type: 'process',
        id,
        bytes: buf,
        filename,
        mime,
        options,
        canvasTrusted,
        ...(clonedPre ? { predecoded: clonedPre } : {}),
      },
      transfer,
      onProgress,
    ).then((res) => {
      if (res.type !== 'process-result') {
        throw new CodecError('internal-error', `Unexpected worker response: ${res.type}`);
      }
      return res.result;
    });

    return {
      id,
      promise,
      cancel: () => this.cancel(id),
    };
  }

  cancel(taskId: string): boolean {
    const queueIdx = this.queue.findIndex((t) => t.id === taskId);
    if (queueIdx >= 0) {
      const [removed] = this.queue.splice(queueIdx, 1);
      removed?.reject(new CodecError('cancelled', 'Task cancelled.'));
      return true;
    }

    for (const slot of this.slots) {
      if (slot.activeTask?.id === taskId) {
        const task = slot.activeTask;
        slot.activeTask = null;
        try {
          slot.worker.postMessage({ type: 'cancel', id: taskId });
        } catch {
          // ignore if worker is already terminating
        }
        // Terminate and respawn immediately to abort CPU-bound wasm loops cleanly.
        this.respawnSlot(slot);
        task.reject(new CodecError('cancelled', 'Task cancelled.'));
        this.pump();
        return true;
      }
    }

    return false;
  }

  getActiveCount(): number {
    let count = 0;
    for (const slot of this.slots) {
      if (slot.activeTask) count++;
    }
    return count;
  }

  getQueueLength(): number {
    return this.queue.length;
  }

  dispose(): void {
    this.disposed = true;
    while (this.queue.length > 0) {
      const task = this.queue.shift();
      task?.reject(new CodecError('cancelled', 'Worker pool disposed.'));
    }
    for (const slot of this.slots) {
      const task = slot.activeTask;
      slot.activeTask = null;
      try {
        slot.worker.terminate();
      } catch {
        // ignore terminate error
      }
      task?.reject(new CodecError('cancelled', 'Worker pool disposed.'));
    }
    this.slots.length = 0;
  }
}
