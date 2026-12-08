const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');

const APP_ROOT = path.resolve(__dirname, '../..');
const QA_WORKSPACE =
  process.env.SLIDEFLOW_QA_WORKSPACE || path.join(os.homedir(), 'Downloads', 'SlideFlow_QA_Workspace');
const DATASETS = path.join(QA_WORKSPACE, 'datasets');
const OUT_PATH = path.join(QA_WORKSPACE, 'reference/rss_investigation.json');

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

function measureProcessTreeMemory(rootPid) {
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
  const byRole = { mainMb: 0, rendererMb: 0, gpuMb: 0, utilityMb: 0, otherMb: 0 };
  for (const p of procs) {
    const mb = p.rssKb / 1024;
    const base = path.basename(p.comm);
    if (p.pid === rootPid) byRole.mainMb += mb;
    else if (base.includes('Renderer')) byRole.rendererMb += mb;
    else if (base.includes('GPU')) byRole.gpuMb += mb;
    else if (base.includes('Helper')) byRole.utilityMb += mb;
    else byRole.otherMb += mb;
  }
  const totalRssMb = procs.reduce((s, p) => s + p.rssKb / 1024, 0);
  return {
    processCount: procs.length,
    totalRssMb: Number(totalRssMb.toFixed(2)),
    mainMb: Number(byRole.mainMb.toFixed(2)),
    rendererMb: Number(byRole.rendererMb.toFixed(2)),
    gpuMb: Number(byRole.gpuMb.toFixed(2)),
    utilityMb: Number(byRole.utilityMb.toFixed(2)),
  };
}

async function fetchTargets(port) {
  const res = await fetch(`http://127.0.0.1:${port}/json/list`);
  if (!res.ok) return [];
  return res.json();
}

async function main() {
  const electronBin = require(path.join(APP_ROOT, 'node_modules/electron'));
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-rss-invest-'));
  const port = await getFreePort();
  const sampleDeck = path.join(APP_ROOT, 'samples/SlideFlow_Showcase.pptx');

  const child = spawn(
    electronBin,
    [`--remote-debugging-port=${port}`, `--user-data-dir=${userDataDir}`, APP_ROOT, sampleDeck],
    {
      cwd: APP_ROOT,
      env: { ...process.env, SLIDEFLOW_CI_SMOKE: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
    }
  );

  let ws = null;
  try {
    let pageTarget = null;
    for (let i = 0; i < 80; i++) {
      await sleep(150);
      try {
        const list = await fetchTargets(port);
        pageTarget = list.find((t) => t.type === 'page' && t.url.includes('index.html') && !t.url.includes('#audience'));
        if (pageTarget) break;
      } catch {}
    }
    if (!pageTarget) throw new Error('Main Electron target did not appear');

    ws = new WebSocket(pageTarget.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve, { once: true });
      ws.addEventListener('error', reject, { once: true });
    });

    let reqId = 1;
    const call = (method, params = {}) =>
      new Promise((resolve, reject) => {
        const id = reqId++;
        const timer = setTimeout(() => {
          ws.removeEventListener('message', onMsg);
          reject(new Error(`CDP timeout: ${method}`));
        }, 25000);
        const onMsg = (ev) => {
          const data = JSON.parse(ev.data.toString());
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
    await call('HeapProfiler.enable');

    const evalJs = async (expression) => {
      const r = await call('Runtime.evaluate', { returnByValue: true, awaitPromise: true, expression });
      if (r.exceptionDetails) {
        throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
      }
      return r.result?.value;
    };

    await evalJs(`(async () => {
      while (document.readyState !== 'complete' || !(document.getElementById('root')?.childElementCount > 0) || !window.__slideflowReadTelemetry) {
        await new Promise((r) => setTimeout(r, 80));
      }
    })()`);
    await sleep(300);

    const snapshot = async (label) => {
      await sleep(150);
      const targets = await fetchTargets(port);
      const workerTargets = targets.filter((t) => t.type === 'worker').length;
      const heapUsage = await call('Runtime.getHeapUsage');
      const domCounters = await call('Memory.getDOMCounters');
      const tel = await evalJs(`window.__slideflowReadTelemetry?.()`);
      const osMem = measureProcessTreeMemory(child.pid);
      return {
        label,
        osMem,
        workerTargets,
        rendererV8HeapUsedMb: Number((heapUsage.usedSize / (1024 * 1024)).toFixed(2)),
        rendererV8HeapTotalMb: Number((heapUsage.totalSize / (1024 * 1024)).toFixed(2)),
        domDocuments: domCounters.documents,
        domNodes: domCounters.nodes,
        jsEventListeners: domCounters.jsEventListeners,
        store: tel?.store,
        worker: tel?.worker,
        mpr: tel?.mpr,
        openDocCount: tel?.openDocCount,
      };
    };

    const forceElectronGc = async () => {
      await call('HeapProfiler.collectGarbage');
      await sleep(150);
      await call('HeapProfiler.collectGarbage');
      await sleep(250);
    };

    await forceElectronGc();
    const baseline = await snapshot('baseline_idle');

    const openStudyViaSecondInstance = async (studyDir, expectedSlides) => {
      spawnSync(
        electronBin,
        [`--user-data-dir=${userDataDir}`, APP_ROOT, studyDir],
        { cwd: APP_ROOT, env: { ...process.env, SLIDEFLOW_CI_SMOKE: '1' }, stdio: 'ignore', timeout: 8000 }
      );
      for (let i = 0; i < 150; i++) {
        const ok = await evalJs(`(() => {
          const t = window.__slideflowReadTelemetry?.();
          return Boolean(t?.openDocs?.some((d) => d.id === t.activeDocId && d.sourceFormat === 'dicom' && d.slideCount === ${expectedSlides}));
        })()`);
        if (ok) break;
        await sleep(100);
      }
      await sleep(200);
    };

    const scrub20Slices = async () => {
      for (let s = 0; s < 20; s++) {
        const key = s < 10 ? 'ArrowRight' : 'ArrowLeft';
        await call('Input.dispatchKeyEvent', { type: 'keyDown', key, code: key, windowsVirtualKeyCode: key === 'ArrowRight' ? 39 : 37 });
        await call('Input.dispatchKeyEvent', { type: 'keyUp', key, code: key, windowsVirtualKeyCode: key === 'ArrowRight' ? 39 : 37 });
        await sleep(45);
      }
      await sleep(200);
    };

    const closeAllDicomTabs = async () => {
      await evalJs(`(async () => {
        for (let k = 0; k < 6; k++) {
          const t = window.__slideflowReadTelemetry?.();
          const dicomDoc = t?.openDocs?.slice().reverse().find((d) => d.sourceFormat === 'dicom');
          if (!dicomDoc) break;
          const btns = [...document.querySelectorAll('.sf-doc-tab button[aria-label^="Close "]')];
          const btn = btns.find((b) => b.getAttribute('aria-label') === 'Close ' + dicomDoc.title) || btns[btns.length - 1];
          if (!btn) break;
          btn.click();
          await new Promise((r) => setTimeout(r, 150));
        }
      })()`);
      await sleep(300);
    };

    // 6 cycles on TCIA 267 CT (Open -> Scrub 20 -> MPR open/close -> Close -> GC)
    const ct267Dir = path.join(DATASETS, 'tcia/tcia_sts_ct_large_267');
    const ct267Cycles = [];
    for (let c = 1; c <= 6; c++) {
      await openStudyViaSecondInstance(ct267Dir, 267);
      await scrub20Slices();
      const loadedSnap = await snapshot(`ct267_c${c}_loaded`);

      // Open & close MPR
      await evalJs(`[...document.querySelectorAll('button')].find((b) => (b.textContent || '').includes('MPR 3D'))?.click()`);
      for (let i = 0; i < 80; i++) {
        const ready = await evalJs(`(window.__slideflowReadTelemetry?.()?.mpr?.volumeCount || 0) > 0`);
        if (ready) break;
        await sleep(100);
      }
      const mprOpenSnap = await snapshot(`ct267_c${c}_mpr_open`);
      await evalJs(`[...document.querySelectorAll('button')].find((b) => (b.textContent || '').includes('Back to 2D'))?.click()`);
      await sleep(250);

      await closeAllDicomTabs();
      const closedPreGc = await snapshot(`ct267_c${c}_closed_pre_gc`);
      await forceElectronGc();
      const closedPostGc = await snapshot(`ct267_c${c}_closed_post_gc`);
      ct267Cycles.push({ cycle: c, loadedSnap, mprOpenSnap, closedPreGc, closedPostGc });
      console.log(
        `[RSS CT267 c=${c}] openRss=${loadedSnap.osMem.totalRssMb}MB mprRss=${mprOpenSnap.osMem.totalRssMb}MB closedPostGcRss=${closedPostGc.osMem.totalRssMb}MB rendererRss=${closedPostGc.osMem.rendererMb}MB gpuRss=${closedPostGc.osMem.gpuMb}MB v8Used=${closedPostGc.rendererV8HeapUsedMb}MB nodes=${closedPostGc.domNodes} listeners=${closedPostGc.jsEventListeners} slices=${closedPostGc.store.sliceCount}`
      );
    }

    // 3 cycles on 540-slice eviction CT (>256 MiB)
    const ct540Dir = path.join(DATASETS, 'synthetic_adversarial/large_ct_540_eviction');
    const ct540Cycles = [];
    for (let c = 1; c <= 3; c++) {
      await openStudyViaSecondInstance(ct540Dir, 540);
      await scrub20Slices();
      const loadedSnap = await snapshot(`ct540_c${c}_loaded`);
      await closeAllDicomTabs();
      await forceElectronGc();
      const closedPostGc = await snapshot(`ct540_c${c}_closed_post_gc`);
      ct540Cycles.push({ cycle: c, loadedSnap, closedPostGc });
      console.log(
        `[RSS CT540 c=${c}] openRss=${loadedSnap.osMem.totalRssMb}MB closedPostGcRss=${closedPostGc.osMem.totalRssMb}MB v8Used=${closedPostGc.rendererV8HeapUsedMb}MB nodes=${closedPostGc.domNodes} listeners=${closedPostGc.jsEventListeners} slices=${closedPostGc.store.sliceCount}`
      );
    }

    const firstClose = ct267Cycles[0].closedPostGc;
    const lastClose = ct267Cycles[ct267Cycles.length - 1].closedPostGc;
    const diagnosis = {
      v8HeapDeltaAcross6CyclesMb: Number((lastClose.rendererV8HeapUsedMb - firstClose.rendererV8HeapUsedMb).toFixed(2)),
      domNodeDeltaAcross6Cycles: lastClose.domNodes - firstClose.domNodes,
      jsEventListenerDeltaAcross6Cycles: lastClose.jsEventListeners - firstClose.jsEventListeners,
      osTotalRssDeltaAcross6CyclesMb: Number((lastClose.osMem.totalRssMb - firstClose.osMem.totalRssMb).toFixed(2)),
      rendererRssDeltaAcross6CyclesMb: Number((lastClose.osMem.rendererMb - firstClose.osMem.rendererMb).toFixed(2)),
      gpuRssDeltaAcross6CyclesMb: Number((lastClose.osMem.gpuMb - firstClose.osMem.gpuMb).toFixed(2)),
      finalStoreAfterClose: lastClose.store,
      finalMprAfterClose: lastClose.mpr,
      finalWorkerTargets: lastClose.workerTargets,
    };

    const report = {
      executedAt: new Date().toISOString(),
      baseline,
      ct267Cycles,
      ct540Cycles,
      diagnosis,
    };
    fs.writeFileSync(OUT_PATH, JSON.stringify(report, null, 2));
    console.log('=== RSS DIAGNOSIS ===', JSON.stringify(diagnosis, null, 2));
  } finally {
    try { ws?.close(); } catch {}
    try { child.kill('SIGKILL'); } catch {}
    await sleep(300);
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
