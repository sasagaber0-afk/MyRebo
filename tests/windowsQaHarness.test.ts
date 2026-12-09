import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const {
  resolveExpectedShortcuts,
  classifyWindowsGpuRenderer,
  evaluateWindowsQualificationPass,
  parseWindowsProcessTreeMemory,
} = require('../scripts/qa/windowsQaHelpers.cjs');

function makePassingResults(overrides = {}) {
  return {
    installerSucceeded: true,
    installedExeExists: true,
    appLaunched: true,
    appVersionMatches: true,
    rendererLoaded: true,
    pptxPassed: true,
    pdfPassed: true,
    dicomSinglePassed: true,
    dicomSeriesPassed: true,
    recoveryPassed: true,
    settingsPersisted: true,
    desktopShortcutCreated: true,
    startMenuShortcutCreated: true,
    desktopShortcutRemoved: true,
    startMenuShortcutRemoved: true,
    uninstallerRan: true,
    uninstalledCleanly: true,
    tempCleanupSucceeded: true,
    memoryCollectionSucceeded: true,
    exceptions: [],
    relaunchExceptions: [],
    gpuEvents: { gpuProcessFailures: 0, webglContextLost: 0, canvasRenderFailures: 0 },
    ...overrides,
  };
}

describe('Windows QA Harness Helpers', () => {
  it('resolves expected shortcuts from NSIS configuration including false overrides', () => {
    expect(resolveExpectedShortcuts(undefined)).toEqual({
      createDesktopShortcut: true,
      createStartMenuShortcut: true,
      shortcutName: 'SlideFlow Studio',
    });

    expect(
      resolveExpectedShortcuts({
        createDesktopShortcut: false,
        createStartMenuShortcut: true,
        shortcutName: 'SlideFlow Custom',
      })
    ).toEqual({
      createDesktopShortcut: false,
      createStartMenuShortcut: true,
      shortcutName: 'SlideFlow Custom',
    });
  });

  it('passes only when every required assertion succeeds', () => {
    const out = evaluateWindowsQualificationPass(makePassingResults(), {
      createDesktopShortcut: true,
      createStartMenuShortcut: true,
    });
    expect(out).toEqual({ status: 'PASS', failedChecks: [] });
  });

  it('does not fail when an intentionally disabled shortcut is absent', () => {
    const out = evaluateWindowsQualificationPass(
      makePassingResults({
        desktopShortcutCreated: false,
        desktopShortcutRemoved: false,
      }),
      {
        createDesktopShortcut: false,
        createStartMenuShortcut: true,
      }
    );
    expect(out).toEqual({ status: 'PASS', failedChecks: [] });
  });

  it('fails every false-pass scenario (shortcuts, uninstaller, cleanup, series, exceptions)', () => {
    const requiredBoolFields = [
      'installerSucceeded',
      'installedExeExists',
      'appLaunched',
      'appVersionMatches',
      'rendererLoaded',
      'pptxPassed',
      'pdfPassed',
      'dicomSinglePassed',
      'dicomSeriesPassed',
      'recoveryPassed',
      'settingsPersisted',
      'desktopShortcutCreated',
      'startMenuShortcutCreated',
      'desktopShortcutRemoved',
      'startMenuShortcutRemoved',
      'uninstallerRan',
      'uninstalledCleanly',
      'tempCleanupSucceeded',
    ];

    for (const field of requiredBoolFields) {
      const out = evaluateWindowsQualificationPass(
        makePassingResults({ [field]: false }),
        { createDesktopShortcut: true, createStartMenuShortcut: true }
      );
      expect(out.status).toBe('FAIL');
      expect(out.failedChecks).toContain(field);
    }

    const withExc = evaluateWindowsQualificationPass(
      makePassingResults({ exceptions: ['Uncaught ReferenceError'] }),
      { createDesktopShortcut: true, createStartMenuShortcut: true }
    );
    expect(withExc.status).toBe('FAIL');
    expect(withExc.failedChecks).toContain('exceptions');

    const withRelaunchExc = evaluateWindowsQualificationPass(
      makePassingResults({ relaunchExceptions: ['Settings parse error'] }),
      { createDesktopShortcut: true, createStartMenuShortcut: true }
    );
    expect(withRelaunchExc.status).toBe('FAIL');
    expect(withRelaunchExc.failedChecks).toContain('relaunchExceptions');

    const withGpuLoss = evaluateWindowsQualificationPass(
      makePassingResults({ gpuEvents: { gpuProcessFailures: 0, webglContextLost: 1, canvasRenderFailures: 0 } }),
      { createDesktopShortcut: true, createStartMenuShortcut: true }
    );
    expect(withGpuLoss.status).toBe('FAIL');
    expect(withGpuLoss.failedChecks).toContain('webglContextLost');
  });

  it('marks qualification BLOCKED (never PASS) when memory collection fails', () => {
    const out = evaluateWindowsQualificationPass(
      makePassingResults({ memoryCollectionSucceeded: false }),
      { createDesktopShortcut: true, createStartMenuShortcut: true }
    );
    expect(out.status).toBe('BLOCKED');
    expect(out.failedChecks).toContain('memoryCollectionSucceeded');
  });

  it('classifies SwiftShader, --disable-gpu, and genuine D3D11 GPUs accurately', () => {
    const swift = classifyWindowsGpuRenderer(
      {
        glVendor: 'Google Inc. (Google)',
        glRenderer: 'ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)',
      },
      'gpu',
      { renderingSucceeded: true, gpuProcessFailures: 0, webglContextLost: 0, canvasRenderFailures: 0 }
    );
    expect(swift.classification).toBe('SOFTWARE_SWIFTSHADER');
    expect(swift.isAngle).toBe(true);
    expect(swift.isSwiftShader).toBe(true);
    expect(swift.hardwareGpuVerified).toBe(false);
    expect(swift.hardwareGpuQualification).toContain('HARDWARE-GATED');
    expect(swift.swiftShaderVerified).toBe(true);
    expect(swift.softwareRenderingCompatibilityVerified).toBe(true);

    const disabledGpu = classifyWindowsGpuRenderer(
      { glVendor: null, glRenderer: null },
      'software-fallback',
      { renderingSucceeded: true }
    );
    expect(disabledGpu.classification).toBe('SOFTWARE_DISABLED_GPU');
    expect(disabledGpu.hardwareGpuVerified).toBe(false);
    expect(disabledGpu.softwareRenderingCompatibilityVerified).toBe(true);

    const d3d11 = classifyWindowsGpuRenderer(
      {
        glVendor: 'Google Inc. (NVIDIA)',
        glRenderer: 'ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 Direct3D11 vs_5_0 ps_5_0, D3D11)',
      },
      'gpu',
      { renderingSucceeded: true, gpuProcessFailures: 0, webglContextLost: 0, canvasRenderFailures: 0 }
    );
    expect(d3d11.classification).toBe('HARDWARE_ACCELERATED');
    expect(d3d11.backend).toBe('d3d11');
    expect(d3d11.hardwareGpuVerified).toBe(true);
    expect(d3d11.swiftShaderVerified).toBe(false);
  });

  it('parses Windows PowerShell process tree WorkingSet64 and returns null on invalid input', () => {
    const sample = JSON.stringify([
      {
        ProcessId: 1000,
        ParentProcessId: 500,
        Name: 'SlideFlow Studio.exe',
        WorkingSetSize: 104857600,
        CommandLine: '"C:\\App\\SlideFlow Studio.exe"',
      },
      {
        ProcessId: 1001,
        ParentProcessId: 1000,
        Name: 'SlideFlow Studio.exe',
        WorkingSetSize: 209715200,
        CommandLine: '"C:\\App\\SlideFlow Studio.exe" --type=renderer',
      },
      {
        ProcessId: 1002,
        ParentProcessId: 1000,
        Name: 'SlideFlow Studio.exe',
        WorkingSetSize: 52428800,
        CommandLine: '"C:\\App\\SlideFlow Studio.exe" --type=gpu-process',
      },
      {
        ProcessId: 1003,
        ParentProcessId: 1000,
        Name: 'SlideFlow Studio.exe',
        WorkingSetSize: 26214400,
        CommandLine: '"C:\\App\\SlideFlow Studio.exe" --type=utility',
      },
      {
        ProcessId: 9999,
        ParentProcessId: 1,
        Name: 'other.exe',
        WorkingSetSize: 999999999,
        CommandLine: 'other.exe',
      },
    ]);

    const mem = parseWindowsProcessTreeMemory(sample, 1000);
    expect(mem).toEqual({
      processCount: 4,
      totalRssMb: 375,
      mainMb: 100,
      rendererMb: 200,
      gpuMb: 50,
      utilityMb: 25,
    });

    expect(parseWindowsProcessTreeMemory('', 1000)).toBeNull();
    expect(parseWindowsProcessTreeMemory('{bad json', 1000)).toBeNull();
    expect(parseWindowsProcessTreeMemory(sample, 8888)).toBeNull();
  });
});
