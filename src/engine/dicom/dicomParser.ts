import type { DicomSliceMeta } from '@shared/dicomModel';
import { isDicomMagic, parseDicomDir } from '@shared/dicomDir';

export { isDicomMagic, parseDicomDir };

export const TS_IMPLICIT_VR_LE = '1.2.840.10008.1.2';
export const TS_EXPLICIT_VR_LE = '1.2.840.10008.1.2.1';
export const TS_EXPLICIT_VR_BE = '1.2.840.10008.1.2.2';
export const TS_DEFLATED_EXPLICIT_VR_LE = '1.2.840.10008.1.2.1.99';
export const TS_RLE_LOSSLESS = '1.2.840.10008.1.2.5';
export const TS_JPEG_BASELINE = '1.2.840.10008.1.2.4.50';
export const TS_JPEG_EXTENDED = '1.2.840.10008.1.2.4.51';

const LONG_EXPLICIT_VRS = new Set([
  'OB',
  'OD',
  'OF',
  'OL',
  'OV',
  'OW',
  'SQ',
  'SV',
  'UC',
  'UN',
  'UR',
  'UT',
  'UV',
]);

// Minimal VR dictionary for Implicit VR LE decoding of clinical metadata & DICOMDIR tags
const IMPLICIT_TAG_VR: Record<string, string> = {
  '0002,0000': 'UL',
  '0002,0010': 'UI',
  '0004,1220': 'SQ',
  '0004,1430': 'CS',
  '0004,1500': 'CS',
  '0008,0018': 'UI',
  '0008,0020': 'DA',
  '0008,0050': 'SH',
  '0008,0060': 'CS',
  '0008,0080': 'LO',
  '0008,0090': 'PN',
  '0008,1030': 'LO',
  '0008,103E': 'LO',
  '0008,1050': 'PN',
  '0010,0010': 'PN',
  '0010,0020': 'LO',
  '0010,0030': 'DA',
  '0010,0040': 'CS',
  '0018,0050': 'DS',
  '0018,1063': 'DS',
  '0018,1164': 'DS',
  '0020,000D': 'UI',
  '0020,000E': 'UI',
  '0020,0011': 'IS',
  '0020,0013': 'IS',
  '0020,0032': 'DS',
  '0020,0037': 'DS',
  '0020,1041': 'DS',
  '0028,0002': 'US',
  '0028,0004': 'CS',
  '0028,0006': 'US',
  '0028,0008': 'IS',
  '0028,0010': 'US',
  '0028,0011': 'US',
  '0028,0030': 'DS',
  '0028,0100': 'US',
  '0028,0101': 'US',
  '0028,0102': 'US',
  '0028,0103': 'US',
  '0028,0301': 'CS',
  '0028,1050': 'DS',
  '0028,1051': 'DS',
  '0028,1052': 'DS',
  '0028,1053': 'DS',
  '0028,1054': 'LO',
  '7FE0,0010': 'OW',
};

const PHI_SCRUB_TAGS: Record<string, { label: string; kind: 'text' | 'date' }> = {
  '0010,0010': { label: 'PatientName', kind: 'text' },
  '0010,0020': { label: 'PatientID', kind: 'text' },
  '0010,0030': { label: 'PatientBirthDate', kind: 'date' },
  '0010,0040': { label: 'PatientSex', kind: 'text' },
  '0008,0020': { label: 'StudyDate', kind: 'date' },
  '0008,0050': { label: 'AccessionNumber', kind: 'text' },
  '0008,0080': { label: 'InstitutionName', kind: 'text' },
  '0008,0090': { label: 'ReferringPhysicianName', kind: 'text' },
  '0008,1050': { label: 'PerformingPhysicianName', kind: 'text' },
};

const utf8Decoder = new TextDecoder('utf-8');
const asciiEncoder = new TextEncoder();

export type DicomTypedPixels = Uint8Array | Uint16Array | Int16Array;

export interface ParsedDicomFrame {
  sliceKey: string;
  meta: DicomSliceMeta;
  pixels?: DicomTypedPixels;
  encodedFrameBytes?: Uint8Array;
  encodedMimeType?: string;
}

export interface ParsedDicomInstance {
  sopInstanceUid: string;
  transferSyntaxUid: string;
  transferSyntaxName: string;
  frames: ParsedDicomFrame[];
  unsupportedCodecReason?: string;
}

interface RawElementRecord {
  tag: string;
  group: number;
  element: number;
  vr: string;
  valueOffset: number;
  length: number;
  undefinedLength: boolean;
  items?: Array<Map<string, RawElementRecord>>;
  fragments?: Uint8Array[];
}

function fmtHex4(v: number): string {
  return v.toString(16).toUpperCase().padStart(4, '0');
}

function tagKey(group: number, element: number): string {
  return `${fmtHex4(group)},${fmtHex4(element)}`;
}

export function describeTransferSyntax(uid: string): {
  name: string;
  explicitVr: boolean;
  littleEndian: boolean;
  rle: boolean;
  jpegBaseline: boolean;
  unsupportedReason?: string;
} {
  const clean = uid.trim();
  switch (clean) {
    case TS_IMPLICIT_VR_LE:
      return { name: 'Implicit VR Little Endian', explicitVr: false, littleEndian: true, rle: false, jpegBaseline: false };
    case TS_EXPLICIT_VR_LE:
      return { name: 'Explicit VR Little Endian', explicitVr: true, littleEndian: true, rle: false, jpegBaseline: false };
    case TS_EXPLICIT_VR_BE:
      return { name: 'Explicit VR Big Endian', explicitVr: true, littleEndian: false, rle: false, jpegBaseline: false };
    case TS_RLE_LOSSLESS:
      return { name: 'RLE Lossless', explicitVr: true, littleEndian: true, rle: true, jpegBaseline: false };
    case TS_JPEG_BASELINE:
    case TS_JPEG_EXTENDED:
      return { name: 'JPEG Baseline (8-bit)', explicitVr: true, littleEndian: true, rle: false, jpegBaseline: true };
    case TS_DEFLATED_EXPLICIT_VR_LE:
      return {
        name: 'Deflated Explicit VR LE',
        explicitVr: true,
        littleEndian: true,
        rle: false,
        jpegBaseline: false,
        unsupportedReason: `Compressed DICOM Transfer Syntax (${clean} — Deflated Explicit VR LE) requires inflate decoding.`,
      };
    case '1.2.840.10008.1.2.4.57':
    case '1.2.840.10008.1.2.4.70':
      return {
        name: 'JPEG Lossless',
        explicitVr: true,
        littleEndian: true,
        rle: false,
        jpegBaseline: false,
        unsupportedReason: `Compressed DICOM Transfer Syntax (${clean} — JPEG Lossless) is not yet supported offline; convert to Explicit VR LE or RLE Lossless.`,
      };
    case '1.2.840.10008.1.2.4.80':
    case '1.2.840.10008.1.2.4.81':
      return {
        name: 'JPEG-LS',
        explicitVr: true,
        littleEndian: true,
        rle: false,
        jpegBaseline: false,
        unsupportedReason: `Compressed DICOM Transfer Syntax (${clean} — JPEG-LS) is not yet supported offline; convert to Explicit VR LE or RLE Lossless.`,
      };
    case '1.2.840.10008.1.2.4.90':
    case '1.2.840.10008.1.2.4.91':
      return {
        name: 'JPEG 2000',
        explicitVr: true,
        littleEndian: true,
        rle: false,
        jpegBaseline: false,
        unsupportedReason: `Compressed DICOM Transfer Syntax (${clean} — JPEG 2000) is not yet supported offline; convert to Explicit VR LE or RLE Lossless.`,
      };
    default:
      if (clean.startsWith('1.2.840.10008.1.2.4.')) {
        return {
          name: `Compressed (${clean})`,
          explicitVr: true,
          littleEndian: true,
          rle: false,
          jpegBaseline: false,
          unsupportedReason: `Compressed DICOM Transfer Syntax (${clean}) is not yet supported offline.`,
        };
      }
      return { name: clean || 'Explicit VR Little Endian', explicitVr: true, littleEndian: true, rle: false, jpegBaseline: false };
  }
}

function readStringVal(bytes: Uint8Array, rec?: RawElementRecord): string {
  if (!rec || rec.undefinedLength || rec.length <= 0) return '';
  const slice = bytes.subarray(rec.valueOffset, rec.valueOffset + rec.length);
  return utf8Decoder.decode(slice).replace(/\0+$/g, '').trim();
}

function readNumberArray(bytes: Uint8Array, rec?: RawElementRecord): number[] {
  const s = readStringVal(bytes, rec);
  if (!s) return [];
  return s
    .split('\\')
    .map((p) => Number(p.trim()))
    .filter((n) => Number.isFinite(n));
}

function readUint16Val(view: DataView, bytes: Uint8Array, rec: RawElementRecord | undefined, le: boolean, fallback: number): number {
  if (!rec || rec.undefinedLength) return fallback;
  if ((rec.vr === 'US' || rec.vr === 'OW') && rec.length >= 2) {
    return view.getUint16(rec.valueOffset, le);
  }
  if (rec.vr === 'SS' && rec.length >= 2) {
    return view.getInt16(rec.valueOffset, le);
  }
  const num = Number(readStringVal(bytes, rec).split('\\')[0]);
  return Number.isFinite(num) ? num : fallback;
}

function readIntVal(bytes: Uint8Array, rec: RawElementRecord | undefined, fallback: number): number {
  const s = readStringVal(bytes, rec);
  if (!s) return fallback;
  const parsed = Number(s.split('\\')[0].trim());
  return Number.isFinite(parsed) ? parsed : fallback;
}

function isPrintableVr(a: number, b: number): boolean {
  return a >= 0x41 && a <= 0x5a && b >= 0x41 && b <= 0x5a;
}

function parseEncapsulatedFragments(
  view: DataView,
  bytes: Uint8Array,
  startOffset: number,
  endOffset: number,
  le: boolean
): { fragments: Uint8Array[]; botOffsets: number[]; nextOffset: number } {
  const rawItems: Uint8Array[] = [];
  let pos = startOffset;
  while (pos + 8 <= endOffset) {
    const grp = view.getUint16(pos, le);
    const elm = view.getUint16(pos + 2, le);
    const len = view.getUint32(pos + 4, le);
    pos += 8;
    if (grp === 0xfffe && elm === 0xe0dd) {
      break;
    }
    if (grp !== 0xfffe || elm !== 0xe000) {
      break;
    }
    if (len === 0xffffffff) {
      break;
    }
    const safeEnd = Math.min(endOffset, pos + len);
    rawItems.push(bytes.subarray(pos, safeEnd));
    pos = safeEnd;
  }

  const botOffsets: number[] = [];
  if (rawItems.length > 0 && rawItems[0].byteLength >= 4 && rawItems[0].byteLength % 4 === 0) {
    const botView = new DataView(rawItems[0].buffer, rawItems[0].byteOffset, rawItems[0].byteLength);
    for (let i = 0; i < rawItems[0].byteLength; i += 4) {
      botOffsets.push(botView.getUint32(i, true));
    }
  }
  const fragments = rawItems.slice(1);
  return { fragments, botOffsets, nextOffset: pos };
}

function concatUint8Arrays(chunks: Uint8Array[]): Uint8Array {
  if (chunks.length === 1) return chunks[0];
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

function parseSequenceItems(
  view: DataView,
  bytes: Uint8Array,
  startOffset: number,
  endOffset: number,
  explicitVr: boolean,
  le: boolean,
  depth: number
): { items: Array<Map<string, RawElementRecord>>; nextOffset: number } {
  const items: Array<Map<string, RawElementRecord>> = [];
  let pos = startOffset;

  while (pos + 8 <= endOffset) {
    const grp = view.getUint16(pos, le);
    const elm = view.getUint16(pos + 2, le);
    const len = view.getUint32(pos + 4, le);
    pos += 8;
    if (grp === 0xfffe && elm === 0xe0dd) {
      return { items, nextOffset: pos };
    }
    if (grp !== 0xfffe || elm !== 0xe000) {
      pos -= 8;
      break;
    }

    const undefinedItemLen = len === 0xffffffff;
    const itemEnd = undefinedItemLen ? endOffset : Math.min(endOffset, pos + len);
    if (depth < 4) {
      const parsedItem = parseDatasetRange(view, bytes, pos, itemEnd, explicitVr, le, true, depth + 1);
      items.push(parsedItem.elements);
      pos = undefinedItemLen ? parsedItem.nextOffset : itemEnd;
    } else {
      // Skip deeply nested unknown SQ item safely
      if (undefinedItemLen) {
        const scanned = scanUndefinedItemEnd(view, pos, endOffset, le);
        pos = scanned;
      } else {
        pos = itemEnd;
      }
    }
  }

  return { items, nextOffset: pos };
}

function scanUndefinedItemEnd(view: DataView, startOffset: number, endOffset: number, le: boolean): number {
  let pos = startOffset;
  while (pos + 8 <= endOffset) {
    const g = view.getUint16(pos, le);
    const e = view.getUint16(pos + 2, le);
    const l = view.getUint32(pos + 4, le);
    if (g === 0xfffe && e === 0xe00d) {
      return pos + 8;
    }
    pos += 8;
    if (l !== 0xffffffff) {
      pos = Math.min(endOffset, pos + l);
    }
  }
  return endOffset;
}

function parseDatasetRange(
  view: DataView,
  bytes: Uint8Array,
  startOffset: number,
  endOffset: number,
  initialExplicitVr: boolean,
  initialLe: boolean,
  stopAtItemDelimiter: boolean,
  depth = 0,
  onMetaTransferSyntax?: (tsUid: string) => { explicitVr: boolean; littleEndian: boolean }
): {
  elements: Map<string, RawElementRecord>;
  allRecords: RawElementRecord[];
  nextOffset: number;
  transferSyntaxUid: string;
} {
  const elements = new Map<string, RawElementRecord>();
  const allRecords: RawElementRecord[] = [];
  let pos = startOffset;
  let explicitVr = initialExplicitVr;
  let le = initialLe;
  let metaSwitched = !onMetaTransferSyntax;
  let transferSyntaxUid = initialExplicitVr ? (initialLe ? TS_EXPLICIT_VR_LE : TS_EXPLICIT_VR_BE) : TS_IMPLICIT_VR_LE;

  while (pos + 8 <= endOffset) {
    const peekGroup = view.getUint16(pos, metaSwitched ? le : true);
    if (!metaSwitched && peekGroup !== 0x0002) {
      const tsRec = elements.get('0002,0010');
      if (tsRec) {
        const ts = readStringVal(bytes, tsRec);
        if (ts) {
          transferSyntaxUid = ts;
          const desc = describeTransferSyntax(ts);
          explicitVr = desc.explicitVr;
          le = desc.littleEndian;
        }
      } else if (onMetaTransferSyntax) {
        // Fallback probe if dataset started without TS tag
        if (pos + 6 <= endOffset && !isPrintableVr(bytes[pos + 4], bytes[pos + 5])) {
          explicitVr = false;
          le = true;
          transferSyntaxUid = TS_IMPLICIT_VR_LE;
        }
      }
      metaSwitched = true;
    }

    const activeLe = metaSwitched ? le : true;
    const activeExplicit = metaSwitched ? explicitVr : true;

    const group = view.getUint16(pos, activeLe);
    const element = view.getUint16(pos + 2, activeLe);

    if (stopAtItemDelimiter && group === 0xfffe && element === 0xe00d) {
      pos += 8;
      break;
    }
    if (group === 0xfffe && element === 0xe0dd) {
      pos += 8;
      break;
    }

    const key = tagKey(group, element);
    let vr = IMPLICIT_TAG_VR[key] ?? 'UN';
    let length = 0;
    let valueOffset = pos + 8;

    if (activeExplicit) {
      const b4 = bytes[pos + 4];
      const b5 = bytes[pos + 5];
      if (isPrintableVr(b4, b5)) {
        vr = String.fromCharCode(b4, b5);
        if (LONG_EXPLICIT_VRS.has(vr)) {
          if (pos + 12 > endOffset) break;
          length = view.getUint32(pos + 8, activeLe);
          valueOffset = pos + 12;
        } else {
          length = view.getUint16(pos + 6, activeLe);
          valueOffset = pos + 8;
        }
      } else {
        // Resilient Implicit fallback inside mislabeled explicit stream
        length = view.getUint32(pos + 4, activeLe);
        valueOffset = pos + 8;
      }
    } else {
      length = view.getUint32(pos + 4, activeLe);
      valueOffset = pos + 8;
    }

    const undefinedLength = length === 0xffffffff;
    if (key === '7FE0,0010' && undefinedLength) {
      const enc = parseEncapsulatedFragments(view, bytes, valueOffset, endOffset, activeLe);
      const rec: RawElementRecord = {
        tag: key,
        group,
        element,
        vr,
        valueOffset,
        length: 0,
        undefinedLength: true,
        fragments: enc.fragments,
      };
      elements.set(key, rec);
      allRecords.push(rec);
      pos = enc.nextOffset;
      continue;
    }

    if (vr === 'SQ' || (undefinedLength && key !== '7FE0,0010')) {
      const seqEnd = undefinedLength ? endOffset : Math.min(endOffset, valueOffset + length);
      const seq = parseSequenceItems(view, bytes, valueOffset, seqEnd, activeExplicit, activeLe, depth);
      const rec: RawElementRecord = {
        tag: key,
        group,
        element,
        vr: 'SQ',
        valueOffset,
        length: undefinedLength ? seq.nextOffset - valueOffset : length,
        undefinedLength,
        items: seq.items,
      };
      if (!elements.has(key)) elements.set(key, rec);
      allRecords.push(rec);
      pos = undefinedLength ? seq.nextOffset : seqEnd;
      continue;
    }

    const clampedEnd = Math.min(endOffset, valueOffset + length);
    const rec: RawElementRecord = {
      tag: key,
      group,
      element,
      vr,
      valueOffset,
      length: clampedEnd - valueOffset,
      undefinedLength: false,
    };
    if (!elements.has(key)) elements.set(key, rec);
    allRecords.push(rec);

    if (key === '0002,0010' && onMetaTransferSyntax) {
      const ts = readStringVal(bytes, rec);
      if (ts) {
        transferSyntaxUid = ts;
        const resolved = onMetaTransferSyntax(ts);
        explicitVr = resolved.explicitVr;
        le = resolved.littleEndian;
      }
    }

    pos = clampedEnd;
  }

  return { elements, allRecords, nextOffset: pos, transferSyntaxUid };
}

function decodeRleSegment(src: Uint8Array, expectedBytes: number): Uint8Array {
  const out = new Uint8Array(expectedBytes);
  let i = 0;
  let o = 0;
  while (i < src.byteLength && o < expectedBytes) {
    const raw = src[i++];
    const n = raw > 127 ? raw - 256 : raw;
    if (n >= 0 && n <= 127) {
      const count = Math.min(n + 1, expectedBytes - o, src.byteLength - i);
      out.set(src.subarray(i, i + count), o);
      i += n + 1;
      o += count;
    } else if (n >= -127 && n <= -1) {
      if (i >= src.byteLength) break;
      const val = src[i++];
      const count = Math.min(1 - n, expectedBytes - o);
      out.fill(val, o, o + count);
      o += count;
    }
    // n === -128 -> noop
  }
  return out;
}

export function decodeDicomRleFrame(
  frameBytes: Uint8Array,
  rows: number,
  columns: number,
  bitsAllocated: number,
  bitsStored: number,
  pixelRepresentation: 0 | 1,
  samplesPerPixel: number
): DicomTypedPixels {
  if (frameBytes.byteLength < 64) {
    throw new Error('Invalid DICOM RLE header (< 64 bytes).');
  }
  const view = new DataView(frameBytes.buffer, frameBytes.byteOffset, frameBytes.byteLength);
  const numSegments = view.getInt32(0, true);
  const offsets: number[] = [];
  for (let s = 0; s < Math.min(15, numSegments); s++) {
    offsets.push(view.getInt32(4 + s * 4, true));
  }
  const pixelCount = rows * columns;
  const decodedSegments: Uint8Array[] = [];
  for (let s = 0; s < offsets.length; s++) {
    const start = offsets[s];
    const end = s + 1 < offsets.length ? offsets[s + 1] : frameBytes.byteLength;
    decodedSegments.push(decodeRleSegment(frameBytes.subarray(start, end), pixelCount));
  }

  if (samplesPerPixel === 3) {
    const out = new Uint8Array(pixelCount * 3);
    const rSeg = decodedSegments[0] ?? new Uint8Array(pixelCount);
    const gSeg = decodedSegments[1] ?? new Uint8Array(pixelCount);
    const bSeg = decodedSegments[2] ?? new Uint8Array(pixelCount);
    for (let i = 0; i < pixelCount; i++) {
      out[i * 3] = rSeg[i];
      out[i * 3 + 1] = gSeg[i];
      out[i * 3 + 2] = bSeg[i];
    }
    return out;
  }

  if (bitsAllocated <= 8) {
    return decodedSegments[0] ?? new Uint8Array(pixelCount);
  }

  // DICOM PS3.5 Annex G.2: 16-bit samples split into MSB segment [0], LSB segment [1]
  const msbSeg = decodedSegments[0] ?? new Uint8Array(pixelCount);
  const lsbSeg = decodedSegments[1] ?? new Uint8Array(pixelCount);
  const mask = bitsStored >= 16 ? 0xffff : (1 << bitsStored) - 1;
  const signBit = 1 << (bitsStored - 1);
  const signExtendBase = 1 << bitsStored;

  if (pixelRepresentation === 1) {
    const out = new Int16Array(pixelCount);
    for (let i = 0; i < pixelCount; i++) {
      let val = ((msbSeg[i] << 8) | lsbSeg[i]) & mask;
      if (val & signBit) val -= signExtendBase;
      out[i] = val;
    }
    return out;
  }

  const out = new Uint16Array(pixelCount);
  for (let i = 0; i < pixelCount; i++) {
    out[i] = ((msbSeg[i] << 8) | lsbSeg[i]) & mask;
  }
  return out;
}

function decodeUncompressedFrame(
  rawBytes: Uint8Array,
  frameOffsetBytes: number,
  rows: number,
  columns: number,
  bitsAllocated: number,
  bitsStored: number,
  highBit: number,
  pixelRepresentation: 0 | 1,
  samplesPerPixel: number,
  planarConfiguration: number,
  littleEndian: boolean
): DicomTypedPixels {
  const pixelCount = rows * columns;
  if (samplesPerPixel === 3) {
    const out = new Uint8Array(pixelCount * 3);
    if (planarConfiguration === 1) {
      for (let i = 0; i < pixelCount; i++) {
        out[i * 3] = rawBytes[frameOffsetBytes + i] ?? 0;
        out[i * 3 + 1] = rawBytes[frameOffsetBytes + pixelCount + i] ?? 0;
        out[i * 3 + 2] = rawBytes[frameOffsetBytes + pixelCount * 2 + i] ?? 0;
      }
    } else {
      const avail = Math.min(pixelCount * 3, Math.max(0, rawBytes.byteLength - frameOffsetBytes));
      out.set(rawBytes.subarray(frameOffsetBytes, frameOffsetBytes + avail), 0);
    }
    return out;
  }

  if (bitsAllocated <= 8) {
    const out = new Uint8Array(pixelCount);
    const avail = Math.min(pixelCount, Math.max(0, rawBytes.byteLength - frameOffsetBytes));
    out.set(rawBytes.subarray(frameOffsetBytes, frameOffsetBytes + avail), 0);
    return out;
  }

  const view = new DataView(rawBytes.buffer, rawBytes.byteOffset, rawBytes.byteLength);
  const availSamples = Math.min(
    pixelCount,
    Math.floor(Math.max(0, rawBytes.byteLength - frameOffsetBytes) / 2)
  );
  const shift = Math.max(0, highBit + 1 - bitsStored);
  const mask = bitsStored >= 16 ? 0xffff : (1 << bitsStored) - 1;
  const signBit = 1 << (bitsStored - 1);
  const signExtendBase = 1 << bitsStored;

  if (pixelRepresentation === 1) {
    const out = new Int16Array(pixelCount);
    for (let i = 0; i < availSamples; i++) {
      let val = (view.getUint16(frameOffsetBytes + i * 2, littleEndian) >> shift) & mask;
      if (val & signBit) val -= signExtendBase;
      out[i] = val;
    }
    return out;
  }

  const out = new Uint16Array(pixelCount);
  for (let i = 0; i < availSamples; i++) {
    out[i] = (view.getUint16(frameOffsetBytes + i * 2, littleEndian) >> shift) & mask;
  }
  return out;
}

export function parseDicomPart10(
  bytes: Uint8Array,
  options: { fileName?: string } = {}
): ParsedDicomInstance {
  if (bytes.byteLength < 16) {
    throw new Error('DICOM file is too small to contain valid Part 10 headers.');
  }
  const hasPreamble = isDicomMagic(bytes);
  const startOffset = hasPreamble ? 132 : 0;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  // If no DICM preamble, check if first tag is group 0002 or implicit LE dataset
  const firstExplicitVr = hasPreamble || (bytes.byteLength >= 8 && isPrintableVr(bytes[4], bytes[5]));
  const parsed = parseDatasetRange(
    view,
    bytes,
    startOffset,
    bytes.byteLength,
    firstExplicitVr,
    true,
    false,
    0,
    (ts) => describeTransferSyntax(ts)
  );

  const els = parsed.elements;
  const tsUid = parsed.transferSyntaxUid;
  const tsInfo = describeTransferSyntax(tsUid);

  const fileName = options.fileName ?? 'image.dcm';
  const sopInstanceUid =
    readStringVal(bytes, els.get('0008,0018')) || `sop_${fileName.replace(/[^a-zA-Z0-9_-]/g, '_')}`;
  const studyInstanceUid = readStringVal(bytes, els.get('0020,000D')) || 'study_default';
  const seriesInstanceUid = readStringVal(bytes, els.get('0020,000E')) || 'series_default';
  const modality = readStringVal(bytes, els.get('0008,0060')) || 'OT';
  const studyDescription = readStringVal(bytes, els.get('0008,1030')) || 'DICOM Study';
  const seriesDescription = readStringVal(bytes, els.get('0008,103E')) || `${modality} Series`;
  const seriesNumber = readIntVal(bytes, els.get('0020,0011'), 1);
  const instanceNumber = readIntVal(bytes, els.get('0020,0013'), 1);

  const rows = Math.max(1, readUint16Val(view, bytes, els.get('0028,0010'), tsInfo.littleEndian, 1));
  const columns = Math.max(1, readUint16Val(view, bytes, els.get('0028,0011'), tsInfo.littleEndian, 1));
  const samplesPerPixel = Math.max(
    1,
    Math.min(3, readUint16Val(view, bytes, els.get('0028,0002'), tsInfo.littleEndian, 1))
  );
  const planarConfiguration = readUint16Val(view, bytes, els.get('0028,0006'), tsInfo.littleEndian, 0);
  const photometricInterpretation = readStringVal(bytes, els.get('0028,0004')) || 'MONOCHROME2';
  const bitsAllocated = readUint16Val(view, bytes, els.get('0028,0100'), tsInfo.littleEndian, 16);
  const bitsStored = Math.min(
    bitsAllocated,
    readUint16Val(view, bytes, els.get('0028,0101'), tsInfo.littleEndian, bitsAllocated)
  );
  const highBit = readUint16Val(view, bytes, els.get('0028,0102'), tsInfo.littleEndian, bitsStored - 1);
  const pixelRepRaw = readUint16Val(view, bytes, els.get('0028,0103'), tsInfo.littleEndian, 0);
  const pixelRepresentation: 0 | 1 = pixelRepRaw === 1 ? 1 : 0;

  const numFrames = Math.max(1, Math.round(readIntVal(bytes, els.get('0028,0008'), 1)));
  const frameTimeMsVal = readIntVal(bytes, els.get('0018,1063'), 0);
  const rescaleIntercept = readIntVal(bytes, els.get('0028,1052'), 0);
  const rescaleSlopeRaw = readIntVal(bytes, els.get('0028,1053'), 1);
  const rescaleSlope = rescaleSlopeRaw === 0 ? 1 : rescaleSlopeRaw;
  const rescaleType = readStringVal(bytes, els.get('0028,1054')) || undefined;

  const wcArr = readNumberArray(bytes, els.get('0028,1050'));
  const wwArr = readNumberArray(bytes, els.get('0028,1051'));
  const psArr = readNumberArray(bytes, els.get('0028,0030'));
  const ipsArr = readNumberArray(bytes, els.get('0018,1164'));
  const sliceThicknessArr = readNumberArray(bytes, els.get('0018,0050'));
  const sliceLocArr = readNumberArray(bytes, els.get('0020,1041'));
  const ippArr = readNumberArray(bytes, els.get('0020,0032'));
  const iopArr = readNumberArray(bytes, els.get('0020,0037'));

  const baseMeta: Omit<DicomSliceMeta, 'sliceKey' | 'frameIndex'> = {
    fileName,
    sopInstanceUid,
    studyInstanceUid,
    seriesInstanceUid,
    seriesDescription,
    studyDescription,
    seriesNumber,
    instanceNumber,
    totalFramesInInstance: numFrames,
    ...(frameTimeMsVal > 0 ? { frameTimeMs: frameTimeMsVal } : {}),
    modality,
    rows,
    columns,
    samplesPerPixel,
    photometricInterpretation,
    bitsAllocated,
    bitsStored,
    highBit,
    pixelRepresentation,
    rescaleIntercept,
    rescaleSlope,
    ...(rescaleType ? { rescaleType } : {}),
    ...(wcArr.length > 0 ? { defaultWindowCenter: wcArr[0] } : {}),
    ...(wwArr.length > 0 && wwArr[0] > 0 ? { defaultWindowWidth: wwArr[0] } : {}),
    ...(psArr.length >= 2 ? { pixelSpacing: [psArr[0], psArr[1]] } : {}),
    ...(ipsArr.length >= 2 ? { imagerPixelSpacing: [ipsArr[0], ipsArr[1]] } : {}),
    ...(sliceThicknessArr.length > 0 ? { sliceThicknessMm: sliceThicknessArr[0] } : {}),
    ...(sliceLocArr.length > 0 ? { sliceLocation: sliceLocArr[0] } : {}),
    ...(ippArr.length >= 3 ? { imagePositionPatient: [ippArr[0], ippArr[1], ippArr[2]] } : {}),
    ...(iopArr.length >= 6
      ? { imageOrientationPatient: [iopArr[0], iopArr[1], iopArr[2], iopArr[3], iopArr[4], iopArr[5]] }
      : {}),
    transferSyntaxUid: tsUid,
    transferSyntaxName: tsInfo.name,
    burnedInAnnotation: readStringVal(bytes, els.get('0028,0301')) || undefined,
    patientName: readStringVal(bytes, els.get('0010,0010')) || undefined,
    patientId: readStringVal(bytes, els.get('0010,0020')) || undefined,
    patientBirthDate: readStringVal(bytes, els.get('0010,0030')) || undefined,
    patientSex: readStringVal(bytes, els.get('0010,0040')) || undefined,
    studyDate: readStringVal(bytes, els.get('0008,0020')) || undefined,
    accessionNumber: readStringVal(bytes, els.get('0008,0050')) || undefined,
    institutionName: readStringVal(bytes, els.get('0008,0080')) || undefined,
    ...(tsInfo.unsupportedReason ? { unsupportedCodecReason: tsInfo.unsupportedReason } : {}),
  };

  const pixelRec = els.get('7FE0,0010');
  const frames: ParsedDicomFrame[] = [];

  if (tsInfo.unsupportedReason || !pixelRec) {
    frames.push({
      sliceKey: `${sopInstanceUid}#0`,
      meta: {
        ...baseMeta,
        sliceKey: `${sopInstanceUid}#0`,
        frameIndex: 0,
        unsupportedCodecReason:
          tsInfo.unsupportedReason ?? 'Missing Pixel Data (7FE0,0010) in DICOM instance.',
      },
    });
    return {
      sopInstanceUid,
      transferSyntaxUid: tsUid,
      transferSyntaxName: tsInfo.name,
      frames,
      unsupportedCodecReason: tsInfo.unsupportedReason,
    };
  }

  const fragments = pixelRec.fragments ?? [];
  const frameChunks: Uint8Array[] = [];
  if (pixelRec.undefinedLength || fragments.length > 0) {
    if (numFrames <= 1) {
      frameChunks.push(concatUint8Arrays(fragments));
    } else if (fragments.length === numFrames) {
      for (const f of fragments) frameChunks.push(f);
    } else {
      const combined = concatUint8Arrays(fragments);
      const per = Math.floor(combined.byteLength / numFrames);
      for (let f = 0; f < numFrames; f++) {
        frameChunks.push(combined.subarray(f * per, f === numFrames - 1 ? combined.byteLength : (f + 1) * per));
      }
    }
  }

  const bytesPerSample = bitsAllocated <= 8 ? 1 : 2;
  const frameByteSize = rows * columns * samplesPerPixel * bytesPerSample;

  for (let f = 0; f < numFrames; f++) {
    const sliceKey = `${sopInstanceUid}#${f}`;
    const meta: DicomSliceMeta = {
      ...baseMeta,
      sliceKey,
      frameIndex: f,
    };
    if (tsInfo.jpegBaseline) {
      frames.push({
        sliceKey,
        meta,
        encodedFrameBytes: frameChunks[f] ?? new Uint8Array(0),
        encodedMimeType: 'image/jpeg',
      });
    } else if (tsInfo.rle) {
      const frameBytes = frameChunks[f] ?? bytes.subarray(pixelRec.valueOffset, pixelRec.valueOffset + pixelRec.length);
      frames.push({
        sliceKey,
        meta,
        pixels: decodeDicomRleFrame(
          frameBytes,
          rows,
          columns,
          bitsAllocated,
          bitsStored,
          pixelRepresentation,
          samplesPerPixel
        ),
      });
    } else {
      const frameOffset = pixelRec.valueOffset + f * frameByteSize;
      frames.push({
        sliceKey,
        meta,
        pixels: decodeUncompressedFrame(
          bytes,
          frameOffset,
          rows,
          columns,
          bitsAllocated,
          bitsStored,
          highBit,
          pixelRepresentation,
          samplesPerPixel,
          planarConfiguration,
          tsInfo.littleEndian
        ),
      });
    }
  }

  return {
    sopInstanceUid,
    transferSyntaxUid: tsUid,
    transferSyntaxName: tsInfo.name,
    frames,
  };
}

export function scrubDicomMetadataBytes(bytes: Uint8Array): {
  bytes: Uint8Array;
  scrubbedTags: string[];
  burnedInWarning: boolean;
} {
  const cloned = new Uint8Array(bytes);
  const startOffset = isDicomMagic(cloned) ? 132 : 0;
  const view = new DataView(cloned.buffer, cloned.byteOffset, cloned.byteLength);
  const firstExplicitVr = startOffset > 0 || (cloned.byteLength >= 8 && isPrintableVr(cloned[4], cloned[5]));

  const parsed = parseDatasetRange(
    view,
    cloned,
    startOffset,
    cloned.byteLength,
    firstExplicitVr,
    true,
    false,
    0,
    (ts) => describeTransferSyntax(ts)
  );

  const scrubbedTags: string[] = [];
  for (const rec of parsed.allRecords) {
    const rule = PHI_SCRUB_TAGS[rec.tag];
    if (!rule || rec.undefinedLength || rec.length <= 0) continue;

    const fillString =
      rule.kind === 'date'
        ? rec.length >= 8
          ? '19000101'
          : '0'.repeat(rec.length)
        : rec.length >= 10
        ? 'ANONYMIZED'
        : 'ANON'.slice(0, rec.length);

    const encoded = asciiEncoder.encode(fillString);
    for (let i = 0; i < rec.length; i++) {
      cloned[rec.valueOffset + i] = i < encoded.byteLength ? encoded[i] : 0x20;
    }
    scrubbedTags.push(rule.label);
  }

  const mod = readStringVal(cloned, parsed.elements.get('0008,0060')).toUpperCase();
  const burnedIn = readStringVal(cloned, parsed.elements.get('0028,0301')).toUpperCase();
  const burnedInWarning = burnedIn === 'YES' || mod === 'US' || mod === 'SC';

  return {
    bytes: cloned,
    scrubbedTags: [...new Set(scrubbedTags)],
    burnedInWarning,
  };
}
