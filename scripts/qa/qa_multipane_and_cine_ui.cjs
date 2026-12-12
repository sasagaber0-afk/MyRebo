#!/usr/bin/env node
/**
 * SlideFlow Studio — Real Electron Multi-Pane Architecture, Annotation Isolation,
 * Audience Multi-Pane Mirror & Frame-Accurate Medical Video Cine UI E2E Qualification.
 *
 * Exercises 5 real Chromium/Electron workflows (W1-W5):
 *   W1: 1x2 & 2x2 independent/linked zoom & pan, unlink, swap panes, retained pane state, cross-doc
 *   W2: Duplicate-slide annotation/highlighter/partial-eraser/undo scope isolation + linked toggle
 *   W3: Audience 1x2 & 2x2 mirroring + cross-doc + reconnect without single-slide flash
 *   W4: Real <video> pixel-verified +1f/+1f/-1f/+5f, Freeze, 24fps preset switch & focused ArrowRight
 *   W5: Shared Blob URL pooling (refCount=1 -> 0) & multi-pane linked vs unlinked video playback
 */
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const JSZip = require('jszip');
const { generateFixtures } = require('./generate_video_fixtures.cjs');

const APP_ROOT = path.resolve(__dirname, '../..');
const LOG_DIR = path.join(APP_ROOT, 'qa-reports/evidence/logs');
const SHOT_DIR = path.join(APP_ROOT, 'qa-reports/evidence/screenshots');
const OUT_JSON = path.join(LOG_DIR, 'multipane_cine_ui_results.json');

fs.mkdirSync(LOG_DIR, { recursive: true });
fs.mkdirSync(SHOT_DIR, { recursive: true });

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
        reject(new Error(`CDP timeout after 25s for ${method}`));
      }, 25000);
      const onMsg = (ev) => {
        const data = JSON.parse(ev.data.toString());
        if (data.method === 'Runtime.exceptionThrown') {
          exceptions.push(
            data.params?.exceptionDetails?.text ||
              data.params?.exceptionDetails?.exception?.description ||
              'Runtime exception'
          );
        } else if (data.method === 'Runtime.consoleAPICalled' && data.params?.type === 'error') {
          const msg = (data.params.args || []).map((a) => a.value ?? a.description ?? '').join(' ');
          if (!msg.includes('Electron Security Warning')) {
            consoleErrors.push(msg);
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

async function launchElectron(userDataDir) {
  const electronBin = require(path.join(APP_ROOT, 'node_modules/electron'));
  const port = await getFreePort();
  const args = [
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${userDataDir}`,
    '--disable-renderer-backgrounding',
    '--disable-background-timer-throttling',
    '--disable-backgrounding-occluded-windows',
    APP_ROOT,
  ];
  const child = spawn(electronBin, args, {
    cwd: APP_ROOT,
    env: { ...process.env, SLIDEFLOW_CI_SMOKE: '1' },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  let stderr = '';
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
    throw new Error(`Studio renderer target did not appear: ${stderr}`);
  }

  const cdp = await connectTargetCdp(pageTarget.webSocketDebuggerUrl);
  for (let i = 0; i < 80; i += 1) {
    const ready = await cdp.evalJs(`Boolean(window.__slideflowReadMultiPaneState && window.__slideflowReadTelemetry)`);
    if (ready) break;
    await sleep(100);
  }

  return {
    port,
    cdp,
    close: async () => {
      try {
        cdp.ws.close();
      } catch {}
      await terminateChild(child);
    },
  };
}

async function buildSyntheticPptx(outPath, titlePrefix, slideCount, bgRgbHex) {
  const zip = new JSZip();
  const slideRels = [];
  const slideOverrides = [];
  const slideIdTags = [];

  for (let i = 1; i <= slideCount; i++) {
    slideRels.push(
      `<Relationship Id="rId${i}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide${i}.xml"/>`
    );
    slideOverrides.push(
      `<Override PartName="/ppt/slides/slide${i}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`
    );
    slideIdTags.push(`<p:sldId id="${255 + i}" r:id="rId${i}"/>`);

    zip.file(
      `ppt/slides/slide${i}.xml`,
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld>
    <p:bg><p:bgPr><a:solidFill><a:srgbClr val="${bgRgbHex}"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr/>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="2" name="Title"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
        <p:spPr><a:xfrm><a:off x="457200" y="457200"/><a:ext cx="6858000" cy="914400"/></a:xfrm></p:spPr>
        <p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="en-US" sz="2800"/><a:t>${titlePrefix} Slide ${i}</a:t></a:r></a:p></p:txBody>
      </p:sp>
    </p:spTree>
  </p:cSld>
</p:sld>`
    );
  }

  zip.file(
    '[Content_Types].xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>
  ${slideOverrides.join('\n  ')}
</Types>`
  );
  zip.file(
    '_rels/.rels',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/>
</Relationships>`
  );
  zip.file(
    'ppt/presentation.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:presentation xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:sldIdLst>${slideIdTags.join('')}</p:sldIdLst>
  <p:sldSz cx="9144000" cy="5143500"/>
</p:presentation>`
  );
  zip.file(
    'ppt/_rels/presentation.xml.rels',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  ${slideRels.join('\n  ')}
</Relationships>`
  );

  const buf = await zip.generateAsync({ type: 'nodebuffer' });
  fs.writeFileSync(outPath, buf);
}

async function dispatchDropFile(cdp, filePath) {
  const bytes = fs.readFileSync(filePath);
  const fileName = path.basename(filePath);
  const b64 = bytes.toString('base64');
  return cdp.evalJs(`(() => {
    const appEl = document.querySelector('[data-studio-doc-id]');
    if (!appEl) throw new Error('Missing [data-studio-doc-id]');
    const raw = atob(${JSON.stringify(b64)});
    const arr = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) arr[i] = raw.charCodeAt(i);
    const dt = new DataTransfer();
    dt.items.add(new File([arr], ${JSON.stringify(fileName)}));
    appEl.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
    return true;
  })()`);
}

async function wheelAt(cdp, x, y, deltaY) {
  await cdp.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  await cdp.call('Input.dispatchMouseEvent', {
    type: 'mouseWheel',
    x,
    y,
    deltaX: 0,
    deltaY,
    modifiers: 0,
  });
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
  for (let s = 1; s <= steps; s++) {
    await cdp.call('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x: x1 + ((x2 - x1) * s) / steps,
      y: y1 + ((y2 - y1) * s) / steps,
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

async function getPaneCenter(cdp, paneId) {
  return cdp.evalJs(`(() => {
    const el = document.querySelector('[data-pane-id="${paneId}"]');
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), w: r.width, h: r.height };
  })()`);
}

async function waitForAudienceTarget(port, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const list = await fetchTargets(port);
    const found = list.find((t) => t.type === 'page' && t.url.includes('#audience'));
    if (found) return found;
    await sleep(100);
  }
  return null;
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

async function main() {
  const fixtureDir = path.join(os.tmpdir(), 'slideflow_qa_video_fixtures');
  const pptxDir = path.join(os.tmpdir(), 'slideflow_qa_multipane_docs');
  fs.mkdirSync(pptxDir, { recursive: true });

  const { manifest: videoManifest } = generateFixtures(fixtureDir);
  const studyAPath = path.join(pptxDir, 'StudyA_CT.pptx');
  const studyBPath = path.join(pptxDir, 'StudyB_MR.pptx');
  await buildSyntheticPptx(studyAPath, 'StudyA CT', 6, '0F172A');
  await buildSyntheticPptx(studyBPath, 'StudyB MR', 4, '1E293B');

  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf_multipane_cine_qa_'));
  const session = await launchElectron(userDataDir);
  const { cdp, port } = session;

  const workflows = {};
  const recordWorkflow = (id, status, details) => {
    workflows[id] = { status, ...details };
    console.log(`[${id}] ${status}`, JSON.stringify(details));
  };

  try {
    // Load StudyA & StudyB via real drag-drop
    await cdp.evalJs(`[...document.querySelectorAll('button')].find(b => b.textContent?.trim() === 'Reading')?.click()`);
    await sleep(200);
    await dispatchDropFile(cdp, studyAPath);
    for (let i = 0; i < 40; i++) {
      const ok = await cdp.evalJs(`window.__slideflowReadTelemetry().openDocs.some(d => d.title === 'StudyA_CT')`);
      if (ok) break;
      await sleep(100);
    }
    await dispatchDropFile(cdp, studyBPath);
    for (let i = 0; i < 40; i++) {
      const ok = await cdp.evalJs(`window.__slideflowReadTelemetry().openDocs.some(d => d.title === 'StudyB_MR')`);
      if (ok) break;
      await sleep(100);
    }
    const studyIds = await cdp.evalJs(`(() => {
      const docs = window.__slideflowReadTelemetry().openDocs;
      return {
        aId: docs.find(d => d.title === 'StudyA_CT')?.id,
        bId: docs.find(d => d.title === 'StudyB_MR')?.id,
      };
    })()`);
    // Select StudyA tab so pane-1 starts on StudyA
    await cdp.evalJs(`[...document.querySelectorAll('button')].find(b => b.textContent?.includes('StudyA_CT'))?.click()`);
    await sleep(250);

    // =========================================================================
    // W1: 1x2 & 2x2 Independent / Linked / Unlink / Swap / Retained / Cross-Doc
    // =========================================================================
    try {
      await cdp.call('Page.bringToFront');
      await sleep(100);
      await cdp.evalJs(`document.querySelector('button[title="Toggle 1x2 Split View"]')?.click()`);
      await sleep(250);
      let mp = await cdp.evalJs(`window.__slideflowReadMultiPaneState().multiPane`);
      assert(mp.layout === '1x2' && mp.panes.length === 2, `Expected 1x2 with 2 panes, got ${mp.layout}/${mp.panes.length}`);

      // Toggle off linkZoomPan -> Independent
      if (mp.sync.linkZoomPan) {
        await cdp.evalJs(`document.querySelector('[data-testid="multipane-link-toggle"]')?.click()`);
        await sleep(120);
      }
      const p1Center = await getPaneCenter(cdp, 'pane-1');
      const p2Center = await getPaneCenter(cdp, 'pane-2');
      assert(p1Center && p2Center, 'Missing 1x2 pane rects');

      // Independent zoom on pane-1 only
      await wheelAt(cdp, p1Center.x, p1Center.y, -240);
      await sleep(80);
      await wheelAt(cdp, p1Center.x, p1Center.y, -240);
      await sleep(180);
      mp = await cdp.evalJs(`window.__slideflowReadMultiPaneState().multiPane`);
      const p1ZoomIndep = mp.panes[0].normalizedViewport.relativeZoom;
      const p2ZoomAfterP1 = mp.panes[1].normalizedViewport.relativeZoom;
      assert(p1ZoomIndep > 1.15 && Math.abs(p2ZoomAfterP1 - 1) < 0.05, `Independent zoom leaked: p1=${p1ZoomIndep}, p2=${p2ZoomAfterP1}`);

      // Link ON -> zoom pane-1 -> BOTH pane-1 and pane-2 must commit zoomed viewport in React state
      await cdp.evalJs(`document.querySelector('[data-testid="multipane-link-toggle"]')?.click()`);
      await sleep(150);
      await wheelAt(cdp, p1Center.x, p1Center.y, -180);
      await sleep(220);
      mp = await cdp.evalJs(`window.__slideflowReadMultiPaneState().multiPane`);
      const linkedZ0 = mp.panes[0].normalizedViewport.relativeZoom;
      const linkedZ1 = mp.panes[1].normalizedViewport.relativeZoom;
      assert(
        linkedZ0 > p1ZoomIndep + 0.03 &&
          linkedZ1 > p1ZoomIndep + 0.03 &&
          Math.abs(linkedZ0 - linkedZ1) < 0.05,
        `Linked zoom diverged or did not commit: p1Indep=${p1ZoomIndep}, p1=${linkedZ0}, p2=${linkedZ1}`
      );

      // Unlink again -> verify React re-render preserves linkedZ0/linkedZ1 (Bug #1 no snap-back!), then zoom pane-2
      await cdp.evalJs(`document.querySelector('[data-testid="multipane-link-toggle"]')?.click()`);
      await sleep(120);
      mp = await cdp.evalJs(`window.__slideflowReadMultiPaneState().multiPane`);
      assert(
        Math.abs(mp.panes[0].normalizedViewport.relativeZoom - linkedZ0) < 0.01 &&
          Math.abs(mp.panes[1].normalizedViewport.relativeZoom - linkedZ1) < 0.01,
        `Linked zoom snapped back after React update: p1=${mp.panes[0].normalizedViewport.relativeZoom} vs ${linkedZ0}, p2=${mp.panes[1].normalizedViewport.relativeZoom} vs ${linkedZ1}`
      );
      const p1BeforeUnlinkP2 = mp.panes[0].normalizedViewport.relativeZoom;
      await wheelAt(cdp, p2Center.x, p2Center.y, -240);
      await sleep(180);
      mp = await cdp.evalJs(`window.__slideflowReadMultiPaneState().multiPane`);
      assert(Math.abs(mp.panes[0].normalizedViewport.relativeZoom - p1BeforeUnlinkP2) < 0.02, 'Unlinking failed: p1 changed on p2 zoom');
      assert(mp.panes[1].normalizedViewport.relativeZoom > p1BeforeUnlinkP2 + 0.05, 'p2 did not zoom independently after unlink');

      // Swap panes -> verify pane-1 and pane-2 swapped viewports
      const z0BeforeSwap = mp.panes[0].normalizedViewport.relativeZoom;
      const z1BeforeSwap = mp.panes[1].normalizedViewport.relativeZoom;
      await cdp.evalJs(`[...document.querySelectorAll('button')].find(b => b.textContent?.includes('Swap Panes'))?.click()`);
      await sleep(180);
      mp = await cdp.evalJs(`window.__slideflowReadMultiPaneState().multiPane`);
      assert(
        Math.abs(mp.panes[0].normalizedViewport.relativeZoom - z1BeforeSwap) < 0.02 &&
          Math.abs(mp.panes[1].normalizedViewport.relativeZoom - z0BeforeSwap) < 0.02,
        'Swap panes did not exchange viewports cleanly'
      );

      // Switch to 2x2 Grid, put StudyB on pane-3, zoom pane-3 independently
      await cdp.evalJs(`[...document.querySelectorAll('button')].find(b => b.textContent?.includes('2×2 Grid'))?.click()`);
      await sleep(250);
      await cdp.evalJs(`(() => {
        const sel = document.querySelector('select[aria-label="Pane 3 document"]');
        const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
        setter.call(sel, ${JSON.stringify(studyIds.bId)});
        sel.dispatchEvent(new Event('change', { bubbles: true }));
      })()`);
      await sleep(200);
      const p3Center = await getPaneCenter(cdp, 'pane-3');
      await wheelAt(cdp, p3Center.x, p3Center.y, -300);
      await sleep(180);
      mp = await cdp.evalJs(`window.__slideflowReadMultiPaneState().multiPane`);
      assert(mp.layout === '2x2' && mp.panes.length === 4, 'Expected 2x2 with 4 panes');
      const p3ZoomRetained = mp.panes[2].normalizedViewport.relativeZoom;
      assert(p3ZoomRetained > 1.2 && mp.panes[2].documentId === studyIds.bId, 'Pane 3 cross-doc independent zoom failed');

      // Toggle 1x2 -> back to 2x2 and verify pane-3 retained doc + zoom!
      await cdp.evalJs(`[...document.querySelectorAll('button')].find(b => b.textContent?.includes('1×2 Split'))?.click()`);
      await sleep(180);
      await cdp.evalJs(`[...document.querySelectorAll('button')].find(b => b.textContent?.includes('2×2 Grid'))?.click()`);
      await sleep(200);
      mp = await cdp.evalJs(`window.__slideflowReadMultiPaneState().multiPane`);
      assert(
        mp.panes[2].documentId === studyIds.bId &&
          Math.abs(mp.panes[2].normalizedViewport.relativeZoom - p3ZoomRetained) < 0.02,
        'Pane 3 state was not retained across 2x2 -> 1x2 -> 2x2 toggle'
      );

      const shot1 = await cdp.shot('multipane_w1_2x2_crossdoc.png');
      recordWorkflow('W1_MultiPane_Indep_Linked_Swap_Retained', 'PASS', {
        p1ZoomIndep: Number(p1ZoomIndep.toFixed(3)),
        p3ZoomRetained: Number(p3ZoomRetained.toFixed(3)),
        pane3DocId: mp.panes[2].documentId,
        shot: shot1,
      });
    } catch (err) {
      recordWorkflow('W1_MultiPane_Indep_Linked_Swap_Retained', 'FAIL', { error: err.message });
    }

    // =========================================================================
    // W2: Duplicate-Slide Annotation, Highlighter, Partial Eraser & Undo Isolation
    // =========================================================================
    try {
      await cdp.evalJs(`[...document.querySelectorAll('button')].find(b => b.textContent?.includes('1×2 Split'))?.click()`);
      await sleep(200);
      // Put both pane-1 and pane-2 on StudyA slide 0
      await cdp.evalJs(`(() => {
        for (const [label, val] of [
          ['Pane 1 document', ${JSON.stringify(studyIds.aId)}],
          ['Pane 2 document', ${JSON.stringify(studyIds.aId)}],
          ['Pane 1 slide', '0'],
          ['Pane 2 slide', '0'],
        ]) {
          const sel = document.querySelector(\`select[aria-label="\${label}"]\`);
          if (!sel) continue;
          const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
          setter.call(sel, val);
          sel.dispatchEvent(new Event('change', { bubbles: true }));
        }
      })()`);
      await sleep(200);

      const p1Center = await getPaneCenter(cdp, 'pane-1');
      const p2Center = await getPaneCenter(cdp, 'pane-2');

      // Select Pen tool and draw on pane-1
      await cdp.evalJs(`document.querySelector('button[title^="Smooth Freehand Pen"]')?.click()`);
      await sleep(80);
      await dragMouse(cdp, p1Center.x - 40, p1Center.y, p1Center.x + 40, p1Center.y, 6);
      await sleep(120);

      // Select Highlighter tool and draw on pane-1
      await cdp.evalJs(`document.querySelector('button[title^="Smooth Highlighter"]')?.click()`);
      await sleep(80);
      await dragMouse(cdp, p1Center.x - 30, p1Center.y + 30, p1Center.x + 30, p1Center.y + 30, 6);
      await sleep(120);

      let state = await cdp.evalJs(`window.__slideflowReadMultiPaneState()`);
      const pane1Obj = state.multiPane.panes.find((p) => p.paneId === 'pane-1') ?? state.multiPane.panes[0];
      const pane2Obj = state.multiPane.panes.find((p) => p.paneId === 'pane-2') ?? state.multiPane.panes[1];
      const scope1 = pane1Obj.annotationScopeKey;
      const scope2 = pane2Obj.annotationScopeKey;
      assert(scope1 !== scope2, `Expected isolated scopes for duplicate slide, got ${scope1} vs ${scope2}`);
      assert((state.annotationsByScope[scope1]?.length ?? 0) === 2, `Expected 2 annotations in pane-1 (got ${state.annotationsByScope[scope1]?.length ?? 0})`);
      assert((state.annotationsByScope[scope2]?.length ?? 0) === 0, 'Duplicate slide in pane-2 leaked pane-1 ink!');

      // Draw Pen stroke on pane-2
      await cdp.evalJs(`document.querySelector('button[title^="Smooth Freehand Pen"]')?.click()`);
      await sleep(80);
      await dragMouse(cdp, p2Center.x - 35, p2Center.y, p2Center.x + 35, p2Center.y, 6);
      await sleep(120);
      state = await cdp.evalJs(`window.__slideflowReadMultiPaneState()`);
      const p2IdBefore = state.annotationsByScope[scope2]?.[0]?.id;
      assert(Boolean(p2IdBefore), 'Failed to draw on pane-2');

      // Partial/full Erase on pane-1 over pen stroke
      await cdp.evalJs(`document.querySelector('button[title^="Eraser"]')?.click()`);
      await sleep(80);
      await dragMouse(cdp, p1Center.x - 10, p1Center.y, p1Center.x + 10, p1Center.y, 5);
      await sleep(120);
      state = await cdp.evalJs(`window.__slideflowReadMultiPaneState()`);
      assert(
        state.annotationsByScope[scope2]?.length === 1 && state.annotationsByScope[scope2][0].id === p2IdBefore,
        'Erasing on pane-1 affected pane-2 annotation!'
      );

      // Switch back to Pan tool and focus pane-1 cleanly, then click Undo -> pane-2 must stay untouched
      await cdp.evalJs(`document.querySelector('button[title^="Pan / Navigate"]')?.click()`);
      await sleep(60);
      await cdp.call('Input.dispatchMouseEvent', { type: 'mousePressed', x: p1Center.x, y: p1Center.y, button: 'left', buttons: 1, clickCount: 1 });
      await cdp.call('Input.dispatchMouseEvent', { type: 'mouseReleased', x: p1Center.x, y: p1Center.y, button: 'left', buttons: 0, clickCount: 1 });
      await sleep(80);
      const p1BeforeUndoCount = state.annotationsByScope[scope1]?.length ?? 0;
      await cdp.evalJs(`document.querySelector('button[title^="Undo Annotation"]')?.click()`);
      await sleep(120);
      state = await cdp.evalJs(`window.__slideflowReadMultiPaneState()`);
      assert(
        (state.annotationsByScope[scope1]?.length ?? 0) !== p1BeforeUndoCount &&
          state.annotationsByScope[scope2]?.[0]?.id === p2IdBefore,
        'Scope-isolated undo failed on pane-1/pane-2'
      );

      // Return to Pan tool and verify Link Annotations toggle converges scopes
      await cdp.evalJs(`document.querySelector('button[title^="Pan / Navigate"]')?.click()`);
      await cdp.evalJs(`document.querySelector('[data-testid="multipane-sync-menu-btn"]')?.click()`);
      await sleep(100);
      await cdp.evalJs(`[...document.querySelectorAll('.sf-popover label')].find(l => l.textContent?.includes('Link Annotations'))?.querySelector('input')?.click()`);
      await sleep(120);
      const linkedState = await cdp.evalJs(`window.__slideflowReadMultiPaneState()`);
      assert(
        linkedState.multiPane.panes[0].annotationScopeKey === linkedState.multiPane.panes[1].annotationScopeKey,
        'Enabling Link Annotations did not unify canonical scope'
      );
      // Restore Link Annotations OFF & close popover
      await cdp.evalJs(`[...document.querySelectorAll('.sf-popover label')].find(l => l.textContent?.includes('Link Annotations'))?.querySelector('input')?.click()`);
      await cdp.evalJs(`document.querySelector('[data-testid="multipane-sync-menu-btn"]')?.click()`);
      await sleep(100);

      recordWorkflow('W2_DuplicateSlide_Annotation_Eraser_Undo_Isolation', 'PASS', {
        scope1,
        scope2,
        linkedCanonicalScope: linkedState.multiPane.panes[0].annotationScopeKey,
      });
    } catch (err) {
      recordWorkflow('W2_DuplicateSlide_Annotation_Eraser_Undo_Isolation', 'FAIL', { error: err.message });
    }

    // =========================================================================
    // W3: Audience 1x2 & 2x2 Mirroring + Cross-Doc + Reconnect No Single-Slide Flash
    // =========================================================================
    let audCdp = null;
    try {
      // Configure 2x2 with StudyB in pane-3
      await cdp.evalJs(`[...document.querySelectorAll('button')].find(b => b.textContent?.includes('2×2 Grid'))?.click()`);
      await sleep(200);
      await cdp.evalJs(`(() => {
        const sel = document.querySelector('select[aria-label="Pane 3 document"]');
        const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
        setter.call(sel, ${JSON.stringify(studyIds.bId)});
        sel.dispatchEvent(new Event('change', { bubbles: true }));
      })()`);
      await sleep(200);

      // Open Windowed Audience via Presenter -> More -> Windowed Audience, then return to Reading
      await cdp.evalJs(`[...document.querySelectorAll('button')].find(b => b.textContent?.trim() === 'Presenter')?.click()`);
      await sleep(200);
      const openAudienceAndConnect = async () => {
        await cdp.evalJs(`[...document.querySelectorAll('button')].find(b => b.textContent?.trim() === 'More')?.click()`);
        await sleep(100);
        await cdp.evalJs(`[...document.querySelectorAll('button[role="menuitem"]')].find(b => (b.textContent || '').includes('Windowed Audience'))?.click()`);
        const t = await waitForAudienceTarget(port, 10000);
        assert(t, 'Audience window failed to open');
        const ac = await connectTargetCdp(t.webSocketDebuggerUrl);
        for (let i = 0; i < 60; i++) {
          const ok = await ac.evalJs(`Boolean(window.__slideflowReadAudienceMultiPaneState && document.querySelector('[data-audience-root="1"]'))`);
          if (ok) break;
          await sleep(80);
        }
        return ac;
      };

      audCdp = await openAudienceAndConnect();
      await cdp.evalJs(`[...document.querySelectorAll('button')].find(b => b.textContent?.trim() === 'Reading')?.click()`);
      await sleep(250);

      // Install initial layout observer on Audience? Wait - verify current 2x2 first, then test 1x2, then reconnect into 2x2!
      const aud2x2 = await audCdp.evalJs(`(() => ({
        layoutAttr: document.querySelector('[data-audience-layout]')?.getAttribute('data-audience-layout'),
        paneCount: document.querySelectorAll('[data-audience-pane]').length,
        p3DocId: document.querySelector('[data-audience-pane="pane-3"]')?.getAttribute('data-pane-doc-id'),
        state: window.__slideflowReadAudienceMultiPaneState(),
      }))()`);
      assert(aud2x2.layoutAttr === '2x2' && aud2x2.paneCount === 4, `Audience failed 2x2 mirror: ${JSON.stringify(aud2x2)}`);
      assert(aud2x2.p3DocId === studyIds.bId, `Audience pane-3 cross-doc mismatch: ${aud2x2.p3DocId} vs ${studyIds.bId}`);

      const shot3 = await audCdp.shot('multipane_w3_audience_2x2.png');

      // Switch Studio to 1x2 and verify Audience switches to 1x2 with 2 panes
      await cdp.evalJs(`[...document.querySelectorAll('button')].find(b => b.textContent?.includes('1×2 Split'))?.click()`);
      await sleep(250);
      const aud1x2 = await audCdp.evalJs(`({
        layoutAttr: document.querySelector('[data-audience-layout]')?.getAttribute('data-audience-layout'),
        paneCount: document.querySelectorAll('[data-audience-pane]').length,
      })`);
      assert(aud1x2.layoutAttr === '1x2' && aud1x2.paneCount === 2, `Audience failed 1x2 mirror: ${JSON.stringify(aud1x2)}`);

      // Switch Studio back to 2x2, close Audience, reopen Audience, verify 2x2 immediately without 1x1 flash
      await cdp.evalJs(`[...document.querySelectorAll('button')].find(b => b.textContent?.includes('2×2 Grid'))?.click()`);
      await sleep(200);
      await audCdp.call('Page.close');
      audCdp.ws.close();
      audCdp = null;
      await sleep(300);

      await cdp.evalJs(`[...document.querySelectorAll('button')].find(b => b.textContent?.trim() === 'Presenter')?.click()`);
      await sleep(180);
      audCdp = await openAudienceAndConnect();
      const reconnectInfo = await audCdp.evalJs(`({
        layoutAttr: document.querySelector('[data-audience-layout]')?.getAttribute('data-audience-layout'),
        paneCount: document.querySelectorAll('[data-audience-pane]').length,
        p3DocId: document.querySelector('[data-audience-pane="pane-3"]')?.getAttribute('data-pane-doc-id'),
      })`);
      assert(
        reconnectInfo.layoutAttr === '2x2' && reconnectInfo.paneCount === 4 && reconnectInfo.p3DocId === studyIds.bId,
        `Audience reconnect did not hydrate 2x2 directly: ${JSON.stringify(reconnectInfo)}`
      );

      await cdp.evalJs(`[...document.querySelectorAll('button')].find(b => b.textContent?.trim() === 'Reading')?.click()`);
      await sleep(150);
      try {
        await audCdp.call('Page.close');
        audCdp.ws.close();
      } catch {}
      audCdp = null;

      recordWorkflow('W3_Audience_MultiPane_Mirror_And_Reconnect', 'PASS', {
        aud2x2PaneCount: aud2x2.paneCount,
        aud1x2PaneCount: aud1x2.paneCount,
        reconnectInfo,
        shot: shot3,
      });
    } catch (err) {
      if (audCdp) {
        try {
          audCdp.ws.close();
        } catch {}
      }
      recordWorkflow('W3_Audience_MultiPane_Mirror_And_Reconnect', 'FAIL', { error: err.message });
    }

    // Close split back to 1x1 before W4
    await cdp.evalJs(`[...document.querySelectorAll('button')].find(b => b.textContent?.includes('Close Split'))?.click()`);
    await sleep(150);

    // =========================================================================
    // W4: Real <video> Pixel-Verified Frame-Accurate Cine (30fps & 24fps)
    // =========================================================================
    const clip30 = videoManifest.find((m) => m.fileName === 'cine_cfr_30fps.webm');
    try {
      await dispatchDropFile(cdp, clip30.filePath);
      for (let i = 0; i < 40; i++) {
        const ok = await cdp.evalJs(`window.__slideflowReadTelemetry().openDocs.some(d => d.title.includes('cine_cfr_30fps')) && Boolean(document.querySelector('video'))`);
        if (ok) break;
        await sleep(100);
      }

      const sampleVideoExpr = `(() => {
        const v = document.querySelector('[data-split-pane="primary"] video');
        if (!v) return null;
        const c = document.createElement('canvas');
        c.width = 48;
        c.height = 48;
        const ctx = c.getContext('2d');
        ctx.drawImage(v, 0, 0, 48, 48);
        const px = ctx.getImageData(0, 0, 48, 48).data;
        let rSum = 0, gSum = 0, bSum = 0, hash = 2166136261;
        for (let i = 0; i < px.length; i += 4) {
          rSum += px[i]; gSum += px[i + 1]; bSum += px[i + 2];
          hash ^= px[i] ^ (px[i + 1] << 8);
          hash = Math.imul(hash, 16777619) >>> 0;
        }
        const n = px.length / 4;
        return {
          t: Number(v.currentTime.toFixed(6)),
          paused: v.paused,
          readyState: v.readyState,
          avgRgb: [Math.round(rSum / n), Math.round(gSum / n), Math.round(bSum / n)],
          hash,
        };
      })()`;

      // Wait until video has first decoded frame
      for (let i = 0; i < 40; i++) {
        const ready = await cdp.evalJs(`(() => { const v = document.querySelector('[data-split-pane="primary"] video'); return Boolean(v && v.readyState >= 2); })()`);
        if (ready) break;
        await sleep(80);
      }
      await sleep(120);
      const s0 = await cdp.evalJs(sampleVideoExpr);

      const waitVideoSettle = async () => {
        await cdp.evalJs(`new Promise((resolve) => {
          const v = document.querySelector('[data-split-pane="primary"] video');
          if (!v || !v.seeking) {
            requestAnimationFrame(() => setTimeout(resolve, 60));
            return;
          }
          v.addEventListener('seeked', () => requestAnimationFrame(() => setTimeout(resolve, 40)), { once: true });
          setTimeout(resolve, 500);
        })`);
      };

      await cdp.evalJs(`document.querySelector('[data-split-pane="primary"] button[aria-label="Step forward 1 frame"]')?.click()`);
      await waitVideoSettle();
      const s1 = await cdp.evalJs(sampleVideoExpr);
      assert(s1.hash !== s0.hash, `+1f produced identical frame pixels (${s0.hash})`);
      assert(Math.abs(s1.t - 1 / 30) <= 0.02, `+1f time mismatch: ${s1.t}`);

      await cdp.evalJs(`document.querySelector('[data-split-pane="primary"] button[aria-label="Step forward 1 frame"]')?.click()`);
      await waitVideoSettle();
      const s2 = await cdp.evalJs(sampleVideoExpr);
      assert(s2.hash !== s1.hash, 'Second +1f produced identical frame pixels');
      assert(Math.abs(s2.t - 2 / 30) <= 0.02, `Second +1f time mismatch: ${s2.t}`);

      await cdp.evalJs(`document.querySelector('[data-split-pane="primary"] button[aria-label="Step back 1 frame"]')?.click()`);
      await waitVideoSettle();
      const sBack = await cdp.evalJs(sampleVideoExpr);
      assert(sBack.hash === s1.hash && Math.abs(sBack.t - s1.t) <= 0.01, `-1f did not return cleanly to frame 1: sBack=${JSON.stringify(sBack)} vs s1=${JSON.stringify(s1)}`);

      await cdp.evalJs(`document.querySelector('[data-split-pane="primary"] button[aria-label="Step forward 5 frames"]')?.click()`);
      await waitVideoSettle();
      const s5 = await cdp.evalJs(sampleVideoExpr);
      assert(s5.hash !== sBack.hash && Math.abs(s5.t - 6 / 30) <= 0.025, `+5f time/pixel mismatch: ${JSON.stringify(s5)}`);

      // Play -> Freeze -> confirm paused + frozen aria-pressed=true -> Unfreeze
      await cdp.evalJs(`document.querySelector('[data-split-pane="primary"] button[aria-label="Play media"]')?.click()`);
      await sleep(160);
      await cdp.evalJs(`document.querySelector('[data-split-pane="primary"] button[aria-label="Freeze cine frame"]')?.click()`);
      await sleep(120);
      const freezeInfo = await cdp.evalJs(`({
        pressed: document.querySelector('[data-split-pane="primary"] button[aria-label="Freeze cine frame"]')?.getAttribute('aria-pressed'),
        paused: document.querySelector('[data-split-pane="primary"] video')?.paused,
      })`);
      assert(freezeInfo.pressed === 'true' && freezeInfo.paused === true, `Freeze failed: ${JSON.stringify(freezeInfo)}`);
      await cdp.evalJs(`document.querySelector('[data-split-pane="primary"] button[aria-label="Freeze cine frame"]')?.click()`);
      await sleep(80);

      // Switch FPS preset to 24 and step +1f -> verify ~1/24s increment
      await cdp.evalJs(`(() => {
        const sel = document.querySelector('[data-split-pane="primary"] select[aria-label="Video FPS preset"]');
        const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
        setter.call(sel, '24');
        sel.dispatchEvent(new Event('change', { bubbles: true }));
      })()`);
      await sleep(100);
      const tBefore24 = await cdp.evalJs(`document.querySelector('[data-split-pane="primary"] video')?.currentTime`);
      await cdp.evalJs(`document.querySelector('[data-split-pane="primary"] button[aria-label="Step forward 1 frame"]')?.click()`);
      await waitVideoSettle();
      const tAfter24 = await cdp.evalJs(`document.querySelector('[data-split-pane="primary"] video')?.currentTime`);
      const delta24 = tAfter24 - tBefore24;
      assert(Math.abs(delta24 - 1 / 24) <= 0.018, `24fps +1f delta expected ~0.0417s, got ${delta24}`);

      // Focus video transport bar & press ArrowRight -> steps video frame without changing slide!
      const focusedOk = await cdp.evalJs(`(() => {
        const el = document.querySelector('[data-split-pane="primary"] [data-media-transport="1"]');
        if (!el) return false;
        el.focus();
        return document.activeElement === el;
      })()`);
      assert(focusedOk, 'Failed to focus [data-media-transport="1"]');
      await sleep(60);
      const beforeArrowT = await cdp.evalJs(`document.querySelector('[data-split-pane="primary"] video')?.currentTime`);
      await cdp.call('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 });
      await cdp.call('Input.dispatchKeyEvent', { type: 'keyUp', key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 });
      await waitVideoSettle();
      const afterArrow = await cdp.evalJs(`({
        t: document.querySelector('[data-split-pane="primary"] video')?.currentTime,
        slideIdx: window.__slideflowReadMultiPaneState().multiPane.panes[0].slideIndex,
      })`);
      assert(afterArrow.t > beforeArrowT + 0.02 && afterArrow.slideIdx === 0, `Focused ArrowRight check failed: ${JSON.stringify(afterArrow)}`);

      const shot4 = await cdp.shot('multipane_w4_video_cine.png');

      // Also verify 60fps CFR +1f stepping (~1/60s) on real decoded frames in Electron
      const clip60 = videoManifest.find((m) => m.fileName === 'cine_cfr_60fps.webm');
      let delta60 = null;
      if (clip60) {
        try {
          await dispatchDropFile(cdp, clip60.filePath);
          for (let i = 0; i < 40; i++) {
            const ok = await cdp.evalJs(`window.__slideflowReadTelemetry().openDocs.some(d => d.title.includes('cine_cfr_60fps')) && Boolean(document.querySelector('[data-split-pane="primary"] video') && document.querySelector('[data-split-pane="primary"] video').readyState >= 2)`);
            if (ok) break;
            await sleep(100);
          }
          await sleep(100);
          await cdp.evalJs(`(() => {
            const sel = document.querySelector('[data-split-pane="primary"] select[aria-label="Video FPS preset"]');
            const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
            setter.call(sel, '60');
            sel.dispatchEvent(new Event('change', { bubbles: true }));
          })()`);
          await sleep(100);
          const s60_0 = await cdp.evalJs(sampleVideoExpr);
          await cdp.evalJs(`document.querySelector('[data-split-pane="primary"] button[aria-label="Step forward 1 frame"]')?.click()`);
          await waitVideoSettle();
          const s60_1 = await cdp.evalJs(sampleVideoExpr);
          delta60 = Number((s60_1.t - s60_0.t).toFixed(4));
          assert(s60_1.hash !== s60_0.hash, `60fps +1f produced identical frame pixels (${s60_0.hash})`);
          assert(Math.abs(delta60 - 1 / 60) <= 0.012, `60fps +1f delta expected ~0.0167s, got ${delta60}`);
        } finally {
          await cdp.evalJs(`document.querySelector('button[aria-label="Close cine_cfr_60fps"]')?.click()`);
          await sleep(180);
          await cdp.evalJs(`[...document.querySelectorAll('.sf-doc-tab')].find(el => el.textContent?.includes('cine_cfr_30fps'))?.click()`);
          await sleep(180);
          for (let i = 0; i < 30; i++) {
            const ready = await cdp.evalJs(`Boolean(document.querySelector('[data-split-pane="primary"] video') && document.querySelector('[data-split-pane="primary"] video').readyState >= 2)`);
            if (ready) break;
            await sleep(80);
          }
        }
      }

      recordWorkflow('W4_RealVideo_PixelVerified_Frame_Cine', 'PASS', {
        t0: s0.t,
        t1: s1.t,
        t2: s2.t,
        tBack: sBack.t,
        t5: s5.t,
        delta24: Number(delta24.toFixed(4)),
        delta60,
        hashChangedEveryStep: true,
        shot: shot4,
      });
    } catch (err) {
      recordWorkflow('W4_RealVideo_PixelVerified_Frame_Cine', 'FAIL', { error: err.message });
    }

    // =========================================================================
    // W5: Shared Blob URL Pool & Linked vs Unlinked Multi-Pane Video + Release
    // =========================================================================
    try {
      await cdp.call('Page.bringToFront');
      await sleep(100);
      await cdp.evalJs(`document.querySelector('button[title="Toggle 1x2 Split View"]')?.click()`);
      await sleep(350);

      // Put pane-2 on the exact same cine_cfr_30fps document/slide 0
      await cdp.evalJs(`(() => {
        const docs = window.__slideflowReadTelemetry().openDocs;
        const vidDocId = docs.find(d => d.title.includes('cine_cfr_30fps'))?.id;
        const sel = document.querySelector('select[aria-label="Pane 2 document"]');
        const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
        setter.call(sel, vidDocId);
        sel.dispatchEvent(new Event('change', { bubbles: true }));
      })()`);
      for (let i = 0; i < 30; i++) {
        const bothReady = await cdp.evalJs(`(() => {
          const v1 = document.querySelector('[data-pane-id="pane-1"] video');
          const v2 = document.querySelector('[data-pane-id="pane-2"] video');
          return Boolean(v1 && v1.readyState >= 1 && v2 && v2.readyState >= 1 && v1.currentSrc && v2.currentSrc);
        })()`);
        if (bothReady) break;
        await sleep(100);
      }

      const poolState = await cdp.evalJs(`(() => {
        const v1 = document.querySelector('[data-pane-id="pane-1"] video');
        const v2 = document.querySelector('[data-pane-id="pane-2"] video');
        return {
          blobUrlCount: window.__slideflowReadMultiPaneState().activeMediaBlobUrlCount,
          src1: v1?.currentSrc || null,
          src2: v2?.currentSrc || null,
          t1: v1?.currentTime ?? -1,
          t2: v2?.currentTime ?? -1,
        };
      })()`);
      assert(poolState.blobUrlCount === 1, `Expected activeMediaBlobUrlCount=1 across 2 panes, got ${poolState.blobUrlCount}`);
      assert(poolState.src1 && poolState.src1 === poolState.src2, 'Two panes of identical video did not share Blob URL');

      // Link Video Playback is OFF: step pane-1 +5f -> pane-2 must stay unchanged
      const t2Before = poolState.t2;
      await cdp.evalJs(`document.querySelector('[data-pane-id="pane-1"] button[aria-label="Step forward 5 frames"]')?.click()`);
      await sleep(220);
      const afterUnlinked = await cdp.evalJs(`({
        t1: document.querySelector('[data-pane-id="pane-1"] video')?.currentTime ?? -1,
        t2: document.querySelector('[data-pane-id="pane-2"] video')?.currentTime ?? -1,
      })`);
      assert(afterUnlinked.t1 > poolState.t1 + 0.1 && Math.abs(afterUnlinked.t2 - t2Before) < 0.02, `Unlinked video leaked across panes: ${JSON.stringify(afterUnlinked)}`);

      // Enable Link Video Playback -> step pane-1 +5f -> BOTH panes advance!
      await cdp.evalJs(`document.querySelector('[data-testid="multipane-sync-menu-btn"]')?.click()`);
      await sleep(100);
      await cdp.evalJs(`[...document.querySelectorAll('.sf-popover label')].find(l => l.textContent?.includes('Link Video Playback'))?.querySelector('input')?.click()`);
      await sleep(100);
      await cdp.evalJs(`document.querySelector('[data-testid="multipane-sync-menu-btn"]')?.click()`);
      await sleep(80);
      await cdp.evalJs(`document.querySelector('[data-pane-id="pane-1"] button[aria-label="Step forward 5 frames"]')?.click()`);
      await sleep(250);
      const afterLinked = await cdp.evalJs(`({
        t1: document.querySelector('[data-pane-id="pane-1"] video')?.currentTime ?? -1,
        t2: document.querySelector('[data-pane-id="pane-2"] video')?.currentTime ?? -1,
      })`);
      assert(afterLinked.t1 > afterUnlinked.t1 + 0.1 && afterLinked.t2 > t2Before + 0.1, `Linked video did not synchronize pane-2: ${JSON.stringify(afterLinked)}`);

      // Close cine_cfr_30fps doc tab -> assert activeMediaBlobUrlCount === 0!
      await cdp.evalJs(`document.querySelector('button[aria-label="Close cine_cfr_30fps"]')?.click()`);
      await sleep(300);
      const afterCloseCount = await cdp.evalJs(`window.__slideflowReadMultiPaneState().activeMediaBlobUrlCount`);
      assert(afterCloseCount === 0, `Expected activeMediaBlobUrlCount=0 after closing video doc, got ${afterCloseCount}`);

      recordWorkflow('W5_SharedBlobUrl_And_LinkedVideo_Cleanup', 'PASS', {
        initialSharedBlobCount: poolState.blobUrlCount,
        sharedSameSrc: true,
        unlinkedT2Preserved: t2Before,
        linkedT2AdvancedTo: Number(afterLinked.t2.toFixed(3)),
        afterCloseBlobCount: afterCloseCount,
      });
    } catch (err) {
      recordWorkflow('W5_SharedBlobUrl_And_LinkedVideo_Cleanup', 'FAIL', { error: err.message });
    }
  } finally {
    await session.close();
    try {
      fs.rmSync(userDataDir, { recursive: true, force: true });
    } catch {}
  }

  const passedCount = Object.values(workflows).filter((w) => w.status === 'PASS').length;
  const totalCount = Object.keys(workflows).length;
  const payload = {
    executedAt: new Date().toISOString(),
    appVersion: JSON.parse(fs.readFileSync(path.join(APP_ROOT, 'package.json'), 'utf8')).version,
    summary: { passed: passedCount, total: totalCount, allPassed: passedCount === totalCount },
    videoFixtures: videoManifest.map((m) => ({ ...m, filePath: path.basename(m.filePath) })),
    workflows,
    rendererExceptions: cdp.exceptions,
    rendererConsoleErrors: cdp.consoleErrors,
  };
  fs.writeFileSync(OUT_JSON, JSON.stringify(payload, null, 2));
  console.log(`\nSaved ${OUT_JSON} (${passedCount}/${totalCount} PASS, exceptions=${cdp.exceptions.length})`);
  if (passedCount !== totalCount || cdp.exceptions.length > 0) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
