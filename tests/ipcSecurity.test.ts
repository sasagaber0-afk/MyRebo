import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SafeFileWriteError, TEMP_FILE_SUFFIX, safeWriteFileAtomic } from '../src/main/platform/safeFileWrite';
import { StorageAndRecoveryManager } from '../src/main/recoveryManager';
import {
  FileCapabilityError,
  FileCapabilityManager,
  MAX_DICOM_SINGLE_FILE_IPC_BYTES,
  MAX_GENERAL_IPC_FILE_BYTES,
  MAX_IMAGE_FILE_IPC_BYTES,
  MAX_MEDIA_FILE_IPC_BYTES,
  PRESENTATION_EXTENSIONS,
  WRITABLE_PRESENTATION_EXTENSIONS,
  type CapabilityFsOps,
  collectDicomFilesInDirectory,
  readFileWithinSizeLimit,
  resolveMaxIpcFileBytes,
  sanitizeSuggestedFileName,
  validateRawFilePath,
} from '../src/main/security/fileCapabilities';
import {
  CHANNEL_ROLE_POLICIES,
  IpcAuthorizationError,
  IpcAuthorizationGuard,
  assertValidAudienceInput,
  assertValidAudienceMetrics,
  assertValidAudienceSyncPayload,
  assertValidBase64Payload,
  assertValidConfirmOverwriteArgs,
  assertValidDisplayPreferencesPatch,
  assertValidDocId,
  assertValidRecoveryEntry,
  assertValidSampleName,
  assertValidSaveFileOptions,
  buildRendererCsp,
  isAllowedRendererUrl,
  type IpcBrowserWindowLike,
  type IpcEventLike,
  type IpcFrameLike,
} from '../src/main/security/ipcAuthorization';
import { migrateAndValidateSettings } from '../src/shared/settings';

function expectCapErrorCode(fn: () => unknown, code: FileCapabilityError['code']): void {
  try {
    fn();
    throw new Error(`Expected FileCapabilityError(${code}) but succeeded`);
  } catch (err) {
    expect(err).toBeInstanceOf(FileCapabilityError);
    expect((err as FileCapabilityError).code).toBe(code);
  }
}

function expectIpcErrorCode(fn: () => unknown, code: IpcAuthorizationError['code']): void {
  try {
    fn();
    throw new Error(`Expected IpcAuthorizationError(${code}) but succeeded`);
  } catch (err) {
    expect(err).toBeInstanceOf(IpcAuthorizationError);
    expect((err as IpcAuthorizationError).code).toBe(code);
  }
}

function makeMockWindow(opts: {
  id: number;
  wcId: number;
  url: string;
  destroyed?: boolean;
}): {
  win: IpcBrowserWindowLike;
  mainFrame: IpcFrameLike;
  event: IpcEventLike;
} {
  const mainFrame: IpcFrameLike = { url: opts.url, parent: null };
  const webContents = {
    id: opts.wcId,
    isDestroyed: () => Boolean(opts.destroyed),
    mainFrame,
  };
  const win: IpcBrowserWindowLike = {
    id: opts.id,
    isDestroyed: () => Boolean(opts.destroyed),
    webContents,
  };
  return {
    win,
    mainFrame,
    event: { sender: webContents, senderFrame: mainFrame },
  };
}

describe('Workstream B — Electron IPC, Capability & Filesystem Security Hardening', () => {
  let tmpRoot: string;
  let distIndexPath: string;
  let trustedFileUrl: string;

  beforeAll(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'slideflow-sec-test-'));
    const distDir = path.join(tmpRoot, 'app', 'dist');
    fs.mkdirSync(distDir, { recursive: true });
    distIndexPath = path.join(distDir, 'index.html');
    fs.writeFileSync(distIndexPath, '<!doctype html><html></html>', 'utf8');
    trustedFileUrl = `${pathToFileURL(distIndexPath).href}#audience?displayId=1`;
  });

  afterAll(() => {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  describe('A. Filesystem Capabilities & Path Validation (12 cases)', () => {
    it('1. grants read capability and authorizes valid read for authorized files', () => {
      const dir = path.join(tmpRoot, 'cap-read');
      fs.mkdirSync(dir, { recursive: true });
      const pdfFile = path.join(dir, 'Radiology_Case.pdf');
      fs.writeFileSync(pdfFile, '%PDF-1.4\n', 'utf8');

      const mgr = new FileCapabilityManager();
      const cap = mgr.issueCapability({
        filePath: pdfFile,
        ownerWindowId: 101,
        permissions: ['read'],
        scope: 'dialog-open',
        allowedExtensions: PRESENTATION_EXTENSIONS,
      });

      expect(cap.token).toMatch(/^sfcap_[0-9a-f]{64}$/);
      expect(cap.canWrite).toBe(false);
      const auth = mgr.authorizeRead(cap.token, 101);
      expect(auth.canonicalPath).toBe(fs.realpathSync(pdfFile));
      expect(auth.extension).toBe('pdf');
    });

    it('2. grants read+write capability and authorizes valid write for editable PPTX', () => {
      const dir = path.join(tmpRoot, 'cap-write');
      fs.mkdirSync(dir, { recursive: true });
      const pptxFile = path.join(dir, 'Editable_Lecture.pptx');
      fs.writeFileSync(pptxFile, 'PK\x03\x04', 'utf8');

      const mgr = new FileCapabilityManager();
      const cap = mgr.issueCapability({
        filePath: pptxFile,
        ownerWindowId: 102,
        permissions: ['read', 'write'],
        scope: 'dialog-open',
        allowedExtensions: WRITABLE_PRESENTATION_EXTENSIONS,
      });

      expect(cap.canWrite).toBe(true);
      expect(mgr.authorizeRead(cap.token, 102).fileName).toBe('Editable_Lecture.pptx');
      expect(mgr.authorizeWrite(cap.token, 102).canonicalPath).toBe(fs.realpathSync(pptxFile));
    });

    it('3. read-only capability rejects authorizeWrite with PERMISSION_DENIED', () => {
      const dir = path.join(tmpRoot, 'cap-ro');
      fs.mkdirSync(dir, { recursive: true });
      const pptFile = path.join(dir, 'Legacy_Deck.ppt');
      fs.writeFileSync(pptFile, 'legacy', 'utf8');

      const mgr = new FileCapabilityManager();
      const cap = mgr.issueCapability({
        filePath: pptFile,
        ownerWindowId: 103,
        permissions: ['read'],
        scope: 'dialog-open',
        allowedExtensions: PRESENTATION_EXTENSIONS,
      });

      expectCapErrorCode(() => mgr.authorizeWrite(cap.token, 103), 'PERMISSION_DENIED');

      // Sample scope can never receive write permission even if requested
      expectCapErrorCode(
        () =>
          mgr.issueCapability({
            filePath: pptFile,
            ownerWindowId: 103,
            permissions: ['read', 'write'],
            scope: 'sample',
          }),
        'PERMISSION_DENIED'
      );
    });

    it('4. unknown, malformed, or forged capability tokens are rejected with INVALID_TOKEN', () => {
      const mgr = new FileCapabilityManager();
      const forged = `sfcap_${'a'.repeat(64)}`;

      expectCapErrorCode(() => mgr.authorizeRead(forged, 1), 'INVALID_TOKEN');
      expectCapErrorCode(() => mgr.authorizeWrite(forged, 1), 'INVALID_TOKEN');
      expectCapErrorCode(() => mgr.authorizeRead('', 1), 'INVALID_TOKEN');
      expectCapErrorCode(() => mgr.authorizeRead('/etc/passwd', 1), 'INVALID_TOKEN');
      expectCapErrorCode(() => mgr.authorizeRead(12345, 1), 'INVALID_TOKEN');
      expectCapErrorCode(() => mgr.authorizeWrite(null, 1), 'INVALID_TOKEN');
    });

    it('5. revoked capability tokens are rejected on read and write with REVOKED_TOKEN', () => {
      const dir = path.join(tmpRoot, 'cap-revoke');
      fs.mkdirSync(dir, { recursive: true });
      const pptx = path.join(dir, 'RevokeMe.pptx');
      fs.writeFileSync(pptx, 'PK\x03\x04', 'utf8');

      const mgr = new FileCapabilityManager();
      const cap = mgr.issueCapability({
        filePath: pptx,
        ownerWindowId: 50,
        permissions: ['read', 'write'],
        scope: 'dialog-save',
      });

      // Another window cannot revoke window 50's capability
      expectCapErrorCode(() => mgr.revokeToken(cap.token, 99), 'WRONG_WINDOW');
      expect(mgr.revokeToken(cap.token, 50)).toBe(true);
      expect(mgr.revokeToken(cap.token, 50)).toBe(false);

      expectCapErrorCode(() => mgr.authorizeRead(cap.token, 50), 'REVOKED_TOKEN');
      expectCapErrorCode(() => mgr.authorizeWrite(cap.token, 50), 'REVOKED_TOKEN');
    });

    it('6. token bound to Studio window is rejected when used by another window (WRONG_WINDOW)', () => {
      const dir = path.join(tmpRoot, 'cap-window-bind');
      fs.mkdirSync(dir, { recursive: true });
      const pptx = path.join(dir, 'WindowBound.pptx');
      fs.writeFileSync(pptx, 'PK\x03\x04', 'utf8');

      const mgr = new FileCapabilityManager();
      const cap = mgr.issueCapability({
        filePath: pptx,
        ownerWindowId: 10,
        permissions: ['read', 'write'],
        scope: 'dialog-open',
      });

      expectCapErrorCode(() => mgr.authorizeRead(cap.token, 20), 'WRONG_WINDOW');
      expectCapErrorCode(() => mgr.authorizeWrite(cap.token, 20), 'WRONG_WINDOW');
      expect(mgr.authorizeRead(cap.token, 10).fileName).toBe('WindowBound.pptx');
    });

    it('7. rejects path traversal (../, ..\\, encoded %2e%2e / %2f / %5c)', () => {
      const mgr = new FileCapabilityManager();
      const badPaths = [
        '/Users/tst/Presentations/../secret.pptx',
        'C:\\Presentations\\..\\..\\Windows\\win.ini',
        '/Users/tst/%2e%2e/secret.pptx',
        '/Users/tst/foo%2fbar/deck.pptx',
        'C:\\Decks\\foo%5cbar\\deck.pptx',
        '..\\..\\etc\\passwd.pptx',
      ];
      for (const bad of badPaths) {
        expectCapErrorCode(() => validateRawFilePath(bad), 'INVALID_PATH');
        expectCapErrorCode(
          () =>
            mgr.issueCapability({
              filePath: bad,
              ownerWindowId: 1,
              permissions: ['read'],
              scope: 'dialog-open',
            }),
          'INVALID_PATH'
        );
      }
    });

    it('8. rejects null bytes, control chars, Win32 device paths, incomplete UNC, and drive-relative paths', () => {
      const malformed = [
        '',
        '   ',
        '/tmp/deck\0.pptx',
        '/tmp/deck\nname.pptx',
        '/tmp/foo%00.pptx',
        '\\\\.\\PhysicalDrive0',
        '\\\\?\\C:\\Decks\\Lecture.pptx',
        '\\\\OnlyServer',
        '\\\\ServerOnly\\',
        'C:relative.pptx',
        'a'.repeat(5000),
      ];
      for (const p of malformed) {
        expectCapErrorCode(() => validateRawFilePath(p), 'INVALID_PATH');
      }
      expect(sanitizeSuggestedFileName('../../evil\0<name>:?.pptx')).toBe('evil_name___.pptx');
      expect(sanitizeSuggestedFileName('...')).toBe('presentation.pptx');
    });

    it('9. blocks symlink escapes inside allowed roots and post-grant symlink swaps', () => {
      const dir = path.join(tmpRoot, 'cap-symlink');
      const samplesDir = path.join(dir, 'samples');
      const outsideDir = path.join(dir, 'outside');
      fs.mkdirSync(samplesDir, { recursive: true });
      fs.mkdirSync(outsideDir, { recursive: true });

      const secretFile = path.join(outsideDir, 'Secret_Patient_Data.pptx');
      fs.writeFileSync(secretFile, 'SECRET', 'utf8');
      const escapeLink = path.join(samplesDir, 'EscapeLink.pptx');
      fs.symlinkSync(secretFile, escapeLink);

      const mgr = new FileCapabilityManager();
      expectCapErrorCode(() => mgr.resolveSampleFile(samplesDir, 'EscapeLink.pptx'), 'SYMLINK_ESCAPE');
      expectCapErrorCode(
        () =>
          mgr.issueCapability({
            filePath: escapeLink,
            ownerWindowId: 7,
            permissions: ['read'],
            scope: 'dialog-open',
            allowedRoot: samplesDir,
          }),
        'SYMLINK_ESCAPE'
      );

      // Post-grant symlink swap on an initially legitimate regular file
      const legitFile = path.join(dir, 'Legit_Target.pptx');
      fs.writeFileSync(legitFile, 'PK-LEGIT', 'utf8');
      const swapCap = mgr.issueCapability({
        filePath: legitFile,
        ownerWindowId: 7,
        permissions: ['read', 'write'],
        scope: 'dialog-open',
      });
      expect(mgr.authorizeRead(swapCap.token, 7).fileName).toBe('Legit_Target.pptx');

      fs.unlinkSync(legitFile);
      fs.symlinkSync(secretFile, legitFile);
      expectCapErrorCode(() => mgr.authorizeRead(swapCap.token, 7), 'SYMLINK_ESCAPE');
      expectCapErrorCode(() => mgr.authorizeWrite(swapCap.token, 7), 'SYMLINK_ESCAPE');
    });

    it('10. accepts real Unicode/Arabic spaced paths plus Windows drive and UNC paths', () => {
      const arabicDir = path.join(tmpRoot, 'محاضرات الأشعة', 'Chest Imaging 01');
      fs.mkdirSync(arabicDir, { recursive: true });
      const arabicDeck = path.join(arabicDir, 'حالة رقم ١ — عرض.pptx');
      fs.writeFileSync(arabicDeck, 'PK\x03\x04ARABIC', 'utf8');

      const mgr = new FileCapabilityManager();
      const realCap = mgr.issueCapability({
        filePath: arabicDeck,
        ownerWindowId: 33,
        permissions: ['read', 'write'],
        scope: 'dialog-open',
      });
      expect(mgr.authorizeRead(realCap.token, 33).fileName).toBe('حالة رقم ١ — عرض.pptx');
      expect(mgr.authorizeWrite(realCap.token, 33).canonicalPath).toBe(fs.realpathSync(arabicDeck));

      // Simulated Windows filesystem for drive letter & UNC paths with Arabic & spaces
      const winPaths = new Set([
        'C:\\Presentations\\دكتور أحمد\\Lecture 01.pptx',
        '\\\\RadiologyServer\\Shared Decks\\الحالات الطبية\\Grand Rounds.pptx',
      ]);
      const winDirs = new Set([
        'C:\\Presentations\\دكتور أحمد',
        '\\\\RadiologyServer\\Shared Decks\\الحالات الطبية',
      ]);
      const mockWinFs: CapabilityFsOps = {
        existsSync: (p) => winPaths.has(p) || winDirs.has(p),
        realpathSync: (p) => p,
        lstatSync: (p) => ({
          isFile: () => winPaths.has(p),
          isDirectory: () => winDirs.has(p),
          isSymbolicLink: () => false,
        }),
        statSync: (p) => ({
          isFile: () => winPaths.has(p),
          isDirectory: () => winDirs.has(p),
          isSymbolicLink: () => false,
        }),
        readdirSync: () => [],
      };
      const winMgr = new FileCapabilityManager({ fsOps: mockWinFs, platform: 'win32' });

      const driveCap = winMgr.issueCapability({
        filePath: 'C:\\Presentations\\دكتور أحمد\\Lecture 01.pptx',
        ownerWindowId: 44,
        permissions: ['read', 'write'],
        scope: 'dialog-open',
      });
      expect(winMgr.authorizeRead(driveCap.token, 44).extension).toBe('pptx');
      expect(winMgr.authorizeWrite(driveCap.token, 44).fileName).toBe('Lecture 01.pptx');

      const uncCap = winMgr.issueCapability({
        filePath: '\\\\RadiologyServer\\Shared Decks\\الحالات الطبية\\Grand Rounds.pptx',
        ownerWindowId: 44,
        permissions: ['read', 'write'],
        scope: 'dialog-save',
      });
      expect(winMgr.authorizeRead(uncCap.token, 44).fileName).toBe('Grand Rounds.pptx');
      expect(winMgr.authorizeWrite(uncCap.token, 44).canonicalDir).toBe(
        '\\\\RadiologyServer\\Shared Decks\\الحالات الطبية'
      );
    });

    it('11. strictly confines sample file listing and opening to the samples root directory', () => {
      const root = path.join(tmpRoot, 'samples-confine');
      const samples = path.join(root, 'samples');
      const nested = path.join(samples, 'nested');
      fs.mkdirSync(nested, { recursive: true });
      fs.writeFileSync(path.join(root, 'package.json'), '{"secret":true}', 'utf8');
      fs.writeFileSync(path.join(samples, 'Showcase.pptx'), 'PK-SAMPLE', 'utf8');
      fs.writeFileSync(path.join(samples, 'Guide.pdf'), '%PDF-SAMPLE', 'utf8');
      fs.writeFileSync(path.join(samples, 'notes.txt'), 'not a deck', 'utf8');
      fs.writeFileSync(path.join(nested, 'Hidden.pptx'), 'nested', 'utf8');
      fs.symlinkSync(path.join(root, 'package.json'), path.join(samples, 'Symlink.pptx'));

      const mgr = new FileCapabilityManager();
      const listed = mgr.listSampleFiles(samples);
      expect(listed.map((s) => s.name).sort()).toEqual(['Guide.pdf', 'Showcase.pptx']);

      expect(mgr.resolveSampleFile(samples, 'Showcase.pptx').fileName).toBe('Showcase.pptx');
      expectCapErrorCode(() => mgr.resolveSampleFile(samples, '../package.json'), 'INVALID_PATH');
      expectCapErrorCode(() => mgr.resolveSampleFile(samples, 'nested/Hidden.pptx'), 'INVALID_PATH');
      expectCapErrorCode(() => mgr.resolveSampleFile(samples, 'notes.txt'), 'UNSUPPORTED_EXTENSION');
      expectCapErrorCode(() => mgr.resolveSampleFile(samples, 'Symlink.pptx'), 'SYMLINK_ESCAPE');
      expectCapErrorCode(() => mgr.resolveSampleFile(samples, 'Missing.pptx'), 'NOT_FOUND');
    });

    it('12. limits recent file reopening strictly to Main-authorized recent IDs and sanitizes renderer view', () => {
      const dir = path.join(tmpRoot, 'recent-auth');
      fs.mkdirSync(dir, { recursive: true });
      const deck = path.join(dir, 'Cardiology_Rounds.pptx');
      fs.writeFileSync(deck, 'PK-RECENT', 'utf8');

      const mgr = new FileCapabilityManager();
      mgr.seedTrustedRecentFiles([
        { filePath: '/etc/passwd', title: 'Bad Ext', openedAt: 1, lastSlideIndex: 0 },
        { filePath: '../../traversal.pptx', title: 'Traversal', openedAt: 2, lastSlideIndex: 0 },
        { filePath: deck, title: 'Cardiology Rounds', openedAt: 3, lastSlideIndex: 1 },
      ]);

      const rendererView = mgr.getSanitizedRecentFilesForRenderer();
      expect(rendererView).toHaveLength(1);
      expect(rendererView[0].filePath).toBe('Cardiology_Rounds.pptx');
      expect(rendererView[0].id).toMatch(/^sfrec_[0-9a-f]{32}$/);

      const persistedView = mgr.getPersistedRecentFiles();
      expect(persistedView[0].filePath).toBe(deck);

      const resolved = mgr.resolveTrustedRecentFile(rendererView[0].id);
      expect(resolved.canonicalPath).toBe(fs.realpathSync(deck));

      expectCapErrorCode(() => mgr.resolveTrustedRecentFile(deck), 'INVALID_TOKEN');
      expectCapErrorCode(() => mgr.resolveTrustedRecentFile(`sfrec_${'0'.repeat(32)}`), 'INVALID_TOKEN');

      fs.unlinkSync(deck);
      expectCapErrorCode(() => mgr.resolveTrustedRecentFile(rendererView[0].id), 'NOT_FOUND');
    });
  });

  describe('B. IPC Sender Authorization & Payload Validation (8 cases)', () => {
    it('13. authorizes Studio main-frame window at trusted URL on Studio channels', () => {
      const studio = makeMockWindow({ id: 1, wcId: 10, url: trustedFileUrl });
      const audience = makeMockWindow({ id: 2, wcId: 20, url: trustedFileUrl });
      const guard = new IpcAuthorizationGuard({
        getStudioWindow: () => studio.win,
        getAudienceWindows: () => [audience.win],
        isAllowedUrl: (url) => isAllowedRendererUrl(url, { distIndexPath }),
      });

      const ctx = guard.authorizeEvent('dialog:save-file', studio.event);
      expect(ctx).toEqual({ role: 'studio', windowId: 1, webContentsId: 10 });
      expect(guard.authorizeEvent('settings:save', studio.event).role).toBe('studio');
      expect(guard.authorizeEvent('file:write-authorized', studio.event).role).toBe('studio');
    });

    it('14. blocks Audience window from Studio-only file, dialog, and sample channels', () => {
      const studio = makeMockWindow({ id: 1, wcId: 10, url: trustedFileUrl });
      const audience = makeMockWindow({ id: 2, wcId: 20, url: trustedFileUrl });
      const guard = new IpcAuthorizationGuard({
        getStudioWindow: () => studio.win,
        getAudienceWindows: () => [audience.win],
        isAllowedUrl: (url) => isAllowedRendererUrl(url, { distIndexPath }),
      });

      const studioFileChannels = [
        'dialog:open-presentation',
        'dialog:open-image',
        'dialog:save-file',
        'dialog:confirm-overwrite',
        'file:read-authorized',
        'file:write-authorized',
        'file:revoke-capability',
        'file:open-recent',
        'file:open-sample',
        'samples:list',
        'app:consume-pending-file',
      ];
      for (const ch of studioFileChannels) {
        expectIpcErrorCode(() => guard.authorizeEvent(ch, audience.event), 'ROLE_DENIED');
      }
    });

    it('15. blocks Audience window from settings:save, updater, recovery, displays, and audience:sync', () => {
      const studio = makeMockWindow({ id: 1, wcId: 10, url: trustedFileUrl });
      const audience = makeMockWindow({ id: 2, wcId: 20, url: trustedFileUrl });
      const guard = new IpcAuthorizationGuard({
        getStudioWindow: () => studio.win,
        getAudienceWindows: () => [audience.win],
        isAllowedUrl: (url) => isAllowedRendererUrl(url, { distIndexPath }),
      });

      const studioAdminChannels = [
        'settings:save',
        'updater:get-state',
        'updater:check',
        'updater:download',
        'updater:install',
        'updater:dismiss',
        'updater:open-release',
        'updater:set-presentation-active',
        'recovery:write',
        'recovery:clear',
        'recovery:list',
        'recovery:clear-all',
        'displays:set-prefs',
        'audience:open',
        'audience:close',
        'audience:sync',
        'shell:open-external-safe',
        'file:open-session-dialog',
        'dialog:open-media',
        'dialog:open-dicom-folder',
        'onboarding:download-demo-video',
        'app:print',
      ];
      for (const ch of studioAdminChannels) {
        expectIpcErrorCode(() => guard.authorizeEvent(ch, audience.event), 'ROLE_DENIED');
      }
      expect(guard.authorizeEvent('file:open-session-dialog', studio.event).role).toBe('studio');
      expect(guard.authorizeEvent('dialog:open-media', studio.event).role).toBe('studio');
      expect(guard.authorizeEvent('dialog:open-dicom-folder', studio.event).role).toBe('studio');
    });

    it('16. allows Audience on Audience/shared channels and enforces role isolation for Audience-only channels', () => {
      const studio = makeMockWindow({ id: 1, wcId: 10, url: trustedFileUrl });
      const audience = makeMockWindow({ id: 2, wcId: 20, url: trustedFileUrl });
      const guard = new IpcAuthorizationGuard({
        getStudioWindow: () => studio.win,
        getAudienceWindows: () => [audience.win],
        isAllowedUrl: (url) => isAllowedRendererUrl(url, { distIndexPath }),
      });

      expect(guard.authorizeEvent('audience:ready', audience.event).role).toBe('audience');
      expect(guard.authorizeEvent('audience:metrics', audience.event).role).toBe('audience');
      expect(guard.authorizeEvent('audience:input', audience.event).role).toBe('audience');
      expect(guard.authorizeEvent('settings:load', audience.event).role).toBe('audience');
      expect(guard.authorizeEvent('app:info', audience.event).role).toBe('audience');
      expect(guard.authorizeEvent('app:info', studio.event).role).toBe('studio');

      expectIpcErrorCode(() => guard.authorizeEvent('audience:ready', studio.event), 'ROLE_DENIED');
      expectIpcErrorCode(() => guard.authorizeEvent('audience:input', studio.event), 'ROLE_DENIED');
      expectIpcErrorCode(() => guard.authorizeEvent('audience:metrics', studio.event), 'ROLE_DENIED');
      expectIpcErrorCode(() => guard.authorizeEvent('unknown:channel', studio.event), 'ROLE_DENIED');
      expect(Object.keys(CHANNEL_ROLE_POLICIES).length).toBeGreaterThanOrEqual(35);
    });

    it('17. rejects unknown / unregistered webContents senders with UNKNOWN_SENDER', () => {
      const studio = makeMockWindow({ id: 1, wcId: 10, url: trustedFileUrl });
      const stranger = makeMockWindow({ id: 99, wcId: 999, url: trustedFileUrl });
      const guard = new IpcAuthorizationGuard({
        getStudioWindow: () => studio.win,
        getAudienceWindows: () => [],
        isAllowedUrl: (url) => isAllowedRendererUrl(url, { distIndexPath }),
      });

      expectIpcErrorCode(() => guard.authorizeEvent('settings:load', stranger.event), 'UNKNOWN_SENDER');
      expectIpcErrorCode(() => guard.authorizeEvent('settings:load', undefined), 'UNKNOWN_SENDER');
    });

    it('18. rejects destroyed senders and closed/destroyed windows', () => {
      const studioDestroyedSender = makeMockWindow({ id: 1, wcId: 10, url: trustedFileUrl, destroyed: true });
      const guard = new IpcAuthorizationGuard({
        getStudioWindow: () => studioDestroyedSender.win,
        getAudienceWindows: () => [],
        isAllowedUrl: (url) => isAllowedRendererUrl(url, { distIndexPath }),
      });

      expectIpcErrorCode(
        () => guard.authorizeEvent('settings:load', studioDestroyedSender.event),
        'DESTROYED_SENDER'
      );
    });

    it('19. rejects subframe senders and untrusted navigation origins while keeping CSP strict', () => {
      const studio = makeMockWindow({ id: 1, wcId: 10, url: trustedFileUrl });
      const guard = new IpcAuthorizationGuard({
        getStudioWindow: () => studio.win,
        getAudienceWindows: () => [],
        isAllowedUrl: (url) =>
          isAllowedRendererUrl(url, {
            devServerUrl: 'http://127.0.0.1:5173',
            distIndexPath,
          }),
      });

      // Subframe event (senderFrame !== mainFrame or has parent)
      expectIpcErrorCode(
        () =>
          guard.authorizeEvent('settings:load', {
            sender: studio.win.webContents,
            senderFrame: { url: trustedFileUrl, parent: studio.mainFrame },
          }),
        'INVALID_FRAME'
      );

      // Untrusted origin in mainFrame
      studio.mainFrame.url = 'https://attacker.example/exploit.html';
      expectIpcErrorCode(() => guard.authorizeEvent('settings:load', studio.event), 'INVALID_ORIGIN');

      expect(isAllowedRendererUrl('http://127.0.0.1:5173/#audience', { devServerUrl: 'http://127.0.0.1:5173', distIndexPath })).toBe(true);
      expect(isAllowedRendererUrl('http://evil.localhost:5173/', { devServerUrl: 'http://127.0.0.1:5173', distIndexPath })).toBe(false);
      expect(isAllowedRendererUrl('file:///tmp/other.html', { distIndexPath })).toBe(false);
      expect(isAllowedRendererUrl('javascript:alert(1)', { distIndexPath })).toBe(false);

      const prodCsp = buildRendererCsp(undefined);
      expect(prodCsp).toContain("script-src 'self'");
      expect(prodCsp).not.toContain("'unsafe-eval'");
      expect(prodCsp).toContain("object-src 'none'");
      expect(prodCsp).toContain("worker-src 'self' blob:");
      expect(prodCsp).toContain("media-src 'self' blob: data:");
      const devCsp = buildRendererCsp('http://127.0.0.1:5173');
      expect(devCsp).toContain("media-src 'self' blob: data:");
    });

    it('20. validates and rejects malformed or oversized IPC payloads cleanly', () => {
      expect(assertValidBase64Payload(Buffer.from('hello').toString('base64')).toString('utf8')).toBe('hello');
      expectIpcErrorCode(() => assertValidBase64Payload(''), 'INVALID_PAYLOAD');
      expectIpcErrorCode(() => assertValidBase64Payload('not-valid-base64!!!'), 'INVALID_PAYLOAD');
      expectIpcErrorCode(() => assertValidBase64Payload('AAAA'.repeat(100), 64), 'INVALID_PAYLOAD');

      const safeSave = assertValidSaveFileOptions({
        defaultPath: '../../evil\\Deck<1>.pptx',
        base64: Buffer.from('PK').toString('base64'),
        filters: [{ name: 'PowerPoint', extensions: ['pptx'] }],
      });
      expect(safeSave.defaultFileName).toBe('Deck_1_.pptx');
      expectIpcErrorCode(() => assertValidSaveFileOptions(null), 'INVALID_PAYLOAD');

      expectIpcErrorCode(() => assertValidDocId('../escape'), 'INVALID_PAYLOAD');
      expectIpcErrorCode(
        () =>
          assertValidRecoveryEntry({
            docId: 'doc_1',
            title: 'ok',
            savedAt: -1,
            documentJson: '{}',
          }),
        'INVALID_PAYLOAD'
      );
      expect(
        assertValidRecoveryEntry({
          docId: 'doc_1',
          title: 'CT Case\n01',
          filePath: '/Users/secret/folder/CT Case.pptx',
          savedAt: 100,
          documentJson: '{"id":"doc_1"}',
          sessionJson: '{"schemaVersion":1}',
        })
      ).toMatchObject({
        filePath: 'CT Case.pptx',
        sessionJson: '{"schemaVersion":1}',
      });
      expectIpcErrorCode(
        () =>
          assertValidRecoveryEntry({
            docId: 'doc_1',
            title: 'Oversized Session',
            savedAt: 100,
            documentJson: '{"id":"doc_1"}',
            sessionJson: 'x'.repeat(25 * 1024 * 1024),
          }),
        'INVALID_PAYLOAD'
      );

      expectIpcErrorCode(() => assertValidAudienceInput({ type: 'exec-shell' }), 'INVALID_PAYLOAD');
      expectIpcErrorCode(() => assertValidAudienceMetrics({ displayId: 1, width: 0, height: 100 }), 'INVALID_PAYLOAD');
      expectIpcErrorCode(() => assertValidAudienceSyncPayload({}), 'INVALID_PAYLOAD');
      expectIpcErrorCode(
        () =>
          assertValidAudienceSyncPayload({
            presenterState: { isPresenting: true },
            annotationDelta: { kind: 'bad-op', slideId: 's1' },
          }),
        'INVALID_PAYLOAD'
      );
      expectIpcErrorCode(
        () =>
          assertValidAudienceSyncPayload({
            presenterState: { isPresenting: true },
            annotationDelta: { kind: 'add', slideId: 's1' },
          }),
        'INVALID_PAYLOAD'
      );
      expectIpcErrorCode(() => assertValidSampleName('..\\secret.pptx'), 'INVALID_PAYLOAD');
      expect(
        assertValidDisplayPreferencesPatch({
          windowedAudience: true,
          controlAuthority: 'board-priority',
          bad: 'x',
        })
      ).toEqual({
        windowedAudience: true,
        controlAuthority: 'board-priority',
      });
      expect(
        assertValidDisplayPreferencesPatch({
          controlAuthority: 'untrusted-mode',
        })
      ).toEqual({});
      expect(assertValidConfirmOverwriteArgs('../x.pptx', 'Line1\nLine2').fileName).toBe('x.pptx');
    });
  });

  describe('C. Data Safety, Atomic Writes, Recovery & Lifecycle Isolation (5 cases)', () => {
    it('21. authorized write uses safeWriteFileAtomic cleanly on real disk without temp leaks', async () => {
      const dir = path.join(tmpRoot, 'safe-write-auth');
      fs.mkdirSync(dir, { recursive: true });
      const target = path.join(dir, 'Lecture_Save.pptx');
      fs.writeFileSync(target, 'V1-DATA', 'utf8');

      const mgr = new FileCapabilityManager();
      const cap = mgr.issueCapability({
        filePath: target,
        ownerWindowId: 1,
        permissions: ['read', 'write'],
        scope: 'dialog-open',
      });

      const auth = mgr.authorizeWrite(cap.token, 1);
      await safeWriteFileAtomic(auth.canonicalPath, Buffer.from('V2-ATOMIC-DATA', 'utf8'));

      expect(fs.readFileSync(target, 'utf8')).toBe('V2-ATOMIC-DATA');
      expect(fs.readdirSync(dir).filter((n) => n.endsWith(TEMP_FILE_SUFFIX))).toEqual([]);
    });

    it('22. failed atomic write leaves original file intact and keeps capability valid for Save As', async () => {
      const dir = path.join(tmpRoot, 'safe-write-fail');
      fs.mkdirSync(dir, { recursive: true });
      const target = path.join(dir, 'Locked_Deck.pptx');
      fs.writeFileSync(target, 'SACRED-ORIGINAL', 'utf8');

      const mgr = new FileCapabilityManager();
      const cap = mgr.issueCapability({
        filePath: target,
        ownerWindowId: 1,
        permissions: ['read', 'write'],
        scope: 'dialog-open',
      });
      const auth = mgr.authorizeWrite(cap.token, 1);

      let caught: unknown = null;
      try {
        await safeWriteFileAtomic(auth.canonicalPath, Buffer.from('NEW-BYTES', 'utf8'), {
          retryDelaysMs: [1],
          platform: 'win32',
          sleep: async () => {},
          fsOps: {
            rename: async () => {
              const e = new Error('Locked') as Error & { code: string };
              e.code = 'EBUSY';
              throw e;
            },
          },
        });
      } catch (err) {
        caught = err;
      }

      expect(caught).toBeInstanceOf(SafeFileWriteError);
      expect((caught as SafeFileWriteError).code).toBe('FILE_LOCKED');
      expect(fs.readFileSync(target, 'utf8')).toBe('SACRED-ORIGINAL');
      expect(fs.readdirSync(dir).filter((n) => n.endsWith(TEMP_FILE_SUFFIX))).toEqual([]);
      expect(mgr.authorizeRead(cap.token, 1).fileName).toBe('Locked_Deck.pptx');
    });

    it('23. StorageAndRecoveryManager rejects traversal docIds and ignores symlink escapes', async () => {
      const userData = path.join(tmpRoot, 'recovery-sec');
      const outside = path.join(tmpRoot, 'recovery-outside.json');
      fs.writeFileSync(outside, '{"docId":"pwn","title":"Secret","savedAt":999,"documentJson":"{}"}', 'utf8');

      const recMgr = new StorageAndRecoveryManager(userData);
      await expect(
        recMgr.writeRecoverySnapshot({
          docId: '../outside',
          title: 'Bad',
          savedAt: 1,
          documentJson: '{}',
        })
      ).rejects.toThrow();

      await expect(
        recMgr.writeRecoverySnapshot({
          docId: 'doc\0null',
          title: 'Bad',
          savedAt: 1,
          documentJson: '{}',
        })
      ).rejects.toThrow();

      expect(() => recMgr.clearRecoverySnapshot('..\\..\\escape')).toThrow();

      // Plant symlink inside recoveryDir -> must not be read or unlinked by clearAllRecoverySnapshots
      const recoveryDir = path.join(userData, 'recovery');
      fs.symlinkSync(outside, path.join(recoveryDir, 'symlink_leak.json'));
      await recMgr.writeRecoverySnapshot({
        docId: 'doc_valid_1',
        title: 'Valid Snapshot',
        savedAt: 2000,
        documentJson: '{"slides":[]}',
      });

      const list = recMgr.listRecoverySnapshots();
      expect(list.map((e) => e.docId)).toEqual(['doc_valid_1']);

      recMgr.clearAllRecoverySnapshots();
      expect(recMgr.listRecoverySnapshots()).toEqual([]);
      expect(fs.existsSync(outside)).toBe(true);
    });

    it('24. Main-owned recentFiles cannot be poisoned by renderer-submitted settings:save', () => {
      const dir = path.join(tmpRoot, 'settings-poison');
      fs.mkdirSync(dir, { recursive: true });
      const legitDeck = path.join(dir, 'Legit.pptx');
      fs.writeFileSync(legitDeck, 'PK-LEGIT', 'utf8');

      const mgr = new FileCapabilityManager();
      const trustedEntry = mgr.registerTrustedRecentFile(legitDeck, 'Legit Deck');

      // Simulate compromised renderer sending forged recentFiles in settings:save
      const merged = migrateAndValidateSettings({
        theme: 'light',
        recentFiles: [
          {
            id: trustedEntry.id,
            filePath: '/etc/shadow',
            title: 'Poison',
            openedAt: 999999,
            lastSlideIndex: 0,
          },
          'malformed-entry',
        ],
      });
      // Main overwrites merged.recentFiles with trusted Main-owned list
      merged.recentFiles = mgr.getPersistedRecentFiles();

      expect(merged.theme).toBe('light');
      expect(merged.recentFiles).toHaveLength(1);
      expect(merged.recentFiles[0].filePath).toBe(fs.realpathSync(legitDeck));
      expect(mgr.resolveTrustedRecentFile(trustedEntry.id).canonicalPath).toBe(fs.realpathSync(legitDeck));
    });

    it('25. closing or navigating a window revokes all capabilities bound to that window', () => {
      const dir = path.join(tmpRoot, 'window-cleanup');
      fs.mkdirSync(dir, { recursive: true });
      const f1 = path.join(dir, 'One.pptx');
      const f2 = path.join(dir, 'Two.pdf');
      fs.writeFileSync(f1, 'PK1', 'utf8');
      fs.writeFileSync(f2, '%PDF', 'utf8');

      const mgr = new FileCapabilityManager();
      const cap1 = mgr.issueCapability({
        filePath: f1,
        ownerWindowId: 77,
        permissions: ['read', 'write'],
        scope: 'dialog-open',
      });
      const cap2 = mgr.issueCapability({
        filePath: f2,
        ownerWindowId: 77,
        permissions: ['read'],
        scope: 'launch',
      });
      const otherWinCap = mgr.issueCapability({
        filePath: f1,
        ownerWindowId: 88,
        permissions: ['read'],
        scope: 'dialog-open',
      });

      expect(mgr.getActiveTokenCount()).toBe(3);
      expect(mgr.revokeAllForWindow(77)).toBe(2);
      expect(mgr.getActiveTokenCount()).toBe(1);

      expectCapErrorCode(() => mgr.authorizeRead(cap1.token, 77), 'REVOKED_TOKEN');
      expectCapErrorCode(() => mgr.authorizeWrite(cap1.token, 77), 'REVOKED_TOKEN');
      expectCapErrorCode(() => mgr.authorizeRead(cap2.token, 77), 'REVOKED_TOKEN');
      expect(mgr.authorizeRead(otherWinCap.token, 88).fileName).toBe('One.pptx');
    });

    it('26. collectDicomFilesInDirectory rejects symlink escapes, detects extensionless DICM files, and enforces maxFiles', () => {
      const scanDir = path.join(tmpRoot, 'dicom-scan-root');
      const outsideDir = path.join(tmpRoot, 'dicom-outside-secret');
      fs.mkdirSync(path.join(scanDir, 'seriesA'), { recursive: true });
      fs.mkdirSync(outsideDir, { recursive: true });

      const dicmHeader = Buffer.alloc(136, 0);
      dicmHeader.write('DICM', 128, 'ascii');

      const f1 = path.join(scanDir, 'seriesA', 'IM0001'); // extensionless with DICM magic
      const f2 = path.join(scanDir, 'seriesA', 'slice2.dcm');
      const f3 = path.join(scanDir, 'seriesA', 'slice3.dcm');
      const fText = path.join(scanDir, 'readme.txt');
      const outsideSecret = path.join(outsideDir, 'secret.dcm');

      fs.writeFileSync(f1, dicmHeader);
      fs.writeFileSync(f2, dicmHeader);
      fs.writeFileSync(f3, dicmHeader);
      fs.writeFileSync(fText, 'not a dicom');
      fs.writeFileSync(outsideSecret, dicmHeader);

      const escapeLink = path.join(scanDir, 'escape.dcm');
      try {
        fs.symlinkSync(outsideSecret, escapeLink);
      } catch {
        // Ignore on platforms restricting symlinks
      }

      const fullScan = collectDicomFilesInDirectory(scanDir);
      const relPaths = fullScan.files.map((f) => f.relativePath);
      expect(relPaths).toContain('seriesA/IM0001');
      expect(relPaths).toContain('seriesA/slice2.dcm');
      expect(relPaths).toContain('seriesA/slice3.dcm');
      expect(relPaths).not.toContain('readme.txt');
      expect(relPaths).not.toContain('escape.dcm');
      if (fs.existsSync(escapeLink)) {
        expect(fullScan.rejectedOutsideRoot.some((p) => p.endsWith('escape.dcm'))).toBe(true);
      }

      const cappedScan = collectDicomFilesInDirectory(scanDir, { maxFiles: 2 });
      expect(cappedScan.files).toHaveLength(2);
      expect(cappedScan.truncated).toBe(true);
    });

    it('27. [BUG-05] readFileWithinSizeLimit rejects oversized files via stat before calling readFile', async () => {
      expect(resolveMaxIpcFileBytes('png')).toBe(MAX_IMAGE_FILE_IPC_BYTES);
      expect(resolveMaxIpcFileBytes('mp4')).toBe(MAX_MEDIA_FILE_IPC_BYTES);
      expect(resolveMaxIpcFileBytes('dcm')).toBe(MAX_DICOM_SINGLE_FILE_IPC_BYTES);
      expect(resolveMaxIpcFileBytes('pptx')).toBe(MAX_GENERAL_IPC_FILE_BYTES);

      let readCalled = 0;
      await expect(
        readFileWithinSizeLimit('/virtual/huge.pptx', MAX_GENERAL_IPC_FILE_BYTES, {
          statFn: async () => ({ isFile: () => true, size: MAX_GENERAL_IPC_FILE_BYTES + 1 }),
          readFileFn: async () => {
            readCalled += 1;
            return Buffer.alloc(10);
          },
        })
      ).rejects.toThrow(/exceeds maximum allowed size/);
      expect(readCalled).toBe(0);

      const okBuf = await readFileWithinSizeLimit('/virtual/small.png', MAX_IMAGE_FILE_IPC_BYTES, {
        statFn: async () => ({ isFile: () => true, size: 4 }),
        readFileFn: async () => {
          readCalled += 1;
          return Buffer.from([1, 2, 3, 4]);
        },
      });
      expect(readCalled).toBe(1);
      expect(okBuf.byteLength).toBe(4);
    });

    it('28. [BUG-07] recovery:reopen-source is studio-only and StorageAndRecoveryManager keeps trustedSource internal while stripping it from renderer listRecoveries', async () => {
      expect(CHANNEL_ROLE_POLICIES['recovery:reopen-source']).toBe('studio');
      const userData = path.join(tmpRoot, 'rec-source-mgr');
      fs.mkdirSync(userData, { recursive: true });
      const mgr = new StorageAndRecoveryManager(userData);
      await mgr.writeRecoverySnapshot({
        docId: 'rec_pdf_1',
        title: 'CT Atlas',
        filePath: 'CTAtlas.pdf',
        savedAt: 1000,
        documentJson: '{"id":"rec_pdf_1","slides":[]}',
        trustedSource: { kind: 'file', canonicalPath: '/secret/private/CTAtlas.pdf' },
      });

      const listed = mgr.listRecoverySnapshots();
      expect(listed).toHaveLength(1);
      expect((listed[0] as unknown as Record<string, unknown>).trustedSource).toBeUndefined();
      expect(listed[0].filePath).toBe('CTAtlas.pdf');

      const internal = mgr.getRecoverySnapshot('rec_pdf_1');
      expect(internal?.trustedSource).toEqual({
        kind: 'file',
        canonicalPath: '/secret/private/CTAtlas.pdf',
      });
    });

    it('29. [BUG-14] serializes concurrent StorageAndRecoveryManager.updateSettings mutations without losing disjoint fields', async () => {
      const userData = path.join(tmpRoot, 'concurrent-settings');
      fs.mkdirSync(userData, { recursive: true });
      const mgr = new StorageAndRecoveryManager(userData);

      await Promise.all([
        mgr.updateSettings((cur) => ({ ...cur, theme: 'light' })),
        mgr.updateSettings((cur) => ({
          ...cur,
          displays: { ...cur.displays, windowedAudience: true },
        })),
        mgr.updateSettings((cur) => ({
          ...cur,
          updates: { ...cur.updates, dismissedVersion: '9.9.9' },
        })),
      ]);
      await mgr.flushPendingWrites();

      const freshMgr = new StorageAndRecoveryManager(userData);
      const reloaded = freshMgr.loadSettings();
      expect(reloaded.theme).toBe('light');
      expect(reloaded.displays.windowedAudience).toBe(true);
      expect(reloaded.updates.dismissedVersion).toBe('9.9.9');
    });
  });
});
