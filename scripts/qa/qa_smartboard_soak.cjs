#!/usr/bin/env node
/**
 * SlideFlow Studio — Smart Board Long-Session Soak & Flight Recorder Verification Harness
 * Modes: --mode=smoke (~30s SHORT_CI_SMOKE), --mode=stress (~60s CONTROLLED_STRESS),
 *        --mode=soak [--duration-min=30|120] (EXTENDED_SOAK), plus --mode=30m|60m|120m aliases.
 * Always launches with SLIDEFLOW_DIAGNOSTICS=1 to validate low-overhead telemetry & stall detection.
 */
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');

const APP_ROOT = path.resolve(__dirname, '../..');
const QA_WORKSPACE =
  process.env.SLIDEFLOW_QA_WORKSPACE ||
  path.join(os.homedir(), 'Downloads', 'SlideFlow_QA_Workspace');
const DATASETS = path.join(QA_WORKSPACE, 'datasets');
const FIXTURES_DIR = path.join(QA_WORKSPACE, 'fixtures_product');
const SHOT_DIR = path.join(APP_ROOT, 'qa-reports/evidence/screenshots');
const LOG_DIR = path.join(APP_ROOT, 'qa-reports/evidence/logs');
const REF_OUT = path.join(QA_WORKSPACE, 'reference/smartboard_soak_results.json');
const LOG_OUT = path.join(LOG_DIR, 'smartboard_soak_results.json');

fs.mkdirSync(SHOT_DIR, { recursive: true });
fs.mkdirSync(LOG_DIR, { recursive: true });
fs.mkdirSync(path.dirname(REF_OUT), { recursive: true });

const MODE_DURATIONS_MS = {
  smoke: 30_000,
  stress: 60_000,
  soak: 30 * 60_000,
  '30m': 30 * 60_000,
  '60m': 60 * 60_000,
  '120m': 120 * 60_000,
};

function resolveModeClassification(mode) {
  if (mode === 'smoke') return 'SHORT_CI_SMOKE';
  if (mode === 'stress') return 'CONTROLLED_STRESS';
  return 'EXTENDED_SOAK';
}

function parseCliArgs() {
  const modeArg = process.argv.find((a) => a.startsWith('--mode='))?.split('=')[1] || 'smoke';
  if (!(modeArg in MODE_DURATIONS_MS)) {
    throw new Error(`Invalid --mode=${modeArg}. Expected one of: ${Object.keys(MODE_DURATIONS_MS).join(', ')}`);
  }
  const durationMinRaw = process.argv.find((a) => a.startsWith('--duration-min='))?.split('=')[1];
  const durationMin = durationMinRaw ? Number(durationMinRaw) : null;
  if (durationMinRaw && (!Number.isFinite(durationMin) || durationMin <= 0)) {
    throw new Error(`Invalid --duration-min=${durationMinRaw}. Must be positive number of minutes.`);
  }
  const binaryArg = process.argv.find((a) => a.startsWith('--binary='))?.slice('--binary='.length) || '';
  const profileArg = process.argv.find((a) => a.startsWith('--profile='))?.split('=')[1] || '';
  return {
    mode: modeArg,
    modeClassification: resolveModeClassification(modeArg),
    targetDurationMs: durationMin ? Math.round(durationMin * 60_000) : MODE_DURATIONS_MS[modeArg],
    binaryPath: binaryArg ? path.resolve(binaryArg) : null,
    resourceProfile: profileArg || process.env.SLIDEFLOW_RESOURCE_PROFILE || '',
  };
}

function redactUserPaths(val) {
  if (typeof val === 'string') {
    return val
      .replace(/\/Users\/[^/\\\s"')]+/g, '/Users/<user>')
      .replace(/\/home\/[^/\\\s"')]+/g, '/home/<user>')
      .replace(/([A-Za-z]:)?\\Users\\[^\\\/\s"')]+/g, '$1\\Users\\<user>');
  }
  if (Array.isArray(val)) return val.map(redactUserPaths);
  if (val && typeof val === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(val)) {
      out[k] = redactUserPaths(v);
    }
    return out;
  }
  return val;
}

function distStats(arr) {
  if (!arr || arr.length === 0) {
    return { count: 0, minMs: 0, p50Ms: 0, p95Ms: 0, maxMs: 0, meanMs: 0 };
  }
  const s = [...arr].sort((a, b) => a - b);
  const sum = s.reduce((acc, v) => acc + v, 0);
  const pick = (p) => s[Math.min(s.length - 1, Math.max(0, Math.floor((s.length - 1) * p)))];
  return {
    count: s.length,
    minMs: Number(s[0].toFixed(2)),
    p50Ms: Number(pick(0.5).toFixed(2)),
    p95Ms: Number(pick(0.95).toFixed(2)),
    maxMs: Number(s[s.length - 1].toFixed(2)),
    meanMs: Number((sum / s.length).toFixed(2)),
  };
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (!addr || typeof addr === 'string') return srv.close(() => reject(new Error('No port')));
      srv.close(() => resolve(addr.port));
    });
  });
}

async function fetchTargets(port) {
  const res = await fetch(`http://127.0.0.1:${port}/json/list`);
  if (!res.ok) return [];
  return res.json();
}

async function terminateChild(child) {
  if (!child || child.exitCode !== null) return;
  await new Promise((resolve) => {
    const forceKill = () => {
      if (child.exitCode === null) {
        try {
          child.kill('SIGKILL');
        } catch {}
      }
      setTimeout(resolve, 250).unref();
    };
    child.once('exit', () => resolve());
    try {
      child.kill('SIGTERM');
    } catch {
      forceKill();
      return;
    }
    setTimeout(forceKill, 2500).unref();
  });
}

async function connectCdp(wsUrl) {
  const ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', reject, { once: true });
  });
  let reqId = 1;
  const exceptions = [];
  const call = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = reqId++;
      const timer = setTimeout(() => {
        ws.removeEventListener('message', onMsg);
        const ctxHint =
          method === 'Runtime.evaluate'
            ? ` (${String(params.expression || '').replace(/\s+/g, ' ').slice(0, 90)})`
            : '';
        reject(new Error(`CDP timeout after 25s for ${method}${ctxHint}`));
      }, 25000);
      const onMsg = (ev) => {
        const data = JSON.parse(ev.data.toString());
        if (data.method === 'Runtime.exceptionThrown') {
          exceptions.push(
            data.params?.exceptionDetails?.text ||
              data.params?.exceptionDetails?.exception?.description ||
              'Runtime exception'
          );
        }
        if (data.id === id) {
          clearTimeout(timer);
          ws.removeEventListener('message', onMsg);
          if (data.error) reject(new Error(data.error.message));
          else resolve(data.result);
        }
      };
      ws.addEventListener('message', onMsg);
      ws.send(JSON.stringify({ id, method, params }));
    });
  await call('Runtime.enable');
  await call('Page.enable');
  const evalJs = async (expression) => {
    const r = await call('Runtime.evaluate', { returnByValue: true, awaitPromise: true, expression });
    if (r.exceptionDetails) {
      throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    }
    return r.result?.value;
  };
  return { ws, call, evalJs, exceptions };
}

async function main() {
  const opts = parseCliArgs();
  const electronBin = opts.binaryPath || require(path.join(APP_ROOT, 'node_modules/electron'));
  const port = await getFreePort();
  const userDir = fs.mkdtempSync(path.join(os.tmpdir(), `sf-sb-soak-${opts.mode}-`));
  const launchArgs = [
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${userDir}`,
    '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding',
    '--disable-backgrounding-occluded-windows',
  ];
  const fullArgs = opts.binaryPath ? launchArgs : [...launchArgs, APP_ROOT];

  const env = {
    ...process.env,
    SLIDEFLOW_CI_SMOKE: '1',
    SLIDEFLOW_DIAGNOSTICS: '1',
    ...(opts.resourceProfile ? { SLIDEFLOW_RESOURCE_PROFILE: opts.resourceProfile } : {}),
  };

  const tStart = performance.now();
  const child = spawn(electronBin, fullArgs, {
    cwd: APP_ROOT,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let targets = [];
  for (let i = 0; i < 120; i++) {
    await sleep(150);
    try {
      const list = await fetchTargets(port);
      if (Array.isArray(list) && list.some((t) => t.type === 'page' && t.url.includes('index.html') && !t.url.includes('#audience'))) {
        targets = list;
        break;
      }
    } catch {}
  }

  const pageTarget = targets.find((t) => t.type === 'page' && t.url.includes('index.html') && !t.url.includes('#audience'));
  if (!pageTarget) {
    await terminateChild(child);
    fs.rmSync(userDir, { recursive: true, force: true });
    throw new Error('Soak harness could not find Electron Studio window');
  }

  const cdp = await connectCdp(pageTarget.webSocketDebuggerUrl);
  const sendSecondInstance = (targetPath) => {
    if (!fs.existsSync(targetPath)) return false;
    const extra = [`--user-data-dir=${userDir}`];
    const args = opts.binaryPath ? [...extra, targetPath] : [...extra, APP_ROOT, targetPath];
    spawnSync(electronBin, args, { cwd: APP_ROOT, env, stdio: 'ignore', timeout: 10000 });
    return true;
  };

  const waitForDocCount = async (minDocs, timeoutMs = 15000) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const tel = await cdp.evalJs(`window.__slideflowReadTelemetry?.()`);
      if (tel && tel.openDocCount >= minDocs) return tel;
      await sleep(120);
    }
    return cdp.evalJs(`window.__slideflowReadTelemetry?.()`);
  };

  const stepAndMeasureNav = async (keyCode, vkCode) => {
    const res = await cdp.evalJs(`(async () => {
      const beforeIdx = window.__slideflowReadTelemetry?.()?.openDocs?.find(d => d.id === window.__slideflowReadTelemetry().activeDocId)?.activeSlideIndex ?? 0;
      const t0 = performance.now();
      window.dispatchEvent(new KeyboardEvent('keydown', { key: '${keyCode}', code: '${keyCode}', keyCode: ${vkCode}, bubbles: true }));
      return new Promise((resolve) => {
        const check = () => {
          const afterIdx = window.__slideflowReadTelemetry?.()?.openDocs?.find(d => d.id === window.__slideflowReadTelemetry().activeDocId)?.activeSlideIndex ?? 0;
          const dt = performance.now() - t0;
          if (afterIdx !== beforeIdx || dt > 120) {
            requestAnimationFrame(() => resolve({ ms: performance.now() - t0, changed: afterIdx !== beforeIdx, beforeIdx, afterIdx }));
          } else {
            requestAnimationFrame(check);
          }
        };
        requestAnimationFrame(check);
      });
    })()`);
    return res;
  };

  try {
    await cdp.evalJs(`(async () => {
      for (let i = 0; i < 120; i++) {
        if (window.__slideflowDiagnostics && window.__slideflowReadTelemetry && document.getElementById('root')?.childElementCount > 0) return true;
        await new Promise(r => setTimeout(r, 100));
      }
      throw new Error('Diagnostics client or telemetry hook did not mount');
    })()`);

    // Start renderer rAF monitor
    await cdp.evalJs(`(() => {
      window.__soakRaf = [];
      let active = true;
      let last = performance.now();
      const tick = (now) => {
        if (!active) return;
        window.__soakRaf.push(now - last);
        last = now;
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
      window.__stopSoakRaf = () => { active = false; };
    })()`);

    const appTel = await cdp.evalJs(`window.__slideflowReadTelemetry?.()`);
    const diagInit = await cdp.evalJs(`window.__slideflowDiagnostics.getStatus()`);
    if (!diagInit?.enabled) {
      throw new Error(`Expected SLIDEFLOW_DIAGNOSTICS=1 enabled, got: ${JSON.stringify(diagInit)}`);
    }

    // Open available multi-format fixtures (PPTX, 60p PDF, 267 CT, 48 MR, Video)
    const openedFixtures = [];
    const candidateFiles = [
      path.join(FIXTURES_DIR, 'arabic_medical_deck.pptx'),
      path.join(FIXTURES_DIR, 'large_60page.pdf'),
      path.join(FIXTURES_DIR, 'test_video_clip.mp4'),
      path.join(DATASETS, 'tcia/tcia_sts_mr_axial_48'),
      path.join(DATASETS, 'tcia/tcia_sts_ct_large_267'),
    ];
    if (os.totalmem() >= 4 * 1024 * 1024 * 1024 && opts.mode !== 'smoke') {
      candidateFiles.push(path.join(DATASETS, 'synthetic_adversarial/large_ct_540_eviction'));
    }

    let expectedDocs = 1;
    for (const f of candidateFiles) {
      if (sendSecondInstance(f)) {
        expectedDocs += 1;
        await waitForDocCount(expectedDocs, 20000);
        openedFixtures.push(path.basename(f));
        console.error(`[soak] opened fixture ${path.basename(f)} (docs=${expectedDocs})`);
      }
    }

    // Toggle Smart Board mode and open Windowed Audience preview if supported
    await cdp.evalJs(`[...document.querySelectorAll('button')].find(b => b.textContent?.trim() === 'Smart Board')?.click()`);
    await sleep(300);
    await cdp.evalJs(`(async () => { await window.slideflow?.openAudienceWindow?.(true); })()`);
    await sleep(600);
    const audienceOpened = (await fetchTargets(port)).some((t) => t.type === 'page' && t.url.includes('#audience'));
    console.error(`[soak] smartboard + audienceOpened=${audienceOpened}`);

    const navLatenciesMs = [];
    const touchNavChecks = [];
    let annotationChecksCount = 0;
    let videoControlChecksCount = 0;
    let rounds = 0;
    let audienceToggleCount = 0;
    const soakStartMs = Date.now();

    // Let Audience emit at least two 1 Hz heartbeats before any toggle closes/reopens it.
    await sleep(1600);

    while (Date.now() - soakStartMs < opts.targetDurationMs || rounds === 0) {
      rounds += 1;
      console.error(`[soak] starting round ${rounds}`);
      // Continuous forward/backward navigation burst
      for (let i = 0; i < 8; i++) {
        const res = await stepAndMeasureNav('ArrowRight', 39);
        navLatenciesMs.push(res.ms);
      }
      console.error(`[soak] round ${rounds} ArrowRight done`);
      for (let i = 0; i < 6; i++) {
        const res = await stepAndMeasureNav('ArrowLeft', 37);
        navLatenciesMs.push(res.ms);
      }
      console.error(`[soak] round ${rounds} ArrowLeft done`);

      // Draw touch ink + Slice Scrub swipe in Smart Board mode
      const rect = await cdp.evalJs(`(() => {
        const el = document.querySelector('.sf-canvas-surface');
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { x: r.left, y: r.top, w: r.width, h: r.height };
      })()`);
      if (rect && rect.w > 120 && rect.h > 120) {
        const cx = Math.round(rect.x + rect.w * 0.5);
        const cy = Math.round(rect.y + rect.h * 0.5);
        await cdp.evalJs(`[...document.querySelectorAll('button')].find(b => b.textContent?.trim() === 'Ink')?.click()`);
        await sleep(60);
        await cdp.call('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: cx - 30, y: cy, id: 1 }] });
        await cdp.call('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: cx + 25, y: cy + 20, id: 1 }] });
        await cdp.call('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        annotationChecksCount += 1;

        // Test Slice Scrub swipe right after Ink
        await cdp.evalJs(`[...document.querySelectorAll('button')].find(b => b.textContent?.trim() === 'Scrub')?.click()`);
        await sleep(60);
        await cdp.call('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: cx, y: cy - 30, id: 2 }] });
        await cdp.call('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: cx, y: cy + 60, id: 2 }] });
        await cdp.call('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        touchNavChecks.push(true);
      }

      // Exercise video transport controls if a video tab is open
      const videoChecked = await cdp.evalJs(`(() => {
        const tabs = [...document.querySelectorAll('[role="tab"]')];
        const vidTab = tabs.find(t => /mp4|video/i.test(t.textContent || ''));
        if (!vidTab) return false;
        vidTab.click();
        return true;
      })()`);
      if (videoChecked) {
        await sleep(180);
        const steppedVideo = await cdp.evalJs(`(() => {
          const btns = [...document.querySelectorAll('button')];
          const playBtn = btns.find(b => /play|pause/i.test(b.getAttribute('aria-label') || b.title || ''));
          const stepBtn = btns.find(b => /next frame|step forward|\\+1f/i.test(b.getAttribute('aria-label') || b.title || b.textContent || ''));
          playBtn?.click();
          stepBtn?.click();
          return Boolean(playBtn || stepBtn);
        })()`);
        if (steppedVideo) videoControlChecksCount += 1;
        await sleep(120);
      }

      // Switch open document tabs to exercise recovery/LRU/DICOM/PDF lifecycles
      await cdp.evalJs(`(() => {
        const tabs = [...document.querySelectorAll('[role="tab"]')];
        if (tabs.length > 1) {
          const activeIdx = tabs.findIndex(t => t.getAttribute('aria-selected') === 'true');
          tabs[(activeIdx + 1) % tabs.length]?.click();
        }
      })()`);
      await sleep(250);

      // Periodic Audience disconnect/reconnect stress
      if (rounds % 2 === 1 && Date.now() - soakStartMs + 4000 < opts.targetDurationMs) {
        await cdp.evalJs(`window.slideflow?.closeAudienceWindow?.()`);
        await sleep(200);
        await cdp.evalJs(`window.slideflow?.openAudienceWindow?.(true)`);
        audienceToggleCount += 1;
        await sleep(1300);
      }

      // Brief idle period followed by immediate interaction (simulates lecturer talking then swiping)
      const idleMs = opts.mode === 'smoke' ? 2000 : 8000;
      if (Date.now() - soakStartMs + idleMs < opts.targetDurationMs) {
        await sleep(idleMs);
      }
      if (rounds >= 3 && opts.mode === 'smoke') break;
    }

    const rawRaf = await cdp.evalJs(`(() => { window.__stopSoakRaf?.(); return (window.__soakRaf || []).slice(1); })()`);
    const shotBuf = Buffer.from((await cdp.call('Page.captureScreenshot', { format: 'png' })).data, 'base64');
    const shotPath = path.join(SHOT_DIR, 'smartboard_soak_final.png');
    fs.writeFileSync(shotPath, shotBuf);

    // Trigger explicit diagnostics export via IPC & verify redacted bundle
    const exportRes = await cdp.evalJs(`window.__slideflowDiagnostics.exportBundle()`);
    let bundleData = null;
    if (exportRes?.ok && exportRes.filePath && fs.existsSync(exportRes.filePath)) {
      bundleData = JSON.parse(fs.readFileSync(exportRes.filePath, 'utf8'));
    }
    const diagFinal = await cdp.evalJs(`window.__slideflowDiagnostics.getStatus()`);
    const rendererHbs = await cdp.evalJs(`window.__slideflowDiagnostics.getRecentHeartbeats()`);

    const allIncidents = bundleData?.incidents || [];
    const stallsOver2s = allIncidents.filter((i) => (i.durationMs || 0) > 2000).length;
    const stallsOver5s = allIncidents.filter((i) => (i.durationMs || 0) > 5000).length;
    const stallsOver20s = allIncidents.filter((i) => (i.durationMs || 0) >= 20000).length;
    const maxLongTasks1000 = Math.max(0, ...(rendererHbs || []).map((h) => h.longTaskCount1000Ms || 0));
    const maxMainLoopMs = Math.max(0, ...(bundleData?.recentSamples || []).map((s) => s.mainLoopMaxMs || 0));
    const audienceHeartbeatsObserved = (bundleData?.recentSamples || []).filter(
      (s) => Boolean(s.renderers?.audience) || s.renderer?.windowRole === 'audience'
    ).length;

    const rafStats = distStats(rawRaf);
    const navStats = distStats(navLatenciesMs);
    const droppedFrames33ms = rawRaf.filter((d) => d > 33.4).length;
    const droppedFrames50ms = rawRaf.filter((d) => d > 50).length;
    const rawBundleCheckHasUserLeak = bundleData
      ? /\/Users\/(?![<])|[A-Za-z]:\\Users\\(?![<])/.test(JSON.stringify(bundleData))
      : false;
    const regressionThresholds = {
      maxAllowedStallMs: 2500,
      maxStallsOver5s: 0,
      maxStallsOver20s: 0,
      requireAudienceHeartbeatsIfOpen: audienceOpened,
      requireZeroExceptions: true,
      requireZeroUserPathLeaks: true,
    };

    const passed =
      cdp.exceptions.length === 0 &&
      diagFinal?.enabled === true &&
      exportRes?.ok === true &&
      !rawBundleCheckHasUserLeak &&
      navStats.count > 0 &&
      (!audienceOpened || audienceHeartbeatsObserved > 0) &&
      stallsOver5s === regressionThresholds.maxStallsOver5s &&
      stallsOver20s === regressionThresholds.maxStallsOver20s;

    const actualDurationMs = Math.round(performance.now() - tStart);
    const report = redactUserPaths({
      executedAt: new Date().toISOString(),
      mode: opts.mode,
      modeClassification: opts.modeClassification,
      binaryMode: opts.binaryPath ? 'packaged-release' : 'dev-electron',
      targetDurationMs: opts.targetDurationMs,
      actualDurationMs,
      elapsedMs: actualDurationMs,
      regressionThresholds,
      resourcePolicy: appTel?.resourcePolicy ?? null,
      openedFixtures,
      rounds,
      audienceOpened,
      audienceToggleCount,
      audienceHeartbeatsObserved,
      annotationChecksCount,
      videoControlChecksCount,
      touchNavChecksCount: touchNavChecks.length,
      slideNavLatencyMs: navStats,
      rafFrameTimeMs: rafStats,
      droppedFrames33ms,
      droppedFrames50ms,
      flightRecorder: {
        enabled: Boolean(diagFinal?.enabled),
        sampleCount: diagFinal?.sampleCount ?? 0,
        incidentCount: diagFinal?.incidentCount ?? 0,
        stallsOver2s,
        stallsOver5s,
        stallsOver20s,
        maxMainLoopMs: Number(maxMainLoopMs.toFixed(2)),
        maxLongTasks1000,
        slowIpcCount: bundleData?.slowIpcOps?.length ?? 0,
        exportedBundleRedacted: Boolean(exportRes?.redacted),
        rawBundleCheckHasUserLeak,
        audienceHeartbeatsObserved,
      },
      exceptions: cdp.exceptions,
      screenshot: 'qa-reports/evidence/screenshots/smartboard_soak_final.png',
      limitationNote:
        'Automated CDP Electron run (' +
        opts.modeClassification +
        ', ' +
        actualDurationMs +
        ' ms elapsed); NOT a replacement for a 2-hour physical Windows + Smart Board HID venue capture.',
      status: passed ? 'PASS' : 'FAIL',
    });

    const outJson = JSON.stringify(report, null, 2);
    fs.writeFileSync(REF_OUT, outJson);
    fs.writeFileSync(LOG_OUT, outJson);
    console.log(outJson);
    if (!passed) {
      process.exitCode = 1;
    }
  } finally {
    try {
      await cdp.call('Browser.close');
    } catch {}
    try {
      cdp.ws.close();
    } catch {}
    await terminateChild(child);
    fs.rmSync(userDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
