import { screen } from 'electron';
import {
  resolvePresentationLaunchStrategy,
  type DisplayDescriptor,
  type DisplayPreferences,
  type PresentationLaunchStrategy,
} from '../shared/ipc';

export { resolvePresentationLaunchStrategy, type PresentationLaunchStrategy };

export interface WindowBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ElectronDisplayLike {
  id: number;
  label?: string;
  bounds: WindowBounds;
  workArea: WindowBounds;
  size: { width: number; height: number };
  scaleFactor: number;
  internal?: boolean;
}

export interface ScreenLike {
  getPrimaryDisplay(): ElectronDisplayLike;
  getAllDisplays(): ElectronDisplayLike[];
  on(event: 'display-added', listener: (event: unknown, newDisplay: ElectronDisplayLike) => void): unknown;
  on(event: 'display-removed', listener: (event: unknown, oldDisplay: ElectronDisplayLike) => void): unknown;
  on(
    event: 'display-metrics-changed',
    listener: (event: unknown, display: ElectronDisplayLike, changedMetrics?: string[]) => void
  ): unknown;
  removeListener(event: 'display-added', listener: (event: unknown, newDisplay: ElectronDisplayLike) => void): unknown;
  removeListener(event: 'display-removed', listener: (event: unknown, oldDisplay: ElectronDisplayLike) => void): unknown;
  removeListener(
    event: 'display-metrics-changed',
    listener: (event: unknown, display: ElectronDisplayLike, changedMetrics?: string[]) => void
  ): unknown;
}

export interface PositionableWindow {
  isFullScreen(): boolean;
  setFullScreen(flag: boolean): void;
  setBounds(bounds: WindowBounds): void;
  getBounds(): WindowBounds;
}

export interface AudienceWindowMode {
  windowed: boolean;
  interactive: boolean;
}

export type DisplayChangeListener = (displays: DisplayDescriptor[], eventReason: string) => void;

/**
 * Computes Studio window bounds and minimum dimensions clamped inside the target display workArea
 * so high-DPI small Windows laptops (e.g. 150-175% scaling) never clip window chrome off-screen.
 */
export function computeStudioWindowBounds(
  workArea: WindowBounds
): WindowBounds & { minWidth: number; minHeight: number } {
  const availW = Math.max(640, Math.floor(workArea.width));
  const availH = Math.max(480, Math.floor(workArea.height));
  const minWidth = Math.min(1024, availW);
  const minHeight = Math.min(680, availH);
  const width = Math.min(availW, Math.max(minWidth, Math.min(1600, Math.round(workArea.width * 0.92))));
  const height = Math.min(availH, Math.max(minHeight, Math.min(1000, Math.round(workArea.height * 0.92))));
  const x = Math.round(workArea.x + Math.min(Math.round(workArea.width * 0.04), Math.max(0, workArea.width - width)));
  const y = Math.round(workArea.y + Math.min(Math.round(workArea.height * 0.04), Math.max(0, workArea.height - height)));
  return { x, y, width, height, minWidth, minHeight };
}

/**
 * Computes DIP bounds for an Audience window (either centered inside `workArea` when windowed,
 * or covering the full display `bounds` before entering fullscreen).
 */
export function computeAudienceBounds(target: DisplayDescriptor, windowed: boolean): WindowBounds {
  if (!windowed) {
    return {
      x: Math.round(target.bounds.x),
      y: Math.round(target.bounds.y),
      width: Math.max(100, Math.round(target.bounds.width)),
      height: Math.max(100, Math.round(target.bounds.height)),
    };
  }

  const maxW = Math.max(320, Math.floor(target.workArea.width));
  const maxH = Math.max(240, Math.floor(target.workArea.height));
  const preferredW = Math.min(1280, Math.max(640, Math.round(target.workArea.width * 0.72)));
  let width = Math.min(preferredW, maxW);
  let height = Math.min(760, Math.max(400, Math.round((width * 9) / 16)));
  if (height > maxH) {
    height = maxH;
    width = Math.min(maxW, Math.max(320, Math.round((height * 16) / 9)));
  }
  const x = Math.round(target.workArea.x + Math.max(0, (target.workArea.width - width) / 2));
  const y = Math.round(target.workArea.y + Math.max(0, (target.workArea.height - height) / 2));
  return { x, y, width, height };
}

/**
 * Returns true if any rectangle component differs by more than `tolerancePx` DIPs.
 */
export function boundsDiffer(a: WindowBounds, b: WindowBounds, tolerancePx = 2): boolean {
  return (
    Math.abs(a.x - b.x) > tolerancePx ||
    Math.abs(a.y - b.y) > tolerancePx ||
    Math.abs(a.width - b.width) > tolerancePx ||
    Math.abs(a.height - b.height) > tolerancePx
  );
}

/**
 * Determines whether an Audience BrowserWindow must be recreated instead of repositioned.
 * Electron BrowserWindow `frame` cannot be toggled after construction, so switching between
 * Windowed (framed) and Fullscreen (frameless) requires clean recreation.
 */
export function shouldRecreateAudienceWindow(
  existing: { windowed: boolean; isDestroyed?: boolean } | undefined,
  next: { windowed: boolean }
): boolean {
  if (!existing || existing.isDestroyed) return true;
  return existing.windowed !== next.windowed;
}

export class DisplayManager {
  private preferences: DisplayPreferences;
  private readonly screenAdapter: ScreenLike;
  private listeners: Set<DisplayChangeListener> = new Set();
  private initialized = false;

  // Remembers preferred display IDs lost during temporary monitor disconnects so hot-replug can restore them.
  private rememberedPresenterDisplayId: number | null = null;
  private rememberedAudienceDisplayId: number | null = null;
  private rememberedAudienceDisplayIds: Set<number> = new Set();
  private rememberedInteractiveDisplayIds: Set<number> = new Set();

  private readonly onDisplayAdded = (_event: unknown, newDisplay: ElectronDisplayLike): void => {
    this.restoreRememberedDisplay(newDisplay.id);
    this.notifyListeners(`display-added:${newDisplay.id}`);
  };

  private readonly onDisplayRemoved = (_event: unknown, oldDisplay: ElectronDisplayLike): void => {
    if (this.preferences.audienceDisplayId === oldDisplay.id) {
      this.rememberedAudienceDisplayId = oldDisplay.id;
      this.preferences.audienceDisplayId = null;
    }
    if (this.preferences.presenterDisplayId === oldDisplay.id) {
      this.rememberedPresenterDisplayId = oldDisplay.id;
      this.preferences.presenterDisplayId = null;
    }
    if (this.preferences.audienceDisplayIds?.includes(oldDisplay.id)) {
      this.rememberedAudienceDisplayIds.add(oldDisplay.id);
      this.preferences.audienceDisplayIds = this.preferences.audienceDisplayIds.filter((id) => id !== oldDisplay.id);
    }
    if (this.preferences.interactiveDisplayIds?.includes(oldDisplay.id)) {
      this.rememberedInteractiveDisplayIds.add(oldDisplay.id);
      this.preferences.interactiveDisplayIds = this.preferences.interactiveDisplayIds.filter((id) => id !== oldDisplay.id);
    }
    this.notifyListeners(`display-removed:${oldDisplay.id}`);
  };

  private readonly onDisplayMetricsChanged = (_event: unknown, display: ElectronDisplayLike): void => {
    this.notifyListeners(`display-metrics-changed:${display.id}`);
  };

  constructor(initialPrefs?: Partial<DisplayPreferences>, screenAdapter: ScreenLike = screen as unknown as ScreenLike) {
    this.screenAdapter = screenAdapter;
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
    this.screenAdapter.on('display-added', this.onDisplayAdded);
    this.screenAdapter.on('display-removed', this.onDisplayRemoved);
    this.screenAdapter.on('display-metrics-changed', this.onDisplayMetricsChanged);
  }

  public dispose(): void {
    if (this.initialized) {
      this.screenAdapter.removeListener('display-added', this.onDisplayAdded);
      this.screenAdapter.removeListener('display-removed', this.onDisplayRemoved);
      this.screenAdapter.removeListener('display-metrics-changed', this.onDisplayMetricsChanged);
      this.initialized = false;
    }
    this.listeners.clear();
  }

  public getDisplays(): DisplayDescriptor[] {
    const allDisplays = this.screenAdapter.getAllDisplays();
    if (allDisplays.length === 0) return [];
    const primary = this.screenAdapter.getPrimaryDisplay();
    const primaryId = primary?.id;
    return allDisplays.map((d, index) => ({
      id: d.id,
      label: d.label || (d.id === primaryId ? 'Primary Display' : `External Display ${index + 1}`),
      bounds: { ...d.bounds },
      workArea: { ...d.workArea },
      size: { ...d.size },
      scaleFactor: d.scaleFactor,
      isPrimary: d.id === primaryId,
      internal: Boolean(d.internal),
    }));
  }

  public getPreferences(): DisplayPreferences {
    return {
      ...this.preferences,
      audienceDisplayIds: [...(this.preferences.audienceDisplayIds ?? [])],
      interactiveDisplayIds: [...(this.preferences.interactiveDisplayIds ?? [])],
    };
  }

  public updatePreferences(partial: Partial<DisplayPreferences>): DisplayPreferences {
    this.clearDisconnectedMemory();
    this.preferences = {
      ...this.preferences,
      ...partial,
      audienceDisplayIds:
        partial.audienceDisplayIds !== undefined
          ? [...partial.audienceDisplayIds]
          : [...(this.preferences.audienceDisplayIds ?? [])],
      interactiveDisplayIds:
        partial.interactiveDisplayIds !== undefined
          ? [...partial.interactiveDisplayIds]
          : [...(this.preferences.interactiveDisplayIds ?? [])],
    };
    return this.getPreferences();
  }

  public resolveAudienceDisplays(): DisplayDescriptor[] {
    const displays = this.getDisplays();
    if (displays.length === 0) return [];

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
    if (!presenterDisplay) return [];
    const externals = displays.filter((d) => d.id !== presenterDisplay.id);
    return externals.length > 0 ? externals : [presenterDisplay];
  }

  public resolveAudienceDisplay(): DisplayDescriptor | undefined {
    return this.resolveAudienceDisplays()[0];
  }

  public resolvePresenterDisplay(): DisplayDescriptor | undefined {
    const displays = this.getDisplays();
    if (displays.length === 0) return undefined;
    if (this.preferences.presenterDisplayId != null) {
      const explicit = displays.find((d) => d.id === this.preferences.presenterDisplayId);
      if (explicit) return explicit;
    }
    return displays.find((d) => d.isPrimary) || displays[0];
  }

  public positionAudienceWindow(
    win: PositionableWindow,
    windowed: boolean,
    explicitTarget?: DisplayDescriptor,
    platform: NodeJS.Platform = process.platform
  ): DisplayDescriptor | undefined {
    const target = explicitTarget ?? this.resolveAudienceDisplay();
    if (!target) return undefined;

    if (win.isFullScreen()) {
      win.setFullScreen(false);
    }

    const desired = computeAudienceBounds(target, windowed);
    win.setBounds(desired);

    // On Windows mixed-DPI multi-monitor setups, crossing a DPI boundary triggers WM_DPICHANGED,
    // which can rescale the first setBounds rectangle; re-applying once settles exact DIP bounds.
    if (platform === 'win32' && boundsDiffer(win.getBounds(), desired, 2)) {
      win.setBounds(desired);
    }

    if (!windowed) {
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

  private clearDisconnectedMemory(): void {
    this.rememberedPresenterDisplayId = null;
    this.rememberedAudienceDisplayId = null;
    this.rememberedAudienceDisplayIds.clear();
    this.rememberedInteractiveDisplayIds.clear();
  }

  private restoreRememberedDisplay(displayId: number): void {
    if (this.rememberedPresenterDisplayId === displayId && this.preferences.presenterDisplayId == null) {
      this.preferences.presenterDisplayId = displayId;
      this.rememberedPresenterDisplayId = null;
    }
    if (this.rememberedAudienceDisplayId === displayId && this.preferences.audienceDisplayId == null) {
      this.preferences.audienceDisplayId = displayId;
      this.rememberedAudienceDisplayId = null;
    }
    if (this.rememberedAudienceDisplayIds.has(displayId)) {
      const current = this.preferences.audienceDisplayIds ?? [];
      if (!current.includes(displayId)) {
        this.preferences.audienceDisplayIds = [...current, displayId];
      }
      this.rememberedAudienceDisplayIds.delete(displayId);
    }
    if (this.rememberedInteractiveDisplayIds.has(displayId)) {
      const current = this.preferences.interactiveDisplayIds ?? [];
      if (!current.includes(displayId)) {
        this.preferences.interactiveDisplayIds = [...current, displayId];
      }
      this.rememberedInteractiveDisplayIds.delete(displayId);
    }
  }

  private notifyListeners(reason: string): void {
    const displays = this.getDisplays();
    for (const listener of this.listeners) {
      listener(displays, reason);
    }
  }
}
