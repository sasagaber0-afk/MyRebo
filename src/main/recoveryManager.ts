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

export class StorageAndRecoveryManager {
  private readonly settingsFile: string;
  private readonly recoveryDir: string;

  constructor(userDataDir: string) {
    this.settingsFile = path.join(userDataDir, 'slideflow-settings.json');
    this.recoveryDir = path.join(userDataDir, 'recovery');
    fs.mkdirSync(this.recoveryDir, { recursive: true });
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
    try {
      await safeWriteFileAtomic(this.settingsFile, JSON.stringify(settings, null, 2));
    } catch (err) {
      console.warn('Failed to persist settings:', err instanceof Error ? err.message : err);
    }
  }

  public async writeRecoverySnapshot(entry: RecoveryEntry): Promise<void> {
    const safeId = entry.docId.replace(/[^a-zA-Z0-9_-]/g, '_');
    const targetPath = path.join(this.recoveryDir, `${safeId}.json`);
    try {
      await safeWriteFileAtomic(targetPath, JSON.stringify(entry));
    } catch (err) {
      console.warn('Failed to write recovery snapshot:', err instanceof Error ? err.message : err);
    }
  }

  public async sweepAbandonedTempFiles(minAgeMs?: number): Promise<string[]> {
    const userDataDir = path.dirname(this.settingsFile);
    const removedRoot = await sweepTempFilesInDir(userDataDir, { minAgeMs });
    const removedRecovery = await sweepTempFilesInDir(this.recoveryDir, { minAgeMs });
    return [...removedRoot, ...removedRecovery];
  }

  public clearRecoverySnapshot(docId: string): void {
    const safeId = docId.replace(/[^a-zA-Z0-9_-]/g, '_');
    const targetPath = path.join(this.recoveryDir, `${safeId}.json`);
    if (fs.existsSync(targetPath)) {
      fs.unlinkSync(targetPath);
    }
  }

  public listRecoverySnapshots(): RecoveryEntry[] {
    if (!fs.existsSync(this.recoveryDir)) return [];
    const entries: RecoveryEntry[] = [];
    for (const file of fs.readdirSync(this.recoveryDir)) {
      if (!file.endsWith('.json')) continue;
      try {
        const raw = fs.readFileSync(path.join(this.recoveryDir, file), 'utf8');
        const parsed = JSON.parse(raw) as RecoveryEntry;
        if (parsed && parsed.docId && parsed.documentJson) {
          entries.push(parsed);
        }
      } catch {
        // Ignore corrupted recovery entry
      }
    }
    return entries.sort((a, b) => b.savedAt - a.savedAt);
  }

  public clearAllRecoverySnapshots(): void {
    if (!fs.existsSync(this.recoveryDir)) return;
    for (const file of fs.readdirSync(this.recoveryDir)) {
      if (file.endsWith('.json')) {
        fs.unlinkSync(path.join(this.recoveryDir, file));
      }
    }
  }
}
