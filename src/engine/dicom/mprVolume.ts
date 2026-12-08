import {
  getEffectivePixelSpacing,
  type DicomSliceMeta,
  type DicomWindowLevel,
} from '@shared/dicomModel';
import { computeAutoWindowLevel } from './dicomPixelPipeline';

export type MprPlane = 'axial' | 'coronal' | 'sagittal';
export type MprSlabMode = 'slice' | 'mip' | 'minip' | 'avg';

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
  photometricInterpretation: string;
  defaultWindowLevel: DicomWindowLevel;
  voxelsHu: Int16Array;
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

function clampInt(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, Math.round(val)));
}

function medianPositive(nums: number[]): number | null {
  const valid = nums.filter((n) => Number.isFinite(n) && n > 1e-4).sort((a, b) => a - b);
  if (valid.length === 0) return null;
  const mid = Math.floor(valid.length / 2);
  return valid.length % 2 === 1 ? valid[mid] : (valid[mid - 1] + valid[mid]) / 2;
}

function computeSliceNormal(iop?: [number, number, number, number, number, number]): [number, number, number] {
  if (!iop) return [0, 0, 1];
  const nx = iop[1] * iop[5] - iop[2] * iop[4];
  const ny = iop[2] * iop[3] - iop[0] * iop[5];
  const nz = iop[0] * iop[4] - iop[1] * iop[3];
  const mag = Math.hypot(nx, ny, nz);
  if (mag < 1e-6) return [0, 0, 1];
  return [nx / mag, ny / mag, nz / mag];
}

export function validateSeriesForMpr(slices: MprSliceInput[]): MprCompatibilityResult {
  if (slices.length < 4) {
    return {
      compatible: false,
      reason: `MPR requires at least 4 slices in the active series (found ${slices.length}).`,
    };
  }

  const first = slices[0];
  const rows = first.meta.rows;
  const cols = first.meta.columns;
  if (rows <= 0 || cols <= 0) {
    return { compatible: false, reason: 'Invalid slice matrix dimensions for MPR.' };
  }

  const refIop = first.meta.imageOrientationPatient;
  for (let i = 0; i < slices.length; i++) {
    const s = slices[i];
    if (s.meta.samplesPerPixel !== 1) {
      return {
        compatible: false,
        reason: `MPR supports monochrome grayscale CT/MR datasets only (${s.meta.samplesPerPixel}-channel RGB unsupported).`,
      };
    }
    if (!s.pixels || s.pixels.length < rows * cols) {
      return {
        compatible: false,
        reason: `Slice ${i + 1} has no decoded 16-bit/8-bit pixel buffer (unsupported codec or unloaded frame).`,
      };
    }
    if (s.meta.rows !== rows || s.meta.columns !== cols) {
      return {
        compatible: false,
        reason: `Inconsistent matrix dimensions in series (${cols}×${rows} vs ${s.meta.columns}×${s.meta.rows}).`,
      };
    }
    if (refIop && s.meta.imageOrientationPatient) {
      const o = s.meta.imageOrientationPatient;
      const rDot = Math.abs(refIop[0] * o[0] + refIop[1] * o[1] + refIop[2] * o[2]);
      const cDot = Math.abs(refIop[3] * o[3] + refIop[4] * o[4] + refIop[5] * o[5]);
      if (rDot < 0.995 || cDot < 0.995) {
        return {
          compatible: false,
          reason: 'Slices do not share parallel image plane orientation cosines for 3D reconstruction.',
        };
      }
    }
  }

  const xySpacing = getEffectivePixelSpacing(first.meta);
  let uncalibratedSpacing = !xySpacing;
  const spacingY = xySpacing ? xySpacing[0] : 1.0;
  const spacingX = xySpacing ? xySpacing[1] : 1.0;

  const normal = computeSliceNormal(refIop);
  const ipps = slices.map((s) => s.meta.imagePositionPatient);
  const zGaps: number[] = [];
  for (let i = 0; i + 1 < ipps.length; i++) {
    const a = ipps[i];
    const b = ipps[i + 1];
    if (a && b) {
      const gap = Math.abs((b[0] - a[0]) * normal[0] + (b[1] - a[1]) * normal[1] + (b[2] - a[2]) * normal[2]);
      zGaps.push(gap);
    } else if (
      slices[i].meta.sliceLocation !== undefined &&
      slices[i + 1].meta.sliceLocation !== undefined
    ) {
      zGaps.push(Math.abs(slices[i + 1].meta.sliceLocation! - slices[i].meta.sliceLocation!));
    }
  }

  let spacingZ = medianPositive(zGaps);
  if (spacingZ === null) {
    const thicks = slices
      .map((s) => s.meta.sliceThicknessMm ?? 0)
      .filter((n) => Number.isFinite(n) && n > 0);
    spacingZ = medianPositive(thicks);
  }
  if (spacingZ === null) {
    spacingZ = 1.0;
    uncalibratedSpacing = true;
  }

  return {
    compatible: true,
    spacingMm: [spacingX, spacingY, spacingZ],
    uncalibratedSpacing,
    sliceCount: slices.length,
  };
}

export function buildMprVolumeFromSlices(docId: string, slices: MprSliceInput[]): DicomMprVolume {
  const compat = validateSeriesForMpr(slices);
  if (!compat.compatible) {
    throw new Error(compat.reason);
  }

  const first = slices[0];
  const cols = first.meta.columns;
  const rows = first.meta.rows;
  const depth = slices.length;
  const sliceSize = cols * rows;
  const voxelsHu = new Int16Array(sliceSize * depth);

  for (let z = 0; z < depth; z++) {
    const s = slices[z];
    const px = s.pixels!;
    const slope = s.meta.rescaleSlope || 1;
    const intercept = s.meta.rescaleIntercept || 0;
    const zOffset = z * sliceSize;
    for (let i = 0; i < sliceSize; i++) {
      const hu = Math.round(px[i] * slope + intercept);
      voxelsHu[zOffset + i] = hu < -32768 ? -32768 : hu > 32767 ? 32767 : hu;
    }
  }

  const midIdx = Math.floor(depth / 2);
  const midSlice = slices[midIdx];
  const midAuto = computeAutoWindowLevel(
    midSlice.pixels as Uint8Array | Uint16Array | Int16Array | undefined,
    midSlice.meta
  );

  return {
    docId,
    seriesInstanceUid: first.meta.seriesInstanceUid,
    dims: [cols, rows, depth],
    spacingMm: compat.spacingMm,
    uncalibratedSpacing: compat.uncalibratedSpacing,
    modality: first.meta.modality || 'CT',
    rescaleType: first.meta.rescaleType || (first.meta.modality === 'CT' ? 'HU' : 'val'),
    photometricInterpretation: first.meta.photometricInterpretation || 'MONOCHROME2',
    defaultWindowLevel: midAuto,
    voxelsHu,
    byteLength: voxelsHu.byteLength,
  };
}

export function sampleMprCursorHu(volume: DicomMprVolume, cursor: MprCursor3D): number {
  const [cols, rows, depth] = volume.dims;
  const x = clampInt(cursor.x, 0, cols - 1);
  const y = clampInt(cursor.y, 0, rows - 1);
  const z = clampInt(cursor.z, 0, depth - 1);
  return volume.voxelsHu[(z * rows + y) * cols + x];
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
  const [sx, sy, sz] = volume.spacingMm;
  const { plane } = params;
  const slabMode = params.slabMode ?? 'slice';
  const slabThicknessMm = Math.max(0, params.slabThicknessMm ?? 0);

  const cx = clampInt(params.cursor.x, 0, cols - 1);
  const cy = clampInt(params.cursor.y, 0, rows - 1);
  const cz = clampInt(params.cursor.z, 0, depth - 1);

  const axisSpacingMm = plane === 'axial' ? sz : plane === 'coronal' ? sy : sx;
  const centerIdx = plane === 'axial' ? cz : plane === 'coronal' ? cy : cx;
  const maxIdx = plane === 'axial' ? depth - 1 : plane === 'coronal' ? rows - 1 : cols - 1;
  const halfSlab =
    slabMode === 'slice' || slabThicknessMm <= 0
      ? 0
      : Math.max(0, Math.round((slabThicknessMm / Math.max(0.05, axisSpacingMm) - 1) / 2));
  const kMin = Math.max(0, centerIdx - halfSlab);
  const kMax = Math.min(maxIdx, centerIdx + halfSlab);
  const slabVoxelCount = kMax - kMin + 1;

  const width = plane === 'sagittal' ? rows : cols;
  const height = plane === 'axial' ? rows : depth;
  const aspectRatio =
    plane === 'axial'
      ? (cols * sx) / Math.max(1e-4, rows * sy)
      : plane === 'coronal'
      ? (cols * sx) / Math.max(1e-4, depth * sz)
      : (rows * sy) / Math.max(1e-4, depth * sz);

  const crosshairNorm =
    plane === 'axial'
      ? { u: (cx + 0.5) / cols, v: (cy + 0.5) / rows }
      : plane === 'coronal'
      ? { u: (cx + 0.5) / cols, v: (depth - 1 - cz + 0.5) / depth }
      : { u: (cy + 0.5) / rows, v: (depth - 1 - cz + 0.5) / depth };

  const wl =
    params.windowLevel && params.windowLevel.windowWidth > 0
      ? params.windowLevel
      : volume.defaultWindowLevel;
  const ww = Math.max(1, wl.windowWidth);
  const wc = wl.windowCenter;
  const isMonochrome1 = volume.photometricInterpretation.trim().toUpperCase() === 'MONOCHROME1';
  const invertOutput = isMonochrome1 !== Boolean(wl.invert);

  const halfLow = wc - 0.5 - (ww - 1) / 2;
  const invDenom = ww > 1 ? 255 / (ww - 1) : 255;

  const rgba = new Uint8ClampedArray(width * height * 4);
  const voxels = volume.voxelsHu;
  const sliceStride = cols * rows;

  for (let outRow = 0; outRow < height; outRow++) {
    for (let outCol = 0; outCol < width; outCol++) {
      let val: number;
      if (slabVoxelCount === 1 || slabMode === 'slice') {
        const vx = plane === 'sagittal' ? centerIdx : outCol;
        const vy = plane === 'axial' ? outRow : plane === 'coronal' ? centerIdx : outCol;
        const vz = plane === 'axial' ? centerIdx : depth - 1 - outRow;
        val = voxels[vz * sliceStride + vy * cols + vx];
      } else {
        let acc = slabMode === 'minip' ? Infinity : slabMode === 'mip' ? -Infinity : 0;
        for (let k = kMin; k <= kMax; k++) {
          const vx = plane === 'sagittal' ? k : outCol;
          const vy = plane === 'axial' ? outRow : plane === 'coronal' ? k : outCol;
          const vz = plane === 'axial' ? k : depth - 1 - outRow;
          const hu = voxels[vz * sliceStride + vy * cols + vx];
          if (slabMode === 'mip') {
            if (hu > acc) acc = hu;
          } else if (slabMode === 'minip') {
            if (hu < acc) acc = hu;
          } else {
            acc += hu;
          }
        }
        val = slabMode === 'avg' ? acc / slabVoxelCount : acc;
      }

      let gray: number;
      if (ww <= 1) {
        gray = val <= wc - 0.5 ? 0 : 255;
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
    sliceCount: maxIdx + 1,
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
  const u = Math.max(0, Math.min(0.999999, normU));
  const v = Math.max(0, Math.min(0.999999, normV));

  if (plane === 'axial') {
    return {
      x: clampInt(Math.floor(u * cols), 0, cols - 1),
      y: clampInt(Math.floor(v * rows), 0, rows - 1),
      z: clampInt(prevCursor.z, 0, depth - 1),
    };
  }
  if (plane === 'coronal') {
    return {
      x: clampInt(Math.floor(u * cols), 0, cols - 1),
      y: clampInt(prevCursor.y, 0, rows - 1),
      z: clampInt(depth - 1 - Math.floor(v * depth), 0, depth - 1),
    };
  }
  return {
    x: clampInt(prevCursor.x, 0, cols - 1),
    y: clampInt(Math.floor(u * rows), 0, rows - 1),
    z: clampInt(depth - 1 - Math.floor(v * depth), 0, depth - 1),
  };
}

const MAX_VOLUME_CACHE_BYTES = 256 * 1024 * 1024;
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

  while (volumeCacheBytesTotal > MAX_VOLUME_CACHE_BYTES && volumeCache.size > 1) {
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
