import { resolveDicomValueUnit, type DicomSliceMeta, type DicomWindowLevel } from '@shared/dicomModel';
import type { DicomStudyFileEntry } from '@shared/ipc';
import { base64ToUint8Array, uint8ArrayToBase64 } from '@engine/parser/documentLoader';
import {
  DICOM_LIMITS,
  parseDicomPart10,
  type DicomTypedPixels,
  type ParsedDicomFrame,
  type ParsedDicomInstance,
} from './dicomParser';
import { dicomWorkerPool } from './dicomWorkerPool';

export interface StoredDicomSlice extends ParsedDicomFrame {
  docId: string;
  byteLength: number;
}

export interface DicomDocumentSource {
  docId: string;
  studyToken?: string;
  sourceKind: 'disk-backed' | 'blob-backed' | 'audience-ipc' | 'memory-only';
  fileManifest: Array<DicomStudyFileEntry & { sliceKeys?: string[] }>;
  readFileBytes: (fileName: string, signal?: AbortSignal) => Promise<Uint8Array | null>;
  onRelease?: () => void;
}

export interface DicomSliceStoreOptions {
  maxDecodedBytes?: number;
  maxRawBytes?: number;
  maxRawBytesPerDoc?: number;
  decodeFile?: (
    docId: string,
    fileName: string,
    bytes: Uint8Array,
    opts?: { signal?: AbortSignal; priority?: 'high' | 'low' }
  ) => Promise<ParsedDicomInstance>;
}

export interface DicomStoreStats {
  sliceCount: number;
  rawFileCount: number;
  totalBytes: number;
  maxBytes: number;
  rawBytesTotal: number;
  maxRawBytes: number;
  maxRawBytesPerDoc: number;
  evictionCount: number;
  rawEvictionCount: number;
  redecodeCount: number;
  inFlightCount: number;
  sourceDocCount: number;
  indexedSliceCount: number;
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

export function extractDicomPixelsFromRgba(
  rgba: Uint8ClampedArray | Uint8Array,
  pixelCount: number,
  samplesPerPixelHint?: number
): { pixels: Uint8Array; samplesPerPixel: 1 | 3 } {
  const safeCount = Math.max(0, Math.min(pixelCount, Math.floor(rgba.length / 4)));
  let isGrayscale = samplesPerPixelHint === 1;
  if (!isGrayscale) {
    isGrayscale = true;
    for (let i = 0; i < safeCount; i++) {
      const o = i * 4;
      if (rgba[o] !== rgba[o + 1] || rgba[o] !== rgba[o + 2]) {
        isGrayscale = false;
        break;
      }
    }
  }
  if (isGrayscale) {
    const out = new Uint8Array(safeCount);
    for (let i = 0; i < safeCount; i++) {
      const o = i * 4;
      out[i] =
        rgba[o] === rgba[o + 1] && rgba[o] === rgba[o + 2]
          ? rgba[o]
          : Math.round(0.299 * rgba[o] + 0.587 * rgba[o + 1] + 0.114 * rgba[o + 2]);
    }
    return { pixels: out, samplesPerPixel: 1 };
  }
  const out = new Uint8Array(safeCount * 3);
  for (let i = 0; i < safeCount; i++) {
    const o = i * 4;
    const p = i * 3;
    out[p] = rgba[o];
    out[p + 1] = rgba[o + 1];
    out[p + 2] = rgba[o + 2];
  }
  return { pixels: out, samplesPerPixel: 3 };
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

interface RawFileCacheEntry {
  docId: string;
  fileName: string;
  bytes: Uint8Array;
  byteLength: number;
}

interface SliceSourceIndexEntry {
  docId: string;
  sliceKey: string;
  fileName: string;
  frameIndex: number;
  unsupportedCodecReason?: string;
}

interface InFlightWaiter {
  sliceKey: string;
  resolve: (slice: StoredDicomSlice | null) => void;
  reject: (err: unknown) => void;
  cleanupAbort?: () => void;
}

interface InFlightFileDecodeJob {
  docId: string;
  fileName: string;
  abortController: AbortController;
  waiters: Set<InFlightWaiter>;
  cancelled: boolean;
  cleanupDocAbort?: () => void;
}

function createStoreAbortError(message = 'DICOM slice request cancelled'): Error {
  const err = new Error(message);
  err.name = 'AbortError';
  return err;
}

export class DicomSliceStore {
  private maxBytes: number;
  private maxRawBytes: number;
  private maxRawBytesPerDoc: number;
  private prefetchOffsets: number[] = [1, -1];
  private maxEnsureConcurrency = 4;
  private readonly decodeFileFn: (
    docId: string,
    fileName: string,
    bytes: Uint8Array,
    opts?: { signal?: AbortSignal; priority?: 'high' | 'low' }
  ) => Promise<ParsedDicomInstance>;

  private slices = new Map<string, StoredDicomSlice>();
  private docSliceKeys = new Map<string, Set<string>>();
  private sliceSources = new Map<string, SliceSourceIndexEntry>();
  private docSourceKeys = new Map<string, Set<string>>();
  private rawFiles = new Map<string, RawFileCacheEntry>();
  private docRawKeys = new Map<string, Set<string>>();
  private rawBytesByDoc = new Map<string, number>();
  private docSources = new Map<string, DicomDocumentSource>();
  private docAbortControllers = new Map<string, AbortController>();
  private inFlightByFile = new Map<string, InFlightFileDecodeJob>();
  private sliceReadyListeners = new Set<(docId: string, sliceKey: string) => void>();

  private sliceBytesTotal = 0;
  private rawBytesTotal = 0;
  private evictionCount = 0;
  private rawEvictionCount = 0;
  private redecodeCount = 0;

  constructor(maxBytesOrOptions: number | DicomSliceStoreOptions = 256 * 1024 * 1024) {
    if (typeof maxBytesOrOptions === 'number') {
      this.maxBytes = Math.max(1024, maxBytesOrOptions);
      this.maxRawBytes = 128 * 1024 * 1024;
      this.maxRawBytesPerDoc = 64 * 1024 * 1024;
      this.decodeFileFn = (docId, fileName, bytes, opts) =>
        dicomWorkerPool.decodeDicomFile(docId, fileName, bytes, opts);
    } else {
      this.maxBytes = Math.max(1024, maxBytesOrOptions.maxDecodedBytes ?? 256 * 1024 * 1024);
      this.maxRawBytes = Math.max(1024, maxBytesOrOptions.maxRawBytes ?? 128 * 1024 * 1024);
      this.maxRawBytesPerDoc = Math.max(
        1024,
        Math.min(this.maxRawBytes, maxBytesOrOptions.maxRawBytesPerDoc ?? 64 * 1024 * 1024)
      );
      this.decodeFileFn =
        maxBytesOrOptions.decodeFile ??
        ((docId, fileName, bytes, opts) =>
          dicomWorkerPool.decodeDicomFile(docId, fileName, bytes, opts));
    }
  }

  public configureBudgets(opts: {
    maxDecodedBytes?: number;
    maxRawBytes?: number;
    maxRawBytesPerDoc?: number;
    prefetchOffsets?: number[];
    maxEnsureConcurrency?: number;
  }): void {
    if (opts.maxDecodedBytes !== undefined) {
      this.maxBytes = Math.max(1024, Math.floor(opts.maxDecodedBytes));
    }
    if (opts.maxRawBytes !== undefined) {
      this.maxRawBytes = Math.max(1024, Math.floor(opts.maxRawBytes));
    }
    if (opts.maxRawBytesPerDoc !== undefined) {
      this.maxRawBytesPerDoc = Math.max(1024, Math.min(this.maxRawBytes, Math.floor(opts.maxRawBytesPerDoc)));
    } else {
      this.maxRawBytesPerDoc = Math.min(this.maxRawBytes, this.maxRawBytesPerDoc);
    }
    if (Array.isArray(opts.prefetchOffsets)) {
      this.prefetchOffsets = opts.prefetchOffsets.filter((n) => Number.isInteger(n) && n !== 0);
    }
    if (opts.maxEnsureConcurrency !== undefined) {
      this.maxEnsureConcurrency = Math.max(1, Math.min(8, Math.floor(opts.maxEnsureConcurrency)));
    }

    this.evictIfNeeded();
    for (const docId of [...this.docRawKeys.keys()]) {
      this.evictRawIfNeeded(docId);
    }
    this.evictRawIfNeeded('');
  }

  public getPrefetchOffsets(): number[] {
    return [...this.prefetchOffsets];
  }

  private compositeKey(docId: string, sliceKey: string): string {
    return `${docId}::${sliceKey}`;
  }

  private fileCompositeKey(docId: string, fileName: string): string {
    return `${docId}::${fileName}`;
  }

  private measureSliceBytes(frame: ParsedDicomFrame): number {
    return (frame.pixels?.byteLength ?? 0) + (frame.encodedFrameBytes?.byteLength ?? 0);
  }

  private evictIfNeeded(protectedKey?: string): void {
    if (this.sliceBytesTotal <= this.maxBytes) return;
    const keys = [...this.slices.keys()];
    for (const k of keys) {
      if (this.sliceBytesTotal <= this.maxBytes) break;
      if (k === protectedKey && this.slices.size > 1) continue;
      const victim = this.slices.get(k);
      this.slices.delete(k);
      if (victim) {
        this.sliceBytesTotal = Math.max(0, this.sliceBytesTotal - victim.byteLength);
        this.docSliceKeys.get(victim.docId)?.delete(k);
        this.evictionCount += 1;
      }
    }
  }

  private deleteRawKey(rk: string): void {
    const entry = this.rawFiles.get(rk);
    if (!entry) return;
    this.rawFiles.delete(rk);
    this.rawBytesTotal = Math.max(0, this.rawBytesTotal - entry.byteLength);
    const prevDocBytes = this.rawBytesByDoc.get(entry.docId) ?? 0;
    const nextDocBytes = Math.max(0, prevDocBytes - entry.byteLength);
    if (nextDocBytes === 0) {
      this.rawBytesByDoc.delete(entry.docId);
    } else {
      this.rawBytesByDoc.set(entry.docId, nextDocBytes);
    }
    this.docRawKeys.get(entry.docId)?.delete(rk);
    this.rawEvictionCount += 1;
  }

  private evictRawIfNeeded(docId: string, protectedKey?: string): void {
    const docKeySet = this.docRawKeys.get(docId);
    if (docKeySet) {
      while ((this.rawBytesByDoc.get(docId) ?? 0) > this.maxRawBytesPerDoc && docKeySet.size > 0) {
        let evicted = false;
        for (const rk of docKeySet) {
          if (rk === protectedKey && docKeySet.size > 1) continue;
          this.deleteRawKey(rk);
          evicted = true;
          break;
        }
        if (!evicted) break;
      }
    }

    // Prefer evicting raw entries for docs backed by an external source first
    if (this.rawBytesTotal > this.maxRawBytes) {
      for (const rk of [...this.rawFiles.keys()]) {
        if (this.rawBytesTotal <= this.maxRawBytes) break;
        if (rk === protectedKey && this.rawFiles.size > 1) continue;
        const entry = this.rawFiles.get(rk);
        const src = entry ? this.docSources.get(entry.docId) : undefined;
        if (src && src.sourceKind !== 'memory-only') {
          this.deleteRawKey(rk);
        }
      }
    }

    while (this.rawBytesTotal > this.maxRawBytes && this.rawFiles.size > 0) {
      let evicted = false;
      for (const rk of this.rawFiles.keys()) {
        if (rk === protectedKey && this.rawFiles.size > 1) continue;
        this.deleteRawKey(rk);
        evicted = true;
        break;
      }
      if (!evicted) break;
    }
  }

  private storeRawFileEntry(docId: string, fileName: string, bytes: Uint8Array): void {
    const rk = this.fileCompositeKey(docId, fileName);
    const prev = this.rawFiles.get(rk);
    if (prev) {
      this.rawFiles.delete(rk);
      this.rawBytesTotal = Math.max(0, this.rawBytesTotal - prev.byteLength);
      this.rawBytesByDoc.set(docId, Math.max(0, (this.rawBytesByDoc.get(docId) ?? 0) - prev.byteLength));
    }

    // Never exceed per-doc raw cap with a single externally backed file
    const src = this.docSources.get(docId);
    if (bytes.byteLength > this.maxRawBytesPerDoc && src && src.sourceKind !== 'memory-only') {
      return;
    }

    let rawKeySet = this.docRawKeys.get(docId);
    if (!rawKeySet) {
      rawKeySet = new Set<string>();
      this.docRawKeys.set(docId, rawKeySet);
    }

    this.rawFiles.set(rk, { docId, fileName, bytes, byteLength: bytes.byteLength });
    this.rawBytesTotal += bytes.byteLength;
    this.rawBytesByDoc.set(docId, (this.rawBytesByDoc.get(docId) ?? 0) + bytes.byteLength);
    rawKeySet.add(rk);

    this.evictRawIfNeeded(docId, rk);
  }

  private indexSliceSource(docId: string, frame: ParsedDicomFrame): void {
    const key = this.compositeKey(docId, frame.sliceKey);
    let sourceSet = this.docSourceKeys.get(docId);
    if (!sourceSet) {
      sourceSet = new Set<string>();
      this.docSourceKeys.set(docId, sourceSet);
    }
    this.sliceSources.set(key, {
      docId,
      sliceKey: frame.sliceKey,
      fileName: frame.meta.fileName,
      frameIndex: frame.meta.frameIndex,
      ...(frame.meta.unsupportedCodecReason ? { unsupportedCodecReason: frame.meta.unsupportedCodecReason } : {}),
    });
    sourceSet.add(key);
  }

  private insertSliceFrame(docId: string, frame: ParsedDicomFrame, protectedKey?: string): StoredDicomSlice {
    let sliceKeySet = this.docSliceKeys.get(docId);
    if (!sliceKeySet) {
      sliceKeySet = new Set<string>();
      this.docSliceKeys.set(docId, sliceKeySet);
    }
    this.indexSliceSource(docId, frame);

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
    this.evictIfNeeded(protectedKey);
    return entry;
  }

  public registerDocumentSource(docId: string, source: DicomDocumentSource): void {
    this.docSources.set(docId, source);
    if (!this.docAbortControllers.has(docId)) {
      this.docAbortControllers.set(docId, new AbortController());
    }
    if (!this.docSliceKeys.has(docId)) {
      this.docSliceKeys.set(docId, new Set());
    }
  }

  public getDocumentSource(docId: string): DicomDocumentSource | undefined {
    return this.docSources.get(docId);
  }

  public getDocumentSliceSources(docId: string): Array<{ fileName: string; sliceKey: string; frameIndex: number }> {
    const keys = this.docSourceKeys.get(docId);
    if (!keys) return [];
    const out: Array<{ fileName: string; sliceKey: string; frameIndex: number }> = [];
    for (const k of keys) {
      const rec = this.sliceSources.get(k);
      if (rec) {
        out.push({ fileName: rec.fileName, sliceKey: rec.sliceKey, frameIndex: rec.frameIndex });
      }
    }
    return out;
  }

  public subscribeSliceReady(cb: (docId: string, sliceKey: string) => void): () => void {
    this.sliceReadyListeners.add(cb);
    return () => {
      this.sliceReadyListeners.delete(cb);
    };
  }

  private emitSliceReady(docId: string, sliceKey: string): void {
    for (const cb of [...this.sliceReadyListeners]) {
      try {
        cb(docId, sliceKey);
      } catch {
        // Ignore subscriber error
      }
    }
  }

  public registerDocumentSlices(
    docId: string,
    frames: ParsedDicomFrame[],
    rawFilesList?: Array<{ fileName: string; bytes: Uint8Array }>
  ): void {
    if (!this.docAbortControllers.has(docId)) {
      this.docAbortControllers.set(docId, new AbortController());
    }
    for (const frame of frames) {
      this.insertSliceFrame(docId, frame);
    }

    if (rawFilesList && rawFilesList.length > 0) {
      for (const rf of rawFilesList) {
        this.storeRawFileEntry(docId, rf.fileName, rf.bytes);
      }
    }
  }

  public indexDocumentSlicesWithoutDecoding(
    docId: string,
    frames: ParsedDicomFrame[],
    options?: { evictedCount?: number }
  ): void {
    if (!this.docAbortControllers.has(docId)) {
      this.docAbortControllers.set(docId, new AbortController());
    }
    if (!this.docSliceKeys.has(docId)) {
      this.docSliceKeys.set(docId, new Set());
    }
    for (const frame of frames) {
      this.indexSliceSource(docId, frame);
    }
    if (options?.evictedCount && options.evictedCount > 0) {
      this.evictionCount += options.evictedCount;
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

  public hasSliceSource(docId: string, sliceKey: string): boolean {
    const key = this.compositeKey(docId, sliceKey);
    if (this.slices.has(key)) return true;
    const idx = this.sliceSources.get(key);
    if (!idx || idx.unsupportedCodecReason) return false;
    if (this.rawFiles.has(this.fileCompositeKey(docId, idx.fileName))) return true;
    return this.docSources.has(docId);
  }

  public getRawFileBytes(docId: string, fileName: string): Uint8Array | null {
    const rk = this.fileCompositeKey(docId, fileName);
    const rec = this.rawFiles.get(rk);
    if (!rec) return null;
    // Refresh LRU order
    this.rawFiles.delete(rk);
    this.rawFiles.set(rk, rec);
    return rec.bytes;
  }

  public async getOrLoadRawFileBytes(
    docId: string,
    fileName: string,
    signal?: AbortSignal
  ): Promise<Uint8Array | null> {
    if (signal?.aborted) {
      throw createStoreAbortError();
    }
    const cached = this.getRawFileBytes(docId, fileName);
    if (cached) return cached;
    const source = this.docSources.get(docId);
    if (!source) return null;
    const bytes = await source.readFileBytes(fileName, signal);
    if (signal?.aborted) {
      throw createStoreAbortError();
    }
    if (bytes && this.docSliceKeys.has(docId)) {
      this.storeRawFileEntry(docId, fileName, bytes);
    }
    return bytes;
  }

  public ensureSlice(
    docId: string,
    sliceKey: string,
    opts?: { signal?: AbortSignal; priority?: 'high' | 'low' }
  ): Promise<StoredDicomSlice | null> {
    if (opts?.signal?.aborted) {
      return Promise.reject(createStoreAbortError());
    }
    const fast = this.getSlice(docId, sliceKey);
    if (fast) {
      return Promise.resolve(fast);
    }

    const srcIdx = this.sliceSources.get(this.compositeKey(docId, sliceKey));
    if (!srcIdx || srcIdx.unsupportedCodecReason) {
      return Promise.resolve(null);
    }

    const cachedRaw = this.getRawFileBytes(docId, srcIdx.fileName);
    const docSource = this.docSources.get(docId);
    if (!cachedRaw && !docSource) {
      return Promise.resolve(null);
    }

    const fileKey = this.fileCompositeKey(docId, srcIdx.fileName);
    let job = this.inFlightByFile.get(fileKey);

    if (!job) {
      const abortController = new AbortController();
      const docSignal = this.docAbortControllers.get(docId)?.signal;
      if (docSignal?.aborted) {
        return Promise.reject(createStoreAbortError('DICOM document released'));
      }
      job = {
        docId,
        fileName: srcIdx.fileName,
        abortController,
        waiters: new Set(),
        cancelled: false,
      };
      if (docSignal) {
        const onDocAbort = () => abortController.abort();
        job.cleanupDocAbort = () => docSignal.removeEventListener('abort', onDocAbort);
        docSignal.addEventListener('abort', onDocAbort, { once: true });
      }
      this.inFlightByFile.set(fileKey, job);
      void this.executeFileRestoreJob(fileKey, job, opts?.priority ?? 'high');
    }

    return new Promise<StoredDicomSlice | null>((resolve, reject) => {
      const activeJob = job!;
      const waiter: InFlightWaiter = {
        sliceKey,
        resolve,
        reject,
      };
      if (opts?.signal) {
        const onAbort = () => {
          activeJob.waiters.delete(waiter);
          waiter.cleanupAbort = undefined;
          reject(createStoreAbortError());
          if (activeJob.waiters.size === 0 && !activeJob.cancelled) {
            activeJob.cancelled = true;
            activeJob.cleanupDocAbort?.();
            activeJob.cleanupDocAbort = undefined;
            this.inFlightByFile.delete(fileKey);
            activeJob.abortController.abort();
          }
        };
        waiter.cleanupAbort = () => opts.signal?.removeEventListener('abort', onAbort);
        opts.signal.addEventListener('abort', onAbort, { once: true });
      }
      activeJob.waiters.add(waiter);
    });
  }

  private async executeFileRestoreJob(
    fileKey: string,
    job: InFlightFileDecodeJob,
    priority: 'high' | 'low'
  ): Promise<void> {
    try {
      const { docId, fileName, abortController } = job;
      if (abortController.signal.aborted || !this.docSliceKeys.has(docId)) {
        throw createStoreAbortError();
      }

      let bytes = this.getRawFileBytes(docId, fileName);
      if (!bytes) {
        const docSource = this.docSources.get(docId);
        if (!docSource) {
          if (this.inFlightByFile.get(fileKey) === job) {
            this.inFlightByFile.delete(fileKey);
          }
          for (const w of job.waiters) {
            w.cleanupAbort?.();
            w.resolve(null);
          }
          job.waiters.clear();
          return;
        }
        bytes = await docSource.readFileBytes(fileName, abortController.signal);
        if (bytes && this.docSliceKeys.has(docId) && !abortController.signal.aborted) {
          this.storeRawFileEntry(docId, fileName, bytes);
        }
      }

      if (abortController.signal.aborted || job.cancelled || !this.docSliceKeys.has(docId)) {
        throw createStoreAbortError();
      }
      if (!bytes) {
        if (this.inFlightByFile.get(fileKey) === job) {
          this.inFlightByFile.delete(fileKey);
        }
        for (const w of job.waiters) {
          w.cleanupAbort?.();
          w.resolve(null);
        }
        job.waiters.clear();
        return;
      }

      const parsed = await this.decodeFileFn(docId, fileName, bytes, {
        signal: abortController.signal,
        priority,
      });

      if (abortController.signal.aborted || job.cancelled || !this.docSliceKeys.has(docId)) {
        throw createStoreAbortError();
      }

      if (this.inFlightByFile.get(fileKey) === job) {
        this.inFlightByFile.delete(fileKey);
      }

      const requestedKeys = new Set([...job.waiters].map((w) => this.compositeKey(docId, w.sliceKey)));
      const firstProtected = requestedKeys.values().next().value;
      const insertedByKey = new Map<string, StoredDicomSlice>();

      for (const frame of parsed.frames) {
        const stored = this.insertSliceFrame(docId, frame, firstProtected);
        insertedByKey.set(frame.sliceKey, stored);
      }
      // Re-touch every requested frame so concurrent waiters never evict each other in the same file
      for (const w of job.waiters) {
        this.getSlice(docId, w.sliceKey);
      }

      this.redecodeCount += 1;
      for (const frame of parsed.frames) {
        this.emitSliceReady(docId, frame.sliceKey);
      }

      for (const w of [...job.waiters]) {
        w.cleanupAbort?.();
        const found = insertedByKey.get(w.sliceKey) ?? this.getSlice(docId, w.sliceKey);
        w.resolve(found ?? null);
      }
      job.waiters.clear();
    } catch (err) {
      if (this.inFlightByFile.get(fileKey) === job) {
        this.inFlightByFile.delete(fileKey);
      }
      for (const w of [...job.waiters]) {
        w.cleanupAbort?.();
        w.reject(err);
      }
      job.waiters.clear();
    } finally {
      job.cleanupDocAbort?.();
      job.cleanupDocAbort = undefined;
    }
  }

  public async ensureSlices(
    docId: string,
    sliceKeys: string[],
    opts?: {
      signal?: AbortSignal;
      concurrency?: number;
      priority?: 'high' | 'low';
      onProgress?: (done: number, total: number) => void;
    }
  ): Promise<Map<string, StoredDicomSlice>> {
    const uniqueKeys = [...new Set(sliceKeys)];
    const results = new Map<string, StoredDicomSlice>();
    let done = 0;
    const total = uniqueKeys.length;
    const concurrency = Math.max(1, Math.min(8, opts?.concurrency ?? this.maxEnsureConcurrency));
    let cursor = 0;

    const worker = async () => {
      while (cursor < total) {
        if (opts?.signal?.aborted) {
          throw createStoreAbortError();
        }
        const myIdx = cursor++;
        const sk = uniqueKeys[myIdx];
        const slice = await this.ensureSlice(docId, sk, {
          signal: opts?.signal,
          priority: opts?.priority ?? 'high',
        });
        if (slice) {
          results.set(sk, slice);
        }
        done += 1;
        opts?.onProgress?.(done, total);
      }
    };

    await Promise.all(Array.from({ length: Math.min(concurrency, Math.max(1, total)) }, () => worker()));
    return results;
  }

  /**
   * @deprecated Production Audience sync uses DicomStudyBroker streaming rather than base64 bulk export.
   * Explicitly throws instead of silently truncating studies over maxTotalBytes.
   */
  public exportDocumentRawBuffers(docId: string, maxTotalBytes = 180 * 1024 * 1024): Record<string, string> | undefined {
    const rawKeySet = this.docRawKeys.get(docId);
    if (!rawKeySet || rawKeySet.size === 0) return undefined;
    let total = 0;
    const out: Record<string, string> = {};
    for (const rk of rawKeySet) {
      const rec = this.rawFiles.get(rk);
      if (!rec) continue;
      if (total + rec.bytes.byteLength > maxTotalBytes) {
        throw new Error(
          `DICOM study exceeds synchronous raw buffer export limit (${maxTotalBytes} bytes). Use on-demand study broker streaming.`
        );
      }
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
    for (const [fk, job] of [...this.inFlightByFile.entries()]) {
      if (job.docId === docId) {
        job.cancelled = true;
        job.cleanupDocAbort?.();
        job.cleanupDocAbort = undefined;
        this.inFlightByFile.delete(fk);
        job.abortController.abort();
        for (const w of [...job.waiters]) {
          w.cleanupAbort?.();
          w.reject(createStoreAbortError('DICOM document closed'));
        }
        job.waiters.clear();
      }
    }

    const docAbort = this.docAbortControllers.get(docId);
    if (docAbort) {
      docAbort.abort();
      this.docAbortControllers.delete(docId);
    }

    dicomWorkerPool.cancelDocument(docId);

    const docSource = this.docSources.get(docId);
    this.docSources.delete(docId);
    if (docSource?.onRelease) {
      try {
        docSource.onRelease();
      } catch {
        // Ignore release callback failures during teardown
      }
    }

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

    const sKeys = this.docSourceKeys.get(docId);
    if (sKeys) {
      for (const sk of sKeys) {
        this.sliceSources.delete(sk);
      }
      this.docSourceKeys.delete(docId);
    }

    const rKeys = this.docRawKeys.get(docId);
    if (rKeys) {
      for (const rk of [...rKeys]) {
        const rec = this.rawFiles.get(rk);
        if (rec) {
          this.rawBytesTotal = Math.max(0, this.rawBytesTotal - rec.byteLength);
          this.rawFiles.delete(rk);
        }
      }
      this.docRawKeys.delete(docId);
    }
    this.rawBytesByDoc.delete(docId);

    if (this.docSources.size === 0 && this.docSliceKeys.size === 0) {
      dicomWorkerPool.dispose();
    }
  }

  public getStats(): DicomStoreStats {
    return {
      sliceCount: this.slices.size,
      rawFileCount: this.rawFiles.size,
      totalBytes: this.sliceBytesTotal,
      maxBytes: this.maxBytes,
      rawBytesTotal: this.rawBytesTotal,
      maxRawBytes: this.maxRawBytes,
      maxRawBytesPerDoc: this.maxRawBytesPerDoc,
      evictionCount: this.evictionCount,
      rawEvictionCount: this.rawEvictionCount,
      redecodeCount: this.redecodeCount,
      inFlightCount: this.inFlightByFile.size,
      sourceDocCount: this.docSources.size,
      indexedSliceCount: this.sliceSources.size,
    };
  }
}

export const dicomRuntimeStore = new DicomSliceStore();
