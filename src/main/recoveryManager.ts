import fs from 'node:fs';
import path from 'node:path';
import type { RecoveryEntry } from '../shared/ipc';
import {
  DEFAULT_APP_SETTINGS,
  migrateAndValidateSettings,
  type AppSettings,
} from '../shared/settings';
import {
  safeWriteFileAtomic,
  sweepAbandonedTempFiles as sweepTempFilesInDir,
} from './platform/safeFileWrite';
import { isPathInsideRoot, resolvePathWithinRoot } from './security/fileCapabilities';

export interface TrustedRecoverySource {
  kind: 'file' | 'dicom-dir';
  canonicalPath: string;
}

export interface StoredRecoveryEntry extends RecoveryEntry {
  trustedSource?: TrustedRecoverySource;
}

export class StorageAndRecoveryManager {
  private readonly settingsFile: string;
  private readonly recoveryDir: string;
  private cachedSettings: AppSettings | null = null;
  private settingsSaveChain: Promise<void> = Promise.resolve();
  private settingsMutationChain: Promise<unknown> = Promise.resolve();
  private pendingSettingsWrites = 0;
  private recoveryWriteChains = new Map<string, Promise<void>>();
  private recoveryEpochs = new Map<string, number>();
  private globalClearEpoch = 0;

  constructor(userDataDir: string) {
    this.settingsFile = path.join(userDataDir, 'slideflow-settings.json');
    this.recoveryDir = path.join(userDataDir, 'recovery');
    fs.mkdirSync(this.recoveryDir, { recursive: true });
  }

  private resolveSafeRecoveryPath(docId: string): string {
    if (typeof docId !== 'string' || docId.trim().length === 0 || docId.includes('\0') || docId.includes('..')) {
      throw new Error('Unsafe or invalid recovery document identifier.');
    }
    const safeId = docId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128);
    if (!safeId || /^_+$/.test(safeId)) {
      throw new Error('Invalid recovery document identifier.');
    }
    return resolvePathWithinRoot(this.recoveryDir, `${safeId}.json`, { mustExist: false });
  }

  public loadSettings(): AppSettings {
    if (this.cachedSettings) {
      return structuredClone(this.cachedSettings);
    }
    try {
      if (!fs.existsSync(this.settingsFile)) {
        const defaults = structuredClone(DEFAULT_APP_SETTINGS);
        this.cachedSettings = structuredClone(defaults);
        return defaults;
      }
      const raw = fs.readFileSync(this.settingsFile, 'utf8');
      const parsed = JSON.parse(raw);
      const validated = migrateAndValidateSettings(parsed);
      this.cachedSettings = structuredClone(validated);
      return validated;
    } catch {
      const defaults = structuredClone(DEFAULT_APP_SETTINGS);
      this.cachedSettings = structuredClone(defaults);
      return defaults;
    }
  }

  public async saveSettings(settings: AppSettings): Promise<void> {
    const snapshot = structuredClone(settings);
    this.cachedSettings = structuredClone(snapshot);
    this.pendingSettingsWrites += 1;
    const next = this.settingsSaveChain
      .catch(() => {})
      .then(async () => {
        try {
          await safeWriteFileAtomic(this.settingsFile, JSON.stringify(snapshot, null, 2));
        } catch (err) {
          console.warn('Failed to persist settings:', err instanceof Error ? err.message : err);
        }
      })
      .finally(() => {
        this.pendingSettingsWrites = Math.max(0, this.pendingSettingsWrites - 1);
      });
    this.settingsSaveChain = next;
    return next;
  }

  public async updateSettings(mutator: (current: AppSettings) => AppSettings): Promise<AppSettings> {
    const nextRun = this.settingsMutationChain
      .catch(() => {})
      .then(async () => {
        const current = this.loadSettings();
        const updated = structuredClone(mutator(structuredClone(current)));
        await this.saveSettings(updated);
        return structuredClone(updated);
      });
    this.settingsMutationChain = nextRun;
    return nextRun;
  }

  public async writeRecoverySnapshot(entry: StoredRecoveryEntry): Promise<void> {
    const targetPath = this.resolveSafeRecoveryPath(entry.docId);
    const snapshot: StoredRecoveryEntry = { ...entry };
    delete snapshot.sourceFileToken;
    delete snapshot.sourceStudyToken;
    const docEpochAtEnqueue = this.recoveryEpochs.get(targetPath) ?? 0;
    const globalEpochAtEnqueue = this.globalClearEpoch;
    const prev = this.recoveryWriteChains.get(targetPath) ?? Promise.resolve();
    const next = prev
      .catch(() => {})
      .then(async () => {
        if (
          (this.recoveryEpochs.get(targetPath) ?? 0) !== docEpochAtEnqueue ||
          this.globalClearEpoch !== globalEpochAtEnqueue
        ) {
          return;
        }
        try {
          await safeWriteFileAtomic(targetPath, JSON.stringify(snapshot));
        } catch (err) {
          console.warn('Failed to write recovery snapshot:', err instanceof Error ? err.message : err);
          throw err;
        }
      });
    this.recoveryWriteChains.set(targetPath, next);
    try {
      await next;
    } finally {
      if (this.recoveryWriteChains.get(targetPath) === next) {
        this.recoveryWriteChains.delete(targetPath);
      }
    }
  }

  public async sweepAbandonedTempFiles(minAgeMs?: number): Promise<string[]> {
    const userDataDir = path.dirname(this.settingsFile);
    const removedRoot = await sweepTempFilesInDir(userDataDir, { minAgeMs });
    const removedRecovery = await sweepTempFilesInDir(this.recoveryDir, { minAgeMs });
    return [...removedRoot, ...removedRecovery];
  }

  public clearRecoverySnapshot(docId: string): Promise<void> {
    // Keep validation & initial unlink synchronous while chaining async unlink behind any in-flight write.
    const targetPath = this.resolveSafeRecoveryPath(docId);
    this.recoveryEpochs.set(targetPath, (this.recoveryEpochs.get(targetPath) ?? 0) + 1);
    try {
      if (fs.existsSync(targetPath) && !fs.lstatSync(targetPath).isSymbolicLink()) {
        fs.unlinkSync(targetPath);
      }
    } catch {
      // Ignore concurrent ENOENT; queued cleanup below settles after in-flight writes.
    }
    const prev = this.recoveryWriteChains.get(targetPath) ?? Promise.resolve();
    const cleanup = prev
      .catch(() => {})
      .then(async () => {
        try {
          const stat = await fs.promises.lstat(targetPath);
          if (!stat.isSymbolicLink()) {
            await fs.promises.unlink(targetPath);
          }
        } catch (err) {
          const code = err && typeof err === 'object' ? (err as { code?: unknown }).code : undefined;
          if (code !== 'ENOENT') {
            console.warn('Failed clearing recovery snapshot:', err instanceof Error ? err.message : err);
          }
        }
      })
      .finally(() => {
        if (this.recoveryWriteChains.get(targetPath) === cleanup) {
          this.recoveryWriteChains.delete(targetPath);
        }
      });
    this.recoveryWriteChains.set(targetPath, cleanup);
    return cleanup;
  }

  public getRecoverySnapshot(docId: string): StoredRecoveryEntry | null {
    try {
      const targetPath = this.resolveSafeRecoveryPath(docId);
      if (!fs.existsSync(targetPath)) return null;
      if (fs.lstatSync(targetPath).isSymbolicLink()) return null;
      const realRecoveryDir = fs.realpathSync(this.recoveryDir);
      const realFile = fs.realpathSync(targetPath);
      if (!isPathInsideRoot(realRecoveryDir, realFile)) return null;
      const parsed = JSON.parse(fs.readFileSync(realFile, 'utf8')) as StoredRecoveryEntry;
      if (parsed && parsed.docId && parsed.documentJson) {
        return parsed;
      }
    } catch {
      // Ignore unreadable/corrupt snapshot
    }
    return null;
  }

  public listRecoverySnapshots(): RecoveryEntry[] {
    if (!fs.existsSync(this.recoveryDir)) return [];
    const realRecoveryDir = fs.realpathSync(this.recoveryDir);
    const entries: RecoveryEntry[] = [];
    for (const file of fs.readdirSync(this.recoveryDir)) {
      if (!file.endsWith('.json')) continue;
      const fullPath = path.join(this.recoveryDir, file);
      try {
        if (fs.lstatSync(fullPath).isSymbolicLink()) continue;
        const realFile = fs.realpathSync(fullPath);
        if (!isPathInsideRoot(realRecoveryDir, realFile)) continue;
        const raw = fs.readFileSync(realFile, 'utf8');
        const parsed = JSON.parse(raw) as StoredRecoveryEntry;
        if (parsed && parsed.docId && parsed.documentJson) {
          entries.push({
            docId: parsed.docId,
            title: parsed.title,
            ...(parsed.filePath ? { filePath: parsed.filePath } : {}),
            savedAt: parsed.savedAt,
            documentJson: parsed.documentJson,
            ...(parsed.sessionJson ? { sessionJson: parsed.sessionJson } : {}),
          });
        }
      } catch {
        // Ignore corrupted or unsafe recovery entry
      }
    }
    return entries.sort((a, b) => b.savedAt - a.savedAt);
  }

  private unlinkSafeRecoveryFilesSync(): void {
    if (!fs.existsSync(this.recoveryDir)) return;
    const realRecoveryDir = fs.realpathSync(this.recoveryDir);
    for (const file of fs.readdirSync(this.recoveryDir)) {
      if (!file.endsWith('.json')) continue;
      const fullPath = path.join(this.recoveryDir, file);
      try {
        if (fs.lstatSync(fullPath).isSymbolicLink()) continue;
        const realFile = fs.realpathSync(fullPath);
        if (isPathInsideRoot(realRecoveryDir, realFile)) {
          fs.unlinkSync(realFile);
        }
      } catch {
        // Ignore individual deletion failure
      }
    }
  }

  public clearAllRecoverySnapshots(): Promise<void> {
    this.globalClearEpoch += 1;
    this.unlinkSafeRecoveryFilesSync();
    const pending = [...this.recoveryWriteChains.values()];
    if (pending.length === 0) {
      return Promise.resolve();
    }
    return Promise.allSettled(pending).then(() => {
      this.unlinkSafeRecoveryFilesSync();
    });
  }

  public hasPendingWrites(): boolean {
    return this.pendingSettingsWrites > 0 || this.recoveryWriteChains.size > 0;
  }

  public async flushPendingWrites(): Promise<void> {
    const pending = [this.settingsSaveChain, ...this.recoveryWriteChains.values()];
    if (pending.length > 0) {
      await Promise.allSettled(pending);
    }
  }
}
