import type { DisplayPreferences } from './ipc';
import type { ShortcutActionId, ShortcutBinding } from './shortcuts';
import type { MedicalTouchMode, PalmStylusPolicy, ReachDockPreset } from './smartBoardTouch';
import type { UpdateChannel } from './updater';

export type EraserMode = 'partial' | 'object';

export type ThemeMode = 'dark' | 'light';

export type GestureActionId =
  | 'none'
  | 'prevSlide'
  | 'nextSlide'
  | 'zoomReset'
  | 'toggleToolbox'
  | 'toggleSlideBrowser'
  | 'togglePanels'
  | 'toggleAnnotations';

export const GESTURE_ACTION_LABELS: Record<GestureActionId, string> = {
  none: 'Disabled (None)',
  prevSlide: 'Previous Slide',
  nextSlide: 'Next Slide',
  zoomReset: 'Reset Zoom (Fit Slide)',
  toggleToolbox: 'Show / Hide Toolbox',
  toggleSlideBrowser: 'Open Slide Browser',
  togglePanels: 'Toggle Side Panels',
  toggleAnnotations: 'Show / Hide Annotations',
};

export interface SmartBoardSettings {
  touchSensitivity: number; // 0.5 .. 2.0
  touchLock: boolean;
  tapToAdvance: boolean;
  swipeNavigation: boolean;
  twoFingerPinchZoom: boolean;
  toolbarScale: 'standard' | 'large' | 'xl';
  stylusPressureEnabled: boolean;
  penAutoInk: boolean;
  stylusOnlyInk: boolean;
  palmRejection: boolean;
  invertWheelZoom: boolean;
  wheelZoomSpeed: number; // 0.5 .. 2.0
  reachMode?: boolean;
  reachDockPreset?: ReachDockPreset;
  medicalTouchMode?: MedicalTouchMode;
  palmStylusPolicy?: PalmStylusPolicy;
}

export type VideoGestureAction = 'nextFrame' | 'prevFrame' | 'none';

export interface GestureSettings {
  enabled: boolean;
  twoFingerSwipeUp: GestureActionId;
  twoFingerSwipeDown: GestureActionId;
  twoFingerSwipeLeft: GestureActionId;
  twoFingerSwipeRight: GestureActionId;
  reverseVerticalSwipe: boolean;
  pinchZoomEnabled: boolean;
  twoFingerSwipeThresholdPx: number;
  stylusIsolation: boolean;
  palmFilterHeuristic: boolean;
  videoScrubEnabled?: boolean;
  videoSwipeLeftAction?: VideoGestureAction;
  videoSwipeRightAction?: VideoGestureAction;
  videoFramesPerGesture?: number;
  videoScrubSensitivity?: number;
  videoContinuousScrubEnabled?: boolean;
}

export interface SearchSettings {
  debounceMs: number;
  defaultIncludeNotes: boolean;
  defaultIncludeAnnotations: boolean;
  defaultArabicNormalization: boolean;
  defaultExactPhrase: boolean;
}

export interface SlideBrowserSettings {
  defaultViewMode: 'grid' | 'filmstrip' | 'compact';
  thumbnailSize: 'small' | 'medium' | 'large';
  rememberPreviewState: boolean;
}

export interface AudiencePanelSettings {
  enabledOnInteractive: boolean;
  defaultOpen: boolean;
  defaultMode: 'filmstrip' | 'grid' | 'compact';
  position: 'bottom' | 'left' | 'right';
}

export interface ToolboxSettings {
  visible: boolean;
  x: number;
  y: number;
  orientation: 'horizontal' | 'vertical';
  compact: boolean;
  snappedEdge: 'free' | 'left' | 'right' | 'top' | 'bottom';
  defaultEraserMode: EraserMode;
  defaultEraserSizePt: number;
}

export interface NavigationSettings {
  favoritesOnly: boolean;
  wrapAround: boolean;
  showSlideNumbers: boolean;
}

export interface EditorGridSettings {
  showGrid: boolean;
  snapToGrid: boolean;
  snapToObjects: boolean;
  showSmartGuides: boolean;
  gridSizePt: number;
  showRulers: boolean;
  showDiagnostics: boolean;
}

export interface RecentFileEntry {
  id?: string;
  filePath: string;
  title: string;
  openedAt: number;
  lastSlideIndex: number;
}

export interface UpdateSettings {
  autoCheck: boolean;
  autoDownload: boolean;
  channel: UpdateChannel;
  dismissedVersion: string | null;
}

export interface AppSettings {
  settingsVersion: 2;
  theme: ThemeMode;
  autosaveEnabled: boolean;
  autosaveIntervalSec: number;
  showShortcutHints: boolean;
  showAudienceFrame: boolean;
  customShortcuts: Partial<Record<ShortcutActionId, ShortcutBinding | null>>;
  smartBoard: SmartBoardSettings;
  gestures: GestureSettings;
  search: SearchSettings;
  slideBrowser: SlideBrowserSettings;
  audiencePanel: AudiencePanelSettings;
  toolbox: ToolboxSettings;
  navigation: NavigationSettings;
  grid: EditorGridSettings;
  displays: DisplayPreferences;
  updates: UpdateSettings;
  recentFiles: RecentFileEntry[];
}

export const DEFAULT_APP_SETTINGS: AppSettings = {
  settingsVersion: 2,
  theme: 'dark',
  autosaveEnabled: true,
  autosaveIntervalSec: 30,
  showShortcutHints: true,
  showAudienceFrame: true,
  customShortcuts: {},
  smartBoard: {
    touchSensitivity: 1.0,
    touchLock: false,
    tapToAdvance: true,
    swipeNavigation: true,
    twoFingerPinchZoom: true,
    toolbarScale: 'large',
    stylusPressureEnabled: true,
    penAutoInk: true,
    stylusOnlyInk: false,
    palmRejection: true,
    invertWheelZoom: false,
    wheelZoomSpeed: 1.0,
    reachMode: false,
    reachDockPreset: 'bottom',
    medicalTouchMode: 'navigate',
    palmStylusPolicy: 'auto',
  },
  gestures: {
    enabled: true,
    twoFingerSwipeUp: 'prevSlide',
    twoFingerSwipeDown: 'nextSlide',
    twoFingerSwipeLeft: 'nextSlide',
    twoFingerSwipeRight: 'prevSlide',
    reverseVerticalSwipe: false,
    pinchZoomEnabled: true,
    twoFingerSwipeThresholdPx: 56,
    stylusIsolation: true,
    palmFilterHeuristic: true,
    videoScrubEnabled: true,
    videoSwipeLeftAction: 'nextFrame',
    videoSwipeRightAction: 'prevFrame',
    videoFramesPerGesture: 1,
    videoScrubSensitivity: 1.0,
    videoContinuousScrubEnabled: true,
  },
  search: {
    debounceMs: 85,
    defaultIncludeNotes: true,
    defaultIncludeAnnotations: true,
    defaultArabicNormalization: true,
    defaultExactPhrase: false,
  },
  slideBrowser: {
    defaultViewMode: 'grid',
    thumbnailSize: 'medium',
    rememberPreviewState: true,
  },
  audiencePanel: {
    enabledOnInteractive: true,
    defaultOpen: false,
    defaultMode: 'filmstrip',
    position: 'bottom',
  },
  toolbox: {
    visible: true,
    x: 320,
    y: 680,
    orientation: 'horizontal',
    compact: false,
    snappedEdge: 'bottom',
    defaultEraserMode: 'partial',
    defaultEraserSizePt: 16,
  },
  navigation: {
    favoritesOnly: false,
    wrapAround: false,
    showSlideNumbers: true,
  },
  grid: {
    showGrid: false,
    snapToGrid: true,
    snapToObjects: true,
    showSmartGuides: true,
    gridSizePt: 12,
    showRulers: true,
    showDiagnostics: false,
  },
  displays: {
    presenterDisplayId: null,
    audienceDisplayId: null,
    audienceDisplayIds: [],
    interactiveDisplayIds: [],
    windowedAudience: false,
    mirrorMode: true,
    controlAuthority: 'shared',
  },
  updates: {
    autoCheck: true,
    autoDownload: false,
    channel: 'stable',
    dismissedVersion: null,
  },
  recentFiles: [],
};

const VALID_GESTURE_ACTIONS = new Set<GestureActionId>(Object.keys(GESTURE_ACTION_LABELS) as GestureActionId[]);

function clampNum(v: unknown, min: number, max: number, fallback: number): number {
  const n = typeof v === 'number' && Number.isFinite(v) ? v : fallback;
  return Math.max(min, Math.min(max, n));
}

function validGesture(v: unknown, fallback: GestureActionId): GestureActionId {
  return typeof v === 'string' && VALID_GESTURE_ACTIONS.has(v as GestureActionId)
    ? (v as GestureActionId)
    : fallback;
}

/**
 * Losslessly upgrades v1 (unversioned) or partial/corrupted settings objects into validated v2 defaults.
 */
export function migrateAndValidateSettings(raw: unknown): AppSettings {
  const d = structuredClone(DEFAULT_APP_SETTINGS);
  if (!raw || typeof raw !== 'object') return d;
  const src = raw as Partial<Record<keyof AppSettings, unknown>>;

  const theme: ThemeMode = src.theme === 'light' ? 'light' : 'dark';
  const rawSb = (src.smartBoard && typeof src.smartBoard === 'object' ? src.smartBoard : {}) as Partial<SmartBoardSettings>;
  const rawGest = (src.gestures && typeof src.gestures === 'object' ? src.gestures : {}) as Partial<GestureSettings>;
  const rawSearch = (src.search && typeof src.search === 'object' ? src.search : {}) as Partial<SearchSettings>;
  const rawBrowser = (src.slideBrowser && typeof src.slideBrowser === 'object' ? src.slideBrowser : {}) as Partial<SlideBrowserSettings>;
  const rawAudPanel = (src.audiencePanel && typeof src.audiencePanel === 'object' ? src.audiencePanel : {}) as Partial<AudiencePanelSettings>;
  const rawToolbox = (src.toolbox && typeof src.toolbox === 'object' ? src.toolbox : {}) as Partial<ToolboxSettings>;
  const rawNav = (src.navigation && typeof src.navigation === 'object' ? src.navigation : {}) as Partial<NavigationSettings>;
  const rawGrid = (src.grid && typeof src.grid === 'object' ? src.grid : {}) as Partial<EditorGridSettings>;
  const rawDisp = (src.displays && typeof src.displays === 'object' ? src.displays : {}) as Partial<DisplayPreferences>;
  const rawUpdates = (src.updates && typeof src.updates === 'object' ? src.updates : {}) as Partial<UpdateSettings>;

  return {
    settingsVersion: 2,
    theme,
    autosaveEnabled: typeof src.autosaveEnabled === 'boolean' ? src.autosaveEnabled : d.autosaveEnabled,
    autosaveIntervalSec: clampNum(src.autosaveIntervalSec, 5, 300, d.autosaveIntervalSec),
    showShortcutHints: typeof src.showShortcutHints === 'boolean' ? src.showShortcutHints : d.showShortcutHints,
    showAudienceFrame: typeof src.showAudienceFrame === 'boolean' ? src.showAudienceFrame : d.showAudienceFrame,
    customShortcuts:
      src.customShortcuts && typeof src.customShortcuts === 'object'
        ? { ...(src.customShortcuts as AppSettings['customShortcuts']) }
        : {},
    smartBoard: {
      touchSensitivity: clampNum(rawSb.touchSensitivity, 0.5, 2.0, d.smartBoard.touchSensitivity),
      touchLock: typeof rawSb.touchLock === 'boolean' ? rawSb.touchLock : d.smartBoard.touchLock,
      tapToAdvance: typeof rawSb.tapToAdvance === 'boolean' ? rawSb.tapToAdvance : d.smartBoard.tapToAdvance,
      swipeNavigation: typeof rawSb.swipeNavigation === 'boolean' ? rawSb.swipeNavigation : d.smartBoard.swipeNavigation,
      twoFingerPinchZoom:
        typeof rawSb.twoFingerPinchZoom === 'boolean' ? rawSb.twoFingerPinchZoom : d.smartBoard.twoFingerPinchZoom,
      toolbarScale:
        rawSb.toolbarScale === 'standard' || rawSb.toolbarScale === 'xl' ? rawSb.toolbarScale : d.smartBoard.toolbarScale,
      stylusPressureEnabled:
        typeof rawSb.stylusPressureEnabled === 'boolean'
          ? rawSb.stylusPressureEnabled
          : d.smartBoard.stylusPressureEnabled,
      penAutoInk: typeof rawSb.penAutoInk === 'boolean' ? rawSb.penAutoInk : d.smartBoard.penAutoInk,
      stylusOnlyInk: typeof rawSb.stylusOnlyInk === 'boolean' ? rawSb.stylusOnlyInk : d.smartBoard.stylusOnlyInk,
      palmRejection: typeof rawSb.palmRejection === 'boolean' ? rawSb.palmRejection : d.smartBoard.palmRejection,
      invertWheelZoom: typeof rawSb.invertWheelZoom === 'boolean' ? rawSb.invertWheelZoom : d.smartBoard.invertWheelZoom,
      wheelZoomSpeed: clampNum(rawSb.wheelZoomSpeed, 0.5, 2.0, d.smartBoard.wheelZoomSpeed),
      reachMode: typeof rawSb.reachMode === 'boolean' ? rawSb.reachMode : d.smartBoard.reachMode,
      reachDockPreset:
        rawSb.reachDockPreset === 'left' ||
        rawSb.reachDockPreset === 'right' ||
        rawSb.reachDockPreset === 'floating' ||
        rawSb.reachDockPreset === 'bottom'
          ? rawSb.reachDockPreset
          : d.smartBoard.reachDockPreset,
      medicalTouchMode:
        rawSb.medicalTouchMode === 'ink' ||
        rawSb.medicalTouchMode === 'wl-drag' ||
        rawSb.medicalTouchMode === 'slice-scrub' ||
        rawSb.medicalTouchMode === 'touch-lock' ||
        rawSb.medicalTouchMode === 'navigate'
          ? rawSb.medicalTouchMode
          : d.smartBoard.medicalTouchMode,
      palmStylusPolicy:
        rawSb.palmStylusPolicy === 'stylus-ink-finger-pan' ||
        rawSb.palmStylusPolicy === 'touch-and-stylus' ||
        rawSb.palmStylusPolicy === 'strict-stylus-only' ||
        rawSb.palmStylusPolicy === 'auto'
          ? rawSb.palmStylusPolicy
          : d.smartBoard.palmStylusPolicy,
    },
    gestures: {
      enabled: typeof rawGest.enabled === 'boolean' ? rawGest.enabled : d.gestures.enabled,
      twoFingerSwipeUp: validGesture(rawGest.twoFingerSwipeUp, d.gestures.twoFingerSwipeUp),
      twoFingerSwipeDown: validGesture(rawGest.twoFingerSwipeDown, d.gestures.twoFingerSwipeDown),
      twoFingerSwipeLeft: validGesture(rawGest.twoFingerSwipeLeft, d.gestures.twoFingerSwipeLeft),
      twoFingerSwipeRight: validGesture(rawGest.twoFingerSwipeRight, d.gestures.twoFingerSwipeRight),
      reverseVerticalSwipe:
        typeof rawGest.reverseVerticalSwipe === 'boolean'
          ? rawGest.reverseVerticalSwipe
          : d.gestures.reverseVerticalSwipe,
      pinchZoomEnabled:
        typeof rawGest.pinchZoomEnabled === 'boolean'
          ? rawGest.pinchZoomEnabled
          : rawSb.twoFingerPinchZoom ?? d.gestures.pinchZoomEnabled,
      twoFingerSwipeThresholdPx: clampNum(
        rawGest.twoFingerSwipeThresholdPx,
        24,
        160,
        d.gestures.twoFingerSwipeThresholdPx
      ),
      stylusIsolation:
        typeof rawGest.stylusIsolation === 'boolean' ? rawGest.stylusIsolation : d.gestures.stylusIsolation,
      palmFilterHeuristic:
        typeof rawGest.palmFilterHeuristic === 'boolean'
          ? rawGest.palmFilterHeuristic
          : d.gestures.palmFilterHeuristic,
      videoScrubEnabled:
        typeof rawGest.videoScrubEnabled === 'boolean'
          ? rawGest.videoScrubEnabled
          : d.gestures.videoScrubEnabled,
      videoSwipeLeftAction:
        rawGest.videoSwipeLeftAction === 'prevFrame' ||
        rawGest.videoSwipeLeftAction === 'none' ||
        rawGest.videoSwipeLeftAction === 'nextFrame'
          ? rawGest.videoSwipeLeftAction
          : d.gestures.videoSwipeLeftAction,
      videoSwipeRightAction:
        rawGest.videoSwipeRightAction === 'nextFrame' ||
        rawGest.videoSwipeRightAction === 'none' ||
        rawGest.videoSwipeRightAction === 'prevFrame'
          ? rawGest.videoSwipeRightAction
          : d.gestures.videoSwipeRightAction,
      videoFramesPerGesture: Math.round(
        clampNum(rawGest.videoFramesPerGesture, 1, 30, d.gestures.videoFramesPerGesture ?? 1)
      ),
      videoScrubSensitivity: clampNum(
        rawGest.videoScrubSensitivity,
        0.25,
        4.0,
        d.gestures.videoScrubSensitivity ?? 1.0
      ),
      videoContinuousScrubEnabled:
        typeof rawGest.videoContinuousScrubEnabled === 'boolean'
          ? rawGest.videoContinuousScrubEnabled
          : d.gestures.videoContinuousScrubEnabled,
    },
    search: {
      debounceMs: clampNum(rawSearch.debounceMs, 20, 400, d.search.debounceMs),
      defaultIncludeNotes:
        typeof rawSearch.defaultIncludeNotes === 'boolean'
          ? rawSearch.defaultIncludeNotes
          : d.search.defaultIncludeNotes,
      defaultIncludeAnnotations:
        typeof rawSearch.defaultIncludeAnnotations === 'boolean'
          ? rawSearch.defaultIncludeAnnotations
          : d.search.defaultIncludeAnnotations,
      defaultArabicNormalization:
        typeof rawSearch.defaultArabicNormalization === 'boolean'
          ? rawSearch.defaultArabicNormalization
          : d.search.defaultArabicNormalization,
      defaultExactPhrase:
        typeof rawSearch.defaultExactPhrase === 'boolean'
          ? rawSearch.defaultExactPhrase
          : d.search.defaultExactPhrase,
    },
    slideBrowser: {
      defaultViewMode:
        rawBrowser.defaultViewMode === 'filmstrip' || rawBrowser.defaultViewMode === 'compact'
          ? rawBrowser.defaultViewMode
          : 'grid',
      thumbnailSize:
        rawBrowser.thumbnailSize === 'small' || rawBrowser.thumbnailSize === 'large'
          ? rawBrowser.thumbnailSize
          : 'medium',
      rememberPreviewState:
        typeof rawBrowser.rememberPreviewState === 'boolean'
          ? rawBrowser.rememberPreviewState
          : d.slideBrowser.rememberPreviewState,
    },
    audiencePanel: {
      enabledOnInteractive:
        typeof rawAudPanel.enabledOnInteractive === 'boolean'
          ? rawAudPanel.enabledOnInteractive
          : d.audiencePanel.enabledOnInteractive,
      defaultOpen:
        typeof rawAudPanel.defaultOpen === 'boolean' ? rawAudPanel.defaultOpen : d.audiencePanel.defaultOpen,
      defaultMode:
        rawAudPanel.defaultMode === 'grid' || rawAudPanel.defaultMode === 'compact'
          ? rawAudPanel.defaultMode
          : 'filmstrip',
      position:
        rawAudPanel.position === 'left' || rawAudPanel.position === 'right' ? rawAudPanel.position : 'bottom',
    },
    toolbox: {
      visible: typeof rawToolbox.visible === 'boolean' ? rawToolbox.visible : d.toolbox.visible,
      x: clampNum(rawToolbox.x, 0, 10000, d.toolbox.x),
      y: clampNum(rawToolbox.y, 0, 10000, d.toolbox.y),
      orientation: rawToolbox.orientation === 'vertical' ? 'vertical' : 'horizontal',
      compact: typeof rawToolbox.compact === 'boolean' ? rawToolbox.compact : d.toolbox.compact,
      snappedEdge:
        rawToolbox.snappedEdge === 'free' ||
        rawToolbox.snappedEdge === 'left' ||
        rawToolbox.snappedEdge === 'right' ||
        rawToolbox.snappedEdge === 'top' ||
        rawToolbox.snappedEdge === 'bottom'
          ? rawToolbox.snappedEdge
          : d.toolbox.snappedEdge,
      defaultEraserMode: rawToolbox.defaultEraserMode === 'object' ? 'object' : 'partial',
      defaultEraserSizePt: clampNum(rawToolbox.defaultEraserSizePt, 6, 48, d.toolbox.defaultEraserSizePt),
    },
    navigation: {
      favoritesOnly: typeof rawNav.favoritesOnly === 'boolean' ? rawNav.favoritesOnly : d.navigation.favoritesOnly,
      wrapAround: typeof rawNav.wrapAround === 'boolean' ? rawNav.wrapAround : d.navigation.wrapAround,
      showSlideNumbers:
        typeof rawNav.showSlideNumbers === 'boolean' ? rawNav.showSlideNumbers : d.navigation.showSlideNumbers,
    },
    grid: {
      ...d.grid,
      ...rawGrid,
      gridSizePt: clampNum(rawGrid.gridSizePt, 4, 64, d.grid.gridSizePt),
    },
    displays: {
      ...d.displays,
      ...rawDisp,
      audienceDisplayIds: Array.isArray(rawDisp.audienceDisplayIds) ? rawDisp.audienceDisplayIds : [],
      interactiveDisplayIds: Array.isArray(rawDisp.interactiveDisplayIds) ? rawDisp.interactiveDisplayIds : [],
      controlAuthority:
        rawDisp.controlAuthority === 'operator-priority' ||
        rawDisp.controlAuthority === 'board-priority' ||
        rawDisp.controlAuthority === 'shared'
          ? rawDisp.controlAuthority
          : d.displays.controlAuthority,
    },
    updates: {
      autoCheck: typeof rawUpdates.autoCheck === 'boolean' ? rawUpdates.autoCheck : d.updates.autoCheck,
      autoDownload: typeof rawUpdates.autoDownload === 'boolean' ? rawUpdates.autoDownload : d.updates.autoDownload,
      channel: rawUpdates.channel === 'beta' ? 'beta' : 'stable',
      dismissedVersion:
        typeof rawUpdates.dismissedVersion === 'string' && rawUpdates.dismissedVersion.trim().length > 0
          ? rawUpdates.dismissedVersion.trim()
          : null,
    },
    recentFiles: Array.isArray(src.recentFiles)
      ? (src.recentFiles as unknown[])
          .filter(
            (r): r is RecentFileEntry =>
              Boolean(r && typeof r === 'object' && typeof (r as RecentFileEntry).filePath === 'string')
          )
          .slice(0, 20)
      : [],
  };
}

export type ResettableSettingsSection =
  | 'all'
  | 'smartBoard'
  | 'gestures'
  | 'search'
  | 'slideBrowser'
  | 'audiencePanel'
  | 'toolbox'
  | 'grid'
  | 'navigation'
  | 'updates';

export function resetSettingsSection(
  current: AppSettings,
  section: ResettableSettingsSection
): AppSettings {
  if (section === 'all') {
    return {
      ...structuredClone(DEFAULT_APP_SETTINGS),
      recentFiles: current.recentFiles,
    };
  }
  return {
    ...current,
    [section]: structuredClone(DEFAULT_APP_SETTINGS[section]),
  };
}
