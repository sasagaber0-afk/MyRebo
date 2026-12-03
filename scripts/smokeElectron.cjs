const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');

function resolveElectronBinary() {
  if (process.env.ELECTRON_BIN) {
    return process.env.ELECTRON_BIN;
  }
  return require('electron');
}

function getFreePort() {
  const envPort = Number(process.env.SMOKE_PORT);
  if (Number.isInteger(envPort) && envPort > 0 && envPort < 65536) {
    return Promise.resolve(envPort);
  }
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (!addr || typeof addr === 'string') {
        srv.close(() => reject(new Error('Failed to allocate ephemeral port')));
        return;
      }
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
          if (process.platform === 'win32' && child.pid) {
            spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
          } else {
            child.kill('SIGKILL');
          }
        } catch {
          // ignore
        }
      }
      setTimeout(resolve, 250).unref();
    };
    child.once('exit', () => resolve());
    try {
      child.kill(process.platform === 'win32' ? undefined : 'SIGTERM');
    } catch {
      forceKill();
      return;
    }
    setTimeout(forceKill, 2000).unref();
  });
}

async function run() {
  const electronBin = resolveElectronBinary();
  const appPath = process.cwd();
  const samplePptx = path.join(appPath, 'samples', 'SlideFlow_Showcase.pptx');
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'slideflow-smoke-'));
  const port = await getFreePort();
  const isCiSmoke = process.env.CI === 'true' || process.env.SLIDEFLOW_CI_SMOKE === '1';
  const electronFlags = [`--remote-debugging-port=${port}`, `--user-data-dir=${userDataDir}`];
  if (isCiSmoke) {
    electronFlags.push('--disable-gpu', '--no-sandbox');
  }

  let child = null;
  let ws = null;

  try {
    child = spawn(
      electronBin,
      [...electronFlags, appPath, samplePptx],
      {
        env: { ...process.env, SLIDEFLOW_SMOKE: '1' },
        stdio: ['ignore', 'pipe', 'pipe'],
      }
    );

    let stderr = '';
    child.stderr.on('data', (d) => {
      stderr += d.toString();
    });

    let targets = [];
    for (let i = 0; i < 60; i++) {
      await sleep(250);
      try {
        const list = await fetchTargets(port);
        if (Array.isArray(list) && list.some((t) => t.type === 'page' && t.url.includes('index.html'))) {
          targets = list;
          break;
        }
      } catch {
        // retry until DevTools listener is ready
      }
    }

    const pageTarget = targets.find(
      (t) => t.type === 'page' && t.url.includes('index.html') && !t.url.includes('#audience')
    );
    if (!pageTarget) {
      throw new Error(`Electron DevTools target did not appear. stderr:\n${stderr}`);
    }

    ws = new WebSocket(pageTarget.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve, { once: true });
      ws.addEventListener('error', reject, { once: true });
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
        for (let i = 0; i < 100; i++) {
          const ready =
            document.readyState === 'complete' &&
            Boolean(document.body) &&
            (document.getElementById('root')?.childElementCount ?? 0) > 0 &&
            (document.body.innerText || '').includes('SlideFlow_Showcase') &&
            Boolean(window.slideflow?.platform);
          if (ready) break;
          await sleep(150);
        }
        const loadWaitMs = Math.round(performance.now() - t0);
        const pendingDebug = await window.slideflow?.consumePendingFile?.();
        const platform = window.slideflow?.platform || null;
        const titleText = document.body?.innerText || '';
        let canvases = [];
        let nonZeroPixels = 0;
        for (let attempt = 0; attempt < 25; attempt++) {
          canvases = [...document.querySelectorAll('canvas')];
          const largeCanvases = canvases.filter((c) => c.width > 300 && c.height > 200);
          for (const c of largeCanvases) {
            const ctx = c.getContext('2d');
            if (!ctx) continue;
            const sample = ctx.getImageData(
              Math.floor(c.width / 2) - 40,
              Math.floor(c.height / 2) - 40,
              80,
              80
            ).data;
            let count = 0;
            for (let i = 3; i < sample.length; i += 4) {
              if (sample[i] > 0) count++;
            }
            if (count > nonZeroPixels) nonZeroPixels = count;
          }
          if (nonZeroPixels > 0) break;
          await sleep(150);
        }

        // Verify Floating Annotation / Smart Board Touch Lock button in Reading Mode
        const hasTouchLock = Boolean(document.querySelector('button[title*="Touch Lock"]'));

        // Switch to Edit Mode and test menus + 3600% zoom + inserting a shape
        const editBtn = [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Edit Mode');
        editBtn?.click();
        await sleep(300);
        const inspectorPre = document.querySelector('aside[aria-label="Slide information and inspector"]')?.innerText || '';
        const hasInspector = inspectorPre.toLowerCase().includes('slide layout');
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
        const z3600Item = [...document.querySelectorAll('button[role="menuitem"]')].find((b) =>
          b.textContent?.includes('3600%')
        );
        z3600Item?.click();
        await sleep(300);
        const zoomInputVal = document.querySelector('input[aria-label="Manual zoom percentage"]')?.value;

        // Insert a rectangle
        const rectBtn = document.querySelector('button[title="Insert Rectangle"]');
        rectBtn?.click();
        await sleep(350);
        const inspectorText =
          document.querySelector('aside[aria-label="Slide information and inspector"]')?.innerText || '';
        const hasShapeInspector = inspectorText.toLowerCase().includes('fill & stroke');

        // Switch to Presenter Mode & open Windowed Audience Output via More menu
        const presBtn = [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Presenter');
        presBtn?.click();
        await sleep(600);
        const presText = document.body.innerText.toLowerCase();
        const hasPresenter = presText.includes('speaker notes') && presText.includes('next slide');

        const moreBtn = [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'More');
        moreBtn?.click();
        await sleep(150);
        const winAudItem = [...document.querySelectorAll('button[role="menuitem"]')].find((b) =>
          b.textContent?.includes('Windowed Audience')
        );
        winAudItem?.click();

        return {
          loadedSampleTitle: titleText.includes('SlideFlow_Showcase'),
          loadWaitMs,
          pendingDebugNull: pendingDebug === null,
          platform,
          canvasCount: canvases.length,
          nonZeroPixels,
          hasTouchLock,
          hasInspector,
          hasMenus,
          hasSampleInFileMenu,
          zoomInputVal,
          hasShapeInspector,
          hasPresenter,
        };
      })()`,
    });

    if (checkResult.exceptionDetails) {
      throw new Error(
        `Smoke evaluate exception: ${
          checkResult.exceptionDetails.exception?.description || checkResult.exceptionDetails.text
        }`
      );
    }

    let hasAudienceWindow = false;
    for (let i = 0; i < 30; i++) {
      await sleep(250);
      const postTargets = await fetchTargets(port);
      if (postTargets.some((t) => t.type === 'page' && t.url.includes('#audience'))) {
        hasAudienceWindow = true;
        break;
      }
    }

    await callCdp('Runtime.evaluate', {
      returnByValue: true,
      awaitPromise: true,
      expression: `window.slideflow?.closeAudienceWindow?.()`,
    });
    await sleep(300);

    const v = { ...(checkResult.result?.value || {}), hasAudienceWindow, exceptions };
    console.log('Electron Smoke Test Result:', JSON.stringify(v, null, 2));

    if (
      !v.loadedSampleTitle ||
      !v.platform ||
      !v.pendingDebugNull ||
      v.nonZeroPixels === 0 ||
      !v.hasTouchLock ||
      !v.hasInspector ||
      !v.hasMenus ||
      !v.hasSampleInFileMenu ||
      v.zoomInputVal !== '3600%' ||
      !v.hasShapeInspector ||
      !v.hasPresenter ||
      !v.hasAudienceWindow ||
      exceptions.length > 0
    ) {
      throw new Error('Smoke verification failed assertions: ' + JSON.stringify(v));
    }

    await callCdp('Browser.close').catch(() => {});
  } finally {
    try {
      ws?.close();
    } catch {
      // ignore
    }
    await terminateChild(child);
    try {
      fs.rmSync(userDataDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 150 });
    } catch {
      // ignore transient OS temp-folder lock on teardown
    }
  }
}

run()
  .then(() => {
    process.exit(0);
  })
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
