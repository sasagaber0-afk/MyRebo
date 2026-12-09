import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Check, CheckCircle2, Monitor, RotateCcw, Trash2, X } from 'lucide-react';
import type { CompatibilityWarning, SlideFlowDocument } from '@shared/documentModel';
import type {
  ControlAuthorityMode,
  DisplayDescriptor,
  DisplayPreferences,
  RecoveryEntry,
  UpdateStateSnapshot,
} from '@shared/ipc';
import type { AppSettings, GestureActionId, GestureSettings, ResettableSettingsSection } from '@shared/settings';
import {
  DEFAULT_APP_SETTINGS,
  GESTURE_ACTION_LABELS,
  resetSettingsSection,
} from '@shared/settings';
import { getAltKeyLabel, isMacPlatform } from '@shared/platform';
import { UpdatePanel } from './UpdatePanel';
import {
  areBindingsEqual,
  eventToBinding,
  formatShortcut,
  resolveShortcuts,
  SHORTCUT_DEFINITIONS,
  SHORTCUT_GROUPS_ORDER,
  type ShortcutActionId,
  type ShortcutBinding,
} from '@shared/shortcuts';

/* 1. EXPORT DIALOG */
interface ExportDialogProps {
  open: boolean;
  doc: SlideFlowDocument;
  activeSlideIndex: number;
  selectedSlideIndices: number[];
  onClose: () => void;
  onExecuteExport: (opts: {
    format: 'pdf' | 'png' | 'jpeg';
    scope: 'all' | 'current' | 'selected' | 'favorites';
    scaleFactor: number;
    includeAnnotations: boolean;
    layout?: 'standard' | 'handout';
  }) => Promise<void>;
}

export const ExportDialog: React.FC<ExportDialogProps> = ({
  open,
  doc,
  activeSlideIndex,
  selectedSlideIndices,
  onClose,
  onExecuteExport,
}) => {
  const ref = useRef<HTMLDialogElement | null>(null);
  const [format, setFormat] = useState<'pdf' | 'png' | 'jpeg'>('pdf');
  const [scope, setScope] = useState<'all' | 'current' | 'selected' | 'favorites'>('all');
  const [layout, setLayout] = useState<'standard' | 'handout'>('standard');
  const [scaleFactor, setScaleFactor] = useState(2);
  const [includeAnnotations, setIncludeAnnotations] = useState(true);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const dlg = ref.current;
    if (!dlg) return;
    if (open && !dlg.open) dlg.showModal();
    if (!open && dlg.open) dlg.close();
  }, [open]);

  return (
    <dialog ref={ref} className="sf-dialog" aria-labelledby="export-title" onClose={onClose}>
      <div className="sf-dialog-header">
        <h1 id="export-title" className="sf-dialog-title">
          Export Presentation
        </h1>
        <button type="button" className="sf-btn sf-icon-btn" onClick={onClose} aria-label="Close export dialog">
          <X size={16} aria-hidden="true" />
        </button>
      </div>

      <div className="sf-dialog-body" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12 }}>
          <span style={{ color: 'var(--text-secondary)', fontWeight: 500 }}>Format</span>
          <select className="sf-select" value={format} onChange={(e) => setFormat(e.target.value as any)}>
            <option value="pdf">PDF Document (.pdf)</option>
            <option value="png">PNG High-Resolution Image(s) (.png)</option>
            <option value="jpeg">JPEG Image(s) (.jpg)</option>
          </select>
        </label>

        <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12 }}>
          <span style={{ color: 'var(--text-secondary)', fontWeight: 500 }}>Slides to Export</span>
          <select className="sf-select sf-tabular" value={scope} onChange={(e) => setScope(e.target.value as any)}>
            <option value="all">All Slides ({doc.slides.length})</option>
            <option value="favorites" disabled={doc.favorites.length === 0}>
              Favorite Slides Only ({doc.favorites.length})
            </option>
            <option value="current">Current Slide Only (Slide {activeSlideIndex + 1})</option>
            <option value="selected">Selected Slides ({Math.max(1, selectedSlideIndices.length)})</option>
          </select>
        </label>

        {format === 'pdf' && (
          <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12 }}>
            <span style={{ color: 'var(--text-secondary)', fontWeight: 500 }}>PDF Layout</span>
            <select className="sf-select" value={layout} onChange={(e) => setLayout(e.target.value as any)}>
              <option value="standard">Standard Slides PDF</option>
              <option value="handout">Study Handout PDF (Slide + Pin Legend + Notes)</option>
            </select>
          </label>
        )}

        <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12 }}>
          <span style={{ color: 'var(--text-secondary)', fontWeight: 500 }}>Resolution Quality</span>
          <select className="sf-select sf-tabular" value={scaleFactor} onChange={(e) => setScaleFactor(Number(e.target.value))}>
            <option value={1}>1x Standard ({Math.round(doc.slideWidth)} × {Math.round(doc.slideHeight)} px)</option>
            <option value={2}>2x Retina / HD ({Math.round(doc.slideWidth * 2)} × {Math.round(doc.slideHeight * 2)} px)</option>
            <option value={3}>3x High Print ({Math.round(doc.slideWidth * 3)} × {Math.round(doc.slideHeight * 3)} px)</option>
            <option value={4}>4x Ultra 4K ({Math.round(doc.slideWidth * 4)} × {Math.round(doc.slideHeight * 4)} px)</option>
          </select>
        </label>

        <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, paddingTop: 2 }}>
          <input
            type="checkbox"
            checked={includeAnnotations}
            onChange={(e) => setIncludeAnnotations(e.target.checked)}
          />
          <span>Include live annotations on exported slides</span>
        </label>
      </div>

      <div className="sf-dialog-footer">
        <button type="button" className="sf-btn sf-btn-outline" onClick={onClose}>
          Cancel
        </button>
        <button
          type="button"
          className="sf-btn sf-btn-primary"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            try {
              await onExecuteExport({ format, scope, scaleFactor, includeAnnotations, layout });
              onClose();
            } finally {
              setBusy(false);
            }
          }}
        >
          {busy ? 'Exporting…' : 'Export'}
        </button>
      </div>
    </dialog>
  );
};

/* 2. DISPLAY MANAGER DIALOG */
interface DisplayDialogProps {
  open: boolean;
  displays: DisplayDescriptor[];
  prefs: DisplayPreferences;
  onClose: () => void;
  onUpdatePrefs: (patch: Partial<DisplayPreferences>) => void;
}

export const DisplayManagerDialog: React.FC<DisplayDialogProps> = ({
  open,
  displays,
  prefs,
  onClose,
  onUpdatePrefs,
}) => {
  const ref = useRef<HTMLDialogElement | null>(null);
  useEffect(() => {
    const dlg = ref.current;
    if (!dlg) return;
    if (open && !dlg.open) dlg.showModal();
    if (!open && dlg.open) dlg.close();
  }, [open]);

  const resolvedPresenterId =
    prefs.presenterDisplayId ?? (displays.find((d) => d.isPrimary)?.id ?? displays[0]?.id ?? null);
  const effectiveAudienceIds = useMemo(() => {
    if (prefs.audienceDisplayIds && prefs.audienceDisplayIds.length > 0) {
      return prefs.audienceDisplayIds;
    }
    if (prefs.audienceDisplayId != null) {
      return [prefs.audienceDisplayId];
    }
    const ext = displays.filter((d) => d.id !== resolvedPresenterId).map((d) => d.id);
    return ext.length > 0 ? ext : resolvedPresenterId != null ? [resolvedPresenterId] : [];
  }, [prefs.audienceDisplayIds, prefs.audienceDisplayId, displays, resolvedPresenterId]);
  const interactiveSet = new Set(prefs.interactiveDisplayIds ?? []);

  const toggleAudienceDisplay = (id: number) => {
    const has = effectiveAudienceIds.includes(id);
    let next = has ? effectiveAudienceIds.filter((x) => x !== id) : [...effectiveAudienceIds, id];
    if (next.length === 0) next = [id];
    onUpdatePrefs({ audienceDisplayIds: next, audienceDisplayId: next[0] ?? null });
  };

  const toggleInteractiveDisplay = (id: number) => {
    const next = interactiveSet.has(id)
      ? [...interactiveSet].filter((x) => x !== id)
      : [...interactiveSet, id];
    onUpdatePrefs({ interactiveDisplayIds: next });
  };

  return (
    <dialog ref={ref} className="sf-dialog" style={{ maxWidth: 660 }} aria-labelledby="disp-title" onClose={onClose}>
      <div className="sf-dialog-header">
        <h1 id="disp-title" className="sf-dialog-title">
          Multi-Display Engine (Laptop + Smart Board + Projector)
        </h1>
        <button type="button" className="sf-btn sf-icon-btn" onClick={onClose} aria-label="Close display manager">
          <X size={16} aria-hidden="true" />
        </button>
      </div>

      <div className="sf-dialog-body" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {displays.map((d) => {
            const isPresenter = resolvedPresenterId === d.id;
            const isAudience = effectiveAudienceIds.includes(d.id);
            const isInteractive = interactiveSet.has(d.id);
            return (
              <div
                key={d.id}
                className="sf-dialog-card"
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  flexWrap: 'wrap',
                  gap: 8,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <Monitor size={17} style={{ color: 'var(--text-secondary)' }} aria-hidden="true" />
                  <div>
                    <div style={{ fontWeight: 600, fontSize: 12 }}>
                      {d.label} {d.isPrimary ? '(Primary)' : '(External)'}
                    </div>
                    <div className="sf-tabular" style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 11, color: 'var(--text-muted)' }}>
                      <span>{d.size.width} × {d.size.height}</span>
                      <span>Scale {d.scaleFactor}x</span>
                    </div>
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className={`sf-btn ${isPresenter ? 'sf-btn-primary' : 'sf-btn-outline'}`}
                    onClick={() => onUpdatePrefs({ presenterDisplayId: d.id })}
                  >
                    Presenter
                  </button>
                  <button
                    type="button"
                    className={`sf-btn ${isAudience ? 'sf-btn-primary' : 'sf-btn-outline'}`}
                    onClick={() => toggleAudienceDisplay(d.id)}
                    title="Enable Audience Output on this display (supports multiple displays at once)"
                  >
                    {isAudience && <Check size={12} strokeWidth={2} aria-hidden="true" />}
                    <span>Audience</span>
                  </button>
                  {isAudience && (
                    <button
                      type="button"
                      className="sf-btn sf-btn-outline"
                      aria-pressed={isInteractive}
                      onClick={() => toggleInteractiveDisplay(d.id)}
                      title="Allow touch, stylus ink, zoom & slide control directly on this Smart Board display"
                    >
                      {isInteractive && <Check size={12} strokeWidth={2} aria-hidden="true" />}
                      <span>Smart Board Touch</span>
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>

        <div
          style={{
            padding: '9px 11px',
            borderRadius: 'var(--radius-sm)',
            background: 'var(--accent-primary-bg)',
            border: '1px solid var(--accent-primary-border)',
            fontSize: 11,
            color: 'var(--text-secondary)',
            lineHeight: 1.45,
          }}
        >
          <strong>3-Screen Setup Tip:</strong> Keep your laptop as <strong>Presenter</strong>, enable{' '}
          <strong>Audience</strong> on both your <strong>Projector</strong> and <strong>Smart Board</strong> at the
          same time, and turn on <strong>Smart Board Touch</strong> for the Smart Board so pen strokes sync across all
          3 screens.
        </div>

        <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12 }}>
          <input
            type="checkbox"
            checked={prefs.windowedAudience}
            onChange={(e) => onUpdatePrefs({ windowedAudience: e.target.checked })}
          />
          <span>Use windowed audience output instead of full-screen</span>
        </label>

        <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12 }}>
          <input
            type="checkbox"
            checked={prefs.mirrorMode}
            onChange={(e) => onUpdatePrefs({ mirrorMode: e.target.checked })}
          />
          <span>Mirror presenter zoom/pan onto audience display</span>
        </label>

        <div className="sf-dialog-card" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div style={{ fontSize: 12, fontWeight: 600 }}>Control Authority (Laptop vs Smart Board)</div>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {(
              [
                ['shared', 'Shared Control', 'Operator and interactive board collaborate without viewport fights'],
                ['operator-priority', 'Operator Priority', 'Laptop controls navigation & camera; board ink still works'],
                ['board-priority', 'Board Priority', 'Doctor at Smart Board holds navigation & viewport priority'],
              ] as Array<[ControlAuthorityMode, string, string]>
            ).map(([val, label, hint]) => {
              const active = (prefs.controlAuthority ?? 'shared') === val;
              return (
                <button
                  key={val}
                  type="button"
                  className={`sf-btn ${active ? 'sf-btn-primary' : 'sf-btn-outline'}`}
                  aria-pressed={active}
                  title={hint}
                  style={{ fontSize: 11.5 }}
                  onClick={() => onUpdatePrefs({ controlAuthority: val })}
                >
                  {label}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      <div className="sf-dialog-footer">
        <button type="button" className="sf-btn sf-btn-primary" onClick={onClose}>
          Done
        </button>
      </div>
    </dialog>
  );
};

/* 3. SETTINGS DIALOG */
export type SettingsTabId = 'general' | 'gestures' | 'smartboard' | 'search' | 'toolbox' | 'grid' | 'updates';

interface SettingsDialogProps {
  open: boolean;
  initialTab?: SettingsTabId;
  settings: AppSettings;
  diagnosticsEnabled?: boolean;
  updateState?: UpdateStateSnapshot | null;
  onCheckForUpdates?: () => void;
  onDownloadUpdate?: () => void;
  onInstallAndRestart?: (confirmEndPresentation?: boolean) => Promise<void> | void;
  onDismissUpdate?: (version: string) => void;
  onOpenUpdateReleasePage?: () => void;
  onMarkFreezeIncident?: () => Promise<void> | void;
  onExportDiagnostics?: () => Promise<void> | void;
  onClose: () => void;
  onUpdateSettings: (next: AppSettings) => void;
}

const SETTINGS_TABS: Array<{ id: SettingsTabId; label: string }> = [
  { id: 'general', label: 'General & Display' },
  { id: 'gestures', label: 'Gestures & Touch' },
  { id: 'smartboard', label: 'Smart Board & Pen' },
  { id: 'search', label: 'Search & Browser' },
  { id: 'toolbox', label: 'Toolbox & Audience' },
  { id: 'grid', label: 'Editor & Grid' },
  { id: 'updates', label: 'Updates' },
];

const GESTURE_OPTIONS = Object.entries(GESTURE_ACTION_LABELS) as Array<[GestureActionId, string]>;

export const SettingsDialog: React.FC<SettingsDialogProps> = ({
  open,
  initialTab,
  settings,
  diagnosticsEnabled = false,
  updateState = null,
  onCheckForUpdates,
  onDownloadUpdate,
  onInstallAndRestart,
  onDismissUpdate,
  onOpenUpdateReleasePage,
  onMarkFreezeIncident,
  onExportDiagnostics,
  onClose,
  onUpdateSettings,
}) => {
  const ref = useRef<HTMLDialogElement | null>(null);
  const [activeTab, setActiveTab] = useState<SettingsTabId>(initialTab ?? 'general');

  useEffect(() => {
    const dlg = ref.current;
    if (!dlg) return;
    if (open && !dlg.open) {
      if (initialTab) setActiveTab(initialTab);
      dlg.showModal();
    }
    if (!open && dlg.open) dlg.close();
  }, [open, initialTab]);

  const resetSection = (section: ResettableSettingsSection) => {
    onUpdateSettings(resetSettingsSection(settings, section));
  };

  return (
    <dialog ref={ref} className="sf-dialog" style={{ maxWidth: 680 }} aria-labelledby="settings-title" onClose={onClose}>
      <div className="sf-dialog-header">
        <h1 id="settings-title" className="sf-dialog-title">
          SlideFlow Studio Settings
        </h1>
        <button type="button" className="sf-btn sf-icon-btn" onClick={onClose} aria-label="Close settings">
          <X size={16} aria-hidden="true" />
        </button>
      </div>

      <div
        role="tablist"
        aria-label="Settings categories"
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          gap: 4,
          padding: '8px 14px',
          borderBottom: '1px solid var(--border-hairline)',
          background: 'var(--bg-surface)',
        }}
      >
        {SETTINGS_TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={activeTab === t.id}
            className={`sf-btn ${activeTab === t.id ? 'sf-btn-primary' : 'sf-btn-outline'}`}
            style={{ fontSize: 11.5, padding: '4px 10px' }}
            onClick={() => setActiveTab(t.id)}
          >
            {t.label}
          </button>
        ))}
      </div>

      <div className="sf-dialog-body sf-scroll" style={{ maxHeight: '60vh', padding: 0, gap: 0 }}>
        {activeTab === 'general' && (
          <div className="sf-dialog-section">
            <span className="sf-section-title">Appearance &amp; Workspace</span>
            <label style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 12 }}>
              <span>Application Theme</span>
              <select
                className="sf-select"
                value={settings.theme}
                onChange={(e) => onUpdateSettings({ ...settings, theme: e.target.value as 'dark' | 'light' })}
              >
                <option value="dark">Dark (Classroom / Low-Glare)</option>
                <option value="light">Light (High-Brightness)</option>
              </select>
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12 }}>
              <input
                type="checkbox"
                checked={settings.showShortcutHints}
                onChange={(e) => onUpdateSettings({ ...settings, showShortcutHints: e.target.checked })}
              />
              <span>Show keyboard shortcut badges on toolbars &amp; presenter buttons</span>
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12 }}>
              <input
                type="checkbox"
                checked={settings.showAudienceFrame}
                onChange={(e) => onUpdateSettings({ ...settings, showAudienceFrame: e.target.checked })}
              />
              <span>Show dashed Audience framing box inside Presenter view</span>
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12 }}>
              <input
                type="checkbox"
                checked={settings.autosaveEnabled}
                onChange={(e) => onUpdateSettings({ ...settings, autosaveEnabled: e.target.checked })}
              />
              <span>Enable automatic crash recovery snapshots</span>
            </label>
            <label style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 12 }}>
              <span className="sf-tabular">Autosave interval ({settings.autosaveIntervalSec}s)</span>
              <input
                type="range"
                min={10}
                max={120}
                step={5}
                value={settings.autosaveIntervalSec}
                onChange={(e) => onUpdateSettings({ ...settings, autosaveIntervalSec: Number(e.target.value) })}
              />
            </label>
            {diagnosticsEnabled && (
              <div
                data-testid="smartboard-flight-recorder-controls"
                style={{
                  marginTop: 8,
                  padding: '8px 10px',
                  borderRadius: 'var(--radius-sm)',
                  border: '1px solid var(--border-hairline)',
                  background: 'var(--bg-surface-2)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6,
                }}
              >
                <span className="sf-section-title" style={{ marginBottom: 0 }}>
                  Smart Board Flight Recorder Active (Local Only)
                </span>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="sf-btn sf-btn-outline"
                    style={{ fontSize: 11.5, padding: '4px 10px' }}
                    onClick={() => void onMarkFreezeIncident?.()}
                  >
                    Mark Freeze Incident
                  </button>
                  <button
                    type="button"
                    className="sf-btn sf-btn-primary"
                    style={{ fontSize: 11.5, padding: '4px 10px' }}
                    onClick={() => void onExportDiagnostics?.()}
                  >
                    Export Local Diagnostics
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {activeTab === 'gestures' && (
          <div className="sf-dialog-section">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span className="sf-section-title">Multi-Touch Gesture Controls</span>
              <button type="button" className="sf-btn" style={{ fontSize: 11, padding: '2px 8px' }} onClick={() => resetSection('gestures')}>
                Reset Gestures
              </button>
            </div>
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12 }}>
              <input
                type="checkbox"
                checked={settings.gestures.enabled}
                onChange={(e) =>
                  onUpdateSettings({ ...settings, gestures: { ...settings.gestures, enabled: e.target.checked } })
                }
              />
              <span>Enable multi-touch gestures (pinch zoom, 2-finger swipe, 3-finger pan)</span>
            </label>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11.5 }}>
                <span>2-Finger Swipe Up</span>
                <select
                  className="sf-select"
                  value={settings.gestures.twoFingerSwipeUp}
                  onChange={(e) =>
                    onUpdateSettings({
                      ...settings,
                      gestures: { ...settings.gestures, twoFingerSwipeUp: e.target.value as GestureActionId },
                    })
                  }
                >
                  {GESTURE_OPTIONS.map(([id, lbl]) => (
                    <option key={id} value={id}>{lbl}</option>
                  ))}
                </select>
              </label>

              <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11.5 }}>
                <span>2-Finger Swipe Down</span>
                <select
                  className="sf-select"
                  value={settings.gestures.twoFingerSwipeDown}
                  onChange={(e) =>
                    onUpdateSettings({
                      ...settings,
                      gestures: { ...settings.gestures, twoFingerSwipeDown: e.target.value as GestureActionId },
                    })
                  }
                >
                  {GESTURE_OPTIONS.map(([id, lbl]) => (
                    <option key={id} value={id}>{lbl}</option>
                  ))}
                </select>
              </label>

              <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11.5 }}>
                <span>2-Finger Swipe Left</span>
                <select
                  className="sf-select"
                  value={settings.gestures.twoFingerSwipeLeft}
                  onChange={(e) =>
                    onUpdateSettings({
                      ...settings,
                      gestures: { ...settings.gestures, twoFingerSwipeLeft: e.target.value as GestureActionId },
                    })
                  }
                >
                  {GESTURE_OPTIONS.map(([id, lbl]) => (
                    <option key={id} value={id}>{lbl}</option>
                  ))}
                </select>
              </label>

              <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11.5 }}>
                <span>2-Finger Swipe Right</span>
                <select
                  className="sf-select"
                  value={settings.gestures.twoFingerSwipeRight}
                  onChange={(e) =>
                    onUpdateSettings({
                      ...settings,
                      gestures: { ...settings.gestures, twoFingerSwipeRight: e.target.value as GestureActionId },
                    })
                  }
                >
                  {GESTURE_OPTIONS.map(([id, lbl]) => (
                    <option key={id} value={id}>{lbl}</option>
                  ))}
                </select>
              </label>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12 }}>
                <input
                  type="checkbox"
                  checked={settings.gestures.reverseVerticalSwipe}
                  onChange={(e) =>
                    onUpdateSettings({
                      ...settings,
                      gestures: { ...settings.gestures, reverseVerticalSwipe: e.target.checked },
                    })
                  }
                />
                <span>Reverse vertical swipe direction (Up ↔ Down)</span>
              </label>
              <button
                type="button"
                className="sf-btn sf-btn-outline"
                style={{ fontSize: 11, padding: '3px 8px' }}
                onClick={() =>
                  onUpdateSettings({
                    ...settings,
                    gestures: {
                      ...settings.gestures,
                      twoFingerSwipeUp: settings.gestures.twoFingerSwipeDown,
                      twoFingerSwipeDown: settings.gestures.twoFingerSwipeUp,
                    },
                  })
                }
              >
                Swap Up / Down
              </button>
            </div>

            <label style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, fontSize: 12 }}>
              <span className="sf-tabular">Swipe trigger distance ({settings.gestures.twoFingerSwipeThresholdPx}px)</span>
              <input
                type="range"
                min={24}
                max={140}
                step={4}
                value={settings.gestures.twoFingerSwipeThresholdPx}
                onChange={(e) =>
                  onUpdateSettings({
                    ...settings,
                    gestures: { ...settings.gestures, twoFingerSwipeThresholdPx: Number(e.target.value) },
                  })
                }
              />
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12 }}>
              <input
                type="checkbox"
                checked={settings.gestures.pinchZoomEnabled}
                onChange={(e) =>
                  onUpdateSettings({
                    ...settings,
                    gestures: { ...settings.gestures, pinchZoomEnabled: e.target.checked },
                    smartBoard: { ...settings.smartBoard, twoFingerPinchZoom: e.target.checked },
                  })
                }
              />
              <span>Allow two-finger pinch to zoom</span>
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12 }}>
              <input
                type="checkbox"
                checked={settings.gestures.stylusIsolation}
                onChange={(e) =>
                  onUpdateSettings({
                    ...settings,
                    gestures: { ...settings.gestures, stylusIsolation: e.target.checked },
                  })
                }
              />
              <span>Stylus isolation (ignore palm/finger gestures while writing with pen)</span>
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12 }}>
              <input
                type="checkbox"
                checked={settings.gestures.palmFilterHeuristic}
                onChange={(e) =>
                  onUpdateSettings({
                    ...settings,
                    gestures: { ...settings.gestures, palmFilterHeuristic: e.target.checked },
                  })
                }
              />
              <span>Palm contact heuristic filter (ignore oversized capacitive contacts)</span>
            </label>

            <div style={{ borderTop: '1px solid var(--border-subtle)', marginTop: 10, paddingTop: 10, display: 'flex', flexDirection: 'column', gap: 8 }}>
              <span className="sf-section-title">Medical Video Cine Gestures</span>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12 }}>
                <input
                  type="checkbox"
                  checked={settings.gestures.videoScrubEnabled ?? true}
                  onChange={(e) =>
                    onUpdateSettings({
                      ...settings,
                      gestures: { ...settings.gestures, videoScrubEnabled: e.target.checked },
                    })
                  }
                />
                <span>Use two-finger gestures over video to control cine playback instead of switching slides</span>
              </label>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12 }}>
                <input
                  type="checkbox"
                  checked={settings.gestures.videoContinuousScrubEnabled ?? true}
                  onChange={(e) =>
                    onUpdateSettings({
                      ...settings,
                      gestures: { ...settings.gestures, videoContinuousScrubEnabled: e.target.checked },
                    })
                  }
                />
                <span>Continuous horizontal touch scrub on video (right = forward, left = reverse)</span>
              </label>
              <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)', gap: 8 }}>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11.5 }}>
                  <span>Two-finger swipe left action</span>
                  <select
                    className="sf-select"
                    value={settings.gestures.videoSwipeLeftAction ?? 'stepForward'}
                    onChange={(e) =>
                      onUpdateSettings({
                        ...settings,
                        gestures: {
                          ...settings.gestures,
                          videoSwipeLeftAction: e.target.value as typeof settings.gestures.videoSwipeLeftAction,
                        },
                      })
                    }
                  >
                    <option value="stepForward">Step Forward (+frames)</option>
                    <option value="stepBackward">Step Backward (-frames)</option>
                    <option value="togglePlay">Play / Pause</option>
                    <option value="none">Do Nothing</option>
                  </select>
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11.5 }}>
                  <span>Two-finger swipe right action</span>
                  <select
                    className="sf-select"
                    value={settings.gestures.videoSwipeRightAction ?? 'stepBackward'}
                    onChange={(e) =>
                      onUpdateSettings({
                        ...settings,
                        gestures: {
                          ...settings.gestures,
                          videoSwipeRightAction: e.target.value as typeof settings.gestures.videoSwipeRightAction,
                        },
                      })
                    }
                  >
                    <option value="stepBackward">Step Backward (-frames)</option>
                    <option value="stepForward">Step Forward (+frames)</option>
                    <option value="togglePlay">Play / Pause</option>
                    <option value="none">Do Nothing</option>
                  </select>
                </label>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)', gap: 8 }}>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11.5 }}>
                  <span>Frames per swipe ({settings.gestures.videoFramesPerGesture ?? 1}f)</span>
                  <input
                    type="range"
                    min={1}
                    max={30}
                    step={1}
                    value={settings.gestures.videoFramesPerGesture ?? 1}
                    onChange={(e) =>
                      onUpdateSettings({
                        ...settings,
                        gestures: { ...settings.gestures, videoFramesPerGesture: Number(e.target.value) },
                      })
                    }
                  />
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11.5 }}>
                  <span>Continuous scrub sensitivity ({(settings.gestures.videoScrubSensitivity ?? 1.0).toFixed(1)}x)</span>
                  <input
                    type="range"
                    min={0.5}
                    max={3.0}
                    step={0.1}
                    value={settings.gestures.videoScrubSensitivity ?? 1.0}
                    onChange={(e) =>
                      onUpdateSettings({
                        ...settings,
                        gestures: { ...settings.gestures, videoScrubSensitivity: Number(e.target.value) },
                      })
                    }
                  />
                </label>
              </div>
            </div>
          </div>
        )}

        {activeTab === 'smartboard' && (
          <div className="sf-dialog-section">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span className="sf-section-title">Smart Board, Pen &amp; Wheel Controls</span>
              <button type="button" className="sf-btn" style={{ fontSize: 11, padding: '2px 8px' }} onClick={() => resetSection('smartBoard')}>
                Reset Smart Board
              </button>
            </div>
            <label style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, fontSize: 12 }}>
              <span className="sf-tabular">Touch Sensitivity ({settings.smartBoard.touchSensitivity.toFixed(1)}x)</span>
              <input
                type="range"
                min={0.5}
                max={2.0}
                step={0.1}
                value={settings.smartBoard.touchSensitivity}
                onChange={(e) =>
                  onUpdateSettings({
                    ...settings,
                    smartBoard: { ...settings.smartBoard, touchSensitivity: Number(e.target.value) },
                  })
                }
              />
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12 }}>
              <input
                type="checkbox"
                checked={settings.smartBoard.stylusPressureEnabled}
                onChange={(e) =>
                  onUpdateSettings({
                    ...settings,
                    smartBoard: { ...settings.smartBoard, stylusPressureEnabled: e.target.checked },
                  })
                }
              />
              <span>Stylus pressure-sensitive ink thickness</span>
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12 }}>
              <input
                type="checkbox"
                checked={settings.smartBoard.penAutoInk}
                onChange={(e) =>
                  onUpdateSettings({
                    ...settings,
                    smartBoard: { ...settings.smartBoard, penAutoInk: e.target.checked },
                  })
                }
              />
              <span>Auto-ink when touching board with Smart Board Stylus / Pen</span>
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12 }}>
              <input
                type="checkbox"
                checked={settings.smartBoard.stylusOnlyInk}
                onChange={(e) =>
                  onUpdateSettings({
                    ...settings,
                    smartBoard: { ...settings.smartBoard, stylusOnlyInk: e.target.checked },
                  })
                }
              />
              <span>Stylus-Only Ink mode (fingers always pan &amp; navigate; pen writes ink)</span>
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12 }}>
              <input
                type="checkbox"
                checked={settings.smartBoard.tapToAdvance}
                onChange={(e) =>
                  onUpdateSettings({
                    ...settings,
                    smartBoard: { ...settings.smartBoard, tapToAdvance: e.target.checked },
                  })
                }
              />
              <span>Tap stage to advance in Smart Board mode</span>
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12 }}>
              <input
                type="checkbox"
                checked={settings.smartBoard.swipeNavigation}
                onChange={(e) =>
                  onUpdateSettings({
                    ...settings,
                    smartBoard: { ...settings.smartBoard, swipeNavigation: e.target.checked },
                  })
                }
              />
              <span>Single-finger swipe slide navigation</span>
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12 }}>
              <input
                type="checkbox"
                checked={settings.smartBoard.invertWheelZoom}
                onChange={(e) =>
                  onUpdateSettings({
                    ...settings,
                    smartBoard: { ...settings.smartBoard, invertWheelZoom: e.target.checked },
                  })
                }
              />
              <span>Invert Ctrl+Wheel / trackpad zoom direction</span>
            </label>
            <label style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, fontSize: 12 }}>
              <span className="sf-tabular">Wheel Zoom Speed ({settings.smartBoard.wheelZoomSpeed.toFixed(1)}x)</span>
              <input
                type="range"
                min={0.5}
                max={2.0}
                step={0.1}
                value={settings.smartBoard.wheelZoomSpeed}
                onChange={(e) =>
                  onUpdateSettings({
                    ...settings,
                    smartBoard: { ...settings.smartBoard, wheelZoomSpeed: Number(e.target.value) },
                  })
                }
              />
            </label>
            <label style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, fontSize: 12 }}>
              <span>Smart Board Toolbar Scale</span>
              <select
                className="sf-select"
                value={settings.smartBoard.toolbarScale}
                onChange={(e) =>
                  onUpdateSettings({
                    ...settings,
                    smartBoard: { ...settings.smartBoard, toolbarScale: e.target.value as any },
                  })
                }
              >
                <option value="standard">Standard</option>
                <option value="large">Large (44px touch targets)</option>
                <option value="xl">Extra Large (52px touch targets)</option>
              </select>
            </label>
          </div>
        )}

        {activeTab === 'search' && (
          <div className="sf-dialog-section">
            <span className="sf-section-title">Search Defaults</span>
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12 }}>
              <input
                type="checkbox"
                checked={settings.search.defaultArabicNormalization}
                onChange={(e) =>
                  onUpdateSettings({ ...settings, search: { ...settings.search, defaultArabicNormalization: e.target.checked } })
                }
              />
              <span>Normalize Arabic letters &amp; remove tashkeel diacritics by default</span>
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12 }}>
              <input
                type="checkbox"
                checked={settings.search.defaultIncludeNotes}
                onChange={(e) =>
                  onUpdateSettings({ ...settings, search: { ...settings.search, defaultIncludeNotes: e.target.checked } })
                }
              />
              <span>Search speaker notes by default</span>
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12 }}>
              <input
                type="checkbox"
                checked={settings.search.defaultIncludeAnnotations}
                onChange={(e) =>
                  onUpdateSettings({ ...settings, search: { ...settings.search, defaultIncludeAnnotations: e.target.checked } })
                }
              />
              <span>Search annotation pins &amp; text notes by default</span>
            </label>
            <span className="sf-section-title" style={{ marginTop: 10 }}>Slide Browser Defaults</span>
            <label style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 12 }}>
              <span>Default Browser Layout</span>
              <select
                className="sf-select"
                value={settings.slideBrowser.defaultViewMode}
                onChange={(e) =>
                  onUpdateSettings({
                    ...settings,
                    slideBrowser: { ...settings.slideBrowser, defaultViewMode: e.target.value as any },
                  })
                }
              >
                <option value="grid">Grid</option>
                <option value="filmstrip">Filmstrip</option>
                <option value="compact">Compact List</option>
              </select>
            </label>
            <label style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 12 }}>
              <span>Default Thumbnail Size</span>
              <select
                className="sf-select"
                value={settings.slideBrowser.thumbnailSize}
                onChange={(e) =>
                  onUpdateSettings({
                    ...settings,
                    slideBrowser: { ...settings.slideBrowser, thumbnailSize: e.target.value as any },
                  })
                }
              >
                <option value="small">Small</option>
                <option value="medium">Medium</option>
                <option value="large">Large</option>
              </select>
            </label>
          </div>
        )}

        {activeTab === 'toolbox' && (
          <div className="sf-dialog-section">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span className="sf-section-title">Floating Toolbox &amp; Eraser Defaults</span>
              <button type="button" className="sf-btn" style={{ fontSize: 11, padding: '2px 8px' }} onClick={() => resetSection('toolbox')}>
                Reset Toolbox Position
              </button>
            </div>
            <label style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 12 }}>
              <span>Dock Orientation</span>
              <select
                className="sf-select"
                value={settings.toolbox.orientation}
                onChange={(e) =>
                  onUpdateSettings({
                    ...settings,
                    toolbox: { ...settings.toolbox, orientation: e.target.value as 'horizontal' | 'vertical' },
                  })
                }
              >
                <option value="horizontal">Horizontal</option>
                <option value="vertical">Vertical</option>
              </select>
            </label>
            <label style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 12 }}>
              <span>Default Eraser Strategy</span>
              <select
                className="sf-select"
                value={settings.toolbox.defaultEraserMode}
                onChange={(e) =>
                  onUpdateSettings({
                    ...settings,
                    toolbox: { ...settings.toolbox, defaultEraserMode: e.target.value as 'partial' | 'object' },
                  })
                }
              >
                <option value="partial">Partial Ink (Split strokes)</option>
                <option value="object">Whole Object</option>
              </select>
            </label>

            <span className="sf-section-title" style={{ marginTop: 10 }}>Interactive Audience Display Panel</span>
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12 }}>
              <input
                type="checkbox"
                checked={settings.audiencePanel.enabledOnInteractive}
                onChange={(e) =>
                  onUpdateSettings({
                    ...settings,
                    audiencePanel: { ...settings.audiencePanel, enabledOnInteractive: e.target.checked },
                  })
                }
              />
              <span>Allow Slide Browser panel on interactive Audience monitors / smart boards</span>
            </label>
            <label style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 12 }}>
              <span>Interactive Panel Position</span>
              <select
                className="sf-select"
                value={settings.audiencePanel.position}
                onChange={(e) =>
                  onUpdateSettings({
                    ...settings,
                    audiencePanel: { ...settings.audiencePanel, position: e.target.value as 'bottom' | 'left' | 'right' },
                  })
                }
              >
                <option value="bottom">Bottom Strip</option>
                <option value="left">Left Rail</option>
                <option value="right">Right Rail</option>
              </select>
            </label>
          </div>
        )}

        {activeTab === 'grid' && (
          <div className="sf-dialog-section">
            <span className="sf-section-title">Editor Snap, Grid &amp; Diagnostics</span>
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12 }}>
              <input
                type="checkbox"
                checked={settings.grid.snapToGrid}
                onChange={(e) =>
                  onUpdateSettings({ ...settings, grid: { ...settings.grid, snapToGrid: e.target.checked } })
                }
              />
              <span className="sf-tabular">Snap to grid ({settings.grid.gridSizePt} pt)</span>
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12 }}>
              <input
                type="checkbox"
                checked={settings.grid.snapToObjects}
                onChange={(e) =>
                  onUpdateSettings({ ...settings, grid: { ...settings.grid, snapToObjects: e.target.checked } })
                }
              />
              <span>Snap to objects &amp; smart alignment guides</span>
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12 }}>
              <input
                type="checkbox"
                checked={settings.grid.showDiagnostics}
                onChange={(e) =>
                  onUpdateSettings({ ...settings, grid: { ...settings.grid, showDiagnostics: e.target.checked } })
                }
              />
              <span>Show live rendering diagnostics in status bar</span>
            </label>
          </div>
        )}

        {activeTab === 'updates' && (
          <UpdatePanel
            updateState={updateState}
            updateSettings={settings.updates}
            onUpdateSettings={(patch) =>
              onUpdateSettings({
                ...settings,
                updates: { ...settings.updates, ...patch },
              })
            }
            onResetSection={() => resetSection('updates')}
            onCheckForUpdates={() => onCheckForUpdates?.()}
            onDownloadUpdate={() => onDownloadUpdate?.()}
            onInstallAndRestart={(confirm) => onInstallAndRestart?.(confirm)}
            onDismissUpdate={(ver) => onDismissUpdate?.(ver)}
            onOpenReleasePage={() => onOpenUpdateReleasePage?.()}
          />
        )}
      </div>

      <div className="sf-dialog-footer" style={{ justifyContent: 'space-between' }}>
        <button
          type="button"
          className="sf-btn sf-btn-outline"
          style={{ color: '#f87171', borderColor: 'rgba(248, 113, 113, 0.35)' }}
          onClick={() => resetSection('all')}
        >
          Reset All Defaults
        </button>
        <button type="button" className="sf-btn sf-btn-primary" onClick={onClose}>
          Done
        </button>
      </div>
    </dialog>
  );
};

/* 4. WARNINGS & RECOVERY DIALOGS */
export const WarningsDialog: React.FC<{
  open: boolean;
  warnings: CompatibilityWarning[];
  onClose: () => void;
}> = ({ open, warnings, onClose }) => {
  const ref = useRef<HTMLDialogElement | null>(null);
  useEffect(() => {
    const dlg = ref.current;
    if (!dlg) return;
    if (open && !dlg.open) dlg.showModal();
    if (!open && dlg.open) dlg.close();
  }, [open]);

  return (
    <dialog ref={ref} className="sf-dialog" aria-labelledby="warn-title" onClose={onClose}>
      <div className="sf-dialog-header">
        <h1 id="warn-title" className="sf-dialog-title">
          Compatibility &amp; Safety Report
        </h1>
        <button type="button" className="sf-btn sf-icon-btn" onClick={onClose} aria-label="Close warnings">
          <X size={16} aria-hidden="true" />
        </button>
      </div>

      <div className="sf-dialog-body">
        {warnings.length === 0 ? (
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, color: 'var(--accent-emerald)', fontSize: 13 }}>
            <CheckCircle2 size={17} aria-hidden="true" />
            <span>No compatibility issues detected.</span>
          </div>
        ) : (
          <div className="sf-scroll" style={{ maxHeight: 320, display: 'flex', flexDirection: 'column', gap: 8 }}>
            {warnings.map((w, idx) => (
              <div
                key={idx}
                className="sf-dialog-card"
                style={{
                  display: 'flex',
                  gap: 8,
                  alignItems: 'flex-start',
                }}
              >
                <AlertTriangle size={16} color={w.severity === 'warning' ? 'var(--accent-amber)' : 'var(--accent-cyan)'} style={{ flexShrink: 0, marginTop: 2 }} aria-hidden="true" />
                <div>
                  <div className="sf-section-title" style={{ marginBottom: 2 }}>{w.code}</div>
                  <div style={{ fontSize: 12, color: 'var(--text-primary)' }}>{w.message}</div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="sf-dialog-footer">
        <button type="button" className="sf-btn sf-btn-primary" onClick={onClose}>
          OK
        </button>
      </div>
    </dialog>
  );
};

export const RecoveryDialog: React.FC<{
  entries: RecoveryEntry[];
  onRestore: (entry: RecoveryEntry) => void;
  onDiscardAll: () => void;
}> = ({ entries, onRestore, onDiscardAll }) => {
  const ref = useRef<HTMLDialogElement | null>(null);
  const open = entries.length > 0;
  useEffect(() => {
    const dlg = ref.current;
    if (!dlg) return;
    if (open && !dlg.open) dlg.showModal();
    if (!open && dlg.open) dlg.close();
  }, [open]);

  if (!open) return null;

  return (
    <dialog ref={ref} className="sf-dialog" aria-labelledby="rec-title">
      <div className="sf-dialog-header">
        <h1 id="rec-title" className="sf-dialog-title">
          Recover Unsaved Session?
        </h1>
      </div>

      <div className="sf-dialog-body" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <p style={{ margin: 0, fontSize: 13, color: 'var(--text-secondary)' }}>
          SlideFlow Studio found unsaved recovery snapshots from a previous session.
        </p>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          {entries.map((entry) => (
            <div
              key={entry.docId}
              className="sf-dialog-card"
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 10,
              }}
            >
              <div>
                <div style={{ fontWeight: 600, fontSize: 12 }}>{entry.title}</div>
                <div className="sf-tabular" style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                  Saved {new Date(entry.savedAt).toLocaleString()}
                </div>
              </div>
              <button type="button" className="sf-btn sf-btn-primary" onClick={() => onRestore(entry)}>
                <RotateCcw size={13} aria-hidden="true" />
                <span>Recover</span>
              </button>
            </div>
          ))}
        </div>
      </div>

      <div className="sf-dialog-footer">
        <button type="button" className="sf-btn sf-btn-outline" onClick={onDiscardAll}>
          Discard Snapshots
        </button>
      </div>
    </dialog>
  );
};

/* 5. EDITABLE KEYBOARD SHORTCUTS & GESTURES EDITOR */
interface ShortcutsDialogProps {
  open: boolean;
  customShortcuts: Partial<Record<ShortcutActionId, ShortcutBinding | null>>;
  showShortcutHints: boolean;
  gestures?: GestureSettings;
  onToggleShortcutHints: () => void;
  onUpdateCustomShortcuts: (next: Partial<Record<ShortcutActionId, ShortcutBinding | null>>) => void;
  onClose: () => void;
}

export const ShortcutsDialog: React.FC<ShortcutsDialogProps> = ({
  open,
  customShortcuts,
  showShortcutHints,
  gestures = DEFAULT_APP_SETTINGS.gestures,
  onToggleShortcutHints,
  onUpdateCustomShortcuts,
  onClose,
}) => {
  const gestureSummary: Array<[string, string]> = useMemo(
    () => [
      [
        '2-Finger Swipe Up / Down',
        `${GESTURE_ACTION_LABELS[gestures.reverseVerticalSwipe ? gestures.twoFingerSwipeDown : gestures.twoFingerSwipeUp]} / ${GESTURE_ACTION_LABELS[gestures.reverseVerticalSwipe ? gestures.twoFingerSwipeUp : gestures.twoFingerSwipeDown]}`,
      ],
      [
        '2-Finger Swipe Left / Right',
        `${GESTURE_ACTION_LABELS[gestures.twoFingerSwipeLeft]} / ${GESTURE_ACTION_LABELS[gestures.twoFingerSwipeRight]}`,
      ],
      [
        isMacPlatform() ? 'Pinch or 2-Finger Trackpad Scroll' : 'Pinch or Ctrl + Wheel',
        'Zoom In / Out centered at cursor',
      ],
      ['3-Finger Drag / Space+Drag', 'Pan zoomed slide anywhere'],
      [`${getAltKeyLabel()} + Scroll (Spotlight / Magnifier)`, 'Resize Spotlight or Loupe circle live'],
      ['Right-Click + Drag', 'Live CT/MRI Window (Contrast) & Level (Brightness)'],
    ],
    [gestures]
  );
  const ref = useRef<HTMLDialogElement | null>(null);
  const [query, setQuery] = useState('');
  const [recordingId, setRecordingId] = useState<ShortcutActionId | null>(null);
  const [conflictNote, setConflictNote] = useState<string | null>(null);

  useEffect(() => {
    const dlg = ref.current;
    if (!dlg) return;
    if (open && !dlg.open) dlg.showModal();
    if (!open && dlg.open) {
      setRecordingId(null);
      dlg.close();
    }
  }, [open]);

  const resolved = useMemo(() => resolveShortcuts(customShortcuts), [customShortcuts]);

  useEffect(() => {
    if (!open || !recordingId) return;
    const onKeyDown = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.code === 'Escape' && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey) {
        setRecordingId(null);
        return;
      }
      const nextBinding = eventToBinding(e);
      if (!nextBinding) return;

      const updated: Partial<Record<ShortcutActionId, ShortcutBinding | null>> = {
        ...customShortcuts,
        [recordingId]: nextBinding,
      };
      let clearedLabel: string | null = null;
      for (const def of SHORTCUT_DEFINITIONS) {
        if (def.id !== recordingId && areBindingsEqual(resolved[def.id], nextBinding)) {
          updated[def.id] = null;
          clearedLabel = def.label;
        }
      }
      onUpdateCustomShortcuts(updated);
      setConflictNote(
        clearedLabel
          ? `Assigned ${formatShortcut(nextBinding)} (reassigned from "${clearedLabel}").`
          : `Shortcut updated to ${formatShortcut(nextBinding)}.`
      );
      setRecordingId(null);
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [open, recordingId, customShortcuts, resolved, onUpdateCustomShortcuts]);

  const normalizedQuery = query.trim().toLowerCase();

  return (
    <dialog
      ref={ref}
      className="sf-dialog"
      style={{ maxWidth: 820 }}
      aria-labelledby="shortcuts-title"
      onClose={() => {
        setRecordingId(null);
        onClose();
      }}
    >
      <div className="sf-dialog-header" style={{ flexWrap: 'nowrap', gap: 12 }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <h1 id="shortcuts-title" className="sf-dialog-title">
            Keyboard Shortcuts &amp; Gestures (Editable)
          </h1>
          <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 2 }}>
            Works on both English &amp; Arabic keyboard layouts (physical key mapping). Click any key pill to rebind it.
          </div>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
          <button
            type="button"
            className="sf-btn sf-btn-outline"
            aria-pressed={showShortcutHints}
            onClick={onToggleShortcutHints}
          >
            {showShortcutHints ? 'Badges: On' : 'Badges: Off'}
          </button>
          <button
            type="button"
            className="sf-btn sf-btn-outline"
            onClick={() => {
              onUpdateCustomShortcuts({});
              setConflictNote('All shortcuts reset to defaults.');
            }}
            title="Reset every shortcut to default"
          >
            <RotateCcw size={13} strokeWidth={1.75} aria-hidden="true" />
            <span>Reset All</span>
          </button>
          <button type="button" className="sf-btn sf-icon-btn" onClick={onClose} aria-label="Close shortcuts guide">
            <X size={16} strokeWidth={1.75} aria-hidden="true" />
          </button>
        </div>
      </div>

      <div className="sf-dialog-body" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <input
            type="search"
            className="sf-input"
            placeholder="Filter shortcuts (e.g. Spotlight, Focus, Freeze, Lung, Zoom)…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            style={{ flex: 1 }}
          />
          {conflictNote && (
            <span style={{ fontSize: 11, color: 'var(--accent-cyan)' }}>{conflictNote}</span>
          )}
        </div>

        {/* Gestures Summary Row */}
        {!normalizedQuery && (
          <div
            className="sf-dialog-card"
            style={{
              display: 'grid',
              gridTemplateColumns: '1fr 1fr',
              gap: '8px 16px',
            }}
          >
            {gestureSummary.map(([gKey, gDesc]) => (
              <div key={gKey} style={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
                <strong style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--text-primary)' }}>{gKey}</strong>
                <span style={{ fontSize: 11, color: 'var(--text-muted)', lineHeight: 1.35 }}>{gDesc}</span>
              </div>
            ))}
          </div>
        )}

        <div
          className="sf-scroll"
          style={{
            maxHeight: '54vh',
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(330px, 1fr))',
            gap: 10,
          }}
        >
          {SHORTCUT_GROUPS_ORDER.map((groupName) => {
            const defs = SHORTCUT_DEFINITIONS.filter((d) => {
              if (d.group !== groupName) return false;
              if (!normalizedQuery) return true;
              const boundText = formatShortcut(resolved[d.id]).toLowerCase();
              return (
                d.label.toLowerCase().includes(normalizedQuery) ||
                groupName.toLowerCase().includes(normalizedQuery) ||
                boundText.includes(normalizedQuery)
              );
            });
            if (defs.length === 0) return null;

            return (
              <div
                key={groupName}
                className="sf-dialog-card"
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6,
                }}
              >
                <div className="sf-section-title" style={{ color: 'var(--accent-primary-text)', marginBottom: 2 }}>
                  {groupName.toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase())}
                </div>
                {defs.map((def) => {
                  const isRec = recordingId === def.id;
                  const curBinding = resolved[def.id];
                  const isCustom = Object.prototype.hasOwnProperty.call(customShortcuts, def.id);
                  return (
                    <div
                      key={def.id}
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: 6,
                        fontSize: 12,
                      }}
                    >
                      <span style={{ color: 'var(--text-secondary)' }}>{def.label}</span>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                        <button
                          type="button"
                          className={`sf-btn sf-tabular ${isRec ? 'sf-btn-primary' : 'sf-btn-outline'}`}
                          onClick={() => setRecordingId(isRec ? null : def.id)}
                          style={{
                            minHeight: 24,
                            minWidth: 68,
                            padding: '2px 8px',
                            fontFamily: 'var(--font-mono)',
                            fontSize: 11,
                          }}
                          title="Click, then press desired key combination (Esc to cancel)"
                        >
                          {isRec ? 'Press key…' : formatShortcut(curBinding) || 'Unbound'}
                        </button>
                        {isCustom && (
                          <button
                            type="button"
                            className="sf-btn sf-icon-btn"
                            style={{ minWidth: 22, minHeight: 22 }}
                            onClick={() => {
                              const next = { ...customShortcuts };
                              delete next[def.id];
                              onUpdateCustomShortcuts(next);
                            }}
                            title={`Restore default (${formatShortcut(def.defaultBinding)})`}
                          >
                            <RotateCcw size={11} aria-hidden="true" />
                          </button>
                        )}
                        {curBinding !== null && (
                          <button
                            type="button"
                            className="sf-btn sf-icon-btn"
                            style={{ minWidth: 22, minHeight: 22 }}
                            onClick={() => onUpdateCustomShortcuts({ ...customShortcuts, [def.id]: null })}
                            title="Unbind shortcut"
                          >
                            <Trash2 size={11} aria-hidden="true" />
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            );
          })}
        </div>
      </div>

      <div className="sf-dialog-footer">
        <button type="button" className="sf-btn sf-btn-primary" onClick={onClose}>
          Done
        </button>
      </div>
    </dialog>
  );
};
