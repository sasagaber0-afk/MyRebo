#!/usr/bin/env node
/**
 * Strict qualification helpers for Windows native CI installer,
 * GPU/SwiftShader classification, shortcut verification, and
 * PowerShell Win32_Process memory tree parsing.
 */

function resolveExpectedShortcuts(pkgBuildNsis) {
  const nsis = pkgBuildNsis && typeof pkgBuildNsis === 'object' ? pkgBuildNsis : {};
  const shortcutName =
    typeof nsis.shortcutName === 'string' && nsis.shortcutName.trim().length > 0
      ? nsis.shortcutName.trim()
      : 'SlideFlow Studio';
  return {
    createDesktopShortcut: nsis.createDesktopShortcut !== false,
    createStartMenuShortcut: nsis.createStartMenuShortcut !== false,
    shortcutName,
  };
}

function classifyWindowsGpuRenderer(gpuInfo, launchMode = 'gpu', gpuEvents = {}) {
  const glVendor = gpuInfo?.glVendor ? String(gpuInfo.glVendor) : null;
  const glRenderer = gpuInfo?.glRenderer ? String(gpuInfo.glRenderer) : null;
  const lower = (glRenderer || '').toLowerCase();
  const isAngle = lower.includes('angle');

  const isSwiftShader =
    lower.includes('swiftshader') ||
    lower.includes('llvmpipe') ||
    lower.includes('microsoft basic render') ||
    lower.includes('software adapter');

  let backend = 'unknown';
  if (isSwiftShader) {
    backend = lower.includes('vulkan') ? 'vulkan-swiftshader' : 'swiftshader';
  } else if (launchMode === 'software-fallback') {
    backend = 'disabled-gpu';
  } else if (lower.includes('d3d11') || lower.includes('direct3d11')) {
    backend = 'd3d11';
  } else if (lower.includes('vulkan')) {
    backend = 'vulkan';
  } else if (lower.includes('opengl')) {
    backend = 'opengl';
  }

  const gpuProcessFailures = Number(gpuEvents?.gpuProcessFailures ?? 0);
  const webglContextLost = Number(gpuEvents?.webglContextLost ?? 0);
  const canvasRenderFailures = Number(gpuEvents?.canvasRenderFailures ?? 0);
  const renderingSucceeded = gpuEvents?.renderingSucceeded !== false && canvasRenderFailures === 0;

  const isSoftwareRenderer = isSwiftShader || launchMode === 'software-fallback';
  const hardwareGpuVerified = Boolean(
    glRenderer &&
      !isSoftwareRenderer &&
      launchMode === 'gpu' &&
      gpuProcessFailures === 0 &&
      webglContextLost === 0 &&
      canvasRenderFailures === 0 &&
      (backend === 'd3d11' || backend === 'vulkan' || backend === 'opengl')
  );
  const swiftShaderVerified = Boolean(isSwiftShader && renderingSucceeded && gpuProcessFailures === 0);
  const softwareRenderingCompatibilityVerified = Boolean(
    isSoftwareRenderer && renderingSucceeded && canvasRenderFailures === 0
  );

  let classification = 'UNKNOWN';
  if (isSwiftShader) {
    classification = 'SOFTWARE_SWIFTSHADER';
  } else if (launchMode === 'software-fallback') {
    classification = 'SOFTWARE_DISABLED_GPU';
  } else if (hardwareGpuVerified) {
    classification = 'HARDWARE_ACCELERATED';
  }

  return {
    classification,
    isAngle,
    backend,
    glVendor,
    glRenderer,
    isSwiftShader,
    isSoftwareRenderer,
    hardwareGpuVerified,
    hardwareGpuQualification: hardwareGpuVerified ? 'Hardware GPU Verified' : 'HARDWARE-GATED (Not Verified)',
    swiftShaderVerified,
    softwareRenderingCompatibilityVerified,
    gpuProcessFailures,
    webglContextLost,
    canvasRenderFailures,
  };
}

function evaluateWindowsQualificationPass(results, expectedShortcutsInput) {
  const expected = resolveExpectedShortcuts(expectedShortcutsInput);
  const r = results && typeof results === 'object' ? results : {};
  const failedChecks = [];

  const requiredFlags = [
    ['installerSucceeded', r.installerSucceeded],
    ['installedExeExists', r.installedExeExists],
    ['appLaunched', r.appLaunched],
    ['appVersionMatches', r.appVersionMatches],
    ['rendererLoaded', r.rendererLoaded],
    ['pptxPassed', r.pptxPassed],
    ['pdfPassed', r.pdfPassed],
    ['dicomSinglePassed', r.dicomSinglePassed],
    ['dicomSeriesPassed', r.dicomSeriesPassed],
    ['recoveryPassed', r.recoveryPassed],
    ['settingsPersisted', r.settingsPersisted],
    ['uninstallerRan', r.uninstallerRan],
    ['uninstalledCleanly', r.uninstalledCleanly],
    ['tempCleanupSucceeded', r.tempCleanupSucceeded],
  ];

  for (const [name, val] of requiredFlags) {
    if (val !== true) failedChecks.push(name);
  }

  if (expected.createDesktopShortcut) {
    if (r.desktopShortcutCreated !== true) failedChecks.push('desktopShortcutCreated');
    if (r.desktopShortcutRemoved !== true) failedChecks.push('desktopShortcutRemoved');
  }
  if (expected.createStartMenuShortcut) {
    if (r.startMenuShortcutCreated !== true) failedChecks.push('startMenuShortcutCreated');
    if (r.startMenuShortcutRemoved !== true) failedChecks.push('startMenuShortcutRemoved');
  }

  if (!Array.isArray(r.exceptions) || r.exceptions.length > 0) {
    failedChecks.push('exceptions');
  }
  if (Array.isArray(r.relaunchExceptions) && r.relaunchExceptions.length > 0) {
    failedChecks.push('relaunchExceptions');
  }

  if (r.gpuEvents && typeof r.gpuEvents === 'object') {
    if (Number(r.gpuEvents.gpuProcessFailures ?? 0) > 0) failedChecks.push('gpuProcessFailures');
    if (Number(r.gpuEvents.webglContextLost ?? 0) > 0) failedChecks.push('webglContextLost');
    if (Number(r.gpuEvents.canvasRenderFailures ?? 0) > 0) failedChecks.push('canvasRenderFailures');
  }

  const memoryOk = r.memoryCollectionSucceeded === true;
  if (!memoryOk) {
    failedChecks.push('memoryCollectionSucceeded');
    return {
      status: 'BLOCKED',
      failedChecks,
    };
  }

  return {
    status: failedChecks.length === 0 ? 'PASS' : 'FAIL',
    failedChecks,
  };
}

function toMb(bytes) {
  return Math.round((Number(bytes || 0) / (1024 * 1024)) * 100) / 100;
}

function parseWindowsProcessTreeMemory(rawJsonText, rootPid) {
  if (!rawJsonText || typeof rawJsonText !== 'string' || !Number.isFinite(rootPid) || rootPid <= 0) {
    return null;
  }
  let parsed;
  try {
    parsed = JSON.parse(rawJsonText.trim());
  } catch {
    return null;
  }
  const rows = Array.isArray(parsed) ? parsed : parsed && typeof parsed === 'object' ? [parsed] : [];
  if (rows.length === 0) return null;

  const byPid = new Map();
  const childrenByParent = new Map();
  for (const row of rows) {
    const pid = Number(row.ProcessId);
    const ppid = Number(row.ParentProcessId);
    if (!Number.isFinite(pid)) continue;
    byPid.set(pid, row);
    if (!childrenByParent.has(ppid)) childrenByParent.set(ppid, []);
    childrenByParent.get(ppid).push(pid);
  }

  if (!byPid.has(rootPid)) return null;

  const treePids = [];
  const visited = new Set();
  const queue = [rootPid];
  while (queue.length > 0) {
    const pid = queue.shift();
    if (visited.has(pid)) continue;
    visited.add(pid);
    treePids.push(pid);
    const kids = childrenByParent.get(pid) || [];
    for (const k of kids) {
      if (!visited.has(k) && byPid.has(k)) queue.push(k);
    }
  }

  let totalBytes = 0;
  let mainBytes = 0;
  let rendererBytes = 0;
  let gpuBytes = 0;
  let utilityBytes = 0;

  for (const pid of treePids) {
    const row = byPid.get(pid);
    const ws = Number(row.WorkingSetSize ?? 0);
    if (!Number.isFinite(ws) || ws < 0) continue;
    totalBytes += ws;
    const cmd = String(row.CommandLine || '');
    if (pid === rootPid || (!cmd.includes('--type=') && row === byPid.get(rootPid))) {
      mainBytes += ws;
    } else if (cmd.includes('--type=renderer')) {
      rendererBytes += ws;
    } else if (cmd.includes('--type=gpu-process')) {
      gpuBytes += ws;
    } else {
      utilityBytes += ws;
    }
  }

  return {
    processCount: treePids.length,
    totalRssMb: toMb(totalBytes),
    mainMb: toMb(mainBytes),
    rendererMb: toMb(rendererBytes),
    gpuMb: toMb(gpuBytes),
    utilityMb: toMb(utilityBytes),
  };
}

module.exports = {
  resolveExpectedShortcuts,
  classifyWindowsGpuRenderer,
  evaluateWindowsQualificationPass,
  parseWindowsProcessTreeMemory,
};
