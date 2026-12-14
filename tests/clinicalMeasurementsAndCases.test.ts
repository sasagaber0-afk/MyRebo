import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  AnnotationStore,
  DEFAULT_ANNOTATION_SETTINGS,
  createAnnotationItem,
} from '../src/engine/annotations/annotationEngine';
import { createBlankDocument } from '../src/engine/document/documentFactory';
import {
  computeCobbAngleDeg,
  computeDicomRoiStats,
  computeEllipseAreaPt2,
  computePolygonAreaPt2,
  createDefaultTeachingCase,
  findNearestSlideByPatientZ,
  formatClinicalArea,
} from '../src/shared/clinicalTools';
import type { DicomSliceMeta } from '../src/shared/dicomModel';
import type { SlideModel } from '../src/shared/documentModel';
import {
  migrateTeachingSession,
  remapSessionAnnotationsToDocument,
  serializeTeachingSession,
} from '../src/shared/teachingSession';

function makeSliceMeta(overrides: Partial<DicomSliceMeta> = {}): DicomSliceMeta {
  return {
    sliceKey: 'sop#0',
    fileName: 'ct.dcm',
    sopInstanceUid: '1.2.3.4',
    studyInstanceUid: '1.2.3',
    seriesInstanceUid: '1.2.3.10',
    seriesDescription: 'CT Chest',
    studyDescription: 'Chest',
    seriesNumber: 1,
    instanceNumber: 1,
    frameIndex: 0,
    totalFramesInInstance: 1,
    modality: 'CT',
    rows: 10,
    columns: 10,
    samplesPerPixel: 1,
    photometricInterpretation: 'MONOCHROME2',
    bitsAllocated: 16,
    bitsStored: 16,
    highBit: 15,
    pixelRepresentation: 1,
    rescaleIntercept: -1024,
    rescaleSlope: 1,
    rescaleType: 'HU',
    transferSyntaxUid: '1.2.840.10008.1.2.1',
    transferSyntaxName: 'Explicit VR Little Endian',
    ...overrides,
  };
}

describe('Phase 8 — Clinical Measurements, Cross-Doc/2x2 Compare & Teaching Cases', () => {
  it('1. computes 4-point Cobb angles cleanly across 0°, 90°, 45°, and reversed endplate directions', () => {
    // Parallel horizontal segments -> 0°
    expect(
      computeCobbAngleDeg(
        { x: 100, y: 100 },
        { x: 200, y: 100 },
        { x: 100, y: 250 },
        { x: 200, y: 250 }
      )
    ).toBe(0);

    // Orthogonal segments -> 90°
    expect(
      computeCobbAngleDeg(
        { x: 100, y: 100 },
        { x: 200, y: 100 },
        { x: 150, y: 150 },
        { x: 150, y: 250 }
      )
    ).toBe(90);

    // Oblique 45° segments -> 45°, direction-invariant if endplate 2 is reversed!
    expect(
      computeCobbAngleDeg(
        { x: 100, y: 100 },
        { x: 200, y: 100 },
        { x: 100, y: 200 },
        { x: 200, y: 300 }
      )
    ).toBe(45);

    expect(
      computeCobbAngleDeg(
        { x: 100, y: 100 },
        { x: 200, y: 100 },
        { x: 200, y: 300 },
        { x: 100, y: 200 }
      )
    ).toBe(45);
  });

  it('2. computes Ellipse & Polygon ROI physical areas and exact DICOM HU statistics', () => {
    const elArea = computeEllipseAreaPt2({ x: 0, y: 0 }, { x: 200, y: 100 });
    expect(elArea).toBeCloseTo(Math.PI * 100 * 50, 4);

    const polyArea = computePolygonAreaPt2([
      { x: 100, y: 100 },
      { x: 300, y: 100 },
      { x: 300, y: 200 },
      { x: 100, y: 200 },
    ]);
    expect(polyArea).toBeCloseTo(20000, 4);

    expect(formatClinicalArea(100, 0.5)).toBe('25.0 mm²');
    expect(formatClinicalArea(1000, 0.5)).toBe('2.50 cm²');
    expect(formatClinicalArea(100, null)).toBe('100 pt²');

    // Synthetic 10x10 CT slice (1000x1000 slide): slope=1, intercept=-1024
    // Paint center 4x4 pixels (cols 3..6, rows 3..6) with raw 1064 & 1104 -> HU +40 and +80
    const pixels = new Int16Array(100);
    for (let r = 3; r <= 6; r++) {
      for (let c = 3; c <= 6; c++) {
        pixels[r * 10 + c] = (r + c) % 2 === 0 ? 1064 : 1104;
      }
    }
    const meta = makeSliceMeta({ rows: 10, columns: 10, rescaleIntercept: -1024, rescaleSlope: 1 });
    const polyStats = computeDicomRoiStats({
      kind: 'roiPolygon',
      points: [
        { x: 300, y: 300 },
        { x: 700, y: 300 },
        { x: 700, y: 700 },
        { x: 300, y: 700 },
      ],
      slideWidth: 1000,
      slideHeight: 1000,
      mmPerPt: 0.5,
      slice: { meta, pixels },
    });

    expect(polyStats.areaMm2).toBeCloseTo(40000, 2);
    expect(polyStats.sampleCount).toBe(16);
    expect(polyStats.min).toBe(40);
    expect(polyStats.max).toBe(80);
    expect(polyStats.mean).toBe(60);
    expect(polyStats.stdDev).toBe(20);
    expect(polyStats.unit).toBe('HU');

    const ellipseStats = computeDicomRoiStats({
      kind: 'roiEllipse',
      points: [
        { x: 250, y: 250 },
        { x: 750, y: 750 },
      ],
      slideWidth: 1000,
      slideHeight: 1000,
      mmPerPt: 0.5,
      slice: { meta, pixels },
    });
    expect(ellipseStats.sampleCount).toBeGreaterThan(8);
    expect(ellipseStats.unit).toBe('HU');
  });

  it('3. matches nearest anatomical slide across series with different slice spacing & oblique IOP', () => {
    // 45° tilted coronal-oblique plane normal (0, 1/sqrt(2), 1/sqrt(2))
    const iop: [number, number, number, number, number, number] = [
      1,
      0,
      0,
      0,
      Math.SQRT1_2,
      -Math.SQRT1_2,
    ];
    // Cross(row, col) = (0, 1/sqrt(2), 1/sqrt(2))
    const targetSlide: Pick<SlideModel, 'dicomMeta'> = {
      dicomMeta: makeSliceMeta({
        imagePositionPatient: [0, 10 * Math.SQRT1_2, 10 * Math.SQRT1_2], // normal projection = 10mm
        imageOrientationPatient: iop,
      }),
    };
    const candidates: Array<Pick<SlideModel, 'dicomMeta'>> = [
      { dicomMeta: makeSliceMeta({ imagePositionPatient: [0, 0, 0], imageOrientationPatient: iop }) },
      { dicomMeta: makeSliceMeta({ imagePositionPatient: [0, 6 * Math.SQRT1_2, 6 * Math.SQRT1_2], imageOrientationPatient: iop }) },
      { dicomMeta: makeSliceMeta({ imagePositionPatient: [0, 11 * Math.SQRT1_2, 11 * Math.SQRT1_2], imageOrientationPatient: iop }) },
      { dicomMeta: makeSliceMeta({ imagePositionPatient: [0, 20 * Math.SQRT1_2, 20 * Math.SQRT1_2], imageOrientationPatient: iop }) },
    ];

    expect(findNearestSlideByPatientZ(targetSlide, candidates)).toBe(2);
    expect(findNearestSlideByPatientZ({ dicomMeta: undefined }, candidates)).toBe(-1);
  });

  it('4. round-trips .sfsession v1 with calibrationsBySlide, teachingCase snapshots, and Cobb/ROI annotations', () => {
    const doc = createBlankDocument('PE Case Deck');
    const slideId = doc.slides[0].id;

    const cobb = createAnnotationItem(slideId, 'cobbAngle', { ...DEFAULT_ANNOTATION_SETTINGS, activeLayerId: 'pathology' }, [
      { x: 100, y: 100 },
      { x: 250, y: 120 },
      { x: 100, y: 300 },
      { x: 250, y: 220 },
    ]);
    const roi = createAnnotationItem(
      slideId,
      'roiEllipse',
      { ...DEFAULT_ANNOTATION_SETTINGS, mmPerPt: 0.42 },
      [
        { x: 300, y: 200 },
        { x: 400, y: 280 },
      ],
      undefined,
      {
        roiStats: {
          areaPt2: 6283.2,
          areaMm2: 1108.4,
          sampleCount: 412,
          mean: 52.4,
          stdDev: 14.1,
          min: 12,
          max: 96,
          unit: 'HU',
        },
      }
    );

    const teachingCase = {
      ...createDefaultTeachingCase('Acute PE CTPA'),
      clinicalVignette: '56M sudden pleuritic chest pain',
      findings: 'Saddle embolus at bifurcation; RV/LV ratio 1.3',
      differentialDiagnosis: ['Acute PE', 'Aortic Dissection'],
      finalDiagnosis: 'Massive Bilateral Pulmonary Embolism',
      teachingPearls: 'Check RV bowing & reflux into IVC',
      activeStage: 'diagnosis' as const,
      snapshots: [
        {
          id: 'snap_1',
          label: 'Saddle Bifurcation',
          slideIndex: 0,
          windowLevel: { windowWidth: 600, windowCenter: 150, presetId: 'angio' },
          createdAt: 1000,
        },
      ],
    };

    const json = serializeTeachingSession({
      doc,
      activeSlideIndex: 0,
      calibrationsBySlide: { [slideId]: 0.42 },
      teachingCase,
      mmPerPt: 0.42,
      annotationsBySlide: { [slideId]: [cobb, roi] },
      savedAt: 5000,
    });

    const parsed = migrateTeachingSession(JSON.parse(json));
    expect(parsed.session.calibrationsBySlide?.[slideId]).toBe(0.42);
    expect(parsed.session.teachingCase?.title).toBe('Acute PE CTPA');
    expect(parsed.session.teachingCase?.differentialDiagnosis).toEqual(['Acute PE', 'Aortic Dissection']);
    expect(parsed.session.teachingCase?.snapshots[0].windowLevel?.presetId).toBe('angio');
    expect(parsed.session.annotationsBySlide[slideId]).toHaveLength(2);
    expect(parsed.session.annotationsBySlide[slideId][1].roiStats?.mean).toBe(52.4);

    // Cross-restart remapping onto reopened doc with fresh slide IDs preserves calibrations & ROI stats
    const reopened = createBlankDocument('PE Case Deck Reopened');
    const remapped = remapSessionAnnotationsToDocument(parsed.session, reopened);
    const newSlideId = reopened.slides[0].id;
    expect(remapped.calibrationsBySlide[newSlideId]).toBe(0.42);
    expect(remapped.annotationsBySlide[newSlideId].map((a) => a.kind)).toEqual(['cobbAngle', 'roiEllipse']);
    expect(remapped.annotationsBySlide[newSlideId][1].roiStats?.unit).toBe('HU');
  });

  it('5. respects layer locks and per-owner undo/redo in AnnotationStore for Cobb and ROI annotations', () => {
    const store = new AnnotationStore();
    const slideId = 's_clinical';

    const opCobb = createAnnotationItem(
      slideId,
      'cobbAngle',
      { ...DEFAULT_ANNOTATION_SETTINGS, activeLayerId: 'pathology' },
      [
        { x: 10, y: 10 },
        { x: 60, y: 10 },
        { x: 10, y: 80 },
        { x: 60, y: 50 },
      ],
      undefined,
      { author: 'operator' }
    );
    store.addItem(opCobb);
    store.setLayerLocked('pathology', true);

    const brdRoi = createAnnotationItem(
      slideId,
      'roiPolygon',
      { ...DEFAULT_ANNOTATION_SETTINGS, activeLayerId: 'live-ink' },
      [
        { x: 100, y: 100 },
        { x: 180, y: 100 },
        { x: 140, y: 160 },
      ],
      undefined,
      { author: 'board' }
    );
    store.addItem(brdRoi);

    expect(store.undoForOwner('board')).toBe(true);
    expect(store.getForSlide(slideId).map((i) => i.id)).toEqual([opCobb.id]);
    expect(store.redoForOwner('board')).toBe(true);
    expect(store.getForSlide(slideId).map((i) => i.id)).toEqual([opCobb.id, brdRoi.id]);
  });

  it('6. [BUG-02] Z-Lock projects onto target normal and rejects orthogonal planes', () => {
    // Target is Axial with normal (0, 0, +1) at IPP [0, 0, 20]
    const axialTarget: Pick<SlideModel, 'dicomMeta'> = {
      dicomMeta: makeSliceMeta({
        imageOrientationPatient: [1, 0, 0, 0, 1, 0],
        imagePositionPatient: [0, 0, 20],
      }),
    };

    // Candidate series has flipped normal [-1, 0, 0, 0, 1, 0] -> cross = (0, 0, -1)
    const flippedCandidates: Array<Pick<SlideModel, 'dicomMeta'>> = [
      { dicomMeta: makeSliceMeta({ imageOrientationPatient: [-1, 0, 0, 0, 1, 0], imagePositionPatient: [0, 0, -20] }) },
      { dicomMeta: makeSliceMeta({ imageOrientationPatient: [-1, 0, 0, 0, 1, 0], imagePositionPatient: [0, 0, 0] }) },
      { dicomMeta: makeSliceMeta({ imageOrientationPatient: [-1, 0, 0, 0, 1, 0], imagePositionPatient: [0, 0, 20] }) },
    ];
    // Previously matched index 0 (-20) because -1 * (-20) === +20! Now matches index 2 (world +20).
    expect(findNearestSlideByPatientZ(axialTarget, flippedCandidates)).toBe(2);

    // Orthogonal Coronal series (normal (0, 1, 0)) must NOT match Axial
    const coronalCandidates: Array<Pick<SlideModel, 'dicomMeta'>> = [
      { dicomMeta: makeSliceMeta({ imageOrientationPatient: [1, 0, 0, 0, 0, -1], imagePositionPatient: [0, 20, 0] }) },
    ];
    expect(findNearestSlideByPatientZ(axialTarget, coronalCandidates)).toBe(-1);
  });

  it('7. [BUG-19 & BUG-20] SlideCanvas blocks cobbAngle/roiEllipse/roiPolygon on locked layers & AnnotationStore.pruneDocument clears closed doc state accurately', () => {
    const canvasSrc = fs.readFileSync(
      path.resolve(__dirname, '../src/renderer/components/SlideCanvas.tsx'),
      'utf8'
    );
    const lockCheck = canvasSrc.match(/const isDrawStartTool =([\s\S]*?);/);
    expect(lockCheck).not.toBeNull();
    expect(lockCheck![1]).toContain("'cobbAngle'");
    expect(lockCheck![1]).toContain("'roiEllipse'");
    expect(lockCheck![1]).toContain("'roiPolygon'");

    const store = new AnnotationStore();
    const closedTmp = createAnnotationItem(
      'closed_s1',
      'pen',
      { ...DEFAULT_ANNOTATION_SETTINGS, temporary: true },
      [{ x: 10, y: 10 }, { x: 20, y: 20 }]
    );
    const closedPaneItem = createAnnotationItem(
      'pane::pane-2::closed_doc::closed_s1',
      'pen',
      DEFAULT_ANNOTATION_SETTINGS,
      [{ x: 15, y: 15 }, { x: 30, y: 30 }]
    );
    const keepTmp = createAnnotationItem(
      'open_s1',
      'pen',
      { ...DEFAULT_ANNOTATION_SETTINGS, temporary: true },
      [{ x: 50, y: 50 }, { x: 80, y: 80 }]
    );
    store.addItem(closedTmp);
    store.addItem(closedPaneItem);
    store.addItem(keepTmp);
    expect(store.getTemporaryCount()).toBe(2);
    expect(store.canUndo('closed_s1')).toBe(true);

    expect(store.pruneDocument('closed_doc', ['closed_s1'])).toBe(true);
    expect(store.getForSlide('closed_s1')).toHaveLength(0);
    expect(store.getForSlide('pane::pane-2::closed_doc::closed_s1')).toHaveLength(0);
    expect(store.canUndo('closed_s1')).toBe(false);
    expect(store.getForSlide('open_s1')).toHaveLength(1);
    expect(store.getTemporaryCount()).toBe(1);
    store.clearSlide('open_s1');
    expect(store.getTemporaryCount()).toBe(0);
  });
});
