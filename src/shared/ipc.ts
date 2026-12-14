import type { DicomWindowLevel } from './dicomModel';
import type { AnnotationItem, SlideFlowDocument } from './documentModel';
import type { MediaControlCommand, MediaPlaybackState } from './mediaPlayback';
import type { MultiPaneWorkspaceState } from './multiPane';
import type { ResourceProfileTier } from './resourcePolicy';
import type {
  DiagnosticExportResult,
  DiagnosticHeartbeatPayload,
  DiagnosticIncident,
  DiagnosticStatusSnapshot,
} from './diagnostics';

export type {
  DiagnosticExportResult,
  DiagnosticHeartbeatPayload,
  DiagnosticIncident,
  DiagnosticStatusSnapshot,
};

export interface AppInfoSnapshot {
  version: string;
  platform: string;
  arch: string;
  windowRole: 'studio' | 'audience';
  cpuCores: number;
  totalMemoryBytes: number;
  freeMemoryBytes: number;
  resourceProfileOverride: ResourceProfileTier | null;
  diagnosticsEnabled?: boolean;
}

export interface DisplayDescriptor {
  id: number;
  label: string;
  bounds: { x: number; y: number; width: number; height: number };
  workArea: { x: number; y: number; width: number; height: number };
  size: { width: number; height: number };
  scaleFactor: number;
  isPrimary: boolean;
  internal: boolean;
}

export type AudienceOutputState = 'normal' | 'black' | 'white' | 'frozen' | 'paused';

export type ControlAuthorityMode = 'shared' | 'operator-priority' | 'board-priority';
export type ControlSourceRole = 'operator' | 'board';

export type AnnotationDeltaOp =
  | { kind: 'add'; slideId: string; item: AnnotationItem; author: ControlSourceRole }
  | { kind: 'replace-slide'; slideId: string; items: AnnotationItem[]; author: ControlSourceRole }
  | { kind: 'remove-ids'; slideId: string; ids: string[]; author: ControlSourceRole }
  | { kind: 'clear-slide'; slideId: string; author: ControlSourceRole }
  | { kind: 'pin-toggle'; slideId: string; itemId: string; revealed: boolean; author: ControlSourceRole }
  | { kind: 'full-sync'; annotations: Record<string, AnnotationItem[]> };

export function applyAnnotationDeltaToMap(
  current: Record<string, AnnotationItem[]>,
  delta: AnnotationDeltaOp
): Record<string, AnnotationItem[]> {
  if (delta.kind === 'full-sync') {
    return structuredClone(delta.annotations ?? {});
  }
  const next = { ...current };
  const existing = next[delta.slideId] ? [...next[delta.slideId]] : [];
  if (delta.kind === 'add') {
    const idx = existing.findIndex((it) => it.id === delta.item.id);
    const cloned = structuredClone(delta.item);
    if (idx >= 0) {
      existing[idx] = cloned;
    } else {
      existing.push(cloned);
    }
    next[delta.slideId] = existing;
  } else if (delta.kind === 'replace-slide') {
    next[delta.slideId] = structuredClone(delta.items);
  } else if (delta.kind === 'remove-ids') {
    const idSet = new Set(delta.ids);
    next[delta.slideId] = existing.filter((it) => !idSet.has(it.id));
  } else if (delta.kind === 'clear-slide') {
    next[delta.slideId] = [];
  } else if (delta.kind === 'pin-toggle') {
    next[delta.slideId] = existing.map((it) =>
      it.id === delta.itemId && it.kind === 'pin' ? { ...it, revealed: delta.revealed } : it
    );
  }
  return next;
}

export interface RadiologyFilter {
  brightness: number; // 0.3..2.5, default 1
  contrast: number; // 0.3..3.0, default 1
  invert: boolean; // default false
  grayscale: boolean; // default false
}

export const DEFAULT_RADIOLOGY_FILTER: RadiologyFilter = {
  brightness: 1,
  contrast: 1,
  invert: false,
  grayscale: false,
};

export function buildRadiologyCssFilter(filter?: RadiologyFilter | null): string | undefined {
  if (!filter) return undefined;
  const parts: string[] = [];
  if (Math.abs(filter.brightness - 1) > 0.005) parts.push(`brightness(${filter.brightness})`);
  if (Math.abs(filter.contrast - 1) > 0.005) parts.push(`contrast(${filter.contrast})`);
  if (filter.grayscale) parts.push('grayscale(1)');
  if (filter.invert) parts.push('invert(1)');
  return parts.length > 0 ? parts.join(' ') : undefined;
}

export interface NormalizedAudienceViewport {
  centerSlideX: number;
  centerSlideY: number;
  relativeZoom: number; // presenterZoom / presenterFitZoom (1.0 = exact fit)
}

export interface CameraBookmark {
  slot: 1 | 2 | 3 | 4;
  label: string;
  viewport: NormalizedAudienceViewport;
  filter?: RadiologyFilter;
}

export interface WhiteboardState {
  active: boolean;
  theme: 'dark' | 'light';
  showGrid: boolean;
}

export interface SplitCompareState {
  active: boolean;
  compareSlideIndex: number;
  linkZoomPan: boolean;
  layout?: '1x2' | '2x2';
  compareDocId?: string | null;
  patientSpaceLock?: boolean;
  extraSlideIndices?: [number, number];
}

export interface LivePresenterState {
  isPresenting: boolean;
  documentId: string | null;
  currentSlideIndex: number;
  totalSlides: number;
  outputState: AudienceOutputState;
  showPointer: boolean;
  annotationsVisible?: boolean;
  whiteboard?: WhiteboardState;
  splitCompare?: SplitCompareState;
  multiPane?: MultiPaneWorkspaceState | null;
  mmPerPt?: number | null;
  pointerPaneId?: string | null;
  laserPoint: { x: number; y: number; active: boolean } | null;
  spotlightPoint: { x: number; y: number; radius: number; dimOpacity?: number; active: boolean } | null;
  magnifierPoint: { x: number; y: number; scale: number; radius: number; active: boolean } | null;
  audienceDisplayId: number | null;
  presenterDisplayId: number | null;
  interactiveDisplayIds?: number[];
  windowedAudience: boolean;
  mirrorMode: boolean;
  controlAuthority?: ControlAuthorityMode;
  audienceConnected: boolean;
  audienceViewport: { zoom: number; panX: number; panY: number };
  normalizedViewport?: NormalizedAudienceViewport | null;
  compareNormalizedViewport?: NormalizedAudienceViewport | null;
  radiologyFilter?: RadiologyFilter;
  dicomWindowLevel?: DicomWindowLevel | null;
  dicomPrivacyMask?: boolean;
  mediaStates?: Record<string, MediaPlaybackState>;
  elapsedSeconds: number;
  countdownSeconds: number;
  timerRunning: boolean;
  hasPendingEdits: boolean;
}

export interface AudienceMetrics {
  displayId: number;
  width: number;
  height: number;
}

export type AudienceInputPayload =
  | { type: 'annotation-add'; item: AnnotationItem; paneId?: string }
  | { type: 'annotation-erase'; slideId: string; pt: { x: number; y: number }; radiusPt: number; paneId?: string }
  | { type: 'annotation-replace-slide'; slideId: string; items: AnnotationItem[]; paneId?: string }
  | { type: 'annotation-undo'; paneId?: string; scopeKey?: string }
  | { type: 'annotation-redo'; paneId?: string; scopeKey?: string }
  | { type: 'annotation-clear'; slideId: string; paneId?: string }
  | { type: 'pin-toggle'; slideId: string; itemId: string; paneId?: string }
  | { type: 'viewport'; normalizedViewport: NormalizedAudienceViewport; paneId?: string }
  | { type: 'slide-nav'; delta: 1 | -1; paneId?: string }
  | { type: 'slide-jump'; index: number; paneId?: string }
  | { type: 'pane-focus'; paneId: string }
  | { type: 'pointer'; kind: 'laser' | 'spotlight' | 'magnifier'; pt: { x: number; y: number; active: boolean } | null; paneId?: string }
  | { type: 'radiology-filter'; filter: RadiologyFilter; paneId?: string }
  | { type: 'annotations-visible'; visible: boolean }
  | { type: 'whiteboard-toggle'; active?: boolean }
  | { type: 'split-toggle'; active?: boolean }
  | { type: 'pins-reveal-all'; revealed: boolean }
  | { type: 'media-command'; command: MediaControlCommand; paneId?: string }
  | { type: 'dicom-window-level'; windowLevel: DicomWindowLevel; paneId?: string }
  | { type: 'dicom-privacy'; maskPatientOverlay: boolean; paneId?: string };

export type AudienceInputEvent = AudienceInputPayload & {
  source?: ControlSourceRole;
  clientSeq?: number;
};

export interface DicomStudyFileEntry {
  fileName: string;
  sizeBytes: number;
}

export interface DicomAudienceSyncFileSpec {
  fileName: string;
  sizeBytes: number;
  sliceKeys: string[];
}

export interface DicomAudienceSyncDescriptor {
  docId: string;
  syncGeneration: number;
  studyToken: string;
  sourceKind: 'disk-backed' | 'studio-relay';
  expectedSliceCount: number;
  expectedFileCount: number;
  totalBytes: number;
  fileManifest: DicomAudienceSyncFileSpec[];
}

export type DicomAudienceSyncPhase = 'idle' | 'syncing' | 'ready' | 'incomplete' | 'error';

export interface DicomAudienceSyncStatus {
  docId: string | null;
  syncGeneration: number;
  phase: DicomAudienceSyncPhase;
  expectedSliceCount: number;
  expectedFileCount: number;
  verifiedFileCount: number;
  hydratedSliceCount: number;
  activeSliceReady: boolean;
  missingFiles: string[];
  errorMessage?: string;
}

export interface DicomReadStudyFileRequest {
  studyToken: string;
  fileName: string;
  syncGeneration?: number;
}

export interface DicomReadStudyFileResult {
  ok: boolean;
  fileName: string;
  bytes?: Uint8Array;
  code?:
    | 'STALE_SYNC_GENERATION'
    | 'UNAUTHORIZED'
    | 'NOT_FOUND'
    | 'SYMLINK_ESCAPE'
    | 'SOURCE_MODIFIED'
    | 'CANCELLED'
    | 'RELAY_FAILED'
    | 'LIMIT_EXCEEDED';
  message?: string;
}

export interface DicomVerifyStudyManifestRequest {
  studyToken: string;
  syncGeneration?: number;
}

export interface DicomVerifyStudyManifestResult {
  ok: boolean;
  expectedFileCount: number;
  verifiedFileCount: number;
  missingFiles: string[];
  totalBytes: number;
  code?: 'STALE_SYNC_GENERATION' | 'UNAUTHORIZED' | 'NOT_FOUND' | 'SOURCE_MODIFIED';
  message?: string;
}

export interface DicomRelayRegistrationRequest {
  docId: string;
  fileManifest: DicomStudyFileEntry[];
}

export interface DicomRelaySliceRequestPayload {
  requestId: string;
  docId: string;
  studyToken: string;
  syncGeneration: number;
  fileName: string;
}

export interface DicomRelaySliceResponsePayload {
  requestId: string;
  ok: boolean;
  bytes?: Uint8Array;
  code?: 'NOT_FOUND' | 'CANCELLED' | 'RELAY_FAILED';
  message?: string;
}

export interface DicomRelayManifestCheckRequestPayload {
  requestId: string;
  docId: string;
  studyToken: string;
  syncGeneration: number;
  fileNames: string[];
}

export interface DicomRelayManifestCheckResponsePayload {
  requestId: string;
  ok: boolean;
  verifiedFileCount: number;
  missingFiles: string[];
  message?: string;
}

export interface AudienceSyncPayload {
  document?: SlideFlowDocument | null;
  additionalDocuments?: Record<string, SlideFlowDocument>;
  additionalPdfBytesBase64?: Record<string, string>;
  additionalDicomSyncs?: Record<string, DicomAudienceSyncDescriptor>;
  annotations?: Record<string, AnnotationItem[]>;
  annotationDelta?: AnnotationDeltaOp;
  syncSeq?: number;
  viewportOwner?: ControlSourceRole;
  pdfBytesBase64?: string | null;
  dicomSync?: DicomAudienceSyncDescriptor | null;
  /** @deprecated Legacy inline buffer map kept only for internal unit test compatibility; production sync uses dicomSync */
  dicomSliceBuffers?: Record<string, string>;
  presenterState: LivePresenterState;
}

export interface FileOpenResult {
  filePath: string;
  fileToken?: string;
  dicomStudyToken?: string;
  canWrite?: boolean;
  recentId?: string;
  fileName: string;
  extension: string;
  base64: string;
  sizeBytes: number;
}

export interface SaveFileOptions {
  defaultPath?: string;
  base64: string;
  filters?: Array<{ name: string; extensions: string[] }>;
}

export interface SaveFileResult {
  fileToken: string;
  fileName: string;
  extension: string;
  canWrite: boolean;
  recentId?: string;
}

export interface SessionFileOpenResult {
  fileName: string;
  json: string;
  sizeBytes: number;
}

export interface DicomFolderFilePayload {
  fileName: string;
  base64: string;
  sizeBytes: number;
}

export interface DicomFolderOpenResult {
  folderName: string;
  studyToken?: string;
  fileManifest?: DicomStudyFileEntry[];
  files: DicomFolderFilePayload[];
  truncated: boolean;
  totalBytes: number;
  rejectedCount: number;
  usedDicomDir: boolean;
}

export interface SampleFileDescriptor {
  name: string;
}

export interface RecoveryEntry {
  docId: string;
  title: string;
  filePath?: string;
  sourceFileToken?: string;
  sourceStudyToken?: string;
  savedAt: number;
  documentJson: string;
  sessionJson?: string;
}

export type RecoveryReopenResult =
  | { ok: true; kind: 'file'; file: FileOpenResult }
  | { ok: true; kind: 'dicom-dir'; dicomFolder: DicomFolderOpenResult }
  | { ok: false; missing: boolean; message: string };

export interface DisplayPreferences {
  presenterDisplayId: number | null;
  audienceDisplayId: number | null;
  audienceDisplayIds?: number[];
  interactiveDisplayIds?: number[];
  windowedAudience: boolean;
  mirrorMode: boolean;
  controlAuthority?: ControlAuthorityMode;
}

export interface PresentationLaunchStrategy {
  kind: 'smartboard-standalone' | 'dual-presenter-audience';
  openAudienceWindow: boolean;
  reason: string;
}

/**
 * Prevents spawning a duplicate fullscreen Audience window over top of the teacher's Studio UI
 * when running on a single standalone display (e.g. interactive classroom Smart Board or solo laptop),
 * unless the user explicitly requested a windowed preview.
 */
export function resolvePresentationLaunchStrategy(
  displays: Pick<DisplayDescriptor, 'id'>[],
  prefs: Pick<DisplayPreferences, 'windowedAudience'>
): PresentationLaunchStrategy {
  if (displays.length <= 1 && !prefs.windowedAudience) {
    return {
      kind: 'smartboard-standalone',
      openAudienceWindow: false,
      reason: 'Single display active: using standalone Smart Board workspace without overlapping fullscreen Audience window',
    };
  }
  return {
    kind: 'dual-presenter-audience',
    openAudienceWindow: true,
    reason: displays.length > 1
      ? 'Multiple displays connected: launching Presenter Dashboard + dedicated Audience window(s)'
      : 'Windowed Audience preview requested',
  };
}

export type {
  InstallUpdateResult,
  UpdateChannel,
  UpdateDeliveryMode,
  UpdateProgressInfo,
  UpdateStateSnapshot,
  UpdateStatus,
} from './updater';
