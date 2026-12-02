import { BrowserWindow, screen } from 'electron';
import type { DisplayDescriptor, DisplayPreferences } from '../shared/ipc';

export type DisplayChangeListener = (displays: DisplayDescriptor[], eventReason: string) => void;

export class DisplayManager {
  private preferences: DisplayPreferences;
  private listeners: Set<DisplayChangeListener> = new Set();
  private initialized = false;

  constructor(initialPrefs?: Partial<DisplayPreferences>) {
    this.preferences = {
      presenterDisplayId: initialPrefs?.presenterDisplayId ?? null,
      audienceDisplayId: initialPrefs?.audienceDisplayId ?? null,
      audienceDisplayIds: Array.isArray(initialPrefs?.audienceDisplayIds) ? [...initialPrefs.audienceDisplayIds] : [],
      interactiveDisplayIds: Array.isArray(initialPrefs?.interactiveDisplayIds) ? [...initialPrefs.interactiveDisplayIds] : [],
      windowedAudience: initialPrefs?.windowedAudience ?? false,
      mirrorMode: initialPrefs?.mirrorMode ?? true,
    };
  }

  public init(): void {
    if (this.initialized) return;
    this.initialized = true;

    screen.on('display-added', (_event, newDisplay) => {
      this.notifyListeners(`display-added:${newDisplay.id}`);
    });

    screen.on('display-removed', (_event, oldDisplay) => {
      if (this.preferences.audienceDisplayId === oldDisplay.id) {
        this.preferences.audienceDisplayId = null;
      }
      if (this.preferences.presenterDisplayId === oldDisplay.id) {
        this.preferences.presenterDisplayId = null;
      }
      if (this.preferences.audienceDisplayIds?.includes(oldDisplay.id)) {
        this.preferences.audienceDisplayIds = this.preferences.audienceDisplayIds.filter((id) => id !== oldDisplay.id);
      }
      if (this.preferences.interactiveDisplayIds?.includes(oldDisplay.id)) {
        this.preferences.interactiveDisplayIds = this.preferences.interactiveDisplayIds.filter((id) => id !== oldDisplay.id);
      }
      this.notifyListeners(`display-removed:${oldDisplay.id}`);
    });

    screen.on('display-metrics-changed', (_event, display) => {
      this.notifyListeners(`display-metrics-changed:${display.id}`);
    });
  }

  public getDisplays(): DisplayDescriptor[] {
    const primary = screen.getPrimaryDisplay();
    return screen.getAllDisplays().map((d, index) => ({
      id: d.id,
      label: d.label || (d.id === primary.id ? 'Primary Display' : `External Display ${index + 1}`),
      bounds: { ...d.bounds },
      workArea: { ...d.workArea },
      size: { ...d.size },
      scaleFactor: d.scaleFactor,
      isPrimary: d.id === primary.id,
      internal: d.internal,
    }));
  }

  public getPreferences(): DisplayPreferences {
    return { ...this.preferences };
  }

  public updatePreferences(partial: Partial<DisplayPreferences>): DisplayPreferences {
    this.preferences = { ...this.preferences, ...partial };
    return this.getPreferences();
  }

  public resolveAudienceDisplays(): DisplayDescriptor[] {
    const displays = this.getDisplays();
    const prefIds = this.preferences.audienceDisplayIds ?? [];
    if (prefIds.length > 0) {
      const selected = prefIds
        .map((id) => displays.find((d) => d.id === id))
        .filter((d): d is DisplayDescriptor => Boolean(d));
      if (selected.length > 0) return selected;
    }
    if (this.preferences.audienceDisplayId != null) {
      const explicit = displays.find((d) => d.id === this.preferences.audienceDisplayId);
      if (explicit) return [explicit];
    }
    const presenterDisplay = this.resolvePresenterDisplay();
    const externals = displays.filter((d) => d.id !== presenterDisplay.id);
    return externals.length > 0 ? externals : [presenterDisplay];
  }

  public resolveAudienceDisplay(): DisplayDescriptor {
    return this.resolveAudienceDisplays()[0];
  }

  public resolvePresenterDisplay(): DisplayDescriptor {
    const displays = this.getDisplays();
    if (this.preferences.presenterDisplayId != null) {
      const explicit = displays.find((d) => d.id === this.preferences.presenterDisplayId);
      if (explicit) return explicit;
    }
    return displays.find((d) => d.isPrimary) || displays[0];
  }

  public positionAudienceWindow(
    win: BrowserWindow,
    windowed: boolean,
    explicitTarget?: DisplayDescriptor
  ): DisplayDescriptor {
    const target = explicitTarget ?? this.resolveAudienceDisplay();
    if (win.isFullScreen()) win.setFullScreen(false);
    if (windowed) {
      const w = Math.min(1280, Math.max(800, Math.round(target.workArea.width * 0.72)));
      const h = Math.min(760, Math.max(480, Math.round((w * 9) / 16)));
      const x = target.workArea.x + Math.round((target.workArea.width - w) / 2);
      const y = target.workArea.y + Math.round((target.workArea.height - h) / 2);
      win.setBounds({ x, y, width: w, height: h });
    } else {
      win.setBounds({
        x: target.bounds.x,
        y: target.bounds.y,
        width: target.bounds.width,
        height: target.bounds.height,
      });
      win.setFullScreen(true);
    }
    return target;
  }

  public onChange(listener: DisplayChangeListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notifyListeners(reason: string): void {
    const displays = this.getDisplays();
    for (const listener of this.listeners) {
      listener(displays, reason);
    }
  }
}
