import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { DicomAudienceSyncStatus } from '../src/shared/ipc';
import { createBlankDocument } from '../src/engine/document/documentFactory';
import { parseDicomPart10 } from '../src/engine/dicom/dicomParser';
import { DicomSliceStore } from '../src/engine/dicom/dicomPixelPipeline';
import { loadDicomFilesIntoDocument, loadDicomStudyFromSource } from '../src/engine/dicom/dicomSeries';
import { AudienceDicomSyncController, buildAudienceDicomSyncDescriptor } from '../src/engine/dicom/audienceDicomSync';
import { getMprVolumeCacheStats, getOrBuildMprVolume, releaseMprVolume, validateSeriesForMpr } from '../src/engine/dicom/mprVolume';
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
    const distIndexPath = '/app/dist/index.html';
    const studioWin = {
      id: 1,
      isDestroyed: () => false,
      webContents: { id: 10, isDestroyed: () => false, mainFrame: { url: 'file:///app/dist/index.html', parent: null } },
    };
    const audienceWin = {
      id: 2,
      isDestroyed: () => false,
      webContents: { id: 20, isDestroyed: () => false, mainFrame: { url: 'file:///app/dist/index.html#audience', parent: null } },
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
