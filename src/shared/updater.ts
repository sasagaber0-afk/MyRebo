export const GITHUB_RELEASE_OWNER = 'sasagaber0-afk';
export const GITHUB_RELEASE_REPO = 'MyRebo';
export const GITHUB_RELEASES_BASE_URL = `https://github.com/${GITHUB_RELEASE_OWNER}/${GITHUB_RELEASE_REPO}/releases`;
export const GITHUB_API_RELEASES_URL = `https://api.github.com/repos/${GITHUB_RELEASE_OWNER}/${GITHUB_RELEASE_REPO}/releases`;

export const ALLOWED_UPDATE_HOSTS = new Set<string>([
  'github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
  'github-releases.githubusercontent.com',
  'api.github.com',
]);

export type UpdateChannel = 'stable' | 'beta';

export type UpdateStatus =
  | 'idle'
  | 'checking'
  | 'up-to-date'
  | 'available'
  | 'downloading'
  | 'downloaded'
  | 'ready'
  | 'installing'
  | 'error'
  | 'offline';

export type UpdateDeliveryMode = 'auto-nsis' | 'auto-mac' | 'manual-dmg';

export interface UpdateProgressInfo {
  percent: number;
  transferred: number;
  total: number;
  bytesPerSecond: number;
  isDifferential: boolean;
}

export interface UpdateStateSnapshot {
  currentVersion: string;
  status: UpdateStatus;
  deliveryMode: UpdateDeliveryMode;
  canAutoInstall: boolean;
  channel: UpdateChannel;
  autoCheck: boolean;
  autoDownload: boolean;
  availableVersion: string | null;
  releaseNotes: string | null;
  releaseDate: string | null;
  downloadUrl: string | null;
  releasePageUrl: string | null;
  progress: UpdateProgressInfo | null;
  downloadedFilePath: string | null;
  dismissedVersion: string | null;
  lastCheckedAt: number | null;
  errorMessage: string | null;
  errorCode: string | null;
  presentationActive: boolean;
  restartRequiredConfirmation: boolean;
}

export interface InstallUpdateResult {
  started: boolean;
  reason: 'installing' | 'presentation-active' | 'manual-download-only' | 'not-ready' | 'error';
  message: string;
}

export interface ParsedSemver {
  major: number;
  minor: number;
  patch: number;
  prerelease: Array<number | string>;
  raw: string;
}

const SEMVER_RE = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

export function parseSemver(input: string): ParsedSemver | null {
  if (typeof input !== 'string') return null;
  const trimmed = input.trim();
  const match = SEMVER_RE.exec(trimmed);
  if (!match) return null;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  if (!Number.isSafeInteger(major) || !Number.isSafeInteger(minor) || !Number.isSafeInteger(patch)) {
    return null;
  }
  const prerelease = match[4]
    ? match[4].split('.').map((part) => (/^\d+$/.test(part) ? Number(part) : part))
    : [];
  return {
    major,
    minor,
    patch,
    prerelease,
    raw: trimmed.replace(/^v/, ''),
  };
}

export function compareSemver(aRaw: string, bRaw: string): -1 | 0 | 1 {
  const a = parseSemver(aRaw);
  const b = parseSemver(bRaw);
  if (!a || !b) {
    if (aRaw === bRaw) return 0;
    return aRaw > bRaw ? 1 : -1;
  }
  if (a.major !== b.major) return a.major > b.major ? 1 : -1;
  if (a.minor !== b.minor) return a.minor > b.minor ? 1 : -1;
  if (a.patch !== b.patch) return a.patch > b.patch ? 1 : -1;

  // Release > prerelease per SemVer 2.0.0
  if (a.prerelease.length === 0 && b.prerelease.length === 0) return 0;
  if (a.prerelease.length === 0) return 1;
  if (b.prerelease.length === 0) return -1;

  const len = Math.max(a.prerelease.length, b.prerelease.length);
  for (let i = 0; i < len; i++) {
    const idA = a.prerelease[i];
    const idB = b.prerelease[i];
    if (idA === undefined) return -1;
    if (idB === undefined) return 1;
    if (idA === idB) continue;
    const aNum = typeof idA === 'number';
    const bNum = typeof idB === 'number';
    // Numeric identifiers always have lower precedence than non-numeric identifiers
    if (aNum && !bNum) return -1;
    if (!aNum && bNum) return 1;
    return idA > idB ? 1 : -1;
  }
  return 0;
}

export function isNewerVersion(candidate: string, current: string): boolean {
  const parsedCandidate = parseSemver(candidate);
  const parsedCurrent = parseSemver(current);
  if (!parsedCandidate || !parsedCurrent) return false;
  return compareSemver(parsedCandidate.raw, parsedCurrent.raw) > 0;
}

export function isPrereleaseVersion(version: string): boolean {
  const parsed = parseSemver(version);
  return Boolean(parsed && parsed.prerelease.length > 0);
}

export interface SourceValidationResult {
  valid: boolean;
  reason?: string;
  parsedUrl?: URL;
}

export function validateUpdateSourceUrl(
  rawUrl: string,
  options?: { allowLocalhostForTest?: boolean }
): SourceValidationResult {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    return { valid: false, reason: 'Empty update source URL' };
  }
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { valid: false, reason: 'Malformed update source URL' };
  }

  const host = parsed.hostname.toLowerCase();
  const isLocalTestHost =
    Boolean(options?.allowLocalhostForTest) && (host === '127.0.0.1' || host === 'localhost');

  if (isLocalTestHost) {
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { valid: false, reason: `Unsupported protocol: ${parsed.protocol}` };
    }
    return { valid: true, parsedUrl: parsed };
  }

  if (parsed.protocol !== 'https:') {
    return { valid: false, reason: `Insecure or disallowed protocol: ${parsed.protocol}` };
  }

  if (!ALLOWED_UPDATE_HOSTS.has(host)) {
    return { valid: false, reason: `Untrusted update host: ${host}` };
  }

  const expectedRepoPrefix = `/${GITHUB_RELEASE_OWNER}/${GITHUB_RELEASE_REPO}/`.toLowerCase();
  const pathLower = parsed.pathname.toLowerCase();
  if (host === 'github.com' && !pathLower.startsWith(expectedRepoPrefix)) {
    return { valid: false, reason: `GitHub URL does not match ${GITHUB_RELEASE_OWNER}/${GITHUB_RELEASE_REPO}` };
  }
  if (host === 'api.github.com' && !pathLower.startsWith(`/repos${expectedRepoPrefix}`)) {
    return { valid: false, reason: `GitHub API URL does not match ${GITHUB_RELEASE_OWNER}/${GITHUB_RELEASE_REPO}` };
  }

  return { valid: true, parsedUrl: parsed };
}

export function sanitizeReleaseNotes(raw: unknown): string | null {
  if (!raw) return null;
  let text = '';
  if (typeof raw === 'string') {
    text = raw;
  } else if (Array.isArray(raw)) {
    text = raw
      .map((entry) => {
        if (!entry || typeof entry !== 'object') return '';
        const item = entry as { version?: unknown; note?: unknown };
        const ver = typeof item.version === 'string' ? item.version : '';
        const note = typeof item.note === 'string' ? item.note : '';
        return ver ? `${ver}\n${note}` : note;
      })
      .filter(Boolean)
      .join('\n\n');
  } else {
    return null;
  }

  const stripped = text
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h[1-6]|tr)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/\r\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  if (!stripped) return null;
  return stripped.length > 8000 ? `${stripped.slice(0, 7997)}...` : stripped;
}

const OFFLINE_ERROR_TOKENS = [
  'ENOTFOUND',
  'EAI_AGAIN',
  'ERR_INTERNET_DISCONNECTED',
  'ERR_NAME_NOT_RESOLVED',
  'ERR_NETWORK_CHANGED',
  'ENETDOWN',
  'ENETUNREACH',
  'ECONNREFUSED',
  'ECONNRESET',
  'ETIMEDOUT',
  'EHOSTUNREACH',
  'ERR_CONNECTION_TIMED_OUT',
  'ERR_FAILED',
];

export function classifyUpdaterError(err: unknown): {
  isOffline: boolean;
  code: string;
  message: string;
} {
  const errObj = err && typeof err === 'object' ? (err as { code?: unknown; message?: unknown }) : {};
  const rawCode = typeof errObj.code === 'string' ? errObj.code : '';
  const rawMessage = err instanceof Error ? err.message : typeof errObj.message === 'string' ? errObj.message : String(err ?? '');
  const upper = `${rawCode} ${rawMessage}`.toUpperCase();

  for (const token of OFFLINE_ERROR_TOKENS) {
    if (upper.includes(token)) {
      return {
        isOffline: true,
        code: token,
        message: 'Unable to reach GitHub Releases (offline or network unavailable).',
      };
    }
  }

  if (upper.includes('SHA512') || upper.includes('CHECKSUM')) {
    return {
      isOffline: false,
      code: 'ERR_CHECKSUM_MISMATCH',
      message: 'Downloaded update failed SHA-512 integrity verification and was discarded.',
    };
  }

  if (upper.includes('INVALID_SIGNATURE') || upper.includes('NOT SIGNED')) {
    return {
      isOffline: false,
      code: 'ERR_INVALID_SIGNATURE',
      message: 'Update signature verification failed. Please download manually from GitHub Releases.',
    };
  }

  if (upper.includes('404') || upper.includes('CHANNEL_FILE_NOT_FOUND') || upper.includes('NO PUBLISHED VERSIONS') || upper.includes('LATEST_VERSION_NOT_FOUND')) {
    return {
      isOffline: false,
      code: 'ERR_NO_RELEASE_METADATA',
      message: 'No published update release metadata was found on GitHub yet.',
    };
  }

  const singleLine = rawMessage.split('\n')[0]?.trim() || 'Update operation failed.';
  const sanitized = singleLine.length > 220 ? `${singleLine.slice(0, 217)}...` : singleLine;
  return {
    isOffline: false,
    code: rawCode || 'ERR_UPDATE_FAILED',
    message: sanitized,
  };
}

export function buildGithubReleaseUrl(version?: string | null): string {
  if (!version) return GITHUB_RELEASES_BASE_URL;
  const parsed = parseSemver(version);
  const clean = parsed ? parsed.raw : version.trim().replace(/^v/, '');
  if (!clean) return GITHUB_RELEASES_BASE_URL;
  return `${GITHUB_RELEASES_BASE_URL}/tag/v${clean}`;
}

export function buildMacDmgDownloadUrl(version: string): string {
  const parsed = parseSemver(version);
  const clean = parsed ? parsed.raw : version.trim().replace(/^v/, '');
  return `${GITHUB_RELEASES_BASE_URL}/download/v${clean}/SlideFlow-Studio-${clean}-x64.dmg`;
}

export function shouldShowUpdateBanner(
  updateState: UpdateStateSnapshot | null,
  persistedDismissedVersion: string | null | undefined,
  presentationActive: boolean
): boolean {
  if (!updateState || presentationActive) return false;
  if (!updateState.availableVersion) return false;

  const isDisplayableStatus =
    updateState.status === 'ready' ||
    updateState.status === 'downloaded' ||
    (updateState.status === 'available' && updateState.deliveryMode === 'manual-dmg');
  if (!isDisplayableStatus) return false;

  const availClean = updateState.availableVersion.trim().replace(/^v/, '');
  const stateDismissed = updateState.dismissedVersion?.trim().replace(/^v/, '') || null;
  const settingsDismissed = persistedDismissedVersion?.trim().replace(/^v/, '') || null;

  if (availClean === stateDismissed || availClean === settingsDismissed) {
    return false;
  }
  return true;
}
