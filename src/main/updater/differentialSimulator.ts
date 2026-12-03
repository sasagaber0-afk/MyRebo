import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { safeWriteFileAtomic } from '../platform/safeFileWrite';
import { validateUpdateSourceUrl } from '../../shared/updater';

export interface BlockMapFileEntry {
  name: string;
  offset: number;
  sizes: number[];
  checksums: string[];
}

export interface ParsedBlockMap {
  version: string;
  files: BlockMapFileEntry[];
}

export interface ParsedLatestYmlFile {
  url: string;
  sha512: string;
  size: number;
  blockMapSize?: number;
}

export interface ParsedLatestYml {
  version: string;
  path: string;
  sha512: string;
  releaseDate?: string;
  files: ParsedLatestYmlFile[];
}

export interface DifferentialTransferProgress {
  percent: number;
  transferred: number;
  total: number;
  bytesPerSecond: number;
  isDifferential: boolean;
}

export interface DifferentialTransferOptions {
  baseFilePath: string;
  baseBlockmapBuffer: Buffer;
  latestYmlUrl: string;
  outputDir: string;
  allowLocalhostForTest?: boolean;
  onProgress?: (progress: DifferentialTransferProgress) => void;
}

export interface DifferentialTransferResult {
  version: string;
  filePath: string;
  usedDifferential: boolean;
  fallbackToFull: boolean;
  fallbackReason?: string;
  bytesDownloaded: number;
  totalBytes: number;
  reusedBlocks: number;
  downloadedBlocks: number;
  rangeRequestCount: number;
  sha512Verified: boolean;
}

function sha256Base64(chunk: Buffer): string {
  return crypto.createHash('sha256').update(chunk).digest('base64');
}

export function sha512Base64(buf: Buffer): string {
  return crypto.createHash('sha512').update(buf).digest('base64');
}

/**
 * Generates a gzipped blockmap v2 JSON buffer compatible with electron-builder's v2 schema.
 */
export function createBlockMapBuffer(
  fileBuffer: Buffer,
  fileName = 'file',
  chunkSize = 16 * 1024
): Buffer {
  const sizes: number[] = [];
  const checksums: string[] = [];
  const safeChunkSize = Math.max(1024, chunkSize);

  for (let offset = 0; offset < fileBuffer.length; offset += safeChunkSize) {
    const end = Math.min(fileBuffer.length, offset + safeChunkSize);
    const slice = fileBuffer.subarray(offset, end);
    sizes.push(slice.length);
    checksums.push(sha256Base64(slice));
  }

  const payload: ParsedBlockMap = {
    version: '2',
    files: [
      {
        name: fileName,
        offset: 0,
        sizes,
        checksums,
      },
    ],
  };

  return zlib.gzipSync(Buffer.from(JSON.stringify(payload), 'utf8'));
}

export function parseBlockMapBuffer(buf: Buffer): ParsedBlockMap {
  let rawJson: string;
  try {
    rawJson = zlib.gunzipSync(buf).toString('utf8');
  } catch (err) {
    throw new Error(`Invalid gzipped blockmap: ${err instanceof Error ? err.message : String(err)}`);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch (err) {
    throw new Error(`Invalid blockmap JSON: ${err instanceof Error ? err.message : String(err)}`);
  }

  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Blockmap JSON is not an object');
  }

  const obj = parsed as { version?: unknown; files?: unknown };
  if (String(obj.version ?? '') !== '2' || !Array.isArray(obj.files) || obj.files.length === 0) {
    throw new Error('Unsupported or incomplete blockmap v2 structure');
  }

  const files: BlockMapFileEntry[] = obj.files.map((item) => {
    if (!item || typeof item !== 'object') {
      throw new Error('Invalid blockmap file entry');
    }
    const f = item as { name?: unknown; offset?: unknown; sizes?: unknown; checksums?: unknown };
    if (
      typeof f.name !== 'string' ||
      typeof f.offset !== 'number' ||
      !Array.isArray(f.sizes) ||
      !Array.isArray(f.checksums) ||
      f.sizes.length === 0 ||
      f.sizes.length !== f.checksums.length
    ) {
      throw new Error('Invalid blockmap chunk arrays');
    }
    return {
      name: f.name,
      offset: f.offset,
      sizes: f.sizes.map((s) => Number(s)),
      checksums: f.checksums.map((c) => String(c)),
    };
  });

  return {
    version: '2',
    files,
  };
}

function unquoteYaml(val: string): string {
  const trimmed = val.trim();
  if (
    (trimmed.startsWith("'") && trimmed.endsWith("'")) ||
    (trimmed.startsWith('"') && trimmed.endsWith('"'))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

/**
 * Deterministic parser for electron-builder's latest.yml / latest-mac.yml without external YAML deps.
 */
export function parseLatestYml(yamlText: string): ParsedLatestYml {
  const lines = yamlText.replace(/\r\n/g, '\n').split('\n');
  let version = '';
  let ymlPath = '';
  let sha512 = '';
  let releaseDate: string | undefined;
  const files: ParsedLatestYmlFile[] = [];

  let inFiles = false;
  let currentFile: Partial<ParsedLatestYmlFile> | null = null;

  const flushFile = (): void => {
    if (currentFile && currentFile.url) {
      files.push({
        url: currentFile.url,
        sha512: currentFile.sha512 ?? '',
        size: Number(currentFile.size ?? 0),
        ...(currentFile.blockMapSize !== undefined ? { blockMapSize: Number(currentFile.blockMapSize) } : {}),
      });
    }
    currentFile = null;
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    if (!rawLine.startsWith(' ') && !rawLine.startsWith('-')) {
      if (inFiles) {
        flushFile();
        inFiles = false;
      }
      const colonIdx = trimmed.indexOf(':');
      if (colonIdx === -1) continue;
      const key = trimmed.slice(0, colonIdx).trim();
      const val = trimmed.slice(colonIdx + 1).trim();
      if (key === 'version') version = unquoteYaml(val);
      else if (key === 'path') ymlPath = unquoteYaml(val);
      else if (key === 'sha512') sha512 = unquoteYaml(val);
      else if (key === 'releaseDate') releaseDate = unquoteYaml(val);
      else if (key === 'files') inFiles = true;
      continue;
    }

    if (inFiles) {
      if (trimmed.startsWith('- ')) {
        flushFile();
        currentFile = {};
        const rest = trimmed.slice(2).trim();
        const colonIdx = rest.indexOf(':');
        if (colonIdx !== -1) {
          const k = rest.slice(0, colonIdx).trim();
          const v = unquoteYaml(rest.slice(colonIdx + 1));
          if (k === 'url') currentFile.url = v;
          else if (k === 'sha512') currentFile.sha512 = v;
          else if (k === 'size') currentFile.size = Number(v);
          else if (k === 'blockMapSize') currentFile.blockMapSize = Number(v);
        }
      } else if (currentFile) {
        const colonIdx = trimmed.indexOf(':');
        if (colonIdx !== -1) {
          const k = trimmed.slice(0, colonIdx).trim();
          const v = unquoteYaml(trimmed.slice(colonIdx + 1));
          if (k === 'url') currentFile.url = v;
          else if (k === 'sha512') currentFile.sha512 = v;
          else if (k === 'size') currentFile.size = Number(v);
          else if (k === 'blockMapSize') currentFile.blockMapSize = Number(v);
        }
      }
    }
  }
  if (inFiles) flushFile();

  if (!version || !ymlPath || !sha512) {
    throw new Error('Malformed latest.yml: missing required version, path, or sha512');
  }

  return {
    version,
    path: ymlPath,
    sha512,
    releaseDate,
    files,
  };
}

interface ChunkInterval {
  index: number;
  offset: number;
  size: number;
  checksum: string;
}

function buildBlockIndex(fileEntry: BlockMapFileEntry): {
  chunks: ChunkInterval[];
  totalSize: number;
  byChecksum: Map<string, ChunkInterval[]>;
} {
  const chunks: ChunkInterval[] = [];
  const byChecksum = new Map<string, ChunkInterval[]>();
  let cursor = fileEntry.offset;
  for (let i = 0; i < fileEntry.sizes.length; i++) {
    const size = fileEntry.sizes[i];
    const checksum = fileEntry.checksums[i];
    const interval: ChunkInterval = { index: i, offset: cursor, size, checksum };
    chunks.push(interval);
    const list = byChecksum.get(checksum);
    if (list) list.push(interval);
    else byChecksum.set(checksum, [interval]);
    cursor += size;
  }
  return { chunks, totalSize: cursor - fileEntry.offset, byChecksum };
}

/**
 * Executes an end-to-end blockmap differential download against an HTTP/HTTPS release feed,
 * falling back cleanly to a full binary download whenever blockmap or HTTP Range requests fail,
 * and always enforcing SHA-512 integrity before committing to disk.
 */
export async function runDifferentialUpdateTransfer(
  options: DifferentialTransferOptions
): Promise<DifferentialTransferResult> {
  const sourceCheck = validateUpdateSourceUrl(options.latestYmlUrl, {
    allowLocalhostForTest: options.allowLocalhostForTest,
  });
  if (!sourceCheck.valid || !sourceCheck.parsedUrl) {
    throw new Error(sourceCheck.reason || 'Untrusted latest.yml URL');
  }

  const ymlResp = await fetch(sourceCheck.parsedUrl.toString());
  if (!ymlResp.ok) {
    throw new Error(`Failed to fetch latest.yml: HTTP ${ymlResp.status}`);
  }
  const latest = parseLatestYml(await ymlResp.text());

  const installerUrl = new URL(latest.path, sourceCheck.parsedUrl).toString();
  const installerCheck = validateUpdateSourceUrl(installerUrl, {
    allowLocalhostForTest: options.allowLocalhostForTest,
  });
  if (!installerCheck.valid || !installerCheck.parsedUrl) {
    throw new Error(installerCheck.reason || 'Untrusted installer download URL');
  }

  const targetBlockmapUrl = `${installerCheck.parsedUrl.toString()}.blockmap`;
  const startTime = Date.now();
  await fsp.mkdir(options.outputDir, { recursive: true });
  const destinationPath = path.join(options.outputDir, path.basename(latest.path));

  let fallbackReason: string | undefined;

  // Attempt differential update first
  try {
    const baseStats = await fsp.stat(options.baseFilePath);
    if (!baseStats.isFile()) {
      throw new Error('Base installer file missing');
    }
    const baseBm = parseBlockMapBuffer(options.baseBlockmapBuffer);
    const bmResp = await fetch(targetBlockmapUrl);
    if (!bmResp.ok) {
      throw new Error(`Target blockmap unavailable (HTTP ${bmResp.status})`);
    }
    const newBmBuf = Buffer.from(await bmResp.arrayBuffer());
    const newBm = parseBlockMapBuffer(newBmBuf);

    const oldEntry = baseBm.files[0];
    const newEntry = newBm.files[0];
    const oldIndex = buildBlockIndex(oldEntry);
    const newIndex = buildBlockIndex(newEntry);

    const expectedTotal =
      latest.files.find((f) => f.url === latest.path)?.size || newIndex.totalSize + newEntry.offset;
    const outputBuf = Buffer.alloc(newEntry.offset + newIndex.totalSize);
    const baseBuf = await fsp.readFile(options.baseFilePath);

    let reusedBlocks = 0;
    const missingChunks: ChunkInterval[] = [];

    for (const chunk of newIndex.chunks) {
      const candidates = oldIndex.byChecksum.get(chunk.checksum);
      const match = candidates?.find(
        (c) => c.size === chunk.size && c.offset + c.size <= baseBuf.length
      );
      if (match) {
        baseBuf.copy(outputBuf, chunk.offset, match.offset, match.offset + chunk.size);
        reusedBlocks += 1;
      } else {
        missingChunks.push(chunk);
      }
    }

    // Coalesce contiguous missing chunks into minimal HTTP Range requests
    const coalescedRanges: Array<{ start: number; endInclusive: number; length: number }> = [];
    for (const chunk of missingChunks) {
      const prev = coalescedRanges[coalescedRanges.length - 1];
      if (prev && prev.endInclusive + 1 === chunk.offset) {
        prev.endInclusive = chunk.offset + chunk.size - 1;
        prev.length += chunk.size;
      } else {
        coalescedRanges.push({
          start: chunk.offset,
          endInclusive: chunk.offset + chunk.size - 1,
          length: chunk.size,
        });
      }
    }

    let bytesDownloaded = 0;
    const missingTotalBytes = coalescedRanges.reduce((acc, r) => acc + r.length, 0);

    for (const range of coalescedRanges) {
      const rangeResp = await fetch(installerCheck.parsedUrl.toString(), {
        headers: {
          Range: `bytes=${range.start}-${range.endInclusive}`,
        },
      });
      if (rangeResp.status !== 206) {
        throw new Error(`Expected HTTP 206 Partial Content for range, received HTTP ${rangeResp.status}`);
      }
      const part = Buffer.from(await rangeResp.arrayBuffer());
      if (part.length !== range.length) {
        throw new Error(
          `Range payload length mismatch: expected ${range.length} bytes, got ${part.length}`
        );
      }
      part.copy(outputBuf, range.start);
      bytesDownloaded += part.length;
      const elapsedSec = Math.max(0.001, (Date.now() - startTime) / 1000);
      const progressDenom = Math.max(1, missingTotalBytes);
      options.onProgress?.({
        percent: Math.min(100, Math.round((bytesDownloaded / progressDenom) * 100)),
        transferred: bytesDownloaded,
        total: missingTotalBytes,
        bytesPerSecond: Math.round(bytesDownloaded / elapsedSec),
        isDifferential: true,
      });
    }

    const actualSha512 = sha512Base64(outputBuf);
    if (actualSha512 !== latest.sha512) {
      throw new Error('ERR_UPDATER_CHECKSUM_MISMATCH: Differential assembly SHA-512 mismatch');
    }

    await safeWriteFileAtomic(destinationPath, outputBuf);
    return {
      version: latest.version,
      filePath: destinationPath,
      usedDifferential: true,
      fallbackToFull: false,
      bytesDownloaded,
      totalBytes: expectedTotal || outputBuf.length,
      reusedBlocks,
      downloadedBlocks: missingChunks.length,
      rangeRequestCount: coalescedRanges.length,
      sha512Verified: true,
    };
  } catch (err) {
    fallbackReason = err instanceof Error ? err.message : String(err);
  }

  // Fallback to full HTTP 200 download with mandatory SHA-512 verification
  const fullResp = await fetch(installerCheck.parsedUrl.toString());
  if (!fullResp.ok) {
    throw new Error(`Full installer download failed: HTTP ${fullResp.status}`);
  }
  const fullBuf = Buffer.from(await fullResp.arrayBuffer());
  const elapsedSec = Math.max(0.001, (Date.now() - startTime) / 1000);
  options.onProgress?.({
    percent: 100,
    transferred: fullBuf.length,
    total: fullBuf.length,
    bytesPerSecond: Math.round(fullBuf.length / elapsedSec),
    isDifferential: false,
  });

  const fullSha512 = sha512Base64(fullBuf);
  if (fullSha512 !== latest.sha512) {
    if (fs.existsSync(destinationPath)) {
      await fsp.rm(destinationPath, { force: true }).catch(() => {});
    }
    throw new Error('ERR_UPDATER_CHECKSUM_MISMATCH: Full installer SHA-512 verification failed');
  }

  await safeWriteFileAtomic(destinationPath, fullBuf);
  return {
    version: latest.version,
    filePath: destinationPath,
    usedDifferential: false,
    fallbackToFull: true,
    fallbackReason,
    bytesDownloaded: fullBuf.length,
    totalBytes: fullBuf.length,
    reusedBlocks: 0,
    downloadedBlocks: 0,
    rangeRequestCount: 0,
    sha512Verified: true,
  };
}
