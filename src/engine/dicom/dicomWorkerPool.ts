import { parseDicomPart10, type ParsedDicomInstance } from './dicomParser';
import type { DicomDecodeWorkerResponse } from './dicomDecodeWorker';

export interface DicomDecodeJobOptions {
  signal?: AbortSignal;
  priority?: 'high' | 'low';
}

export interface DicomWorkerPoolStats {
  workerCount: number;
  maxWorkers: number;
  activeJobs: number;
  queuedJobs: number;
  cancelledQueuedJobs: number;
  cancelledActiveJobs: number;
  workerRecycles: number;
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
  private maxWorkers: number;
  private slots: WorkerSlot[] = [];
  private activeJobsById = new Map<number, PendingJob>();
  private queue: PendingJob[] = [];
  private fallbackActiveCount = 0;
  private nextJobId = 1;
  private cancelledQueuedJobs = 0;
  private cancelledActiveJobs = 0;
  private workerRecycles = 0;
  private workersDisabled = false;
  private workerInitError: string | null = null;
  private yieldLowUntilMs = 0;
  private yieldTimer: ReturnType<typeof setTimeout> | null = null;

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

  private terminateSlotCleanly(slot: WorkerSlot): void {
    const idx = this.slots.indexOf(slot);
    if (idx >= 0) {
      this.slots.splice(idx, 1);
    }
    slot.busyJobId = null;
    slot.worker.onmessage = null;
    slot.worker.onerror = null;
    try {
      slot.worker.terminate();
    } catch {
      // ignore termination failure
    }
  }

  private spawnSlot(): WorkerSlot | null {
    if (!this.canUseWebWorkers()) return null;
    try {
      const worker = new Worker(new URL('./dicomDecodeWorker.ts', import.meta.url), {
        type: 'module',
      });
      const slot: WorkerSlot = { worker, busyJobId: null };

      worker.onmessage = (ev: MessageEvent<DicomDecodeWorkerResponse>) => {
        if (!this.slots.includes(slot)) return;
        const msg = ev.data;
        const job = this.activeJobsById.get(msg.jobId);
        this.activeJobsById.delete(msg.jobId);
        slot.busyJobId = null;
        if (job) {
          this.cleanupJobSignal(job);
          if (!job.aborted && !job.signal?.aborted) {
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
        if (!this.slots.includes(slot)) return;
        const failedJobId = slot.busyJobId;
        this.terminateSlotCleanly(slot);
        const errText = ev?.message || 'DICOM decode worker error';
        if (this.slots.length === 0) {
          this.workersDisabled = true;
          this.workerInitError = errText;
        }
        if (failedJobId !== null) {
          const failedJob = this.activeJobsById.get(failedJobId);
          this.activeJobsById.delete(failedJobId);
          if (failedJob && !failedJob.aborted && !failedJob.signal?.aborted) {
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

  private cancelActiveJob(job: PendingJob, reasonMessage?: string): boolean {
    if (!this.activeJobsById.has(job.jobId) && job.aborted) {
      return false;
    }
    const wasActive = this.activeJobsById.delete(job.jobId);
    job.aborted = true;
    this.cleanupJobSignal(job);
    if (wasActive) {
      this.cancelledActiveJobs += 1;
    }

    const busySlot = this.slots.find((s) => s.busyJobId === job.jobId);
    if (busySlot) {
      try {
        busySlot.worker.postMessage({ type: 'cancel', jobId: job.jobId });
      } catch {
        // ignore best-effort notify before termination
      }
      this.terminateSlotCleanly(busySlot);
      this.workerRecycles += 1;
    }

    job.reject(createAbortError(reasonMessage));
    this.pumpQueue();
    return wasActive;
  }

  private canDispatchJob(job: PendingJob): boolean {
    if (job.priority === 'high') return true;
    return Date.now() >= this.yieldLowUntilMs;
  }

  private scheduleYieldResume(): void {
    const delayMs = Math.max(10, this.yieldLowUntilMs - Date.now());
    if (this.yieldTimer !== null) return;
    this.yieldTimer = setTimeout(() => {
      this.yieldTimer = null;
      this.pumpQueue();
    }, delayMs);
  }

  public notifyUserInteraction(yieldMs = 120): void {
    const safeMs = Math.max(0, Math.min(2000, Math.floor(yieldMs)));
    if (safeMs <= 0) return;
    this.yieldLowUntilMs = Math.max(this.yieldLowUntilMs, Date.now() + safeMs);
  }

  private pumpQueue(): void {
    if (this.queue.length === 0) return;

    if (this.canUseWebWorkers()) {
      while (this.queue.length > 0) {
        const nextCandidate = this.queue[0];
        if (!nextCandidate.aborted && !nextCandidate.signal?.aborted && !this.canDispatchJob(nextCandidate)) {
          this.scheduleYieldResume();
          break;
        }
        const busyCount = this.slots.filter((s) => s.busyJobId !== null).length;
        if (busyCount >= this.maxWorkers) break;
        let idleSlot = this.slots.find((s) => s.busyJobId === null) ?? null;
        if (!idleSlot && this.slots.length < this.maxWorkers) {
          idleSlot = this.spawnSlot();
        }
        if (!idleSlot) break;

        const job = this.queue.shift()!;
        if (job.aborted || job.signal?.aborted) {
          this.cleanupJobSignal(job);
          this.cancelledQueuedJobs += 1;
          job.reject(createAbortError());
          continue;
        }

        idleSlot.busyJobId = job.jobId;
        this.activeJobsById.set(job.jobId, job);
        try {
          const isolatedCopy = job.bytes.slice();
          idleSlot.worker.postMessage(
            {
              type: 'decode',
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
      const nextCandidate = this.queue[0];
      if (!nextCandidate.aborted && !nextCandidate.signal?.aborted && !this.canDispatchJob(nextCandidate)) {
        this.scheduleYieldResume();
        break;
      }
      const job = this.queue.shift()!;
      if (job.aborted || job.signal?.aborted) {
        this.cleanupJobSignal(job);
        this.cancelledQueuedJobs += 1;
        job.reject(createAbortError());
        continue;
      }
      this.fallbackActiveCount += 1;
      this.activeJobsById.set(job.jobId, job);

      setTimeout(() => {
        try {
          if (job.aborted || job.signal?.aborted || !this.activeJobsById.has(job.jobId)) {
            this.cleanupJobSignal(job);
            if (!job.aborted) {
              job.aborted = true;
              job.reject(createAbortError());
            }
          } else {
            const parsed = parseDicomPart10(job.bytes, { fileName: job.fileName });
            this.cleanupJobSignal(job);
            if (!job.aborted && !job.signal?.aborted && this.activeJobsById.has(job.jobId)) {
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
          if (job.aborted) return;
          const qIdx = this.queue.indexOf(job);
          if (qIdx >= 0) {
            this.queue.splice(qIdx, 1);
            job.aborted = true;
            this.cancelledQueuedJobs += 1;
            this.cleanupJobSignal(job);
            reject(createAbortError());
            return;
          }
          if (this.activeJobsById.has(job.jobId)) {
            this.cancelActiveJob(job);
            return;
          }
          job.aborted = true;
          this.cleanupJobSignal(job);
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
        this.cancelledQueuedJobs += 1;
        this.cleanupJobSignal(job);
        job.reject(createAbortError(`Cancelled DICOM decode for document ${docId}`));
        cancelled += 1;
      }
    }
    for (const job of [...this.activeJobsById.values()]) {
      if (job.docId === docId && !job.aborted) {
        if (this.cancelActiveJob(job, `Cancelled in-flight DICOM decode for document ${docId}`)) {
          cancelled += 1;
        }
      }
    }
    return cancelled;
  }

  public dispose(): void {
    if (this.yieldTimer !== null) {
      clearTimeout(this.yieldTimer);
      this.yieldTimer = null;
    }
    this.yieldLowUntilMs = 0;
    while (this.queue.length > 0) {
      const job = this.queue.shift()!;
      job.aborted = true;
      this.cancelledQueuedJobs += 1;
      this.cleanupJobSignal(job);
      job.reject(createAbortError('DICOM worker pool disposed'));
    }
    for (const job of [...this.activeJobsById.values()]) {
      job.aborted = true;
      this.cancelledActiveJobs += 1;
      this.cleanupJobSignal(job);
      job.reject(createAbortError('DICOM worker pool disposed'));
    }
    this.activeJobsById.clear();
    for (const slot of [...this.slots]) {
      this.terminateSlotCleanly(slot);
    }
    this.fallbackActiveCount = 0;
  }

  public setMaxWorkers(nextMaxWorkers: number): void {
    const clamped = Math.max(1, Math.min(8, Math.floor(Number.isFinite(nextMaxWorkers) ? nextMaxWorkers : 2)));
    this.maxWorkers = clamped;
    while (this.slots.length > this.maxWorkers) {
      const idleSlot = this.slots.find((s) => s.busyJobId === null);
      if (!idleSlot) break;
      this.terminateSlotCleanly(idleSlot);
    }
    this.pumpQueue();
  }

  public getWorkerStats(): DicomWorkerPoolStats {
    return {
      workerCount: this.slots.length,
      maxWorkers: this.maxWorkers,
      activeJobs: this.activeJobsById.size,
      queuedJobs: this.queue.length,
      cancelledQueuedJobs: this.cancelledQueuedJobs,
      cancelledActiveJobs: this.cancelledActiveJobs,
      workerRecycles: this.workerRecycles,
      mode: this.canUseWebWorkers() ? 'worker' : 'async-fallback',
      workerInitError: this.workerInitError,
    };
  }
}

export const dicomWorkerPool = new DicomDecodeWorkerPool(2);
