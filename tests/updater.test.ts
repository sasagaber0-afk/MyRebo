import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { StorageAndRecoveryManager } from '../src/main/recoveryManager';
import {
  createBlockMapBuffer,
  parseBlockMapBuffer,
  parseLatestYml,
  runDifferentialUpdateTransfer,
  sha512Base64,
} from '../src/main/updater/differentialSimulator';
import {
  createElectronUpdaterBackend,
  createFileUpdateLogger,
  UpdateManager,
  type UpdaterBackend,
  type UpdaterBackendCallbacks,
} from '../src/main/updater/updateManager';
import { DEFAULT_APP_SETTINGS, migrateAndValidateSettings } from '../src/shared/settings';
import {
  buildGithubReleaseUrl,
  buildMacDmgDownloadUrl,
  classifyUpdaterError,
  compareSemver,
  isNewerVersion,
  parseSemver,
  sanitizeReleaseNotes,
  shouldShowUpdateBanner,
  validateUpdateSourceUrl,
} from '../src/shared/updater';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const {
  resolveUpdateMetadataFilenames,
  verifyReleaseArtifacts,
} = require('../scripts/verifyReleaseArtifacts.cjs') as {
  resolveUpdateMetadataFilenames: (version: string) => {
    channel: string;
    winYml: string;
    macYml: string;
    isPrerelease: boolean;
  };
  verifyReleaseArtifacts: (opts: {
    platform: string;
    releaseDir: string;
    version: string;
    allowMissingYml?: boolean;
    minArtifactBytes?: number;
  }) => { version: string; summary: string[] };
};

const tempDirs: string[] = [];
const activeServers: http.Server[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

class MockUpdaterBackend implements UpdaterBackend {
  public callbacks: UpdaterBackendCallbacks | null = null;
  public checkCalls = 0;
  public downloadCalls = 0;
  public quitAndInstallCalls: Array<{ isSilent?: boolean; isForceRunAfter?: boolean }> = [];
  public configuredHistory: Array<{ allowPrerelease: boolean; channel: 'stable' | 'beta' }> = [];

  public onCheck: () => Promise<void> = async () => {};
  public onDownload: () => Promise<void> = async () => {};

  configure(config: { allowPrerelease: boolean; channel: 'stable' | 'beta' }): void {
    this.configuredHistory.push(config);
  }

  setCallbacks(callbacks: UpdaterBackendCallbacks): void {
    this.callbacks = callbacks;
  }

  async checkForUpdates(): Promise<void> {
    this.checkCalls += 1;
    await this.onCheck();
  }

  async downloadUpdate(): Promise<void> {
    this.downloadCalls += 1;
    await this.onDownload();
  }

  quitAndInstall(isSilent?: boolean, isForceRunAfter?: boolean): void {
    this.quitAndInstallCalls.push({ isSilent, isForceRunAfter });
  }
}

afterEach(async () => {
  while (activeServers.length > 0) {
    const srv = activeServers.pop()!;
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});

describe('Phase 7 — Auto-Updater Core, Security & Lifecycle', () => {
  it('1. accurately compares SemVer 2.0 versions including prerelease precedence', () => {
    expect(parseSemver('v2.1.0-beta.2')).toMatchObject({
      major: 2,
      minor: 1,
      patch: 0,
      prerelease: ['beta', 2],
      raw: '2.1.0-beta.2',
    });
    expect(compareSemver('2.0.0', '2.0.1')).toBe(-1);
    expect(compareSemver('2.1.0', '2.0.9')).toBe(1);
    expect(compareSemver('2.0.0', '2.0.0')).toBe(0);
    // Stable release has higher precedence than prerelease
    expect(compareSemver('2.1.0', '2.1.0-beta.5')).toBe(1);
    expect(compareSemver('2.1.0-beta.10', '2.1.0-beta.2')).toBe(1);
    expect(isNewerVersion('2.0.1', '2.0.0')).toBe(true);
    expect(isNewerVersion('2.0.0', '2.0.0')).toBe(false);
    expect(isNewerVersion('1.9.9', '2.0.0')).toBe(false);
  });

  it('2 & 3. transitions through available update with sanitized release notes and up-to-date states', async () => {
    const userData = await makeTempDir('sf-upd-avail-');
    const backend = new MockUpdaterBackend();
    const mgr = new UpdateManager({
      currentVersion: '2.0.0',
      platform: 'win32',
      isPackaged: true,
      hasAppUpdateConfig: true,
      userDataDir: userData,
      settings: { ...DEFAULT_APP_SETTINGS.updates },
      backend,
    });

    backend.onCheck = async () => {
      backend.callbacks!.onUpdateAvailable({
        version: '2.1.0',
        releaseNotes: '<p>Faster Arabic text layout<script>alert(1)</script></p><li>Fixed bug</li>',
        releaseDate: '2026-12-03T10:00:00Z',
        releasePageUrl: buildGithubReleaseUrl('2.1.0'),
      });
    };

    const availableSnap = await mgr.checkForUpdates({ manual: true });
    expect(availableSnap.status).toBe('available');
    expect(availableSnap.availableVersion).toBe('2.1.0');
    expect(availableSnap.releaseNotes).toContain('Faster Arabic text layout');
    expect(availableSnap.releaseNotes).not.toContain('<script>');
    expect(availableSnap.releasePageUrl).toBe('https://github.com/sasagaber0-afk/MyRebo/releases/tag/v2.1.0');

    backend.onCheck = async () => {
      backend.callbacks!.onUpdateNotAvailable({ version: '2.1.0' });
    };
    const upToDateSnap = await mgr.checkForUpdates({ manual: true });
    expect(upToDateSnap.status).toBe('up-to-date');
    expect(upToDateSnap.availableVersion).toBeNull();
    mgr.dispose();
  });

  it('4 & 5. streams real download progress events and classifies download failures safely', async () => {
    const userData = await makeTempDir('sf-upd-prog-');
    const backend = new MockUpdaterBackend();
    const observedPercents: number[] = [];

    const mgr = new UpdateManager({
      currentVersion: '2.0.0',
      platform: 'win32',
      isPackaged: true,
      hasAppUpdateConfig: true,
      userDataDir: userData,
      settings: { ...DEFAULT_APP_SETTINGS.updates },
      backend,
      onStateChanged: (s) => {
        if (s.status === 'downloading' && s.progress) {
          observedPercents.push(s.progress.percent);
        }
      },
    });

    backend.onCheck = async () => {
      backend.callbacks!.onUpdateAvailable({ version: '2.0.2' });
    };
    await mgr.checkForUpdates({ manual: true });

    backend.onDownload = async () => {
      backend.callbacks!.onDownloadProgress({
        percent: 42.5,
        transferred: 4_250_000,
        total: 10_000_000,
        bytesPerSecond: 1_200_000,
        isDifferential: true,
      });
      throw new Error('ERR_UPDATER_CHECKSUM_MISMATCH: sha512 mismatch\n  at internalStackLine');
    };

    const failSnap = await mgr.downloadUpdate();
    expect(observedPercents).toEqual([0, 42.5]);
    expect(failSnap.status).toBe('error');
    expect(failSnap.errorCode).toBe('ERR_CHECKSUM_MISMATCH');
    expect(failSnap.errorMessage).not.toContain('internalStackLine');
    mgr.dispose();
  });

  it('6 & 7. handles offline operation cleanly and allows retrying afterward', async () => {
    const userData = await makeTempDir('sf-upd-offline-');
    const backend = new MockUpdaterBackend();
    const mgr = new UpdateManager({
      currentVersion: '2.0.0',
      platform: 'win32',
      isPackaged: true,
      hasAppUpdateConfig: true,
      userDataDir: userData,
      settings: { ...DEFAULT_APP_SETTINGS.updates },
      backend,
    });

    backend.onCheck = async () => {
      const err = new Error('getaddrinfo ENOTFOUND github.com');
      (err as { code?: string }).code = 'ENOTFOUND';
      throw err;
    };

    const offlineSnap = await mgr.checkForUpdates({ manual: true });
    expect(offlineSnap.status).toBe('offline');
    expect(classifyUpdaterError({ code: 'ERR_INTERNET_DISCONNECTED', message: 'offline' }).isOffline).toBe(true);

    // Retry when back online succeeds
    backend.onCheck = async () => {
      backend.callbacks!.onUpdateAvailable({ version: '2.0.3' });
    };
    const retryCheck = await mgr.checkForUpdates({ manual: true });
    expect(retryCheck.status).toBe('available');
    expect(retryCheck.availableVersion).toBe('2.0.3');

    // First download fails offline, retry download succeeds
    backend.onDownload = async () => {
      throw new Error('net::ERR_INTERNET_DISCONNECTED');
    };
    const dlOffline = await mgr.downloadUpdate();
    expect(dlOffline.status).toBe('offline');

    backend.onDownload = async () => {
      backend.callbacks!.onUpdateDownloaded({ version: '2.0.3', downloadedFile: 'C:\\Temp\\update.exe' });
    };
    const dlRetry = await mgr.downloadUpdate();
    expect(dlRetry.status).toBe('ready');
    mgr.dispose();
  });

  it('8. prevents duplicate concurrent checks and duplicate concurrent downloads', async () => {
    const userData = await makeTempDir('sf-upd-dedup-');
    const backend = new MockUpdaterBackend();
    const mgr = new UpdateManager({
      currentVersion: '2.0.0',
      platform: 'win32',
      isPackaged: true,
      hasAppUpdateConfig: true,
      userDataDir: userData,
      settings: { ...DEFAULT_APP_SETTINGS.updates },
      backend,
    });

    backend.onCheck = async () => {
      await new Promise((r) => setTimeout(r, 25));
      backend.callbacks!.onUpdateAvailable({ version: '2.0.4' });
    };
    await Promise.all([
      mgr.checkForUpdates({ manual: true }),
      mgr.checkForUpdates({ manual: true }),
      mgr.checkForUpdates({ manual: true }),
    ]);
    expect(backend.checkCalls).toBe(1);

    backend.onDownload = async () => {
      await new Promise((r) => setTimeout(r, 25));
      backend.callbacks!.onUpdateDownloaded({ version: '2.0.4' });
    };
    await Promise.all([mgr.downloadUpdate(), mgr.downloadUpdate()]);
    expect(backend.downloadCalls).toBe(1);

    // Subsequent download call while already ready does not re-download
    await mgr.downloadUpdate();
    expect(backend.downloadCalls).toBe(1);
    mgr.dispose();
  });

  it('9, 10 & 11. supports dismiss/remind-later, restart confirmation, and blocks restart during active presentation or Smart Board sessions', async () => {
    const userData = await makeTempDir('sf-upd-guard-');
    const backend = new MockUpdaterBackend();
    let audienceCleanedUp = false;

    const mgr = new UpdateManager({
      currentVersion: '2.0.0',
      platform: 'win32',
      isPackaged: true,
      hasAppUpdateConfig: true,
      userDataDir: userData,
      settings: { ...DEFAULT_APP_SETTINGS.updates },
      backend,
      beforeQuitAndInstall: async () => {
        audienceCleanedUp = true;
      },
    });

    backend.onCheck = async () => {
      backend.callbacks!.onUpdateAvailable({ version: '2.0.5' });
    };
    await mgr.checkForUpdates({ manual: true });

    const dismissed = mgr.dismissUpdate('2.0.5');
    expect(dismissed.dismissedVersion).toBe('2.0.5');

    backend.onDownload = async () => {
      backend.callbacks!.onUpdateDownloaded({ version: '2.0.5' });
    };
    await mgr.downloadUpdate();

    // Presentation active -> refuses without explicit confirmation
    mgr.setPresentationActive(true);
    const blocked1 = await mgr.requestInstallAndRestart(false);
    expect(blocked1.started).toBe(false);
    expect(blocked1.reason).toBe('presentation-active');
    expect(backend.quitAndInstallCalls.length).toBe(0);
    expect(mgr.getState().restartRequiredConfirmation).toBe(true);

    // Audience window open alone -> also protects
    mgr.setPresentationActive(false);
    mgr.setAudienceWindowOpen(true);
    const blocked2 = await mgr.requestInstallAndRestart(false);
    expect(blocked2.started).toBe(false);
    expect(blocked2.reason).toBe('presentation-active');
    expect(backend.quitAndInstallCalls.length).toBe(0);

    // Explicit user confirmation closes Audience windows cleanly before quitAndInstall
    const confirmed = await mgr.requestInstallAndRestart(true);
    expect(confirmed.started).toBe(true);
    expect(confirmed.reason).toBe('installing');
    expect(audienceCleanedUp).toBe(true);
    expect(backend.quitAndInstallCalls).toEqual([{ isSilent: false, isForceRunAfter: true }]);
    mgr.dispose();
  });

  it('12. rejects untrusted, non-HTTPS, and mismatched GitHub repository update URLs', () => {
    expect(
      validateUpdateSourceUrl('https://github.com/sasagaber0-afk/MyRebo/releases/tag/v2.0.1').valid
    ).toBe(true);
    expect(
      validateUpdateSourceUrl(buildMacDmgDownloadUrl('2.0.1')).valid
    ).toBe(true);
    expect(
      validateUpdateSourceUrl('https://api.github.com/repos/sasagaber0-afk/MyRebo/releases/latest').valid
    ).toBe(true);

    expect(
      validateUpdateSourceUrl('http://github.com/sasagaber0-afk/MyRebo/releases/tag/v2.0.1').valid
    ).toBe(false);
    expect(
      validateUpdateSourceUrl('https://github.com/evil-actor/MyRebo/releases/tag/v2.0.1').valid
    ).toBe(false);
    expect(
      validateUpdateSourceUrl('https://attacker.example.com/update.exe').valid
    ).toBe(false);
    expect(validateUpdateSourceUrl('file:///Users/test/update.exe').valid).toBe(false);
    expect(validateUpdateSourceUrl('javascript:alert(1)').valid).toBe(false);
  });

  it('13. uses honest manual-DMG discovery on unsigned macOS and exposes secure preload/IPC boundaries', async () => {
    const userData = await makeTempDir('sf-upd-mac-');
    const mockFetch = (async () =>
      new Response(
        JSON.stringify({
          tag_name: 'v2.2.0',
          draft: false,
          prerelease: false,
          body: 'Improved macOS + Smart Board performance',
          published_at: '2026-12-03T12:00:00Z',
          html_url: 'https://github.com/sasagaber0-afk/MyRebo/releases/tag/v2.2.0',
          assets: [
            {
              name: 'SlideFlow-Studio-2.2.0-x64.dmg',
              browser_download_url:
                'https://github.com/sasagaber0-afk/MyRebo/releases/download/v2.2.0/SlideFlow-Studio-2.2.0-x64.dmg',
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )) as unknown as typeof fetch;

    const macBackend = new MockUpdaterBackend();
    const mgr = new UpdateManager({
      currentVersion: '2.0.0',
      platform: 'darwin',
      isPackaged: true,
      isMacSigned: false,
      hasAppUpdateConfig: true,
      userDataDir: userData,
      settings: { ...DEFAULT_APP_SETTINGS.updates },
      backend: macBackend,
      fetchImpl: mockFetch,
    });

    const snap = await mgr.checkForUpdates({ manual: true });
    expect(snap.deliveryMode).toBe('manual-dmg');
    expect(snap.canAutoInstall).toBe(false);
    expect(snap.status).toBe('available');
    expect(snap.availableVersion).toBe('2.2.0');
    expect(snap.downloadUrl).toBe(
      'https://github.com/sasagaber0-afk/MyRebo/releases/download/v2.2.0/SlideFlow-Studio-2.2.0-x64.dmg'
    );

    const installAttempt = await mgr.requestInstallAndRestart(true);
    expect(installAttempt.started).toBe(false);
    expect(installAttempt.reason).toBe('manual-download-only');
    expect(macBackend.quitAndInstallCalls.length).toBe(0);

    // Verify preload & main IPC never expose arbitrary URL update entrypoints or disable contextIsolation
    const repoRoot = path.resolve(__dirname, '..');
    const preloadSrc = fs.readFileSync(path.join(repoRoot, 'src/main/preload.ts'), 'utf8');
    const mainSrc = fs.readFileSync(path.join(repoRoot, 'src/main/index.ts'), 'utf8');
    expect(preloadSrc).toContain("openUpdateReleasePage: () => ipcRenderer.invoke('updater:open-release')");
    expect(preloadSrc).not.toContain('setFeedURL');
    expect(mainSrc).toContain('contextIsolation: true');
    expect(mainSrc).toContain('nodeIntegration: false');
    expect(mainSrc).toContain('validateUpdateSourceUrl(safeUrl)');
    mgr.dispose();
  });

  it('14. preserves user settings and update preferences cleanly across migrations and disk saves', async () => {
    const userData = await makeTempDir('sf-upd-settings-');
    const store = new StorageAndRecoveryManager(userData);
    const customSettings = migrateAndValidateSettings({
      theme: 'light',
      autosaveIntervalSec: 45,
      smartBoard: { toolbarScale: 'xl' },
      updates: {
        autoCheck: false,
        autoDownload: true,
        channel: 'beta',
        dismissedVersion: '2.0.1',
      },
    });
    await store.saveSettings(customSettings);

    const reloaded = store.loadSettings();
    expect(reloaded.theme).toBe('light');
    expect(reloaded.autosaveIntervalSec).toBe(45);
    expect(reloaded.smartBoard.toolbarScale).toBe('xl');
    expect(reloaded.updates).toEqual({
      autoCheck: false,
      autoDownload: true,
      channel: 'beta',
      dismissedVersion: '2.0.1',
    });
  });

  it('15. simulates Version A (2.0.0) -> Version B (2.0.1) differential HTTP 206 update, 404/500 full fallback, and SHA-512 tamper rejection', async () => {
    const workDir = await makeTempDir('sf-upd-sim-');
    const userData = path.join(workDir, 'userData');
    const store = new StorageAndRecoveryManager(userData);
    await store.saveSettings(
      migrateAndValidateSettings({ theme: 'light', autosaveIntervalSec: 25 })
    );

    // Synthesize Version A (~1.6 MB) and Version B (~1.6 MB) sharing ~90% of blocks
    const blockSize = 16 * 1024;
    const totalBlocks = 100;
    const verA = crypto.randomBytes(blockSize * totalBlocks);
    const verB = Buffer.from(verA);
    // Mutate only 8% of blocks in Version B (blocks 92..99)
    for (let b = 92; b < totalBlocks; b++) {
      crypto.randomBytes(blockSize).copy(verB, b * blockSize);
    }

    const verAPath = path.join(workDir, 'SlideFlow-Studio-Setup-2.0.0-x64.exe');
    await fsp.writeFile(verAPath, verA);
    const verABlockmap = createBlockMapBuffer(verA, 'file', blockSize);
    const verBBlockmap = createBlockMapBuffer(verB, 'file', blockSize);
    expect(parseBlockMapBuffer(verABlockmap).files[0].sizes.length).toBe(totalBlocks);

    const verBSha512 = sha512Base64(verB);
    let blockmapMode: 'ok' | '404' = 'ok';
    let rangeMode: '206' | '500' = '206';
    let tamperPayload = false;
    let rangeRequestsObserved = 0;

    const server = http.createServer((req, res) => {
      const reqPath = (req.url || '').split('?')[0];
      if (reqPath === '/latest.yml') {
        const yml = [
          'version: 2.0.1',
          'path: SlideFlow-Studio-Setup-2.0.1-x64.exe',
          `sha512: ${verBSha512}`,
          'releaseDate: 2026-12-03T13:00:00.000Z',
          'files:',
          '  - url: SlideFlow-Studio-Setup-2.0.1-x64.exe',
          `    sha512: ${verBSha512}`,
          `    size: ${verB.length}`,
        ].join('\n');
        expect(parseLatestYml(yml).version).toBe('2.0.1');
        res.writeHead(200, { 'Content-Type': 'text/yaml' });
        res.end(yml);
        return;
      }

      if (reqPath === '/SlideFlow-Studio-Setup-2.0.1-x64.exe.blockmap') {
        if (blockmapMode === '404') {
          res.writeHead(404);
          res.end('Not found');
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
        res.end(verBBlockmap);
        return;
      }

      if (reqPath === '/SlideFlow-Studio-Setup-2.0.1-x64.exe') {
        const payload = tamperPayload ? Buffer.concat([verB.subarray(0, verB.length - 4), Buffer.from('BAD!')]) : verB;
        const rangeHdr = req.headers.range;
        if (typeof rangeHdr === 'string' && rangeHdr.startsWith('bytes=')) {
          if (rangeMode === '500') {
            res.writeHead(500);
            res.end('Range failed');
            return;
          }
          const [sStr, eStr] = rangeHdr.replace('bytes=', '').split('-');
          const start = Number(sStr);
          const end = Number(eStr);
          const slice = payload.subarray(start, end + 1);
          rangeRequestsObserved += 1;
          res.writeHead(206, {
            'Content-Range': `bytes ${start}-${end}/${payload.length}`,
            'Content-Length': String(slice.length),
          });
          res.end(slice);
          return;
        }

        res.writeHead(200, { 'Content-Length': String(payload.length) });
        res.end(payload);
        return;
      }

      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    activeServers.push(server);
    const addr = server.address() as { port: number };
    const feedUrl = `http://127.0.0.1:${addr.port}/latest.yml`;

    // A) Real Differential Update path
    const diffOutDir = path.join(workDir, 'out-diff');
    const diffProgress: number[] = [];
    const diffRes = await runDifferentialUpdateTransfer({
      baseFilePath: verAPath,
      baseBlockmapBuffer: verABlockmap,
      latestYmlUrl: feedUrl,
      outputDir: diffOutDir,
      allowLocalhostForTest: true,
      onProgress: (p) => diffProgress.push(p.percent),
    });

    expect(diffRes.usedDifferential).toBe(true);
    expect(diffRes.fallbackToFull).toBe(false);
    expect(diffRes.sha512Verified).toBe(true);
    expect(diffRes.reusedBlocks).toBe(92);
    expect(diffRes.downloadedBlocks).toBe(8);
    expect(rangeRequestsObserved).toBeGreaterThanOrEqual(1);
    expect(diffRes.bytesDownloaded).toBeLessThan(verB.length * 0.25);
    expect(diffProgress[diffProgress.length - 1]).toBe(100);
    expect((await fsp.readFile(diffRes.filePath)).equals(verB)).toBe(true);

    // B) Full download fallback when blockmap returns 404
    blockmapMode = '404';
    const fallback404 = await runDifferentialUpdateTransfer({
      baseFilePath: verAPath,
      baseBlockmapBuffer: verABlockmap,
      latestYmlUrl: feedUrl,
      outputDir: path.join(workDir, 'out-fb-404'),
      allowLocalhostForTest: true,
    });
    expect(fallback404.usedDifferential).toBe(false);
    expect(fallback404.fallbackToFull).toBe(true);
    expect(fallback404.bytesDownloaded).toBe(verB.length);
    expect(fallback404.sha512Verified).toBe(true);

    // C) Full download fallback when HTTP Range returns 500
    blockmapMode = 'ok';
    rangeMode = '500';
    const fallback500 = await runDifferentialUpdateTransfer({
      baseFilePath: verAPath,
      baseBlockmapBuffer: verABlockmap,
      latestYmlUrl: feedUrl,
      outputDir: path.join(workDir, 'out-fb-500'),
      allowLocalhostForTest: true,
    });
    expect(fallback500.usedDifferential).toBe(false);
    expect(fallback500.fallbackToFull).toBe(true);
    expect(fallback500.bytesDownloaded).toBe(verB.length);
    expect(fallback500.sha512Verified).toBe(true);

    // D) Tampered SHA-512 payload rejected cleanly without corrupting Version A or settings
    tamperPayload = true;
    await expect(
      runDifferentialUpdateTransfer({
        baseFilePath: verAPath,
        baseBlockmapBuffer: verABlockmap,
        latestYmlUrl: feedUrl,
        outputDir: path.join(workDir, 'out-tampered'),
        allowLocalhostForTest: true,
      })
    ).rejects.toThrow(/ERR_UPDATER_CHECKSUM_MISMATCH/);

    // Verify existing Version A binary and user settings remain intact
    expect((await fsp.readFile(verAPath)).equals(verA)).toBe(true);
    const preserved = store.loadSettings();
    expect(preserved.theme).toBe('light');
    expect(preserved.autosaveIntervalSec).toBe(25);
  });

  it('16. enforces startup auto-check cooldown, logs updater diagnostics to disk, and completes end-to-end manager lifecycle', async () => {
    const workDir = await makeTempDir('sf-upd-e2e-');
    const userData = path.join(workDir, 'userData');
    const store = new StorageAndRecoveryManager(userData);
    await store.saveSettings(
      migrateAndValidateSettings({
        theme: 'light',
        updates: { autoCheck: true, autoDownload: false, channel: 'stable', dismissedVersion: null },
      })
    );

    const backend = new MockUpdaterBackend();
    const mgr = new UpdateManager({
      currentVersion: '2.0.0',
      platform: 'win32',
      isPackaged: true,
      hasAppUpdateConfig: true,
      userDataDir: userData,
      settings: store.loadSettings().updates,
      backend,
      checkCooldownMs: 60_000,
    });

    backend.onCheck = async () => {
      backend.callbacks!.onUpdateAvailable({ version: '2.0.1', releaseNotes: 'Patch notes' });
    };

    // First auto-check runs; immediate second auto-check respects cooldown; manual check bypasses cooldown
    await mgr.checkForUpdates({ manual: false });
    await mgr.checkForUpdates({ manual: false });
    expect(backend.checkCalls).toBe(1);

    await mgr.checkForUpdates({ manual: true });
    expect(backend.checkCalls).toBe(2);

    const logFile = path.join(userData, 'logs', 'updater.log');
    expect(fs.existsSync(logFile)).toBe(true);
    expect(fs.readFileSync(logFile, 'utf8')).toContain('Update available: v2.0.1');
    mgr.dispose();
  });

  it('17. keeps autoUpdater.allowDowngrade strictly false even when channel setter flips it', async () => {
    const userData = await makeTempDir('sf-upd-downgrade-');
    const log = createFileUpdateLogger(userData);
    let internalChannel: string | null = null;
    const fakeRawAutoUpdater = {
      autoDownload: true,
      autoInstallOnAppQuit: true,
      allowPrerelease: false,
      allowDowngrade: false,
      disableWebInstaller: false,
      disableDifferentialDownload: false,
      logger: null as unknown,
      get channel() {
        return internalChannel;
      },
      set channel(val: string | null) {
        internalChannel = val;
        // Simulate real electron-updater side effect where setting channel turns allowDowngrade = true
        (this as { allowDowngrade: boolean }).allowDowngrade = true;
      },
      setFeedURL: () => {},
      on: () => fakeRawAutoUpdater,
      checkForUpdates: async () => null,
      downloadUpdate: async () => [],
      quitAndInstall: () => {},
    } as unknown as Parameters<typeof createElectronUpdaterBackend>[1];

    const backend = createElectronUpdaterBackend(log, fakeRawAutoUpdater);
    backend.configure({ allowPrerelease: false, channel: 'stable' });
    expect(fakeRawAutoUpdater!.channel).toBe('latest');
    expect(fakeRawAutoUpdater!.allowDowngrade).toBe(false);

    backend.configure({ allowPrerelease: true, channel: 'beta' });
    expect(fakeRawAutoUpdater!.channel).toBe('beta');
    expect(fakeRawAutoUpdater!.allowDowngrade).toBe(false);
  });

  it('18. immediately hides floating update banner upon dismissal, persists across restarts, and resurfaces for newer releases', () => {
    const baseState = {
      currentVersion: '2.0.0',
      status: 'ready' as const,
      deliveryMode: 'auto-nsis' as const,
      canAutoInstall: true,
      channel: 'stable' as const,
      autoCheck: true,
      autoDownload: false,
      availableVersion: '2.0.1',
      releaseNotes: 'Fixes',
      releaseDate: null,
      downloadUrl: null,
      releasePageUrl: null,
      progress: null,
      downloadedFilePath: null,
      dismissedVersion: null,
      lastCheckedAt: Date.now(),
      errorMessage: null,
      errorCode: null,
      presentationActive: false,
      restartRequiredConfirmation: false,
    };

    expect(shouldShowUpdateBanner(baseState, null, false)).toBe(true);
    // Current-session dismissal immediately hides banner even before settings sync completes
    expect(shouldShowUpdateBanner({ ...baseState, dismissedVersion: '2.0.1' }, null, false)).toBe(false);
    // Persisted dismissal across restart stays hidden even if main state has dismissedVersion from settings
    expect(shouldShowUpdateBanner(baseState, '2.0.1', false)).toBe(false);
    // Newer version reappears cleanly
    expect(
      shouldShowUpdateBanner({ ...baseState, availableVersion: '2.0.2', dismissedVersion: '2.0.1' }, '2.0.1', false)
    ).toBe(true);
    // Active presentation suppresses banner regardless
    expect(shouldShowUpdateBanner(baseState, null, true)).toBe(false);

    const mainSrc = fs.readFileSync(path.resolve(__dirname, '../src/main/index.ts'), 'utf8');
    const dismissSlice = mainSrc.slice(
      mainSrc.indexOf("ipcMain.handle('updater:dismiss'"),
      mainSrc.indexOf("ipcMain.handle('updater:open-release'")
    );
    expect(dismissSlice).toContain("webContents.send('settings:changed'");
  });

  it('19. defers automatic startup checks and automatic background downloads while presentation is active', async () => {
    const userData = await makeTempDir('sf-upd-pres-defer-');
    const backend = new MockUpdaterBackend();
    const mgr = new UpdateManager({
      currentVersion: '2.0.0',
      platform: 'win32',
      isPackaged: true,
      hasAppUpdateConfig: true,
      userDataDir: userData,
      settings: { autoCheck: true, autoDownload: true, channel: 'stable', dismissedVersion: null },
      backend,
      autoCheckDelayMs: 20,
      checkCooldownMs: 0,
    });

    backend.onCheck = async () => {
      backend.callbacks!.onUpdateAvailable({ version: '2.0.1' });
    };
    backend.onDownload = async () => {
      backend.callbacks!.onUpdateDownloaded({ version: '2.0.1' });
    };

    // Case A: presentation already active before delayed startup check fires -> check is deferred
    mgr.setPresentationActive(true);
    mgr.scheduleStartupCheck();
    await new Promise((r) => setTimeout(r, 50));
    expect(backend.checkCalls).toBe(0);
    expect(backend.downloadCalls).toBe(0);

    // Ending presentation executes the deferred check + auto-download cleanly
    mgr.setPresentationActive(false);
    await new Promise((r) => setTimeout(r, 35));
    expect(backend.checkCalls).toBe(1);
    expect(backend.downloadCalls).toBe(1);

    // Case B: presentation activates while async check is in flight -> blocks automatic download until ended
    const backend2 = new MockUpdaterBackend();
    const mgr2 = new UpdateManager({
      currentVersion: '2.0.0',
      platform: 'win32',
      isPackaged: true,
      hasAppUpdateConfig: true,
      userDataDir: await makeTempDir('sf-upd-race-'),
      settings: { autoCheck: true, autoDownload: true, channel: 'stable', dismissedVersion: null },
      backend: backend2,
      checkCooldownMs: 0,
    });

    backend2.onCheck = async () => {
      // Teacher enters Smart Board / Presenter right before check completes!
      mgr2.setPresentationActive(true);
      backend2.callbacks!.onUpdateAvailable({ version: '2.0.2' });
    };
    backend2.onDownload = async () => {
      backend2.callbacks!.onUpdateDownloaded({ version: '2.0.2' });
    };

    // Manual check during presentation works cleanly without starting auto-download or restart
    await mgr2.checkForUpdates({ manual: true });
    expect(backend2.checkCalls).toBe(1);
    expect(backend2.downloadCalls).toBe(0);

    // Once presentation ends, deferred automatic download resumes safely
    mgr2.setPresentationActive(false);
    await new Promise((r) => setTimeout(r, 35));
    expect(backend2.downloadCalls).toBe(1);

    mgr.dispose();
    mgr2.dispose();
  });

  it('20. resolves stable, beta, and rc metadata filenames and validates fixture artifact sets without mutating package.json', async () => {
    expect(resolveUpdateMetadataFilenames('2.0.0')).toEqual({
      channel: 'latest',
      winYml: 'latest.yml',
      macYml: 'latest-mac.yml',
      isPrerelease: false,
    });
    expect(resolveUpdateMetadataFilenames('v2.1.0-beta.1')).toEqual({
      channel: 'beta',
      winYml: 'beta.yml',
      macYml: 'beta-mac.yml',
      isPrerelease: true,
    });
    expect(resolveUpdateMetadataFilenames('2.1.0-rc.2')).toEqual({
      channel: 'rc',
      winYml: 'rc.yml',
      macYml: 'rc-mac.yml',
      isPrerelease: true,
    });

    for (const version of ['2.0.0', '2.1.0-beta.1', '2.1.0-rc.2']) {
      const dir = await makeTempDir(`sf-rel-fix-${version}-`);
      const meta = resolveUpdateMetadataFilenames(version);
      const exeName = `SlideFlow-Studio-Setup-${version}-x64.exe`;
      const payload = Buffer.alloc(4096, 7);
      const bm = createBlockMapBuffer(payload, 'file', 1024);

      await fsp.writeFile(path.join(dir, exeName), payload);
      await fsp.writeFile(path.join(dir, `${exeName}.blockmap`), bm);
      await fsp.writeFile(
        path.join(dir, meta.winYml),
        `version: ${version}\npath: ${exeName}\nsha512: dummyhash==\n`
      );

      for (const arch of ['arm64', 'x64'] as const) {
        const dmgName = `SlideFlow-Studio-${version}-${arch}.dmg`;
        const zipName = `SlideFlow-Studio-${version}-${arch}.zip`;
        await fsp.writeFile(path.join(dir, dmgName), payload);
        await fsp.writeFile(path.join(dir, zipName), payload);
        await fsp.writeFile(path.join(dir, `${zipName}.blockmap`), bm);
      }
      await fsp.writeFile(
        path.join(dir, meta.macYml),
        `version: ${version}\nfiles:\n  - url: SlideFlow-Studio-${version}-arm64.zip\n    sha512: dummyarm==\n  - url: SlideFlow-Studio-${version}-x64.zip\n    sha512: dummyx64==\npath: SlideFlow-Studio-${version}-arm64.zip\nsha512: dummyarm==\n`
      );

      const res = verifyReleaseArtifacts({
        platform: 'all',
        releaseDir: dir,
        version,
        minArtifactBytes: 1024,
      });
      expect(res.version).toBe(version);
      expect(res.summary.join(' ')).toContain(meta.winYml);
      expect(res.summary.join(' ')).toContain(meta.macYml);
      expect(res.summary.join(' ')).toContain('arm64.zip');
      expect(res.summary.join(' ')).toContain('x64.zip');
    }

    // Mismatched channel filename (e.g., latest.yml instead of beta.yml for 2.1.0-beta.1) must fail
    const badDir = await makeTempDir('sf-rel-bad-');
    const payload = Buffer.alloc(4096, 1);
    const exeName = 'SlideFlow-Studio-Setup-2.1.0-beta.1-x64.exe';
    await fsp.writeFile(path.join(badDir, exeName), payload);
    await fsp.writeFile(path.join(badDir, `${exeName}.blockmap`), createBlockMapBuffer(payload, 'file', 1024));
    await fsp.writeFile(path.join(badDir, 'latest.yml'), `version: 2.1.0-beta.1\npath: ${exeName}\nsha512: abc==\n`);
    expect(() =>
      verifyReleaseArtifacts({
        platform: 'win',
        releaseDir: badDir,
        version: '2.1.0-beta.1',
        minArtifactBytes: 1024,
      })
    ).toThrow(/Missing required update metadata: beta\.yml/);
  });

  it('21. merges arm64 and x64 macOS update YAML files and validates single-arch vs multi-arch modes', async () => {
    const { createRequire } = await import('node:module');
    const req = createRequire(import.meta.url);
    const { mergeMacUpdateYamlContents } = req('../scripts/mergeMacUpdateYml.cjs') as {
      mergeMacUpdateYamlContents: (a: string, b: string) => {
        version: string;
        files: Array<{ url: string; sha512: string; size?: number }>;
        yaml: string;
      };
    };
    const armYml = [
      'version: 2.1.1-beta.1',
      'files:',
      '  - url: SlideFlow-Studio-2.1.1-beta.1-arm64.zip',
      '    sha512: armhash==',
      '    size: 123456',
      'path: SlideFlow-Studio-2.1.1-beta.1-arm64.zip',
      'sha512: armhash==',
      "releaseDate: '2026-12-08T23:00:00.000Z'",
    ].join('\n');
    const x64Yml = [
      'version: 2.1.1-beta.1',
      'files:',
      '  - url: SlideFlow-Studio-2.1.1-beta.1-x64.zip',
      '    sha512: x64hash==',
      '    size: 123999',
      'path: SlideFlow-Studio-2.1.1-beta.1-x64.zip',
      'sha512: x64hash==',
      "releaseDate: '2026-12-08T23:05:00.000Z'",
    ].join('\n');

    const merged = mergeMacUpdateYamlContents(armYml, x64Yml);
    expect(merged.version).toBe('2.1.1-beta.1');
    expect(merged.files).toHaveLength(2);
    expect(merged.yaml).toContain('SlideFlow-Studio-2.1.1-beta.1-arm64.zip');
    expect(merged.yaml).toContain('SlideFlow-Studio-2.1.1-beta.1-x64.zip');
    expect(() => mergeMacUpdateYamlContents(armYml, x64Yml.replace('2.1.1-beta.1', '2.1.0'))).toThrow(/version mismatch/);

    const dir = await makeTempDir('sf-mac-merge-');
    const payload = Buffer.alloc(4096, 3);
    const bm = createBlockMapBuffer(payload, 'file', 1024);
    for (const arch of ['arm64', 'x64'] as const) {
      await fsp.writeFile(path.join(dir, `SlideFlow-Studio-2.1.1-beta.1-${arch}.dmg`), payload);
      await fsp.writeFile(path.join(dir, `SlideFlow-Studio-2.1.1-beta.1-${arch}.zip`), payload);
      await fsp.writeFile(path.join(dir, `SlideFlow-Studio-2.1.1-beta.1-${arch}.zip.blockmap`), bm);
    }
    await fsp.writeFile(path.join(dir, 'beta-mac.yml'), merged.yaml);

    expect(verifyReleaseArtifacts({ platform: 'mac-arm64', releaseDir: dir, version: '2.1.1-beta.1', minArtifactBytes: 1024 }).summary[0]).toContain('mac-arm64');
    expect(verifyReleaseArtifacts({ platform: 'mac-x64', releaseDir: dir, version: '2.1.1-beta.1', minArtifactBytes: 1024 }).summary[0]).toContain('mac-x64');
    expect(verifyReleaseArtifacts({ platform: 'mac', releaseDir: dir, version: '2.1.1-beta.1', minArtifactBytes: 1024 }).summary).toHaveLength(3);
  });
});
