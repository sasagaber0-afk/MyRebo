export type MediaControlSource = 'operator' | 'board';
export type VideoFpsSource = 'detected' | 'manual' | 'assumed';

export const STANDARD_VIDEO_FPS_PRESETS = [
  23.976, 24, 25, 29.97, 30, 50, 59.94, 60,
] as const;

export interface MediaPlaybackIdentity {
  paneId?: string;
  documentId?: string;
  slideId: string;
  elementId: string;
}

export interface MediaPlaybackState {
  elementId: string;
  slideId: string;
  paneId?: string;
  documentId?: string;
  playing: boolean;
  currentTimeSec: number;
  durationSec: number;
  playbackRate: number;
  loop: boolean;
  muted: boolean;
  frozen: boolean;
  fps?: number;
  fpsSource?: VideoFpsSource;
  isVfrSuspected?: boolean;
  commandSeq?: number;
  lastCommandKind?: MediaControlCommand['kind'];
  updatedAtMs: number;
  source: MediaControlSource;
}

export type MediaControlCommand =
  | {
      kind: 'play';
      slideId: string;
      elementId: string;
      paneId?: string;
      documentId?: string;
      currentTimeSec?: number;
      durationSec?: number;
    }
  | {
      kind: 'pause';
      slideId: string;
      elementId: string;
      paneId?: string;
      documentId?: string;
      currentTimeSec?: number;
      durationSec?: number;
    }
  | {
      kind: 'seek';
      slideId: string;
      elementId: string;
      paneId?: string;
      documentId?: string;
      timeSec: number;
      durationSec?: number;
    }
  | {
      kind: 'step-frame';
      slideId: string;
      elementId: string;
      paneId?: string;
      documentId?: string;
      deltaFrames: number;
      fps?: number;
    }
  | {
      kind: 'set-fps';
      slideId: string;
      elementId: string;
      paneId?: string;
      documentId?: string;
      fps: number;
      fpsSource?: VideoFpsSource;
      isVfrSuspected?: boolean;
    }
  | {
      kind: 'set-rate';
      slideId: string;
      elementId: string;
      paneId?: string;
      documentId?: string;
      playbackRate: number;
    }
  | {
      kind: 'set-loop';
      slideId: string;
      elementId: string;
      paneId?: string;
      documentId?: string;
      loop: boolean;
    }
  | {
      kind: 'set-muted';
      slideId: string;
      elementId: string;
      paneId?: string;
      documentId?: string;
      muted: boolean;
    }
  | {
      kind: 'freeze';
      slideId: string;
      elementId: string;
      paneId?: string;
      documentId?: string;
      frozen?: boolean;
    };

export function buildMediaStateKey(identity: MediaPlaybackIdentity): string {
  if (identity.paneId && identity.documentId) {
    return `media::${identity.paneId}::${identity.documentId}::${identity.slideId}::${identity.elementId}`;
  }
  return identity.elementId;
}

export function resolveMediaStateForPane(
  mediaStates: Record<string, MediaPlaybackState> | undefined,
  identity: MediaPlaybackIdentity
): MediaPlaybackState | undefined {
  if (!mediaStates) return undefined;
  if (identity.paneId && identity.documentId) {
    const compositeKey = buildMediaStateKey(identity);
    if (mediaStates[compositeKey]) return mediaStates[compositeKey];
  }
  if (!identity.paneId || identity.paneId === 'pane-1') {
    const legacy = mediaStates[identity.elementId];
    if (legacy && (!legacy.paneId || legacy.paneId === (identity.paneId ?? 'pane-1'))) {
      return legacy;
    }
  }
  return undefined;
}

export function clampVideoFps(fps: number, fallback = 30): number {
  if (!Number.isFinite(fps) || fps <= 0) return fallback;
  return Math.max(1, Math.min(240, Math.round(fps * 1000) / 1000));
}

const MEDIA_MIME_MAP: Record<string, { mimeType: string; mediaKind: 'video' | 'audio' }> = {
  mp4: { mimeType: 'video/mp4', mediaKind: 'video' },
  m4v: { mimeType: 'video/mp4', mediaKind: 'video' },
  webm: { mimeType: 'video/webm', mediaKind: 'video' },
  mov: { mimeType: 'video/quicktime', mediaKind: 'video' },
  ogv: { mimeType: 'video/ogg', mediaKind: 'video' },
  mp3: { mimeType: 'audio/mpeg', mediaKind: 'audio' },
  wav: { mimeType: 'audio/wav', mediaKind: 'audio' },
  m4a: { mimeType: 'audio/mp4', mediaKind: 'audio' },
  ogg: { mimeType: 'audio/ogg', mediaKind: 'audio' },
  aac: { mimeType: 'audio/aac', mediaKind: 'audio' },
};

export function inferMediaMimeType(
  extOrFileName: string
): { mimeType: string; mediaKind: 'video' | 'audio' } | null {
  const clean = extOrFileName.trim().toLowerCase();
  if (!clean) return null;
  const ext = clean.includes('.') ? clean.split('.').pop() ?? '' : clean;
  return MEDIA_MIME_MAP[ext] ?? null;
}

export function clampMediaTime(sec: number, durationSec = 0): number {
  if (!Number.isFinite(sec) || sec <= 0) return 0;
  if (Number.isFinite(durationSec) && durationSec > 0) {
    return Math.min(sec, durationSec);
  }
  return sec;
}

export function clampPlaybackRate(rate: number): number {
  if (!Number.isFinite(rate)) return 1;
  return Math.max(0.1, Math.min(4.0, Math.round(rate * 100) / 100));
}

export function stepMediaFrameTime(
  currentTimeSec: number,
  deltaFrames: number,
  fps = 30,
  durationSec = 0
): number {
  const safeFps = Number.isFinite(fps) && fps > 0 ? fps : 30;
  const dt = (Number.isFinite(deltaFrames) ? deltaFrames : 0) / safeFps;
  return clampMediaTime(currentTimeSec + dt, durationSec);
}

export function computeSyncedMediaTime(state: MediaPlaybackState, nowMs: number): number {
  const baseTime = clampMediaTime(state.currentTimeSec, state.durationSec);
  if (!state.playing || state.frozen) {
    return baseTime;
  }
  const elapsedSec = Math.max(0, (nowMs - state.updatedAtMs) / 1000) * clampPlaybackRate(state.playbackRate);
  const raw = baseTime + elapsedSec;
  if (Number.isFinite(state.durationSec) && state.durationSec > 0) {
    if (state.loop) {
      return raw % state.durationSec;
    }
    return Math.min(raw, state.durationSec);
  }
  return raw;
}

export function shouldResyncMediaClock(
  localTimeSec: number,
  targetTimeSec: number,
  thresholdSec = 0.22
): boolean {
  if (!Number.isFinite(localTimeSec) || !Number.isFinite(targetTimeSec)) return false;
  return Math.abs(localTimeSec - targetTimeSec) >= Math.max(0.02, thresholdSec);
}

/**
 * Decides whether the underlying HTMLMediaElement clock must seek to `state`.
 * Explicit frame-step and seek commands bypass the ordinary playback drift threshold (0.22s)
 * so single-frame steps (~0.016s–0.042s) always trigger an actual element seek.
 */
export function decideMediaClockSync(
  localTimeSec: number,
  state: MediaPlaybackState,
  lastAppliedCommandSeq: number,
  nowMs = Date.now(),
  driftThresholdSec = 0.22
): { shouldSeek: boolean; targetTimeSec: number; explicit: boolean } {
  const targetTimeSec = computeSyncedMediaTime(state, nowMs);
  if (!Number.isFinite(localTimeSec) || !Number.isFinite(targetTimeSec)) {
    return { shouldSeek: false, targetTimeSec: 0, explicit: false };
  }
  const seq = state.commandSeq ?? 0;
  const isExplicitSeekCmd =
    seq > lastAppliedCommandSeq &&
    (state.lastCommandKind === 'step-frame' || state.lastCommandKind === 'seek');
  if (isExplicitSeekCmd) {
    return {
      shouldSeek: Math.abs(localTimeSec - targetTimeSec) >= 0.0005,
      targetTimeSec,
      explicit: true,
    };
  }
  return {
    shouldSeek: shouldResyncMediaClock(localTimeSec, targetTimeSec, driftThresholdSec),
    targetTimeSec,
    explicit: false,
  };
}

export function formatMediaTimecode(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00.000';
  const whole = Math.floor(seconds);
  const mins = Math.floor(whole / 60);
  const secs = whole % 60;
  const ms = Math.min(999, Math.max(0, Math.round((seconds - whole) * 1000)));
  return `${mins}:${String(secs).padStart(2, '0')}.${String(ms).padStart(3, '0')}`;
}

export function computeMediaFrameInfo(
  timeSec: number,
  durationSec: number,
  fps = 30
): {
  frameIndex: number;
  totalFrames: number;
  fps: number;
  timecode: string;
  durationTimecode: string;
} {
  const safeFps = clampVideoFps(fps, 30);
  const safeDur = Number.isFinite(durationSec) && durationSec > 0 ? durationSec : 0;
  const safeTime = clampMediaTime(timeSec, safeDur);
  const frameIndex = Math.max(0, Math.round(safeTime * safeFps));
  const totalFrames = safeDur > 0 ? Math.max(1, Math.round(safeDur * safeFps)) : 0;
  return {
    frameIndex,
    totalFrames,
    fps: safeFps,
    timecode: formatMediaTimecode(safeTime),
    durationTimecode: formatMediaTimecode(safeDur),
  };
}

export function applyMediaCommand(
  prev: MediaPlaybackState | undefined,
  cmd: MediaControlCommand,
  source: MediaControlSource,
  nowMs = Date.now()
): MediaPlaybackState {
  const base: MediaPlaybackState = prev ?? {
    elementId: cmd.elementId,
    slideId: cmd.slideId,
    ...(cmd.paneId ? { paneId: cmd.paneId } : {}),
    ...(cmd.documentId ? { documentId: cmd.documentId } : {}),
    playing: false,
    currentTimeSec: 0,
    durationSec: 0,
    playbackRate: 1,
    loop: true,
    muted: false,
    frozen: false,
    fps: 30,
    fpsSource: 'assumed',
    commandSeq: 0,
    updatedAtMs: nowMs,
    source,
  };

  const curTime = computeSyncedMediaTime(base, nowMs);
  const nextSeq = (base.commandSeq ?? 0) + 1;
  const identityPatch = {
    ...(cmd.paneId ? { paneId: cmd.paneId } : base.paneId ? { paneId: base.paneId } : {}),
    ...(cmd.documentId
      ? { documentId: cmd.documentId }
      : base.documentId
      ? { documentId: base.documentId }
      : {}),
    commandSeq: nextSeq,
    lastCommandKind: cmd.kind,
  };

  switch (cmd.kind) {
    case 'play': {
      const nextDur =
        cmd.durationSec !== undefined && Number.isFinite(cmd.durationSec) && cmd.durationSec >= 0
          ? cmd.durationSec
          : base.durationSec;
      const nextTime =
        cmd.currentTimeSec !== undefined
          ? clampMediaTime(cmd.currentTimeSec, nextDur)
          : curTime;
      return {
        ...base,
        ...identityPatch,
        playing: true,
        frozen: false,
        durationSec: nextDur,
        currentTimeSec: nextTime,
        updatedAtMs: nowMs,
        source,
      };
    }
    case 'pause': {
      const nextDur =
        cmd.durationSec !== undefined && Number.isFinite(cmd.durationSec) && cmd.durationSec >= 0
          ? cmd.durationSec
          : base.durationSec;
      const nextTime =
        cmd.currentTimeSec !== undefined
          ? clampMediaTime(cmd.currentTimeSec, nextDur)
          : curTime;
      return {
        ...base,
        ...identityPatch,
        playing: false,
        durationSec: nextDur,
        currentTimeSec: nextTime,
        updatedAtMs: nowMs,
        source,
      };
    }
    case 'seek': {
      const nextDur =
        cmd.durationSec !== undefined && Number.isFinite(cmd.durationSec) && cmd.durationSec >= 0
          ? cmd.durationSec
          : base.durationSec;
      return {
        ...base,
        ...identityPatch,
        durationSec: nextDur,
        currentTimeSec: clampMediaTime(cmd.timeSec, nextDur),
        updatedAtMs: nowMs,
        source,
      };
    }
    case 'step-frame': {
      const resolvedFps = clampVideoFps(cmd.fps ?? base.fps ?? 30, 30);
      return {
        ...base,
        ...identityPatch,
        playing: false,
        frozen: false,
        fps: resolvedFps,
        currentTimeSec: stepMediaFrameTime(curTime, cmd.deltaFrames, resolvedFps, base.durationSec),
        updatedAtMs: nowMs,
        source,
      };
    }
    case 'set-fps': {
      const nextSource: VideoFpsSource = cmd.fpsSource ?? 'manual';
      return {
        ...base,
        ...identityPatch,
        fps: clampVideoFps(cmd.fps, base.fps ?? 30),
        fpsSource: nextSource,
        ...(nextSource === 'manual'
          ? { isVfrSuspected: false }
          : cmd.isVfrSuspected !== undefined
          ? { isVfrSuspected: cmd.isVfrSuspected }
          : {}),
        currentTimeSec: curTime,
        updatedAtMs: nowMs,
        source,
      };
    }
    case 'set-rate': {
      return {
        ...base,
        ...identityPatch,
        currentTimeSec: curTime,
        playbackRate: clampPlaybackRate(cmd.playbackRate),
        updatedAtMs: nowMs,
        source,
      };
    }
    case 'set-loop': {
      return {
        ...base,
        ...identityPatch,
        currentTimeSec: curTime,
        loop: Boolean(cmd.loop),
        updatedAtMs: nowMs,
        source,
      };
    }
    case 'set-muted': {
      return {
        ...base,
        ...identityPatch,
        currentTimeSec: curTime,
        muted: Boolean(cmd.muted),
        updatedAtMs: nowMs,
        source,
      };
    }
    case 'freeze': {
      const nextFrozen = cmd.frozen !== undefined ? Boolean(cmd.frozen) : !base.frozen;
      return {
        ...base,
        ...identityPatch,
        frozen: nextFrozen,
        playing: nextFrozen ? false : base.playing,
        currentTimeSec: curTime,
        updatedAtMs: nowMs,
        source,
      };
    }
  }
}

export interface LinkedMediaTargetSpec {
  key: string;
  paneId?: string;
  documentId?: string;
  slideId: string;
  elementId: string;
  durationSec?: number;
}

/**
 * Applies a media control command to a primary key and propagates deliberatively
 * to linked peer panes without feedback loops, respecting differing FPS & durations.
 */
export function applyLinkedMediaCommand(
  prevStates: Record<string, MediaPlaybackState>,
  sourceKey: string,
  linkedTargets: LinkedMediaTargetSpec[],
  cmd: MediaControlCommand,
  source: MediaControlSource,
  nowMs = Date.now()
): Record<string, MediaPlaybackState> {
  const next: Record<string, MediaPlaybackState> = { ...prevStates };
  const primaryUpdated = applyMediaCommand(prevStates[sourceKey], cmd, source, nowMs);
  next[sourceKey] = primaryUpdated;

  if (cmd.kind === 'set-fps') {
    return next;
  }

  const sourceFps = clampVideoFps(
    cmd.kind === 'step-frame' ? cmd.fps ?? primaryUpdated.fps ?? 30 : primaryUpdated.fps ?? 30,
    30
  );

  for (const target of linkedTargets) {
    if (target.key === sourceKey) continue;
    const prevTarget = prevStates[target.key];
    const targetDur = prevTarget?.durationSec ?? target.durationSec ?? 0;

    if (cmd.kind === 'step-frame') {
      // Translate deltaFrames using source time step so linked heterogeneous FPS clips advance together in time
      const deltaSec = (Number.isFinite(cmd.deltaFrames) ? cmd.deltaFrames : 0) / sourceFps;
      const curTargetTime = prevTarget ? computeSyncedMediaTime(prevTarget, nowMs) : 0;
      const targetTimeSec = clampMediaTime(curTargetTime + deltaSec, targetDur);
      const updatedTarget = applyMediaCommand(
        prevTarget,
        {
          kind: 'seek',
          slideId: target.slideId,
          elementId: target.elementId,
          paneId: target.paneId,
          documentId: target.documentId,
          timeSec: targetTimeSec,
          durationSec: targetDur,
        },
        source,
        nowMs
      );
      next[target.key] = {
        ...updatedTarget,
        playing: false,
        frozen: false,
        lastCommandKind: 'step-frame',
      };
    } else if (cmd.kind === 'seek') {
      next[target.key] = applyMediaCommand(
        prevTarget,
        {
          ...cmd,
          slideId: target.slideId,
          elementId: target.elementId,
          paneId: target.paneId,
          documentId: target.documentId,
          timeSec: clampMediaTime(cmd.timeSec, targetDur),
          durationSec: targetDur,
        },
        source,
        nowMs
      );
    } else if (cmd.kind === 'play' || cmd.kind === 'pause') {
      const targetCur = prevTarget ? computeSyncedMediaTime(prevTarget, nowMs) : 0;
      next[target.key] = applyMediaCommand(
        prevTarget,
        {
          ...cmd,
          slideId: target.slideId,
          elementId: target.elementId,
          paneId: target.paneId,
          documentId: target.documentId,
          currentTimeSec:
            cmd.currentTimeSec !== undefined ? clampMediaTime(cmd.currentTimeSec, targetDur) : targetCur,
          durationSec: targetDur,
        },
        source,
        nowMs
      );
    } else {
      next[target.key] = applyMediaCommand(
        prevTarget,
        {
          ...cmd,
          slideId: target.slideId,
          elementId: target.elementId,
          paneId: target.paneId,
          documentId: target.documentId,
        },
        source,
        nowMs
      );
    }
  }
  return next;
}
