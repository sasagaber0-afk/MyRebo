export type MediaControlSource = 'operator' | 'board';

export interface MediaPlaybackState {
  elementId: string;
  slideId: string;
  playing: boolean;
  currentTimeSec: number;
  durationSec: number;
  playbackRate: number;
  loop: boolean;
  muted: boolean;
  frozen: boolean;
  updatedAtMs: number;
  source: MediaControlSource;
}

export type MediaControlCommand =
  | { kind: 'play'; slideId: string; elementId: string; currentTimeSec?: number; durationSec?: number }
  | { kind: 'pause'; slideId: string; elementId: string; currentTimeSec?: number; durationSec?: number }
  | { kind: 'seek'; slideId: string; elementId: string; timeSec: number; durationSec?: number }
  | { kind: 'step-frame'; slideId: string; elementId: string; deltaFrames: number; fps?: number }
  | { kind: 'set-rate'; slideId: string; elementId: string; playbackRate: number }
  | { kind: 'set-loop'; slideId: string; elementId: string; loop: boolean }
  | { kind: 'set-muted'; slideId: string; elementId: string; muted: boolean }
  | { kind: 'freeze'; slideId: string; elementId: string; frozen?: boolean };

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

export function applyMediaCommand(
  prev: MediaPlaybackState | undefined,
  cmd: MediaControlCommand,
  source: MediaControlSource,
  nowMs = Date.now()
): MediaPlaybackState {
  const base: MediaPlaybackState = prev ?? {
    elementId: cmd.elementId,
    slideId: cmd.slideId,
    playing: false,
    currentTimeSec: 0,
    durationSec: 0,
    playbackRate: 1,
    loop: true,
    muted: false,
    frozen: false,
    updatedAtMs: nowMs,
    source,
  };

  const curTime = computeSyncedMediaTime(base, nowMs);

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
        durationSec: nextDur,
        currentTimeSec: clampMediaTime(cmd.timeSec, nextDur),
        updatedAtMs: nowMs,
        source,
      };
    }
    case 'step-frame': {
      return {
        ...base,
        playing: false,
        currentTimeSec: stepMediaFrameTime(curTime, cmd.deltaFrames, cmd.fps ?? 30, base.durationSec),
        updatedAtMs: nowMs,
        source,
      };
    }
    case 'set-rate': {
      return {
        ...base,
        currentTimeSec: curTime,
        playbackRate: clampPlaybackRate(cmd.playbackRate),
        updatedAtMs: nowMs,
        source,
      };
    }
    case 'set-loop': {
      return {
        ...base,
        currentTimeSec: curTime,
        loop: Boolean(cmd.loop),
        updatedAtMs: nowMs,
        source,
      };
    }
    case 'set-muted': {
      return {
        ...base,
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
        frozen: nextFrozen,
        playing: nextFrozen ? false : base.playing,
        currentTimeSec: curTime,
        updatedAtMs: nowMs,
        source,
      };
    }
  }
}
