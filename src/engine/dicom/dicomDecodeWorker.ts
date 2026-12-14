import { parseDicomPart10, type ParsedDicomInstance } from './dicomParser';

export type DicomDecodeWorkerRequest =
  | {
      type: 'decode';
      jobId: number;
      fileName: string;
      buffer: ArrayBuffer;
    }
  | {
      type: 'cancel';
      jobId: number;
    };

export type DicomDecodeWorkerResponse =
  | {
      jobId: number;
      ok: true;
      parsed: ParsedDicomInstance;
    }
  | {
      jobId: number;
      ok: false;
      cancelled?: boolean;
      error: string;
    };

function collectTransferableBuffer(
  view: ArrayBufferView | undefined,
  seen: Set<ArrayBuffer>,
  transfer: Transferable[]
): { replaced?: ArrayBuffer } {
  if (!view) return {};
  const ab = view.buffer;
  if (!(ab instanceof ArrayBuffer)) return {};
  if (view.byteOffset !== 0 || view.byteLength !== ab.byteLength || seen.has(ab)) {
    const isolated = new Uint8Array(view.byteLength);
    isolated.set(new Uint8Array(ab, view.byteOffset, view.byteLength));
    seen.add(isolated.buffer);
    transfer.push(isolated.buffer);
    return { replaced: isolated.buffer };
  }
  seen.add(ab);
  transfer.push(ab);
  return {};
}

const workerScope =
  typeof self !== 'undefined'
    ? (self as unknown as {
        onmessage: ((ev: MessageEvent<DicomDecodeWorkerRequest>) => void) | null;
        postMessage: (msg: DicomDecodeWorkerResponse, transfer?: Transferable[]) => void;
      })
    : null;

const cancelledJobIds = new Set<number>();

function markCancelled(jobId: number): void {
  cancelledJobIds.add(jobId);
  if (cancelledJobIds.size > 512) {
    const oldest = cancelledJobIds.values().next().value;
    if (oldest !== undefined) cancelledJobIds.delete(oldest);
  }
}

if (workerScope) {
  workerScope.onmessage = (ev: MessageEvent<DicomDecodeWorkerRequest>) => {
    const msg = ev.data;
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'cancel') {
      markCancelled(msg.jobId);
      return;
    }

    const { jobId, fileName, buffer } = msg;
    if (cancelledJobIds.has(jobId)) {
      cancelledJobIds.delete(jobId);
      workerScope.postMessage({ jobId, ok: false, cancelled: true, error: 'DICOM decode cancelled' });
      return;
    }

    try {
      const parsed = parseDicomPart10(new Uint8Array(buffer), { fileName });
      if (cancelledJobIds.has(jobId)) {
        cancelledJobIds.delete(jobId);
        workerScope.postMessage({ jobId, ok: false, cancelled: true, error: 'DICOM decode cancelled' });
        return;
      }

      const seen = new Set<ArrayBuffer>();
      const transfer: Transferable[] = [];

      for (const frame of parsed.frames) {
        if (frame.pixels) {
          const res = collectTransferableBuffer(frame.pixels, seen, transfer);
          if (res.replaced) {
            if (frame.pixels instanceof Int16Array) {
              frame.pixels = new Int16Array(res.replaced);
            } else if (frame.pixels instanceof Uint16Array) {
              frame.pixels = new Uint16Array(res.replaced);
            } else if (frame.pixels instanceof Int8Array) {
              frame.pixels = new Int8Array(res.replaced);
            } else {
              frame.pixels = new Uint8Array(res.replaced);
            }
          }
        }
        if (frame.encodedFrameBytes) {
          const res = collectTransferableBuffer(frame.encodedFrameBytes, seen, transfer);
          if (res.replaced) {
            frame.encodedFrameBytes = new Uint8Array(res.replaced);
          }
        }
      }

      workerScope.postMessage({ jobId, ok: true, parsed }, transfer);
    } catch (err) {
      workerScope.postMessage({
        jobId,
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  };
}
