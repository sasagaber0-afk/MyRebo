import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({
  screen: {
    getPrimaryDisplay: () => ({
      id: 1,
      label: 'Primary',
      bounds: { x: 0, y: 0, width: 1920, height: 1080 },
      workArea: { x: 0, y: 0, width: 1920, height: 1040 },
      size: { width: 1920, height: 1080 },
      scaleFactor: 1,
      internal: true,
    }),
    getAllDisplays: () => [],
    on: () => undefined,
    removeListener: () => undefined,
  },
}));

import {
  boundsDiffer,
  computeAudienceBounds,
  computeStudioWindowBounds,
  DisplayManager,
  type ElectronDisplayLike,
  type PositionableWindow,
  type ScreenLike,
  shouldRecreateAudienceWindow,
  type WindowBounds,
} from '../src/main/displayManager';
import {
  isTempFileActive,
  SafeFileWriteError,
  safeWriteFileAtomic,
  sweepAbandonedTempFiles,
  TEMP_FILE_SUFFIX,
} from '../src/main/platform/safeFileWrite';
import {
  extractLaunchFilePath,
  resolveRendererEntryUrl,
} from '../src/main/platform/launchArgs';
import { StorageAndRecoveryManager } from '../src/main/recoveryManager';
import { DEFAULT_APP_SETTINGS } from '../src/shared/settings';
import { ICO_SIZES, parseIcoEntries, renderLogoPng } from '../scripts/generateIcon';

function makeErrnoError(code: string, message: string): Error & { code: string } {
  const err = new Error(message) as Error & { code: string };
  err.code = code;
  return err;
}

describe('T1 Platform Safety: safeWriteFileAtomic, launchArgs & StorageAndRecoveryManager', () => {
  let rootTmpDir: string;

  beforeAll(() => {
    rootTmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'slideflow-t1-test-'));
  });

  afterAll(() => {
    fs.rmSync(rootTmpDir, { recursive: true, force: true });
  });

  it('writes a new file cleanly on real filesystem and leaves no temp files', async () => {
    const dir = path.join(rootTmpDir, 'new-file');
    const target = path.join(dir, 'presentation.pptx');
    const payload = Buffer.from('PK\x03\x04SlideFlow-New-File-UTF8-عرض');

    await safeWriteFileAtomic(target, payload);

    expect(fs.readFileSync(target).equals(payload)).toBe(true);
    const leftoverTmp = fs.readdirSync(dir).filter((f) => f.endsWith(TEMP_FILE_SUFFIX));
    expect(leftoverTmp).toEqual([]);
  });

  it('atomically replaces an existing file on real filesystem with exact bytes', async () => {
    const dir = path.join(rootTmpDir, 'replace-existing');
    fs.mkdirSync(dir, { recursive: true });
    const target = path.join(dir, 'deck.pptx');
    fs.writeFileSync(target, 'ORIGINAL-V1-BYTES', 'utf8');

    await safeWriteFileAtomic(target, 'UPDATED-V2-BYTES');

    expect(fs.readFileSync(target, 'utf8')).toBe('UPDATED-V2-BYTES');
    const leftoverTmp = fs.readdirSync(dir).filter((f) => f.endsWith(TEMP_FILE_SUFFIX));
    expect(leftoverTmp).toEqual([]);
  });

  it('retries and succeeds across transient Windows EBUSY/EPERM/EACCES rename locks', async () => {
    const dir = path.join(rootTmpDir, 'transient-locks');
    fs.mkdirSync(dir, { recursive: true });
    const target = path.join(dir, 'onedrive-synced.pptx');
    fs.writeFileSync(target, 'OLD-VERSION', 'utf8');

    let renameAttempts = 0;
    const sleepCalls: number[] = [];

    await safeWriteFileAtomic(target, 'NEW-ONEDRIVE-VERSION', {
      retryDelaysMs: [1, 2, 3, 4],
      platform: 'win32',
      sleep: async (ms) => {
        sleepCalls.push(ms);
      },
      fsOps: {
        rename: async (oldPath, newPath) => {
          renameAttempts++;
          if (renameAttempts === 1) throw makeErrnoError('EBUSY', 'Windows Defender scanning');
          if (renameAttempts === 2) throw makeErrnoError('EPERM', 'OneDrive handle open');
          if (renameAttempts === 3) throw makeErrnoError('EACCES', 'Search indexer lock');
          await fs.promises.rename(oldPath, newPath);
        },
      },
    });

    expect(renameAttempts).toBe(4);
    expect(sleepCalls).toEqual([1, 2, 3]);
    expect(fs.readFileSync(target, 'utf8')).toBe('NEW-ONEDRIVE-VERSION');
    expect(fs.readdirSync(dir).filter((f) => f.endsWith(TEMP_FILE_SUFFIX))).toEqual([]);
  });

  it('preserves existing target file untouched and cleans up temp file when lock retries exhaust', async () => {
    const dir = path.join(rootTmpDir, 'persistent-lock');
    fs.mkdirSync(dir, { recursive: true });
    const target = path.join(dir, 'open-in-powerpoint.pptx');
    const original = Buffer.from('SACRED-ORIGINAL-CONTENT-MUST-NOT-BE-LOST');
    fs.writeFileSync(target, original);

    let renameAttempts = 0;
    let caught: unknown = null;
    try {
      await safeWriteFileAtomic(target, 'SHOULD-NOT-OVERWRITE', {
        retryDelaysMs: [1, 1, 1],
        platform: 'win32',
        sleep: async () => {},
        fsOps: {
          rename: async () => {
            renameAttempts++;
            throw makeErrnoError('EPERM', 'Locked by Microsoft PowerPoint');
          },
        },
      });
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(SafeFileWriteError);
    expect((caught as SafeFileWriteError).code).toBe('FILE_LOCKED');
    expect((caught as SafeFileWriteError).attempts).toBe(4);
    expect(renameAttempts).toBe(4);
    // Target file must still exist intact with identical bytes
    expect(fs.existsSync(target)).toBe(true);
    expect(fs.readFileSync(target).equals(original)).toBe(true);
    // Abandoned temp file must be cleaned up
    expect(fs.readdirSync(dir).filter((f) => f.endsWith(TEMP_FILE_SUFFIX))).toEqual([]);
  });

  it('preserves original file and cleans up temp file if write or fsync fails (e.g. ENOSPC)', async () => {
    const dir = path.join(rootTmpDir, 'sync-failure');
    fs.mkdirSync(dir, { recursive: true });
    const target = path.join(dir, 'settings.json');
    fs.writeFileSync(target, '{"theme":"dark"}', 'utf8');

    let caught: unknown = null;
    try {
      await safeWriteFileAtomic(target, '{"theme":"light"}', {
        fsOps: {
          open: async (filePath, flags) => {
            const real = await fs.promises.open(filePath, flags);
            return {
              writeFile: (buf) => real.writeFile(buf),
              sync: async () => {
                throw makeErrnoError('ENOSPC', 'No space left on device');
              },
              close: () => real.close(),
            };
          },
        },
      });
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(SafeFileWriteError);
    expect((caught as SafeFileWriteError).code).toBe('WRITE_FAILED');
    expect(fs.readFileSync(target, 'utf8')).toBe('{"theme":"dark"}');
    expect(fs.readdirSync(dir).filter((f) => f.endsWith(TEMP_FILE_SUFFIX))).toEqual([]);
  });

  it('serializes concurrent simultaneous writes without temp-filename collision and recovers queue after error', async () => {
    const dir = path.join(rootTmpDir, 'concurrent-writes');
    fs.mkdirSync(dir, { recursive: true });
    const target = path.join(dir, 'concurrent.json');
    const seenTempNames: string[] = [];

    const writes = Array.from({ length: 8 }, (_, idx) =>
      safeWriteFileAtomic(target, `payload-${idx}`, {
        platform: 'win32',
        fsOps: {
          open: async (filePath, flags) => {
            seenTempNames.push(path.basename(filePath));
            const real = await fs.promises.open(filePath, flags);
            return {
              writeFile: async (buf) => {
                if (idx === 1) {
                  await new Promise((r) => setTimeout(r, 15));
                }
                await real.writeFile(buf);
              },
              sync: () => real.sync(),
              close: () => real.close(),
            };
          },
        },
      })
    );

    await Promise.all(writes);

    expect(new Set(seenTempNames).size).toBe(8);
    expect(fs.readFileSync(target, 'utf8')).toBe('payload-7');
    expect(fs.readdirSync(dir).filter((f) => f.endsWith(TEMP_FILE_SUFFIX))).toEqual([]);

    // Confirm queue does not stay wedged if one middle write fails
    const p1 = safeWriteFileAtomic(target, 'after-ok-1');
    const p2 = safeWriteFileAtomic(target, 'fail-mid', {
      retryDelaysMs: [],
      fsOps: {
        rename: async () => {
          throw makeErrnoError('EIO', 'Simulated I/O error');
        },
      },
    }).catch((e) => e);
    const p3 = safeWriteFileAtomic(target, 'final-good');

    const [, midResult] = await Promise.all([p1, p2, p3]);
    expect(midResult).toBeInstanceOf(SafeFileWriteError);
    expect(fs.readFileSync(target, 'utf8')).toBe('final-good');
  });

  it('sweepAbandonedTempFiles deletes old temp files while protecting fresh and actively in-flight temp files', async () => {
    const dir = path.join(rootTmpDir, 'sweep-test');
    fs.mkdirSync(dir, { recursive: true });
    const target = path.join(dir, 'live.json');
    const staleTmp = path.join(dir, `stale.123${TEMP_FILE_SUFFIX}`);
    const freshTmp = path.join(dir, `fresh.124${TEMP_FILE_SUFFIX}`);
    const unrelatedFile = path.join(dir, 'keep.pptx');

    fs.writeFileSync(staleTmp, 'old');
    fs.writeFileSync(freshTmp, 'recent');
    fs.writeFileSync(unrelatedFile, 'deck');

    const now = Date.now();
    fs.utimesSync(staleTmp, new Date(now - 10 * 60 * 1000), new Date(now - 10 * 60 * 1000));
    fs.utimesSync(freshTmp, new Date(now - 1000), new Date(now - 1000));

    let enteredRename!: () => void;
    let unblockRename!: () => void;
    const renameReached = new Promise<void>((r) => {
      enteredRename = r;
    });
    const waitRename = new Promise<void>((r) => {
      unblockRename = r;
    });

    let activeTmpSeen = '';
    const inFlight = safeWriteFileAtomic(target, '{"ok":true}', {
      fsOps: {
        rename: async (oldPath, newPath) => {
          activeTmpSeen = oldPath;
          enteredRename();
          await waitRename;
          await fs.promises.rename(oldPath, newPath);
        },
      },
    });

    await renameReached;
    expect(isTempFileActive(activeTmpSeen)).toBe(true);

    // Even with minAgeMs=0 during an active write, only staleTmp is removed; active & non-temp stay untouched.
    const removedZero = await sweepAbandonedTempFiles(dir, { minAgeMs: 0, nowMs: now });
    expect(removedZero).toContain(staleTmp);
    expect(removedZero).not.toContain(activeTmpSeen);
    expect(fs.existsSync(activeTmpSeen)).toBe(true);
    expect(fs.existsSync(unrelatedFile)).toBe(true);

    unblockRename();
    await inFlight;

    // Fresh temp older-than-check: re-seed stale vs fresh age check
    fs.writeFileSync(staleTmp, 'old2');
    fs.utimesSync(staleTmp, new Date(now - 10 * 60 * 1000), new Date(now - 10 * 60 * 1000));
    fs.writeFileSync(freshTmp, 'fresh2');
    fs.utimesSync(freshTmp, new Date(now - 5000), new Date(now - 5000));

    const removedDefault = await sweepAbandonedTempFiles(dir, { minAgeMs: 5 * 60 * 1000, nowMs: now });
    expect(removedDefault).toEqual([staleTmp]);
    expect(fs.existsSync(freshTmp)).toBe(true);
    expect(fs.existsSync(unrelatedFile)).toBe(true);
    expect(fs.readFileSync(target, 'utf8')).toBe('{"ok":true}');
  });

  it('StorageAndRecoveryManager persists settings and recovery snapshots safely on real filesystem', async () => {
    const userDataDir = path.join(rootTmpDir, 'userdata');
    const mgr = new StorageAndRecoveryManager(userDataDir);

    const defaults = mgr.loadSettings();
    expect(defaults.theme).toBe(DEFAULT_APP_SETTINGS.theme);

    await mgr.saveSettings({
      ...defaults,
      theme: 'light',
      recentFiles: [{ filePath: 'C:\\Presentations\\Case 1.pptx', title: 'Case 1', openedAt: 1000, lastSlideIndex: 2 }],
    });

    const loaded = mgr.loadSettings();
    expect(loaded.theme).toBe('light');
    expect(loaded.recentFiles[0].filePath).toBe('C:\\Presentations\\Case 1.pptx');

    await mgr.writeRecoverySnapshot({
      docId: 'doc-1/test',
      title: 'Neuro CT',
      savedAt: 5000,
      documentJson: '{"slides":[]}',
    });
    const list = mgr.listRecoverySnapshots();
    expect(list).toHaveLength(1);
    expect(list[0].title).toBe('Neuro CT');

    const rootStale = path.join(userDataDir, `old${TEMP_FILE_SUFFIX}`);
    const recStale = path.join(userDataDir, 'recovery', `oldrec${TEMP_FILE_SUFFIX}`);
    fs.writeFileSync(rootStale, 'x');
    fs.writeFileSync(recStale, 'y');
    const past = new Date(Date.now() - 10 * 60 * 1000);
    fs.utimesSync(rootStale, past, past);
    fs.utimesSync(recStale, past, past);

    const swept = await mgr.sweepAbandonedTempFiles();
    expect(swept).toHaveLength(2);
    expect(fs.existsSync(path.join(userDataDir, 'slideflow-settings.json'))).toBe(true);
    expect(mgr.listRecoverySnapshots()).toHaveLength(1);

    mgr.clearRecoverySnapshot('doc-1/test');
    expect(mgr.listRecoverySnapshots()).toEqual([]);
  });

  it('resolveRendererEntryUrl builds valid file:/// URLs for Windows, Arabic, UNC, macOS, and dev URLs', () => {
    expect(
      resolveRendererEntryUrl({
        devServerUrl: 'http://localhost:5173',
        distIndexPath: 'ignored',
        hash: '#audience?displayId=1',
      })
    ).toBe('http://localhost:5173#audience?displayId=1');

    expect(
      resolveRendererEntryUrl({
        distIndexPath: 'C:\\Program Files\\SlideFlow Studio\\resources\\app.asar\\dist\\index.html',
        hash: '#audience?displayId=2&interactive=1',
      })
    ).toBe(
      'file:///C:/Program%20Files/SlideFlow%20Studio/resources/app.asar/dist/index.html#audience?displayId=2&interactive=1'
    );

    expect(
      resolveRendererEntryUrl({
        distIndexPath: 'C:\\Users\\مستخدم\\SlideFlow Studio\\dist\\index.html',
      })
    ).toBe(
      'file:///C:/Users/%D9%85%D8%B3%D8%AA%D8%AE%D8%AF%D9%85/SlideFlow%20Studio/dist/index.html'
    );

    expect(
      resolveRendererEntryUrl({
        distIndexPath: '\\\\FileServer\\Shared Decks\\dist\\index.html',
        hash: '#audience',
      })
    ).toBe('file://FileServer/Shared%20Decks/dist/index.html#audience');

    const macDistPath = '/Applications/SlideFlow Studio.app/Contents/Resources/app.asar/dist/index.html';
    const macResolvedUrl = resolveRendererEntryUrl({
      distIndexPath: macDistPath,
      hash: '#audience',
    });
    if (process.platform === 'win32') {
      // On Windows, path.resolve('/Applications/...') anchors to the current drive root via pathToFileURL
      expect(macResolvedUrl).toBe(`${pathToFileURL(path.resolve(macDistPath)).href}#audience`);
      expect(macResolvedUrl).toMatch(
        /^file:\/\/\/[A-Z]:\/Applications\/SlideFlow%20Studio\.app\/Contents\/Resources\/app\.asar\/dist\/index\.html#audience$/
      );
    } else {
      expect(macResolvedUrl).toBe(
        'file:///Applications/SlideFlow%20Studio.app/Contents/Resources/app.asar/dist/index.html#audience'
      );
    }

    const nativeArabicPath = path.join(os.tmpdir(), 'SlideFlow Studio عرض', 'dist', 'index.html');
    const nativeResolvedUrl = resolveRendererEntryUrl({
      distIndexPath: nativeArabicPath,
      hash: '#audience?displayId=3',
    });
    const parsedNativeUrl = new URL(nativeResolvedUrl);
    expect(parsedNativeUrl.protocol).toBe('file:');
    expect(parsedNativeUrl.hash).toBe('#audience?displayId=3');
    expect(nativeResolvedUrl).toContain('SlideFlow%20Studio%20%D8%B9%D8%B1%D8%B6/dist/index.html#audience?displayId=3');
    expect(path.normalize(fileURLToPath(nativeResolvedUrl.split('#')[0]))).toBe(
      path.normalize(path.resolve(nativeArabicPath))
    );
  });

  it('extractLaunchFilePath parses quoted, spaced, Arabic, and case-insensitive Windows & macOS CLI args', () => {
    const existing = new Set([
      'C:\\Users\\Test User\\محاضرات الأشعة\\CT Scan عرض.pptx',
      'D:\\Decks\\SLIDES.PDF',
      '/Users/tst/Presentations/case.ppsx',
    ]);

    expect(
      extractLaunchFilePath(
        [
          'C:\\Program Files\\SlideFlow Studio\\SlideFlow Studio.exe',
          '--squirrel-firstrun',
          '.',
          'C:\\not-supported\\readme.txt',
          '"C:\\Users\\Test User\\محاضرات الأشعة\\CT Scan عرض.pptx"',
        ],
        { existsSync: (p) => existing.has(p) }
      )
    ).toBe('C:\\Users\\Test User\\محاضرات الأشعة\\CT Scan عرض.pptx');

    expect(
      extractLaunchFilePath(
        ['SlideFlow Studio.exe', '--allow-file-access-from-files', 'D:\\Decks\\SLIDES.PDF'],
        { existsSync: (p) => existing.has(p) }
      )
    ).toBe('D:\\Decks\\SLIDES.PDF');

    expect(
      extractLaunchFilePath(
        ['electron', '/app/path', '/Users/tst/Presentations/case.ppsx'],
        { appPath: '/app/path', existsSync: (p) => existing.has(p) }
      )
    ).toBe('/Users/tst/Presentations/case.ppsx');

    expect(
      extractLaunchFilePath(
        ['SlideFlow Studio.exe', '--remote-debugging-port=9337'],
        { existsSync: (p) => existing.has(p) }
      )
    ).toBeNull();
  });

  it('extractLaunchFilePath handles Windows second-instance commandLine vectors accurately', () => {
    const existing = new Set([
      'E:\\Lectures 2026\\أشعة الصدر\\Chest_CT.pptm',
      'C:\\Cases\\Legacy97.ppt',
    ]);

    expect(
      extractLaunchFilePath(
        [
          'C:\\Users\\Doctor\\AppData\\Local\\Programs\\SlideFlow Studio\\SlideFlow Studio.exe',
          '--allow-file-access-from-files',
          '--user-data-dir=C:\\Users\\Doctor\\AppData\\Roaming\\SlideFlow Studio',
          '"E:\\Lectures 2026\\أشعة الصدر\\Chest_CT.pptm"',
        ],
        { existsSync: (p) => existing.has(p) }
      )
    ).toBe('E:\\Lectures 2026\\أشعة الصدر\\Chest_CT.pptm');

    expect(
      extractLaunchFilePath(
        ['SlideFlow Studio.exe', 'C:\\Cases\\Legacy97.ppt'],
        { existsSync: (p) => existing.has(p) }
      )
    ).toBe('C:\\Cases\\Legacy97.ppt');

    expect(
      extractLaunchFilePath(
        ['SlideFlow Studio.exe', '--original-process-start-time=13300000000'],
        { existsSync: (p) => existing.has(p) }
      )
    ).toBeNull();
  });

  it('extractLaunchFilePath accepts DICOM and medical media extensions while rejecting executable/script types', () => {
    const acceptCases = [
      ['SlideFlow Studio.exe', '"C:\\Studies\\CT Chest\\slice_01.DCM"'],
      ['SlideFlow Studio.exe', '\\\\PACS-SRV\\دراسات\\CT_001.dicom'],
      ['SlideFlow Studio', '/Users/doctor/cardiac/cine_loop.ima'],
      ['SlideFlow Studio', '/Users/doctor/echo.mp4'],
      ['SlideFlow Studio.exe', 'D:\\Lectures\\Doppler\\heart_sound.wav'],
      ['SlideFlow Studio.exe', 'D:\\Lectures\\Doppler\\ultrasound.webm'],
    ];
    for (const argv of acceptCases) {
      const expected = argv[1].replace(/^"|"$/g, '');
      expect(
        extractLaunchFilePath(argv, {
          existsSync: () => true,
        })
      ).toBe(expected);
    }

    const rejectCases = [
      ['SlideFlow Studio.exe', 'C:\\Temp\\payload.exe'],
      ['SlideFlow Studio.exe', 'C:\\Temp\\script.bat'],
      ['SlideFlow Studio.exe', 'C:\\Temp\\run.ps1'],
      ['SlideFlow Studio', '/tmp/plugin.js'],
      ['SlideFlow Studio', '/tmp/notes.txt'],
    ];
    for (const argv of rejectCases) {
      expect(
        extractLaunchFilePath(argv, {
          existsSync: () => true,
        })
      ).toBeNull();
    }
  });
});

function createMockScreen(initialDisplays: ElectronDisplayLike[]) {
  let displays = [...initialDisplays];
  const handlers: Record<string, Set<(...args: unknown[]) => void>> = {
    'display-added': new Set(),
    'display-removed': new Set(),
    'display-metrics-changed': new Set(),
  };

  const screenAdapter: ScreenLike = {
    getPrimaryDisplay: () => displays[0],
    getAllDisplays: () => displays,
    on: ((event: string, listener: (...args: unknown[]) => void) => {
      handlers[event]?.add(listener);
    }) as ScreenLike['on'],
    removeListener: ((event: string, listener: (...args: unknown[]) => void) => {
      handlers[event]?.delete(listener);
    }) as ScreenLike['removeListener'],
  };

  return {
    screenAdapter,
    setDisplays(next: ElectronDisplayLike[]) {
      displays = [...next];
    },
    emit(event: 'display-added' | 'display-removed' | 'display-metrics-changed', ...args: unknown[]) {
      for (const fn of [...(handlers[event] ?? [])]) {
        fn({}, ...args);
      }
    },
    listenerCount(event: 'display-added' | 'display-removed' | 'display-metrics-changed') {
      return handlers[event]?.size ?? 0;
    },
  };
}

function makeFakeWindow(opts?: {
  initialFullScreen?: boolean;
  simulateWinDpiDriftOnFirstSet?: boolean;
}) {
  let fullScreen = opts?.initialFullScreen ?? false;
  let currentBounds: WindowBounds = { x: 0, y: 0, width: 800, height: 600 };
  let setBoundsCount = 0;
  const callLog: string[] = [];

  const win: PositionableWindow = {
    isFullScreen: () => fullScreen,
    setFullScreen: (flag: boolean) => {
      fullScreen = flag;
      callLog.push(`setFullScreen(${String(flag)})`);
    },
    setBounds: (b: WindowBounds) => {
      setBoundsCount += 1;
      callLog.push(`setBounds(${b.x},${b.y},${b.width}x${b.height})`);
      if (opts?.simulateWinDpiDriftOnFirstSet && setBoundsCount === 1) {
        // Simulate Windows WM_DPICHANGED rescaling on the first cross-monitor setBounds call
        currentBounds = {
          x: b.x + 140,
          y: b.y,
          width: Math.round(b.width * 1.5),
          height: Math.round(b.height * 1.5),
        };
      } else {
        currentBounds = { ...b };
      }
    },
    getBounds: () => ({ ...currentBounds }),
  };

  return {
    win,
    getCallLog: () => callLog,
    getSetBoundsCount: () => setBoundsCount,
  };
}

describe('T3 Display Geometry, Mixed-DPI Positioning & Audience Lifecycle', () => {
  it('computeAudienceBounds handles standard, negative secondary coordinates, and small high-DPI workAreas', () => {
    const standardPrimary = {
      id: 1,
      label: 'Primary',
      bounds: { x: 0, y: 0, width: 1920, height: 1080 },
      workArea: { x: 0, y: 0, width: 1920, height: 1040 },
      size: { width: 1920, height: 1080 },
      scaleFactor: 1,
      isPrimary: true,
      internal: true,
    };
    expect(computeAudienceBounds(standardPrimary, true)).toEqual({
      x: 320,
      y: 160,
      width: 1280,
      height: 720,
    });
    expect(computeAudienceBounds(standardPrimary, false)).toEqual({
      x: 0,
      y: 0,
      width: 1920,
      height: 1080,
    });

    // Windows extended monitor positioned to the left and slightly above primary (negative DIP origin)
    const negativeSecondary = {
      id: 2,
      label: 'Projector Left',
      bounds: { x: -1920, y: -200, width: 1920, height: 1080 },
      workArea: { x: -1920, y: -200, width: 1920, height: 1040 },
      size: { width: 1920, height: 1080 },
      scaleFactor: 1.5,
      isPrimary: false,
      internal: false,
    };
    expect(computeAudienceBounds(negativeSecondary, true)).toEqual({
      x: -1600,
      y: -40,
      width: 1280,
      height: 720,
    });
    expect(computeAudienceBounds(negativeSecondary, false)).toEqual({
      x: -1920,
      y: -200,
      width: 1920,
      height: 1080,
    });

    // Small Windows high-DPI laptop workArea (e.g. 1280x720 at 150% DPI -> ~853x440 DIPs)
    const smallHighDpi = {
      id: 3,
      label: 'Compact Laptop',
      bounds: { x: 0, y: 0, width: 853, height: 480 },
      workArea: { x: 0, y: 0, width: 853, height: 380 },
      size: { width: 853, height: 480 },
      scaleFactor: 1.5,
      isPrimary: true,
      internal: true,
    };
    const clamped = computeAudienceBounds(smallHighDpi, true);
    expect(clamped.width).toBeLessThanOrEqual(smallHighDpi.workArea.width);
    expect(clamped.height).toBeLessThanOrEqual(smallHighDpi.workArea.height);
    expect(clamped.x).toBeGreaterThanOrEqual(smallHighDpi.workArea.x);
    expect(clamped.y).toBeGreaterThanOrEqual(smallHighDpi.workArea.y);
  });

  it('computeStudioWindowBounds preserves macOS defaults and clamps safely on high-DPI small Windows screens', () => {
    const macDefault = computeStudioWindowBounds({ x: 0, y: 25, width: 1440, height: 875 });
    expect(macDefault.minWidth).toBe(1024);
    expect(macDefault.minHeight).toBe(680);
    expect(macDefault.width).toBeLessThanOrEqual(1440);
    expect(macDefault.height).toBeLessThanOrEqual(875);

    // 1920x1080 Windows display at 175% scaling (~1097x577 usable workArea)
    const win175 = computeStudioWindowBounds({ x: 0, y: 0, width: 1097, height: 577 });
    expect(win175.minHeight).toBeLessThanOrEqual(577);
    expect(win175.height).toBeLessThanOrEqual(577);
    expect(win175.y + win175.height).toBeLessThanOrEqual(577);
    expect(win175.x + win175.width).toBeLessThanOrEqual(1097);
  });

  it('shouldRecreateAudienceWindow recreates only on missing, destroyed, or Windowed<->Fullscreen changes', () => {
    expect(shouldRecreateAudienceWindow(undefined, { windowed: true })).toBe(true);
    expect(shouldRecreateAudienceWindow({ windowed: true, isDestroyed: true }, { windowed: true })).toBe(true);
    expect(shouldRecreateAudienceWindow({ windowed: true, isDestroyed: false }, { windowed: false })).toBe(true);
    expect(shouldRecreateAudienceWindow({ windowed: false, isDestroyed: false }, { windowed: true })).toBe(true);
    expect(shouldRecreateAudienceWindow({ windowed: true, isDestroyed: false }, { windowed: true })).toBe(false);
    expect(shouldRecreateAudienceWindow({ windowed: false, isDestroyed: false }, { windowed: false })).toBe(false);
  });

  it('boundsDiffer compares rectangles accurately within tolerance', () => {
    const a = { x: 100, y: 200, width: 1280, height: 720 };
    expect(boundsDiffer(a, { x: 101, y: 199, width: 1280, height: 721 }, 2)).toBe(false);
    expect(boundsDiffer(a, { x: 105, y: 200, width: 1280, height: 720 }, 2)).toBe(true);
  });

  it('positionAudienceWindow settles Windows mixed-DPI WM_DPICHANGED drift and preserves macOS single-apply behavior', () => {
    const mock = createMockScreen([
      {
        id: 1,
        label: 'Primary 100%',
        bounds: { x: 0, y: 0, width: 1920, height: 1080 },
        workArea: { x: 0, y: 0, width: 1920, height: 1040 },
        size: { width: 1920, height: 1080 },
        scaleFactor: 1,
        internal: true,
      },
      {
        id: 2,
        label: '4K Projector 200%',
        bounds: { x: 1920, y: 0, width: 1920, height: 1080 },
        workArea: { x: 1920, y: 0, width: 1920, height: 1040 },
        size: { width: 1920, height: 1080 },
        scaleFactor: 2,
        internal: false,
      },
    ]);
    const dm = new DisplayManager({}, mock.screenAdapter);
    const target = dm.resolveAudienceDisplay()!;
    expect(target.id).toBe(2);

    // Windows mixed-DPI drift causes second setBounds call to settle exact target rectangle before fullscreen
    const winFake = makeFakeWindow({ simulateWinDpiDriftOnFirstSet: true });
    dm.positionAudienceWindow(winFake.win, false, target, 'win32');
    expect(winFake.getSetBoundsCount()).toBe(2);
    expect(winFake.win.getBounds()).toEqual({ x: 1920, y: 0, width: 1920, height: 1080 });
    expect(winFake.getCallLog()).toEqual([
      'setBounds(1920,0,1920x1080)',
      'setBounds(1920,0,1920x1080)',
      'setFullScreen(true)',
    ]);

    // Windows without drift does not make a redundant second setBounds call
    const winExactFake = makeFakeWindow({ simulateWinDpiDriftOnFirstSet: false });
    dm.positionAudienceWindow(winExactFake.win, true, target, 'win32');
    expect(winExactFake.getSetBoundsCount()).toBe(1);

    // macOS keeps single setBounds + setFullScreen(true) behavior
    const macFake = makeFakeWindow({ simulateWinDpiDriftOnFirstSet: true });
    dm.positionAudienceWindow(macFake.win, false, target, 'darwin');
    expect(macFake.getSetBoundsCount()).toBe(1);
    expect(macFake.getCallLog()).toEqual([
      'setBounds(1920,0,1920x1080)',
      'setFullScreen(true)',
    ]);

    // Fullscreen -> Windowed exits fullscreen before applying bounds
    const exitFsFake = makeFakeWindow({ initialFullScreen: true });
    dm.positionAudienceWindow(exitFsFake.win, true, target, 'win32');
    expect(exitFsFake.getCallLog()[0]).toBe('setFullScreen(false)');
    expect(exitFsFake.getCallLog()[1]).toBe('setBounds(2240,160,1280x720)');

    // Safely returns undefined when 0 displays are reported
    mock.setDisplays([]);
    expect(dm.positionAudienceWindow(exitFsFake.win, true, undefined, 'win32')).toBeUndefined();
  });

  it('DisplayManager handles disconnect fallback, hot-reconnect preference restore, metrics changes, and dispose cleanup', () => {
    const primary: ElectronDisplayLike = {
      id: 10,
      label: 'Built-in',
      bounds: { x: 0, y: 0, width: 1440, height: 900 },
      workArea: { x: 0, y: 25, width: 1440, height: 875 },
      size: { width: 1440, height: 900 },
      scaleFactor: 2,
      internal: true,
    };
    const projector: ElectronDisplayLike = {
      id: 20,
      label: 'Lecture Hall HDMI',
      bounds: { x: 1440, y: 0, width: 1920, height: 1080 },
      workArea: { x: 1440, y: 0, width: 1920, height: 1040 },
      size: { width: 1920, height: 1080 },
      scaleFactor: 1.25,
      internal: false,
    };

    const mock = createMockScreen([primary, projector]);
    const dm = new DisplayManager(
      {
        presenterDisplayId: 10,
        audienceDisplayId: 20,
        audienceDisplayIds: [20],
        interactiveDisplayIds: [20],
      },
      mock.screenAdapter
    );
    dm.init();
    expect(mock.listenerCount('display-added')).toBe(1);
    expect(mock.listenerCount('display-removed')).toBe(1);
    expect(mock.listenerCount('display-metrics-changed')).toBe(1);

    const events: string[] = [];
    dm.onChange((_displays, reason) => events.push(reason));

    // Disconnect external projector -> fallback cleanly to primary without stale preference IDs
    mock.setDisplays([primary]);
    mock.emit('display-removed', projector);
    expect(events.at(-1)).toBe('display-removed:20');
    expect(dm.getPreferences().audienceDisplayIds).toEqual([]);
    expect(dm.getPreferences().interactiveDisplayIds).toEqual([]);
    expect(dm.resolveAudienceDisplays().map((d) => d.id)).toEqual([10]);

    // DPI metrics change on primary reflects updated scaleFactor
    const primaryScaled = { ...primary, scaleFactor: 1.5 };
    mock.setDisplays([primaryScaled]);
    mock.emit('display-metrics-changed', primaryScaled);
    expect(events.at(-1)).toBe('display-metrics-changed:10');
    expect(dm.resolvePresenterDisplay()?.scaleFactor).toBe(1.5);

    // Reconnect projector -> remembered audience & interactive IDs restore automatically
    mock.setDisplays([primaryScaled, projector]);
    mock.emit('display-added', projector);
    expect(events.at(-1)).toBe('display-added:20');
    expect(dm.getPreferences().audienceDisplayIds).toEqual([20]);
    expect(dm.getPreferences().interactiveDisplayIds).toEqual([20]);
    expect(dm.resolveAudienceDisplays().map((d) => d.id)).toEqual([20]);

    // Explicit user preference change clears disconnect memory so removed monitor does not override user choice
    mock.setDisplays([primaryScaled]);
    mock.emit('display-removed', projector);
    dm.updatePreferences({ audienceDisplayIds: [10], audienceDisplayId: 10, interactiveDisplayIds: [] });
    mock.setDisplays([primaryScaled, projector]);
    mock.emit('display-added', projector);
    expect(dm.getPreferences().audienceDisplayIds).toEqual([10]);
    expect(dm.getPreferences().interactiveDisplayIds).toEqual([]);

    // dispose removes all screen listeners and stops notifying subscribers
    dm.dispose();
    expect(mock.listenerCount('display-added')).toBe(0);
    expect(mock.listenerCount('display-removed')).toBe(0);
    expect(mock.listenerCount('display-metrics-changed')).toBe(0);

    const countBefore = events.length;
    mock.emit('display-added', projector);
    expect(events.length).toBe(countBefore);
  });
});

describe('T5 Windows Icon & Packaging Configuration', () => {
  const repoRoot = path.resolve(__dirname, '..');

  it('provides a multi-resolution Windows icon.ico while preserving 512x512 icon.png identity', () => {
    const pngPath = path.join(repoRoot, 'build-resources', 'icon.png');
    const icoPath = path.join(repoRoot, 'build-resources', 'icon.ico');

    expect(fs.existsSync(pngPath)).toBe(true);
    expect(fs.existsSync(icoPath)).toBe(true);

    const pngBuf = fs.readFileSync(pngPath);
    expect(pngBuf.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))).toBe(true);
    expect(pngBuf.readUInt32BE(16)).toBe(512);
    expect(pngBuf.readUInt32BE(20)).toBe(512);
    expect(pngBuf.equals(renderLogoPng(512, 1))).toBe(true);

    const icoBuf = fs.readFileSync(icoPath);
    const entries = parseIcoEntries(icoBuf);
    expect(entries.map((e) => e.width)).toEqual([...ICO_SIZES]);
    for (const entry of entries) {
      expect(entry.width).toBe(entry.height);
      expect(entry.bitCount).toBe(32);
      expect(entry.pngWidth).toBe(entry.width);
      expect(entry.pngHeight).toBe(entry.height);
      expect(entry.byteLength).toBeGreaterThan(200);
    }
  });

  it('preserves macOS packaging/identity and configures assisted NSIS x64 packaging safely', () => {
    const pkgPath = path.join(repoRoot, 'package.json');
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));

    expect(pkg.name).toBe('slideflow-studio');
    expect(pkg.version).toBe('2.1.1-beta.1');
    expect(pkg.main).toBe('dist-electron/main/index.js');

    // Scripts & updater dependency
    expect(pkg.dependencies['electron-updater']).toBeTruthy();
    expect(pkg.scripts['package:mac']).toBe('npm run build && electron-builder --mac dmg zip --x64 --publish never && node scripts/ensureChannelUpdateYml.cjs');
    expect(pkg.scripts['package:mac:arm64']).toBe('npm run build && electron-builder --mac dmg zip --arm64 --publish never && node scripts/ensureChannelUpdateYml.cjs');
    expect(pkg.scripts['package:mac:x64']).toBe('npm run build && electron-builder --mac dmg zip --x64 --publish never && node scripts/ensureChannelUpdateYml.cjs');
    expect(pkg.scripts['package:win']).toBe('npm run build && electron-builder --win nsis --x64 --publish never && node scripts/ensureChannelUpdateYml.cjs');
    expect(pkg.scripts['package:win:dir']).toBe('npm run build && electron-builder --win --x64 --dir');
    expect(pkg.scripts['generate:icon']).toBe('npx tsx scripts/generateIcon.ts');
    expect(pkg.scripts['smoke:electron']).toBe('node scripts/smokeElectron.cjs');
    expect(pkg.scripts['verify:release-artifacts']).toBe('node scripts/verifyReleaseArtifacts.cjs');

    // Preserved identity, publish provider & macOS configuration
    const build = pkg.build;
    expect(build.appId).toBe('com.slideflow.studio');
    expect(build.productName).toBe('SlideFlow Studio');
    expect(build.publish).toEqual([
      {
        provider: 'github',
        owner: 'sasagaber0-afk',
        repo: 'MyRebo',
        releaseType: 'draft',
      },
    ]);
    expect(build.mac).toEqual({
      category: 'public.app-category.productivity',
      icon: 'build-resources/icon.png',
      artifactName: 'SlideFlow-Studio-${version}-${arch}.${ext}',
      target: [
        { target: 'dmg', arch: ['arm64', 'x64'] },
        { target: 'zip', arch: ['arm64', 'x64'] },
      ],
      identity: null,
    });
    expect(build.dmg.title).toBe('SlideFlow Studio ${version}');

    // Windows NSIS x64 configuration
    expect(build.win).toEqual({
      icon: 'build-resources/icon.ico',
      target: [{ target: 'nsis', arch: ['x64'] }],
      artifactName: 'SlideFlow-Studio-Setup-${version}-${arch}.${ext}',
    });
    expect(build.nsis).toEqual({
      oneClick: false,
      perMachine: false,
      allowToChangeInstallationDirectory: true,
      createDesktopShortcut: true,
      createStartMenuShortcut: true,
      shortcutName: 'SlideFlow Studio',
      deleteAppDataOnUninstall: false,
      installerIcon: 'build-resources/icon.ico',
      uninstallerIcon: 'build-resources/icon.ico',
      installerHeaderIcon: 'build-resources/icon.ico',
    });

    const exts = build.fileAssociations.map((a: { ext: string }) => a.ext);
    expect(exts).toEqual(['pptx', 'ppsx', 'pptm', 'ppt', 'pdf', 'dcm', 'dicom']);
  });
});

describe('T6 Cross-Platform GitHub Actions Workflow', () => {
  const repoRoot = path.resolve(__dirname, '..');

  it('maintains build-installers.yml (CI) and tag-gated release.yml (GitHub Releases) safely', () => {
    const workflowsDir = path.join(repoRoot, '.github', 'workflows');
    const workflowFiles = fs
      .readdirSync(workflowsDir)
      .filter((f) => f.endsWith('.yml') || f.endsWith('.yaml'))
      .sort();
    expect(workflowFiles).toEqual(['build-installers.yml', 'release.yml']);

    const ymlPath = path.join(workflowsDir, 'build-installers.yml');
    const raw = fs.readFileSync(ymlPath, 'utf8').replace(/\r\n/g, '\n');
    const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));

    expect(raw).toContain('macos-14');
    expect(raw).toContain('macos-15-intel');
    expect(raw).toContain('windows-latest');
    expect(raw).toContain('npm ci');
    expect(raw).toContain('npm test');
    expect(raw).toContain('retention-days: 14');
    expect(raw).toContain('if-no-files-found: error');
    expect(raw).toContain('!release/__uninstaller*');
    expect(raw).toContain('ci_verify_windows_native.cjs');

    const releaseYml = fs
      .readFileSync(path.join(workflowsDir, 'release.yml'), 'utf8')
      .replace(/\r\n/g, '\n');
    expect(releaseYml).toContain("tags:\n      - 'v*.*.*'");
    expect(releaseYml).toContain('contents: read');
    expect(releaseYml).toContain('contents: write');
    expect(releaseYml).toContain('verify:release-artifacts');
    expect(releaseYml).toContain('--target "${TARGET_SHA}"');
    expect(releaseYml).toContain('actions/setup-node@v4');
    expect(releaseYml).toContain('resolveUpdateMetadataFilenames');
    expect(releaseYml).toContain('!release/builder-*.yml');
    expect(releaseYml).toContain('--draft');
    expect(releaseYml).toContain('--prerelease');
    expect(releaseYml).toContain('SHA256SUMS.txt');

    for (const content of [raw, releaseYml]) {
      // Every `npm run <script>` referenced in the workflow must exist in package.json scripts
      const referencedScripts = Array.from(content.matchAll(/npm run ([a-zA-Z0-9:_-]+)/g)).map((m) => m[1]);
      for (const scriptName of referencedScripts) {
        expect(pkg.scripts).toHaveProperty(scriptName);
      }
      // Must not contain local machine paths or leaked tokens
      expect(content).not.toContain('/Users/');
      expect(content).not.toContain('C:\\Users\\');
      expect(content).not.toMatch(/ghp_|github_pat_|AKIA[0-9A-Z]{16}/);
    }

    const ciScripts = Array.from(raw.matchAll(/npm run ([a-zA-Z0-9:_-]+)/g)).map((m) => m[1]);
    expect(ciScripts).toEqual(
      expect.arrayContaining([
        'typecheck',
        'generate:icon',
        'generate:samples',
        'build',
        'smoke:electron',
        'verify:release-artifacts',
      ])
    );
    expect(raw).toContain('package:mac:arm64');
    expect(raw).toContain('package:mac:x64');
    expect(raw).toContain('package:win');
  });
});
