const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const electronBin = require('electron');
const appPath = process.cwd();
const samplePptx = path.join(appPath, 'samples', 'SlideFlow_Showcase.pptx');
const userDataDir = '/tmp/slideflow-smoke-userdata';
fs.rmSync(userDataDir, { recursive: true, force: true });

const port = 9337;
const child = spawn(
  electronBin,
  [`--remote-debugging-port=${port}`, `--user-data-dir=${userDataDir}`, appPath, samplePptx],
  {
    env: { ...process.env, SLIDEFLOW_SMOKE: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  }
);

let stderr = '';
child.stderr.on('data', (d) => {
  stderr += d.toString();
});

async function getTargets() {
  const res = await fetch(`http://127.0.0.1:${port}/json/list`);
  if (!res.ok) return [];
  return res.json();
}

async function run() {
  let targets = [];
  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 250));
    try {
      const list = await getTargets();
      if (Array.isArray(list) && list.some((t) => t.type === 'page' && t.url.includes('index.html'))) {
        targets = list;
        break;
      }
    } catch {
      // retry
    }
  }

  const pageTarget = targets.find((t) => t.type === 'page' && t.url.includes('index.html') && !t.url.includes('#audience'));
  if (!pageTarget) {
    throw new Error(`Electron DevTools target did not appear. stderr:\n${stderr}`);
  }

  const ws = new WebSocket(pageTarget.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve);
    ws.addEventListener('error', reject);
  });

  const exceptions = [];
  let reqId = 1;
  const callCdp = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = reqId++;
      const onMsg = (ev) => {
        const data = JSON.parse(ev.data.toString());
        if (data.method === 'Runtime.exceptionThrown') {
          exceptions.push(data.params?.exceptionDetails?.text || 'Runtime exception');
        }
        if (data.id === id) {
          ws.removeEventListener('message', onMsg);
          if (data.error) reject(new Error(data.error.message));
          else resolve(data.result);
        }
      };
      ws.addEventListener('message', onMsg);
      ws.send(JSON.stringify({ id, method, params }));
    });

  await callCdp('Runtime.enable');

  const checkResult = await callCdp('Runtime.evaluate', {
    returnByValue: true,
    awaitPromise: true,
    expression: `(async () => {
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      const t0 = performance.now();
      for (let i = 0; i < 40; i++) {
        if (document.body.innerText.includes('SlideFlow_Showcase')) break;
        await sleep(150);
      }
      const loadWaitMs = Math.round(performance.now() - t0);
      const pendingDebug = await window.slideflow?.consumePendingFile?.();
      const titleText = document.body.innerText;
      const canvases = [...document.querySelectorAll('canvas')];
      const mainCanvas = canvases.find((c) => c.width > 300 && c.height > 200);
      let nonZeroPixels = 0;
      if (mainCanvas) {
        const ctx = mainCanvas.getContext('2d');
        const sample = ctx.getImageData(Math.floor(mainCanvas.width / 2) - 40, Math.floor(mainCanvas.height / 2) - 40, 80, 80).data;
        for (let i = 3; i < sample.length; i += 4) {
          if (sample[i] > 0) nonZeroPixels++;
        }
      }

      // Switch to Edit Mode and test menus + 3600% zoom + inserting a shape
      const editBtn = [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Edit Mode');
      editBtn?.click();
      await sleep(300);
      const hasInspector = document.body.innerText.includes('SLIDE LAYOUT');
      const hasMenus = ['File', 'Insert', 'Format', 'Arrange', 'View'].every((lbl) =>
        [...document.querySelectorAll('button')].some((b) => b.textContent?.trim() === lbl)
      );

      // Open File menu and verify sample decks are listed
      const fileMenuBtn = [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'File');
      fileMenuBtn?.click();
      await sleep(150);
      const hasSampleInFileMenu = document.body.innerText.includes('Sample: SlideFlow_Showcase.pptx');
      fileMenuBtn?.click();
      await sleep(100);

      // Use View menu -> Zoom 3600% (Max) to test menu + 3600% zoom cleanly
      const viewBtn = [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'View');
      viewBtn?.click();
      await sleep(150);
      const z3600Item = [...document.querySelectorAll('button[role="menuitem"]')].find((b) => b.textContent?.includes('3600%'));
      z3600Item?.click();
      await sleep(300);
      const zoomInputVal = document.querySelector('input[aria-label="Manual zoom percentage"]')?.value;

      // Insert a rectangle
      const rectBtn = document.querySelector('button[title="Insert Rectangle"]');
      rectBtn?.click();
      await sleep(350);
      const inspectorText = document.querySelector('aside[aria-label="Slide information and inspector"]')?.innerText || '';
      const hasShapeInspector = inspectorText.includes('FILL & BORDER');

      // Switch to Smart Board mode
      const sbBtn = [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Smart Board');
      sbBtn?.click();
      await sleep(250);
      const hasTouchLock = document.body.innerText.includes('Touch Active') || document.body.innerText.includes('Touch Locked');

      // Switch to Presenter Mode & launch windowed Audience Display
      const presBtn = [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Presenter');
      presBtn?.click();
      await sleep(600);
      const hasPresenter = document.body.innerText.includes('SPEAKER NOTES') && document.body.innerText.includes('NEXT SLIDE PREVIEW');
      const winAudBtn = [...document.querySelectorAll('button')].find((b) => b.textContent?.includes('Windowed Audience'));
      winAudBtn?.click();
      await sleep(900);

      return {
        loadedSampleTitle: titleText.includes('SlideFlow_Showcase'),
        loadWaitMs,
        pendingDebugNull: pendingDebug === null,
        titleSnippet: titleText.slice(0, 260),
        inspectorSnippet: inspectorText.slice(0, 220),
        canvasCount: canvases.length,
        nonZeroPixels,
        hasInspector,
        hasMenus,
        hasSampleInFileMenu,
        zoomInputVal,
        hasShapeInspector,
        hasTouchLock,
        hasPresenter,
      };
    })()`,
  });

  const postTargets = await getTargets();
  const hasAudienceWindow = postTargets.some((t) => t.type === 'page' && t.url.includes('#audience'));
  const v = { ...checkResult.result.value, hasAudienceWindow, exceptions };
  console.log('Electron Smoke Test Result:', JSON.stringify(v, null, 2));

  if (
    !v.loadedSampleTitle ||
    v.nonZeroPixels === 0 ||
    !v.hasInspector ||
    !v.hasMenus ||
    !v.hasSampleInFileMenu ||
    v.zoomInputVal !== '3600%' ||
    !v.hasShapeInspector ||
    !v.hasTouchLock ||
    !v.hasPresenter ||
    !v.hasAudienceWindow ||
    exceptions.length > 0
  ) {
    throw new Error('Smoke verification failed assertions: ' + JSON.stringify(v));
  }

  ws.close();
  child.kill('SIGTERM');
  fs.rmSync(userDataDir, { recursive: true, force: true });
  process.exit(0);
}

run().catch((err) => {
  console.error(err);
  child.kill('SIGKILL');
  process.exit(1);
});
