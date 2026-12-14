import type { DicomSeriesSummary, DicomSliceMeta } from '@shared/dicomModel';
import type { SlideFlowDocument, SlideModel, SlideSection } from '@shared/documentModel';
import type { DicomStudyFileEntry } from '@shared/ipc';
import { createBlankDocument, makeId } from '@engine/document/documentFactory';
import { parseDicomPart10, type ParsedDicomFrame } from './dicomParser';
import { dicomRuntimeStore, DicomSliceStore } from './dicomPixelPipeline';
import { dicomWorkerPool } from './dicomWorkerPool';

function resolveSeriesReferenceNormal(group: Array<{ meta: DicomSliceMeta }>): [number, number, number] {
  const candidates: Array<{ normal: [number, number, number]; count: number; key: string }> = [];
  const byKey = new Map<string, number>();

  for (const entry of group) {
    const iop = entry.meta.imageOrientationPatient;
    if (!iop || iop.length < 6) continue;
    const rMag = Math.hypot(iop[0], iop[1], iop[2]);
    const cMag = Math.hypot(iop[3], iop[4], iop[5]);
    const dot = iop[0] * iop[3] + iop[1] * iop[4] + iop[2] * iop[5];
    if (
      Math.abs(rMag - 1) <= 1e-3 &&
      Math.abs(cMag - 1) <= 1e-3 &&
      Math.abs(dot) <= 1e-3
    ) {
      const nx = iop[1] * iop[5] - iop[2] * iop[4];
      const ny = iop[2] * iop[3] - iop[0] * iop[5];
      const nz = iop[0] * iop[4] - iop[1] * iop[3];
      const mag = Math.hypot(nx, ny, nz);
      if (mag > 1e-6) {
        const unit: [number, number, number] = [nx / mag, ny / mag, nz / mag];
        const key = `${Math.round(unit[0] * 1000)},${Math.round(unit[1] * 1000)},${Math.round(unit[2] * 1000)}`;
        const existingIdx = byKey.get(key);
        if (existingIdx !== undefined) {
          candidates[existingIdx].count += 1;
        } else {
          byKey.set(key, candidates.length);
          candidates.push({ normal: unit, count: 1, key });
        }
      }
    }
  }
  if (candidates.length === 0) return [0, 0, 1];
  candidates.sort((a, b) => b.count - a.count);
  return candidates[0].normal;
}

function computeNormalDotDistance(meta: DicomSliceMeta, seriesNormal: [number, number, number]): number | null {
  const ipp = meta.imagePositionPatient;
  if (!ipp) return null;
  return ipp[0] * seriesNormal[0] + ipp[1] * seriesNormal[1] + ipp[2] * seriesNormal[2];
}

export function sortDicomSlicesInPatientSpace<T extends { meta: DicomSliceMeta }>(entries: T[]): T[] {
  const bySeries = new Map<string, T[]>();
  for (const entry of entries) {
    const key = entry.meta.seriesInstanceUid || 'series_default';
    const arr = bySeries.get(key) ?? [];
    arr.push(entry);
    bySeries.set(key, arr);
  }

  const seriesGroups = Array.from(bySeries.values()).sort((a, b) => {
    const ma = a[0].meta;
    const mb = b[0].meta;
    if (ma.seriesNumber !== mb.seriesNumber) return ma.seriesNumber - mb.seriesNumber;
    return ma.seriesDescription.localeCompare(mb.seriesDescription);
  });

  const sortedAll: T[] = [];
  for (const group of seriesGroups) {
    const seriesNormal = resolveSeriesReferenceNormal(group);
    group.sort((a, b) => {
      const ma = a.meta;
      const mb = b.meta;

      // Strictly partition slices with valid IPP projection ahead of those without IPP (preserving transitivity)
      const na = computeNormalDotDistance(ma, seriesNormal);
      const nb = computeNormalDotDistance(mb, seriesNormal);
      if (na !== null && nb === null) return -1;
      if (na === null && nb !== null) return 1;
      if (na !== null && nb !== null && Math.abs(na - nb) > 1e-4) {
        return na - nb;
      }

      const hasSa = ma.sliceLocation !== undefined && Number.isFinite(ma.sliceLocation);
      const hasSb = mb.sliceLocation !== undefined && Number.isFinite(mb.sliceLocation);
      if (hasSa && !hasSb) return -1;
      if (!hasSa && hasSb) return 1;
      if (hasSa && hasSb && Math.abs(ma.sliceLocation! - mb.sliceLocation!) > 1e-4) {
        return ma.sliceLocation! - mb.sliceLocation!;
      }

      if (ma.instanceNumber !== mb.instanceNumber) {
        return ma.instanceNumber - mb.instanceNumber;
      }
      const sopCmp = ma.sopInstanceUid.localeCompare(mb.sopInstanceUid);
      if (sopCmp !== 0) {
        return sopCmp;
      }
      const fileCmp = ma.fileName.localeCompare(mb.fileName);
      if (fileCmp !== 0) {
        return fileCmp;
      }
      return ma.frameIndex - mb.frameIndex;
    });
    sortedAll.push(...group);
  }
  return sortedAll;
}

function buildDocumentFromSortedFrames(
  sortedFrames: ParsedDicomFrame[],
  parseWarnings: SlideFlowDocument['warnings'],
  options: {
    docId?: string;
    title?: string;
    filePath?: string;
  }
): SlideFlowDocument {
  const firstMeta = sortedFrames[0].meta;
  const fallbackTitle =
    options.title ||
    firstMeta.studyDescription ||
    firstMeta.seriesDescription ||
    firstMeta.fileName.replace(/\.[^.]+$/, '') ||
    'DICOM Series';

  const doc = createBlankDocument(fallbackTitle);
  if (options.docId) {
    doc.id = options.docId;
  }
  doc.sourceFormat = 'dicom';
  doc.readOnlySource = true;
  doc.filePath = options.filePath;
  doc.dirty = false;
  doc.slideWidth = 960;
  doc.slideHeight = Math.max(
    360,
    Math.min(960, Math.round((960 * firstMeta.rows) / Math.max(1, firstMeta.columns)))
  );
  doc.warnings = parseWarnings;

  const sections: SlideSection[] = [];
  const seriesSummaries: DicomSeriesSummary[] = [];
  const seriesToSectionId = new Map<string, string>();
  const slides: SlideModel[] = [];

  sortedFrames.forEach((frame, index) => {
    const m = frame.meta;
    let secId = seriesToSectionId.get(m.seriesInstanceUid);
    if (!secId) {
      secId = makeId('sec');
      seriesToSectionId.set(m.seriesInstanceUid, secId);
      const secName = `${m.modality || 'DICOM'} · ${m.seriesDescription || `Series ${m.seriesNumber}`}`;
      sections.push({ id: secId, name: secName });
      seriesSummaries.push({
        seriesInstanceUid: m.seriesInstanceUid,
        seriesNumber: m.seriesNumber,
        seriesDescription: m.seriesDescription,
        modality: m.modality,
        sliceCount: 0,
        startSlideIndex: index,
      });
    }
    const summary = seriesSummaries.find((s) => s.seriesInstanceUid === m.seriesInstanceUid);
    if (summary) summary.sliceCount += 1;

    slides.push({
      id: makeId('dcm_slide'),
      index,
      title: `${m.seriesDescription || m.modality} · Im ${m.instanceNumber}${
        m.totalFramesInInstance > 1 ? ` (F${m.frameIndex + 1})` : ''
      }`,
      layout: 'blank',
      hidden: false,
      sectionId: secId,
      background: { type: 'solid', color: '#020617', opacity: 1 },
      elements: [],
      notes: '',
      animationsCount: 0,
      dicomMeta: m,
    });
  });

  doc.slides = slides;
  doc.sections = sections;
  doc.dicomSeries = seriesSummaries;
  return doc;
}

export function loadDicomFilesIntoDocument(
  files: Array<{ fileName: string; bytes: Uint8Array }>,
  options: {
    title?: string;
    filePath?: string;
    store?: DicomSliceStore;
    blobSource?: {
      sourceKind: 'disk-backed' | 'blob-backed';
      studyToken?: string;
      readFileBytes: (fileName: string, signal?: AbortSignal) => Promise<Uint8Array | null>;
      onRelease?: () => void;
    };
  } = {}
): SlideFlowDocument {
  const allFrames: ParsedDicomFrame[] = [];
  const rawFiles: Array<{ fileName: string; bytes: Uint8Array }> = [];
  const manifestEntries: Array<DicomStudyFileEntry & { sliceKeys?: string[] }> = [];
  const parseWarnings: SlideFlowDocument['warnings'] = [];

  for (const f of files) {
    try {
      const parsed = parseDicomPart10(f.bytes, { fileName: f.fileName });
      if (parsed.unsupportedCodecReason) {
        parseWarnings.push({
          code: 'DICOM_UNSUPPORTED_CODEC',
          severity: 'warning',
          message: `${f.fileName}: ${parsed.unsupportedCodecReason}`,
        });
      }
      allFrames.push(...parsed.frames);
      rawFiles.push({ fileName: f.fileName, bytes: f.bytes });
      manifestEntries.push({
        fileName: f.fileName,
        sizeBytes: f.bytes.byteLength,
        sliceKeys: parsed.frames.map((fr) => fr.sliceKey),
      });
    } catch (err) {
      parseWarnings.push({
        code: 'DICOM_PARSE_SKIPPED',
        severity: 'warning',
        message: `${f.fileName}: ${err instanceof Error ? err.message : String(err)}`,
      });
    }
  }

  if (allFrames.length === 0) {
    throw new Error(
      parseWarnings[0]?.message || 'No valid DICOM image instances were found in the selected source.'
    );
  }

  const sortedFrames = sortDicomSlicesInPatientSpace(allFrames);
  const doc = buildDocumentFromSortedFrames(sortedFrames, parseWarnings, options);

  const store = options.store ?? dicomRuntimeStore;
  if (options.blobSource) {
    store.registerDocumentSource(doc.id, {
      docId: doc.id,
      studyToken: options.blobSource.studyToken,
      sourceKind: options.blobSource.sourceKind,
      fileManifest: manifestEntries,
      readFileBytes: options.blobSource.readFileBytes,
      onRelease: options.blobSource.onRelease,
    });
    store.registerDocumentSlices(doc.id, sortedFrames);
  } else {
    store.registerDocumentSource(doc.id, {
      docId: doc.id,
      sourceKind: 'memory-only',
      fileManifest: manifestEntries,
      readFileBytes: async () => null,
    });
    store.registerDocumentSlices(doc.id, sortedFrames, rawFiles);
  }

  return doc;
}

export async function loadDicomStudyFromSource(params: {
  title?: string;
  filePath?: string;
  fileManifest: DicomStudyFileEntry[];
  studyToken?: string;
  sourceKind: 'disk-backed' | 'blob-backed';
  readFileBytes: (fileName: string, signal?: AbortSignal) => Promise<Uint8Array | null>;
  onRelease?: () => void;
  store?: DicomSliceStore;
  concurrency?: number;
  signal?: AbortSignal;
}): Promise<SlideFlowDocument> {
  const store = params.store ?? dicomRuntimeStore;
  const docId = makeId('doc');
  const total = params.fileManifest.length;
  const concurrency = Math.max(1, Math.min(8, params.concurrency ?? 4));
  const maxDecodedBudget = Math.max(1024, store.getStats().maxBytes || 256 * 1024 * 1024);
  const stripThresholdBytes = Math.floor(maxDecodedBudget * 0.85);
  let retainedPixelBytes = 0;
  let retainedQueue: Array<{ frame: ParsedDicomFrame; bytes: number }> = [];
  let retainedHead = 0;
  let strippedCount = 0;
  const perFileResults: Array<{
    fileEntry: DicomStudyFileEntry;
    frames?: ParsedDicomFrame[];
    warning?: SlideFlowDocument['warnings'][number];
  }> = new Array(total);

  let cursor = 0;
  const runWorker = async () => {
    while (cursor < total) {
      if (params.signal?.aborted) {
        const err = new Error('DICOM study load cancelled');
        err.name = 'AbortError';
        throw err;
      }
      const idx = cursor++;
      const fileEntry = params.fileManifest[idx];
      try {
        const bytes = await params.readFileBytes(fileEntry.fileName, params.signal);
        if (!bytes) {
          perFileResults[idx] = {
            fileEntry,
            warning: {
              code: 'DICOM_READ_FAILED',
              severity: 'warning',
              message: `${fileEntry.fileName}: Unable to read authorized DICOM file bytes.`,
            },
          };
          continue;
        }
        const parsed = await dicomWorkerPool.decodeDicomFile(docId, fileEntry.fileName, bytes, {
          signal: params.signal,
          priority: 'high',
        });
        for (const frame of parsed.frames) {
          const byteLen =
            (frame.pixels?.byteLength ?? 0) + (frame.encodedFrameBytes?.byteLength ?? 0);
          if (byteLen > 0) {
            if (byteLen > stripThresholdBytes) {
              frame.pixels = undefined;
              frame.encodedFrameBytes = undefined;
              strippedCount += 1;
            } else {
              while (retainedHead < retainedQueue.length && retainedPixelBytes + byteLen > stripThresholdBytes) {
                const oldest = retainedQueue[retainedHead++];
                oldest.frame.pixels = undefined;
                oldest.frame.encodedFrameBytes = undefined;
                retainedPixelBytes -= oldest.bytes;
                strippedCount += 1;
              }
              retainedQueue.push({ frame, bytes: byteLen });
              retainedPixelBytes += byteLen;
              if (retainedHead > 64 && retainedHead * 2 > retainedQueue.length) {
                retainedQueue = retainedQueue.slice(retainedHead);
                retainedHead = 0;
              }
            }
          }
        }
        perFileResults[idx] = {
          fileEntry,
          frames: parsed.frames,
          ...(parsed.unsupportedCodecReason
            ? {
                warning: {
                  code: 'DICOM_UNSUPPORTED_CODEC',
                  severity: 'warning',
                  message: `${fileEntry.fileName}: ${parsed.unsupportedCodecReason}`,
                },
              }
            : {}),
        };
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') {
          throw err;
        }
        perFileResults[idx] = {
          fileEntry,
          warning: {
            code: 'DICOM_PARSE_SKIPPED',
            severity: 'warning',
            message: `${fileEntry.fileName}: ${err instanceof Error ? err.message : String(err)}`,
          },
        };
      }
    }
  };

  try {
    await Promise.all(
      Array.from({ length: Math.min(concurrency, Math.max(1, total)) }, () => runWorker())
    );
  } catch (err) {
    dicomWorkerPool.cancelDocument(docId);
    params.onRelease?.();
    throw err;
  }

  const allFrames: ParsedDicomFrame[] = [];
  const parseWarnings: SlideFlowDocument['warnings'] = [];
  const verifiedManifest: Array<DicomStudyFileEntry & { sliceKeys?: string[] }> = [];

  for (const res of perFileResults) {
    if (!res) continue;
    if (res.warning) parseWarnings.push(res.warning);
    if (res.frames && res.frames.length > 0) {
      allFrames.push(...res.frames);
      verifiedManifest.push({
        fileName: res.fileEntry.fileName,
        sizeBytes: res.fileEntry.sizeBytes,
        sliceKeys: res.frames.map((fr) => fr.sliceKey),
      });
    }
  }

  if (allFrames.length === 0) {
    params.onRelease?.();
    throw new Error(
      parseWarnings[0]?.message || 'No valid DICOM image instances were found in the selected source.'
    );
  }

  const sortedFrames = sortDicomSlicesInPatientSpace(allFrames);
  const doc = buildDocumentFromSortedFrames(sortedFrames, parseWarnings, {
    docId,
    title: params.title,
    filePath: params.filePath,
  });

  store.registerDocumentSource(doc.id, {
    docId: doc.id,
    studyToken: params.studyToken,
    sourceKind: params.sourceKind,
    fileManifest: verifiedManifest,
    readFileBytes: params.readFileBytes,
    onRelease: params.onRelease,
  });
  // Register decoded frames within LRU budget and index metadata-only frames for lazy ensureSlice restore
  const framesWithPayloads: ParsedDicomFrame[] = [];
  const metadataOnlyFrames: ParsedDicomFrame[] = [];
  for (const frame of sortedFrames) {
    if (frame.pixels || frame.encodedFrameBytes || frame.meta.unsupportedCodecReason) {
      framesWithPayloads.push(frame);
    } else {
      metadataOnlyFrames.push(frame);
    }
  }
  if (framesWithPayloads.length > 0) {
    store.registerDocumentSlices(doc.id, framesWithPayloads);
  }
  if (metadataOnlyFrames.length > 0) {
    store.indexDocumentSlicesWithoutDecoding(doc.id, metadataOnlyFrames, {
      evictedCount: strippedCount,
    });
  }

  return doc;
}
