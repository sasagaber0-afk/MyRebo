#!/usr/bin/env node
/**
 * Windows x64 Native CI Installer & Runtime Qualification
 * Runs on GitHub Actions windows-latest runner after `npm run package:win`:
 * 1. Silent NSIS install (/S /D=<installDir>)
 * 2. Verifies SlideFlow Studio.exe & desktop/start-menu shortcuts
 * 3. Generates runtime PPTX, PDF, and DICOM fixtures under Unicode + Arabic folder & file paths
 * 4. Launches installed SlideFlow Studio.exe with CDP (falls back to --disable-gpu --no-sandbox only if GPU launch fails)
 * 5. Opens Unicode/Arabic PPTX, PDF, and DICOM via second-instance and verifies non-blank rendering
 * 6. Exercises autosave/recovery IPC & Settings persistence across restart
 * 7. Captures screenshots & JSON evidence in windows-ci-evidence/ and runs silent NSIS uninstall
 */
const { execFileSync, spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const JSZip = require('jszip');
const { PDFDocument, StandardFonts, rgb } = require('pdf-lib');

const APP_ROOT = path.resolve(__dirname, '../..');
const PKG = JSON.parse(fs.readFileSync(path.join(APP_ROOT, 'package.json'), 'utf8'));
const VERSION = PKG.version;
const EVIDENCE_DIR = path.join(APP_ROOT, 'windows-ci-evidence');
fs.mkdirSync(EVIDENCE_DIR, { recursive: true });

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
    const file = path.join(EVIDENCE_DIR, name);
    fs.writeFileSync(file, Buffer.from(data, 'base64'));
    return name;
  };
  return { ws, call, evalJs, shot, exceptions };
}

async function waitForTelemetry(cdp, predExpr, timeoutMs = 25000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = await cdp.evalJs(`(() => {
      const t = window.__slideflowReadTelemetry?.();
      if (!t) return null;
      const fn = ${predExpr};
      return fn(t) ? t : null;
    })()`);
    if (res) return res;
    await sleep(150);
  }
  throw new Error(`waitForTelemetry timeout: ${predExpr}`);
}

async function waitForNonBlankCanvas(cdp, timeoutMs = 10000) {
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
    await sleep(150);
  }
  return false;
}

function buildMinimalExplicitVrDicomBuffer() {
  const parts = [];
  parts.push(Buffer.alloc(128, 0));
  parts.push(Buffer.from('DICM', 'ascii'));

  const writeTagExplicitShort = (group, elem, vr, payload) => {
    const hdr = Buffer.alloc(8);
    hdr.writeUInt16LE(group, 0);
    hdr.writeUInt16LE(elem, 2);
    hdr.write(vr, 4, 2, 'ascii');
    hdr.writeUInt16LE(payload.length, 6);
    parts.push(hdr, payload);
  };
  const writeTagExplicitLong = (group, elem, vr, payload) => {
    const hdr = Buffer.alloc(12);
    hdr.writeUInt16LE(group, 0);
    hdr.writeUInt16LE(elem, 2);
    hdr.write(vr, 4, 2, 'ascii');
    hdr.writeUInt16LE(0, 6);
    hdr.writeUInt32LE(payload.length, 8);
    parts.push(hdr, payload);
  };
  const strBuf = (s) => Buffer.from(s.length % 2 === 1 ? `${s} ` : s, 'ascii');
  const u16Buf = (n) => {
    const b = Buffer.alloc(2);
    b.writeUInt16LE(n, 0);
    return b;
  };

  // (0002,0010) TransferSyntaxUID = Explicit VR Little Endian
  writeTagExplicitShort(0x0002, 0x0010, 'UI', Buffer.from('1.2.840.10008.1.2.1\0', 'ascii'));
  // (0008,0060) Modality = CT
  writeTagExplicitShort(0x0008, 0x0060, 'CS', strBuf('CT'));
  // (0020,000E) SeriesInstanceUID
  writeTagExplicitShort(0x0020, 0x000e, 'UI', Buffer.from('1.2.826.0.1.3680043.2.1125.9999.1\0', 'ascii'));
  // (0020,0013) InstanceNumber = 1
  writeTagExplicitShort(0x0020, 0x0013, 'IS', strBuf('1'));
  // (0028,0002) SamplesPerPixel = 1
  writeTagExplicitShort(0x0028, 0x0002, 'US', u16Buf(1));
  // (0028,0004) PhotometricInterpretation = MONOCHROME2
  writeTagExplicitShort(0x0028, 0x0004, 'CS', strBuf('MONOCHROME2'));
  // (0028,0010) Rows = 64, (0028,0011) Columns = 64
  writeTagExplicitShort(0x0028, 0x0010, 'US', u16Buf(64));
  writeTagExplicitShort(0x0028, 0x0011, 'US', u16Buf(64));
  // (0028,0100) BitsAllocated = 16, (0028,0101) BitsStored = 12, (0028,0102) HighBit = 11, (0028,0103) PixelRepresentation = 0
  writeTagExplicitShort(0x0028, 0x0100, 'US', u16Buf(16));
  writeTagExplicitShort(0x0028, 0x0101, 'US', u16Buf(12));
  writeTagExplicitShort(0x0028, 0x0102, 'US', u16Buf(11));
  writeTagExplicitShort(0x0028, 0x0103, 'US', u16Buf(0));
  // (0028,1050) WindowCenter = 400, (0028,1051) WindowWidth = 800
  writeTagExplicitShort(0x0028, 0x1050, 'DS', strBuf('400'));
  writeTagExplicitShort(0x0028, 0x1051, 'DS', strBuf('800'));

  const pixels = Buffer.alloc(64 * 64 * 2);
  for (let y = 0; y < 64; y += 1) {
    for (let x = 0; x < 64; x += 1) {
      const dist = Math.hypot(x - 32, y - 32);
      const val = dist < 22 ? Math.round(700 - dist * 20) : 80;
      pixels.writeUInt16LE(val, (y * 64 + x) * 2);
    }
  }
  writeTagExplicitLong(0x7fe0, 0x0010, 'OW', pixels);
  return Buffer.concat(parts);
}

async function createUnicodeFixtures(baseDir) {
  const unicodeDir = path.join(baseDir, 'دراسة_سريرية_CT_اختبار_αβ');
  fs.mkdirSync(unicodeDir, { recursive: true });

  // 1) Minimal PPTX
  const zip = new JSZip();
  zip.file('[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/><Override PartName="/ppt/slides/slide1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/></Types>`);
  zip.file('_rels/.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/></Relationships>`);
  zip.file('ppt/presentation.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:presentation xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst><p:sldSz cx="12192000" cy="6858000"/></p:presentation>`);
  zip.file('ppt/_rels/presentation.xml.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/></Relationships>`);
  zip.file('ppt/slides/slide1.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cSld><p:bg><p:bgPr><a:solidFill><a:srgbClr val="F1F5F9"/></a:solidFill></p:bgPr></p:bg><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/><p:sp><p:nvSpPr><p:cNvPr id="2" name="Box"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="914400" y="914400"/><a:ext cx="9144000" cy="2743200"/></p:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="0369A1"/></a:solidFill></p:spPr><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="en-US" sz="2800"><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill></a:rPr><a:t>Windows Native CI Verification — تشخيص الصدر</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`);
  const pptxPath = path.join(unicodeDir, 'فحص_الصدر_αβ.pptx');
  fs.writeFileSync(pptxPath, await zip.generateAsync({ type: 'nodebuffer' }));

  // 2) Minimal PDF
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.HelveticaBold);
  const page = doc.addPage([612, 792]);
  page.drawRectangle({ x: 40, y: 660, width: 532, height: 64, color: rgb(0.05, 0.25, 0.45) });
  page.drawRectangle({ x: 72, y: 280, width: 468, height: 240, color: rgb(0.08, 0.36, 0.62) });
  page.drawRectangle({ x: 110, y: 330, width: 392, height: 140, color: rgb(0.95, 0.98, 1) });
  page.drawText('SlideFlow Studio Windows x64 Native CI Qualification', {
    x: 56,
    y: 684,
    size: 16,
    font,
    color: rgb(1, 1, 1),
  });
  page.drawText('CT Chest & DICOM Viewer Verification', {
    x: 132,
    y: 394,
    size: 15,
    font,
    color: rgb(0.05, 0.2, 0.35),
  });
  const pdfPath = path.join(unicodeDir, 'تقرير_الأشعة_αβ.pdf');
  fs.writeFileSync(pdfPath, Buffer.from(await doc.save()));

  // 3) Minimal DICOM
  const dicomDir = path.join(unicodeDir, 'حزمة_DICOM_αβ');
  fs.mkdirSync(dicomDir, { recursive: true });
  const dcmPath = path.join(dicomDir, 'slice_0001_اختبار.dcm');
  fs.writeFileSync(dcmPath, buildMinimalExplicitVrDicomBuffer());

  return { unicodeDir, pptxPath, pdfPath, dicomDir };
}

async function launchInstalledExe(exePath, port, userDataDir, useSoftwareFallback) {
  const flags = [
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${userDataDir}`,
    '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding',
    '--disable-backgrounding-occluded-windows',
    ...(useSoftwareFallback ? ['--disable-gpu', '--no-sandbox'] : []),
  ];
  const child = spawn(exePath, flags, {
    env: { ...process.env, SLIDEFLOW_CI_SMOKE: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let targets = [];
  for (let i = 0; i < 80; i += 1) {
    await sleep(200);
    try {
      const list = await fetchTargets(port);
      if (Array.isArray(list) && list.some((t) => t.type === 'page' && t.url.includes('index.html'))) {
        targets = list;
        break;
      }
    } catch {}
  }
  const target = targets.find((t) => t.type === 'page' && t.url.includes('index.html') && !t.url.includes('#audience'));
  if (!target) {
    try { child.kill('SIGKILL'); } catch {}
    return null;
  }
  return { child, target, flags };
}

async function main() {
  if (process.platform !== 'win32') {
    throw new Error('ci_verify_windows_native.cjs must run on Windows (win32)');
  }
  const installerPath = path.join(APP_ROOT, 'release', `SlideFlow-Studio-Setup-${VERSION}-x64.exe`);
  if (!fs.existsSync(installerPath)) {
    throw new Error(`Windows installer not found: ${installerPath}`);
  }

  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sf_win_ci_'));
  const installDir = path.join(tempRoot, 'installed_app');
  const userDataDir = path.join(tempRoot, 'userdata');
  const fixtureRoot = path.join(tempRoot, 'fixtures');
  fs.mkdirSync(userDataDir, { recursive: true });
  fs.mkdirSync(fixtureRoot, { recursive: true });

  let child = null;
  try {
    // 1. Silent NSIS per-user install
    execFileSync(installerPath, ['/S', `/D=${installDir}`], { stdio: 'inherit', timeout: 120000 });
    const exePath = path.join(installDir, 'SlideFlow Studio.exe');
    const uninstallerPath = path.join(installDir, 'Uninstall SlideFlow Studio.exe');
    if (!fs.existsSync(exePath)) {
      throw new Error(`Installed executable missing after NSIS /S: ${exePath}`);
    }

    const desktopShortcut = path.join(os.homedir(), 'Desktop', 'SlideFlow Studio.lnk');
    const startMenuShortcut = path.join(
      process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'),
      'Microsoft', 'Windows', 'Start Menu', 'Programs', 'SlideFlow Studio.lnk'
    );

    const fixtures = await createUnicodeFixtures(fixtureRoot);

    // 2. Launch installed EXE with CDP (GPU first, software fallback if needed)
    let port = await getFreePort();
    let launchMode = 'gpu';
    let launched = await launchInstalledExe(exePath, port, userDataDir, false);
    if (!launched) {
      launchMode = 'software-fallback';
      port = await getFreePort();
      launched = await launchInstalledExe(exePath, port, userDataDir, true);
    }
    if (!launched) {
      throw new Error('SlideFlow Studio.exe failed to expose CDP target in both GPU and software modes');
    }
    child = launched.child;

    const cdp = await connectCdp(launched.target.webSocketDebuggerUrl);
    for (let i = 0; i < 60; i += 1) {
      const ready = await cdp.evalJs(`Boolean(window.__slideflowReadTelemetry && window.slideflow)`);
      if (ready) break;
      await sleep(100);
    }

    const appInfo = await cdp.evalJs(`window.slideflow.getAppInfo()`);
    const gpuInfo = await cdp.evalJs(`(() => {
      const c = document.createElement('canvas');
      const gl = c.getContext('webgl2') || c.getContext('webgl');
      const ext = gl?.getExtension('WEBGL_debug_renderer_info');
      return {
        glVendor: ext && gl ? gl.getParameter(ext.UNMASKED_VENDOR_WEBGL) : gl?.getParameter(gl.VENDOR) ?? null,
        glRenderer: ext && gl ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl?.getParameter(gl.RENDERER) ?? null,
      };
    })()`);
    const launchShot = await cdp.shot('win_native_launch.png');

    const openSecond = (argPath) => {
      const s = spawn(exePath, [...launched.flags, argPath], {
        env: { ...process.env, SLIDEFLOW_CI_SMOKE: '1' },
        stdio: 'ignore',
      });
      s.unref();
    };

    // Open Unicode/Arabic PPTX, PDF, and DICOM
    openSecond(fixtures.pptxPath);
    await waitForTelemetry(cdp, `(t) => t.openDocs.some((d) => d.sourceFormat === 'pptx' && d.id === t.activeDocId)`);
    const pptxRendered = await waitForNonBlankCanvas(cdp, 10000);

    openSecond(fixtures.pdfPath);
    await waitForTelemetry(cdp, `(t) => t.openDocs.some((d) => d.sourceFormat === 'pdf' && d.id === t.activeDocId)`);
    const pdfRendered = await waitForNonBlankCanvas(cdp, 10000);

    openSecond(fixtures.dicomDir);
    await waitForTelemetry(cdp, `(t) => t.openDocs.some((d) => d.sourceFormat === 'dicom' && d.id === t.activeDocId)`);
    const dicomRendered = await waitForNonBlankCanvas(cdp, 10000);
    const dicomShot = await cdp.shot('win_native_unicode_dicom.png');

    // Autosave / Recovery IPC round-trip + Settings save
    const recoveryCheck = await cdp.evalJs(`(async () => {
      await window.slideflow.writeRecovery({
        docId: 'win_ci_rec',
        title: 'فحص_الصدر_αβ',
        savedAt: Date.now(),
        documentJson: JSON.stringify({ id: 'win_ci_rec', title: 'win_ci_rec', slides: [{ id: 's1' }] }),
      });
      const list = await window.slideflow.listRecoveries();
      const found = list.some((r) => r.docId === 'win_ci_rec');
      await window.slideflow.clearRecovery('win_ci_rec');
      const cur = await window.slideflow.loadSettings();
      await window.slideflow.saveSettings({ ...cur, grid: { ...cur.grid, showDiagnostics: true } });
      return { found };
    })()`);

    try { cdp.ws.close(); } catch {}
    spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    child = null;
    await sleep(600);

    // Restart EXE on same userDataDir to prove settings persisted
    port = await getFreePort();
    const relaunched = await launchInstalledExe(exePath, port, userDataDir, launchMode !== 'gpu');
    let persistedShowDiagnostics = false;
    if (relaunched) {
      child = relaunched.child;
      const cdp2 = await connectCdp(relaunched.target.webSocketDebuggerUrl);
      for (let i = 0; i < 60; i += 1) {
        if (await cdp2.evalJs(`Boolean(window.slideflow)`)) break;
        await sleep(100);
      }
      persistedShowDiagnostics = await cdp2.evalJs(`window.slideflow.loadSettings().then(s => s?.grid?.showDiagnostics === true)`);
      try { cdp2.ws.close(); } catch {}
      spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
      child = null;
      await sleep(800);
    }

    // Silent NSIS uninstall
    let uninstallerRan = false;
    let uninstalledCleanly = false;
    if (fs.existsSync(uninstallerPath)) {
      execFileSync(uninstallerPath, ['/S'], { stdio: 'ignore', timeout: 120000 });
      uninstallerRan = true;
      for (let i = 0; i < 30; i += 1) {
        if (!fs.existsSync(exePath)) {
          uninstalledCleanly = true;
          break;
        }
        await sleep(500);
      }
    }

    const report = {
      executedAt: new Date().toISOString(),
      osPlatform: `${os.platform()} ${os.arch()} ${os.release()}`,
      installerFile: path.basename(installerPath),
      installerBytes: fs.statSync(installerPath).size,
      appVersion: appInfo?.version,
      launchMode,
      gpuInfo,
      desktopShortcutCreated: fs.existsSync(desktopShortcut),
      startMenuShortcutCreated: fs.existsSync(startMenuShortcut),
      unicodePathsTested: {
        pptx: 'دراسة_سريرية_CT_اختبار_αβ/فحص_الصدر_αβ.pptx',
        pdf: 'دراسة_سريرية_CT_اختبار_αβ/تقرير_الأشعة_αβ.pdf',
        dicom: 'دراسة_سريرية_CT_اختبار_αβ/حزمة_DICOM_αβ/slice_0001_اختبار.dcm',
      },
      pptxRendered,
      pdfRendered,
      dicomRendered,
      recoveryFound: recoveryCheck.found,
      persistedShowDiagnostics,
      uninstallerRan,
      uninstalledCleanly,
      exceptions: cdp.exceptions,
      screenshots: [launchShot, dicomShot],
      status:
        appInfo?.version === VERSION &&
        pptxRendered &&
        pdfRendered &&
        dicomRendered &&
        recoveryCheck.found &&
        persistedShowDiagnostics &&
        cdp.exceptions.length === 0
          ? 'PASS'
          : 'FAIL',
    };

    const outJson = path.join(EVIDENCE_DIR, 'windows_native_ci_results.json');
    fs.writeFileSync(outJson, JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report, null, 2));
    if (report.status !== 'PASS') process.exit(1);
  } finally {
    if (child) {
      spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    }
    try {
      fs.rmSync(tempRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
    } catch {}
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
