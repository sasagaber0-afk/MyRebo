import { contextBridge, ipcRenderer } from 'electron';
import type {
  AppInfoSnapshot,
  AudienceInputEvent,
  AudienceMetrics,
  AudienceSyncPayload,
  DiagnosticExportResult,
  DiagnosticHeartbeatPayload,
  DiagnosticIncident,
  DiagnosticStatusSnapshot,
  DicomAudienceSyncStatus,
  DicomFolderOpenResult,
  DicomReadStudyFileRequest,
  DicomReadStudyFileResult,
  DicomRelayManifestCheckRequestPayload,
  DicomRelayManifestCheckResponsePayload,
  DicomRelayRegistrationRequest,
  DicomRelaySliceRequestPayload,
  DicomRelaySliceResponsePayload,
  DicomVerifyStudyManifestRequest,
  DicomVerifyStudyManifestResult,
  DisplayDescriptor,
  DisplayPreferences,
  FileOpenResult,
  InstallUpdateResult,
  RecoveryEntry,
  RecoveryReopenResult,
  SampleFileDescriptor,
  SaveFileOptions,
  SaveFileResult,
  SessionFileOpenResult,
  UpdateStateSnapshot,
} from '../shared/ipc';
import type { AppSettings } from '../shared/settings';

export interface SlideFlowBridge {
  openPresentationDialog: () => Promise<FileOpenResult | null>;
  openImageDialog: () => Promise<FileOpenResult | null>;
  openMediaDialog: () => Promise<FileOpenResult | null>;
  openDicomFolderDialog: () => Promise<DicomFolderOpenResult | null>;
  openSessionDialog: () => Promise<SessionFileOpenResult | null>;
  readDicomStudyFile: (req: DicomReadStudyFileRequest) => Promise<DicomReadStudyFileResult>;
  verifyDicomStudyManifest: (req: DicomVerifyStudyManifestRequest) => Promise<DicomVerifyStudyManifestResult>;
  registerDicomRelayStudy: (req: DicomRelayRegistrationRequest) => Promise<string>;
  releaseDicomStudy: (studyToken: string) => Promise<boolean>;
  onDicomRelaySliceRequest: (cb: (req: DicomRelaySliceRequestPayload) => void) => () => void;
  sendDicomRelaySliceResponse: (res: DicomRelaySliceResponsePayload) => void;
  onDicomRelayManifestRequest: (cb: (req: DicomRelayManifestCheckRequestPayload) => void) => () => void;
  sendDicomRelayManifestResponse: (res: DicomRelayManifestCheckResponsePayload) => void;
  sendAudienceDicomSyncStatus: (status: DicomAudienceSyncStatus) => void;
  onAudienceDicomSyncStatus: (cb: (status: DicomAudienceSyncStatus) => void) => () => void;
  onOpenDicomFolderRequest: (cb: (folder: DicomFolderOpenResult) => void) => () => void;
  consumePendingDicomFolder: () => Promise<DicomFolderOpenResult | null>;
  readAuthorizedFile: (fileToken: string) => Promise<FileOpenResult>;
  saveFileDialog: (options: SaveFileOptions) => Promise<SaveFileResult | null>;
  writeAuthorizedFile: (fileToken: string, base64: string) => Promise<boolean>;
  revokeFileCapability: (fileToken: string) => Promise<boolean>;
  openRecentFile: (recentId: string) => Promise<FileOpenResult>;
  openSampleFile: (sampleName: string) => Promise<FileOpenResult>;
  confirmOverwriteOriginal: (fileName: string, reason: string) => Promise<'save-copy' | 'overwrite' | 'cancel'>;
  openExternalSafe: (url: string) => Promise<boolean>;
  listSampleFiles: () => Promise<SampleFileDescriptor[]>;
  getDisplays: () => Promise<DisplayDescriptor[]>;
  getDisplayPreferences: () => Promise<DisplayPreferences>;
  setDisplayPreferences: (prefs: Partial<DisplayPreferences>) => Promise<DisplayPreferences>;
  onDisplaysChanged: (cb: (displays: DisplayDescriptor[], reason: string) => void) => () => void;
  openAudienceWindow: (windowed: boolean) => Promise<{ ok: boolean; display: DisplayDescriptor; displays?: DisplayDescriptor[] }>;
  closeAudienceWindow: () => Promise<void>;
  syncAudienceState: (payload: AudienceSyncPayload) => void;
  onAudienceSync: (cb: (payload: AudienceSyncPayload) => void) => () => void;
  onAudienceClosed: (cb: () => void) => () => void;
  sendAudienceMetrics: (metrics: AudienceMetrics) => void;
  onAudienceMetrics: (cb: (metrics: AudienceMetrics) => void) => () => void;
  sendAudienceInput: (ev: AudienceInputEvent) => void;
  onAudienceInput: (cb: (ev: AudienceInputEvent) => void) => () => void;
  notifyAudienceReady: () => void;
  onOpenFileRequest: (cb: (file: FileOpenResult) => void) => () => void;
  consumePendingFile: () => Promise<FileOpenResult | null>;
  loadSettings: () => Promise<AppSettings>;
  saveSettings: (settings: AppSettings) => Promise<void>;
  onSettingsChanged: (cb: (settings: AppSettings) => void) => () => void;
  writeRecovery: (entry: RecoveryEntry) => Promise<void>;
  clearRecovery: (docId: string) => Promise<void>;
  listRecoveries: () => Promise<RecoveryEntry[]>;
  clearAllRecoveries: () => Promise<void>;
  reopenRecoverySource?: (docId: string) => Promise<RecoveryReopenResult>;
  printCurrentWindow: () => Promise<void>;
  toggleWindowFullscreen?: () => Promise<boolean>;
  getWindowFullscreen?: () => Promise<boolean>;
  getUpdateState?: () => Promise<UpdateStateSnapshot>;
  checkForUpdates?: () => Promise<UpdateStateSnapshot>;
  downloadUpdate?: () => Promise<UpdateStateSnapshot>;
  installUpdateAndRestart?: (confirmEndPresentation?: boolean) => Promise<InstallUpdateResult>;
  dismissUpdate?: (version: string) => Promise<UpdateStateSnapshot>;
  openUpdateReleasePage?: () => Promise<boolean>;
  setPresentationActive?: (active: boolean) => void;
  onUpdateStateChanged?: (cb: (state: UpdateStateSnapshot) => void) => () => void;
  platform: NodeJS.Platform;
  getAppInfo: () => Promise<AppInfoSnapshot>;
  getDiagnosticsStatus?: () => Promise<DiagnosticStatusSnapshot>;
  sendDiagnosticHeartbeat?: (payload: DiagnosticHeartbeatPayload) => void;
  markDiagnosticIncident?: (note?: string) => Promise<DiagnosticIncident | null>;
  exportDiagnosticsBundle?: () => Promise<DiagnosticExportResult>;
  downloadOnboardingDemoVideo?: (
    url: string
  ) => Promise<{ ok: true; bytes: Uint8Array; mimeType: string } | { ok: false; error: string }>;
}

const api: SlideFlowBridge = {
  openPresentationDialog: () => ipcRenderer.invoke('dialog:open-presentation'),
  openImageDialog: () => ipcRenderer.invoke('dialog:open-image'),
  openMediaDialog: () => ipcRenderer.invoke('dialog:open-media'),
  openDicomFolderDialog: () => ipcRenderer.invoke('dialog:open-dicom-folder'),
  openSessionDialog: () => ipcRenderer.invoke('file:open-session-dialog'),
  readDicomStudyFile: (req) => ipcRenderer.invoke('dicom:read-study-file', req),
  verifyDicomStudyManifest: (req) => ipcRenderer.invoke('dicom:verify-study-manifest', req),
  registerDicomRelayStudy: (req) => ipcRenderer.invoke('dicom:register-relay-study', req),
  releaseDicomStudy: (studyToken) => ipcRenderer.invoke('dicom:release-study', studyToken),
  onDicomRelaySliceRequest: (cb) => {
    const handler = (_e: Electron.IpcRendererEvent, req: DicomRelaySliceRequestPayload) => cb(req);
    ipcRenderer.on('dicom:relay-slice-request', handler);
    return () => ipcRenderer.removeListener('dicom:relay-slice-request', handler);
  },
  sendDicomRelaySliceResponse: (res) => ipcRenderer.send('dicom:relay-slice-response', res),
  onDicomRelayManifestRequest: (cb) => {
    const handler = (_e: Electron.IpcRendererEvent, req: DicomRelayManifestCheckRequestPayload) => cb(req);
    ipcRenderer.on('dicom:relay-manifest-request', handler);
    return () => ipcRenderer.removeListener('dicom:relay-manifest-request', handler);
  },
  sendDicomRelayManifestResponse: (res) => ipcRenderer.send('dicom:relay-manifest-response', res),
  sendAudienceDicomSyncStatus: (status) => ipcRenderer.send('audience:dicom-sync-status', status),
  onAudienceDicomSyncStatus: (cb) => {
    const handler = (_e: Electron.IpcRendererEvent, status: DicomAudienceSyncStatus) => cb(status);
    ipcRenderer.on('audience:dicom-sync-status', handler);
    return () => ipcRenderer.removeListener('audience:dicom-sync-status', handler);
  },
  onOpenDicomFolderRequest: (cb) => {
    const handler = (_e: Electron.IpcRendererEvent, folder: DicomFolderOpenResult) => cb(folder);
    ipcRenderer.on('app:open-dicom-folder', handler);
    return () => ipcRenderer.removeListener('app:open-dicom-folder', handler);
  },
  consumePendingDicomFolder: () => ipcRenderer.invoke('app:consume-pending-dicom-folder'),
  readAuthorizedFile: (fileToken) => ipcRenderer.invoke('file:read-authorized', fileToken),
  saveFileDialog: (options) => ipcRenderer.invoke('dialog:save-file', options),
  writeAuthorizedFile: (fileToken, base64) => ipcRenderer.invoke('file:write-authorized', fileToken, base64),
  revokeFileCapability: (fileToken) => ipcRenderer.invoke('file:revoke-capability', fileToken),
  openRecentFile: (recentId) => ipcRenderer.invoke('file:open-recent', recentId),
  openSampleFile: (sampleName) => ipcRenderer.invoke('file:open-sample', sampleName),
  confirmOverwriteOriginal: (fileName, reason) =>
    ipcRenderer.invoke('dialog:confirm-overwrite', fileName, reason),
  openExternalSafe: (url) => ipcRenderer.invoke('shell:open-external-safe', url),
  listSampleFiles: () => ipcRenderer.invoke('samples:list'),
  getDisplays: () => ipcRenderer.invoke('displays:list'),
  getDisplayPreferences: () => ipcRenderer.invoke('displays:get-prefs'),
  setDisplayPreferences: (prefs) => ipcRenderer.invoke('displays:set-prefs', prefs),
  onDisplaysChanged: (cb) => {
    const handler = (_e: Electron.IpcRendererEvent, displays: DisplayDescriptor[], reason: string) =>
      cb(displays, reason);
    ipcRenderer.on('displays:changed', handler);
    return () => ipcRenderer.removeListener('displays:changed', handler);
  },
  openAudienceWindow: (windowed) => ipcRenderer.invoke('audience:open', windowed),
  closeAudienceWindow: () => ipcRenderer.invoke('audience:close'),
  syncAudienceState: (payload) => ipcRenderer.send('audience:sync', payload),
  onAudienceSync: (cb) => {
    const handler = (_e: Electron.IpcRendererEvent, payload: AudienceSyncPayload) => cb(payload);
    ipcRenderer.on('audience:state', handler);
    return () => ipcRenderer.removeListener('audience:state', handler);
  },
  onAudienceClosed: (cb) => {
    const handler = () => cb();
    ipcRenderer.on('audience:closed', handler);
    return () => ipcRenderer.removeListener('audience:closed', handler);
  },
  sendAudienceMetrics: (metrics) => ipcRenderer.send('audience:metrics', metrics),
  onAudienceMetrics: (cb) => {
    const handler = (_e: Electron.IpcRendererEvent, metrics: AudienceMetrics) => cb(metrics);
    ipcRenderer.on('audience:metrics', handler);
    return () => ipcRenderer.removeListener('audience:metrics', handler);
  },
  sendAudienceInput: (ev) => ipcRenderer.send('audience:input', ev),
  onAudienceInput: (cb) => {
    const handler = (_e: Electron.IpcRendererEvent, ev: AudienceInputEvent) => cb(ev);
    ipcRenderer.on('audience:input', handler);
    return () => ipcRenderer.removeListener('audience:input', handler);
  },
  notifyAudienceReady: () => ipcRenderer.send('audience:ready'),
  onOpenFileRequest: (cb) => {
    const handler = (_e: Electron.IpcRendererEvent, file: FileOpenResult) => cb(file);
    ipcRenderer.on('app:open-file', handler);
    return () => ipcRenderer.removeListener('app:open-file', handler);
  },
  consumePendingFile: () => ipcRenderer.invoke('app:consume-pending-file'),
  loadSettings: () => ipcRenderer.invoke('settings:load'),
  saveSettings: (settings) => ipcRenderer.invoke('settings:save', settings),
  onSettingsChanged: (cb) => {
    const handler = (_e: Electron.IpcRendererEvent, settings: AppSettings) => cb(settings);
    ipcRenderer.on('settings:changed', handler);
    return () => ipcRenderer.removeListener('settings:changed', handler);
  },
  writeRecovery: (entry) => ipcRenderer.invoke('recovery:write', entry),
  clearRecovery: (docId) => ipcRenderer.invoke('recovery:clear', docId),
  listRecoveries: () => ipcRenderer.invoke('recovery:list'),
  clearAllRecoveries: () => ipcRenderer.invoke('recovery:clear-all'),
  reopenRecoverySource: (docId) => ipcRenderer.invoke('recovery:reopen-source', docId),
  printCurrentWindow: () => ipcRenderer.invoke('app:print'),
  toggleWindowFullscreen: () => ipcRenderer.invoke('window:toggle-fullscreen'),
  getWindowFullscreen: () => ipcRenderer.invoke('window:get-fullscreen'),
  getUpdateState: () => ipcRenderer.invoke('updater:get-state'),
  checkForUpdates: () => ipcRenderer.invoke('updater:check'),
  downloadUpdate: () => ipcRenderer.invoke('updater:download'),
  installUpdateAndRestart: (confirmEndPresentation = false) =>
    ipcRenderer.invoke('updater:install', Boolean(confirmEndPresentation)),
  dismissUpdate: (version: string) => ipcRenderer.invoke('updater:dismiss', String(version ?? '')),
  openUpdateReleasePage: () => ipcRenderer.invoke('updater:open-release'),
  setPresentationActive: (active: boolean) => ipcRenderer.send('updater:set-presentation-active', Boolean(active)),
  onUpdateStateChanged: (cb) => {
    const handler = (_e: Electron.IpcRendererEvent, state: UpdateStateSnapshot) => cb(state);
    ipcRenderer.on('updater:state', handler);
    return () => ipcRenderer.removeListener('updater:state', handler);
  },
  platform: process.platform,
  getAppInfo: () => ipcRenderer.invoke('app:info'),
  getDiagnosticsStatus: () => ipcRenderer.invoke('diagnostics:get-status'),
  sendDiagnosticHeartbeat: (payload) => ipcRenderer.send('diagnostics:heartbeat', payload),
  markDiagnosticIncident: (note) => ipcRenderer.invoke('diagnostics:mark-incident', note),
  exportDiagnosticsBundle: () => ipcRenderer.invoke('diagnostics:export-bundle'),
  downloadOnboardingDemoVideo: (url) => ipcRenderer.invoke('onboarding:download-demo-video', url),
};

contextBridge.exposeInMainWorld('slideflow', api);
