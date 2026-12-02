import { app, BrowserWindow, dialog, ipcMain, Menu, shell } from 'electron';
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
import type { AppSettings } from '../shared/settings';
import { DisplayManager } from './displayManager';
import { extractLaunchFilePath, resolveRendererEntryUrl } from './platform/launchArgs';
import { safeWriteFileAtomic } from './platform/safeFileWrite';
import { StorageAndRecoveryManager } from './recoveryManager';

app.setName('SlideFlow Studio');

const hasSingleInstanceLock = app.requestSingleInstanceLock();
if (!hasSingleInstanceLock) {
  app.quit();
}

let studioWindow: BrowserWindow | null = null;
const audienceWindows = new Map<number, BrowserWindow>();
let lastAudienceDoc: SlideFlowDocument | null = null;
let lastAudienceAnnotations: Record<string, AnnotationItem[]> = {};
let lastAudiencePdfBase64: string | null = null;
let lastAudiencePayload: AudienceSyncPayload | null = null;
let pendingFileToOpen: string | null = null;

let displayManager: DisplayManager;
let storageManager: StorageAndRecoveryManager;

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
  const { workArea } = presenterDisplay;

  studioWindow = new BrowserWindow({
    title: 'SlideFlow Studio',
    x: workArea.x + Math.round(workArea.width * 0.04),
    y: workArea.y + Math.round(workArea.height * 0.04),
    width: Math.min(1600, Math.round(workArea.width * 0.92)),
    height: Math.min(1000, Math.round(workArea.height * 0.92)),
    minWidth: 1024,
    minHeight: 680,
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

  studioWindow.on('closed', () => {
    studioWindow = null;
    for (const win of audienceWindows.values()) {
      if (!win.isDestroyed()) win.close();
    }
    audienceWindows.clear();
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

function createOrUpdateAudienceWindows(windowed: boolean): DisplayDescriptor[] {
  const allTargets = displayManager.resolveAudienceDisplays();
  const targets = windowed ? [allTargets[0]] : allTargets;
  const targetIds = new Set(targets.map((t) => t.id));
  const interactiveSet = new Set(displayManager.getPreferences().interactiveDisplayIds ?? []);

  // Close stale windows no longer selected
  for (const [dispId, win] of audienceWindows.entries()) {
    if (!targetIds.has(dispId)) {
      audienceWindows.delete(dispId);
      if (!win.isDestroyed()) win.close();
    }
  }

  const windowIcon = resolveWindowIconPath();
  for (const target of targets) {
    const isInteractive = interactiveSet.has(target.id);
    const existing = audienceWindows.get(target.id);
    if (!existing || existing.isDestroyed()) {
      const win = new BrowserWindow({
        title: isInteractive ? 'SlideFlow Smart Board Output' : 'SlideFlow Audience Display',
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
      audienceWindows.set(target.id, win);
      win.setMenuBarVisibility(false);
      win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      win.webContents.on('did-finish-load', () => {
        void win.webContents.setVisualZoomLevelLimits(1, 1);
      });
      const hash = `#audience?displayId=${target.id}&interactive=${isInteractive ? '1' : '0'}`;
      void win.loadURL(getRendererEntryUrl(hash));

      win.once('ready-to-show', () => {
        if (win.isDestroyed()) return;
        displayManager.positionAudienceWindow(win, windowed, target);
        win.show();
        sendMetricsForWindow(target.id, win);
        if (lastAudiencePayload) {
          win.webContents.send('audience:state', {
            ...lastAudiencePayload,
            document: lastAudienceDoc,
            annotations: lastAudienceAnnotations,
            pdfBytesBase64: lastAudiencePdfBase64,
          });
        }
      });

      win.on('resize', () => sendMetricsForWindow(target.id, win));
      win.on('closed', () => {
        audienceWindows.delete(target.id);
        if (audienceWindows.size === 0) {
          studioWindow?.webContents.send('audience:closed');
        }
      });
    } else {
      displayManager.positionAudienceWindow(existing, windowed, target);
      existing.show();
      sendMetricsForWindow(target.id, existing);
      if (lastAudiencePayload) {
        existing.webContents.send('audience:state', {
          ...lastAudiencePayload,
          document: lastAudienceDoc,
          annotations: lastAudienceAnnotations,
          pdfBytesBase64: lastAudiencePdfBase64,
        });
      }
    }
  }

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
    for (const win of audienceWindows.values()) {
      if (!win.isDestroyed()) win.close();
    }
    audienceWindows.clear();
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
    for (const win of audienceWindows.values()) {
      if (!win.isDestroyed()) {
        win.webContents.send('audience:state', payload);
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
    await storageManager.saveSettings(settings);
    displayManager.updatePreferences(settings.displays);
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
      studioWindow?.webContents.send('displays:changed', displays, reason);
      if (reason.startsWith('display-removed:') && audienceWindows.size > 0) {
        const remaining = displays.length;
        if (remaining > 0) {
          createOrUpdateAudienceWindows(remaining === 1 ? true : displayManager.getPreferences().windowedAudience);
        }
      }
    });

    registerIpcHandlers();
    buildAppMenu();

    const cliArg = extractLaunchFilePath(process.argv, {
      appPath: app.getAppPath(),
      existsSync: fs.existsSync,
    });
    if (cliArg) pendingFileToOpen = cliArg;

    createStudioWindow();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        createStudioWindow();
      }
    });
  });
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
