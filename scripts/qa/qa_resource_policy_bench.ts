import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { parseDicomPart10 } from '../../src/engine/dicom/dicomParser';
import { DicomSliceStore } from '../../src/engine/dicom/dicomPixelPipeline';
import { resolveAdaptiveResourcePolicy } from '../../src/shared/resourcePolicy';

const QA_WS = process.env.SLIDEFLOW_QA_WORKSPACE || path.join(os.homedir(), 'Downloads', 'SlideFlow_QA_Workspace');
const OUT_FILE = path.join(QA_WS, 'reference', 'resource_policy_benchmark.json');

function makeSyntheticCtSlice(sliceIndex: number, rows = 512, cols = 512): Uint8Array {
  const parts: Buffer[] = [];
  parts.push(Buffer.alloc(128, 0));
  parts.push(Buffer.from('DICM', 'ascii'));
  const wShort = (g: number, e: number, vr: string, p: Buffer) => {
    const h = Buffer.alloc(8);
    h.writeUInt16LE(g, 0);
    h.writeUInt16LE(e, 2);
    h.write(vr, 4, 2, 'ascii');
    h.writeUInt16LE(p.length, 6);
    parts.push(h, p);
  };
  const wLong = (g: number, e: number, vr: string, p: Buffer) => {
    const h = Buffer.alloc(12);
    h.writeUInt16LE(g, 0);
    h.writeUInt16LE(e, 2);
    h.write(vr, 4, 2, 'ascii');
    h.writeUInt16LE(0, 6);
    h.writeUInt32LE(p.length, 8);
    parts.push(h, p);
  };
  const str = (s: string) => Buffer.from(s.length % 2 === 1 ? `${s} ` : s, 'ascii');
  const u16 = (n: number) => {
    const b = Buffer.alloc(2);
    b.writeUInt16LE(n, 0);
    return b;
  };
  wShort(0x0002, 0x0010, 'UI', Buffer.from('1.2.840.10008.1.2.1\0', 'ascii'));
  wShort(0x0008, 0x0060, 'CS', str('CT'));
  wShort(0x0020, 0x000e, 'UI', Buffer.from('1.2.826.0.1.3680043.2.1125.8888.1\0', 'ascii'));
  wShort(0x0020, 0x0013, 'IS', str(String(sliceIndex + 1)));
  wShort(0x0020, 0x0032, 'DS', str(`0\\0\\${(sliceIndex * 2).toFixed(1)}`));
  wShort(0x0020, 0x0037, 'DS', str('1\\0\\0\\0\\1\\0'));
  wShort(0x0028, 0x0002, 'US', u16(1));
  wShort(0x0028, 0x0004, 'CS', str('MONOCHROME2'));
  wShort(0x0028, 0x0010, 'US', u16(rows));
  wShort(0x0028, 0x0011, 'US', u16(cols));
  wShort(0x0028, 0x0100, 'US', u16(16));
  wShort(0x0028, 0x0101, 'US', u16(16));
  wShort(0x0028, 0x0102, 'US', u16(15));
  wShort(0x0028, 0x0103, 'US', u16(0));
  const pixels = Buffer.alloc(rows * cols * 2);
  // Write distinct pixel marker at (0,0) = sliceIndex + 100
  pixels.writeUInt16LE((100 + sliceIndex) & 0xffff, 0);
  pixels.writeUInt16LE((500 + (sliceIndex % 200)) & 0xffff, 2);
  wLong(0x7fe0, 0x0010, 'OW', pixels);
  return new Uint8Array(Buffer.concat(parts));
}

function stats(vals: number[]) {
  const sorted = [...vals].sort((a, b) => a - b);
  const p = (q: number) => sorted[Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * q))] ?? 0;
  return {
    count: vals.length,
    p50Ms: Number(p(0.5).toFixed(3)),
    p95Ms: Number(p(0.95).toFixed(3)),
    maxMs: Number((sorted[sorted.length - 1] ?? 0).toFixed(3)),
  };
}

async function runPolicyPass(
  label: string,
  budget: { maxWorkers: number; maxDecodedBytes: number; maxRawBytes: number; maxRawBytesPerDoc: number; prefetchOffsets: number[] },
  diskDir: string,
  fileNames: string[]
) {
  const store = new DicomSliceStore({
    maxDecodedBytes: budget.maxDecodedBytes,
    maxRawBytes: budget.maxRawBytes,
    maxRawBytesPerDoc: budget.maxRawBytesPerDoc,
  });
  store.configureBudgets({ prefetchOffsets: budget.prefetchOffsets });

  store.registerDocumentSource(label, {
    docId: label,
    sourceKind: 'disk-backed',
    fileManifest: fileNames.map((fileName) => ({
      fileName,
      sizeBytes: fs.statSync(path.join(diskDir, fileName)).size,
    })),
    readFileBytes: async (fileName) => {
      const p = path.join(diskDir, fileName);
      if (!fs.existsSync(p)) return null;
      return new Uint8Array(await fs.promises.readFile(p));
    },
  });

  const openT0 = performance.now();
  const sliceKeys: string[] = [];
  for (const fileName of fileNames) {
    const bytes = new Uint8Array(await fs.promises.readFile(path.join(diskDir, fileName)));
    const parsed = parseDicomPart10(bytes, { fileName });
    store.registerDocumentSlices(label, parsed.frames);
    sliceKeys.push(parsed.frames[0].sliceKey);
  }
  const openMs = Number((performance.now() - openT0).toFixed(2));
  const peakStoreStats = store.getStats();

  // Scrub backward through 80 early slices to measure eviction restore + prefetch overhead
  const restoreLatencies: number[] = [];
  let markerMatches = 0;
  for (let idx = 0; idx < 80; idx++) {
    const sk = sliceKeys[idx];
    const t0 = performance.now();
    let frame = store.getSlice(label, sk);
    if (!frame) {
      frame = await store.ensureSlice(label, sk, { priority: 'high' });
    }
    for (const off of store.getPrefetchOffsets()) {
      const adj = sliceKeys[idx + off];
      if (adj && !store.getSlice(label, adj) && store.hasSliceSource(label, adj)) {
        await store.ensureSlice(label, adj, { priority: 'low' });
      }
    }
    restoreLatencies.push(performance.now() - t0);
    if (frame?.pixels?.[0] === ((100 + idx) & 0xffff)) {
      markerMatches += 1;
    }
  }

  const afterScrubStats = store.getStats();
  store.releaseDocument(label);
  const afterCloseStats = store.getStats();

  return {
    label,
    openMs,
    restoreAndPrefetchMs: stats(restoreLatencies),
    markerMatches,
    targetCount: 80,
    peakStoreBytesMb: Number((peakStoreStats.totalBytes / (1024 * 1024)).toFixed(2)),
    afterScrubStoreBytesMb: Number((afterScrubStats.totalBytes / (1024 * 1024)).toFixed(2)),
    evictions: afterScrubStats.evictionCount,
    redecodes: afterScrubStats.redecodeCount,
    afterCloseSliceCount: afterCloseStats.sliceCount,
    afterCloseTotalBytes: afterCloseStats.totalBytes,
  };
}

async function main() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf_policy_bench_'));
  const fileNames: string[] = [];
  try {
    // 540 slices (~270 MiB decoded) to exercise cache caps cleanly
    for (let i = 0; i < 540; i++) {
      const fname = `slice_${String(i).padStart(4, '0')}.dcm`;
      fs.writeFileSync(path.join(tmpDir, fname), makeSyntheticCtSlice(i, 512, 512));
      fileNames.push(fname);
    }

    const baselinePolicy = resolveAdaptiveResourcePolicy({
      cpuCores: 4,
      totalMemoryBytes: 16 * 1024 ** 3,
      profileOverride: 'mid',
    });
    const lowPolicy = resolveAdaptiveResourcePolicy({
      cpuCores: 2,
      totalMemoryBytes: 8 * 1024 ** 3,
      profileOverride: 'low',
    });

    const before = await runPolicyPass('before_fixed_256mb', baselinePolicy, tmpDir, fileNames);
    const after = await runPolicyPass('after_adaptive_low_128mb', lowPolicy, tmpDir, fileNames);

    const report = {
      executedAt: new Date().toISOString(),
      workload: '540x 512x512 16-bit synthetic CT (270 MiB raw pixels)',
      beforeFixedBaseline: before,
      afterAdaptiveLowProfile: after,
      decodedCacheReductionMb: Number((before.peakStoreBytesMb - after.peakStoreBytesMb).toFixed(2)),
      pixelMarkerIntegrityPreserved: before.markerMatches === 80 && after.markerMatches === 80,
    };

    fs.mkdirSync(path.dirname(OUT_FILE), { recursive: true });
    fs.writeFileSync(OUT_FILE, JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report, null, 2));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
