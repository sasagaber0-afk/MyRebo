import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

export const ICO_SIZES = [16, 24, 32, 48, 64, 128, 256] as const;

export interface IcoParsedEntry {
  width: number;
  height: number;
  bitCount: number;
  pngWidth: number;
  pngHeight: number;
  byteLength: number;
}

const PNG_MAGIC = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

// Pure Node PNG & ICO encoder so crisp branded assets generate identically on macOS and Windows
function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const combined = Buffer.concat([typeBuf, Buffer.from(data)]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(combined), 0);
  return Buffer.concat([len, combined, crcBuf]);
}

function sampleLogoPixel(nx: number, ny: number): [number, number, number, number] {
  // Rounded square mask
  const margin = 0.08;
  const rad = 0.2;
  const cx = Math.max(margin + rad, Math.min(1 - margin - rad, nx));
  const cy = Math.max(margin + rad, Math.min(1 - margin - rad, ny));
  const dist = Math.hypot(nx - cx, ny - cy);
  if (dist > rad) {
    return [0, 0, 0, 0];
  }

  // Indigo-to-Blue diagonal gradient background
  const t = (nx + ny) * 0.5;
  let r = Math.round(15 + t * 28);
  let g = Math.round(23 + t * 90);
  let b = Math.round(42 + t * 198);

  // Slide card inside icon
  if (nx > 0.2 && nx < 0.8 && ny > 0.25 && ny < 0.72) {
    r = 59;
    g = 130;
    b = 246;
    // Play triangle inside card
    const px = (nx - 0.42) / 0.24;
    const py = Math.abs(ny - 0.485) / 0.14;
    if (px >= 0 && px <= 1 && py <= 1 - px) {
      r = 255;
      g = 255;
      b = 255;
    }
  }
  // Stand line
  if (nx > 0.34 && nx < 0.66 && ny >= 0.77 && ny <= 0.82) {
    r = 226;
    g = 232;
    b = 240;
  }

  return [r, g, b, 255];
}

export function renderLogoPng(size: number, supersample = 1): Buffer {
  const ss = Math.max(1, Math.floor(supersample));
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    const rowStart = y * (size * 4 + 1);
    raw[rowStart] = 0; // filter 0
    for (let x = 0; x < size; x++) {
      const idx = rowStart + 1 + x * 4;
      if (ss === 1) {
        const [r, g, b, a] = sampleLogoPixel(x / size, y / size);
        raw[idx] = r;
        raw[idx + 1] = g;
        raw[idx + 2] = b;
        raw[idx + 3] = a;
        continue;
      }

      let accR = 0;
      let accG = 0;
      let accB = 0;
      let accA = 0;
      const total = ss * ss;
      for (let sy = 0; sy < ss; sy++) {
        for (let sx = 0; sx < ss; sx++) {
          const [r, g, b, a] = sampleLogoPixel((x + (sx + 0.5) / ss) / size, (y + (sy + 0.5) / ss) / size);
          const normA = a / 255;
          accR += r * normA;
          accG += g * normA;
          accB += b * normA;
          accA += a;
        }
      }
      const avgA = accA / total;
      if (avgA <= 0) {
        raw[idx] = 0;
        raw[idx + 1] = 0;
        raw[idx + 2] = 0;
        raw[idx + 3] = 0;
      } else {
        const normAvgA = avgA / 255;
        raw[idx] = Math.min(255, Math.round(accR / total / normAvgA));
        raw[idx + 1] = Math.min(255, Math.round(accG / total / normAvgA));
        raw[idx + 2] = Math.min(255, Math.round(accB / total / normAvgA));
        raw[idx + 3] = Math.min(255, Math.round(avgA));
      }
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const idat = zlib.deflateSync(raw);

  return Buffer.concat([
    PNG_MAGIC,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

export function encodeIcoFromPngs(frames: Array<{ size: number; png: Buffer }>): Buffer {
  if (frames.length === 0) {
    throw new Error('encodeIcoFromPngs requires at least one PNG frame');
  }

  const headerSize = 6;
  const entrySize = 16;
  const header = Buffer.alloc(headerSize);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type 1 = ICO
  header.writeUInt16LE(frames.length, 4);

  const dir = Buffer.alloc(entrySize * frames.length);
  let offset = headerSize + dir.length;

  for (let i = 0; i < frames.length; i++) {
    const { size, png } = frames[i];
    const dimByte = size >= 256 ? 0 : size;
    const base = i * entrySize;
    dir.writeUInt8(dimByte, base + 0); // width (0 represents 256)
    dir.writeUInt8(dimByte, base + 1); // height (0 represents 256)
    dir.writeUInt8(0, base + 2); // colorCount
    dir.writeUInt8(0, base + 3); // reserved
    dir.writeUInt16LE(1, base + 4); // planes
    dir.writeUInt16LE(32, base + 6); // bits per pixel
    dir.writeUInt32LE(png.length, base + 8); // bytes in resource
    dir.writeUInt32LE(offset, base + 12); // offset from start of ICO
    offset += png.length;
  }

  return Buffer.concat([header, dir, ...frames.map((f) => f.png)]);
}

export function parseIcoEntries(icoBuf: Buffer): IcoParsedEntry[] {
  if (icoBuf.length < 6) {
    throw new Error('ICO buffer too short');
  }
  const reserved = icoBuf.readUInt16LE(0);
  const type = icoBuf.readUInt16LE(2);
  const count = icoBuf.readUInt16LE(4);
  if (reserved !== 0 || type !== 1 || count <= 0) {
    throw new Error(`Invalid ICO header (reserved=${reserved}, type=${type}, count=${count})`);
  }

  const entries: IcoParsedEntry[] = [];
  for (let i = 0; i < count; i++) {
    const base = 6 + i * 16;
    if (base + 16 > icoBuf.length) {
      throw new Error(`Truncated ICO directory entry at index ${i}`);
    }
    const rawW = icoBuf.readUInt8(base + 0);
    const rawH = icoBuf.readUInt8(base + 1);
    const bitCount = icoBuf.readUInt16LE(base + 6);
    const byteLength = icoBuf.readUInt32LE(base + 8);
    const imageOffset = icoBuf.readUInt32LE(base + 12);
    if (imageOffset + byteLength > icoBuf.length || byteLength < 24) {
      throw new Error(`Invalid ICO image bounds at index ${i}`);
    }
    const payload = icoBuf.subarray(imageOffset, imageOffset + byteLength);
    if (!payload.subarray(0, 8).equals(PNG_MAGIC)) {
      throw new Error(`Expected embedded PNG signature at ICO index ${i}`);
    }
    const pngWidth = payload.readUInt32BE(16);
    const pngHeight = payload.readUInt32BE(20);
    entries.push({
      width: rawW === 0 ? 256 : rawW,
      height: rawH === 0 ? 256 : rawH,
      bitCount,
      pngWidth,
      pngHeight,
      byteLength,
    });
  }
  return entries;
}

export function generateIconAssets(outDir = path.resolve(process.cwd(), 'build-resources')): {
  pngPath: string;
  icoPath: string;
  icoEntries: IcoParsedEntry[];
} {
  fs.mkdirSync(outDir, { recursive: true });
  const pngPath = path.join(outDir, 'icon.png');
  const nextPng = renderLogoPng(512, 1);
  if (!fs.existsSync(pngPath) || !fs.readFileSync(pngPath).equals(nextPng)) {
    fs.writeFileSync(pngPath, nextPng);
  }

  const frames = ICO_SIZES.map((size) => {
    const supersample = size <= 64 ? 4 : 2;
    return { size, png: renderLogoPng(size, supersample) };
  });
  const icoBuf = encodeIcoFromPngs(frames);
  const icoPath = path.join(outDir, 'icon.ico');
  fs.writeFileSync(icoPath, icoBuf);
  const icoEntries = parseIcoEntries(icoBuf);

  return { pngPath, icoPath, icoEntries };
}

const isDirectRun =
  Boolean(process.argv[1]) &&
  path.resolve(process.argv[1]).endsWith(path.join('scripts', 'generateIcon.ts'));

if (isDirectRun) {
  const res = generateIconAssets();
  console.log(`Verified ${res.pngPath}`);
  console.log(`Generated ${res.icoPath} (${res.icoEntries.length} resolutions):`);
  for (const e of res.icoEntries) {
    console.log(`  - ${e.width}x${e.height} (${e.bitCount}-bit PNG ${e.pngWidth}x${e.pngHeight}, ${e.byteLength} bytes)`);
  }
}
