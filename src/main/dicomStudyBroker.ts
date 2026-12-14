import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  DicomAudienceSyncDescriptor,
  DicomReadStudyFileResult,
  DicomRelayManifestCheckRequestPayload,
  DicomRelayManifestCheckResponsePayload,
  DicomRelaySliceRequestPayload,
  DicomRelaySliceResponsePayload,
  DicomStudyFileEntry,
  DicomVerifyStudyManifestResult,
} from '../shared/ipc';
import type { IpcWindowRole } from './security/ipcAuthorization';
import { isPathInsideRoot, sameCanonicalPath, validateRawFilePath } from './security/fileCapabilities';

export const DICOM_STUDY_TOKEN_RE = /^sfdcm_[0-9a-f]{64}$/;
export const MAX_DICOM_SINGLE_FILE_BYTES = 128 * 1024 * 1024;
export const MAX_CONCURRENT_RELAY_PER_WINDOW = 4;
const DEFAULT_RELAY_TIMEOUT_MS = 10_000;

const BOUNDED_FULL_HASH_THRESHOLD_BYTES = 32 * 1024;
const FULL_SHA256_ON_READ_THRESHOLD_BYTES = 4 * 1024 * 1024;
const SAMPLE_WINDOW_BYTES = 4096;
const SAMPLE_WINDOW_COUNT = 8;

export interface DiskStudyFileInput {
  canonicalPath: string;
  relativePath: string;
  sizeBytes: number;
}

export interface FileSourceFingerprint {
  sizeBytes: number;
  mtimeMs?: number;
  ino?: number;
  sampleSha256: string;
  fullSha256?: string;
}

interface DiskBackedStudyRecord {
  kind: 'disk-backed';
  studyToken: string;
  ownerWindowId: number;
  realRoot: string;
  isSingleFile: boolean;
  filesByRel: Map<string, { canonicalPath: string; sizeBytes: number; fingerprint: FileSourceFingerprint }>;
  totalBytes: number;
  createdAt: number;
}

export function computeSampleOffsets(sizeBytes: number): number[] {
  if (sizeBytes <= BOUNDED_FULL_HASH_THRESHOLD_BYTES) {
    return [0];
  }
  const maxStart = sizeBytes - SAMPLE_WINDOW_BYTES;
  const offsets: number[] = [];
  for (let i = 0; i < SAMPLE_WINDOW_COUNT; i++) {
    offsets.push(Math.floor((i * maxStart) / (SAMPLE_WINDOW_COUNT - 1)));
  }
  return offsets;
}

export function computeBoundedSampleHashFromBuffer(bytes: Uint8Array): string {
  const hash = crypto.createHash('sha256');
  const lenBuf = Buffer.allocUnsafe(8);
  lenBuf.writeDoubleLE(bytes.byteLength, 0);
  hash.update(lenBuf);

  if (bytes.byteLength <= BOUNDED_FULL_HASH_THRESHOLD_BYTES) {
    hash.update(bytes);
    return hash.digest('hex');
  }
  for (const offset of computeSampleOffsets(bytes.byteLength)) {
    hash.update(bytes.subarray(offset, Math.min(bytes.byteLength, offset + SAMPLE_WINDOW_BYTES)));
  }
  return hash.digest('hex');
}

export function computeBoundedSampleHashFromFile(filePath: string, sizeBytes: number): string {
  const hash = crypto.createHash('sha256');
  const lenBuf = Buffer.allocUnsafe(8);
  lenBuf.writeDoubleLE(sizeBytes, 0);
  hash.update(lenBuf);

  const fd = fs.openSync(filePath, 'r');
  try {
    if (sizeBytes <= BOUNDED_FULL_HASH_THRESHOLD_BYTES) {
      const buf = Buffer.allocUnsafe(Math.max(0, sizeBytes));
      let totalRead = 0;
      while (totalRead < buf.length) {
        const n = fs.readSync(fd, buf, totalRead, buf.length - totalRead, totalRead);
        if (n <= 0) break;
        totalRead += n;
      }
      hash.update(buf.subarray(0, totalRead));
      return hash.digest('hex');
    }

    const win = Buffer.allocUnsafe(SAMPLE_WINDOW_BYTES);
    for (const offset of computeSampleOffsets(sizeBytes)) {
      const targetLen = Math.min(SAMPLE_WINDOW_BYTES, Math.max(0, sizeBytes - offset));
      let readSoFar = 0;
      while (readSoFar < targetLen) {
        const n = fs.readSync(fd, win, readSoFar, targetLen - readSoFar, offset + readSoFar);
        if (n <= 0) break;
        readSoFar += n;
      }
      hash.update(win.subarray(0, readSoFar));
    }
    return hash.digest('hex');
  } finally {
    fs.closeSync(fd);
  }
}

interface StudioRelayStudyRecord {
  kind: 'studio-relay';
  studyToken: string;
  ownerWindowId: number;
  docId: string;
  filesByRel: Map<string, { sizeBytes: number }>;
  totalBytes: number;
  createdAt: number;
}

type StudyRecord = DiskBackedStudyRecord | StudioRelayStudyRecord;

interface PendingRelayRead {
  requestId: string;
  studyToken: string;
  ownerWindowId: number;
  audienceWebContentsId: number;
  syncGeneration: number;
  fileName: string;
  timer: ReturnType<typeof setTimeout>;
  resolve: (result: DicomReadStudyFileResult) => void;
}

interface PendingRelayManifestCheck {
  requestId: string;
  studyToken: string;
  ownerWindowId: number;
  syncGeneration: number;
  expectedFileCount: number;
  totalBytes: number;
  timer: ReturnType<typeof setTimeout>;
  resolve: (result: DicomVerifyStudyManifestResult) => void;
}

export interface DicomBrokerFsOps {
  existsSync(p: string): boolean;
  realpathSync(p: string): string;
  lstatSync(p: string): { isSymbolicLink(): boolean };
  statSync(p: string): { isFile(): boolean; size: number; mtimeMs?: number; ino?: number };
  readSampleHash?(p: string, sizeBytes: number): string;
  readFile(p: string): Promise<Uint8Array>;
}

const DEFAULT_BROKER_FS_OPS: DicomBrokerFsOps = {
  existsSync: (p) => fs.existsSync(p),
  realpathSync: (p) => fs.realpathSync(p),
  lstatSync: (p) => fs.lstatSync(p),
  statSync: (p) => fs.statSync(p),
  readSampleHash: (p, sizeBytes) => computeBoundedSampleHashFromFile(p, sizeBytes),
  readFile: async (p) => {
    const buf = await fs.promises.readFile(p);
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  },
};

export interface DicomStudyBrokerOptions {
  fsOps?: DicomBrokerFsOps;
  platform?: NodeJS.Platform;
  relayTimeoutMs?: number;
  maxConcurrentRelayPerWindow?: number;
  onRelaySliceRequest?: (ownerWindowId: number, payload: DicomRelaySliceRequestPayload) => boolean;
  onRelayManifestCheckRequest?: (ownerWindowId: number, payload: DicomRelayManifestCheckRequestPayload) => boolean;
}

export class DicomStudyBroker {
  private readonly fsOps: DicomBrokerFsOps;
  private readonly platform: NodeJS.Platform;
  private readonly relayTimeoutMs: number;
  private readonly maxConcurrentRelayPerWindow: number;
  private onRelaySliceRequest?: (ownerWindowId: number, payload: DicomRelaySliceRequestPayload) => boolean;
  private onRelayManifestCheckRequest?: (ownerWindowId: number, payload: DicomRelayManifestCheckRequestPayload) => boolean;

  private readonly studies = new Map<string, StudyRecord>();
  private readonly revokedTokens = new Set<string>();
  private readonly pendingRelayReads = new Map<string, PendingRelayRead>();
  private readonly pendingRelayChecks = new Map<string, PendingRelayManifestCheck>();

  constructor(options?: DicomStudyBrokerOptions) {
    this.fsOps = options?.fsOps ?? DEFAULT_BROKER_FS_OPS;
    this.platform = options?.platform ?? process.platform;
    this.relayTimeoutMs = options?.relayTimeoutMs ?? DEFAULT_RELAY_TIMEOUT_MS;
    this.maxConcurrentRelayPerWindow =
      options?.maxConcurrentRelayPerWindow ?? MAX_CONCURRENT_RELAY_PER_WINDOW;
    this.onRelaySliceRequest = options?.onRelaySliceRequest;
    this.onRelayManifestCheckRequest = options?.onRelayManifestCheckRequest;
  }

  public setRelayCallbacks(callbacks: {
    onRelaySliceRequest?: (ownerWindowId: number, payload: DicomRelaySliceRequestPayload) => boolean;
    onRelayManifestCheckRequest?: (ownerWindowId: number, payload: DicomRelayManifestCheckRequestPayload) => boolean;
  }): void {
    this.onRelaySliceRequest = callbacks.onRelaySliceRequest;
    this.onRelayManifestCheckRequest = callbacks.onRelayManifestCheckRequest;
  }

  private createToken(): string {
    return `sfdcm_${crypto.randomBytes(32).toString('hex')}`;
  }

  private normalizeRelName(name: string): string {
    return name.replace(/\\/g, '/').replace(/^\/+/, '');
  }

  public registerDiskStudy(params: {
    ownerWindowId: number;
    realRoot: string;
    files: DiskStudyFileInput[];
    isSingleFile?: boolean;
  }): string {
    if (!Number.isInteger(params.ownerWindowId) || params.ownerWindowId <= 0) {
      throw new Error('DICOM study capability requires a valid owner window ID.');
    }
    const validatedRoot = validateRawFilePath(params.realRoot);
    const realRoot = this.fsOps.realpathSync(validatedRoot);
    const filesByRel = new Map<string, { canonicalPath: string; sizeBytes: number; fingerprint: FileSourceFingerprint }>();
    let totalBytes = 0;

    for (const f of params.files) {
      const validatedFile = validateRawFilePath(f.canonicalPath);
      const realFile = this.fsOps.realpathSync(validatedFile);
      if (params.isSingleFile) {
        if (!sameCanonicalPath(realRoot, path.dirname(realFile), this.platform)) {
          throw new Error(`Rejected single-file DICOM path outside authorized folder: ${f.relativePath}`);
        }
      } else if (!isPathInsideRoot(realRoot, realFile, this.platform)) {
        throw new Error(`Rejected DICOM file outside real root: ${f.relativePath}`);
      }
      const key = this.normalizeRelName(f.relativePath);
      const st = this.fsOps.statSync(realFile);
      const authoritativeSize = Number.isFinite(st.size) ? st.size : f.sizeBytes;
      const sampleSha256 = this.fsOps.readSampleHash
        ? this.fsOps.readSampleHash(realFile, authoritativeSize)
        : '';
      filesByRel.set(key, {
        canonicalPath: realFile,
        sizeBytes: authoritativeSize,
        fingerprint: {
          sizeBytes: authoritativeSize,
          mtimeMs: typeof st.mtimeMs === 'number' ? st.mtimeMs : undefined,
          ino: typeof st.ino === 'number' ? st.ino : undefined,
          sampleSha256,
        },
      });
      totalBytes += authoritativeSize;
    }

    const studyToken = this.createToken();
    this.studies.set(studyToken, {
      kind: 'disk-backed',
      studyToken,
      ownerWindowId: params.ownerWindowId,
      realRoot,
      isSingleFile: Boolean(params.isSingleFile),
      filesByRel,
      totalBytes,
      createdAt: Date.now(),
    });
    return studyToken;
  }

  public registerRelayStudy(params: {
    ownerWindowId: number;
    docId: string;
    fileManifest: DicomStudyFileEntry[];
  }): string {
    if (!Number.isInteger(params.ownerWindowId) || params.ownerWindowId <= 0) {
      throw new Error('DICOM relay study requires a valid Studio window ID.');
    }
    const filesByRel = new Map<string, { sizeBytes: number }>();
    let totalBytes = 0;
    for (const entry of params.fileManifest) {
      const key = this.normalizeRelName(entry.fileName);
      if (!key || key.includes('..') || controlCharsIn(key)) {
        throw new Error(`Unsafe DICOM relay file name: "${entry.fileName}".`);
      }
      const safeSize = Number.isFinite(entry.sizeBytes) && entry.sizeBytes >= 0 ? entry.sizeBytes : 0;
      filesByRel.set(key, { sizeBytes: safeSize });
      totalBytes += safeSize;
    }

    const studyToken = this.createToken();
    this.studies.set(studyToken, {
      kind: 'studio-relay',
      studyToken,
      ownerWindowId: params.ownerWindowId,
      docId: params.docId,
      filesByRel,
      totalBytes,
      createdAt: Date.now(),
    });
    return studyToken;
  }

  public authorizeStudyAccess(params: {
    studyToken: string;
    role: IpcWindowRole;
    senderWebContentsId: number;
    syncGeneration?: number;
    activeAudienceSync?: DicomAudienceSyncDescriptor | null;
  }):
    | { ok: true; record: StudyRecord }
    | { ok: false; code: 'UNAUTHORIZED' | 'STALE_SYNC_GENERATION'; message: string } {
    if (
      typeof params.studyToken !== 'string' ||
      !DICOM_STUDY_TOKEN_RE.test(params.studyToken) ||
      this.revokedTokens.has(params.studyToken)
    ) {
      return { ok: false, code: 'UNAUTHORIZED', message: 'Invalid or revoked DICOM study token.' };
    }
    const record = this.studies.get(params.studyToken);
    if (!record) {
      return { ok: false, code: 'UNAUTHORIZED', message: 'Unknown or expired DICOM study token.' };
    }

    if (params.role === 'studio') {
      if (record.ownerWindowId !== params.senderWebContentsId) {
        return {
          ok: false,
          code: 'UNAUTHORIZED',
          message: 'DICOM study token belongs to a different Studio window.',
        };
      }
      return { ok: true, record };
    }

    const active = params.activeAudienceSync ?? null;
    if (!active) {
      return {
        ok: false,
        code: 'STALE_SYNC_GENERATION',
        message: 'Audience window has no active synchronized DICOM study.',
      };
    }
    if (active.studyToken !== params.studyToken) {
      return {
        ok: false,
        code: 'STALE_SYNC_GENERATION',
        message: 'Requested DICOM study is no longer active on Audience display.',
      };
    }
    if (params.syncGeneration !== undefined && params.syncGeneration !== active.syncGeneration) {
      return {
        ok: false,
        code: 'STALE_SYNC_GENERATION',
        message: `Stale DICOM sync generation ${params.syncGeneration} (active ${active.syncGeneration}).`,
      };
    }
    return { ok: true, record };
  }

  public getDiskStudyRoot(studyToken: string, ownerWindowId: number): string | null {
    const rec = this.studies.get(studyToken);
    if (!rec || rec.kind !== 'disk-backed' || rec.ownerWindowId !== ownerWindowId) {
      return null;
    }
    return rec.realRoot;
  }

  private validateDiskEntryOnRead(
    record: DiskBackedStudyRecord,
    canonicalPath: string,
    expectedSizeBytes: number
  ):
    | { ok: true; sizeBytes: number; mtimeMs?: number; ino?: number }
    | { ok: false; code: 'NOT_FOUND' | 'SYMLINK_ESCAPE' | 'LIMIT_EXCEEDED' | 'SOURCE_MODIFIED'; message: string } {
    if (!this.fsOps.existsSync(canonicalPath)) {
      return { ok: false, code: 'NOT_FOUND', message: 'DICOM slice file no longer exists on disk.' };
    }
    if (this.fsOps.lstatSync(canonicalPath).isSymbolicLink()) {
      return { ok: false, code: 'SYMLINK_ESCAPE', message: 'DICOM slice file was replaced with a symlink.' };
    }
    const realCurrent = this.fsOps.realpathSync(canonicalPath);
    if (!sameCanonicalPath(realCurrent, canonicalPath, this.platform)) {
      return { ok: false, code: 'SYMLINK_ESCAPE', message: 'DICOM slice resolved outside authorized path.' };
    }
    if (record.isSingleFile) {
      if (!sameCanonicalPath(record.realRoot, path.dirname(realCurrent), this.platform)) {
        return { ok: false, code: 'SYMLINK_ESCAPE', message: 'DICOM single-file parent escaped root.' };
      }
    } else if (!isPathInsideRoot(record.realRoot, realCurrent, this.platform)) {
      return { ok: false, code: 'SYMLINK_ESCAPE', message: 'DICOM slice escaped study root.' };
    }
    const stat = this.fsOps.statSync(realCurrent);
    if (!stat.isFile()) {
      return { ok: false, code: 'NOT_FOUND', message: 'DICOM slice path is no longer a regular file.' };
    }
    if (stat.size > MAX_DICOM_SINGLE_FILE_BYTES) {
      return {
        ok: false,
        code: 'LIMIT_EXCEEDED',
        message: `DICOM slice exceeds maximum allowed single-file limit (${MAX_DICOM_SINGLE_FILE_BYTES} bytes).`,
      };
    }
    if (stat.size !== expectedSizeBytes) {
      return {
        ok: false,
        code: 'SOURCE_MODIFIED',
        message: `DICOM slice size changed after registration (${expectedSizeBytes} -> ${stat.size} bytes).`,
      };
    }
    return { ok: true, sizeBytes: stat.size, mtimeMs: stat.mtimeMs, ino: stat.ino };
  }

  private verifyEntryFingerprintOnBuffer(
    entry: { sizeBytes: number; fingerprint: FileSourceFingerprint },
    bytes: Uint8Array
  ): boolean {
    if (bytes.byteLength !== entry.fingerprint.sizeBytes) {
      return false;
    }
    const currentSample = computeBoundedSampleHashFromBuffer(bytes);
    if (!entry.fingerprint.sampleSha256) {
      entry.fingerprint.sampleSha256 = currentSample;
    } else if (currentSample !== entry.fingerprint.sampleSha256) {
      return false;
    }

    if (bytes.byteLength <= FULL_SHA256_ON_READ_THRESHOLD_BYTES) {
      const fullDigest = crypto.createHash('sha256').update(bytes).digest('hex');
      if (!entry.fingerprint.fullSha256) {
        entry.fingerprint.fullSha256 = fullDigest;
      } else if (fullDigest !== entry.fingerprint.fullSha256) {
        return false;
      }
    }
    return true;
  }

  public async readFile(params: {
    studyToken: string;
    fileName: string;
    role: IpcWindowRole;
    senderWebContentsId: number;
    syncGeneration?: number;
    getActiveAudienceSync?: () => DicomAudienceSyncDescriptor | null;
  }): Promise<DicomReadStudyFileResult> {
    const activeAtStart = params.getActiveAudienceSync?.() ?? null;
    const auth = this.authorizeStudyAccess({
      studyToken: params.studyToken,
      role: params.role,
      senderWebContentsId: params.senderWebContentsId,
      syncGeneration: params.syncGeneration,
      activeAudienceSync: activeAtStart,
    });
    if (!auth.ok) {
      return { ok: false, fileName: params.fileName, code: auth.code, message: auth.message };
    }

    const relKey = this.normalizeRelName(params.fileName);
    const { record } = auth;

    if (record.kind === 'disk-backed') {
      const entry = record.filesByRel.get(relKey);
      if (!entry) {
        return {
          ok: false,
          fileName: params.fileName,
          code: 'NOT_FOUND',
          message: `File "${params.fileName}" is not part of this authorized DICOM study.`,
        };
      }
      const check = this.validateDiskEntryOnRead(record, entry.canonicalPath, entry.fingerprint.sizeBytes);
      if (!check.ok) {
        return { ok: false, fileName: params.fileName, code: check.code, message: check.message };
      }
      if (
        entry.fingerprint.sampleSha256 &&
        this.fsOps.readSampleHash &&
        ((entry.fingerprint.mtimeMs !== undefined && check.mtimeMs !== undefined && check.mtimeMs !== entry.fingerprint.mtimeMs) ||
          (entry.fingerprint.ino !== undefined && check.ino !== undefined && check.ino !== entry.fingerprint.ino))
      ) {
        const preSample = this.fsOps.readSampleHash(entry.canonicalPath, check.sizeBytes);
        if (preSample !== entry.fingerprint.sampleSha256) {
          return {
            ok: false,
            fileName: params.fileName,
            code: 'SOURCE_MODIFIED',
            message: 'DICOM source file was modified or replaced after study registration.',
          };
        }
      }
      try {
        const bytes = await this.fsOps.readFile(entry.canonicalPath);
        if (bytes.byteLength > MAX_DICOM_SINGLE_FILE_BYTES) {
          return {
            ok: false,
            fileName: params.fileName,
            code: 'LIMIT_EXCEEDED',
            message: 'DICOM slice exceeded single-file read size limit.',
          };
        }
        // Re-verify study token & Audience generation remain valid after async I/O
        if (!this.studies.has(params.studyToken)) {
          return {
            ok: false,
            fileName: params.fileName,
            code: 'CANCELLED',
            message: 'DICOM study was closed during file read.',
          };
        }
        if (!this.verifyEntryFingerprintOnBuffer(entry, bytes)) {
          return {
            ok: false,
            fileName: params.fileName,
            code: 'SOURCE_MODIFIED',
            message: 'DICOM source file content changed after initial study registration.',
          };
        }
        if (params.role === 'audience' && params.getActiveAudienceSync) {
          const activeNow = params.getActiveAudienceSync();
          if (
            !activeNow ||
            activeNow.studyToken !== params.studyToken ||
            (params.syncGeneration !== undefined && activeNow.syncGeneration !== params.syncGeneration)
          ) {
            return {
              ok: false,
              fileName: params.fileName,
              code: 'STALE_SYNC_GENERATION',
              message: 'Audience study switched while reading slice.',
            };
          }
        }
        return { ok: true, fileName: params.fileName, bytes };
      } catch (err) {
        return {
          ok: false,
          fileName: params.fileName,
          code: 'NOT_FOUND',
          message: err instanceof Error ? err.message : String(err),
        };
      }
    }

    // Studio-relay study (Audience only — Studio already owns its bytes locally)
    if (params.role === 'studio') {
      return {
        ok: false,
        fileName: params.fileName,
        code: 'UNAUTHORIZED',
        message: 'Studio window cannot relay DICOM slices from itself.',
      };
    }

    const manifestEntry = record.filesByRel.get(relKey);
    if (!manifestEntry) {
      return {
        ok: false,
        fileName: params.fileName,
        code: 'NOT_FOUND',
        message: `File "${params.fileName}" is not present in Studio relay manifest.`,
      };
    }
    if (!this.onRelaySliceRequest) {
      return {
        ok: false,
        fileName: params.fileName,
        code: 'RELAY_FAILED',
        message: 'Studio relay callback is unavailable.',
      };
    }

    let inFlightForAudience = 0;
    for (const p of this.pendingRelayReads.values()) {
      if (p.audienceWebContentsId === params.senderWebContentsId) {
        inFlightForAudience += 1;
      }
    }
    if (inFlightForAudience >= this.maxConcurrentRelayPerWindow) {
      return {
        ok: false,
        fileName: params.fileName,
        code: 'CANCELLED',
        message: 'Too many concurrent Audience slice relay requests in flight.',
      };
    }

    const requestId = `drel_${crypto.randomBytes(12).toString('hex')}`;
    const syncGen = params.syncGeneration ?? activeAtStart?.syncGeneration ?? 0;

    return new Promise<DicomReadStudyFileResult>((resolve) => {
      const timer = setTimeout(() => {
        const pending = this.pendingRelayReads.get(requestId);
        if (!pending) return;
        this.pendingRelayReads.delete(requestId);
        pending.resolve({
          ok: false,
          fileName: params.fileName,
          code: 'RELAY_FAILED',
          message: `Timed out waiting for Studio relay slice "${params.fileName}".`,
        });
      }, this.relayTimeoutMs);

      this.pendingRelayReads.set(requestId, {
        requestId,
        studyToken: params.studyToken,
        ownerWindowId: record.ownerWindowId,
        audienceWebContentsId: params.senderWebContentsId,
        syncGeneration: syncGen,
        fileName: params.fileName,
        timer,
        resolve,
      });

      const dispatched = this.onRelaySliceRequest!(record.ownerWindowId, {
        requestId,
        docId: record.docId,
        studyToken: params.studyToken,
        syncGeneration: syncGen,
        fileName: params.fileName,
      });
      if (!dispatched) {
        clearTimeout(timer);
        this.pendingRelayReads.delete(requestId);
        resolve({
          ok: false,
          fileName: params.fileName,
          code: 'RELAY_FAILED',
          message: 'Studio window is unavailable to serve DICOM slice.',
        });
      }
    });
  }

  public resolveRelaySliceResponse(ownerWindowId: number, payload: DicomRelaySliceResponsePayload): boolean {
    const pending = this.pendingRelayReads.get(payload.requestId);
    if (!pending || pending.ownerWindowId !== ownerWindowId) {
      return false;
    }
    clearTimeout(pending.timer);
    this.pendingRelayReads.delete(payload.requestId);

    if (!payload.ok || !payload.bytes) {
      pending.resolve({
        ok: false,
        fileName: pending.fileName,
        code: payload.code ?? 'RELAY_FAILED',
        message: payload.message ?? 'Studio relay did not return DICOM slice bytes.',
      });
      return true;
    }
    if (payload.bytes.byteLength > MAX_DICOM_SINGLE_FILE_BYTES) {
      pending.resolve({
        ok: false,
        fileName: pending.fileName,
        code: 'LIMIT_EXCEEDED',
        message: 'Relayed DICOM slice exceeded single-file limit.',
      });
      return true;
    }
    pending.resolve({
      ok: true,
      fileName: pending.fileName,
      bytes: payload.bytes,
    });
    return true;
  }

  public async verifyStudyManifest(params: {
    studyToken: string;
    role: IpcWindowRole;
    senderWebContentsId: number;
    syncGeneration?: number;
    activeAudienceSync?: DicomAudienceSyncDescriptor | null;
  }): Promise<DicomVerifyStudyManifestResult> {
    const auth = this.authorizeStudyAccess({
      studyToken: params.studyToken,
      role: params.role,
      senderWebContentsId: params.senderWebContentsId,
      syncGeneration: params.syncGeneration,
      activeAudienceSync: params.activeAudienceSync,
    });
    if (!auth.ok) {
      return {
        ok: false,
        expectedFileCount: 0,
        verifiedFileCount: 0,
        missingFiles: [],
        totalBytes: 0,
        code: auth.code,
        message: auth.message,
      };
    }

    const { record } = auth;
    if (record.kind === 'disk-backed') {
      const missingFiles: string[] = [];
      let modifiedDetected = false;
      let verifiedFileCount = 0;
      let totalBytes = 0;
      for (const [relPath, info] of record.filesByRel.entries()) {
        const check = this.validateDiskEntryOnRead(record, info.canonicalPath, info.fingerprint.sizeBytes);
        if (!check.ok) {
          if (check.code === 'SOURCE_MODIFIED') modifiedDetected = true;
          missingFiles.push(relPath);
          continue;
        }
        if (info.fingerprint.sampleSha256 && this.fsOps.readSampleHash) {
          const curSample = this.fsOps.readSampleHash(info.canonicalPath, check.sizeBytes);
          if (curSample !== info.fingerprint.sampleSha256) {
            modifiedDetected = true;
            missingFiles.push(relPath);
            continue;
          }
        }
        verifiedFileCount += 1;
        totalBytes += check.sizeBytes;
      }
      return {
        ok: missingFiles.length === 0,
        expectedFileCount: record.filesByRel.size,
        verifiedFileCount,
        missingFiles,
        totalBytes,
        ...(missingFiles.length > 0
          ? {
              code: modifiedDetected ? ('SOURCE_MODIFIED' as const) : ('NOT_FOUND' as const),
              message: modifiedDetected
                ? `${missingFiles.length} DICOM file(s) modified or replaced after registration.`
                : `${missingFiles.length} DICOM file(s) missing or modified on disk.`,
            }
          : {}),
      };
    }

    // Studio-relay: ask Studio window to verify all raw/blob sources exist when callback wired
    if (!this.onRelayManifestCheckRequest) {
      return {
        ok: true,
        expectedFileCount: record.filesByRel.size,
        verifiedFileCount: record.filesByRel.size,
        missingFiles: [],
        totalBytes: record.totalBytes,
      };
    }

    const requestId = `dchk_${crypto.randomBytes(12).toString('hex')}`;
    const syncGen = params.syncGeneration ?? params.activeAudienceSync?.syncGeneration ?? 0;

    return new Promise<DicomVerifyStudyManifestResult>((resolve) => {
      const timer = setTimeout(() => {
        const pending = this.pendingRelayChecks.get(requestId);
        if (!pending) return;
        this.pendingRelayChecks.delete(requestId);
        pending.resolve({
          ok: false,
          expectedFileCount: pending.expectedFileCount,
          verifiedFileCount: 0,
          missingFiles: Array.from(record.filesByRel.keys()),
          totalBytes: pending.totalBytes,
          code: 'NOT_FOUND',
          message: 'Timed out verifying Studio DICOM study manifest.',
        });
      }, Math.min(this.relayTimeoutMs, 5000));

      this.pendingRelayChecks.set(requestId, {
        requestId,
        studyToken: params.studyToken,
        ownerWindowId: record.ownerWindowId,
        syncGeneration: syncGen,
        expectedFileCount: record.filesByRel.size,
        totalBytes: record.totalBytes,
        timer,
        resolve,
      });

      const dispatched = this.onRelayManifestCheckRequest!(record.ownerWindowId, {
        requestId,
        docId: record.docId,
        studyToken: params.studyToken,
        syncGeneration: syncGen,
        fileNames: Array.from(record.filesByRel.keys()),
      });
      if (!dispatched) {
        clearTimeout(timer);
        this.pendingRelayChecks.delete(requestId);
        resolve({
          ok: false,
          expectedFileCount: record.filesByRel.size,
          verifiedFileCount: 0,
          missingFiles: Array.from(record.filesByRel.keys()),
          totalBytes: record.totalBytes,
          code: 'NOT_FOUND',
          message: 'Studio window unavailable to verify DICOM study manifest.',
        });
      }
    });
  }

  public resolveRelayManifestCheckResponse(
    ownerWindowId: number,
    payload: DicomRelayManifestCheckResponsePayload
  ): boolean {
    const pending = this.pendingRelayChecks.get(payload.requestId);
    if (!pending || pending.ownerWindowId !== ownerWindowId) {
      return false;
    }
    clearTimeout(pending.timer);
    this.pendingRelayChecks.delete(payload.requestId);
    pending.resolve({
      ok: payload.ok && payload.missingFiles.length === 0,
      expectedFileCount: pending.expectedFileCount,
      verifiedFileCount: payload.verifiedFileCount,
      missingFiles: payload.missingFiles,
      totalBytes: pending.totalBytes,
      ...(!payload.ok || payload.missingFiles.length > 0
        ? {
            code: 'NOT_FOUND' as const,
            message: payload.message ?? `${payload.missingFiles.length} study file(s) missing in Studio.`,
          }
        : {}),
    });
    return true;
  }

  public cancelPendingRelayRequests(filter?: {
    studyToken?: string;
    belowSyncGeneration?: number;
    ownerWindowId?: number;
    excludeStudyTokens?: ReadonlySet<string>;
  }): number {
    let cancelled = 0;
    for (const [reqId, pending] of [...this.pendingRelayReads.entries()]) {
      if (filter?.excludeStudyTokens?.has(pending.studyToken)) continue;
      const matchStudy = !filter?.studyToken || pending.studyToken === filter.studyToken;
      const matchGen =
        filter?.belowSyncGeneration === undefined || pending.syncGeneration < filter.belowSyncGeneration;
      const matchOwner =
        filter?.ownerWindowId === undefined || pending.ownerWindowId === filter.ownerWindowId;
      if (matchStudy && matchGen && matchOwner) {
        clearTimeout(pending.timer);
        this.pendingRelayReads.delete(reqId);
        pending.resolve({
          ok: false,
          fileName: pending.fileName,
          code: 'CANCELLED',
          message: 'Cancelled superseded DICOM relay request.',
        });
        cancelled += 1;
      }
    }
    for (const [reqId, pending] of [...this.pendingRelayChecks.entries()]) {
      if (filter?.excludeStudyTokens?.has(pending.studyToken)) continue;
      const matchStudy = !filter?.studyToken || pending.studyToken === filter.studyToken;
      const matchGen =
        filter?.belowSyncGeneration === undefined || pending.syncGeneration < filter.belowSyncGeneration;
      const matchOwner =
        filter?.ownerWindowId === undefined || pending.ownerWindowId === filter.ownerWindowId;
      if (matchStudy && matchGen && matchOwner) {
        clearTimeout(pending.timer);
        this.pendingRelayChecks.delete(reqId);
        pending.resolve({
          ok: false,
          expectedFileCount: pending.expectedFileCount,
          verifiedFileCount: 0,
          missingFiles: [],
          totalBytes: pending.totalBytes,
          code: 'STALE_SYNC_GENERATION',
          message: 'Cancelled superseded DICOM manifest verification.',
        });
        cancelled += 1;
      }
    }
    return cancelled;
  }

  public revokeStudy(studyToken: string, senderWindowId?: number): boolean {
    if (typeof studyToken !== 'string' || !DICOM_STUDY_TOKEN_RE.test(studyToken)) {
      return false;
    }
    const record = this.studies.get(studyToken);
    if (!record) return false;
    if (senderWindowId !== undefined && record.ownerWindowId !== senderWindowId) {
      throw new Error('Cannot revoke DICOM study owned by another window.');
    }
    this.studies.delete(studyToken);
    this.revokedTokens.add(studyToken);
    if (this.revokedTokens.size > 4096) {
      const first = this.revokedTokens.values().next().value;
      if (first) this.revokedTokens.delete(first);
    }
    this.cancelPendingRelayRequests({ studyToken });
    return true;
  }

  public revokeAllForWindow(ownerWindowId: number): number {
    let count = 0;
    for (const [token, rec] of [...this.studies.entries()]) {
      if (rec.ownerWindowId === ownerWindowId) {
        this.revokeStudy(token);
        count += 1;
      }
    }
    this.cancelPendingRelayRequests({ ownerWindowId });
    return count;
  }

  public getActiveStudyCount(): number {
    return this.studies.size;
  }

  public getPendingRelayCount(): number {
    return this.pendingRelayReads.size + this.pendingRelayChecks.size;
  }
}

function controlCharsIn(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    if (s.charCodeAt(i) < 32) return true;
  }
  return false;
}
