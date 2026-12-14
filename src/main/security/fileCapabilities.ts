import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { isDicomMagic, parseDicomDir } from '../../shared/dicomDir';
import type { RecentFileEntry } from '../../shared/settings';

export type FileCapabilityPermission = 'read' | 'write';

export type FileCapabilityScope =
  | 'dialog-open'
  | 'dialog-save'
  | 'dialog-image'
  | 'recent'
  | 'sample'
  | 'launch';

export type FileCapabilityErrorCode =
  | 'INVALID_TOKEN'
  | 'REVOKED_TOKEN'
  | 'WRONG_WINDOW'
  | 'PERMISSION_DENIED'
  | 'INVALID_PATH'
  | 'SYMLINK_ESCAPE'
  | 'NOT_FOUND'
  | 'UNSUPPORTED_EXTENSION'
  | 'OUTSIDE_ALLOWED_ROOT';

export class FileCapabilityError extends Error {
  public readonly code: FileCapabilityErrorCode;

  constructor(code: FileCapabilityErrorCode, message: string) {
    super(message);
    this.name = 'FileCapabilityError';
    this.code = code;
  }
}

export const MEDIA_EXTENSIONS = new Set(['mp4', 'm4v', 'webm', 'mov', 'mp3', 'wav', 'm4a', 'ogg']);
export const DICOM_EXTENSIONS = new Set(['dcm', 'dicom', 'ima']);
export const PRESENTATION_EXTENSIONS = new Set([
  'pptx',
  'ppsx',
  'pptm',
  'ppt',
  'pdf',
  ...MEDIA_EXTENSIONS,
  ...DICOM_EXTENSIONS,
]);
export const WRITABLE_PRESENTATION_EXTENSIONS = new Set(['pptx']);
export const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'svg', 'webp', 'gif']);

export const MAX_IMAGE_FILE_IPC_BYTES = 64 * 1024 * 1024;
export const MAX_MEDIA_FILE_IPC_BYTES = 120 * 1024 * 1024;
export const MAX_DICOM_SINGLE_FILE_IPC_BYTES = 128 * 1024 * 1024;
export const MAX_GENERAL_IPC_FILE_BYTES = 250 * 1024 * 1024;

export function resolveMaxIpcFileBytes(extension: string): number {
  const ext = extension.trim().toLowerCase().replace(/^\./, '');
  if (IMAGE_EXTENSIONS.has(ext)) return MAX_IMAGE_FILE_IPC_BYTES;
  if (MEDIA_EXTENSIONS.has(ext)) return MAX_MEDIA_FILE_IPC_BYTES;
  if (DICOM_EXTENSIONS.has(ext)) return MAX_DICOM_SINGLE_FILE_IPC_BYTES;
  return MAX_GENERAL_IPC_FILE_BYTES;
}

export async function readFileWithinSizeLimit(
  filePath: string,
  maxBytes: number,
  deps?: {
    statFn?: (targetPath: string) => Promise<{ isFile(): boolean; size: number }>;
    readFileFn?: (targetPath: string) => Promise<Buffer>;
  }
): Promise<Buffer> {
  const statFn = deps?.statFn ?? ((p) => fs.promises.stat(p));
  const readFileFn = deps?.readFileFn ?? ((p) => fs.promises.readFile(p));
  const stat = await statFn(filePath);
  if (!stat.isFile()) {
    throw new FileCapabilityError('INVALID_PATH', `Target "${path.basename(filePath)}" is not a regular file.`);
  }
  if (!Number.isFinite(stat.size) || stat.size < 0 || stat.size > maxBytes) {
    throw new FileCapabilityError(
      'PERMISSION_DENIED',
      `File "${path.basename(filePath)}" (${stat.size} bytes) exceeds maximum allowed size (${maxBytes} bytes).`
    );
  }
  const buf = await readFileFn(filePath);
  if (buf.byteLength > maxBytes) {
    throw new FileCapabilityError(
      'PERMISSION_DENIED',
      `File "${path.basename(filePath)}" (${buf.byteLength} bytes) exceeds maximum allowed size (${maxBytes} bytes).`
    );
  }
  return buf;
}

const TOKEN_RE = /^sfcap_[0-9a-f]{64}$/;
const RECENT_ID_RE = /^sfrec_[0-9a-f]{32}$/;
const CONTROL_CHAR_RE = /[\x00-\x1f]/;
const ENCODED_TRAVERSAL_RE = /(%2e%2e|%2f|%5c|%00)/i;
const WIN32_DEVICE_PREFIX_RE = /^\\\\[.?](?:[\\/]|$)/;
const WIN32_DRIVE_ABS_RE = /^([a-zA-Z]):[\\/]/;
const WIN32_DRIVE_REL_RE = /^([a-zA-Z]):(?![\\/])/;
const WIN32_UNC_VALID_RE = /^\\\\([^\\/]+)\\([^\\/]+)(?:[\\/].*)?$/;
const MAX_PATH_LENGTH = 4096;
const MAX_RECENT_FILES = 12;

export interface CapabilityFsOps {
  existsSync(p: string): boolean;
  realpathSync(p: string): string;
  lstatSync(p: string): { isFile(): boolean; isDirectory(): boolean; isSymbolicLink(): boolean };
  statSync(p: string): { isFile(): boolean; isDirectory(): boolean; isSymbolicLink(): boolean; size?: number };
  readdirSync(p: string): string[];
}

const DEFAULT_FS_OPS: CapabilityFsOps = {
  existsSync: (p) => fs.existsSync(p),
  realpathSync: (p) => fs.realpathSync(p),
  lstatSync: (p) => fs.lstatSync(p),
  statSync: (p) => fs.statSync(p),
  readdirSync: (p) => fs.readdirSync(p),
};

function isWin32Like(targetPath: string, platform: NodeJS.Platform): boolean {
  return platform === 'win32' || WIN32_DRIVE_ABS_RE.test(targetPath) || targetPath.startsWith('\\\\');
}

function getPathApi(targetPath: string, platform: NodeJS.Platform) {
  return isWin32Like(targetPath, platform) ? path.win32 : path.posix;
}

function normalizeForComparison(targetPath: string, platform: NodeJS.Platform): string {
  const api = getPathApi(targetPath, platform);
  const normalized = api.normalize(targetPath);
  return isWin32Like(targetPath, platform) ? normalized.toLowerCase() : normalized;
}

export function sameCanonicalPath(a: string, b: string, platform: NodeJS.Platform = process.platform): boolean {
  return normalizeForComparison(a, platform) === normalizeForComparison(b, platform);
}

export function validateRawFilePath(rawPath: unknown): string {
  if (typeof rawPath !== 'string' || rawPath.trim().length === 0 || rawPath.length > MAX_PATH_LENGTH) {
    throw new FileCapabilityError('INVALID_PATH', 'File path must be a non-empty string within length limits.');
  }
  if (rawPath.includes('\0') || CONTROL_CHAR_RE.test(rawPath)) {
    throw new FileCapabilityError('INVALID_PATH', 'File path contains forbidden control or null characters.');
  }
  if (ENCODED_TRAVERSAL_RE.test(rawPath)) {
    throw new FileCapabilityError('INVALID_PATH', 'File path contains forbidden encoded traversal sequences.');
  }
  if (WIN32_DEVICE_PREFIX_RE.test(rawPath)) {
    throw new FileCapabilityError('INVALID_PATH', 'Windows device namespace paths are not permitted.');
  }
  if (WIN32_DRIVE_REL_RE.test(rawPath)) {
    throw new FileCapabilityError('INVALID_PATH', 'Drive-relative Windows paths are not permitted.');
  }
  if (rawPath.startsWith('\\\\') && !WIN32_UNC_VALID_RE.test(rawPath)) {
    throw new FileCapabilityError('INVALID_PATH', 'Malformed Windows UNC network path.');
  }

  const segments = rawPath.split(/[\\/]+/);
  for (const seg of segments) {
    if (seg === '..') {
      throw new FileCapabilityError('INVALID_PATH', 'Path traversal ("..") segments are not permitted.');
    }
  }
  return rawPath;
}

export function validateSingleSegmentName(rawName: unknown): string {
  if (typeof rawName !== 'string' || rawName.trim().length === 0 || rawName.length > 255) {
    throw new FileCapabilityError('INVALID_PATH', 'File name must be a valid single-segment name.');
  }
  if (
    rawName.includes('\0') ||
    CONTROL_CHAR_RE.test(rawName) ||
    ENCODED_TRAVERSAL_RE.test(rawName) ||
    rawName.includes('/') ||
    rawName.includes('\\') ||
    rawName.includes(':') ||
    rawName === '.' ||
    rawName === '..'
  ) {
    throw new FileCapabilityError('INVALID_PATH', `Rejected unsafe file name: "${rawName}".`);
  }
  return rawName;
}

export function sanitizeSuggestedFileName(rawName: unknown, fallback = 'presentation.pptx'): string {
  if (typeof rawName !== 'string') return fallback;
  const cleanedRaw = rawName.replace(/[\x00-\x1f]/g, '');
  const lastSeg = cleanedRaw.split(/[\\/]+/).filter(Boolean).pop() ?? '';
  const sanitized = lastSeg
    .replace(/\.\.+/g, '.')
    .replace(/[<>:"/\\|?*]/g, '_')
    .replace(/^[\s.]+|[\s.]+$/g, '')
    .slice(0, 200);
  if (!sanitized || sanitized === '.' || sanitized === '..') {
    return fallback;
  }
  return sanitized;
}

export function isPathInsideRoot(
  realRoot: string,
  realCandidate: string,
  platform: NodeJS.Platform = process.platform
): boolean {
  const api = getPathApi(realRoot, platform);
  const normRoot = normalizeForComparison(realRoot, platform);
  const normCandidate = normalizeForComparison(realCandidate, platform);
  const rel = api.relative(normRoot, normCandidate);
  return rel !== '' && !rel.startsWith('..') && !api.isAbsolute(rel);
}

export function resolvePathWithinRoot(
  rootDir: string,
  relativeName: string,
  options?: { mustExist?: boolean; fsOps?: CapabilityFsOps; platform?: NodeJS.Platform }
): string {
  const fsOps = options?.fsOps ?? DEFAULT_FS_OPS;
  const platform = options?.platform ?? process.platform;
  const safeName = validateSingleSegmentName(relativeName);
  const mustExist = options?.mustExist ?? true;

  if (!fsOps.existsSync(rootDir)) {
    throw new FileCapabilityError('OUTSIDE_ALLOWED_ROOT', 'Allowed root directory does not exist.');
  }
  const realRoot = fsOps.realpathSync(rootDir);
  const pathApi = getPathApi(realRoot, platform);
  const candidate = pathApi.join(realRoot, safeName);

  if (mustExist) {
    if (!fsOps.existsSync(candidate)) {
      throw new FileCapabilityError('NOT_FOUND', `File not found in allowed directory: "${safeName}".`);
    }
    const realCandidate = fsOps.realpathSync(candidate);
    if (!isPathInsideRoot(realRoot, realCandidate, platform)) {
      throw new FileCapabilityError(
        'SYMLINK_ESCAPE',
        `Rejected symlink or path escaping allowed directory: "${safeName}".`
      );
    }
    if (!fsOps.statSync(realCandidate).isFile()) {
      throw new FileCapabilityError('INVALID_PATH', `Target is not a regular file: "${safeName}".`);
    }
    return realCandidate;
  }

  const realParent = fsOps.realpathSync(pathApi.dirname(candidate));
  if (!sameCanonicalPath(realRoot, realParent, platform)) {
    throw new FileCapabilityError('SYMLINK_ESCAPE', 'Parent directory resolved outside allowed root.');
  }
  if (fsOps.existsSync(candidate)) {
    if (fsOps.lstatSync(candidate).isSymbolicLink()) {
      const realExisting = fsOps.realpathSync(candidate);
      if (!isPathInsideRoot(realRoot, realExisting, platform)) {
        throw new FileCapabilityError('SYMLINK_ESCAPE', 'Existing symlink target escapes allowed directory.');
      }
      throw new FileCapabilityError('SYMLINK_ESCAPE', 'Symlink target is not allowed for write operations.');
    }
    const realExisting = fsOps.realpathSync(candidate);
    if (!isPathInsideRoot(realRoot, realExisting, platform)) {
      throw new FileCapabilityError('OUTSIDE_ALLOWED_ROOT', 'Target resolves outside allowed root.');
    }
  }
  return candidate;
}

export interface IssueCapabilityOptions {
  filePath: string;
  ownerWindowId: number;
  permissions: FileCapabilityPermission[];
  scope: FileCapabilityScope;
  allowedExtensions?: Set<string>;
  allowedRoot?: string;
}

export interface AuthorizedCapability {
  token: string;
  canonicalPath: string;
  canonicalDir: string;
  fileName: string;
  extension: string;
  scope: FileCapabilityScope;
  ownerWindowId: number;
  canWrite: boolean;
}

interface InternalCapabilityRecord extends AuthorizedCapability {
  permissions: ReadonlySet<FileCapabilityPermission>;
  createdAt: number;
}

interface InternalRecentRecord {
  id: string;
  canonicalPath: string;
  title: string;
  openedAt: number;
  lastSlideIndex: number;
}

export interface SampleFileResolution {
  canonicalPath: string;
  fileName: string;
  extension: string;
}

export class FileCapabilityManager {
  private readonly fsOps: CapabilityFsOps;
  private readonly platform: NodeJS.Platform;
  private readonly maxRevokedHistory: number;
  private readonly activeTokens = new Map<string, InternalCapabilityRecord>();
  private readonly revokedTokens = new Set<string>();
  private readonly recentEntries: InternalRecentRecord[] = [];

  constructor(options?: {
    fsOps?: CapabilityFsOps;
    platform?: NodeJS.Platform;
    maxRevokedHistory?: number;
  }) {
    this.fsOps = options?.fsOps ?? DEFAULT_FS_OPS;
    this.platform = options?.platform ?? process.platform;
    this.maxRevokedHistory = options?.maxRevokedHistory ?? 4096;
  }

  private markRevoked(token: string): void {
    this.activeTokens.delete(token);
    if (this.revokedTokens.size >= this.maxRevokedHistory) {
      const oldest = this.revokedTokens.values().next().value;
      if (oldest !== undefined) this.revokedTokens.delete(oldest);
    }
    this.revokedTokens.add(token);
  }

  public issueCapability(opts: IssueCapabilityOptions): AuthorizedCapability {
    if (!Number.isInteger(opts.ownerWindowId) || opts.ownerWindowId <= 0) {
      throw new FileCapabilityError('WRONG_WINDOW', 'Capability must be bound to a valid BrowserWindow sender.');
    }

    const validatedPath = validateRawFilePath(opts.filePath);
    if (!this.fsOps.existsSync(validatedPath)) {
      throw new FileCapabilityError('NOT_FOUND', 'Target file does not exist.');
    }

    const canonicalPath = this.fsOps.realpathSync(validatedPath);
    if (opts.allowedRoot) {
      const realRoot = this.fsOps.realpathSync(opts.allowedRoot);
      if (!isPathInsideRoot(realRoot, canonicalPath, this.platform)) {
        const isSym = this.fsOps.lstatSync(validatedPath).isSymbolicLink();
        throw new FileCapabilityError(
          isSym ? 'SYMLINK_ESCAPE' : 'OUTSIDE_ALLOWED_ROOT',
          'File resolves outside the permitted directory.'
        );
      }
    }

    if (!this.fsOps.statSync(canonicalPath).isFile()) {
      throw new FileCapabilityError('INVALID_PATH', 'Authorized target must be a regular file.');
    }

    const pathApi = getPathApi(canonicalPath, this.platform);
    const fileName = pathApi.basename(canonicalPath);
    const extension = pathApi.extname(canonicalPath).replace('.', '').toLowerCase();

    if (opts.allowedExtensions && !opts.allowedExtensions.has(extension)) {
      throw new FileCapabilityError('UNSUPPORTED_EXTENSION', `Unsupported file extension: .${extension || '(none)'}`);
    }

    const permSet = new Set<FileCapabilityPermission>(opts.permissions);
    if (permSet.has('write') && (opts.scope === 'sample' || opts.scope === 'dialog-image')) {
      throw new FileCapabilityError('PERMISSION_DENIED', `Write capability cannot be granted for scope "${opts.scope}".`);
    }

    const token = `sfcap_${crypto.randomBytes(32).toString('hex')}`;
    const record: InternalCapabilityRecord = {
      token,
      canonicalPath,
      canonicalDir: pathApi.dirname(canonicalPath),
      fileName,
      extension,
      scope: opts.scope,
      ownerWindowId: opts.ownerWindowId,
      canWrite: permSet.has('write'),
      permissions: permSet,
      createdAt: Date.now(),
    };
    this.activeTokens.set(token, record);

    return {
      token: record.token,
      canonicalPath: record.canonicalPath,
      canonicalDir: record.canonicalDir,
      fileName: record.fileName,
      extension: record.extension,
      scope: record.scope,
      ownerWindowId: record.ownerWindowId,
      canWrite: record.canWrite,
    };
  }

  private lookupActiveRecord(
    token: unknown,
    senderWindowId: number,
    requiredPermission: FileCapabilityPermission
  ): InternalCapabilityRecord {
    if (typeof token !== 'string' || !TOKEN_RE.test(token)) {
      throw new FileCapabilityError('INVALID_TOKEN', 'Malformed or missing file capability token.');
    }
    if (this.revokedTokens.has(token)) {
      throw new FileCapabilityError('REVOKED_TOKEN', 'File capability token has been revoked.');
    }
    const record = this.activeTokens.get(token);
    if (!record) {
      throw new FileCapabilityError('INVALID_TOKEN', 'Unknown or expired file capability token.');
    }
    if (record.ownerWindowId !== senderWindowId) {
      throw new FileCapabilityError('WRONG_WINDOW', 'File capability belongs to a different window.');
    }
    if (!record.permissions.has(requiredPermission)) {
      throw new FileCapabilityError(
        'PERMISSION_DENIED',
        `Capability does not permit "${requiredPermission}" access.`
      );
    }
    return record;
  }

  public authorizeRead(token: unknown, senderWindowId: number): AuthorizedCapability {
    const record = this.lookupActiveRecord(token, senderWindowId, 'read');
    if (!this.fsOps.existsSync(record.canonicalPath)) {
      throw new FileCapabilityError('NOT_FOUND', 'Authorized file no longer exists on disk.');
    }
    if (this.fsOps.lstatSync(record.canonicalPath).isSymbolicLink()) {
      throw new FileCapabilityError('SYMLINK_ESCAPE', 'Authorized file was replaced with a symbolic link.');
    }
    const realCurrent = this.fsOps.realpathSync(record.canonicalPath);
    if (!sameCanonicalPath(realCurrent, record.canonicalPath, this.platform)) {
      throw new FileCapabilityError('SYMLINK_ESCAPE', 'Authorized path resolved to a different target.');
    }
    if (!this.fsOps.statSync(realCurrent).isFile()) {
      throw new FileCapabilityError('INVALID_PATH', 'Authorized target is no longer a regular file.');
    }
    return record;
  }

  public authorizeWrite(token: unknown, senderWindowId: number): AuthorizedCapability {
    const record = this.lookupActiveRecord(token, senderWindowId, 'write');
    if (record.scope === 'sample' || record.scope === 'dialog-image') {
      throw new FileCapabilityError('PERMISSION_DENIED', 'Read-only scope cannot be written.');
    }
    if (!this.fsOps.existsSync(record.canonicalDir)) {
      throw new FileCapabilityError('NOT_FOUND', 'Authorized destination directory does not exist.');
    }
    const realParent = this.fsOps.realpathSync(record.canonicalDir);
    if (!sameCanonicalPath(realParent, record.canonicalDir, this.platform)) {
      throw new FileCapabilityError('SYMLINK_ESCAPE', 'Authorized parent directory was swapped via symlink.');
    }
    if (this.fsOps.existsSync(record.canonicalPath)) {
      if (this.fsOps.lstatSync(record.canonicalPath).isSymbolicLink()) {
        throw new FileCapabilityError('SYMLINK_ESCAPE', 'Destination file was replaced with a symbolic link.');
      }
      const realCurrent = this.fsOps.realpathSync(record.canonicalPath);
      if (!sameCanonicalPath(realCurrent, record.canonicalPath, this.platform)) {
        throw new FileCapabilityError('SYMLINK_ESCAPE', 'Destination path resolved outside its authorized target.');
      }
      if (!this.fsOps.statSync(realCurrent).isFile()) {
        throw new FileCapabilityError('INVALID_PATH', 'Destination is not a regular file.');
      }
    }
    return record;
  }

  public revokeToken(token: unknown, senderWindowId?: number): boolean {
    if (typeof token !== 'string' || !TOKEN_RE.test(token)) {
      return false;
    }
    const record = this.activeTokens.get(token);
    if (!record) return false;
    if (senderWindowId !== undefined && record.ownerWindowId !== senderWindowId) {
      throw new FileCapabilityError('WRONG_WINDOW', 'Cannot revoke capability owned by another window.');
    }
    this.markRevoked(token);
    return true;
  }

  public revokeAllForWindow(ownerWindowId: number): number {
    let count = 0;
    for (const [token, record] of [...this.activeTokens.entries()]) {
      if (record.ownerWindowId === ownerWindowId) {
        this.markRevoked(token);
        count += 1;
      }
    }
    return count;
  }

  public getActiveTokenCount(): number {
    return this.activeTokens.size;
  }

  public seedTrustedRecentFiles(entries: RecentFileEntry[]): void {
    this.recentEntries.length = 0;
    const seenPaths = new Set<string>();
    for (const entry of entries) {
      if (!entry || typeof entry.filePath !== 'string') continue;
      try {
        const validated = validateRawFilePath(entry.filePath);
        const pathApi = getPathApi(validated, this.platform);
        const ext = pathApi.extname(validated).replace('.', '').toLowerCase();
        if (!PRESENTATION_EXTENSIONS.has(ext)) continue;

        const normKey = normalizeForComparison(validated, this.platform);
        if (seenPaths.has(normKey)) continue;
        seenPaths.add(normKey);

        const id =
          typeof entry.id === 'string' && RECENT_ID_RE.test(entry.id)
            ? entry.id
            : `sfrec_${crypto.randomBytes(16).toString('hex')}`;
        const title =
          typeof entry.title === 'string' && entry.title.trim().length > 0
            ? entry.title.trim().slice(0, 200)
            : pathApi.basename(validated).replace(/\.[^.]+$/, '');
        this.recentEntries.push({
          id,
          canonicalPath: validated,
          title,
          openedAt: typeof entry.openedAt === 'number' && Number.isFinite(entry.openedAt) ? entry.openedAt : Date.now(),
          lastSlideIndex:
            typeof entry.lastSlideIndex === 'number' && Number.isInteger(entry.lastSlideIndex) && entry.lastSlideIndex >= 0
              ? entry.lastSlideIndex
              : 0,
        });
        if (this.recentEntries.length >= MAX_RECENT_FILES) break;
      } catch {
        // Drop malformed or unsafe persisted recent entries
      }
    }
  }

  public registerTrustedRecentFile(filePath: string, title?: string, lastSlideIndex = 0): RecentFileEntry {
    const validated = validateRawFilePath(filePath);
    if (!this.fsOps.existsSync(validated)) {
      throw new FileCapabilityError('NOT_FOUND', 'Recent file does not exist.');
    }
    const canonicalPath = this.fsOps.realpathSync(validated);
    if (!this.fsOps.statSync(canonicalPath).isFile()) {
      throw new FileCapabilityError('INVALID_PATH', 'Recent target is not a regular file.');
    }
    const pathApi = getPathApi(canonicalPath, this.platform);
    const ext = pathApi.extname(canonicalPath).replace('.', '').toLowerCase();
    if (!PRESENTATION_EXTENSIONS.has(ext)) {
      throw new FileCapabilityError('UNSUPPORTED_EXTENSION', `Unsupported presentation format: .${ext}`);
    }

    const normKey = normalizeForComparison(canonicalPath, this.platform);
    const existingIdx = this.recentEntries.findIndex(
      (r) => normalizeForComparison(r.canonicalPath, this.platform) === normKey
    );
    const id =
      existingIdx >= 0
        ? this.recentEntries[existingIdx].id
        : `sfrec_${crypto.randomBytes(16).toString('hex')}`;
    if (existingIdx >= 0) {
      this.recentEntries.splice(existingIdx, 1);
    }

    const cleanTitle =
      typeof title === 'string' && title.trim().length > 0
        ? title.trim().slice(0, 200)
        : pathApi.basename(canonicalPath).replace(/\.[^.]+$/, '');

    const record: InternalRecentRecord = {
      id,
      canonicalPath,
      title: cleanTitle,
      openedAt: Date.now(),
      lastSlideIndex: Number.isInteger(lastSlideIndex) && lastSlideIndex >= 0 ? lastSlideIndex : 0,
    };
    this.recentEntries.unshift(record);
    if (this.recentEntries.length > MAX_RECENT_FILES) {
      this.recentEntries.length = MAX_RECENT_FILES;
    }

    return {
      id: record.id,
      filePath: record.canonicalPath,
      title: record.title,
      openedAt: record.openedAt,
      lastSlideIndex: record.lastSlideIndex,
    };
  }

  public resolveTrustedRecentFile(recentId: unknown): {
    id: string;
    canonicalPath: string;
    fileName: string;
    extension: string;
    title: string;
  } {
    if (typeof recentId !== 'string' || !RECENT_ID_RE.test(recentId)) {
      throw new FileCapabilityError('INVALID_TOKEN', 'Invalid or forged recent file identifier.');
    }
    const entry = this.recentEntries.find((r) => r.id === recentId);
    if (!entry) {
      throw new FileCapabilityError('INVALID_TOKEN', 'Recent file entry is not authorized.');
    }
    const validated = validateRawFilePath(entry.canonicalPath);
    if (!this.fsOps.existsSync(validated)) {
      throw new FileCapabilityError('NOT_FOUND', `Recent file no longer exists: ${entry.title}`);
    }
    const canonicalPath = this.fsOps.realpathSync(validated);
    if (!this.fsOps.statSync(canonicalPath).isFile()) {
      throw new FileCapabilityError('INVALID_PATH', 'Recent file target is not a regular file.');
    }
    const pathApi = getPathApi(canonicalPath, this.platform);
    const fileName = pathApi.basename(canonicalPath);
    const extension = pathApi.extname(canonicalPath).replace('.', '').toLowerCase();
    if (!PRESENTATION_EXTENSIONS.has(extension)) {
      throw new FileCapabilityError('UNSUPPORTED_EXTENSION', `Unsupported file extension: .${extension}`);
    }
    return {
      id: entry.id,
      canonicalPath,
      fileName,
      extension,
      title: entry.title,
    };
  }

  public getPersistedRecentFiles(): RecentFileEntry[] {
    return this.recentEntries.map((r) => ({
      id: r.id,
      filePath: r.canonicalPath,
      title: r.title,
      openedAt: r.openedAt,
      lastSlideIndex: r.lastSlideIndex,
    }));
  }

  public getSanitizedRecentFilesForRenderer(): RecentFileEntry[] {
    return this.recentEntries.map((r) => {
      const pathApi = getPathApi(r.canonicalPath, this.platform);
      return {
        id: r.id,
        filePath: pathApi.basename(r.canonicalPath),
        title: r.title,
        openedAt: r.openedAt,
        lastSlideIndex: r.lastSlideIndex,
      };
    });
  }

  public listSampleFiles(samplesRootDir: string): Array<{ name: string }> {
    if (!this.fsOps.existsSync(samplesRootDir)) return [];
    const realRoot = this.fsOps.realpathSync(samplesRootDir);
    const pathApi = getPathApi(realRoot, this.platform);
    const names = this.fsOps.readdirSync(realRoot);
    const results: Array<{ name: string }> = [];
    for (const name of names) {
      try {
        validateSingleSegmentName(name);
        if (!/\.(pptx|ppsx|pptm|pdf)$/i.test(name)) continue;
        const candidate = pathApi.join(realRoot, name);
        if (!this.fsOps.existsSync(candidate)) continue;
        const realCandidate = this.fsOps.realpathSync(candidate);
        if (!isPathInsideRoot(realRoot, realCandidate, this.platform)) continue;
        if (!this.fsOps.statSync(realCandidate).isFile()) continue;
        results.push({ name });
      } catch {
        // Ignore unsafe sample entries
      }
    }
    return results;
  }

  public resolveSampleFile(samplesRootDir: string, sampleName: unknown): SampleFileResolution {
    const safeName = validateSingleSegmentName(sampleName);
    const canonicalPath = resolvePathWithinRoot(samplesRootDir, safeName, {
      mustExist: true,
      fsOps: this.fsOps,
      platform: this.platform,
    });
    const pathApi = getPathApi(canonicalPath, this.platform);
    const extension = pathApi.extname(canonicalPath).replace('.', '').toLowerCase();
    if (!PRESENTATION_EXTENSIONS.has(extension)) {
      throw new FileCapabilityError('UNSUPPORTED_EXTENSION', `Unsupported sample file type: .${extension}`);
    }
    return {
      canonicalPath,
      fileName: pathApi.basename(canonicalPath),
      extension,
    };
  }
}

export interface CollectedDicomFile {
  canonicalPath: string;
  relativePath: string;
  sizeBytes: number;
}

export interface CollectedDicomDirectoryResult {
  realRoot: string;
  files: CollectedDicomFile[];
  rejectedOutsideRoot: string[];
  truncated: boolean;
  usedDicomDir: boolean;
  totalBytes: number;
}

function defaultReadHeadBytes(filePath: string): Uint8Array {
  const fd = fs.openSync(filePath, 'r');
  try {
    const buf = Buffer.alloc(132);
    const bytesRead = fs.readSync(fd, buf, 0, 132, 0);
    return new Uint8Array(buf.buffer, buf.byteOffset, bytesRead);
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Enumerates DICOM files inside a user-selected folder (supporting DICOMDIR index or
 * recursive directory walk up to depth 4, plus extensionless DICM magic detection).
 * Enforces realpath root containment on every directory and file to prevent symlink escapes.
 */
export function collectDicomFilesInDirectory(
  rootDir: string,
  opts?: {
    maxFiles?: number;
    maxTotalBytes?: number;
    fsOps?: CapabilityFsOps;
    readHeadBytes?: (p: string) => Uint8Array;
    readFileBytes?: (p: string) => Uint8Array;
    platform?: NodeJS.Platform;
  }
): CollectedDicomDirectoryResult {
  const validatedRoot = validateRawFilePath(rootDir);
  const fsOps = opts?.fsOps ?? DEFAULT_FS_OPS;
  const platform = opts?.platform ?? process.platform;
  const maxFiles = Math.max(1, opts?.maxFiles ?? 400);
  const maxTotalBytes = Math.max(1024, opts?.maxTotalBytes ?? 250 * 1024 * 1024);
  const readHeadBytes = opts?.readHeadBytes ?? defaultReadHeadBytes;
  const readFileBytes = opts?.readFileBytes ?? ((p: string) => fs.readFileSync(p));

  if (!fsOps.existsSync(validatedRoot)) {
    throw new FileCapabilityError('NOT_FOUND', 'Selected DICOM folder does not exist.');
  }
  const realRoot = fsOps.realpathSync(validatedRoot);
  if (!fsOps.statSync(realRoot).isDirectory()) {
    throw new FileCapabilityError('INVALID_PATH', 'Selected DICOM target is not a directory.');
  }

  const pathApi = getPathApi(realRoot, platform);
  const files: CollectedDicomFile[] = [];
  const rejectedOutsideRoot: string[] = [];
  const seenCanonical = new Set<string>();
  let totalBytes = 0;
  let truncated = false;
  let usedDicomDir = false;

  const tryAcceptFile = (candidatePath: string, relativePath: string): boolean => {
    if (files.length >= maxFiles || totalBytes >= maxTotalBytes) {
      truncated = true;
      return false;
    }
    if (!fsOps.existsSync(candidatePath)) return true;
    let realCandidate: string;
    try {
      realCandidate = fsOps.realpathSync(candidatePath);
    } catch {
      return true;
    }
    if (!isPathInsideRoot(realRoot, realCandidate, platform)) {
      rejectedOutsideRoot.push(candidatePath);
      return true;
    }
    const stat = fsOps.statSync(realCandidate);
    if (!stat.isFile()) return true;
    if (seenCanonical.has(realCandidate)) return true;

    const baseName = pathApi.basename(realCandidate);
    if (baseName.toUpperCase() === 'DICOMDIR') return true;
    const ext = pathApi.extname(baseName).replace('.', '').toLowerCase();
    let isDicom = DICOM_EXTENSIONS.has(ext);
    if (!isDicom && (ext === '' || ext.length > 5)) {
      try {
        isDicom = isDicomMagic(readHeadBytes(realCandidate));
      } catch {
        isDicom = false;
      }
    }
    if (!isDicom) return true;

    const sizeBytes =
      typeof stat.size === 'number' && Number.isFinite(stat.size) ? stat.size : 0;
    if (files.length >= maxFiles || totalBytes + sizeBytes > maxTotalBytes) {
      truncated = true;
      return false;
    }

    seenCanonical.add(realCandidate);
    totalBytes += sizeBytes;
    files.push({
      canonicalPath: realCandidate,
      relativePath,
      sizeBytes,
    });
    return true;
  };

  // Prefer DICOMDIR index when present directly inside realRoot
  for (const name of ['DICOMDIR', 'dicomdir']) {
    const dcmDirCandidate = pathApi.join(realRoot, name);
    if (!fsOps.existsSync(dcmDirCandidate)) continue;
    try {
      const realDcmDir = fsOps.realpathSync(dcmDirCandidate);
      if (!isPathInsideRoot(realRoot, realDcmDir, platform)) {
        rejectedOutsideRoot.push(dcmDirCandidate);
        continue;
      }
      if (!fsOps.statSync(realDcmDir).isFile()) continue;
      const refRelPaths = parseDicomDir(readFileBytes(realDcmDir));
      if (refRelPaths.length > 0) {
        usedDicomDir = true;
        for (const relPath of refRelPaths) {
          const joined = pathApi.join(realRoot, ...relPath.split('/'));
          if (!tryAcceptFile(joined, relPath)) break;
        }
        return {
          realRoot,
          files,
          rejectedOutsideRoot,
          truncated,
          usedDicomDir,
          totalBytes,
        };
      }
    } catch {
      // Fall back to directory walk if DICOMDIR is unreadable
    }
  }

  const visitedDirs = new Set<string>([normalizeForComparison(realRoot, platform)]);
  const walkDir = (dirPath: string, relPrefix: string, depth: number): boolean => {
    if (depth > 4) return true;
    const entries = [...fsOps.readdirSync(dirPath)].sort((a, b) => a.localeCompare(b));
    for (const entryName of entries) {
      if (entryName.startsWith('.')) continue;
      const childPath = pathApi.join(dirPath, entryName);
      const childRel = relPrefix ? `${relPrefix}/${entryName}` : entryName;
      let realChild: string;
      try {
        realChild = fsOps.realpathSync(childPath);
      } catch {
        continue;
      }
      if (!isPathInsideRoot(realRoot, realChild, platform)) {
        rejectedOutsideRoot.push(childPath);
        continue;
      }
      const stat = fsOps.statSync(realChild);
      if (stat.isDirectory()) {
        const normDir = normalizeForComparison(realChild, platform);
        if (visitedDirs.has(normDir)) continue;
        visitedDirs.add(normDir);
        if (!walkDir(realChild, childRel, depth + 1)) return false;
      } else if (stat.isFile()) {
        if (!tryAcceptFile(childPath, childRel)) return false;
      }
    }
    return true;
  };

  walkDir(realRoot, '', 0);
  return {
    realRoot,
    files,
    rejectedOutsideRoot,
    truncated,
    usedDicomDir,
    totalBytes,
  };
}
