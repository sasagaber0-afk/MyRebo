import type { DiagnosticHeartbeatPayload } from '@shared/diagnostics';

export interface RendererDiagnosticsSource {
  windowRole: 'studio' | 'audience';
  getContextStats: () => {
    activeFormat?: string | null;
    slideCount?: number;
    activeSlideIndex?: number;
    dicomStoreBytes?: number;
    dicomRawBytes?: number;
    workerQueued?: number;
    workerActive?: number;
  };
  onHeartbeat: (payload: DiagnosticHeartbeatPayload) => void;
}

export interface RendererDiagnosticsController {
  recordAutosaveDuration: (durationMs: number) => void;
  recordSlideNavLatency: (durationMs: number) => void;
  getRecentHeartbeats: () => DiagnosticHeartbeatPayload[];
  stop: () => void;
}

/**
 * Low-overhead renderer-side flight recorder collector active only when
 * `SLIDEFLOW_DIAGNOSTICS=1` is enabled at launch.
 */
export function startRendererDiagnostics(source: RendererDiagnosticsSource): RendererDiagnosticsController {
  let longTask50 = 0;
  let longTask250 = 0;
  let longTask1000 = 0;
  let pointerEvents = 0;
  let lastAutosaveMs = 0;
  let lastSlideNavLatencyMs = 0;
  const rafDeltas: number[] = [];
  const history: DiagnosticHeartbeatPayload[] = [];
  let lastRafTs = performance.now();
  let rafId = 0;
  let stopped = false;

  const onPointerCount = (): void => {
    pointerEvents += 1;
  };

  window.addEventListener('pointerdown', onPointerCount, { capture: true, passive: true });
  window.addEventListener('pointermove', onPointerCount, { capture: true, passive: true });

  let observer: PerformanceObserver | null = null;
  if (typeof PerformanceObserver !== 'undefined') {
    try {
      observer = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          const d = entry.duration;
          if (d >= 1000) longTask1000 += 1;
          else if (d >= 250) longTask250 += 1;
          else if (d >= 50) longTask50 += 1;
        }
      });
      observer.observe({ entryTypes: ['longtask'] });
    } catch {
      observer = null;
    }
  }

  const rafStep = (now: number): void => {
    if (stopped) return;
    const delta = Math.max(0, now - lastRafTs);
    lastRafTs = now;
    rafDeltas.push(delta);
    if (rafDeltas.length > 60) {
      rafDeltas.shift();
    }
    rafId = window.requestAnimationFrame(rafStep);
  };
  rafId = window.requestAnimationFrame(rafStep);

  const flushHeartbeat = (): void => {
    if (stopped) return;
    const sorted = [...rafDeltas].sort((a, b) => a - b);
    const p95Idx = sorted.length > 0 ? Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95)) : 0;
    const rafP95Ms = sorted.length > 0 ? Math.round(sorted[p95Idx] * 100) / 100 : 0;
    const rafMaxMs = sorted.length > 0 ? Math.round(sorted[sorted.length - 1] * 100) / 100 : 0;
    const ctx = source.getContextStats();

    const payload: DiagnosticHeartbeatPayload = {
      windowRole: source.windowRole,
      sentAtMs: Date.now(),
      rafP95Ms,
      rafMaxMs,
      longTaskCount50Ms: longTask50,
      longTaskCount250Ms: longTask250,
      longTaskCount1000Ms: longTask1000,
      pointerEventCount: pointerEvents,
      lastAutosaveMs: Math.round(lastAutosaveMs * 100) / 100,
      lastSlideNavLatencyMs: Math.round(lastSlideNavLatencyMs * 100) / 100,
      ...ctx,
    };

    longTask50 = 0;
    longTask250 = 0;
    longTask1000 = 0;
    pointerEvents = 0;
    rafDeltas.length = 0;

    history.push(payload);
    if (history.length > 120) {
      history.shift();
    }
    source.onHeartbeat(payload);
  };

  const timerId = window.setInterval(flushHeartbeat, 1000);

  return {
    recordAutosaveDuration: (durationMs: number) => {
      if (Number.isFinite(durationMs) && durationMs >= 0) {
        lastAutosaveMs = durationMs;
      }
    },
    recordSlideNavLatency: (durationMs: number) => {
      if (Number.isFinite(durationMs) && durationMs >= 0) {
        lastSlideNavLatencyMs = durationMs;
      }
    },
    getRecentHeartbeats: () => [...history],
    stop: () => {
      stopped = true;
      window.clearInterval(timerId);
      if (rafId) {
        window.cancelAnimationFrame(rafId);
      }
      window.removeEventListener('pointerdown', onPointerCount, { capture: true });
      window.removeEventListener('pointermove', onPointerCount, { capture: true });
      observer?.disconnect();
    },
  };
}
