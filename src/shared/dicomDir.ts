const utf8Decoder = new TextDecoder('utf-8');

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

export function isDicomMagic(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength >= 132 &&
    bytes[128] === 0x44 &&
    bytes[129] === 0x49 &&
    bytes[130] === 0x43 &&
    bytes[131] === 0x4d
  );
}

function isPrintableVr(a: number, b: number): boolean {
  return a >= 0x41 && a <= 0x5a && b >= 0x41 && b <= 0x5a;
}

function scanDirectoryRecordItem(
  view: DataView,
  bytes: Uint8Array,
  start: number,
  end: number,
  le: boolean
): { recordType: string; referencedFileId: string; nextOffset: number } {
  let pos = start;
  let recordType = '';
  let referencedFileId = '';

  while (pos + 8 <= end) {
    const grp = view.getUint16(pos, le);
    const elm = view.getUint16(pos + 2, le);
    if (grp === 0xfffe && elm === 0xe00d) {
      pos += 8;
      break;
    }
    if (grp === 0xfffe && elm === 0xe0dd) {
      pos += 8;
      break;
    }

    let vr = 'UN';
    let len = 0;
    let valOff = pos + 8;
    if (pos + 6 <= end && isPrintableVr(bytes[pos + 4], bytes[pos + 5])) {
      vr = String.fromCharCode(bytes[pos + 4], bytes[pos + 5]);
      if (LONG_EXPLICIT_VRS.has(vr)) {
        if (pos + 12 > end) break;
        len = view.getUint32(pos + 8, le);
        valOff = pos + 12;
      } else {
        len = view.getUint16(pos + 6, le);
        valOff = pos + 8;
      }
    } else {
      len = view.getUint32(pos + 4, le);
      valOff = pos + 8;
    }

    if (len === 0xffffffff) {
      // Skip nested undefined SQ safely
      let scan = valOff;
      while (scan + 8 <= end) {
        const g2 = view.getUint16(scan, le);
        const e2 = view.getUint16(scan + 2, le);
        const l2 = view.getUint32(scan + 4, le);
        scan += 8;
        if (g2 === 0xfffe && e2 === 0xe0dd) break;
        if (l2 !== 0xffffffff) scan = Math.min(end, scan + l2);
      }
      pos = scan;
      continue;
    }

    const safeEnd = Math.min(end, valOff + len);
    if (grp === 0x0004 && elm === 0x1430) {
      recordType = utf8Decoder.decode(bytes.subarray(valOff, safeEnd)).replace(/\0+$/g, '').trim().toUpperCase();
    } else if (grp === 0x0004 && elm === 0x1500) {
      referencedFileId = utf8Decoder.decode(bytes.subarray(valOff, safeEnd)).replace(/\0+$/g, '').trim();
    }
    pos = safeEnd;
  }

  return { recordType, referencedFileId, nextOffset: pos };
}

/**
 * Extracts normalized relative file paths referenced by DirectoryRecordSequence (0004,1220)
 * in a DICOMDIR index while rejecting path traversal, drive prefixes, and absolute paths.
 */
export function parseDicomDir(bytes: Uint8Array): string[] {
  if (bytes.byteLength < 132 || !isDicomMagic(bytes)) return [];
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pos = 132;
  const le = true;
  const relPaths: string[] = [];
  const seen = new Set<string>();

  while (pos + 8 <= bytes.byteLength) {
    const grp = view.getUint16(pos, le);
    const elm = view.getUint16(pos + 2, le);
    let vr = 'UN';
    let len = 0;
    let valOff = pos + 8;

    if (pos + 6 <= bytes.byteLength && isPrintableVr(bytes[pos + 4], bytes[pos + 5])) {
      vr = String.fromCharCode(bytes[pos + 4], bytes[pos + 5]);
      if (LONG_EXPLICIT_VRS.has(vr)) {
        if (pos + 12 > bytes.byteLength) break;
        len = view.getUint32(pos + 8, le);
        valOff = pos + 12;
      } else {
        len = view.getUint16(pos + 6, le);
        valOff = pos + 8;
      }
    } else {
      len = view.getUint32(pos + 4, le);
      valOff = pos + 8;
    }

    if (grp === 0x0004 && elm === 0x1220) {
      const seqEnd = len === 0xffffffff ? bytes.byteLength : Math.min(bytes.byteLength, valOff + len);
      let sPos = valOff;
      while (sPos + 8 <= seqEnd) {
        const ig = view.getUint16(sPos, le);
        const ie = view.getUint16(sPos + 2, le);
        const il = view.getUint32(sPos + 4, le);
        sPos += 8;
        if (ig === 0xfffe && ie === 0xe0dd) break;
        if (ig !== 0xfffe || ie !== 0xe000) {
          sPos -= 8;
          break;
        }
        const itemEnd = il === 0xffffffff ? seqEnd : Math.min(seqEnd, sPos + il);
        const rec = scanDirectoryRecordItem(view, bytes, sPos, itemEnd, le);
        sPos = il === 0xffffffff ? rec.nextOffset : itemEnd;

        if (!rec.referencedFileId || (rec.recordType && rec.recordType !== 'IMAGE')) {
          continue;
        }
        const norm = rec.referencedFileId.replace(/\\/g, '/');
        if (
          !norm ||
          norm.startsWith('/') ||
          norm.includes('..') ||
          norm.includes('\0') ||
          norm.includes(':')
        ) {
          continue;
        }
        if (!seen.has(norm)) {
          seen.add(norm);
          relPaths.push(norm);
        }
      }
      break;
    }

    if (len === 0xffffffff) break;
    pos = Math.min(bytes.byteLength, valOff + len);
  }

  return relPaths;
}
