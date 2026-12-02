import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

// Pure Node PNG encoder to generate crisp branded icons (1024x1024 and iconset sizes) without native image libs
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

function renderLogoPng(size: number): Buffer {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    const rowStart = y * (size * 4 + 1);
    raw[rowStart] = 0; // filter 0
    for (let x = 0; x < size; x++) {
      const idx = rowStart + 1 + x * 4;
      const nx = x / size;
      const ny = y / size;
      // Rounded square mask
      const margin = 0.08;
      const rad = 0.2;
      const cx = Math.max(margin + rad, Math.min(1 - margin - rad, nx));
      const cy = Math.max(margin + rad, Math.min(1 - margin - rad, ny));
      const dist = Math.hypot(nx - cx, ny - cy);
      if (dist > rad) {
        raw[idx] = 0;
        raw[idx + 1] = 0;
        raw[idx + 2] = 0;
        raw[idx + 3] = 0;
        continue;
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

      raw[idx] = r;
      raw[idx + 1] = g;
      raw[idx + 2] = b;
      raw[idx + 3] = 255;
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const idat = zlib.deflateSync(raw);

  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

const outDir = path.resolve(process.cwd(), 'build-resources');
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, 'icon.png'), renderLogoPng(512));
console.log('Generated build-resources/icon.png');
