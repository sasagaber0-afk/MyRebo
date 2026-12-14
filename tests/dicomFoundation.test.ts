import { describe, expect, it } from 'vitest';
import { loadDocumentFromBytes } from '../src/engine/parser/documentLoader';
import {
  TS_EXPLICIT_VR_BE,
  TS_EXPLICIT_VR_LE,
  TS_IMPLICIT_VR_LE,
  TS_RLE_LOSSLESS,
  decodeDicomRleFrame,
  isDicomMagic,
  parseDicomDir,
  parseDicomPart10,
  scrubDicomMetadataBytes,
} from '../src/engine/dicom/dicomParser';
import {
  DicomSliceStore,
  computeAutoWindowLevel,
  extractDicomPixelsFromRgba,
  renderDicomSliceToRgba,
  samplePixelValueAt,
} from '../src/engine/dicom/dicomPixelPipeline';
import {
  loadDicomFilesIntoDocument,
  sortDicomSlicesInPatientSpace,
} from '../src/engine/dicom/dicomSeries';
import { MultiDisplaySyncCoordinator } from '../src/main/syncCoordinator';
import {
  formatDicomOverlayText,
  getEffectivePixelSpacing,
  resolveDicomBurnInWarning,
  type DicomWindowLevel,
} from '../src/shared/dicomModel';
import { DEFAULT_RADIOLOGY_FILTER, type LivePresenterState } from '../src/shared/ipc';
import { createBlankDocument } from '../src/engine/document/documentFactory';

const enc = new TextEncoder();
const LONG_VRS = new Set(['OB', 'OD', 'OF', 'OL', 'OV', 'OW', 'SQ', 'UN', 'UT']);

function concatChunks(chunks: Uint8Array[]): Uint8Array {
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

function makeExplicitTag(
  group: number,
  element: number,
  vr: string,
  valBytes: Uint8Array,
  le = true
): Uint8Array {
  const evenBytes =
    valBytes.byteLength % 2 === 1
      ? concatChunks([valBytes, new Uint8Array([vr === 'OB' || vr === 'OW' || vr === 'UI' ? 0x00 : 0x20])])
      : valBytes;
  if (LONG_VRS.has(vr)) {
    const hdr = new Uint8Array(12);
    const dv = new DataView(hdr.buffer);
    dv.setUint16(0, group, le);
    dv.setUint16(2, element, le);
    hdr[4] = vr.charCodeAt(0);
    hdr[5] = vr.charCodeAt(1);
    dv.setUint32(8, evenBytes.byteLength, le);
    return concatChunks([hdr, evenBytes]);
  }
  const hdr = new Uint8Array(8);
  const dv = new DataView(hdr.buffer);
  dv.setUint16(0, group, le);
  dv.setUint16(2, element, le);
  hdr[4] = vr.charCodeAt(0);
  hdr[5] = vr.charCodeAt(1);
  dv.setUint16(6, evenBytes.byteLength, le);
  return concatChunks([hdr, evenBytes]);
}

function makeImplicitTag(group: number, element: number, valBytes: Uint8Array): Uint8Array {
  const evenBytes = valBytes.byteLength % 2 === 1 ? concatChunks([valBytes, new Uint8Array([0x20])]) : valBytes;
  const hdr = new Uint8Array(8);
  const dv = new DataView(hdr.buffer);
  dv.setUint16(0, group, true);
  dv.setUint16(2, element, true);
  dv.setUint32(4, evenBytes.byteLength, true);
  return concatChunks([hdr, evenBytes]);
}

function usBytes(val: number, le = true): Uint8Array {
  const b = new Uint8Array(2);
  new DataView(b.buffer).setUint16(0, val, le);
  return b;
}

interface SynthDicomOpts {
  transferSyntax?: string;
  sopUid?: string;
  seriesUid?: string;
  studyUid?: string;
  modality?: string;
  seriesNumber?: number;
  seriesDesc?: string;
  instanceNumber?: number;
  rows?: number;
  cols?: number;
  bitsAllocated?: number;
  bitsStored?: number;
  highBit?: number;
  pixelRep?: 0 | 1;
  samplesPerPixel?: number;
  photometric?: string;
  numFrames?: number;
  rescaleIntercept?: number;
  rescaleSlope?: number;
  windowCenter?: number;
  windowWidth?: number;
  pixelSpacing?: string;
  sliceLocation?: number;
  ipp?: string;
  iop?: string;
  burnedInAnnotation?: string;
  patientName?: string;
  patientId?: string;
  studyDate?: string;
  accession?: string;
  pixelBytes?: Uint8Array;
  encapsulatedFrames?: Uint8Array[];
}

function buildSyntheticDicom(opts: SynthDicomOpts = {}): Uint8Array {
  const ts = opts.transferSyntax ?? TS_EXPLICIT_VR_LE;
  const isImplicit = ts === TS_IMPLICIT_VR_LE;
  const le = ts !== TS_EXPLICIT_VR_BE;
  const rows = opts.rows ?? 4;
  const cols = opts.cols ?? 4;
  const bitsAllocated = opts.bitsAllocated ?? 16;
  const bitsStored = opts.bitsStored ?? bitsAllocated;
  const highBit = opts.highBit ?? bitsStored - 1;
  const pixelRep = opts.pixelRep ?? 0;

  const preamble = new Uint8Array(132);
  preamble.set(enc.encode('DICM'), 128);

  // Group 0002 is always Explicit VR LE
  const metaChunks = [makeExplicitTag(0x0002, 0x0010, 'UI', enc.encode(ts), true)];

  const addTag = (g: number, e: number, vr: string, bytes: Uint8Array) =>
    isImplicit ? makeImplicitTag(g, e, bytes) : makeExplicitTag(g, e, vr, bytes, le);

  const dsChunks: Uint8Array[] = [];
  if (opts.studyDate) dsChunks.push(addTag(0x0008, 0x0020, 'DA', enc.encode(opts.studyDate)));
  if (opts.accession) dsChunks.push(addTag(0x0008, 0x0050, 'SH', enc.encode(opts.accession)));
  dsChunks.push(addTag(0x0008, 0x0018, 'UI', enc.encode(opts.sopUid ?? '1.2.3.4.5')));
  dsChunks.push(addTag(0x0008, 0x0060, 'CS', enc.encode(opts.modality ?? 'CT')));
  if (opts.seriesDesc) dsChunks.push(addTag(0x0008, 0x103E, 'LO', enc.encode(opts.seriesDesc)));
  if (opts.patientName) dsChunks.push(addTag(0x0010, 0x0010, 'PN', enc.encode(opts.patientName)));
  if (opts.patientId) dsChunks.push(addTag(0x0010, 0x0020, 'LO', enc.encode(opts.patientId)));
  dsChunks.push(addTag(0x0020, 0x000D, 'UI', enc.encode(opts.studyUid ?? '1.2.840.99.1')));
  dsChunks.push(addTag(0x0020, 0x000E, 'UI', enc.encode(opts.seriesUid ?? '1.2.840.99.2')));
  dsChunks.push(addTag(0x0020, 0x0011, 'IS', enc.encode(String(opts.seriesNumber ?? 1))));
  dsChunks.push(addTag(0x0020, 0x0013, 'IS', enc.encode(String(opts.instanceNumber ?? 1))));
  if (opts.ipp) dsChunks.push(addTag(0x0020, 0x0032, 'DS', enc.encode(opts.ipp)));
  if (opts.iop) dsChunks.push(addTag(0x0020, 0x0037, 'DS', enc.encode(opts.iop)));
  if (opts.sliceLocation !== undefined) {
    dsChunks.push(addTag(0x0020, 0x1041, 'DS', enc.encode(String(opts.sliceLocation))));
  }

  dsChunks.push(addTag(0x0028, 0x0002, 'US', usBytes(opts.samplesPerPixel ?? 1, le)));
  dsChunks.push(addTag(0x0028, 0x0004, 'CS', enc.encode(opts.photometric ?? 'MONOCHROME2')));
  if (opts.numFrames && opts.numFrames > 1) {
    dsChunks.push(addTag(0x0028, 0x0008, 'IS', enc.encode(String(opts.numFrames))));
  }
  dsChunks.push(addTag(0x0028, 0x0010, 'US', usBytes(rows, le)));
  dsChunks.push(addTag(0x0028, 0x0011, 'US', usBytes(cols, le)));
  if (opts.pixelSpacing) dsChunks.push(addTag(0x0028, 0x0030, 'DS', enc.encode(opts.pixelSpacing)));
  dsChunks.push(addTag(0x0028, 0x0100, 'US', usBytes(bitsAllocated, le)));
  dsChunks.push(addTag(0x0028, 0x0101, 'US', usBytes(bitsStored, le)));
  dsChunks.push(addTag(0x0028, 0x0102, 'US', usBytes(highBit, le)));
  dsChunks.push(addTag(0x0028, 0x0103, 'US', usBytes(pixelRep, le)));
  if (opts.burnedInAnnotation) {
    dsChunks.push(addTag(0x0028, 0x0301, 'CS', enc.encode(opts.burnedInAnnotation)));
  }
  if (opts.windowCenter !== undefined) {
    dsChunks.push(addTag(0x0028, 0x1050, 'DS', enc.encode(String(opts.windowCenter))));
  }
  if (opts.windowWidth !== undefined) {
    dsChunks.push(addTag(0x0028, 0x1051, 'DS', enc.encode(String(opts.windowWidth))));
  }
  if (opts.rescaleIntercept !== undefined) {
    dsChunks.push(addTag(0x0028, 0x1052, 'DS', enc.encode(String(opts.rescaleIntercept))));
  }
  if (opts.rescaleSlope !== undefined) {
    dsChunks.push(addTag(0x0028, 0x1053, 'DS', enc.encode(String(opts.rescaleSlope))));
  }

  if (opts.encapsulatedFrames) {
    // Undefined length (7FE0,0010) OB with empty BOT + fragment items + sequence delimitation
    const pixHdr = new Uint8Array(12);
    const dv = new DataView(pixHdr.buffer);
    dv.setUint16(0, 0x7fe0, true);
    dv.setUint16(2, 0x0010, true);
    pixHdr[4] = 'O'.charCodeAt(0);
    pixHdr[5] = 'B'.charCodeAt(0);
    dv.setUint32(8, 0xffffffff, true);

    const bot = new Uint8Array(8);
    new DataView(bot.buffer).setUint16(0, 0xfffe, true);
    new DataView(bot.buffer).setUint16(2, 0xe000, true);

    const fragChunks: Uint8Array[] = [pixHdr, bot];
    for (const f of opts.encapsulatedFrames) {
      const fEven = f.byteLength % 2 === 1 ? concatChunks([f, new Uint8Array([0])]) : f;
      const fh = new Uint8Array(8);
      new DataView(fh.buffer).setUint16(0, 0xfffe, true);
      new DataView(fh.buffer).setUint16(2, 0xe000, true);
      new DataView(fh.buffer).setUint32(4, fEven.byteLength, true);
      fragChunks.push(fh, fEven);
    }
    const seqDelim = new Uint8Array(8);
    new DataView(seqDelim.buffer).setUint16(0, 0xfffe, true);
    new DataView(seqDelim.buffer).setUint16(2, 0xe0dd, true);
    dsChunks.push(...fragChunks, seqDelim);
  } else {
    const px = opts.pixelBytes ?? new Uint8Array(rows * cols * (bitsAllocated <= 8 ? 1 : 2));
    dsChunks.push(addTag(0x7fe0, 0x0010, 'OW', px));
  }

  return concatChunks([preamble, ...metaChunks, ...dsChunks]);
}

function makeItemHdr(tagEl: number, len: number): Uint8Array {
  const b = new Uint8Array(8);
  const dv = new DataView(b.buffer);
  dv.setUint16(0, 0xfffe, true);
  dv.setUint16(2, tagEl, true);
  dv.setUint32(4, len, true);
  return b;
}

function makePresenterState(overrides: Partial<LivePresenterState> = {}): LivePresenterState {
  return {
    isPresenting: true,
    documentId: 'doc_dcm_1',
    currentSlideIndex: 0,
    totalSlides: 2,
    outputState: 'normal',
    showPointer: true,
    laserPoint: null,
    spotlightPoint: null,
    magnifierPoint: null,
    audienceDisplayId: 20,
    presenterDisplayId: 10,
    interactiveDisplayIds: [20],
    windowedAudience: false,
    mirrorMode: true,
    audienceConnected: true,
    audienceViewport: { zoom: 1, panX: 0, panY: 0 },
    normalizedViewport: { centerSlideX: 480, centerSlideY: 270, relativeZoom: 1 },
    radiologyFilter: DEFAULT_RADIOLOGY_FILTER,
    elapsedSeconds: 0,
    countdownSeconds: 900,
    timerRunning: false,
    hasPendingEdits: false,
    ...overrides,
  };
}

describe('Phase 7 — Native 2D DICOM Engine, 16-bit LUT & Clinical Privacy', () => {
  it('1. parses Explicit LE, Implicit LE, Explicit BE & 12-bit signed pixels with HU Modality/VOI LUT & MONOCHROME1 invert', () => {
    // 2x2 signed 12-bit CT image: stored pixels [-1000, 0, 40, 200] in 12-bit two's complement with unused top bit mask
    const rawSamples = [0xfc18 & 0x0fff, 0, 40, 200];
    const pxLe = new Uint8Array(8);
    const dvLe = new DataView(pxLe.buffer);
    rawSamples.forEach((v, i) => dvLe.setUint16(i * 2, v, true));

    const dcmLe = buildSyntheticDicom({
      transferSyntax: TS_EXPLICIT_VR_LE,
      modality: 'CT',
      rows: 2,
      cols: 2,
      bitsAllocated: 16,
      bitsStored: 12,
      highBit: 11,
      pixelRep: 1,
      rescaleIntercept: -1024,
      rescaleSlope: 1,
      windowCenter: 40,
      windowWidth: 400,
      pixelSpacing: '0.5\\0.5',
      pixelBytes: pxLe,
    });
    expect(isDicomMagic(dcmLe)).toBe(true);

    const parsedLe = parseDicomPart10(dcmLe, { fileName: 'ct_12bit.dcm' });
    const f = parsedLe.frames[0];
    expect(f.meta.modality).toBe('CT');
    expect(getEffectivePixelSpacing(f.meta)).toEqual([0.5, 0.5]);
    // sample (0,0) had raw 12-bit signed -1000 -> HU = -1000 - 1024 = -2024
    expect(samplePixelValueAt(f, 0, 0)).toEqual({ raw: -1000, hu: -2024, unit: 'HU' });
    expect(samplePixelValueAt(f, 1, 1)).toEqual({ raw: 200, hu: -824, unit: 'HU' });

    // Check Lung preset (L -600, W 1500): HU -824 is well inside lung window vs dark soft-tissue window
    const lungRgba = renderDicomSliceToRgba(f, { windowWidth: 1500, windowCenter: -600, invert: false });
    const boneRgba = renderDicomSliceToRgba(f, { windowWidth: 2000, windowCenter: 300, invert: false });
    expect(lungRgba[3 * 4]).toBeGreaterThan(80); // HU -824 bright under lung preset
    expect(boneRgba[3 * 4]).toBe(0); // HU -824 below bone min (300 - 1000 = -700)

    // Test Implicit VR LE + MONOCHROME1 inversion
    const pxImplicit = new Uint8Array(8);
    const dvImp = new DataView(pxImplicit.buffer);
    [0, 500, 1000, 2000].forEach((v, i) => dvImp.setUint16(i * 2, v, true));
    const dcmImp = buildSyntheticDicom({
      transferSyntax: TS_IMPLICIT_VR_LE,
      photometric: 'MONOCHROME1',
      rows: 2,
      cols: 2,
      pixelBytes: pxImplicit,
      windowCenter: 1000,
      windowWidth: 2000,
    });
    const parsedImp = parseDicomPart10(dcmImp);
    const rgbaM1 = renderDicomSliceToRgba(parsedImp.frames[0], { windowWidth: 2000, windowCenter: 1000, invert: false });
    expect(rgbaM1[0]).toBe(255); // MONOCHROME1 flips dark->white
    expect(rgbaM1[3 * 4]).toBe(0); // bright->black

    // Test Explicit VR Big Endian
    const pxBe = new Uint8Array(8);
    const dvBe = new DataView(pxBe.buffer);
    [100, 200, 300, 400].forEach((v, i) => dvBe.setUint16(i * 2, v, false));
    const dcmBe = buildSyntheticDicom({
      transferSyntax: TS_EXPLICIT_VR_BE,
      rows: 2,
      cols: 2,
      pixelBytes: pxBe,
    });
    const parsedBe = parseDicomPart10(dcmBe);
    expect(parsedBe.transferSyntaxUid).toBe(TS_EXPLICIT_VR_BE);
    expect(samplePixelValueAt(parsedBe.frames[0], 0, 1)?.raw).toBe(300);

    // Unsupported compressed Transfer Syntax (JPEG 2000) degrades gracefully with warning rather than crash
    const jp2Dcm = buildSyntheticDicom({
      transferSyntax: '1.2.840.10008.1.2.4.90',
      encapsulatedFrames: [new Uint8Array([0xff, 0x4f])],
    });
    const jp2Parsed = parseDicomPart10(jp2Dcm);
    expect(jp2Parsed.unsupportedCodecReason).toContain('JPEG 2000');
  });

  it('2. decodes RLE Lossless (PS3.5 Annex G PackBits) multi-segment 16-bit signed frames accurately', () => {
    // Encode 4 pixels of 16-bit big-endian pairs: [0x0102, 0x0102, 0xFFFE (-2), 0x0040]
    // MSB segment: [0x01, 0x01, 0xFF, 0x00] -> replicate 0x01 x2 (-1, 0x01), literals 0xFF, 0x00 (1, 0xFF, 0x00)
    // LSB segment: [0x02, 0x02, 0xFE, 0x40] -> replicate 0x02 x2 (-1, 0x02), literals 0xFE, 0x40 (1, 0xFE, 0x40)
    const segMsb = new Uint8Array([0xff, 0x01, 0x01, 0xff, 0x00]); // note 0xff as int8 = -1 -> repeat 2 times
    const segLsb = new Uint8Array([0xff, 0x02, 0x01, 0xfe, 0x40]);
    const header = new Uint8Array(64);
    const dvH = new DataView(header.buffer);
    dvH.setInt32(0, 2, true);
    dvH.setInt32(4, 64, true);
    dvH.setInt32(8, 64 + segMsb.byteLength, true);
    const rleFrame = concatChunks([header, segMsb, segLsb]);

    const rlePixels = decodeDicomRleFrame(rleFrame, 2, 2, 16, 16, 1, 1);
    expect(Array.from(rlePixels)).toEqual([0x0102, 0x0102, -2, 0x0040]);

    const rleDcm = buildSyntheticDicom({
      transferSyntax: TS_RLE_LOSSLESS,
      rows: 2,
      cols: 2,
      bitsAllocated: 16,
      bitsStored: 16,
      pixelRep: 1,
      encapsulatedFrames: [rleFrame],
    });
    const parsedRle = parseDicomPart10(rleDcm, { fileName: 'rle_slice.dcm' });
    expect(parsedRle.transferSyntaxUid).toBe(TS_RLE_LOSSLESS);
    expect(Array.from(parsedRle.frames[0].pixels!)).toEqual([0x0102, 0x0102, -2, 0x0040]);
  });

  it('3. sorts multi-series DICOM slices in 3D patient space & loads via documentLoader', async () => {
    const px = new Uint8Array(32);
    // Intentionally supply out-of-order z coordinates (z=30, z=-10, z=10) + multi-frame series 2
    const fZ30 = buildSyntheticDicom({
      sopUid: '1.1.3',
      seriesUid: 'ser_axial',
      seriesNumber: 2,
      seriesDesc: 'Axial Thin',
      instanceNumber: 3,
      ipp: '0\\0\\30',
      iop: '1\\0\\0\\0\\1\\0',
      pixelBytes: px,
    });
    const fZm10 = buildSyntheticDicom({
      sopUid: '1.1.1',
      seriesUid: 'ser_axial',
      seriesNumber: 2,
      seriesDesc: 'Axial Thin',
      instanceNumber: 99, // intentionally higher instanceNumber than Z30 to prove IPP wins over InstanceNumber!
      ipp: '0\\0\\-10',
      iop: '1\\0\\0\\0\\1\\0',
      pixelBytes: px,
    });
    const fZ10 = buildSyntheticDicom({
      sopUid: '1.1.2',
      seriesUid: 'ser_axial',
      seriesNumber: 2,
      seriesDesc: 'Axial Thin',
      instanceNumber: 2,
      ipp: '0\\0\\10',
      iop: '1\\0\\0\\0\\1\\0',
      pixelBytes: px,
    });
    const fMultiFrame = buildSyntheticDicom({
      sopUid: '2.1.1',
      seriesUid: 'ser_cine',
      seriesNumber: 1,
      seriesDesc: 'US Loop',
      modality: 'US',
      numFrames: 2,
      rows: 2,
      cols: 2,
      bitsAllocated: 8,
      bitsStored: 8,
      pixelBytes: new Uint8Array(8),
    });

    const store = new DicomSliceStore(1024 * 1024);
    const doc = loadDicomFilesIntoDocument(
      [
        { fileName: 'z30.dcm', bytes: fZ30 },
        { fileName: 'zm10.dcm', bytes: fZm10 },
        { fileName: 'z10.dcm', bytes: fZ10 },
        { fileName: 'us_cine.dcm', bytes: fMultiFrame },
      ],
      { title: 'Trauma CT+US', store }
    );

    expect(doc.sourceFormat).toBe('dicom');
    expect(doc.dicomSeries).toHaveLength(2);
    // Series 1 (US Loop) precedes Series 2 (Axial Thin); Axial slices sorted by Z: -10 -> 10 -> 30
    expect(doc.slides.map((s) => s.dicomMeta?.sliceKey)).toEqual([
      '2.1.1#0',
      '2.1.1#1',
      '1.1.1#0',
      '1.1.2#0',
      '1.1.3#0',
    ]);

    const sortedOnly = sortDicomSlicesInPatientSpace(
      doc.slides.map((s) => ({ meta: s.dicomMeta! }))
    );
    expect(sortedOnly.map((s) => s.meta.imagePositionPatient?.[2])).toEqual([
      undefined,
      undefined,
      -10,
      10,
      30,
    ]);

    // Single DICOM file also loads via loadDocumentFromBytes (including extensionless DICM magic)
    const singleDoc = await loadDocumentFromBytes(fZ10, { fileName: 'IM0001' });
    expect(singleDoc.sourceFormat).toBe('dicom');
    expect(singleDoc.slides).toHaveLength(1);
    store.releaseDocument(doc.id);
    expect(store.getStats().sliceCount).toBe(0);
  });

  it('4. enforces bounded LRU eviction & document cleanup in DicomSliceStore', () => {
    const store = new DicomSliceStore(2000); // tiny 2KB cache budget
    const mkFrame = (key: string, bytesLen: number) => ({
      sliceKey: key,
      meta: parseDicomPart10(buildSyntheticDicom({ sopUid: key, rows: 1, cols: 1 })).frames[0].meta,
      pixels: new Uint8Array(bytesLen),
    });

    store.registerDocumentSlices('docA', [mkFrame('s1', 900), mkFrame('s2', 900)]);
    expect(store.getStats().totalBytes).toBe(1800);

    // Touch s1 so s2 becomes least recently used, then insert s3 (900B) -> must evict s2, keep s1 & s3
    expect(store.getSlice('docA', 's1')).not.toBeNull();
    store.registerDocumentSlices('docA', [mkFrame('s3', 900)]);
    expect(store.getStats().totalBytes).toBe(1800);
    expect(store.getSlice('docA', 's2')).toBeNull();
    expect(store.getSlice('docA', 's1')).not.toBeNull();
    expect(store.getSlice('docA', 's3')).not.toBeNull();

    store.releaseDocument('docA');
    expect(store.getStats().sliceCount).toBe(0);
    expect(store.getStats().totalBytes).toBe(0);
  });

  it('5. scrubs header PHI without corrupting pixel data, flags burned-in risk, and masks corner HUD overlays', () => {
    const rawPixels = new Uint8Array([10, 0, 200, 0, 30, 1, 90, 2]);
    const phiDcm = buildSyntheticDicom({
      modality: 'US',
      burnedInAnnotation: 'YES',
      patientName: 'DOE^JOHN',
      patientId: 'MRN-88412',
      studyDate: '20261114',
      accession: 'ACC99123',
      rows: 2,
      cols: 2,
      pixelBytes: rawPixels,
    });

    const pre = parseDicomPart10(phiDcm, { fileName: 'echo_phi.dcm' }).frames[0];
    expect(resolveDicomBurnInWarning(pre.meta)).toBe(true);
    const maskedHud = formatDicomOverlayText(pre.meta, null, true);
    expect(maskedHud.topLeft).toEqual(['ANONYMIZED — Teaching Mode']);
    const unmaskedHud = formatDicomOverlayText(pre.meta, null, false);
    expect(unmaskedHud.topLeft.join(' ')).toContain('DOE JOHN');
    expect(unmaskedHud.topLeft.join(' ')).toContain('MRN-88412');

    const scrubbed = scrubDicomMetadataBytes(phiDcm);
    expect(scrubbed.burnedInWarning).toBe(true);
    expect(scrubbed.scrubbedTags).toContain('PatientName');
    expect(scrubbed.scrubbedTags).toContain('PatientID');
    expect(scrubbed.scrubbedTags).toContain('AccessionNumber');

    const post = parseDicomPart10(scrubbed.bytes, { fileName: 'anon_echo.dcm' }).frames[0];
    expect(post.meta.patientName).not.toContain('DOE');
    expect(post.meta.patientId).not.toContain('88412');
    expect(post.meta.accessionNumber).not.toContain('ACC99123');
    // Pixel data remains bit-exact!
    expect(Array.from(post.pixels!)).toEqual(Array.from(pre.pixels!));
  });

  it('6. parses DICOMDIR rejecting path traversal and coordinates DICOM W/L & privacy in SyncCoordinator', () => {
    // Build synthetic DICOMDIR with DirectoryRecordSequence (0004,1220)
    const preamble = new Uint8Array(132);
    preamble.set(enc.encode('DICM'), 128);
    const dirSeqHdr = new Uint8Array(12);
    const dvSeq = new DataView(dirSeqHdr.buffer);
    dvSeq.setUint16(0, 0x0004, true);
    dvSeq.setUint16(2, 0x1220, true);
    dirSeqHdr[4] = 'S'.charCodeAt(0);
    dirSeqHdr[5] = 'Q'.charCodeAt(0);
    dvSeq.setUint32(8, 0xffffffff, true);

    const mkItem = (typeStr: string, refStr: string) => {
      const inner = concatChunks([
        makeExplicitTag(0x0004, 0x1430, 'CS', enc.encode(typeStr), true),
        makeExplicitTag(0x0004, 0x1500, 'CS', enc.encode(refStr), true),
      ]);
      return concatChunks([makeItemHdr(0xe000, inner.byteLength), inner]);
    };

    const dicomDirBytes = concatChunks([
      preamble,
      makeExplicitTag(0x0002, 0x0010, 'UI', enc.encode(TS_EXPLICIT_VR_LE), true),
      dirSeqHdr,
      mkItem('SERIES', 'PT0\\ST0'), // non-IMAGE skipped
      mkItem('IMAGE', 'PT0\\ST0\\IM1'), // valid
      mkItem('IMAGE', '..\\..\\etc\\passwd'), // traversal rejected
      mkItem('IMAGE', '/etc/passwd'), // leading slash rejected
      mkItem('IMAGE', 'C:\\Windows\\win.ini'), // drive prefix rejected
      makeItemHdr(0xe0dd, 0),
    ]);

    expect(parseDicomDir(dicomDirBytes)).toEqual(['PT0/ST0/IM1']);

    // MultiDisplaySyncCoordinator authority & DICOM snapshot hydration
    const coord = new MultiDisplaySyncCoordinator('shared');
    const wl: DicomWindowLevel = { windowWidth: 1500, windowCenter: -600, presetId: 'lung' };

    expect(
      coord.processAudienceInput(
        { type: 'dicom-window-level', windowLevel: wl },
        { senderDisplayId: 99, interactiveDisplayIds: [20], nowMs: 1000 }
      )
    ).toEqual({ accepted: false, reason: 'passive-display' });

    expect(
      coord.processAudienceInput(
        { type: 'dicom-window-level', windowLevel: wl },
        { senderDisplayId: 20, interactiveDisplayIds: [20], nowMs: 1000 }
      )
    ).toMatchObject({ accepted: true, event: { type: 'dicom-window-level', windowLevel: wl, source: 'board' } });

    coord.setControlAuthority('operator-priority');
    expect(
      coord.processAudienceInput(
        { type: 'dicom-privacy', maskPatientOverlay: false },
        { senderDisplayId: 20, interactiveDisplayIds: [20], nowMs: 1200 }
      )
    ).toEqual({ accepted: false, reason: 'operator-priority' });

    const dcmDoc = createBlankDocument('DICOM Sync');
    dcmDoc.sourceFormat = 'dicom';
    coord.processStudioSync(
      {
        document: dcmDoc,
        dicomSliceBuffers: { 'slice1.dcm': 'AQI=' },
        presenterState: makePresenterState({ dicomWindowLevel: wl, dicomPrivacyMask: true }),
      },
      1500
    );

    // Subsequent incremental sync preserves DICOM W/L & buffers in hydration snapshot
    coord.processStudioSync({ presenterState: makePresenterState() }, 1600);
    const snap = coord.buildHydrationSnapshot();
    expect(snap?.dicomSliceBuffers).toEqual({ 'slice1.dcm': 'AQI=' });
    expect(snap?.presenterState.dicomWindowLevel).toEqual(wl);
    expect(snap?.presenterState.dicomPrivacyMask).toBe(true);

    // Switching to a non-DICOM doc clears cached DICOM state
    const pptDoc = createBlankDocument('PPTX Switch');
    coord.processStudioSync({ document: pptDoc, presenterState: makePresenterState() }, 2000);
    const snapAfter = coord.buildHydrationSnapshot();
    expect(snapAfter?.dicomSliceBuffers).toBeUndefined();
    expect(snapAfter?.presenterState.dicomWindowLevel).toBeUndefined();
    expect(computeAutoWindowLevel(undefined, parseDicomPart10(buildSyntheticDicom()).frames[0].meta).windowWidth).toBe(400);
  });

  it('[BUG-16] rasterizes JPEG Baseline DICOM RGBA frames to grayscale/RGB pixels so Window/Level and Invert apply', () => {
    const rgbaGray = new Uint8ClampedArray([
      40, 40, 40, 255,
      120, 120, 120, 255,
      200, 200, 200, 255,
      250, 250, 250, 255,
    ]);
    const grayRes = extractDicomPixelsFromRgba(rgbaGray, 4, 1);
    expect(grayRes.samplesPerPixel).toBe(1);
    expect(Array.from(grayRes.pixels)).toEqual([40, 120, 200, 250]);

    const baseMeta = {
      ...parseDicomPart10(buildSyntheticDicom()).frames[0].meta,
      columns: 2,
      rows: 2,
      samplesPerPixel: grayRes.samplesPerPixel,
      photometricInterpretation: 'MONOCHROME2',
      rescaleSlope: 1,
      rescaleIntercept: 0,
    };
    const narrowHigh = renderDicomSliceToRgba(
      { meta: baseMeta, pixels: grayRes.pixels },
      { windowWidth: 40, windowCenter: 225, invert: false, presetId: 'custom' }
    );
    expect(narrowHigh[0]).toBe(0); // 40 <= 205 clipped black
    expect(narrowHigh[12]).toBe(255); // 250 >= 245 clipped white

    const inverted = renderDicomSliceToRgba(
      { meta: baseMeta, pixels: grayRes.pixels },
      { windowWidth: 40, windowCenter: 225, invert: true, presetId: 'custom' }
    );
    expect(inverted[0]).toBe(255);
    expect(inverted[12]).toBe(0);

    // Color RGB JPEG keeps 3 channels and applies invert safely without re-applying YBR conversion
    const rgbaRgb = new Uint8ClampedArray([10, 50, 200, 255]);
    const rgbRes = extractDicomPixelsFromRgba(rgbaRgb, 1, 3);
    expect(rgbRes.samplesPerPixel).toBe(3);
    const rgbInverted = renderDicomSliceToRgba(
      { meta: { ...baseMeta, columns: 1, rows: 1, samplesPerPixel: 3, photometricInterpretation: 'RGB' }, pixels: rgbRes.pixels },
      { windowWidth: 255, windowCenter: 128, invert: true, presetId: 'auto' }
    );
    expect(Array.from(rgbInverted)).toEqual([245, 205, 55, 255]);
  });
});
