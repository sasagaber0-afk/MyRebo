import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  classifyStallSeverity,
  DiagnosticRingBuffer,
  redactSensitiveText,
  sanitizeDiagnosticValue,
} from '../src/shared/diagnostics';
import { FlightRecorder } from '../src/main/flightRecorder';
import {
  assertValidDiagnosticHeartbeat,
  CHANNEL_ROLE_POLICIES,
} from '../src/main/security/ipcAuthorization';

const tempDirs: string[] = [];

function makeTempDiagDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-flight-recorder-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('Smart Board Flight Recorder & Redaction', () => {
  it('bounds ring buffer capacity cleanly', () => {
    const rb = new DiagnosticRingBuffer<number>(5);
    for (let i = 1; i <= 12; i++) rb.push(i);
    expect(rb.length).toBe(5);
    expect(rb.getAll()).toEqual([8, 9, 10, 11, 12]);
    expect(rb.sliceLast(2)).toEqual([11, 12]);
  });

  it('redacts macOS/Windows user paths and strips content/patient fields', () => {
    expect(
      redactSensitiveText('Error reading /Users/dr_ahmed/Lectures/case.pptx and C:\\Users\\dr_ahmed\\Desktop\\scan.dcm')
    ).toBe('Error reading /Users/<user>/Lectures/case.pptx and C:\\Users\\<user>\\Desktop\\scan.dcm');

    const cleaned = sanitizeDiagnosticValue({
      note: 'User /Users/alice opened C:\\Users\\bob\\deck.pptx',
      patientName: 'SHOULD_NOT_APPEAR',
      patientId: '123456',
      documentJson: '{"secret":true}',
      base64: 'AAA',
      filePath: 'C:\\Users\\bob\\private\\lecture.pptx',
      safeMetric: 42,
    });
    expect(cleaned).toEqual({
      note: 'User /Users/<user> opened C:\\Users\\<user>\\deck.pptx',
      filePath: '<redacted-path>',
      safeMetric: 42,
    });
  });

  it('has near-zero no-op behavior when disabled', async () => {
    const dir = makeTempDiagDir();
    const rec = new FlightRecorder({
      enabled: false,
      appVersion: '2.1.1-beta.1',
      diagnosticsDir: dir,
    });
    rec.start();
    expect(rec.sampleOnce(1000)).toBeNull();
    rec.recordSlowIpc('recovery:write', 500, 1010);
    rec.recordHeartbeat(
      {
        windowRole: 'studio',
        sentAtMs: 1020,
        rafP95Ms: 16,
        rafMaxMs: 17,
        longTaskCount50Ms: 0,
        longTaskCount250Ms: 0,
        longTaskCount1000Ms: 0,
        pointerEventCount: 5,
        lastAutosaveMs: 1,
      },
      1020
    );
    expect(rec.markIncident('ignored')).toBeNull();
    const exported = await rec.exportBundle();
    expect(exported.ok).toBe(false);
    expect(rec.getStatus().enabled).toBe(false);
    rec.stop();
  });

  it('detects 25-second renderer stall, captures pre-incident and post-recovery samples, supports multiple incidents, and exports redacted bundle', async () => {
    const dir = makeTempDiagDir();
    const rec = new FlightRecorder({
      enabled: true,
      appVersion: '2.1.1-beta.1',
      diagnosticsDir: dir,
      heartbeatStallThresholdMs: 2000,
    });
    rec.setGpuStatus('{"webgl":"enabled"}');

    let t = 1_000_000;
    for (let i = 0; i < 6; i++) {
      rec.recordHeartbeat(
        {
          windowRole: 'studio',
          sentAtMs: t,
          rafP95Ms: 16.5,
          rafMaxMs: 18,
          longTaskCount50Ms: 0,
          longTaskCount250Ms: 0,
          longTaskCount1000Ms: 0,
          pointerEventCount: 10,
          lastAutosaveMs: 2.1,
          activeFormat: 'dicom',
          slideCount: 267,
        },
        t
      );
      rec.sampleOnce(t);
      t += 1000;
    }

    // Simulate a 24,000ms P1 freeze gap where no renderer heartbeats arrive
    rec.recordSlowIpc('recovery:write', 312.4, t + 4000);
    rec.sampleOnce(t + 4000); // >2s since last heartbeat -> opens stall incident
    rec.sampleOnce(t + 12000);
    rec.sampleOnce(t + 22000);

    // Renderer recovers automatically at t + 24000ms (last heartbeat was at t - 1000 => 25000ms stall)
    const recoverTs = t + 24000;
    rec.recordHeartbeat(
      {
        windowRole: 'studio',
        sentAtMs: recoverTs,
        rafP95Ms: 16.7,
        rafMaxMs: 17.5,
        longTaskCount50Ms: 1,
        longTaskCount250Ms: 0,
        longTaskCount1000Ms: 1,
        pointerEventCount: 0,
        lastAutosaveMs: 25,
      },
      recoverTs
    );
    rec.sampleOnce(recoverTs + 2000);

    // Second manual incident during the same 2-hour session
    const manual = rec.markIncident('Doctor noticed second 22s pause near /Users/doctor_test/desk', recoverTs + 4000);
    expect(manual).not.toBeNull();
    expect(manual!.summary).toContain('/Users/<user>');

    const exp = await rec.exportBundle(recoverTs + 6000);
    expect(exp.ok).toBe(true);
    expect(exp.incidentCount).toBe(2);
    expect(exp.redacted).toBe(true);
    expect(exp.filePath).toBeTruthy();

    const bundle = JSON.parse(fs.readFileSync(exp.filePath!, 'utf8'));
    expect(bundle.incidents).toHaveLength(2);
    expect(bundle.incidents[0].kind).toBe('renderer-stall');
    expect(bundle.incidents[0].severity).toBe('p1');
    expect(bundle.incidents[0].durationMs).toBeGreaterThanOrEqual(24000);
    expect(bundle.incidents[0].preIncidentSamples.length).toBeGreaterThanOrEqual(6);
    expect(bundle.incidents[0].postRecoverySamples.length).toBeGreaterThanOrEqual(1);
    expect(JSON.stringify(bundle)).not.toContain('doctor_test');
  });

  it('tracks webContents unresponsive/responsive lifecycle and validates diagnostic IPC policies', () => {
    const dir = makeTempDiagDir();
    const rec = new FlightRecorder({
      enabled: true,
      appVersion: '2.1.1-beta.1',
      diagnosticsDir: dir,
    });

    const ee = new EventEmitter();
    rec.attachWindowContents(
      {
        on: (ev: string, fn: (...args: never[]) => void) => {
          ee.on(ev, fn as (...args: unknown[]) => void);
        },
      },
      'studio'
    );
    ee.emit('unresponsive');
    ee.emit('responsive');
    const b = rec.buildBundle();
    expect(b.incidents.some((i) => i.kind === 'renderer-unresponsive' && i.recoveredAtMs !== null)).toBe(true);

    expect(classifyStallSeverity(2500)).toBe('warn');
    expect(classifyStallSeverity(7000)).toBe('severe');
    expect(classifyStallSeverity(22000)).toBe('p1');

    expect(CHANNEL_ROLE_POLICIES['diagnostics:heartbeat']).toBe('any-authorized');
    expect(CHANNEL_ROLE_POLICIES['diagnostics:export-bundle']).toBe('studio');
    expect(CHANNEL_ROLE_POLICIES['diagnostics:mark-incident']).toBe('studio');
    const validHb = assertValidDiagnosticHeartbeat({
      windowRole: 'studio',
      sentAtMs: Date.now(),
      rafP95Ms: 16.6,
      rafMaxMs: 32,
      longTaskCount50Ms: 2,
      longTaskCount250Ms: 0,
      longTaskCount1000Ms: 0,
      pointerEventCount: 15,
      lastAutosaveMs: 4.5,
    });
    expect(validHb.windowRole).toBe('studio');
  });
});
