import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const SUPPORTED_LAUNCH_EXTENSIONS = new Set([
  'pptx',
  'ppsx',
  'pptm',
  'ppt',
  'pdf',
  'dcm',
  'dicom',
  'ima',
  'mp4',
  'm4v',
  'webm',
  'mov',
  'mp3',
  'wav',
  'm4a',
  'ogg',
]);

export interface RendererEntryUrlOptions {
  devServerUrl?: string;
  distIndexPath: string;
  hash?: string;
}

export interface ExtractLaunchFileOptions {
  existsSync?: (filePath: string) => boolean;
  isDirectorySync?: (filePath: string) => boolean;
  allowDirectories?: boolean;
  appPath?: string;
}

/**
 * Converts a local dist/index.html path (POSIX, Windows drive letter, or Windows UNC)
 * into a properly encoded file:/// URL, preserving any optional route hash.
 */
export function resolveRendererEntryUrl(options: RendererEntryUrlOptions): string {
  const hash = options.hash ?? '';
  if (options.devServerUrl) {
    return `${options.devServerUrl}${hash}`;
  }

  const target = options.distIndexPath;

  // Handle Windows drive paths ("C:\Program Files\...") explicitly so conversion is identical on all hosts.
  const winDriveMatch = /^([a-zA-Z]):(.*)$/.exec(target);
  if (winDriveMatch) {
    const drive = winDriveMatch[1].toUpperCase();
    const rest = winDriveMatch[2]
      .replace(/\\/g, '/')
      .split('/')
      .filter((seg) => seg.length > 0)
      .map((seg) => encodeURIComponent(seg))
      .join('/');
    return `file:///${drive}:${rest ? `/${rest}` : '/'}${hash}`;
  }

  // Handle Windows UNC network paths ("\\Server\Share\...")
  const winUncMatch = /^\\\\([^\\]+)\\(.*)$/.exec(target);
  if (winUncMatch) {
    const server = encodeURIComponent(winUncMatch[1]);
    const rest = winUncMatch[2]
      .replace(/\\/g, '/')
      .split('/')
      .filter((seg) => seg.length > 0)
      .map((seg) => encodeURIComponent(seg))
      .join('/');
    return `file://${server}${rest ? `/${rest}` : '/'}${hash}`;
  }

  return `${pathToFileURL(path.resolve(target)).href}${hash}`;
}

function stripMatchingQuotes(raw: string): string {
  const trimmed = raw.trim();
  if (
    trimmed.length >= 2 &&
    ((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'")))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function extractExtension(filePath: string): string {
  const lastSlash = Math.max(filePath.lastIndexOf('/'), filePath.lastIndexOf('\\'));
  const base = lastSlash >= 0 ? filePath.slice(lastSlash + 1) : filePath;
  const dot = base.lastIndexOf('.');
  if (dot <= 0 || dot === base.length - 1) return '';
  return base.slice(dot + 1).toLowerCase();
}

/**
 * Extracts the first existing presentation/PDF file path from process argv
 * across macOS and Windows invocations (ignoring flags, '.', and appPath).
 */
export function extractLaunchFilePath(
  argv: string[],
  options?: ExtractLaunchFileOptions
): string | null {
  const exists = options?.existsSync ?? fs.existsSync;
  const appPath = options?.appPath ? path.resolve(options.appPath) : undefined;
  const allowDirectories = Boolean(options?.allowDirectories);
  const isDirectory =
    options?.isDirectorySync ??
    ((p: string) => {
      try {
        return fs.statSync(p).isDirectory();
      } catch {
        return false;
      }
    });

  for (const rawArg of argv.slice(1)) {
    const candidate = stripMatchingQuotes(rawArg);
    if (!candidate || candidate === '.' || candidate.startsWith('-')) {
      continue;
    }
    if (appPath && (candidate === options?.appPath || path.resolve(candidate) === appPath)) {
      continue;
    }
    try {
      if (!exists(candidate)) {
        continue;
      }
      if (allowDirectories && isDirectory(candidate)) {
        return candidate;
      }
    } catch {
      continue;
    }
    const ext = extractExtension(candidate);
    if (!SUPPORTED_LAUNCH_EXTENSIONS.has(ext)) {
      continue;
    }
    return candidate;
  }
  return null;
}
