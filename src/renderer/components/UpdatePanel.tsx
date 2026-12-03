import React, { useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  CloudOff,
  Download,
  ExternalLink,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import type { UpdateChannel, UpdateStateSnapshot } from '@shared/ipc';
import type { UpdateSettings } from '@shared/settings';

interface UpdatePanelProps {
  updateState: UpdateStateSnapshot | null;
  updateSettings: UpdateSettings;
  onUpdateSettings: (patch: Partial<UpdateSettings>) => void;
  onResetSection: () => void;
  onCheckForUpdates: () => void;
  onDownloadUpdate: () => void;
  onInstallAndRestart: (confirmEndPresentation?: boolean) => Promise<void> | void;
  onDismissUpdate: (version: string) => void;
  onOpenReleasePage: () => void;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

function getStatusBannerInfo(state: UpdateStateSnapshot): {
  title: string;
  subtitle: string;
  tone: 'neutral' | 'info' | 'success' | 'warning' | 'error';
} {
  switch (state.status) {
    case 'checking':
      return {
        title: 'Checking for updates… / جارٍ التحقق من وجود تحديثات…',
        subtitle: 'Contacting GitHub Releases (sasagaber0-afk/MyRebo) over HTTPS.',
        tone: 'info',
      };
    case 'up-to-date':
      return {
        title: 'SlideFlow Studio is up to date / التطبيق محدّث',
        subtitle: `You are running the latest version (v${state.currentVersion}).`,
        tone: 'success',
      };
    case 'available':
      return {
        title: `Update v${state.availableVersion ?? ''} is available / يتوفر تحديث جديد`,
        subtitle:
          state.deliveryMode === 'manual-dmg'
            ? 'Unsigned macOS build: verify details and download the DMG manually from GitHub Releases.'
            : 'Ready to download from GitHub Releases with SHA-512 verification.',
        tone: 'info',
      };
    case 'downloading':
      return {
        title: `Downloading update v${state.availableVersion ?? ''}… / جارٍ تنزيل التحديث…`,
        subtitle: state.progress?.isDifferential
          ? 'Using differential blockmap download (downloading only changed blocks).'
          : 'Downloading verified installer package over HTTPS.',
        tone: 'info',
      };
    case 'downloaded':
    case 'ready':
      return {
        title: `Update v${state.availableVersion ?? ''} downloaded and ready / التحديث جاهز للتثبيت`,
        subtitle: 'SHA-512 integrity verified. Restart SlideFlow Studio when ready to install.',
        tone: 'success',
      };
    case 'installing':
      return {
        title: 'Restarting to install update… / جارٍ تثبيت التحديث وإعادة التشغيل…',
        subtitle: 'Pending restart and NSIS installer handoff.',
        tone: 'info',
      };
    case 'offline':
      return {
        title: 'Offline / Unable to check for updates / غير متصل بالإنترنت',
        subtitle: state.errorMessage || 'Check your internet connection and try again.',
        tone: 'warning',
      };
    case 'error':
      return {
        title: 'Update failed / تعذّر التحديث',
        subtitle: state.errorMessage || 'An unexpected error occurred while updating.',
        tone: 'error',
      };
    case 'idle':
    default:
      return {
        title: 'Updates ready to check / جاهز للتحقق من التحديثات',
        subtitle: 'Updates are distributed via GitHub Releases (sasagaber0-afk/MyRebo).',
        tone: 'neutral',
      };
  }
}

export const UpdatePanel: React.FC<UpdatePanelProps> = ({
  updateState,
  updateSettings,
  onUpdateSettings,
  onResetSection,
  onCheckForUpdates,
  onDownloadUpdate,
  onInstallAndRestart,
  onDismissUpdate,
  onOpenReleasePage,
}) => {
  const [showEndPresentationPrompt, setShowEndPresentationPrompt] = useState(false);

  const effectiveState: UpdateStateSnapshot = updateState ?? {
    currentVersion: '2.0.0',
    status: 'idle',
    deliveryMode: 'auto-nsis',
    canAutoInstall: false,
    channel: updateSettings.channel,
    autoCheck: updateSettings.autoCheck,
    autoDownload: updateSettings.autoDownload,
    availableVersion: null,
    releaseNotes: null,
    releaseDate: null,
    downloadUrl: null,
    releasePageUrl: null,
    progress: null,
    downloadedFilePath: null,
    dismissedVersion: updateSettings.dismissedVersion,
    lastCheckedAt: null,
    errorMessage: null,
    errorCode: null,
    presentationActive: false,
    restartRequiredConfirmation: false,
  };

  const banner = getStatusBannerInfo(effectiveState);
  const isBusyChecking = effectiveState.status === 'checking';
  const isDownloading = effectiveState.status === 'downloading';
  const isInstalling = effectiveState.status === 'installing';
  const isReady = effectiveState.status === 'ready' || effectiveState.status === 'downloaded';
  const isAvailable = effectiveState.status === 'available';
  const canRetryDownload =
    Boolean(effectiveState.availableVersion) &&
    effectiveState.canAutoInstall &&
    (effectiveState.status === 'error' || effectiveState.status === 'offline');

  const toneStyles: Record<typeof banner.tone, { bg: string; border: string; accent: string }> = {
    neutral: {
      bg: 'var(--bg-surface-2)',
      border: 'var(--border-subtle)',
      accent: 'var(--text-secondary)',
    },
    info: {
      bg: 'var(--accent-primary-bg)',
      border: 'var(--accent-primary-border)',
      accent: 'var(--accent-primary-text)',
    },
    success: {
      bg: 'var(--accent-emerald-bg)',
      border: 'var(--accent-emerald-border)',
      accent: 'var(--accent-emerald)',
    },
    warning: {
      bg: 'var(--accent-amber-bg)',
      border: 'var(--accent-amber-border)',
      accent: 'var(--accent-amber)',
    },
    error: {
      bg: 'rgba(239, 68, 68, 0.12)',
      border: 'rgba(239, 68, 68, 0.36)',
      accent: 'var(--accent-red)',
    },
  };

  const activeTone = toneStyles[banner.tone];

  const handleInstallClick = () => {
    if (effectiveState.presentationActive) {
      setShowEndPresentationPrompt(true);
      return;
    }
    void onInstallAndRestart(false);
  };

  return (
    <div className="sf-dialog-section">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
        <span className="sf-section-title">Application Updates / تحديثات التطبيق</span>
        <button
          type="button"
          className="sf-btn"
          style={{ fontSize: 11, padding: '2px 8px' }}
          onClick={onResetSection}
        >
          <RotateCcw size={12} aria-hidden="true" />
          <span>Reset Defaults</span>
        </button>
      </div>

      {/* Version & Delivery Summary Card */}
      <div
        className="sf-dialog-card"
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))',
          gap: 10,
          alignItems: 'center',
        }}
      >
        <div>
          <div style={{ fontSize: 10.5, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
            Current Version / الإصدار الحالي
          </div>
          <div className="sf-tabular" style={{ fontSize: 14, fontWeight: 700, color: 'var(--text-primary)' }}>
            v{effectiveState.currentVersion}
          </div>
        </div>
        <div>
          <div style={{ fontSize: 10.5, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
            Available Version / الإصدار المتاح
          </div>
          <div className="sf-tabular" style={{ fontSize: 14, fontWeight: 700, color: 'var(--accent-primary-text)' }}>
            {effectiveState.availableVersion ? `v${effectiveState.availableVersion}` : '—'}
          </div>
        </div>
        <div>
          <div style={{ fontSize: 10.5, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
            Delivery Channel
          </div>
          <div style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--text-secondary)', display: 'flex', alignItems: 'center', gap: 5 }}>
            <ShieldCheck size={13} color="var(--accent-emerald)" aria-hidden="true" />
            <span>
              {effectiveState.deliveryMode === 'manual-dmg'
                ? 'GitHub DMG (Manual / Unsigned macOS)'
                : effectiveState.deliveryMode === 'auto-mac'
                ? 'GitHub Auto-Update (macOS)'
                : 'GitHub Differential + SHA-512 (Windows)'}
            </span>
          </div>
        </div>
      </div>

      {/* Live Status Banner */}
      <div
        role="status"
        aria-live="polite"
        style={{
          padding: '10px 12px',
          borderRadius: 'var(--radius-sm)',
          background: activeTone.bg,
          border: `1px solid ${activeTone.border}`,
          display: 'flex',
          flexDirection: 'column',
          gap: 8,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'flex-start', gap: 9 }}>
          {effectiveState.status === 'offline' ? (
            <CloudOff size={17} color={activeTone.accent} style={{ marginTop: 1, flexShrink: 0 }} aria-hidden="true" />
          ) : effectiveState.status === 'error' ? (
            <AlertTriangle size={17} color={activeTone.accent} style={{ marginTop: 1, flexShrink: 0 }} aria-hidden="true" />
          ) : effectiveState.status === 'up-to-date' || isReady ? (
            <CheckCircle2 size={17} color={activeTone.accent} style={{ marginTop: 1, flexShrink: 0 }} aria-hidden="true" />
          ) : effectiveState.status === 'checking' ? (
            <RefreshCw size={17} color={activeTone.accent} style={{ marginTop: 1, flexShrink: 0 }} aria-hidden="true" />
          ) : (
            <Sparkles size={17} color={activeTone.accent} style={{ marginTop: 1, flexShrink: 0 }} aria-hidden="true" />
          )}

          <div style={{ flex: 1 }}>
            <div style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--text-primary)' }}>{banner.title}</div>
            <div style={{ fontSize: 11.5, color: 'var(--text-secondary)', marginTop: 2 }}>{banner.subtitle}</div>
            {effectiveState.lastCheckedAt && (
              <div style={{ fontSize: 10.5, color: 'var(--text-muted)', marginTop: 4 }}>
                Last checked: {new Date(effectiveState.lastCheckedAt).toLocaleString()}
              </div>
            )}
          </div>
        </div>

        {/* Real Download Progress Bar */}
        {isDownloading && effectiveState.progress && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <div
              role="progressbar"
              aria-label="Update download progress"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(effectiveState.progress.percent)}
              style={{
                width: '100%',
                height: 8,
                borderRadius: 999,
                background: 'rgba(255, 255, 255, 0.12)',
                overflow: 'hidden',
              }}
            >
              <div
                style={{
                  width: `${Math.max(2, Math.min(100, effectiveState.progress.percent))}%`,
                  height: '100%',
                  background: 'var(--accent-primary)',
                  transition: 'width 160ms linear',
                }}
              />
            </div>
            <div
              className="sf-tabular"
              style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, color: 'var(--text-secondary)' }}
            >
              <span>
                {effectiveState.progress.percent.toFixed(1)}% ({formatBytes(effectiveState.progress.transferred)} /{' '}
                {effectiveState.progress.total > 0 ? formatBytes(effectiveState.progress.total) : '…'})
              </span>
              <span>{formatBytes(effectiveState.progress.bytesPerSecond)}/s</span>
            </div>
          </div>
        )}

        {/* Action Row */}
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 2 }}>
          <button
            type="button"
            className="sf-btn sf-btn-outline"
            disabled={isBusyChecking || isDownloading || isInstalling}
            onClick={onCheckForUpdates}
          >
            <RefreshCw size={13} aria-hidden="true" />
            <span>{isBusyChecking ? 'Checking…' : 'Check for Updates / التحقق الآن'}</span>
          </button>

          {((isAvailable && effectiveState.canAutoInstall) || canRetryDownload) && (
            <button
              type="button"
              className="sf-btn sf-btn-primary"
              disabled={isDownloading || isInstalling}
              onClick={onDownloadUpdate}
            >
              <Download size={13} aria-hidden="true" />
              <span>{canRetryDownload ? 'Retry Download / إعادة التنزيل' : 'Download Update / تنزيل التحديث'}</span>
            </button>
          )}

          {isAvailable && !effectiveState.canAutoInstall && (
            <button type="button" className="sf-btn sf-btn-primary" onClick={onOpenReleasePage}>
              <ExternalLink size={13} aria-hidden="true" />
              <span>Download DMG from GitHub / تنزيل التحديث يدوياً</span>
            </button>
          )}

          {isReady && (
            <button
              type="button"
              className="sf-btn sf-btn-primary"
              disabled={isInstalling}
              onClick={handleInstallClick}
            >
              <CheckCircle2 size={13} aria-hidden="true" />
              <span>{isInstalling ? 'Restarting…' : 'Install and Restart / تثبيت وإعادة التشغيل'}</span>
            </button>
          )}

          {(isAvailable || isReady) && effectiveState.availableVersion && (
            <button
              type="button"
              className="sf-btn sf-btn-outline"
              disabled={isInstalling}
              onClick={() => onDismissUpdate(effectiveState.availableVersion!)}
            >
              <span>Remind Me Later / تذكيري لاحقاً</span>
            </button>
          )}
        </div>
      </div>

      {/* Presentation Session Active Confirmation Guard */}
      {(showEndPresentationPrompt || effectiveState.restartRequiredConfirmation) && effectiveState.presentationActive && (
        <div
          role="alertdialog"
          aria-labelledby="update-pres-guard-title"
          className="sf-dialog-card"
          style={{
            borderColor: 'var(--accent-amber-border)',
            background: 'var(--accent-amber-bg)',
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
          }}
        >
          <div id="update-pres-guard-title" style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--text-primary)' }}>
            Active Presentation / Smart Board Session Detected — العرض التقديمي يعمل حالياً
          </div>
          <div style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
            Installing the update will close Audience screens and restart SlideFlow Studio. Confirm only if you are ready
            to end the active session now.
          </div>
          <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
            <button
              type="button"
              className="sf-btn sf-btn-outline"
              onClick={() => setShowEndPresentationPrompt(false)}
            >
              Keep Presenting / البقاء في العرض
            </button>
            <button
              type="button"
              className="sf-btn sf-btn-primary"
              onClick={() => {
                setShowEndPresentationPrompt(false);
                void onInstallAndRestart(true);
              }}
            >
              End Presentation &amp; Install / إنهاء العرض والتثبيت
            </button>
          </div>
        </div>
      )}

      {/* Release Notes */}
      {effectiveState.releaseNotes && (
        <div className="sf-dialog-card" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <div style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--text-primary)' }}>
            Release Notes (v{effectiveState.availableVersion ?? effectiveState.currentVersion}) / ملاحظات الإصدار
          </div>
          <pre
            className="sf-scroll"
            style={{
              margin: 0,
              maxHeight: 140,
              overflowY: 'auto',
              whiteSpace: 'pre-wrap',
              fontFamily: 'var(--font-sans)',
              fontSize: 11.5,
              lineHeight: 1.45,
              color: 'var(--text-secondary)',
            }}
          >
            {effectiveState.releaseNotes}
          </pre>
        </div>
      )}

      {/* Preferences */}
      <span className="sf-section-title" style={{ marginTop: 6 }}>
        Update Preferences / تفضيلات التحديث
      </span>
      <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12 }}>
        <input
          type="checkbox"
          checked={updateSettings.autoCheck}
          onChange={(e) => onUpdateSettings({ autoCheck: e.target.checked })}
        />
        <span>Automatically check for updates on startup / التحقق تلقائياً عند التشغيل</span>
      </label>

      <label
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          fontSize: 12,
          opacity: effectiveState.deliveryMode === 'manual-dmg' ? 0.65 : 1,
        }}
      >
        <input
          type="checkbox"
          disabled={effectiveState.deliveryMode === 'manual-dmg'}
          checked={effectiveState.deliveryMode === 'manual-dmg' ? false : updateSettings.autoDownload}
          onChange={(e) => onUpdateSettings({ autoDownload: e.target.checked })}
        />
        <span>
          Download verified updates automatically in background / تنزيل التحديث تلقائياً في الخلفية
          {effectiveState.deliveryMode === 'manual-dmg' && ' (macOS requires signed build for automatic download)'}
        </span>
      </label>

      <label style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 12 }}>
        <span>Release Channel / قناة الإصدار</span>
        <select
          className="sf-select"
          value={updateSettings.channel}
          onChange={(e) => onUpdateSettings({ channel: e.target.value as UpdateChannel })}
        >
          <option value="stable">Stable Releases (Recommended / مستقر)</option>
          <option value="beta">Beta / Early QA Pre-releases (تجريبي)</option>
        </select>
      </label>
    </div>
  );
};
