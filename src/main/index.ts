import { app, BrowserWindow, dialog, ipcMain, Menu, session, shell } from 'electron';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseResourceProfileOverride } from '../shared/resourcePolicy';
import type { SlideFlowDocument } from '../shared/documentModel';
import type {
  DicomFolderOpenResult,
  DisplayDescriptor,
  FileOpenResult,
  RecoveryReopenResult,
  SampleFileDescriptor,
  SaveFileResult,
  SessionFileOpenResult,
} from '../shared/ipc';
import { migrateAndValidateSettings, type AppSettings } from '../shared/settings';
import { validateUpdateSourceUrl } from '../shared/updater';
import { DicomStudyBroker } from './dicomStudyBroker';
import { computeStudioWindowBounds, DisplayManager, shouldRecreateAudienceWindow } from './displayManager';
import { FlightRecorder } from './flightRecorder';
import { extractLaunchFilePath, resolveRendererEntryUrl } from './platform/launchArgs';
import { safeWriteFileAtomic } from './platform/safeFileWrite';
import { StorageAndRecoveryManager } from './recoveryManager';
import { MultiDisplaySyncCoordinator } from './syncCoordinator';
import {
  DICOM_EXTENSIONS,
  FileCapabilityManager,
  IMAGE_EXTENSIONS,
  MAX_IMAGE_FILE_IPC_BYTES,
  MAX_MEDIA_FILE_IPC_BYTES,
  MEDIA_EXTENSIONS,
  PRESENTATION_EXTENSIONS,
  WRITABLE_PRESENTATION_EXTENSIONS,
  collectDicomFilesInDirectory,
  isPathInsideRoot,
  readFileWithinSizeLimit,
  resolveMaxIpcFileBytes,
  validateRawFilePath,
} from './security/fileCapabilities';
import {
  IpcAuthorizationGuard,
  assertValidAudienceInput,
  assertValidAudienceMetrics,
  assertValidAudienceSyncPayload,
  assertValidBase64Payload,
  assertValidConfirmOverwriteArgs,
  assertValidDiagnosticHeartbeat,
  assertValidDicomRelayManifestResponse,
  assertValidDicomRelayRegistration,
  assertValidDicomRelayResponse,
  assertValidDicomStudyFileRequest,
  assertValidDicomStudyToken,
  assertValidDicomSyncStatus,
  assertValidDisplayPreferencesPatch,
  assertValidDocId,
  assertValidRecoveryEntry,
  assertValidSampleName,
  assertValidSaveFileOptions,
  buildRendererCsp,
  isAllowedRendererUrl,
} from './security/ipcAuthorization';
import { UpdateManager } from './updater/updateManager';

app.setName('SlideFlow Studio');

const hasSingleInstanceLock = app.requestSingleInstanceLock();
if (!hasSingleInstanceLock) {
  app.quit();
}

interface ManagedAudienceWindow {
  win: BrowserWindow;
  displayId: number;
  target: DisplayDescriptor;
  windowed: boolean;
  interactive: boolean;
  readyToShow: boolean;
  replacing: boolean;
  resizeListener: () => void;
}

let studioWindow: BrowserWindow | null = null;
const audienceWindows = new Map<number, ManagedAudienceWindow>();
let lastRequestedAudienceWindowed: boolean | null = null;
let forcedSingleDisplayFallback = false;
const syncCoordinator = new MultiDisplaySyncCoordinator('shared');
let pendingFileToOpen: string | null = null;
let pendingDicomFolderToOpen: string | null = null;

let displayManager: DisplayManager;
let storageManager: StorageAndRecoveryManager;
let updateManager: UpdateManager | null = null;
let flightRecorder: FlightRecorder | null = null;

const fileCapabilities = new FileCapabilityManager();
const dicomStudyBroker = new DicomStudyBroker({
  onRelaySliceRequest: (ownerWindowId, payload) => {
    if (!studioWindow || studioWindow.isDestroyed() || studioWindow.webContents.id !== ownerWindowId) {
      return false;
    }
    studioWindow.webContents.send('dicom:relay-slice-request', payload);
    return true;
  },
  onRelayManifestCheckRequest: (ownerWindowId, payload) => {
    if (!studioWindow || studioWindow.isDestroyed() || studioWindow.webContents.id !== ownerWindowId) {
      return false;
    }
    studioWindow.webContents.send('dicom:relay-manifest-request', payload);
    return true;
  },
});
const distIndexPath = path.join(__dirname, '../../dist/index.html');
const distDirPath = path.dirname(distIndexPath);

function isTrustedRendererUrl(targetUrl: string): boolean {
  return isAllowedRendererUrl(targetUrl, {
    devServerUrl: process.env.VITE_DEV_SERVER_URL,
    distIndexPath,
  });
}

function isTrustedCspTargetUrl(targetUrl: string): boolean {
  if (process.env.VITE_DEV_SERVER_URL) {
    try {
      return new URL(targetUrl).origin === new URL(process.env.VITE_DEV_SERVER_URL).origin;
    } catch {
      return false;
    }
  }
  if (!targetUrl.startsWith('file://')) return false;
  try {
    const targetFilePath = path.resolve(fileURLToPath(targetUrl));
    return targetFilePath === path.resolve(distIndexPath) || isPathInsideRoot(distDirPath, targetFilePath);
  } catch {
    return false;
  }
}

const ipcGuard = new IpcAuthorizationGuard({
  getStudioWindow: () => studioWindow,
  getAudienceWindows: () => [...audienceWindows.values()].map((entry) => entry.win),
  isAllowedUrl: isTrustedRendererUrl,
});

function detectMacCodeSigned(): boolean {
  if (process.platform !== 'darwin' || !app.isPackaged) return false;
  try {
    const output = execFileSync('codesign', ['-dv', app.getPath('exe')], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 2000,
    });
    const combined = String(output ?? '');
    if (combined.includes('Signature=adhoc')) return false;
    return combined.includes('Authority=') && combined.includes('TeamIdentifier=');
  } catch (err) {
    const stderr =
      err && typeof err === 'object' && 'stderr' in err ? String((err as { stderr?: unknown }).stderr ?? '') : '';
    if (stderr.includes('Signature=adhoc')) return false;
    return stderr.includes('Authority=') && stderr.includes('TeamIdentifier=');
  }
}

const ALLOWED_EXTERNAL_PROTOCOLS = new Set(['https:', 'http:', 'mailto:']);

function getRendererEntryUrl(hash = ''): string {
  return resolveRendererEntryUrl({
    devServerUrl: process.env.VITE_DEV_SERVER_URL,
    distIndexPath,
    hash,
  });
}

function resolveSamplesDirectory(): string | null {
  const devSamples = path.join(app.getAppPath(), 'samples');
  const prodSamples = path.join(process.resourcesPath, 'samples');
  return fs.existsSync(devSamples) ? devSamples : fs.existsSync(prodSamples) ? prodSamples : null;
}

function createSanitizedSettingsForRole(settings: AppSettings, role: 'studio' | 'audience'): AppSettings {
  return {
    ...settings,
    recentFiles: role === 'studio' ? fileCapabilities.getSanitizedRecentFilesForRenderer() : [],
  };
}

function broadcastSettingsChanged(settings: AppSettings): void {
  if (studioWindow && !studioWindow.isDestroyed()) {
    studioWindow.webContents.send('settings:changed', createSanitizedSettingsForRole(settings, 'studio'));
  }
  const audienceSettings = createSanitizedSettingsForRole(settings, 'audience');
  for (const managed of audienceWindows.values()) {
    if (!managed.win.isDestroyed()) {
      managed.win.webContents.send('settings:changed', audienceSettings);
    }
  }
}

let settingsSaveEpoch = 0;

function resolveWindowIconPath(): string | undefined {
  if (process.platform === 'darwin') return undefined;
  const candidates = [
    path.join(__dirname, '../../build-resources/icon.ico'),
    path.join(process.resourcesPath, 'icon.ico'),
    path.join(__dirname, '../../build-resources/icon.png'),
    path.join(process.resourcesPath, 'icon.png'),
  ];
  return candidates.find((p) => fs.existsSync(p));
}

async function openAuthorizedFileForWindow(params: {
  filePath: string;
  ownerWindowId: number;
  scope: 'dialog-open' | 'recent' | 'sample' | 'launch';
  allowWrite: boolean;
  recordRecent: boolean;
  allowedExtensions?: Set<string>;
  allowedRoot?: string;
}): Promise<FileOpenResult> {
  const rawExt = path.extname(params.filePath).replace('.', '').toLowerCase();
  const canWrite =
    params.allowWrite && params.scope !== 'sample' && WRITABLE_PRESENTATION_EXTENSIONS.has(rawExt);
  const cap = fileCapabilities.issueCapability({
    filePath: params.filePath,
    ownerWindowId: params.ownerWindowId,
    permissions: canWrite ? ['read', 'write'] : ['read'],
    scope: params.scope,
    allowedExtensions: params.allowedExtensions ?? PRESENTATION_EXTENSIONS,
    allowedRoot: params.allowedRoot,
  });

  let buf: Buffer;
  try {
    buf = await readFileWithinSizeLimit(cap.canonicalPath, resolveMaxIpcFileBytes(cap.extension));
  } catch (err) {
    fileCapabilities.revokeToken(cap.token, params.ownerWindowId);
    throw err;
  }
  let dicomStudyToken: string | undefined;
  if (DICOM_EXTENSIONS.has(cap.extension)) {
    dicomStudyToken = dicomStudyBroker.registerDiskStudy({
      ownerWindowId: params.ownerWindowId,
      realRoot: cap.canonicalDir,
      isSingleFile: true,
      files: [{ canonicalPath: cap.canonicalPath, relativePath: cap.fileName, sizeBytes: buf.byteLength }],
    });
  }
  let recentId: string | undefined;
  if (params.recordRecent) {
    const rec = fileCapabilities.registerTrustedRecentFile(cap.canonicalPath);
    recentId = rec.id;
    if (storageManager) {
      const updatedSettings = await storageManager.updateSettings((cur) => ({
        ...cur,
        recentFiles: fileCapabilities.getPersistedRecentFiles(),
      }));
      broadcastSettingsChanged(updatedSettings);
    }
  }

  return {
    filePath: cap.fileName,
    fileToken: cap.token,
    ...(dicomStudyToken ? { dicomStudyToken } : {}),
    canWrite: cap.canWrite,
    recentId,
    fileName: cap.fileName,
    extension: cap.extension,
    base64: buf.toString('base64'),
    sizeBytes: buf.byteLength,
  };
}

function openAuthorizedDicomFolderForWindow(dirPath: string, ownerWindowId: number): DicomFolderOpenResult {
  const MAX_DICOM_STUDY_FILES = 4096;
  const MAX_DICOM_STUDY_BYTES = 2 * 1024 * 1024 * 1024;
  const scan = collectDicomFilesInDirectory(dirPath, {
    maxFiles: MAX_DICOM_STUDY_FILES,
    maxTotalBytes: MAX_DICOM_STUDY_BYTES,
  });
  const studyToken = dicomStudyBroker.registerDiskStudy({
    ownerWindowId,
    realRoot: scan.realRoot,
    files: scan.files,
  });
  return {
    folderName: path.basename(scan.realRoot) || 'DICOM Series',
    studyToken,
    fileManifest: scan.files.map((f) => ({ fileName: f.relativePath, sizeBytes: f.sizeBytes })),
    files: [],
    truncated: scan.truncated,
    totalBytes: scan.totalBytes,
    rejectedCount: scan.rejectedOutsideRoot.length,
    usedDicomDir: scan.usedDicomDir,
  };
}

function openOrQueueFilePath(filePath: string): void {
  try {
    const validated = validateRawFilePath(filePath);
    if (!fs.existsSync(validated)) return;
    const realTarget = fs.realpathSync(validated);
    const stat = fs.statSync(realTarget);
    if (stat.isDirectory()) {
      if (studioWindow && !studioWindow.isDestroyed()) {
        const targetWin = studioWindow;
        const folder = openAuthorizedDicomFolderForWindow(realTarget, targetWin.webContents.id);
        if (!targetWin.isDestroyed() && folder.fileManifest && folder.fileManifest.length > 0) {
          targetWin.webContents.send('app:open-dicom-folder', folder);
        }
      } else {
        pendingDicomFolderToOpen = realTarget;
      }
      return;
    }
    if (studioWindow && !studioWindow.isDestroyed()) {
      const targetWin = studioWindow;
      void openAuthorizedFileForWindow({
        filePath: realTarget,
        ownerWindowId: targetWin.webContents.id,
        scope: 'launch',
        allowWrite: true,
        recordRecent: true,
      })
        .then((authorized) => {
          if (!targetWin.isDestroyed()) {
            targetWin.webContents.send('app:open-file', authorized);
          }
        })
        .catch(() => {
          // Ignore unreadable or unsafe launch file
        });
    } else {
      pendingFileToOpen = realTarget;
    }
  } catch {
    // Ignore unreadable or unsafe launch file
  }
}

function createStudioWindow(): void {
  const isMac = process.platform === 'darwin';
  const windowIcon = resolveWindowIconPath();
  const presenterDisplay = displayManager.resolvePresenterDisplay();
  const workArea = presenterDisplay?.workArea ?? { x: 0, y: 0, width: 1440, height: 900 };
  const studioBounds = computeStudioWindowBounds(workArea);

  studioWindow = new BrowserWindow({
    title: 'SlideFlow Studio',
    x: studioBounds.x,
    y: studioBounds.y,
    width: studioBounds.width,
    height: studioBounds.height,
    minWidth: studioBounds.minWidth,
    minHeight: studioBounds.minHeight,
    backgroundColor: '#0E0F11',
    titleBarStyle: isMac ? 'hiddenInset' : 'default',
    autoHideMenuBar: !isMac,
    ...(windowIcon ? { icon: windowIcon } : {}),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
    },
  });

  const studioWcId = studioWindow.webContents.id;
  flightRecorder?.attachWindowContents(studioWindow.webContents, 'studio');

  if (!isMac) {
    studioWindow.setMenuBarVisibility(false);
  }

  const url = getRendererEntryUrl('');
  void studioWindow.loadURL(url);

  studioWindow.webContents.on('did-finish-load', () => {
    void studioWindow?.webContents.setVisualZoomLevelLimits(1, 1);
  });

  studioWindow.webContents.on('will-navigate', (event, targetUrl) => {
    if (!isTrustedRendererUrl(targetUrl)) {
      event.preventDefault();
    }
  });

  studioWindow.webContents.on('did-start-navigation', (_event, _navUrl, isInPlace, isMainFrame) => {
    if (isMainFrame && !isInPlace) {
      fileCapabilities.revokeAllForWindow(studioWcId);
      dicomStudyBroker.revokeAllForWindow(studioWcId);
    }
  });

  studioWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

  studioWindow.on('app-command', (event, cmd) => {
    if (cmd === 'browser-backward' || cmd === 'browser-forward') {
      event.preventDefault();
    }
  });

  studioWindow.on('closed', () => {
    fileCapabilities.revokeAllForWindow(studioWcId);
    dicomStudyBroker.revokeAllForWindow(studioWcId);
    studioWindow = null;
    closeAllAudienceWindows(true);
    clearCachedAudienceState();
  });
}

function clearCachedAudienceState(): void {
  dicomStudyBroker.cancelPendingRelayRequests();
  syncCoordinator.clearCachedState();
}

function syncStudioBackgroundThrottling(): void {
  if (!studioWindow || studioWindow.isDestroyed()) return;
  try {
    // Only lift occlusion throttling on Studio while an Audience window is active
    // (prevents 25s single-display rAF starvation while preserving idle power savings).
    studioWindow.webContents.setBackgroundThrottling(audienceWindows.size === 0);
  } catch {
    // ignore during teardown
  }
}

function sendMetricsForWindow(displayId: number, win: BrowserWindow): void {
  if (win.isDestroyed() || !studioWindow || studioWindow.isDestroyed()) return;
  const [w, h] = win.getContentSize();
  const metrics: import('../shared/ipc').AudienceMetrics = {
    displayId,
    width: Math.max(100, w || win.getBounds().width || 1280),
    height: Math.max(100, h || win.getBounds().height || 720),
  };
  studioWindow.webContents.send('audience:metrics', metrics);
}

function sendCachedAudienceState(win: BrowserWindow): void {
  if (win.isDestroyed()) return;
  const snapshot = syncCoordinator.buildHydrationSnapshot();
  if (!snapshot) return;
  win.webContents.send('audience:state', snapshot);
}

function closeManagedAudienceWindow(dispId: number, entry: ManagedAudienceWindow, replacing: boolean): void {
  entry.replacing = replacing;
  if (audienceWindows.get(dispId) === entry) {
    audienceWindows.delete(dispId);
  }
  if (!entry.win.isDestroyed()) {
    entry.win.removeListener('resize', entry.resizeListener);
    entry.win.close();
  }
  updateManager?.setAudienceWindowOpen(audienceWindows.size > 0);
  syncStudioBackgroundThrottling();
  if (audienceWindows.size === 0) {
    flightRecorder?.unregisterWindowRole('audience');
  }
}

function closeAllAudienceWindows(suppressClosedEvent: boolean): void {
  const entries = [...audienceWindows.entries()];
  for (let i = 0; i < entries.length; i++) {
    const [dispId, entry] = entries[i];
    const replacing = i < entries.length - 1 ? true : suppressClosedEvent;
    closeManagedAudienceWindow(dispId, entry, replacing);
  }
  audienceWindows.clear();
  lastRequestedAudienceWindowed = null;
  forcedSingleDisplayFallback = false;
  updateManager?.setAudienceWindowOpen(false);
  syncStudioBackgroundThrottling();
  flightRecorder?.unregisterWindowRole('audience');
}

function createOrUpdateAudienceWindows(
  windowed: boolean,
  options?: { preserveRequestedMode?: boolean }
): DisplayDescriptor[] {
  if (!options?.preserveRequestedMode) {
    lastRequestedAudienceWindowed = windowed;
    forcedSingleDisplayFallback = false;
  }

  const allTargets = displayManager.resolveAudienceDisplays();
  const targets = windowed ? allTargets.slice(0, 1) : allTargets;
  if (targets.length === 0) {
    closeAllAudienceWindows(false);
    return [];
  }

  const targetIds = new Set(targets.map((t) => t.id));
  const interactiveSet = new Set(displayManager.getPreferences().interactiveDisplayIds ?? []);

  // Close stale windows no longer selected without triggering false audience:closed events.
  for (const [dispId, entry] of [...audienceWindows.entries()]) {
    if (!targetIds.has(dispId)) {
      closeManagedAudienceWindow(dispId, entry, true);
    }
  }

  const windowIcon = resolveWindowIconPath();
  for (const target of targets) {
    const isInteractive = interactiveSet.has(target.id);
    const expectedTitle = isInteractive ? 'SlideFlow Smart Board Output' : 'SlideFlow Audience Display';
    const existing = audienceWindows.get(target.id);
    const needsRecreate = shouldRecreateAudienceWindow(
      existing ? { windowed: existing.windowed, isDestroyed: existing.win.isDestroyed() } : undefined,
      { windowed }
    );

    if (needsRecreate) {
      if (existing) {
        closeManagedAudienceWindow(target.id, existing, true);
      }

      const win = new BrowserWindow({
        title: expectedTitle,
        frame: windowed,
        fullscreenable: true,
        autoHideMenuBar: true,
        backgroundColor: '#000000',
        show: false,
        ...(windowIcon ? { icon: windowIcon } : {}),
        webPreferences: {
          preload: path.join(__dirname, 'preload.js'),
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
          webSecurity: true,
          allowRunningInsecureContent: false,
          backgroundThrottling: false,
        },
      });

      const resizeListener = (): void => sendMetricsForWindow(target.id, win);
      const entry: ManagedAudienceWindow = {
        win,
        displayId: target.id,
        target,
        windowed,
        interactive: isInteractive,
        readyToShow: false,
        replacing: false,
        resizeListener,
      };
      // Register synchronously before loadURL so rapid repeated open calls never create duplicates.
      audienceWindows.set(target.id, entry);

      win.setMenuBarVisibility(false);
      flightRecorder?.attachWindowContents(win.webContents, `audience-${target.id}`);
      win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      win.webContents.on('will-navigate', (event, targetUrl) => {
        if (!isTrustedRendererUrl(targetUrl)) {
          event.preventDefault();
        }
      });
      win.webContents.on('did-finish-load', () => {
        if (!win.isDestroyed()) {
          void win.webContents.setVisualZoomLevelLimits(1, 1);
        }
      });
      const hash = `#audience?displayId=${target.id}&interactive=${isInteractive ? '1' : '0'}`;
      void win.loadURL(getRendererEntryUrl(hash));

      win.once('ready-to-show', () => {
        if (entry.replacing || win.isDestroyed()) return;
        entry.readyToShow = true;
        displayManager.positionAudienceWindow(win, entry.windowed, entry.target);
        win.show();
        sendMetricsForWindow(target.id, win);
        sendCachedAudienceState(win);
      });

      win.on('resize', resizeListener);
      win.on('closed', () => {
        if (!win.isDestroyed()) {
          win.removeListener('resize', resizeListener);
        }
        if (audienceWindows.get(target.id) === entry) {
          audienceWindows.delete(target.id);
        }
        updateManager?.setAudienceWindowOpen(audienceWindows.size > 0);
        syncStudioBackgroundThrottling();
        if (audienceWindows.size === 0) {
          flightRecorder?.unregisterWindowRole('audience');
        }
        if (!entry.replacing && audienceWindows.size === 0) {
          clearCachedAudienceState();
          if (studioWindow && !studioWindow.isDestroyed()) {
            studioWindow.webContents.send('audience:closed');
          }
        }
      });
    } else if (existing) {
      existing.target = target;
      if (existing.interactive !== isInteractive) {
        existing.interactive = isInteractive;
        if (!existing.win.isDestroyed()) {
          existing.win.setTitle(expectedTitle);
        }
      }
      if (existing.readyToShow && !existing.win.isDestroyed()) {
        displayManager.positionAudienceWindow(existing.win, windowed, target);
        existing.win.show();
        sendMetricsForWindow(target.id, existing.win);
        sendCachedAudienceState(existing.win);
      }
    }
  }

  updateManager?.setAudienceWindowOpen(audienceWindows.size > 0);
  syncStudioBackgroundThrottling();
  return targets;
}

function buildAppMenu(): void {
  if (process.platform !== 'darwin') {
    // Hide/disable redundant Win32 menu bar so all menus live inside React TopBar
    // and Alt/Ctrl accelerators never conflict with native Win32 menu mnemonics.
    Menu.setApplicationMenu(null);
    return;
  }
  const template: Electron.MenuItemConstructorOptions[] = [
    {
      label: app.name,
      submenu: [
        { role: 'about' as const },
        { type: 'separator' as const },
        { role: 'hide' as const },
        { role: 'hideOthers' as const },
        { role: 'unhide' as const },
        { type: 'separator' as const },
        { role: 'quit' as const },
      ],
    },
    {
      label: 'File',
      submenu: [
        {
          label: 'Open Presentation…',
          accelerator: 'CmdOrCtrl+O',
          click: async () => {
            if (!studioWindow || studioWindow.isDestroyed()) return;
            const res = await openPresentationFileDialog(studioWindow.webContents.id);
            if (res && studioWindow && !studioWindow.isDestroyed()) {
              studioWindow.webContents.send('app:open-file', res);
            }
          },
        },
        { type: 'separator' },
        { role: 'close' },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' },
      ],
    },
    {
      label: 'View',
      submenu: [
        { role: 'reload' },
        { role: 'toggleDevTools' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

async function openPresentationFileDialog(ownerWindowId: number): Promise<FileOpenResult | null> {
  const opts: Electron.OpenDialogOptions = {
    title: 'Open Presentation, PDF, or Video',
    properties: ['openFile'],
    filters: [
      {
        name: 'Presentations, PDF, DICOM & Video',
        extensions: ['pptx', 'ppsx', 'pptm', 'ppt', 'pdf', 'dcm', 'dicom', 'ima', 'mp4', 'm4v', 'webm', 'mov'],
      },
      { name: 'DICOM Medical Images', extensions: ['dcm', 'dicom', 'ima'] },
      { name: 'PowerPoint Files', extensions: ['pptx', 'ppsx', 'pptm', 'ppt'] },
      { name: 'PDF Documents', extensions: ['pdf'] },
      { name: 'Medical Video & Cine Clips', extensions: ['mp4', 'm4v', 'webm', 'mov', 'mp3', 'wav', 'm4a', 'ogg'] },
    ],
  };
  const result = studioWindow ? await dialog.showOpenDialog(studioWindow, opts) : await dialog.showOpenDialog(opts);
  if (result.canceled || result.filePaths.length === 0) return null;
  return openAuthorizedFileForWindow({
    filePath: result.filePaths[0],
    ownerWindowId,
    scope: 'dialog-open',
    allowWrite: true,
    recordRecent: true,
  });
}

function handleAuthorized<TArgs extends unknown[], TResult>(
  channel: string,
  handler: (
    auth: ReturnType<IpcAuthorizationGuard['authorizeEvent']>,
    event: Electron.IpcMainInvokeEvent,
    ...args: TArgs
  ) => TResult | Promise<TResult>
): void {
  ipcMain.handle(channel, (event, ...args) => {
    const auth = ipcGuard.authorizeEvent(channel, event);
    if (!flightRecorder?.enabled) {
      return handler(auth, event, ...(args as TArgs));
    }
    const startedAt = performance.now();
    return Promise.resolve(handler(auth, event, ...(args as TArgs))).finally(() => {
      flightRecorder?.recordSlowIpc(channel, performance.now() - startedAt);
    });
  });
}

function onAuthorized<TArgs extends unknown[]>(
  channel: string,
  handler: (
    auth: ReturnType<IpcAuthorizationGuard['authorizeEvent']>,
    event: Electron.IpcMainEvent,
    ...args: TArgs
  ) => void
): void {
  ipcMain.on(channel, (event, ...args) => {
    try {
      const auth = ipcGuard.authorizeEvent(channel, event);
      handler(auth, event, ...(args as TArgs));
    } catch (err) {
      console.warn(
        `[SlideFlow IPC Blocked] ${channel}:`,
        err instanceof Error ? err.message : String(err)
      );
    }
  });
}

function registerIpcHandlers(): void {
  handleAuthorized('dialog:open-presentation', (auth) => openPresentationFileDialog(auth.webContentsId));

  handleAuthorized('dialog:open-image', async () => {
    const opts: Electron.OpenDialogOptions = {
      title: 'Insert Image',
      properties: ['openFile'],
      filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'svg', 'webp', 'gif'] }],
    };
    const result = studioWindow ? await dialog.showOpenDialog(studioWindow, opts) : await dialog.showOpenDialog(opts);
    if (result.canceled || result.filePaths.length === 0) return null;
    const validatedPath = validateRawFilePath(result.filePaths[0]);
    const canonicalPath = await fs.promises.realpath(validatedPath);
    const stat = await fs.promises.stat(canonicalPath);
    if (!stat.isFile()) {
      throw new Error('Selected image target is not a regular file.');
    }
    const ext = path.extname(canonicalPath).replace('.', '').toLowerCase();
    if (!IMAGE_EXTENSIONS.has(ext)) {
      throw new Error(`Unsupported image extension: .${ext}`);
    }
    const buf = await readFileWithinSizeLimit(canonicalPath, MAX_IMAGE_FILE_IPC_BYTES);
    const fileName = path.basename(canonicalPath);
    return {
      filePath: fileName,
      canWrite: false,
      fileName,
      extension: ext,
      base64: buf.toString('base64'),
      sizeBytes: buf.byteLength,
    } satisfies FileOpenResult;
  });

  handleAuthorized('dialog:open-media', async () => {
    const opts: Electron.OpenDialogOptions = {
      title: 'Insert Video / Ultrasound Clip',
      properties: ['openFile'],
      filters: [
        {
          name: 'Video & Audio Clips',
          extensions: ['mp4', 'm4v', 'webm', 'mov', 'mp3', 'wav', 'm4a', 'ogg'],
        },
      ],
    };
    const result = studioWindow ? await dialog.showOpenDialog(studioWindow, opts) : await dialog.showOpenDialog(opts);
    if (result.canceled || result.filePaths.length === 0) return null;
    const validatedPath = validateRawFilePath(result.filePaths[0]);
    const canonicalPath = await fs.promises.realpath(validatedPath);
    const stat = await fs.promises.stat(canonicalPath);
    if (!stat.isFile()) {
      throw new Error('Selected media target is not a regular file.');
    }
    const ext = path.extname(canonicalPath).replace('.', '').toLowerCase();
    if (!MEDIA_EXTENSIONS.has(ext)) {
      throw new Error(`Unsupported media extension: .${ext}`);
    }
    const buf = await readFileWithinSizeLimit(canonicalPath, MAX_MEDIA_FILE_IPC_BYTES);
    const fileName = path.basename(canonicalPath);
    return {
      filePath: fileName,
      canWrite: false,
      fileName,
      extension: ext,
      base64: buf.toString('base64'),
      sizeBytes: buf.byteLength,
    } satisfies FileOpenResult;
  });

  handleAuthorized('dialog:open-dicom-folder', async (auth): Promise<DicomFolderOpenResult | null> => {
    const opts: Electron.OpenDialogOptions = {
      title: 'Open DICOM Series / Folder',
      properties: ['openDirectory'],
    };
    const result = studioWindow ? await dialog.showOpenDialog(studioWindow, opts) : await dialog.showOpenDialog(opts);
    if (result.canceled || result.filePaths.length === 0) return null;
    return openAuthorizedDicomFolderForWindow(result.filePaths[0], auth.webContentsId);
  });

  handleAuthorized('dicom:read-study-file', (auth, _e, req: unknown) => {
    const valid = assertValidDicomStudyFileRequest(req);
    return dicomStudyBroker.readFile({
      studyToken: valid.studyToken,
      fileName: valid.fileName,
      syncGeneration: valid.syncGeneration,
      role: auth.role,
      senderWebContentsId: auth.webContentsId,
      getActiveAudienceSync: () => syncCoordinator.getActiveDicomSyncForToken(valid.studyToken),
    });
  });

  handleAuthorized('dicom:verify-study-manifest', (auth, _e, req: unknown) => {
    const raw = req && typeof req === 'object' ? (req as { studyToken?: unknown; syncGeneration?: unknown }) : {};
    const studyToken = assertValidDicomStudyToken(raw.studyToken);
    let syncGeneration: number | undefined;
    if (raw.syncGeneration !== undefined) {
      if (typeof raw.syncGeneration !== 'number' || !Number.isInteger(raw.syncGeneration) || raw.syncGeneration < 0) {
        throw new Error('Invalid DICOM manifest syncGeneration.');
      }
      syncGeneration = raw.syncGeneration;
    }
    return dicomStudyBroker.verifyStudyManifest({
      studyToken,
      syncGeneration,
      role: auth.role,
      senderWebContentsId: auth.webContentsId,
      activeAudienceSync: syncCoordinator.getActiveDicomSyncForToken(studyToken),
    });
  });

  handleAuthorized('dicom:register-relay-study', (auth, _e, req: unknown) => {
    const valid = assertValidDicomRelayRegistration(req);
    return dicomStudyBroker.registerRelayStudy({
      ownerWindowId: auth.webContentsId,
      docId: valid.docId,
      fileManifest: valid.fileManifest,
    });
  });

  handleAuthorized('dicom:release-study', (auth, _e, studyToken: unknown) => {
    const validToken = assertValidDicomStudyToken(studyToken);
    return dicomStudyBroker.revokeStudy(validToken, auth.webContentsId);
  });

  onAuthorized('dicom:relay-slice-response', (auth, _e, res: unknown) => {
    const valid = assertValidDicomRelayResponse(res);
    dicomStudyBroker.resolveRelaySliceResponse(auth.webContentsId, valid);
  });

  onAuthorized('dicom:relay-manifest-response', (auth, _e, res: unknown) => {
    const valid = assertValidDicomRelayManifestResponse(res);
    dicomStudyBroker.resolveRelayManifestCheckResponse(auth.webContentsId, valid);
  });

  onAuthorized('audience:dicom-sync-status', (_auth, _e, status: unknown) => {
    const validStatus = assertValidDicomSyncStatus(status);
    const accepted = syncCoordinator.updateAudienceDicomSyncStatus(validStatus);
    if (accepted && studioWindow && !studioWindow.isDestroyed()) {
      studioWindow.webContents.send('audience:dicom-sync-status', accepted);
    }
  });

  handleAuthorized('file:read-authorized', async (auth, _e, fileToken: unknown) => {
    const cap = fileCapabilities.authorizeRead(fileToken, auth.webContentsId);
    const buf = await readFileWithinSizeLimit(cap.canonicalPath, resolveMaxIpcFileBytes(cap.extension));
    return {
      filePath: cap.fileName,
      fileToken: cap.token,
      canWrite: cap.canWrite,
      fileName: cap.fileName,
      extension: cap.extension,
      base64: buf.toString('base64'),
      sizeBytes: buf.byteLength,
    } satisfies FileOpenResult;
  });

  handleAuthorized('dialog:save-file', async (auth, _e, options: unknown): Promise<SaveFileResult | null> => {
    const safeOpts = assertValidSaveFileOptions(options);
    const opts: Electron.SaveDialogOptions = {
      defaultPath: safeOpts.defaultFileName,
      filters: safeOpts.filters,
    };
    const result = studioWindow ? await dialog.showSaveDialog(studioWindow, opts) : await dialog.showSaveDialog(opts);
    if (result.canceled || !result.filePath) return null;

    const validatedSavePath = validateRawFilePath(result.filePath);
    const ext = path.extname(validatedSavePath).replace('.', '').toLowerCase();
    const allowedExportExts = new Set<string>([
      ...safeOpts.filters.flatMap((f) => f.extensions),
      'pptx',
      'pdf',
      'png',
      'jpg',
      'jpeg',
      'sfsession',
      'dcm',
    ]);
    if (!allowedExportExts.has(ext)) {
      throw new Error(`Unsupported save extension: .${ext}`);
    }

    await safeWriteFileAtomic(validatedSavePath, safeOpts.buffer);
    const canonicalPath = fs.realpathSync(validatedSavePath);
    const fileName = path.basename(canonicalPath);

    if (WRITABLE_PRESENTATION_EXTENSIONS.has(ext)) {
      const cap = fileCapabilities.issueCapability({
        filePath: canonicalPath,
        ownerWindowId: auth.webContentsId,
        permissions: ['read', 'write'],
        scope: 'dialog-save',
        allowedExtensions: WRITABLE_PRESENTATION_EXTENSIONS,
      });
      const rec = fileCapabilities.registerTrustedRecentFile(cap.canonicalPath);
      const updatedSettings = await storageManager.updateSettings((cur) => ({
        ...cur,
        recentFiles: fileCapabilities.getPersistedRecentFiles(),
      }));
      broadcastSettingsChanged(updatedSettings);
      return {
        fileToken: cap.token,
        fileName: cap.fileName,
        extension: cap.extension,
        canWrite: true,
        recentId: rec.id,
      };
    }

    return {
      fileToken: '',
      fileName,
      extension: ext,
      canWrite: false,
    };
  });

  handleAuthorized('file:write-authorized', async (auth, _e, fileToken: unknown, base64: unknown) => {
    const buf = assertValidBase64Payload(base64);
    const cap = fileCapabilities.authorizeWrite(fileToken, auth.webContentsId);
    await safeWriteFileAtomic(cap.canonicalPath, buf);
    return true;
  });

  handleAuthorized('file:revoke-capability', (auth, _e, fileToken: unknown) => {
    return fileCapabilities.revokeToken(fileToken, auth.webContentsId);
  });

  handleAuthorized('file:open-recent', (auth, _e, recentId: unknown) => {
    const resolved = fileCapabilities.resolveTrustedRecentFile(recentId);
    return openAuthorizedFileForWindow({
      filePath: resolved.canonicalPath,
      ownerWindowId: auth.webContentsId,
      scope: 'recent',
      allowWrite: true,
      recordRecent: true,
    });
  });

  handleAuthorized('file:open-sample', (auth, _e, sampleName: unknown) => {
    const samplesDir = resolveSamplesDirectory();
    if (!samplesDir) {
      throw new Error('Samples directory is unavailable.');
    }
    const cleanName = assertValidSampleName(sampleName);
    const resolved = fileCapabilities.resolveSampleFile(samplesDir, cleanName);
    return openAuthorizedFileForWindow({
      filePath: resolved.canonicalPath,
      ownerWindowId: auth.webContentsId,
      scope: 'sample',
      allowWrite: false,
      recordRecent: false,
      allowedRoot: samplesDir,
    });
  });

  handleAuthorized('file:open-session-dialog', async (): Promise<SessionFileOpenResult | null> => {
    const opts: Electron.OpenDialogOptions = {
      title: 'Load Teaching Session',
      properties: ['openFile'],
      filters: [{ name: 'SlideFlow Teaching Session', extensions: ['sfsession'] }],
    };
    const result = studioWindow ? await dialog.showOpenDialog(studioWindow, opts) : await dialog.showOpenDialog(opts);
    if (result.canceled || result.filePaths.length === 0) return null;
    const validatedPath = validateRawFilePath(result.filePaths[0]);
    const canonicalPath = await fs.promises.realpath(validatedPath);
    const stat = await fs.promises.stat(canonicalPath);
    if (!stat.isFile()) {
      throw new Error('Selected session target is not a regular file.');
    }
    const ext = path.extname(canonicalPath).replace('.', '').toLowerCase();
    if (ext !== 'sfsession') {
      throw new Error(`Unsupported teaching session extension: .${ext || 'none'}`);
    }
    const MAX_SESSION_BYTES = 15 * 1024 * 1024;
    if (stat.size > MAX_SESSION_BYTES) {
      throw new Error(`Teaching session file exceeds maximum size (${MAX_SESSION_BYTES} bytes).`);
    }
    const json = await fs.promises.readFile(canonicalPath, 'utf8');
    if (Buffer.byteLength(json, 'utf8') > MAX_SESSION_BYTES) {
      throw new Error(`Teaching session file exceeds maximum size (${MAX_SESSION_BYTES} bytes).`);
    }
    return {
      fileName: path.basename(canonicalPath),
      json,
      sizeBytes: stat.size,
    };
  });

  handleAuthorized('dialog:confirm-overwrite', async (_auth, _e, fileName: unknown, reason: unknown) => {
    const safeArgs = assertValidConfirmOverwriteArgs(fileName, reason);
    const opts: Electron.MessageBoxOptions = {
      type: 'warning',
      title: 'Protect Original Presentation',
      message: `Overwrite "${safeArgs.fileName}"?`,
      detail: safeArgs.reason,
      buttons: ['Save as Copy (.pptx)', 'Overwrite Original', 'Cancel'],
      defaultId: 0,
      cancelId: 2,
    };
    const res = studioWindow ? await dialog.showMessageBox(studioWindow, opts) : await dialog.showMessageBox(opts);
    if (res.response === 0) return 'save-copy';
    if (res.response === 1) return 'overwrite';
    return 'cancel';
  });

  handleAuthorized('shell:open-external-safe', async (_auth, _e, url: unknown) => {
    if (typeof url !== 'string' || url.length === 0 || url.length > 2048) {
      return false;
    }
    try {
      const parsed = new URL(url);
      if (!ALLOWED_EXTERNAL_PROTOCOLS.has(parsed.protocol)) {
        return false;
      }
      const confirmOpts: Electron.MessageBoxOptions = {
        type: 'question',
        title: 'Open External Hyperlink',
        message: 'Open external link in your default browser?',
        detail: parsed.toString(),
        buttons: ['Cancel', 'Open Link'],
        defaultId: 0,
        cancelId: 0,
      };
      const res = studioWindow
        ? await dialog.showMessageBox(studioWindow, confirmOpts)
        : await dialog.showMessageBox(confirmOpts);
      if (res.response === 1) {
        await shell.openExternal(parsed.toString());
        return true;
      }
      return false;
    } catch {
      return false;
    }
  });

  handleAuthorized('onboarding:download-demo-video', async (_auth, _e, rawUrl: unknown) => {
    const MAX_BYTES = 50 * 1024 * 1024;
    if (typeof rawUrl !== 'string' || rawUrl.length === 0 || rawUrl.length > 2048) {
      return { ok: false, error: 'Invalid onboarding video URL.' };
    }

    const isAllowedEntryUrl = (u: URL) =>
      u.protocol === 'https:' &&
      u.hostname.toLowerCase() === 'github.com' &&
      u.pathname.startsWith('/sasagaber0-afk/MyRebo/releases/download/onboarding-videos-v1/');

    const isAllowedRedirectHost = (u: URL) => {
      if (u.protocol !== 'https:') return false;
      const host = u.hostname.toLowerCase();
      return (
        host === 'github.com' ||
        host === 'objects.githubusercontent.com' ||
        host === 'release-assets.githubusercontent.com'
      );
    };

    try {
      let currentUrl = new URL(rawUrl.trim());
      if (!isAllowedEntryUrl(currentUrl)) {
        return { ok: false, error: 'Blocked untrusted onboarding video source.' };
      }

      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 30_000);
      try {
        let response: Response | null = null;
        for (let hop = 0; hop < 4; hop++) {
          const res = await fetch(currentUrl.toString(), {
            method: 'GET',
            redirect: 'manual',
            signal: controller.signal,
            headers: { 'User-Agent': 'SlideFlowStudio-Onboarding/1.0' },
          });
          if (res.status >= 300 && res.status < 400) {
            const loc = res.headers.get('location');
            if (!loc) {
              return { ok: false, error: 'Redirect missing Location header.' };
            }
            const nextUrl = new URL(loc, currentUrl);
            if (!isAllowedRedirectHost(nextUrl)) {
              return { ok: false, error: 'Redirect target is outside the allowlisted GitHub asset origins.' };
            }
            currentUrl = nextUrl;
            continue;
          }
          response = res;
          break;
        }

        if (!response || !response.ok) {
          return {
            ok: false,
            error: `Demo clip not available yet (HTTP ${response?.status ?? 'no-response'}).`,
          };
        }

        const contentLen = Number(response.headers.get('content-length') || '0');
        if (Number.isFinite(contentLen) && contentLen > MAX_BYTES) {
          return { ok: false, error: 'Remote demo clip exceeds the 50 MB size limit.' };
        }

        const reader = response.body?.getReader();
        if (!reader) {
          const ab = await response.arrayBuffer();
          if (ab.byteLength > MAX_BYTES) {
            return { ok: false, error: 'Remote demo clip exceeds the 50 MB size limit.' };
          }
          return {
            ok: true,
            bytes: new Uint8Array(ab),
            mimeType: response.headers.get('content-type') || 'video/webm',
          };
        }

        const chunks: Uint8Array[] = [];
        let total = 0;
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!value) continue;
          total += value.byteLength;
          if (total > MAX_BYTES) {
            controller.abort();
            return { ok: false, error: 'Remote demo clip exceeded the 50 MB size limit.' };
          }
          chunks.push(value);
        }

        const combined = new Uint8Array(total);
        let offset = 0;
        for (const chunk of chunks) {
          combined.set(chunk, offset);
          offset += chunk.byteLength;
        }
        return {
          ok: true,
          bytes: combined,
          mimeType: response.headers.get('content-type') || 'video/webm',
        };
      } finally {
        clearTimeout(timeout);
      }
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : 'Network error downloading onboarding video.',
      };
    }
  });

  handleAuthorized('samples:list', (): SampleFileDescriptor[] => {
    const dir = resolveSamplesDirectory();
    if (!dir) return [];
    return fileCapabilities.listSampleFiles(dir);
  });

  handleAuthorized('displays:list', () => displayManager.getDisplays());
  handleAuthorized('displays:get-prefs', () => displayManager.getPreferences());
  handleAuthorized('displays:set-prefs', async (_auth, _e, prefs: unknown) => {
    const safePatch = assertValidDisplayPreferencesPatch(prefs);
    const next = displayManager.updatePreferences(safePatch);
    syncCoordinator.setControlAuthority(next.controlAuthority ?? 'shared');
    const updatedSettings = await storageManager.updateSettings((cur) => ({
      ...cur,
      displays: next,
    }));
    broadcastSettingsChanged(updatedSettings);
    if (audienceWindows.size > 0) {
      createOrUpdateAudienceWindows(next.windowedAudience);
    }
    return next;
  });

  handleAuthorized('audience:open', (_auth, _e, windowed: unknown) => {
    const displays = createOrUpdateAudienceWindows(windowed === true);
    return { ok: true, display: displays[0], displays };
  });

  handleAuthorized('audience:close', () => {
    closeAllAudienceWindows(false);
    clearCachedAudienceState();
  });

  onAuthorized('audience:sync', (_auth, _e, payload: unknown) => {
    const validPayload = assertValidAudienceSyncPayload(payload);
    const { outboundPayload } = syncCoordinator.processStudioSync(validPayload);
    const activeSnap = syncCoordinator.buildHydrationSnapshot();
    const activeSecondaryTokens = new Set<string>();
    if (activeSnap?.additionalDicomSyncs) {
      for (const secDesc of Object.values(activeSnap.additionalDicomSyncs)) {
        if (secDesc?.studyToken) {
          activeSecondaryTokens.add(secDesc.studyToken);
        }
      }
    }
    if (validPayload.dicomSync !== undefined) {
      const gen = validPayload.dicomSync ? validPayload.dicomSync.syncGeneration : Number.MAX_SAFE_INTEGER;
      dicomStudyBroker.cancelPendingRelayRequests({
        belowSyncGeneration: gen,
        excludeStudyTokens: activeSecondaryTokens,
      });
    } else if (validPayload.document && validPayload.document.sourceFormat !== 'dicom') {
      dicomStudyBroker.cancelPendingRelayRequests({
        excludeStudyTokens: activeSecondaryTokens,
      });
    }
    for (const entry of audienceWindows.values()) {
      if (!entry.replacing && !entry.win.isDestroyed()) {
        entry.win.webContents.send('audience:state', outboundPayload);
      }
    }
  });

  onAuthorized('audience:ready', (_auth, e) => {
    const snapshot = syncCoordinator.buildHydrationSnapshot();
    if (snapshot && !e.sender.isDestroyed()) {
      e.sender.send('audience:state', snapshot);
    }
  });

  onAuthorized('audience:metrics', (_auth, _e, metrics: unknown) => {
    const validMetrics = assertValidAudienceMetrics(metrics);
    if (studioWindow && !studioWindow.isDestroyed()) {
      studioWindow.webContents.send('audience:metrics', validMetrics);
    }
  });

  onAuthorized('audience:input', (auth, _e, ev: unknown) => {
    const validEvent = assertValidAudienceInput(ev);
    let senderDisplayId: number | null = null;
    for (const [dispId, entry] of audienceWindows.entries()) {
      if (!entry.win.isDestroyed() && entry.win.webContents.id === auth.webContentsId) {
        senderDisplayId = dispId;
        break;
      }
    }
    if (senderDisplayId === null) return;
    const interactiveIds = displayManager.getPreferences().interactiveDisplayIds ?? [];
    const decision = syncCoordinator.processAudienceInput(validEvent, {
      senderDisplayId,
      interactiveDisplayIds: interactiveIds,
    });
    if (decision.accepted && decision.event && studioWindow && !studioWindow.isDestroyed()) {
      studioWindow.webContents.send('audience:input', decision.event);
    }
  });

  handleAuthorized('settings:load', (auth) =>
    createSanitizedSettingsForRole(storageManager.loadSettings(), auth.role)
  );
  handleAuthorized('settings:save', async (_auth, _e, rawSettings: unknown) => {
    const merged = migrateAndValidateSettings(rawSettings);
    const myEpoch = ++settingsSaveEpoch;
    const saved = await storageManager.updateSettings(() => ({
      ...merged,
      // Main owns trusted recentFiles; never accept renderer-injected file paths.
      recentFiles: fileCapabilities.getPersistedRecentFiles(),
    }));
    if (myEpoch !== settingsSaveEpoch) {
      return;
    }
    displayManager.updatePreferences(saved.displays);
    syncCoordinator.setControlAuthority(saved.displays.controlAuthority ?? 'shared');
    updateManager?.updateSettings(saved.updates);
    broadcastSettingsChanged(saved);
  });

  handleAuthorized('updater:get-state', () => updateManager!.getState());
  handleAuthorized('updater:check', async () => updateManager!.checkForUpdates({ manual: true }));
  handleAuthorized('updater:download', async () => updateManager!.downloadUpdate());
  handleAuthorized('updater:install', async (_auth, _e, confirmEndPresentation: unknown) =>
    updateManager!.requestInstallAndRestart(confirmEndPresentation === true)
  );
  ipcMain.handle('updater:dismiss', async (event, version: unknown) => {
    ipcGuard.authorizeEvent('updater:dismiss', event);
    const clean = typeof version === 'string' && version.length <= 64 ? version : '';
    const snapshot = updateManager!.dismissUpdate(clean);
    const updatedSettings = await storageManager.updateSettings((cur) => ({
      ...cur,
      updates: { ...cur.updates, dismissedVersion: snapshot.dismissedVersion },
    }));
    if (studioWindow && !studioWindow.isDestroyed()) {
      studioWindow.webContents.send('settings:changed', createSanitizedSettingsForRole(updatedSettings, 'studio'));
    }
    const audienceSettings = createSanitizedSettingsForRole(updatedSettings, 'audience');
    for (const managed of audienceWindows.values()) {
      if (!managed.win.isDestroyed()) {
        managed.win.webContents.send('settings:changed', audienceSettings);
      }
    }
    return snapshot;
  });
  ipcMain.handle('updater:open-release', async (event) => {
    ipcGuard.authorizeEvent('updater:open-release', event);
    const safeUrl = updateManager!.getValidatedExternalUrl();
    if (!safeUrl || !validateUpdateSourceUrl(safeUrl).valid) {
      return false;
    }
    await shell.openExternal(safeUrl);
    return true;
  });
  onAuthorized('updater:set-presentation-active', (_auth, _e, active: unknown) => {
    updateManager?.setPresentationActive(active === true);
  });

  handleAuthorized('recovery:write', (auth, _e, entry: unknown) => {
    const validEntry = assertValidRecoveryEntry(entry);
    let trustedSource: { kind: 'file' | 'dicom-dir'; canonicalPath: string } | undefined;
    if (validEntry.sourceFileToken) {
      try {
        const cap = fileCapabilities.authorizeRead(validEntry.sourceFileToken, auth.webContentsId);
        trustedSource = { kind: 'file', canonicalPath: cap.canonicalPath };
      } catch {
        // Ignore expired or mismatched capability token
      }
    } else if (validEntry.sourceStudyToken) {
      const root = dicomStudyBroker.getDiskStudyRoot(validEntry.sourceStudyToken, auth.webContentsId);
      if (root) {
        trustedSource = { kind: 'dicom-dir', canonicalPath: root };
      }
    }
    if (!trustedSource) {
      trustedSource = storageManager.getRecoverySnapshot(validEntry.docId)?.trustedSource;
    }
    return storageManager.writeRecoverySnapshot({
      ...validEntry,
      ...(trustedSource ? { trustedSource } : {}),
    });
  });
  handleAuthorized('recovery:clear', (_auth, _e, docId: unknown) => {
    const validId = assertValidDocId(docId);
    return storageManager.clearRecoverySnapshot(validId);
  });
  handleAuthorized('recovery:list', () => storageManager.listRecoverySnapshots());
  handleAuthorized('recovery:clear-all', () => storageManager.clearAllRecoverySnapshots());
  handleAuthorized('recovery:reopen-source', async (auth, _e, docId: unknown): Promise<RecoveryReopenResult> => {
    const validId = assertValidDocId(docId);
    const snapshot = storageManager.getRecoverySnapshot(validId);
    const src = snapshot?.trustedSource;
    if (!src) {
      return {
        ok: false,
        missing: true,
        message: 'Original source location was not recorded for this recovery entry.',
      };
    }
    try {
      const validatedPath = validateRawFilePath(src.canonicalPath);
      if (!fs.existsSync(validatedPath) || fs.lstatSync(validatedPath).isSymbolicLink()) {
        return {
          ok: false,
          missing: true,
          message: 'Original source file or folder no longer exists or is unsafe to reopen.',
        };
      }
      const realTarget = await fs.promises.realpath(validatedPath);
      const st = await fs.promises.stat(realTarget);
      if (src.kind === 'dicom-dir') {
        if (!st.isDirectory()) {
          return { ok: false, missing: true, message: 'Original DICOM directory is missing.' };
        }
        const dicomFolder = openAuthorizedDicomFolderForWindow(realTarget, auth.webContentsId);
        return { ok: true, kind: 'dicom-dir', dicomFolder };
      }
      if (!st.isFile()) {
        return { ok: false, missing: true, message: 'Original file could not be found.' };
      }
      const file = await openAuthorizedFileForWindow({
        filePath: realTarget,
        ownerWindowId: auth.webContentsId,
        scope: 'recent',
        allowWrite: true,
        recordRecent: false,
      });
      return { ok: true, kind: 'file', file };
    } catch (err) {
      return {
        ok: false,
        missing: true,
        message: err instanceof Error ? err.message : String(err),
      };
    }
  });

  handleAuthorized('app:print', () => {
    if (studioWindow && !studioWindow.isDestroyed()) {
      studioWindow.webContents.print({ silent: false, printBackground: true });
    }
  });

  handleAuthorized('window:toggle-fullscreen', () => {
    if (!studioWindow || studioWindow.isDestroyed()) return false;
    const next = !studioWindow.isFullScreen();
    studioWindow.setFullScreen(next);
    return next;
  });

  handleAuthorized('window:get-fullscreen', () =>
    Boolean(studioWindow && !studioWindow.isDestroyed() && studioWindow.isFullScreen())
  );

  handleAuthorized('app:consume-pending-file', (auth) => {
    if (pendingFileToOpen && fs.existsSync(pendingFileToOpen)) {
      const target = pendingFileToOpen;
      pendingFileToOpen = null;
      return openAuthorizedFileForWindow({
        filePath: target,
        ownerWindowId: auth.webContentsId,
        scope: 'launch',
        allowWrite: true,
        recordRecent: true,
      });
    }
    return null;
  });

  handleAuthorized('app:consume-pending-dicom-folder', (auth) => {
    if (pendingDicomFolderToOpen && fs.existsSync(pendingDicomFolderToOpen)) {
      const target = pendingDicomFolderToOpen;
      pendingDicomFolderToOpen = null;
      if (fs.statSync(target).isDirectory()) {
        return openAuthorizedDicomFolderForWindow(target, auth.webContentsId);
      }
    }
    return null;
  });

  handleAuthorized('app:info', (auth) => ({
    version: app.getVersion(),
    platform: process.platform,
    arch: process.arch,
    windowRole: auth.role,
    cpuCores: Math.max(1, os.cpus().length),
    totalMemoryBytes: os.totalmem(),
    freeMemoryBytes: os.freemem(),
    resourceProfileOverride: parseResourceProfileOverride(process.env.SLIDEFLOW_RESOURCE_PROFILE),
    diagnosticsEnabled: Boolean(flightRecorder?.enabled),
  }));

  handleAuthorized('diagnostics:get-status', () =>
    flightRecorder
      ? flightRecorder.getStatus()
      : {
          enabled: false,
          sessionId: 'disabled',
          startedAtMs: 0,
          diagnosticsDir: path.join(app.getPath('userData'), 'diagnostics'),
          sampleCount: 0,
          incidentCount: 0,
          lastHeartbeatAgeMs: null,
          gpuStatus: 'unknown',
        }
  );

  onAuthorized('diagnostics:heartbeat', (auth, _e, payload: unknown) => {
    if (!flightRecorder?.enabled) return;
    const valid = assertValidDiagnosticHeartbeat(payload);
    if (valid.windowRole !== auth.role) return;
    flightRecorder.recordHeartbeat(valid);
  });

  handleAuthorized('diagnostics:mark-incident', (_auth, _e, note: unknown) => {
    if (!flightRecorder?.enabled) return null;
    const cleanNote = typeof note === 'string' && note.trim().length > 0 ? note : undefined;
    return flightRecorder.markIncident(cleanNote);
  });

  handleAuthorized('diagnostics:export-bundle', () =>
    flightRecorder
      ? flightRecorder.exportBundle()
      : {
          ok: false,
          incidentCount: 0,
          sampleCount: 0,
          redacted: true as const,
          message: 'Diagnostics Flight Recorder is disabled (launch with SLIDEFLOW_DIAGNOSTICS=1).',
        }
  );
}

app.on('web-contents-created', (_event, contents) => {
  contents.on('will-attach-webview', (e) => {
    e.preventDefault();
  });
});

app.on('open-file', (event, filePath) => {
  event.preventDefault();
  if (!hasSingleInstanceLock) return;
  openOrQueueFilePath(filePath);
});

if (hasSingleInstanceLock) {
  app.on('second-instance', (_event, commandLine) => {
    if (studioWindow && !studioWindow.isDestroyed()) {
      if (studioWindow.isMinimized()) studioWindow.restore();
      studioWindow.show();
      studioWindow.focus();
    }
    const launchedFile = extractLaunchFilePath(commandLine, {
      appPath: app.getAppPath(),
      existsSync: fs.existsSync,
      isDirectorySync: (p) => fs.statSync(p).isDirectory(),
      allowDirectories: true,
    });
    if (launchedFile) {
      openOrQueueFilePath(launchedFile);
    }
  });

  app.whenReady().then(async () => {
    const cspPolicy = buildRendererCsp(process.env.VITE_DEV_SERVER_URL);
    session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
      if (isTrustedCspTargetUrl(details.url)) {
        callback({
          responseHeaders: {
            ...details.responseHeaders,
            'Content-Security-Policy': [cspPolicy],
          },
        });
        return;
      }
      callback({ responseHeaders: details.responseHeaders });
    });

    storageManager = new StorageAndRecoveryManager(app.getPath('userData'));
    const diagEnabled = process.env.SLIDEFLOW_DIAGNOSTICS === '1';
    flightRecorder = new FlightRecorder({
      enabled: diagEnabled,
      appVersion: app.getVersion(),
      diagnosticsDir: path.join(app.getPath('userData'), 'diagnostics'),
      getWindowCount: () => BrowserWindow.getAllWindows().length,
    });
    if (diagEnabled) {
      try {
        flightRecorder.setGpuStatus(JSON.stringify(app.getGPUFeatureStatus()).slice(0, 300));
      } catch {
        flightRecorder.setGpuStatus('unavailable');
      }
      flightRecorder.start();
    }
    app.on('child-process-gone', (_e, details) => {
      flightRecorder?.recordChildProcessGone(details);
    });
    // Protected by single-instance lock AND executed before settings/recovery/IPC or any active save
    await storageManager.sweepAbandonedTempFiles();
    const settings = storageManager.loadSettings();
    fileCapabilities.seedTrustedRecentFiles(settings.recentFiles);
    displayManager = new DisplayManager(settings.displays);
    syncCoordinator.setControlAuthority(settings.displays.controlAuthority ?? 'shared');
    displayManager.init();

    displayManager.onChange((displays, reason) => {
      if (studioWindow && !studioWindow.isDestroyed()) {
        studioWindow.webContents.send('displays:changed', displays, reason);
      }
      if (audienceWindows.size === 0) return;

      if (reason.startsWith('display-removed:')) {
        for (const dispId of audienceWindows.keys()) {
          if (!displays.some((d) => d.id === dispId)) {
            syncCoordinator.handleDisplayDisconnected(dispId);
          }
        }
        if (displays.length > 0) {
          const singleDisplayOnly = displays.length === 1;
          if (singleDisplayOnly) {
            forcedSingleDisplayFallback = true;
          }
          const fallbackWindowed = singleDisplayOnly
            ? true
            : (lastRequestedAudienceWindowed ?? displayManager.getPreferences().windowedAudience);
          createOrUpdateAudienceWindows(fallbackWindowed, { preserveRequestedMode: singleDisplayOnly });
        } else {
          closeAllAudienceWindows(false);
        }
        return;
      }

      if (reason.startsWith('display-metrics-changed:')) {
        for (const [dispId, entry] of audienceWindows.entries()) {
          const updated = displays.find((d) => d.id === dispId);
          if (!updated || entry.replacing || entry.win.isDestroyed()) continue;
          entry.target = updated;
          if (entry.readyToShow) {
            displayManager.positionAudienceWindow(entry.win, entry.windowed, updated);
            sendMetricsForWindow(dispId, entry.win);
          }
        }
        return;
      }

      if (reason.startsWith('display-added:')) {
        const nextAllTargets = displayManager.resolveAudienceDisplays();
        const desiredWindowed = lastRequestedAudienceWindowed ?? displayManager.getPreferences().windowedAudience;
        const desiredTargets = desiredWindowed ? nextAllTargets.slice(0, 1) : nextAllTargets;
        const openIds = new Set(audienceWindows.keys());
        const targetSetChanged =
          desiredTargets.length !== openIds.size || desiredTargets.some((t) => !openIds.has(t.id));

        if (targetSetChanged || (forcedSingleDisplayFallback && displays.length > 1)) {
          forcedSingleDisplayFallback = false;
          createOrUpdateAudienceWindows(desiredWindowed);
        }
      }
    });

    const hasAppUpdateConfig =
      app.isPackaged && fs.existsSync(path.join(process.resourcesPath, 'app-update.yml'));
    const isMacSigned = process.platform === 'darwin' ? detectMacCodeSigned() : false;
    updateManager = new UpdateManager({
      currentVersion: app.getVersion(),
      platform: process.platform,
      isPackaged: app.isPackaged,
      isMacSigned,
      hasAppUpdateConfig,
      userDataDir: app.getPath('userData'),
      settings: settings.updates,
      onStateChanged: (snapshot) => {
        if (studioWindow && !studioWindow.isDestroyed()) {
          studioWindow.webContents.send('updater:state', snapshot);
        }
      },
      beforeQuitAndInstall: () => {
        closeAllAudienceWindows(true);
      },
    });

    registerIpcHandlers();
    buildAppMenu();

    const cliArg = extractLaunchFilePath(process.argv, {
      appPath: app.getAppPath(),
      existsSync: fs.existsSync,
      isDirectorySync: (p) => fs.statSync(p).isDirectory(),
      allowDirectories: true,
    });
    if (cliArg) {
      try {
        const validated = validateRawFilePath(cliArg);
        const realCliTarget = fs.realpathSync(validated);
        if (fs.statSync(realCliTarget).isDirectory()) {
          pendingDicomFolderToOpen = realCliTarget;
        } else {
          pendingFileToOpen = realCliTarget;
        }
      } catch {
        pendingFileToOpen = null;
        pendingDicomFolderToOpen = null;
      }
    }

    createStudioWindow();

    if (process.env.SLIDEFLOW_CI_SMOKE !== '1' && studioWindow) {
      studioWindow.webContents.once('did-finish-load', () => {
        updateManager?.scheduleStartupCheck();
      });
    }

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        createStudioWindow();
      }
    });
  });

  let didFlushBeforeQuit = false;
  app.on('before-quit', (event) => {
    const hasPending = Boolean(
      storageManager?.hasPendingWrites() || flightRecorder?.hasPendingWrites()
    );
    if (didFlushBeforeQuit || !hasPending) return;
    didFlushBeforeQuit = true;
    event.preventDefault();
    const timeoutPromise = new Promise<void>((resolve) => {
      setTimeout(resolve, 1500).unref();
    });
    void Promise.race([
      Promise.allSettled([
        storageManager?.flushPendingWrites() ?? Promise.resolve(),
        flightRecorder?.flushPendingWrites() ?? Promise.resolve(),
      ]),
      timeoutPromise,
    ]).finally(() => {
      app.quit();
    });
  });

  app.on('will-quit', () => {
    flightRecorder?.stop();
    clearCachedAudienceState();
    updateManager?.dispose();
    displayManager?.dispose();
  });
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
