import {
  getEffectivePixelSpacing,
  resolveDicomValueUnit,
  type DicomSliceMeta,
  type DicomWindowLevel,
} from '@shared/dicomModel';
import { DICOM_LIMITS } from './dicomParser';
import { computeAutoWindowLevel, computeDicomVoiLutParams } from './dicomPixelPipeline';

export type MprPlane = 'axial' | 'coronal' | 'sagittal';
export type MprAcquisitionPlane = 'axial' | 'coronal' | 'sagittal';
export type MprSlabMode = 'slice' | 'mip' | 'minip' | 'avg';

export const MAX_MPR_VOLUME_BYTES = 512 * 1024 * 1024;

export const MPR_GEOMETRY_TOLERANCES = {
  /** Allowed deviation of direction cosine vector norm from 1.0 */
  COSINE_NORM_TOLERANCE: 1e-3,
  /** Allowed dot-product deviation from 0 between row and column vectors */
  ORTHOGONALITY_TOLERANCE: 1e-3,
  /** Minimum signed dot product between reference and slice row/column cosines (rejects flips & tilts) */
  MIN_SIGNED_PARALLEL_DOT: 0.999,
  /** Minimum dominant LPS axis component to map to orthogonal Axial/Coronal/Sagittal grid (~5.1° max angulation) */
  MIN_AXIS_ALIGNED_COMPONENT: 0.996,
  /** Minimum normal projection distance between consecutive slices (mm) to reject duplicates */
  MIN_SLICE_STEP_MM: 1e-3,
  /** Fractional tolerance on uniform inter-slice spacing (with 0.05 mm floor) */
  SPACING_REL_TOLERANCE: 0.05,
  SPACING_ABS_FLOOR_MM: 0.05,
  /** Fractional tolerance on consistent in-plane PixelSpacing across slices */
  PIXEL_SPACING_REL_TOLERANCE: 0.01,
  PIXEL_SPACING_ABS_FLOOR_MM: 0.01,
} as const;

export interface MprCursor3D {
  x: number;
  y: number;
  z: number;
}

export type MprCompatibilityResult =
  | {
      compatible: true;
      spacingMm: [number, number, number];
      uncalibratedSpacing: boolean;
      sliceCount: number;
    }
  | {
      compatible: false;
      reason: string;
    };

export interface DicomMprVolume {
  docId: string;
  seriesInstanceUid: string;
  dims: [number, number, number]; // [cols, rows, depth]
  spacingMm: [number, number, number]; // [sx, sy, sz]
  uncalibratedSpacing: boolean;
  modality: string;
  rescaleType: string;
  valueUnit: string;
  isHounsfield: boolean;
  acquisitionPlane: MprAcquisitionPlane;
  orientation: [number, number, number, number, number, number];
  normal: [number, number, number];
  stackAxisVector: [number, number, number];
  photometricInterpretation: string;
  defaultWindowLevel: DicomWindowLevel;
  voxels: Float32Array;
  byteLength: number;
}

export interface MprPlaneRenderResult {
  plane: MprPlane;
  width: number;
  height: number;
  aspectRatio: number;
  rgba: Uint8ClampedArray;
  crosshairNorm: { u: number; v: number };
  sliceIndex: number;
  sliceCount: number;
  slabVoxelCount: number;
}

export interface MprSliceInput {
  meta: DicomSliceMeta;
  pixels?: ArrayLike<number>;
}

interface AxisOrientationInfo {
  lpsAxis: 0 | 1 | 2; // 0 = X (L/R), 1 = Y (A/P), 2 = Z (S/I)
  sign: 1 | -1;
}

interface PlaneAxisSpec {
  uAxis: 0 | 1 | 2;
  vAxis: 0 | 1 | 2;
  wAxis: 0 | 1 | 2;
  flipU: boolean;
  flipV: boolean;
}

function clampInt(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, Math.round(val)));
}

function normalizeVec3(x: number, y: number, z: number): [number, number, number] | null {
  const mag = Math.hypot(x, y, z);
  if (!Number.isFinite(mag) || mag < 1e-6) return null;
  return [x / mag, y / mag, z / mag];
}

function validateAndNormalizeIop(
  iop: [number, number, number, number, number, number] | undefined,
  sliceLabel: string
):
  | {
      ok: true;
      r: [number, number, number];
      c: [number, number, number];
      n: [number, number, number];
    }
  | { ok: false; reason: string } {
  if (!iop || iop.length !== 6 || !iop.every((v) => Number.isFinite(v))) {
    return {
      ok: false,
      reason: `${sliceLabel} is missing valid ImageOrientationPatient (0020,0037) cosines required for 3D MPR.`,
    };
  }
  const rMag = Math.hypot(iop[0], iop[1], iop[2]);
  const cMag = Math.hypot(iop[3], iop[4], iop[5]);
  if (
    Math.abs(rMag - 1) > MPR_GEOMETRY_TOLERANCES.COSINE_NORM_TOLERANCE ||
    Math.abs(cMag - 1) > MPR_GEOMETRY_TOLERANCES.COSINE_NORM_TOLERANCE
  ) {
    return {
      ok: false,
      reason: `${sliceLabel} has non-unit ImageOrientationPatient direction cosine norm (||r||=${rMag.toFixed(4)}, ||c||=${cMag.toFixed(4)}).`,
    };
  }
  const r: [number, number, number] = [iop[0] / rMag, iop[1] / rMag, iop[2] / rMag];
  const c: [number, number, number] = [iop[3] / cMag, iop[4] / cMag, iop[5] / cMag];
  const rcDot = r[0] * c[0] + r[1] * c[1] + r[2] * c[2];
  if (Math.abs(rcDot) > MPR_GEOMETRY_TOLERANCES.ORTHOGONALITY_TOLERANCE) {
    return {
      ok: false,
      reason: `${sliceLabel} has non-orthogonal row and column direction cosines (r·c=${rcDot.toFixed(4)}).`,
    };
  }
  const n = normalizeVec3(
    r[1] * c[2] - r[2] * c[1],
    r[2] * c[0] - r[0] * c[2],
    r[0] * c[1] - r[1] * c[0]
  );
  if (!n) {
    return {
      ok: false,
      reason: `${sliceLabel} has degenerate slice normal vector.`,
    };
  }
  return { ok: true, r, c, n };
}

function classifyDominantAxis(v: [number, number, number]): AxisOrientationInfo | null {
  const ax = Math.abs(v[0]);
  const ay = Math.abs(v[1]);
  const az = Math.abs(v[2]);
  let lpsAxis: 0 | 1 | 2 = 0;
  let maxVal = ax;
  if (ay > maxVal) {
    lpsAxis = 1;
    maxVal = ay;
  }
  if (az > maxVal) {
    lpsAxis = 2;
    maxVal = az;
  }
  if (maxVal < MPR_GEOMETRY_TOLERANCES.MIN_AXIS_ALIGNED_COMPONENT) {
    return null;
  }
  return {
    lpsAxis,
    sign: v[lpsAxis] >= 0 ? 1 : -1,
  };
}

function resolveAxisAlignedGeometry(
  r: [number, number, number],
  c: [number, number, number],
  n: [number, number, number]
):
  | {
      ok: true;
      acquisitionPlane: MprAcquisitionPlane;
    }
  | { ok: false; reason: string } {
  const rAxis = classifyDominantAxis(r);
  const cAxis = classifyDominantAxis(c);
  const nAxis = classifyDominantAxis(n);
  if (!rAxis || !cAxis || !nAxis) {
    return {
      ok: false,
      reason:
        'Oblique or double-oblique image plane orientation is not supported for orthogonal 3D MPR grid reconstruction without oblique resampling.',
    };
  }
  if (
    rAxis.lpsAxis === cAxis.lpsAxis ||
    rAxis.lpsAxis === nAxis.lpsAxis ||
    cAxis.lpsAxis === nAxis.lpsAxis
  ) {
    return {
      ok: false,
      reason: 'ImageOrientationPatient axes do not span distinct 3D patient axes.',
    };
  }
  const acquisitionPlane: MprAcquisitionPlane =
    nAxis.lpsAxis === 2 ? 'axial' : nAxis.lpsAxis === 1 ? 'coronal' : 'sagittal';
  return { ok: true, acquisitionPlane };
}

interface AnalyzedMprGeometry {
  spacingMm: [number, number, number];
  acquisitionPlane: MprAcquisitionPlane;
  orientation: [number, number, number, number, number, number];
  normal: [number, number, number];
  stackAxisVector: [number, number, number];
}

function validateAndAnalyzeSeriesGeometry(
  slices: MprSliceInput[],
  options?: { ignoreMissingPixels?: boolean }
): { ok: true; geometry: AnalyzedMprGeometry } | { ok: false; reason: string } {
  if (slices.length < 4) {
    return {
      ok: false,
      reason: `MPR requires at least 4 slices in the active series (found ${slices.length}).`,
    };
  }

  const first = slices[0];
  const rows = first.meta.rows;
  const cols = first.meta.columns;
  if (
    !Number.isInteger(rows) ||
    !Number.isInteger(cols) ||
    rows <= 0 ||
    cols <= 0 ||
    rows > DICOM_LIMITS.MAX_ROWS ||
    cols > DICOM_LIMITS.MAX_COLUMNS
  ) {
    return { ok: false, reason: 'Invalid slice matrix dimensions for MPR.' };
  }

  if (cols > Math.floor(DICOM_LIMITS.MAX_PIXELS_PER_FRAME / rows)) {
    return { ok: false, reason: 'MPR slice pixel count exceeds safety limit.' };
  }
  const slicePixels = rows * cols;
  if (
    slices.length > DICOM_LIMITS.MAX_FRAMES ||
    slicePixels * slices.length > Math.floor(MAX_MPR_VOLUME_BYTES / 4)
  ) {
    return {
      ok: false,
      reason: `MPR 3D volume allocation (${cols}×${rows}×${slices.length}×4 bytes) exceeds ${Math.round(
        MAX_MPR_VOLUME_BYTES / (1024 * 1024)
      )} MB limit.`,
    };
  }

  const refOriRes = validateAndNormalizeIop(first.meta.imageOrientationPatient, 'Slice 1');
  if (!refOriRes.ok) {
    return refOriRes;
  }
  const alignedRes = resolveAxisAlignedGeometry(refOriRes.r, refOriRes.c, refOriRes.n);
  if (!alignedRes.ok) {
    return alignedRes;
  }

  const refXySpacing = getEffectivePixelSpacing(first.meta);
  if (!refXySpacing) {
    return {
      ok: false,
      reason:
        'Missing or invalid PixelSpacing (0028,0030) / ImagerPixelSpacing required for calibrated 3D MPR.',
    };
  }
  const spacingY = refXySpacing[0];
  const spacingX = refXySpacing[1];

  const projectedPositions: number[] = [];
  const ipps: [number, number, number][] = [];

  for (let i = 0; i < slices.length; i++) {
    const s = slices[i];
    const label = `Slice ${i + 1}`;
    if (s.meta.unsupportedCodecReason) {
      return {
        ok: false,
        reason: `${label} cannot enter 3D MPR: ${s.meta.unsupportedCodecReason}`,
      };
    }
    if (
      s.meta.multiFrameGeometryStatus === 'missing-per-frame' ||
      s.meta.multiFrameGeometryStatus === 'malformed-functional-groups'
    ) {
      return {
        ok: false,
        reason: `${label} belongs to a multi-frame object without valid per-frame Functional Group geometry (${s.meta.multiFrameGeometryStatus}).`,
      };
    }
    if (s.meta.samplesPerPixel !== 1) {
      return {
        ok: false,
        reason: `MPR supports monochrome grayscale datasets only (${s.meta.samplesPerPixel}-channel RGB unsupported).`,
      };
    }
    if (!options?.ignoreMissingPixels && (!s.pixels || s.pixels.length < slicePixels)) {
      return {
        ok: false,
        reason: `${label} has no decoded pixel buffer (unsupported codec or unloaded frame).`,
      };
    }
    if (s.meta.rows !== rows || s.meta.columns !== cols) {
      return {
        ok: false,
        reason: `Inconsistent matrix dimensions in series (${cols}×${rows} vs ${s.meta.columns}×${s.meta.rows}).`,
      };
    }

    const sp = getEffectivePixelSpacing(s.meta);
    if (!sp) {
      return {
        ok: false,
        reason: `${label} is missing calibrated PixelSpacing (0028,0030).`,
      };
    }
    const yTol = Math.max(
      MPR_GEOMETRY_TOLERANCES.PIXEL_SPACING_ABS_FLOOR_MM,
      MPR_GEOMETRY_TOLERANCES.PIXEL_SPACING_REL_TOLERANCE * spacingY
    );
    const xTol = Math.max(
      MPR_GEOMETRY_TOLERANCES.PIXEL_SPACING_ABS_FLOOR_MM,
      MPR_GEOMETRY_TOLERANCES.PIXEL_SPACING_REL_TOLERANCE * spacingX
    );
    if (Math.abs(sp[0] - spacingY) > yTol || Math.abs(sp[1] - spacingX) > xTol) {
      return {
        ok: false,
        reason: `Inconsistent PixelSpacing across series at ${label} ([${sp[0]}, ${sp[1]}] vs [${spacingY}, ${spacingX}] mm).`,
      };
    }

    const ori = validateAndNormalizeIop(s.meta.imageOrientationPatient, label);
    if (!ori.ok) {
      return ori;
    }
    const rSignedDot = refOriRes.r[0] * ori.r[0] + refOriRes.r[1] * ori.r[1] + refOriRes.r[2] * ori.r[2];
    const cSignedDot = refOriRes.c[0] * ori.c[0] + refOriRes.c[1] * ori.c[1] + refOriRes.c[2] * ori.c[2];
    if (
      rSignedDot < MPR_GEOMETRY_TOLERANCES.MIN_SIGNED_PARALLEL_DOT ||
      cSignedDot < MPR_GEOMETRY_TOLERANCES.MIN_SIGNED_PARALLEL_DOT
    ) {
      return {
        ok: false,
        reason: `Incompatible image orientation cosines at ${label} (r·r_ref=${rSignedDot.toFixed(
          4
        )}, c·c_ref=${cSignedDot.toFixed(4)}): flipped or tilted planes cannot be stacked without reorientation.`,
      };
    }

    const ipp = s.meta.imagePositionPatient;
    if (!ipp || ipp.length !== 3 || !ipp.every((v) => Number.isFinite(v))) {
      return {
        ok: false,
        reason: `${label} is missing ImagePositionPatient (0020,0032); cannot reconstruct 3D geometry from SliceThickness alone.`,
      };
    }
    ipps.push(ipp);
    projectedPositions.push(
      ipp[0] * refOriRes.n[0] + ipp[1] * refOriRes.n[1] + ipp[2] * refOriRes.n[2]
    );
  }

  const deltas: number[] = [];
  for (let i = 0; i + 1 < projectedPositions.length; i++) {
    const diff = projectedPositions[i + 1] - projectedPositions[i];
    if (Math.abs(diff) <= MPR_GEOMETRY_TOLERANCES.MIN_SLICE_STEP_MM) {
      return {
        ok: false,
        reason: `Duplicate or coincident slice positions detected between slices ${i + 1} and ${i + 2}.`,
      };
    }
    deltas.push(diff);
  }

  const directionSign = deltas[0] > 0 ? 1 : -1;
  for (let i = 1; i < deltas.length; i++) {
    if ((deltas[i] > 0 ? 1 : -1) !== directionSign) {
      return {
        ok: false,
        reason: 'Non-monotonic slice positions along slice normal (out-of-order or overlapping stack).',
      };
    }
  }

  const absGaps = deltas.map((d) => Math.abs(d));
  const meanGap = absGaps.reduce((sum, g) => sum + g, 0) / absGaps.length;
  const gapTol = Math.max(
    MPR_GEOMETRY_TOLERANCES.SPACING_ABS_FLOOR_MM,
    MPR_GEOMETRY_TOLERANCES.SPACING_REL_TOLERANCE * meanGap
  );
  for (let i = 0; i < absGaps.length; i++) {
    if (Math.abs(absGaps[i] - meanGap) > gapTol) {
      return {
        ok: false,
        reason: `Irregular slice spacing or missing slice gap detected between slices ${i + 1} and ${
          i + 2
        } (${absGaps[i].toFixed(3)} mm vs expected ${meanGap.toFixed(3)} mm).`,
      };
    }
  }

  // Reject gantry-tilted / sheared stacks where IPP translates in-plane instead of strictly along slice normal
  const p0 = ipps[0];
  const nRef = refOriRes.n;
  const lateralTol = Math.max(0.5, 0.5 * Math.min(spacingX, spacingY));
  for (let i = 1; i < ipps.length; i++) {
    const dx = ipps[i][0] - p0[0];
    const dy = ipps[i][1] - p0[1];
    const dz = ipps[i][2] - p0[2];
    const alongN = dx * nRef[0] + dy * nRef[1] + dz * nRef[2];
    const px = dx - alongN * nRef[0];
    const py = dy - alongN * nRef[1];
    const pz = dz - alongN * nRef[2];
    const lateralShift = Math.hypot(px, py, pz);
    if (lateralShift > lateralTol) {
      return {
        ok: false,
        reason: `Non-collinear / gantry-tilted slice origin shift (${lateralShift.toFixed(
          2
        )} mm) at Slice ${i + 1} cannot form an orthogonal 3D grid.`,
      };
    }
  }

  const stackAxisVector: [number, number, number] = [
    nRef[0] * directionSign,
    nRef[1] * directionSign,
    nRef[2] * directionSign,
  ];

  return {
    ok: true,
    geometry: {
      spacingMm: [spacingX, spacingY, meanGap],
      acquisitionPlane: alignedRes.acquisitionPlane,
      orientation: [
        refOriRes.r[0],
        refOriRes.r[1],
        refOriRes.r[2],
        refOriRes.c[0],
        refOriRes.c[1],
        refOriRes.c[2],
      ],
      normal: nRef,
      stackAxisVector,
    },
  };
}

function getPlaneAxisSpec(volume: DicomMprVolume, viewerPlane: MprPlane): PlaneAxisSpec {
  const r: [number, number, number] = [
    volume.orientation[0],
    volume.orientation[1],
    volume.orientation[2],
  ];
  const c: [number, number, number] = [
    volume.orientation[3],
    volume.orientation[4],
    volume.orientation[5],
  ];
  const w = volume.stackAxisVector;
  const vecs: [[number, number, number], [number, number, number], [number, number, number]] = [
    r,
    c,
    w,
  ];
  const classified: [AxisOrientationInfo, AxisOrientationInfo, AxisOrientationInfo] = [
    classifyDominantAxis(vecs[0]) ?? { lpsAxis: 0, sign: 1 },
    classifyDominantAxis(vecs[1]) ?? { lpsAxis: 1, sign: 1 },
    classifyDominantAxis(vecs[2]) ?? { lpsAxis: 2, sign: 1 },
  ];

  const findAxisForLps = (targetLps: 0 | 1 | 2): 0 | 1 | 2 => {
    if (classified[0].lpsAxis === targetLps) return 0;
    if (classified[1].lpsAxis === targetLps) return 1;
    return 2;
  };

  // Standard radiological orientation conventions:
  // - Axial viewer pane:   U = +X (R->L), V = +Y (A->P), W = Z
  // - Coronal viewer pane: U = +X (R->L), V = -Z (S->I), W = Y
  // - Sagittal viewer pane: U = +Y (A->P), V = -Z (S->I), W = X
  const target: { uLps: 0 | 1 | 2; uSign: 1 | -1; vLps: 0 | 1 | 2; vSign: 1 | -1; wLps: 0 | 1 | 2 } =
    viewerPlane === 'axial'
      ? { uLps: 0, uSign: 1, vLps: 1, vSign: 1, wLps: 2 }
      : viewerPlane === 'coronal'
      ? { uLps: 0, uSign: 1, vLps: 2, vSign: -1, wLps: 1 }
      : { uLps: 1, uSign: 1, vLps: 2, vSign: -1, wLps: 0 };

  const uAxis = findAxisForLps(target.uLps);
  const vAxis = findAxisForLps(target.vLps);
  const wAxis = findAxisForLps(target.wLps);

  return {
    uAxis,
    vAxis,
    wAxis,
    flipU: classified[uAxis].sign !== target.uSign,
    flipV: classified[vAxis].sign !== target.vSign,
  };
}

export function validateSeriesForMpr(
  slices: MprSliceInput[],
  options?: { ignoreMissingPixels?: boolean }
): MprCompatibilityResult {
  const analysis = validateAndAnalyzeSeriesGeometry(slices, options);
  if (!analysis.ok) {
    return { compatible: false, reason: analysis.reason };
  }
  return {
    compatible: true,
    spacingMm: analysis.geometry.spacingMm,
    uncalibratedSpacing: false,
    sliceCount: slices.length,
  };
}

export function buildMprVolumeFromSlices(docId: string, slices: MprSliceInput[]): DicomMprVolume {
  const analysis = validateAndAnalyzeSeriesGeometry(slices);
  if (!analysis.ok) {
    throw new Error(analysis.reason);
  }

  const first = slices[0];
  const cols = first.meta.columns;
  const rows = first.meta.rows;
  const depth = slices.length;
  const sliceSize = cols * rows;
  const voxels = new Float32Array(sliceSize * depth);

  for (let z = 0; z < depth; z++) {
    const s = slices[z];
    const px = s.pixels!;
    const slope = s.meta.rescaleSlope || 1;
    const intercept = s.meta.rescaleIntercept || 0;
    const zOffset = z * sliceSize;
    for (let i = 0; i < sliceSize; i++) {
      voxels[zOffset + i] = px[i] * slope + intercept;
    }
  }

  const midIdx = Math.floor(depth / 2);
  const midSlice = slices[midIdx];
  const midAuto = computeAutoWindowLevel(
    midSlice.pixels as Uint8Array | Int8Array | Uint16Array | Int16Array | undefined,
    midSlice.meta
  );
  const unitInfo = resolveDicomValueUnit(first.meta);

  return {
    docId,
    seriesInstanceUid: first.meta.seriesInstanceUid,
    dims: [cols, rows, depth],
    spacingMm: analysis.geometry.spacingMm,
    uncalibratedSpacing: false,
    modality: first.meta.modality || 'OT',
    rescaleType: unitInfo.unit,
    valueUnit: unitInfo.unit,
    isHounsfield: unitInfo.isHounsfield,
    acquisitionPlane: analysis.geometry.acquisitionPlane,
    orientation: analysis.geometry.orientation,
    normal: analysis.geometry.normal,
    stackAxisVector: analysis.geometry.stackAxisVector,
    photometricInterpretation: first.meta.photometricInterpretation || 'MONOCHROME2',
    defaultWindowLevel: midAuto,
    voxels,
    byteLength: voxels.byteLength,
  };
}

export function sampleMprCursorValue(
  volume: DicomMprVolume,
  cursor: MprCursor3D
): { value: number; unit: string; isHounsfield: boolean } {
  const [cols, rows, depth] = volume.dims;
  const x = clampInt(cursor.x, 0, cols - 1);
  const y = clampInt(cursor.y, 0, rows - 1);
  const z = clampInt(cursor.z, 0, depth - 1);
  return {
    value: volume.voxels[(z * rows + y) * cols + x],
    unit: volume.valueUnit,
    isHounsfield: volume.isHounsfield,
  };
}

export function sampleMprCursorHu(volume: DicomMprVolume, cursor: MprCursor3D): number {
  return sampleMprCursorValue(volume, cursor).value;
}

export function stepMprCursorAlongPlane(
  volume: DicomMprVolume,
  plane: MprPlane,
  cursor: MprCursor3D,
  delta: number
): MprCursor3D {
  const spec = getPlaneAxisSpec(volume, plane);
  const next: [number, number, number] = [cursor.x, cursor.y, cursor.z];
  const maxVal = volume.dims[spec.wAxis] - 1;
  next[spec.wAxis] = Math.max(0, Math.min(maxVal, next[spec.wAxis] + delta));
  return { x: next[0], y: next[1], z: next[2] };
}

export function extractMprPlaneRgba(
  volume: DicomMprVolume,
  params: {
    plane: MprPlane;
    cursor: MprCursor3D;
    windowLevel?: DicomWindowLevel | null;
    slabMode?: MprSlabMode;
    slabThicknessMm?: number;
  }
): MprPlaneRenderResult {
  const [cols, rows, depth] = volume.dims;
  const dimsArr: [number, number, number] = [cols, rows, depth];
  const { plane } = params;
  const slabMode = params.slabMode ?? 'slice';
  const slabThicknessMm = Math.max(0, params.slabThicknessMm ?? 0);

  const curArr: [number, number, number] = [
    clampInt(params.cursor.x, 0, cols - 1),
    clampInt(params.cursor.y, 0, rows - 1),
    clampInt(params.cursor.z, 0, depth - 1),
  ];

  const spec = getPlaneAxisSpec(volume, plane);
  const width = dimsArr[spec.uAxis];
  const height = dimsArr[spec.vAxis];
  const maxW = dimsArr[spec.wAxis] - 1;
  const centerIdx = curArr[spec.wAxis];
  const uSpacing = volume.spacingMm[spec.uAxis];
  const vSpacing = volume.spacingMm[spec.vAxis];
  const wSpacing = volume.spacingMm[spec.wAxis];

  const halfSlab =
    slabMode === 'slice' || slabThicknessMm <= 0
      ? 0
      : Math.max(0, Math.round((slabThicknessMm / Math.max(0.05, wSpacing) - 1) / 2));
  const kMin = Math.max(0, centerIdx - halfSlab);
  const kMax = Math.min(maxW, centerIdx + halfSlab);
  const slabVoxelCount = kMax - kMin + 1;

  const aspectRatio = (width * uSpacing) / Math.max(1e-4, height * vSpacing);
  const uPos = spec.flipU ? width - 1 - curArr[spec.uAxis] : curArr[spec.uAxis];
  const vPos = spec.flipV ? height - 1 - curArr[spec.vAxis] : curArr[spec.vAxis];
  const crosshairNorm = {
    u: (uPos + 0.5) / width,
    v: (vPos + 0.5) / height,
  };

  const wl =
    params.windowLevel && params.windowLevel.windowWidth > 0
      ? params.windowLevel
      : volume.defaultWindowLevel;
  const ww = Math.max(1e-6, wl.windowWidth);
  const wc = wl.windowCenter;
  const isMonochrome1 = volume.photometricInterpretation.trim().toUpperCase() === 'MONOCHROME1';
  const invertOutput = isMonochrome1 !== Boolean(wl.invert);

  const { binaryThreshold, halfLow, invDenom } = computeDicomVoiLutParams(
    ww,
    wc,
    volume.isHounsfield
  );

  const rgba = new Uint8ClampedArray(width * height * 4);
  const voxels = volume.voxels;
  const sliceStride = cols * rows;
  const strides: [number, number, number] = [1, cols, sliceStride];
  const uStride = strides[spec.uAxis];
  const vStride = strides[spec.vAxis];
  const wStride = strides[spec.wAxis];

  for (let outRow = 0; outRow < height; outRow++) {
    const vCoord = spec.flipV ? height - 1 - outRow : outRow;
    const vOffset = vCoord * vStride;
    for (let outCol = 0; outCol < width; outCol++) {
      const uCoord = spec.flipU ? width - 1 - outCol : outCol;
      const baseOffset = vOffset + uCoord * uStride;

      let val: number;
      if (slabVoxelCount === 1 || slabMode === 'slice') {
        val = voxels[baseOffset + centerIdx * wStride];
      } else {
        let acc = slabMode === 'minip' ? Infinity : slabMode === 'mip' ? -Infinity : 0;
        for (let k = kMin; k <= kMax; k++) {
          const sample = voxels[baseOffset + k * wStride];
          if (slabMode === 'mip') {
            if (sample > acc) acc = sample;
          } else if (slabMode === 'minip') {
            if (sample < acc) acc = sample;
          } else {
            acc += sample;
          }
        }
        val = slabMode === 'avg' ? acc / slabVoxelCount : acc;
      }

      let gray: number;
      if (binaryThreshold) {
        gray = val <= halfLow ? 0 : 255;
      } else {
        const scaled = (val - halfLow) * invDenom;
        gray = scaled <= 0 ? 0 : scaled >= 255 ? 255 : Math.round(scaled);
      }
      if (invertOutput) gray = 255 - gray;

      const idx = (outRow * width + outCol) * 4;
      rgba[idx] = gray;
      rgba[idx + 1] = gray;
      rgba[idx + 2] = gray;
      rgba[idx + 3] = 255;
    }
  }

  return {
    plane,
    width,
    height,
    aspectRatio,
    rgba,
    crosshairNorm,
    sliceIndex: centerIdx,
    sliceCount: maxW + 1,
    slabVoxelCount,
  };
}

export function mapPlaneClickToCursor(
  volume: DicomMprVolume,
  plane: MprPlane,
  normU: number,
  normV: number,
  prevCursor: MprCursor3D
): MprCursor3D {
  const [cols, rows, depth] = volume.dims;
  const dimsArr: [number, number, number] = [cols, rows, depth];
  const spec = getPlaneAxisSpec(volume, plane);
  const width = dimsArr[spec.uAxis];
  const height = dimsArr[spec.vAxis];

  const u = Math.max(0, Math.min(0.999999, normU));
  const v = Math.max(0, Math.min(0.999999, normV));
  const outCol = Math.floor(u * width);
  const outRow = Math.floor(v * height);
  const uVal = clampInt(spec.flipU ? width - 1 - outCol : outCol, 0, width - 1);
  const vVal = clampInt(spec.flipV ? height - 1 - outRow : outRow, 0, height - 1);

  const next: [number, number, number] = [
    clampInt(prevCursor.x, 0, cols - 1),
    clampInt(prevCursor.y, 0, rows - 1),
    clampInt(prevCursor.z, 0, depth - 1),
  ];
  next[spec.uAxis] = uVal;
  next[spec.vAxis] = vVal;
  return { x: next[0], y: next[1], z: next[2] };
}

const volumeCache = new Map<string, DicomMprVolume>();
let volumeCacheBytesTotal = 0;

export function getOrBuildMprVolume(
  docId: string,
  seriesInstanceUid: string,
  slices: MprSliceInput[]
): DicomMprVolume {
  const key = `${docId}::${seriesInstanceUid}`;
  const existing = volumeCache.get(key);
  if (existing) {
    volumeCache.delete(key);
    volumeCache.set(key, existing);
    return existing;
  }

  const built = buildMprVolumeFromSlices(docId, slices);
  volumeCache.set(key, built);
  volumeCacheBytesTotal += built.byteLength;

  while (volumeCacheBytesTotal > MAX_MPR_VOLUME_BYTES && volumeCache.size > 1) {
    const oldestKey = volumeCache.keys().next().value;
    if (!oldestKey) break;
    const victim = volumeCache.get(oldestKey);
    volumeCache.delete(oldestKey);
    if (victim) {
      volumeCacheBytesTotal = Math.max(0, volumeCacheBytesTotal - victim.byteLength);
    }
  }

  return built;
}

export function releaseMprVolume(docId: string): void {
  const prefix = `${docId}::`;
  for (const [k, vol] of Array.from(volumeCache.entries())) {
    if (k.startsWith(prefix)) {
      volumeCache.delete(k);
      volumeCacheBytesTotal = Math.max(0, volumeCacheBytesTotal - vol.byteLength);
    }
  }
}

export function getMprVolumeCacheCount(): number {
  return volumeCache.size;
}

export function getMprVolumeCacheStats(): { volumeCount: number; totalBytes: number; maxBytes: number } {
  return {
    volumeCount: volumeCache.size,
    totalBytes: volumeCacheBytesTotal,
    maxBytes: MAX_MPR_VOLUME_BYTES,
  };
}
