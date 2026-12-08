import React, { useEffect, useRef, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Pause,
  Play,
  Repeat,
  Snowflake,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type { MediaAsset, MediaElement } from '@shared/documentModel';
import {
  computeSyncedMediaTime,
  shouldResyncMediaClock,
  type MediaControlCommand,
  type MediaPlaybackState,
} from '@shared/mediaPlayback';
import { base64ToUint8Array } from '@engine/parser/documentLoader';
import { slideToScreen, type ViewportState } from '@engine/zoom/zoomEngine';

function useMediaBlobUrl(asset?: MediaAsset): string | null {
  const [blobUrl, setBlobUrl] = useState<string | null>(null);

  useEffect(() => {
    if (!asset?.dataBase64 || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
      setBlobUrl(null);
      return;
    }
    let revoked = false;
    let url: string | null = null;
    try {
      const bytes = base64ToUint8Array(asset.dataBase64);
      const blob = new Blob([bytes as unknown as BlobPart], {
        type: asset.mimeType || 'application/octet-stream',
      });
      url = URL.createObjectURL(blob);
      setBlobUrl(url);
    } catch {
      setBlobUrl(null);
    }
    return () => {
      if (!revoked && url && typeof URL.revokeObjectURL === 'function') {
        revoked = true;
        URL.revokeObjectURL(url);
      }
    };
  }, [asset?.id, asset?.dataBase64, asset?.mimeType]);

  return blobUrl;
}

function formatMediaClock(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const whole = Math.floor(seconds);
  const mins = Math.floor(whole / 60);
  const secs = whole % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

interface MediaOverlaySurfaceProps {
  element: MediaElement;
  slideId: string;
  asset: MediaAsset;
  viewport: ViewportState;
  playbackState?: MediaPlaybackState;
  onReportDuration?: (durationSec: number) => void;
  onLocalTimeUpdate?: (timeSec: number) => void;
}

export const MediaOverlayPlayerSurface: React.FC<MediaOverlaySurfaceProps> = ({
  element,
  asset,
  viewport,
  playbackState,
  onReportDuration,
  onLocalTimeUpdate,
}) => {
  const blobUrl = useMediaBlobUrl(asset);
  const mediaRef = useRef<HTMLMediaElement | null>(null);

  useEffect(() => {
    const el = mediaRef.current;
    if (!el || !blobUrl) return;

    const rate = playbackState?.playbackRate ?? 1;
    const loop = playbackState?.loop ?? (element.loop ?? element.mediaKind === 'video');
    const muted = playbackState?.muted ?? (element.muted ?? false);
    const shouldPlay = Boolean(playbackState?.playing && !playbackState?.frozen);

    if (Math.abs(el.playbackRate - rate) > 0.01) {
      el.playbackRate = rate;
    }
    el.loop = loop;
    el.muted = muted;

    if (playbackState) {
      const targetTime = computeSyncedMediaTime(playbackState, Date.now());
      if (shouldResyncMediaClock(el.currentTime || 0, targetTime)) {
        try {
          el.currentTime = targetTime;
        } catch {
          // Ignore seek before metadata loaded
        }
      }
    }

    if (shouldPlay) {
      if (el.paused) {
        const playPromise = el.play();
        if (playPromise && typeof playPromise.catch === 'function') {
          playPromise.catch(() => {});
        }
      }
    } else if (!el.paused) {
      el.pause();
    }
  }, [
    blobUrl,
    element.loop,
    element.mediaKind,
    element.muted,
    playbackState,
  ]);

  if (!blobUrl) return null;

  const topLeft = slideToScreen(viewport, element.x, element.y);
  const widthPx = Math.max(12, element.width * viewport.zoom);
  const heightPx = Math.max(12, element.height * viewport.zoom);

  if (element.mediaKind === 'audio') {
    return (
      <audio
        ref={mediaRef as React.RefObject<HTMLAudioElement>}
        src={blobUrl}
        preload="metadata"
        onLoadedMetadata={(e) => {
          const d = e.currentTarget.duration;
          if (Number.isFinite(d) && d > 0) onReportDuration?.(d);
        }}
        onTimeUpdate={(e) => onLocalTimeUpdate?.(e.currentTarget.currentTime)}
        style={{ display: 'none' }}
      />
    );
  }

  return (
    <div
      style={{
        position: 'absolute',
        left: topLeft.x,
        top: topLeft.y,
        width: widthPx,
        height: heightPx,
        transform: element.rotation ? `rotate(${element.rotation}deg)` : undefined,
        transformOrigin: 'center center',
        opacity: element.opacity,
        pointerEvents: 'none',
        overflow: 'hidden',
        borderRadius: 4,
      }}
    >
      <video
        ref={mediaRef as React.RefObject<HTMLVideoElement>}
        src={blobUrl}
        playsInline
        preload="metadata"
        onLoadedMetadata={(e) => {
          const d = e.currentTarget.duration;
          if (Number.isFinite(d) && d > 0) onReportDuration?.(d);
        }}
        onTimeUpdate={(e) => onLocalTimeUpdate?.(e.currentTarget.currentTime)}
        style={{
          width: '100%',
          height: '100%',
          objectFit: 'contain',
          display: 'block',
          background: '#020617',
          pointerEvents: 'none',
        }}
      />
    </div>
  );
};

interface MediaOverlayTransportProps {
  element: MediaElement;
  slideId: string;
  viewport: ViewportState;
  playbackState?: MediaPlaybackState;
  liveTimeSec: number;
  durationSec: number;
  onCommand: (cmd: MediaControlCommand) => void;
}

const RATE_STEPS = [0.25, 0.5, 1, 1.5, 2];

export const MediaOverlayTransport: React.FC<MediaOverlayTransportProps> = ({
  element,
  slideId,
  viewport,
  playbackState,
  liveTimeSec,
  durationSec,
  onCommand,
}) => {
  const playing = Boolean(playbackState?.playing && !playbackState?.frozen);
  const frozen = Boolean(playbackState?.frozen);
  const loop = playbackState?.loop ?? (element.loop ?? element.mediaKind === 'video');
  const muted = playbackState?.muted ?? (element.muted ?? false);
  const rate = playbackState?.playbackRate ?? 1;
  const effDuration = durationSec > 0 ? durationSec : playbackState?.durationSec ?? 0;
  const displayTime =
    playbackState && (!playbackState.playing || playbackState.frozen)
      ? playbackState.currentTimeSec
      : liveTimeSec;

  const topLeft = slideToScreen(viewport, element.x, element.y);
  const widthPx = element.width * viewport.zoom;
  const heightPx = element.height * viewport.zoom;
  const barWidth = Math.max(280, Math.min(460, widthPx));
  const barLeft = Math.max(8, Math.min(viewport.viewportWidth - barWidth - 8, topLeft.x + (widthPx - barWidth) / 2));
  const barTop = Math.max(10, Math.min(viewport.viewportHeight - 48, topLeft.y + heightPx - 44));

  const nextRate = () => {
    const idx = RATE_STEPS.findIndex((r) => Math.abs(r - rate) < 0.05);
    return RATE_STEPS[(idx + 1) % RATE_STEPS.length];
  };

  return (
    <div
      className="sf-dock"
      onPointerDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      style={{
        position: 'absolute',
        left: barLeft,
        top: barTop,
        width: barWidth,
        padding: '4px 8px',
        display: 'flex',
        alignItems: 'center',
        gap: 5,
        zIndex: 34,
        fontSize: 11,
      }}
    >
      <button
        type="button"
        className="sf-btn sf-icon-btn"
        onClick={() =>
          onCommand(
            playing
              ? { kind: 'pause', slideId, elementId: element.id, currentTimeSec: displayTime, durationSec: effDuration }
              : { kind: 'play', slideId, elementId: element.id, currentTimeSec: displayTime, durationSec: effDuration }
          )
        }
        title={playing ? 'Pause Media' : 'Play Media'}
        aria-label={playing ? 'Pause media' : 'Play media'}
      >
        {playing ? <Pause size={13} aria-hidden="true" /> : <Play size={13} aria-hidden="true" />}
      </button>

      <button
        type="button"
        className="sf-btn sf-icon-btn"
        aria-pressed={frozen}
        onClick={() => onCommand({ kind: 'freeze', slideId, elementId: element.id, frozen: !frozen })}
        title="Freeze Cine Frame"
        aria-label="Freeze cine frame"
      >
        <Snowflake size={12} aria-hidden="true" />
      </button>

      <button
        type="button"
        className="sf-btn sf-icon-btn"
        onClick={() => onCommand({ kind: 'step-frame', slideId, elementId: element.id, deltaFrames: -1 })}
        title="Step Back 1 Frame"
        aria-label="Step back 1 frame"
      >
        <ChevronLeft size={13} aria-hidden="true" />
      </button>

      <button
        type="button"
        className="sf-btn sf-icon-btn"
        onClick={() => onCommand({ kind: 'step-frame', slideId, elementId: element.id, deltaFrames: 1 })}
        title="Step Forward 1 Frame"
        aria-label="Step forward 1 frame"
      >
        <ChevronRight size={13} aria-hidden="true" />
      </button>

      <input
        type="range"
        min={0}
        max={Math.max(0.1, effDuration)}
        step={0.05}
        value={Math.min(effDuration || 0, Math.max(0, displayTime))}
        onChange={(e) =>
          onCommand({
            kind: 'seek',
            slideId,
            elementId: element.id,
            timeSec: Number(e.target.value),
            durationSec: effDuration,
          })
        }
        aria-label={`Scrub ${element.label}`}
        style={{ flex: 1, minWidth: 60 }}
      />

      <span className="sf-tabular" style={{ minWidth: 56, textAlign: 'center', fontSize: 10.5 }}>
        {formatMediaClock(displayTime)}/{formatMediaClock(effDuration)}
      </span>

      <button
        type="button"
        className="sf-btn"
        onClick={() => onCommand({ kind: 'set-rate', slideId, elementId: element.id, playbackRate: nextRate() })}
        title="Cycle Playback Speed"
        style={{ fontSize: 10.5, padding: '2px 5px', minWidth: 34 }}
      >
        {rate}x
      </button>

      <button
        type="button"
        className="sf-btn sf-icon-btn"
        aria-pressed={loop}
        onClick={() => onCommand({ kind: 'set-loop', slideId, elementId: element.id, loop: !loop })}
        title="Loop Cine Playback"
        aria-label="Toggle loop"
      >
        <Repeat size={12} aria-hidden="true" />
      </button>

      <button
        type="button"
        className="sf-btn sf-icon-btn"
        aria-pressed={muted}
        onClick={() => onCommand({ kind: 'set-muted', slideId, elementId: element.id, muted: !muted })}
        title={muted ? 'Unmute' : 'Mute'}
        aria-label={muted ? 'Unmute media' : 'Mute media'}
      >
        {muted ? <VolumeX size={12} aria-hidden="true" /> : <Volume2 size={12} aria-hidden="true" />}
      </button>
    </div>
  );
};
