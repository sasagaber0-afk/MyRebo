import React, { useEffect, useRef, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  EyeOff,
  Film,
  GripHorizontal,
  MoveHorizontal,
  Pause,
  Play,
  Repeat,
  Snowflake,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type { MediaAsset, MediaElement } from '@shared/documentModel';
import {
  clampVideoFps,
  computeMediaFrameInfo,
  decideMediaClockSync,
  STANDARD_VIDEO_FPS_PRESETS,
  type MediaControlCommand,
  type MediaPlaybackState,
} from '@shared/mediaPlayback';
import { base64ToUint8Array } from '@engine/parser/documentLoader';
import { slideToScreen, type ViewportState } from '@engine/zoom/zoomEngine';

interface BlobPoolEntry {
  url: string;
  refCount: number;
  sig: string;
}

const sharedMediaBlobUrlPool = new Map<string, BlobPoolEntry>();

function computeAssetSignature(asset: MediaAsset): string {
  const b64 = asset.dataBase64 ?? '';
  return `${asset.mimeType}|${b64.length}|${b64.slice(0, 24)}|${b64.slice(-24)}`;
}

function buildPoolKey(assetId: string, sig: string): string {
  return `${assetId}::${sig}`;
}

export function acquireSharedMediaBlobUrl(asset?: MediaAsset): string | null {
  if (!asset?.dataBase64 || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
    return null;
  }
  const sig = computeAssetSignature(asset);
  const poolKey = buildPoolKey(asset.id, sig);
  const existing = sharedMediaBlobUrlPool.get(poolKey);
  if (existing) {
    existing.refCount += 1;
    return existing.url;
  }
  try {
    const bytes = base64ToUint8Array(asset.dataBase64);
    const blob = new Blob([bytes as unknown as BlobPart], {
      type: asset.mimeType || 'application/octet-stream',
    });
    const url = URL.createObjectURL(blob);
    sharedMediaBlobUrlPool.set(poolKey, { url, refCount: 1, sig });
    return url;
  } catch {
    return null;
  }
}

export function releaseSharedMediaBlobUrl(assetId: string, sig: string): void {
  const poolKey = buildPoolKey(assetId, sig);
  const entry = sharedMediaBlobUrlPool.get(poolKey);
  if (!entry) return;
  entry.refCount -= 1;
  if (entry.refCount <= 0) {
    sharedMediaBlobUrlPool.delete(poolKey);
    if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
      URL.revokeObjectURL(entry.url);
    }
  }
}

export function getActiveMediaBlobUrlCount(): number {
  return sharedMediaBlobUrlPool.size;
}

export function clearSharedMediaBlobUrlsForTest(): void {
  for (const entry of sharedMediaBlobUrlPool.values()) {
    if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
      URL.revokeObjectURL(entry.url);
    }
  }
  sharedMediaBlobUrlPool.clear();
}

function useMediaBlobUrl(asset?: MediaAsset): string | null {
  const [blobUrl, setBlobUrl] = useState<string | null>(null);

  useEffect(() => {
    if (!asset?.dataBase64) {
      setBlobUrl(null);
      return;
    }
    const sig = computeAssetSignature(asset);
    const url = acquireSharedMediaBlobUrl(asset);
    setBlobUrl(url);
    return () => {
      if (url) {
        releaseSharedMediaBlobUrl(asset.id, sig);
      }
    };
  }, [asset?.id, asset?.dataBase64, asset?.mimeType]);

  return blobUrl;
}

function snapToStandardVideoFps(rawFps: number): number {
  for (const preset of STANDARD_VIDEO_FPS_PRESETS) {
    if (Math.abs(rawFps - preset) / preset <= 0.03) {
      return preset;
    }
  }
  return clampVideoFps(Math.round(rawFps * 100) / 100, 30);
}

interface VideoFrameMetadataLike {
  mediaTime: number;
}

type VideoWithRvfc = HTMLVideoElement & {
  requestVideoFrameCallback?: (cb: (now: number, meta: VideoFrameMetadataLike) => void) => number;
  cancelVideoFrameCallback?: (handle: number) => void;
};

export function computeMediaSurfaceTransform(
  viewport: ViewportState,
  element: Pick<MediaElement, 'x' | 'y' | 'rotation'>
): string {
  const topLeft = slideToScreen(viewport, element.x, element.y);
  const rot = element.rotation ? ` rotate(${element.rotation}deg)` : '';
  return `translate3d(${topLeft.x}px, ${topLeft.y}px, 0) scale(${viewport.zoom})${rot}`;
}

interface MediaOverlaySurfaceProps {
  element: MediaElement;
  slideId: string;
  paneId?: string;
  asset: MediaAsset;
  viewport: ViewportState;
  surfaceRef?: (el: HTMLDivElement | null) => void;
  playbackState?: MediaPlaybackState;
  onReportDuration?: (durationSec: number) => void;
  onLocalTimeUpdate?: (timeSec: number) => void;
  onDetectedFps?: (fps: number, isVfrSuspected: boolean) => void;
  onFramePresented?: (timeSec: number, frameSeq: number) => void;
}

export const MediaOverlayPlayerSurface: React.FC<MediaOverlaySurfaceProps> = ({
  element,
  paneId,
  asset,
  viewport,
  surfaceRef,
  playbackState,
  onReportDuration,
  onLocalTimeUpdate,
  onDetectedFps,
  onFramePresented,
}) => {
  const blobUrl = useMediaBlobUrl(asset);
  const mediaRef = useRef<HTMLMediaElement | null>(null);
  const lastAppliedCommandSeqRef = useRef<number>(0);
  const pendingSeekTimeRef = useRef<number | null>(null);
  const seekGenRef = useRef<number>(0);
  const [presentedFrameSeq, setPresentedFrameSeq] = useState<number>(0);
  const [mediaError, setMediaError] = useState<string | null>(null);
  const presentedFrameSeqRef = useRef<number>(0);
  const rvfcLastMediaTimeRef = useRef<number | null>(null);
  const rvfcDeltasRef = useRef<number[]>([]);
  const lastReportedFpsKeyRef = useRef<string>('');
  const rvfcLoopHandleRef = useRef<number | null>(null);

  useEffect(() => {
    lastAppliedCommandSeqRef.current = 0;
    pendingSeekTimeRef.current = null;
    rvfcLastMediaTimeRef.current = null;
    rvfcDeltasRef.current = [];
    setMediaError(null);
  }, [blobUrl, element.id, paneId]);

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
      const decision = decideMediaClockSync(
        el.currentTime || 0,
        playbackState,
        lastAppliedCommandSeqRef.current,
        Date.now()
      );
      if ((playbackState.commandSeq ?? 0) > lastAppliedCommandSeqRef.current) {
        lastAppliedCommandSeqRef.current = playbackState.commandSeq ?? 0;
      }
      if (decision.shouldSeek) {
        seekGenRef.current += 1;
        if (el.readyState < 1) {
          pendingSeekTimeRef.current = decision.targetTimeSec;
        } else {
          pendingSeekTimeRef.current = null;
          try {
            el.currentTime = decision.targetTimeSec;
          } catch {
            pendingSeekTimeRef.current = decision.targetTimeSec;
          }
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

  // Passive requestVideoFrameCallback interval observer during active video playback
  useEffect(() => {
    if (element.mediaKind !== 'video' || !blobUrl) return;
    const vid = mediaRef.current as VideoWithRvfc | null;
    if (!vid || typeof vid.requestVideoFrameCallback !== 'function') return;

    const isPlaying = Boolean(playbackState?.playing && !playbackState?.frozen);
    if (!isPlaying || playbackState?.fpsSource === 'manual') return;

    let cancelled = false;
    const tick = (_now: number, meta: VideoFrameMetadataLike) => {
      if (cancelled) return;
      if (typeof meta?.mediaTime === 'number' && Number.isFinite(meta.mediaTime)) {
        const prev = rvfcLastMediaTimeRef.current;
        rvfcLastMediaTimeRef.current = meta.mediaTime;
        if (prev !== null && meta.mediaTime > prev) {
          const dt = meta.mediaTime - prev;
          if (dt > 0.004 && dt < 0.25) {
            rvfcDeltasRef.current.push(dt);
            if (rvfcDeltasRef.current.length > 24) rvfcDeltasRef.current.shift();
            if (rvfcDeltasRef.current.length >= 6) {
              const deltas = rvfcDeltasRef.current;
              const sorted = [...deltas].sort((a, b) => a - b);
              const medianDt = sorted[Math.floor(sorted.length / 2)];
              const mean = deltas.reduce((s, x) => s + x, 0) / deltas.length;
              const variance = deltas.reduce((s, x) => s + (x - mean) ** 2, 0) / deltas.length;
              const cov = Math.sqrt(variance) / Math.max(1e-6, mean);
              const vfr = cov > 0.25;
              const estFps = snapToStandardVideoFps(1 / Math.max(0.004, medianDt));
              const sig = `${estFps}:${vfr ? 1 : 0}`;
              if (sig !== lastReportedFpsKeyRef.current) {
                lastReportedFpsKeyRef.current = sig;
                onDetectedFps?.(estFps, vfr);
              }
            }
          }
        }
      }
      if (!cancelled && typeof vid.requestVideoFrameCallback === 'function') {
        rvfcLoopHandleRef.current = vid.requestVideoFrameCallback(tick);
      }
    };
    rvfcLoopHandleRef.current = vid.requestVideoFrameCallback(tick);
    return () => {
      cancelled = true;
      if (rvfcLoopHandleRef.current !== null && typeof vid.cancelVideoFrameCallback === 'function') {
        try {
          vid.cancelVideoFrameCallback(rvfcLoopHandleRef.current);
        } catch {
          // ignore
        }
      }
      rvfcLoopHandleRef.current = null;
    };
  }, [blobUrl, element.mediaKind, onDetectedFps, playbackState?.fpsSource, playbackState?.frozen, playbackState?.playing]);

  if (!blobUrl) return null;

  const topLeft = slideToScreen(viewport, element.x, element.y);
  const widthPx = Math.max(12, element.width * viewport.zoom);
  const heightPx = Math.max(12, element.height * viewport.zoom);

  const handleLoadedMetadata = (el: HTMLMediaElement) => {
    const d = el.duration;
    if (Number.isFinite(d) && d > 0) onReportDuration?.(d);
    if (pendingSeekTimeRef.current !== null) {
      const target = pendingSeekTimeRef.current;
      pendingSeekTimeRef.current = null;
      try {
        el.currentTime = Number.isFinite(d) && d > 0 ? Math.min(d, Math.max(0, target)) : Math.max(0, target);
      } catch {
        // ignore
      }
    }
  };

  const handleMediaSeeked = (el: HTMLMediaElement) => {
    const captureGen = seekGenRef.current;
    const markPresented = (presentedTime: number) => {
      if (captureGen !== seekGenRef.current) return;
      presentedFrameSeqRef.current += 1;
      setPresentedFrameSeq(presentedFrameSeqRef.current);
      onLocalTimeUpdate?.(presentedTime);
      onFramePresented?.(presentedTime, presentedFrameSeqRef.current);
    };
    const vid = el as VideoWithRvfc;
    if (element.mediaKind === 'video' && typeof vid.requestVideoFrameCallback === 'function') {
      let fired = false;
      vid.requestVideoFrameCallback((_now, meta) => {
        fired = true;
        markPresented(typeof meta?.mediaTime === 'number' ? meta.mediaTime : el.currentTime);
      });
      // Safe fallback in case frame callback is suppressed on a paused element
      window.setTimeout(() => {
        if (!fired) markPresented(el.currentTime);
      }, 32);
    } else {
      markPresented(el.currentTime);
    }
  };

  if (element.mediaKind === 'audio') {
    return (
      <>
        <audio
          ref={mediaRef as React.RefObject<HTMLAudioElement>}
          src={blobUrl}
          preload="metadata"
          onLoadedMetadata={(e) => {
            setMediaError(null);
            handleLoadedMetadata(e.currentTarget);
          }}
          onSeeked={(e) => handleMediaSeeked(e.currentTarget)}
          onTimeUpdate={(e) => onLocalTimeUpdate?.(e.currentTarget.currentTime)}
          onError={() =>
            setMediaError(`Unsupported or corrupt audio (${asset.fileName || asset.mimeType})`)
          }
          style={{ display: 'none' }}
        />
        {mediaError && (
          <div
            role="status"
            data-media-error="1"
            style={{
              position: 'absolute',
              left: topLeft.x,
              top: topLeft.y,
              padding: '4px 8px',
              background: 'rgba(127, 29, 29, 0.9)',
              color: '#fef2f2',
              fontSize: 11,
              borderRadius: 4,
              pointerEvents: 'none',
            }}
          >
            {mediaError}
          </div>
        )}
      </>
    );
  }

  return (
    <div
      ref={surfaceRef}
      style={{
        position: 'absolute',
        left: 0,
        top: 0,
        width: Math.max(12, element.width),
        height: Math.max(12, element.height),
        transform: computeMediaSurfaceTransform(viewport, element),
        transformOrigin: '0 0',
        willChange: 'transform',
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
        data-media-element-id={element.id}
        data-pane-id={paneId ?? 'pane-1'}
        data-presented-frame-seq={presentedFrameSeq}
        data-video-current-time={(playbackState?.currentTimeSec ?? 0).toFixed(4)}
        data-video-fps={String(playbackState?.fps ?? 30)}
        data-video-fps-source={playbackState?.fpsSource ?? 'assumed'}
        onLoadedMetadata={(e) => {
          setMediaError(null);
          handleLoadedMetadata(e.currentTarget);
        }}
        onSeeked={(e) => handleMediaSeeked(e.currentTarget)}
        onTimeUpdate={(e) => onLocalTimeUpdate?.(e.currentTarget.currentTime)}
        onError={() =>
          setMediaError(`Unsupported or corrupt video (${asset.fileName || asset.mimeType})`)
        }
        style={{
          width: '100%',
          height: '100%',
          objectFit: 'contain',
          display: 'block',
          background: '#020617',
          pointerEvents: 'none',
        }}
      />
      {mediaError && (
        <div
          role="status"
          data-media-error="1"
          style={{
            position: 'absolute',
            inset: 0,
            display: 'grid',
            placeItems: 'center',
            background: 'rgba(15, 23, 42, 0.92)',
            color: '#fca5a5',
            fontSize: 12,
            fontWeight: 600,
            padding: 12,
            textAlign: 'center',
            pointerEvents: 'none',
          }}
        >
          {mediaError}
        </div>
      )}
    </div>
  );
};

interface MediaOverlayTransportProps {
  element: MediaElement;
  slideId: string;
  paneId?: string;
  documentId?: string;
  viewport: ViewportState;
  playbackState?: MediaPlaybackState;
  liveTimeSec: number;
  durationSec: number;
  detectedFps?: number;
  isVfrSuspected?: boolean;
  videoScrubMode?: boolean;
  onToggleVideoScrubMode?: () => void;
  onCommand: (cmd: MediaControlCommand) => void;
}

const RATE_STEPS = [0.25, 0.5, 1, 1.5, 2];

export const MediaOverlayTransport: React.FC<MediaOverlayTransportProps> = ({
  element,
  slideId,
  paneId,
  documentId,
  viewport,
  playbackState,
  liveTimeSec,
  durationSec,
  detectedFps,
  isVfrSuspected,
  videoScrubMode,
  onToggleVideoScrubMode,
  onCommand,
}) => {
  const [hidden, setHidden] = useState(false);
  const [customPos, setCustomPos] = useState<{ x: number; y: number } | null>(null);
  const [draggingBar, setDraggingBar] = useState(false);
  const dragStartRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    origX: number;
    origY: number;
  } | null>(null);

  const playing = Boolean(playbackState?.playing && !playbackState?.frozen);
  const frozen = Boolean(playbackState?.frozen);
  const loop = playbackState?.loop ?? (element.loop ?? element.mediaKind === 'video');
  const muted = playbackState?.muted ?? (element.muted ?? false);
  const rate = playbackState?.playbackRate ?? 1;
  const resolvedFps = playbackState?.fps ?? detectedFps ?? 30;
  const resolvedFpsSource =
    playbackState?.fpsSource ?? (detectedFps ? 'detected' : 'assumed');
  const resolvedVfr = Boolean(playbackState?.isVfrSuspected ?? isVfrSuspected);
  const effDuration = durationSec > 0 ? durationSec : playbackState?.durationSec ?? 0;
  const displayTime =
    playbackState && (!playbackState.playing || playbackState.frozen)
      ? playbackState.currentTimeSec
      : liveTimeSec;

  const frameInfo = computeMediaFrameInfo(displayTime, effDuration, resolvedFps);

  const paneW = Math.max(380, viewport.viewportWidth || 800);
  const paneH = Math.max(200, viewport.viewportHeight || 600);
  const barWidth = Math.max(360, Math.min(620, paneW - 16));
  const barHeight = 64;
  const clampBarPos = (x: number, y: number) => ({
    x: Math.max(8, Math.min(Math.max(8, paneW - barWidth - 8), x)),
    y: Math.max(8, Math.min(Math.max(8, paneH - barHeight - 8), y)),
  });
  const defaultLeft = Math.max(8, Math.round((paneW - barWidth) / 2));
  const defaultTop = Math.max(10, paneH - 74);
  const resolvedPos = customPos ? clampBarPos(customPos.x, customPos.y) : { x: defaultLeft, y: defaultTop };
  const barLeft = resolvedPos.x;
  const barTop = resolvedPos.y;

  if (hidden) {
    return (
      <button
        type="button"
        className="sf-btn sf-dock"
        data-media-transport-restore="1"
        data-pane-id={paneId ?? 'pane-1'}
        data-media-element-id={element.id}
        aria-label="Show video controls"
        title="Show video controls"
        onPointerDown={(e) => e.stopPropagation()}
        onPointerMove={(e) => e.stopPropagation()}
        onPointerUp={(e) => e.stopPropagation()}
        onDoubleClick={(e) => e.stopPropagation()}
        onClick={(e) => {
          e.stopPropagation();
          setHidden(false);
        }}
        style={{
          position: 'absolute',
          right: 12,
          bottom: 12,
          zIndex: 34,
          padding: '4px 10px',
          fontSize: 11,
          display: 'inline-flex',
          alignItems: 'center',
          gap: 5,
          borderRadius: 999,
          opacity: 0.9,
        }}
      >
        <Film size={13} aria-hidden="true" />
        <span>Controls</span>
      </button>
    );
  }

  const nextRate = () => {
    const idx = RATE_STEPS.findIndex((r) => Math.abs(r - rate) < 0.05);
    return RATE_STEPS[(idx + 1) % RATE_STEPS.length];
  };

  const emit = (cmd: MediaControlCommand) => {
    onCommand({
      ...cmd,
      ...(paneId ? { paneId } : {}),
      ...(documentId ? { documentId } : {}),
    });
  };

  const fpsBadgeLabel = resolvedVfr
    ? `${resolvedFps}fps VFR?`
    : resolvedFpsSource === 'manual'
    ? `${resolvedFps}fps`
    : resolvedFpsSource === 'detected'
    ? `~${resolvedFps}fps`
    : `${resolvedFps}fps*`;

  const statusLabel = frozen ? 'FROZEN' : playing ? 'PLAY' : 'PAUSE';

  return (
    <div
      className="sf-dock"
      data-media-transport="1"
      data-tour-id="tour-video-bar"
      data-pane-id={paneId ?? 'pane-1'}
      data-media-element-id={element.id}
      tabIndex={0}
      onPointerDown={(e) => e.stopPropagation()}
      onPointerMove={(e) => e.stopPropagation()}
      onPointerUp={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        const stepSize = e.shiftKey ? 5 : 1;
        if (e.key === 'ArrowLeft') {
          e.preventDefault();
          e.stopPropagation();
          emit({
            kind: 'step-frame',
            slideId,
            elementId: element.id,
            deltaFrames: -stepSize,
            fps: resolvedFps,
          });
        } else if (e.key === 'ArrowRight') {
          e.preventDefault();
          e.stopPropagation();
          emit({
            kind: 'step-frame',
            slideId,
            elementId: element.id,
            deltaFrames: stepSize,
            fps: resolvedFps,
          });
        } else if (e.key === ' ') {
          const tgt = e.target as HTMLElement | null;
          if (tgt && (tgt.tagName === 'INPUT' || tgt.tagName === 'SELECT' || tgt.tagName === 'TEXTAREA')) {
            return;
          }
          e.stopPropagation();
          if (tgt?.tagName !== 'BUTTON') {
            e.preventDefault();
            emit(
              playing
                ? { kind: 'pause', slideId, elementId: element.id, currentTimeSec: displayTime, durationSec: effDuration }
                : { kind: 'play', slideId, elementId: element.id, currentTimeSec: displayTime, durationSec: effDuration }
            );
          }
        }
      }}
      onKeyUp={(e) => {
        if (e.key === ' ') {
          e.stopPropagation();
        }
      }}
      style={{
        position: 'absolute',
        left: barLeft,
        top: barTop,
        width: barWidth,
        padding: '4px 8px',
        display: 'flex',
        flexDirection: 'column',
        gap: 3,
        zIndex: 34,
        fontSize: 11,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
        <div
          data-media-transport-drag="1"
          data-tour-id="tour-video-drag"
          title="Drag to move video controls · Double-click to reset position"
          onPointerDown={(e) => {
            e.stopPropagation();
            if (e.button !== 0) return;
            e.preventDefault();
            try {
              e.currentTarget.setPointerCapture(e.pointerId);
            } catch {
              // ignore
            }
            dragStartRef.current = {
              pointerId: e.pointerId,
              startX: e.clientX,
              startY: e.clientY,
              origX: barLeft,
              origY: barTop,
            };
            setDraggingBar(true);
          }}
          onPointerMove={(e) => {
            const st = dragStartRef.current;
            if (!st || st.pointerId !== e.pointerId) return;
            e.stopPropagation();
            const nextPos = clampBarPos(
              st.origX + (e.clientX - st.startX),
              st.origY + (e.clientY - st.startY)
            );
            setCustomPos(nextPos);
          }}
          onPointerUp={(e) => {
            if (dragStartRef.current?.pointerId === e.pointerId) {
              e.stopPropagation();
              dragStartRef.current = null;
              setDraggingBar(false);
              try {
                if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                  e.currentTarget.releasePointerCapture(e.pointerId);
                }
              } catch {
                // ignore
              }
            }
          }}
          onLostPointerCapture={() => {
            dragStartRef.current = null;
            setDraggingBar(false);
          }}
          onDoubleClick={(e) => {
            e.stopPropagation();
            setCustomPos(null);
          }}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            width: 18,
            height: 26,
            cursor: draggingBar ? 'grabbing' : 'grab',
            color: 'var(--text-muted)',
            flexShrink: 0,
            touchAction: 'none',
          }}
        >
          <GripHorizontal size={13} aria-hidden="true" />
        </div>

        <button
          type="button"
          className="sf-btn sf-icon-btn"
          style={{ minWidth: 28, minHeight: 28 }}
          onClick={() =>
            emit(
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
          className={`sf-btn sf-icon-btn ${frozen ? 'sf-btn-primary' : ''}`}
          style={{ minWidth: 28, minHeight: 28 }}
          aria-pressed={frozen}
          onClick={() => emit({ kind: 'freeze', slideId, elementId: element.id, frozen: !frozen })}
          title="Freeze Cine Frame"
          aria-label="Freeze cine frame"
        >
          <Snowflake size={12} aria-hidden="true" />
        </button>

        <button
          type="button"
          className="sf-btn sf-icon-btn"
          style={{ minWidth: 28, minHeight: 28 }}
          onClick={() =>
            emit({ kind: 'step-frame', slideId, elementId: element.id, deltaFrames: -5, fps: resolvedFps })
          }
          title="Step Back 5 Frames"
          aria-label="Step back 5 frames"
        >
          <ChevronsLeft size={13} aria-hidden="true" />
        </button>

        <button
          type="button"
          className="sf-btn sf-icon-btn"
          style={{ minWidth: 28, minHeight: 28 }}
          onClick={() =>
            emit({ kind: 'step-frame', slideId, elementId: element.id, deltaFrames: -1, fps: resolvedFps })
          }
          title="Step Back 1 Frame"
          aria-label="Step back 1 frame"
        >
          <ChevronLeft size={13} aria-hidden="true" />
        </button>

        <button
          type="button"
          className="sf-btn sf-icon-btn"
          style={{ minWidth: 28, minHeight: 28 }}
          onClick={() =>
            emit({ kind: 'step-frame', slideId, elementId: element.id, deltaFrames: 1, fps: resolvedFps })
          }
          title="Step Forward 1 Frame"
          aria-label="Step forward 1 frame"
        >
          <ChevronRight size={13} aria-hidden="true" />
        </button>

        <button
          type="button"
          className="sf-btn sf-icon-btn"
          style={{ minWidth: 28, minHeight: 28 }}
          onClick={() =>
            emit({ kind: 'step-frame', slideId, elementId: element.id, deltaFrames: 5, fps: resolvedFps })
          }
          title="Step Forward 5 Frames"
          aria-label="Step forward 5 frames"
        >
          <ChevronsRight size={13} aria-hidden="true" />
        </button>

        <input
          type="range"
          min={0}
          max={Math.max(0.05, effDuration)}
          step={Math.max(0.005, 1 / Math.max(1, resolvedFps))}
          value={Math.min(effDuration || 0, Math.max(0, displayTime))}
          onPointerDown={(e) => e.stopPropagation()}
          onPointerMove={(e) => e.stopPropagation()}
          onPointerUp={(e) => e.stopPropagation()}
          onChange={(e) =>
            emit({
              kind: 'seek',
              slideId,
              elementId: element.id,
              timeSec: Number(e.target.value),
              durationSec: effDuration,
            })
          }
          aria-label={`Scrub ${element.label}`}
          style={{ flex: 1, minWidth: 70 }}
        />

        <button
          type="button"
          className="sf-btn"
          onClick={() => emit({ kind: 'set-rate', slideId, elementId: element.id, playbackRate: nextRate() })}
          title="Cycle Playback Speed"
          style={{ fontSize: 10.5, padding: '2px 5px', minWidth: 34, minHeight: 26 }}
        >
          {rate}x
        </button>

        <button
          type="button"
          className="sf-btn sf-icon-btn"
          data-tour-id="tour-video-hide"
          style={{ minWidth: 26, minHeight: 26 }}
          aria-pressed={loop}
          onClick={() => emit({ kind: 'set-loop', slideId, elementId: element.id, loop: !loop })}
          title="Loop Cine Playback"
          aria-label="Toggle loop"
        >
          <Repeat size={12} aria-hidden="true" />
        </button>

        <button
          type="button"
          className="sf-btn sf-icon-btn"
          data-tour-id="tour-video-hide"
          style={{ minWidth: 26, minHeight: 26 }}
          aria-pressed={muted}
          onClick={() => emit({ kind: 'set-muted', slideId, elementId: element.id, muted: !muted })}
          title={muted ? 'Unmute' : 'Mute'}
          aria-label={muted ? 'Unmute media' : 'Mute media'}
        >
          {muted ? <VolumeX size={12} aria-hidden="true" /> : <Volume2 size={12} aria-hidden="true" />}
        </button>

        {onToggleVideoScrubMode && (
          <button
            type="button"
            className={`sf-btn sf-icon-btn ${videoScrubMode ? 'sf-btn-primary' : ''}`}
            data-tour-id="tour-video-scrub"
            style={{ minWidth: 26, minHeight: 26 }}
            aria-pressed={Boolean(videoScrubMode)}
            onClick={onToggleVideoScrubMode}
            title="Gesture Scrub Mode: drag left/right on video to scrub frames · Also works with 2-finger horizontal swipe or Alt+Scroll"
            aria-label="Toggle video gesture scrub mode"
          >
            <MoveHorizontal size={12} aria-hidden="true" />
          </button>
        )}

        <button
          type="button"
          className="sf-btn sf-icon-btn"
          data-tour-id="tour-video-hide"
          style={{ minWidth: 26, minHeight: 26 }}
          onClick={() => setHidden(true)}
          title="Hide video controls"
          aria-label="Hide video controls"
        >
          <EyeOff size={12} aria-hidden="true" />
        </button>
      </div>

      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 6,
          fontSize: 10,
          color: 'var(--text-secondary)',
        }}
      >
        <span
          className="sf-tabular"
          data-testid="media-cine-readout"
          style={{ fontWeight: 600 }}
        >
          {statusLabel} · {frameInfo.timecode}/{frameInfo.durationTimecode} · F
          {frameInfo.totalFrames > 0 ? `${frameInfo.frameIndex}/${frameInfo.totalFrames}` : frameInfo.frameIndex}
        </span>

        <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          <span
            title={
              resolvedVfr
                ? 'Variable frame rate observed — frame steps are approximate time steps'
                : resolvedFpsSource === 'assumed'
                ? 'Assumed default FPS (browser does not expose exact container CFR metadata); choose preset if needed'
                : resolvedFpsSource === 'detected'
                ? 'Estimated from observed video frame callbacks'
                : 'User-selected CFR preset'
            }
            style={{ opacity: 0.9 }}
          >
            {fpsBadgeLabel}
          </span>
          <select
            className="sf-select"
            aria-label="Video FPS preset"
            value={String(resolvedFps)}
            onPointerDown={(e) => e.stopPropagation()}
            onChange={(e) =>
              emit({
                kind: 'set-fps',
                slideId,
                elementId: element.id,
                fps: Number(e.target.value),
                fpsSource: 'manual',
              })
            }
            style={{ height: 20, fontSize: 10, padding: '0 4px' }}
          >
            {!STANDARD_VIDEO_FPS_PRESETS.some((p) => Math.abs(p - resolvedFps) < 0.01) && (
              <option value={String(resolvedFps)}>{resolvedFps} fps</option>
            )}
            {STANDARD_VIDEO_FPS_PRESETS.map((preset) => (
              <option key={preset} value={String(preset)}>
                {preset} fps
              </option>
            ))}
          </select>
        </div>
      </div>
    </div>
  );
};
