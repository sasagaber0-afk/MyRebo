import { app, BrowserWindow, dialog, ipcMain, Menu, shell } from 'electron';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { AnnotationItem, SlideFlowDocument } from '../shared/documentModel';
import type {
  AudienceInputEvent,
  AudienceMetrics,
  AudienceSyncPayload,
  DisplayDescriptor,
  FileOpenResult,
  RecoveryEntry,
  SaveFileOptions,
} from '../shared/ipc';
import { migrateAndValidateSettings, type AppSettings } from '../shared/settings';
import { validateUpdateSourceUrl } from '../shared/updater';
import { computeStudioWindowBounds, DisplayManager, shouldRecreateAudienceWindow } from './displayManager';
import { extractLaunchFilePath, resolveRendererEntryUrl } from './platform/launchArgs';
import { safeWriteFileAtomic } from './platform/safeFileWrite';
import { StorageAndRecoveryManager } from './recoveryManager';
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
let lastAudienceDoc: SlideFlowDocument | null = null;
let lastAudienceAnnotations: Record<string, AnnotationItem[]> = {};
let lastAudiencePdfBase64: string | null = null;
let lastAudiencePayload: AudienceSyncPayload | null = null;
let pendingFileToOpen: string | null = null;

let displayManager: DisplayManager;
let storageManager: StorageAndRecoveryManager;
let updateManager: UpdateManager | null = null;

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
    distIndexPath: path.join(__dirname, '../../dist/index.html'),
    hash,
  });
}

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

function openOrQueueFilePath(filePath: string): void {
  if (studioWindow && !studioWindow.isDestroyed()) {
    try {
      studioWindow.webContents.send('app:open-file', readFileAsResult(filePath));
    } catch {
      // Ignore unreadable launch file
    }
  } else {
    pendingFileToOpen = filePath;
  }
}

function readFileAsResult(filePath: string): FileOpenResult {
  const buf = fs.readFileSync(filePath);
  const ext = path.extname(filePath).replace('.', '').toLowerCase();
  return {
    filePath,
    fileName: path.basename(filePath),
    extension: ext,
    base64: buf.toString('base64'),
    sizeBytes: buf.byteLength,
  };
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
      sandbox: false,
    },
  });

  if (!isMac) {
    studioWindow.setMenuBarVisibility(false);
  }

  const url = getRendererEntryUrl('');
  void studioWindow.loadURL(url);

  studioWindow.webContents.on('did-finish-load', () => {
    void studioWindow?.webContents.setVisualZoomLevelLimits(1, 1);
  });

  studioWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

  studioWindow.on('app-command', (event, cmd) => {
    if (cmd === 'browser-backward' || cmd === 'browser-forward') {
      event.preventDefault();
    }
  });

  studioWindow.on('closed', () => {
    studioWindow = null;
    closeAllAudienceWindows(true);
  });
}

function sendMetricsForWindow(displayId: number, win: BrowserWindow): void {
  if (win.isDestroyed() || !studioWindow || studioWindow.isDestroyed()) return;
  const [w, h] = win.getContentSize();
  const metrics: AudienceMetrics = {
    displayId,
    width: Math.max(100, w || win.getBounds().width || 1280),
    height: Math.max(100, h || win.getBounds().height || 720),
  };
  studioWindow.webContents.send('audience:metrics', metrics);
}

function sendCachedAudienceState(win: BrowserWindow): void {
  if (win.isDestroyed() || !lastAudiencePayload) return;
  win.webContents.send('audience:state', {
    ...lastAudiencePayload,
    document: lastAudienceDoc,
    annotations: lastAudienceAnnotations,
    pdfBytesBase64: lastAudiencePdfBase64,
  });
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
          sandbox: false,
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
      win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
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
        if (!entry.replacing && audienceWindows.size === 0 && studioWindow && !studioWindow.isDestroyed()) {
          studioWindow.webContents.send('audience:closed');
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
            if (!studioWindow) return;
            const res = await openPresentationFileDialog();
            if (res) studioWindow.webContents.send('app:open-file', res);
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

async function openPresentationFileDialog(): Promise<FileOpenResult | null> {
  const opts: Electron.OpenDialogOptions = {
    title: 'Open Presentation or PDF',
    properties: ['openFile'],
    filters: [
      { name: 'Presentations & PDF', extensions: ['pptx', 'ppsx', 'pptm', 'ppt', 'pdf'] },
      { name: 'PowerPoint Files', extensions: ['pptx', 'ppsx', 'pptm', 'ppt'] },
      { name: 'PDF Documents', extensions: ['pdf'] },
    ],
  };
  const result = studioWindow ? await dialog.showOpenDialog(studioWindow, opts) : await dialog.showOpenDialog(opts);
  if (result.canceled || result.filePaths.length === 0) return null;
  return readFileAsResult(result.filePaths[0]);
}

function registerIpcHandlers(): void {
  ipcMain.handle('dialog:open-presentation', () => openPresentationFileDialog());

  ipcMain.handle('dialog:open-image', async () => {
    const opts: Electron.OpenDialogOptions = {
      title: 'Insert Image',
      properties: ['openFile'],
      filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'svg', 'webp', 'gif'] }],
    };
    const result = studioWindow ? await dialog.showOpenDialog(studioWindow, opts) : await dialog.showOpenDialog(opts);
    if (result.canceled || result.filePaths.length === 0) return null;
    return readFileAsResult(result.filePaths[0]);
  });

  ipcMain.handle('file:read-path', (_e, filePath: string) => {
    if (!fs.existsSync(filePath)) {
      throw new Error(`File not found: ${filePath}`);
    }
    return readFileAsResult(filePath);
  });

  ipcMain.handle('dialog:save-file', async (_e, options: SaveFileOptions) => {
    const opts: Electron.SaveDialogOptions = {
      defaultPath: options.defaultPath,
      filters: options.filters ?? [{ name: 'PowerPoint Presentation', extensions: ['pptx'] }],
    };
    const result = studioWindow ? await dialog.showSaveDialog(studioWindow, opts) : await dialog.showSaveDialog(opts);
    if (result.canceled || !result.filePath) return null;
    await safeWriteFileAtomic(result.filePath, Buffer.from(options.base64, 'base64'));
    return result.filePath;
  });

  ipcMain.handle('file:write-direct', async (_e, filePath: string, base64: string) => {
    await safeWriteFileAtomic(filePath, Buffer.from(base64, 'base64'));
    return true;
  });

  ipcMain.handle('dialog:confirm-overwrite', async (_e, fileName: string, reason: string) => {
    const opts: Electron.MessageBoxOptions = {
      type: 'warning',
      title: 'Protect Original Presentation',
      message: `Overwrite "${fileName}"?`,
      detail: reason,
      buttons: ['Save as Copy (.pptx)', 'Overwrite Original', 'Cancel'],
      defaultId: 0,
      cancelId: 2,
    };
    const res = studioWindow ? await dialog.showMessageBox(studioWindow, opts) : await dialog.showMessageBox(opts);
    if (res.response === 0) return 'save-copy';
    if (res.response === 1) return 'overwrite';
    return 'cancel';
  });

  ipcMain.handle('shell:open-external-safe', async (_e, url: string) => {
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

  ipcMain.handle('samples:list', () => {
    const devSamples = path.join(app.getAppPath(), 'samples');
    const prodSamples = path.join(process.resourcesPath, 'samples');
    const dir = fs.existsSync(devSamples) ? devSamples : fs.existsSync(prodSamples) ? prodSamples : null;
    if (!dir) return [];
    return fs
      .readdirSync(dir)
      .filter((name) => /\.(pptx|ppsx|pptm|pdf)$/i.test(name))
      .map((name) => ({ name, path: path.join(dir, name) }));
  });

  ipcMain.handle('displays:list', () => displayManager.getDisplays());
  ipcMain.handle('displays:get-prefs', () => displayManager.getPreferences());
  ipcMain.handle('displays:set-prefs', async (_e, prefs) => {
    const next = displayManager.updatePreferences(prefs);
    const settings = storageManager.loadSettings();
    settings.displays = next;
    await storageManager.saveSettings(settings);
    if (audienceWindows.size > 0) {
      createOrUpdateAudienceWindows(next.windowedAudience);
    }
    return next;
  });

  ipcMain.handle('audience:open', (_e, windowed: boolean) => {
    const displays = createOrUpdateAudienceWindows(windowed);
    return { ok: true, display: displays[0], displays };
  });

  ipcMain.handle('audience:close', () => {
    closeAllAudienceWindows(true);
  });

  ipcMain.on('audience:sync', (_e, payload: AudienceSyncPayload) => {
    if (payload.document !== undefined) {
      lastAudienceDoc = payload.document;
    }
    if (payload.annotations !== undefined) {
      lastAudienceAnnotations = payload.annotations;
    }
    if (payload.pdfBytesBase64 !== undefined) {
      lastAudiencePdfBase64 = payload.pdfBytesBase64;
    }
    lastAudiencePayload = {
      ...payload,
      document: lastAudienceDoc,
      annotations: lastAudienceAnnotations,
      pdfBytesBase64: lastAudiencePdfBase64,
    };
    for (const entry of audienceWindows.values()) {
      if (!entry.replacing && !entry.win.isDestroyed()) {
        entry.win.webContents.send('audience:state', payload);
      }
    }
  });

  ipcMain.on('audience:ready', (e) => {
    if (lastAudiencePayload) {
      e.sender.send('audience:state', {
        ...lastAudiencePayload,
        document: lastAudienceDoc,
        annotations: lastAudienceAnnotations,
        pdfBytesBase64: lastAudiencePdfBase64,
      });
    }
  });

  ipcMain.on('audience:metrics', (_e, metrics: AudienceMetrics) => {
    if (studioWindow && !studioWindow.isDestroyed()) {
      studioWindow.webContents.send('audience:metrics', metrics);
    }
  });

  ipcMain.on('audience:input', (_e, ev: AudienceInputEvent) => {
    if (studioWindow && !studioWindow.isDestroyed()) {
      studioWindow.webContents.send('audience:input', ev);
    }
  });

  ipcMain.handle('settings:load', () => storageManager.loadSettings());
  ipcMain.handle('settings:save', async (_e, settings: AppSettings) => {
    const merged = migrateAndValidateSettings(settings);
    await storageManager.saveSettings(merged);
    displayManager.updatePreferences(merged.displays);
    updateManager?.updateSettings(merged.updates);
    if (studioWindow && !studioWindow.isDestroyed()) {
      studioWindow.webContents.send('settings:changed', merged);
    }
    for (const managed of audienceWindows.values()) {
      if (!managed.win.isDestroyed()) {
        managed.win.webContents.send('settings:changed', merged);
      }
    }
  });

  ipcMain.handle('updater:get-state', () => updateManager!.getState());
  ipcMain.handle('updater:check', async () => updateManager!.checkForUpdates({ manual: true }));
  ipcMain.handle('updater:download', async () => updateManager!.downloadUpdate());
  ipcMain.handle('updater:install', async (_e, confirmEndPresentation: unknown) =>
    updateManager!.requestInstallAndRestart(confirmEndPresentation === true)
  );
  ipcMain.handle('updater:dismiss', async (_e, version: unknown) => {
    const clean = typeof version === 'string' && version.length <= 64 ? version : '';
    const snapshot = updateManager!.dismissUpdate(clean);
    const currentSettings = storageManager.loadSettings();
    currentSettings.updates.dismissedVersion = snapshot.dismissedVersion;
    await storageManager.saveSettings(currentSettings);
    if (studioWindow && !studioWindow.isDestroyed()) {
      studioWindow.webContents.send('settings:changed', currentSettings);
    }
    return snapshot;
  });
  ipcMain.handle('updater:open-release', async () => {
    const safeUrl = updateManager!.getValidatedExternalUrl();
    if (!safeUrl || !validateUpdateSourceUrl(safeUrl).valid) {
      return false;
    }
    await shell.openExternal(safeUrl);
    return true;
  });
  ipcMain.on('updater:set-presentation-active', (_e, active: unknown) => {
    updateManager?.setPresentationActive(active === true);
  });

  ipcMain.handle('recovery:write', (_e, entry: RecoveryEntry) => storageManager.writeRecoverySnapshot(entry));
  ipcMain.handle('recovery:clear', (_e, docId: string) => storageManager.clearRecoverySnapshot(docId));
  ipcMain.handle('recovery:list', () => storageManager.listRecoverySnapshots());
  ipcMain.handle('recovery:clear-all', () => storageManager.clearAllRecoverySnapshots());

  ipcMain.handle('app:print', () => {
    if (studioWindow && !studioWindow.isDestroyed()) {
      studioWindow.webContents.print({ silent: false, printBackground: true });
    }
  });

  ipcMain.handle('window:toggle-fullscreen', () => {
    if (!studioWindow || studioWindow.isDestroyed()) return false;
    const next = !studioWindow.isFullScreen();
    studioWindow.setFullScreen(next);
    return next;
  });

  ipcMain.handle('window:get-fullscreen', () =>
    Boolean(studioWindow && !studioWindow.isDestroyed() && studioWindow.isFullScreen())
  );

  ipcMain.handle('app:consume-pending-file', () => {
    if (pendingFileToOpen && fs.existsSync(pendingFileToOpen)) {
      const res = readFileAsResult(pendingFileToOpen);
      pendingFileToOpen = null;
      return res;
    }
    return null;
  });

  ipcMain.handle('app:info', (_e, role: 'studio' | 'audience') => ({
    version: app.getVersion(),
    platform: process.platform,
    arch: process.arch,
    windowRole: role,
  }));
}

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
    });
    if (launchedFile) {
      openOrQueueFilePath(launchedFile);
    }
  });

  app.whenReady().then(async () => {
    storageManager = new StorageAndRecoveryManager(app.getPath('userData'));
    // Protected by single-instance lock AND executed before settings/recovery/IPC or any active save
    await storageManager.sweepAbandonedTempFiles();
    const settings = storageManager.loadSettings();
    displayManager = new DisplayManager(settings.displays);
    displayManager.init();

    displayManager.onChange((displays, reason) => {
      if (studioWindow && !studioWindow.isDestroyed()) {
        studioWindow.webContents.send('displays:changed', displays, reason);
      }
      if (audienceWindows.size === 0) return;

      if (reason.startsWith('display-removed:')) {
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
    });
    if (cliArg) pendingFileToOpen = cliArg;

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

  app.on('will-quit', () => {
    updateManager?.dispose();
    displayManager?.dispose();
  });
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
