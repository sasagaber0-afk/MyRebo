import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { monitorEventLoopDelay, performance as nodePerf } from 'node:perf_hooks';
import {
  classifyStallSeverity,
  DiagnosticRingBuffer,
  sanitizeDiagnosticValue,
  type DiagnosticBundle,
  type DiagnosticExportResult,
  type DiagnosticHeartbeatPayload,
  type DiagnosticIncident,
  type DiagnosticIncidentKind,
  type DiagnosticRingSample,
  type DiagnosticSlowIpcRecord,
  type DiagnosticStatusSnapshot,
} from '../shared/diagnostics';

export interface FlightRecorderOptions {
  enabled: boolean;
  appVersion: string;
  diagnosticsDir: string;
  sampleIntervalMs?: number;
  heartbeatStallThresholdMs?: number;
  maxSamples?: number;
  maxIncidents?: number;
  getWindowCount?: () => number;
  getOpenDocCount?: () => number;
  getGpuStatus?: () => string;
}

const DEFAULT_SAMPLE_INTERVAL_MS = 2000;
const DEFAULT_STALL_THRESHOLD_MS = 2500;
const PRE_INCIDENT_SAMPLE_COUNT = 90; // >= 180s at 2s sampling (>120s minimum)
const POST_RECOVERY_SAMPLE_COUNT = 32; // >= 64s at 2s sampling (>60s minimum)
const MAX_SLOW_IPC_RECORDS = 80;
const SLOW_IPC_THRESHOLD_MS = 100;

export class FlightRecorder {
  public readonly enabled: boolean;
  public readonly sessionId: string;
  public readonly startedAtMs: number;
  public readonly diagnosticsDir: string;
  private readonly appVersion: string;
  private readonly sampleIntervalMs: number;
  private readonly heartbeatStallThresholdMs: number;
  private readonly maxIncidents: number;
  private readonly getWindowCount: () => number;
  private readonly getOpenDocCount: () => number;
  private readonly getGpuStatus: () => string;

  private readonly samples: DiagnosticRingBuffer<DiagnosticRingSample>;
  private readonly slowIpcOps = new DiagnosticRingBuffer<DiagnosticSlowIpcRecord>(MAX_SLOW_IPC_RECORDS);
  private readonly incidents: DiagnosticIncident[] = [];
  private postCapturePending = new Map<string, number>();

  private loopMonitor: ReturnType<typeof monitorEventLoopDelay> | null = null;
  private lastElu: ReturnType<typeof nodePerf.eventLoopUtilization> | null = null;
  private sampleTimer: NodeJS.Timeout | null = null;
  private slowIpcSinceLastSample = 0;

  private lastHeartbeat: DiagnosticHeartbeatPayload | null = null;
  private lastHeartbeatReceivedAtMs: number | null = null;
  private activeStallIncident: DiagnosticIncident | null = null;
  private activeUnresponsiveIncidents = new Map<string, DiagnosticIncident>();
  private gpuStatusOverride: string | null = null;

  constructor(opts: FlightRecorderOptions) {
    this.enabled = Boolean(opts.enabled);
    this.appVersion = opts.appVersion;
    this.diagnosticsDir = opts.diagnosticsDir;
    this.sampleIntervalMs = Math.max(250, opts.sampleIntervalMs ?? DEFAULT_SAMPLE_INTERVAL_MS);
    this.heartbeatStallThresholdMs = Math.max(500, opts.heartbeatStallThresholdMs ?? DEFAULT_STALL_THRESHOLD_MS);
    this.maxIncidents = Math.max(8, opts.maxIncidents ?? 64);
    this.getWindowCount = opts.getWindowCount ?? (() => 1);
    this.getOpenDocCount = opts.getOpenDocCount ?? (() => 0);
    this.getGpuStatus = opts.getGpuStatus ?? (() => this.gpuStatusOverride ?? 'unknown');
    this.startedAtMs = Date.now();
    this.sessionId = `sf-diag-${new Date(this.startedAtMs).toISOString().replace(/[:.]/g, '-')}`;
    this.samples = new DiagnosticRingBuffer<DiagnosticRingSample>(opts.maxSamples ?? 240);
  }

  public start(): void {
    if (!this.enabled || this.sampleTimer) return;
    try {
      fs.mkdirSync(this.diagnosticsDir, { recursive: true });
    } catch {
      // keep running in-memory even if mkdir fails
    }
    try {
      this.loopMonitor = monitorEventLoopDelay({ resolution: 20 });
      this.loopMonitor.enable();
      this.lastElu = nodePerf.eventLoopUtilization();
    } catch {
      this.loopMonitor = null;
    }
    this.sampleTimer = setInterval(() => {
      this.sampleOnce(Date.now());
    }, this.sampleIntervalMs);
    this.sampleTimer.unref?.();
  }

  public stop(): void {
    if (this.sampleTimer) {
      clearInterval(this.sampleTimer);
      this.sampleTimer = null;
    }
    try {
      this.loopMonitor?.disable();
    } catch {
      // ignore
    }
    this.loopMonitor = null;
  }

  public setGpuStatus(status: string): void {
    this.gpuStatusOverride = status;
  }

  public recordSlowIpc(channel: string, durationMs: number, nowMs = Date.now()): void {
    if (!this.enabled || durationMs < SLOW_IPC_THRESHOLD_MS) return;
    this.slowIpcOps.push({
      channel: String(channel).slice(0, 96),
      durationMs: Math.round(durationMs * 100) / 100,
      atMs: nowMs,
    });
    this.slowIpcSinceLastSample += 1;
  }

  public recordHeartbeat(payload: DiagnosticHeartbeatPayload, nowMs = Date.now()): void {
    if (!this.enabled) return;
    const sanitized = sanitizeDiagnosticValue(payload);
    this.lastHeartbeat = sanitized;
    const prevHeartbeatMs = this.lastHeartbeatReceivedAtMs;
    this.lastHeartbeatReceivedAtMs = nowMs;

    if (this.activeStallIncident) {
      const incident = this.activeStallIncident;
      this.activeStallIncident = null;
      const durationMs = Math.max(0, nowMs - incident.startedAtMs);
      incident.recoveredAtMs = nowMs;
      incident.durationMs = durationMs;
      incident.severity = classifyStallSeverity(durationMs);
      incident.summary = `Renderer heartbeat recovered after ${durationMs} ms stall.`;
      this.postCapturePending.set(incident.incidentId, POST_RECOVERY_SAMPLE_COUNT);
      this.persistIncidentAsync(incident);
    } else if (prevHeartbeatMs !== null && nowMs - prevHeartbeatMs > this.heartbeatStallThresholdMs) {
      const durationMs = nowMs - prevHeartbeatMs;
      const inc = this.openIncident(
        'renderer-stall',
        `Renderer heartbeat gap of ${durationMs} ms detected on resume.`,
        prevHeartbeatMs,
        nowMs,
        nowMs,
        durationMs
      );
      this.postCapturePending.set(inc.incidentId, POST_RECOVERY_SAMPLE_COUNT);
      this.persistIncidentAsync(inc);
    }
  }

  public attachWindowContents(
    contents: {
      on(event: 'unresponsive', listener: () => void): void;
      on(event: 'responsive', listener: () => void): void;
      on(event: 'render-process-gone', listener: (_e: unknown, details: { reason: string; exitCode: number }) => void): void;
    },
    windowLabel: string
  ): void {
    if (!this.enabled) return;
    const key = windowLabel;

    contents.on('unresponsive', () => {
      const nowMs = Date.now();
      const existing = this.activeUnresponsiveIncidents.get(key);
      if (existing) return;
      const inc = this.openIncident(
        'renderer-unresponsive',
        `BrowserWindow "${key}" fired webContents.unresponsive.`,
        nowMs,
        nowMs,
        null,
        null
      );
      this.activeUnresponsiveIncidents.set(key, inc);
      this.persistIncidentAsync(inc);
    });

    contents.on('responsive', () => {
      const nowMs = Date.now();
      const inc = this.activeUnresponsiveIncidents.get(key);
      if (inc) {
        this.activeUnresponsiveIncidents.delete(key);
        const durationMs = Math.max(0, nowMs - inc.startedAtMs);
        inc.recoveredAtMs = nowMs;
        inc.durationMs = durationMs;
        inc.severity = classifyStallSeverity(durationMs);
        inc.summary = `BrowserWindow "${key}" became responsive again after ${durationMs} ms.`;
        this.postCapturePending.set(inc.incidentId, POST_RECOVERY_SAMPLE_COUNT);
        this.persistIncidentAsync(inc);
      }
    });

    contents.on('render-process-gone', (_event, details) => {
      const nowMs = Date.now();
      const inc = this.openIncident(
        'render-process-gone',
        `Renderer process "${key}" exited unexpectedly (reason=${details?.reason ?? 'unknown'}, exitCode=${details?.exitCode ?? -1}).`,
        nowMs,
        nowMs,
        nowMs,
        0
      );
      inc.severity = 'p1';
      this.persistIncidentAsync(inc);
    });
  }

  public recordChildProcessGone(details: { type?: string; reason?: string; exitCode?: number }): void {
    if (!this.enabled) return;
    const nowMs = Date.now();
    const inc = this.openIncident(
      'child-process-gone',
      `Child process exited (type=${details?.type ?? 'unknown'}, reason=${details?.reason ?? 'unknown'}, exitCode=${details?.exitCode ?? -1}).`,
      nowMs,
      nowMs,
      nowMs,
      0
    );
    inc.severity = 'severe';
    this.persistIncidentAsync(inc);
  }

  public markIncident(note = 'User marked temporary freeze manually', nowMs = Date.now()): DiagnosticIncident | null {
    if (!this.enabled) return null;
    const cleanNote = sanitizeDiagnosticValue(String(note)).slice(0, 300);
    const inc = this.openIncident('manual-mark', cleanNote || 'Manual incident mark', nowMs, nowMs, nowMs, 0);
    this.postCapturePending.set(inc.incidentId, POST_RECOVERY_SAMPLE_COUNT);
    this.persistIncidentAsync(inc);
    return inc;
  }

  public sampleOnce(nowMs = Date.now()): DiagnosticRingSample | null {
    if (!this.enabled) return null;
    let mainLoopP95Ms = 0;
    let mainLoopMaxMs = 0;
    if (this.loopMonitor) {
      mainLoopP95Ms = Math.round((this.loopMonitor.percentile(95) / 1e6) * 100) / 100;
      mainLoopMaxMs = Math.round((this.loopMonitor.max / 1e6) * 100) / 100;
      this.loopMonitor.reset();
    }
    let eluUtilization = 0;
    if (this.lastElu) {
      try {
        const nextElu = nodePerf.eventLoopUtilization(this.lastElu);
        this.lastElu = nodePerf.eventLoopUtilization();
        eluUtilization = Math.round((Number.isFinite(nextElu.utilization) ? nextElu.utilization : 0) * 1000) / 1000;
      } catch {
        eluUtilization = 0;
      }
    }

    const mem = process.memoryUsage();
    const hbAge =
      this.lastHeartbeatReceivedAtMs !== null ? Math.max(0, nowMs - this.lastHeartbeatReceivedAtMs) : null;

    const sample: DiagnosticRingSample = {
      timestampMs: nowMs,
      mainLoopP95Ms,
      mainLoopMaxMs,
      eluUtilization,
      mainRssMb: Math.round((mem.rss / (1024 * 1024)) * 100) / 100,
      mainHeapUsedMb: Math.round((mem.heapUsed / (1024 * 1024)) * 100) / 100,
      browserWindowCount: this.getWindowCount(),
      slowIpcCount: this.slowIpcSinceLastSample,
      lastHeartbeatAgeMs: hbAge,
      ...(this.lastHeartbeat
        ? {
            renderer: {
              windowRole: this.lastHeartbeat.windowRole,
              rafP95Ms: this.lastHeartbeat.rafP95Ms,
              rafMaxMs: this.lastHeartbeat.rafMaxMs,
              longTaskCount50Ms: this.lastHeartbeat.longTaskCount50Ms,
              longTaskCount250Ms: this.lastHeartbeat.longTaskCount250Ms,
              longTaskCount1000Ms: this.lastHeartbeat.longTaskCount1000Ms,
              pointerEventCount: this.lastHeartbeat.pointerEventCount,
              lastAutosaveMs: this.lastHeartbeat.lastAutosaveMs,
              ...(this.lastHeartbeat.lastSlideNavLatencyMs !== undefined
                ? { lastSlideNavLatencyMs: this.lastHeartbeat.lastSlideNavLatencyMs }
                : {}),
              ...(this.lastHeartbeat.activeFormat !== undefined
                ? { activeFormat: this.lastHeartbeat.activeFormat }
                : {}),
              ...(this.lastHeartbeat.slideCount !== undefined
                ? { slideCount: this.lastHeartbeat.slideCount }
                : {}),
              ...(this.lastHeartbeat.activeSlideIndex !== undefined
                ? { activeSlideIndex: this.lastHeartbeat.activeSlideIndex }
                : {}),
              ...(this.lastHeartbeat.dicomStoreBytes !== undefined
                ? { dicomStoreBytes: this.lastHeartbeat.dicomStoreBytes }
                : {}),
              ...(this.lastHeartbeat.dicomRawBytes !== undefined
                ? { dicomRawBytes: this.lastHeartbeat.dicomRawBytes }
                : {}),
              ...(this.lastHeartbeat.workerQueued !== undefined
                ? { workerQueued: this.lastHeartbeat.workerQueued }
                : {}),
              ...(this.lastHeartbeat.workerActive !== undefined
                ? { workerActive: this.lastHeartbeat.workerActive }
                : {}),
            },
          }
        : {}),
    };
    this.slowIpcSinceLastSample = 0;
    this.samples.push(sample);

    // Append post-recovery samples for any recently resolved incidents
    for (const [incId, remaining] of [...this.postCapturePending.entries()]) {
      const inc = this.incidents.find((i) => i.incidentId === incId);
      if (inc && remaining > 0) {
        inc.postRecoverySamples.push(sample);
        if (remaining - 1 <= 0) {
          this.postCapturePending.delete(incId);
          this.persistIncidentAsync(inc);
        } else {
          this.postCapturePending.set(incId, remaining - 1);
        }
      } else {
        this.postCapturePending.delete(incId);
      }
    }

    // Check missed renderer heartbeat threshold
    if (
      hbAge !== null &&
      hbAge > this.heartbeatStallThresholdMs &&
      !this.activeStallIncident &&
      this.lastHeartbeatReceivedAtMs !== null
    ) {
      const inc = this.openIncident(
        'renderer-stall',
        `No renderer heartbeat for ${hbAge} ms (monitoring for auto-recovery).`,
        this.lastHeartbeatReceivedAtMs,
        nowMs,
        null,
        null
      );
      this.activeStallIncident = inc;
      this.persistIncidentAsync(inc);
    } else if (this.activeStallIncident) {
      const ongoingMs = Math.max(0, nowMs - this.activeStallIncident.startedAtMs);
      this.activeStallIncident.durationMs = ongoingMs;
      this.activeStallIncident.severity = classifyStallSeverity(ongoingMs);
    }

    // Check main-process event loop stall
    if (mainLoopMaxMs >= this.heartbeatStallThresholdMs) {
      const inc = this.openIncident(
        'main-event-loop-stall',
        `Main process event-loop blocked for max ${mainLoopMaxMs} ms (openDocs=${this.getOpenDocCount()}).`,
        nowMs - Math.round(mainLoopMaxMs),
        nowMs,
        nowMs,
        Math.round(mainLoopMaxMs)
      );
      this.postCapturePending.set(inc.incidentId, POST_RECOVERY_SAMPLE_COUNT);
      this.persistIncidentAsync(inc);
    }

    return sample;
  }

  public getStatus(nowMs = Date.now()): DiagnosticStatusSnapshot {
    return sanitizeDiagnosticValue({
      enabled: this.enabled,
      sessionId: this.sessionId,
      startedAtMs: this.startedAtMs,
      diagnosticsDir: this.diagnosticsDir,
      sampleCount: this.samples.length,
      incidentCount: this.incidents.length,
      lastHeartbeatAgeMs:
        this.enabled && this.lastHeartbeatReceivedAtMs !== null
          ? Math.max(0, nowMs - this.lastHeartbeatReceivedAtMs)
          : null,
      gpuStatus: this.getGpuStatus(),
    });
  }

  public buildBundle(nowMs = Date.now()): DiagnosticBundle {
    return sanitizeDiagnosticValue({
      schemaVersion: 1,
      sessionId: this.sessionId,
      appVersion: this.appVersion,
      platform: process.platform,
      arch: process.arch,
      osRelease: os.release(),
      startedAtMs: this.startedAtMs,
      exportedAtMs: nowMs,
      gpuStatus: this.getGpuStatus(),
      recentSamples: this.samples.getAll(),
      incidents: this.incidents.map((i) => ({ ...i })),
      slowIpcOps: this.slowIpcOps.getAll(),
    });
  }

  public async exportBundle(nowMs = Date.now()): Promise<DiagnosticExportResult> {
    if (!this.enabled) {
      return {
        ok: false,
        incidentCount: 0,
        sampleCount: 0,
        redacted: true,
        message: 'Diagnostics Flight Recorder is disabled (launch with SLIDEFLOW_DIAGNOSTICS=1).',
      };
    }
    try {
      await fs.promises.mkdir(this.diagnosticsDir, { recursive: true });
      const bundle = this.buildBundle(nowMs);
      const stamp = new Date(nowMs).toISOString().replace(/[:.]/g, '-');
      const outPath = path.join(this.diagnosticsDir, `slideflow-diagnostics-${stamp}.json`);
      await fs.promises.writeFile(outPath, JSON.stringify(bundle, null, 2), 'utf8');
      const result = sanitizeDiagnosticValue({
        ok: true,
        incidentCount: bundle.incidents.length,
        sampleCount: bundle.recentSamples.length,
        redacted: true as const,
      });
      return {
        ...result,
        filePath: outPath,
      };
    } catch (err) {
      return sanitizeDiagnosticValue({
        ok: false,
        incidentCount: this.incidents.length,
        sampleCount: this.samples.length,
        redacted: true as const,
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }

  private openIncident(
    kind: DiagnosticIncidentKind,
    summary: string,
    startedAtMs: number,
    detectedAtMs: number,
    recoveredAtMs: number | null,
    durationMs: number | null
  ): DiagnosticIncident {
    const incident: DiagnosticIncident = sanitizeDiagnosticValue({
      incidentId: `inc-${this.incidents.length + 1}-${startedAtMs}`,
      kind,
      severity: classifyStallSeverity(durationMs ?? 0),
      startedAtMs,
      detectedAtMs,
      recoveredAtMs,
      durationMs,
      summary,
      gpuStatus: this.getGpuStatus(),
      preIncidentSamples: this.samples.sliceLast(PRE_INCIDENT_SAMPLE_COUNT),
      postRecoverySamples: [],
      slowIpcOps: this.slowIpcOps.sliceLast(24),
    });
    if (this.incidents.length >= this.maxIncidents) {
      this.incidents.shift();
    }
    this.incidents.push(incident);
    return incident;
  }

  private persistIncidentAsync(incident: DiagnosticIncident): void {
    if (!this.enabled) return;
    const targetPath = path.join(this.diagnosticsDir, `${incident.incidentId}.json`);
    const payload = JSON.stringify(sanitizeDiagnosticValue(incident), null, 2);
    void fs.promises
      .mkdir(this.diagnosticsDir, { recursive: true })
      .then(() => fs.promises.writeFile(targetPath, payload, 'utf8'))
      .catch(() => {
        // never throw on background telemetry write
      });
  }
}
