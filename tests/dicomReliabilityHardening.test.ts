import { describe, expect, it } from 'vitest';
import {
  DICOM_LIMITS,
  TS_DEFLATED_EXPLICIT_VR_LE,
  TS_EXPLICIT_VR_LE,
  TS_IMPLICIT_VR_LE,
  TS_JPEG_BASELINE,
  TS_JPEG_EXTENDED,
  TS_RLE_LOSSLESS,
  decodeDicomRleFrame,
  describeTransferSyntax,
  parseDicomPart10,
  scrubDicomMetadataBytes,
} from '../src/engine/dicom/dicomParser';
import {
  computeAutoWindowLevel,
  computeDicomVoiLutParams,
  renderDicomSliceToRgba,
  sampleDicomIntensityAt,
  samplePixelValueAt,
} from '../src/engine/dicom/dicomPixelPipeline';
import {
  loadDicomFilesIntoDocument,
  sortDicomSlicesInPatientSpace,
} from '../src/engine/dicom/dicomSeries';
import {
  buildMprVolumeFromSlices,
  extractMprPlaneRgba,
  mapPlaneClickToCursor,
  sampleMprCursorHu,
  sampleMprCursorValue,
  stepMprCursorAlongPlane,
  validateSeriesForMpr,
  type MprSliceInput,
} from '../src/engine/dicom/mprVolume';
import { computeDicomRoiStats } from '../src/shared/clinicalTools';
import { resolveDicomValueUnit, type DicomSliceMeta } from '../src/shared/dicomModel';

const enc = new TextEncoder();
const LONG_VRS = new Set(['OB', 'OD', 'OF', 'OL', 'OV', 'OW', 'SQ', 'UN', 'UT', 'UC', 'UR', 'UV', 'SV']);

function concatBytes(chunks: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const c of chunks) total += c.byteLength;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

function makeTag(group: number, element: number, vr: string, valBytes: Uint8Array, le = true): Uint8Array {
  const padByte = vr === 'OB' || vr === 'OW' || vr === 'OV' || vr === 'UI' ? 0x00 : 0x20;
  const evenBytes =
    valBytes.byteLength % 2 === 1 ? concatBytes([valBytes, new Uint8Array([padByte])]) : valBytes;
  if (LONG_VRS.has(vr)) {
    const hdr = new Uint8Array(12);
    const dv = new DataView(hdr.buffer);
    dv.setUint16(0, group, le);
    dv.setUint16(2, element, le);
    hdr[4] = vr.charCodeAt(0);
    hdr[5] = vr.charCodeAt(1);
    dv.setUint32(8, evenBytes.byteLength, le);
    return concatBytes([hdr, evenBytes]);
  }
  const hdr = new Uint8Array(8);
  const dv = new DataView(hdr.buffer);
  dv.setUint16(0, group, le);
  dv.setUint16(2, element, le);
  hdr[4] = vr.charCodeAt(0);
  hdr[5] = vr.charCodeAt(1);
  dv.setUint16(6, evenBytes.byteLength, le);
  return concatBytes([hdr, evenBytes]);
}

function makeSq(group: number, element: number, itemContentsList: Uint8Array[]): Uint8Array {
  const hdr = new Uint8Array(12);
  const dv = new DataView(hdr.buffer);
  dv.setUint16(0, group, true);
  dv.setUint16(2, element, true);
  hdr[4] = 'S'.charCodeAt(0);
  hdr[5] = 'Q'.charCodeAt(0);
  dv.setUint32(8, 0xffffffff, true);

  const chunks: Uint8Array[] = [hdr];
  for (const itemBody of itemContentsList) {
    const ih = new Uint8Array(8);
    const idv = new DataView(ih.buffer);
    idv.setUint16(0, 0xfffe, true);
    idv.setUint16(2, 0xe000, true);
    idv.setUint32(4, itemBody.byteLength, true);
    chunks.push(ih, itemBody);
  }
  const delim = new Uint8Array(8);
  const ddv = new DataView(delim.buffer);
  ddv.setUint16(0, 0xfffe, true);
  ddv.setUint16(2, 0xe0dd, true);
  chunks.push(delim);
  return concatBytes(chunks);
}

function us(val: number, le = true): Uint8Array {
  const b = new Uint8Array(2);
  new DataView(b.buffer).setUint16(0, val, le);
  return b;
}

function buildMetaHeader(tsUid: string): Uint8Array {
  const preamble = new Uint8Array(132);
  preamble.set(enc.encode('DICM'), 128);
  return concatBytes([preamble, makeTag(0x0002, 0x0010, 'UI', enc.encode(tsUid), true)]);
}

function makeItem(tagEl: number, payload: Uint8Array): Uint8Array {
  const hdr = new Uint8Array(8);
  const dv = new DataView(hdr.buffer);
  dv.setUint16(0, 0xfffe, true);
  dv.setUint16(2, tagEl, true);
  dv.setUint32(4, payload.byteLength, true);
  return concatBytes([hdr, payload]);
}

function encodeRle16SignedFrame(samples: number[]): Uint8Array {
  // Exact literal-run PackBits encoding of 2 segments (MSB, LSB)
  const count = samples.length;
  const msb = new Uint8Array(count);
  const lsb = new Uint8Array(count);
  for (let i = 0; i < count; i++) {
    const v = samples[i] & 0xffff;
    msb[i] = (v >> 8) & 0xff;
    lsb[i] = v & 0xff;
  }
  const packLiteral = (seg: Uint8Array) => concatBytes([new Uint8Array([seg.byteLength - 1]), seg]);
  const rleMsb = packLiteral(msb);
  const rleLsb = packLiteral(lsb);
  const hdr = new Uint8Array(64);
  const dv = new DataView(hdr.buffer);
  dv.setInt32(0, 2, true);
  dv.setInt32(4, 64, true);
  dv.setInt32(8, 64 + rleMsb.byteLength, true);
  return concatBytes([hdr, rleMsb, rleLsb]);
}

function makeSliceMeta(zIndex: number, overrides: Partial<DicomSliceMeta> = {}): DicomSliceMeta {
  return {
    sliceKey: `hard_sop_${zIndex}#0`,
    fileName: `slice_${zIndex}.dcm`,
    sopInstanceUid: `1.2.840.777.${zIndex}`,
    studyInstanceUid: '1.2.840.777',
    seriesInstanceUid: '1.2.840.777.1',
    seriesDescription: 'Hardening Series',
    studyDescription: 'Hardening Study',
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
    pixelSpacing: [0.5, 0.5],
    sliceThicknessMm: 2.0,
    imagePositionPatient: [0, 0, zIndex * 2.0],
    imageOrientationPatient: [1, 0, 0, 0, 1, 0],
    transferSyntaxUid: TS_EXPLICIT_VR_LE,
    transferSyntaxName: 'Explicit VR Little Endian',
    ...overrides,
  };
}

function makeSliceStack(
  count: number,
  rows = 6,
  cols = 8,
  overrideFn?: (i: number) => Partial<DicomSliceMeta>
): MprSliceInput[] {
  const out: MprSliceInput[] = [];
  for (let i = 0; i < count; i++) {
    const px = new Int16Array(rows * cols);
    px.fill(1024);
    const meta = makeSliceMeta(i, { rows, columns: cols, ...(overrideFn ? overrideFn(i) : {}) });
    out.push({ meta, pixels: px });
  }
  return out;
}

describe('Clinical DICOM & MPR Reliability Hardening Regression Suite', () => {
  describe('A & B. MPR Patient-Space Geometry, Orientation & Spacing Validation', () => {
    it('supports consistent Coronal and Sagittal acquisitions with exact crosshair & click round-trip', () => {
      // Coronal stack: r=[1,0,0] (+X, cols=8), c=[0,0,-1] (-Z, rows=6), n=[0,1,0] (+Y, depth=5)
      const coronalSlices = makeSliceStack(5, 6, 8, (y) => ({
        imageOrientationPatient: [1, 0, 0, 0, 0, -1],
        imagePositionPatient: [0, y * 2.0, 0],
        pixelSpacing: [0.5, 0.5],
      }));
      // Place bone +800 HU (raw 1824) at native voxel (vx=6, vy=1, vz=3)
      (coronalSlices[3].pixels as Int16Array)[1 * 8 + 6] = 1824;

      const corVol = buildMprVolumeFromSlices('cor_doc', coronalSlices);
      expect(corVol.acquisitionPlane).toBe('coronal');
      const wl = { windowWidth: 1000, windowCenter: 0, invert: false };

      const corView = extractMprPlaneRgba(corVol, {
        plane: 'coronal',
        cursor: { x: 6, y: 1, z: 3 },
        windowLevel: wl,
      });
      const axView = extractMprPlaneRgba(corVol, {
        plane: 'axial',
        cursor: { x: 6, y: 1, z: 3 },
        windowLevel: wl,
      });
      const sagView = extractMprPlaneRgba(corVol, {
        plane: 'sagittal',
        cursor: { x: 6, y: 1, z: 3 },
        windowLevel: wl,
      });

      expect(corView.width).toBe(8);
      expect(corView.height).toBe(6);
      expect(corView.rgba[(1 * 8 + 6) * 4]).toBe(255);

      // Reconstructed Axial from Coronal stack: H=X (cols=8), V=+Y (depth=5) -> (col=6, row=vz=3)
      expect(axView.width).toBe(8);
      expect(axView.height).toBe(5);
      expect(axView.rgba[(3 * 8 + 6) * 4]).toBe(255);

      // Reconstructed Sagittal from Coronal stack: H=+Y (depth=5), V=-Z (rows=6) -> (col=vz=3, row=vy=1)
      expect(sagView.width).toBe(5);
      expect(sagView.height).toBe(6);
      expect(sagView.rgba[(1 * 5 + 3) * 4]).toBe(255);

      // Click on Axial pane should change x & z, keeping y; wheel on Coronal steps z (depth)
      const afterAxClick = mapPlaneClickToCursor(corVol, 'axial', 6.5 / 8, 3.5 / 5, { x: 0, y: 1, z: 0 });
      expect(afterAxClick).toEqual({ x: 6, y: 1, z: 3 });
      expect(sampleMprCursorHu(corVol, afterAxClick)).toBe(800);
      expect(stepMprCursorAlongPlane(corVol, 'axial', afterAxClick, 1)).toEqual({ x: 6, y: 2, z: 3 });

      // Sagittal stack: r=[0,1,0] (+Y, cols=7), c=[0,0,-1] (-Z, rows=5), n=[-1,0,0] -> stack ascending along +X
      const sagSlices = makeSliceStack(4, 5, 7, (x) => ({
        imageOrientationPatient: [0, 1, 0, 0, 0, -1],
        imagePositionPatient: [x * 3.0, 0, 0],
        pixelSpacing: [0.5, 0.5],
      }));
      (sagSlices[2].pixels as Int16Array)[4 * 7 + 5] = 1824; // (vx=5, vy=4, vz=2) -> (+X=2 -> width 4, +Y=5 -> cols 7, -Z=4 -> rows 5)
      const sagVol = buildMprVolumeFromSlices('sag_doc', sagSlices);
      expect(sagVol.acquisitionPlane).toBe('sagittal');
      const sagNative = extractMprPlaneRgba(sagVol, {
        plane: 'sagittal',
        cursor: { x: 5, y: 4, z: 2 },
        windowLevel: wl,
      });
      expect(sagNative.width).toBe(7);
      expect(sagNative.height).toBe(5);
      expect(sagNative.rgba[(4 * 7 + 5) * 4]).toBe(255);

      const sagAxial = extractMprPlaneRgba(sagVol, {
        plane: 'axial',
        cursor: { x: 5, y: 4, z: 2 },
        windowLevel: wl,
      });
      expect(sagAxial.width).toBe(4);
      expect(sagAxial.height).toBe(7);
      expect(sagAxial.rgba[(5 * 4 + 2) * 4]).toBe(255);
      expect(mapPlaneClickToCursor(sagVol, 'axial', 2.5 / 4, 5.5 / 7, { x: 0, y: 4, z: 0 })).toEqual({
        x: 5,
        y: 4,
        z: 2,
      });
    });

    it('rejects opposite row/column cosines, inconsistent orientations, invalid norms, non-orthogonal vectors, and oblique planes', () => {
      // Opposite row vector [-1,0,0] on slice 2 (which Math.abs previously missed!)
      const oppRow = makeSliceStack(5, 6, 8);
      oppRow[2].meta.imageOrientationPatient = [-1, 0, 0, 0, 1, 0];
      const oppRowRes = validateSeriesForMpr(oppRow);
      expect(oppRowRes.compatible).toBe(false);
      if (!oppRowRes.compatible) expect(oppRowRes.reason).toContain('Incompatible image orientation');

      // Opposite column vector [0,-1,0] on slice 1
      const oppCol = makeSliceStack(5, 6, 8);
      oppCol[1].meta.imageOrientationPatient = [1, 0, 0, 0, -1, 0];
      expect(validateSeriesForMpr(oppCol).compatible).toBe(false);

      // Missing IOP on a middle slice
      const missingIop = makeSliceStack(4, 6, 8);
      missingIop[2].meta.imageOrientationPatient = undefined;
      expect(validateSeriesForMpr(missingIop).compatible).toBe(false);

      // Invalid norm (||r|| = 2)
      const badNorm = makeSliceStack(4, 6, 8, () => ({
        imageOrientationPatient: [2, 0, 0, 0, 1, 0],
      }));
      const badNormRes = validateSeriesForMpr(badNorm);
      expect(badNormRes.compatible).toBe(false);
      if (!badNormRes.compatible) expect(badNormRes.reason).toContain('cosine norm');

      // Non-orthogonal r · c != 0
      const nonOrtho = makeSliceStack(4, 6, 8, () => ({
        imageOrientationPatient: [1, 0, 0, 0.3, Math.sqrt(1 - 0.09), 0],
      }));
      const nonOrthoRes = validateSeriesForMpr(nonOrtho);
      expect(nonOrthoRes.compatible).toBe(false);
      if (!nonOrthoRes.compatible) expect(nonOrthoRes.reason).toContain('non-orthogonal');

      // Oblique 45-degree plane
      const s = Math.SQRT1_2;
      const oblique = makeSliceStack(4, 6, 8, (z) => ({
        imageOrientationPatient: [1, 0, 0, 0, s, s],
        imagePositionPatient: [0, -z * 2 * s, z * 2 * s],
      }));
      const obliqueRes = validateSeriesForMpr(oblique);
      expect(obliqueRes.compatible).toBe(false);
      if (!obliqueRes.compatible) expect(obliqueRes.reason).toContain('Oblique');
    });

    it('rejects duplicate positions, irregular/missing-slice spacing, non-monotonic order, gantry tilt, and missing IPP or PixelSpacing', () => {
      // Duplicate slice position
      const dup = makeSliceStack(5, 6, 8, (i) => ({
        imagePositionPatient: [0, 0, i === 2 ? 2.0 : i * 2.0],
      }));
      const dupRes = validateSeriesForMpr(dup);
      expect(dupRes.compatible).toBe(false);
      if (!dupRes.compatible) expect(dupRes.reason).toContain('Duplicate');

      // Irregular spacing (missing slice gap: 0, 2, 4, 8, 10)
      const irregular = makeSliceStack(5, 6, 8, (i) => ({
        imagePositionPatient: [0, 0, [0, 2, 4, 8, 10][i]],
      }));
      const irregRes = validateSeriesForMpr(irregular);
      expect(irregRes.compatible).toBe(false);
      if (!irregRes.compatible) expect(irregRes.reason).toContain('Irregular slice spacing');

      // Non-monotonic positions
      const nonMono = makeSliceStack(5, 6, 8, (i) => ({
        imagePositionPatient: [0, 0, [0, 4, 2, 6, 8][i]],
      }));
      expect(validateSeriesForMpr(nonMono).compatible).toBe(false);

      // Lateral gantry tilt / shear (X shifts by 2 mm per slice)
      const tilted = makeSliceStack(5, 6, 8, (i) => ({
        imagePositionPatient: [i * 2.0, 0, i * 2.0],
      }));
      const tiltRes = validateSeriesForMpr(tilted);
      expect(tiltRes.compatible).toBe(false);
      if (!tiltRes.compatible) expect(tiltRes.reason).toContain('gantry-tilted');

      // Missing IPP must NOT silently fall back to SliceThickness or SliceLocation
      const noIpp = makeSliceStack(5, 6, 8, (i) => ({
        imagePositionPatient: undefined,
        sliceThicknessMm: 2.0,
        sliceLocation: i * 2.0,
      }));
      const noIppRes = validateSeriesForMpr(noIpp);
      expect(noIppRes.compatible).toBe(false);
      if (!noIppRes.compatible) expect(noIppRes.reason).toContain('SliceThickness');

      // Missing PixelSpacing must be rejected rather than fabricated as 1.0mm
      const noPs = makeSliceStack(4, 6, 8, () => ({ pixelSpacing: undefined }));
      expect(validateSeriesForMpr(noPs).compatible).toBe(false);

      // Uniform monotonic descending Z stack should succeed with exact spacing
      const desc = makeSliceStack(4, 6, 8, (i) => ({
        imagePositionPatient: [0, 0, (3 - i) * 1.5],
      }));
      const descRes = validateSeriesForMpr(desc);
      expect(descRes).toEqual({
        compatible: true,
        spacingMm: [0.5, 0.5, 1.5],
        uncalibratedSpacing: false,
        sliceCount: 4,
      });
    });
  });

  describe('C. Pixel Value Precision, Range Preservation & Modality Unit Semantics', () => {
    it('preserves unsigned >32767, signed int16 min/max, fractional rescale slope, and large transformed values without Int16 clipping', () => {
      // Build 4-slice MR series with Uint16Array storing values 0, 32768, 45000, 65535 + fractional slope 0.5 + offset -1000
      const mrSlices: MprSliceInput[] = [];
      for (let z = 0; z < 4; z++) {
        const u16 = new Uint16Array(6 * 8);
        u16.fill(1000);
        if (z === 1) {
          u16[0] = 45000;
          u16[1] = 65535;
        }
        mrSlices.push({
          meta: makeSliceMeta(z, {
            modality: 'MR',
            pixelRepresentation: 0,
            rescaleSlope: 1,
            rescaleIntercept: 0,
            rescaleType: undefined,
          }),
          pixels: u16,
        });
      }

      const mrVol = buildMprVolumeFromSlices('mr_u16', mrSlices);
      expect(mrVol.voxels).toBeInstanceOf(Float32Array);
      expect(mrVol.valueUnit).toBe('SI');
      expect(mrVol.isHounsfield).toBe(false);
      expect(sampleMprCursorValue(mrVol, { x: 0, y: 0, z: 1 })).toEqual({
        value: 45000,
        unit: 'SI',
        isHounsfield: false,
      });
      expect(sampleMprCursorHu(mrVol, { x: 1, y: 0, z: 1 })).toBe(65535);

      // Even if a broken MR header had rescaleType='HU', MR intensity must NEVER be reported as HU
      const mislabeledMrMeta = makeSliceMeta(0, {
        modality: 'MR',
        rescaleType: 'HU',
        rescaleIntercept: 0,
      });
      expect(resolveDicomValueUnit(mislabeledMrMeta)).toEqual({ unit: 'SI', isHounsfield: false });
      const mrRoi = computeDicomRoiStats({
        kind: 'roiPolygon',
        points: [
          { x: 0, y: 0 },
          { x: 960, y: 0 },
          { x: 960, y: 540 },
          { x: 0, y: 540 },
        ],
        slideWidth: 960,
        slideHeight: 540,
        slice: { meta: mislabeledMrMeta, pixels: new Uint16Array(48).fill(48000) },
      });
      expect(mrRoi.unit).toBe('SI');
      expect(mrRoi.mean).toBe(48000);

      // Signed 16-bit min/max, fractional rescale slope, negative CT HU, and transformed >32767 preserved in Float32
      const ctSlices = makeSliceStack(4, 6, 8, (z) => ({
        modality: 'CT',
        pixelRepresentation: 1,
        rescaleSlope: 2.5,
        rescaleIntercept: -1024,
        rescaleType: 'HU',
      }));
      const s16 = ctSlices[2].pixels as Int16Array;
      s16[0] = -32768; // -> -32768 * 2.5 - 1024 = -82944
      s16[1] = 32767; // -> 32767 * 2.5 - 1024 = 80893.5
      s16[2] = 401; // -> 401 * 2.5 - 1024 = -21.5

      const ctVol = buildMprVolumeFromSlices('ct_high_range', ctSlices);
      expect(ctVol.isHounsfield).toBe(true);
      expect(ctVol.valueUnit).toBe('HU');
      expect(sampleMprCursorValue(ctVol, { x: 0, y: 0, z: 2 }).value).toBe(-82944);
      expect(sampleMprCursorValue(ctVol, { x: 1, y: 0, z: 2 }).value).toBe(80893.5);
      expect(sampleMprCursorValue(ctVol, { x: 2, y: 0, z: 2 }).value).toBe(-21.5);
      expect(samplePixelValueAt({ meta: ctSlices[2].meta, pixels: s16 }, 2, 0)).toEqual({ raw: 401, hu: -21.5, unit: 'HU' });
      expect(sampleDicomIntensityAt({ meta: ctSlices[2].meta, pixels: s16 }, 2, 0)).toEqual({
        raw: 401,
        value: -21.5,
        unit: 'HU',
        isHounsfield: true,
      });
    });

    it('decodes 8-bit signed pixel representation (Int8Array) accurately for both uncompressed and RLE frames', () => {
      const signed8Raw = new Uint8Array([0x9c, 0xff, 0x00, 0x7f]); // [-100, -1, 0, 127]
      const uncompDcm = concatBytes([
        buildMetaHeader(TS_EXPLICIT_VR_LE),
        makeTag(0x0008, 0x0018, 'UI', enc.encode('1.2.8.1')),
        makeTag(0x0008, 0x0060, 'CS', enc.encode('OT')),
        makeTag(0x0028, 0x0002, 'US', us(1)),
        makeTag(0x0028, 0x0004, 'CS', enc.encode('MONOCHROME2')),
        makeTag(0x0028, 0x0010, 'US', us(2)),
        makeTag(0x0028, 0x0011, 'US', us(2)),
        makeTag(0x0028, 0x0100, 'US', us(8)),
        makeTag(0x0028, 0x0101, 'US', us(8)),
        makeTag(0x0028, 0x0102, 'US', us(7)),
        makeTag(0x0028, 0x0103, 'US', us(1)),
        makeTag(0x7fe0, 0x0010, 'OB', signed8Raw),
      ]);
      const parsedUncomp = parseDicomPart10(uncompDcm);
      expect(parsedUncomp.frames[0].pixels).toBeInstanceOf(Int8Array);
      expect(Array.from(parsedUncomp.frames[0].pixels!)).toEqual([-100, -1, 0, 127]);

      const hdr = new Uint8Array(64);
      new DataView(hdr.buffer).setInt32(0, 1, true);
      new DataView(hdr.buffer).setInt32(4, 64, true);
      const rle8 = concatBytes([hdr, new Uint8Array([3]), signed8Raw]);
      const decodedRle8 = decodeDicomRleFrame(rle8, 2, 2, 8, 8, 1, 1);
      expect(decodedRle8).toBeInstanceOf(Int8Array);
      expect(Array.from(decodedRle8)).toEqual([-100, -1, 0, 127]);
    });
  });

  describe('D. Enhanced Multi-Frame Functional Groups Geometry', () => {
    it('extracts per-frame IPP, IOP, PixelSpacing & Rescale from Shared/Per-Frame Functional Groups into valid 3D MPR', () => {
      const numFrames = 4;
      const rows = 4;
      const cols = 4;
      const frameBytes = new Uint8Array(rows * cols * 2 * numFrames);
      const fd = new DataView(frameBytes.buffer);
      // Set raw pixel 200 on frame 2 at (col=1, row=2)
      fd.setInt16((2 * rows * cols + (2 * cols + 1)) * 2, 200, true);

      const sharedItem = concatBytes([
        makeSq(0x0020, 0x9116, [makeTag(0x0020, 0x0037, 'DS', enc.encode('1\\0\\0\\0\\1\\0'))]),
        makeSq(0x0028, 0x9110, [
          concatBytes([
            makeTag(0x0018, 0x0050, 'DS', enc.encode('2.5')),
            makeTag(0x0028, 0x0030, 'DS', enc.encode('0.75\\0.75')),
          ]),
        ]),
        makeSq(0x0028, 0x9145, [
          concatBytes([
            makeTag(0x0028, 0x1052, 'DS', enc.encode('-1024')),
            makeTag(0x0028, 0x1053, 'DS', enc.encode('1')),
            makeTag(0x0028, 0x1054, 'LO', enc.encode('HU')),
          ]),
        ]),
      ]);

      const perFrameItems = Array.from({ length: numFrames }, (_, f) =>
        makeSq(0x0020, 0x9113, [makeTag(0x0020, 0x0032, 'DS', enc.encode(`0\\0\\${f * 2.5}`))])
      );

      const enhancedDcm = concatBytes([
        buildMetaHeader(TS_EXPLICIT_VR_LE),
        makeTag(0x0008, 0x0018, 'UI', enc.encode('1.2.840.888.1')),
        makeTag(0x0008, 0x0060, 'CS', enc.encode('CT')),
        makeTag(0x0020, 0x000d, 'UI', enc.encode('1.2.840.888')),
        makeTag(0x0020, 0x000e, 'UI', enc.encode('1.2.840.888.2')),
        makeTag(0x0028, 0x0002, 'US', us(1)),
        makeTag(0x0028, 0x0004, 'CS', enc.encode('MONOCHROME2')),
        makeTag(0x0028, 0x0008, 'IS', enc.encode('4')),
        makeTag(0x0028, 0x0010, 'US', us(rows)),
        makeTag(0x0028, 0x0011, 'US', us(cols)),
        makeTag(0x0028, 0x0100, 'US', us(16)),
        makeTag(0x0028, 0x0101, 'US', us(16)),
        makeTag(0x0028, 0x0102, 'US', us(15)),
        makeTag(0x0028, 0x0103, 'US', us(1)),
        makeSq(0x5200, 0x9229, [sharedItem]),
        makeSq(0x5200, 0x9230, perFrameItems),
        makeTag(0x7fe0, 0x0010, 'OW', frameBytes),
      ]);

      const parsed = parseDicomPart10(enhancedDcm, { fileName: 'enhanced_ct.dcm' });
      expect(parsed.frames).toHaveLength(4);
      expect(parsed.frames.map((f) => f.meta.multiFrameGeometryStatus)).toEqual([
        'per-frame',
        'per-frame',
        'per-frame',
        'per-frame',
      ]);
      expect(parsed.frames.map((f) => f.meta.imagePositionPatient)).toEqual([
        [0, 0, 0],
        [0, 0, 2.5],
        [0, 0, 5],
        [0, 0, 7.5],
      ]);

      const doc = loadDicomFilesIntoDocument([{ fileName: 'enhanced_ct.dcm', bytes: enhancedDcm }]);
      expect(doc.slides).toHaveLength(4);

      const compat = validateSeriesForMpr(parsed.frames.map((f) => ({ meta: f.meta, pixels: f.pixels })));
      expect(compat).toEqual({
        compatible: true,
        spacingMm: [0.75, 0.75, 2.5],
        uncalibratedSpacing: false,
        sliceCount: 4,
      });

      const vol = buildMprVolumeFromSlices('enh_doc', parsed.frames.map((f) => ({ meta: f.meta, pixels: f.pixels })));
      expect(sampleMprCursorHu(vol, { x: 1, y: 2, z: 2 })).toBe(200 - 1024);
    });

    it('never treats multi-frame slices without Per-Frame geometry or with malformed Functional Groups as valid 3D MPR positions', () => {
      // Case 1: Multi-frame with top-level placeholder IPP & IOP but NO Per-Frame Functional Groups (5200,9230)
      const missingPf = concatBytes([
        buildMetaHeader(TS_EXPLICIT_VR_LE),
        makeTag(0x0008, 0x0018, 'UI', enc.encode('1.2.840.888.9')),
        makeTag(0x0008, 0x0060, 'CS', enc.encode('CT')),
        makeTag(0x0020, 0x0032, 'DS', enc.encode('0\\0\\0')),
        makeTag(0x0020, 0x0037, 'DS', enc.encode('1\\0\\0\\0\\1\\0')),
        makeTag(0x0028, 0x0002, 'US', us(1)),
        makeTag(0x0028, 0x0004, 'CS', enc.encode('MONOCHROME2')),
        makeTag(0x0028, 0x0008, 'IS', enc.encode('4')),
        makeTag(0x0028, 0x0010, 'US', us(2)),
        makeTag(0x0028, 0x0011, 'US', us(2)),
        makeTag(0x0028, 0x0030, 'DS', enc.encode('1\\1')),
        makeTag(0x0028, 0x0100, 'US', us(16)),
        makeTag(0x0028, 0x0101, 'US', us(16)),
        makeTag(0x0028, 0x0102, 'US', us(15)),
        makeTag(0x0028, 0x0103, 'US', us(0)),
        makeTag(0x7fe0, 0x0010, 'OW', new Uint8Array(4 * 2 * 2 * 2)),
      ]);
      const parsedMissing = parseDicomPart10(missingPf);
      expect(parsedMissing.frames).toHaveLength(4);
      expect(parsedMissing.frames[0].meta.multiFrameGeometryStatus).toBe('missing-per-frame');
      expect(parsedMissing.frames[0].meta.imagePositionPatient).toBeUndefined();
      const mprRes1 = validateSeriesForMpr(parsedMissing.frames.map((f) => ({ meta: f.meta, pixels: f.pixels })));
      expect(mprRes1.compatible).toBe(false);

      // Case 2: Malformed Per-Frame sequence (only 2 items for 4 frames)
      const malformedPf = concatBytes([
        buildMetaHeader(TS_EXPLICIT_VR_LE),
        makeTag(0x0008, 0x0018, 'UI', enc.encode('1.2.840.888.10')),
        makeTag(0x0008, 0x0060, 'CS', enc.encode('CT')),
        makeTag(0x0028, 0x0002, 'US', us(1)),
        makeTag(0x0028, 0x0004, 'CS', enc.encode('MONOCHROME2')),
        makeTag(0x0028, 0x0008, 'IS', enc.encode('4')),
        makeTag(0x0028, 0x0010, 'US', us(2)),
        makeTag(0x0028, 0x0011, 'US', us(2)),
        makeTag(0x0028, 0x0030, 'DS', enc.encode('1\\1')),
        makeTag(0x0028, 0x0100, 'US', us(16)),
        makeTag(0x0028, 0x0101, 'US', us(16)),
        makeTag(0x0028, 0x0102, 'US', us(15)),
        makeTag(0x0028, 0x0103, 'US', us(0)),
        makeSq(0x5200, 0x9230, [
          makeSq(0x0020, 0x9113, [makeTag(0x0020, 0x0032, 'DS', enc.encode('0\\0\\0'))]),
          makeSq(0x0020, 0x9113, [makeTag(0x0020, 0x0032, 'DS', enc.encode('0\\0\\2'))]),
        ]),
        makeTag(0x7fe0, 0x0010, 'OW', new Uint8Array(4 * 2 * 2 * 2)),
      ]);
      const parsedMalformed = parseDicomPart10(malformedPf);
      expect(parsedMalformed.frames[0].meta.multiFrameGeometryStatus).toBe('malformed-functional-groups');
      expect(
        validateSeriesForMpr(parsedMalformed.frames.map((f) => ({ meta: f.meta, pixels: f.pixels }))).compatible
      ).toBe(false);

      // Case 3: Per-frame orientation override where frame 2 flips row vector [-1,0,0] -> MPR must reject!
      const flippedPerFrameItems = [0, 1, 2, 3].map((f) =>
        concatBytes([
          makeSq(0x0020, 0x9113, [makeTag(0x0020, 0x0032, 'DS', enc.encode(`0\\0\\${f * 2}`))]),
          makeSq(0x0020, 0x9116, [
            makeTag(
              0x0020,
              0x0037,
              'DS',
              enc.encode(f === 2 ? '-1\\0\\0\\0\\1\\0' : '1\\0\\0\\0\\1\\0')
            ),
          ]),
        ])
      );
      const flippedPfDcm = concatBytes([
        buildMetaHeader(TS_EXPLICIT_VR_LE),
        makeTag(0x0008, 0x0018, 'UI', enc.encode('1.2.840.888.11')),
        makeTag(0x0008, 0x0060, 'CS', enc.encode('MR')),
        makeTag(0x0028, 0x0002, 'US', us(1)),
        makeTag(0x0028, 0x0004, 'CS', enc.encode('MONOCHROME2')),
        makeTag(0x0028, 0x0008, 'IS', enc.encode('4')),
        makeTag(0x0028, 0x0010, 'US', us(2)),
        makeTag(0x0028, 0x0011, 'US', us(2)),
        makeTag(0x0028, 0x0030, 'DS', enc.encode('1\\1')),
        makeTag(0x0028, 0x0100, 'US', us(16)),
        makeTag(0x0028, 0x0101, 'US', us(16)),
        makeTag(0x0028, 0x0102, 'US', us(15)),
        makeTag(0x0028, 0x0103, 'US', us(0)),
        makeSq(0x5200, 0x9230, flippedPerFrameItems),
        makeTag(0x7fe0, 0x0010, 'OW', new Uint8Array(4 * 2 * 2 * 2)),
      ]);
      const parsedFlippedPf = parseDicomPart10(flippedPfDcm);
      expect(parsedFlippedPf.frames[2].meta.imageOrientationPatient).toEqual([-1, 0, 0, 0, 1, 0]);
      expect(
        validateSeriesForMpr(parsedFlippedPf.frames.map((f) => ({ meta: f.meta, pixels: f.pixels }))).compatible
      ).toBe(false);
    });
  });

  describe('E. Encapsulated Pixel Data Framing, Offset Tables & Edge Cases', () => {
    function buildEncapsulatedInstance(opts: {
      tsUid?: string;
      numFrames: number;
      rows?: number;
      cols?: number;
      botBytes: Uint8Array;
      fragmentPayloads: Uint8Array[];
      extendedOffsets?: bigint[];
      omitDelim?: boolean;
      rawTail?: Uint8Array;
    }): Uint8Array {
      const tsUid = opts.tsUid ?? TS_RLE_LOSSLESS;
      const rows = opts.rows ?? 2;
      const cols = opts.cols ?? 2;
      const pixHdr = new Uint8Array(12);
      const pdv = new DataView(pixHdr.buffer);
      pdv.setUint16(0, 0x7fe0, true);
      pdv.setUint16(2, 0x0010, true);
      pixHdr[4] = 'O'.charCodeAt(0);
      pixHdr[5] = 'B'.charCodeAt(0);
      pdv.setUint32(8, 0xffffffff, true);

      const parts: Uint8Array[] = [
        buildMetaHeader(tsUid),
        makeTag(0x0008, 0x0018, 'UI', enc.encode('1.2.840.666.1')),
        makeTag(0x0008, 0x0060, 'CS', enc.encode('CT')),
        makeTag(0x0028, 0x0002, 'US', us(1)),
        makeTag(0x0028, 0x0004, 'CS', enc.encode('MONOCHROME2')),
        makeTag(0x0028, 0x0008, 'IS', enc.encode(String(opts.numFrames))),
        makeTag(0x0028, 0x0010, 'US', us(rows)),
        makeTag(0x0028, 0x0011, 'US', us(cols)),
        makeTag(0x0028, 0x0100, 'US', us(16)),
        makeTag(0x0028, 0x0101, 'US', us(16)),
        makeTag(0x0028, 0x0102, 'US', us(15)),
        makeTag(0x0028, 0x0103, 'US', us(1)),
      ];

      if (opts.extendedOffsets) {
        const eot = new Uint8Array(opts.extendedOffsets.length * 8);
        const edv = new DataView(eot.buffer);
        opts.extendedOffsets.forEach((off, idx) => edv.setBigUint64(idx * 8, off, true));
        parts.push(makeTag(0x7fe0, 0x0001, 'OV', eot));
      }

      parts.push(pixHdr, makeItem(0xe000, opts.botBytes));
      for (const frag of opts.fragmentPayloads) {
        parts.push(makeItem(0xe000, frag));
      }
      if (opts.rawTail) parts.push(opts.rawTail);
      if (!opts.omitDelim) parts.push(makeItem(0xe0dd, new Uint8Array(0)));
      return concatBytes(parts);
    }

    it('groups multiple fragments per frame accurately using Basic Offset Table and Extended Offset Table', () => {
      const f0 = encodeRle16SignedFrame([10, 20, -30, 40]);
      const f1 = encodeRle16SignedFrame([100, -200, 300, -400]);

      // Split each RLE frame across 2 uneven even-length fragments
      const split0A = f0.subarray(0, 64);
      const split0B = f0.subarray(64);
      const split1A = f1.subarray(0, 64);
      const split1B = f1.subarray(64);
      const frags = [split0A, split0B, split1A, split1B];

      // Frame 0 starts at fragment 0 offset 0; Frame 1 starts after (8+split0A.len) + (8+split0B.len)
      const frame1Offset = 8 + split0A.byteLength + 8 + split0B.byteLength;
      const bot = new Uint8Array(8);
      new DataView(bot.buffer).setUint32(0, 0, true);
      new DataView(bot.buffer).setUint32(4, frame1Offset, true);

      const dcmWithBot = buildEncapsulatedInstance({
        numFrames: 2,
        botBytes: bot,
        fragmentPayloads: frags,
      });
      const parsedBot = parseDicomPart10(dcmWithBot);
      expect(parsedBot.frames).toHaveLength(2);
      expect(Array.from(parsedBot.frames[0].pixels!)).toEqual([10, 20, -30, 40]);
      expect(Array.from(parsedBot.frames[1].pixels!)).toEqual([100, -200, 300, -400]);

      // Empty BOT + Extended Offset Table (7FE0,0001)
      const dcmWithEot = buildEncapsulatedInstance({
        numFrames: 2,
        botBytes: new Uint8Array(0),
        extendedOffsets: [0n, BigInt(frame1Offset)],
        fragmentPayloads: frags,
      });
      const parsedEot = parseDicomPart10(dcmWithEot);
      expect(Array.from(parsedEot.frames[0].pixels!)).toEqual([10, 20, -30, 40]);
      expect(Array.from(parsedEot.frames[1].pixels!)).toEqual([100, -200, 300, -400]);
    });

    it('groups single-frame multi-fragment JPEG Baseline & rejects ambiguous multi-fragment empty-BOT RLE without byte splitting', () => {
      // Single-frame JPEG spanning 2 fragments with empty BOT -> concatenated cleanly
      const jpegPart1 = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x02]);
      const jpegPart2 = new Uint8Array([0x11, 0x22, 0xff, 0xd9]);
      const singleJpegMultiFrag = buildEncapsulatedInstance({
        tsUid: TS_JPEG_BASELINE,
        numFrames: 1,
        botBytes: new Uint8Array(0),
        fragmentPayloads: [jpegPart1, jpegPart2],
      });
      const parsedSingleJpeg = parseDicomPart10(singleJpegMultiFrag);
      expect(parsedSingleJpeg.unsupportedCodecReason).toBeUndefined();
      expect(Array.from(parsedSingleJpeg.frames[0].encodedFrameBytes!)).toEqual([
        0xff, 0xd8, 0xff, 0xe0, 0x00, 0x02, 0x11, 0x22, 0xff, 0xd9,
      ]);

      // Multi-frame RLE with 3 fragments for 2 frames and empty BOT -> must return structured unsupportedCodecReason (NEVER equal-byte split!)
      const f0 = encodeRle16SignedFrame([1, 2, 3, 4]);
      const f1 = encodeRle16SignedFrame([5, 6, 7, 8]);
      const ambiguousRle = buildEncapsulatedInstance({
        numFrames: 2,
        botBytes: new Uint8Array(0),
        fragmentPayloads: [f0.subarray(0, 64), f0.subarray(64), f1],
      });
      const parsedAmbig = parseDicomPart10(ambiguousRle);
      expect(parsedAmbig.unsupportedCodecReason).toContain('empty Basic Offset Table');
      expect(parsedAmbig.frames[0].pixels).toBeUndefined();
    });

    it('rejects malformed BOT lengths, non-aligned offsets, wrong BOT frame counts, truncated fragments, and missing sequence delimiters', () => {
      const f0 = encodeRle16SignedFrame([1, 2, 3, 4]);
      const f1 = encodeRle16SignedFrame([5, 6, 7, 8]);

      // BOT not multiple of 4 (note odd 3 bytes + padded in tag? No, item len = 3 or odd byte length)
      expect(() =>
        parseDicomPart10(
          buildEncapsulatedInstance({
            numFrames: 2,
            botBytes: new Uint8Array([0, 0, 0]),
            fragmentPayloads: [f0, f1],
          })
        )
      ).toThrow(/Basic Offset Table/);

      // Unaligned offset (offset 4 instead of exact fragment offset 8+f0.len)
      const badBot = new Uint8Array(8);
      new DataView(badBot.buffer).setUint32(4, 4, true);
      expect(() =>
        parseDicomPart10(
          buildEncapsulatedInstance({
            numFrames: 2,
            botBytes: badBot,
            fragmentPayloads: [f0, f1],
          })
        )
      ).toThrow(/does not match any fragment item boundary/);

      // Mismatched BOT frame count (1 offset for 2 frames)
      expect(() =>
        parseDicomPart10(
          buildEncapsulatedInstance({
            numFrames: 2,
            botBytes: new Uint8Array(4),
            fragmentPayloads: [f0, f1],
          })
        )
      ).toThrow(/does not match NumberOfFrames/);

      // Missing (FFFE,E0DD) delimiter
      expect(() =>
        parseDicomPart10(
          buildEncapsulatedInstance({
            numFrames: 1,
            botBytes: new Uint8Array(0),
            fragmentPayloads: [f0],
            omitDelim: true,
          })
        )
      ).toThrow(/Sequence Delimitation Item/);

      // Truncated fragment item (header claims 5000 bytes, only 4 available)
      const fakeFragHdr = new Uint8Array(8);
      new DataView(fakeFragHdr.buffer).setUint16(0, 0xfffe, true);
      new DataView(fakeFragHdr.buffer).setUint16(2, 0xe000, true);
      new DataView(fakeFragHdr.buffer).setUint32(4, 5000, true);
      expect(() =>
        parseDicomPart10(
          buildEncapsulatedInstance({
            numFrames: 1,
            botBytes: new Uint8Array(0),
            fragmentPayloads: [],
            rawTail: concatBytes([fakeFragHdr, new Uint8Array([1, 2, 3, 4])]),
            omitDelim: true,
          })
        )
      ).toThrow(/Truncated encapsulated fragment/);
    });
  });

  describe('F & G. Parser Security Bounds, Multiplication Overflow & Unknown Transfer Syntaxes', () => {
    it('rejects unknown/empty/deflated/JPEG-Extended transfer syntaxes with structured unsupportedCodecReason instead of guessing Explicit VR LE', () => {
      const unknownTs = '1.2.999.999.999.42';
      expect(describeTransferSyntax(unknownTs).supported).toBe(false);
      expect(describeTransferSyntax('').supported).toBe(false);
      expect(describeTransferSyntax(TS_JPEG_EXTENDED).supported).toBe(false);
      expect(describeTransferSyntax(TS_DEFLATED_EXPLICIT_VR_LE).supported).toBe(false);

      const unknownDcm = concatBytes([
        buildMetaHeader(unknownTs),
        new Uint8Array([0x12, 0x34, 0x56, 0x78, 0xff, 0xff, 0x99, 0x88]),
      ]);
      const parsedUnknown = parseDicomPart10(unknownDcm, { fileName: 'proprietary.dcm' });
      expect(parsedUnknown.transferSyntaxUid).toBe(unknownTs);
      expect(parsedUnknown.unsupportedCodecReason).toContain(unknownTs);
      expect(parsedUnknown.frames[0].pixels).toBeUndefined();
      expect(() => scrubDicomMetadataBytes(unknownDcm)).toThrow(/Unsupported or unknown/);

      // Empty Transfer Syntax inside (0002,0010) must NOT fall back to Explicit VR LE
      const emptyTsDcm = concatBytes([
        buildMetaHeader(''),
        makeTag(0x0028, 0x0010, 'US', us(2)),
        makeTag(0x0028, 0x0011, 'US', us(2)),
        makeTag(0x7fe0, 0x0010, 'OW', new Uint8Array(8)),
      ]);
      const parsedEmptyTs = parseDicomPart10(emptyTsDcm);
      expect(parsedEmptyTs.unsupportedCodecReason).toContain('Unsupported or unknown');

      // JPEG Extended 12-bit (1.2.840.10008.1.2.4.51) must not claim JPEG Baseline browser support
      const jpegExtDcm = concatBytes([
        buildMetaHeader(TS_JPEG_EXTENDED),
        makeTag(0x0008, 0x0018, 'UI', enc.encode('1.2.3.51')),
        makeTag(0x7fe0, 0x0010, 'OB', new Uint8Array(0)),
      ]);
      expect(parseDicomPart10(jpegExtDcm).unsupportedCodecReason).toContain('1.2.840.10008.1.2.4.51');
    });

    it('rejects huge Rows/Columns, excessive NumberOfFrames, multiplication overflow, truncated pixels/elements, excessive fragments, and oversized MPR volumes safely', () => {
      // 1. Huge Rows/Columns (16385 > MAX_ROWS=16384 or 16384 x 16384 > MAX_PIXELS_PER_FRAME)
      const hugeDims = concatBytes([
        buildMetaHeader(TS_EXPLICIT_VR_LE),
        makeTag(0x0028, 0x0010, 'US', us(16384)),
        makeTag(0x0028, 0x0011, 'US', us(16384)),
        makeTag(0x0028, 0x0100, 'US', us(16)),
        makeTag(0x7fe0, 0x0010, 'OW', new Uint8Array(4)),
      ]);
      expect(() => parseDicomPart10(hugeDims)).toThrow(/exceeds safety limit/);

      // 2. Excessive NumberOfFrames (> MAX_FRAMES)
      const hugeFrames = concatBytes([
        buildMetaHeader(TS_EXPLICIT_VR_LE),
        makeTag(0x0028, 0x0008, 'IS', enc.encode('50000')),
        makeTag(0x0028, 0x0010, 'US', us(2)),
        makeTag(0x0028, 0x0011, 'US', us(2)),
        makeTag(0x7fe0, 0x0010, 'OW', new Uint8Array(8)),
      ]);
      expect(() => parseDicomPart10(hugeFrames)).toThrow(/NumberOfFrames/);

      // 3. Per-frame ok (4096 x 4096 x 2 bytes = 32 MB), multi-frame product overflows MAX_TOTAL_DECODED_BYTES (256 MB)
      const mulOverflow = concatBytes([
        buildMetaHeader(TS_EXPLICIT_VR_LE),
        makeTag(0x0028, 0x0008, 'IS', enc.encode('16')),
        makeTag(0x0028, 0x0010, 'US', us(4096)),
        makeTag(0x0028, 0x0011, 'US', us(4096)),
        makeTag(0x0028, 0x0100, 'US', us(16)),
        makeTag(0x7fe0, 0x0010, 'OW', new Uint8Array(8)),
      ]);
      expect(() => parseDicomPart10(mulOverflow)).toThrow(/exceeds safety limit/);

      // 4. Truncated uncompressed pixel data (declares 4x4 16-bit = 32B, gives 8B)
      const truncPixels = concatBytes([
        buildMetaHeader(TS_EXPLICIT_VR_LE),
        makeTag(0x0028, 0x0010, 'US', us(4)),
        makeTag(0x0028, 0x0011, 'US', us(4)),
        makeTag(0x0028, 0x0100, 'US', us(16)),
        makeTag(0x7fe0, 0x0010, 'OW', new Uint8Array(8)),
      ]);
      expect(() => parseDicomPart10(truncPixels)).toThrow(/Truncated uncompressed DICOM Pixel Data/);

      // 5. Invalid element length exceeding file bounds
      const badLenHdr = new Uint8Array(8);
      const bdv = new DataView(badLenHdr.buffer);
      bdv.setUint16(0, 0x0008, true);
      bdv.setUint16(2, 0x1030, true);
      badLenHdr[4] = 'L'.charCodeAt(0);
      badLenHdr[5] = 'O'.charCodeAt(0);
      bdv.setUint16(6, 40000, true);
      expect(() => parseDicomPart10(concatBytes([buildMetaHeader(TS_EXPLICIT_VR_LE), badLenHdr]))).toThrow(
        /Truncated DICOM element/
      );

      // 6. Excessive fragment count (> MAX_ENCAPSULATED_FRAGMENTS = 65536)
      const fragCount = DICOM_LIMITS.MAX_ENCAPSULATED_FRAGMENTS + 2;
      const fragItem = makeItem(0xe000, new Uint8Array(0)); // 8 bytes per empty fragment
      const manyFrags = new Uint8Array(fragCount * 8);
      for (let i = 0; i < fragCount; i++) manyFrags.set(fragItem, i * 8);
      const pixHdr = new Uint8Array(12);
      const pdv = new DataView(pixHdr.buffer);
      pdv.setUint16(0, 0x7fe0, true);
      pdv.setUint16(2, 0x0010, true);
      pixHdr[4] = 'O'.charCodeAt(0);
      pixHdr[5] = 'B'.charCodeAt(0);
      pdv.setUint32(8, 0xffffffff, true);
      const delim = makeItem(0xe0dd, new Uint8Array(0));
      const excessFragsDcm = concatBytes([
        buildMetaHeader(TS_RLE_LOSSLESS),
        makeTag(0x0028, 0x0010, 'US', us(2)),
        makeTag(0x0028, 0x0011, 'US', us(2)),
        makeTag(0x0028, 0x0100, 'US', us(8)),
        pixHdr,
        makeItem(0xe000, new Uint8Array(0)),
        manyFrags,
        delim,
      ]);
      expect(() => parseDicomPart10(excessFragsDcm)).toThrow(/fragment count exceeds limit/);

      // 7. Invalid RLE offsets & truncated RLE stream
      const badRle = new Uint8Array(72);
      new DataView(badRle.buffer).setInt32(0, 2, true);
      new DataView(badRle.buffer).setInt32(4, 10, true); // < 64 invalid offset
      new DataView(badRle.buffer).setInt32(8, 68, true);
      expect(() => decodeDicomRleFrame(badRle, 2, 2, 16, 16, 0, 1)).toThrow(/Invalid DICOM RLE segment offset/);

      const truncRleHdr = new Uint8Array(64);
      new DataView(truncRleHdr.buffer).setInt32(0, 1, true);
      new DataView(truncRleHdr.buffer).setInt32(4, 64, true);
      const truncRle = concatBytes([truncRleHdr, new Uint8Array([3, 10, 20])]); // claims 4 literal bytes, only 2 present
      expect(() => decodeDicomRleFrame(truncRle, 2, 2, 8, 8, 0, 1)).toThrow(/Truncated DICOM RLE/);

      // 8. Implicit VR LE invalid BitsAllocated
      const badBits = concatBytes([
        buildMetaHeader(TS_IMPLICIT_VR_LE),
        concatBytes([
          (() => {
            const b = new Uint8Array(10);
            const dv = new DataView(b.buffer);
            dv.setUint16(0, 0x0028, true);
            dv.setUint16(2, 0x0010, true);
            dv.setUint32(4, 2, true);
            dv.setUint16(8, 2, true);
            return b;
          })(),
          (() => {
            const b = new Uint8Array(10);
            const dv = new DataView(b.buffer);
            dv.setUint16(0, 0x0028, true);
            dv.setUint16(2, 0x0011, true);
            dv.setUint32(4, 2, true);
            dv.setUint16(8, 2, true);
            return b;
          })(),
          (() => {
            const b = new Uint8Array(10);
            const dv = new DataView(b.buffer);
            dv.setUint16(0, 0x0028, true);
            dv.setUint16(2, 0x0100, true);
            dv.setUint32(4, 2, true);
            dv.setUint16(8, 32, true);
            return b;
          })(),
        ]),
      ]);
      expect(() => parseDicomPart10(badBits)).toThrow(/BitsAllocated/);

      // 9. Excessive MPR volume metadata rejected before allocation, and renderDicomSliceToRgba rejects absurd dimensions
      const sharedTinyPx = new Int16Array(4);
      const oversizeMpr: MprSliceInput[] = Array.from({ length: 10 }, (_, i) => ({
        meta: makeSliceMeta(i, { rows: 8192, columns: 8192 }),
        pixels: { length: 8192 * 8192 } as unknown as Int16Array,
      }));
      expect(validateSeriesForMpr(oversizeMpr).compatible).toBe(false);
      expect(() =>
        renderDicomSliceToRgba({ meta: makeSliceMeta(0, { rows: 10000, columns: 10000 }), pixels: sharedTinyPx })
      ).toThrow(/Invalid DICOM render dimensions/);
    });
  });

  describe('Phase 5 Independent Audit Remediations (H1-H3, M1-M5, L1-L4)', () => {
    it('[H1] preserves narrow/fractional WindowWidth (e.g. ADC 0.003 and 1.001) identically in 2D and 3D MPR LUTs without 1/(ww-1) collapse', () => {
      const adcSlices: MprSliceInput[] = [];
      for (let z = 0; z < 4; z++) {
        const px = new Uint16Array(6 * 8).fill(1);
        px[0] = 0;
        px[1] = 3; // rescaled 0.000 .. 0.003
        adcSlices.push({
          meta: makeSliceMeta(z, {
            modality: 'MR',
            pixelRepresentation: 0,
            rescaleSlope: 0.001,
            rescaleIntercept: 0,
            rescaleType: 'mm2/s',
            defaultWindowCenter: undefined,
            defaultWindowWidth: undefined,
          }),
          pixels: px,
        });
      }

      const pxFrame = adcSlices[0].pixels as Uint16Array;
      const autoWl = computeAutoWindowLevel(pxFrame, adcSlices[0].meta);
      expect(autoWl.windowWidth).toBeCloseTo(0.003, 6);
      expect(autoWl.windowCenter).toBeCloseTo(0.0015, 6);

      const rgba2d = renderDicomSliceToRgba({ meta: adcSlices[0].meta, pixels: pxFrame }, autoWl);
      expect(rgba2d[0]).toBe(0);
      expect(rgba2d[4]).toBe(255);

      const adcVol = buildMprVolumeFromSlices('adc_frac', adcSlices);
      const axialMpr = extractMprPlaneRgba(adcVol, {
        plane: 'axial',
        cursor: { x: 0, y: 0, z: 0 },
        windowLevel: autoWl,
      });
      expect(axialMpr.rgba[0]).toBe(0);
      expect(axialMpr.rgba[4]).toBe(255);

      // Verify ww = 1.001 does not suffer 1 / (ww - 1) = 1000x step singularity
      const narrowLut = computeDicomVoiLutParams(1.001, 0.5, false);
      expect(narrowLut.invDenom).toBeCloseTo(255 / 1.001, 2);
      const midPixel = Math.round((0.5 - narrowLut.halfLow) * narrowLut.invDenom);
      expect(midPixel).toBeGreaterThanOrEqual(127);
      expect(midPixel).toBeLessThanOrEqual(128);
    });

    it('[H2 & M3] preserves defaultWindowCenter = 0 across Functional Groups and reads single-frame (5200,9230)[0]', () => {
      // Multi-frame with WindowCenter = 0 in Per-Frame VOI LUT sequence
      const perFrame0 = Array.from({ length: 4 }, (_, f) =>
        concatBytes([
          makeSq(0x0020, 0x9113, [makeTag(0x0020, 0x0032, 'DS', enc.encode(`0\\0\\${f * 2}`))]),
          makeSq(0x0028, 0x9132, [
            concatBytes([
              makeTag(0x0028, 0x1050, 'DS', enc.encode('0')),
              makeTag(0x0028, 0x1051, 'DS', enc.encode('1000')),
            ]),
          ]),
        ])
      );
      const enhZeroWc = concatBytes([
        buildMetaHeader(TS_EXPLICIT_VR_LE),
        makeTag(0x0008, 0x0018, 'UI', enc.encode('1.2.840.888.20')),
        makeTag(0x0008, 0x0060, 'CS', enc.encode('CT')),
        makeTag(0x0028, 0x0002, 'US', us(1)),
        makeTag(0x0028, 0x0004, 'CS', enc.encode('MONOCHROME2')),
        makeTag(0x0028, 0x0008, 'IS', enc.encode('+4')), // [L4] also verifies leading '+' IS syntax
        makeTag(0x0028, 0x0010, 'US', us(2)),
        makeTag(0x0028, 0x0011, 'US', us(2)),
        makeTag(0x0028, 0x0100, 'US', us(16)),
        makeTag(0x0028, 0x0101, 'US', us(16)),
        makeTag(0x0028, 0x0102, 'US', us(15)),
        makeTag(0x0028, 0x0103, 'US', us(1)),
        makeSq(0x5200, 0x9230, perFrame0),
        makeTag(0x7fe0, 0x0010, 'OW', new Uint8Array(4 * 2 * 2 * 2)),
      ]);
      const parsedMf = parseDicomPart10(enhZeroWc);
      expect(parsedMf.frames[0].meta.defaultWindowCenter).toBe(0);
      expect(parsedMf.frames[0].meta.defaultWindowWidth).toBe(1000);

      // Single-frame Enhanced DICOM with geometry only in (5200,9230)[0]
      const singleEnh = concatBytes([
        buildMetaHeader(TS_EXPLICIT_VR_LE),
        makeTag(0x0008, 0x0018, 'UI', enc.encode('1.2.840.888.21')),
        makeTag(0x0008, 0x0060, 'CS', enc.encode('MR')),
        makeTag(0x0028, 0x0002, 'US', us(1)),
        makeTag(0x0028, 0x0004, 'CS', enc.encode('MONOCHROME2')),
        makeTag(0x0028, 0x0008, 'IS', enc.encode('1')),
        makeTag(0x0028, 0x0010, 'US', us(2)),
        makeTag(0x0028, 0x0011, 'US', us(2)),
        makeTag(0x0028, 0x0100, 'US', us(16)),
        makeTag(0x0028, 0x0101, 'US', us(16)),
        makeTag(0x0028, 0x0102, 'US', us(15)),
        makeTag(0x0028, 0x0103, 'US', us(0)),
        makeSq(0x5200, 0x9230, [
          concatBytes([
            makeSq(0x0020, 0x9113, [makeTag(0x0020, 0x0032, 'DS', enc.encode('1\\2\\15'))]),
            makeSq(0x0020, 0x9116, [makeTag(0x0020, 0x0037, 'DS', enc.encode('1\\0\\0\\0\\1\\0'))]),
            makeSq(0x0028, 0x9132, [makeTag(0x0028, 0x1050, 'DS', enc.encode('0'))]),
          ]),
        ]),
        makeTag(0x7fe0, 0x0010, 'OW', new Uint8Array(8)),
      ]);
      const parsedSf = parseDicomPart10(singleEnh);
      expect(parsedSf.frames[0].meta.imagePositionPatient).toEqual([1, 2, 15]);
      expect(parsedSf.frames[0].meta.imageOrientationPatient).toEqual([1, 0, 0, 0, 1, 0]);
      expect(parsedSf.frames[0].meta.defaultWindowCenter).toBe(0);
    });

    it('[H3] rejects 20-degree AC-PC angulated oblique stacks rather than silently constructing sheared MPR grids', () => {
      const cos20 = Math.cos((20 * Math.PI) / 180); // ~0.9397 (>= 0.9, < 0.996)
      const sin20 = Math.sin((20 * Math.PI) / 180); // ~0.3420
      const tiltedBrain = makeSliceStack(4, 6, 8, (z) => ({
        modality: 'MR',
        imageOrientationPatient: [1, 0, 0, 0, cos20, sin20],
        imagePositionPatient: [0, -z * 3 * sin20, z * 3 * cos20],
        pixelSpacing: [1, 1],
      }));
      const res = validateSeriesForMpr(tiltedBrain);
      expect(res.compatible).toBe(false);
      if (!res.compatible) expect(res.reason).toContain('Oblique');
    });

    it('[M1] preserves comparator transitivity on mixed-IPP series, keeps multi-frame instances contiguous, and resists first-slice flip bias', () => {
      const mixed = [
        { meta: makeSliceMeta(0, { fileName: 'b.dcm', sopInstanceUid: 'sopB', instanceNumber: 1, imagePositionPatient: [0, 0, 30] }) },
        { meta: makeSliceMeta(1, { fileName: 'no_ipp.dcm', sopInstanceUid: 'sopX', instanceNumber: 2, imagePositionPatient: undefined }) },
        { meta: makeSliceMeta(2, { fileName: 'a.dcm', sopInstanceUid: 'sopA', instanceNumber: 3, imagePositionPatient: [0, 0, 10] }) },
      ];
      // Regardless of input permutation, valid IPP slices (10, 30) sort ahead of missing-IPP slice
      const sorted = sortDicomSlicesInPatientSpace(mixed);
      expect(sorted.map((s) => s.meta.sopInstanceUid)).toEqual(['sopA', 'sopB', 'sopX']);

      // Two distinct 2-frame instances without IPP and identical instanceNumber must NOT interleave (#0/#0/#1/#1)
      const twoCines = [
        { meta: makeSliceMeta(0, { sopInstanceUid: 'cineB', fileName: 'cineB.dcm', instanceNumber: 1, frameIndex: 0, imagePositionPatient: undefined }) },
        { meta: makeSliceMeta(1, { sopInstanceUid: 'cineA', fileName: 'cineA.dcm', instanceNumber: 1, frameIndex: 0, imagePositionPatient: undefined }) },
        { meta: makeSliceMeta(2, { sopInstanceUid: 'cineB', fileName: 'cineB.dcm', instanceNumber: 1, frameIndex: 1, imagePositionPatient: undefined }) },
        { meta: makeSliceMeta(3, { sopInstanceUid: 'cineA', fileName: 'cineA.dcm', instanceNumber: 1, frameIndex: 1, imagePositionPatient: undefined }) },
      ];
      const sortedCines = sortDicomSlicesInPatientSpace(twoCines);
      expect(sortedCines.map((s) => `${s.meta.sopInstanceUid}#${s.meta.frameIndex}`)).toEqual([
        'cineA#0',
        'cineA#1',
        'cineB#0',
        'cineB#1',
      ]);

      // Majority IOP voting prevents single flipped slice at index 0 from inverting stack order
      const flipFirst = [
        { meta: makeSliceMeta(0, { sopInstanceUid: 's2', imagePositionPatient: [0, 0, 20], imageOrientationPatient: [-1, 0, 0, 0, 1, 0] }) },
        { meta: makeSliceMeta(1, { sopInstanceUid: 's0', imagePositionPatient: [0, 0, 0], imageOrientationPatient: [1, 0, 0, 0, 1, 0] }) },
        { meta: makeSliceMeta(2, { sopInstanceUid: 's1', imagePositionPatient: [0, 0, 10], imageOrientationPatient: [1, 0, 0, 0, 1, 0] }) },
        { meta: makeSliceMeta(3, { sopInstanceUid: 's3', imagePositionPatient: [0, 0, 30], imageOrientationPatient: [1, 0, 0, 0, 1, 0] }) },
      ];
      expect(sortDicomSlicesInPatientSpace(flipFirst).map((s) => s.meta.sopInstanceUid)).toEqual([
        's0',
        's1',
        's2',
        's3',
      ]);
    });

    it('[M4 & M5 & L1 & L2] rejects 16-bit 3-channel RGB, applies RLE highBit shift, rejects non-zero E0DD & empty DS, and guards short unknown-TS tails', () => {
      // [M4] Reject 16-bit 3-channel RGB
      const rgb16 = concatBytes([
        buildMetaHeader(TS_EXPLICIT_VR_LE),
        makeTag(0x0028, 0x0002, 'US', us(3)),
        makeTag(0x0028, 0x0004, 'CS', enc.encode('RGB')),
        makeTag(0x0028, 0x0010, 'US', us(2)),
        makeTag(0x0028, 0x0011, 'US', us(2)),
        makeTag(0x0028, 0x0100, 'US', us(16)),
        makeTag(0x7fe0, 0x0010, 'OW', new Uint8Array(2 * 2 * 3 * 2)),
      ]);
      expect(() => parseDicomPart10(rgb16)).toThrow(/16-bit 3-channel RGB/);

      // [M4] RLE 12-bit left-justified (BitsAllocated=16, BitsStored=12, HighBit=15 -> shift=4): raw 0x1000 >> 4 = 0x0100 = 256
      const rleLeftJustified = encodeRle16SignedFrame([0x1000, 0x2000, 0xf000, 0x0010]);
      const decodedRle12 = decodeDicomRleFrame(rleLeftJustified, 2, 2, 16, 12, 1, 1, 15);
      expect(Array.from(decodedRle12)).toEqual([256, 512, -256, 1]);

      // [M5] Non-zero length on Sequence Delimitation Item (FFFE,E0DD) must fail closed
      const badDelim = new Uint8Array(8);
      new DataView(badDelim.buffer).setUint16(0, 0xfffe, true);
      new DataView(badDelim.buffer).setUint16(2, 0xe0dd, true);
      new DataView(badDelim.buffer).setUint32(4, 4, true); // invalid non-zero length
      const f0 = encodeRle16SignedFrame([1, 2, 3, 4]);
      const pixHdr = new Uint8Array(12);
      const pdv = new DataView(pixHdr.buffer);
      pdv.setUint16(0, 0x7fe0, true);
      pdv.setUint16(2, 0x0010, true);
      pixHdr[4] = 'O'.charCodeAt(0);
      pixHdr[5] = 'B'.charCodeAt(0);
      pdv.setUint32(8, 0xffffffff, true);
      const nonZeroDelimDcm = concatBytes([
        buildMetaHeader(TS_RLE_LOSSLESS),
        makeTag(0x0028, 0x0002, 'US', us(1)),
        makeTag(0x0028, 0x0004, 'CS', enc.encode('MONOCHROME2')),
        makeTag(0x0028, 0x0010, 'US', us(2)),
        makeTag(0x0028, 0x0011, 'US', us(2)),
        makeTag(0x0028, 0x0100, 'US', us(16)),
        makeTag(0x0028, 0x0101, 'US', us(16)),
        makeTag(0x0028, 0x0102, 'US', us(15)),
        makeTag(0x0028, 0x0103, 'US', us(1)),
        pixHdr,
        makeItem(0xe000, new Uint8Array(0)),
        makeItem(0xe000, f0),
        badDelim,
      ]);
      expect(() => parseDicomPart10(nonZeroDelimDcm)).toThrow(/non-zero length on Sequence Delimitation Item/);

      // [L1] < 8 bytes trailing after Group 0002 unknown TS must still reject in scrubDicomMetadataBytes
      const shortUnknownTail = concatBytes([buildMetaHeader('1.2.999.77.88'), new Uint8Array([1, 2, 3, 4])]);
      expect(() => scrubDicomMetadataBytes(shortUnknownTail)).toThrow(/Unsupported or unknown/);

      // [L2] Empty DS component "0\\10" ("0\\\\10") must NOT turn empty slot into 0 for IPP
      const malformedDsIpp = concatBytes([
        buildMetaHeader(TS_EXPLICIT_VR_LE),
        makeTag(0x0008, 0x0018, 'UI', enc.encode('1.2.840.111')),
        makeTag(0x0020, 0x0032, 'DS', enc.encode('0\\\\10')),
        makeTag(0x0028, 0x0010, 'US', us(2)),
        makeTag(0x0028, 0x0011, 'US', us(2)),
        makeTag(0x7fe0, 0x0010, 'OW', new Uint8Array(8)),
      ]);
      expect(parseDicomPart10(malformedDsIpp).frames[0].meta.imagePositionPatient).toBeUndefined();
    });

    it('[QA Phase 8] treats RescaleType="US" as Unspecified and supports 267-slice 512x512 MPR bounds within 512 MiB cap', () => {
      expect(resolveDicomValueUnit({ modality: 'CT', rescaleType: 'US', samplesPerPixel: 1 })).toEqual({
        unit: 'HU',
        isHounsfield: true,
      });
      expect(resolveDicomValueUnit({ modality: 'MR', rescaleType: 'US', samplesPerPixel: 1 })).toEqual({
        unit: 'SI',
        isHounsfield: false,
      });
      expect(resolveDicomValueUnit({ modality: 'MR', rescaleType: 'normalized', samplesPerPixel: 1 })).toEqual({
        unit: 'normalized',
        isHounsfield: false,
      });

      const sharedTinyPx = new Int16Array(4);
      const clinical267: MprSliceInput[] = Array.from({ length: 267 }, (_, i) => ({
        meta: makeSliceMeta(i, {
          rows: 512,
          columns: 512,
          pixelSpacing: [0.8, 0.8],
          imageOrientationPatient: [1, 0, 0, 0, 1, 0],
          imagePositionPatient: [0, 0, i * 3.27],
        }),
        pixels: { length: 512 * 512 } as unknown as Int16Array,
      }));
      expect(validateSeriesForMpr(clinical267).compatible).toBe(true);
    });
  });
});
