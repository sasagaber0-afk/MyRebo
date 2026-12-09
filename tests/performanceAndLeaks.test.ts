import { describe, expect, it } from 'vitest';
import {
  createBlankDocument,
  createShapeElement,
  createTextElement,
} from '../src/engine/document/documentFactory';
import { PresentationSearchIndex } from '../src/engine/document/searchIndex';
import { searchPresentation } from '../src/engine/document/searchEngine';
import { addSlideAt } from '../src/engine/editor/slideOperations';
import { parsePptxBuffer } from '../src/engine/parser/pptxParser';
import { LRUBitmapCache } from '../src/engine/renderer/thumbnailCache';
import { exportDocumentToPptxBytes } from '../src/engine/serializer/pptxWriter';
import {
  DicomSliceStore,
  renderDicomSliceToRgba,
} from '../src/engine/dicom/dicomPixelPipeline';
import type { ParsedDicomFrame } from '../src/engine/dicom/dicomParser';
import {
  extractMprPlaneRgba,
  getMprVolumeCacheCount,
  getOrBuildMprVolume,
  releaseMprVolume,
  type MprSliceInput,
} from '../src/engine/dicom/mprVolume';
import type { DicomSliceMeta } from '../src/shared/dicomModel';

function buildDicomMeta(
  docIdx: number,
  zIndex: number,
  rows: number,
  columns: number
): DicomSliceMeta {
  return {
    sliceKey: `d${docIdx}_s${zIndex}#0`,
    fileName: `doc_${docIdx}_slice_${zIndex}.dcm`,
    sopInstanceUid: `1.2.840.999.${docIdx}.${zIndex}`,
    studyInstanceUid: `1.2.840.999.${docIdx}`,
    seriesInstanceUid: `1.2.840.999.${docIdx}.1`,
    seriesDescription: 'Performance Benchmark Series',
    studyDescription: 'Benchmark CT',
    seriesNumber: 1,
    instanceNumber: zIndex + 1,
    frameIndex: 0,
    totalFramesInInstance: 1,
    modality: 'CT',
    rows,
    columns,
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
    sliceThicknessMm: 1.5,
    imagePositionPatient: [0, 0, zIndex * 1.5],
    imageOrientationPatient: [1, 0, 0, 0, 1, 0],
    transferSyntaxUid: '1.2.840.10008.1.2.1',
    transferSyntaxName: 'Explicit VR Little Endian',
  };
}

function buildSyntheticPixels(rows: number, columns: number, zIndex: number): Int16Array {
  const count = rows * columns;
  const pixels = new Int16Array(count);
  const base = 1024 + zIndex * 12;
  for (let i = 0; i < count; i++) {
    pixels[i] = base + (i % 512);
  }
  return pixels;
}

describe('Phase 10 Performance & Resource Leak Guardrails', () => {
  it('1. 120-slide PPTX export, round-trip parse, and search stay well below 5s budget', async () => {
    let doc = createBlankDocument('Stress Test 120 Slides');
    doc.slides[0].elements = [
      createTextElement(40, 40, 820, 60, 'Cardiology Lecture Slide 0'),
      createShapeElement('rect', 40, 120, 200, 100, '#2563EB', '#1D4ED8'),
    ];

    for (let i = 1; i < 120; i++) {
      const added = addSlideAt(doc, 'blank', i);
      doc = added.doc;
      const marker = i === 10 || i === 55 || i === 118 ? ' neurovascular landmark' : '';
      doc.slides[i].elements = [
        createTextElement(40, 40, 820, 60, `Cardiology Lecture Slide ${i}${marker}`),
        createShapeElement('roundRect', 40, 120, 240, 120, '#0F172A', '#334155'),
      ];
    }

    const t0 = performance.now();
    const pptxBytes = await exportDocumentToPptxBytes(doc);
    const reparsed = await parsePptxBuffer(pptxBytes, {
      fileName: 'stress-120.pptx',
      extension: 'pptx',
    });
    const searchIndex = new PresentationSearchIndex();
    const neuroRes = searchIndex.search(reparsed, 'neurovascular', {
      includeNotes: false,
      includeAnnotations: false,
      arabicNormalization: true,
      exactPhrase: false,
    });
    const elapsedMs = performance.now() - t0;

    expect(pptxBytes.byteLength).toBeGreaterThan(20_000);
    expect(reparsed.slides).toHaveLength(120);
    expect(neuroRes.hits).toHaveLength(3);
    expect(searchPresentation(reparsed, 'Cardiology').length).toBe(120);
    expect(elapsedMs).toBeLessThan(5000);
  });

  it('2. 512x512 16-bit LUT render and 256x256x20 3D MPR volume + multiplanar extraction meet interactive budgets', () => {
    const meta512 = buildDicomMeta(0, 0, 512, 512);
    const px512 = buildSyntheticPixels(512, 512, 0);

    const tRender0 = performance.now();
    const rgba512 = renderDicomSliceToRgba(
      { meta: meta512, pixels: px512 },
      { windowWidth: 1500, windowCenter: -500, invert: false }
    );
    const renderMs = performance.now() - tRender0;

    expect(rgba512.byteLength).toBe(512 * 512 * 4);
    expect(renderMs).toBeLessThan(150);

    const docId = 'perf_mpr_doc';
    const slices: MprSliceInput[] = [];
    for (let z = 0; z < 20; z++) {
      slices.push({
        meta: buildDicomMeta(1, z, 256, 256),
        pixels: buildSyntheticPixels(256, 256, z),
      });
    }

    try {
      const tMpr0 = performance.now();
      const volume = getOrBuildMprVolume(docId, slices[0].meta.seriesInstanceUid, slices);
      const cursor = { x: 128, y: 128, z: 10 };
      const wl = { windowWidth: 1500, windowCenter: -400, invert: false };

      const axial = extractMprPlaneRgba(volume, { plane: 'axial', cursor, windowLevel: wl });
      const coronal = extractMprPlaneRgba(volume, { plane: 'coronal', cursor, windowLevel: wl });
      const sagittal = extractMprPlaneRgba(volume, { plane: 'sagittal', cursor, windowLevel: wl });
      const mip = extractMprPlaneRgba(volume, {
        plane: 'axial',
        cursor,
        windowLevel: wl,
        slabMode: 'mip',
        slabThicknessMm: 9,
      });
      const mprMs = performance.now() - tMpr0;

      expect(volume.dims).toEqual([256, 256, 20]);
      expect(axial.width).toBe(256);
      expect(axial.height).toBe(256);
      expect(coronal.width).toBe(256);
      expect(coronal.height).toBe(20);
      expect(sagittal.width).toBe(256);
      expect(sagittal.height).toBe(20);
      expect(mip.slabVoxelCount).toBeGreaterThanOrEqual(5);
      expect(mprMs).toBeLessThan(500);
    } finally {
      releaseMprVolume(docId);
    }
  });

  it('3. multi-document DICOM & MPR open/close churn releases 100% of slices, raw files, and 3D volumes', () => {
    const store = new DicomSliceStore();
    const docIds: string[] = [];

    try {
      for (let d = 0; d < 8; d++) {
        const docId = `perf_churn_doc_${d}`;
        docIds.push(docId);
        const frames: ParsedDicomFrame[] = [];
        const rawFilesList: Array<{ fileName: string; bytes: Uint8Array }> = [];
        const mprInputs: MprSliceInput[] = [];

        for (let z = 0; z < 6; z++) {
          const meta = buildDicomMeta(d + 10, z, 128, 128);
          const pixels = buildSyntheticPixels(128, 128, z);
          frames.push({
            sliceKey: meta.sliceKey,
            meta,
            pixels,
          });
          rawFilesList.push({
            fileName: meta.fileName,
            bytes: new Uint8Array(1024),
          });
          mprInputs.push({ meta, pixels });
        }

        store.registerDocumentSlices(docId, frames, rawFilesList);
        getOrBuildMprVolume(docId, mprInputs[0].meta.seriesInstanceUid, mprInputs);
      }

      const activeStats = store.getStats();
      expect(activeStats.sliceCount).toBe(48);
      expect(activeStats.rawFileCount).toBe(48);
      expect(activeStats.totalBytes).toBe(48 * 128 * 128 * 2);
      expect(getMprVolumeCacheCount()).toBeGreaterThanOrEqual(8);

      for (const docId of docIds) {
        store.releaseDocument(docId);
        releaseMprVolume(docId);
      }

      const cleanStats = store.getStats();
      expect(cleanStats.sliceCount).toBe(0);
      expect(cleanStats.rawFileCount).toBe(0);
      expect(cleanStats.totalBytes).toBe(0);
      expect(getMprVolumeCacheCount()).toBe(0);
    } finally {
      for (const docId of docIds) {
        store.releaseDocument(docId);
        releaseMprVolume(docId);
      }
    }
  });

  it('4. LRUBitmapCache strictly enforces maxEntries, fires eviction hooks, and cleans doc entries on close', () => {
    interface MockBitmap {
      key: string;
      disposed: boolean;
    }
    const items: MockBitmap[] = [];
    const cache = new LRUBitmapCache<MockBitmap>(10, (bmp) => {
      bmp.disposed = true;
    });

    for (let i = 0; i < 25; i++) {
      const docPrefix = i % 2 === 0 ? 'docA' : 'docB';
      const key = `${docPrefix}|slide_${i}|240|1|`;
      const entry: MockBitmap = { key, disposed: false };
      items.push(entry);
      cache.set(key, entry);
      if (i === 18) {
        // Refresh an older key so LRU preserves it over sequentially earlier keys
        expect(cache.get(items[15].key)).toBe(items[15]);
      }
    }

    const statsAfterFill = cache.getStats();
    expect(statsAfterFill.size).toBe(10);
    expect(statsAfterFill.evictions).toBe(15);
    expect(statsAfterFill.hits).toBe(1);
    expect(cache.peek(items[15].key)).toBe(items[15]);
    expect(items[15].disposed).toBe(false);
    expect(items.filter((x) => x.disposed)).toHaveLength(15);

    const removedA = cache.invalidateByDocId('docA');
    expect(removedA).toBeGreaterThan(0);
    for (const item of items) {
      if (item.key.startsWith('docA|')) {
        expect(item.disposed).toBe(true);
      }
    }

    const removedB = cache.invalidateByDocId('docB');
    expect(removedA + removedB).toBe(10);
    expect(cache.getStats().size).toBe(0);
    expect(items.every((x) => x.disposed)).toBe(true);
  });
});
