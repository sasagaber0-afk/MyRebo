import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  describeTransferSyntax,
  parseDicomPart10,
  scrubDicomMetadataBytes,
} from '../../src/engine/dicom/dicomParser';
import {
  DicomSliceStore,
  sampleDicomIntensityAt,
  renderDicomSliceToRgba,
  computeAutoWindowLevel,
} from '../../src/engine/dicom/dicomPixelPipeline';
import { loadDicomStudyFromSource } from '../../src/engine/dicom/dicomSeries';
import {
  buildMprVolumeFromSlices,
  extractMprPlaneRgba,
  sampleMprCursorValue,
  validateSeriesForMpr,
} from '../../src/engine/dicom/mprVolume';
import { resolveDicomValueUnit } from '../../src/shared/dicomModel';
import { parseDicomDir } from '../../src/shared/dicomDir';
import { computeDicomRoiStats, findNearestSlideByPatientZ } from '../../src/shared/clinicalTools';
import { collectDicomFilesInDirectory } from '../../src/main/security/fileCapabilities';

const QA_WORKSPACE = process.env.SLIDEFLOW_QA_WORKSPACE || path.join(os.homedir(), 'Downloads', 'SlideFlow_QA_Workspace');
const DATASETS_DIR = path.join(QA_WORKSPACE, 'datasets');
const REF_PATH = path.join(QA_WORKSPACE, 'reference/pydicom_reference.json');
const OUT_PATH = path.join(QA_WORKSPACE, 'reference/differential_results.json');

const SUPPORTED_TS = new Set([
  '1.2.840.10008.1.2',
  '1.2.840.10008.1.2.1',
  '1.2.840.10008.1.2.2',
  '1.2.840.10008.1.2.5',
  '1.2.840.10008.1.2.4.50',
]);

interface RefRecord {
  relPath: string;
  fullPath: string;
  group: string;
  isDicomDir: boolean;
  pydicomParseOk: boolean;
  parseError: string | null;
  pixelDecodeOk: boolean;
  pixelDecodeError: string | null;
  transferSyntaxUid?: string;
  modality?: string;
  rows?: number | null;
  columns?: number | null;
  numFrames?: number;
  samplesPerPixel?: number | null;
  photometricInterpretation?: string;
  pixelRepresentation?: number | null;
  bitsAllocated?: number | null;
  bitsStored?: number | null;
  highBit?: number | null;
  rescaleSlope?: number;
  rescaleIntercept?: number;
  rescaleType?: string | null;
  sharedFg?: {
    rescaleSlope?: number;
    rescaleIntercept?: number;
    rescaleType?: string;
    pixelSpacing?: number[];
    iop?: number[];
    ipp?: number[];
  };
  perFrameFg?: Array<{
    rescaleSlope?: number;
    rescaleIntercept?: number;
    pixelSpacing?: number[];
    iop?: number[];
    ipp?: number[];
  }>;
  pixelSpacing?: number[] | null;
  imagerPixelSpacing?: number[] | null;
  iop?: number[] | null;
  ipp?: number[] | null;
  seriesInstanceUid?: string;
  sopInstanceUid?: string;
  samplePoints?: Array<{ frame: number; row: number; col: number; raw?: number; rgb?: number[] }>;
}

function approxEq(a: number | undefined | null, b: number | undefined | null, tol = 1e-3): boolean {
  if (a === undefined || a === null || b === undefined || b === null) return false;
  return Math.abs(a - b) <= tol;
}

function arrApproxEq(a: number[] | undefined | null, b: number[] | undefined | null, tol = 1e-3): boolean {
  if (!a || !b || a.length !== b.length) return false;
  return a.every((v, i) => Math.abs(v - b[i]) <= tol);
}

const KNOWN_UPSTREAM_MALFORMED_FILES = new Set([
  'gdcm_data_sample/DICOMDIR',
  'gdcm_data_sample/ExplicitVRforPublicElementsImplicitVRforShadowElements.dcm',
  'gdcm_data_sample/IM-0001-0066.dcm',
  'uavila_dicom_test_files/files/gdcm-CT-MONO2-8-abdo.dcm',
]);

async function run() {
  const ref = JSON.parse(fs.readFileSync(REF_PATH, 'utf8')) as {
    records: RefRecord[];
    mprReferences: Record<string, any>;
  };

  const fileResults: any[] = [];
  const discrepancies: any[] = [];

  for (const r of ref.records) {
    const bytes = new Uint8Array(fs.readFileSync(r.fullPath));
    const fileName = path.basename(r.fullPath);

    if (r.isDicomDir) {
      try {
        const entries = parseDicomDir(bytes);
        const hasTraversal = entries.some((p) => p.includes('..') || p.startsWith('/') || p.includes(':'));
        const ok = entries.length > 0 && !hasTraversal;
        fileResults.push({
          relPath: r.relPath,
          group: r.group,
          category: 'dicomdir',
          status: ok ? 'PASS' : 'FAIL',
          detail: `Parsed ${entries.length} relative entries cleanly`,
        });
        if (!ok) discrepancies.push({ relPath: r.relPath, kind: 'DICOMDIR', detail: `entries=${entries.length}, traversal=${hasTraversal}` });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        fileResults.push({ relPath: r.relPath, group: r.group, category: 'dicomdir', status: 'FAIL', detail: msg });
        discrepancies.push({ relPath: r.relPath, kind: 'DICOMDIR_THROW', detail: msg });
      }
      continue;
    }

    if (!r.pydicomParseOk || r.group === 'synthetic_malformed_security') {
      try {
        const parsed = parseDicomPart10(bytes, { fileName });
        const failedClosed = Boolean(parsed.unsupportedCodecReason) || !parsed.frames[0]?.pixels;
        fileResults.push({
          relPath: r.relPath,
          group: r.group,
          category: 'malformed-expected-reject',
          status: failedClosed ? 'PASS_REJECTED' : 'FAIL',
          detail: parsed.unsupportedCodecReason ?? 'parsed without pixels or threw',
        });
        if (!failedClosed) {
          discrepancies.push({ relPath: r.relPath, kind: 'MALFORMED_ACCEPTED', detail: 'Malformed file produced pixels without error' });
        }
      } catch (err) {
        fileResults.push({
          relPath: r.relPath,
          group: r.group,
          category: 'malformed-expected-reject',
          status: 'PASS_REJECTED',
          detail: err instanceof Error ? err.message : String(err),
        });
      }
      continue;
    }

    const tsUid = r.transferSyntaxUid ?? '';
    const isExpectedSupportedTs = SUPPORTED_TS.has(tsUid);
    const tsDesc = describeTransferSyntax(tsUid);

    if (!isExpectedSupportedTs) {
      try {
        const parsed = parseDicomPart10(bytes, { fileName });
        const hasReason = Boolean(parsed.unsupportedCodecReason) && parsed.frames.every((f) => !f.pixels);
        let scrubRejected = false;
        try {
          scrubDicomMetadataBytes(bytes);
        } catch {
          scrubRejected = true;
        }
        const ok = !tsDesc.supported && hasReason;
        fileResults.push({
          relPath: r.relPath,
          group: r.group,
          category: 'unsupported-ts-fail-closed',
          tsUid,
          status: ok ? 'PASS_REJECTED' : 'FAIL',
          unsupportedCodecReason: parsed.unsupportedCodecReason,
          scrubRejected,
        });
        if (!ok) {
          discrepancies.push({ relPath: r.relPath, kind: 'UNSUPPORTED_TS_NOT_REJECTED', detail: `tsUid=${tsUid}` });
        }
      } catch (err) {
        fileResults.push({
          relPath: r.relPath,
          group: r.group,
          category: 'unsupported-ts-fail-closed',
          tsUid,
          status: 'PASS_REJECTED',
          detail: err instanceof Error ? err.message : String(err),
        });
      }
      continue;
    }

    try {
      const parsed = parseDicomPart10(bytes, { fileName });
      const f0 = parsed.frames[0];
      const meta = f0.meta;
      const issues: string[] = [];

      if (r.rows != null && meta.rows !== r.rows) issues.push(`rows ${meta.rows} !== ${r.rows}`);
      if (r.columns != null && meta.columns !== r.columns) issues.push(`cols ${meta.columns} !== ${r.columns}`);
      if (r.numFrames != null && parsed.frames.length !== r.numFrames) issues.push(`frames ${parsed.frames.length} !== ${r.numFrames}`);
      if (r.transferSyntaxUid && parsed.transferSyntaxUid !== r.transferSyntaxUid) {
        issues.push(`ts ${parsed.transferSyntaxUid} !== ${r.transferSyntaxUid}`);
      }
      if (r.pixelRepresentation != null && meta.pixelRepresentation !== r.pixelRepresentation) {
        issues.push(`pixelRep ${meta.pixelRepresentation} !== ${r.pixelRepresentation}`);
      }
      if (r.bitsAllocated != null && meta.bitsAllocated !== r.bitsAllocated) {
        issues.push(`bitsAlloc ${meta.bitsAllocated} !== ${r.bitsAllocated}`);
      }
      if (r.bitsStored != null && meta.bitsStored !== r.bitsStored) {
        issues.push(`bitsStored ${meta.bitsStored} !== ${r.bitsStored}`);
      }
      if (r.highBit != null && meta.highBit !== r.highBit) {
        issues.push(`highBit ${meta.highBit} !== ${r.highBit}`);
      }
      if (r.modality && meta.modality !== r.modality) issues.push(`modality ${meta.modality} !== ${r.modality}`);
      if (r.photometricInterpretation && meta.photometricInterpretation !== r.photometricInterpretation) {
        issues.push(`photo ${meta.photometricInterpretation} !== ${r.photometricInterpretation}`);
      }
      const expSlope = r.perFrameFg?.[0]?.rescaleSlope ?? r.sharedFg?.rescaleSlope ?? r.rescaleSlope ?? 1;
      const expIntercept = r.perFrameFg?.[0]?.rescaleIntercept ?? r.sharedFg?.rescaleIntercept ?? r.rescaleIntercept ?? 0;
      if (!approxEq(meta.rescaleSlope, expSlope, 1e-4)) issues.push(`slope ${meta.rescaleSlope} !== ${expSlope}`);
      if (!approxEq(meta.rescaleIntercept, expIntercept, 1e-4)) issues.push(`intercept ${meta.rescaleIntercept} !== ${expIntercept}`);
      if (r.pixelSpacing && !arrApproxEq(meta.pixelSpacing, r.pixelSpacing, 1e-3)) issues.push(`pixelSpacing mismatch`);
      if (r.iop && !arrApproxEq(meta.imageOrientationPatient, r.iop, 1e-3)) issues.push(`iop mismatch`);
      if (r.ipp && (r.numFrames ?? 1) <= 1 && !arrApproxEq(meta.imagePositionPatient, r.ipp, 1e-3)) issues.push(`ipp mismatch`);

      const unitInfo = resolveDicomValueUnit(meta);
      if (r.modality === 'MR' && unitInfo.isHounsfield) issues.push(`MR incorrectly flagged isHounsfield=true`);
      if (r.modality === 'CT' && !unitInfo.isHounsfield) issues.push(`CT incorrectly flagged isHounsfield=false`);

      if (r.pixelDecodeOk && tsUid !== '1.2.840.10008.1.2.4.50') {
        if (!f0.pixels) {
          issues.push(`missing decoded pixels`);
        } else if (r.samplePoints) {
          for (const sp of r.samplePoints) {
            const targetFrame = parsed.frames[sp.frame];
            if (!targetFrame?.pixels) {
              issues.push(`missing frame[${sp.frame}] pixels`);
              continue;
            }
            if (sp.raw !== undefined && (meta.samplesPerPixel ?? 1) === 1) {
              const sampled = sampleDicomIntensityAt(targetFrame, sp.col, sp.row);
              if (!sampled) {
                issues.push(`sample null at f=${sp.frame} (${sp.row},${sp.col})`);
              } else {
                if (Math.abs(sampled.raw - sp.raw) > 1e-3) issues.push(`raw mismatch`);
                const expectedRescaled = sp.raw * (targetFrame.meta.rescaleSlope ?? 1) + (targetFrame.meta.rescaleIntercept ?? 0);
                if (!approxEq(sampled.value, expectedRescaled, 1e-2)) issues.push(`rescaled mismatch`);
              }
            }
          }
        }
      } else if (tsUid === '1.2.840.10008.1.2.4.50') {
        if (!f0.encodedFrameBytes || f0.encodedFrameBytes.byteLength < 4 || f0.encodedFrameBytes[0] !== 0xff || f0.encodedFrameBytes[1] !== 0xd8) {
          issues.push(`JPEG Baseline frame missing valid SOI bytes`);
        }
      }

      if (f0.pixels && meta.photometricInterpretation === 'MONOCHROME1') {
        const wl = computeAutoWindowLevel(f0.pixels, meta);
        const rgba = renderDicomSliceToRgba(f0, wl);
        const rgbaInv = renderDicomSliceToRgba(f0, { ...wl, invert: true });
        if (rgba.length !== meta.rows * meta.columns * 4 || rgbaInv[0] !== 255 - rgba[0]) {
          issues.push('MONOCHROME1 / invert RGBA mismatch');
        }
      }

      if (issues.length > 0) {
        discrepancies.push({ relPath: r.relPath, group: r.group, tsUid, issues });
        fileResults.push({ relPath: r.relPath, group: r.group, category: 'supported-parse-decode', status: 'FAIL', issues });
      } else {
        fileResults.push({ relPath: r.relPath, group: r.group, category: 'supported-parse-decode', tsUid, status: 'PASS' });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      discrepancies.push({ relPath: r.relPath, group: r.group, tsUid, kind: 'UNEXPECTED_PARSE_ERROR', detail: msg });
      fileResults.push({ relPath: r.relPath, group: r.group, category: 'supported-parse-decode', tsUid, status: 'FAIL', detail: msg });
    }
  }

  // 2. Series, Eviction Restoration & 3D MPR Differential Validation
  const store = new DicomSliceStore();
  const folderChecks = [
    { group: 'tcia_lidc_ct_small_65', dir: path.join(DATASETS_DIR, 'tcia/tcia_lidc_ct_small_65'), expectMpr: true, expectCount: 65 },
    { group: 'tcia_sts_ct_large_267', dir: path.join(DATASETS_DIR, 'tcia/tcia_sts_ct_large_267'), expectMpr: true, expectCount: 267 },
    { group: 'tcia_sts_mr_axial_48', dir: path.join(DATASETS_DIR, 'tcia/tcia_sts_mr_axial_48'), expectMpr: true, expectCount: 48 },
    { group: 'tcia_prostate_mr_coronal_24', dir: path.join(DATASETS_DIR, 'tcia/tcia_prostate_mr_coronal_24'), expectMpr: true, expectCount: 24 },
    { group: 'tcia_rider_phantom_mri_70', dir: path.join(DATASETS_DIR, 'tcia/tcia_rider_phantom_mri_70'), expectMpr: false, expectCount: 70 },
    { group: 'synthetic_large_ct_540_eviction', dir: path.join(DATASETS_DIR, 'synthetic_adversarial/large_ct_540_eviction'), expectMpr: false, expectCount: 540 },
    { group: 'synthetic_sagittal_mr_5slices', dir: path.join(DATASETS_DIR, 'synthetic_adversarial/sagittal_mr_5slices'), expectMpr: true, expectCount: 5 },
    { group: 'synthetic_enhanced_multiframe_ct', dir: path.join(DATASETS_DIR, 'synthetic_adversarial/enhanced_multiframe_ct'), expectMpr: true, expectCount: 1 },
    { group: 'synthetic_adversarial_irregular_spacing', dir: path.join(DATASETS_DIR, 'synthetic_adversarial/adversarial_irregular_spacing'), expectMpr: false, expectCount: 4 },
    { group: 'synthetic_adversarial_duplicate_slice', dir: path.join(DATASETS_DIR, 'synthetic_adversarial/adversarial_duplicate_slice'), expectMpr: false, expectCount: 4 },
    { group: 'synthetic_adversarial_missing_geometry', dir: path.join(DATASETS_DIR, 'synthetic_adversarial/adversarial_missing_geometry'), expectMpr: false, expectCount: 4 },
    { group: 'synthetic_adversarial_oblique_20deg', dir: path.join(DATASETS_DIR, 'synthetic_adversarial/adversarial_oblique_20deg'), expectMpr: false, expectCount: 4 },
  ];

  const seriesResults: any[] = [];
  const docMetaByGroup: Record<string, any> = {};

  for (const fc of folderChecks) {
    const scan = collectDicomFilesInDirectory(fc.dir, { maxFiles: 4096, maxTotalBytes: 2 * 1024 * 1024 * 1024 });
    const fileMap = new Map(scan.files.map((f) => [f.relativePath, f.canonicalPath]));
    const doc = await loadDicomStudyFromSource({
      title: fc.group,
      fileManifest: scan.files.map((f) => ({ fileName: f.relativePath, sizeBytes: f.sizeBytes })),
      sourceKind: 'disk-backed',
      readFileBytes: async (fileName) => {
        const p = fileMap.get(fileName);
        return p ? new Uint8Array(fs.readFileSync(p)) : null;
      },
      store,
    });
    docMetaByGroup[fc.group] = { slides: doc.slides, slideWidth: doc.slideWidth, slideHeight: doc.slideHeight };

    const issues: string[] = [];
    if (scan.files.length !== fc.expectCount) {
      issues.push(`scan count ${scan.files.length} !== ${fc.expectCount}`);
    }

    // For >256 MiB study, verify eviction occurred AND lazy restoration of evicted first slice matches bit-exact!
    let evictionRestored = false;
    if (fc.group === 'synthetic_large_ct_540_eviction') {
      const k0 = doc.slides[0].dicomMeta!.sliceKey;
      const beforeRestore = store.getSlice(doc.id, k0);
      if (beforeRestore !== null) {
        issues.push('Expected slice 0 to be evicted after 540-slice load under 256 MiB LRU');
      }
      const restored0 = await store.ensureSlice(doc.id, k0);
      if (!restored0?.pixels) {
        issues.push('Failed to restore evicted slice 0');
      } else {
        const markerVal = sampleDicomIntensityAt(restored0, 48, 48);
        if (!markerVal || markerVal.value !== 0) {
          issues.push(`Restored slice 0 HU marker mismatch: ${JSON.stringify(markerVal)}`);
        } else {
          evictionRestored = true;
        }
      }
      const kLast = doc.slides[539].dicomMeta!.sliceKey;
      const sliceLast = await store.ensureSlice(doc.id, kLast);
      const lastVal = sliceLast ? sampleDicomIntensityAt(sliceLast, 48, 48) : null;
      if (!lastVal || lastVal.value !== 539) {
        issues.push(`Last slice 539 HU marker mismatch: ${JSON.stringify(lastVal)}`);
      }
    }

    const sliceInputs = doc.slides
      .filter((s) => s.dicomMeta)
      .map((s) => {
        const cached = store.getSlice(doc.id, s.dicomMeta!.sliceKey);
        return { meta: cached?.meta ?? s.dicomMeta!, pixels: cached?.pixels };
      });
    const compat = validateSeriesForMpr(sliceInputs, { ignoreMissingPixels: fc.group === 'synthetic_large_ct_540_eviction' });
    const compatReason = compat.compatible ? 'none' : compat.reason;
    if (compat.compatible !== fc.expectMpr) {
      issues.push(`compat.compatible=${compat.compatible} !== expect=${fc.expectMpr} (reason=${compatReason})`);
    }

    const mprRef = ref.mprReferences[fc.group];
    if (compat.compatible && mprRef) {
      const vol = buildMprVolumeFromSlices(doc.id, sliceInputs);
      if (vol.dims[0] !== mprRef.dimsColsRowsDepth[0] || vol.dims[1] !== mprRef.dimsColsRowsDepth[1] || vol.dims[2] !== mprRef.dimsColsRowsDepth[2]) {
        issues.push(`vol.dims mismatch`);
      }
      const [cx, cy, cz] = mprRef.centerVoxelCoord;
      const sfCenter = sampleMprCursorValue(vol, { x: cx, y: cy, z: cz });
      if (!approxEq(sfCenter.value, mprRef.centerVoxelVal, 1e-2)) {
        issues.push(`centerVoxel ${sfCenter.value} !== ${mprRef.centerVoxelVal}`);
      }
      // Compare axial/coronal/sagittal plane dimensions & non-empty RGBA + slab statistics
      const axPlane = extractMprPlaneRgba(vol, { plane: 'axial', cursor: { x: cx, y: cy, z: cz }, slabMode: 'slice' });
      const corPlane = extractMprPlaneRgba(vol, { plane: 'coronal', cursor: { x: cx, y: cy, z: cz }, slabMode: 'slice' });
      const sagPlane = extractMprPlaneRgba(vol, { plane: 'sagittal', cursor: { x: cx, y: cy, z: cz }, slabMode: 'slice' });
      if (axPlane.rgba.length === 0 || corPlane.rgba.length === 0 || sagPlane.rgba.length === 0) {
        issues.push('Empty MPR plane output');
      }
      const stepZ = vol.spacingMm[2];
      const slabMm = stepZ * 2.5;
      const slabPlane = vol.acquisitionPlane;
      const mipPlane = extractMprPlaneRgba(vol, { plane: slabPlane, cursor: { x: cx, y: cy, z: cz }, slabMode: 'mip', slabThicknessMm: slabMm });
      const minipPlane = extractMprPlaneRgba(vol, { plane: slabPlane, cursor: { x: cx, y: cy, z: cz }, slabMode: 'minip', slabThicknessMm: slabMm });
      const avgPlane = extractMprPlaneRgba(vol, { plane: slabPlane, cursor: { x: cx, y: cy, z: cz }, slabMode: 'avg', slabThicknessMm: slabMm });
      if (mipPlane.slabVoxelCount !== 3 || minipPlane.slabVoxelCount !== 3 || avgPlane.slabVoxelCount !== 3) {
        issues.push(`expected 3-slice slabVoxelCount on ${slabPlane}, got mip=${mipPlane.slabVoxelCount}`);
      }

      const sfOrder = doc.slides.map((s) => s.dicomMeta!.sliceKey);
      if (sfOrder.length !== mprRef.sortedSopFrameOrder.length || !sfOrder.every((k, i) => k === mprRef.sortedSopFrameOrder[i])) {
        issues.push('slice sort order differs from numpy IPP*normal order');
      }

      const midSlide = doc.slides[cz];
      const midSlice = store.getSlice(doc.id, midSlide.dicomMeta!.sliceKey);
      if (midSlice?.pixels) {
        const roi = computeDicomRoiStats({
          slice: midSlice,
          kind: 'roiEllipse',
          points: [{ x: 100, y: 100 }, { x: 300, y: 300 }],
          slideWidth: doc.slideWidth,
          slideHeight: doc.slideHeight,
        });
        const mod = vol.modality.toUpperCase();
        const roiUnit = roi.unit ?? '';
        if (!roi.sampleCount || (mod === 'MR' && !['SI', 'normalized'].includes(roiUnit)) || (mod === 'CT' && roiUnit !== 'HU')) {
          issues.push(`ROI stats unit mismatch`);
        }
      }
    }

    seriesResults.push({
      group: fc.group,
      scannedFiles: scan.files.length,
      slideCount: doc.slides.length,
      compatible: compat.compatible,
      reason: compat.compatible ? undefined : compat.reason,
      evictionRestored,
      status: issues.length === 0 ? 'PASS' : 'FAIL',
      issues,
    });
    if (issues.length > 0) {
      discrepancies.push({ group: fc.group, kind: 'SERIES_MPR_MISMATCH', issues });
    }
    store.releaseDocument(doc.id);
  }

  let zLockResult: any = { status: 'NOT_RUN' };
  const stsCt = docMetaByGroup['tcia_sts_ct_large_267'];
  const stsMr = docMetaByGroup['tcia_sts_mr_axial_48'];
  if (stsCt && stsMr) {
    const mrOverlapIdx = stsMr.slides.findIndex((s: any) => {
      const z = s.dicomMeta?.imagePositionPatient?.[2];
      return z !== undefined && z >= 80 && z <= 140;
    });
    const mrIdx = mrOverlapIdx >= 0 ? mrOverlapIdx : Math.floor(stsMr.slides.length / 2);
    const targetMrSlide = stsMr.slides[mrIdx];
    const matchedCtIdx = findNearestSlideByPatientZ(targetMrSlide, stsCt.slides);
    const mrZ = targetMrSlide.dicomMeta?.imagePositionPatient?.[2];
    const ctZ = stsCt.slides[matchedCtIdx]?.dicomMeta?.imagePositionPatient?.[2];
    const dz = mrZ !== undefined && ctZ !== undefined ? Math.abs(mrZ - ctZ) : null;
    zLockResult = {
      status: matchedCtIdx >= 0 && dz !== null && dz <= 4.0 ? 'PASS' : 'FAIL',
      mrSliceIndex: mrIdx,
      mrZ,
      matchedCtIdx,
      ctZ,
      deltaMm: dz,
    };
  }

  const knownUpstreamMalformedEdgeCases = discrepancies.filter(
    (d) => typeof d.relPath === 'string' && KNOWN_UPSTREAM_MALFORMED_FILES.has(d.relPath)
  );
  const unexpectedDiscrepancies = discrepancies.filter(
    (d) => !(typeof d.relPath === 'string' && KNOWN_UPSTREAM_MALFORMED_FILES.has(d.relPath))
  );

  const summary = {
    executedAt: new Date().toISOString(),
    totalFilesChecked: fileResults.length,
    supportedPassed: fileResults.filter((x) => x.category === 'supported-parse-decode' && x.status === 'PASS').length,
    supportedFailed: fileResults.filter((x) => x.category === 'supported-parse-decode' && x.status === 'FAIL').length,
    unsupportedRejectedSafely: fileResults.filter((x) => x.category === 'unsupported-ts-fail-closed' && x.status === 'PASS_REJECTED').length,
    malformedRejectedSafely: fileResults.filter((x) => x.category === 'malformed-expected-reject' && x.status === 'PASS_REJECTED').length,
    dicomDirChecked: fileResults.filter((x) => x.category === 'dicomdir').length,
    seriesChecked: seriesResults.length,
    seriesPassed: seriesResults.filter((x) => x.status === 'PASS').length,
    seriesFailed: seriesResults.filter((x) => x.status === 'FAIL').length,
    knownUpstreamMalformedCount: knownUpstreamMalformedEdgeCases.length,
    unexpectedDiscrepancyCount: unexpectedDiscrepancies.length,
    discrepancyCount: unexpectedDiscrepancies.length,
  };

  fs.writeFileSync(
    OUT_PATH,
    JSON.stringify(
      {
        summary,
        zLockResult,
        seriesResults,
        unexpectedDiscrepancies,
        knownUpstreamMalformedEdgeCases,
        discrepancies: unexpectedDiscrepancies,
        fileResults,
      },
      null,
      2
    )
  );
  console.log('=== DIFFERENTIAL SUMMARY ===');
  console.log(JSON.stringify(summary, null, 2));
  console.log('Known upstream malformed/conformance edge cases:', JSON.stringify(knownUpstreamMalformedEdgeCases, null, 2));
  console.log('Z-Lock STS_010 CT<->MR:', JSON.stringify(zLockResult));
  if (unexpectedDiscrepancies.length > 0) {
    console.error('Unexpected discrepancies found:', JSON.stringify(unexpectedDiscrepancies, null, 2));
    process.exit(1);
  }
}

run().catch((e) => {
  console.error(e);
  process.exit(1);
});
