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
  IpcAuthorizationError,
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

  it('redacts macOS, Windows drive, UNC paths, usernames, raw filenames, and strips sensitive keys across disk bundle export', async () => {
    expect(
      redactSensitiveText(
        'Error reading /Users/dr_ahmed/Lectures/case.pptx, D:\\Hospital\\Smith_John_01.dcm, and \\\\filesrv01\\radiology\\John_Doe_Brain.sfsession'
      )
    ).toBe(
      'Error reading /Users/<user>/Lectures/<redacted-file>, D:\\<redacted-path>, and \\\\<redacted-unc>'
    );

    const cleaned = sanitizeDiagnosticValue({
      note: 'User /Users/alice opened C:\\Users\\bob\\deck.pptx and //nas01/clinical/ultrasound_clip.mp4',
      PatientName: 'SHOULD_NOT_APPEAR',
      patientId: '123456',
      mrn: 'MRN-999',
      accessionNumber: 'ACC-777',
      studyDescription: 'CT Chest PE',
      canonicalPath: 'D:\\Secret\\folder\\scan.dcm',
      fileName: 'private_case.pdf',
      documentJson: '{"secret":true}',
      sessionJson: '{"secret":true}',
      base64: 'AAA',
      filePath: 'C:\\Users\\bob\\private\\lecture.pptx',
      exceptionMessage: 'ENOENT open /Users/dr_sara/Desktop/Case_Study.pdf',
      safeUrl: 'https://github.com/sasagaber0-afk/MyRebo',
      safeMetric: 42,
    });
    expect(cleaned).toEqual({
      note: 'User /Users/<user> opened C:\\Users\\<user>\\<redacted-file> and \\\\<redacted-unc>',
      filePath: '<redacted-path>',
      exceptionMessage: 'ENOENT open /Users/<user>/Desktop/<redacted-file>',
      safeUrl: 'https://github.com/sasagaber0-afk/MyRebo',
      safeMetric: 42,
    });

    const dir = makeTempDiagDir();
    const rec = new FlightRecorder({
      enabled: true,
      appVersion: '2.1.1-beta.1',
      diagnosticsDir: dir,
    });
    rec.recordSlowIpc('recovery:write', 210, 1000);
    rec.markIncident(
      'Freeze opening \\\\nas-med\\cases\\Patient_Alpha_scan.dcm from D:\\Lectures\\Cardio.pptx by /Users/dr_karim',
      1100
    );
    const exp = await rec.exportBundle(1200);
    await rec.flushPendingWrites();
    expect(exp.ok).toBe(true);
    const rawOnDisk = fs.readFileSync(exp.filePath!, 'utf8');
    expect(rawOnDisk).not.toContain('dr_karim');
    expect(rawOnDisk).not.toContain('Patient_Alpha_scan.dcm');
    expect(rawOnDisk).not.toContain('Cardio.pptx');
    expect(rawOnDisk).not.toContain('nas-med');
    expect(rawOnDisk).not.toContain('D:\\Lectures');
    expect(rawOnDisk).toContain('<redacted-unc>');
    expect(rawOnDisk).toContain('<redacted-path>');
    expect(rawOnDisk).toContain('/Users/<user>');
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

    expect(() =>
      assertValidDiagnosticHeartbeat({
        windowRole: 'evil-role',
        sentAtMs: 100,
        rafP95Ms: 16,
        rafMaxMs: 16,
        longTaskCount50Ms: 0,
        longTaskCount250Ms: 0,
        longTaskCount1000Ms: 0,
        pointerEventCount: 0,
        lastAutosaveMs: 0,
      })
    ).toThrow(IpcAuthorizationError);

    expect(() =>
      assertValidDiagnosticHeartbeat({
        windowRole: 'audience',
        sentAtMs: Number.NaN,
        rafP95Ms: -1,
        rafMaxMs: 16,
        longTaskCount50Ms: 0,
        longTaskCount250Ms: 0,
        longTaskCount1000Ms: 0,
        pointerEventCount: 0,
        lastAutosaveMs: 0,
      })
    ).toThrow(IpcAuthorizationError);
  });

  it('tracks studio and audience roles independently, avoids duplicate stall incidents, and preserves incident samples across ring-buffer wraps', async () => {
    const dir = makeTempDiagDir();
    const rec = new FlightRecorder({
      enabled: true,
      appVersion: '2.1.1-beta.1',
      diagnosticsDir: dir,
      heartbeatStallThresholdMs: 2000,
      maxSamples: 8,
    });
    const studioEe = new EventEmitter();
    rec.attachWindowContents(
      {
        on: (ev: string, fn: (...args: never[]) => void) => {
          studioEe.on(ev, fn as (...args: unknown[]) => void);
        },
      },
      'studio'
    );

    const makeHb = (windowRole: 'studio' | 'audience', sentAtMs: number) => ({
      windowRole,
      sentAtMs,
      rafP95Ms: 16.4,
      rafMaxMs: 18,
      longTaskCount50Ms: 0,
      longTaskCount250Ms: 0,
      longTaskCount1000Ms: 0,
      pointerEventCount: 4,
      lastAutosaveMs: 1.5,
    });

    // Establish 5 healthy samples for both Studio and Audience
    let t = 5_000_000;
    for (let i = 0; i < 5; i++) {
      rec.recordHeartbeat(makeHb('studio', t), t);
      rec.recordHeartbeat(makeHb('audience', t), t);
      const sample = rec.sampleOnce(t)!;
      expect(sample.renderers?.studio?.windowRole).toBe('studio');
      expect(sample.renderers?.audience?.windowRole).toBe('audience');
      t += 1000;
    }

    // Now Audience continues healthy heartbeats while Studio freezes for 25 seconds + fires webContents.unresponsive!
    const lastStudioHealthyMs = t - 1000;
    for (let i = 0; i < 12; i++) {
      const tickMs = t + i * 2000;
      rec.recordHeartbeat(makeHb('audience', tickMs), tickMs);
      if (i === 3) {
        studioEe.emit('unresponsive');
      }
      rec.sampleOnce(tickMs);
    }

    // Must still be ONLY 1 incident for Studio (healthy Audience must not mask it, repeated ticks/unresponsive must not duplicate it)
    expect(rec.getStatus(t + 22_000).incidentCount).toBe(1);
    expect(rec.getStatus(t + 22_000).lastHeartbeatAgesByRole?.audience).toBe(0);
    expect(rec.getStatus(t + 22_000).lastHeartbeatAgesByRole?.studio).toBeGreaterThanOrEqual(22_000);

    // Recover Studio at +24s from loop start (25s since lastStudioHealthyMs)
    const recoverMs = t + 24_000;
    rec.recordHeartbeat(makeHb('studio', recoverMs), recoverMs);
    studioEe.emit('responsive');

    // Wrap the 8-entry ring buffer with 20 post-recovery ticks while closing Audience cleanly
    rec.unregisterWindowRole('audience', recoverMs + 500);
    for (let j = 1; j <= 20; j++) {
      const postTs = recoverMs + j * 1000;
      rec.recordHeartbeat(makeHb('studio', postTs), postTs);
      rec.sampleOnce(postTs);
    }

    const exp = await rec.exportBundle(recoverMs + 21_000);
    await rec.flushPendingWrites();
    expect(exp.ok).toBe(true);
    const bundle = JSON.parse(fs.readFileSync(exp.filePath!, 'utf8'));
    expect(bundle.recentSamples).toHaveLength(8);
    expect(bundle.incidents).toHaveLength(1);
    expect(bundle.incidents[0].windowRole).toBe('studio');
    expect(bundle.incidents[0].startedAtMs).toBe(lastStudioHealthyMs);
    expect(bundle.incidents[0].durationMs).toBe(recoverMs - lastStudioHealthyMs);
    expect(bundle.incidents[0].severity).toBe('p1');
    expect(bundle.incidents[0].preIncidentSamples.length).toBeGreaterThanOrEqual(5);
    expect(bundle.incidents[0].postRecoverySamples.length).toBeGreaterThanOrEqual(15);
    // Zero leftover atomic temp files inside diagnosticsDir
    const filesInDir = fs.readdirSync(dir);
    expect(filesInDir.some((f) => f.endsWith('.slideflow.tmp'))).toBe(false);
  });
});
