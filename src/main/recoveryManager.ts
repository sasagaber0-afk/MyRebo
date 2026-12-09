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

export class StorageAndRecoveryManager {
  private readonly settingsFile: string;
  private readonly recoveryDir: string;
  private settingsSaveChain: Promise<void> = Promise.resolve();
  private recoveryWriteChains = new Map<string, Promise<void>>();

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
    try {
      if (!fs.existsSync(this.settingsFile)) {
        return structuredClone(DEFAULT_APP_SETTINGS);
      }
      const raw = fs.readFileSync(this.settingsFile, 'utf8');
      const parsed = JSON.parse(raw);
      return migrateAndValidateSettings(parsed);
    } catch {
      return structuredClone(DEFAULT_APP_SETTINGS);
    }
  }

  public async saveSettings(settings: AppSettings): Promise<void> {
    const snapshot = structuredClone(settings);
    this.settingsSaveChain = this.settingsSaveChain
      .catch(() => {})
      .then(async () => {
        try {
          await safeWriteFileAtomic(this.settingsFile, JSON.stringify(snapshot, null, 2));
        } catch (err) {
          console.warn('Failed to persist settings:', err instanceof Error ? err.message : err);
        }
      });
    return this.settingsSaveChain;
  }

  public async writeRecoverySnapshot(entry: RecoveryEntry): Promise<void> {
    const targetPath = this.resolveSafeRecoveryPath(entry.docId);
    const snapshot = { ...entry };
    const prev = this.recoveryWriteChains.get(targetPath) ?? Promise.resolve();
    const next = prev
      .catch(() => {})
      .then(async () => {
        try {
          await safeWriteFileAtomic(targetPath, JSON.stringify(snapshot));
        } catch (err) {
          console.warn('Failed to write recovery snapshot:', err instanceof Error ? err.message : err);
        }
      });
    this.recoveryWriteChains.set(targetPath, next);
    await next;
    if (this.recoveryWriteChains.get(targetPath) === next) {
      this.recoveryWriteChains.delete(targetPath);
    }
  }

  public async sweepAbandonedTempFiles(minAgeMs?: number): Promise<string[]> {
    const userDataDir = path.dirname(this.settingsFile);
    const removedRoot = await sweepTempFilesInDir(userDataDir, { minAgeMs });
    const removedRecovery = await sweepTempFilesInDir(this.recoveryDir, { minAgeMs });
    return [...removedRoot, ...removedRecovery];
  }

  public clearRecoverySnapshot(docId: string): void {
    const targetPath = this.resolveSafeRecoveryPath(docId);
    if (fs.existsSync(targetPath)) {
      fs.unlinkSync(targetPath);
    }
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
        const parsed = JSON.parse(raw) as RecoveryEntry;
        if (parsed && parsed.docId && parsed.documentJson) {
          entries.push(parsed);
        }
      } catch {
        // Ignore corrupted or unsafe recovery entry
      }
    }
    return entries.sort((a, b) => b.savedAt - a.savedAt);
  }

  public clearAllRecoverySnapshots(): void {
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
}
