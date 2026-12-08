import { parseDicomPart10, type ParsedDicomInstance } from './dicomParser';
import type { DicomDecodeWorkerResponse } from './dicomDecodeWorker';

export interface DicomDecodeJobOptions {
  signal?: AbortSignal;
  priority?: 'high' | 'low';
}

export interface DicomWorkerPoolStats {
  workerCount: number;
  activeJobs: number;
  queuedJobs: number;
  mode: 'worker' | 'async-fallback';
  workerInitError: string | null;
}

interface PendingJob {
  jobId: number;
  docId: string;
  fileName: string;
  bytes: Uint8Array;
  priority: 'high' | 'low';
  signal?: AbortSignal;
  aborted: boolean;
  abortHandler?: () => void;
  resolve: (parsed: ParsedDicomInstance) => void;
  reject: (err: unknown) => void;
}

interface WorkerSlot {
  worker: Worker;
  busyJobId: number | null;
}

function createAbortError(message = 'DICOM decode cancelled'): Error {
  const err = new Error(message);
  err.name = 'AbortError';
  return err;
}

export class DicomDecodeWorkerPool {
  private readonly maxWorkers: number;
  private slots: WorkerSlot[] = [];
  private activeJobsById = new Map<number, PendingJob>();
  private queue: PendingJob[] = [];
  private fallbackActiveCount = 0;
  private nextJobId = 1;
  private workersDisabled = false;
  private workerInitError: string | null = null;

  constructor(maxWorkers = 2) {
    this.maxWorkers = Math.max(1, maxWorkers);
  }

  private canUseWebWorkers(): boolean {
    return (
      !this.workersDisabled &&
      typeof window !== 'undefined' &&
      typeof Worker !== 'undefined'
    );
  }

  private spawnSlot(): WorkerSlot | null {
    if (!this.canUseWebWorkers()) return null;
    try {
      const worker = new Worker(new URL('./dicomDecodeWorker.ts', import.meta.url), {
        type: 'module',
      });
      const slot: WorkerSlot = { worker, busyJobId: null };

      worker.onmessage = (ev: MessageEvent<DicomDecodeWorkerResponse>) => {
        const msg = ev.data;
        const job = this.activeJobsById.get(msg.jobId);
        this.activeJobsById.delete(msg.jobId);
        slot.busyJobId = null;
        if (job) {
          this.cleanupJobSignal(job);
          if (!job.aborted) {
            if (msg.ok) {
              job.resolve(msg.parsed);
            } else {
              job.reject(new Error(msg.error || `Failed to decode DICOM "${job.fileName}"`));
            }
          }
        }
        this.pumpQueue();
      };

      worker.onerror = (ev) => {
        const failedJobId = slot.busyJobId;
        const idx = this.slots.indexOf(slot);
        if (idx >= 0) this.slots.splice(idx, 1);
        try {
          worker.terminate();
        } catch {
          // ignore
        }
        const errText = ev?.message || 'DICOM decode worker error';
        if (this.slots.length === 0) {
          this.workersDisabled = true;
          this.workerInitError = errText;
        }
        if (failedJobId !== null) {
          const failedJob = this.activeJobsById.get(failedJobId);
          this.activeJobsById.delete(failedJobId);
          if (failedJob && !failedJob.aborted) {
            // Re-run cleanly on async fallback rather than losing a valid slice
            this.queue.unshift(failedJob);
          }
        }
        this.pumpQueue();
      };

      this.slots.push(slot);
      return slot;
    } catch (err) {
      this.workersDisabled = true;
      this.workerInitError = err instanceof Error ? err.message : String(err);
      return null;
    }
  }

  private cleanupJobSignal(job: PendingJob): void {
    if (job.signal && job.abortHandler) {
      job.signal.removeEventListener('abort', job.abortHandler);
      job.abortHandler = undefined;
    }
  }

  private insertQueuedJob(job: PendingJob): void {
    if (job.priority === 'high') {
      let insertAt = this.queue.length;
      for (let i = 0; i < this.queue.length; i++) {
        if (this.queue[i].priority !== 'high') {
          insertAt = i;
          break;
        }
      }
      this.queue.splice(insertAt, 0, job);
    } else {
      this.queue.push(job);
    }
  }

  private pumpQueue(): void {
    if (this.queue.length === 0) return;

    if (this.canUseWebWorkers()) {
      while (this.queue.length > 0) {
        let idleSlot = this.slots.find((s) => s.busyJobId === null) ?? null;
        if (!idleSlot && this.slots.length < this.maxWorkers) {
          idleSlot = this.spawnSlot();
        }
        if (!idleSlot) break;

        const job = this.queue.shift()!;
        if (job.aborted || job.signal?.aborted) {
          this.cleanupJobSignal(job);
          job.reject(createAbortError());
          continue;
        }

        idleSlot.busyJobId = job.jobId;
        this.activeJobsById.set(job.jobId, job);
        try {
          const isolatedCopy = job.bytes.slice();
          idleSlot.worker.postMessage(
            {
              jobId: job.jobId,
              fileName: job.fileName,
              buffer: isolatedCopy.buffer,
            },
            [isolatedCopy.buffer]
          );
        } catch (err) {
          this.activeJobsById.delete(job.jobId);
          idleSlot.busyJobId = null;
          this.workersDisabled = true;
          this.workerInitError = err instanceof Error ? err.message : String(err);
          this.queue.unshift(job);
          break;
        }
      }
      if (this.canUseWebWorkers()) {
        return;
      }
    }

    // Asynchronous chunked fallback (Node/Vitest or environments blocking module workers)
    while (this.queue.length > 0 && this.fallbackActiveCount < this.maxWorkers) {
      const job = this.queue.shift()!;
      if (job.aborted || job.signal?.aborted) {
        this.cleanupJobSignal(job);
        job.reject(createAbortError());
        continue;
      }
      this.fallbackActiveCount += 1;
      this.activeJobsById.set(job.jobId, job);

      setTimeout(() => {
        try {
          if (job.aborted || job.signal?.aborted) {
            this.cleanupJobSignal(job);
            job.reject(createAbortError());
          } else {
            const parsed = parseDicomPart10(job.bytes, { fileName: job.fileName });
            this.cleanupJobSignal(job);
            if (!job.aborted && !job.signal?.aborted) {
              job.resolve(parsed);
            }
          }
        } catch (err) {
          this.cleanupJobSignal(job);
          if (!job.aborted) {
            job.reject(err);
          }
        } finally {
          this.activeJobsById.delete(job.jobId);
          this.fallbackActiveCount = Math.max(0, this.fallbackActiveCount - 1);
          this.pumpQueue();
        }
      }, 0);
    }
  }

  public decodeDicomFile(
    docId: string,
    fileName: string,
    bytes: Uint8Array,
    opts?: DicomDecodeJobOptions
  ): Promise<ParsedDicomInstance> {
    if (opts?.signal?.aborted) {
      return Promise.reject(createAbortError());
    }

    return new Promise<ParsedDicomInstance>((resolve, reject) => {
      const job: PendingJob = {
        jobId: this.nextJobId++,
        docId,
        fileName,
        bytes,
        priority: opts?.priority ?? 'high',
        signal: opts?.signal,
        aborted: false,
        resolve,
        reject,
      };

      if (opts?.signal) {
        const onAbort = () => {
          job.aborted = true;
          this.cleanupJobSignal(job);
          const qIdx = this.queue.indexOf(job);
          if (qIdx >= 0) {
            this.queue.splice(qIdx, 1);
          }
          reject(createAbortError());
        };
        job.abortHandler = onAbort;
        opts.signal.addEventListener('abort', onAbort, { once: true });
      }

      this.insertQueuedJob(job);
      this.pumpQueue();
    });
  }

  public cancelDocument(docId: string): number {
    let cancelled = 0;
    for (let i = this.queue.length - 1; i >= 0; i--) {
      const job = this.queue[i];
      if (job.docId === docId) {
        this.queue.splice(i, 1);
        job.aborted = true;
        this.cleanupJobSignal(job);
        job.reject(createAbortError(`Cancelled DICOM decode for document ${docId}`));
        cancelled += 1;
      }
    }
    for (const job of this.activeJobsById.values()) {
      if (job.docId === docId && !job.aborted) {
        job.aborted = true;
        this.cleanupJobSignal(job);
        job.reject(createAbortError(`Cancelled in-flight DICOM decode for document ${docId}`));
        cancelled += 1;
      }
    }
    return cancelled;
  }

  public dispose(): void {
    while (this.queue.length > 0) {
      const job = this.queue.shift()!;
      job.aborted = true;
      this.cleanupJobSignal(job);
      job.reject(createAbortError('DICOM worker pool disposed'));
    }
    for (const job of this.activeJobsById.values()) {
      job.aborted = true;
      this.cleanupJobSignal(job);
      job.reject(createAbortError('DICOM worker pool disposed'));
    }
    this.activeJobsById.clear();
    for (const slot of this.slots) {
      slot.busyJobId = null;
      try {
        slot.worker.terminate();
      } catch {
        // ignore
      }
    }
    this.slots = [];
    this.fallbackActiveCount = 0;
  }

  public getWorkerStats(): DicomWorkerPoolStats {
    return {
      workerCount: this.slots.length,
      activeJobs: this.activeJobsById.size,
      queuedJobs: this.queue.length,
      mode: this.canUseWebWorkers() ? 'worker' : 'async-fallback',
      workerInitError: this.workerInitError,
    };
  }
}

export const dicomWorkerPool = new DicomDecodeWorkerPool(2);
