import { describe, expect, it } from 'vitest';
import { resolvePresentationLaunchStrategy } from '../src/main/displayManager';

describe('Task G — Standalone Smart Board Launch Strategy & Display Selection', () => {
  it('chooses standalone Smart Board mode on 1-display rigs without spawning an overlapping fullscreen Audience window', () => {
    const singleDisplay = [{ id: 1 }];
    const strategy = resolvePresentationLaunchStrategy(singleDisplay, { windowedAudience: false });

    expect(strategy.kind).toBe('smartboard-standalone');
    expect(strategy.openAudienceWindow).toBe(false);
  });

  it('launches Dual Presenter + Audience windows when external displays exist or windowed preview is enabled', () => {
    const dualDisplays = [{ id: 1 }, { id: 2 }];
    const dualStrategy = resolvePresentationLaunchStrategy(dualDisplays, { windowedAudience: false });
    expect(dualStrategy.kind).toBe('dual-presenter-audience');
    expect(dualStrategy.openAudienceWindow).toBe(true);

    const previewStrategy = resolvePresentationLaunchStrategy([{ id: 1 }], { windowedAudience: true });
    expect(previewStrategy.kind).toBe('dual-presenter-audience');
    expect(previewStrategy.openAudienceWindow).toBe(true);
  });
});
