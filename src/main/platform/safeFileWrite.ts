import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const TEMP_FILE_SUFFIX = '.slideflow.tmp';
export const DEFAULT_LOCK_RETRY_DELAYS_MS = [25, 50, 100, 200, 400, 800] as const;
export const DEFAULT_ABANDONED_TEMP_MIN_AGE_MS = 5 * 60 * 1000;
export const TRANSIENT_LOCK_ERROR_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);

export type SafeFileWriteErrorCode = 'FILE_LOCKED' | 'WRITE_FAILED';

export class SafeFileWriteError extends Error {
  public readonly code: SafeFileWriteErrorCode;
  public readonly targetPath: string;
  public readonly attempts: number;
  public override readonly cause?: unknown;

  constructor(
    code: SafeFileWriteErrorCode,
    targetPath: string,
    attempts: number,
    message: string,
    cause?: unknown
  ) {
    super(message);
    this.name = 'SafeFileWriteError';
    this.code = code;
    this.targetPath = targetPath;
    this.attempts = attempts;
    this.cause = cause;
  }
}

export interface SafeWriteFileHandle {
  writeFile(data: Buffer): Promise<void>;
  sync(): Promise<void>;
  close(): Promise<void>;
}

export interface SafeWriteFsOps {
  mkdir(dirPath: string, opts: { recursive: boolean }): Promise<string | undefined | void>;
  open(filePath: string, flags: string): Promise<SafeWriteFileHandle>;
  rename(oldPath: string, newPath: string): Promise<void>;
  unlink(filePath: string): Promise<void>;
  readdir(dirPath: string): Promise<string[]>;
  stat(filePath: string): Promise<{ isFile(): boolean; mtimeMs: number }>;
}

export interface SafeWriteOptions {
  retryDelaysMs?: readonly number[];
  fsOps?: Partial<SafeWriteFsOps>;
  sleep?: (ms: number) => Promise<void>;
  platform?: NodeJS.Platform;
}

export interface SweepTempFilesOptions {
  minAgeMs?: number;
  nowMs?: number;
  fsOps?: Partial<SafeWriteFsOps>;
  platform?: NodeJS.Platform;
}

const DEFAULT_FS_OPS: SafeWriteFsOps = {
  mkdir: (dirPath, opts) => fs.promises.mkdir(dirPath, opts),
  open: (filePath, flags) => fs.promises.open(filePath, flags) as Promise<SafeWriteFileHandle>,
  rename: (oldPath, newPath) => fs.promises.rename(oldPath, newPath),
  unlink: (filePath) => fs.promises.unlink(filePath),
  readdir: (dirPath) => fs.promises.readdir(dirPath),
  stat: (filePath) => fs.promises.stat(filePath),
};

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

const pathQueues = new Map<string, Promise<void>>();
const activeTempFiles = new Set<string>();

function canonicalizePath(filePath: string, platform: NodeJS.Platform = process.platform): string {
  const resolved = path.resolve(filePath);
  return platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function getErrnoCode(err: unknown): string | undefined {
  if (!err || typeof err !== 'object') return undefined;
  const code = (err as { code?: unknown }).code;
  return typeof code === 'string' ? code : undefined;
}

export function isTempFileActive(filePath: string, platform: NodeJS.Platform = process.platform): boolean {
  return activeTempFiles.has(canonicalizePath(filePath, platform));
}

export async function safeWriteFileAtomic(
  targetPath: string,
  data: Uint8Array | string,
  options?: SafeWriteOptions
): Promise<void> {
  const platform = options?.platform ?? process.platform;
  const queueKey = canonicalizePath(targetPath, platform);
  const prev = pathQueues.get(queueKey) ?? Promise.resolve();

  let releaseSelf!: () => void;
  const selfDone = new Promise<void>((resolve) => {
    releaseSelf = resolve;
  });
  pathQueues.set(queueKey, selfDone);

  await prev;

  try {
    const fsOps: SafeWriteFsOps = { ...DEFAULT_FS_OPS, ...(options?.fsOps ?? {}) };
    const sleep = options?.sleep ?? defaultSleep;
    const retryDelaysMs = options?.retryDelaysMs ?? DEFAULT_LOCK_RETRY_DELAYS_MS;
    const normalizedTarget = path.resolve(targetPath);
    const parentDir = path.dirname(normalizedTarget);

    await fsOps.mkdir(parentDir, { recursive: true });

    const tmpPath = path.join(
      parentDir,
      `${path.basename(normalizedTarget)}.${process.pid}.${crypto.randomUUID()}${TEMP_FILE_SUFFIX}`
    );
    const tmpKey = canonicalizePath(tmpPath, platform);
    activeTempFiles.add(tmpKey);

    let fh: SafeWriteFileHandle | null = null;
    let renamed = false;

    try {
      const payload = typeof data === 'string' ? Buffer.from(data, 'utf8') : Buffer.from(data);
      try {
        fh = await fsOps.open(tmpPath, 'wx');
        await fh.writeFile(payload);
        await fh.sync();
      } catch (writeErr) {
        const msg = writeErr instanceof Error ? writeErr.message : String(writeErr);
        throw new SafeFileWriteError(
          'WRITE_FAILED',
          normalizedTarget,
          1,
          `Failed writing temporary file for "${path.basename(normalizedTarget)}": ${msg}`,
          writeErr
        );
      } finally {
        if (fh) {
          try {
            await fh.close();
          } catch {
            // Preserve prior error or allow rename if close failed safely
          }
          fh = null;
        }
      }

      const maxAttempts = 1 + retryDelaysMs.length;
      let lastRenameErr: unknown = null;

      for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        try {
          await fsOps.rename(tmpPath, normalizedTarget);
          renamed = true;
          return;
        } catch (renameErr) {
          lastRenameErr = renameErr;
          const errno = getErrnoCode(renameErr);
          const isTransientLock = errno !== undefined && TRANSIENT_LOCK_ERROR_CODES.has(errno);
          if (isTransientLock && attempt < maxAttempts) {
            const delay = retryDelaysMs[attempt - 1] ?? 50;
            if (delay > 0) {
              await sleep(delay);
            }
            continue;
          }

          const errCode: SafeFileWriteErrorCode = isTransientLock ? 'FILE_LOCKED' : 'WRITE_FAILED';
          const reason = renameErr instanceof Error ? renameErr.message : String(renameErr);
          throw new SafeFileWriteError(
            errCode,
            normalizedTarget,
            attempt,
            errCode === 'FILE_LOCKED'
              ? `Destination "${path.basename(normalizedTarget)}" is locked by another process (close it or use Save As): ${reason}`
              : `Failed replacing "${path.basename(normalizedTarget)}": ${reason}`,
            renameErr
          );
        }
      }

      const fallbackMsg = lastRenameErr instanceof Error ? lastRenameErr.message : String(lastRenameErr);
      throw new SafeFileWriteError(
        'WRITE_FAILED',
        normalizedTarget,
        maxAttempts,
        `Failed replacing "${path.basename(normalizedTarget)}": ${fallbackMsg}`,
        lastRenameErr
      );
    } finally {
      if (!renamed) {
        try {
          await fsOps.unlink(tmpPath);
        } catch {
          // Ignore if temp file was never created or already removed
        }
      }
      activeTempFiles.delete(tmpKey);
    }
  } finally {
    if (pathQueues.get(queueKey) === selfDone) {
      pathQueues.delete(queueKey);
    }
    releaseSelf();
  }
}

export async function sweepAbandonedTempFiles(
  dirPath: string,
  options?: SweepTempFilesOptions
): Promise<string[]> {
  const fsOps: SafeWriteFsOps = { ...DEFAULT_FS_OPS, ...(options?.fsOps ?? {}) };
  const minAgeMs = options?.minAgeMs ?? DEFAULT_ABANDONED_TEMP_MIN_AGE_MS;
  const nowMs = options?.nowMs ?? Date.now();
  const platform = options?.platform ?? process.platform;

  let entries: string[];
  try {
    entries = await fsOps.readdir(dirPath);
  } catch {
    return [];
  }

  const removed: string[] = [];
  for (const name of entries) {
    if (!name.endsWith(TEMP_FILE_SUFFIX)) continue;
    const fullPath = path.join(dirPath, name);
    if (isTempFileActive(fullPath, platform)) {
      continue;
    }
    try {
      const info = await fsOps.stat(fullPath);
      if (!info.isFile()) continue;
      if (minAgeMs > 0 && nowMs - info.mtimeMs < minAgeMs) continue;
      await fsOps.unlink(fullPath);
      removed.push(fullPath);
    } catch {
      // Ignore vanished or locked stale temp files safely
    }
  }
  return removed;
}
