import fs from 'node:fs';
import path from 'node:path';
import type { RecoveryEntry } from '../shared/ipc';
import { DEFAULT_APP_SETTINGS, type AppSettings } from '../shared/settings';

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
      const parsed = JSON.parse(raw) as Partial<AppSettings>;
      return {
        ...DEFAULT_APP_SETTINGS,
        ...parsed,
        showShortcutHints: parsed.showShortcutHints ?? DEFAULT_APP_SETTINGS.showShortcutHints,
        showAudienceFrame: parsed.showAudienceFrame ?? DEFAULT_APP_SETTINGS.showAudienceFrame,
        customShortcuts: { ...(parsed.customShortcuts ?? {}) },
        smartBoard: { ...DEFAULT_APP_SETTINGS.smartBoard, ...(parsed.smartBoard ?? {}) },
        grid: { ...DEFAULT_APP_SETTINGS.grid, ...(parsed.grid ?? {}) },
        displays: { ...DEFAULT_APP_SETTINGS.displays, ...(parsed.displays ?? {}) },
        recentFiles: Array.isArray(parsed.recentFiles) ? parsed.recentFiles.slice(0, 20) : [],
      };
    } catch {
      return structuredClone(DEFAULT_APP_SETTINGS);
    }
  }

  public saveSettings(settings: AppSettings): void {
    const tmpPath = `${this.settingsFile}.tmp`;
    try {
      fs.mkdirSync(path.dirname(this.settingsFile), { recursive: true });
      fs.writeFileSync(tmpPath, JSON.stringify(settings, null, 2), 'utf8');
      fs.renameSync(tmpPath, this.settingsFile);
    } catch {
      try {
        if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
      } catch {
        // Ignore cleanup failure when storage is full or read-only
      }
    }
  }

  public writeRecoverySnapshot(entry: RecoveryEntry): void {
    const safeId = entry.docId.replace(/[^a-zA-Z0-9_-]/g, '_');
    const targetPath = path.join(this.recoveryDir, `${safeId}.json`);
    const tmpPath = `${targetPath}.tmp`;
    try {
      fs.writeFileSync(tmpPath, JSON.stringify(entry), 'utf8');
      fs.renameSync(tmpPath, targetPath);
    } catch {
      try {
        if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
      } catch {
        // Ignore cleanup failure when storage is full or read-only
      }
    }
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
