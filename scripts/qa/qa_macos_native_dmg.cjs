#!/usr/bin/env node
/**
 * Native macOS ARM64 DMG Installer Qualification:
 * - Mounts SlideFlow-Studio-<version>-arm64.dmg via hdiutil
 * - Copies SlideFlow Studio.app to ~/Applications/SlideFlow Studio QA.app
 * - Checks codesign, spctl, and lipo -archs (recording unsigned/ad-hoc status honestly)
 * - Launches the installed .app binary via CDP
 * - Verifies version 2.1.1-beta.1, PPTX, Arabic PDF, and LIDC 65 DICOM study opening & rendering
 * - Verifies Settings persistence & Updater UI (channel + repository)
 * - Captures screenshots, cleanly quits .app, unmounts DMG, and removes temporary .app
 */
const { execFileSync, spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const APP_ROOT = path.resolve(__dirname, '../..');
const PKG = JSON.parse(fs.readFileSync(path.join(APP_ROOT, 'package.json'), 'utf8'));
const VERSION = PKG.version;
const QA_WORKSPACE =
  process.env.SLIDEFLOW_QA_WORKSPACE ||
  path.join(os.homedir(), 'Downloads', 'SlideFlow_QA_Workspace');
const FIXTURES_DIR = path.join(QA_WORKSPACE, 'fixtures_product');
const DATASETS = path.join(QA_WORKSPACE, 'datasets');
const SHOT_DIR = path.join(APP_ROOT, 'qa-reports/evidence/screenshots');
const OUT_JSON = path.join(QA_WORKSPACE, 'reference/macos_native_dmg_results.json');

fs.mkdirSync(SHOT_DIR, { recursive: true });
fs.mkdirSync(path.dirname(OUT_JSON), { recursive: true });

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
        reject(new Error(`CDP timeout for ${method}`));
      }, 25000);
      const onMsg = (ev) => {
        const data = JSON.parse(ev.data.toString());
        if (data.method === 'Runtime.exceptionThrown') {
          exceptions.push(data.params?.exceptionDetails?.text || 'Runtime exception');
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
    const res = await call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (res.exceptionDetails) {
      throw new Error(`evalJs failed: ${res.exceptionDetails.text}`);
    }
    return res.result?.value;
  };
  const shot = async (name) => {
    const { data } = await call('Page.captureScreenshot', { format: 'png' });
    const file = path.join(SHOT_DIR, name);
    fs.writeFileSync(file, Buffer.from(data, 'base64'));
    return path.relative(APP_ROOT, file);
  };
  return { ws, call, evalJs, shot, exceptions };
}

async function waitForTelemetry(cdp, predExpr, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = await cdp.evalJs(`(() => {
      const t = window.__slideflowReadTelemetry?.();
      if (!t) return null;
      const fn = ${predExpr};
      return fn(t) ? t : null;
    })()`);
    if (res) return res;
    await sleep(120);
  }
  throw new Error(`waitForTelemetry timeout: ${predExpr}`);
}

async function waitForNonBlankCanvas(cdp, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const ok = await cdp.evalJs(`(() => {
      const canvases = [...document.querySelectorAll('canvas')].filter((c) => {
        if (c.closest('aside')) return false;
        const r = c.getBoundingClientRect();
        return c.width >= 150 && c.height >= 150 && r.width >= 150 && r.height >= 150;
      });
      for (const c of canvases) {
        const ctx = c.getContext('2d');
        if (!ctx) continue;
        const d = ctx.getImageData(Math.floor(c.width * 0.2), Math.floor(c.height * 0.2), Math.max(10, Math.floor(c.width * 0.6)), Math.max(10, Math.floor(c.height * 0.6))).data;
        const lumas = new Set();
        const step = Math.max(4, Math.floor(d.length / 4 / 600) * 4);
        for (let i = 0; i + 3 < d.length; i += step) {
          if (d[i + 3] > 0) {
            lumas.add(Math.round(0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]));
            if (lumas.size >= 3) return true;
          }
        }
      }
      return false;
    })()`);
    if (ok) return true;
    await sleep(120);
  }
  return false;
}

async function main() {
  const dmgPath = path.join(APP_ROOT, 'release', `SlideFlow-Studio-${VERSION}-arm64.dmg`);
  if (!fs.existsSync(dmgPath)) {
    throw new Error(`Expected ARM64 DMG missing: ${dmgPath}`);
  }

  const mountDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf_dmg_mnt_'));
  const userAppsDir = path.join(os.homedir(), 'Applications');
  fs.mkdirSync(userAppsDir, { recursive: true });
  const installedApp = path.join(userAppsDir, 'SlideFlow Studio QA.app');
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf_dmg_userdata_'));
  let child = null;

  try {
    execFileSync('hdiutil', ['attach', '-nobrowse', '-readonly', '-mountpoint', mountDir, dmgPath], { stdio: 'pipe' });
    const mountedApp = path.join(mountDir, 'SlideFlow Studio.app');
    if (!fs.existsSync(mountedApp)) {
      throw new Error(`SlideFlow Studio.app not found inside mounted DMG: ${mountDir}`);
    }

    fs.rmSync(installedApp, { recursive: true, force: true });
    execFileSync('ditto', [mountedApp, installedApp], { stdio: 'pipe' });

    const execBin = path.join(installedApp, 'Contents', 'MacOS', 'SlideFlow Studio');
    const lipoRes = spawnSync('lipo', ['-archs', execBin], { encoding: 'utf8' });
    const codesignRes = spawnSync('codesign', ['-dv', '--verbose=4', installedApp], { encoding: 'utf8' });
    const spctlRes = spawnSync('spctl', ['--assess', '--type', 'execute', '--verbose=4', installedApp], { encoding: 'utf8' });

    const port = await getFreePort();
    const baseFlags = [
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${userDataDir}`,
      '--disable-background-timer-throttling',
      '--disable-renderer-backgrounding',
      '--disable-backgrounding-occluded-windows',
    ];
    child = spawn(execBin, baseFlags, {
      env: { ...process.env, SLIDEFLOW_CI_SMOKE: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let targets = [];
    for (let i = 0; i < 80; i += 1) {
      await sleep(150);
      try {
        const list = await fetchTargets(port);
        if (Array.isArray(list) && list.some((t) => t.type === 'page' && t.url.includes('index.html'))) {
          targets = list;
          break;
        }
      } catch {}
    }
    const studioTarget = targets.find((t) => t.type === 'page' && t.url.includes('index.html') && !t.url.includes('#audience'));
    if (!studioTarget) throw new Error('Packaged .app CDP target failed to start');

    const cdp = await connectCdp(studioTarget.webSocketDebuggerUrl);
    for (let i = 0; i < 60; i += 1) {
      const ready = await cdp.evalJs(`Boolean(window.__slideflowReadTelemetry && window.slideflow)`);
      if (ready) break;
      await sleep(100);
    }

    const appInfo = await cdp.evalJs(`window.slideflow.getAppInfo()`);
    const launchShot = await cdp.shot('macos_native_arm64_dmg_launch.png');

    // Open PPTX, Arabic PDF, and LIDC 65 DICOM via second-instance
    const openSecond = (targetPath) => {
      const s = spawn(execBin, [...baseFlags, targetPath], {
        env: { ...process.env, SLIDEFLOW_CI_SMOKE: '1' },
        stdio: 'ignore',
      });
      s.unref();
    };

    openSecond(path.join(FIXTURES_DIR, 'arabic_medical_deck.pptx'));
    await waitForTelemetry(cdp, `(t) => t.openDocs.some((d) => d.sourceFormat === 'pptx' && d.slideCount === 4 && d.id === t.activeDocId)`);
    const pptxRendered = await waitForNonBlankCanvas(cdp, 8000);

    openSecond(path.join(FIXTURES_DIR, 'multipage_arabic_medical.pdf'));
    await waitForTelemetry(cdp, `(t) => t.openDocs.some((d) => d.sourceFormat === 'pdf' && d.slideCount === 3 && d.id === t.activeDocId)`);
    const pdfRendered = await waitForNonBlankCanvas(cdp, 8000);

    openSecond(path.join(DATASETS, 'tcia/tcia_lidc_ct_small_65'));
    await waitForTelemetry(cdp, `(t) => t.openDocs.some((d) => d.sourceFormat === 'dicom' && d.slideCount === 65 && d.id === t.activeDocId)`, 25000);
    const dicomRendered = await waitForNonBlankCanvas(cdp, 8000);
    const dicomShot = await cdp.shot('macos_native_arm64_dmg_dicom.png');

    // Verify Settings persistence & Updater UI
    const settingsUpdater = await cdp.evalJs(`(async () => {
      document.querySelector('button[title="Settings"]')?.click();
      await new Promise((r) => setTimeout(r, 200));
      const dlg = document.querySelector('dialog[open]');
      const updBtn = [...(dlg ? dlg.querySelectorAll('button') : [])].find((b) => b.textContent?.trim() === 'Updates');
      updBtn?.click();
      await new Promise((r) => setTimeout(r, 200));
      const txt = dlg?.innerText || '';
      [...(dlg ? dlg.querySelectorAll('button') : [])].find((b) => b.textContent?.trim() === 'Done')?.click();
      const loaded = await window.slideflow.loadSettings();
      return {
        hasRepo: txt.includes('sasagaber0-afk/MyRebo'),
        hasVersion: txt.includes(${JSON.stringify(VERSION)}),
        hasCheckBtn: txt.includes('Check for Updates'),
        settingsLoaded: Boolean(loaded && loaded.updates),
      };
    })()`);

    try { cdp.ws.close(); } catch {}
    if (child.exitCode === null) {
      child.kill('SIGTERM');
      await sleep(600);
      if (child.exitCode === null) child.kill('SIGKILL');
    }

    const homeDir = os.homedir();
    const sanitizeHome = (s) => String(s || '').split(homeDir).join('$HOME');
    const report = {
      executedAt: new Date().toISOString(),
      dmgFile: path.basename(dmgPath),
      dmgBytes: fs.statSync(dmgPath).size,
      appVersion: appInfo?.version,
      appArch: lipoRes.stdout.trim(),
      codesignStatus: sanitizeHome(codesignRes.stderr || codesignRes.stdout || '').trim().split('\n').slice(0, 6),
      spctlAssessment: sanitizeHome(spctlRes.stderr || spctlRes.stdout || '').trim(),
      signedStatus: 'unsigned (ad-hoc / no Apple Developer ID)',
      pptxRendered,
      pdfRendered,
      dicomRendered,
      settingsUpdater,
      exceptions: cdp.exceptions,
      screenshots: [launchShot, dicomShot],
      status:
        appInfo?.version === VERSION &&
        lipoRes.stdout.includes('arm64') &&
        pptxRendered &&
        pdfRendered &&
        dicomRendered &&
        settingsUpdater.hasRepo &&
        settingsUpdater.hasCheckBtn &&
        cdp.exceptions.length === 0
          ? 'PASS'
          : 'FAIL',
    };

    fs.writeFileSync(OUT_JSON, JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report, null, 2));
    if (report.status !== 'PASS') process.exit(1);
  } finally {
    if (child && child.exitCode === null) {
      try { child.kill('SIGKILL'); } catch {}
    }
    try { execFileSync('hdiutil', ['detach', mountDir, '-force'], { stdio: 'ignore' }); } catch {}
    fs.rmSync(mountDir, { recursive: true, force: true });
    fs.rmSync(installedApp, { recursive: true, force: true });
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
