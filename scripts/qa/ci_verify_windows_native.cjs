#!/usr/bin/env node
/**
 * Windows x64 Native CI Installer, Full-Series DICOM, Low/Mid Resource Profile & Runtime Qualification
 * Runs on GitHub Actions windows-latest runner after `npm run package:win`:
 * 1. Silent NSIS install (/S /D=<installDir>) & strict shortcut verification from package.json build.nsis
 * 2. Launches installed SlideFlow Studio.exe with CDP; classifies ANGLE/SwiftShader/GPU accurately
 * 3. Verifies Unicode+Arabic PPTX, PDF, single DICOM, autosave recovery, and Settings persistence across restart
 * 4. Runs full 20-step multi-slice DICOM + 3D MPR + Audience sync + eviction/restoration under:
 *    - Mid-Range Simulated Profile (SLIDEFLOW_RESOURCE_PROFILE=mid)
 *    - Low-Resource Simulated Profile (SLIDEFLOW_RESOURCE_PROFILE=low + best-effort 2-core affinity 0x3)
 * 5. Measures Windows-native process-tree WorkingSet64 (Main/Renderer/GPU/Utility) via PowerShell Get-CimInstance
 * 6. Runs silent NSIS uninstall, enforces strict removal of executable/shortcuts/temp dirs via windowsQaHelpers.cjs
 */
const { execFileSync, spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { performance } = require('node:perf_hooks');
const JSZip = require('jszip');
const { PDFDocument, StandardFonts, rgb } = require('pdf-lib');
const {
  resolveExpectedShortcuts,
  classifyWindowsGpuRenderer,
  evaluateWindowsQualificationPass,
  parseWindowsProcessTreeMemory,
} = require('./windowsQaHelpers.cjs');

const APP_ROOT = path.resolve(__dirname, '../..');
const PKG = JSON.parse(fs.readFileSync(path.join(APP_ROOT, 'package.json'), 'utf8'));
const VERSION = PKG.version;
const EVIDENCE_DIR = path.join(APP_ROOT, 'windows-ci-evidence');
fs.mkdirSync(EVIDENCE_DIR, { recursive: true });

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

function computeStats(vals) {
  if (!Array.isArray(vals) || vals.length === 0) {
    return { count: 0, minMs: null, p50Ms: null, p95Ms: null, maxMs: null, meanMs: null };
  }
  const s = [...vals].sort((a, b) => a - b);
  const pick = (q) => s[Math.min(s.length - 1, Math.floor((s.length - 1) * q))];
  const sum = s.reduce((a, b) => a + b, 0);
  return {
    count: s.length,
    minMs: Number(s[0].toFixed(2)),
    p50Ms: Number(pick(0.5).toFixed(2)),
    p95Ms: Number(pick(0.95).toFixed(2)),
    maxMs: Number(s[s.length - 1].toFixed(2)),
    meanMs: Number((sum / s.length).toFixed(2)),
  };
}

function queryWindowsHostHardware() {
  try {
    const cmd =
      '$cs = Get-CimInstance Win32_ComputerSystem; ' +
      '$cpu = Get-CimInstance Win32_Processor | Select-Object -First 1; ' +
      '$os = Get-CimInstance Win32_OperatingSystem; ' +
      '[PSCustomObject]@{ ' +
      'cpuName = $cpu.Name; ' +
      'physicalCores = $cpu.NumberOfCores; ' +
      'logicalProcessors = $cs.NumberOfLogicalProcessors; ' +
      'totalMemoryBytes = [int64]$cs.TotalPhysicalMemory; ' +
      'freeMemoryKb = [int64]$os.FreePhysicalMemory; ' +
      'osCaption = $os.Caption; ' +
      'osBuild = $os.BuildNumber ' +
      '} | ConvertTo-Json -Compress';
    const raw = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', cmd], {
      encoding: 'utf8',
      timeout: 15000,
    });
    const parsed = JSON.parse(raw.trim());
    return {
      cpuModel: String(parsed.cpuName || os.cpus()[0]?.model || 'unknown').trim(),
      physicalCores: Number(parsed.physicalCores || 0) || null,
      logicalProcessors: Number(parsed.logicalProcessors || os.cpus().length),
      totalMemoryGb: Number((Number(parsed.totalMemoryBytes || os.totalmem()) / 1024 ** 3).toFixed(2)),
      freeMemoryGb: Number(((Number(parsed.freeMemoryKb || 0) * 1024) / 1024 ** 3).toFixed(2)),
      osCaption: String(parsed.osCaption || `${os.platform()} ${os.release()}`).trim(),
      osBuild: String(parsed.osBuild || '').trim(),
    };
  } catch (err) {
    return {
      cpuModel: os.cpus()[0]?.model || 'unknown',
      physicalCores: null,
      logicalProcessors: os.cpus().length,
      totalMemoryGb: Number((os.totalmem() / 1024 ** 3).toFixed(2)),
      freeMemoryGb: Number((os.freemem() / 1024 ** 3).toFixed(2)),
      osCaption: `${os.platform()} ${os.arch()} ${os.release()}`,
      queryError: err instanceof Error ? err.message : String(err),
    };
  }
}

function measureWindowsProcessTree(rootPid) {
  if (!Number.isFinite(rootPid) || rootPid <= 0) return null;
  try {
    const cmd =
      `$all = Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -eq ${rootPid} -or $_.Name -like 'SlideFlow*' }; ` +
      `$all | Select-Object ProcessId,ParentProcessId,Name,WorkingSetSize,CommandLine | ConvertTo-Json -Depth 2 -Compress`;
    const raw = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', cmd], {
      encoding: 'utf8',
      timeout: 15000,
    });
    return parseWindowsProcessTreeMemory(raw, rootPid);
  } catch {
    return null;
  }
}

function applyWindowsProcessorAffinity(maskDecimal = 3) {
  try {
    const cmd =
      `$procs = Get-Process -Name 'SlideFlow Studio' -ErrorAction SilentlyContinue; ` +
      `$count = 0; foreach ($p in $procs) { try { $p.ProcessorAffinity = [IntPtr]${maskDecimal}; $count++ } catch {} }; ` +
      `[PSCustomObject]@{ updatedCount = $count; mask = ${maskDecimal} } | ConvertTo-Json -Compress`;
    const raw = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', cmd], {
      encoding: 'utf8',
      timeout: 10000,
    });
    const parsed = JSON.parse(raw.trim());
    return { applied: Number(parsed.updatedCount || 0) > 0, ...parsed };
  } catch (err) {
    return { applied: false, error: err instanceof Error ? err.message : String(err) };
  }
}

function queryFreeDiskBytes(targetPath) {
  try {
    if (typeof fs.statfsSync === 'function') {
      const s = fs.statfsSync(targetPath);
      return Number(s.bavail) * Number(s.bsize);
    }
  } catch {}
  try {
    const driveLetter = path.parse(targetPath).root.replace(/[:\\\/]+$/, '') || 'C';
    const raw = execFileSync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', `(Get-PSDrive -Name '${driveLetter}').Free`],
      { encoding: 'utf8', timeout: 8000 }
    );
    const val = Number(raw.trim());
    return Number.isFinite(val) ? val : 0;
  } catch {
    return 0;
  }
}

async function connectCdp(wsUrl) {
  const ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', reject, { once: true });
  });
  let reqId = 1;
  const exceptions = [];
  const gpuEventLog = { gpuProcessFailures: 0, webglContextLost: 0, canvasRenderFailures: 0 };
  const call = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = reqId++;
      const timer = setTimeout(() => {
        ws.removeEventListener('message', onMsg);
        reject(new Error(`CDP timeout for ${method}`));
      }, 30000);
      const onMsg = (ev) => {
        const data = JSON.parse(ev.data.toString());
        if (data.method === 'Runtime.exceptionThrown') {
          exceptions.push(data.params?.exceptionDetails?.text || 'Runtime exception');
        } else if (data.method === 'Log.entryAdded') {
          const text = String(data.params?.entry?.text || '').toLowerCase();
          if (text.includes('gpu process') && (text.includes('crash') || text.includes('exited'))) {
            gpuEventLog.gpuProcessFailures += 1;
          }
          if (text.includes('context_lost_webgl') || text.includes('webgl context lost')) {
            gpuEventLog.webglContextLost += 1;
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
  await call('Performance.enable').catch(() => {});
  await call('Log.enable').catch(() => {});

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
  const readV8HeapMb = async () => {
    try {
      const m = await call('Performance.getMetrics');
      const heap = m?.metrics?.find((x) => x.name === 'JSHeapUsedSize')?.value ?? null;
      return heap !== null ? Number((heap / (1024 * 1024)).toFixed(2)) : null;
    } catch {
      return null;
    }
  };
  return { ws, call, evalJs, shot, exceptions, gpuEventLog, readV8HeapMb };
}

async function waitForTelemetry(cdp, predExpr, timeoutMs = 45000) {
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
  const last = await cdp.evalJs(`window.__slideflowReadTelemetry?.()`).catch(() => null);
  throw new Error(`waitForTelemetry timeout (${predExpr}) last=${JSON.stringify(last)}`);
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
  let bestArea = 0;
  for (const c of canvases) {
    const ctx = c.getContext('2d');
    if (!ctx) continue;
    const x0 = Math.max(0, Math.floor(c.width * 0.15));
    const y0 = Math.max(0, Math.floor(c.height * 0.15));
    const sw = Math.max(20, Math.min(c.width - x0, Math.floor(c.width * 0.7)));
    const sh = Math.max(20, Math.min(c.height - y0, Math.floor(c.height * 0.7)));
    const d = ctx.getImageData(x0, y0, sw, sh).data;
    const lumas = new Set();
    let sampleSum = 0;
    const step = Math.max(4, Math.floor(d.length / 4 / 700) * 4);
    for (let i = 0; i + 3 < d.length; i += step) {
      if (d[i + 3] > 0) {
        const l = Math.round(0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]);
        lumas.add(l);
        sampleSum = (sampleSum + l * ((i % 97) + 1)) % 1000000007;
      }
    }
    if (lumas.size > maxUniqueLumas) maxUniqueLumas = lumas.size;
    if (lumas.size > 3) {
      nonBlankCanvases += 1;
      signature += sampleSum + ':';
      const r = c.getBoundingClientRect();
      if (r.width * r.height > bestArea) {
        bestArea = r.width * r.height;
        rect = { x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) };
      }
    }
  }
  return { totalLargeCanvases: canvases.length, nonBlankCanvases, maxUniqueLumas, signature, rect };
})()`;

async function waitForNonBlankCanvas(cdp, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const info = await cdp.evalJs(INSPECT_STAGE_CANVAS_JS);
    if (info.nonBlankCanvases > 0 && info.maxUniqueLumas > 3) return info;
    await sleep(80);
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
    const deadline = performance.now() + 15000;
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
          const d = ctx.getImageData(Math.floor(c.width * 0.15), Math.floor(c.height * 0.15), Math.max(20, Math.floor(c.width * 0.7)), Math.max(20, Math.floor(c.height * 0.7))).data;
          const lumas = new Set();
          const step = Math.max(4, Math.floor(d.length / 4 / 700) * 4);
          for (let i = 0; i + 3 < d.length; i += step) {
            if (d[i + 3] > 0) lumas.add(Math.round(0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]));
          }
          if (lumas.size > 3) {
            return { ok: true, ms: Number((performance.now() - t0).toFixed(2)), uniqueLumas: lumas.size };
          }
        }
      }
    }
    return { ok: false, ms: Number((performance.now() - t0).toFixed(2)) };
  })()`);
}

function buildMinimalExplicitVrDicomBuffer() {
  const parts = [];
  parts.push(Buffer.alloc(128, 0));
  parts.push(Buffer.from('DICM', 'ascii'));
  const wS = (g, e, vr, p) => {
    const h = Buffer.alloc(8);
    h.writeUInt16LE(g, 0);
    h.writeUInt16LE(e, 2);
    h.write(vr, 4, 2, 'ascii');
    h.writeUInt16LE(p.length, 6);
    parts.push(h, p);
  };
  const wL = (g, e, vr, p) => {
    const h = Buffer.alloc(12);
    h.writeUInt16LE(g, 0);
    h.writeUInt16LE(e, 2);
    h.write(vr, 4, 2, 'ascii');
    h.writeUInt16LE(0, 6);
    h.writeUInt32LE(p.length, 8);
    parts.push(h, p);
  };
  const str = (s) => Buffer.from(s.length % 2 === 1 ? `${s} ` : s, 'ascii');
  const u16 = (n) => {
    const b = Buffer.alloc(2);
    b.writeUInt16LE(n, 0);
    return b;
  };
  wS(0x0002, 0x0010, 'UI', Buffer.from('1.2.840.10008.1.2.1\0', 'ascii'));
  wS(0x0008, 0x0060, 'CS', str('CT'));
  wS(0x0020, 0x000e, 'UI', Buffer.from('1.2.826.0.1.3680043.2.1125.9999.1\0', 'ascii'));
  wS(0x0020, 0x0013, 'IS', str('1'));
  wS(0x0028, 0x0002, 'US', u16(1));
  wS(0x0028, 0x0004, 'CS', str('MONOCHROME2'));
  wS(0x0028, 0x0010, 'US', u16(64));
  wS(0x0028, 0x0011, 'US', u16(64));
  wS(0x0028, 0x0100, 'US', u16(16));
  wS(0x0028, 0x0101, 'US', u16(12));
  wS(0x0028, 0x0102, 'US', u16(11));
  wS(0x0028, 0x0103, 'US', u16(0));
  wS(0x0028, 0x1050, 'DS', str('400'));
  wS(0x0028, 0x1051, 'DS', str('800'));

  const pixels = Buffer.alloc(64 * 64 * 2);
  for (let y = 0; y < 64; y += 1) {
    for (let x = 0; x < 64; x += 1) {
      const dist = Math.hypot(x - 32, y - 32);
      const val = dist < 22 ? Math.round(700 - dist * 20) : 80;
      pixels.writeUInt16LE(val, (y * 64 + x) * 2);
    }
  }
  wL(0x7fe0, 0x0010, 'OW', pixels);
  return Buffer.concat(parts);
}

/**
 * Generates a geometrically regular axial 16-bit CT series with unique slice markers
 * and concentric anatomical phantom pattern using a pre-rendered base pixel buffer for speed.
 */
function createSyntheticCtSeries(dirPath, seriesUid, sliceCount, rows, cols) {
  fs.mkdirSync(dirPath, { recursive: true });
  const basePixels = Buffer.alloc(rows * cols * 2);
  const cx = cols / 2;
  const cy = rows / 2;
  const radiusOuter = rows * 0.36;
  const radiusInner = rows * 0.16;

  for (let y = 0; y < rows; y += 1) {
    const dy = y - cy;
    for (let x = 0; x < cols; x += 1) {
      const dist = Math.hypot(x - cx, dy);
      let hu = 40;
      if (dist < radiusInner) hu = 850 - Math.round((dist / radiusInner) * 250);
      else if (dist < radiusOuter) hu = 320 + Math.round(((x % 32) / 32) * 140);
      basePixels.writeUInt16LE(hu, (y * cols + x) * 2);
    }
  }

  const u16 = (n) => {
    const b = Buffer.alloc(2);
    b.writeUInt16LE(n, 0);
    return b;
  };
  const strPadded = (s, padByte = 0x20) => {
    const buf = Buffer.from(s, 'ascii');
    if (buf.length % 2 === 1) return Buffer.concat([buf, Buffer.from([padByte])]);
    return buf;
  };

  for (let i = 0; i < sliceCount; i += 1) {
    const parts = [];
    parts.push(Buffer.alloc(128, 0));
    parts.push(Buffer.from('DICM', 'ascii'));
    const wS = (g, e, vr, p) => {
      const h = Buffer.alloc(8);
      h.writeUInt16LE(g, 0);
      h.writeUInt16LE(e, 2);
      h.write(vr, 4, 2, 'ascii');
      h.writeUInt16LE(p.length, 6);
      parts.push(h, p);
    };
    const wL = (g, e, vr, p) => {
      const h = Buffer.alloc(12);
      h.writeUInt16LE(g, 0);
      h.writeUInt16LE(e, 2);
      h.write(vr, 4, 2, 'ascii');
      h.writeUInt16LE(0, 6);
      h.writeUInt32LE(p.length, 8);
      parts.push(h, p);
    };

    const sopUid = `${seriesUid}.${i + 1}`;
    wS(0x0002, 0x0010, 'UI', strPadded('1.2.840.10008.1.2.1', 0));
    wS(0x0008, 0x0018, 'UI', strPadded(sopUid, 0));
    wS(0x0008, 0x0060, 'CS', strPadded('CT'));
    wS(0x0018, 0x0050, 'DS', strPadded('2.0'));
    wS(0x0020, 0x000d, 'UI', strPadded(`${seriesUid}.0`, 0));
    wS(0x0020, 0x000e, 'UI', strPadded(seriesUid, 0));
    wS(0x0020, 0x0013, 'IS', strPadded(String(i + 1)));
    wS(0x0020, 0x0032, 'DS', strPadded(`0\\0\\${(i * 2).toFixed(1)}`));
    wS(0x0020, 0x0037, 'DS', strPadded('1\\0\\0\\0\\1\\0'));
    wS(0x0028, 0x0002, 'US', u16(1));
    wS(0x0028, 0x0004, 'CS', strPadded('MONOCHROME2'));
    wS(0x0028, 0x0010, 'US', u16(rows));
    wS(0x0028, 0x0011, 'US', u16(cols));
    wS(0x0028, 0x0030, 'DS', strPadded('0.8\\0.8'));
    wS(0x0028, 0x0100, 'US', u16(16));
    wS(0x0028, 0x0101, 'US', u16(16));
    wS(0x0028, 0x0102, 'US', u16(15));
    wS(0x0028, 0x0103, 'US', u16(0));
    wS(0x0028, 0x1050, 'DS', strPadded('400'));
    wS(0x0028, 0x1051, 'DS', strPadded('1000'));

    // Mutate distinct slice-index marker block cleanly in a fresh header+tail write
    const markerOffset = (Math.floor(rows * 0.5) * cols + Math.floor(cols * 0.5)) * 2;
    basePixels.writeUInt16LE((120 + i) & 0xffff, 0);
    basePixels.writeUInt16LE((900 + (i % 500)) & 0xffff, markerOffset);
    const pxHdr = Buffer.alloc(12);
    pxHdr.writeUInt16LE(0x7fe0, 0);
    pxHdr.writeUInt16LE(0x0010, 2);
    pxHdr.write('OW', 4, 2, 'ascii');
    pxHdr.writeUInt16LE(0, 6);
    pxHdr.writeUInt32LE(basePixels.length, 8);
    parts.push(pxHdr);

    const fd = fs.openSync(path.join(dirPath, `slice_${String(i).padStart(4, '0')}.dcm`), 'w');
    fs.writeSync(fd, Buffer.concat(parts));
    fs.writeSync(fd, basePixels);
    fs.closeSync(fd);
  }
  return dirPath;
}

async function createUnicodeFixtures(baseDir) {
  const unicodeDir = path.join(baseDir, 'دراسة_سريرية_CT_اختبار_αβ');
  fs.mkdirSync(unicodeDir, { recursive: true });

  const zip = new JSZip();
  zip.file('[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/><Override PartName="/ppt/slides/slide1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/></Types>`);
  zip.file('_rels/.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/></Relationships>`);
  zip.file('ppt/presentation.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:presentation xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst><p:sldSz cx="12192000" cy="6858000"/></p:presentation>`);
  zip.file('ppt/_rels/presentation.xml.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/></Relationships>`);
  zip.file('ppt/slides/slide1.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cSld><p:bg><p:bgPr><a:solidFill><a:srgbClr val="F1F5F9"/></a:solidFill></p:bgPr></p:bg><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/><p:sp><p:nvSpPr><p:cNvPr id="2" name="Box"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="914400" y="914400"/><a:ext cx="9144000" cy="2743200"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="0369A1"/></a:solidFill></p:spPr><p:txBody><a:bodyPr/><a:lstStyle/><p:p><a:r><a:rPr lang="en-US" sz="2800"><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill></a:rPr><a:t>Windows Native CI Verification — تشخيص الصدر</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`);
  const pptxPath = path.join(unicodeDir, 'فحص_الصدر_αβ.pptx');
  fs.writeFileSync(pptxPath, await zip.generateAsync({ type: 'nodebuffer' }));

  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.HelveticaBold);
  const page = doc.addPage([612, 792]);
  page.drawRectangle({ x: 40, y: 660, width: 532, height: 64, color: rgb(0.05, 0.25, 0.45) });
  page.drawRectangle({ x: 72, y: 280, width: 468, height: 240, color: rgb(0.08, 0.36, 0.62) });
  page.drawRectangle({ x: 110, y: 330, width: 392, height: 140, color: rgb(0.95, 0.98, 1) });
  page.drawText('SlideFlow Studio Windows x64 Native CI Qualification', { x: 56, y: 684, size: 16, font, color: rgb(1, 1, 1) });
  page.drawText('CT Chest & DICOM Viewer Verification', { x: 132, y: 394, size: 15, font, color: rgb(0.05, 0.2, 0.35) });
  const pdfPath = path.join(unicodeDir, 'تقرير_الأشعة_αβ.pdf');
  fs.writeFileSync(pdfPath, Buffer.from(await doc.save()));

  const dicomDir = path.join(unicodeDir, 'حزمة_DICOM_αβ');
  fs.mkdirSync(dicomDir, { recursive: true });
  const dcmPath = path.join(dicomDir, 'slice_0001_اختبار.dcm');
  fs.writeFileSync(dcmPath, buildMinimalExplicitVrDicomBuffer());

  return { unicodeDir, pptxPath, pdfPath, dicomDir };
}

async function launchInstalledExe(exePath, port, userDataDir, useSoftwareFallback, resourceProfile) {
  const flags = [
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${userDataDir}`,
    '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding',
    '--disable-backgrounding-occluded-windows',
    ...(useSoftwareFallback ? ['--disable-gpu', '--no-sandbox'] : []),
  ];
  const tSpawn0 = performance.now();
  const child = spawn(exePath, flags, {
    env: {
      ...process.env,
      SLIDEFLOW_CI_SMOKE: '1',
      ...(resourceProfile ? { SLIDEFLOW_RESOURCE_PROFILE: resourceProfile } : {}),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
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
  const target = targets.find((t) => t.type === 'page' && t.url.includes('index.html') && !t.url.includes('#audience'));
  if (!target) {
    try { child.kill('SIGKILL'); } catch {}
    return null;
  }
  const cdp = await connectCdp(target.webSocketDebuggerUrl);
  for (let i = 0; i < 80; i += 1) {
    const ready = await cdp.evalJs(`Boolean(window.__slideflowReadTelemetry && window.slideflow)`);
    if (ready) break;
    await sleep(80);
  }
  const startupMs = Number((performance.now() - tSpawn0).toFixed(2));
  return { child, cdp, port, flags, startupMs };
}

async function openAudienceWindow(sess, expectedSlides, switchStudyDir = null, switchSlides = 0, shotName = null) {
  const { cdp } = sess;
  const t0 = performance.now();
  await cdp.evalJs(`[...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Presenter')?.click()`);
  await sleep(250);
  await cdp.evalJs(`[...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'More')?.click()`);
  await sleep(150);
  await cdp.evalJs(`[...document.querySelectorAll('button[role="menuitem"]')].find((b) => (b.textContent || '').includes('Windowed Audience'))?.click()`);

  let audTarget = null;
  for (let i = 0; i < 50; i += 1) {
    await sleep(150);
    const list = await fetchTargets(sess.port);
    audTarget = list.find((t) => t.type === 'page' && t.url.includes('#audience'));
    if (audTarget) break;
  }
  if (!audTarget) throw new Error('Audience window failed to open on Windows');
  const audCdp = await connectCdp(audTarget.webSocketDebuggerUrl);

  let audReady = null;
  for (let i = 0; i < 300; i += 1) {
    audReady = await audCdp.evalJs(`(() => {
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
        resourcePolicy: tel.resourcePolicy || null,
      };
    })()`);
    if (
      audReady &&
      audReady.phase === 'ready' &&
      audReady.activeReady &&
      audReady.verifiedFiles === expectedSlides &&
      audReady.slideCount === expectedSlides
    ) {
      break;
    }
    await sleep(100);
  }
  const syncMs = Number((performance.now() - t0).toFixed(2));
  const audFirstCanvas = await waitForNonBlankCanvas(audCdp, 12000);
  if (shotName) await audCdp.shot(shotName);

  // Switch back to Reading mode so BottomBar slide input works while Audience stays open
  await cdp.call('Page.bringToFront').catch(() => {});
  await cdp.evalJs(`[...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Reading')?.click()`);
  await sleep(200);

  // Drive mid + last slide to Audience
  const lastIdx = expectedSlides - 1;
  await jumpToSlideAndMeasure(cdp, lastIdx);
  await sleep(250);
  await audCdp.call('Page.bringToFront').catch(() => {});
  const audLastSlide = await audCdp.evalJs(`Number(document.querySelector('[data-audience-root="1"]')?.getAttribute('data-audience-slide-index') || -1)`);
  const audLastCanvas = await waitForNonBlankCanvas(audCdp, 10000);

  // Switch study while Audience is open
  let switchOk = switchStudyDir === null;
  if (switchStudyDir) {
    await cdp.call('Page.bringToFront').catch(() => {});
    const s = spawn(sess.exePath, [...sess.flags, switchStudyDir], {
      env: { ...process.env, SLIDEFLOW_CI_SMOKE: '1' },
      stdio: 'ignore',
    });
    s.unref();
    const newTel = await waitForTelemetry(
      cdp,
      `(t) => t.openDocs.some((d) => d.id === t.activeDocId && d.sourceFormat === 'dicom' && d.slideCount === ${switchSlides})`,
      30000
    );
    for (let i = 0; i < 80; i += 1) {
      const st = await audCdp.evalJs(`(() => {
        const r = document.querySelector('[data-audience-root="1"]');
        return {
          docId: r?.getAttribute('data-audience-doc-id'),
          phase: r?.getAttribute('data-audience-dicom-phase'),
          verified: Number(r?.getAttribute('data-audience-verified-files') || 0),
          ready: r?.getAttribute('data-audience-active-ready') === '1',
        };
      })()`);
      if (st && st.docId === newTel.activeDocId && st.phase === 'ready' && st.verified === switchSlides && st.ready) {
        switchOk = true;
        break;
      }
      await sleep(100);
    }
  }

  const audExceptions = [...audCdp.exceptions];
  try { audCdp.ws.close(); } catch {}
  await cdp.call('Page.bringToFront').catch(() => {});
  await cdp.evalJs(`window.slideflow?.closeAudienceWindow?.()`);
  await sleep(300);

  return {
    ok:
      audReady?.phase === 'ready' &&
      audReady?.verifiedFiles === expectedSlides &&
      audFirstCanvas.nonBlankCanvases > 0 &&
      audLastSlide === lastIdx &&
      audLastCanvas.nonBlankCanvases > 0 &&
      switchOk &&
      audExceptions.length === 0,
    syncMs,
    verifiedFiles: audReady?.verifiedFiles ?? 0,
    expectedSlides,
    audLastSlide,
    switchOk,
    audResourcePolicy: audReady?.resourcePolicy ?? null,
    audExceptions,
  };
}

async function runDicomFullSeriesWorkflow(sess, { seriesDir, expectedSlides, testEviction, testMpr, switchStudyDir, switchSlides, shotMpr, shotAudience }) {
  const { cdp, exePath, flags } = sess;
  const openT0 = performance.now();
  const s = spawn(exePath, [...flags, seriesDir], {
    env: { ...process.env, SLIDEFLOW_CI_SMOKE: '1' },
    stdio: 'ignore',
  });
  s.unref();

  const openTel = await waitForTelemetry(
    cdp,
    `(t) => t.openDocs.some((d) => d.id === t.activeDocId && d.sourceFormat === 'dicom' && d.slideCount === ${expectedSlides})`,
    45000
  );
  const openMs = Number((performance.now() - openT0).toFixed(2));
  const firstCanvas = await waitForNonBlankCanvas(cdp, 15000);
  const loadedV8HeapMb = await cdp.readV8HeapMb();

  // Confirm first (0), mid, last slices
  const midIdx = Math.floor((expectedSlides - 1) / 2);
  const lastIdx = expectedSlides - 1;
  const midJump = await jumpToSlideAndMeasure(cdp, midIdx);
  const lastJump = await jumpToSlideAndMeasure(cdp, lastIdx);
  const firstJump = await jumpToSlideAndMeasure(cdp, 0);

  // Forward and backward scrub (20 steps) + rAF UI pacing
  await cdp.evalJs(`(() => {
    window.__winRafDeltas = [];
    let last = performance.now();
    let on = true;
    window.__winStopRaf = () => { on = false; };
    const tick = (now) => {
      window.__winRafDeltas.push(now - last);
      last = now;
      if (on) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  })()`);

  const scrubLatencies = [];
  for (let i = 0; i < 20; i += 1) {
    const key = i < 10 ? 'ArrowRight' : 'ArrowLeft';
    const beforeIdx = await cdp.evalJs(`window.__slideflowReadTelemetry?.()?.openDocs?.find(d => d.id === window.__slideflowReadTelemetry().activeDocId)?.activeSlideIndex`);
    const t0 = performance.now();
    await cdp.call('Input.dispatchKeyEvent', { type: 'keyDown', key, code: key, windowsVirtualKeyCode: key === 'ArrowRight' ? 39 : 37 });
    await cdp.call('Input.dispatchKeyEvent', { type: 'keyUp', key, code: key, windowsVirtualKeyCode: key === 'ArrowRight' ? 39 : 37 });
    await cdp.evalJs(`(async () => {
      const s = performance.now();
      while (performance.now() - s < 5000) {
        await new Promise((r) => requestAnimationFrame(r));
        const t = window.__slideflowReadTelemetry?.();
        const d = t?.openDocs?.find((x) => x.id === t.activeDocId);
        if (d && d.activeSlideIndex !== ${beforeIdx}) return true;
      }
      return false;
    })()`);
    scrubLatencies.push(performance.now() - t0);
  }
  const rafSamples = await cdp.evalJs(`(() => { window.__winStopRaf?.(); return window.__winRafDeltas || []; })()`);

  // Eviction restoration verification (when dataset > store maxBytes, e.g., 267*0.5MB = 133.5MB > 128MB Low cap, or 540 = 270MB > 256MB)
  let evictionCheck = { tested: Boolean(testEviction), passed: true, store: null, restoreMs: null };
  if (testEviction) {
    const preJumpTel = await cdp.evalJs(`window.__slideflowReadTelemetry?.()`);
    const tRestore0 = performance.now();
    // Sweep across early, middle, and late slices to force LRU eviction then revisit slice 0 and slice 5
    await jumpToSlideAndMeasure(cdp, 0);
    await jumpToSlideAndMeasure(cdp, Math.floor(expectedSlides * 0.45));
    await jumpToSlideAndMeasure(cdp, Math.floor(expectedSlides * 0.9));
    const rev0 = await jumpToSlideAndMeasure(cdp, 0);
    const rev5 = await jumpToSlideAndMeasure(cdp, Math.min(5, lastIdx));
    const restoreMs = Number((performance.now() - tRestore0).toFixed(2));
    const afterEvictTel = await cdp.evalJs(`window.__slideflowReadTelemetry?.()`);
    evictionCheck = {
      tested: true,
      passed:
        rev0.ok &&
        rev5.ok &&
        afterEvictTel.store.evictionCount > 0 &&
        afterEvictTel.store.redecodeCount > 0 &&
        afterEvictTel.store.totalBytes <= afterEvictTel.store.maxBytes,
      evictionCountBefore: preJumpTel?.store?.evictionCount ?? 0,
      store: afterEvictTel.store,
      restoreMs,
      rev0,
      rev5,
    };
  }

  // W/L & Invert + Thumbnails
  await cdp.evalJs(`[...document.querySelectorAll('button')].find(b => b.textContent?.trim() === 'Lung')?.click()`);
  await sleep(150);
  const beforeInvert = await waitForNonBlankCanvas(cdp, 8000);
  await cdp.evalJs(`[...document.querySelectorAll('button')].find(b => b.textContent?.trim() === 'Invert')?.click()`);
  await sleep(180);
  const afterInvert = await waitForNonBlankCanvas(cdp, 8000);
  await cdp.evalJs(`[...document.querySelectorAll('button')].find(b => b.textContent?.trim() === 'Invert')?.click()`);
  await sleep(120);
  const thumbCheck = await cdp.evalJs(`(() => {
    const thumbs = [...document.querySelectorAll('aside canvas')].filter((c) => c.width >= 40 && c.height >= 40);
    let nonBlank = 0;
    for (const c of thumbs.slice(0, 6)) {
      const ctx = c.getContext('2d');
      if (!ctx) continue;
      const d = ctx.getImageData(Math.floor(c.width * 0.25), Math.floor(c.height * 0.25), Math.floor(c.width * 0.5), Math.floor(c.height * 0.5)).data;
      const s = new Set();
      for (let i = 0; i + 3 < d.length; i += 16) if (d[i + 3] > 0) s.add(d[i]);
      if (s.size > 3) nonBlank += 1;
    }
    return { totalThumbCanvases: thumbs.length, sampledNonBlank: nonBlank };
  })()`);

  // 3D MPR verification
  let mprCheck = { tested: Boolean(testMpr), passed: true, buildMs: null, volumeCount: 0 };
  if (testMpr) {
    const tMpr0 = performance.now();
    await cdp.evalJs(`[...document.querySelectorAll('button')].find(b => (b.textContent || '').includes('MPR 3D') || (b.title || '').includes('Multi-Planar Reconstruction'))?.click()`);
    const canvasesFound = await cdp.evalJs(`(async () => {
      const s = (ms) => new Promise(r => setTimeout(r, ms));
      for (let i = 0; i < 150; i++) {
        const txt = document.body.innerText || '';
        const cs = [...document.querySelectorAll('canvas')].filter(c => c.width >= 100 && c.height >= 100);
        if (txt.includes('Axial') && txt.includes('Coronal') && txt.includes('Sagittal') && cs.length >= 3) return cs.length;
        await s(100);
      }
      return 0;
    })()`);
    const mprBuildMs = Number((performance.now() - tMpr0).toFixed(2));
    const mprTel = await cdp.evalJs(`window.__slideflowReadTelemetry?.()?.mpr`);
    if (shotMpr) await cdp.shot(shotMpr);
    await cdp.evalJs(`[...document.querySelectorAll('button')].find(b => (b.textContent || '').includes('Back to 2D'))?.click()`);
    await sleep(250);
    const mprAfterClose = await cdp.evalJs(`window.__slideflowReadTelemetry?.()?.mpr`);
    mprCheck = {
      tested: true,
      passed: canvasesFound >= 3 && mprTel?.volumeCount === 1 && mprAfterClose?.volumeCount === 0,
      canvasesFound,
      buildMs: mprBuildMs,
      volumeCountWhileOpen: mprTel?.volumeCount ?? 0,
      volumeCountAfterClose: mprAfterClose?.volumeCount ?? -1,
    };
  }

  // Audience Sync + Study Switch
  const audCheck = await openAudienceWindow(sess, expectedSlides, switchStudyDir, switchSlides, shotAudience);

  // Measure Peak Process Tree Before Close -> Close All DICOM -> Measure After Close -> Reopen -> Close
  const memLoaded = measureWindowsProcessTree(sess.child.pid);
  await cdp.evalJs(`(async () => {
    for (let k = 0; k < 10; k++) {
      const t = window.__slideflowReadTelemetry?.();
      const d = t?.openDocs?.slice().reverse().find(x => x.sourceFormat === 'dicom');
      if (!d) break;
      const btns = [...document.querySelectorAll('.sf-doc-tab button[aria-label^="Close "]')];
      const b = btns.find(x => x.getAttribute('aria-label') === 'Close ' + d.title) || btns[btns.length - 1];
      if (!b) break;
      b.click();
      await new Promise(r => setTimeout(r, 150));
    }
  })()`);
  await sleep(400);
  const afterCloseTel = await cdp.evalJs(`window.__slideflowReadTelemetry?.()`);
  const afterCloseV8HeapMb = await cdp.readV8HeapMb();
  const memAfterClose = measureWindowsProcessTree(sess.child.pid);
  if (afterCloseTel.store.sliceCount !== 0 || afterCloseTel.mpr.volumeCount !== 0) {
    await waitForTelemetry(cdp, `(t) => t.store.sliceCount === 0 && t.mpr.volumeCount === 0`, 15000).catch(() => null);
  }

  // Reopen study and verify clean render + cleanup
  const sr = spawn(exePath, [...flags, seriesDir], {
    env: { ...process.env, SLIDEFLOW_CI_SMOKE: '1' },
    stdio: 'ignore',
  });
  sr.unref();
  await waitForTelemetry(
    cdp,
    `(t) => t.openDocs.some((d) => d.id === t.activeDocId && d.sourceFormat === 'dicom' && d.slideCount === ${expectedSlides})`,
    45000
  );
  const reopenCanvas = await waitForNonBlankCanvas(cdp, 12000);
  await cdp.evalJs(`(async () => {
    for (let k = 0; k < 6; k++) {
      const t = window.__slideflowReadTelemetry?.();
      const d = t?.openDocs?.slice().reverse().find(x => x.sourceFormat === 'dicom');
      if (!d) break;
      const btns = [...document.querySelectorAll('.sf-doc-tab button[aria-label^="Close "]')];
      const b = btns.find(x => x.getAttribute('aria-label') === 'Close ' + d.title) || btns[btns.length - 1];
      if (!b) break;
      b.click();
      await new Promise(r => setTimeout(r, 150));
    }
  })()`);
  await sleep(350);
  const memAfterReopenClose = measureWindowsProcessTree(sess.child.pid);

  const passed =
    openTel.store.indexedSliceCount === expectedSlides &&
    firstCanvas.nonBlankCanvases > 0 &&
    midJump.ok &&
    lastJump.ok &&
    firstJump.ok &&
    evictionCheck.passed &&
    afterInvert.signature !== beforeInvert.signature &&
    thumbCheck.sampledNonBlank > 0 &&
    mprCheck.passed &&
    audCheck.ok &&
    afterCloseTel.store.sliceCount === 0 &&
    afterCloseTel.store.totalBytes === 0 &&
    afterCloseTel.mpr.volumeCount === 0 &&
    reopenCanvas.nonBlankCanvases > 0;

  return {
    passed,
    expectedSlides,
    openMs,
    firstMidLast: { first: firstJump.ms, mid: midJump.ms, last: lastJump.ms },
    scrubLatencyMs: computeStats(scrubLatencies),
    rafFrameTimeMs: computeStats(rafSamples),
    droppedFrames33ms: rafSamples.filter((d) => d > 33.4).length,
    droppedFrames50ms: rafSamples.filter((d) => d > 50).length,
    wlInvertChanged: afterInvert.signature !== beforeInvert.signature,
    thumbnails: thumbCheck,
    evictionCheck,
    mprCheck,
    audienceSync: audCheck,
    cleanupVerified:
      afterCloseTel.store.sliceCount === 0 &&
      afterCloseTel.store.totalBytes === 0 &&
      afterCloseTel.store.rawBytesTotal === 0 &&
      afterCloseTel.mpr.volumeCount === 0,
    reopenRendered: reopenCanvas.nonBlankCanvases > 0,
    memory: {
      loadedProcessTree: memLoaded,
      afterCloseProcessTree: memAfterClose,
      afterReopenCloseProcessTree: memAfterReopenClose,
      loadedV8HeapMb,
      afterCloseV8HeapMb,
      afterCloseStore: afterCloseTel.store,
      afterCloseMpr: afterCloseTel.mpr,
    },
  };
}

async function main() {
  if (process.platform !== 'win32') {
    throw new Error('ci_verify_windows_native.cjs must run on Windows (win32)');
  }
  const installerPath = path.join(APP_ROOT, 'release', `SlideFlow-Studio-Setup-${VERSION}-x64.exe`);
  if (!fs.existsSync(installerPath)) {
    throw new Error(`Windows installer not found: ${installerPath}`);
  }

  const expectedShortcuts = resolveExpectedShortcuts(PKG.build?.nsis);
  const hostHardware = queryWindowsHostHardware();

  const rawTempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sf_win_ci_'));
  const tempRoot =
    typeof fs.realpathSync.native === 'function' ? fs.realpathSync.native(rawTempRoot) : rawTempRoot;
  const installDir = path.join(tempRoot, 'installed_app');
  const userDataMid = path.join(tempRoot, 'userdata_mid');
  const userDataLow = path.join(tempRoot, 'userdata_low');
  const fixtureRoot = path.join(tempRoot, 'fixtures');
  const dicomSeriesRoot = path.join(tempRoot, 'dicom_series');
  fs.mkdirSync(userDataMid, { recursive: true });
  fs.mkdirSync(userDataLow, { recursive: true });
  fs.mkdirSync(fixtureRoot, { recursive: true });
  fs.mkdirSync(dicomSeriesRoot, { recursive: true });

  const startMenuFlat = path.join(
    process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'),
    'Microsoft', 'Windows', 'Start Menu', 'Programs', `${expectedShortcuts.shortcutName}.lnk`
  );
  const desktopShortcut = path.join(os.homedir(), 'Desktop', `${expectedShortcuts.shortcutName}.lnk`);
  const exePath = path.join(installDir, 'SlideFlow Studio.exe');
  const uninstallerPath = path.join(installDir, 'Uninstall SlideFlow Studio.exe');

  let activeChild = null;
  let allExceptions = [];
  let relaunchExceptions = [];
  let aggregatedGpuEvents = { gpuProcessFailures: 0, webglContextLost: 0, canvasRenderFailures: 0, renderingSucceeded: true };

  try {
    // 1. Silent NSIS per-user install (1 retry on transient 0xC0000005 runner lock/race)
    let installerSucceeded = false;
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      try {
        execFileSync(installerPath, ['/S', `/D=${installDir}`], { stdio: 'inherit', timeout: 180000 });
        installerSucceeded = true;
        break;
      } catch (err) {
        const decStatus = err && typeof err === 'object' && 'status' in err ? err.status : null;
        const hexStatus =
          typeof decStatus === 'number' ? `0x${(decStatus >>> 0).toString(16).toUpperCase()}` : 'unknown';
        console.error(
          `NSIS silent install failed on attempt ${attempt}/2 (status=${String(decStatus)}, hex=${hexStatus}, installDir=${installDir})`
        );
        if (attempt === 1 && decStatus === 3221225477) {
          try {
            fs.rmSync(installDir, { recursive: true, force: true });
          } catch {}
          await sleep(3000);
          continue;
        }
        try {
          const events = execFileSync(
            'powershell.exe',
            [
              '-NoProfile',
              '-Command',
              "Get-WinEvent -FilterHashtable @{LogName='Application'; Level=2} -MaxEvents 5 | Format-List TimeCreated,Id,ProviderName,Message | Out-String -Width 240",
            ],
            { encoding: 'utf8', timeout: 15000 }
          );
          console.error('Recent Windows Application Error events:\n' + events);
        } catch (eventErr) {
          console.error(
            'Unable to query Windows Application Event Log:',
            eventErr instanceof Error ? eventErr.message : String(eventErr)
          );
        }
        throw err;
      }
    }

    let installedExeExists = false;
    for (let i = 0; i < 20; i += 1) {
      if (fs.existsSync(exePath)) {
        installedExeExists = true;
        break;
      }
      await sleep(250);
    }
    const desktopShortcutCreated = expectedShortcuts.createDesktopShortcut ? fs.existsSync(desktopShortcut) : false;
    const startMenuShortcutCreated = expectedShortcuts.createStartMenuShortcut ? fs.existsSync(startMenuFlat) : false;

    // 2. Generate Unicode + Arabic single-file fixtures and deterministic synthetic CT series
    const fixtures = await createUnicodeFixtures(fixtureRoot);
    const small48Dir = createSyntheticCtSeries(
      path.join(dicomSeriesRoot, 'synth_small_48'),
      '1.2.826.0.1.3680043.2.1125.1001',
      48,
      256,
      256
    );
    const medium267Dir = createSyntheticCtSeries(
      path.join(dicomSeriesRoot, 'synth_medium_267'),
      '1.2.826.0.1.3680043.2.1125.1002',
      267,
      512,
      512
    );

    const stressRequested = process.env.SLIDEFLOW_WIN_STRESS === '1' || process.argv.includes('--stress');
    const freeDiskBytes = queryFreeDiskBytes(tempRoot);
    const freeRamBytes = os.freemem();
    const stressEligible = freeDiskBytes >= 2 * 1024 ** 3 && freeRamBytes >= 3 * 1024 ** 3;
    const stressPreflight = {
      requested: stressRequested,
      eligible: stressEligible,
      freeDiskGb: Number((freeDiskBytes / 1024 ** 3).toFixed(2)),
      freeRamGb: Number((freeRamBytes / 1024 ** 3).toFixed(2)),
      generated: false,
    };
    let stress540Dir = null;
    if (stressRequested && stressEligible) {
      stress540Dir = createSyntheticCtSeries(
        path.join(dicomSeriesRoot, 'synth_stress_540'),
        '1.2.826.0.1.3680043.2.1125.1003',
        540,
        512,
        512
      );
      stressPreflight.generated = true;
    }

    // 3. MID-RANGE PROFILE PASS (SLIDEFLOW_RESOURCE_PROFILE=mid)
    let port = await getFreePort();
    let launchMode = 'gpu';
    let midSess = await launchInstalledExe(exePath, port, userDataMid, false, 'mid');
    if (!midSess) {
      launchMode = 'software-fallback';
      port = await getFreePort();
      midSess = await launchInstalledExe(exePath, port, userDataMid, true, 'mid');
    }
    if (!midSess) throw new Error('Installed SlideFlow Studio.exe failed to expose CDP target');
    activeChild = midSess.child;
    midSess.exePath = exePath;

    const midIdleMem = measureWindowsProcessTree(midSess.child.pid);
    const midIdleTel = await midSess.cdp.evalJs(`window.__slideflowReadTelemetry?.()`);
    const appInfo = await midSess.cdp.evalJs(`window.slideflow.getAppInfo()`);
    const gpuInfo = await midSess.cdp.evalJs(`(() => {
      const c = document.createElement('canvas');
      const gl = c.getContext('webgl2') || c.getContext('webgl');
      const ext = gl?.getExtension('WEBGL_debug_renderer_info');
      return {
        glVendor: ext && gl ? gl.getParameter(ext.UNMASKED_VENDOR_WEBGL) : gl?.getParameter(gl?.VENDOR) ?? null,
        glRenderer: ext && gl ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl?.getParameter(gl?.RENDERER) ?? null,
      };
    })()`);
    const launchShot = await midSess.cdp.shot('win_native_launch.png');

    // Open Unicode+Arabic PPTX, PDF, single DICOM
    const openSingleSecond = (argPath) => {
      const sp = spawn(exePath, [...midSess.flags, argPath], {
        env: { ...process.env, SLIDEFLOW_CI_SMOKE: '1' },
        stdio: 'ignore',
      });
      sp.unref();
    };
    const tPptx0 = performance.now();
    openSingleSecond(fixtures.pptxPath);
    await waitForTelemetry(midSess.cdp, `(t) => t.openDocs.some((d) => d.sourceFormat === 'pptx' && d.id === t.activeDocId)`);
    const pptxOpenMs = Number((performance.now() - tPptx0).toFixed(2));
    const pptxRendered = (await waitForNonBlankCanvas(midSess.cdp, 12000)).nonBlankCanvases > 0;

    const tPdf0 = performance.now();
    openSingleSecond(fixtures.pdfPath);
    await waitForTelemetry(midSess.cdp, `(t) => t.openDocs.some((d) => d.sourceFormat === 'pdf' && d.id === t.activeDocId)`);
    const pdfOpenMs = Number((performance.now() - tPdf0).toFixed(2));
    const pdfRendered = (await waitForNonBlankCanvas(midSess.cdp, 12000)).nonBlankCanvases > 0;

    const tDcm0 = performance.now();
    openSingleSecond(fixtures.dicomDir);
    await waitForTelemetry(midSess.cdp, `(t) => t.openDocs.some((d) => d.sourceFormat === 'dicom' && d.id === t.activeDocId)`);
    const singleDicomOpenMs = Number((performance.now() - tDcm0).toFixed(2));
    const dicomSingleRendered = (await waitForNonBlankCanvas(midSess.cdp, 12000)).nonBlankCanvases > 0;
    const dicomShot = await midSess.cdp.shot('win_native_unicode_dicom.png');

    // Close extra single tabs before full-series Medium 267 run
    await midSess.cdp.evalJs(`(async () => {
      for (let k = 0; k < 6; k++) {
        const t = window.__slideflowReadTelemetry?.();
        if (!t || t.openDocCount <= 1) break;
        const b = [...document.querySelectorAll('.sf-doc-tab button[aria-label^="Close "]')].pop();
        b?.click();
        await new Promise(r => setTimeout(r, 150));
      }
    })()`);
    await sleep(300);

    // Run Full-Series Medium 267 CT + 3D MPR + Audience + Switch to Small 48 under Mid-Range profile
    const midSeriesResult = await runDicomFullSeriesWorkflow(midSess, {
      seriesDir: medium267Dir,
      expectedSlides: 267,
      testEviction: false,
      testMpr: true,
      switchStudyDir: small48Dir,
      switchSlides: 48,
      shotMpr: 'win_native_mpr.png',
      shotAudience: 'win_native_audience.png',
    });

    // Recovery & Settings save
    const recoveryCheck = await midSess.cdp.evalJs(`(async () => {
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

    allExceptions.push(...midSess.cdp.exceptions);
    aggregatedGpuEvents.gpuProcessFailures += midSess.cdp.gpuEventLog.gpuProcessFailures;
    aggregatedGpuEvents.webglContextLost += midSess.cdp.gpuEventLog.webglContextLost;
    try { midSess.cdp.ws.close(); } catch {}
    spawnSync('taskkill', ['/PID', String(midSess.child.pid), '/T', '/F'], { stdio: 'ignore' });
    activeChild = null;
    await sleep(600);

    // 4. LOW-RESOURCE SIMULATED PROFILE PASS (SLIDEFLOW_RESOURCE_PROFILE=low + 2-core affinity 0x3)
    const lowPort = await getFreePort();
    const lowSess = await launchInstalledExe(exePath, lowPort, userDataLow, launchMode !== 'gpu', 'low');
    if (!lowSess) throw new Error('Installed SlideFlow Studio.exe failed under low-resource profile');
    activeChild = lowSess.child;
    lowSess.exePath = exePath;

    const affinityResult = applyWindowsProcessorAffinity(3); // 0x3 = 2 logical CPUs
    const lowIdleMem = measureWindowsProcessTree(lowSess.child.pid);
    const lowIdleTel = await lowSess.cdp.evalJs(`window.__slideflowReadTelemetry?.()`);

    // On Low-Resource (128 MiB decoded cap), Small 48 verifies 3D MPR, then Medium 267 (133.5 MiB) or Stress 540 (270 MiB) triggers eviction + restoration!
    const lowEvictTargetDir = stress540Dir || medium267Dir;
    const lowEvictSlides = stress540Dir ? 540 : 267;
    const lowSmallSeries = await runDicomFullSeriesWorkflow(lowSess, {
      seriesDir: small48Dir,
      expectedSlides: 48,
      testEviction: false,
      testMpr: true,
      switchStudyDir: null,
      switchSlides: 0,
      shotMpr: null,
      shotAudience: null,
    });
    const lowEvictionSeries = await runDicomFullSeriesWorkflow(lowSess, {
      seriesDir: lowEvictTargetDir,
      expectedSlides: lowEvictSlides,
      testEviction: true,
      testMpr: false,
      switchStudyDir: null,
      switchSlides: 0,
      shotMpr: null,
      shotAudience: null,
    });

    allExceptions.push(...lowSess.cdp.exceptions);
    aggregatedGpuEvents.gpuProcessFailures += lowSess.cdp.gpuEventLog.gpuProcessFailures;
    aggregatedGpuEvents.webglContextLost += lowSess.cdp.gpuEventLog.webglContextLost;
    try { lowSess.cdp.ws.close(); } catch {}
    spawnSync('taskkill', ['/PID', String(lowSess.child.pid), '/T', '/F'], { stdio: 'ignore' });
    activeChild = null;
    await sleep(600);

    // 5. WARM STARTUP + SETTINGS PERSISTENCE RELAUNCH ON userDataMid
    const warmPort = await getFreePort();
    const relaunched = await launchInstalledExe(exePath, warmPort, userDataMid, launchMode !== 'gpu', 'mid');
    let persistedShowDiagnostics = false;
    let warmStartupMs = null;
    if (relaunched) {
      activeChild = relaunched.child;
      warmStartupMs = relaunched.startupMs;
      persistedShowDiagnostics = await relaunched.cdp.evalJs(`window.slideflow.loadSettings().then(s => s?.grid?.showDiagnostics === true)`);
      relaunchExceptions.push(...relaunched.cdp.exceptions);
      try { relaunched.cdp.ws.close(); } catch {}
      spawnSync('taskkill', ['/PID', String(relaunched.child.pid), '/T', '/F'], { stdio: 'ignore' });
      activeChild = null;
      await sleep(800);
    }

    // 6. Silent NSIS uninstall & strict removal verification
    let uninstallerRan = false;
    let uninstalledCleanly = false;
    let desktopShortcutRemoved = !expectedShortcuts.createDesktopShortcut;
    let startMenuShortcutRemoved = !expectedShortcuts.createStartMenuShortcut;

    if (fs.existsSync(uninstallerPath)) {
      execFileSync(uninstallerPath, ['/S'], { stdio: 'ignore', timeout: 180000 });
      uninstallerRan = true;
      for (let i = 0; i < 90; i += 1) {
        const exeGone = !fs.existsSync(exePath);
        const deskGone = !expectedShortcuts.createDesktopShortcut || !fs.existsSync(desktopShortcut);
        const menuGone = !expectedShortcuts.createStartMenuShortcut || !fs.existsSync(startMenuFlat);
        if (exeGone && deskGone && menuGone) {
          uninstalledCleanly = true;
          desktopShortcutRemoved = deskGone;
          startMenuShortcutRemoved = menuGone;
          break;
        }
        await sleep(500);
      }
      await sleep(700);
      if (!uninstalledCleanly) {
        desktopShortcutRemoved = !fs.existsSync(desktopShortcut);
        startMenuShortcutRemoved = !fs.existsSync(startMenuFlat);
      }
    }

    // 7. Strict temp directory cleanup before report serialization
    fs.rmSync(tempRoot, { recursive: true, force: true, maxRetries: 15, retryDelay: 300 });
    const tempCleanupSucceeded = !fs.existsSync(tempRoot);

    aggregatedGpuEvents.renderingSucceeded = pptxRendered && pdfRendered && dicomSingleRendered && midSeriesResult.passed;
    const gpuClassification = classifyWindowsGpuRenderer(gpuInfo, launchMode, aggregatedGpuEvents);

    const memoryCollectionSucceeded = Boolean(
      midIdleMem &&
        midSeriesResult.memory.loadedProcessTree &&
        midSeriesResult.memory.afterCloseProcessTree &&
        midSeriesResult.memory.afterReopenCloseProcessTree &&
        lowIdleMem &&
        lowEvictionSeries.memory.loadedProcessTree &&
        lowEvictionSeries.memory.afterCloseProcessTree
    );

    const evalInput = {
      installerSucceeded,
      installedExeExists,
      appLaunched: Boolean(appInfo?.version),
      appVersionMatches: appInfo?.version === VERSION,
      rendererLoaded: Boolean(appInfo?.windowRole === 'studio'),
      pptxPassed: pptxRendered,
      pdfPassed: pdfRendered,
      dicomSinglePassed: dicomSingleRendered,
      dicomSeriesPassed: midSeriesResult.passed && lowSmallSeries.passed && lowEvictionSeries.passed,
      recoveryPassed: Boolean(recoveryCheck?.found),
      settingsPersisted: persistedShowDiagnostics === true,
      desktopShortcutCreated,
      startMenuShortcutCreated,
      desktopShortcutRemoved,
      startMenuShortcutRemoved,
      uninstallerRan,
      uninstalledCleanly,
      tempCleanupSucceeded,
      memoryCollectionSucceeded,
      exceptions: allExceptions,
      relaunchExceptions,
      gpuEvents: aggregatedGpuEvents,
    };

    const verdict = evaluateWindowsQualificationPass(evalInput, expectedShortcuts);

    const report = {
      executedAt: new Date().toISOString(),
      osPlatform: `${os.platform()} ${os.arch()} ${os.release()}`,
      hostHardware,
      installerFile: path.basename(installerPath),
      installerBytes: fs.statSync(installerPath).size,
      appVersion: appInfo?.version,
      launchMode,
      gpuInfo,
      gpuClassification,
      expectedShortcuts,
      installerChecks: {
        installerSucceeded,
        installedExeExists,
        desktopShortcutCreated,
        startMenuShortcutCreated,
        uninstallerRan,
        uninstalledCleanly,
        desktopShortcutRemoved,
        startMenuShortcutRemoved,
        tempCleanupSucceeded,
      },
      startupMs: {
        coldMidMs: midSess.startupMs,
        warmMidMs: warmStartupMs,
        coldLowMs: lowSess.startupMs,
      },
      singleFileChecks: {
        pptxOpenMs,
        pptxRendered,
        pdfOpenMs,
        pdfRendered,
        singleDicomOpenMs,
        dicomSingleRendered,
        recoveryFound: Boolean(recoveryCheck?.found),
        persistedShowDiagnostics,
      },
      stressPreflight,
      profiles: {
        mid: {
          mode: 'SIMULATED_RESOURCE_PROFILE',
          resourcePolicy: midIdleTel?.resourcePolicy ?? null,
          workerConfig: midIdleTel?.worker ?? null,
          idleProcessTree: midIdleMem,
          medium267Series: midSeriesResult,
        },
        low: {
          mode: 'SIMULATED_RESOURCE_PROFILE',
          affinityApplied: affinityResult,
          resourcePolicy: lowIdleTel?.resourcePolicy ?? null,
          workerConfig: lowIdleTel?.worker ?? null,
          idleProcessTree: lowIdleMem,
          small48MprSeries: lowSmallSeries,
          evictionSeries: lowEvictionSeries,
        },
      },
      memoryCollectionSucceeded,
      exceptions: allExceptions,
      relaunchExceptions,
      screenshots: [launchShot, dicomShot, 'win_native_mpr.png', 'win_native_audience.png'],
      failedChecks: verdict.failedChecks,
      status: verdict.status,
    };

    const outJson = path.join(EVIDENCE_DIR, 'windows_native_ci_results.json');
    fs.writeFileSync(outJson, JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report, null, 2));
    if (report.status !== 'PASS') process.exit(1);
  } finally {
    if (activeChild) {
      spawnSync('taskkill', ['/PID', String(activeChild.pid), '/T', '/F'], { stdio: 'ignore' });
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
