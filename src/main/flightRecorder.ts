import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { monitorEventLoopDelay, performance as nodePerf } from 'node:perf_hooks';
import { safeWriteFileAtomic } from './platform/safeFileWrite';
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

interface RoleHeartbeatState {
  lastHeartbeat: DiagnosticHeartbeatPayload;
  lastReceivedAtMs: number;
  activeStall: DiagnosticIncident | null;
}

function toSampleRenderer(
  hb: DiagnosticHeartbeatPayload
): NonNullable<DiagnosticRingSample['renderer']> {
  return {
    windowRole: hb.windowRole,
    rafP95Ms: hb.rafP95Ms,
    rafMaxMs: hb.rafMaxMs,
    longTaskCount50Ms: hb.longTaskCount50Ms,
    longTaskCount250Ms: hb.longTaskCount250Ms,
    longTaskCount1000Ms: hb.longTaskCount1000Ms,
    pointerEventCount: hb.pointerEventCount,
    lastAutosaveMs: hb.lastAutosaveMs,
    ...(hb.lastSlideNavLatencyMs !== undefined
      ? { lastSlideNavLatencyMs: hb.lastSlideNavLatencyMs }
      : {}),
    ...(hb.activeFormat !== undefined ? { activeFormat: hb.activeFormat } : {}),
    ...(hb.slideCount !== undefined ? { slideCount: hb.slideCount } : {}),
    ...(hb.activeSlideIndex !== undefined ? { activeSlideIndex: hb.activeSlideIndex } : {}),
    ...(hb.dicomStoreBytes !== undefined ? { dicomStoreBytes: hb.dicomStoreBytes } : {}),
    ...(hb.dicomRawBytes !== undefined ? { dicomRawBytes: hb.dicomRawBytes } : {}),
    ...(hb.workerQueued !== undefined ? { workerQueued: hb.workerQueued } : {}),
    ...(hb.workerActive !== undefined ? { workerActive: hb.workerActive } : {}),
    ...(hb.thumbnailQueueDepth !== undefined ? { thumbnailQueueDepth: hb.thumbnailQueueDepth } : {}),
  };
}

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
  private nextIncidentSeq = 1;
  private pendingWrites = new Set<Promise<void>>();

  private loopMonitor: ReturnType<typeof monitorEventLoopDelay> | null = null;
  private lastElu: ReturnType<typeof nodePerf.eventLoopUtilization> | null = null;
  private sampleTimer: NodeJS.Timeout | null = null;
  private slowIpcSinceLastSample = 0;

  private roleStates = new Map<'studio' | 'audience', RoleHeartbeatState>();
  private activeUnresponsiveIncidents = new Map<'studio' | 'audience', DiagnosticIncident>();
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

  public unregisterWindowRole(role: 'studio' | 'audience', nowMs = Date.now()): void {
    const state = this.roleStates.get(role);
    if (state?.activeStall) {
      const inc = state.activeStall;
      const durationMs = Math.max(0, nowMs - inc.startedAtMs);
      inc.recoveredAtMs = nowMs;
      inc.durationMs = durationMs;
      inc.severity = classifyStallSeverity(durationMs);
      inc.summary = `Window "${role}" closed while stall was active (${durationMs} ms).`;
      this.persistIncidentAsync(inc);
    }
    this.roleStates.delete(role);
    const unresp = this.activeUnresponsiveIncidents.get(role);
    if (unresp && unresp !== state?.activeStall) {
      const durationMs = Math.max(0, nowMs - unresp.startedAtMs);
      unresp.recoveredAtMs = nowMs;
      unresp.durationMs = durationMs;
      unresp.severity = classifyStallSeverity(durationMs);
      unresp.summary = `Window "${role}" closed while unresponsive (${durationMs} ms).`;
      this.persistIncidentAsync(unresp);
    }
    this.activeUnresponsiveIncidents.delete(role);
  }

  public recordHeartbeat(payload: DiagnosticHeartbeatPayload, nowMs = Date.now()): void {
    if (!this.enabled) return;
    const sanitized = sanitizeDiagnosticValue(payload);
    const role: 'studio' | 'audience' = sanitized.windowRole === 'audience' ? 'audience' : 'studio';
    const existing = this.roleStates.get(role);
    const prevHeartbeatMs = existing?.lastReceivedAtMs ?? null;

    let activeStall = existing?.activeStall ?? null;
    if (activeStall) {
      const incident = activeStall;
      activeStall = null;
      this.activeUnresponsiveIncidents.delete(role);
      const durationMs = Math.max(0, nowMs - incident.startedAtMs);
      incident.recoveredAtMs = nowMs;
      incident.durationMs = durationMs;
      incident.severity = classifyStallSeverity(durationMs);
      incident.summary = `Renderer (${role}) heartbeat recovered after ${durationMs} ms stall.`;
      this.postCapturePending.set(incident.incidentId, POST_RECOVERY_SAMPLE_COUNT);
      this.persistIncidentAsync(incident);
    } else if (this.activeUnresponsiveIncidents.has(role)) {
      const unresp = this.activeUnresponsiveIncidents.get(role)!;
      this.activeUnresponsiveIncidents.delete(role);
      const durationMs = Math.max(0, nowMs - unresp.startedAtMs);
      unresp.recoveredAtMs = nowMs;
      unresp.durationMs = durationMs;
      unresp.severity = classifyStallSeverity(durationMs);
      unresp.summary = `BrowserWindow (${role}) resumed heartbeats after ${durationMs} ms unresponsive stall.`;
      this.postCapturePending.set(unresp.incidentId, POST_RECOVERY_SAMPLE_COUNT);
      this.persistIncidentAsync(unresp);
    } else if (prevHeartbeatMs !== null && nowMs - prevHeartbeatMs > this.heartbeatStallThresholdMs) {
      const durationMs = nowMs - prevHeartbeatMs;
      const inc = this.openIncident(
        'renderer-stall',
        `Renderer (${role}) heartbeat gap of ${durationMs} ms detected on resume.`,
        prevHeartbeatMs,
        nowMs,
        nowMs,
        durationMs,
        role
      );
      this.postCapturePending.set(inc.incidentId, POST_RECOVERY_SAMPLE_COUNT);
      this.persistIncidentAsync(inc);
    }

    this.roleStates.set(role, {
      lastHeartbeat: sanitized,
      lastReceivedAtMs: nowMs,
      activeStall,
    });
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
    const role: 'studio' | 'audience' = windowLabel === 'studio' ? 'studio' : 'audience';

    contents.on('unresponsive', () => {
      const nowMs = Date.now();
      const existingUnresp = this.activeUnresponsiveIncidents.get(role);
      if (existingUnresp) return;
      const roleState = this.roleStates.get(role);
      if (roleState?.activeStall) {
        if (!roleState.activeStall.summary.includes('webContents.unresponsive')) {
          roleState.activeStall.summary = `${roleState.activeStall.summary} [webContents.unresponsive "${windowLabel}"]`;
        }
        this.activeUnresponsiveIncidents.set(role, roleState.activeStall);
        this.persistIncidentAsync(roleState.activeStall);
        return;
      }
      const startedAt = roleState ? roleState.lastReceivedAtMs : nowMs;
      const inc = this.openIncident(
        'renderer-unresponsive',
        `BrowserWindow "${windowLabel}" (${role}) fired webContents.unresponsive.`,
        startedAt,
        nowMs,
        null,
        null,
        role
      );
      this.activeUnresponsiveIncidents.set(role, inc);
      this.persistIncidentAsync(inc);
    });

    contents.on('responsive', () => {
      const nowMs = Date.now();
      const inc = this.activeUnresponsiveIncidents.get(role);
      if (inc) {
        this.activeUnresponsiveIncidents.delete(role);
        const roleState = this.roleStates.get(role);
        if (roleState && roleState.activeStall === inc) {
          roleState.activeStall = null;
        }
        const durationMs = Math.max(0, nowMs - inc.startedAtMs);
        inc.recoveredAtMs = nowMs;
        inc.durationMs = durationMs;
        inc.severity = classifyStallSeverity(durationMs);
        inc.summary = `BrowserWindow "${windowLabel}" (${role}) became responsive again after ${durationMs} ms.`;
        this.postCapturePending.set(inc.incidentId, POST_RECOVERY_SAMPLE_COUNT);
        this.persistIncidentAsync(inc);
      }
    });

    contents.on('render-process-gone', (_event, details) => {
      const nowMs = Date.now();
      const inc = this.openIncident(
        'render-process-gone',
        `Renderer process "${windowLabel}" (${role}) exited unexpectedly (reason=${details?.reason ?? 'unknown'}, exitCode=${details?.exitCode ?? -1}).`,
        nowMs,
        nowMs,
        nowMs,
        0,
        role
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
    const renderers: Partial<Record<'studio' | 'audience', NonNullable<DiagnosticRingSample['renderer']>>> = {};
    const heartbeatAgesMs: Partial<Record<'studio' | 'audience', number>> = {};
    for (const [role, state] of this.roleStates.entries()) {
      renderers[role] = toSampleRenderer(state.lastHeartbeat);
      heartbeatAgesMs[role] = Math.max(0, nowMs - state.lastReceivedAtMs);
    }
    const primaryRoleState = this.roleStates.get('studio') ?? this.roleStates.get('audience') ?? null;
    const hbAge =
      heartbeatAgesMs.studio !== undefined
        ? heartbeatAgesMs.studio
        : heartbeatAgesMs.audience !== undefined
        ? heartbeatAgesMs.audience
        : null;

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
      ...(Object.keys(heartbeatAgesMs).length > 0 ? { heartbeatAgesMs } : {}),
      ...(primaryRoleState ? { renderer: toSampleRenderer(primaryRoleState.lastHeartbeat) } : {}),
      ...(Object.keys(renderers).length > 0 ? { renderers } : {}),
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

    // Check missed renderer heartbeat threshold independently per role (no cross-window masking, no duplicates)
    for (const [role, state] of this.roleStates.entries()) {
      const age = Math.max(0, nowMs - state.lastReceivedAtMs);
      const existingUnresp = this.activeUnresponsiveIncidents.get(role);
      if (state.activeStall) {
        const ongoingMs = Math.max(0, nowMs - state.activeStall.startedAtMs);
        state.activeStall.durationMs = ongoingMs;
        state.activeStall.severity = classifyStallSeverity(ongoingMs);
      } else if (existingUnresp) {
        const ongoingMs = Math.max(0, nowMs - existingUnresp.startedAtMs);
        existingUnresp.durationMs = ongoingMs;
        existingUnresp.severity = classifyStallSeverity(ongoingMs);
      } else if (age > this.heartbeatStallThresholdMs) {
        const inc = this.openIncident(
          'renderer-stall',
          `No ${role} renderer heartbeat for ${age} ms (monitoring for auto-recovery).`,
          state.lastReceivedAtMs,
          nowMs,
          null,
          null,
          role
        );
        state.activeStall = inc;
        this.persistIncidentAsync(inc);
      }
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
    const lastHeartbeatAgesByRole: Partial<Record<'studio' | 'audience', number>> = {};
    for (const [role, state] of this.roleStates.entries()) {
      lastHeartbeatAgesByRole[role] = Math.max(0, nowMs - state.lastReceivedAtMs);
    }
    const studioAge = lastHeartbeatAgesByRole.studio;
    const anyMaxAge =
      Object.keys(lastHeartbeatAgesByRole).length > 0
        ? Math.max(...Object.values(lastHeartbeatAgesByRole))
        : null;
    return sanitizeDiagnosticValue({
      enabled: this.enabled,
      sessionId: this.sessionId,
      startedAtMs: this.startedAtMs,
      diagnosticsDir: this.diagnosticsDir,
      sampleCount: this.samples.length,
      incidentCount: this.incidents.length,
      lastHeartbeatAgeMs: this.enabled ? (studioAge ?? anyMaxAge) : null,
      ...(this.enabled && Object.keys(lastHeartbeatAgesByRole).length > 0 ? { lastHeartbeatAgesByRole } : {}),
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
    const writeTask = (async (): Promise<DiagnosticExportResult> => {
      try {
        await fs.promises.mkdir(this.diagnosticsDir, { recursive: true });
        const bundle = this.buildBundle(nowMs);
        const stamp = new Date(nowMs).toISOString().replace(/[:.]/g, '-');
        const outPath = path.join(this.diagnosticsDir, `slideflow-diagnostics-${stamp}.json`);
        await safeWriteFileAtomic(outPath, JSON.stringify(bundle, null, 2));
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
    })();
    const tracked = writeTask.then(() => undefined, () => undefined);
    this.pendingWrites.add(tracked);
    try {
      return await writeTask;
    } finally {
      this.pendingWrites.delete(tracked);
    }
  }

  public hasPendingWrites(): boolean {
    return this.pendingWrites.size > 0;
  }

  public async flushPendingWrites(): Promise<void> {
    if (this.pendingWrites.size === 0) return;
    await Promise.allSettled([...this.pendingWrites]);
  }

  private openIncident(
    kind: DiagnosticIncidentKind,
    summary: string,
    startedAtMs: number,
    detectedAtMs: number,
    recoveredAtMs: number | null,
    durationMs: number | null,
    windowRole?: 'studio' | 'audience'
  ): DiagnosticIncident {
    const incident: DiagnosticIncident = sanitizeDiagnosticValue({
      incidentId: `inc-${this.nextIncidentSeq++}-${startedAtMs}`,
      kind,
      severity: classifyStallSeverity(durationMs ?? 0),
      ...(windowRole ? { windowRole } : {}),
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
    const p = fs.promises
      .mkdir(this.diagnosticsDir, { recursive: true })
      .then(() => safeWriteFileAtomic(targetPath, payload))
      .catch(() => {
        // never throw on background telemetry write
      })
      .finally(() => {
        this.pendingWrites.delete(p);
      });
    this.pendingWrites.add(p);
  }
}
