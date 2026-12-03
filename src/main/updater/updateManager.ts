import fs from 'node:fs';
import path from 'node:path';
import type { UpdateSettings } from '../../shared/settings';
import {
  buildGithubReleaseUrl,
  buildMacDmgDownloadUrl,
  classifyUpdaterError,
  GITHUB_API_RELEASES_URL,
  GITHUB_RELEASE_OWNER,
  GITHUB_RELEASE_REPO,
  isNewerVersion,
  isPrereleaseVersion,
  parseSemver,
  sanitizeReleaseNotes,
  type InstallUpdateResult,
  type UpdateDeliveryMode,
  type UpdateProgressInfo,
  type UpdateStateSnapshot,
  validateUpdateSourceUrl,
} from '../../shared/updater';

export interface BackendUpdateInfo {
  version: string;
  releaseNotes?: unknown;
  releaseDate?: string | null;
  downloadUrl?: string | null;
  releasePageUrl?: string | null;
  isDifferential?: boolean;
}

export interface UpdaterBackendCallbacks {
  onChecking: () => void;
  onUpdateAvailable: (info: BackendUpdateInfo) => void;
  onUpdateNotAvailable: (info: { version?: string }) => void;
  onDownloadProgress: (progress: UpdateProgressInfo) => void;
  onUpdateDownloaded: (info: { version: string; downloadedFile?: string }) => void;
  onError: (err: unknown) => void;
}

export interface UpdaterBackend {
  configure: (config: { allowPrerelease: boolean; channel: 'stable' | 'beta' }) => void;
  setCallbacks: (callbacks: UpdaterBackendCallbacks) => void;
  checkForUpdates: () => Promise<void>;
  downloadUpdate: () => Promise<void>;
  quitAndInstall: (isSilent?: boolean, isForceRunAfter?: boolean) => void;
}

export interface UpdateLogger {
  info: (msg: string) => void;
  warn: (msg: string) => void;
  error: (msg: string) => void;
}

export function createFileUpdateLogger(userDataDir: string): UpdateLogger {
  const logsDir = path.join(userDataDir, 'logs');
  const logFile = path.join(logsDir, 'updater.log');
  const write = (level: 'INFO' | 'WARN' | 'ERROR', msg: string): void => {
    try {
      fs.mkdirSync(logsDir, { recursive: true });
      const cleanLine = String(msg).replace(/\r?\n/g, ' ').slice(0, 600);
      fs.appendFileSync(logFile, `[${new Date().toISOString()}] [${level}] ${cleanLine}\n`, 'utf8');
    } catch {
      // Never throw on diagnostic log write failures
    }
  };
  return {
    info: (msg) => write('INFO', msg),
    warn: (msg) => write('WARN', msg),
    error: (msg) => write('ERROR', msg),
  };
}

type RawAutoUpdater = typeof import('electron-updater').autoUpdater;

export function createElectronUpdaterBackend(
  log: UpdateLogger,
  autoUpdaterOverride?: RawAutoUpdater
): UpdaterBackend {
  // Lazy require so Vitest / shared helpers stay decoupled from Electron runtime
  const autoUpdater: RawAutoUpdater =
    autoUpdaterOverride ??
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    (require('electron-updater') as typeof import('electron-updater')).autoUpdater;

  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = false;
  autoUpdater.allowDowngrade = false;
  autoUpdater.disableWebInstaller = true;
  autoUpdater.disableDifferentialDownload = false;

  let callbacks: UpdaterBackendCallbacks | null = null;
  let isDifferentialActive = false;

  autoUpdater.logger = {
    info: (m?: unknown) => {
      const text = String(m ?? '');
      if (text.includes('Download block maps')) {
        isDifferentialActive = true;
      } else if (text.includes('Cannot download differentially') || text.includes('fallback to full')) {
        isDifferentialActive = false;
      }
      log.info(text);
    },
    warn: (m?: unknown) => log.warn(String(m ?? '')),
    error: (m?: unknown) => log.error(String(m ?? '')),
  };

  autoUpdater.on('checking-for-update', () => {
    isDifferentialActive = false;
    callbacks?.onChecking();
  });

  autoUpdater.on('update-available', (info) => {
    const version = String(info.version ?? '').replace(/^v/, '');
    callbacks?.onUpdateAvailable({
      version,
      releaseNotes: info.releaseNotes,
      releaseDate: info.releaseDate ?? null,
      releasePageUrl: buildGithubReleaseUrl(version),
    });
  });

  autoUpdater.on('update-not-available', (info) => {
    callbacks?.onUpdateNotAvailable({ version: info?.version });
  });

  autoUpdater.on('download-progress', (p) => {
    const total = Number(p.total ?? 0);
    const transferred = Number(p.transferred ?? 0);
    callbacks?.onDownloadProgress({
      percent: Math.max(0, Math.min(100, Number(p.percent ?? 0))),
      transferred,
      total,
      bytesPerSecond: Number(p.bytesPerSecond ?? 0),
      isDifferential: isDifferentialActive,
    });
  });

  autoUpdater.on('update-downloaded', (ev) => {
    const version = String(ev.version ?? '').replace(/^v/, '');
    callbacks?.onUpdateDownloaded({
      version,
      downloadedFile: ev.downloadedFile,
    });
  });

  autoUpdater.on('error', (err) => {
    callbacks?.onError(err);
  });

  return {
    configure: ({ allowPrerelease, channel }) => {
      autoUpdater.allowPrerelease = allowPrerelease;
      autoUpdater.channel = channel === 'beta' ? 'beta' : 'latest';
      // Setting autoUpdater.channel in electron-updater silently flips allowDowngrade = true; re-enforce false.
      autoUpdater.allowDowngrade = false;
      autoUpdater.setFeedURL({
        provider: 'github',
        owner: GITHUB_RELEASE_OWNER,
        repo: GITHUB_RELEASE_REPO,
      });
      autoUpdater.allowDowngrade = false;
    },
    setCallbacks: (cb) => {
      callbacks = cb;
    },
    checkForUpdates: async () => {
      await autoUpdater.checkForUpdates();
    },
    downloadUpdate: async () => {
      await autoUpdater.downloadUpdate();
    },
    quitAndInstall: (isSilent = false, isForceRunAfter = true) => {
      autoUpdater.quitAndInstall(isSilent, isForceRunAfter);
    },
  };
}

interface GithubReleaseApiAsset {
  name?: unknown;
  browser_download_url?: unknown;
}

interface GithubReleaseApiEntry {
  tag_name?: unknown;
  draft?: unknown;
  prerelease?: unknown;
  body?: unknown;
  published_at?: unknown;
  html_url?: unknown;
  assets?: unknown;
}

export interface UpdateManagerOptions {
  currentVersion: string;
  platform?: NodeJS.Platform;
  isPackaged?: boolean;
  isMacSigned?: boolean;
  hasAppUpdateConfig?: boolean;
  userDataDir: string;
  settings: UpdateSettings;
  backend?: UpdaterBackend;
  fetchImpl?: typeof fetch;
  autoCheckDelayMs?: number;
  checkCooldownMs?: number;
  onStateChanged?: (snapshot: UpdateStateSnapshot) => void;
  beforeQuitAndInstall?: () => Promise<void> | void;
}

export class UpdateManager {
  private readonly platform: NodeJS.Platform;
  private readonly isPackaged: boolean;
  private readonly isMacSigned: boolean;
  private readonly hasAppUpdateConfig: boolean;
  private readonly logger: UpdateLogger;
  private readonly backend: UpdaterBackend;
  private readonly fetchImpl: typeof fetch;
  private readonly autoCheckDelayMs: number;
  private readonly checkCooldownMs: number;
  private readonly onStateChanged?: (snapshot: UpdateStateSnapshot) => void;
  private readonly beforeQuitAndInstall?: () => Promise<void> | void;

  private settings: UpdateSettings;
  private state: UpdateStateSnapshot;
  private presenterActive = false;
  private audienceWindowOpen = false;
  private deferredAutoCheckPending = false;
  private deferredAutoDownloadPending = false;
  private startupTimer: ReturnType<typeof setTimeout> | null = null;
  private activeCheckPromise: Promise<UpdateStateSnapshot> | null = null;
  private activeDownloadPromise: Promise<UpdateStateSnapshot> | null = null;
  private disposed = false;

  constructor(options: UpdateManagerOptions) {
    this.platform = options.platform ?? process.platform;
    this.isPackaged = options.isPackaged ?? false;
    this.isMacSigned = options.isMacSigned ?? false;
    this.hasAppUpdateConfig = options.hasAppUpdateConfig ?? this.isPackaged;
    this.logger = createFileUpdateLogger(options.userDataDir);
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
    this.autoCheckDelayMs = options.autoCheckDelayMs ?? 12_000;
    this.checkCooldownMs = options.checkCooldownMs ?? 30 * 60 * 1000;
    this.onStateChanged = options.onStateChanged;
    this.beforeQuitAndInstall = options.beforeQuitAndInstall;
    this.settings = { ...options.settings };

    const deliveryMode = this.resolveDeliveryMode();
    const canAutoInstall = this.resolveCanAutoInstall(deliveryMode);

    this.state = {
      currentVersion: options.currentVersion.replace(/^v/, ''),
      status: 'idle',
      deliveryMode,
      canAutoInstall,
      channel: this.settings.channel,
      autoCheck: this.settings.autoCheck,
      autoDownload: canAutoInstall ? this.settings.autoDownload : false,
      availableVersion: null,
      releaseNotes: null,
      releaseDate: null,
      downloadUrl: null,
      releasePageUrl: null,
      progress: null,
      downloadedFilePath: null,
      dismissedVersion: this.settings.dismissedVersion,
      lastCheckedAt: null,
      errorMessage: null,
      errorCode: null,
      presentationActive: false,
      restartRequiredConfirmation: false,
    };

    this.backend = options.backend ?? createElectronUpdaterBackend(this.logger);
    this.bindBackendCallbacks();
    this.configureBackend();
  }

  private resolveDeliveryMode(): UpdateDeliveryMode {
    if (this.platform === 'darwin') {
      return this.isMacSigned ? 'auto-mac' : 'manual-dmg';
    }
    return 'auto-nsis';
  }

  private resolveCanAutoInstall(mode: UpdateDeliveryMode): boolean {
    if (mode === 'manual-dmg') return false;
    // If running unpackaged dev build with default electron-updater backend and no config, do not attempt quitAndInstall
    if (!this.isPackaged && !this.hasAppUpdateConfig) return false;
    return true;
  }

  private configureBackend(): void {
    try {
      this.backend.configure({
        allowPrerelease: this.settings.channel === 'beta',
        channel: this.settings.channel,
      });
    } catch (err) {
      this.logger.warn(`Updater configure warning: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private emit(): void {
    if (this.disposed) return;
    this.onStateChanged?.(this.getState());
  }

  private patchState(patch: Partial<UpdateStateSnapshot>): UpdateStateSnapshot {
    this.state = {
      ...this.state,
      ...patch,
    };
    this.emit();
    return this.getState();
  }

  private bindBackendCallbacks(): void {
    this.backend.setCallbacks({
      onChecking: () => {
        this.patchState({
          status: 'checking',
          errorMessage: null,
          errorCode: null,
        });
      },
      onUpdateAvailable: (info) => {
        const cleanVersion = String(info.version ?? '').replace(/^v/, '');
        if (!parseSemver(cleanVersion) || !isNewerVersion(cleanVersion, this.state.currentVersion)) {
          this.logger.info(`Ignoring non-newer update candidate "${cleanVersion}" vs "${this.state.currentVersion}"`);
          this.patchState({
            status: 'up-to-date',
            availableVersion: null,
            lastCheckedAt: Date.now(),
            errorMessage: null,
            errorCode: null,
          });
          return;
        }

        if (this.settings.channel === 'stable' && isPrereleaseVersion(cleanVersion)) {
          this.logger.info(`Skipping prerelease version ${cleanVersion} on stable channel`);
          this.patchState({
            status: 'up-to-date',
            availableVersion: null,
            lastCheckedAt: Date.now(),
          });
          return;
        }

        const releasePageCandidate = info.releasePageUrl || buildGithubReleaseUrl(cleanVersion);
        const releaseCheck = validateUpdateSourceUrl(releasePageCandidate);
        const safeReleasePageUrl = releaseCheck.valid ? releasePageCandidate : buildGithubReleaseUrl(cleanVersion);

        let safeDownloadUrl: string | null = null;
        if (info.downloadUrl) {
          const dlCheck = validateUpdateSourceUrl(info.downloadUrl);
          if (!dlCheck.valid) {
            this.patchState({
              status: 'error',
              errorCode: 'ERR_UNTRUSTED_SOURCE',
              errorMessage: `Rejected untrusted update source URL: ${dlCheck.reason ?? 'invalid origin'}`,
              lastCheckedAt: Date.now(),
            });
            return;
          }
          safeDownloadUrl = info.downloadUrl;
        } else if (this.state.deliveryMode === 'manual-dmg') {
          safeDownloadUrl = buildMacDmgDownloadUrl(cleanVersion);
        }

        this.logger.info(`Update available: v${cleanVersion} (current v${this.state.currentVersion})`);
        this.patchState({
          status: 'available',
          availableVersion: cleanVersion,
          releaseNotes: sanitizeReleaseNotes(info.releaseNotes),
          releaseDate: info.releaseDate ?? null,
          downloadUrl: safeDownloadUrl,
          releasePageUrl: safeReleasePageUrl,
          lastCheckedAt: Date.now(),
          errorMessage: null,
          errorCode: null,
          progress: null,
          downloadedFilePath: null,
          restartRequiredConfirmation: false,
        });
      },
      onUpdateNotAvailable: () => {
        this.logger.info(`Application is up to date (v${this.state.currentVersion})`);
        this.patchState({
          status: 'up-to-date',
          availableVersion: null,
          releaseNotes: null,
          releaseDate: null,
          downloadUrl: null,
          progress: null,
          lastCheckedAt: Date.now(),
          errorMessage: null,
          errorCode: null,
        });
      },
      onDownloadProgress: (progress) => {
        this.patchState({
          status: 'downloading',
          progress: {
            percent: Math.max(0, Math.min(100, Math.round(progress.percent * 10) / 10)),
            transferred: progress.transferred,
            total: progress.total,
            bytesPerSecond: progress.bytesPerSecond,
            isDifferential: progress.isDifferential,
          },
          errorMessage: null,
          errorCode: null,
        });
      },
      onUpdateDownloaded: (info) => {
        const cleanVersion = String(info.version || this.state.availableVersion || '').replace(/^v/, '');
        this.logger.info(`Update downloaded and verified: v${cleanVersion}`);
        this.patchState({
          status: 'ready',
          availableVersion: cleanVersion || this.state.availableVersion,
          downloadedFilePath: info.downloadedFile ?? null,
          progress: {
            percent: 100,
            transferred: this.state.progress?.total ?? this.state.progress?.transferred ?? 0,
            total: this.state.progress?.total ?? this.state.progress?.transferred ?? 0,
            bytesPerSecond: 0,
            isDifferential: this.state.progress?.isDifferential ?? false,
          },
          errorMessage: null,
          errorCode: null,
        });
      },
      onError: (err) => {
        const classified = classifyUpdaterError(err);
        this.logger.error(`Updater error [${classified.code}]: ${classified.message}`);
        this.patchState({
          status: classified.isOffline ? 'offline' : 'error',
          errorCode: classified.code,
          errorMessage: classified.message,
          lastCheckedAt: Date.now(),
        });
      },
    });
  }

  public getState(): UpdateStateSnapshot {
    return structuredClone(this.state);
  }

  public updateSettings(next: UpdateSettings): void {
    const channelChanged = next.channel !== this.settings.channel;
    this.settings = { ...next };
    if (channelChanged) {
      this.configureBackend();
    }
    this.patchState({
      channel: this.settings.channel,
      autoCheck: this.settings.autoCheck,
      autoDownload: this.state.canAutoInstall ? this.settings.autoDownload : false,
      dismissedVersion: this.settings.dismissedVersion,
    });
  }

  public setPresentationActive(active: boolean): void {
    this.presenterActive = Boolean(active);
    this.syncPresentationFlag();
  }

  public setAudienceWindowOpen(open: boolean): void {
    this.audienceWindowOpen = Boolean(open);
    this.syncPresentationFlag();
  }

  private syncPresentationFlag(): void {
    const prev = this.state.presentationActive;
    const combined = this.presenterActive || this.audienceWindowOpen;
    if (combined !== prev) {
      this.patchState({
        presentationActive: combined,
        restartRequiredConfirmation: combined ? this.state.restartRequiredConfirmation : false,
      });
      if (prev && !combined) {
        if (this.deferredAutoCheckPending && this.settings.autoCheck) {
          this.deferredAutoCheckPending = false;
          void this.checkForUpdates({ manual: false });
        } else if (
          this.deferredAutoDownloadPending &&
          this.settings.autoDownload &&
          this.state.canAutoInstall &&
          this.state.status === 'available' &&
          this.state.availableVersion !== this.state.dismissedVersion
        ) {
          this.deferredAutoDownloadPending = false;
          void this.downloadUpdate({ automatic: true });
        }
      }
    }
  }

  public scheduleStartupCheck(): void {
    if (this.disposed || !this.settings.autoCheck) return;
    if (this.startupTimer) {
      clearTimeout(this.startupTimer);
    }
    this.startupTimer = setTimeout(() => {
      this.startupTimer = null;
      if (this.disposed || !this.settings.autoCheck) return;
      if (this.state.presentationActive) {
        this.deferredAutoCheckPending = true;
        this.logger.info('Deferring automatic startup check because a presentation session is active');
        return;
      }
      void this.checkForUpdates({ manual: false });
    }, this.autoCheckDelayMs);
    this.startupTimer.unref?.();
  }

  public async checkForUpdates(opts?: { manual?: boolean }): Promise<UpdateStateSnapshot> {
    const manual = Boolean(opts?.manual);

    if (this.state.status === 'downloading' || this.state.status === 'installing') {
      return this.getState();
    }

    if (!manual && this.state.presentationActive) {
      this.deferredAutoCheckPending = true;
      this.logger.info('Deferring automatic update check while presentation session is active');
      return this.getState();
    }

    if (this.activeCheckPromise) {
      return this.activeCheckPromise;
    }

    if (
      !manual &&
      this.state.lastCheckedAt != null &&
      Date.now() - this.state.lastCheckedAt < this.checkCooldownMs
    ) {
      return this.getState();
    }

    this.activeCheckPromise = (async () => {
      try {
        this.deferredAutoCheckPending = false;
        this.patchState({
          status: 'checking',
          errorMessage: null,
          errorCode: null,
        });

        // Unsigned macOS OR unpackaged dev run without custom backend uses secure read-only GitHub Releases HTTPS check
        if (this.state.deliveryMode === 'manual-dmg' || !this.hasAppUpdateConfig) {
          await this.checkGithubReleasesApiReadOnly();
        } else {
          await this.backend.checkForUpdates();
        }

        if (
          this.state.status === 'available' &&
          this.settings.autoDownload &&
          this.state.canAutoInstall &&
          this.state.availableVersion !== this.state.dismissedVersion
        ) {
          if (this.state.presentationActive) {
            this.deferredAutoDownloadPending = true;
            this.logger.info('Deferring automatic background download while presentation session is active');
          } else {
            this.deferredAutoDownloadPending = false;
            void this.downloadUpdate({ automatic: true });
          }
        }
      } catch (err) {
        const classified = classifyUpdaterError(err);
        this.logger.error(`Update check failed [${classified.code}]: ${classified.message}`);
        this.patchState({
          status: classified.isOffline ? 'offline' : 'error',
          errorCode: classified.code,
          errorMessage: classified.message,
          lastCheckedAt: Date.now(),
        });
      } finally {
        this.activeCheckPromise = null;
      }
      return this.getState();
    })();

    return this.activeCheckPromise;
  }

  private async checkGithubReleasesApiReadOnly(): Promise<void> {
    const endpoint =
      this.settings.channel === 'beta' ? `${GITHUB_API_RELEASES_URL}?per_page=10` : `${GITHUB_API_RELEASES_URL}/latest`;

    const check = validateUpdateSourceUrl(endpoint);
    if (!check.valid || !check.parsedUrl) {
      throw new Error(check.reason || 'Untrusted GitHub Releases API URL');
    }

    const resp = await this.fetchImpl(check.parsedUrl.toString(), {
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': `SlideFlow-Studio/${this.state.currentVersion}`,
      },
    });

    if (resp.status === 404) {
      this.logger.info('No published GitHub Releases exist yet (HTTP 404)');
      this.patchState({
        status: 'up-to-date',
        availableVersion: null,
        lastCheckedAt: Date.now(),
        errorMessage: null,
        errorCode: null,
      });
      return;
    }

    if (!resp.ok) {
      throw new Error(`GitHub Releases check returned HTTP ${resp.status}`);
    }

    const raw = (await resp.json()) as GithubReleaseApiEntry | GithubReleaseApiEntry[];
    const list = Array.isArray(raw) ? raw : [raw];
    const eligible = list.filter((r) => {
      if (!r || r.draft) return false;
      if (this.settings.channel === 'stable' && r.prerelease) return false;
      const tag = typeof r.tag_name === 'string' ? r.tag_name : '';
      return parseSemver(tag) !== null;
    });

    const chosen = eligible.sort((a, b) => {
      const va = String(a.tag_name ?? '').replace(/^v/, '');
      const vb = String(b.tag_name ?? '').replace(/^v/, '');
      if (isNewerVersion(va, vb)) return -1;
      if (isNewerVersion(vb, va)) return 1;
      return 0;
    })[0];

    if (!chosen) {
      this.patchState({
        status: 'up-to-date',
        availableVersion: null,
        lastCheckedAt: Date.now(),
      });
      return;
    }

    const chosenVersion = String(chosen.tag_name ?? '').replace(/^v/, '');
    if (!isNewerVersion(chosenVersion, this.state.currentVersion)) {
      this.patchState({
        status: 'up-to-date',
        availableVersion: null,
        lastCheckedAt: Date.now(),
      });
      return;
    }

    const assets = Array.isArray(chosen.assets) ? (chosen.assets as GithubReleaseApiAsset[]) : [];
    const preferredExt = this.platform === 'darwin' ? '.dmg' : '.exe';
    const matchingAsset = assets.find(
      (a) =>
        typeof a.name === 'string' &&
        a.name.toLowerCase().endsWith(preferredExt) &&
        typeof a.browser_download_url === 'string'
    );

    const rawDownloadUrl =
      (matchingAsset?.browser_download_url as string | undefined) ||
      (this.platform === 'darwin' ? buildMacDmgDownloadUrl(chosenVersion) : buildGithubReleaseUrl(chosenVersion));

    const dlValidation = validateUpdateSourceUrl(rawDownloadUrl);
    if (!dlValidation.valid) {
      throw new Error(`Rejected untrusted release asset URL: ${dlValidation.reason ?? 'invalid origin'}`);
    }

    const rawHtmlUrl =
      typeof chosen.html_url === 'string' && validateUpdateSourceUrl(chosen.html_url).valid
        ? chosen.html_url
        : buildGithubReleaseUrl(chosenVersion);

    this.patchState({
      status: 'available',
      availableVersion: chosenVersion,
      releaseNotes: sanitizeReleaseNotes(chosen.body),
      releaseDate: typeof chosen.published_at === 'string' ? chosen.published_at : null,
      downloadUrl: dlValidation.parsedUrl!.toString(),
      releasePageUrl: rawHtmlUrl,
      lastCheckedAt: Date.now(),
      errorMessage: null,
      errorCode: null,
    });
  }

  public async downloadUpdate(opts?: { automatic?: boolean }): Promise<UpdateStateSnapshot> {
    if (opts?.automatic && this.state.presentationActive) {
      this.deferredAutoDownloadPending = true;
      this.logger.info('Blocked automatic download initiation during active presentation');
      return this.getState();
    }

    if (this.activeDownloadPromise) {
      return this.activeDownloadPromise;
    }

    if (this.state.status === 'ready' || this.state.status === 'downloaded') {
      return this.getState();
    }

    if (!this.state.canAutoInstall) {
      // Honest fallback: unsigned macOS directs user to GitHub Release DMG instead of faking in-app progress
      return this.getState();
    }

    if (this.state.status !== 'available' && this.state.status !== 'error' && this.state.status !== 'offline') {
      return this.getState();
    }

    if (!this.state.availableVersion) {
      return this.checkForUpdates({ manual: true });
    }

    if (opts?.automatic && this.state.presentationActive) {
      this.deferredAutoDownloadPending = true;
      return this.getState();
    }

    this.deferredAutoDownloadPending = false;
    this.activeDownloadPromise = (async () => {
      try {
        this.patchState({
          status: 'downloading',
          errorMessage: null,
          errorCode: null,
          progress: {
            percent: 0,
            transferred: 0,
            total: 0,
            bytesPerSecond: 0,
            isDifferential: this.platform === 'win32',
          },
        });
        await this.backend.downloadUpdate();
      } catch (err) {
        const classified = classifyUpdaterError(err);
        this.logger.error(`Update download failed [${classified.code}]: ${classified.message}`);
        this.patchState({
          status: classified.isOffline ? 'offline' : 'error',
          errorCode: classified.code,
          errorMessage: classified.message,
        });
      } finally {
        this.activeDownloadPromise = null;
      }
      return this.getState();
    })();

    return this.activeDownloadPromise;
  }

  public dismissUpdate(version: string): UpdateStateSnapshot {
    const clean = version.trim().replace(/^v/, '');
    if (clean) {
      this.settings.dismissedVersion = clean;
      this.patchState({ dismissedVersion: clean });
    }
    return this.getState();
  }

  public getValidatedExternalUrl(): string | null {
    const candidate =
      this.state.downloadUrl ||
      this.state.releasePageUrl ||
      buildGithubReleaseUrl(this.state.availableVersion);
    const check = validateUpdateSourceUrl(candidate);
    if (!check.valid || !check.parsedUrl) return null;
    return check.parsedUrl.toString();
  }

  public async requestInstallAndRestart(confirmEndPresentation = false): Promise<InstallUpdateResult> {
    if (!this.state.canAutoInstall) {
      return {
        started: false,
        reason: 'manual-download-only',
        message:
          'Automatic in-app install is unavailable on unsigned macOS builds. Open GitHub Releases to download the DMG installer.',
      };
    }

    if (this.state.status !== 'ready' && this.state.status !== 'downloaded') {
      return {
        started: false,
        reason: 'not-ready',
        message: 'No downloaded update is ready to install.',
      };
    }

    if (this.state.presentationActive && !confirmEndPresentation) {
      this.patchState({ restartRequiredConfirmation: true });
      return {
        started: false,
        reason: 'presentation-active',
        message:
          'A live Presentation or Smart Board session is active. Confirm ending the session before restarting to install the update.',
      };
    }

    this.patchState({
      status: 'installing',
      restartRequiredConfirmation: false,
    });

    try {
      this.logger.info(`Installing verified update v${this.state.availableVersion ?? 'unknown'} and restarting...`);
      await this.beforeQuitAndInstall?.();
      this.backend.quitAndInstall(false, true);
      return {
        started: true,
        reason: 'installing',
        message: 'Restarting SlideFlow Studio to apply the update.',
      };
    } catch (err) {
      const classified = classifyUpdaterError(err);
      this.patchState({
        status: 'error',
        errorCode: classified.code,
        errorMessage: classified.message,
      });
      return {
        started: false,
        reason: 'error',
        message: classified.message,
      };
    }
  }

  public dispose(): void {
    this.disposed = true;
    if (this.startupTimer) {
      clearTimeout(this.startupTimer);
      this.startupTimer = null;
    }
  }
}
