import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { collectDicomFilesInDirectory } from '../../src/main/security/fileCapabilities';
import {
  computeAutoWindowLevel,
  DicomSliceStore,
  renderDicomSliceToRgba,
  sampleDicomIntensityAt,
} from '../../src/engine/dicom/dicomPixelPipeline';
import { loadDicomStudyFromSource } from '../../src/engine/dicom/dicomSeries';
import {
  extractMprPlaneRgba,
  getMprVolumeCacheStats,
  getOrBuildMprVolume,
  mapPlaneClickToCursor,
  releaseMprVolume,
  sampleMprCursorValue,
  validateSeriesForMpr,
} from '../../src/engine/dicom/mprVolume';
import { parsePptxBuffer } from '../../src/engine/parser/pptxParser';
import { PresentationSearchIndex } from '../../src/engine/document/searchIndex';

const QA_WORKSPACE = process.env.SLIDEFLOW_QA_WORKSPACE || path.join(os.homedir(), 'Downloads', 'SlideFlow_QA_Workspace');
const DATASETS = path.join(QA_WORKSPACE, 'datasets');
const REPO_ROOT = path.resolve(__dirname, '../..');
const PERF_OUT = path.join(QA_WORKSPACE, 'reference/perf_raw.json');

function distStats(samples: number[]) {
  const s = [...samples].sort((a, b) => a - b);
  const sum = s.reduce((a, b) => a + b, 0);
  const pick = (p: number) => s[Math.min(s.length - 1, Math.max(0, Math.floor((s.length - 1) * p)))];
  return {
    count: s.length,
    minMs: Number(s[0].toFixed(3)),
    p50Ms: Number(pick(0.5).toFixed(3)),
    p95Ms: Number(pick(0.95).toFixed(3)),
    maxMs: Number(s[s.length - 1].toFixed(3)),
    meanMs: Number((sum / s.length).toFixed(3)),
  };
}

function forceGc(): void {
  if (typeof globalThis.gc === 'function') {
    globalThis.gc();
    globalThis.gc();
  }
}

function memMb() {
  const m = process.memoryUsage();
  return {
    rssMb: Number((m.rss / (1024 * 1024)).toFixed(2)),
    heapUsedMb: Number((m.heapUsed / (1024 * 1024)).toFixed(2)),
    heapTotalMb: Number((m.heapTotal / (1024 * 1024)).toFixed(2)),
    externalMb: Number((m.external / (1024 * 1024)).toFixed(2)),
    arrayBuffersMb: Number((m.arrayBuffers / (1024 * 1024)).toFixed(2)),
  };
}

async function openDiskBackedStudy(dir: string, title: string, store: DicomSliceStore) {
  const scan = collectDicomFilesInDirectory(dir, {
    maxFiles: 4096,
    maxTotalBytes: 2 * 1024 * 1024 * 1024,
  });
  const pathMap = new Map(scan.files.map((f) => [f.relativePath, f.canonicalPath]));
  const doc = await loadDicomStudyFromSource({
    title,
    fileManifest: scan.files.map((f) => ({ fileName: f.relativePath, sizeBytes: f.sizeBytes })),
    sourceKind: 'disk-backed',
    readFileBytes: async (fileName, signal) => {
      if (signal?.aborted) return null;
      const p = pathMap.get(fileName);
      if (!p) return null;
      const buf = await fs.promises.readFile(p);
      return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
    },
    onRelease: () => {
      pathMap.clear();
    },
    store,
  });
  return { doc, scan };
}

interface PeakTracker {
  track: () => void;
  snapshot: (label: string) => any;
}

async function benchSingleStudy(
  sc: { id: string; label: string; dir: string },
  store: DicomSliceStore,
  tracker: PeakTracker
) {
  const scanTimes: number[] = [];
  let scanCount = 0;
  let totalDiskBytes = 0;
  for (let i = 0; i < 5; i++) {
    const t0 = performance.now();
    const s = collectDicomFilesInDirectory(sc.dir, { maxFiles: 4096, maxTotalBytes: 2 * 1024 * 1024 * 1024 });
    scanTimes.push(performance.now() - t0);
    scanCount = s.files.length;
    totalDiskBytes = s.totalBytes;
  }

  const tCpu0 = process.cpuUsage();
  const tParse0 = performance.now();
  const { doc } = await openDiskBackedStudy(sc.dir, sc.id, store);
  const parseAndSortMs = Number((performance.now() - tParse0).toFixed(3));
  const parseCpu = process.cpuUsage(tCpu0);
  tracker.track();

  const tFirst0 = performance.now();
  const s0 = await store.ensureSlice(doc.id, doc.slides[0].dicomMeta!.sliceKey);
  const firstWl = computeAutoWindowLevel(s0!.pixels, s0!.meta);
  renderDicomSliceToRgba(s0!, firstWl);
  const firstRenderMs = Number((performance.now() - tFirst0).toFixed(3));

  const scrubTimes: number[] = [];
  for (let i = 0; i < 200; i++) {
    const idx = i < 100 ? i % doc.slides.length : Math.max(0, doc.slides.length - 1 - ((i - 100) % doc.slides.length));
    const meta = doc.slides[idx].dicomMeta!;
    const t0 = performance.now();
    const entry = store.getSlice(doc.id, meta.sliceKey) ?? (await store.ensureSlice(doc.id, meta.sliceKey));
    if (entry?.pixels) {
      renderDicomSliceToRgba(entry, firstWl);
    }
    scrubTimes.push(performance.now() - t0);
  }

  const midMeta = doc.slides[Math.floor(doc.slides.length / 2)].dicomMeta!;
  const midSlice = (await store.ensureSlice(doc.id, midMeta.sliceKey))!;
  const wlTimes: number[] = [];
  for (let i = 0; i < 100; i++) {
    const wl = { windowWidth: 200 + i * 10, windowCenter: -100 + i * 5, invert: i % 2 === 1, presetId: 'custom' };
    const t0 = performance.now();
    renderDicomSliceToRgba(midSlice, wl);
    wlTimes.push(performance.now() - t0);
  }

  const preInputs = doc.slides.filter((s) => s.dicomMeta).map((s) => ({ meta: s.dicomMeta!, pixels: undefined }));
  const preCompat = validateSeriesForMpr(preInputs, { ignoreMissingPixels: true });
  let mprStats: any = { compatible: preCompat.compatible, reason: preCompat.compatible ? null : preCompat.reason };

  if (preCompat.compatible) {
    const missingKeys = doc.slides
      .filter((s) => s.dicomMeta && !store.getSlice(doc.id, s.dicomMeta.sliceKey))
      .map((s) => s.dicomMeta!.sliceKey);
    if (missingKeys.length > 0) {
      await store.ensureSlices(doc.id, missingKeys, { concurrency: 4 });
    }
    const sliceInputs = doc.slides.map((s) => {
      const c = store.getSlice(doc.id, s.dicomMeta!.sliceKey)!;
      return { meta: c.meta, pixels: c.pixels };
    });
    const tMprCpu0 = process.cpuUsage();
    const tMpr0 = performance.now();
    const vol = getOrBuildMprVolume(doc.id, doc.slides[0].dicomMeta!.seriesInstanceUid, sliceInputs);
    const mprBuildMs = Number((performance.now() - tMpr0).toFixed(3));
    const mprBuildCpu = process.cpuUsage(tMprCpu0);
    tracker.track();

    const cursor = { x: Math.floor(vol.dims[0] / 2), y: Math.floor(vol.dims[1] / 2), z: Math.floor(vol.dims[2] / 2) };
    const slicePlaneTimes: number[] = [];
    const mipPlaneTimes: number[] = [];
    const minipPlaneTimes: number[] = [];
    const avgPlaneTimes: number[] = [];
    const crosshairTimes: number[] = [];
    const planes = ['axial', 'coronal', 'sagittal'] as const;

    for (let i = 0; i < 60; i++) {
      const pl = planes[i % 3];
      const t0 = performance.now();
      extractMprPlaneRgba(vol, { plane: pl, cursor, slabMode: 'slice' });
      slicePlaneTimes.push(performance.now() - t0);

      const t1 = performance.now();
      extractMprPlaneRgba(vol, { plane: pl, cursor, slabMode: 'mip', slabThicknessMm: 6 });
      mipPlaneTimes.push(performance.now() - t1);

      const t1b = performance.now();
      extractMprPlaneRgba(vol, { plane: pl, cursor, slabMode: 'minip', slabThicknessMm: 6 });
      minipPlaneTimes.push(performance.now() - t1b);

      const t1c = performance.now();
      extractMprPlaneRgba(vol, { plane: pl, cursor, slabMode: 'avg', slabThicknessMm: 6 });
      avgPlaneTimes.push(performance.now() - t1c);

      const t2 = performance.now();
      const nextCur = mapPlaneClickToCursor(vol, pl, 0.35 + (i % 5) * 0.05, 0.45, cursor);
      sampleMprCursorValue(vol, nextCur);
      crosshairTimes.push(performance.now() - t2);
    }

    mprStats = {
      compatible: true,
      dims: vol.dims,
      voxelBytesMb: Number((vol.voxels.byteLength / (1024 * 1024)).toFixed(2)),
      buildMs: mprBuildMs,
      buildCpuUserMs: Number((mprBuildCpu.user / 1000).toFixed(2)),
      slicePlaneMs: distStats(slicePlaneTimes),
      mip6mmMs: distStats(mipPlaneTimes),
      minip6mmMs: distStats(minipPlaneTimes),
      avg6mmMs: distStats(avgPlaneTimes),
      crosshairSampleMs: distStats(crosshairTimes),
    };
  }

  const loadedMem = memMb();
  const storeStats = store.getStats();
  const mprCache = getMprVolumeCacheStats();

  releaseMprVolume(doc.id);
  store.releaseDocument(doc.id);

  return {
    id: sc.id,
    label: sc.label,
    fileCount: scanCount,
    diskSizeMb: Number((totalDiskBytes / (1024 * 1024)).toFixed(2)),
    slideCount: doc.slides.length,
    dirScanMs: distStats(scanTimes),
    parseAndSortMs,
    parseCpuUserMs: Number((parseCpu.user / 1000).toFixed(2)),
    firstRenderMs,
    scrub200Ms: distStats(scrubTimes),
    wl100Ms: distStats(wlTimes),
    mpr: mprStats,
    memoryAfterLoad: loadedMem,
    storeStatsAfterLoad: storeStats,
    mprCacheAfterLoad: mprCache,
  };
}

async function scenarioASingleLargeCt(store: DicomSliceStore, tracker: PeakTracker) {
  const { doc } = await openDiskBackedStudy(path.join(DATASETS, 'tcia/tcia_sts_ct_large_267'), 'scen_ct267', store);
  const sInputs = doc.slides.map((s) => ({ meta: s.dicomMeta!, pixels: store.getSlice(doc.id, s.dicomMeta!.sliceKey)!.pixels }));
  getOrBuildMprVolume(doc.id, doc.slides[0].dicomMeta!.seriesInstanceUid, sInputs);
  const loaded = tracker.snapshot('single_large_ct_with_mpr');
  releaseMprVolume(doc.id);
  store.releaseDocument(doc.id);
  return loaded;
}

async function scenarioBCDMultiStudy(store: DicomSliceStore, tracker: PeakTracker) {
  const sLargeCt = await openDiskBackedStudy(path.join(DATASETS, 'tcia/tcia_sts_ct_large_267'), 'open_ct267', store);
  const sMedMr = await openDiskBackedStudy(path.join(DATASETS, 'tcia/tcia_sts_mr_axial_48'), 'open_mr48', store);
  const ctPlusMr = tracker.snapshot('ct267_plus_mr48_open');

  const sCorMr = await openDiskBackedStudy(path.join(DATASETS, 'tcia/tcia_prostate_mr_coronal_24'), 'open_cor24', store);
  const sSmallCt = await openDiskBackedStudy(path.join(DATASETS, 'tcia/tcia_lidc_ct_small_65'), 'open_ct65', store);
  const fourStudiesOpen = tracker.snapshot('four_studies_simultaneous');

  const openDocs = [sLargeCt.doc, sMedMr.doc, sCorMr.doc, sSmallCt.doc];
  const switchTimes: number[] = [];
  for (let i = 0; i < 40; i++) {
    const target = openDocs[i % openDocs.length];
    const slideIdx = Math.floor((i / 40) * (target.slides.length - 1));
    const meta = target.slides[slideIdx].dicomMeta!;
    const t0 = performance.now();
    const sl = store.getSlice(target.id, meta.sliceKey) ?? (await store.ensureSlice(target.id, meta.sliceKey));
    if (sl?.pixels) {
      renderDicomSliceToRgba(sl, computeAutoWindowLevel(sl.pixels, sl.meta));
    }
    switchTimes.push(performance.now() - t0);
  }
  const afterRapidSwitch = tracker.snapshot('after_40_study_switches');

  for (const d of openDocs) {
    releaseMprVolume(d.id);
    store.releaseDocument(d.id);
  }
  return { ctPlusMr, fourStudiesOpen, switchTimes, afterRapidSwitch };
}

function runOneMprCycleSync(doc: any, store: DicomSliceStore, cycle: number, tracker: PeakTracker) {
  const sInputs = doc.slides.map((s: any) => ({ meta: s.dicomMeta!, pixels: store.getSlice(doc.id, s.dicomMeta!.sliceKey)!.pixels }));
  const t0 = performance.now();
  const vol = getOrBuildMprVolume(doc.id, doc.slides[0].dicomMeta!.seriesInstanceUid, sInputs);
  extractMprPlaneRgba(vol, { plane: 'coronal', cursor: { x: 256, y: 256, z: 133 }, slabMode: 'mip', slabThicknessMm: 6 });
  const elapsedMs = Number((performance.now() - t0).toFixed(2));
  const peakSnap = tracker.snapshot(`cycle_${cycle}_open`);
  releaseMprVolume(doc.id);
  return { elapsedMs, peakSnap };
}

async function runScenarioEOneDoc(store: DicomSliceStore, tracker: PeakTracker) {
  const { doc } = await openDiskBackedStudy(path.join(DATASETS, 'tcia/tcia_sts_ct_large_267'), 'mpr_repeat_267', store);
  const cycleSamples: any[] = [];
  for (let c = 1; c <= 10; c++) {
    const { elapsedMs, peakSnap } = runOneMprCycleSync(doc, store, c, tracker);
    forceGc();
    const postSnap = tracker.snapshot(`cycle_${c}_closed`);
    cycleSamples.push({
      cycle: c,
      elapsedMs,
      openRssMb: peakSnap.memory.rssMb,
      openArrayBuffersMb: peakSnap.memory.arrayBuffersMb,
      closedRssMb: postSnap.memory.rssMb,
      closedArrayBuffersMb: postSnap.memory.arrayBuffersMb,
      mprCacheAfterClose: postSnap.mprCache,
    });
  }
  store.releaseDocument(doc.id);
  return cycleSamples;
}

async function scenarioF540Eviction(store: DicomSliceStore, tracker: PeakTracker) {
  const { doc } = await openDiskBackedStudy(
    path.join(DATASETS, 'synthetic_adversarial/large_ct_540_eviction'),
    'evict_540',
    store
  );
  const afterInitialLoad = tracker.snapshot('540_after_initial_load');
  const firstKey = doc.slides[0].dicomMeta!.sliceKey;
  const evictedBeforeScrub = store.getSlice(doc.id, firstKey) === null;

  const restoreTimes: number[] = [];
  let markerMatches = 0;
  const targetIndices = [
    ...Array.from({ length: 40 }, (_, i) => i),
    ...Array.from({ length: 40 }, (_, i) => 500 + i),
  ];
  for (const idx of targetIndices) {
    const m = doc.slides[idx].dicomMeta!;
    const t0 = performance.now();
    const sl = await store.ensureSlice(doc.id, m.sliceKey);
    if (sl?.pixels) {
      const sample = sampleDicomIntensityAt(sl, 48, 48);
      if (sample && sample.value === idx) markerMatches += 1;
      renderDicomSliceToRgba(sl, { windowWidth: 400, windowCenter: 40, invert: false, presetId: 'soft' });
    }
    restoreTimes.push(performance.now() - t0);
  }
  const afterEvictionScrub = tracker.snapshot('540_after_80_eviction_restores');
  store.releaseDocument(doc.id);
  return {
    evictedBeforeScrub,
    targetSliceCount: targetIndices.length,
    markerMatches,
    restoreAndRenderMs: distStats(restoreTimes),
    afterInitialLoad,
    afterEvictionScrub,
  };
}

async function runSingleChurnIteration(pick: { kind: string; dir: string }, c: number, store: DicomSliceStore, tracker: PeakTracker) {
  const t0 = performance.now();
  const { doc } = await openDiskBackedStudy(pick.dir, `churn_${c}`, store);
  for (let i = 0; i < Math.min(20, doc.slides.length); i++) {
    const e = await store.ensureSlice(doc.id, doc.slides[i].dicomMeta!.sliceKey);
    if (e?.pixels) renderDicomSliceToRgba(e, { windowWidth: 400, windowCenter: 40, invert: false, presetId: 'test' });
  }
  const preCompat = validateSeriesForMpr(doc.slides.map((s) => ({ meta: s.dicomMeta! })), { ignoreMissingPixels: true });
  let builtMpr = false;
  if (preCompat.compatible) {
    const sliceInputs = doc.slides.map((s) => ({ meta: s.dicomMeta!, pixels: store.getSlice(doc.id, s.dicomMeta!.sliceKey)!.pixels }));
    const vol = getOrBuildMprVolume(doc.id, doc.slides[0].dicomMeta!.seriesInstanceUid, sliceInputs);
    extractMprPlaneRgba(vol, { plane: 'coronal', cursor: { x: Math.floor(vol.dims[0] / 2), y: Math.floor(vol.dims[1] / 2), z: Math.floor(vol.dims[2] / 2) }, slabMode: 'mip', slabThicknessMm: 5 });
    builtMpr = true;
  }
  tracker.track();
  releaseMprVolume(doc.id);
  store.releaseDocument(doc.id);
  return { cycleMs: Number((performance.now() - t0).toFixed(2)), builtMpr };
}

async function reopenAfterChurnCheck(store: DicomSliceStore, tracker: PeakTracker) {
  const reopened = await openDiskBackedStudy(path.join(DATASETS, 'tcia/tcia_sts_ct_large_267'), 'reopen_267', store);
  const reopenFirst = await store.ensureSlice(reopened.doc.id, reopened.doc.slides[0].dicomMeta!.sliceKey);
  const reopenState = tracker.snapshot('reopened_ct267_after_release');
  const reopenedSlices = reopened.doc.slides.length;
  const firstSliceValid = Boolean(reopenFirst?.pixels);
  store.releaseDocument(reopened.doc.id);
  releaseMprVolume(reopened.doc.id);
  return { reopenedSlices, firstSliceValid, reopenState };
}

async function run() {
  forceGc();
  const store = new DicomSliceStore();
  const idleMem = memMb();
  let peakRssMb = idleMem.rssMb;
  let peakArrayBuffersMb = idleMem.arrayBuffersMb;

  const tracker: PeakTracker = {
    track: () => {
      const cur = memMb();
      if (cur.rssMb > peakRssMb) peakRssMb = cur.rssMb;
      if (cur.arrayBuffersMb > peakArrayBuffersMb) peakArrayBuffersMb = cur.arrayBuffersMb;
    },
    snapshot: (label: string) => {
      tracker.track();
      return {
        label,
        memory: memMb(),
        store: store.getStats(),
        mprCache: getMprVolumeCacheStats(),
      };
    },
  };

  const studyConfigs = [
    { id: 'small_ct_65', label: 'Small CT (LIDC-IDRI 65 slices, 512x512)', dir: path.join(DATASETS, 'tcia/tcia_lidc_ct_small_65') },
    { id: 'medium_mr_48', label: 'Medium Axial MR (STS 48 slices, 512x512)', dir: path.join(DATASETS, 'tcia/tcia_sts_mr_axial_48') },
    { id: 'coronal_mr_24', label: 'Coronal MR (Prostate 24 slices, 256x256)', dir: path.join(DATASETS, 'tcia/tcia_prostate_mr_coronal_24') },
    { id: 'large_ct_267', label: 'Large CT (STS 267 slices, 512x512)', dir: path.join(DATASETS, 'tcia/tcia_sts_ct_large_267') },
    { id: 'phantom_dup_70', label: 'MultiFlip Phantom MR (70 slices, duplicate IPP)', dir: path.join(DATASETS, 'tcia/tcia_rider_phantom_mri_70') },
    { id: 'large_ct_540_eviction', label: '540-Slice 512x512 CT Phantom (270 MiB > 256 MiB LRU)', dir: path.join(DATASETS, 'synthetic_adversarial/large_ct_540_eviction') },
  ];

  // 1. Per-Study Engine Benchmarks
  const studyBenchmarks: any[] = [];
  for (const sc of studyConfigs) {
    const res = await benchSingleStudy(sc, store, tracker);
    forceGc();
    studyBenchmarks.push({
      ...res,
      memoryAfterRelease: memMb(),
    });
  }

  // 2. Multi-Study, Simultaneous Open, Switching, Eviction-Scrub & Recovery Scenarios
  const scenarios: Record<string, any> = {};

  {
    forceGc();
    const base = memMb();
    const loaded = await scenarioASingleLargeCt(store, tracker);
    forceGc();
    const afterRelease = tracker.snapshot('after_single_large_ct_release');
    scenarios.singleLargeCt267 = { baseline: base, loaded, afterRelease };
  }

  {
    forceGc();
    const base = memMb();
    const res = await scenarioBCDMultiStudy(store, tracker);
    forceGc();
    const afterCloseAll = tracker.snapshot('after_close_all_4_studies');
    scenarios.multiStudyAndSwitching = {
      baseline: base,
      ctPlusMr: res.ctPlusMr,
      fourStudiesOpen: res.fourStudiesOpen,
      switch40Ms: distStats(res.switchTimes),
      afterRapidSwitch: res.afterRapidSwitch,
      afterCloseAll,
    };
  }

  {
    forceGc();
    const base = memMb();
    const cycleSamples = await runScenarioEOneDoc(store, tracker);
    forceGc();
    scenarios.repeatedMprOpenClose10 = {
      baseline: base,
      afterFinalRelease: tracker.snapshot('after_mpr_repeat_doc_release'),
      cycles: cycleSamples,
    };
  }

  {
    forceGc();
    const base = memMb();
    const res = await scenarioF540Eviction(store, tracker);
    forceGc();
    const afterRelease = tracker.snapshot('540_after_release');
    scenarios.cacheEvictionScrub540 = {
      baseline: base,
      ...res,
      afterRelease,
    };
  }

  {
    forceGc();
    const memBeforeChurn = memMb();
    const tChurnStart = performance.now();
    const cycles: any[] = [];
    const cycleDirs = [
      { kind: 'small_ct_65', dir: path.join(DATASETS, 'tcia/tcia_lidc_ct_small_65') },
      { kind: 'medium_mr_48', dir: path.join(DATASETS, 'tcia/tcia_sts_mr_axial_48') },
      { kind: 'coronal_mr_24', dir: path.join(DATASETS, 'tcia/tcia_prostate_mr_coronal_24') },
      { kind: 'large_ct_267', dir: path.join(DATASETS, 'tcia/tcia_sts_ct_large_267') },
    ];
    for (let c = 0; c < 20; c++) {
      const pick = cycleDirs[c % cycleDirs.length];
      const { cycleMs, builtMpr } = await runSingleChurnIteration(pick, c, store, tracker);
      forceGc();
      cycles.push({
        cycle: c + 1,
        kind: pick.kind,
        builtMpr,
        cycleMs,
        ...memMb(),
        storeAfter: store.getStats(),
        mprCacheAfter: getMprVolumeCacheStats(),
      });
    }
    const memAfterChurn = memMb();
    const reopened = await reopenAfterChurnCheck(store, tracker);
    forceGc();
    const afterReopenRelease = tracker.snapshot('after_reopen_release');

    scenarios.longSessionChurn20AndReopen = {
      totalElapsedMs: Number((performance.now() - tChurnStart).toFixed(2)),
      memBeforeChurn,
      memAfterChurn,
      heapGrowthMb: Number((memAfterChurn.heapUsedMb - memBeforeChurn.heapUsedMb).toFixed(2)),
      arrayBufferDeltaMb: Number((memAfterChurn.arrayBuffersMb - memBeforeChurn.arrayBuffersMb).toFixed(2)),
      rssGrowthMb: Number((memAfterChurn.rssMb - memBeforeChurn.rssMb).toFixed(2)),
      cycles,
      reopenAfterRelease: {
        ...reopened,
        afterReopenRelease,
      },
    };
  }

  // 3. Large 120-slide PPTX Parse & Search Benchmark
  const pptx120Bytes = new Uint8Array(fs.readFileSync(path.join(REPO_ROOT, 'samples/Large_120_Slides_Deck.pptx')));
  const tPptx0 = performance.now();
  const pptxDoc = await parsePptxBuffer(pptx120Bytes, { fileName: 'Large_120_Slides_Deck.pptx', extension: 'pptx' });
  const pptxParseMs = Number((performance.now() - tPptx0).toFixed(2));
  const idx = new PresentationSearchIndex();
  const tSearchIdx0 = performance.now();
  idx.ensureIndexedSync(pptxDoc, {}, 1);
  const pptxSearchIdxMs = Number((performance.now() - tSearchIdx0).toFixed(2));
  const tQuery0 = performance.now();
  const hits = idx.search(pptxDoc, 'Slide', { includeNotes: true, includeAnnotations: true, exactPhrase: false, arabicNormalization: true });
  const pptxQueryMs = Number((performance.now() - tQuery0).toFixed(2));

  const out = {
    executedAt: new Date().toISOString(),
    environment: {
      platform: os.platform(),
      arch: os.arch(),
      release: os.release(),
      cpuModel: os.cpus()[0]?.model,
      cpuCores: os.cpus().length,
      totalRamGb: Number((os.totalmem() / (1024 ** 3)).toFixed(2)),
      nodeVersion: process.version,
      gcExposed: typeof globalThis.gc === 'function',
    },
    idleMemory: idleMem,
    peakRssMb,
    peakArrayBuffersMb,
    memoryMethodologyNote:
      'All disk-backed study loads use streaming file reads without pinning input raw fixture buffers in JavaScript variables. After releaseDocument() + releaseMprVolume() + double gc(), internal slice/raw/MPR caches reach 0 bytes and V8 arrayBuffers drops near baseline, while macOS/jemalloc VM pages may remain mapped in OS RSS for reuse.',
    studyBenchmarks,
    scenarios,
    pptx120Benchmark: {
      slideCount: pptxDoc.slides.length,
      parseMs: pptxParseMs,
      searchIndexMs: pptxSearchIdxMs,
      queryMs: pptxQueryMs,
      hitCount: hits.hits.length,
      totalOccurrences: hits.totalOccurrences,
    },
  };

  fs.writeFileSync(PERF_OUT, JSON.stringify(out, null, 2));
  console.log('=== NODE PERF & MEMORY STRESS SUMMARY ===');
  console.log('Idle:', JSON.stringify(idleMem), 'PeakRSS:', peakRssMb, 'MB', 'PeakArrayBuffers:', peakArrayBuffersMb, 'MB');
  for (const b of studyBenchmarks) {
    console.log(
      ` - ${b.id}: parse=${b.parseAndSortMs}ms, scrubP50=${b.scrub200Ms.p50Ms}ms (P95=${b.scrub200Ms.p95Ms}ms), evict=${b.storeStatsAfterLoad.evictionCount}, redecode=${b.storeStatsAfterLoad.redecodeCount}, mpr=${b.mpr.buildMs ?? b.mpr.reason}`
    );
  }
  console.log('540 Eviction Scrub:', JSON.stringify(scenarios.cacheEvictionScrub540.restoreAndRenderMs), 'markerMatches=', scenarios.cacheEvictionScrub540.markerMatches, '/ 80');
  console.log(
    '20-Cycle Churn:',
    JSON.stringify({
      heapGrowthMb: scenarios.longSessionChurn20AndReopen.heapGrowthMb,
      arrayBufferDeltaMb: scenarios.longSessionChurn20AndReopen.arrayBufferDeltaMb,
      rssGrowthMb: scenarios.longSessionChurn20AndReopen.rssGrowthMb,
    })
  );
}

run().catch((e) => {
  console.error(e);
  process.exit(1);
});
