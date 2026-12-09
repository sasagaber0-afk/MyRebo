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

/**
 * Safety bounds against malformed/corrupted DICOM dimensions and allocations
 * while comfortably accommodating high-resolution multi-frame clinical studies.
 */
export const DICOM_LIMITS = {
  MAX_ROWS: 16_384,
  MAX_COLUMNS: 16_384,
  MAX_FRAMES: 4_096,
  MAX_PIXELS_PER_FRAME: 67_108_864, // e.g. 8192 x 8192
  MAX_TOTAL_DECODED_PIXELS: 268_435_456,
  MAX_TOTAL_DECODED_BYTES: 256 * 1024 * 1024,
  MAX_ENCAPSULATED_FRAGMENTS: 65_536,
  MAX_ENCAPSULATED_BYTES: 256 * 1024 * 1024,
  MAX_SEQUENCE_ITEMS: 16_384,
  MAX_SEQUENCE_DEPTH: 8,
} as const;

function safeMultiply(a: number, b: number, maxAllowed: number, label: string): number {
  if (!Number.isSafeInteger(a) || !Number.isSafeInteger(b) || a <= 0 || b <= 0) {
    throw new Error(`Invalid DICOM dimension/multiplier for ${label}: ${a} × ${b}.`);
  }
  if (a > Math.floor(maxAllowed / b)) {
    throw new Error(`DICOM ${label} (${a} × ${b}) exceeds safety limit (${maxAllowed}).`);
  }
  return a * b;
}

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
  '0020,9111': 'SQ',
  '0020,9113': 'SQ',
  '0020,9116': 'SQ',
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
  '0028,9110': 'SQ',
  '0028,9132': 'SQ',
  '0028,9145': 'SQ',
  '5200,9229': 'SQ',
  '5200,9230': 'SQ',
  '7FE0,0001': 'OV',
  '7FE0,0002': 'OV',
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

export type DicomTypedPixels = Uint8Array | Int8Array | Uint16Array | Int16Array;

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

export interface EncapsulatedPixelData {
  fragments: Uint8Array[];
  fragmentItemOffsets: number[];
  botOffsets: number[];
  botMalformed: boolean;
  truncated: boolean;
  malformedReason?: string;
  nextOffset: number;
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
  encapsulated?: EncapsulatedPixelData;
}

export interface TransferSyntaxDescriptor {
  name: string;
  supported: boolean;
  metadataReadable: boolean;
  explicitVr: boolean;
  littleEndian: boolean;
  encapsulated: boolean;
  rle: boolean;
  jpegBaseline: boolean;
  unsupportedReason?: string;
}

function fmtHex4(v: number): string {
  return v.toString(16).toUpperCase().padStart(4, '0');
}

function tagKey(group: number, element: number): string {
  return `${fmtHex4(group)},${fmtHex4(element)}`;
}

export function describeTransferSyntax(uid: string): TransferSyntaxDescriptor {
  const clean = uid.trim();
  switch (clean) {
    case TS_IMPLICIT_VR_LE:
      return {
        name: 'Implicit VR Little Endian',
        supported: true,
        metadataReadable: true,
        explicitVr: false,
        littleEndian: true,
        encapsulated: false,
        rle: false,
        jpegBaseline: false,
      };
    case TS_EXPLICIT_VR_LE:
      return {
        name: 'Explicit VR Little Endian',
        supported: true,
        metadataReadable: true,
        explicitVr: true,
        littleEndian: true,
        encapsulated: false,
        rle: false,
        jpegBaseline: false,
      };
    case TS_EXPLICIT_VR_BE:
      return {
        name: 'Explicit VR Big Endian',
        supported: true,
        metadataReadable: true,
        explicitVr: true,
        littleEndian: false,
        encapsulated: false,
        rle: false,
        jpegBaseline: false,
      };
    case TS_RLE_LOSSLESS:
      return {
        name: 'RLE Lossless',
        supported: true,
        metadataReadable: true,
        explicitVr: true,
        littleEndian: true,
        encapsulated: true,
        rle: true,
        jpegBaseline: false,
      };
    case TS_JPEG_BASELINE:
      return {
        name: 'JPEG Baseline (8-bit)',
        supported: true,
        metadataReadable: true,
        explicitVr: true,
        littleEndian: true,
        encapsulated: true,
        rle: false,
        jpegBaseline: true,
      };
    case TS_JPEG_EXTENDED:
      return {
        name: 'JPEG Extended (Process 2 & 4)',
        supported: false,
        metadataReadable: true,
        explicitVr: true,
        littleEndian: true,
        encapsulated: true,
        rle: false,
        jpegBaseline: false,
        unsupportedReason: `Compressed DICOM Transfer Syntax (${clean} — JPEG Extended 12-bit) is not supported offline; only 8-bit JPEG Baseline (1.2.840.10008.1.2.4.50), RLE Lossless, or uncompressed Transfer Syntaxes are supported.`,
      };
    case TS_DEFLATED_EXPLICIT_VR_LE:
      return {
        name: 'Deflated Explicit VR LE',
        supported: false,
        metadataReadable: false,
        explicitVr: true,
        littleEndian: true,
        encapsulated: false,
        rle: false,
        jpegBaseline: false,
        unsupportedReason: `Compressed DICOM Transfer Syntax (${clean} — Deflated Explicit VR LE) requires inflate decoding.`,
      };
    case '1.2.840.10008.1.2.4.57':
    case '1.2.840.10008.1.2.4.70':
      return {
        name: 'JPEG Lossless',
        supported: false,
        metadataReadable: true,
        explicitVr: true,
        littleEndian: true,
        encapsulated: true,
        rle: false,
        jpegBaseline: false,
        unsupportedReason: `Compressed DICOM Transfer Syntax (${clean} — JPEG Lossless) is not yet supported offline; convert to Explicit VR LE or RLE Lossless.`,
      };
    case '1.2.840.10008.1.2.4.80':
    case '1.2.840.10008.1.2.4.81':
      return {
        name: 'JPEG-LS',
        supported: false,
        metadataReadable: true,
        explicitVr: true,
        littleEndian: true,
        encapsulated: true,
        rle: false,
        jpegBaseline: false,
        unsupportedReason: `Compressed DICOM Transfer Syntax (${clean} — JPEG-LS) is not yet supported offline; convert to Explicit VR LE or RLE Lossless.`,
      };
    case '1.2.840.10008.1.2.4.90':
    case '1.2.840.10008.1.2.4.91':
      return {
        name: 'JPEG 2000',
        supported: false,
        metadataReadable: true,
        explicitVr: true,
        littleEndian: true,
        encapsulated: true,
        rle: false,
        jpegBaseline: false,
        unsupportedReason: `Compressed DICOM Transfer Syntax (${clean} — JPEG 2000) is not yet supported offline; convert to Explicit VR LE or RLE Lossless.`,
      };
    default:
      if (clean.startsWith('1.2.840.10008.1.2.4.')) {
        return {
          name: `Compressed (${clean})`,
          supported: false,
          metadataReadable: true,
          explicitVr: true,
          littleEndian: true,
          encapsulated: true,
          rle: false,
          jpegBaseline: false,
          unsupportedReason: `Compressed DICOM Transfer Syntax (${clean}) is not yet supported offline.`,
        };
      }
      return {
        name: clean ? `Unsupported (${clean})` : 'Unknown Transfer Syntax',
        supported: false,
        metadataReadable: false,
        explicitVr: true,
        littleEndian: true,
        encapsulated: false,
        rle: false,
        jpegBaseline: false,
        unsupportedReason: `Unsupported or unknown DICOM Transfer Syntax (${clean || 'empty'}). Supported syntaxes: Implicit VR LE, Explicit VR LE/BE, RLE Lossless, and JPEG Baseline (8-bit).`,
      };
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
    .map((p) => p.trim())
    .filter((p) => p.length > 0)
    .map((p) => Number(p))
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
): EncapsulatedPixelData {
  let pos = startOffset;
  let botBytes: Uint8Array = new Uint8Array(0);
  let botMalformed = false;
  let truncated = false;
  let malformedReason: string | undefined;
  let foundDelimiter = false;
  let hasBotItem = false;
  let firstFragmentTagOffset = -1;
  const fragments: Uint8Array[] = [];
  const fragmentItemOffsets: number[] = [];
  let cumulativeBytes = 0;

  while (pos + 8 <= endOffset) {
    const itemTagOffset = pos;
    const grp = view.getUint16(pos, le);
    const elm = view.getUint16(pos + 2, le);
    const len = view.getUint32(pos + 4, le);
    pos += 8;
    if (grp === 0xfffe && elm === 0xe0dd) {
      if (len !== 0) {
        malformedReason = 'Invalid non-zero length on Sequence Delimitation Item (FFFE,E0DD).';
      }
      foundDelimiter = true;
      break;
    }
    if (grp !== 0xfffe || elm !== 0xe000) {
      malformedReason = `Unexpected item tag (${fmtHex4(grp)},${fmtHex4(elm)}) inside encapsulated Pixel Data.`;
      truncated = true;
      break;
    }
    if (len === 0xffffffff) {
      malformedReason = 'Encapsulated Pixel Data fragment item cannot use undefined length (FFFFFFFF).';
      truncated = true;
      break;
    }
    if (len > endOffset - pos) {
      malformedReason = `Truncated encapsulated fragment item: declared ${len} bytes exceeds remaining ${endOffset - pos} bytes.`;
      truncated = true;
      break;
    }

    const itemEnd = pos + len;
    if (!hasBotItem) {
      hasBotItem = true;
      botBytes = bytes.subarray(pos, itemEnd);
      if (len > 0 && len % 4 !== 0) {
        botMalformed = true;
        malformedReason = `Malformed Basic Offset Table length (${len} bytes; must be multiple of 4).`;
      }
      pos = itemEnd;
      continue;
    }

    if (fragments.length >= DICOM_LIMITS.MAX_ENCAPSULATED_FRAGMENTS) {
      throw new Error(
        `Encapsulated Pixel Data fragment count exceeds limit (${DICOM_LIMITS.MAX_ENCAPSULATED_FRAGMENTS}).`
      );
    }
    if (len > DICOM_LIMITS.MAX_ENCAPSULATED_BYTES - cumulativeBytes) {
      throw new Error(
        `Cumulative encapsulated Pixel Data exceeds limit (${DICOM_LIMITS.MAX_ENCAPSULATED_BYTES} bytes).`
      );
    }
    cumulativeBytes += len;

    if (firstFragmentTagOffset < 0) {
      firstFragmentTagOffset = itemTagOffset;
    }
    fragmentItemOffsets.push(itemTagOffset - firstFragmentTagOffset);
    fragments.push(bytes.subarray(pos, itemEnd));
    pos = itemEnd;
  }

  if (!foundDelimiter && !truncated) {
    truncated = true;
    malformedReason =
      malformedReason ?? 'Truncated encapsulated Pixel Data: missing Sequence Delimitation Item (FFFE,E0DD).';
  }

  const botOffsets: number[] = [];
  if (!botMalformed && botBytes.byteLength >= 4) {
    const botView = new DataView(botBytes.buffer, botBytes.byteOffset, botBytes.byteLength);
    for (let i = 0; i < botBytes.byteLength; i += 4) {
      botOffsets.push(botView.getUint32(i, true));
    }
  }

  return {
    fragments,
    fragmentItemOffsets,
    botOffsets,
    botMalformed,
    truncated,
    ...(malformedReason ? { malformedReason } : {}),
    nextOffset: pos,
  };
}

function concatUint8Arrays(chunks: Uint8Array[], maxBytes = DICOM_LIMITS.MAX_ENCAPSULATED_BYTES): Uint8Array {
  if (chunks.length === 0) return new Uint8Array(0);
  if (chunks.length === 1) return chunks[0];
  let total = 0;
  for (const c of chunks) {
    if (c.byteLength > maxBytes - total) {
      throw new Error(`Concatenated frame payload exceeds safety limit (${maxBytes} bytes).`);
    }
    total += c.byteLength;
  }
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
    if (items.length >= DICOM_LIMITS.MAX_SEQUENCE_ITEMS) {
      throw new Error(`DICOM sequence item count exceeds limit (${DICOM_LIMITS.MAX_SEQUENCE_ITEMS}).`);
    }

    const undefinedItemLen = len === 0xffffffff;
    if (!undefinedItemLen && len > endOffset - pos) {
      throw new Error(
        `Truncated DICOM sequence item: declared ${len} bytes exceeds remaining ${endOffset - pos} bytes.`
      );
    }
    const itemEnd = undefinedItemLen ? endOffset : pos + len;
    if (depth < DICOM_LIMITS.MAX_SEQUENCE_DEPTH) {
      const parsedItem = parseDatasetRange(view, bytes, pos, itemEnd, explicitVr, le, true, depth + 1);
      items.push(parsedItem.elements);
      pos = undefinedItemLen ? parsedItem.nextOffset : itemEnd;
    } else {
      throw new Error(`DICOM nested sequence depth exceeds safety limit (${DICOM_LIMITS.MAX_SEQUENCE_DEPTH}).`);
    }
  }

  return { items, nextOffset: pos };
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
  onMetaTransferSyntax?: (tsUid: string) => TransferSyntaxDescriptor,
  hasPreamble = false
): {
  elements: Map<string, RawElementRecord>;
  allRecords: RawElementRecord[];
  nextOffset: number;
  transferSyntaxUid: string;
  stoppedUnreadableMeta?: TransferSyntaxDescriptor;
} {
  const elements = new Map<string, RawElementRecord>();
  const allRecords: RawElementRecord[] = [];
  let pos = startOffset;
  let explicitVr = initialExplicitVr;
  let le = initialLe;
  let metaSwitched = !onMetaTransferSyntax;
  let hasMetaTransferSyntaxTag = false;
  let metaTransferSyntaxUid = '';
  let transferSyntaxUid = initialExplicitVr
    ? initialLe
      ? TS_EXPLICIT_VR_LE
      : TS_EXPLICIT_VR_BE
    : TS_IMPLICIT_VR_LE;

  while (pos + 8 <= endOffset) {
    const peekGroup = view.getUint16(pos, metaSwitched ? le : true);
    if (!metaSwitched && peekGroup !== 0x0002) {
      if (hasMetaTransferSyntaxTag || hasPreamble) {
        transferSyntaxUid = metaTransferSyntaxUid;
        const desc = onMetaTransferSyntax
          ? onMetaTransferSyntax(transferSyntaxUid)
          : describeTransferSyntax(transferSyntaxUid);
        if (!desc.metadataReadable) {
          return {
            elements,
            allRecords,
            nextOffset: pos,
            transferSyntaxUid,
            stoppedUnreadableMeta: desc,
          };
        }
        explicitVr = desc.explicitVr;
        le = desc.littleEndian;
      } else if (onMetaTransferSyntax) {
        // Raw dataset without DICM preamble or File Meta Group 0002: detect Implicit vs Explicit LE only
        if (pos + 6 <= endOffset && !isPrintableVr(bytes[pos + 4], bytes[pos + 5])) {
          explicitVr = false;
          le = true;
          transferSyntaxUid = TS_IMPLICIT_VR_LE;
        } else {
          explicitVr = true;
          le = true;
          transferSyntaxUid = TS_EXPLICIT_VR_LE;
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
          if (pos + 12 > endOffset) {
            throw new Error(`Truncated DICOM explicit long-VR element header (${key}).`);
          }
          length = view.getUint32(pos + 8, activeLe);
          valueOffset = pos + 12;
        } else {
          length = view.getUint16(pos + 6, activeLe);
          valueOffset = pos + 8;
        }
      } else {
        // Group 0002 or raw dataset Implicit fallback only when VR bytes are non-ASCII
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
        encapsulated: enc,
      };
      elements.set(key, rec);
      allRecords.push(rec);
      pos = enc.nextOffset;
      continue;
    }

    if (vr === 'SQ' || (undefinedLength && key !== '7FE0,0010')) {
      if (!undefinedLength && length > endOffset - valueOffset) {
        throw new Error(
          `Truncated DICOM sequence (${key}): declared ${length} bytes exceeds remaining ${endOffset - valueOffset} bytes.`
        );
      }
      const seqEnd = undefinedLength ? endOffset : valueOffset + length;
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

    if (length > endOffset - valueOffset) {
      throw new Error(
        `Truncated DICOM element (${key}): declared ${length} bytes exceeds remaining ${endOffset - valueOffset} bytes.`
      );
    }
    const nextPos = valueOffset + length;
    const rec: RawElementRecord = {
      tag: key,
      group,
      element,
      vr,
      valueOffset,
      length,
      undefinedLength: false,
    };
    if (!elements.has(key)) elements.set(key, rec);
    allRecords.push(rec);

    if (key === '0002,0010' && onMetaTransferSyntax) {
      hasMetaTransferSyntaxTag = true;
      metaTransferSyntaxUid = readStringVal(bytes, rec);
      transferSyntaxUid = metaTransferSyntaxUid;
      const resolved = onMetaTransferSyntax(metaTransferSyntaxUid);
      if (resolved.metadataReadable) {
        explicitVr = resolved.explicitVr;
        le = resolved.littleEndian;
      }
    }

    pos = nextPos;
  }

  if (!metaSwitched && (hasMetaTransferSyntaxTag || hasPreamble)) {
    transferSyntaxUid = metaTransferSyntaxUid;
    const desc = onMetaTransferSyntax
      ? onMetaTransferSyntax(transferSyntaxUid)
      : describeTransferSyntax(transferSyntaxUid);
    if (!desc.metadataReadable) {
      return {
        elements,
        allRecords,
        nextOffset: pos,
        transferSyntaxUid,
        stoppedUnreadableMeta: desc,
      };
    }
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
      const literalCount = n + 1;
      if (literalCount > src.byteLength - i) {
        throw new Error('Truncated DICOM RLE literal run in segment payload.');
      }
      if (literalCount > expectedBytes - o) {
        throw new Error('DICOM RLE segment literal run exceeds decoded segment size.');
      }
      out.set(src.subarray(i, i + literalCount), o);
      i += literalCount;
      o += literalCount;
    } else if (n >= -127 && n <= -1) {
      if (i >= src.byteLength) {
        throw new Error('Truncated DICOM RLE repeat run in segment payload.');
      }
      const val = src[i++];
      const repeatCount = 1 - n;
      if (repeatCount > expectedBytes - o) {
        throw new Error('DICOM RLE segment repeat run exceeds decoded segment size.');
      }
      out.fill(val, o, o + repeatCount);
      o += repeatCount;
    }
    // n === -128 -> noop
  }
  if (o !== expectedBytes) {
    throw new Error(`Truncated DICOM RLE segment: decoded ${o} bytes, expected ${expectedBytes} bytes.`);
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
  samplesPerPixel: number,
  highBit = bitsStored - 1
): DicomTypedPixels {
  if (rows <= 0 || columns <= 0 || rows > DICOM_LIMITS.MAX_ROWS || columns > DICOM_LIMITS.MAX_COLUMNS) {
    throw new Error(`Invalid DICOM RLE dimensions: ${columns}×${rows}.`);
  }
  if (bitsAllocated !== 8 && bitsAllocated !== 16) {
    throw new Error(`Unsupported DICOM RLE BitsAllocated (${bitsAllocated}).`);
  }
  if (bitsStored < 1 || bitsStored > bitsAllocated) {
    throw new Error(`Invalid DICOM RLE BitsStored (${bitsStored}) for BitsAllocated=${bitsAllocated}.`);
  }
  if (highBit < bitsStored - 1 || highBit >= bitsAllocated) {
    throw new Error(`Invalid DICOM RLE HighBit (${highBit}) for BitsStored=${bitsStored}, BitsAllocated=${bitsAllocated}.`);
  }
  if (samplesPerPixel !== 1 && samplesPerPixel !== 3) {
    throw new Error(`Unsupported DICOM RLE SamplesPerPixel (${samplesPerPixel}).`);
  }
  if (samplesPerPixel === 3 && bitsAllocated !== 8) {
    throw new Error(`Unsupported 16-bit 3-channel RGB RLE DICOM (${bitsAllocated}-bit); only 8-bit color RLE is supported.`);
  }
  if (frameBytes.byteLength < 64) {
    throw new Error('Invalid DICOM RLE header (< 64 bytes).');
  }
  const pixelCount = safeMultiply(rows, columns, DICOM_LIMITS.MAX_PIXELS_PER_FRAME, 'RLE frame pixels');
  const expectedSegments = samplesPerPixel === 3 ? 3 : bitsAllocated <= 8 ? 1 : 2;
  const view = new DataView(frameBytes.buffer, frameBytes.byteOffset, frameBytes.byteLength);
  const numSegments = view.getInt32(0, true);
  if (numSegments < expectedSegments || numSegments > 15) {
    throw new Error(
      `Invalid DICOM RLE segment count (${numSegments}; expected at least ${expectedSegments}, max 15).`
    );
  }
  const offsets: number[] = [];
  for (let s = 0; s < numSegments; s++) {
    const off = view.getInt32(4 + s * 4, true);
    if (off < 64 || off >= frameBytes.byteLength || (s > 0 && off < offsets[s - 1])) {
      throw new Error(`Invalid DICOM RLE segment offset (${off}) for segment ${s}.`);
    }
    offsets.push(off);
  }

  const decodedSegments: Uint8Array[] = [];
  for (let s = 0; s < expectedSegments; s++) {
    const start = offsets[s];
    const end = s + 1 < offsets.length ? offsets[s + 1] : frameBytes.byteLength;
    decodedSegments.push(decodeRleSegment(frameBytes.subarray(start, end), pixelCount));
  }

  if (samplesPerPixel === 3) {
    const out = new Uint8Array(pixelCount * 3);
    const rSeg = decodedSegments[0];
    const gSeg = decodedSegments[1];
    const bSeg = decodedSegments[2];
    for (let i = 0; i < pixelCount; i++) {
      out[i * 3] = rSeg[i];
      out[i * 3 + 1] = gSeg[i];
      out[i * 3 + 2] = bSeg[i];
    }
    return out;
  }

  const shift = Math.max(0, highBit + 1 - bitsStored);

  if (bitsAllocated <= 8) {
    const seg = decodedSegments[0];
    const mask = bitsStored >= 8 ? 0xff : (1 << bitsStored) - 1;
    if (pixelRepresentation === 1) {
      const signBit = 1 << (bitsStored - 1);
      const signExtendBase = 1 << bitsStored;
      const out = new Int8Array(pixelCount);
      for (let i = 0; i < pixelCount; i++) {
        let val = (seg[i] >> shift) & mask;
        if (val & signBit) val -= signExtendBase;
        out[i] = val;
      }
      return out;
    }
    if (bitsStored < 8 || shift > 0) {
      const out = new Uint8Array(pixelCount);
      for (let i = 0; i < pixelCount; i++) out[i] = (seg[i] >> shift) & mask;
      return out;
    }
    return seg;
  }

  // DICOM PS3.5 Annex G.2: 16-bit samples split into MSB segment [0], LSB segment [1]
  const msbSeg = decodedSegments[0];
  const lsbSeg = decodedSegments[1];
  const mask = bitsStored >= 16 ? 0xffff : (1 << bitsStored) - 1;
  const signBit = 1 << (bitsStored - 1);
  const signExtendBase = 1 << bitsStored;

  if (pixelRepresentation === 1) {
    const out = new Int16Array(pixelCount);
    for (let i = 0; i < pixelCount; i++) {
      let val = (((msbSeg[i] << 8) | lsbSeg[i]) >> shift) & mask;
      if (val & signBit) val -= signExtendBase;
      out[i] = val;
    }
    return out;
  }

  const out = new Uint16Array(pixelCount);
  for (let i = 0; i < pixelCount; i++) {
    out[i] = (((msbSeg[i] << 8) | lsbSeg[i]) >> shift) & mask;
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
  const bytesPerSample = bitsAllocated <= 8 ? 1 : 2;
  const requiredBytes = pixelCount * samplesPerPixel * bytesPerSample;
  if (frameOffsetBytes < 0 || frameOffsetBytes + requiredBytes > rawBytes.byteLength) {
    throw new Error(
      `Truncated uncompressed DICOM frame at offset ${frameOffsetBytes} (requires ${requiredBytes} bytes, available ${Math.max(0, rawBytes.byteLength - frameOffsetBytes)}).`
    );
  }

  if (samplesPerPixel === 3) {
    const out = new Uint8Array(pixelCount * 3);
    if (planarConfiguration === 1) {
      for (let i = 0; i < pixelCount; i++) {
        out[i * 3] = rawBytes[frameOffsetBytes + i];
        out[i * 3 + 1] = rawBytes[frameOffsetBytes + pixelCount + i];
        out[i * 3 + 2] = rawBytes[frameOffsetBytes + pixelCount * 2 + i];
      }
    } else {
      out.set(rawBytes.subarray(frameOffsetBytes, frameOffsetBytes + pixelCount * 3), 0);
    }
    return out;
  }

  const shift = Math.max(0, highBit + 1 - bitsStored);

  if (bitsAllocated <= 8) {
    const mask = bitsStored >= 8 ? 0xff : (1 << bitsStored) - 1;
    if (pixelRepresentation === 1) {
      const signBit = 1 << (bitsStored - 1);
      const signExtendBase = 1 << bitsStored;
      const out = new Int8Array(pixelCount);
      for (let i = 0; i < pixelCount; i++) {
        let val = (rawBytes[frameOffsetBytes + i] >> shift) & mask;
        if (val & signBit) val -= signExtendBase;
        out[i] = val;
      }
      return out;
    }
    const out = new Uint8Array(pixelCount);
    if (shift === 0 && bitsStored === 8) {
      out.set(rawBytes.subarray(frameOffsetBytes, frameOffsetBytes + pixelCount), 0);
    } else {
      for (let i = 0; i < pixelCount; i++) {
        out[i] = (rawBytes[frameOffsetBytes + i] >> shift) & mask;
      }
    }
    return out;
  }

  const view = new DataView(rawBytes.buffer, rawBytes.byteOffset, rawBytes.byteLength);
  const mask = bitsStored >= 16 ? 0xffff : (1 << bitsStored) - 1;
  const signBit = 1 << (bitsStored - 1);
  const signExtendBase = 1 << bitsStored;

  if (pixelRepresentation === 1) {
    const out = new Int16Array(pixelCount);
    for (let i = 0; i < pixelCount; i++) {
      let val = (view.getUint16(frameOffsetBytes + i * 2, littleEndian) >> shift) & mask;
      if (val & signBit) val -= signExtendBase;
      out[i] = val;
    }
    return out;
  }

  const out = new Uint16Array(pixelCount);
  for (let i = 0; i < pixelCount; i++) {
    out[i] = (view.getUint16(frameOffsetBytes + i * 2, littleEndian) >> shift) & mask;
  }
  return out;
}

interface FunctionalGroupAttrs {
  imagePositionPatient?: [number, number, number];
  imageOrientationPatient?: [number, number, number, number, number, number];
  pixelSpacing?: [number, number];
  sliceThicknessMm?: number;
  rescaleIntercept?: number;
  rescaleSlope?: number;
  rescaleType?: string;
  defaultWindowCenter?: number;
  defaultWindowWidth?: number;
}

function extractFunctionalGroupAttrs(
  fgItem: Map<string, RawElementRecord> | undefined,
  bytes: Uint8Array
): FunctionalGroupAttrs {
  const out: FunctionalGroupAttrs = {};
  if (!fgItem) return out;

  const posSq = fgItem.get('0020,9113')?.items?.[0];
  if (posSq) {
    const ipp = readNumberArray(bytes, posSq.get('0020,0032'));
    if (ipp.length === 3) {
      out.imagePositionPatient = [ipp[0], ipp[1], ipp[2]];
    }
  }

  const oriSq = fgItem.get('0020,9116')?.items?.[0];
  if (oriSq) {
    const iop = readNumberArray(bytes, oriSq.get('0020,0037'));
    if (iop.length === 6) {
      out.imageOrientationPatient = [iop[0], iop[1], iop[2], iop[3], iop[4], iop[5]];
    }
  }

  const pmSq = fgItem.get('0028,9110')?.items?.[0];
  if (pmSq) {
    const ps = readNumberArray(bytes, pmSq.get('0028,0030'));
    if (ps.length >= 2) out.pixelSpacing = [ps[0], ps[1]];
    const st = readNumberArray(bytes, pmSq.get('0018,0050'));
    if (st.length > 0) out.sliceThicknessMm = st[0];
  }

  const pvtSq = fgItem.get('0028,9145')?.items?.[0];
  if (pvtSq) {
    const ri = readNumberArray(bytes, pvtSq.get('0028,1052'));
    if (ri.length > 0) out.rescaleIntercept = ri[0];
    const rs = readNumberArray(bytes, pvtSq.get('0028,1053'));
    if (rs.length > 0 && rs[0] !== 0) out.rescaleSlope = rs[0];
    const rt = readStringVal(bytes, pvtSq.get('0028,1054'));
    if (rt) out.rescaleType = rt;
  }

  const voiSq = fgItem.get('0028,9132')?.items?.[0];
  if (voiSq) {
    const wc = readNumberArray(bytes, voiSq.get('0028,1050'));
    const ww = readNumberArray(bytes, voiSq.get('0028,1051'));
    if (wc.length > 0) out.defaultWindowCenter = wc[0];
    if (ww.length > 0 && ww[0] > 0) out.defaultWindowWidth = ww[0];
  }

  return out;
}

function parseExtendedOffsetTable(rec: RawElementRecord | undefined, bytes: Uint8Array): number[] {
  if (!rec || rec.undefinedLength || rec.length === 0) return [];
  if (rec.length % 8 !== 0) {
    throw new Error(`Malformed Extended Offset Table (7FE0,0001) length ${rec.length}; must be multiple of 8.`);
  }
  if (rec.length / 8 > DICOM_LIMITS.MAX_FRAMES) {
    throw new Error(
      `Extended Offset Table entry count (${rec.length / 8}) exceeds MAX_FRAMES (${DICOM_LIMITS.MAX_FRAMES}).`
    );
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset + rec.valueOffset, rec.length);
  const offsets: number[] = [];
  for (let i = 0; i < rec.length; i += 8) {
    const val = view.getBigUint64(i, true);
    if (val > BigInt(Number.MAX_SAFE_INTEGER)) {
      throw new Error('Extended Offset Table entry exceeds safe integer bounds.');
    }
    offsets.push(Number(val));
  }
  return offsets;
}

function hasJpegSoi(frag: Uint8Array): boolean {
  return frag.byteLength >= 2 && frag[0] === 0xff && frag[1] === 0xd8;
}

function hasJpegEoi(frag: Uint8Array): boolean {
  if (frag.byteLength >= 2 && frag[frag.byteLength - 2] === 0xff && frag[frag.byteLength - 1] === 0xd9) {
    return true;
  }
  return (
    frag.byteLength >= 3 &&
    frag[frag.byteLength - 1] === 0x00 &&
    frag[frag.byteLength - 3] === 0xff &&
    frag[frag.byteLength - 2] === 0xd9
  );
}

function resolveEncapsulatedFrames(
  enc: EncapsulatedPixelData | undefined,
  numFrames: number,
  tsInfo: TransferSyntaxDescriptor,
  extendedOffsetRec: RawElementRecord | undefined,
  bytes: Uint8Array
): { frameChunks?: Uint8Array[]; unsupportedReason?: string } {
  if (!enc) {
    throw new Error('Missing encapsulated DICOM fragment table.');
  }
  if (enc.botMalformed) {
    throw new Error(enc.malformedReason ?? 'Malformed DICOM Basic Offset Table.');
  }
  if (enc.truncated) {
    throw new Error(enc.malformedReason ?? 'Truncated encapsulated DICOM pixel data.');
  }
  if (enc.malformedReason) {
    throw new Error(enc.malformedReason);
  }
  if (enc.fragments.length === 0) {
    throw new Error('Encapsulated DICOM Pixel Data contains zero fragments.');
  }

  const eotOffsets = parseExtendedOffsetTable(extendedOffsetRec, bytes);
  const offsets = enc.botOffsets.length > 0 ? enc.botOffsets : eotOffsets;

  if (offsets.length > 0) {
    if (offsets.length !== numFrames) {
      throw new Error(
        `Encapsulated offset table count (${offsets.length}) does not match NumberOfFrames (${numFrames}).`
      );
    }
    if (offsets[0] !== 0) {
      throw new Error(`Invalid encapsulated Basic/Extended Offset Table: first frame offset must be 0, got ${offsets[0]}.`);
    }
    const offsetToFragIndex = new Map<number, number>();
    for (let i = 0; i < enc.fragmentItemOffsets.length; i++) {
      offsetToFragIndex.set(enc.fragmentItemOffsets[i], i);
    }

    const startIndices: number[] = [];
    for (let f = 0; f < offsets.length; f++) {
      if (f > 0 && offsets[f] <= offsets[f - 1]) {
        throw new Error('Invalid non-increasing offset in DICOM Basic/Extended Offset Table.');
      }
      const fragIdx = offsetToFragIndex.get(offsets[f]);
      if (fragIdx === undefined) {
        throw new Error(
          `Invalid offset (${offsets[f]}) in DICOM Basic/Extended Offset Table: does not match any fragment item boundary.`
        );
      }
      startIndices.push(fragIdx);
    }

    const frameChunks: Uint8Array[] = [];
    for (let f = 0; f < numFrames; f++) {
      const startIdx = startIndices[f];
      const endIdx = f + 1 < numFrames ? startIndices[f + 1] : enc.fragments.length;
      frameChunks.push(concatUint8Arrays(enc.fragments.slice(startIdx, endIdx)));
    }
    return { frameChunks };
  }

  // Empty BOT & EOT: DICOM PS3.5 Section A.4 rules
  if (numFrames === 1) {
    return { frameChunks: [concatUint8Arrays(enc.fragments)] };
  }

  if (enc.fragments.length === numFrames) {
    return { frameChunks: enc.fragments.slice() };
  }

  if (tsInfo.jpegBaseline && enc.fragments.length > numFrames) {
    const grouped: Uint8Array[] = [];
    let currentGroup: Uint8Array[] = [];
    for (const frag of enc.fragments) {
      if (currentGroup.length === 0) {
        if (!hasJpegSoi(frag)) {
          return {
            unsupportedReason: `Encapsulated JPEG multi-frame (${numFrames} frames, ${enc.fragments.length} fragments) has an empty Basic Offset Table and lacks deterministic SOI/EOI fragment boundaries.`,
          };
        }
        currentGroup.push(frag);
      } else {
        if (hasJpegSoi(frag)) {
          return {
            unsupportedReason: `Encapsulated JPEG multi-frame (${numFrames} frames, ${enc.fragments.length} fragments) has an empty Basic Offset Table and ambiguous SOI markers.`,
          };
        }
        currentGroup.push(frag);
      }
      if (hasJpegEoi(frag)) {
        grouped.push(concatUint8Arrays(currentGroup));
        currentGroup = [];
      }
    }
    if (currentGroup.length === 0 && grouped.length === numFrames) {
      return { frameChunks: grouped };
    }
  }

  return {
    unsupportedReason: `Encapsulated multi-frame DICOM (${numFrames} frames, ${enc.fragments.length} fragments) has an empty Basic Offset Table and cannot safely determine frame boundaries without offsets.`,
  };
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

  // If no DICM preamble, check if dataset starts cleanly with printable VR (Explicit LE) vs Implicit LE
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
    (ts) => describeTransferSyntax(ts),
    hasPreamble
  );

  const els = parsed.elements;
  const tsUid = parsed.transferSyntaxUid;
  const tsInfo = parsed.stoppedUnreadableMeta ?? describeTransferSyntax(tsUid);
  const fileName = options.fileName ?? 'image.dcm';
  const sopInstanceUid =
    readStringVal(bytes, els.get('0008,0018')) ||
    readStringVal(bytes, els.get('0002,0003')) ||
    `sop_${fileName.replace(/[^a-zA-Z0-9_-]/g, '_')}`;

  if (!tsInfo.metadataReadable || !tsInfo.supported) {
    const studyInstanceUid = readStringVal(bytes, els.get('0020,000D')) || 'study_default';
    const seriesInstanceUid = readStringVal(bytes, els.get('0020,000E')) || 'series_default';
    const modality = readStringVal(bytes, els.get('0008,0060')) || 'OT';
    const studyDescription = readStringVal(bytes, els.get('0008,1030')) || 'DICOM Study';
    const seriesDescription = readStringVal(bytes, els.get('0008,103E')) || `${modality} Series`;
    const meta: DicomSliceMeta = {
      sliceKey: `${sopInstanceUid}#0`,
      fileName,
      sopInstanceUid,
      studyInstanceUid,
      seriesInstanceUid,
      seriesDescription,
      studyDescription,
      seriesNumber: Math.round(readIntVal(bytes, els.get('0020,0011'), 1)) || 1,
      instanceNumber: Math.round(readIntVal(bytes, els.get('0020,0013'), 1)) || 1,
      frameIndex: 0,
      totalFramesInInstance: 1,
      modality,
      rows: Math.max(1, Math.min(DICOM_LIMITS.MAX_ROWS, readUint16Val(view, bytes, els.get('0028,0010'), tsInfo.littleEndian, 1))),
      columns: Math.max(1, Math.min(DICOM_LIMITS.MAX_COLUMNS, readUint16Val(view, bytes, els.get('0028,0011'), tsInfo.littleEndian, 1))),
      samplesPerPixel: 1,
      photometricInterpretation: readStringVal(bytes, els.get('0028,0004')) || 'MONOCHROME2',
      bitsAllocated: 16,
      bitsStored: 16,
      highBit: 15,
      pixelRepresentation: 0,
      rescaleIntercept: 0,
      rescaleSlope: 1,
      transferSyntaxUid: tsUid,
      transferSyntaxName: tsInfo.name,
      unsupportedCodecReason:
        tsInfo.unsupportedReason ?? `Unsupported DICOM Transfer Syntax (${tsUid || 'unknown'}).`,
    };
    return {
      sopInstanceUid,
      transferSyntaxUid: tsUid,
      transferSyntaxName: tsInfo.name,
      frames: [{ sliceKey: meta.sliceKey, meta }],
      unsupportedCodecReason: meta.unsupportedCodecReason,
    };
  }

  const studyInstanceUid = readStringVal(bytes, els.get('0020,000D')) || 'study_default';
  const seriesInstanceUid = readStringVal(bytes, els.get('0020,000E')) || 'series_default';
  const modality = readStringVal(bytes, els.get('0008,0060')) || 'OT';
  const studyDescription = readStringVal(bytes, els.get('0008,1030')) || 'DICOM Study';
  const seriesDescription = readStringVal(bytes, els.get('0008,103E')) || `${modality} Series`;
  const seriesNumber = readIntVal(bytes, els.get('0020,0011'), 1);
  const instanceNumber = readIntVal(bytes, els.get('0020,0013'), 1);

  const rowsRec = els.get('0028,0010');
  const colsRec = els.get('0028,0011');
  if (!rowsRec || !colsRec) {
    throw new Error('Missing required DICOM dimensions Rows (0028,0010) or Columns (0028,0011).');
  }
  const rows = readUint16Val(view, bytes, rowsRec, tsInfo.littleEndian, 0);
  const columns = readUint16Val(view, bytes, colsRec, tsInfo.littleEndian, 0);
  if (!Number.isInteger(rows) || rows < 1 || rows > DICOM_LIMITS.MAX_ROWS) {
    throw new Error(`Invalid or excessive DICOM Rows (${rows}; allowed 1..${DICOM_LIMITS.MAX_ROWS}).`);
  }
  if (!Number.isInteger(columns) || columns < 1 || columns > DICOM_LIMITS.MAX_COLUMNS) {
    throw new Error(`Invalid or excessive DICOM Columns (${columns}; allowed 1..${DICOM_LIMITS.MAX_COLUMNS}).`);
  }

  const samplesPerPixel = readUint16Val(view, bytes, els.get('0028,0002'), tsInfo.littleEndian, 1);
  if (samplesPerPixel !== 1 && samplesPerPixel !== 3) {
    throw new Error(`Unsupported DICOM SamplesPerPixel (${samplesPerPixel}). Only 1 or 3 are supported.`);
  }
  const planarConfiguration = readUint16Val(view, bytes, els.get('0028,0006'), tsInfo.littleEndian, 0);
  const photometricInterpretation = readStringVal(bytes, els.get('0028,0004')) || 'MONOCHROME2';
  const bitsAllocated = readUint16Val(view, bytes, els.get('0028,0100'), tsInfo.littleEndian, 16);
  if (bitsAllocated !== 8 && bitsAllocated !== 16) {
    throw new Error(`Unsupported DICOM BitsAllocated (${bitsAllocated}). Only 8 and 16 are supported.`);
  }
  if (samplesPerPixel === 3 && bitsAllocated !== 8) {
    throw new Error(
      `Unsupported 16-bit 3-channel RGB/YBR DICOM (${bitsAllocated}-bit); only 8-bit 3-channel color is supported.`
    );
  }
  const bitsStored = readUint16Val(view, bytes, els.get('0028,0101'), tsInfo.littleEndian, bitsAllocated);
  if (!Number.isInteger(bitsStored) || bitsStored < 1 || bitsStored > bitsAllocated) {
    throw new Error(`Invalid DICOM BitsStored (${bitsStored}) for BitsAllocated=${bitsAllocated}.`);
  }
  const highBit = readUint16Val(view, bytes, els.get('0028,0102'), tsInfo.littleEndian, bitsStored - 1);
  if (!Number.isInteger(highBit) || highBit < bitsStored - 1 || highBit >= bitsAllocated) {
    throw new Error(`Invalid DICOM HighBit (${highBit}) for BitsStored=${bitsStored}, BitsAllocated=${bitsAllocated}.`);
  }
  const pixelRepRaw = readUint16Val(view, bytes, els.get('0028,0103'), tsInfo.littleEndian, 0);
  if (pixelRepRaw !== 0 && pixelRepRaw !== 1) {
    throw new Error(`Invalid DICOM PixelRepresentation (${pixelRepRaw}); expected 0 or 1.`);
  }
  const pixelRepresentation: 0 | 1 = pixelRepRaw === 1 ? 1 : 0;

  let numFrames = 1;
  const numFramesRec = els.get('0028,0008');
  if (numFramesRec) {
    const rawNfStr = readStringVal(bytes, numFramesRec);
    if (!/^\+?\d+$/.test(rawNfStr)) {
      throw new Error(`Invalid DICOM NumberOfFrames ("${rawNfStr}").`);
    }
    const parsedNf = Number(rawNfStr);
    if (!Number.isSafeInteger(parsedNf) || parsedNf < 1 || parsedNf > DICOM_LIMITS.MAX_FRAMES) {
      throw new Error(
        `Invalid or excessive DICOM NumberOfFrames (${parsedNf}; allowed 1..${DICOM_LIMITS.MAX_FRAMES}).`
      );
    }
    numFrames = parsedNf;
  }

  // Overflow-safe frame & total allocation validation BEFORE decoding
  const pixelsPerFrame = safeMultiply(rows, columns, DICOM_LIMITS.MAX_PIXELS_PER_FRAME, 'pixels per frame');
  safeMultiply(pixelsPerFrame, numFrames, DICOM_LIMITS.MAX_TOTAL_DECODED_PIXELS, 'total decoded pixels');
  const bytesPerSample = bitsAllocated <= 8 ? 1 : 2;
  const frameSampleCount = safeMultiply(pixelsPerFrame, samplesPerPixel, DICOM_LIMITS.MAX_TOTAL_DECODED_BYTES, 'frame samples');
  const frameByteSize = safeMultiply(frameSampleCount, bytesPerSample, DICOM_LIMITS.MAX_TOTAL_DECODED_BYTES, 'frame byte size');
  const totalDecodedBytes = safeMultiply(frameByteSize, numFrames, DICOM_LIMITS.MAX_TOTAL_DECODED_BYTES, 'total decoded byte size');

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
  };

  // Extract Enhanced Multi-Frame Shared & Per-Frame Functional Groups (PS3.3 C.7.6.16)
  const sharedFgItem = els.get('5200,9229')?.items?.[0];
  const sharedFgAttrs = extractFunctionalGroupAttrs(sharedFgItem, bytes);
  const perFrameItems = els.get('5200,9230')?.items;
  const hasMalformedPerFrame = Boolean(numFrames > 1 && perFrameItems && perFrameItems.length !== numFrames);

  const buildFrameMeta = (frameIndex: number): DicomSliceMeta => {
    const sliceKey = `${sopInstanceUid}#${frameIndex}`;
    if (numFrames <= 1) {
      const pf0Attrs = extractFunctionalGroupAttrs(perFrameItems?.[0], bytes);
      const spSingle = pf0Attrs.pixelSpacing ?? sharedFgAttrs.pixelSpacing ?? baseMeta.pixelSpacing;
      const thkSingle = pf0Attrs.sliceThicknessMm ?? sharedFgAttrs.sliceThicknessMm ?? baseMeta.sliceThicknessMm;
      const iopSingle =
        pf0Attrs.imageOrientationPatient ?? sharedFgAttrs.imageOrientationPatient ?? baseMeta.imageOrientationPatient;
      const ippSingle =
        pf0Attrs.imagePositionPatient ?? sharedFgAttrs.imagePositionPatient ?? baseMeta.imagePositionPatient;
      const riSingle = pf0Attrs.rescaleIntercept ?? sharedFgAttrs.rescaleIntercept ?? baseMeta.rescaleIntercept;
      const rsSingle = pf0Attrs.rescaleSlope ?? sharedFgAttrs.rescaleSlope ?? baseMeta.rescaleSlope;
      const rtSingle = pf0Attrs.rescaleType ?? sharedFgAttrs.rescaleType ?? baseMeta.rescaleType;
      const wcSingle =
        pf0Attrs.defaultWindowCenter ?? sharedFgAttrs.defaultWindowCenter ?? baseMeta.defaultWindowCenter;
      const wwSingle =
        pf0Attrs.defaultWindowWidth ?? sharedFgAttrs.defaultWindowWidth ?? baseMeta.defaultWindowWidth;
      return {
        ...baseMeta,
        ...(spSingle ? { pixelSpacing: spSingle } : {}),
        ...(thkSingle !== undefined ? { sliceThicknessMm: thkSingle } : {}),
        ...(iopSingle ? { imageOrientationPatient: iopSingle } : {}),
        ...(ippSingle ? { imagePositionPatient: ippSingle } : {}),
        rescaleIntercept: riSingle,
        rescaleSlope: rsSingle,
        ...(rtSingle ? { rescaleType: rtSingle } : {}),
        ...(wcSingle !== undefined ? { defaultWindowCenter: wcSingle } : {}),
        ...(wwSingle !== undefined ? { defaultWindowWidth: wwSingle } : {}),
        sliceKey,
        frameIndex,
      };
    }

    const baseWithoutPlaceholderPos: Omit<DicomSliceMeta, 'sliceKey' | 'frameIndex'> = {
      ...baseMeta,
      imagePositionPatient: undefined,
      sliceLocation: undefined,
    };

    if (hasMalformedPerFrame) {
      return {
        ...baseWithoutPlaceholderPos,
        imageOrientationPatient: undefined,
        multiFrameGeometryStatus: 'malformed-functional-groups',
        sliceKey,
        frameIndex,
      };
    }

    if (!perFrameItems) {
      const sharedWc = sharedFgAttrs.defaultWindowCenter ?? baseMeta.defaultWindowCenter;
      const sharedWw = sharedFgAttrs.defaultWindowWidth ?? baseMeta.defaultWindowWidth;
      const sharedThk = sharedFgAttrs.sliceThicknessMm ?? baseMeta.sliceThicknessMm;
      return {
        ...baseWithoutPlaceholderPos,
        ...(sharedFgAttrs.pixelSpacing ? { pixelSpacing: sharedFgAttrs.pixelSpacing } : {}),
        ...(sharedThk !== undefined ? { sliceThicknessMm: sharedThk } : {}),
        ...(sharedFgAttrs.imageOrientationPatient ? { imageOrientationPatient: sharedFgAttrs.imageOrientationPatient } : {}),
        ...(sharedFgAttrs.rescaleIntercept !== undefined ? { rescaleIntercept: sharedFgAttrs.rescaleIntercept } : {}),
        ...(sharedFgAttrs.rescaleSlope !== undefined ? { rescaleSlope: sharedFgAttrs.rescaleSlope } : {}),
        ...(sharedFgAttrs.rescaleType ? { rescaleType: sharedFgAttrs.rescaleType } : {}),
        ...(sharedWc !== undefined ? { defaultWindowCenter: sharedWc } : {}),
        ...(sharedWw !== undefined ? { defaultWindowWidth: sharedWw } : {}),
        multiFrameGeometryStatus: 'missing-per-frame',
        sliceKey,
        frameIndex,
      };
    }

    const pfAttrs = extractFunctionalGroupAttrs(perFrameItems[frameIndex], bytes);
    const frameIpp = pfAttrs.imagePositionPatient;
    const frameIop = pfAttrs.imageOrientationPatient ?? sharedFgAttrs.imageOrientationPatient ?? baseMeta.imageOrientationPatient;
    const resolvedSp = pfAttrs.pixelSpacing ?? sharedFgAttrs.pixelSpacing ?? baseMeta.pixelSpacing;
    const resolvedThk = pfAttrs.sliceThicknessMm ?? sharedFgAttrs.sliceThicknessMm ?? baseMeta.sliceThicknessMm;
    const resolvedRt = pfAttrs.rescaleType ?? sharedFgAttrs.rescaleType ?? baseMeta.rescaleType;
    const resolvedWc = pfAttrs.defaultWindowCenter ?? sharedFgAttrs.defaultWindowCenter ?? baseMeta.defaultWindowCenter;
    const resolvedWw = pfAttrs.defaultWindowWidth ?? sharedFgAttrs.defaultWindowWidth ?? baseMeta.defaultWindowWidth;
    return {
      ...baseWithoutPlaceholderPos,
      ...(resolvedSp ? { pixelSpacing: resolvedSp } : {}),
      ...(resolvedThk !== undefined ? { sliceThicknessMm: resolvedThk } : {}),
      ...(frameIop ? { imageOrientationPatient: frameIop } : {}),
      ...(frameIpp ? { imagePositionPatient: frameIpp } : {}),
      rescaleIntercept: pfAttrs.rescaleIntercept ?? sharedFgAttrs.rescaleIntercept ?? baseMeta.rescaleIntercept,
      rescaleSlope: pfAttrs.rescaleSlope ?? sharedFgAttrs.rescaleSlope ?? baseMeta.rescaleSlope,
      ...(resolvedRt ? { rescaleType: resolvedRt } : {}),
      ...(resolvedWc !== undefined ? { defaultWindowCenter: resolvedWc } : {}),
      ...(resolvedWw !== undefined ? { defaultWindowWidth: resolvedWw } : {}),
      multiFrameGeometryStatus: frameIpp && frameIop ? 'per-frame' : 'missing-per-frame',
      sliceKey,
      frameIndex,
    };
  };

  const pixelRec = els.get('7FE0,0010');
  if (!pixelRec) {
    const meta = {
      ...buildFrameMeta(0),
      unsupportedCodecReason: 'Missing Pixel Data (7FE0,0010) in DICOM instance.',
    };
    return {
      sopInstanceUid,
      transferSyntaxUid: tsUid,
      transferSyntaxName: tsInfo.name,
      frames: [{ sliceKey: meta.sliceKey, meta }],
      unsupportedCodecReason: meta.unsupportedCodecReason,
    };
  }

  let frameChunks: Uint8Array[] = [];
  if (tsInfo.encapsulated) {
    if (!pixelRec.undefinedLength) {
      throw new Error(`Compressed DICOM Transfer Syntax (${tsUid}) must use encapsulated Pixel Data.`);
    }
    const resolvedEnc = resolveEncapsulatedFrames(
      pixelRec.encapsulated,
      numFrames,
      tsInfo,
      els.get('7FE0,0001'),
      bytes
    );
    if (resolvedEnc.unsupportedReason || !resolvedEnc.frameChunks) {
      const reason =
        resolvedEnc.unsupportedReason ?? 'Unable to resolve encapsulated DICOM frame boundaries safely.';
      const meta = {
        ...buildFrameMeta(0),
        unsupportedCodecReason: reason,
      };
      return {
        sopInstanceUid,
        transferSyntaxUid: tsUid,
        transferSyntaxName: tsInfo.name,
        frames: [{ sliceKey: meta.sliceKey, meta }],
        unsupportedCodecReason: reason,
      };
    }
    frameChunks = resolvedEnc.frameChunks;
  } else {
    if (pixelRec.undefinedLength) {
      throw new Error(`Uncompressed DICOM Transfer Syntax (${tsUid}) cannot use undefined-length Pixel Data.`);
    }
    if (pixelRec.length < totalDecodedBytes) {
      throw new Error(
        `Truncated uncompressed DICOM Pixel Data: declared ${pixelRec.length} bytes, requires ${totalDecodedBytes} bytes for ${numFrames} frame(s).`
      );
    }
  }

  const frames: ParsedDicomFrame[] = [];
  for (let f = 0; f < numFrames; f++) {
    const meta = buildFrameMeta(f);
    if (tsInfo.jpegBaseline) {
      frames.push({
        sliceKey: meta.sliceKey,
        meta,
        encodedFrameBytes: frameChunks[f],
        encodedMimeType: 'image/jpeg',
      });
    } else if (tsInfo.rle) {
      frames.push({
        sliceKey: meta.sliceKey,
        meta,
        pixels: decodeDicomRleFrame(
          frameChunks[f],
          rows,
          columns,
          bitsAllocated,
          bitsStored,
          pixelRepresentation,
          samplesPerPixel,
          highBit
        ),
      });
    } else {
      const frameOffset = pixelRec.valueOffset + f * frameByteSize;
      frames.push({
        sliceKey: meta.sliceKey,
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
  const hasPreamble = isDicomMagic(cloned);
  const startOffset = hasPreamble ? 132 : 0;
  const view = new DataView(cloned.buffer, cloned.byteOffset, cloned.byteLength);
  const firstExplicitVr = hasPreamble || (cloned.byteLength >= 8 && isPrintableVr(cloned[4], cloned[5]));

  const parsed = parseDatasetRange(
    view,
    cloned,
    startOffset,
    cloned.byteLength,
    firstExplicitVr,
    true,
    false,
    0,
    (ts) => describeTransferSyntax(ts),
    hasPreamble
  );
  if (parsed.stoppedUnreadableMeta || !describeTransferSyntax(parsed.transferSyntaxUid).metadataReadable) {
    throw new Error(
      parsed.stoppedUnreadableMeta?.unsupportedReason ??
        'Cannot scrub DICOM headers on unsupported/unknown Transfer Syntax.'
    );
  }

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
