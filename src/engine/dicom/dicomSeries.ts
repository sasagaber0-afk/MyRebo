import type { DicomSeriesSummary, DicomSliceMeta } from '@shared/dicomModel';
import type { SlideFlowDocument, SlideModel, SlideSection } from '@shared/documentModel';
import { createBlankDocument, makeId } from '@engine/document/documentFactory';
import { parseDicomPart10, type ParsedDicomFrame } from './dicomParser';
import { dicomRuntimeStore, DicomSliceStore } from './dicomPixelPipeline';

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

export function loadDicomFilesIntoDocument(
  files: Array<{ fileName: string; bytes: Uint8Array }>,
  options: {
    title?: string;
    filePath?: string;
    store?: DicomSliceStore;
  } = {}
): SlideFlowDocument {
  const allFrames: ParsedDicomFrame[] = [];
  const rawFiles: Array<{ fileName: string; bytes: Uint8Array }> = [];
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
  const firstMeta = sortedFrames[0].meta;
  const fallbackTitle =
    options.title ||
    firstMeta.studyDescription ||
    firstMeta.seriesDescription ||
    firstMeta.fileName.replace(/\.[^.]+$/, '') ||
    'DICOM Series';

  const doc = createBlankDocument(fallbackTitle);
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

  const store = options.store ?? dicomRuntimeStore;
  store.registerDocumentSlices(doc.id, sortedFrames, rawFiles);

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
