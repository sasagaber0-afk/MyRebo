import { getEffectivePixelSpacing, resolveDicomValueUnit, type DicomSliceMeta, type DicomWindowLevel } from './dicomModel';
import type { AnnotationPoint, SlideFlowDocument, SlideModel } from './documentModel';

export interface RoiStatsSummary {
  areaPt2: number;
  areaMm2?: number;
  perimeterPt?: number;
  perimeterMm?: number;
  sampleCount?: number;
  mean?: number;
  stdDev?: number;
  min?: number;
  max?: number;
  unit?: string;
}

export type TeachingCaseStage = 'vignette' | 'findings' | 'differential' | 'diagnosis';

export interface TeachingCaseSnapshot {
  id: string;
  label: string;
  slideIndex: number;
  windowLevel?: DicomWindowLevel | null;
  createdAt: number;
}

export interface TeachingCaseData {
  title: string;
  clinicalVignette: string;
  modality: string;
  findings: string;
  differentialDiagnosis: string[];
  finalDiagnosis: string;
  teachingPearls: string;
  activeStage: TeachingCaseStage;
  snapshots: TeachingCaseSnapshot[];
}

export function createDefaultTeachingCase(title = 'Clinical Teaching Case'): TeachingCaseData {
  return {
    title,
    clinicalVignette: '',
    modality: '',
    findings: '',
    differentialDiagnosis: [],
    finalDiagnosis: '',
    teachingPearls: '',
    activeStage: 'vignette',
    snapshots: [],
  };
}

export function sanitizeTeachingCase(raw: unknown): TeachingCaseData | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  const stageRaw = obj.activeStage;
  const activeStage: TeachingCaseStage =
    stageRaw === 'vignette' ||
    stageRaw === 'findings' ||
    stageRaw === 'differential' ||
    stageRaw === 'diagnosis'
      ? stageRaw
      : 'vignette';

  const snapshots: TeachingCaseSnapshot[] = Array.isArray(obj.snapshots)
    ? obj.snapshots
        .filter((s): s is Record<string, unknown> => Boolean(s) && typeof s === 'object')
        .slice(0, 32)
        .map((s, idx) => {
          const rawWl =
            s.windowLevel && typeof s.windowLevel === 'object'
              ? (s.windowLevel as Partial<DicomWindowLevel>)
              : null;
          return {
            id: typeof s.id === 'string' && s.id ? s.id.slice(0, 64) : `snap_${idx + 1}`,
            label:
              typeof s.label === 'string' && s.label.trim()
                ? s.label.trim().slice(0, 80)
                : `Snapshot ${idx + 1}`,
            slideIndex:
              typeof s.slideIndex === 'number' && Number.isFinite(s.slideIndex)
                ? Math.max(0, Math.round(s.slideIndex))
                : 0,
            ...(rawWl &&
            typeof rawWl.windowWidth === 'number' &&
            Number.isFinite(rawWl.windowWidth) &&
            typeof rawWl.windowCenter === 'number' &&
            Number.isFinite(rawWl.windowCenter)
              ? {
                  windowLevel: {
                    windowWidth: rawWl.windowWidth,
                    windowCenter: rawWl.windowCenter,
                    ...(typeof rawWl.invert === 'boolean' ? { invert: rawWl.invert } : {}),
                    ...(typeof rawWl.presetId === 'string' ? { presetId: rawWl.presetId.slice(0, 32) } : {}),
                  },
                }
              : {}),
            createdAt:
              typeof s.createdAt === 'number' && Number.isFinite(s.createdAt) ? s.createdAt : Date.now(),
          };
        })
    : [];

  return {
    title: typeof obj.title === 'string' && obj.title.trim() ? obj.title.trim().slice(0, 140) : 'Clinical Teaching Case',
    clinicalVignette: typeof obj.clinicalVignette === 'string' ? obj.clinicalVignette.slice(0, 4000) : '',
    modality: typeof obj.modality === 'string' ? obj.modality.slice(0, 64) : '',
    findings: typeof obj.findings === 'string' ? obj.findings.slice(0, 4000) : '',
    differentialDiagnosis: Array.isArray(obj.differentialDiagnosis)
      ? obj.differentialDiagnosis
          .filter((d): d is string => typeof d === 'string' && d.trim().length > 0)
          .slice(0, 20)
          .map((d) => d.trim().slice(0, 160))
      : [],
    finalDiagnosis: typeof obj.finalDiagnosis === 'string' ? obj.finalDiagnosis.slice(0, 500) : '',
    teachingPearls: typeof obj.teachingPearls === 'string' ? obj.teachingPearls.slice(0, 4000) : '',
    activeStage,
    snapshots,
  };
}

export function computeCobbAngleDeg(
  p1: AnnotationPoint,
  p2: AnnotationPoint,
  p3: AnnotationPoint,
  p4: AnnotationPoint
): number {
  const v1x = p2.x - p1.x;
  const v1y = p2.y - p1.y;
  const v2x = p4.x - p3.x;
  const v2y = p4.y - p3.y;
  const m1 = Math.hypot(v1x, v1y);
  const m2 = Math.hypot(v2x, v2y);
  if (m1 < 1e-6 || m2 < 1e-6) return 0;
  const absCos = Math.min(1, Math.max(0, Math.abs(v1x * v2x + v1y * v2y) / (m1 * m2)));
  return Math.round(((Math.acos(absCos) * 180) / Math.PI) * 10) / 10;
}

export function computeEllipseAreaPt2(p0: AnnotationPoint, p1: AnnotationPoint): number {
  const rx = Math.abs(p1.x - p0.x) / 2;
  const ry = Math.abs(p1.y - p0.y) / 2;
  return Math.PI * rx * ry;
}

export function computeEllipsePerimeterPt(p0: AnnotationPoint, p1: AnnotationPoint): number {
  const rx = Math.abs(p1.x - p0.x) / 2;
  const ry = Math.abs(p1.y - p0.y) / 2;
  const sum = rx + ry;
  if (sum < 1e-6) return 0;
  const h = ((rx - ry) / sum) ** 2;
  return Math.PI * sum * (1 + (3 * h) / (10 + Math.sqrt(Math.max(0, 4 - 3 * h))));
}

export function computePolygonAreaPt2(points: AnnotationPoint[]): number {
  if (points.length < 3) return 0;
  let sum = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    sum += a.x * b.y - b.x * a.y;
  }
  return Math.abs(sum) * 0.5;
}

export function computePolygonPerimeterPt(points: AnnotationPoint[]): number {
  if (points.length < 2) return 0;
  let perim = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    perim += Math.hypot(b.x - a.x, b.y - a.y);
  }
  return perim;
}

export function formatClinicalArea(areaPt2: number, mmPerPt?: number | null): string {
  if (mmPerPt && mmPerPt > 0) {
    const mm2 = areaPt2 * mmPerPt * mmPerPt;
    if (mm2 >= 100) {
      return `${(mm2 / 100).toFixed(2)} cm²`;
    }
    return `${mm2.toFixed(1)} mm²`;
  }
  return `${Math.round(areaPt2)} pt²`;
}

function pointInPolygon(x: number, y: number, pts: AnnotationPoint[]): boolean {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const xi = pts[i].x;
    const yi = pts[i].y;
    const xj = pts[j].x;
    const yj = pts[j].y;
    const intersects = yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi + 1e-12) + xi;
    if (intersects) inside = !inside;
  }
  return inside;
}

export function computeDicomRoiStats(params: {
  kind: 'roiEllipse' | 'roiPolygon';
  points: AnnotationPoint[];
  slideWidth: number;
  slideHeight: number;
  mmPerPt?: number | null;
  slice: { meta: DicomSliceMeta; pixels?: ArrayLike<number> } | null;
}): RoiStatsSummary {
  const { kind, points, slideWidth, slideHeight, mmPerPt, slice } = params;
  const areaPt2 =
    kind === 'roiEllipse' && points.length >= 2
      ? computeEllipseAreaPt2(points[0], points[1])
      : computePolygonAreaPt2(points);
  const perimeterPt =
    kind === 'roiEllipse' && points.length >= 2
      ? computeEllipsePerimeterPt(points[0], points[1])
      : computePolygonPerimeterPt(points);

  const summary: RoiStatsSummary = {
    areaPt2,
    perimeterPt,
    ...(mmPerPt && mmPerPt > 0
      ? {
          areaMm2: areaPt2 * mmPerPt * mmPerPt,
          perimeterMm: perimeterPt * mmPerPt,
        }
      : {}),
  };

  if (!slice?.pixels || points.length < 2 || slideWidth <= 0 || slideHeight <= 0) {
    return summary;
  }

  const cols = Math.max(1, slice.meta.columns);
  const rows = Math.max(1, slice.meta.rows);
  const spp = slice.meta.samplesPerPixel || 1;
  const slope = spp === 1 ? slice.meta.rescaleSlope || 1 : 1;
  const intercept = spp === 1 ? slice.meta.rescaleIntercept || 0 : 0;
  const unit = resolveDicomValueUnit(slice.meta).unit;

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of points) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }

  const colStart = Math.max(0, Math.floor((minX / slideWidth) * cols));
  const colEnd = Math.min(cols - 1, Math.ceil((maxX / slideWidth) * cols));
  const rowStart = Math.max(0, Math.floor((minY / slideHeight) * rows));
  const rowEnd = Math.min(rows - 1, Math.ceil((maxY / slideHeight) * rows));

  const cx = (points[0].x + points[points.length - 1].x) / 2;
  const cy = (points[0].y + points[points.length - 1].y) / 2;
  const rx = Math.max(1e-6, Math.abs(points[points.length - 1].x - points[0].x) / 2);
  const ry = Math.max(1e-6, Math.abs(points[points.length - 1].y - points[0].y) / 2);

  let count = 0;
  let mean = 0;
  let m2 = 0;
  let min = Infinity;
  let max = -Infinity;

  for (let r = rowStart; r <= rowEnd; r++) {
    const sy = ((r + 0.5) / rows) * slideHeight;
    for (let c = colStart; c <= colEnd; c++) {
      const sx = ((c + 0.5) / cols) * slideWidth;
      const inside =
        kind === 'roiEllipse'
          ? ((sx - cx) / rx) ** 2 + ((sy - cy) / ry) ** 2 <= 1
          : pointInPolygon(sx, sy, points);
      if (!inside) continue;

      const pixIdx = r * cols + c;
      let val: number;
      if (spp === 3) {
        const base = pixIdx * 3;
        val = ((slice.pixels[base] ?? 0) + (slice.pixels[base + 1] ?? 0) + (slice.pixels[base + 2] ?? 0)) / 3;
      } else {
        const raw = slice.pixels[pixIdx];
        if (raw === undefined) continue;
        val = raw * slope + intercept;
      }

      count += 1;
      const delta = val - mean;
      mean += delta / count;
      const delta2 = val - mean;
      m2 += delta * delta2;
      if (val < min) min = val;
      if (val > max) max = val;
    }
  }

  if (count > 0) {
    summary.sampleCount = count;
    summary.mean = Math.round(mean * 10) / 10;
    summary.stdDev = Math.round(Math.sqrt(m2 / count) * 10) / 10;
    summary.min = Math.round(min * 10) / 10;
    summary.max = Math.round(max * 10) / 10;
    summary.unit = unit;
  }

  return summary;
}

export function resolveSlideMmPerPt(
  doc: Pick<SlideFlowDocument, 'sourceFormat' | 'slideWidth'>,
  slide: Pick<SlideModel, 'id' | 'dicomMeta'>,
  calibrationsBySlide?: Record<string, number>
): number | null {
  const saved = calibrationsBySlide?.[slide.id];
  if (typeof saved === 'number' && Number.isFinite(saved) && saved > 0) {
    return saved;
  }
  const sp = getEffectivePixelSpacing(slide.dicomMeta);
  if (doc.sourceFormat === 'dicom' && sp && slide.dicomMeta) {
    const val = (sp[1] * slide.dicomMeta.columns) / Math.max(1, doc.slideWidth);
    if (Number.isFinite(val) && val > 0) {
      return val;
    }
  }
  return null;
}

function computeUnitSliceNormal(
  iop?: [number, number, number, number, number, number]
): [number, number, number] | null {
  if (!iop) return null;
  const nx = iop[1] * iop[5] - iop[2] * iop[4];
  const ny = iop[2] * iop[3] - iop[0] * iop[5];
  const nz = iop[0] * iop[4] - iop[1] * iop[3];
  const mag = Math.hypot(nx, ny, nz);
  if (mag <= 1e-6) return null;
  return [nx / mag, ny / mag, nz / mag];
}

function dotVec3(
  a: readonly [number, number, number],
  b: readonly [number, number, number]
): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

export function findNearestSlideByPatientZ(
  targetSlide: Pick<SlideModel, 'dicomMeta'>,
  candidateSlides: Array<Pick<SlideModel, 'dicomMeta'>>
): number {
  const targetMeta = targetSlide.dicomMeta;
  if (!targetMeta || candidateSlides.length === 0) return -1;

  const targetIpp = targetMeta.imagePositionPatient;
  const refNormal = computeUnitSliceNormal(targetMeta.imageOrientationPatient);

  // Primary patient-space match: require IPP + valid IOP on both sides, verify parallel
  // planes (|n_cand · n_ref| >= 0.95), and project BOTH positions onto the shared refNormal
  // so inverted direction cosines cannot flip sign or match opposite anatomical ends.
  if (targetIpp && refNormal) {
    const targetProj = dotVec3(targetIpp, refNormal);
    let bestIdx = -1;
    let bestDist = Infinity;
    for (let i = 0; i < candidateSlides.length; i++) {
      const candMeta = candidateSlides[i]?.dicomMeta;
      const candIpp = candMeta?.imagePositionPatient;
      const candNormal = computeUnitSliceNormal(candMeta?.imageOrientationPatient);
      if (!candIpp || !candNormal) continue;
      if (Math.abs(dotVec3(candNormal, refNormal)) < 0.95) continue;
      const candProj = dotVec3(candIpp, refNormal);
      const dist = Math.abs(candProj - targetProj);
      if (dist < bestDist) {
        bestDist = dist;
        bestIdx = i;
      }
    }
    return bestIdx;
  }

  // Scalar fallback when IOP/IPP geometry is absent on both target and candidate
  if (!targetIpp && !refNormal && targetMeta.sliceLocation !== undefined) {
    const targetLoc = targetMeta.sliceLocation;
    let bestIdx = -1;
    let bestDist = Infinity;
    for (let i = 0; i < candidateSlides.length; i++) {
      const candMeta = candidateSlides[i]?.dicomMeta;
      if (
        !candMeta ||
        candMeta.imagePositionPatient ||
        computeUnitSliceNormal(candMeta.imageOrientationPatient) ||
        candMeta.sliceLocation === undefined
      ) {
        continue;
      }
      const dist = Math.abs(candMeta.sliceLocation - targetLoc);
      if (dist < bestDist) {
        bestDist = dist;
        bestIdx = i;
      }
    }
    return bestIdx;
  }

  return -1;
}
