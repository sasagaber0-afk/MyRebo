import { resolveDicomValueUnit, type DicomSliceMeta, type DicomWindowLevel } from '@shared/dicomModel';
import { base64ToUint8Array, uint8ArrayToBase64 } from '@engine/parser/documentLoader';
import { DICOM_LIMITS, parseDicomPart10, type DicomTypedPixels, type ParsedDicomFrame } from './dicomParser';

export interface StoredDicomSlice extends ParsedDicomFrame {
  docId: string;
  byteLength: number;
}

export interface DicomStoreStats {
  sliceCount: number;
  rawFileCount: number;
  totalBytes: number;
  maxBytes: number;
}

export function computeAutoWindowLevel(
  pixels: DicomTypedPixels | undefined,
  meta: DicomSliceMeta
): DicomWindowLevel {
  if (
    meta.defaultWindowWidth !== undefined &&
    Number.isFinite(meta.defaultWindowWidth) &&
    meta.defaultWindowWidth > 0 &&
    meta.defaultWindowCenter !== undefined &&
    Number.isFinite(meta.defaultWindowCenter)
  ) {
    return {
      windowWidth: meta.defaultWindowWidth,
      windowCenter: meta.defaultWindowCenter,
      invert: false,
      presetId: 'auto',
    };
  }

  if (!pixels || pixels.length === 0) {
    return { windowWidth: 400, windowCenter: 40, invert: false, presetId: 'auto' };
  }

  const slope = meta.rescaleSlope || 1;
  const intercept = meta.rescaleIntercept || 0;
  const isRgb = meta.samplesPerPixel === 3;
  if (isRgb) {
    return { windowWidth: 255, windowCenter: 128, invert: false, presetId: 'auto' };
  }

  const step = Math.max(1, Math.floor(pixels.length / 65536));
  let minVal = Infinity;
  let maxVal = -Infinity;
  for (let i = 0; i < pixels.length; i += step) {
    const val = pixels[i] * slope + intercept;
    if (val < minVal) minVal = val;
    if (val > maxVal) maxVal = val;
  }
  if (!Number.isFinite(minVal) || !Number.isFinite(maxVal)) {
    return { windowWidth: 400, windowCenter: 40, invert: false, presetId: 'auto' };
  }
  const span = maxVal - minVal;
  return {
    windowWidth: span >= 1 ? Math.round(span) : Math.max(1e-6, span),
    windowCenter: span >= 1 ? Math.round((minVal + maxVal) / 2) : (minVal + maxVal) / 2,
    invert: false,
    presetId: 'auto',
  };
}

export function computeDicomVoiLutParams(
  windowWidth: number,
  windowCenter: number,
  isHounsfield: boolean
): { binaryThreshold: boolean; halfLow: number; invDenom: number } {
  const ww = Math.max(1e-6, windowWidth);
  if (ww === 1 && isHounsfield) {
    return {
      binaryThreshold: true,
      halfLow: windowCenter - 0.5,
      invDenom: 255,
    };
  }
  if (ww >= 2) {
    return {
      binaryThreshold: false,
      halfLow: windowCenter - 0.5 - (ww - 1) / 2,
      invDenom: 255 / (ww - 1),
    };
  }
  // Fractional / narrow windows (0 < ww < 2): DICOM LINEAR_EXACT avoids 1/(ww - 1) singularity
  return {
    binaryThreshold: false,
    halfLow: windowCenter - ww / 2,
    invDenom: 255 / ww,
  };
}

export function renderDicomSliceToRgba(
  slice: Pick<ParsedDicomFrame, 'meta' | 'pixels'>,
  wl?: DicomWindowLevel | null
): Uint8ClampedArray {
  const { meta, pixels } = slice;
  if (
    !Number.isInteger(meta.rows) ||
    !Number.isInteger(meta.columns) ||
    meta.rows < 1 ||
    meta.columns < 1 ||
    meta.columns > Math.floor(DICOM_LIMITS.MAX_PIXELS_PER_FRAME / meta.rows)
  ) {
    throw new Error(`Invalid DICOM render dimensions (${meta.columns}×${meta.rows}).`);
  }
  const pixelCount = meta.rows * meta.columns;
  const rgba = new Uint8ClampedArray(pixelCount * 4);
  if (!pixels || pixels.length === 0) {
    for (let i = 0; i < pixelCount; i++) {
      rgba[i * 4 + 3] = 255;
    }
    return rgba;
  }

  const invertUser = Boolean(wl?.invert);
  if (meta.samplesPerPixel === 3) {
    const isYbr = meta.photometricInterpretation.toUpperCase().startsWith('YBR_FULL');
    const maxIdx = Math.min(pixelCount, Math.floor(pixels.length / 3));
    for (let i = 0; i < maxIdx; i++) {
      const c0 = pixels[i * 3];
      const c1 = pixels[i * 3 + 1];
      const c2 = pixels[i * 3 + 2];
      let r: number;
      let g: number;
      let b: number;
      if (isYbr) {
        r = c0 + 1.402 * (c2 - 128);
        g = c0 - 0.344136 * (c1 - 128) - 0.714136 * (c2 - 128);
        b = c0 + 1.772 * (c1 - 128);
      } else {
        r = c0;
        g = c1;
        b = c2;
      }
      let rc = Math.max(0, Math.min(255, Math.round(r)));
      let gc = Math.max(0, Math.min(255, Math.round(g)));
      let bc = Math.max(0, Math.min(255, Math.round(b)));
      if (invertUser) {
        rc = 255 - rc;
        gc = 255 - gc;
        bc = 255 - bc;
      }
      rgba[i * 4] = rc;
      rgba[i * 4 + 1] = gc;
      rgba[i * 4 + 2] = bc;
      rgba[i * 4 + 3] = 255;
    }
    return rgba;
  }

  const ww = Math.max(
    1e-6,
    wl && wl.windowWidth > 0 ? wl.windowWidth : meta.defaultWindowWidth ?? 400
  );
  const wc =
    wl && wl.windowWidth > 0
      ? wl.windowCenter
      : meta.defaultWindowCenter ?? 40;
  const slope = meta.rescaleSlope || 1;
  const intercept = meta.rescaleIntercept || 0;
  const isMonochrome1 = meta.photometricInterpretation.trim().toUpperCase() === 'MONOCHROME1';
  const invertOutput = isMonochrome1 !== invertUser;

  const unitInfo = resolveDicomValueUnit(meta);
  const { binaryThreshold, halfLow, invDenom } = computeDicomVoiLutParams(
    ww,
    wc,
    unitInfo.isHounsfield
  );
  const len = Math.min(pixelCount, pixels.length);

  for (let i = 0; i < len; i++) {
    const val = pixels[i] * slope + intercept;
    let gray: number;
    if (binaryThreshold) {
      gray = val <= halfLow ? 0 : 255;
    } else {
      const scaled = (val - halfLow) * invDenom;
      gray = scaled <= 0 ? 0 : scaled >= 255 ? 255 : Math.round(scaled);
    }
    if (invertOutput) {
      gray = 255 - gray;
    }
    const o = i * 4;
    rgba[o] = gray;
    rgba[o + 1] = gray;
    rgba[o + 2] = gray;
    rgba[o + 3] = 255;
  }

  return rgba;
}

export function sampleDicomIntensityAt(
  slice: Pick<ParsedDicomFrame, 'meta' | 'pixels'>,
  col: number,
  row: number
): { raw: number; value: number; unit: string; isHounsfield: boolean } | null {
  const { meta, pixels } = slice;
  if (!pixels || col < 0 || row < 0 || col >= meta.columns || row >= meta.rows) {
    return null;
  }
  const c = Math.floor(col);
  const r = Math.floor(row);
  const idx = r * meta.columns + c;
  if (meta.samplesPerPixel === 3) {
    const raw = pixels[idx * 3] ?? 0;
    return { raw, value: raw, unit: 'RGB', isHounsfield: false };
  }
  const raw = pixels[idx];
  if (raw === undefined) return null;
  const slope = meta.rescaleSlope || 1;
  const intercept = meta.rescaleIntercept || 0;
  const value = raw * slope + intercept;
  const { unit, isHounsfield } = resolveDicomValueUnit(meta);
  return { raw, value, unit, isHounsfield };
}

export function samplePixelValueAt(
  slice: Pick<ParsedDicomFrame, 'meta' | 'pixels'>,
  col: number,
  row: number
): { raw: number; hu: number; unit: string } | null {
  const sampled = sampleDicomIntensityAt(slice, col, row);
  if (!sampled) return null;
  return { raw: sampled.raw, hu: sampled.value, unit: sampled.unit };
}

export class DicomSliceStore {
  private readonly maxBytes: number;
  private slices = new Map<string, StoredDicomSlice>();
  private docSliceKeys = new Map<string, Set<string>>();
  private rawFiles = new Map<string, { docId: string; fileName: string; bytes: Uint8Array }>();
  private docRawKeys = new Map<string, Set<string>>();
  private sliceBytesTotal = 0;

  constructor(maxBytes = 256 * 1024 * 1024) {
    this.maxBytes = Math.max(1024, maxBytes);
  }

  private compositeKey(docId: string, sliceKey: string): string {
    return `${docId}::${sliceKey}`;
  }

  private measureSliceBytes(frame: ParsedDicomFrame): number {
    return (frame.pixels?.byteLength ?? 0) + (frame.encodedFrameBytes?.byteLength ?? 0);
  }

  private evictIfNeeded(): void {
    while (this.sliceBytesTotal > this.maxBytes && this.slices.size > 0) {
      const oldestKey = this.slices.keys().next().value;
      if (!oldestKey) break;
      const victim = this.slices.get(oldestKey);
      this.slices.delete(oldestKey);
      if (victim) {
        this.sliceBytesTotal = Math.max(0, this.sliceBytesTotal - victim.byteLength);
        this.docSliceKeys.get(victim.docId)?.delete(oldestKey);
      }
    }
  }

  public registerDocumentSlices(
    docId: string,
    frames: ParsedDicomFrame[],
    rawFilesList?: Array<{ fileName: string; bytes: Uint8Array }>
  ): void {
    let sliceKeySet = this.docSliceKeys.get(docId);
    if (!sliceKeySet) {
      sliceKeySet = new Set<string>();
      this.docSliceKeys.set(docId, sliceKeySet);
    }

    for (const frame of frames) {
      const key = this.compositeKey(docId, frame.sliceKey);
      const prev = this.slices.get(key);
      if (prev) {
        this.sliceBytesTotal = Math.max(0, this.sliceBytesTotal - prev.byteLength);
        this.slices.delete(key);
      }
      const byteLength = this.measureSliceBytes(frame);
      const entry: StoredDicomSlice = {
        ...frame,
        docId,
        byteLength,
      };
      this.slices.set(key, entry);
      this.sliceBytesTotal += byteLength;
      sliceKeySet.add(key);
    }

    this.evictIfNeeded();

    if (rawFilesList && rawFilesList.length > 0) {
      let rawKeySet = this.docRawKeys.get(docId);
      if (!rawKeySet) {
        rawKeySet = new Set<string>();
        this.docRawKeys.set(docId, rawKeySet);
      }
      for (const rf of rawFilesList) {
        const rk = `${docId}::${rf.fileName}`;
        this.rawFiles.set(rk, { docId, fileName: rf.fileName, bytes: rf.bytes });
        rawKeySet.add(rk);
      }
    }
  }

  public getSlice(docId: string, sliceKey: string): StoredDicomSlice | null {
    const key = this.compositeKey(docId, sliceKey);
    const entry = this.slices.get(key);
    if (!entry) return null;
    // Refresh LRU order
    this.slices.delete(key);
    this.slices.set(key, entry);
    return entry;
  }

  public getRawFileBytes(docId: string, fileName: string): Uint8Array | null {
    return this.rawFiles.get(`${docId}::${fileName}`)?.bytes ?? null;
  }

  public exportDocumentRawBuffers(docId: string, maxTotalBytes = 180 * 1024 * 1024): Record<string, string> | undefined {
    const rawKeySet = this.docRawKeys.get(docId);
    if (!rawKeySet || rawKeySet.size === 0) return undefined;
    let total = 0;
    const out: Record<string, string> = {};
    for (const rk of rawKeySet) {
      const rec = this.rawFiles.get(rk);
      if (!rec) continue;
      if (total + rec.bytes.byteLength > maxTotalBytes) break;
      total += rec.bytes.byteLength;
      out[rec.fileName] = uint8ArrayToBase64(rec.bytes);
    }
    return Object.keys(out).length > 0 ? out : undefined;
  }

  public hydrateDocumentRawBuffers(docId: string, buffers: Record<string, string>): void {
    const existing = this.docSliceKeys.get(docId);
    if (existing && existing.size > 0) return;
    const allFrames: ParsedDicomFrame[] = [];
    const rawList: Array<{ fileName: string; bytes: Uint8Array }> = [];
    for (const [fileName, base64] of Object.entries(buffers)) {
      if (!base64) continue;
      try {
        const bytes = base64ToUint8Array(base64);
        const parsed = parseDicomPart10(bytes, { fileName });
        allFrames.push(...parsed.frames);
        rawList.push({ fileName, bytes });
      } catch {
        // Ignore corrupted individual slice during hydration
      }
    }
    if (allFrames.length > 0) {
      this.registerDocumentSlices(docId, allFrames, rawList);
    }
  }

  public releaseDocument(docId: string): void {
    const keys = this.docSliceKeys.get(docId);
    if (keys) {
      for (const k of keys) {
        const entry = this.slices.get(k);
        if (entry) {
          this.sliceBytesTotal = Math.max(0, this.sliceBytesTotal - entry.byteLength);
          this.slices.delete(k);
        }
      }
      this.docSliceKeys.delete(docId);
    }

    const rKeys = this.docRawKeys.get(docId);
    if (rKeys) {
      for (const rk of rKeys) {
        this.rawFiles.delete(rk);
      }
      this.docRawKeys.delete(docId);
    }
  }

  public getStats(): DicomStoreStats {
    return {
      sliceCount: this.slices.size,
      rawFileCount: this.rawFiles.size,
      totalBytes: this.sliceBytesTotal,
      maxBytes: this.maxBytes,
    };
  }
}

export const dicomRuntimeStore = new DicomSliceStore();
