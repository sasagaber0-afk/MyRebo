const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');

const APP_ROOT = path.resolve(__dirname, '../..');
const QA_WORKSPACE = process.env.SLIDEFLOW_QA_WORKSPACE || path.join(os.homedir(), 'Downloads', 'SlideFlow_QA_Workspace');
const DATASETS = path.join(QA_WORKSPACE, 'datasets');
const SHOT_DIR = path.join(APP_ROOT, 'qa-reports/evidence/screenshots');
const LOG_DIR = path.join(APP_ROOT, 'qa-reports/evidence/logs');

function parseArgs() {
  const modeArg = process.argv.find((a) => a.startsWith('--mode='));
  const mode = modeArg ? modeArg.split('=')[1] : 'gpu';
  if (mode !== 'gpu' && mode !== 'software') {
    throw new Error(`Invalid --mode=${mode}. Expected gpu or software.`);
  }
  return { mode };
}

function resolveElectronBinary() {
  return require(path.join(APP_ROOT, 'node_modules/electron'));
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

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function fetchTargets(port) {
  const res = await fetch(`http://127.0.0.1:${port}/json/list`);
  if (!res.ok) return [];
  return res.json();
}

function distStats(arr) {
  if (!arr || arr.length === 0) return { count: 0, minMs: 0, p50Ms: 0, p95Ms: 0, maxMs: 0, meanMs: 0 };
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

function measureProcessTreeMemory(rootPid) {
  if (!rootPid) return null;
  try {
    const res = spawnSync('ps', ['-axo', 'pid=,ppid=,rss=,comm='], { encoding: 'utf8' });
    if (res.status !== 0) return null;
    const rows = res.stdout
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
      .map((line) => {
        const m = /^(\d+)\s+(\d+)\s+(\d+)\s+(.+)$/.exec(line);
        if (!m) return null;
        return { pid: Number(m[1]), ppid: Number(m[2]), rssKb: Number(m[3]), comm: m[4] };
      })
      .filter(Boolean);

    const treePids = new Set([rootPid]);
    let changed = true;
    while (changed) {
      changed = false;
      for (const r of rows) {
        if (treePids.has(r.ppid) && !treePids.has(r.pid)) {
          treePids.add(r.pid);
          changed = true;
        }
      }
    }
    const procs = rows.filter((r) => treePids.has(r.pid));
    const totalRssKb = procs.reduce((s, p) => s + p.rssKb, 0);
    return {
      processCount: procs.length,
      totalRssMb: Number((totalRssKb / 1024).toFixed(2)),
      processes: procs.map((p) => ({
        pid: p.pid,
        rssMb: Number((p.rssKb / 1024).toFixed(2)),
        comm: path.basename(p.comm),
      })),
    };
  } catch {
    return null;
  }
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

async function launchElectronSession(launchArg, userDataDir, mode, keepUserDir = false) {
  const electronBin = resolveElectronBinary();
  const port = await getFreePort();
  const baseFlags = [
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${userDataDir}`,
    '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding',
    '--disable-backgrounding-occluded-windows',
  ];
  const modeFlags = mode === 'software' ? ['--disable-gpu', '--no-sandbox'] : [];
  const launchFlags = [...baseFlags, ...modeFlags];
  const args = launchArg ? [...launchFlags, APP_ROOT, launchArg] : [...launchFlags, APP_ROOT];

  const tSpawn = performance.now();
  const child = spawn(electronBin, args, {
    cwd: APP_ROOT,
    env: { ...process.env, SLIDEFLOW_CI_SMOKE: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (d) => (stdout += d.toString()));
  child.stderr.on('data', (d) => (stderr += d.toString()));

  let targets = [];
  for (let i = 0; i < 100; i++) {
    await sleep(150);
    try {
      const list = await fetchTargets(port);
      if (Array.isArray(list) && list.some((t) => t.type === 'page' && t.url.includes('index.html'))) {
        targets = list;
        break;
      }
    } catch {}
  }

  const pageTarget = targets.find((t) => t.type === 'page' && t.url.includes('index.html') && !t.url.includes('#audience'));
  if (!pageTarget) {
    await terminateChild(child);
    if (!keepUserDir) fs.rmSync(userDataDir, { recursive: true, force: true });
    throw new Error(`No Electron page target appeared (${mode}). stderr=${stderr}`);
  }

  const connectCdp = async (wsUrl) => {
    const ws = new WebSocket(wsUrl);
    await new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve, { once: true });
      ws.addEventListener('error', reject, { once: true });
    });
    let reqId = 1;
    const exceptions = [];
    const consoleErrors = [];
    const call = (method, params = {}) =>
      new Promise((resolve, reject) => {
        const id = reqId++;
        const timer = setTimeout(() => {
          ws.removeEventListener('message', onMsg);
          const ctxHint = method === 'Runtime.evaluate' ? ` (${String(params.expression || '').replace(/\s+/g, ' ').slice(0, 70)})` : '';
          reject(new Error(`CDP timeout after 25s for ${method}${ctxHint}`));
        }, 25000);
        const onMsg = (ev) => {
          const data = JSON.parse(ev.data.toString());
          if (data.method === 'Runtime.exceptionThrown') {
            exceptions.push(data.params?.exceptionDetails?.text || data.params?.exceptionDetails?.exception?.description || 'Runtime exception');
          } else if (data.method === 'Runtime.consoleAPICalled' && (data.params?.type === 'error' || data.params?.type === 'warning')) {
            const msg = (data.params.args || []).map((a) => a.value ?? a.description ?? '').join(' ');
            if (!msg.includes('Electron Security Warning')) {
              consoleErrors.push({ type: data.params.type, msg });
            }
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
    const shot = async (name) => {
      const res = await call('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(path.join(SHOT_DIR, name), Buffer.from(res.data, 'base64'));
      return `qa-reports/evidence/screenshots/${name}`;
    };
    return { ws, call, evalJs, shot, exceptions, consoleErrors };
  };

  const cdp = await connectCdp(pageTarget.webSocketDebuggerUrl);

  await cdp.evalJs(`(async () => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    for (let i = 0; i < 120; i++) {
      if (document.readyState === 'complete' && (document.getElementById('root')?.childElementCount ?? 0) > 0 && Boolean(window.slideflow?.platform)) {
        return true;
      }
      await sleep(100);
    }
    return false;
  })()`);
  const tUsableMs = Math.round(performance.now() - tSpawn);

  const sendSecondInstance = (targetPath) => {
    const sArgs = [`--user-data-dir=${userDataDir}`, ...modeFlags, APP_ROOT, targetPath];
    spawnSync(electronBin, sArgs, {
      cwd: APP_ROOT,
      env: { ...process.env, SLIDEFLOW_CI_SMOKE: '1' },
      stdio: 'ignore',
      timeout: 8000,
    });
  };

  const close = async () => {
    try { cdp.call('Browser.close').catch(() => {}); } catch {}
    await sleep(80);
    try { cdp.ws.close(); } catch {}
    await terminateChild(child);
    if (!keepUserDir) {
      fs.rmSync(userDataDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 120 });
    }
    return { stdout, stderr, exceptions: cdp.exceptions, consoleErrors: cdp.consoleErrors };
  };

  return {
    port,
    pid: child.pid,
    mode,
    launchFlags: modeFlags,
    userDataDir,
    tUsableMs,
    cdp,
    connectCdp,
    sendSecondInstance,
    close,
  };
}

const INSPECT_STAGE_CANVAS_JS = `(() => {
  const canvases = [...document.querySelectorAll('canvas')].filter((c) => {
    if (c.closest('aside')) return false;
    const r = c.getBoundingClientRect();
    return c.width >= 150 && c.height >= 150 && r.width >= 150 && r.height >= 150;
  });
  let nonBlankCanvases = 0;
  let maxUniqueLumas = 0;
  let signature = '';
  let rect = null;
  let bestArea = -1;
  for (const c of canvases) {
    const ctx = c.getContext('2d');
    if (!ctx) continue;
    const x0 = Math.max(0, Math.floor(c.width * 0.15));
    const y0 = Math.max(0, Math.floor(c.height * 0.15));
    const sw = Math.max(20, Math.min(c.width - x0, Math.floor(c.width * 0.7)));
    const sh = Math.max(20, Math.min(c.height - y0, Math.floor(c.height * 0.7)));
    const data = ctx.getImageData(x0, y0, sw, sh).data;
    const lumas = new Set();
    let sampleSum = 0;
    const step = Math.max(4, Math.floor(data.length / 4 / 800) * 4);
    for (let i = 0; i + 3 < data.length; i += step) {
      if (data[i + 3] > 0) {
        const l = Math.round(0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]);
        lumas.add(l);
        sampleSum = (sampleSum + l * ((i % 97) + 1)) % 1000000007;
      }
    }
    if (lumas.size > maxUniqueLumas) maxUniqueLumas = lumas.size;
    if (lumas.size > 4) {
      nonBlankCanvases += 1;
      signature += sampleSum + ':';
      const r = c.getBoundingClientRect();
      const area = r.width * r.height;
      if (area > bestArea) {
        bestArea = area;
        rect = { x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) };
      }
    }
  }
  return { totalLargeCanvases: canvases.length, nonBlankCanvases, maxUniqueLumas, signature, rect };
})()`;

async function waitForTelemetry(cdp, predExpr, timeoutMs = 20000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const val = await cdp.evalJs(`(() => {
      const t = window.__slideflowReadTelemetry?.();
      if (!t) return { ready: false, t: null };
      const ready = (${predExpr})(t);
      return { ready: Boolean(ready), t };
    })()`);
    if (val?.ready) return val.t;
    await sleep(100);
  }
  const last = await cdp.evalJs(`window.__slideflowReadTelemetry?.()`);
  throw new Error(`Timed out waiting for telemetry (${predExpr}). Last=${JSON.stringify(last)}`);
}

async function waitForStageCanvasNonBlank(cdp, timeoutMs = 8000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const info = await cdp.evalJs(INSPECT_STAGE_CANVAS_JS);
    if (info.nonBlankCanvases > 0 && info.maxUniqueLumas > 4) {
      return info;
    }
    await sleep(60);
  }
  return cdp.evalJs(INSPECT_STAGE_CANVAS_JS);
}

async function jumpToSlideAndMeasure(cdp, targetIdx) {
  return cdp.evalJs(`(async () => {
    const t0 = performance.now();
    const inp = document.querySelector('input[aria-label="Current slide number"]');
    if (!inp) return { ok: false, ms: 0 };
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(inp, String(${targetIdx + 1}));
    inp.dispatchEvent(new Event('change', { bubbles: true }));
    const deadline = performance.now() + 8000;
    while (performance.now() < deadline) {
      await new Promise((r) => {
        const tm = setTimeout(r, 32);
        requestAnimationFrame(() => { clearTimeout(tm); r(); });
      });
      const t = window.__slideflowReadTelemetry?.();
      const doc = t?.openDocs?.find((d) => d.id === t.activeDocId);
      if (doc && doc.activeSlideIndex === ${targetIdx}) {
        const canvases = [...document.querySelectorAll('canvas')].filter((c) => {
          if (c.closest('aside')) return false;
          const r = c.getBoundingClientRect();
          return c.width >= 150 && c.height >= 150 && r.width >= 150 && r.height >= 150;
        });
        for (const c of canvases) {
          const ctx = c.getContext('2d');
          if (!ctx) continue;
          const x0 = Math.max(0, Math.floor(c.width * 0.15));
          const y0 = Math.max(0, Math.floor(c.height * 0.15));
          const sw = Math.max(20, Math.min(c.width - x0, Math.floor(c.width * 0.7)));
          const sh = Math.max(20, Math.min(c.height - y0, Math.floor(c.height * 0.7)));
          const d = ctx.getImageData(x0, y0, sw, sh).data;
          const lumas = new Set();
          const step = Math.max(4, Math.floor(d.length / 4 / 800) * 4);
          for (let i = 0; i + 3 < d.length; i += step) {
            if (d[i + 3] > 0) lumas.add(Math.round(0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]));
          }
          if (lumas.size > 4) {
            return { ok: true, ms: Number((performance.now() - t0).toFixed(2)), uniqueLumas: lumas.size };
          }
        }
      }
    }
    return { ok: false, ms: Number((performance.now() - t0).toFixed(2)) };
  })()`);
}

async function openAndVerifyAudience(sess, expectedFiles, expectedSlices, expectedDocId, takeShotName = null) {
  const { cdp } = sess;
  const tOpen0 = performance.now();
  await cdp.evalJs(`(() => {
    const btns = [...document.querySelectorAll('button')];
    const pres = btns.find((b) => b.textContent?.trim() === 'Presenter');
    pres?.click();
  })()`);
  await sleep(250);
  await cdp.evalJs(`(() => {
    const moreBtn = [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'More');
    moreBtn?.click();
  })()`);
  await sleep(150);
  await cdp.evalJs(`(() => {
    const winAud = [...document.querySelectorAll('button[role="menuitem"]')].find((b) => (b.textContent || '').includes('Windowed Audience'));
    winAud?.click();
  })()`);

  let audTarget = null;
  for (let i = 0; i < 40; i++) {
    await sleep(150);
    const list = await fetchTargets(sess.port);
    audTarget = list.find((t) => t.type === 'page' && t.url.includes('#audience'));
    if (audTarget) break;
  }
  if (!audTarget) {
    throw new Error('Audience window target did not open');
  }
  const audCdp = await sess.connectCdp(audTarget.webSocketDebuggerUrl);
  try {
    let audReadyState = null;
    for (let i = 0; i < 80; i++) {
      audReadyState = await audCdp.evalJs(`(() => {
        const root = document.querySelector('[data-audience-root="1"]');
        const tel = window.__slideflowReadTelemetry?.();
        if (!root || !tel) return null;
        return {
          docId: root.getAttribute('data-audience-doc-id'),
          phase: root.getAttribute('data-audience-dicom-phase'),
          verifiedFiles: Number(root.getAttribute('data-audience-verified-files') || 0),
          expectedFiles: Number(root.getAttribute('data-audience-expected-files') || 0),
          activeReady: root.getAttribute('data-audience-active-ready') === '1',
          slideCount: Number(root.getAttribute('data-audience-slide-count') || 0),
          slideIndex: Number(root.getAttribute('data-audience-slide-index') || 0),
          tel,
        };
      })()`);
      if (
        audReadyState &&
        audReadyState.phase === 'ready' &&
        audReadyState.activeReady &&
        audReadyState.verifiedFiles === expectedFiles &&
        audReadyState.slideCount === expectedSlices
      ) {
        break;
      }
      await sleep(100);
    }
    const syncLatencyMs = Number((performance.now() - tOpen0).toFixed(2));
    const audFirstCanvas = await waitForStageCanvasNonBlank(audCdp, 8000);

    // Switch Studio back to Reading mode so BottomBar's slide input is mounted while Audience stays open
    await cdp.call('Page.bringToFront').catch(() => {});
    await cdp.evalJs(`[...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Reading')?.click()`);
    await sleep(250);

    // Check middle and last slices in Audience window while Studio drives navigation
    const midIdx = Math.floor((expectedSlices - 1) / 2);
    const lastIdx = expectedSlices - 1;
    await jumpToSlideAndMeasure(cdp, midIdx);
    await sleep(300);
    await audCdp.call('Page.bringToFront').catch(() => {});
    const audMidSlide = await audCdp.evalJs(`Number(document.querySelector('[data-audience-root="1"]')?.getAttribute('data-audience-slide-index') || -1)`);
    const audMidCanvas = await waitForStageCanvasNonBlank(audCdp, 8000);

    await cdp.call('Page.bringToFront').catch(() => {});
    await jumpToSlideAndMeasure(cdp, lastIdx);
    await sleep(300);
    await audCdp.call('Page.bringToFront').catch(() => {});
    const audLastSlide = await audCdp.evalJs(`Number(document.querySelector('[data-audience-root="1"]')?.getAttribute('data-audience-slide-index') || -1)`);
    const audLastCanvas = await waitForStageCanvasNonBlank(audCdp, 8000);

    // Test W/L preset sync to Audience
    await cdp.call('Page.bringToFront').catch(() => {});
    await cdp.evalJs(`[...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Lung')?.click()`);
    await sleep(250);
    await audCdp.call('Page.bringToFront').catch(() => {});
    const audAfterWlText = await audCdp.evalJs(`document.body.innerText || ''`);
    const audAfterWlCanvas = await waitForStageCanvasNonBlank(audCdp, 5000);

    let screenshot = null;
    if (takeShotName) {
      screenshot = await audCdp.shot(takeShotName);
    }
    await cdp.call('Page.bringToFront').catch(() => {});
    const audWorker = await audCdp.evalJs(`window.__slideflowReadTelemetry?.()?.worker`);
    const audStore = await audCdp.evalJs(`window.__slideflowReadTelemetry?.()?.store`);

    return {
      ok:
        audReadyState?.phase === 'ready' &&
        audReadyState?.verifiedFiles === expectedFiles &&
        audReadyState?.slideCount === expectedSlices &&
        audFirstCanvas.nonBlankCanvases > 0 &&
        audMidSlide === midIdx &&
        audMidCanvas.nonBlankCanvases > 0 &&
        audLastSlide === lastIdx &&
        audLastCanvas.nonBlankCanvases > 0,
      syncLatencyMs,
      expectedDocId,
      audDocId: audReadyState?.docId,
      phase: audReadyState?.phase,
      verifiedFiles: audReadyState?.verifiedFiles,
      expectedFiles: audReadyState?.expectedFiles,
      slideCount: audReadyState?.slideCount,
      audMidSlide,
      audLastSlide,
      wlSyncedSignatureChanged: audAfterWlCanvas.signature !== audLastCanvas.signature || audAfterWlText.includes('W:'),
      audWorker,
      audStore,
      audExceptions: audCdp.exceptions.length,
      audCdp,
      screenshot,
    };
  } catch (err) {
    try { audCdp.ws.close(); } catch {}
    throw err;
  }
}

async function runClinicalStudyWorkflow(opts) {
  const {
    id,
    name,
    studyDir,
    expectedSlides,
    expectedFiles,
    expectMprCompatible,
    mode,
    testMultiStudySwitchDir = null,
    testMultiStudyExpectedSlides = 0,
    shots = {},
  } = opts;

  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), `sf-qa-${id}-${mode}-`));
  const sess = await launchElectronSession(studyDir, userDataDir, mode, false);
  const { cdp } = sess;
  const assertions = [];
  const assertCheck = (stepName, pass, detail = {}) => {
    console.log(`[UI ${mode} ${id}] ${stepName}: ${pass ? 'PASS' : 'FAIL'}`);
    assertions.push({ step: stepName, status: pass ? 'PASS' : 'FAIL', ...detail });
  };

  console.log(`[UI ${mode} ${id}] Launching session...`);

  try {
    // Wait until full DICOM series finished loading
    const tOpen0 = performance.now();
    const loadedTel = await waitForTelemetry(
      cdp,
      `(t) => t.openDocs.some((d) => d.id === t.activeDocId && d.sourceFormat === 'dicom' && d.slideCount === ${expectedSlides})`,
      30000
    );
    const openMs = Number((performance.now() - tOpen0).toFixed(2));
    const gpuInfo = await cdp.evalJs(`(() => {
      const c = document.createElement('canvas');
      const gl = c.getContext('webgl2') || c.getContext('webgl');
      const ext = gl?.getExtension('WEBGL_debug_renderer_info');
      return {
        glVendor: ext && gl ? gl.getParameter(ext.UNMASKED_VENDOR_WEBGL) : gl?.getParameter(gl.VENDOR) ?? null,
        glRenderer: ext && gl ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl?.getParameter(gl.RENDERER) ?? null,
      };
    })()`);

    assertCheck('1_open_full_series', loadedTel.store.indexedSliceCount === expectedSlides, {
      openMs,
      slideCount: expectedSlides,
      worker: loadedTel.worker,
      store: loadedTel.store,
    });

    // Ensure if evicted during large >256 MiB initial load, slice 0 restores cleanly!
    const firstCanvas = await waitForStageCanvasNonBlank(cdp, 10000);
    assertCheck('2_first_slice_render', firstCanvas.nonBlankCanvases > 0, firstCanvas);
    if (shots.main2d) {
      await cdp.shot(shots.main2d);
    }

    // Step 3: Navigate middle and last slices
    const midIdx = Math.floor((expectedSlides - 1) / 2);
    const lastIdx = expectedSlides - 1;
    const midJump = await jumpToSlideAndMeasure(cdp, midIdx);
    const lastJump = await jumpToSlideAndMeasure(cdp, lastIdx);
    const backFirstJump = await jumpToSlideAndMeasure(cdp, 0);
    assertCheck('3_first_mid_last_navigation', midJump.ok && lastJump.ok && backFirstJump.ok, {
      midJump,
      lastJump,
      backFirstJump,
    });

    // Step 4 & 5: Keyboard scrub latency + rAF frame times + Wheel + CDP Touch Emulation
    const scrubLatencies = [];
    const rafDeltas = [];
    await cdp.evalJs(`(() => {
      window.__qaRafSamples = [];
      let last = performance.now();
      let active = true;
      window.__qaStopRaf = () => { active = false; };
      const tick = (now) => {
        window.__qaRafSamples.push(Number((now - last).toFixed(2)));
        last = now;
        if (active) requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    })()`);

    const scrubStepCount = Math.min(20, Math.max(6, expectedSlides - 1));
    for (let i = 0; i < scrubStepCount; i++) {
      const key = i < scrubStepCount / 2 ? 'ArrowRight' : 'ArrowLeft';
      const beforeIdx = await cdp.evalJs(`window.__slideflowReadTelemetry?.()?.openDocs?.find(d => d.id === window.__slideflowReadTelemetry().activeDocId)?.activeSlideIndex`);
      const t0 = performance.now();
      await cdp.call('Input.dispatchKeyEvent', { type: 'keyDown', key, code: key, windowsVirtualKeyCode: key === 'ArrowRight' ? 39 : 37 });
      await cdp.call('Input.dispatchKeyEvent', { type: 'keyUp', key, code: key, windowsVirtualKeyCode: key === 'ArrowRight' ? 39 : 37 });
      await cdp.evalJs(`(async () => {
        const start = performance.now();
        while (performance.now() - start < 2000) {
          await new Promise((r) => requestAnimationFrame(r));
          const t = window.__slideflowReadTelemetry?.();
          const d = t?.openDocs?.find((x) => x.id === t.activeDocId);
          if (d && d.activeSlideIndex !== ${beforeIdx}) return true;
        }
        return false;
      })()`);
      scrubLatencies.push(performance.now() - t0);
    }

    const rawRaf = await cdp.evalJs(`(() => { window.__qaStopRaf?.(); return (window.__qaRafSamples || []).slice(1); })()`);
    rafDeltas.push(...rawRaf);
    const scrubStats = distStats(scrubLatencies);
    const rafStats = distStats(rafDeltas);
    const droppedFrames33ms = rafDeltas.filter((d) => d > 33.4).length;
    const droppedFrames50ms = rafDeltas.filter((d) => d > 50).length;
    const isEvictionStudy = expectedSlides >= 500 || (loadedTel.store?.evictionCount || 0) > 0;
    const scrubThresholdMs = mode === 'software' ? 250 : isEvictionStudy ? 120 : 80;
    assertCheck('4_fast_keyboard_scrub_and_raf', scrubStats.count > 0 && scrubStats.p95Ms < scrubThresholdMs, {
      scrubThresholdMs,
      isEvictionStudy,
      scrubLatencyMs: scrubStats,
      rafFrameTimeMs: rafStats,
      droppedFrames33ms,
      droppedFrames50ms,
    });

    // Touch emulation test + mouse wheel test
    let touchScrubOk = false;
    let wheelOk = false;
    if (firstCanvas.rect) {
      const cx = Math.round(firstCanvas.rect.x + firstCanvas.rect.width * 0.5);
      const cy = Math.round(firstCanvas.rect.y + firstCanvas.rect.height * 0.5);
      // Mouse wheel with Alt (Cine Scroll)
      const beforeWheel = await cdp.evalJs(`window.__slideflowReadTelemetry?.()?.openDocs?.find(d => d.id === window.__slideflowReadTelemetry().activeDocId)?.activeSlideIndex`);
      await cdp.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: cx, y: cy });
      await sleep(120);
      await cdp.call('Input.dispatchMouseEvent', { type: 'mouseWheel', x: cx, y: cy, deltaX: 0, deltaY: 120, modifiers: 1 }); // Alt=1
      await sleep(180);
      const afterWheel = await cdp.evalJs(`window.__slideflowReadTelemetry?.()?.openDocs?.find(d => d.id === window.__slideflowReadTelemetry().activeDocId)?.activeSlideIndex`);
      wheelOk = afterWheel !== beforeWheel;

      // Smart Board Touch Scrub via CDP Input.dispatchTouchEvent
      await cdp.evalJs(`[...document.querySelectorAll('button')].find(b => b.textContent?.trim() === 'Smart Board')?.click()`);
      await sleep(300);
      await cdp.evalJs(`[...document.querySelectorAll('button')].find(b => b.textContent?.trim() === 'Scrub')?.click()`);
      await sleep(150);
      const beforeTouch = await cdp.evalJs(`window.__slideflowReadTelemetry?.()?.openDocs?.find(d => d.id === window.__slideflowReadTelemetry().activeDocId)?.activeSlideIndex`);
      await cdp.call('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: cx, y: cy, id: 1 }] });
      for (let step = 1; step <= 4; step++) {
        await cdp.call('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: cx, y: cy + step * 35, id: 1 }] });
        await sleep(30);
      }
      await cdp.call('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await sleep(200);
      const afterTouch = await cdp.evalJs(`window.__slideflowReadTelemetry?.()?.openDocs?.find(d => d.id === window.__slideflowReadTelemetry().activeDocId)?.activeSlideIndex`);
      touchScrubOk = afterTouch !== beforeTouch;

      await cdp.evalJs(`[...document.querySelectorAll('button')].find(b => b.textContent?.trim() === 'Reading')?.click()`);
      await sleep(250);
    }
    assertCheck('5_mouse_wheel_and_cdp_touch_scrub', wheelOk && touchScrubOk, { wheelOk, touchScrubOk });

    // Step 6: Eviction restoration verification for >256 MiB study
    if (expectedSlides >= 512) {
      await jumpToSlideAndMeasure(cdp, 0);
      await waitForStageCanvasNonBlank(cdp, 8000);
      const evictTel = await cdp.evalJs(`window.__slideflowReadTelemetry?.()`);
      assertCheck(
        '6_cache_eviction_and_restoration',
        evictTel.store.evictionCount > 0 && evictTel.store.redecodeCount > 0 && evictTel.store.totalBytes <= evictTel.store.maxBytes,
        { store: evictTel.store }
      );
      if (shots.evictRestored) {
        await cdp.shot(shots.evictRestored);
      }
    }

    // Step 7: W/L Presets, Right-Click Drag W/L & Invert + Pixel Change Check
    const beforeWl = await waitForStageCanvasNonBlank(cdp, 5000);
    await cdp.evalJs(`[...document.querySelectorAll('button')].find(b => b.textContent?.trim() === 'Lung')?.click()`);
    await sleep(200);
    const afterPresetWl = await waitForStageCanvasNonBlank(cdp, 5000);
    if (firstCanvas.rect) {
      const cx = Math.round(firstCanvas.rect.x + firstCanvas.rect.width * 0.5);
      const cy = Math.round(firstCanvas.rect.y + firstCanvas.rect.height * 0.5);
      await cdp.call('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'right', x: cx, y: cy, clickCount: 1 });
      await cdp.call('Input.dispatchMouseEvent', { type: 'mouseMoved', button: 'right', x: cx + 60, y: cy - 30 });
      await cdp.call('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'right', x: cx + 60, y: cy - 30, clickCount: 1 });
      await sleep(150);
    }
    await cdp.evalJs(`[...document.querySelectorAll('button')].find(b => b.textContent?.trim() === 'Invert')?.click()`);
    await sleep(200);
    const afterInvertWl = await waitForStageCanvasNonBlank(cdp, 5000);
    await cdp.evalJs(`[...document.querySelectorAll('button')].find(b => b.textContent?.trim() === 'Invert')?.click()`);
    await sleep(150);
    assertCheck(
      '7_wl_presets_drag_and_invert',
      afterInvertWl.signature !== afterPresetWl.signature && afterInvertWl.nonBlankCanvases > 0,
      { sigBefore: beforeWl.signature, sigPreset: afterPresetWl.signature, sigInvert: afterInvertWl.signature }
    );

    // Step 8: Filmstrip thumbnails non-blank
    const thumbCheck = await cdp.evalJs(`(() => {
      const thumbs = [...document.querySelectorAll('aside canvas')].filter((c) => c.width >= 40 && c.height >= 40);
      let nonBlank = 0;
      for (const c of thumbs.slice(0, 8)) {
        const ctx = c.getContext('2d');
        if (!ctx) continue;
        const d = ctx.getImageData(Math.floor(c.width * 0.25), Math.floor(c.height * 0.25), Math.floor(c.width * 0.5), Math.floor(c.height * 0.5)).data;
        const s = new Set();
        for (let i = 0; i + 3 < d.length; i += 16) if (d[i + 3] > 0) s.add(d[i]);
        if (s.size > 3) nonBlank += 1;
      }
      return { totalThumbCanvases: thumbs.length, sampledNonBlank: nonBlank };
    })()`);
    assertCheck('8_filmstrip_thumbnails', thumbCheck.sampledNonBlank > 0, thumbCheck);

    // Step 9: Bookmarks & Annotations
    const annBookmarkCheck = await cdp.evalJs(`(() => {
      const bmBtn = document.querySelector('button[aria-label="Bookmark slide 1"]');
      bmBtn?.click();
      const penBtn = document.querySelector('button[title*="Smooth Freehand Pen"]');
      penBtn?.click();
      return { bookmarked: Boolean(bmBtn), penSelected: Boolean(penBtn) };
    })()`);
    if (firstCanvas.rect && annBookmarkCheck.penSelected) {
      const sx = Math.round(firstCanvas.rect.x + firstCanvas.rect.width * 0.4);
      const sy = Math.round(firstCanvas.rect.y + firstCanvas.rect.height * 0.4);
      await cdp.call('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', x: sx, y: sy, clickCount: 1 });
      await cdp.call('Input.dispatchMouseEvent', { type: 'mouseMoved', button: 'left', x: sx + 70, y: sy + 40 });
      await cdp.call('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', x: sx + 70, y: sy + 40, clickCount: 1 });
      await sleep(150);
    }
    assertCheck('9_bookmark_and_annotation', annBookmarkCheck.bookmarked && annBookmarkCheck.penSelected, annBookmarkCheck);

    // Step 10–13: 3D MPR & Crosshair & Slabs
    const mprOpenRes = await cdp.evalJs(`(() => {
      const btn = [...document.querySelectorAll('button')].find((b) => (b.textContent || '').includes('MPR 3D') || (b.title || '').includes('Multi-Planar Reconstruction'));
      btn?.click();
      return Boolean(btn);
    })()`);

    let mprLatency = null;
    let slabLatency = null;
    if (expectMprCompatible) {
      const mprReady = await cdp.evalJs(`(async () => {
        const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
        for (let i = 0; i < 100; i++) {
          const txt = document.body.innerText || '';
          const canvases = [...document.querySelectorAll('canvas')].filter((c) => c.width >= 100 && c.height >= 100);
          if (txt.includes('Axial') && txt.includes('Coronal') && txt.includes('Sagittal') && canvases.length >= 3) {
            return canvases.length;
          }
          await sleep(100);
        }
        return 0;
      })()`);

      const planesNonBlank = await cdp.evalJs(`(() => {
        const canvases = [...document.querySelectorAll('canvas')].filter((c) => c.width >= 100 && c.height >= 100);
        return canvases.map((c) => {
          const r = c.getBoundingClientRect();
          const ctx = c.getContext('2d');
          const d = ctx ? ctx.getImageData(Math.floor(c.width * 0.25), Math.floor(c.height * 0.25), Math.floor(c.width * 0.5), Math.floor(c.height * 0.5)).data : [];
          const s = new Set();
          for (let i = 0; i + 3 < d.length; i += Math.max(4, Math.floor(d.length / 4 / 200) * 4)) if (d[i + 3] > 0) s.add(d[i]);
          return { width: c.width, height: c.height, uniqueLumas: s.size, rect: { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) } };
        });
      })()`);
      if (shots.mpr) {
        await cdp.shot(shots.mpr);
      }

      // Crosshair plane update latency
      const planeSamples = [];
      const axRect = planesNonBlank[0]?.rect;
      if (axRect) {
        for (let i = 0; i < 10; i++) {
          const px = Math.round(axRect.x + axRect.w * (0.35 + (i % 5) * 0.06));
          const py = Math.round(axRect.y + axRect.h * (0.4 + (i % 3) * 0.07));
          const t0 = performance.now();
          await cdp.call('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', x: px, y: py, clickCount: 1 });
          await cdp.call('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', x: px, y: py, clickCount: 1 });
          await cdp.evalJs(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))`);
          planeSamples.push(performance.now() - t0);
        }
      }
      mprLatency = distStats(planeSamples);

      // Slab mode switching (slice -> mip -> minip -> avg)
      const slabSamples = [];
      for (const sm of ['MIP', 'MINIP', 'AVG', 'SLICE']) {
        const t0 = performance.now();
        await cdp.evalJs(`[...document.querySelectorAll('button')].find((b) => b.textContent?.trim().toUpperCase() === '${sm}')?.click()`);
        await cdp.evalJs(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))`);
        slabSamples.push(performance.now() - t0);
      }
      slabLatency = distStats(slabSamples);

      const mprTelOpen = await cdp.evalJs(`window.__slideflowReadTelemetry?.()?.mpr`);
      await cdp.evalJs(`[...document.querySelectorAll('button')].find((b) => (b.textContent || '').includes('Back to 2D'))?.click()`);
      await sleep(250);
      const mprTelClosed = await cdp.evalJs(`window.__slideflowReadTelemetry?.()?.mpr`);

      assertCheck(
        '10_mpr_3d_crosshair_slabs_and_release',
        mprOpenRes && mprReady >= 3 && planesNonBlank.filter((p) => p.uniqueLumas > 4).length >= 3 && mprTelClosed?.volumeCount === 0,
        {
          mprReadyCanvases: mprReady,
          planesNonBlank: planesNonBlank.map((p) => ({ w: p.width, h: p.height, uniqueLumas: p.uniqueLumas })),
          mprPlaneUpdateMs: mprLatency,
          mprSlabSwitchMs: slabLatency,
          mprTelOpen,
          mprTelClosed,
        }
      );
    } else {
      await sleep(300);
      const fallbackText = await cdp.evalJs(`document.body.innerText || ''`);
      const fellBackSafely = fallbackText.includes('2D Fallback') || fallbackText.includes('exceeds');
      await cdp.evalJs(`[...document.querySelectorAll('button')].find((b) => (b.textContent || '').includes('Return to 2D'))?.click()`);
      await sleep(150);
      assertCheck('10_mpr_512mib_cap_fallback', mprOpenRes && fellBackSafely, { fellBackSafely });
    }

    // Step 14 & 15: Real Audience Window Synchronization (first, mid, last, W/L, switch study while Audience open)
    const activeDocIdBeforeAud = await cdp.evalJs(`window.__slideflowReadTelemetry?.()?.activeDocId`);
    const audRes = await openAndVerifyAudience(sess, expectedFiles, expectedSlides, activeDocIdBeforeAud, shots.audience);
    assertCheck('11_audience_full_series_sync', audRes.ok, {
      syncLatencyMs: audRes.syncLatencyMs,
      phase: audRes.phase,
      verifiedFiles: audRes.verifiedFiles,
      expectedFiles: audRes.expectedFiles,
      slideCount: audRes.slideCount,
      wlSyncedSignatureChanged: audRes.wlSyncedSignatureChanged,
      audWorker: audRes.audWorker,
      audStore: audRes.audStore,
      audExceptions: audRes.audExceptions,
    });

    // Optional Multi-Study second-instance switch test with Audience OPEN!
    if (testMultiStudySwitchDir) {
      sess.sendSecondInstance(testMultiStudySwitchDir);
      const multiTel = await waitForTelemetry(
        cdp,
        `(t) => t.openDocCount >= 3 && t.openDocs.some((d) => d.id === t.activeDocId && d.slideCount === ${testMultiStudyExpectedSlides})`,
        20000
      );
      const newActiveId = multiTel.activeDocId;
      let switchedAudOk = false;
      for (let i = 0; i < 60; i++) {
        const st = await audRes.audCdp.evalJs(`(() => {
          const r = document.querySelector('[data-audience-root="1"]');
          return {
            docId: r?.getAttribute('data-audience-doc-id'),
            phase: r?.getAttribute('data-audience-dicom-phase'),
            verified: Number(r?.getAttribute('data-audience-verified-files') || 0),
            slides: Number(r?.getAttribute('data-audience-slide-count') || 0),
            ready: r?.getAttribute('data-audience-active-ready') === '1',
          };
        })()`);
        if (st && st.docId === newActiveId && st.phase === 'ready' && st.verified === testMultiStudyExpectedSlides && st.ready) {
          switchedAudOk = true;
          break;
        }
        await sleep(100);
      }
      // Also rapidly switch tabs between new study and previous DICOM study!
      await cdp.evalJs(`(() => {
        const tabs = [...document.querySelectorAll('.sf-doc-tab')];
        if (tabs.length >= 2) tabs[tabs.length - 2].click();
      })()`);
      await sleep(250);
      const rssMulti = measureProcessTreeMemory(sess.pid);
      assertCheck('12_multi_study_switch_and_audience_resync', switchedAudOk, {
        openDocCount: multiTel.openDocCount,
        switchedAudOk,
        rssMulti,
      });
    }

    try { audRes.audCdp.ws.close(); } catch {}
    await cdp.evalJs(`window.slideflow?.closeAudienceWindow?.()`);
    await sleep(300);

    // Step 16: Close all DICOM tabs, measure resource release & OS RSS, and reopen cleanly
    const memPeakBeforeClose = measureProcessTreeMemory(sess.pid);
    await cdp.evalJs(`(async () => {
      for (let k = 0; k < 8; k++) {
        const t = window.__slideflowReadTelemetry?.();
        const dicomDoc = t?.openDocs?.slice().reverse().find((d) => d.sourceFormat === 'dicom');
        if (!dicomDoc) break;
        const closeBtns = [...document.querySelectorAll('.sf-doc-tab button[aria-label^="Close "]')];
        const targetBtn = closeBtns.find((b) => b.getAttribute('aria-label') === 'Close ' + dicomDoc.title) || closeBtns[closeBtns.length - 1];
        if (!targetBtn) break;
        targetBtn.click();
        await new Promise((r) => setTimeout(r, 150));
      }
    })()`);
    await sleep(400);
    const afterCloseTel = await cdp.evalJs(`window.__slideflowReadTelemetry?.()`);
    const memAfterClose = measureProcessTreeMemory(sess.pid);

    assertCheck(
      '13_close_and_release_resources',
      afterCloseTel.store.sliceCount === 0 &&
        afterCloseTel.store.totalBytes === 0 &&
        afterCloseTel.store.rawBytesTotal === 0 &&
        afterCloseTel.mpr.volumeCount === 0 &&
        afterCloseTel.store.sourceDocCount === 0,
      {
        afterCloseStore: afterCloseTel.store,
        afterCloseMpr: afterCloseTel.mpr,
        memPeakBeforeClose,
        memAfterClose,
      }
    );

    // Reopen study cleanly after closing all DICOM tabs, render non-blank, then close again
    sess.sendSecondInstance(studyDir);
    const reopenTel = await waitForTelemetry(
      cdp,
      `(t) => t.openDocs.some((d) => d.id === t.activeDocId && d.sourceFormat === 'dicom' && d.slideCount === ${expectedSlides})`,
      30000
    );
    const reopenCanvas = await waitForStageCanvasNonBlank(cdp, 8000);
    await cdp.evalJs(`(async () => {
      for (let k = 0; k < 5; k++) {
        const t = window.__slideflowReadTelemetry?.();
        const dicomDoc = t?.openDocs?.slice().reverse().find((d) => d.sourceFormat === 'dicom');
        if (!dicomDoc) break;
        const closeBtns = [...document.querySelectorAll('.sf-doc-tab button[aria-label^="Close "]')];
        const targetBtn = closeBtns.find((b) => b.getAttribute('aria-label') === 'Close ' + dicomDoc.title) || closeBtns[closeBtns.length - 1];
        if (!targetBtn) break;
        targetBtn.click();
        await new Promise((r) => setTimeout(r, 150));
      }
    })()`);
    await sleep(300);
    const afterReopenCloseTel = await cdp.evalJs(`window.__slideflowReadTelemetry?.()`);
    const memAfterReopenClose = measureProcessTreeMemory(sess.pid);
    const reopenDoc = reopenTel.openDocs.find((d) => d.id === reopenTel.activeDocId);
    assertCheck(
      '14_reopen_after_close',
      Boolean(reopenDoc && reopenDoc.slideCount === expectedSlides && reopenCanvas.nonBlankCanvases > 0 && afterReopenCloseTel.store.sliceCount === 0),
      {
        reopenSlideCount: reopenDoc?.slideCount || 0,
        reopenNonBlankCanvases: reopenCanvas.nonBlankCanvases,
        afterReopenCloseStore: afterReopenCloseTel.store,
        memAfterReopenClose,
      }
    );

    const logs = await sess.close();
    const overallPass = assertions.every((a) => a.status === 'PASS') && logs.exceptions.length === 0;
    const workflowResult = {
      id,
      name,
      mode,
      launchFlags: mode === 'software' ? ['--disable-gpu', '--no-sandbox'] : ['(default GPU enabled)'],
      gpuInfo,
      startupMs: sess.tUsableMs,
      expectedSlides,
      expectedFiles,
      openMs,
      scrubThresholdMs,
      scrubLatencyMs: scrubStats,
      rafFrameTimeMs: rafStats,
      droppedFrames33ms,
      droppedFrames50ms,
      finalWorkerStats: afterReopenCloseTel.worker,
      mprPlaneUpdateMs: mprLatency,
      mprSlabSwitchMs: slabLatency,
      audienceSyncMs: audRes.syncLatencyMs,
      memPeakBeforeClose,
      memAfterClose,
      memAfterReopenClose,
      status: overallPass ? 'PASS' : 'FAIL',
      assertions,
      screenshots: Object.values(shots),
      exceptions: logs.exceptions,
      consoleErrors: logs.consoleErrors,
    };
    fs.writeFileSync(path.join(LOG_DIR, `${mode}_${id}.log.json`), JSON.stringify(workflowResult, null, 2));
    return workflowResult;
  } catch (err) {
    const logs = await sess.close().catch(() => ({ exceptions: [], consoleErrors: [] }));
    const errRes = {
      id,
      name,
      mode,
      status: 'FAIL',
      error: err instanceof Error ? err.message : String(err),
      assertions,
      exceptions: logs.exceptions,
      consoleErrors: logs.consoleErrors,
    };
    fs.writeFileSync(path.join(LOG_DIR, `${mode}_${id}.log.json`), JSON.stringify(errRes, null, 2));
    return errRes;
  }
}

async function runStartupAndShowcase(mode) {
  const showcasePath = path.join(APP_ROOT, 'samples/SlideFlow_Showcase.pptx');
  const coldTimes = [];
  for (let i = 0; i < 3; i++) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `sf-cold-${mode}-${i}-`));
    const sess = await launchElectronSession(showcasePath, tmp, mode, false);
    coldTimes.push(sess.tUsableMs);
    await sess.close();
  }
  const warmDir = fs.mkdtempSync(path.join(os.tmpdir(), `sf-warm-${mode}-`));
  const warmTimes = [];
  for (let i = 0; i < 4; i++) {
    const sess = await launchElectronSession(showcasePath, warmDir, mode, true);
    if (i > 0) warmTimes.push(sess.tUsableMs);
    await sess.close();
  }
  fs.rmSync(warmDir, { recursive: true, force: true });

  const showcaseLog = { id: 'UI-STARTUP', mode, coldMs: distStats(coldTimes), warmMs: distStats(warmTimes) };
  fs.writeFileSync(path.join(LOG_DIR, `${mode}_startup.log.json`), JSON.stringify(showcaseLog, null, 2));

  if (mode === 'gpu') {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-showcase-gpu-'));
    const sess = await launchElectronSession(showcasePath, dir, mode, false);
    const { cdp } = sess;
    await sleep(500);
    const loadedShowcase = await cdp.evalJs(`(document.body.innerText || '').includes('SlideFlow')`);
    await cdp.shot('gpu_01_pptx_showcase.png');
    await cdp.evalJs(`document.querySelector('button[title="Settings"]')?.click()`);
    await sleep(250);
    const hasUpdater = await cdp.evalJs(`Boolean([...document.querySelectorAll('button')].find(b => (b.textContent || '').includes('Updates')))`);
    await cdp.evalJs(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
    const logs = await sess.close();
    fs.writeFileSync(
      path.join(LOG_DIR, 'gpu_showcase_ui.log.json'),
      JSON.stringify({ id: 'UI-SHOWCASE', mode, loadedShowcase, hasUpdater, exceptions: logs.exceptions, consoleErrors: logs.consoleErrors }, null, 2)
    );
  }
  return showcaseLog;
}

async function runRejectTests(mode) {
  const cases = [
    {
      id: 'UI-REJECT-J2K',
      name: 'Unsupported JPEG 2000 Fail-Closed Notice',
      file: path.join(DATASETS, 'uavila_dicom_test_files/files/nema-ct1_j2ki.dcm'),
      expectText: 'compatibility notice',
      shot: 'gpu_reject_j2k.png',
    },
    {
      id: 'UI-REJECT-TRUNC',
      name: 'Truncated DICOM Fail-Closed Notice',
      file: path.join(DATASETS, 'synthetic_adversarial/malformed_security/truncated_pixel_data.dcm'),
      expectText: 'Truncated',
      shot: 'gpu_reject_truncated.png',
    },
  ];
  const out = [];
  for (const tc of cases) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), `sf-${tc.id}-`));
    const sess = await launchElectronSession(tc.file, dir, mode, false);
    await sleep(800);
    const info = await sess.cdp.evalJs(`(() => {
      const txt = document.body.innerText || '';
      return { hasExpectedText: txt.toLowerCase().includes(${JSON.stringify(tc.expectText.toLowerCase())}), snippet: txt.slice(-400) };
    })()`);
    const shot = await sess.cdp.shot(tc.shot);
    const logs = await sess.close();
    const res = {
      id: tc.id,
      name: tc.name,
      mode,
      status: info.hasExpectedText && logs.exceptions.length === 0 ? 'PASS' : 'FAIL',
      info,
      screenshot: shot,
      exceptions: logs.exceptions,
    };
    fs.writeFileSync(path.join(LOG_DIR, `${mode}_${tc.id}.log.json`), JSON.stringify(res, null, 2));
    out.push(res);
  }
  return out;
}

async function main() {
  const { mode } = parseArgs();
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  fs.mkdirSync(LOG_DIR, { recursive: true });

  console.log(`=== SlideFlow Electron UI Qualification (--mode=${mode}) ===`);
  const startup = await runStartupAndShowcase(mode);
  const workflows = [];

  // 1. Full 267-slice 512x512 TCIA CT + Multi-study tab switch with 48 MR + MPR + Audience
  workflows.push(
    await runClinicalStudyWorkflow({
      id: 'UI-TCIA-CT-267',
      name: 'Real Public TCIA 267-Slice 512x512 CT Full UI + MPR + Multi-Study Switch + Audience',
      studyDir: path.join(DATASETS, 'tcia/tcia_sts_ct_large_267'),
      expectedSlides: 267,
      expectedFiles: 267,
      expectMprCompatible: true,
      mode,
      testMultiStudySwitchDir: path.join(DATASETS, 'tcia/tcia_sts_mr_axial_48'),
      testMultiStudyExpectedSlides: 48,
      shots: mode === 'gpu'
        ? {
            main2d: 'gpu_ct267_2d.png',
            mpr: 'gpu_ct267_mpr_slabs.png',
            audience: 'gpu_ct267_audience.png',
          }
        : {},
    })
  );

  // 2. Full 540-slice 512x512 CT (Eviction >256 MiB + Audience >180 MiB + MPR >512 MiB cap fallback)
  workflows.push(
    await runClinicalStudyWorkflow({
      id: 'UI-SYNTH-CT-540-EVICTION',
      name: '540-Slice 512x512 CT (Cache Eviction/Restore + >180 MiB Audience Sync + 512 MiB MPR Cap)',
      studyDir: path.join(DATASETS, 'synthetic_adversarial/large_ct_540_eviction'),
      expectedSlides: 540,
      expectedFiles: 540,
      expectMprCompatible: false,
      mode,
      shots: mode === 'gpu'
        ? {
            evictRestored: 'gpu_ct540_evicted_restored.png',
            audience: 'gpu_ct540_audience_540slices.png',
          }
        : {},
    })
  );

  if (mode === 'gpu') {
    // 3. Full 48-slice 512x512 TCIA Axial MR + MPR + Audience
    workflows.push(
      await runClinicalStudyWorkflow({
        id: 'UI-TCIA-MR-AXIAL-48',
        name: 'Real Public TCIA 48-Slice 512x512 Axial MR Full UI + MPR + Audience',
        studyDir: path.join(DATASETS, 'tcia/tcia_sts_mr_axial_48'),
        expectedSlides: 48,
        expectedFiles: 48,
        expectMprCompatible: true,
        mode,
        shots: {
          main2d: 'gpu_mr48_2d.png',
          mpr: 'gpu_mr48_mpr.png',
          audience: 'gpu_mr48_audience.png',
        },
      })
    );

    // 4. Full 24-slice 256x256 TCIA Coronal MR + MPR + Audience
    workflows.push(
      await runClinicalStudyWorkflow({
        id: 'UI-TCIA-MR-CORONAL-24',
        name: 'Real Public TCIA 24-Slice 256x256 Coronal MR Full UI + MPR + Audience',
        studyDir: path.join(DATASETS, 'tcia/tcia_prostate_mr_coronal_24'),
        expectedSlides: 24,
        expectedFiles: 24,
        expectMprCompatible: true,
        mode,
        shots: {
          main2d: 'gpu_mr24_coronal_2d.png',
          mpr: 'gpu_mr24_coronal_mpr.png',
        },
      })
    );

    // 5. Full 65-slice 512x512 TCIA LIDC CT (smaller-volume MPR) + Audience
    workflows.push(
      await runClinicalStudyWorkflow({
        id: 'UI-TCIA-CT-LIDC-65',
        name: 'Real Public TCIA 65-Slice 512x512 LIDC CT Full UI + MPR + Audience',
        studyDir: path.join(DATASETS, 'tcia/tcia_lidc_ct_small_65'),
        expectedSlides: 65,
        expectedFiles: 65,
        expectMprCompatible: true,
        mode,
        shots: {
          main2d: 'gpu_ct65_lidc_2d.png',
          mpr: 'gpu_ct65_lidc_mpr.png',
        },
      })
    );

    // 6. Fail-closed rejections in real UI
    workflows.push(...(await runRejectTests(mode)));
  }

  const outPath = path.join(QA_WORKSPACE, `reference/ui_${mode}_results.json`);
  const summary = {
    executedAt: new Date().toISOString(),
    mode,
    launchFlags: mode === 'software' ? ['--disable-gpu', '--no-sandbox'] : ['(native GPU acceleration enabled)'],
    environment: {
      platform: os.platform(),
      arch: os.arch(),
      release: os.release(),
      cpuModel: os.cpus()[0]?.model,
      cpuCores: os.cpus().length,
      totalRamGb: Number((os.totalmem() / (1024 ** 3)).toFixed(2)),
    },
    startup,
    workflows,
  };
  fs.writeFileSync(outPath, JSON.stringify(summary, null, 2));
  console.log(`=== UI QA (${mode}) COMPLETE ===`);
  for (const w of workflows) {
    console.log(` - [${w.status}] ${w.id}: ${w.name}`);
  }
  if (workflows.some((w) => w.status !== 'PASS')) {
    process.exit(1);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
