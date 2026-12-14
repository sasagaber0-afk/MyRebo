import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type {
  AudienceInputEvent,
  AudienceMetrics,
  AudienceSyncPayload,
  DicomAudienceSyncDescriptor,
  DicomAudienceSyncStatus,
  DicomReadStudyFileRequest,
  DicomRelayManifestCheckResponsePayload,
  DicomRelayRegistrationRequest,
  DicomRelaySliceResponsePayload,
  DisplayPreferences,
  RecoveryEntry,
  SaveFileOptions,
} from '../../shared/ipc';
import { sanitizeMultiPaneWorkspaceState } from '../../shared/multiPane';
import { DICOM_STUDY_TOKEN_RE, MAX_DICOM_SINGLE_FILE_BYTES } from '../dicomStudyBroker';
import { sanitizeSuggestedFileName, validateSingleSegmentName } from './fileCapabilities';

export type IpcWindowRole = 'studio' | 'audience';
export type IpcRolePolicy = 'studio' | 'audience' | 'any-authorized';

export type IpcAuthorizationErrorCode =
  | 'DESTROYED_SENDER'
  | 'UNKNOWN_SENDER'
  | 'INVALID_FRAME'
  | 'INVALID_ORIGIN'
  | 'ROLE_DENIED'
  | 'INVALID_PAYLOAD';

export class IpcAuthorizationError extends Error {
  public readonly code: IpcAuthorizationErrorCode;

  constructor(code: IpcAuthorizationErrorCode, message: string) {
    super(message);
    this.name = 'IpcAuthorizationError';
    this.code = code;
  }
}

export interface IpcFrameLike {
  url: string;
  parent?: unknown | null;
}

export interface IpcWebContentsLike {
  id: number;
  isDestroyed(): boolean;
  mainFrame: IpcFrameLike | null | undefined;
}

export interface IpcBrowserWindowLike {
  id: number;
  isDestroyed(): boolean;
  webContents: IpcWebContentsLike;
}

export interface IpcEventLike {
  sender?: IpcWebContentsLike | null;
  senderFrame?: IpcFrameLike | null;
}

export const MAX_IPC_BINARY_BYTES = 250 * 1024 * 1024;
export const MAX_RECOVERY_JSON_BYTES = 24 * 1024 * 1024;
const DOC_ID_IPC_RE = /^[a-zA-Z0-9_-]{1,128}$/;

export const CHANNEL_ROLE_POLICIES: Record<string, IpcRolePolicy> = {
  'dialog:open-presentation': 'studio',
  'dialog:open-image': 'studio',
  'dialog:open-media': 'studio',
  'dialog:open-dicom-folder': 'studio',
  'file:open-session-dialog': 'studio',
  'dialog:save-file': 'studio',
  'dialog:confirm-overwrite': 'studio',
  'file:read-authorized': 'studio',
  'file:write-authorized': 'studio',
  'file:revoke-capability': 'studio',
  'file:open-recent': 'studio',
  'file:open-sample': 'studio',
  'samples:list': 'studio',
  'shell:open-external-safe': 'studio',
  'displays:list': 'studio',
  'displays:get-prefs': 'studio',
  'displays:set-prefs': 'studio',
  'audience:open': 'studio',
  'audience:close': 'studio',
  'audience:sync': 'studio',
  'settings:save': 'studio',
  'updater:get-state': 'studio',
  'updater:check': 'studio',
  'updater:download': 'studio',
  'updater:install': 'studio',
  'updater:dismiss': 'studio',
  'updater:open-release': 'studio',
  'updater:set-presentation-active': 'studio',
  'recovery:write': 'studio',
  'recovery:clear': 'studio',
  'recovery:list': 'studio',
  'recovery:clear-all': 'studio',
  'recovery:reopen-source': 'studio',
  'app:print': 'studio',
  'app:consume-pending-file': 'studio',
  'app:consume-pending-dicom-folder': 'studio',
  'window:toggle-fullscreen': 'studio',
  'window:get-fullscreen': 'studio',
  'dicom:read-study-file': 'any-authorized',
  'dicom:verify-study-manifest': 'any-authorized',
  'dicom:register-relay-study': 'studio',
  'dicom:release-study': 'studio',
  'dicom:relay-slice-response': 'studio',
  'dicom:relay-manifest-response': 'studio',
  'audience:ready': 'audience',
  'audience:metrics': 'audience',
  'audience:input': 'audience',
  'audience:dicom-sync-status': 'audience',
  'settings:load': 'any-authorized',
  'app:info': 'any-authorized',
  'diagnostics:get-status': 'studio',
  'diagnostics:heartbeat': 'any-authorized',
  'diagnostics:mark-incident': 'studio',
  'diagnostics:export-bundle': 'studio',
  'onboarding:download-demo-video': 'studio',
};

export interface RendererOriginOptions {
  devServerUrl?: string;
  distIndexPath: string;
}

function normalizeFilePathname(p: string): string {
  const decoded = decodeURIComponent(p);
  return process.platform === 'win32' ? decoded.toLowerCase() : decoded;
}

export function isAllowedRendererUrl(targetUrl: string, options: RendererOriginOptions): boolean {
  if (typeof targetUrl !== 'string' || targetUrl.length === 0 || targetUrl.length > 4096) {
    return false;
  }

  let parsed: URL;
  try {
    parsed = new URL(targetUrl);
  } catch {
    return false;
  }

  if (options.devServerUrl) {
    try {
      const devUrl = new URL(options.devServerUrl);
      if (parsed.origin === devUrl.origin && (parsed.protocol === 'http:' || parsed.protocol === 'https:')) {
        return true;
      }
    } catch {
      // Ignore invalid devServerUrl
    }
  }

  if (parsed.protocol === 'file:') {
    try {
      const expectedFileUrl = pathToFileURL(path.resolve(options.distIndexPath));
      if (normalizeFilePathname(parsed.pathname) === normalizeFilePathname(expectedFileUrl.pathname)) {
        return true;
      }
      // Also allow packaged ASAR resources path matching resolved dist/index.html suffix on Win/Mac
      const normalizedTarget = normalizeFilePathname(parsed.pathname).replace(/\\/g, '/');
      if (normalizedTarget.endsWith('/dist/index.html')) {
        const expectedNorm = normalizeFilePathname(expectedFileUrl.pathname).replace(/\\/g, '/');
        return normalizedTarget === expectedNorm;
      }
    } catch {
      return false;
    }
  }

  return false;
}

export function buildRendererCsp(devServerUrl?: string): string {
  if (devServerUrl) {
    let devOrigin = '';
    try {
      devOrigin = new URL(devServerUrl).origin;
    } catch {
      devOrigin = '';
    }
    const devToken = devOrigin ? ` ${devOrigin}` : '';
    return [
      `default-src 'self'${devToken}`,
      `script-src 'self' 'unsafe-inline'${devToken}`,
      `worker-src 'self' blob:${devToken}`,
      `style-src 'self' 'unsafe-inline'${devToken}`,
      `img-src 'self' data: blob:${devToken}`,
      `media-src 'self' blob: data:${devToken}`,
      `font-src 'self' data:${devToken}`,
      `connect-src 'self' data: blob: ws: wss:${devToken}`,
      `object-src 'none'`,
      `base-uri 'none'`,
      `frame-ancestors 'none'`,
      `form-action 'none'`,
    ].join('; ');
  }

  return [
    "default-src 'self'",
    "script-src 'self'",
    "worker-src 'self' blob:",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "media-src 'self' blob: data:",
    "font-src 'self' data:",
    "connect-src 'self' data: blob:",
    "object-src 'none'",
    "base-uri 'none'",
    "frame-ancestors 'none'",
    "form-action 'none'",
  ].join('; ');
}

export interface IpcAuthorizationContext {
  role: IpcWindowRole;
  windowId: number;
  webContentsId: number;
}

export class IpcAuthorizationGuard {
  constructor(private readonly deps: {
    getStudioWindow: () => IpcBrowserWindowLike | null | undefined;
    getAudienceWindows: () => Iterable<IpcBrowserWindowLike>;
    isAllowedUrl: (url: string) => boolean;
  }) {}

  public authorizeEvent(
    channel: string,
    event: IpcEventLike | null | undefined,
    overridePolicy?: IpcRolePolicy
  ): IpcAuthorizationContext {
    const sender = event?.sender;
    if (!sender) {
      throw new IpcAuthorizationError('UNKNOWN_SENDER', `Missing IPC sender for "${channel}".`);
    }
    if (sender.isDestroyed()) {
      throw new IpcAuthorizationError('DESTROYED_SENDER', `Rejected IPC from destroyed sender on "${channel}".`);
    }

    let matchedRole: IpcWindowRole | null = null;
    let matchedWin: IpcBrowserWindowLike | null = null;

    const studio = this.deps.getStudioWindow();
    if (studio && !studio.isDestroyed() && studio.webContents === sender) {
      matchedRole = 'studio';
      matchedWin = studio;
    } else {
      for (const audWin of this.deps.getAudienceWindows()) {
        if (!audWin.isDestroyed() && audWin.webContents === sender) {
          matchedRole = 'audience';
          matchedWin = audWin;
          break;
        }
      }
    }

    if (!matchedRole || !matchedWin) {
      throw new IpcAuthorizationError('UNKNOWN_SENDER', `Unauthorized window attempted IPC "${channel}".`);
    }

    const senderFrame = event?.senderFrame;
    const mainFrame = matchedWin.webContents.mainFrame;
    if (!senderFrame || !mainFrame || senderFrame !== mainFrame || senderFrame.parent) {
      throw new IpcAuthorizationError('INVALID_FRAME', `Rejected non-main-frame IPC on "${channel}".`);
    }

    if (!this.deps.isAllowedUrl(senderFrame.url)) {
      throw new IpcAuthorizationError(
        'INVALID_ORIGIN',
        `Rejected IPC from untrusted origin "${senderFrame.url}" on "${channel}".`
      );
    }

    const policy = overridePolicy ?? CHANNEL_ROLE_POLICIES[channel];
    if (!policy) {
      throw new IpcAuthorizationError('ROLE_DENIED', `IPC channel "${channel}" has no authorized policy.`);
    }
    if (policy !== 'any-authorized' && policy !== matchedRole) {
      throw new IpcAuthorizationError(
        'ROLE_DENIED',
        `Window role "${matchedRole}" is not permitted to invoke "${channel}".`
      );
    }

    return {
      role: matchedRole,
      windowId: matchedWin.id,
      webContentsId: sender.id,
    };
  }
}

export function assertValidBase64Payload(base64: unknown, maxBytes = MAX_IPC_BINARY_BYTES): Buffer {
  if (typeof base64 !== 'string' || base64.length === 0) {
    throw new IpcAuthorizationError('INVALID_PAYLOAD', 'Expected non-empty base64 file payload.');
  }
  const normalized = base64.trim();
  const estimatedBytes = Math.ceil((normalized.length * 3) / 4);
  if (estimatedBytes > maxBytes) {
    throw new IpcAuthorizationError('INVALID_PAYLOAD', 'Payload exceeds maximum allowed byte size.');
  }
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(normalized) || normalized.length % 4 !== 0) {
    throw new IpcAuthorizationError('INVALID_PAYLOAD', 'Malformed base64 payload.');
  }
  const buf = Buffer.from(normalized, 'base64');
  if (buf.byteLength > maxBytes) {
    throw new IpcAuthorizationError('INVALID_PAYLOAD', 'Decoded payload exceeds maximum allowed byte size.');
  }
  return buf;
}

export function assertValidSaveFileOptions(options: unknown): {
  defaultFileName: string;
  buffer: Buffer;
  filters: Array<{ name: string; extensions: string[] }>;
} {
  if (!options || typeof options !== 'object') {
    throw new IpcAuthorizationError('INVALID_PAYLOAD', 'Invalid saveFileDialog options.');
  }
  const raw = options as SaveFileOptions;
  const buffer = assertValidBase64Payload(raw.base64);
  const defaultFileName = sanitizeSuggestedFileName(raw.defaultPath, 'presentation.pptx');

  const safeFilters: Array<{ name: string; extensions: string[] }> = [];
  if (Array.isArray(raw.filters)) {
    for (const f of raw.filters.slice(0, 8)) {
      if (!f || typeof f !== 'object') continue;
      const name = typeof f.name === 'string' && f.name.trim() ? f.name.trim().slice(0, 80) : 'Files';
      const exts = Array.isArray(f.extensions)
        ? f.extensions
            .filter((e): e is string => typeof e === 'string' && /^[a-zA-Z0-9]{1,10}$/.test(e))
            .map((e) => e.toLowerCase())
        : [];
      if (exts.length > 0) {
        safeFilters.push({ name, extensions: exts });
      }
    }
  }
  if (safeFilters.length === 0) {
    safeFilters.push({ name: 'PowerPoint Presentation', extensions: ['pptx'] });
  }

  return { defaultFileName, buffer, filters: safeFilters };
}

export function assertValidDocId(docId: unknown): string {
  if (typeof docId !== 'string' || !DOC_ID_IPC_RE.test(docId)) {
    throw new IpcAuthorizationError('INVALID_PAYLOAD', 'Invalid recovery document identifier.');
  }
  return docId;
}

export function assertValidRecoveryEntry(entry: unknown): RecoveryEntry {
  if (!entry || typeof entry !== 'object') {
    throw new IpcAuthorizationError('INVALID_PAYLOAD', 'Invalid recovery snapshot payload.');
  }
  const raw = entry as RecoveryEntry;
  const docId = assertValidDocId(raw.docId);
  if (typeof raw.title !== 'string' || raw.title.length > 512) {
    throw new IpcAuthorizationError('INVALID_PAYLOAD', 'Invalid recovery entry title.');
  }
  if (typeof raw.savedAt !== 'number' || !Number.isFinite(raw.savedAt) || raw.savedAt < 0) {
    throw new IpcAuthorizationError('INVALID_PAYLOAD', 'Invalid recovery timestamp.');
  }
  if (
    typeof raw.documentJson !== 'string' ||
    raw.documentJson.length === 0 ||
    Buffer.byteLength(raw.documentJson, 'utf8') > MAX_RECOVERY_JSON_BYTES
  ) {
    throw new IpcAuthorizationError('INVALID_PAYLOAD', 'Invalid or oversized recovery document JSON.');
  }
  const safeFilePath =
    typeof raw.filePath === 'string' && raw.filePath.length > 0
      ? sanitizeSuggestedFileName(raw.filePath, '')
      : undefined;

  let safeSessionJson: string | undefined;
  if (raw.sessionJson !== undefined) {
    if (
      typeof raw.sessionJson !== 'string' ||
      raw.sessionJson.length === 0 ||
      Buffer.byteLength(raw.sessionJson, 'utf8') > MAX_RECOVERY_JSON_BYTES
    ) {
      throw new IpcAuthorizationError('INVALID_PAYLOAD', 'Invalid or oversized recovery session JSON.');
    }
    safeSessionJson = raw.sessionJson;
  }

  let safeSourceFileToken: string | undefined;
  if (typeof raw.sourceFileToken === 'string' && /^sfcap_[0-9a-f]{64}$/.test(raw.sourceFileToken)) {
    safeSourceFileToken = raw.sourceFileToken;
  }
  let safeSourceStudyToken: string | undefined;
  if (typeof raw.sourceStudyToken === 'string' && /^sfdcm_[0-9a-f]{48}$/.test(raw.sourceStudyToken)) {
    safeSourceStudyToken = raw.sourceStudyToken;
  }

  return {
    docId,
    title: raw.title.replace(/[\x00-\x1f]/g, '').slice(0, 300),
    ...(safeFilePath ? { filePath: safeFilePath } : {}),
    ...(safeSourceFileToken ? { sourceFileToken: safeSourceFileToken } : {}),
    ...(safeSourceStudyToken ? { sourceStudyToken: safeSourceStudyToken } : {}),
    savedAt: raw.savedAt,
    documentJson: raw.documentJson,
    ...(safeSessionJson ? { sessionJson: safeSessionJson } : {}),
  };
}

export function assertValidConfirmOverwriteArgs(fileName: unknown, reason: unknown): {
  fileName: string;
  reason: string;
} {
  if (typeof fileName !== 'string' || typeof reason !== 'string') {
    throw new IpcAuthorizationError('INVALID_PAYLOAD', 'Invalid confirmOverwriteOriginal arguments.');
  }
  return {
    fileName: sanitizeSuggestedFileName(fileName, 'presentation.pptx'),
    reason: reason.replace(/[\x00-\x1f]/g, ' ').slice(0, 1000),
  };
}

export function assertValidDisplayPreferencesPatch(prefs: unknown): Partial<DisplayPreferences> {
  if (!prefs || typeof prefs !== 'object' || Array.isArray(prefs)) {
    throw new IpcAuthorizationError('INVALID_PAYLOAD', 'Display preferences patch must be a plain object.');
  }
  const src = prefs as Partial<DisplayPreferences>;
  const out: Partial<DisplayPreferences> = {};
  if (src.presenterDisplayId === null || (typeof src.presenterDisplayId === 'number' && Number.isFinite(src.presenterDisplayId))) {
    out.presenterDisplayId = src.presenterDisplayId;
  }
  if (src.audienceDisplayId === null || (typeof src.audienceDisplayId === 'number' && Number.isFinite(src.audienceDisplayId))) {
    out.audienceDisplayId = src.audienceDisplayId;
  }
  if (Array.isArray(src.audienceDisplayIds)) {
    out.audienceDisplayIds = src.audienceDisplayIds
      .filter((n): n is number => typeof n === 'number' && Number.isFinite(n))
      .slice(0, 16);
  }
  if (Array.isArray(src.interactiveDisplayIds)) {
    out.interactiveDisplayIds = src.interactiveDisplayIds
      .filter((n): n is number => typeof n === 'number' && Number.isFinite(n))
      .slice(0, 16);
  }
  if (typeof src.windowedAudience === 'boolean') {
    out.windowedAudience = src.windowedAudience;
  }
  if (typeof src.mirrorMode === 'boolean') {
    out.mirrorMode = src.mirrorMode;
  }
  if (
    src.controlAuthority === 'shared' ||
    src.controlAuthority === 'operator-priority' ||
    src.controlAuthority === 'board-priority'
  ) {
    out.controlAuthority = src.controlAuthority;
  }
  return out;
}

const AUDIENCE_INPUT_TYPES = new Set([
  'annotation-add',
  'annotation-erase',
  'annotation-replace-slide',
  'annotation-undo',
  'annotation-redo',
  'annotation-clear',
  'pin-toggle',
  'viewport',
  'slide-nav',
  'slide-jump',
  'pane-focus',
  'pointer',
  'radiology-filter',
  'annotations-visible',
  'whiteboard-toggle',
  'split-toggle',
  'pins-reveal-all',
  'media-command',
  'dicom-window-level',
  'dicom-privacy',
]);

export function assertValidAudienceInput(ev: unknown): AudienceInputEvent {
  if (!ev || typeof ev !== 'object' || Array.isArray(ev)) {
    throw new IpcAuthorizationError('INVALID_PAYLOAD', 'Invalid audience input event.');
  }
  const raw = ev as { type?: unknown; paneId?: unknown };
  if (typeof raw.type !== 'string' || !AUDIENCE_INPUT_TYPES.has(raw.type)) {
    throw new IpcAuthorizationError('INVALID_PAYLOAD', 'Unsupported audience input event type.');
  }
  if (
    raw.type === 'pane-focus' &&
    (typeof raw.paneId !== 'string' || raw.paneId.length === 0 || raw.paneId.length > 64)
  ) {
    throw new IpcAuthorizationError('INVALID_PAYLOAD', 'Audience pane-focus requires a valid paneId.');
  }
  if (
    raw.paneId !== undefined &&
    (typeof raw.paneId !== 'string' || raw.paneId.length === 0 || raw.paneId.length > 64)
  ) {
    throw new IpcAuthorizationError('INVALID_PAYLOAD', 'Invalid audience paneId.');
  }
  return ev as AudienceInputEvent;
}

export function assertValidAudienceMetrics(metrics: unknown): AudienceMetrics {
  if (!metrics || typeof metrics !== 'object' || Array.isArray(metrics)) {
    throw new IpcAuthorizationError('INVALID_PAYLOAD', 'Invalid audience metrics payload.');
  }
  const raw = metrics as Partial<AudienceMetrics>;
  if (
    typeof raw.displayId !== 'number' ||
    !Number.isFinite(raw.displayId) ||
    typeof raw.width !== 'number' ||
    !Number.isFinite(raw.width) ||
    raw.width <= 0 ||
    typeof raw.height !== 'number' ||
    !Number.isFinite(raw.height) ||
    raw.height <= 0
  ) {
    throw new IpcAuthorizationError('INVALID_PAYLOAD', 'Audience metrics must contain valid displayId and dimensions.');
  }
  return {
    displayId: raw.displayId,
    width: Math.min(32768, Math.max(100, raw.width)),
    height: Math.min(32768, Math.max(100, raw.height)),
  };
}

const ANNOTATION_DELTA_KINDS = new Set([
  'add',
  'replace-slide',
  'remove-ids',
  'clear-slide',
  'pin-toggle',
  'full-sync',
]);

export function assertValidAudienceSyncPayload(payload: unknown): AudienceSyncPayload {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new IpcAuthorizationError('INVALID_PAYLOAD', 'Invalid audience sync payload.');
  }
  const raw = payload as Partial<AudienceSyncPayload>;
  if (!raw.presenterState || typeof raw.presenterState !== 'object') {
    throw new IpcAuthorizationError('INVALID_PAYLOAD', 'Audience sync payload missing presenterState.');
  }
  if (raw.annotationDelta !== undefined) {
    const d = raw.annotationDelta as Record<string, unknown>;
    if (!d || typeof d !== 'object' || Array.isArray(d) || typeof d.kind !== 'string' || !ANNOTATION_DELTA_KINDS.has(d.kind)) {
      throw new IpcAuthorizationError('INVALID_PAYLOAD', 'Invalid audience sync annotationDelta.');
    }
    if (d.kind !== 'full-sync' && typeof d.slideId !== 'string') {
      throw new IpcAuthorizationError('INVALID_PAYLOAD', 'Audience sync annotationDelta missing slideId.');
    }
    if (d.kind === 'add' && (!d.item || typeof d.item !== 'object')) {
      throw new IpcAuthorizationError('INVALID_PAYLOAD', 'Audience sync add delta missing item.');
    }
    if (d.kind === 'replace-slide' && !Array.isArray(d.items)) {
      throw new IpcAuthorizationError('INVALID_PAYLOAD', 'Audience sync replace-slide delta missing items.');
    }
    if (d.kind === 'remove-ids' && !Array.isArray(d.ids)) {
      throw new IpcAuthorizationError('INVALID_PAYLOAD', 'Audience sync remove-ids delta missing ids.');
    }
    if (d.kind === 'pin-toggle' && (typeof d.itemId !== 'string' || typeof d.revealed !== 'boolean')) {
      throw new IpcAuthorizationError('INVALID_PAYLOAD', 'Audience sync pin-toggle delta invalid.');
    }
    if (d.kind === 'full-sync' && (!d.annotations || typeof d.annotations !== 'object' || Array.isArray(d.annotations))) {
      throw new IpcAuthorizationError('INVALID_PAYLOAD', 'Audience sync full-sync delta invalid.');
    }
  }
  if (raw.dicomSync !== undefined && raw.dicomSync !== null) {
    assertValidDicomAudienceSyncDescriptor(raw.dicomSync);
  }
  if (raw.additionalDicomSyncs !== undefined) {
    if (
      !raw.additionalDicomSyncs ||
      typeof raw.additionalDicomSyncs !== 'object' ||
      Array.isArray(raw.additionalDicomSyncs)
    ) {
      throw new IpcAuthorizationError('INVALID_PAYLOAD', 'Invalid audience sync additionalDicomSyncs.');
    }
    for (const desc of Object.values(raw.additionalDicomSyncs)) {
      assertValidDicomAudienceSyncDescriptor(desc);
    }
  }
  const rawMp = (raw.presenterState as { multiPane?: unknown }).multiPane;
  if (rawMp !== undefined && rawMp !== null) {
    if (!sanitizeMultiPaneWorkspaceState(rawMp)) {
      throw new IpcAuthorizationError('INVALID_PAYLOAD', 'Invalid presenterState.multiPane.');
    }
  }
  return payload as AudienceSyncPayload;
}

function assertValidRelativeDicomFileName(fileName: unknown): string {
  if (typeof fileName !== 'string' || fileName.length === 0 || fileName.length > 512) {
    throw new IpcAuthorizationError('INVALID_PAYLOAD', 'DICOM study file name must be a non-empty string.');
  }
  if (/[\x00-\x1f]/.test(fileName) || /^[a-zA-Z]:/.test(fileName) || fileName.startsWith('/') || fileName.startsWith('\\')) {
    throw new IpcAuthorizationError('INVALID_PAYLOAD', 'DICOM study file name contains forbidden path prefix.');
  }
  const normalized = fileName.replace(/\\/g, '/');
  if (normalized.split('/').some((seg) => seg === '..')) {
    throw new IpcAuthorizationError('INVALID_PAYLOAD', 'DICOM study file name cannot traverse parent directories.');
  }
  return fileName;
}

export function assertValidDicomStudyToken(token: unknown): string {
  if (typeof token !== 'string' || !DICOM_STUDY_TOKEN_RE.test(token)) {
    throw new IpcAuthorizationError('INVALID_PAYLOAD', 'Malformed DICOM study token.');
  }
  return token;
}

export function assertValidDicomStudyFileRequest(req: unknown): DicomReadStudyFileRequest {
  if (!req || typeof req !== 'object' || Array.isArray(req)) {
    throw new IpcAuthorizationError('INVALID_PAYLOAD', 'Invalid DICOM study file request.');
  }
  const raw = req as Partial<DicomReadStudyFileRequest>;
  const studyToken = assertValidDicomStudyToken(raw.studyToken);
  const fileName = assertValidRelativeDicomFileName(raw.fileName);
  let syncGeneration: number | undefined;
  if (raw.syncGeneration !== undefined) {
    if (typeof raw.syncGeneration !== 'number' || !Number.isInteger(raw.syncGeneration) || raw.syncGeneration < 0) {
      throw new IpcAuthorizationError('INVALID_PAYLOAD', 'Invalid DICOM syncGeneration.');
    }
    syncGeneration = raw.syncGeneration;
  }
  return { studyToken, fileName, ...(syncGeneration !== undefined ? { syncGeneration } : {}) };
}

export function assertValidDicomAudienceSyncDescriptor(desc: unknown): DicomAudienceSyncDescriptor {
  if (!desc || typeof desc !== 'object' || Array.isArray(desc)) {
    throw new IpcAuthorizationError('INVALID_PAYLOAD', 'Invalid DICOM Audience sync descriptor.');
  }
  const raw = desc as Partial<DicomAudienceSyncDescriptor>;
  const docId = assertValidDocId(raw.docId);
  const studyToken = assertValidDicomStudyToken(raw.studyToken);
  if (typeof raw.syncGeneration !== 'number' || !Number.isInteger(raw.syncGeneration) || raw.syncGeneration < 0) {
    throw new IpcAuthorizationError('INVALID_PAYLOAD', 'Invalid DICOM Audience syncGeneration.');
  }
  if (raw.sourceKind !== 'disk-backed' && raw.sourceKind !== 'studio-relay') {
    throw new IpcAuthorizationError('INVALID_PAYLOAD', 'Invalid DICOM Audience sourceKind.');
  }
  if (
    typeof raw.expectedSliceCount !== 'number' ||
    !Number.isInteger(raw.expectedSliceCount) ||
    raw.expectedSliceCount <= 0 ||
    raw.expectedSliceCount > 16384 ||
    typeof raw.expectedFileCount !== 'number' ||
    !Number.isInteger(raw.expectedFileCount) ||
    raw.expectedFileCount <= 0 ||
    raw.expectedFileCount > 4096 ||
    !Array.isArray(raw.fileManifest) ||
    raw.fileManifest.length > 4096
  ) {
    throw new IpcAuthorizationError('INVALID_PAYLOAD', 'Invalid DICOM Audience manifest dimensions.');
  }
  for (const item of raw.fileManifest) {
    if (!item || typeof item !== 'object') {
      throw new IpcAuthorizationError('INVALID_PAYLOAD', 'Invalid DICOM manifest file entry.');
    }
    assertValidRelativeDicomFileName((item as { fileName?: unknown }).fileName);
  }
  return {
    ...(raw as DicomAudienceSyncDescriptor),
    docId,
    studyToken,
  };
}

export function assertValidDicomRelayRegistration(req: unknown): DicomRelayRegistrationRequest {
  if (!req || typeof req !== 'object' || Array.isArray(req)) {
    throw new IpcAuthorizationError('INVALID_PAYLOAD', 'Invalid DICOM relay registration request.');
  }
  const raw = req as Partial<DicomRelayRegistrationRequest>;
  const docId = assertValidDocId(raw.docId);
  if (!Array.isArray(raw.fileManifest) || raw.fileManifest.length === 0 || raw.fileManifest.length > 4096) {
    throw new IpcAuthorizationError('INVALID_PAYLOAD', 'Invalid DICOM relay manifest.');
  }
  const cleanManifest = raw.fileManifest.map((entry) => {
    if (!entry || typeof entry !== 'object') {
      throw new IpcAuthorizationError('INVALID_PAYLOAD', 'Invalid DICOM relay manifest entry.');
    }
    const fileName = assertValidRelativeDicomFileName(entry.fileName);
    const sizeBytes =
      typeof entry.sizeBytes === 'number' && Number.isFinite(entry.sizeBytes) && entry.sizeBytes >= 0
        ? entry.sizeBytes
        : 0;
    return { fileName, sizeBytes };
  });
  return { docId, fileManifest: cleanManifest };
}

export function assertValidDicomRelayResponse(res: unknown): DicomRelaySliceResponsePayload {
  if (!res || typeof res !== 'object' || Array.isArray(res)) {
    throw new IpcAuthorizationError('INVALID_PAYLOAD', 'Invalid DICOM relay response.');
  }
  const raw = res as Partial<DicomRelaySliceResponsePayload>;
  if (typeof raw.requestId !== 'string' || raw.requestId.length === 0 || raw.requestId.length > 128) {
    throw new IpcAuthorizationError('INVALID_PAYLOAD', 'Invalid DICOM relay requestId.');
  }
  let normalizedBytes: Uint8Array | undefined;
  if (raw.bytes !== undefined) {
    const candidateBytes: unknown = raw.bytes;
    if (ArrayBuffer.isView(candidateBytes)) {
      normalizedBytes = new Uint8Array(
        candidateBytes.buffer,
        candidateBytes.byteOffset,
        candidateBytes.byteLength
      );
    } else if (candidateBytes instanceof ArrayBuffer) {
      normalizedBytes = new Uint8Array(candidateBytes);
    } else {
      throw new IpcAuthorizationError('INVALID_PAYLOAD', 'DICOM relay bytes must be a Uint8Array.');
    }
    if (normalizedBytes.byteLength > MAX_DICOM_SINGLE_FILE_BYTES) {
      throw new IpcAuthorizationError('INVALID_PAYLOAD', 'DICOM relay response exceeds single-file limit.');
    }
  }
  return {
    requestId: raw.requestId,
    ok: raw.ok === true,
    ...(normalizedBytes !== undefined ? { bytes: normalizedBytes } : {}),
    ...(typeof raw.code === 'string' ? { code: raw.code } : {}),
    ...(typeof raw.message === 'string' ? { message: raw.message.slice(0, 500) } : {}),
  };
}

export function assertValidDicomRelayManifestResponse(res: unknown): DicomRelayManifestCheckResponsePayload {
  if (!res || typeof res !== 'object' || Array.isArray(res)) {
    throw new IpcAuthorizationError('INVALID_PAYLOAD', 'Invalid DICOM relay manifest response.');
  }
  const raw = res as Partial<DicomRelayManifestCheckResponsePayload>;
  if (typeof raw.requestId !== 'string' || raw.requestId.length === 0 || raw.requestId.length > 128) {
    throw new IpcAuthorizationError('INVALID_PAYLOAD', 'Invalid DICOM relay manifest requestId.');
  }
  const missingFiles = Array.isArray(raw.missingFiles)
    ? raw.missingFiles.filter((f): f is string => typeof f === 'string').slice(0, 4096)
    : [];
  const verifiedFileCount =
    typeof raw.verifiedFileCount === 'number' && Number.isInteger(raw.verifiedFileCount) && raw.verifiedFileCount >= 0
      ? raw.verifiedFileCount
      : 0;
  return {
    requestId: raw.requestId,
    ok: raw.ok === true,
    verifiedFileCount,
    missingFiles,
    ...(typeof raw.message === 'string' ? { message: raw.message.slice(0, 500) } : {}),
  };
}

const VALID_SYNC_PHASES = new Set(['idle', 'syncing', 'ready', 'incomplete', 'error']);

export function assertValidDicomSyncStatus(status: unknown): DicomAudienceSyncStatus {
  if (!status || typeof status !== 'object' || Array.isArray(status)) {
    throw new IpcAuthorizationError('INVALID_PAYLOAD', 'Invalid DICOM Audience sync status.');
  }
  const raw = status as Partial<DicomAudienceSyncStatus>;
  const docId = raw.docId === null ? null : assertValidDocId(raw.docId);
  if (typeof raw.syncGeneration !== 'number' || !Number.isInteger(raw.syncGeneration) || raw.syncGeneration < 0) {
    throw new IpcAuthorizationError('INVALID_PAYLOAD', 'Invalid DICOM status syncGeneration.');
  }
  if (typeof raw.phase !== 'string' || !VALID_SYNC_PHASES.has(raw.phase)) {
    throw new IpcAuthorizationError('INVALID_PAYLOAD', 'Invalid DICOM status phase.');
  }
  return {
    docId,
    syncGeneration: raw.syncGeneration,
    phase: raw.phase as DicomAudienceSyncStatus['phase'],
    expectedSliceCount: typeof raw.expectedSliceCount === 'number' ? raw.expectedSliceCount : 0,
    expectedFileCount: typeof raw.expectedFileCount === 'number' ? raw.expectedFileCount : 0,
    verifiedFileCount: typeof raw.verifiedFileCount === 'number' ? raw.verifiedFileCount : 0,
    hydratedSliceCount: typeof raw.hydratedSliceCount === 'number' ? raw.hydratedSliceCount : 0,
    activeSliceReady: raw.activeSliceReady === true,
    missingFiles: Array.isArray(raw.missingFiles)
      ? raw.missingFiles.filter((f): f is string => typeof f === 'string').slice(0, 256)
      : [],
    ...(typeof raw.errorMessage === 'string' ? { errorMessage: raw.errorMessage.slice(0, 500) } : {}),
  };
}

export function assertValidSampleName(name: unknown): string {
  try {
    return validateSingleSegmentName(name);
  } catch (err) {
    throw new IpcAuthorizationError(
      'INVALID_PAYLOAD',
      err instanceof Error ? err.message : 'Invalid sample file name.'
    );
  }
}

export function assertValidDiagnosticHeartbeat(
  payload: unknown
): import('../../shared/diagnostics').DiagnosticHeartbeatPayload {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new IpcAuthorizationError('INVALID_PAYLOAD', 'Invalid diagnostic heartbeat payload.');
  }
  const raw = payload as Record<string, unknown>;
  if (raw.windowRole !== 'studio' && raw.windowRole !== 'audience') {
    throw new IpcAuthorizationError('INVALID_PAYLOAD', 'Invalid diagnostic heartbeat windowRole.');
  }
  const reqNum = (name: string, v: unknown, max = 1e12): number => {
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) {
      throw new IpcAuthorizationError('INVALID_PAYLOAD', `Invalid diagnostic heartbeat field "${name}".`);
    }
    return Math.min(max, v);
  };
  const optNum = (name: string, v: unknown, max = 1e12): number | undefined => {
    if (v === undefined) return undefined;
    return reqNum(name, v, max);
  };
  const lastSlideNavLatencyMs = optNum('lastSlideNavLatencyMs', raw.lastSlideNavLatencyMs, 600000);
  const slideCount = optNum('slideCount', raw.slideCount, 100000);
  const activeSlideIndex = optNum('activeSlideIndex', raw.activeSlideIndex, 100000);
  const dicomStoreBytes = optNum('dicomStoreBytes', raw.dicomStoreBytes);
  const dicomRawBytes = optNum('dicomRawBytes', raw.dicomRawBytes);
  const workerQueued = optNum('workerQueued', raw.workerQueued, 100000);
  const workerActive = optNum('workerActive', raw.workerActive, 1000);
  const thumbnailQueueDepth = optNum('thumbnailQueueDepth', raw.thumbnailQueueDepth, 100000);
  if (
    raw.activeFormat !== undefined &&
    raw.activeFormat !== null &&
    typeof raw.activeFormat !== 'string'
  ) {
    throw new IpcAuthorizationError('INVALID_PAYLOAD', 'Invalid diagnostic heartbeat activeFormat.');
  }
  return {
    windowRole: raw.windowRole,
    sentAtMs: reqNum('sentAtMs', raw.sentAtMs, Number.MAX_SAFE_INTEGER),
    rafP95Ms: reqNum('rafP95Ms', raw.rafP95Ms, 600000),
    rafMaxMs: reqNum('rafMaxMs', raw.rafMaxMs, 600000),
    longTaskCount50Ms: reqNum('longTaskCount50Ms', raw.longTaskCount50Ms, 100000),
    longTaskCount250Ms: reqNum('longTaskCount250Ms', raw.longTaskCount250Ms, 100000),
    longTaskCount1000Ms: reqNum('longTaskCount1000Ms', raw.longTaskCount1000Ms, 100000),
    pointerEventCount: reqNum('pointerEventCount', raw.pointerEventCount, 1000000),
    lastAutosaveMs: reqNum('lastAutosaveMs', raw.lastAutosaveMs, 600000),
    ...(lastSlideNavLatencyMs !== undefined ? { lastSlideNavLatencyMs } : {}),
    ...(raw.activeFormat !== undefined
      ? { activeFormat: typeof raw.activeFormat === 'string' ? raw.activeFormat.slice(0, 32) : null }
      : {}),
    ...(slideCount !== undefined ? { slideCount } : {}),
    ...(activeSlideIndex !== undefined ? { activeSlideIndex } : {}),
    ...(dicomStoreBytes !== undefined ? { dicomStoreBytes } : {}),
    ...(dicomRawBytes !== undefined ? { dicomRawBytes } : {}),
    ...(workerQueued !== undefined ? { workerQueued } : {}),
    ...(workerActive !== undefined ? { workerActive } : {}),
    ...(thumbnailQueueDepth !== undefined ? { thumbnailQueueDepth } : {}),
  };
}
