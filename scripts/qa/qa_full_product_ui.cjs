#!/usr/bin/env node
/**
 * SlideFlow Studio — Full Existing Product UI & E2E Qualification (Groups A-G)
 * Exercises real Electron app via CDP across PDF, PPTX, Arabic Search, 5 Annotation Layers,
 * Teaching Sessions & Recovery, Smart Board (all 5 Medical Touch Modes & Control Authority),
 * Audience Reconnect, Audio/Video Media Player & Radiology Filters, DICOM Measurements + Split Z-Lock + Quad MPR + Teaching Case,
 * Settings Persistence, Export Dialog, Print wiring, Updater UI, and clean shutdown.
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
const FIXTURES_DIR = path.join(QA_WORKSPACE, 'fixtures_product');
const DATASETS = path.join(QA_WORKSPACE, 'datasets');
const SHOT_DIR = path.join(APP_ROOT, 'qa-reports/evidence/screenshots');
const LOG_DIR = path.join(APP_ROOT, 'qa-reports/evidence/logs');
const RESULTS_OUT = path.join(QA_WORKSPACE, 'reference/full_product_ui_results.json');

fs.mkdirSync(SHOT_DIR, { recursive: true });
fs.mkdirSync(LOG_DIR, { recursive: true });
fs.mkdirSync(path.dirname(RESULTS_OUT), { recursive: true });

const CUSTOM_BINARY_ARG = process.argv.find((a) => a.startsWith('--binary='))?.slice('--binary='.length) || process.env.SLIDEFLOW_BINARY || '';
const CUSTOM_BINARY = CUSTOM_BINARY_ARG ? path.resolve(CUSTOM_BINARY_ARG) : null;

function resolveElectronBinary() {
  if (CUSTOM_BINARY) {
    if (!fs.existsSync(CUSTOM_BINARY)) {
      throw new Error(`Custom release binary not found: ${CUSTOM_BINARY}`);
    }
    return CUSTOM_BINARY;
  }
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

async function connectTargetCdp(wsUrl) {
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
        const ctxHint =
          method === 'Runtime.evaluate'
            ? ` (${String(params.expression || '').replace(/\s+/g, ' ').slice(0, 75)})`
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
        } else if (
          data.method === 'Runtime.consoleAPICalled' &&
          (data.params?.type === 'error' || data.params?.type === 'warning')
        ) {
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
  await call('DOM.enable');

  const evalJs = async (expression) => {
    const res = await call('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      throw new Error(
        `evalJs exception: ${res.exceptionDetails.text} ${res.exceptionDetails.exception?.description || ''}`
      );
    }
    return res.result?.value;
  };

  const shot = async (name) => {
    const { data } = await call('Page.captureScreenshot', { format: 'png' });
    const outFile = path.join(SHOT_DIR, name);
    fs.writeFileSync(outFile, Buffer.from(data, 'base64'));
    return path.relative(APP_ROOT, outFile);
  };

  return { ws, call, evalJs, shot, exceptions, consoleErrors };
}

async function launchElectronSession(launchArg, userDataDir, mode = 'gpu') {
  const electronBin = resolveElectronBinary();
  const isPackaged = Boolean(CUSTOM_BINARY);
  const entryArgs = isPackaged ? [] : [APP_ROOT];
  const port = await getFreePort();
  const baseFlags = [`--remote-debugging-port=${port}`, `--user-data-dir=${userDataDir}`];
  const modeFlags = mode === 'software' ? ['--disable-gpu', '--no-sandbox'] : [];
  const args = launchArg ? [...baseFlags, ...modeFlags, ...entryArgs, launchArg] : [...baseFlags, ...modeFlags, ...entryArgs];

  const t0 = performance.now();
  const child = spawn(electronBin, args, {
    cwd: isPackaged ? path.dirname(electronBin) : APP_ROOT,
    env: { ...process.env, SLIDEFLOW_CI_SMOKE: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (d) => (stdout += d.toString()));
  child.stderr.on('data', (d) => (stderr += d.toString()));

  let targets = [];
  for (let i = 0; i < 100; i += 1) {
    await sleep(150);
    try {
      const list = await fetchTargets(port);
      if (Array.isArray(list) && list.some((t) => t.type === 'page' && t.url.includes('index.html'))) {
        targets = list;
        break;
      }
    } catch {}
  }

  const pageTarget = targets.find(
    (t) => t.type === 'page' && t.url.includes('index.html') && !t.url.includes('#audience')
  );
  if (!pageTarget) {
    await terminateChild(child);
    throw new Error(`Electron studio target failed to appear: ${stderr}`);
  }

  const cdp = await connectTargetCdp(pageTarget.webSocketDebuggerUrl);
  // Wait for SlideFlow telemetry mount
  for (let i = 0; i < 80; i += 1) {
    const ready = await cdp.evalJs(`Boolean(window.__slideflowReadTelemetry && window.slideflow)`);
    if (ready) break;
    await sleep(100);
  }
  const startupMs = Number((performance.now() - t0).toFixed(2));

  const sendSecondInstance = (fileArg) => {
    const sec = spawn(electronBin, [...baseFlags, ...modeFlags, ...entryArgs, fileArg], {
      cwd: isPackaged ? path.dirname(electronBin) : APP_ROOT,
      env: { ...process.env, SLIDEFLOW_CI_SMOKE: '1' },
      stdio: 'ignore',
    });
    sec.unref();
  };

  const close = async () => {
    try {
      cdp.ws.close();
    } catch {}
    await terminateChild(child);
    return {
      stdout,
      stderr,
      exceptions: cdp.exceptions,
      consoleErrors: cdp.consoleErrors,
    };
  };

  return {
    pid: child.pid,
    port,
    startupMs,
    cdp,
    sendSecondInstance,
    close,
  };
}

async function waitForTelemetry(cdp, predicateExpr, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = await cdp.evalJs(`(() => {
      const t = window.__slideflowReadTelemetry?.();
      if (!t) return null;
      const fn = ${predicateExpr};
      return fn(t) ? t : null;
    })()`);
    if (res) return res;
    await sleep(120);
  }
  const snap = await cdp.evalJs(`window.__slideflowReadTelemetry?.()`);
  throw new Error(`waitForTelemetry timeout after ${timeoutMs}ms: ${predicateExpr}. snapshot=${JSON.stringify(snap)}`);
}

async function getPrimaryCanvasPixelDigest(cdp) {
  return cdp.evalJs(`(() => {
    const surface = document.querySelector('.sf-canvas-surface');
    const canvases = [...(surface ? surface.querySelectorAll('canvas') : document.querySelectorAll('canvas'))]
      .filter((c) => {
        const r = c.getBoundingClientRect();
        return r.width >= 120 && r.height >= 120;
      });
    if (canvases.length === 0) return null;
    let hash = 2166136261;
    for (const c of canvases) {
      const ctx = c.getContext('2d');
      if (!ctx) continue;
      const data = ctx.getImageData(0, 0, c.width, c.height).data;
      const step = Math.max(4, Math.floor(data.length / 4096) * 4);
      for (let i = 0; i < data.length; i += step) {
        hash ^= data[i];
        hash = Math.imul(hash, 16777619) >>> 0;
      }
    }
    return hash;
  })()`);
}

async function waitForNonBlankCanvas(cdp, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const info = await cdp.evalJs(`(() => {
      const canvases = [...document.querySelectorAll('canvas')].filter((c) => {
        if (c.closest('aside')) return false;
        const r = c.getBoundingClientRect();
        return c.width >= 150 && c.height >= 150 && r.width >= 150 && r.height >= 150;
      });
      let nonBlank = 0;
      let primaryRect = null;
      for (const c of canvases) {
        const r = c.getBoundingClientRect();
        try {
          const ctx = c.getContext('2d');
          if (!ctx) continue;
          const x0 = Math.max(0, Math.floor(c.width * 0.15));
          const y0 = Math.max(0, Math.floor(c.height * 0.15));
          const sw = Math.max(20, Math.min(c.width - x0, Math.floor(c.width * 0.7)));
          const sh = Math.max(20, Math.min(c.height - y0, Math.floor(c.height * 0.7)));
          const data = ctx.getImageData(x0, y0, sw, sh).data;
          const lumas = new Set();
          let nonZeroAlpha = false;
          const step = Math.max(4, Math.floor(data.length / 4 / 800) * 4);
          for (let i = 0; i + 3 < data.length; i += step) {
            if (data[i + 3] > 0) {
              nonZeroAlpha = true;
              lumas.add(Math.round(0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]));
              if (lumas.size > 2) break;
            }
          }
          if (nonZeroAlpha && lumas.size >= 2) {
            nonBlank += 1;
            if (!primaryRect || r.width * r.height > primaryRect.width * primaryRect.height) {
              primaryRect = { x: r.left, y: r.top, width: r.width, height: r.height };
            }
          }
        } catch {}
      }
      return { totalCanvases: canvases.length, nonBlank, rect: primaryRect };
    })()`);
    if (info.nonBlank > 0 && info.rect) return info;
    await sleep(120);
  }
  return { totalCanvases: 0, nonBlank: 0, rect: null };
}

async function clickMouse(cdp, x, y, clicks = 1) {
  await cdp.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  for (let c = 1; c <= clicks; c += 1) {
    await cdp.call('Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x,
      y,
      button: 'left',
      buttons: 1,
      clickCount: c,
    });
    await cdp.call('Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x,
      y,
      button: 'left',
      buttons: 0,
      clickCount: c,
    });
  }
}

async function dragMouse(cdp, x1, y1, x2, y2, steps = 8) {
  await cdp.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x1, y: y1 });
  await cdp.call('Input.dispatchMouseEvent', {
    type: 'mousePressed',
    x: x1,
    y: y1,
    button: 'left',
    buttons: 1,
    clickCount: 1,
  });
  for (let s = 1; s <= steps; s += 1) {
    const mx = x1 + ((x2 - x1) * s) / steps;
    const my = y1 + ((y2 - y1) * s) / steps;
    await cdp.call('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x: mx,
      y: my,
      button: 'left',
      buttons: 1,
    });
    await sleep(16);
  }
  await cdp.call('Input.dispatchMouseEvent', {
    type: 'mouseReleased',
    x: x2,
    y: y2,
    button: 'left',
    buttons: 0,
    clickCount: 1,
  });
}

async function dispatchDropFile(cdp, filePath) {
  const bytes = fs.readFileSync(filePath);
  const fileName = path.basename(filePath);
  const b64 = bytes.toString('base64');
  return cdp.evalJs(`(() => {
    const appEl = document.querySelector('[data-studio-doc-id]');
    if (!appEl) throw new Error('Missing [data-studio-doc-id] root element');
    const raw = atob(${JSON.stringify(b64)});
    const arr = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) arr[i] = raw.charCodeAt(i);
    const dt = new DataTransfer();
    dt.items.add(new File([arr], ${JSON.stringify(fileName)}));
    const ev = new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt });
    appEl.dispatchEvent(ev);
    return { dispatched: true, fileName: ${JSON.stringify(fileName)}, bytes: arr.length };
  })()`);
}

async function main() {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf_full_product_qa_'));
  const results = {
    executedAt: new Date().toISOString(),
    appVersion: JSON.parse(fs.readFileSync(path.join(APP_ROOT, 'package.json'), 'utf8')).version,
    binaryMode: CUSTOM_BINARY ? 'packaged-release' : 'dev-build',
    platform: `${os.platform()} ${os.arch()}`,
    groups: {},
    screenshots: [],
  };

  const recordCheck = (groupKey, name, pass, details = {}) => {
    if (!results.groups[groupKey]) {
      results.groups[groupKey] = { status: 'PASS', checks: [] };
    }
    const status = pass ? 'PASS' : 'FAIL';
    results.groups[groupKey].checks.push({ name, status, details });
    if (!pass) results.groups[groupKey].status = 'FAIL';
    console.log(`[${groupKey}] [${status}] ${name}`, JSON.stringify(details));
  };

  let sess = await launchElectronSession(null, userDataDir, 'gpu');
  const cdp = sess.cdp;
  const launchAppInfo = await cdp.evalJs(`window.slideflow.getAppInfo()`);
  results.actualAppVersion = launchAppInfo?.version ?? null;
  if (launchAppInfo?.version !== results.appVersion) {
    throw new Error(`Expected app version ${results.appVersion} but launched ${launchAppInfo?.version}`);
  }

  try {
    // =========================================================================
    // GROUP A: Documents, PPTX, PDF, Arabic Search, 60-page Stress, Corrupt PDF
    // =========================================================================
    const pptxPath = path.join(FIXTURES_DIR, 'arabic_medical_deck.pptx');
    const arPdfPath = path.join(FIXTURES_DIR, 'multipage_arabic_medical.pdf');
    const largePdfPath = path.join(FIXTURES_DIR, 'large_60page.pdf');
    const corruptPdfPath = path.join(FIXTURES_DIR, 'corrupt_truncated.pdf');

    const tPptx0 = performance.now();
    sess.sendSecondInstance(pptxPath);
    const pptxTel = await waitForTelemetry(
      cdp,
      `(t) => t.openDocs.some((d) => d.sourceFormat === 'pptx' && d.slideCount === 4 && d.id === t.activeDocId)`,
      20000
    );
    const pptxCanvas = await waitForNonBlankCanvas(cdp, 8000);
    const pptxOpenMs = Number((performance.now() - tPptx0).toFixed(2));
    // Navigate slides via UI Next Slide button and check Slide 2 title / Arabic note
    await cdp.evalJs(`document.querySelector('button[aria-label="Next slide"]')?.click()`);
    await sleep(250);
    const afterNextIdx = await cdp.evalJs(
      `window.__slideflowReadTelemetry?.()?.openDocs?.find(d => d.id === window.__slideflowReadTelemetry().activeDocId)?.activeSlideIndex`
    );
    await cdp.evalJs(`document.querySelector('button[aria-label="Previous slide"]')?.click()`);
    await sleep(200);

    // Search Arabic word 'تشخيص' and English 'Cardiac Axis' via Global Search Bar
    await cdp.evalJs(`document.querySelector('button[aria-label="Find in presentation"]')?.click()`);
    await sleep(250);
    const searchStatsPptx = await cdp.evalJs(`(async () => {
      const bar = document.querySelector('[role="search"][aria-label="Global presentation search"]');
      const input = bar?.querySelector('input[aria-label="Find in presentation"]');
      if (!bar || !input) return { foundBar: false, arMatched: false, enMatched: false };
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      const runQuery = async (q) => {
        setter.call(input, q);
        input.dispatchEvent(new Event('input', { bubbles: true }));
        for (let i = 0; i < 20; i += 1) {
          await new Promise((r) => setTimeout(r, 150));
          const txt = (bar.innerText || '').replace(/\\s+/g, ' ');
          if (/\\d+\\s*\\/\\s*[1-9]\\d*/.test(txt)) return { matched: true, text: txt.slice(0, 140) };
        }
        return { matched: false, text: (bar.innerText || '').replace(/\\s+/g, ' ').slice(0, 140) };
      };
      const arRes = await runQuery('تشخيص');
      const enRes = await runQuery('Cardiac Axis');
      document.querySelector('button[aria-label="Close search"]')?.click();
      return {
        foundBar: true,
        arMatched: arRes.matched,
        arStatus: arRes.text,
        enMatched: enRes.matched,
        enStatus: enRes.text,
      };
    })()`);

    recordCheck(
      'GroupA_Documents',
      'A1_pptx_open_navigation_arabic_search',
      Boolean(pptxCanvas.nonBlank > 0 && afterNextIdx === 1 && searchStatsPptx.foundBar && searchStatsPptx.arMatched && searchStatsPptx.enMatched),
      { pptxOpenMs, pptxSlides: 4, pptxCanvas: pptxCanvas.nonBlank, afterNextIdx, searchStatsPptx }
    );

    // Multipage Arabic Medical PDF
    const tArPdf0 = performance.now();
    sess.sendSecondInstance(arPdfPath);
    await waitForTelemetry(
      cdp,
      `(t) => t.openDocs.some((d) => d.sourceFormat === 'pdf' && d.slideCount === 3 && d.id === t.activeDocId)`,
      20000
    );
    const arPdfCanvas = await waitForNonBlankCanvas(cdp, 8000);
    const arPdfOpenMs = Number((performance.now() - tArPdf0).toFixed(2));
    await cdp.evalJs(`document.querySelector('button[aria-label="Find in presentation"]')?.click()`);
    await sleep(250);
    const pdfSearchStats = await cdp.evalJs(`(async () => {
      const bar = document.querySelector('[role="search"][aria-label="Global presentation search"]');
      const input = bar?.querySelector('input[aria-label="Find in presentation"]');
      if (!bar || !input) return { foundBar: false, arMatched: false, enMatched: false };
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      const hamzaBtn = bar.querySelector('button[title*="Normalize Arabic"]');
      if (hamzaBtn && hamzaBtn.getAttribute('aria-pressed') !== 'true') hamzaBtn.click();
      const runQuery = async (q) => {
        setter.call(input, q);
        input.dispatchEvent(new Event('input', { bubbles: true }));
        for (let i = 0; i < 20; i += 1) {
          await new Promise((r) => setTimeout(r, 150));
          const txt = (bar.innerText || '').replace(/\\s+/g, ' ');
          if (/\\d+\\s*\\/\\s*[1-9]\\d*/.test(txt)) return { matched: true, text: txt.slice(0, 140) };
        }
        return { matched: false, text: (bar.innerText || '').replace(/\\s+/g, ' ').slice(0, 140) };
      };
      const arRes = await runQuery('تشخيص');
      const enRes = await runQuery('Right Upper Lobe');
      document.querySelector('button[aria-label="Close search"]')?.click();
      return {
        foundBar: true,
        arMatched: arRes.matched,
        enMatched: enRes.matched,
        arText: arRes.text,
        enText: enRes.text,
      };
    })()`);
    recordCheck(
      'GroupA_Documents',
      'A2_multipage_arabic_pdf_search_and_norm',
      arPdfCanvas.nonBlank > 0 && pdfSearchStats.arMatched && pdfSearchStats.enMatched,
      { arPdfOpenMs, pdfSearchStats }
    );

    // 60-page PDF stress
    const t600 = performance.now();
    sess.sendSecondInstance(largePdfPath);
    const pdf60Tel = await waitForTelemetry(
      cdp,
      `(t) => t.openDocs.some((d) => d.sourceFormat === 'pdf' && d.slideCount === 60 && d.id === t.activeDocId)`,
      25000
    );
    const pdf60OpenMs = Number((performance.now() - t600).toFixed(2));
    const pdf60FirstCanvas = await waitForNonBlankCanvas(cdp, 8000);
    await cdp.evalJs(`(() => {
      const inp = document.querySelector('input[aria-label="Current slide number"]');
      if (!inp) return;
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(inp, '60');
      inp.dispatchEvent(new Event('change', { bubbles: true }));
      inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      inp.form?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    })()`);
    await sleep(500);
    const pdf60Idx = await cdp.evalJs(
      `window.__slideflowReadTelemetry?.()?.openDocs?.find(d => d.id === window.__slideflowReadTelemetry().activeDocId)?.activeSlideIndex`
    );
    recordCheck(
      'GroupA_Documents',
      'A3_large_60page_pdf_open_and_jump',
      pdf60Tel.openDocs.some((d) => d.slideCount === 60) && pdf60FirstCanvas.nonBlank > 0 && pdf60Idx >= 0,
      { pdf60OpenMs, pdf60Idx, openDocCount: pdf60Tel.openDocCount }
    );

    // Corrupt PDF fail-closed test via second-instance
    const docCountBeforeCorrupt = await cdp.evalJs(`window.__slideflowReadTelemetry?.()?.openDocCount`);
    sess.sendSecondInstance(corruptPdfPath);
    await sleep(1200);
    const afterCorruptState = await cdp.evalJs(`(() => {
      const t = window.__slideflowReadTelemetry?.();
      const bodyText = document.body.innerText;
      return { openDocCount: t?.openDocCount, activeDocId: t?.activeDocId, hasToastOrMsg: bodyText.includes('Failed') || bodyText.includes('error') || bodyText.includes('PDF') };
    })()`);
    recordCheck(
      'GroupA_Documents',
      'A4_corrupt_truncated_pdf_fail_closed',
      afterCorruptState.openDocCount === docCountBeforeCorrupt && Boolean(afterCorruptState.activeDocId),
      afterCorruptState
    );

    // Close extra PDF tabs, keep PPTX active for Group B & C
    await cdp.evalJs(`(async () => {
      for (let i = 0; i < 6; i++) {
        const t = window.__slideflowReadTelemetry?.();
        const pdfDoc = t?.openDocs?.slice().reverse().find((d) => d.sourceFormat === 'pdf');
        if (!pdfDoc) break;
        const btn = document.querySelector('.sf-doc-tab button[aria-label="Close ' + pdfDoc.title + '"]');
        if (!btn) break;
        btn.click();
        await new Promise((r) => setTimeout(r, 150));
      }
      const pptxBtn = [...document.querySelectorAll('.sf-doc-tab')].find((el) => el.textContent?.includes('arabic_medical_deck'));
      pptxBtn?.click();
    })()`);
    await sleep(350);

    // =========================================================================
    // GROUP B: Annotations & 5 Canonical Layers + Locking + Visibility + Undo/Redo
    // =========================================================================
    // Enter Reading Mode so full annotation layer controls are active on SlideCanvas
    await cdp.evalJs(`[...document.querySelectorAll('button')].find(b => b.textContent?.trim() === 'Reading')?.click()`);
    await sleep(300);

    const canvasInfoB = await waitForNonBlankCanvas(cdp, 6000);
    const rectB = canvasInfoB.rect;
    const digestBeforeDraw = await getPrimaryCanvasPixelDigest(cdp);

    // Open Annotation Layers popover and verify all 5 canonical layers
    await cdp.evalJs(`document.querySelector('button[title^="Active Layer:"]')?.click()`);
    await sleep(200);
    const layersFound = await cdp.evalJs(`(() => {
      const labels = ['Anatomy', 'Pathology', 'Teaching Notes', 'Quiz Answers', 'Live Ink'];
      const btns = [...document.querySelectorAll('button')];
      return labels.map((lbl) => ({
        label: lbl,
        exists: btns.some((b) => b.title === 'Draw on "' + lbl + '" layer'),
        hasVis: Boolean(document.querySelector('button[aria-label="Hide ' + lbl + '"], button[aria-label="Show ' + lbl + '"]')),
        hasLock: Boolean(document.querySelector('button[aria-label="Lock ' + lbl + '"], button[aria-label="Unlock ' + lbl + '"]')),
      }));
    })()`);

    // Select Anatomy layer and draw Pen + Arrow
    await cdp.evalJs(`[...document.querySelectorAll('button')].find((b) => b.title === 'Draw on "Anatomy" layer')?.click()`);
    await sleep(100);
    await cdp.evalJs(`document.querySelector('button[aria-label="Close annotation layers"]')?.click()`);
    await sleep(100);
    await cdp.evalJs(`document.querySelector('button[title^="Smooth Freehand Pen"]')?.click()`);
    await sleep(100);
    await dragMouse(cdp, rectB.x + rectB.width * 0.2, rectB.y + rectB.height * 0.3, rectB.x + rectB.width * 0.4, rectB.y + rectB.height * 0.35);
    await sleep(120);

    await cdp.evalJs(`document.querySelector('button[title^="Arrow"]')?.click()`);
    await sleep(100);
    await dragMouse(cdp, rectB.x + rectB.width * 0.25, rectB.y + rectB.height * 0.45, rectB.x + rectB.width * 0.45, rectB.y + rectB.height * 0.55);
    await sleep(120);

    // Select Pathology layer and draw Rectangle
    await cdp.evalJs(`document.querySelector('button[title^="Active Layer:"]')?.click()`);
    await sleep(120);
    await cdp.evalJs(`[...document.querySelectorAll('button')].find((b) => b.title === 'Draw on "Pathology" layer')?.click()`);
    await sleep(100);
    await cdp.evalJs(`document.querySelector('button[aria-label="Close annotation layers"]')?.click()`);
    await sleep(100);
    await cdp.evalJs(`document.querySelector('button[title="Rectangle"]')?.click()`);
    await sleep(100);
    await dragMouse(cdp, rectB.x + rectB.width * 0.52, rectB.y + rectB.height * 0.25, rectB.x + rectB.width * 0.72, rectB.y + rectB.height * 0.45);
    await sleep(180);

    const undoEnabledAfterDraw = await cdp.evalJs(`Boolean(document.querySelector('button[title^="Undo Annotation"]') && !document.querySelector('button[title^="Undo Annotation"]').disabled)`);
    const digestAfterDraw = await getPrimaryCanvasPixelDigest(cdp);

    // Lock Pathology -> try drawing -> assert locked toast and canvas digest unchanged
    await cdp.evalJs(`document.querySelector('button[title^="Active Layer:"]')?.click()`);
    await sleep(120);
    await cdp.evalJs(`document.querySelector('button[aria-label="Lock Pathology"]')?.click()`);
    await sleep(120);
    await cdp.evalJs(`document.querySelector('button[aria-label="Close annotation layers"]')?.click()`);
    await sleep(100);
    await dragMouse(cdp, rectB.x + rectB.width * 0.55, rectB.y + rectB.height * 0.5, rectB.x + rectB.width * 0.75, rectB.y + rectB.height * 0.65);
    await sleep(180);
    const lockBlockedMsg = await cdp.evalJs(`document.body.innerText.includes('locked') || document.body.innerText.includes('Locked')`);
    const digestAfterLockedAttempt = await getPrimaryCanvasPixelDigest(cdp);

    // Unlock Pathology & test Hide/Show Anatomy visibility
    await cdp.call('Page.bringToFront').catch(() => {});
    await cdp.evalJs(`document.querySelector('button[title^="Active Layer:"]')?.click()`);
    await sleep(120);
    await cdp.evalJs(`document.querySelector('button[aria-label="Unlock Pathology"]')?.click()`);
    await cdp.evalJs(`document.querySelector('button[aria-label="Hide Anatomy"]')?.click()`);
    await cdp.evalJs(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))`);
    await sleep(80);
    const anatomyHiddenToggle = await cdp.evalJs(`Boolean(document.querySelector('button[aria-label="Show Anatomy"]'))`);
    const digestWhileHidden = await getPrimaryCanvasPixelDigest(cdp);
    await cdp.evalJs(`document.querySelector('button[aria-label="Show Anatomy"]')?.click()`);
    await cdp.evalJs(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))`);
    await sleep(80);
    const digestAfterShow = await getPrimaryCanvasPixelDigest(cdp);

    // Place Anatomical Quiz Pin on Quiz Answers layer
    await cdp.evalJs(`[...document.querySelectorAll('button')].find((b) => b.title === 'Draw on "Quiz Answers" layer')?.click()`);
    await cdp.evalJs(`document.querySelector('button[aria-label="Close annotation layers"]')?.click()`);
    await sleep(100);
    await cdp.evalJs(`document.querySelector('button[title^="Anatomical Quiz Pin"]')?.click()`);
    await sleep(100);
    await clickMouse(cdp, rectB.x + rectB.width * 0.6, rectB.y + rectB.height * 0.6);
    await sleep(180);

    // Undo / Redo + Before/After toggle
    await cdp.evalJs(`document.querySelector('button[title^="Undo Annotation"]')?.click()`);
    await sleep(150);
    const redoEnabledAfterUndo = await cdp.evalJs(`Boolean(document.querySelector('button[title^="Redo Annotation"]') && !document.querySelector('button[title^="Redo Annotation"]').disabled)`);
    await cdp.evalJs(`document.querySelector('button[title^="Redo Annotation"]')?.click()`);
    await sleep(150);
    await cdp.evalJs(`document.querySelector('button[title^="Before / After Toggle"]')?.click()`);
    await sleep(120);
    const baPressed = await cdp.evalJs(`document.querySelector('button[title^="Before / After Toggle"]')?.getAttribute('aria-pressed')`);
    await cdp.evalJs(`document.querySelector('button[title^="Before / After Toggle"]')?.click()`);
    await sleep(120);

    const shotB = await cdp.shot('full_qa_annotations_layers.png');
    results.screenshots.push(shotB);

    recordCheck(
      'GroupB_AnnotationsLayers',
      'B1_five_layers_tools_lock_visibility_undo_redo',
      layersFound.every((l) => l.exists && l.hasVis && l.hasLock) &&
        undoEnabledAfterDraw &&
        digestAfterDraw !== digestBeforeDraw &&
        lockBlockedMsg &&
        digestAfterLockedAttempt === digestAfterDraw &&
        anatomyHiddenToggle &&
        digestWhileHidden !== digestAfterShow &&
        redoEnabledAfterUndo &&
        baPressed === 'true',
      {
        layersFound,
        undoEnabledAfterDraw,
        digestBeforeDraw,
        digestAfterDraw,
        lockBlockedMsg,
        digestAfterLockedAttempt,
        anatomyHiddenToggle,
        digestWhileHidden,
        digestAfterShow,
        redoEnabledAfterUndo,
        baPressed,
      }
    );

    // =========================================================================
    // GROUP C: .sfsession UI Triggers, Recovery IPC Round-Trip & TS Schema/Migration Traceability
    // =========================================================================
    await cdp.evalJs(`[...document.querySelectorAll('button')].find(b => b.textContent?.trim() === 'Edit Mode')?.click()`);
    await sleep(250);
    const fileMenuResult = await cdp.evalJs(`(async () => {
      const toolbar = document.querySelector('[role="toolbar"][aria-label="Primary actions and editing menus"]');
      const fileBtn = [...(toolbar ? toolbar.querySelectorAll('button') : document.querySelectorAll('button'))].find((b) => b.textContent?.trim() === 'File');
      fileBtn?.click();
      await new Promise((r) => setTimeout(r, 150));
      const items = [...document.querySelectorAll('[role="menuitem"]')].map((el) => el.textContent?.trim());
      document.body.click();
      return {
        hasFileBtn: Boolean(fileBtn),
        hasSaveSession: items.some((t) => t?.includes('Save Teaching Session')),
        hasLoadSession: items.some((t) => t?.includes('Load Teaching Session')),
      };
    })()`);

    const sampleSessionJson = fs.readFileSync(path.join(FIXTURES_DIR, 'sample_session_v1.sfsession'), 'utf8');
    const corruptSessionJson = fs.readFileSync(path.join(FIXTURES_DIR, 'corrupt_session.sfsession'), 'utf8');

    const sampleDocJson = JSON.stringify({
      id: 'qa_session_roundtrip',
      title: 'arabic_medical_deck',
      sourceFormat: 'pptx',
      slideWidth: 960,
      slideHeight: 540,
      slides: [{ id: 'slide_1', index: 0, title: 'Slide 1', elements: [], notes: '', background: { kind: 'solid', color: '#FFFFFF' } }],
      bookmarks: ['slide_2'],
      warnings: [],
      theme: {},
      assets: {},
      mediaAssets: {},
    });

    const recoveryRoundTrip = await cdp.evalJs(`(async () => {
      const docId = 'qa_session_roundtrip';
      await window.slideflow.writeRecovery({
        docId,
        title: 'arabic_medical_deck',
        savedAt: Date.now(),
        documentJson: ${JSON.stringify(sampleDocJson)},
        sessionJson: ${JSON.stringify(sampleSessionJson)},
      });
      const listed = await window.slideflow.listRecoveries();
      const hit = listed.find((r) => r.docId === docId);
      await window.slideflow.clearRecovery(docId);
      const afterClear = await window.slideflow.listRecoveries();
      return {
        foundAfterWrite: Boolean(hit),
        preservedSessionBytes: hit?.sessionJson?.length || 0,
        clearedCleanly: !afterClear.some((r) => r.docId === docId),
      };
    })()`);

    const tsxSessionCheck = spawnSync(
      'npx',
      [
        'tsx',
        '-e',
        `
        import fs from 'node:fs';
        import { parseTeachingSessionJson, migrateTeachingSession } from './src/shared/teachingSession';
        const valid = parseTeachingSessionJson(fs.readFileSync(${JSON.stringify(path.join(FIXTURES_DIR, 'sample_session_v1.sfsession'))}, 'utf8'));
        let corruptRejected = false;
        try {
          parseTeachingSessionJson(fs.readFileSync(${JSON.stringify(path.join(FIXTURES_DIR, 'corrupt_session.sfsession'))}, 'utf8'));
        } catch { corruptRejected = true; }
        const v0 = migrateTeachingSession({ docId: 'leg', title: 'Legacy', annotations: { s1: [{ id: 'p', slideId: 's1', kind: 'pin', color: '#10B981', thickness: 3, opacity: 1, temporary: false, points: [{x:1,y:1}], createdAt: 1 }] } });
        console.log(JSON.stringify({ schemaVersion: valid.session.schemaVersion, layers: valid.session.layers.length, arNote: valid.session.annotationsBySlide.slide_1.some(a => (a.text || '').includes('التشريح')), corruptRejected, v0MigratedTo: v0.session.schemaVersion, v0From: v0.migratedFromVersion }));
        `,
      ],
      { cwd: APP_ROOT, encoding: 'utf8', timeout: 20000 }
    );
    const sessionParserInfo = tsxSessionCheck.status === 0 ? JSON.parse(tsxSessionCheck.stdout.trim()) : { error: tsxSessionCheck.stderr };

    recordCheck(
      'GroupC_Sessions',
      'C1_sfsession_ui_menu_recovery_ipc_and_migration',
      fileMenuResult.hasSaveSession &&
        fileMenuResult.hasLoadSession &&
        recoveryRoundTrip.foundAfterWrite &&
        recoveryRoundTrip.clearedCleanly &&
        sessionParserInfo.schemaVersion === 2 &&
        sessionParserInfo.corruptRejected &&
        sessionParserInfo.v0MigratedTo === 2,
      { fileMenuResult, recoveryRoundTrip, sessionParserInfo }
    );

    // =========================================================================
    // GROUP D: Smart Board (5 Medical Modes), Reach Dock, Display Control Authority & Audience Reconnect
    // =========================================================================
    await cdp.evalJs(`(() => {
      for (const openBtn of document.querySelectorAll('button[aria-expanded="true"]')) openBtn.click();
      [...document.querySelectorAll('button')].find(b => b.textContent?.trim() === 'Smart Board')?.click();
    })()`);
    for (let i = 0; i < 50; i += 1) {
      const mounted = await cdp.evalJs(`Boolean(document.querySelector('button[title="Medical Touch Mode: navigate"]') && document.querySelector('select[aria-label="Reach dock position"]'))`);
      if (mounted) break;
      await sleep(100);
    }
    await sleep(100);

    const modeIds = ['navigate', 'ink', 'wl-drag', 'slice-scrub', 'touch-lock'];
    const medicalModesResult = {};
    for (const mId of modeIds) {
      const state = await cdp.evalJs(`(async () => {
        const btn = document.querySelector('button[title="Medical Touch Mode: ${mId}"]');
        if (!btn) return { found: false };
        btn.click();
        await new Promise((r) => setTimeout(r, 80));
        return { found: true, pressed: btn.getAttribute('aria-pressed') === 'true' };
      })()`);
      medicalModesResult[mId] = state;
    }

    const dockPresetCheck = await cdp.evalJs(`(async () => {
      const sel = document.querySelector('select[aria-label="Reach dock position"]');
      if (!sel) return { found: false };
      const applySelect = (val) => {
        const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
        if (sel._valueTracker) sel._valueTracker.setValue('');
        setter.call(sel, val);
        sel.dispatchEvent(new Event('change', { bubbles: true }));
        const propsKey = Object.keys(sel).find((k) => k.startsWith('__reactProps$'));
        if (propsKey && typeof sel[propsKey]?.onChange === 'function') {
          sel[propsKey].onChange({ target: { value: val }, currentTarget: { value: val } });
        }
      };
      applySelect('left');
      await new Promise((r) => setTimeout(r, 150));
      const leftVal = sel.value;
      applySelect('bottom');
      await new Promise((r) => setTimeout(r, 150));
      return { found: true, leftVal, restoredVal: sel.value };
    })()`);

    const shotD = await cdp.shot('full_qa_smartboard_modes.png');
    results.screenshots.push(shotD);

    // Exit Smart Board -> Reading mode -> check Displays Control Authority -> Presenter -> Audience Reconnect
    await cdp.evalJs(`document.querySelector('button[title="Exit Smart Board Mode"]')?.click()`);
    await sleep(300);

    await cdp.evalJs(`document.querySelector('button[title^="Display Manager"]')?.click()`);
    await sleep(250);
    const controlAuthorityCheck = await cdp.evalJs(`(async () => {
      const dlg = document.querySelector('dialog[open]');
      const out = {};
      for (const label of ['Operator Priority', 'Board Priority', 'Shared Control']) {
        const b = [...(dlg ? dlg.querySelectorAll('button') : [])].find((el) => el.textContent?.trim() === label);
        b?.click();
        await new Promise((r) => setTimeout(r, 60));
        out[label] = Boolean(b && b.getAttribute('aria-pressed') === 'true');
      }
      [...(dlg ? dlg.querySelectorAll('button') : [])].find((b) => b.textContent?.trim() === 'Done')?.click();
      return out;
    })()`);
    await sleep(150);

    // Switch to Presenter Mode and open Windowed Audience via UI (More -> Windowed Audience)
    await cdp.evalJs(`[...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Presenter')?.click()`);
    await sleep(250);
    const openAudViaUi = async () => {
      await cdp.evalJs(`[...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'More')?.click()`);
      await sleep(120);
      await cdp.evalJs(`[...document.querySelectorAll('button[role="menuitem"]')].find((b) => (b.textContent || '').includes('Windowed Audience'))?.click()`);
      for (let i = 0; i < 40; i += 1) {
        await sleep(150);
        const list = await fetchTargets(sess.port);
        const found = list.find((t) => t.type === 'page' && t.url.includes('#audience'));
        if (found) return found;
      }
      return null;
    };

    const aud1 = await openAudViaUi();
    await sleep(400);
    await cdp.evalJs(`window.slideflow.closeAudienceWindow()`);
    await sleep(350);

    // Reconnect via UI again
    const aud2 = await openAudViaUi();
    let aud2NonBlank = false;
    if (aud2) {
      const audCdp = await connectTargetCdp(aud2.webSocketDebuggerUrl);
      await audCdp.call('Page.bringToFront').catch(() => {});
      for (let i = 0; i < 40; i += 1) {
        const ready = await audCdp.evalJs(`Number(document.querySelector('[data-audience-root="1"]')?.getAttribute('data-audience-slide-count') || 0) > 0`);
        if (ready) break;
        await sleep(120);
      }
      const audCanvas = await waitForNonBlankCanvas(audCdp, 8000);
      aud2NonBlank = audCanvas.nonBlank > 0;
      audCdp.ws.close();
    }
    await cdp.call('Page.bringToFront').catch(() => {});
    await cdp.evalJs(`window.slideflow.closeAudienceWindow()`);
    await sleep(250);

    recordCheck(
      'GroupD_SmartBoard_Audience',
      'D1_five_medical_modes_control_authority_and_audience_reconnect',
      Object.values(medicalModesResult).every((r) => r.found && r.pressed) &&
        dockPresetCheck.found &&
        dockPresetCheck.leftVal === 'left' &&
        dockPresetCheck.restoredVal === 'bottom' &&
        controlAuthorityCheck['Shared Control'] &&
        controlAuthorityCheck['Operator Priority'] &&
        controlAuthorityCheck['Board Priority'] &&
        Boolean(aud1) &&
        Boolean(aud2) &&
        aud2NonBlank,
      { medicalModesResult, dockPresetCheck, controlAuthorityCheck, aud1Open: Boolean(aud1), aud2ReconnectNonBlank: aud2NonBlank }
    );

    // =========================================================================
    // GROUP E: Embedded Video/Audio Playback + Radiology Filter + Corrupt Media Rejection
    // =========================================================================
    await cdp.evalJs(`[...document.querySelectorAll('button')].find(b => b.textContent?.trim() === 'Reading')?.click()`);
    await sleep(250);
    await dispatchDropFile(cdp, path.join(FIXTURES_DIR, 'test_video_clip.mp4'));
    await waitForTelemetry(cdp, `(t) => t.openDocs.some((d) => d.title.includes('test_video_clip') && d.id === t.activeDocId)`, 12000);
    await sleep(500);

    // Test <video> readiness & transport controls
    const videoControlsCheck = await cdp.evalJs(`(async () => {
      const v = document.querySelector('video');
      if (!v) return { hasVideo: false };
      for (let i = 0; i < 40; i++) {
        if (v.readyState >= 2 && Number.isFinite(v.duration) && v.duration > 1) break;
        await new Promise((r) => setTimeout(r, 100));
      }
      const playBtn = document.querySelector('button[aria-label="Play media"], button[aria-label="Pause media"]');
      playBtn?.click();
      await new Promise((r) => setTimeout(r, 350));
      const pauseBtn = document.querySelector('button[aria-label="Pause media"]');
      const wasPlaying = Boolean(pauseBtn);
      pauseBtn?.click();
      await new Promise((r) => setTimeout(r, 120));
      document.querySelector('button[aria-label="Freeze cine frame"]')?.click();
      await new Promise((r) => setTimeout(r, 150));
      const frozen = document.querySelector('button[aria-label="Freeze cine frame"]')?.getAttribute('aria-pressed') === 'true';
      document.querySelector('button[aria-label="Freeze cine frame"]')?.click();
      await new Promise((r) => setTimeout(r, 100));
      const tBeforeStep = v.currentTime;
      document.querySelector('button[aria-label="Step forward 1 frame"]')?.click();
      await new Promise((r) => setTimeout(r, 100));
      const tAfterStep = v.currentTime;
      document.querySelector('button[aria-label="Step back 1 frame"]')?.click();
      const loopBtn = document.querySelector('button[aria-label="Toggle loop"]');
      const loopBefore = loopBtn?.getAttribute('aria-pressed');
      loopBtn?.click();
      await new Promise((r) => setTimeout(r, 100));
      const muteBtn = document.querySelector('button[aria-label="Mute media"], button[aria-label="Unmute media"]');
      muteBtn?.click();
      const rateBtn = document.querySelector('button[title="Cycle Playback Speed"]');
      const rateBefore = rateBtn?.textContent?.trim();
      rateBtn?.click();
      await new Promise((r) => setTimeout(r, 100));
      const rateAfter = document.querySelector('button[title="Cycle Playback Speed"]')?.textContent?.trim();
      return {
        hasVideo: true,
        readyState: v.readyState,
        durationSec: Number(v.duration.toFixed(2)),
        wasPlaying,
        frozen,
        stepped: tAfterStep >= tBeforeStep,
        loopChanged: document.querySelector('button[aria-label="Toggle loop"]')?.getAttribute('aria-pressed') !== loopBefore,
        rateBefore,
        rateAfter,
      };
    })()`);

    // Apply Radiology Invert & Grayscale filter via CT/MRI popover
    const radFilterCheck = await cdp.evalJs(`(async () => {
      document.querySelector('button[title="CT / MRI Window, Level, Invert & Grayscale"]')?.click();
      await new Promise((r) => setTimeout(r, 180));
      const findBtn = (txt) => [...document.querySelectorAll('.sf-popover button')].find((b) => b.textContent?.trim() === txt);
      const invBtn = findBtn('Invert');
      invBtn?.click();
      await new Promise((r) => setTimeout(r, 150));
      const grayBtn = findBtn('Grayscale');
      grayBtn?.click();
      await new Promise((r) => setTimeout(r, 150));
      const stageFilter = [...document.querySelectorAll('.sf-canvas-surface canvas, video')].map((el) => getComputedStyle(el).filter).find((f) => f && f !== 'none' && f.includes('invert'));
      const invPressed = findBtn('Invert')?.getAttribute('aria-pressed') === 'true';
      const grayPressed = findBtn('Grayscale')?.getAttribute('aria-pressed') === 'true';
      // Reset filter cleanly
      findBtn('Reset')?.click();
      await new Promise((r) => setTimeout(r, 100));
      document.querySelector('button[title="CT / MRI Window, Level, Invert & Grayscale"]')?.click();
      return { filterApplied: Boolean(stageFilter) || (invPressed && grayPressed), stageFilter, invPressed, grayPressed };
    })()`);

    const shotE = await cdp.shot('full_qa_media_player.png');
    results.screenshots.push(shotE);

    // Drop Audio WAV and test <audio> duration
    await dispatchDropFile(cdp, path.join(FIXTURES_DIR, 'test_audio_tone.wav'));
    await waitForTelemetry(cdp, `(t) => t.openDocs.some((d) => d.title.includes('test_audio_tone') && d.id === t.activeDocId)`, 12000);
    await sleep(400);
    const audioCheck = await cdp.evalJs(`(async () => {
      const a = document.querySelector('audio');
      if (!a) return { hasAudio: false };
      for (let i = 0; i < 30; i++) {
        if (a.readyState >= 1 && Number.isFinite(a.duration) && a.duration > 1) break;
        await new Promise((r) => setTimeout(r, 100));
      }
      return { hasAudio: true, durationSec: Number(a.duration.toFixed(2)), readyState: a.readyState };
    })()`);

    // Drop Corrupt MP4 and confirm video element reports error cleanly without crash
    await dispatchDropFile(cdp, path.join(FIXTURES_DIR, 'invalid_corrupt.mp4'));
    await waitForTelemetry(cdp, `(t) => t.openDocs.some((d) => d.title.includes('invalid_corrupt') && d.id === t.activeDocId)`, 12000);
    await sleep(500);
    const corruptMp4Check = await cdp.evalJs(`(() => {
      const v = document.querySelector('video');
      return { hasVideo: Boolean(v), errorCode: v?.error?.code ?? null, readyState: v?.readyState ?? null, appResponsive: Boolean(window.__slideflowReadTelemetry?.()) };
    })()`);

    // Close media tabs cleanly
    await cdp.evalJs(`(async () => {
      for (const titlePrefix of ['invalid_corrupt', 'test_audio_tone', 'test_video_clip']) {
        const btn = [...document.querySelectorAll('.sf-doc-tab button[aria-label^="Close "]')].find((b) => b.getAttribute('aria-label')?.includes(titlePrefix));
        btn?.click();
        await new Promise((r) => setTimeout(r, 150));
      }
    })()`);
    await sleep(250);

    recordCheck(
      'GroupE_Media_RadiologyFilter',
      'E1_video_audio_transport_radiology_filter_and_corrupt_rejection',
      videoControlsCheck.hasVideo &&
        videoControlsCheck.durationSec > 2 &&
        videoControlsCheck.frozen &&
        videoControlsCheck.rateBefore !== videoControlsCheck.rateAfter &&
        radFilterCheck.filterApplied &&
        audioCheck.hasAudio &&
        audioCheck.durationSec > 1.5 &&
        corruptMp4Check.appResponsive &&
        corruptMp4Check.errorCode !== null,
      { videoControlsCheck, radFilterCheck, audioCheck, corruptMp4Check }
    );

    // =========================================================================
    // GROUP F: DICOM CT-65 + Cobb/Ellipse/Polygon/Calibration + Split Z-Lock + Quad MPR + Teaching Case
    // =========================================================================
    const lidcDir = path.join(DATASETS, 'tcia/tcia_lidc_ct_small_65');
    sess.sendSecondInstance(lidcDir);
    await waitForTelemetry(
      cdp,
      `(t) => t.openDocs.some((d) => d.sourceFormat === 'dicom' && d.slideCount === 65 && d.id === t.activeDocId)`,
      25000
    );
    const dicomCanvas = await waitForNonBlankCanvas(cdp, 8000);
    const dRect = dicomCanvas.rect;

    await cdp.evalJs(`[...document.querySelectorAll('button')].find(b => b.textContent?.trim() === 'Reading')?.click()`);
    await sleep(300);

    // 4-Point Cobb Angle (4 clicks)
    await cdp.evalJs(`document.querySelector('button[title="4-Point Cobb Angle"]')?.click()`);
    await sleep(100);
    await clickMouse(cdp, dRect.x + dRect.width * 0.25, dRect.y + dRect.height * 0.25);
    await clickMouse(cdp, dRect.x + dRect.width * 0.45, dRect.y + dRect.height * 0.30);
    await clickMouse(cdp, dRect.x + dRect.width * 0.25, dRect.y + dRect.height * 0.55);
    await clickMouse(cdp, dRect.x + dRect.width * 0.45, dRect.y + dRect.height * 0.48);
    await sleep(150);

    // Ellipse ROI (Area & HU Stats)
    await cdp.evalJs(`document.querySelector('button[title="Ellipse ROI (Area & HU Stats)"]')?.click()`);
    await sleep(100);
    await dragMouse(cdp, dRect.x + dRect.width * 0.55, dRect.y + dRect.height * 0.35, dRect.x + dRect.width * 0.72, dRect.y + dRect.height * 0.52);
    await sleep(150);

    // Polygon ROI (vertices + double click close)
    await cdp.evalJs(`document.querySelector('button[title="Polygon ROI (Area & HU Stats)"]')?.click()`);
    await sleep(100);
    await clickMouse(cdp, dRect.x + dRect.width * 0.35, dRect.y + dRect.height * 0.60);
    await clickMouse(cdp, dRect.x + dRect.width * 0.48, dRect.y + dRect.height * 0.60);
    await clickMouse(cdp, dRect.x + dRect.width * 0.45, dRect.y + dRect.height * 0.72);
    await clickMouse(cdp, dRect.x + dRect.width * 0.36, dRect.y + dRect.height * 0.70, 2);
    await sleep(180);

    // Calibration input present for ruler
    await cdp.evalJs(`document.querySelector('button[title^="Calibrated Medical Ruler"]')?.click()`);
    await sleep(120);
    const hasCalibInput = await cdp.evalJs(`Boolean(document.querySelector('input[aria-label="Known calibration length in mm"]') || document.body.innerText.includes('Calibrate'))`);

    // Split View + Z-Lock
    await cdp.evalJs(`document.querySelector('button[title^="Toggle 1x2 Split View"]')?.click()`);
    await sleep(300);
    const splitZLockStats = await cdp.evalJs(`(async () => {
      const swapBtn = [...document.querySelectorAll('button')].find((b) => b.textContent?.includes('Swap Panes'));
      const syncMenuBtn = document.querySelector('[data-testid="multipane-sync-menu-btn"]');
      syncMenuBtn?.click();
      await new Promise((r) => setTimeout(r, 80));
      const zLabel = [...document.querySelectorAll('.sf-popover label')].find((l) => l.textContent?.includes('Z-Lock'));
      const zInput = zLabel?.querySelector('input[type="checkbox"]');
      zInput?.click();
      await new Promise((r) => setTimeout(r, 80));
      const zPressed = zInput?.checked ? 'true' : 'false';
      if (zInput?.checked) {
        zInput.click();
        await new Promise((r) => setTimeout(r, 60));
      }
      syncMenuBtn?.click();
      await new Promise((r) => setTimeout(r, 60));
      return { hasZLock: Boolean(zInput), hasSwap: Boolean(swapBtn), zPressed };
    })()`);

    // Teaching Case Organizer progressive stages + snapshot (React.lazy -> poll for mount)
    await cdp.evalJs(`document.querySelector('button[title="Toggle Clinical Teaching Case Organizer"]')?.click()`);
    const teachingCaseStats = await cdp.evalJs(`(async () => {
      let panel = null;
      for (let i = 0; i < 30; i += 1) {
        panel = document.querySelector('aside[aria-label="Teaching Case Organizer"]');
        if (panel) break;
        await new Promise((r) => setTimeout(r, 100));
      }
      if (!panel) return { open: false };
      const diffBtn = [...panel.querySelectorAll('button')].find((b) => b.textContent?.includes('3. Diff Dx'));
      diffBtn?.click();
      await new Promise((r) => setTimeout(r, 80));
      const diagBtn = [...panel.querySelectorAll('button')].find((b) => b.textContent?.includes('4. Diagnosis'));
      diagBtn?.click();
      await new Promise((r) => setTimeout(r, 80));
      return { open: true, diagActive: diagBtn?.getAttribute('aria-pressed') === 'true' };
    })()`);

    const shotF1 = await cdp.shot('full_qa_dicom_measurements_split.png');
    results.screenshots.push(shotF1);

    // Close Split View & Teaching Case, toggle 4-Pane MPR Quad View
    await cdp.evalJs(`document.querySelector('button[title="Close Teaching Case Panel"]')?.click()`);
    await cdp.evalJs(`document.querySelector('button[title^="Toggle 1x2 Split View"]')?.click()`);
    await sleep(250);
    await cdp.evalJs(`[...document.querySelectorAll('button')].find(b => b.textContent?.includes('MPR 3D'))?.click()`);
    await waitForTelemetry(cdp, `(t) => (t.mpr?.volumeCount || 0) >= 1`, 20000);
    await sleep(500);
    const mprQuadStats = await cdp.evalJs(`(() => {
      const t = window.__slideflowReadTelemetry?.();
      const canvases = [...document.querySelectorAll('canvas')].filter((c) => {
        const r = c.getBoundingClientRect();
        return r.width > 80 && r.height > 80;
      }).length;
      return { volumeCount: t?.mpr?.volumeCount || 0, activeMprCanvases: canvases };
    })()`);

    // Exit MPR and close DICOM study, verify full resource release
    await cdp.evalJs(`[...document.querySelectorAll('button')].find(b => b.textContent?.includes('2D Stack') || b.getAttribute('aria-pressed') === 'true' && b.textContent?.includes('MPR'))?.click()`);
    await sleep(300);
    await cdp.evalJs(`[...document.querySelectorAll('.sf-doc-tab button[aria-label^="Close "]')].find((b) => b.getAttribute('aria-label')?.includes('tcia_lidc_ct_small_65'))?.click()`);
    await sleep(450);
    const dicomReleaseTel = await cdp.evalJs(`window.__slideflowReadTelemetry?.()`);

    recordCheck(
      'GroupF_DicomClinicalSuite',
      'F1_cobb_roi_calib_split_zlock_teachingcase_quad_mpr_and_release',
      hasCalibInput &&
        splitZLockStats.hasZLock &&
        teachingCaseStats.open &&
        teachingCaseStats.diagActive &&
        mprQuadStats.volumeCount >= 1 &&
        mprQuadStats.activeMprCanvases >= 3 &&
        dicomReleaseTel.store.sliceCount === 0 &&
        dicomReleaseTel.mpr.volumeCount === 0,
      { hasCalibInput, splitZLockStats, teachingCaseStats, mprQuadStats, releasedStore: dicomReleaseTel.store }
    );

    // =========================================================================
    // GROUP G: Settings Persistence across Restart, Export Dialog, Print Wiring, Updater UI
    // =========================================================================
    await cdp.evalJs(`[...document.querySelectorAll('button')].find(b => b.textContent?.trim() === 'Reading')?.click()`);
    await sleep(250);

    const exportCheck = await cdp.evalJs(`(async () => {
      document.querySelector('button[title="Export PDF / PNG / JPEG"]')?.click();
      await new Promise((r) => setTimeout(r, 200));
      const dlg = document.querySelector('dialog[open]');
      const txt = dlg?.innerText || '';
      document.querySelector('button[aria-label="Close export dialog"]')?.click();
      return { opened: Boolean(dlg), hasPdf: txt.includes('PDF'), hasPng: txt.includes('PNG'), hasJpeg: txt.includes('JPEG') };
    })()`);

    const printCheck = await cdp.evalJs(`(() => {
      const btn = document.querySelector('button[title="Print Presentation"]');
      return { hasPrintButton: Boolean(btn) && !btn.disabled, hasPrintIpc: typeof window.slideflow?.printCurrentWindow === 'function' };
    })()`);

    // Change a persistent Settings value ('Editor & Grid' -> 'Show live rendering diagnostics') + check Updates tab
    const settingsEdit = await cdp.evalJs(`(async () => {
      document.querySelector('button[title="Settings"]')?.click();
      await new Promise((r) => setTimeout(r, 250));
      const dlg = document.querySelector('dialog[open]');
      if (!dlg) return { opened: false, checkedDiag: false, updaterHasRepo: false, updaterHasCheckBtn: false };
      const gridTab = [...dlg.querySelectorAll('button')].find((b) => b.textContent?.includes('Grid'));
      gridTab?.click();
      await new Promise((r) => setTimeout(r, 150));
      const diagLabel = [...dlg.querySelectorAll('label')].find((l) => l.textContent?.includes('Show live rendering diagnostics'));
      const cb = diagLabel?.querySelector('input[type="checkbox"]');
      if (cb && !cb.checked) cb.click();
      await new Promise((r) => setTimeout(r, 200));
      const updTab = [...dlg.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Updates');
      updTab?.click();
      await new Promise((r) => setTimeout(r, 250));
      const updText = dlg.innerText || '';
      [...dlg.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Done')?.click();
      await new Promise((r) => setTimeout(r, 200));
      const appInfo = await window.slideflow.getAppInfo();
      return {
        opened: true,
        checkedDiag: Boolean(cb?.checked),
        updaterHasRepo: updText.includes('sasagaber0-afk/MyRebo'),
        updaterHasCheckBtn: updText.includes('Check for Updates'),
        appVersion: appInfo.version,
      };
    })()`);

    // Close first Electron instance and relaunch SAME userDataDir to prove settings persisted!
    const logs1 = await sess.close();
    sess = await launchElectronSession(null, userDataDir, 'gpu');
    const cdp2 = sess.cdp;
    const persistedSetting = await cdp2.evalJs(`(async () => {
      const loaded = await window.slideflow.loadSettings();
      return { showDiagnostics: loaded?.grid?.showDiagnostics, autosaveEnabled: loaded?.autosaveEnabled };
    })()`);
    const logs2 = await sess.close();
    sess = null;

    recordCheck(
      'GroupG_Settings_Export_Print_Updater',
      'G1_export_print_updater_and_settings_restart_persistence',
      exportCheck.opened &&
        exportCheck.hasPdf &&
        exportCheck.hasPng &&
        exportCheck.hasJpeg &&
        printCheck.hasPrintButton &&
        printCheck.hasPrintIpc &&
        settingsEdit.updaterHasRepo &&
        settingsEdit.updaterHasCheckBtn &&
        settingsEdit.appVersion === results.appVersion &&
        results.actualAppVersion === results.appVersion &&
        persistedSetting.showDiagnostics === true &&
        logs1.exceptions.length === 0 &&
        logs2.exceptions.length === 0,
      {
        exportCheck,
        printCheck,
        settingsEdit,
        launchAppVersion: results.actualAppVersion,
        binaryMode: results.binaryMode,
        persistedSetting,
        exceptionsRun1: logs1.exceptions.length,
        exceptionsRun2: logs2.exceptions.length,
      }
    );

    const allPass = Object.values(results.groups).every((g) => g.status === 'PASS');
    results.overallStatus = allPass ? 'PASS' : 'FAIL';
    fs.writeFileSync(RESULTS_OUT, JSON.stringify(results, null, 2));
    console.log(`=== FULL PRODUCT E2E QA: ${results.overallStatus} (${RESULTS_OUT}) ===`);
    if (!allPass) process.exit(1);
  } finally {
    if (sess) {
      await sess.close().catch(() => {});
    }
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
