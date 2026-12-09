import { describe, expect, it } from 'vitest';
import { parseResourceProfileOverride, resolveAdaptiveResourcePolicy } from '../src/shared/resourcePolicy';
import { DicomSliceStore } from '../src/engine/dicom/dicomPixelPipeline';
import { DicomDecodeWorkerPool } from '../src/engine/dicom/dicomWorkerPool';

const GIB = 1024 * 1024 * 1024;
const MIB = 1024 * 1024;

function makeSyntheticDicomBytes(instanceNumber: number, rows = 64, cols = 64, pixelVal = 500): Uint8Array {
  const parts: Buffer[] = [];
  parts.push(Buffer.alloc(128, 0));
  parts.push(Buffer.from('DICM', 'ascii'));

  const writeShort = (group: number, elem: number, vr: string, payload: Buffer) => {
    const hdr = Buffer.alloc(8);
    hdr.writeUInt16LE(group, 0);
    hdr.writeUInt16LE(elem, 2);
    hdr.write(vr, 4, 2, 'ascii');
    hdr.writeUInt16LE(payload.length, 6);
    parts.push(hdr, payload);
  };
  const writeLong = (group: number, elem: number, vr: string, payload: Buffer) => {
    const hdr = Buffer.alloc(12);
    hdr.writeUInt16LE(group, 0);
    hdr.writeUInt16LE(elem, 2);
    hdr.write(vr, 4, 2, 'ascii');
    hdr.writeUInt16LE(0, 6);
    hdr.writeUInt32LE(payload.length, 8);
    parts.push(hdr, payload);
  };
  const str = (s: string) => Buffer.from(s.length % 2 === 1 ? `${s} ` : s, 'ascii');
  const u16 = (n: number) => {
    const b = Buffer.alloc(2);
    b.writeUInt16LE(n, 0);
    return b;
  };

  writeShort(0x0002, 0x0010, 'UI', Buffer.from('1.2.840.10008.1.2.1\0', 'ascii'));
  writeShort(0x0008, 0x0060, 'CS', str('CT'));
  writeShort(0x0020, 0x000e, 'UI', Buffer.from('1.2.826.0.1.3680043.2.1125.7777.1\0', 'ascii'));
  writeShort(0x0020, 0x0013, 'IS', str(String(instanceNumber)));
  writeShort(0x0028, 0x0002, 'US', u16(1));
  writeShort(0x0028, 0x0004, 'CS', str('MONOCHROME2'));
  writeShort(0x0028, 0x0010, 'US', u16(rows));
  writeShort(0x0028, 0x0011, 'US', u16(cols));
  writeShort(0x0028, 0x0100, 'US', u16(16));
  writeShort(0x0028, 0x0101, 'US', u16(12));
  writeShort(0x0028, 0x0102, 'US', u16(11));
  writeShort(0x0028, 0x0103, 'US', u16(0));

  const pixels = Buffer.alloc(rows * cols * 2);
  for (let i = 0; i < rows * cols; i++) {
    pixels.writeUInt16LE((pixelVal + i + instanceNumber) & 0x0fff, i * 2);
  }
  writeLong(0x7fe0, 0x0010, 'OW', pixels);
  return new Uint8Array(Buffer.concat(parts));
}

describe('Adaptive Resource Policy', () => {
  it('selects conservative low-resource tier on <=2 cores or <=8GB RAM or explicit override', () => {
    const lowCores = resolveAdaptiveResourcePolicy({
      cpuCores: 2,
      totalMemoryBytes: 16 * GIB,
      freeMemoryBytes: 8 * GIB,
    });
    expect(lowCores.tier).toBe('low');
    expect(lowCores.source).toBe('hardware');
    expect(lowCores.maxWorkers).toBe(1);
    expect(lowCores.maxDecodedBytes).toBe(128 * MIB);
    expect(lowCores.maxRawBytes).toBe(64 * MIB);
    expect(lowCores.maxRawBytesPerDoc).toBe(32 * MIB);
    expect(lowCores.prefetchOffsets).toEqual([1]);
    expect(lowCores.maxEnsureConcurrency).toBe(2);

    const lowRam = resolveAdaptiveResourcePolicy({
      cpuCores: 8,
      totalMemoryBytes: 8 * GIB,
      freeMemoryBytes: 3 * GIB,
    });
    expect(lowRam.tier).toBe('low');

    const overrideLow = resolveAdaptiveResourcePolicy({
      cpuCores: 16,
      totalMemoryBytes: 64 * GIB,
      freeMemoryBytes: 32 * GIB,
      profileOverride: parseResourceProfileOverride('low'),
    });
    expect(overrideLow.tier).toBe('low');
    expect(overrideLow.source).toBe('override');
    expect(overrideLow.maxWorkers).toBe(1);
  });

  it('selects mid and high tiers appropriately without starving workers', () => {
    const mid = resolveAdaptiveResourcePolicy({
      cpuCores: 4,
      totalMemoryBytes: 16 * GIB,
      freeMemoryBytes: 8 * GIB,
    });
    expect(mid.tier).toBe('mid');
    expect(mid.maxWorkers).toBe(2);
    expect(mid.maxDecodedBytes).toBe(256 * MIB);
    expect(mid.prefetchOffsets).toEqual([1, -1]);

    const high = resolveAdaptiveResourcePolicy({
      cpuCores: 12,
      totalMemoryBytes: 32 * GIB,
      freeMemoryBytes: 20 * GIB,
    });
    expect(high.tier).toBe('high');
    expect(high.maxWorkers).toBe(4);
    expect(high.maxDecodedBytes).toBe(256 * MIB);
    expect(parseResourceProfileOverride('INVALID')).toBeNull();
  });

  it('evicts existing cached slices immediately when configureBudgets shrinks limits and restores accurately', async () => {
    const store = new DicomSliceStore(256 * MIB);
    const files = new Map<string, Uint8Array>();
    for (let i = 1; i <= 12; i++) {
      files.set(`s_${i}.dcm`, makeSyntheticDicomBytes(i, 64, 64, 300 + i * 10));
    }
    store.registerDocumentSource('doc_policy', {
      docId: 'doc_policy',
      sourceKind: 'disk-backed',
      fileManifest: [...files.keys()].map((fileName) => ({ fileName, sizeBytes: files.get(fileName)!.byteLength })),
      readFileBytes: async (fileName) => files.get(fileName) ?? null,
    });

    const { parseDicomPart10 } = await import('../src/engine/dicom/dicomParser');
    const frames = [];
    const keys: string[] = [];
    for (const [fileName, bytes] of files) {
      const parsed = parseDicomPart10(bytes, { fileName });
      frames.push(...parsed.frames);
      keys.push(parsed.frames[0].sliceKey);
    }
    store.registerDocumentSlices('doc_policy', frames);

    const beforeStats = store.getStats();
    expect(beforeStats.sliceCount).toBe(12);
    expect(beforeStats.totalBytes).toBe(12 * 64 * 64 * 2);

    // Shrink decoded budget down to hold at most 4 slices (4 * 8192 = 32768 bytes)
    store.configureBudgets({
      maxDecodedBytes: 32768,
      maxRawBytes: 32768,
      maxRawBytesPerDoc: 16384,
      prefetchOffsets: [1],
      maxEnsureConcurrency: 2,
    });

    const shrunkStats = store.getStats();
    expect(shrunkStats.maxBytes).toBe(32768);
    expect(shrunkStats.sliceCount).toBeLessThanOrEqual(4);
    expect(shrunkStats.totalBytes).toBeLessThanOrEqual(32768);
    expect(shrunkStats.evictionCount).toBeGreaterThanOrEqual(8);
    expect(store.getPrefetchOffsets()).toEqual([1]);

    // Verify evicted first slice restores with exact original pixel values
    const restored = await store.ensureSlice('doc_policy', keys[0], { priority: 'high' });
    expect(restored).not.toBeNull();
    expect(restored?.pixels).toBeDefined();
    expect(restored?.pixels?.[0]).toBe((300 + 1 * 10 + 1) & 0x0fff);
    store.releaseDocument('doc_policy');
  });

  it('updates worker pool maxWorkers cleanly', () => {
    const pool = new DicomDecodeWorkerPool(4);
    expect(pool.getWorkerStats().maxWorkers).toBe(4);
    pool.setMaxWorkers(1);
    expect(pool.getWorkerStats().maxWorkers).toBe(1);
    pool.dispose();
  });
});
