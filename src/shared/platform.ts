export type AppPlatform = 'darwin' | 'win32' | 'linux' | 'other';

interface GlobalPlatformProbe {
  slideflow?: { platform?: string };
  navigator?: {
    userAgentData?: { platform?: string };
    platform?: string;
    userAgent?: string;
  };
  process?: { platform?: string };
}

export function normalizePlatform(raw?: string | null): AppPlatform {
  const val = (raw ?? '').trim().toLowerCase();
  if (!val) return 'other';
  if (val === 'darwin' || val === 'mac' || val === 'macos' || val.includes('mac')) {
    return 'darwin';
  }
  if (val === 'win32' || val === 'windows' || val.startsWith('win')) {
    return 'win32';
  }
  if (val === 'linux' || val.includes('linux')) {
    return 'linux';
  }
  return 'other';
}

export function getRuntimePlatform(override?: string): AppPlatform {
  if (override !== undefined) {
    return normalizePlatform(override);
  }
  const g = globalThis as unknown as GlobalPlatformProbe;
  if (g.slideflow?.platform) {
    return normalizePlatform(g.slideflow.platform);
  }
  const navPlatform =
    g.navigator?.userAgentData?.platform || g.navigator?.platform || g.navigator?.userAgent;
  if (navPlatform) {
    return normalizePlatform(navPlatform);
  }
  if (g.process?.platform) {
    return normalizePlatform(g.process.platform);
  }
  return 'darwin';
}

export function isMacPlatform(platform?: string): boolean {
  return getRuntimePlatform(platform) === 'darwin';
}

export function isWindowsPlatform(platform?: string): boolean {
  return getRuntimePlatform(platform) === 'win32';
}

export function getModKeyLabel(platform?: string): 'Cmd' | 'Ctrl' {
  return isMacPlatform(platform) ? 'Cmd' : 'Ctrl';
}

export function getAltKeyLabel(platform?: string): 'Option' | 'Alt' {
  return isMacPlatform(platform) ? 'Option' : 'Alt';
}

export function formatMenuShortcut(
  combo: { mod?: boolean; alt?: boolean; shift?: boolean; key: string },
  platform?: string
): string {
  const mac = isMacPlatform(platform);
  const parts: string[] = [];
  if (combo.mod) parts.push(mac ? 'Cmd' : 'Ctrl');
  if (combo.alt) parts.push(mac ? 'Option' : 'Alt');
  if (combo.shift) parts.push('Shift');
  parts.push(combo.key);
  return parts.join('+');
}

export function formatFileWriteErrorMessage(
  err: unknown,
  context?: { action?: 'save' | 'export'; fileName?: string }
): string {
  const code =
    err && typeof err === 'object' && 'code' in err && typeof (err as { code?: unknown }).code === 'string'
      ? (err as { code: string }).code
      : '';

  const raw = err instanceof Error ? err.message : typeof err === 'string' ? err : String(err ?? '');
  const firstLine = raw.split(/\r?\n/, 1)[0] ?? '';
  const cleanMsg = firstLine
    .replace(/^Error invoking remote method '[^']+':\s*/i, '')
    .replace(/^(?:SafeFileWriteError|Error):\s*/i, '')
    .trim();

  const verb = context?.action === 'export' ? 'export' : 'save';
  const target = context?.fileName ? ` "${context.fileName}"` : '';

  if (code === 'FILE_LOCKED' || /\bFILE_LOCKED\b|locked by another process|\b(EBUSY|EPERM)\b/i.test(cleanMsg)) {
    return `Cannot ${verb}${target} because the file is open or locked by another app (such as PowerPoint or OneDrive). Close the other app or use Save As to save a copy. Your original file was not modified.`;
  }

  if (code === 'ENOSPC' || /\bENOSPC\b|no space left/i.test(cleanMsg)) {
    return `Cannot ${verb}${target}: disk is full. Free up storage space or choose another drive. Your original file was not modified.`;
  }

  if (
    code === 'EACCES' ||
    code === 'EROFS' ||
    /\b(EACCES|EROFS)\b|permission denied|read-only/i.test(cleanMsg)
  ) {
    return `Cannot ${verb}${target}: permission denied or folder is read-only. Choose another folder with Save As.`;
  }

  if (code === 'ENOENT' || /\bENOENT\b|no such file/i.test(cleanMsg)) {
    return `Cannot ${verb}${target}: destination folder could not be found. Choose another location with Save As.`;
  }

  return `Could not ${verb}${target}. Please try Save As to choose another location. Your original file was not modified.`;
}

export interface WheelZoomInput {
  deltaY: number;
  deltaMode: number;
  ctrlKey: boolean;
  metaKey: boolean;
  speed: number;
  invertWheelZoom: boolean;
  platform?: string;
}

/**
 * Normalizes zoom wheel delta across macOS trackpads, Windows Precision Touchpads
 * (which fire fractional/small Ctrl+Wheel pixel deltas on pinch), and discrete Windows mouse
 * Ctrl+Wheel notches (±100/±120 px or DOM_DELTA_LINE) without altering macOS zoom physics.
 */
export function computeWheelZoomFactor(input: WheelZoomInput): number {
  const speed = Math.max(0.4, Math.min(2.2, input.speed));
  const invDir = input.invertWheelZoom ? -1 : 1;

  if (isMacPlatform(input.platform)) {
    const clampedDy = Math.max(-45, Math.min(45, input.deltaY));
    const intensity = input.ctrlKey ? 0.011 : 0.004 * speed * invDir;
    return Math.exp(-clampedDy * intensity);
  }

  const isTouchpadPinch =
    input.ctrlKey && input.deltaMode === 0 && (!Number.isInteger(input.deltaY) || Math.abs(input.deltaY) < 40);

  if (isTouchpadPinch) {
    const clampedDy = Math.max(-45, Math.min(45, input.deltaY));
    return Math.exp(-clampedDy * 0.011);
  }

  const pixelDeltaY =
    input.deltaMode === 1
      ? input.deltaY * 16
      : input.deltaMode === 2
      ? input.deltaY * 100
      : input.deltaY;
  const clampedDy = Math.max(-45, Math.min(45, pixelDeltaY));
  return Math.exp(-clampedDy * 0.004 * speed * invDir);
}
