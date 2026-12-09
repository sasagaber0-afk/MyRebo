import { describe, expect, it } from 'vitest';
import {
  buildMprVolumeFromSlices,
  extractMprPlaneRgba,
  getMprVolumeCacheCount,
  getOrBuildMprVolume,
  mapPlaneClickToCursor,
  releaseMprVolume,
  sampleMprCursorHu,
  validateSeriesForMpr,
  type MprSliceInput,
} from '../src/engine/dicom/mprVolume';
import type { DicomSliceMeta } from '../src/shared/dicomModel';

function buildTestMeta(zIndex: number, overrides: Partial<DicomSliceMeta> = {}): DicomSliceMeta {
  return {
    sliceKey: `sop_${zIndex}#0`,
    fileName: `slice_${zIndex}.dcm`,
    sopInstanceUid: `1.2.3.4.${zIndex}`,
    studyInstanceUid: '1.2.840.100',
    seriesInstanceUid: '1.2.840.100.1',
    seriesDescription: 'CT Abdomen 2mm',
    studyDescription: 'CT Study',
    seriesNumber: 1,
    instanceNumber: zIndex + 1,
    frameIndex: 0,
    totalFramesInInstance: 1,
    modality: 'CT',
    rows: 6,
    columns: 8,
    samplesPerPixel: 1,
    photometricInterpretation: 'MONOCHROME2',
    bitsAllocated: 16,
    bitsStored: 16,
    highBit: 15,
    pixelRepresentation: 1,
    rescaleIntercept: -1024,
    rescaleSlope: 1,
    rescaleType: 'HU',
    pixelSpacing: [0.5, 0.5], // [rowMm, colMm]
    sliceThicknessMm: 2.0,
    imagePositionPatient: [0, 0, zIndex * 2.0],
    imageOrientationPatient: [1, 0, 0, 0, 1, 0],
    transferSyntaxUid: '1.2.840.10008.1.2.1',
    transferSyntaxName: 'Explicit VR Little Endian',
    ...overrides,
  };
}

/**
 * Builds an 8x6x5 anisotropic CT volume (sx=0.5mm, sy=0.5mm, sz=2.0mm):
 * - Background = 0 HU (raw = 1024)
 * - Bone marker +800 HU (raw = 1824) at (x=5, y=2, z=3)
 * - Air pocket -1000 HU (raw = 24) at (x=1, y=4, z=1)
 */
function buildSyntheticVolumeSlices(): MprSliceInput[] {
  const cols = 8;
  const rows = 6;
  const depth = 5;
  const slices: MprSliceInput[] = [];
  for (let z = 0; z < depth; z++) {
    const px = new Int16Array(cols * rows);
    px.fill(1024); // 0 HU
    if (z === 3) px[2 * cols + 5] = 1824; // +800 HU
    if (z === 1) px[4 * cols + 1] = 24; // -1000 HU
    slices.push({ meta: buildTestMeta(z), pixels: px });
  }
  return slices;
}

describe('Phase 9 — Volumetric Imaging & Orthogonal MPR', () => {
  it('1. validates MPR series compatibility and rejects incompatible datasets cleanly', () => {
    const slices = buildSyntheticVolumeSlices();
    const valid = validateSeriesForMpr(slices);
    expect(valid).toEqual({
      compatible: true,
      spacingMm: [0.5, 0.5, 2.0],
      uncalibratedSpacing: false,
      sliceCount: 5,
    });

    // < 4 slices rejected
    const tooFew = validateSeriesForMpr(slices.slice(0, 3));
    expect(tooFew.compatible).toBe(false);
    if (!tooFew.compatible) expect(tooFew.reason).toContain('at least 4 slices');

    // Mixed matrix dimensions rejected
    const mixedDims = buildSyntheticVolumeSlices();
    mixedDims[2] = { meta: buildTestMeta(2, { columns: 10 }), pixels: new Int16Array(60) };
    expect(validateSeriesForMpr(mixedDims).compatible).toBe(false);

    // Mismatched orientation cosines rejected
    const mismatchedIop = buildSyntheticVolumeSlices();
    mismatchedIop[1] = {
      meta: buildTestMeta(1, { imageOrientationPatient: [1, 0, 0, 0, 0, 1] }),
      pixels: new Int16Array(48),
    };
    const iopRes = validateSeriesForMpr(mismatchedIop);
    expect(iopRes.compatible).toBe(false);
    if (!iopRes.compatible) expect(iopRes.reason).toContain('orientation');

    // RGB dataset rejected
    const rgbSlices = buildSyntheticVolumeSlices().map((s, i) => ({
      meta: buildTestMeta(i, { samplesPerPixel: 3 }),
      pixels: new Uint8Array(8 * 6 * 3),
    }));
    expect(validateSeriesForMpr(rgbSlices).compatible).toBe(false);
  });

  it('2. renders Axial, Coronal & Sagittal planes with anisotropic aspect ratios and aligned +800 HU marker', () => {
    const vol = buildMprVolumeFromSlices('doc_mpr_1', buildSyntheticVolumeSlices());
    expect(vol.dims).toEqual([8, 6, 5]);
    const wl = { windowWidth: 1000, windowCenter: 0, invert: false };

    const cursor = { x: 5, y: 2, z: 3 };
    const axial = extractMprPlaneRgba(vol, { plane: 'axial', cursor, windowLevel: wl });
    const coronal = extractMprPlaneRgba(vol, { plane: 'coronal', cursor, windowLevel: wl });
    const sagittal = extractMprPlaneRgba(vol, { plane: 'sagittal', cursor, windowLevel: wl });

    expect(axial.aspectRatio).toBeCloseTo((8 * 0.5) / (6 * 0.5), 4);
    expect(coronal.aspectRatio).toBeCloseTo((8 * 0.5) / (5 * 2.0), 4);
    expect(sagittal.aspectRatio).toBeCloseTo((6 * 0.5) / (5 * 2.0), 4);

    // Bone marker +800 HU is above window max (500) -> 255 on all 3 planes at exact coordinates
    // Axial: (col=5, row=2)
    expect(axial.rgba[(2 * 8 + 5) * 4]).toBe(255);
    // Background pixel (0,0) = 0 HU -> mid-gray (~128)
    expect(axial.rgba[0]).toBeGreaterThan(120);
    expect(axial.rgba[0]).toBeLessThan(136);

    // Coronal (cols x depth): (col=5, row=depth-1-z = 1)
    expect(coronal.width).toBe(8);
    expect(coronal.height).toBe(5);
    expect(coronal.rgba[(1 * 8 + 5) * 4]).toBe(255);

    // Sagittal (rows x depth): (col=y=2, row=depth-1-z = 1)
    expect(sagittal.width).toBe(6);
    expect(sagittal.height).toBe(5);
    expect(sagittal.rgba[(1 * 6 + 2) * 4]).toBe(255);
  });

  it('3. maps clicks across orthogonal planes back into synchronized 3D cursor and samples exact HU', () => {
    const vol = buildMprVolumeFromSlices('doc_mpr_2', buildSyntheticVolumeSlices());
    const initCursor = { x: 0, y: 0, z: 0 };

    // Click near bone marker on Axial (u = 5.5/8, v = 2.5/6)
    const afterAxial = mapPlaneClickToCursor(vol, 'axial', 5.5 / 8, 2.5 / 6, initCursor);
    expect(afterAxial).toEqual({ x: 5, y: 2, z: 0 });

    // Click near z=3 on Coronal (u = 5.5/8, v = (5 - 1 - 3 + 0.5)/5 = 1.5/5)
    const afterCoronal = mapPlaneClickToCursor(vol, 'coronal', 5.5 / 8, 1.5 / 5, afterAxial);
    expect(afterCoronal).toEqual({ x: 5, y: 2, z: 3 });
    expect(sampleMprCursorHu(vol, afterCoronal)).toBe(800);

    // Click near air pocket on Sagittal: (u = 4.5/6, v = (5 - 1 - 1 + 0.5)/5 = 3.5/5) + x=1
    const afterSag = mapPlaneClickToCursor(vol, 'sagittal', 4.5 / 6, 3.5 / 5, { x: 1, y: 0, z: 0 });
    expect(afterSag).toEqual({ x: 1, y: 4, z: 1 });
    expect(sampleMprCursorHu(vol, afterSag)).toBe(-1000);
  });

  it('4. computes exact MIP, MinIP & Avg slab projections across 6mm thickness', () => {
    const vol = buildMprVolumeFromSlices('doc_mpr_3', buildSyntheticVolumeSlices());
    // z=2 with slabThicknessMm=6 (sz=2 => halfSlab=1 => projects z=1..3, 3 slices)
    const cursor = { x: 5, y: 2, z: 2 };
    const wl = { windowWidth: 2000, windowCenter: 0, invert: false };

    const mip = extractMprPlaneRgba(vol, {
      plane: 'axial',
      cursor,
      windowLevel: wl,
      slabMode: 'mip',
      slabThicknessMm: 6,
    });
    expect(mip.slabVoxelCount).toBe(3);
    // At (5,2), max over z=1..3 is +800 HU -> (800 - (-1000))/2000 * 255 = ~230
    expect(mip.rgba[(2 * 8 + 5) * 4]).toBeGreaterThan(225);

    const minip = extractMprPlaneRgba(vol, {
      plane: 'axial',
      cursor,
      windowLevel: wl,
      slabMode: 'minip',
      slabThicknessMm: 6,
    });
    // At (1,4), min over z=1..3 is -1000 HU -> 0
    expect(minip.rgba[(4 * 8 + 1) * 4]).toBe(0);

    const avg = extractMprPlaneRgba(vol, {
      plane: 'axial',
      cursor,
      windowLevel: wl,
      slabMode: 'avg',
      slabThicknessMm: 6,
    });
    // At (5,2), avg = (0 + 0 + 800)/3 = 266.7 HU -> strictly between 0 HU (~128) and +800 HU (~230)
    const avgVal = avg.rgba[(2 * 8 + 5) * 4];
    expect(avgVal).toBeGreaterThan(150);
    expect(avgVal).toBeLessThan(175);
  });

  it('5. caches built 3D volumes per doc+series and releases cleanly on releaseMprVolume', () => {
    const slices = buildSyntheticVolumeSlices();
    const v1 = getOrBuildMprVolume('doc_cache_1', 'ser_1', slices);
    const v2 = getOrBuildMprVolume('doc_cache_1', 'ser_1', slices);
    expect(v1).toBe(v2);
    expect(getMprVolumeCacheCount()).toBeGreaterThanOrEqual(1);

    releaseMprVolume('doc_cache_1');
    const v3 = getOrBuildMprVolume('doc_cache_1', 'ser_1', slices);
    expect(v3).not.toBe(v1);
    releaseMprVolume('doc_cache_1');
    expect(getMprVolumeCacheCount()).toBe(0);
  });
});
