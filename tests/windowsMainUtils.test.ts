import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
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

    expect(
      resolveRendererEntryUrl({
        distIndexPath: '/Applications/SlideFlow Studio.app/Contents/Resources/app.asar/dist/index.html',
        hash: '#audience',
      })
    ).toBe(
      'file:///Applications/SlideFlow%20Studio.app/Contents/Resources/app.asar/dist/index.html#audience'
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
});
