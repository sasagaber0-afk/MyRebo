import { parseDicomPart10, type ParsedDicomInstance } from './dicomParser';

export interface DicomDecodeWorkerRequest {
  jobId: number;
  fileName: string;
  buffer: ArrayBuffer;
}

export type DicomDecodeWorkerResponse =
  | {
      jobId: number;
      ok: true;
      parsed: ParsedDicomInstance;
    }
  | {
      jobId: number;
      ok: false;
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

const workerScope = typeof self !== 'undefined' ? (self as unknown as {
  onmessage: ((ev: MessageEvent<DicomDecodeWorkerRequest>) => void) | null;
  postMessage: (msg: DicomDecodeWorkerResponse, transfer?: Transferable[]) => void;
}) : null;

if (workerScope) {
  workerScope.onmessage = (ev: MessageEvent<DicomDecodeWorkerRequest>) => {
    const { jobId, fileName, buffer } = ev.data;
    try {
      const parsed = parseDicomPart10(new Uint8Array(buffer), { fileName });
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
