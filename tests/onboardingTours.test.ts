import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  computeTourPopoverPosition,
  getTourById,
  getTourForHelpSection,
  SPOTLIGHT_TOURS,
} from '@renderer/onboarding/tourDefinitions';
import {
  DEMO_VIDEO_CATALOG,
  isSupportedOnboardingVideoBlob,
  isTrustedOnboardingVideoUrl,
  MAX_SINGLE_VIDEO_BYTES,
  MAX_TOTAL_CACHE_BYTES,
} from '@renderer/onboarding/demoVideoCatalog';
import type { HelpSectionId } from '@renderer/components/HelpOnboardingDialog';
import { buildRendererCsp, CHANNEL_ROLE_POLICIES } from '../src/main/security/ipcAuthorization';

describe('Onboarding Spotlight Tours & Demo Video Catalog', () => {
  it('1. provides 8 complete bilingual (EN + AR) tours mapped cleanly to Help chapters', () => {
    expect(SPOTLIGHT_TOURS).toHaveLength(8);
    const seenIds = new Set<string>();
    const helpSections: Exclude<HelpSectionId, 'videos-roadmap'>[] = [
      'onboarding',
      'documents',
      'navigation',
      'multipane',
      'annotations',
      'video',
      'dicom',
      'smartboard',
    ];

    for (const tour of SPOTLIGHT_TOURS) {
      expect(seenIds.has(tour.id)).toBe(false);
      seenIds.add(tour.id);
      expect(tour.titleEn.trim().length).toBeGreaterThan(0);
      expect(tour.titleAr.trim().length).toBeGreaterThan(0);
      expect(tour.steps.length).toBeGreaterThanOrEqual(2);
      expect(getTourById(tour.id)).toBe(tour);

      for (const step of tour.steps) {
        expect(step.titleEn.trim().length).toBeGreaterThan(0);
        expect(step.titleAr.trim().length).toBeGreaterThan(0);
        expect(step.bodyEn.trim().length).toBeGreaterThan(0);
        expect(step.bodyAr.trim().length).toBeGreaterThan(0);
        expect(step.targetTourId?.startsWith('tour-')).toBe(true);
      }
    }

    for (const sec of helpSections) {
      const mapped = getTourForHelpSection(sec);
      expect(mapped).not.toBeNull();
      expect(mapped?.sectionId).toBe(sec);
    }
    expect(getTourForHelpSection('videos-roadmap')).toBeNull();
  });

  it('2. clamps Spotlight Tour popover coordinates cleanly inside viewport bounds and handles missing target rects', () => {
    const centered = computeTourPopoverPosition(
      null,
      { width: 1280, height: 800 },
      { width: 368, height: 240 },
      'bottom'
    );
    expect(centered.placement).toBe('center');
    expect(centered.left).toBe(Math.round((1280 - 368) / 2));
    expect(centered.top).toBe(Math.round((800 - 240) / 2));

    // Near bottom-right corner requesting 'bottom' -> flips above ('top') and clamps X inside viewport
    const nearBottomRight = computeTourPopoverPosition(
      { left: 1180, top: 730, width: 80, height: 40, right: 1260, bottom: 770 },
      { width: 1280, height: 800 },
      { width: 368, height: 228 },
      'bottom'
    );
    expect(nearBottomRight.placement).toBe('top');
    expect(nearBottomRight.left).toBeLessThanOrEqual(1280 - 368 - 14);
    expect(nearBottomRight.left).toBeGreaterThanOrEqual(14);
    expect(nearBottomRight.top).toBeLessThanOrEqual(730 - 14);
    expect(nearBottomRight.top).toBeGreaterThanOrEqual(14);

    // Near top-left requesting 'top' -> flips below ('bottom') and clamps X >= 14
    const nearTopLeft = computeTourPopoverPosition(
      { left: 6, top: 8, width: 60, height: 28, right: 66, bottom: 36 },
      { width: 1280, height: 800 },
      { width: 368, height: 228 },
      'top'
    );
    expect(nearTopLeft.placement).toBe('bottom');
    expect(nearTopLeft.left).toBe(14);
    expect(nearTopLeft.top).toBe(50);
  });

  it('3. enforces HTTPS-only trusted release URLs, cache caps, and supported media MIME checks for onboarding videos', () => {
    expect(DEMO_VIDEO_CATALOG).toHaveLength(8);
    expect(MAX_SINGLE_VIDEO_BYTES).toBe(50 * 1024 * 1024);
    expect(MAX_TOTAL_CACHE_BYTES).toBe(150 * 1024 * 1024);

    for (const item of DEMO_VIDEO_CATALOG) {
      expect(getTourById(item.tourId)).not.toBeNull();
      expect(isTrustedOnboardingVideoUrl(item.remoteUrl)).toBe(true);
      expect(isSupportedOnboardingVideoBlob(item.suggestedFileName, 'video/webm')).toBe(true);
    }

    // [BUG-21] Tightened entry URL allowlist rejects arbitrary asset CDN & wrong release tags
    expect(
      isTrustedOnboardingVideoUrl('https://objects.githubusercontent.com/github-production-release-asset/demo.webm')
    ).toBe(false);
    expect(
      isTrustedOnboardingVideoUrl('https://github.com/sasagaber0-afk/MyRebo/releases/download/v2.0.0/other.webm')
    ).toBe(false);
    expect(isTrustedOnboardingVideoUrl('http://github.com/sasagaber0-afk/MyRebo/releases/download/onboarding-videos-v1/01-welcome-overview.webm')).toBe(
      false
    );
    expect(isTrustedOnboardingVideoUrl('javascript:alert(1)')).toBe(false);
    expect(isTrustedOnboardingVideoUrl('file:///etc/passwd')).toBe(false);
    expect(isTrustedOnboardingVideoUrl('https://evil.example.com/demo.webm')).toBe(false);
    expect(
      isTrustedOnboardingVideoUrl('https://github.com/other-org/other-repo/releases/download/onboarding-videos-v1/demo.webm')
    ).toBe(false);

    expect(isSupportedOnboardingVideoBlob('walkthrough.mp4', 'video/mp4')).toBe(true);
    expect(isSupportedOnboardingVideoBlob('walkthrough.exe', 'application/x-msdownload')).toBe(false);
  });

  it('4. provides Presenter-mode fallback hints and keeps strict CSP + studio-only demo download IPC policy', () => {
    const quickstart = getTourById('quickstart');
    expect(quickstart?.steps[0].recommendedMode).toBe('reading');
    expect(quickstart?.steps[0].fallbackHintEn?.length).toBeGreaterThan(0);
    expect(quickstart?.steps[0].fallbackHintAr?.length).toBeGreaterThan(0);

    expect(CHANNEL_ROLE_POLICIES['onboarding:download-demo-video']).toBe('studio');
    const prodCsp = buildRendererCsp();
    expect(prodCsp).toContain("media-src 'self' blob: data:");
    expect(prodCsp).not.toContain('github.com');

    // [BUG-21] App passes handleChangeMode (not raw setMode) to SpotlightTourOverlay
    const appSrc = fs.readFileSync(path.resolve(__dirname, '../src/renderer/App.tsx'), 'utf8');
    expect(appSrc).toContain('onSwitchMode={handleChangeMode}');
  });
});
