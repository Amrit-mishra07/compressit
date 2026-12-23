import { describe, expect, it, vi } from 'vitest';
import { CodecError } from '../../codecs/imagedata.ts';
import type { WorkerRequest, WorkerResponse } from '../../types/worker.ts';
import { WorkerPool, type WorkerLike } from '../pool.ts';

class MockWorker implements WorkerLike {
  onmessage: ((event: MessageEvent<WorkerResponse>) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  terminated = false;
  posted: { msg: WorkerRequest; transfer?: Transferable[] }[] = [];

  postMessage(message: WorkerRequest, transfer?: Transferable[]): void {
    this.posted.push({ msg: message, transfer });
  }

  terminate(): void {
    this.terminated = true;
  }

  emit(response: WorkerResponse): void {
    this.onmessage?.({ data: response } as MessageEvent<WorkerResponse>);
  }

  emitError(message: string): void {
    this.onerror?.({ message } as ErrorEvent);
  }
}

describe('worker/pool', () => {
  it('enforces concurrency cap, transfers ArrayBuffers, and delivers progress', async () => {
    const workers: MockWorker[] = [];
    const pool = new WorkerPool({
      maxConcurrency: 2,
      createWorker: () => {
        const w = new MockWorker();
        workers.push(w);
        return w;
      },
    });

    const p1 = pool.check(new Uint8Array([1, 2, 3]), 'a.jpg', 'image/jpeg', undefined, 't1');
    const p2 = pool.check(new Uint8Array([4, 5, 6]), 'b.jpg', 'image/jpeg', undefined, 't2');
    const p3 = pool.check(new Uint8Array([7, 8, 9]), 'c.jpg', 'image/jpeg', undefined, 't3');

    expect(workers).toHaveLength(2);
    expect(pool.getActiveCount()).toBe(2);
    expect(pool.getQueueLength()).toBe(1);
    expect(workers[0]?.posted[0]?.transfer).toHaveLength(1);

    const mockReport = {
      detectedFormat: 'jpeg' as const,
      declaredExtension: 'jpg',
      declaredMime: 'image/jpeg',
      sizeBytes: 3,
      colorSpace: 'srgb' as const,
      exifOrientation: 1,
      isTruncated: false,
      isCorrupt: false,
      filename: { original: 'a.jpg', safeAscii: 'a.jpg', isRisky: false, reasons: [] },
      diagnostics: [],
    };
    workers[0]?.emit({ type: 'check-result', id: 't1', result: mockReport });
    expect(await p1).toEqual(mockReport);
    expect(pool.getQueueLength()).toBe(0);
    expect(workers[0]?.posted[1]?.msg.id).toBe('t3');

    workers[1]?.emit({ type: 'check-result', id: 't2', result: mockReport });
    workers[0]?.emit({ type: 'check-result', id: 't3', result: mockReport });
    await Promise.all([p2, p3]);

    const onProgress = vi.fn();
    const proc = pool.process(
      new Uint8Array([1, 2]),
      'x.jpg',
      'image/jpeg',
      {
        outputFormat: 'jpeg',
        qualityPreset: 'balanced',
        makeItUnder: true,
        resize: { mode: 'none', fit: 'contain' },
        background: '#FFFFFF',
        metadataMode: 'strip-all',
        safeAsciiFilename: true,
      },
      false,
      onProgress,
      { width: 2, height: 2, data: new ArrayBuffer(16), decodedVia: 'heic-to-csp' },
      'p1',
    );
    // Transfers both file bytes and predecoded pixel buffer
    expect(workers[0]?.posted[2]?.transfer).toHaveLength(2);
    workers[0]?.emit({ type: 'progress', id: 'p1', stage: 'optimising', fraction: 0.5, bestBytes: 1200 });
    expect(onProgress).toHaveBeenCalledWith({ stage: 'optimising', fraction: 0.5, bestBytes: 1200 });
    workers[0]?.emit({ type: 'cancelled', id: 'p1' });
    await expect(proc.promise).rejects.toMatchObject({ code: 'cancelled' });

    pool.dispose();
  });

  it('cancels active and queued tasks cleanly and respawns on cancel or error', async () => {
    const workers: MockWorker[] = [];
    const pool = new WorkerPool({
      maxConcurrency: 1,
      createWorker: () => {
        const w = new MockWorker();
        workers.push(w);
        return w;
      },
    });

    const p1 = pool.probe('t1');
    const p2 = pool.probe('t2');
    const p3 = pool.probe('t3');

    expect(pool.cancel('t2')).toBe(true);
    await expect(p2).rejects.toBeInstanceOf(CodecError);
    await expect(p2).rejects.toMatchObject({ code: 'cancelled' });

    // Cancelling active task terminates old worker, spawns replacement, and pumps t3
    expect(pool.cancel('t1')).toBe(true);
    expect(workers[0]?.terminated).toBe(true);
    expect(workers).toHaveLength(2);
    await expect(p1).rejects.toMatchObject({ code: 'cancelled' });
    expect(workers[1]?.posted[0]?.msg.id).toBe('t3');

    // Fatal worker error rejects active task and respawns slot
    workers[1]?.emitError('boom');
    expect(workers[1]?.terminated).toBe(true);
    expect(workers).toHaveLength(3);
    await expect(p3).rejects.toMatchObject({ code: 'internal-error' });

    pool.dispose();
    expect(workers[2]?.terminated).toBe(true);
  });
});
