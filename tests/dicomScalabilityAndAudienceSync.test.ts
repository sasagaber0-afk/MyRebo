import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DicomAudienceSyncStatus } from '../src/shared/ipc';
import { createBlankDocument } from '../src/engine/document/documentFactory';
import { exportSlideToImageBytes, exportSlidesToPdfBytes } from '../src/engine/export/exportEngine';
import { parseDicomPart10 } from '../src/engine/dicom/dicomParser';
import { DicomSliceStore } from '../src/engine/dicom/dicomPixelPipeline';
import { DicomDecodeWorkerPool } from '../src/engine/dicom/dicomWorkerPool';
import { loadDicomFilesIntoDocument, loadDicomStudyFromSource } from '../src/engine/dicom/dicomSeries';
import { AudienceDicomSyncController, buildAudienceDicomSyncDescriptor } from '../src/engine/dicom/audienceDicomSync';
import { getMprVolumeCacheStats, getOrBuildMprVolume, releaseMprVolume, validateSeriesForMpr } from '../src/engine/dicom/mprVolume';
import { DEFAULT_PANE_SYNC_OPTIONS } from '../src/shared/multiPane';
import { DicomStudyBroker } from '../src/main/dicomStudyBroker';
import { MultiDisplaySyncCoordinator } from '../src/main/syncCoordinator';
import {
  IpcAuthorizationError,
  IpcAuthorizationGuard,
  assertValidDicomStudyFileRequest,
  isAllowedRendererUrl,
} from '../src/main/security/ipcAuthorization';

const enc = new TextEncoder();

function padEvenAscii(val: string, padByte = 0x20): Uint8Array {
  const raw = enc.encode(val);
  if (raw.byteLength % 2 === 0) return raw;
  const out = new Uint8Array(raw.byteLength + 1);
  out.set(raw, 0);
  out[raw.byteLength] = padByte;
  return out;
}

function makeTag(group: number, element: number, vr: string, valueBytes: Uint8Array): Uint8Array {
  const isLong = vr === 'OB' || vr === 'OW' || vr === 'UN' || vr === 'SQ';
  const hdrLen = isLong ? 12 : 8;
  const out = new Uint8Array(hdrLen + valueBytes.byteLength);
  const dv = new DataView(out.buffer);
  dv.setUint16(0, group, true);
  dv.setUint16(2, element, true);
  out[4] = vr.charCodeAt(0);
  out[5] = vr.charCodeAt(1);
  if (isLong) {
    dv.setUint32(8, valueBytes.byteLength, true);
    out.set(valueBytes, 12);
  } else {
    dv.setUint16(6, valueBytes.byteLength, true);
    out.set(valueBytes, 8);
  }
  return out;
}

function makeUsTag(group: number, element: number, value: number): Uint8Array {
  const b = new Uint8Array(2);
  new DataView(b.buffer).setUint16(0, value, true);
  return makeTag(group, element, 'US', b);
}

function concatBytes(chunks: Uint8Array[]): Uint8Array {
  const total = chunks.reduce((s, c) => s + c.byteLength, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.byteLength;
  }
  return out;
}

function buildTestDicomCT(opts: {
  sopUid: string;
  seriesUid?: string;
  instanceNumber: number;
  rows?: number;
  cols?: number;
  numFrames?: number;
  ippZ?: number;
  pixelValueBase?: number;
  rescaleSlope?: number;
  rescaleIntercept?: number;
}): Uint8Array {
  const rows = opts.rows ?? 16;
  const cols = opts.cols ?? 16;
  const numFrames = opts.numFrames ?? 1;
  const seriesUid = opts.seriesUid ?? '1.2.826.0.1.3680043.8.498.100';
  const preamble = new Uint8Array(132);
  preamble.set(enc.encode('DICM'), 128);

  const pxCount = rows * cols * numFrames;
  const pxBytes = new Uint8Array(pxCount * 2);
  const pdv = new DataView(pxBytes.buffer);
  const base = opts.pixelValueBase ?? 100;
  for (let i = 0; i < pxCount; i++) {
    pdv.setInt16(i * 2, base + (i % 97), true);
  }

  const chunks: Uint8Array[] = [
    preamble,
    makeTag(0x0002, 0x0010, 'UI', padEvenAscii('1.2.840.10008.1.2.1', 0x00)),
    makeTag(0x0008, 0x0018, 'UI', padEvenAscii(opts.sopUid, 0x00)),
    makeTag(0x0008, 0x0060, 'CS', padEvenAscii('CT')),
    makeTag(0x0020, 0x000d, 'UI', padEvenAscii('1.2.826.0.1.3680043.8.498.1', 0x00)),
    makeTag(0x0020, 0x000e, 'UI', padEvenAscii(seriesUid, 0x00)),
    makeTag(0x0020, 0x0011, 'IS', padEvenAscii('1')),
    makeTag(0x0020, 0x0013, 'IS', padEvenAscii(String(opts.instanceNumber))),
    makeTag(0x0020, 0x0032, 'DS', padEvenAscii(`0\\0\\${(opts.ippZ ?? opts.instanceNumber * 2.5).toFixed(2)}`)),
    makeTag(0x0020, 0x0037, 'DS', padEvenAscii('1\\0\\0\\0\\1\\0')),
    makeUsTag(0x0028, 0x0002, 1),
    makeTag(0x0028, 0x0004, 'CS', padEvenAscii('MONOCHROME2')),
    ...(numFrames > 1 ? [makeTag(0x0028, 0x0008, 'IS', padEvenAscii(String(numFrames)))] : []),
    makeUsTag(0x0028, 0x0010, rows),
    makeUsTag(0x0028, 0x0011, cols),
    makeTag(0x0028, 0x0030, 'DS', padEvenAscii('0.75\\0.75')),
    makeUsTag(0x0028, 0x0100, 16),
    makeUsTag(0x0028, 0x0101, 16),
    makeUsTag(0x0028, 0x0102, 15),
    makeUsTag(0x0028, 0x0103, 1), // signed int16
    makeTag(0x0028, 0x1052, 'DS', padEvenAscii(String(opts.rescaleIntercept ?? -1024))),
    makeTag(0x0028, 0x1053, 'DS', padEvenAscii(String(opts.rescaleSlope ?? 1))),
    makeTag(0x0028, 0x1054, 'LO', padEvenAscii('HU')),
    makeTag(0x7fe0, 0x0010, 'OW', pxBytes),
  ];

  return concatBytes(chunks);
}

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
  releaseMprVolume('mpr_restore_doc');
});

describe('DICOM Scalability, Cache Restoration, & Authorized Audience Streaming Sync', () => {
  it('1. reloads an evicted slice from authorized disk source preserving bit-exact pixels, frame order, and modality units', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-dcm-evict-'));
    tempDirs.push(dir);

    const fileSpecs = Array.from({ length: 6 }, (_, i) => {
      const fileName = `slice_${i + 1}.dcm`;
      const bytes = buildTestDicomCT({
        sopUid: `1.2.826.99.1.${i + 1}`,
        instanceNumber: i + 1,
        rows: 16,
        cols: 16,
        ippZ: i * 3.0,
        pixelValueBase: 200 + i * 50,
        rescaleSlope: 2,
        rescaleIntercept: -500,
      });
      fs.writeFileSync(path.join(dir, fileName), bytes);
      return {
        fileName,
        canonicalPath: path.join(dir, fileName),
        sizeBytes: bytes.byteLength,
      };
    });

    const broker = new DicomStudyBroker();
    const studyToken = broker.registerDiskStudy({
      ownerWindowId: 10,
      realRoot: dir,
      files: fileSpecs.map((f) => ({
        canonicalPath: f.canonicalPath,
        relativePath: f.fileName,
        sizeBytes: f.sizeBytes,
      })),
    });

    // 16x16x2 bytes = 512 bytes per slice -> budget of 1100 bytes holds at most 2 slices at a time!
    const store = new DicomSliceStore({
      maxDecodedBytes: 1100,
      maxRawBytes: 2048,
      maxRawBytesPerDoc: 1024,
    });

    const doc = await loadDicomStudyFromSource({
      title: 'Eviction Test CT',
      fileManifest: fileSpecs.map((f) => ({ fileName: f.fileName, sizeBytes: f.sizeBytes })),
      studyToken,
      sourceKind: 'disk-backed',
      readFileBytes: async (fileName) => {
        const res = await broker.readFile({
          studyToken,
          fileName,
          role: 'studio',
          senderWebContentsId: 10,
        });
        return res.ok && res.bytes ? res.bytes : null;
      },
      onRelease: () => broker.revokeStudy(studyToken, 10),
      store,
    });

    expect(doc.slides).toHaveLength(6);
    const statsAfterLoad = store.getStats();
    expect(statsAfterLoad.totalBytes).toBeLessThanOrEqual(1100);
    expect(statsAfterLoad.evictionCount).toBeGreaterThanOrEqual(4);

    // Slice 1 was definitely evicted from decoded cache, yet hasSliceSource is true
    const firstKey = doc.slides[0].dicomMeta!.sliceKey;
    expect(store.getSlice(doc.id, firstKey)).toBeNull();
    expect(store.hasSliceSource(doc.id, firstKey)).toBe(true);

    const referenceFirst = parseDicomPart10(fs.readFileSync(fileSpecs[0].canonicalPath), {
      fileName: fileSpecs[0].fileName,
    }).frames[0];

    // Lazy restoration via ensureSlice returns exact pixels & metadata
    const restored = await store.ensureSlice(doc.id, firstKey);
    expect(restored).not.toBeNull();
    expect(Array.from(restored!.pixels!)).toEqual(Array.from(referenceFirst.pixels!));
    expect(restored!.meta.rescaleSlope).toBe(2);
    expect(restored!.meta.rescaleIntercept).toBe(-500);
    expect(restored!.meta.rescaleType).toBe('HU');
    expect(restored!.meta.instanceNumber).toBe(1);
    expect(store.getStats().redecodeCount).toBe(1);

    // Also verify multi-frame ordering & restoration bit-exactness across eviction
    const mfBytes = buildTestDicomCT({
      sopUid: '1.2.826.99.999',
      instanceNumber: 99,
      rows: 16,
      cols: 16,
      numFrames: 3,
      pixelValueBase: 700,
    });
    const mfParsed = parseDicomPart10(mfBytes, { fileName: 'multiframe.dcm' });
    const mfStore = new DicomSliceStore({ maxDecodedBytes: 1100 }); // forces eviction across 3 x 512B = 1536B frames
    mfStore.registerDocumentSource('mf_doc', {
      docId: 'mf_doc',
      sourceKind: 'blob-backed',
      fileManifest: [{ fileName: 'multiframe.dcm', sizeBytes: mfBytes.byteLength, sliceKeys: mfParsed.frames.map((f) => f.sliceKey) }],
      readFileBytes: async () => mfBytes,
    });
    mfStore.registerDocumentSlices('mf_doc', mfParsed.frames);
    expect(mfStore.getSlice('mf_doc', mfParsed.frames[0].sliceKey)).toBeNull();
    const restoredMf0 = await mfStore.ensureSlice('mf_doc', mfParsed.frames[0].sliceKey);
    expect(restoredMf0).not.toBeNull();
    expect(restoredMf0!.meta.frameIndex).toBe(0);
    expect(restoredMf0!.meta.totalFramesInInstance).toBe(3);
    expect(Array.from(restoredMf0!.pixels!)).toEqual(Array.from(mfParsed.frames[0].pixels!));
    mfStore.releaseDocument('mf_doc');

    store.releaseDocument(doc.id);
    expect(broker.getActiveStudyCount()).toBe(0);
  });

  it('2. cancels superseded slice restore cleanly during rapid navigation while resolving the final target slice', async () => {
    const store = new DicomSliceStore({ maxDecodedBytes: 1024 });
    const s1 = buildTestDicomCT({ sopUid: '1.2.3.1', instanceNumber: 1, pixelValueBase: 111 });
    const s2 = buildTestDicomCT({ sopUid: '1.2.3.2', instanceNumber: 2, pixelValueBase: 222 });
    const s3 = buildTestDicomCT({ sopUid: '1.2.3.3', instanceNumber: 3, pixelValueBase: 333 });

    const doc = loadDicomFilesIntoDocument(
      [
        { fileName: 's1.dcm', bytes: s1 },
        { fileName: 's2.dcm', bytes: s2 },
        { fileName: 's3.dcm', bytes: s3 },
      ],
      {
        store,
        blobSource: {
          sourceKind: 'blob-backed',
          readFileBytes: async (fileName, signal) => {
            await new Promise<void>((resolve, reject) => {
              const t = setTimeout(resolve, 25);
              signal?.addEventListener('abort', () => {
                clearTimeout(t);
                const err = new Error('Aborted read');
                err.name = 'AbortError';
                reject(err);
              });
            });
            return fileName === 's1.dcm' ? s1 : fileName === 's2.dcm' ? s2 : s3;
          },
        },
      }
    );

    const k1 = doc.slides[0].dicomMeta!.sliceKey;
    const k3 = doc.slides[2].dicomMeta!.sliceKey;
    // Slice 1 was evicted by slices 2 & 3 (512B * 3 > 1024B)
    expect(store.getSlice(doc.id, k1)).toBeNull();

    const ac1 = new AbortController();
    const acFinal = new AbortController();
    const p1 = store.ensureSlice(doc.id, k1, { signal: ac1.signal });
    ac1.abort();
    const p3 = store.ensureSlice(doc.id, k3, { signal: acFinal.signal });

    await expect(p1).rejects.toMatchObject({ name: 'AbortError' });
    const r3 = await p3;
    expect(r3).not.toBeNull();
    expect(r3!.meta.instanceNumber).toBe(3);

    store.releaseDocument(doc.id);
  });

  it('3. deduplicates concurrent requests for the same missing slice and isolates individual waiter cancellation', async () => {
    let readCalls = 0;
    let decodeCalls = 0;
    const store = new DicomSliceStore({
      maxDecodedBytes: 1024,
      decodeFile: async (_docId, fileName, bytes) => {
        decodeCalls += 1;
        return parseDicomPart10(bytes, { fileName });
      },
    });

    const f1 = buildTestDicomCT({ sopUid: '1.2.4.1', instanceNumber: 1 });
    const f2 = buildTestDicomCT({ sopUid: '1.2.4.2', instanceNumber: 2 });
    const f3 = buildTestDicomCT({ sopUid: '1.2.4.3', instanceNumber: 3 });

    const doc = loadDicomFilesIntoDocument(
      [
        { fileName: 'a1.dcm', bytes: f1 },
        { fileName: 'a2.dcm', bytes: f2 },
        { fileName: 'a3.dcm', bytes: f3 },
      ],
      {
        store,
        blobSource: {
          sourceKind: 'blob-backed',
          readFileBytes: async (fileName) => {
            readCalls += 1;
            await new Promise((r) => setTimeout(r, 20));
            return fileName === 'a1.dcm' ? f1 : fileName === 'a2.dcm' ? f2 : f3;
          },
        },
      }
    );

    const k1 = doc.slides[0].dicomMeta!.sliceKey;
    expect(store.getSlice(doc.id, k1)).toBeNull();

    const acWaiter1 = new AbortController();
    const p1 = store.ensureSlice(doc.id, k1, { signal: acWaiter1.signal });
    const p2 = store.ensureSlice(doc.id, k1);
    const p3 = store.ensureSlice(doc.id, k1);

    // Cancel waiter 1 while waiters 2 and 3 remain active -> underlying decode must finish!
    acWaiter1.abort();

    await expect(p1).rejects.toMatchObject({ name: 'AbortError' });
    const [r2, r3] = await Promise.all([p2, p3]);
    expect(readCalls).toBe(1);
    expect(decodeCalls).toBe(1);
    expect(r2).not.toBeNull();
    expect(r3).toBe(r2);

    store.releaseDocument(doc.id);
  });

  it('4. enforces bounded decoded and global/per-document raw-file memory across multiple open documents and releases raw bytes cleanly', async () => {
    const store = new DicomSliceStore({
      maxDecodedBytes: 1500, // ~2 slices
      maxRawBytes: 4000,
      maxRawBytesPerDoc: 2200,
    });

    const mkSeries = (prefix: string, count: number) =>
      Array.from({ length: count }, (_, i) => ({
        fileName: `${prefix}_${i}.dcm`,
        bytes: buildTestDicomCT({
          sopUid: `1.2.5.${prefix}.${i}`,
          instanceNumber: i + 1,
          rows: 16,
          cols: 16,
        }),
      }));

    const filesA = mkSeries('A', 4);
    const filesB = mkSeries('B', 4);

    // Register via loadDicomFilesIntoDocument (memory-only registers rawFiles under bounded policy)
    const docA = loadDicomFilesIntoDocument(filesA, { store });
    const docB = loadDicomFilesIntoDocument(filesB, { store });

    const st = store.getStats();
    expect(st.totalBytes).toBeLessThanOrEqual(1500);
    expect(st.rawBytesTotal).toBeLessThanOrEqual(4000);
    expect(st.rawEvictionCount).toBeGreaterThan(0);

    store.releaseDocument(docA.id);
    const afterA = store.getStats();
    expect(afterA.sliceCount).toBeLessThanOrEqual(2);

    store.releaseDocument(docB.id);
    const afterB = store.getStats();
    expect(afterB.sliceCount).toBe(0);
    expect(afterB.rawFileCount).toBe(0);
    expect(afterB.totalBytes).toBe(0);
    expect(afterB.rawBytesTotal).toBe(0);
    expect(afterB.sourceDocCount).toBe(0);
  });

  it('5. synchronizes a study exceeding 180 MiB (420 files / 210 MiB) to Audience without truncation or bulk Base64', async () => {
    const coordinator = new MultiDisplaySyncCoordinator('shared');
    const broker = new DicomStudyBroker();
    const audienceStore = new DicomSliceStore({ maxDecodedBytes: 16 * 1024 * 1024 });

    // Create 3 real slice files on disk and construct a 420-entry study descriptor exceeding 180 MiB totalBytes
    const sampleBytes = buildTestDicomCT({ sopUid: '1.2.6.0', instanceNumber: 1, pixelValueBase: 500 });
    const rawPerVirtualFile = 524_288; // 512 KiB * 420 = 210 MiB (> 180 MiB!)

    const studioDoc = createBlankDocument('210 MiB CT Study');
    studioDoc.sourceFormat = 'dicom';
    studioDoc.slides = Array.from({ length: 420 }, (_, i) => {
      const sliceBytes = i === 0 || i === 209 || i === 419
        ? buildTestDicomCT({ sopUid: `1.2.6.${i + 1}`, instanceNumber: i + 1, pixelValueBase: 100 + i })
        : sampleBytes;
      const meta = parseDicomPart10(sliceBytes, { fileName: `ct_${i + 1}.dcm` }).frames[0].meta;
      return {
        id: `sl_${i}`,
        index: i,
        title: `Slice ${i + 1}`,
        layout: 'blank' as const,
        hidden: false,
        background: { type: 'solid' as const, color: '#020617', opacity: 1 },
        elements: [],
        notes: '',
        animationsCount: 0,
        dicomMeta: meta,
      };
    });

    const manifest = studioDoc.slides.map((s) => ({
      fileName: s.dicomMeta!.fileName,
      sizeBytes: rawPerVirtualFile,
      sliceKeys: [s.dicomMeta!.sliceKey],
    }));

    const studyToken = broker.registerRelayStudy({
      ownerWindowId: 10,
      docId: studioDoc.id,
      fileManifest: manifest.map((m) => ({ fileName: m.fileName, sizeBytes: m.sizeBytes })),
    });

    let requestedRelayFiles: string[] = [];
    broker.setRelayCallbacks({
      onRelaySliceRequest: (ownerWin, req) => {
        expect(ownerWin).toBe(10);
        requestedRelayFiles.push(req.fileName);
        const match = /^ct_(\d+)\.dcm$/.exec(req.fileName);
        const idx = match ? Number(match[1]) : 1;
        const bytes = buildTestDicomCT({
          sopUid: `1.2.6.${idx}`,
          instanceNumber: idx,
          pixelValueBase: 100 + (idx - 1),
        });
        broker.resolveRelaySliceResponse(10, { requestId: req.requestId, ok: true, bytes });
        return true;
      },
      onRelayManifestCheckRequest: (ownerWin, req) => {
        expect(ownerWin).toBe(10);
        broker.resolveRelayManifestCheckResponse(10, {
          requestId: req.requestId,
          ok: true,
          verifiedFileCount: req.fileNames.length,
          missingFiles: [],
        });
        return true;
      },
    });

    const descriptor = {
      docId: studioDoc.id,
      syncGeneration: 1,
      studyToken,
      sourceKind: 'studio-relay' as const,
      expectedSliceCount: 420,
      expectedFileCount: 420,
      totalBytes: manifest.reduce((s, m) => s + m.sizeBytes, 0),
      fileManifest: manifest,
    };
    expect(descriptor.totalBytes).toBeGreaterThan(200 * 1024 * 1024);

    const basePresenter = {
      isPresenting: true,
      documentId: studioDoc.id,
      currentSlideIndex: 0,
      totalSlides: 420,
      outputState: 'normal' as const,
      showPointer: true,
      laserPoint: null,
      spotlightPoint: null,
      magnifierPoint: null,
      audienceDisplayId: 2,
      presenterDisplayId: 1,
      windowedAudience: true,
      mirrorMode: true,
      audienceConnected: true,
      audienceViewport: { zoom: 1, panX: 0, panY: 0 },
      dicomWindowLevel: { windowWidth: 1500, windowCenter: -600, presetId: 'lung' },
      dicomPrivacyMask: true,
      elapsedSeconds: 0,
      countdownSeconds: 900,
      timerRunning: false,
      hasPendingEdits: false,
    };

    const { outboundPayload } = coordinator.processStudioSync({
      document: studioDoc,
      dicomSync: descriptor,
      presenterState: basePresenter,
    });
    expect(outboundPayload.dicomSliceBuffers).toBeUndefined();
    expect(outboundPayload.dicomSync?.expectedFileCount).toBe(420);

    const statuses: DicomAudienceSyncStatus[] = [];
    const audCtrl = new AudienceDicomSyncController(
      {
        readDicomStudyFile: (req) =>
          broker.readFile({
            ...req,
            role: 'audience',
            senderWebContentsId: 20,
            getActiveAudienceSync: () => coordinator.getActiveDicomSync(),
          }),
        verifyDicomStudyManifest: (req) =>
          broker.verifyStudyManifest({
            ...req,
            role: 'audience',
            senderWebContentsId: 20,
            activeAudienceSync: coordinator.getActiveDicomSync(),
          }),
        onStatusChanged: (st) => statuses.push(st),
      },
      audienceStore
    );

    audCtrl.handleSync({
      doc: outboundPayload.document ?? studioDoc,
      descriptor: outboundPayload.dicomSync,
      activeSlideIndex: 0,
    });

    await viWaitUntil(() => audCtrl.getStatus().phase === 'ready');
    const stReady = audCtrl.getStatus();
    expect(stReady.verifiedFileCount).toBe(420);
    expect(stReady.expectedFileCount).toBe(420);
    expect(stReady.activeSliceReady).toBe(true);
    // Bounded on-demand transfer: did NOT transfer all 420 files upfront!
    expect(requestedRelayFiles.length).toBeLessThan(10);

    // Navigate to middle and last slice on Audience
    audCtrl.handleSync({ doc: studioDoc, activeSlideIndex: 209 });
    await viWaitUntil(() => Boolean(audienceStore.getSlice(studioDoc.id, studioDoc.slides[209].dicomMeta!.sliceKey)));
    audCtrl.handleSync({ doc: studioDoc, activeSlideIndex: 419 });
    await viWaitUntil(() => Boolean(audienceStore.getSlice(studioDoc.id, studioDoc.slides[419].dicomMeta!.sliceKey)));

    const lastSlice = audienceStore.getSlice(studioDoc.id, studioDoc.slides[419].dicomMeta!.sliceKey);
    expect(lastSlice).not.toBeNull();
    expect(lastSlice!.meta.instanceNumber).toBe(420);

    audCtrl.dispose();
    expect(audienceStore.getStats().sliceCount).toBe(0);
    broker.revokeStudy(studyToken);
  });

  it('6. explicitly detects incomplete Audience transfers when files are missing from manifest or deleted on disk', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-aud-incomp-'));
    tempDirs.push(dir);
    const f1Path = path.join(dir, 'im1.dcm');
    const f2Path = path.join(dir, 'im2.dcm');
    const b1 = buildTestDicomCT({ sopUid: '1.2.7.1', instanceNumber: 1 });
    const b2 = buildTestDicomCT({ sopUid: '1.2.7.2', instanceNumber: 2 });
    fs.writeFileSync(f1Path, b1);
    fs.writeFileSync(f2Path, b2);

    const broker = new DicomStudyBroker();
    const studyToken = broker.registerDiskStudy({
      ownerWindowId: 10,
      realRoot: dir,
      files: [
        { canonicalPath: f1Path, relativePath: 'im1.dcm', sizeBytes: b1.byteLength },
        { canonicalPath: f2Path, relativePath: 'im2.dcm', sizeBytes: b2.byteLength },
      ],
    });

    const doc = loadDicomFilesIntoDocument(
      [
        { fileName: 'im1.dcm', bytes: b1 },
        { fileName: 'im2.dcm', bytes: b2 },
      ],
      { store: new DicomSliceStore() }
    );
    const coord = new MultiDisplaySyncCoordinator('shared');
    const desc = buildAudienceDicomSyncDescriptor({
      doc,
      syncGeneration: 1,
      studyToken,
      sourceKind: 'disk-backed',
    });
    // Ensure descriptor fileManifest matches both files cleanly
    desc.fileManifest = [
      { fileName: 'im1.dcm', sizeBytes: b1.byteLength, sliceKeys: [doc.slides[0].dicomMeta!.sliceKey] },
      { fileName: 'im2.dcm', sizeBytes: b2.byteLength, sliceKeys: [doc.slides[1].dicomMeta!.sliceKey] },
    ];
    coord.processStudioSync({
      document: doc,
      dicomSync: desc,
      presenterState: createPresenterState(doc.id, 2),
    });

    // Delete file #2 before Audience verifies manifest!
    fs.unlinkSync(f2Path);

    const audStore = new DicomSliceStore();
    const audCtrl = new AudienceDicomSyncController(
      {
        readDicomStudyFile: (req) =>
          broker.readFile({
            ...req,
            role: 'audience',
            senderWebContentsId: 20,
            getActiveAudienceSync: () => coord.getActiveDicomSync(),
          }),
        verifyDicomStudyManifest: (req) =>
          broker.verifyStudyManifest({
            ...req,
            role: 'audience',
            senderWebContentsId: 20,
            activeAudienceSync: coord.getActiveDicomSync(),
          }),
      },
      audStore
    );

    audCtrl.handleSync({ doc, descriptor: desc, activeSlideIndex: 0 });
    await viWaitUntil(() => audCtrl.getStatus().phase === 'incomplete');
    expect(audCtrl.getStatus().phase).toBe('incomplete');
    expect(audCtrl.getStatus().missingFiles).toContain('im2.dcm');
    expect(audCtrl.getStatus().verifiedFileCount).toBe(1);

    // Also detect descriptor missing-slice mismatch synchronously
    const badDesc = { ...desc, syncGeneration: 2, fileManifest: [desc.fileManifest[0]] };
    audCtrl.handleSync({ doc, descriptor: badDesc, activeSlideIndex: 0 });
    expect(audCtrl.getStatus().phase).toBe('incomplete');
    expect(audCtrl.getStatus().missingFiles).toContain('im2.dcm');

    audCtrl.dispose();
  });

  it('7. aborts in-progress transfers when switching studies, rejects stale syncGeneration responses, and recovers after errors', async () => {
    const coord = new MultiDisplaySyncCoordinator('shared');
    const broker = new DicomStudyBroker({ relayTimeoutMs: 2000 });
    const audStore = new DicomSliceStore();

    const makeRelayDoc = (idTag: string) => {
      const b = buildTestDicomCT({ sopUid: `1.2.8.${idTag}`, instanceNumber: 1 });
      const doc = loadDicomFilesIntoDocument([{ fileName: `${idTag}.dcm`, bytes: b }], {
        store: new DicomSliceStore(),
      });
      const tok = broker.registerRelayStudy({
        ownerWindowId: 10,
        docId: doc.id,
        fileManifest: [{ fileName: `${idTag}.dcm`, sizeBytes: b.byteLength }],
      });
      const desc = {
        docId: doc.id,
        syncGeneration: idTag === 'A' ? 1 : 2,
        studyToken: tok,
        sourceKind: 'studio-relay' as const,
        expectedSliceCount: 1,
        expectedFileCount: 1,
        totalBytes: b.byteLength,
        fileManifest: [
          { fileName: `${idTag}.dcm`, sizeBytes: b.byteLength, sliceKeys: [doc.slides[0].dicomMeta!.sliceKey] },
        ],
      };
      return { doc, tok, desc, bytes: b };
    };

    const studyA = makeRelayDoc('A');
    const studyB = makeRelayDoc('B');

    let holdAResolve: ((res: { ok: boolean; bytes?: Uint8Array; requestId: string }) => void) | null = null;
    broker.setRelayCallbacks({
      onRelayManifestCheckRequest: (_w, req) => {
        broker.resolveRelayManifestCheckResponse(10, {
          requestId: req.requestId,
          ok: true,
          verifiedFileCount: req.fileNames.length,
          missingFiles: [],
        });
        return true;
      },
      onRelaySliceRequest: (_w, req) => {
        if (req.docId === studyA.doc.id) {
          // Deliberately stall Study A slice fetch while switching to Study B
          holdAResolve = (r) => broker.resolveRelaySliceResponse(10, r);
          return true;
        }
        broker.resolveRelaySliceResponse(10, {
          requestId: req.requestId,
          ok: true,
          bytes: studyB.bytes,
        });
        return true;
      },
    });

    const audCtrl = new AudienceDicomSyncController(
      {
        readDicomStudyFile: (req) =>
          broker.readFile({
            ...req,
            role: 'audience',
            senderWebContentsId: 20,
            getActiveAudienceSync: () => coord.getActiveDicomSync(),
          }),
        verifyDicomStudyManifest: (req) =>
          broker.verifyStudyManifest({
            ...req,
            role: 'audience',
            senderWebContentsId: 20,
            activeAudienceSync: coord.getActiveDicomSync(),
          }),
      },
      audStore
    );

    // Start Study A (syncGeneration = 1)
    coord.processStudioSync({
      document: studyA.doc,
      dicomSync: studyA.desc,
      presenterState: createPresenterState(studyA.doc.id, 1),
    });
    audCtrl.handleSync({ doc: studyA.doc, descriptor: studyA.desc, activeSlideIndex: 0 });
    await viWaitUntil(() => holdAResolve !== null);

    // Switch immediately to Study B (syncGeneration = 2) while Study A is in-flight!
    broker.cancelPendingRelayRequests({ belowSyncGeneration: 2 });
    coord.processStudioSync({
      document: studyB.doc,
      dicomSync: studyB.desc,
      presenterState: createPresenterState(studyB.doc.id, 1),
    });
    audCtrl.handleSync({ doc: studyB.doc, descriptor: studyB.desc, activeSlideIndex: 0 });

    await viWaitUntil(() => audCtrl.getStatus().phase === 'ready');
    expect(audCtrl.getStatus().docId).toBe(studyB.doc.id);
    expect(audCtrl.getStatus().syncGeneration).toBe(2);
    expect(audStore.getSlice(studyA.doc.id, studyA.doc.slides[0].dicomMeta!.sliceKey)).toBeNull();
    expect(audStore.getSlice(studyB.doc.id, studyB.doc.slides[0].dicomMeta!.sliceKey)).not.toBeNull();

    // Even if an attacker/stale caller tries to read Study A with generation 1 now, broker rejects it
    const staleAttempt = await broker.readFile({
      studyToken: studyA.tok,
      fileName: 'A.dcm',
      syncGeneration: 1,
      role: 'audience',
      senderWebContentsId: 20,
      getActiveAudienceSync: () => coord.getActiveDicomSync(),
    });
    expect(staleAttempt.ok).toBe(false);
    expect(staleAttempt.code).toBe('STALE_SYNC_GENERATION');

    // Now simulate failure and recovery on a new sync generation (generation 3)
    const failStudy = {
      ...studyB,
      desc: { ...studyB.desc, syncGeneration: 3 },
    };
    let failOnce = true;
    broker.setRelayCallbacks({
      onRelayManifestCheckRequest: (_w, req) => {
        broker.resolveRelayManifestCheckResponse(10, {
          requestId: req.requestId,
          ok: !failOnce,
          verifiedFileCount: failOnce ? 0 : 1,
          missingFiles: failOnce ? ['B.dcm'] : [],
        });
        failOnce = false;
        return true;
      },
      onRelaySliceRequest: (_w, req) => {
        broker.resolveRelaySliceResponse(10, { requestId: req.requestId, ok: true, bytes: studyB.bytes });
        return true;
      },
    });

    coord.processStudioSync({
      document: failStudy.doc,
      dicomSync: failStudy.desc,
      presenterState: createPresenterState(failStudy.doc.id, 1),
    });
    audCtrl.handleSync({ doc: failStudy.doc, descriptor: failStudy.desc, activeSlideIndex: 0 });
    await viWaitUntil(() => audCtrl.getStatus().phase === 'incomplete');

    // Recover when Studio issues retry sync generation 4
    const retryDesc = { ...studyB.desc, syncGeneration: 4 };
    coord.processStudioSync({
      document: failStudy.doc,
      dicomSync: retryDesc,
      presenterState: createPresenterState(failStudy.doc.id, 1),
    });
    audCtrl.handleSync({ doc: failStudy.doc, descriptor: retryDesc, activeSlideIndex: 0 });
    await viWaitUntil(() => audCtrl.getStatus().phase === 'ready');
    expect(audCtrl.getStatus().syncGeneration).toBe(4);
    expect(audCtrl.getStatus().activeSliceReady).toBe(true);

    audCtrl.dispose();
  });

  it('7b. cancelPendingRelayRequests excludeStudyTokens preserves active secondary pane relay requests while cancelling stale primary requests (Bug #5)', async () => {
    const broker = new DicomStudyBroker({ relayTimeoutMs: 2000 });
    const buildStudy = (tag: string, syncGeneration: number) => {
      const b = buildTestDicomCT({ sopUid: `1.2.8.sec.${tag}`, instanceNumber: 1 });
      const doc = loadDicomFilesIntoDocument([{ fileName: `${tag}.dcm`, bytes: b }], {
        store: new DicomSliceStore(),
      });
      const tok = broker.registerRelayStudy({
        ownerWindowId: 10,
        docId: doc.id,
        fileManifest: [{ fileName: `${tag}.dcm`, sizeBytes: b.byteLength }],
      });
      const desc = {
        docId: doc.id,
        syncGeneration,
        studyToken: tok,
        sourceKind: 'studio-relay' as const,
        expectedSliceCount: 1,
        expectedFileCount: 1,
        totalBytes: b.byteLength,
        fileManifest: [
          { fileName: `${tag}.dcm`, sizeBytes: b.byteLength, sliceKeys: [doc.slides[0].dicomMeta!.sliceKey] },
        ],
      };
      return { doc, tok, desc, bytes: b };
    };

    const primaryOld = buildStudy('P1', 1);
    const secondaryActive = buildStudy('S2', 1);

    const pendingRequests: Array<{ requestId: string; docId: string }> = [];
    broker.setRelayCallbacks({
      onRelayManifestCheckRequest: () => true,
      onRelaySliceRequest: (_w, req) => {
        pendingRequests.push({ requestId: req.requestId, docId: req.docId });
        return true;
      },
    });

    const pPrimary = broker.readFile({
      studyToken: primaryOld.tok,
      fileName: 'P1.dcm',
      syncGeneration: 1,
      role: 'audience',
      senderWebContentsId: 20,
      getActiveAudienceSync: () => primaryOld.desc,
    });
    const pSecondary = broker.readFile({
      studyToken: secondaryActive.tok,
      fileName: 'S2.dcm',
      syncGeneration: 1,
      role: 'audience',
      senderWebContentsId: 20,
      getActiveAudienceSync: () => secondaryActive.desc,
    });

    await viWaitUntil(() => pendingRequests.length === 2);

    // Cancel stale syncGeneration < 2 EXCEPT active secondary pane studyToken
    const cancelledCount = broker.cancelPendingRelayRequests({
      belowSyncGeneration: 2,
      excludeStudyTokens: new Set([secondaryActive.tok]),
    });
    expect(cancelledCount).toBe(1);

    const primaryRes = await pPrimary;
    expect(primaryRes.ok).toBe(false);
    expect(primaryRes.code).toBe('CANCELLED');

    // Secondary pane relay request was preserved and resolves cleanly when Studio sends bytes
    const secReq = pendingRequests.find((r) => r.docId === secondaryActive.doc.id)!;
    broker.resolveRelaySliceResponse(10, {
      requestId: secReq.requestId,
      ok: true,
      bytes: secondaryActive.bytes,
    });
    const secRes = await pSecondary;
    expect(secRes.ok).toBe(true);
    expect(secRes.bytes?.byteLength).toBe(secondaryActive.bytes.byteLength);
  });

  it('8. enforces strict role separation, capability scoping, path traversal blocking, and symlink escape rejection', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-broker-sec-'));
    const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-broker-out-'));
    tempDirs.push(dir, outsideDir);

    const realFile = path.join(dir, 'ok.dcm');
    const symFile = path.join(dir, 'sym.dcm');
    const outsideSecret = path.join(outsideDir, 'secret.dcm');
    const dcmBytes = buildTestDicomCT({ sopUid: '1.2.9.1', instanceNumber: 1 });
    fs.writeFileSync(realFile, dcmBytes);
    fs.writeFileSync(outsideSecret, dcmBytes);
    fs.symlinkSync(outsideSecret, symFile);

    const broker = new DicomStudyBroker();
    // Reject registering symlink pointing outside root
    expect(() =>
      broker.registerDiskStudy({
        ownerWindowId: 10,
        realRoot: dir,
        files: [{ canonicalPath: symFile, relativePath: 'sym.dcm', sizeBytes: dcmBytes.byteLength }],
      })
    ).toThrow();

    const token = broker.registerDiskStudy({
      ownerWindowId: 10,
      realRoot: dir,
      files: [{ canonicalPath: realFile, relativePath: 'ok.dcm', sizeBytes: dcmBytes.byteLength }],
    });

    // Replace ok.dcm with a symlink post-registration -> readFile must reject with SYMLINK_ESCAPE
    fs.unlinkSync(realFile);
    fs.symlinkSync(outsideSecret, realFile);
    const symRead = await broker.readFile({
      studyToken: token,
      fileName: 'ok.dcm',
      role: 'studio',
      senderWebContentsId: 10,
    });
    expect(symRead.ok).toBe(false);
    expect(symRead.code).toBe('SYMLINK_ESCAPE');

    // Different Studio window rejected
    const wrongWin = await broker.readFile({
      studyToken: token,
      fileName: 'ok.dcm',
      role: 'studio',
      senderWebContentsId: 99,
    });
    expect(wrongWin.ok).toBe(false);
    expect(wrongWin.code).toBe('UNAUTHORIZED');

    // IPC channel policy check: Audience blocked from Studio DICOM management channels; Studio blocked from Audience status channel
    const { pathToFileURL } = await import('node:url');
    const distIndexPath = path.resolve(process.cwd(), 'dist', 'index.html');
    const baseUrl = pathToFileURL(distIndexPath).href;
    const studioWin = {
      id: 1,
      isDestroyed: () => false,
      webContents: { id: 10, isDestroyed: () => false, mainFrame: { url: baseUrl, parent: null } },
    };
    const audienceWin = {
      id: 2,
      isDestroyed: () => false,
      webContents: { id: 20, isDestroyed: () => false, mainFrame: { url: `${baseUrl}#audience`, parent: null } },
    };
    const guard = new IpcAuthorizationGuard({
      getStudioWindow: () => studioWin,
      getAudienceWindows: () => [audienceWin],
      isAllowedUrl: (u) => isAllowedRendererUrl(u, { distIndexPath }),
    });

    expect(() =>
      guard.authorizeEvent('dicom:register-relay-study', {
        sender: audienceWin.webContents,
        senderFrame: audienceWin.webContents.mainFrame,
      })
    ).toThrow(IpcAuthorizationError);

    expect(() =>
      guard.authorizeEvent('dicom:release-study', {
        sender: audienceWin.webContents,
        senderFrame: audienceWin.webContents.mainFrame,
      })
    ).toThrow(IpcAuthorizationError);

    expect(() =>
      guard.authorizeEvent('audience:dicom-sync-status', {
        sender: studioWin.webContents,
        senderFrame: studioWin.webContents.mainFrame,
      })
    ).toThrow(IpcAuthorizationError);

    expect(
      guard.authorizeEvent('dicom:read-study-file', {
        sender: audienceWin.webContents,
        senderFrame: audienceWin.webContents.mainFrame,
      }).role
    ).toBe('audience');

    expect(() =>
      assertValidDicomStudyFileRequest({ studyToken: token, fileName: '../../etc/passwd' })
    ).toThrow(IpcAuthorizationError);
  });

  it('9. restores evicted slices before building 3D MPR volume and verifies repeated open/close stability across 10 cycles', async () => {
    const store = new DicomSliceStore({ maxDecodedBytes: 1200 }); // forces eviction on 6 x 512B = 3072B series!
    const rawEntries = Array.from({ length: 6 }, (_, i) => ({
      fileName: `mpr_${i + 1}.dcm`,
      bytes: buildTestDicomCT({
        sopUid: `1.2.10.${i + 1}`,
        instanceNumber: i + 1,
        rows: 16,
        cols: 16,
        ippZ: i * 2.0,
        pixelValueBase: 300 + i * 25,
      }),
    }));

    for (let cycle = 0; cycle < 10; cycle++) {
      const doc = loadDicomFilesIntoDocument(rawEntries, {
        store,
        blobSource: {
          sourceKind: 'blob-backed',
          readFileBytes: async (fileName) => rawEntries.find((e) => e.fileName === fileName)?.bytes ?? null,
        },
      });
      const parsedFrames = rawEntries.flatMap((e) => parseDicomPart10(e.bytes, { fileName: e.fileName }).frames);

      // Because maxDecodedBytes = 1200, early slices were evicted!
      expect(store.getSlice(doc.id, parsedFrames[0].sliceKey)).toBeNull();

      // Preflight geometry validation ignoring missing pixels succeeds
      const preCompat = validateSeriesForMpr(
        parsedFrames.map((f) => ({ meta: f.meta })),
        { ignoreMissingPixels: true }
      );
      expect(preCompat.compatible).toBe(true);

      // Restore missing slices into fullStore (simulating MprViewer restore when slices are evicted)
      const fullStore = new DicomSliceStore({ maxDecodedBytes: 64 * 1024 });
      fullStore.registerDocumentSource(doc.id, {
        docId: doc.id,
        sourceKind: 'blob-backed',
        fileManifest: rawEntries.map((e, i) => ({
          fileName: e.fileName,
          sizeBytes: e.bytes.byteLength,
          sliceKeys: [parsedFrames[i].sliceKey],
        })),
        readFileBytes: async (fileName) => rawEntries.find((e) => e.fileName === fileName)?.bytes ?? null,
      });
      fullStore.indexDocumentSlicesWithoutDecoding(doc.id, parsedFrames);
      const restoredMap = await fullStore.ensureSlices(
        doc.id,
        parsedFrames.map((f) => f.sliceKey),
        { concurrency: 3 }
      );
      expect(restoredMap.size).toBe(6);

      const sliceInputs = parsedFrames.map((f) => {
        const s = restoredMap.get(f.sliceKey)!;
        return { meta: s.meta, pixels: s.pixels };
      });
      const vol = getOrBuildMprVolume('mpr_restore_doc', parsedFrames[0].meta.seriesInstanceUid, sliceInputs);
      expect(vol.dims).toEqual([16, 16, 6]);
      expect(vol.isHounsfield).toBe(true);

      fullStore.releaseDocument(doc.id);
      releaseMprVolume('mpr_restore_doc');
      store.releaseDocument(doc.id);
      expect(getMprVolumeCacheStats().volumeCount).toBe(0);
    }

    expect(store.getStats().sliceCount).toBe(0);
    expect(store.getStats().rawFileCount).toBe(0);
    expect(store.getStats().totalBytes).toBe(0);
    expect(store.getStats().rawBytesTotal).toBe(0);
    expect(store.getStats().sourceDocCount).toBe(0);
  });

  it('10. removes all doc and caller AbortSignal listeners across success, error, cancellation, and multi-doc isolation', async () => {
    const nativeAdd = AbortSignal.prototype.addEventListener;
    const nativeRemove = AbortSignal.prototype.removeEventListener;
    const trackedBySignal = new WeakMap<AbortSignal, Set<EventListenerOrEventListenerObject>>();
    let netRegistrations = 0;

    AbortSignal.prototype.addEventListener = function (type: string, listener: any, opts?: any) {
      if (type === 'abort' && listener) {
        let set = trackedBySignal.get(this);
        if (!set) {
          set = new Set();
          trackedBySignal.set(this, set);
        }
        if (!set.has(listener)) {
          set.add(listener);
          netRegistrations += 1;
          if (opts && typeof opts === 'object' && opts.once) {
            const wrapped = () => {
              if (set?.delete(listener)) netRegistrations = Math.max(0, netRegistrations - 1);
            };
            nativeAdd.call(this, 'abort', wrapped, { once: true });
          }
        }
      }
      return nativeAdd.call(this, type, listener, opts);
    };
    AbortSignal.prototype.removeEventListener = function (type: string, listener: any, opts?: any) {
      if (type === 'abort' && listener) {
        const set = trackedBySignal.get(this);
        if (set?.delete(listener)) {
          netRegistrations = Math.max(0, netRegistrations - 1);
        }
      }
      return nativeRemove.call(this, type, listener, opts);
    };

    try {
      // maxDecodedBytes = 1024 -> holds at most 2 x 512-byte slices at a time; cycling 3 slices guarantees eviction
      const store = new DicomSliceStore({ maxDecodedBytes: 1024, maxRawBytes: 1024, maxRawBytesPerDoc: 512 });
      const b1 = buildTestDicomCT({ sopUid: '1.2.11.1', instanceNumber: 1, pixelValueBase: 50 });
      const b2 = buildTestDicomCT({ sopUid: '1.2.11.2', instanceNumber: 2, pixelValueBase: 90 });
      const b3 = buildTestDicomCT({ sopUid: '1.2.11.3', instanceNumber: 3, pixelValueBase: 130 });
      const p1 = parseDicomPart10(b1, { fileName: 's1.dcm' }).frames[0];
      const p2 = parseDicomPart10(b2, { fileName: 's2.dcm' }).frames[0];
      const p3 = parseDicomPart10(b3, { fileName: 's3.dcm' }).frames[0];

      let failNext = false;
      store.registerDocumentSource('docA', {
        docId: 'docA',
        sourceKind: 'disk-backed',
        fileManifest: [
          { fileName: 's1.dcm', sizeBytes: b1.byteLength, sliceKeys: [p1.sliceKey] },
          { fileName: 's2.dcm', sizeBytes: b2.byteLength, sliceKeys: [p2.sliceKey] },
          { fileName: 's3.dcm', sizeBytes: b3.byteLength, sliceKeys: [p3.sliceKey] },
        ],
        readFileBytes: async (fileName) => {
          await new Promise((r) => setTimeout(r, 4));
          if (failNext) throw new Error('Simulated read failure');
          if (fileName === 's1.dcm') return b1;
          if (fileName === 's2.dcm') return b2;
          return b3;
        },
      });
      store.indexDocumentSlicesWithoutDecoding('docA', [
        { sliceKey: p1.sliceKey, meta: p1.meta },
        { sliceKey: p2.sliceKey, meta: p2.meta },
        { sliceKey: p3.sliceKey, meta: p3.meta },
      ]);

      store.registerDocumentSource('docB', {
        docId: 'docB',
        sourceKind: 'disk-backed',
        fileManifest: [{ fileName: 's1.dcm', sizeBytes: b1.byteLength, sliceKeys: [p1.sliceKey] }],
        readFileBytes: async () => b1,
      });
      store.indexDocumentSlicesWithoutDecoding('docB', [{ sliceKey: p1.sliceKey, meta: p1.meta }]);

      const baselineListeners = netRegistrations;

      // 42 repeated restorations cycling s1 -> s2 -> s3 -> ... ends on s3 (index 41 % 3 === 2), so s1 is evicted!
      const keys = [p1.sliceKey, p2.sliceKey, p3.sliceKey];
      for (let i = 0; i < 42; i++) {
        const key = keys[i % 3];
        const ac = new AbortController();
        const res = await store.ensureSlice('docA', key, { signal: ac.signal });
        expect(res?.pixels).toBeDefined();
      }
      expect(netRegistrations).toBe(baselineListeners);
      expect(store.getSlice('docA', p1.sliceKey)).toBeNull();

      // Error path cleans listeners (p1 was evicted by loading p2 & p3)
      failNext = true;
      await expect(store.ensureSlice('docA', p1.sliceKey)).rejects.toThrow('Simulated read failure');
      expect(netRegistrations).toBe(baselineListeners);

      // Explicit caller cancellation cleans listeners
      failNext = false;
      const cancelAc = new AbortController();
      const pending = store.ensureSlice('docA', p1.sliceKey, { signal: cancelAc.signal });
      cancelAc.abort();
      await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
      expect(netRegistrations).toBe(baselineListeners);

      // Releasing docA does not break docB restoration, and leaves zero active listeners
      store.releaseDocument('docA');
      const docBRes = await store.ensureSlice('docB', p1.sliceKey);
      expect(docBRes?.pixels).toBeDefined();
      store.releaseDocument('docB');
      expect(netRegistrations).toBe(baselineListeners);
    } finally {
      AbortSignal.prototype.addEventListener = nativeAdd;
      AbortSignal.prototype.removeEventListener = nativeRemove;
    }
  });

  it('11. detects same-size file replacement (header & interior pixels), size change, deletion, symlink swap, and async close', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-broker-integrity-'));
    const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-broker-out-'));
    tempDirs.push(dir, outsideDir);

    // 140x140 int16 ~ 39.2 KiB > 32 KiB bounded sample threshold to exercise 8-window interior sampling too!
    const largeBytes = buildTestDicomCT({
      sopUid: '1.2.12.1',
      instanceNumber: 1,
      rows: 140,
      cols: 140,
      pixelValueBase: 300,
    });
    const smallBytes = buildTestDicomCT({ sopUid: '1.2.12.2', instanceNumber: 2, rows: 16, cols: 16, pixelValueBase: 100 });
    const fLarge = path.join(dir, 'large.dcm');
    const fSmall = path.join(dir, 'small.dcm');
    fs.writeFileSync(fLarge, largeBytes);
    fs.writeFileSync(fSmall, smallBytes);

    let readDelayMs = 0;
    const broker = new DicomStudyBroker();
    const token = broker.registerDiskStudy({
      ownerWindowId: 12,
      realRoot: dir,
      files: [
        { canonicalPath: fLarge, relativePath: 'large.dcm', sizeBytes: largeBytes.byteLength },
        { canonicalPath: fSmall, relativePath: 'small.dcm', sizeBytes: smallBytes.byteLength },
      ],
    });

    // Unmodified read succeeds cleanly
    const okRead = await broker.readFile({ studyToken: token, fileName: 'large.dcm', role: 'studio', senderWebContentsId: 12 });
    expect(okRead.ok).toBe(true);
    expect(okRead.bytes?.byteLength).toBe(largeBytes.byteLength);

    // 1) Same-size interior pixel modification on a >32 KiB file
    const tamperedInterior = new Uint8Array(largeBytes);
    const midOff = Math.floor(tamperedInterior.byteLength / 2);
    tamperedInterior[midOff] = (tamperedInterior[midOff] + 77) & 0xff;
    // Also place a byte near the 8th window & verify even 1 interior byte inside a sampled window OR <=4MiB full SHA catches it
    fs.writeFileSync(fLarge, tamperedInterior);
    const modRead = await broker.readFile({ studyToken: token, fileName: 'large.dcm', role: 'studio', senderWebContentsId: 12 });
    expect(modRead.ok).toBe(false);
    expect(modRead.code).toBe('SOURCE_MODIFIED');

    // Restore original fLarge, tamper same-size header on fSmall with identical byte length & check verifyStudyManifest
    fs.writeFileSync(fLarge, largeBytes);
    const origManifest = await broker.verifyStudyManifest({ studyToken: token, role: 'studio', senderWebContentsId: 12 });
    expect(origManifest.ok).toBe(true);

    const sameSizeSmall = new Uint8Array(smallBytes);
    sameSizeSmall[sameSizeSmall.byteLength - 5] ^= 0x55;
    fs.writeFileSync(fSmall, sameSizeSmall);
    const modManifest = await broker.verifyStudyManifest({ studyToken: token, role: 'studio', senderWebContentsId: 12 });
    expect(modManifest.ok).toBe(false);
    expect(modManifest.code).toBe('SOURCE_MODIFIED');
    expect(modManifest.missingFiles).toContain('small.dcm');

    // Size change -> SOURCE_MODIFIED
    fs.writeFileSync(fSmall, new Uint8Array(smallBytes.byteLength + 16));
    const sizeRead = await broker.readFile({ studyToken: token, fileName: 'small.dcm', role: 'studio', senderWebContentsId: 12 });
    expect(sizeRead.ok).toBe(false);
    expect(sizeRead.code).toBe('SOURCE_MODIFIED');

    // Symlink swap -> SYMLINK_ESCAPE
    const secretFile = path.join(outsideDir, 'outside.dcm');
    fs.writeFileSync(secretFile, largeBytes);
    fs.unlinkSync(fSmall);
    fs.symlinkSync(secretFile, fSmall);
    const symRead = await broker.readFile({ studyToken: token, fileName: 'small.dcm', role: 'studio', senderWebContentsId: 12 });
    expect(symRead.ok).toBe(false);
    expect(symRead.code).toBe('SYMLINK_ESCAPE');

    // Deletion -> NOT_FOUND
    fs.unlinkSync(fSmall);
    const delRead = await broker.readFile({ studyToken: token, fileName: 'small.dcm', role: 'studio', senderWebContentsId: 12 });
    expect(delRead.ok).toBe(false);
    expect(delRead.code).toBe('NOT_FOUND');

    // Study closure during async read -> CANCELLED (via custom delayed read)
    const asyncBroker = new DicomStudyBroker({
      fsOps: {
        existsSync: (p) => fs.existsSync(p),
        realpathSync: (p) => fs.realpathSync(p),
        lstatSync: (p) => fs.lstatSync(p),
        statSync: (p) => fs.statSync(p),
        readFile: async (p) => {
          await new Promise((r) => setTimeout(r, readDelayMs));
          return new Uint8Array(fs.readFileSync(p));
        },
      },
    });
    const asyncTok = asyncBroker.registerDiskStudy({
      ownerWindowId: 20,
      realRoot: dir,
      files: [{ canonicalPath: fLarge, relativePath: 'large.dcm', sizeBytes: largeBytes.byteLength }],
    });
    readDelayMs = 40;
    const inflight = asyncBroker.readFile({ studyToken: asyncTok, fileName: 'large.dcm', role: 'studio', senderWebContentsId: 20 });
    setTimeout(() => asyncBroker.revokeStudy(asyncTok), 10);
    const closedRes = await inflight;
    expect(closedRes.ok).toBe(false);
    expect(closedRes.code).toBe('CANCELLED');
  });

  it('12. propagates real worker cancellation, terminates busy workers, discards stale results, and shuts down cleanly', async () => {
    const sentMessages: Array<{ workerIdx: number; type: string; jobId: number }> = [];
    const terminatedWorkers: number[] = [];
    let nextWorkerIdx = 0;

    class MockDecodeWorker {
      public readonly idx = ++nextWorkerIdx;
      public onmessage: ((ev: { data: any }) => void) | null = null;
      public onerror: ((ev: any) => void) | null = null;
      public terminated = false;

      postMessage(msg: any) {
        if (this.terminated) return;
        sentMessages.push({ workerIdx: this.idx, type: msg.type, jobId: msg.jobId });
        if (msg.type === 'decode') {
          if (msg.fileName.startsWith('slow_')) {
            // Do not finish immediately unless never cancelled — simulate slow worker
            setTimeout(() => {
              // Simulate a rogue delayed reply reaching after terminate would be ignored
              if (!this.terminated) {
                const parsed = parseDicomPart10(new Uint8Array(msg.buffer), { fileName: msg.fileName });
                this.onmessage?.({ data: { jobId: msg.jobId, ok: true, parsed } });
              }
            }, 80);
          } else {
            setTimeout(() => {
              if (!this.terminated) {
                const parsed = parseDicomPart10(new Uint8Array(msg.buffer), { fileName: msg.fileName });
                this.onmessage?.({ data: { jobId: msg.jobId, ok: true, parsed } });
              }
            }, 5);
          }
        }
      }

      terminate() {
        if (!this.terminated) {
          this.terminated = true;
          terminatedWorkers.push(this.idx);
        }
      }
    }

    const origWindow = (globalThis as any).window;
    const origWorker = (globalThis as any).Worker;
    (globalThis as any).window = {};
    (globalThis as any).Worker = MockDecodeWorker;

    try {
      const pool = new DicomDecodeWorkerPool(1);
      const docABytes = buildTestDicomCT({ sopUid: '1.2.13.1', instanceNumber: 1, pixelValueBase: 400 });
      const docBBytes = buildTestDicomCT({ sopUid: '1.2.13.2', instanceNumber: 1, pixelValueBase: 800 });

      const pA = pool.decodeDicomFile('doc_A', 'slow_A.dcm', docABytes, { priority: 'high' });
      const pB = pool.decodeDicomFile('doc_B', 'fast_B.dcm', docBBytes, { priority: 'high' });

      // Ensure doc_A job reached worker #1
      await viWaitUntil(() => sentMessages.some((m) => m.type === 'decode' && m.workerIdx === 1));

      // Cancel doc_A while worker #1 is busy decoding it
      const cancelledCount = pool.cancelDocument('doc_A');
      expect(cancelledCount).toBe(1);
      await expect(pA).rejects.toMatchObject({ name: 'AbortError' });

      // Pool must have sent explicit cancel AND terminated worker #1, spawning fresh worker #2 for doc_B
      expect(sentMessages.some((m) => m.type === 'cancel' && m.workerIdx === 1)).toBe(true);
      expect(terminatedWorkers).toContain(1);
      const statsAfterCancel = pool.getWorkerStats();
      expect(statsAfterCancel.cancelledActiveJobs).toBe(1);
      expect(statsAfterCancel.workerRecycles).toBe(1);

      const resB = await pB;
      expect(resB.frames[0].meta.sopInstanceUid).toBe('1.2.13.2');
      expect(resB.frames[0].pixels).toBeDefined();

      // Test AbortSignal cancelling an active in-flight job too
      const ac = new AbortController();
      const pC = pool.decodeDicomFile('doc_C', 'slow_C.dcm', docABytes, { signal: ac.signal });
      await viWaitUntil(() => sentMessages.filter((m) => m.type === 'decode').length >= 3);
      ac.abort();
      await expect(pC).rejects.toMatchObject({ name: 'AbortError' });
      expect(pool.getWorkerStats().cancelledActiveJobs).toBe(2);

      // Clean shutdown terminates all remaining workers
      pool.dispose();
      const finalStats = pool.getWorkerStats();
      expect(finalStats.workerCount).toBe(0);
      expect(finalStats.activeJobs).toBe(0);
      expect(finalStats.queuedJobs).toBe(0);
    } finally {
      if (origWindow === undefined) delete (globalThis as any).window;
      else (globalThis as any).window = origWindow;
      if (origWorker === undefined) delete (globalThis as any).Worker;
      else (globalThis as any).Worker = origWorker;
    }
  });

  it('[BUG-01] preserves Int8Array signed 8-bit DICOM pixels through worker transferable isolation', async () => {
    const signedBytes = new Uint8Array([0x88, 0xff, 0x00, 0x78]); // Int8: -120, -1, 0, 120
    const preamble = new Uint8Array(132);
    preamble.set(enc.encode('DICM'), 128);
    const dcmBytes = concatBytes([
      preamble,
      makeTag(0x0002, 0x0010, 'UI', padEvenAscii('1.2.840.10008.1.2.1', 0x00)),
      makeTag(0x0008, 0x0018, 'UI', padEvenAscii('1.2.840.99.8.1', 0x00)),
      makeTag(0x0008, 0x0060, 'CS', padEvenAscii('OT')),
      makeUsTag(0x0028, 0x0002, 1),
      makeTag(0x0028, 0x0004, 'CS', padEvenAscii('MONOCHROME2')),
      makeUsTag(0x0028, 0x0010, 2),
      makeUsTag(0x0028, 0x0011, 2),
      makeUsTag(0x0028, 0x0100, 8),
      makeUsTag(0x0028, 0x0101, 8),
      makeUsTag(0x0028, 0x0102, 7),
      makeUsTag(0x0028, 0x0103, 1), // signed 8-bit
      makeTag(0x7fe0, 0x0010, 'OB', signedBytes),
    ]);

    const origSelf = (globalThis as any).self;
    let capturedMsg: any = null;
    const mockScope: any = {
      onmessage: null,
      postMessage(msg: any) {
        capturedMsg = msg;
      },
    };
    (globalThis as any).self = mockScope;
    vi.resetModules();
    try {
      await import('../src/engine/dicom/dicomDecodeWorker');
      mockScope.onmessage({
        data: {
          type: 'decode',
          jobId: 1,
          fileName: 'signed8.dcm',
          buffer: dcmBytes.buffer.slice(0),
        },
      });
      expect(capturedMsg?.ok).toBe(true);
      const px = capturedMsg.parsed.frames[0].pixels;
      expect(px).toBeInstanceOf(Int8Array);
      expect(Array.from(px)).toEqual([-120, -1, 0, 120]);
    } finally {
      if (origSelf === undefined) delete (globalThis as any).self;
      else (globalThis as any).self = origSelf;
      vi.resetModules();
    }
  });

  it('[BUG-04] exports DICOM slides to image & PDF with rendered pixels instead of blank #020617 backdrop', async () => {
    const dcmBytes = buildTestDicomCT({
      sopUid: '1.2.840.99.4.1',
      instanceNumber: 1,
      rows: 8,
      cols: 8,
      pixelValueBase: 1400, // bright signal
      rescaleIntercept: -1024,
      rescaleSlope: 1,
    });
    const store = new DicomSliceStore({ maxDecodedBytes: 4 * 1024 * 1024 });
    const doc = loadDicomFilesIntoDocument([{ fileName: 'export.dcm', bytes: dcmBytes }], {
      title: 'ExportDICOM',
      store,
    });
    const putImageDataCalls: Uint8ClampedArray[] = [];
    const origDoc = (globalThis as { document?: unknown }).document;
    const makeMockCanvas = () => {
      const c: any = {
        width: 0,
        height: 0,
        getContext: () => ({
          setTransform: () => {},
          save: () => {},
          restore: () => {},
          beginPath: () => {},
          moveTo: () => {},
          lineTo: () => {},
          stroke: () => {},
          fill: () => {},
          arc: () => {},
          rect: () => {},
          clip: () => {},
          fillRect: () => {},
          strokeRect: () => {},
          drawImage: () => {},
          translate: () => {},
          rotate: () => {},
          scale: () => {},
          fillText: () => {},
          measureText: (t: string) => ({ width: t.length * 6 }),
          createImageData: (w: number, h: number) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
          putImageData: (imgData: { data: Uint8ClampedArray }) => {
            putImageDataCalls.push(new Uint8ClampedArray(imgData.data));
          },
          font: '',
          fillStyle: '',
          strokeStyle: '',
          lineWidth: 1,
          lineCap: 'round',
          lineJoin: 'round',
          globalAlpha: 1,
          filter: 'none',
        }),
        toBlob: (cb: (b: Blob | null) => void, type?: string) => {
          const valid1x1Png = Uint8Array.from(
            Buffer.from(
              'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7Z0aoAAAAASUVORK5CYII=',
              'base64'
            )
          );
          cb(new Blob([valid1x1Png], { type: type || 'image/png' }));
        },
      };
      return c;
    };
    (globalThis as { document?: unknown }).document = {
      createElement: () => makeMockCanvas(),
    };
    try {
      const imgBytes = await exportSlideToImageBytes(doc, 0, 'png', 1, undefined, {
        dicomStore: store,
        dicomWindowLevel: { windowWidth: 400, windowCenter: 40, invert: false, presetId: 'softTissue' },
      });
      expect(imgBytes.byteLength).toBeGreaterThan(0);
      expect(putImageDataCalls.length).toBeGreaterThan(0);
      const maxChannel = Math.max(...Array.from(putImageDataCalls[0]));
      expect(maxChannel).toBeGreaterThan(100);

      const pdfBytes = await exportSlidesToPdfBytes(doc, {
        slideIndices: [0],
        scaleFactor: 1,
        includeAnnotations: false,
        annotationsBySlide: {},
        dicomStore: store,
      });
      expect(pdfBytes.byteLength).toBeGreaterThan(100);
    } finally {
      store.releaseDocument(doc.id);
      if (origDoc === undefined) delete (globalThis as { document?: unknown }).document;
      else (globalThis as { document?: unknown }).document = origDoc;
    }
  });

  it('[BUG-09] loadDicomStudyFromSource bounds decoded RAM within store budget and restores stripped slices lazily', async () => {
    const fileMap = new Map<string, Uint8Array>();
    const manifest: Array<{ fileName: string; sizeBytes: number }> = [];
    for (let i = 1; i <= 20; i++) {
      const name = `slice_${String(i).padStart(2, '0')}.dcm`;
      const dcm = buildTestDicomCT({
        sopUid: `1.2.840.99.9.${i}`,
        instanceNumber: i,
        rows: 16,
        cols: 16, // 512 bytes/slice -> 20 slices = 10,240 bytes
        ippZ: i * 2.5,
        pixelValueBase: 200 + i * 10,
      });
      fileMap.set(name, dcm);
      manifest.push({ fileName: name, sizeBytes: dcm.byteLength });
    }
    const tightStore = new DicomSliceStore({ maxDecodedBytes: 4096, maxRawBytes: 32768 });
    const doc = await loadDicomStudyFromSource({
      title: 'BoundedLoad',
      fileManifest: manifest,
      sourceKind: 'disk-backed',
      store: tightStore,
      readFileBytes: async (fileName) => fileMap.get(fileName) ?? null,
    });
    expect(doc.slides).toHaveLength(20);
    const stats = tightStore.getStats();
    expect(stats.totalBytes).toBeLessThanOrEqual(4096);
    expect(stats.sliceCount).toBeLessThan(20);
    expect(stats.indexedSliceCount).toBe(20);

    // Restoring every slide lazily yields exact pixel values
    const restoredLast = await tightStore.ensureSlice(doc.id, doc.slides[19].dicomMeta!.sliceKey);
    expect(restoredLast?.pixels?.[0]).toBe(400);
    tightStore.releaseDocument(doc.id);
  });

  it('[BUG-06] authorizes secondary multi-pane DICOM study tokens via getActiveDicomSyncForToken while rejecting closed/revoked studies', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-dcm-multi-'));
    tempDirs.push(dir);
    const primDcm = buildTestDicomCT({ sopUid: '1.2.840.99.6.1', instanceNumber: 1, pixelValueBase: 300 });
    const secDcm = buildTestDicomCT({ sopUid: '1.2.840.99.6.2', instanceNumber: 1, pixelValueBase: 600 });
    const realDir = fs.realpathSync(dir);
    const primPath = path.join(realDir, 'primary.dcm');
    const secPath = path.join(realDir, 'secondary.dcm');
    fs.writeFileSync(primPath, primDcm);
    fs.writeFileSync(secPath, secDcm);

    const broker = new DicomStudyBroker();
    const primToken = broker.registerDiskStudy({
      ownerWindowId: 10,
      realRoot: realDir,
      files: [{ canonicalPath: primPath, relativePath: 'primary.dcm', sizeBytes: primDcm.byteLength }],
    });
    const secToken = broker.registerDiskStudy({
      ownerWindowId: 10,
      realRoot: realDir,
      files: [{ canonicalPath: secPath, relativePath: 'secondary.dcm', sizeBytes: secDcm.byteLength }],
    });

    const coordinator = new MultiDisplaySyncCoordinator('shared');
    const primDoc = createBlankDocument('PrimaryCT');
    primDoc.sourceFormat = 'dicom';
    const secDoc = createBlankDocument('SecondaryMR');
    secDoc.sourceFormat = 'dicom';

    const primDesc = {
      docId: primDoc.id,
      studyToken: primToken,
      sourceKind: 'disk-backed' as const,
      syncGeneration: 1,
      expectedSliceCount: 1,
      expectedFileCount: 1,
      totalBytes: primDcm.byteLength,
      fileManifest: [{ fileName: 'primary.dcm', sizeBytes: primDcm.byteLength, sliceKeys: ['primary.dcm#0'] }],
    };
    const secDesc = {
      docId: secDoc.id,
      studyToken: secToken,
      sourceKind: 'disk-backed' as const,
      syncGeneration: 2,
      expectedSliceCount: 1,
      expectedFileCount: 1,
      totalBytes: secDcm.byteLength,
      fileManifest: [{ fileName: 'secondary.dcm', sizeBytes: secDcm.byteLength, sliceKeys: ['secondary.dcm#0'] }],
    };

    coordinator.processStudioSync({
      document: primDoc,
      additionalDocuments: { [secDoc.id]: secDoc },
      dicomSync: primDesc,
      additionalDicomSyncs: { [secDoc.id]: secDesc },
      presenterState: {
        ...createPresenterState(primDoc.id, 1),
        multiPane: {
          layout: '1x2',
          activePaneId: 'pane-1',
          splitRatio: 0.5,
          sync: { ...DEFAULT_PANE_SYNC_OPTIONS },
          retainedPanes: {},
          version: 1,
          panes: [
            {
              paneId: 'pane-1',
              documentId: primDoc.id,
              slideIndex: 0,
              slideId: primDoc.slides[0].id,
              normalizedViewport: { centerSlideX: 480, centerSlideY: 270, relativeZoom: 1 },
              annotationScopeKey: primDoc.slides[0].id,
            },
            {
              paneId: 'pane-2',
              documentId: secDoc.id,
              slideIndex: 0,
              slideId: secDoc.slides[0].id,
              normalizedViewport: { centerSlideX: 480, centerSlideY: 270, relativeZoom: 1 },
              annotationScopeKey: `${secDoc.id}::${secDoc.slides[0].id}`,
            },
          ],
        },
      },
    });

    const secRead = await broker.readFile({
      studyToken: secToken,
      fileName: 'secondary.dcm',
      syncGeneration: 2,
      role: 'audience',
      senderWebContentsId: 20,
      getActiveAudienceSync: () => coordinator.getActiveDicomSyncForToken(secToken),
    });
    expect(secRead.ok).toBe(true);
    expect(secRead.bytes?.byteLength).toBe(secDcm.byteLength);

    // Switching back to 1x1 clears additionalDicomSyncs; stale secondary token is rejected
    coordinator.processStudioSync({
      presenterState: {
        ...createPresenterState(primDoc.id, 1),
        multiPane: null,
      },
    });
    const staleRead = await broker.readFile({
      studyToken: secToken,
      fileName: 'secondary.dcm',
      syncGeneration: 2,
      role: 'audience',
      senderWebContentsId: 20,
      getActiveAudienceSync: () => coordinator.getActiveDicomSyncForToken(secToken),
    });
    expect(staleRead.ok).toBe(false);
    expect(staleRead.code).toBe('STALE_SYNC_GENERATION');
  });
});

function createPresenterState(docId: string, totalSlides: number) {
  return {
    isPresenting: true,
    documentId: docId,
    currentSlideIndex: 0,
    totalSlides,
    outputState: 'normal' as const,
    showPointer: true,
    laserPoint: null,
    spotlightPoint: null,
    magnifierPoint: null,
    audienceDisplayId: 2,
    presenterDisplayId: 1,
    windowedAudience: true,
    mirrorMode: true,
    audienceConnected: true,
    audienceViewport: { zoom: 1, panX: 0, panY: 0 },
    elapsedSeconds: 0,
    countdownSeconds: 900,
    timerRunning: false,
    hasPendingEdits: false,
  };
}

async function viWaitUntil(pred: () => boolean, timeoutMs = 3000): Promise<void> {
  const start = Date.now();
  while (!pred()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error('Timed out waiting for condition in test.');
    }
    await new Promise((r) => setTimeout(r, 10));
  }
}
