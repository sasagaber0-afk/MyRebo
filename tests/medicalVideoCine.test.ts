import { describe, expect, it } from 'vitest';
import {
  acquireSharedMediaBlobUrl,
  clearSharedMediaBlobUrlsForTest,
  computeMediaSurfaceTransform,
  getActiveMediaBlobUrlCount,
  releaseSharedMediaBlobUrl,
} from '@renderer/components/MediaOverlayPlayer';
import {
  STANDARD_VIDEO_FPS_PRESETS,
  applyLinkedMediaCommand,
  applyMediaCommand,
  buildMediaStateKey,
  computeMediaFrameInfo,
  decideMediaClockSync,
  resolveMediaStateForPane,
  type MediaPlaybackState,
} from '@shared/mediaPlayback';
import { resolvePaneContentKind } from '@shared/multiPane';
import { DEFAULT_APP_SETTINGS, migrateAndValidateSettings } from '@shared/settings';

describe('Workstream B — Medical Video Cine Precision, Multi-Pane Clocks & Contextual Gestures', () => {
  it('1. supports all 8 medical/broadcast CFR presets and bypasses 0.22s drift suppression on explicit frame steps', () => {
    for (const fps of STANDARD_VIDEO_FPS_PRESETS) {
      let state = applyMediaCommand(
        undefined,
        {
          kind: 'set-fps',
          slideId: 's_vid',
          elementId: 'med_echo',
          paneId: 'pane-1',
          documentId: 'doc_vid',
          fps,
          fpsSource: 'manual',
        },
        'operator',
        1000
      );
      expect(state.fps).toBe(fps);
      expect(state.fpsSource).toBe('manual');

      // Seed duration = 10s
      state = applyMediaCommand(
        state,
        {
          kind: 'seek',
          slideId: 's_vid',
          elementId: 'med_echo',
          paneId: 'pane-1',
          documentId: 'doc_vid',
          timeSec: 1.0,
          durationSec: 10,
        },
        'operator',
        1005
      );
      let appliedSeq = state.commandSeq ?? 0;

      // Single-frame step (+1f) produces < 0.042s delta (< 0.22s drift threshold), yet MUST seek!
      state = applyMediaCommand(
        state,
        {
          kind: 'step-frame',
          slideId: 's_vid',
          elementId: 'med_echo',
          paneId: 'pane-1',
          documentId: 'doc_vid',
          deltaFrames: 1,
          fps,
        },
        'board',
        1020
      );
      const decision = decideMediaClockSync(1.0, state, appliedSeq, 1020);
      expect(decision.explicit).toBe(true);
      expect(decision.shouldSeek).toBe(true);
      expect(decision.targetTimeSec).toBeCloseTo(1.0 + 1 / fps, 5);
      appliedSeq = state.commandSeq ?? appliedSeq;

      // Once that commandSeq is applied and local element matches, ordinary drift check stays calm
      const steadyDecision = decideMediaClockSync(decision.targetTimeSec + 0.05, state, appliedSeq, 1025);
      expect(steadyDecision.explicit).toBe(false);
      expect(steadyDecision.shouldSeek).toBe(false);
    }
  });

  it('2. cleanly unfreezes into stepped paused state, handles rapid consecutive steps, and formats accurate timecodes', () => {
    let state = applyMediaCommand(
      undefined,
      { kind: 'play', slideId: 's1', elementId: 'cine1', currentTimeSec: 0.5, durationSec: 4 },
      'operator',
      1000
    );
    state = applyMediaCommand(state, { kind: 'freeze', slideId: 's1', elementId: 'cine1', frozen: true }, 'board', 1000);
    expect(state.frozen).toBe(true);
    expect(state.playing).toBe(false);

    // Stepping while frozen explicitly transitions into active paused frame-step mode
    state = applyMediaCommand(
      state,
      { kind: 'step-frame', slideId: 's1', elementId: 'cine1', deltaFrames: 5, fps: 25 },
      'board',
      1050
    );
    expect(state.frozen).toBe(false);
    expect(state.playing).toBe(false);
    expect(state.currentTimeSec).toBeCloseTo(0.7, 5);

    // Rapid consecutive 1-frame steps accumulate accurately
    for (let i = 0; i < 10; i++) {
      state = applyMediaCommand(
        state,
        { kind: 'step-frame', slideId: 's1', elementId: 'cine1', deltaFrames: 1, fps: 25 },
        'operator',
        1100 + i
      );
    }
    expect(state.currentTimeSec).toBeCloseTo(1.1, 5);

    const frameInfo = computeMediaFrameInfo(state.currentTimeSec, state.durationSec, 25);
    expect(frameInfo.frameIndex).toBe(28); // Math.round(1.1 * 25)
    expect(frameInfo.totalFrames).toBe(100);
    expect(frameInfo.timecode).toBe('0:01.100');
    expect(frameInfo.durationTimecode).toBe('0:04.000');
  });

  it('3. isolates video clocks per pane even on duplicate slideId/elementId and supports deliberate cross-FPS linked playback', () => {
    const id1 = { paneId: 'pane-1', documentId: 'doc_us', slideId: 's1', elementId: 'vid_loop' };
    const id2 = { paneId: 'pane-2', documentId: 'doc_us', slideId: 's1', elementId: 'vid_loop' };
    const id3 = { paneId: 'pane-3', documentId: 'doc_us', slideId: 's1', elementId: 'vid_loop' };

    const key1 = buildMediaStateKey(id1);
    const key2 = buildMediaStateKey(id2);
    const key3 = buildMediaStateKey(id3);
    expect(new Set([key1, key2, key3]).size).toBe(3);

    let states: Record<string, MediaPlaybackState> = {
      [key1]: {
        elementId: 'vid_loop',
        slideId: 's1',
        paneId: 'pane-1',
        documentId: 'doc_us',
        playing: false,
        currentTimeSec: 1.0,
        durationSec: 4.0,
        playbackRate: 1,
        loop: true,
        muted: false,
        frozen: false,
        fps: 24,
        fpsSource: 'manual',
        commandSeq: 1,
        updatedAtMs: 1000,
        source: 'operator',
      },
      [key2]: {
        elementId: 'vid_loop',
        slideId: 's1',
        paneId: 'pane-2',
        documentId: 'doc_us',
        playing: false,
        currentTimeSec: 0.5,
        durationSec: 1.5, // Shorter clip than pane 1!
        playbackRate: 1,
        loop: true,
        muted: true,
        frozen: false,
        fps: 60,
        fpsSource: 'manual',
        commandSeq: 1,
        updatedAtMs: 1000,
        source: 'operator',
      },
    };

    // Unlinked: stepping pane-1 affects ONLY pane-1
    states = {
      ...states,
      [key1]: applyMediaCommand(
        states[key1],
        { kind: 'step-frame', ...id1, deltaFrames: 6, fps: 24 },
        'operator',
        1100
      ),
    };
    expect(resolveMediaStateForPane(states, id1)?.currentTimeSec).toBeCloseTo(1.25, 5);
    expect(resolveMediaStateForPane(states, id2)?.currentTimeSec).toBeCloseTo(0.5, 5);
    expect(resolveMediaStateForPane(states, id3)).toBeUndefined();

    // Explicit linked playback advances peer clocks by matching deltaSec clamped to each clip's durationSec
    states = applyLinkedMediaCommand(
      states,
      key1,
      [
        { key: key1, ...id1, durationSec: 4.0 },
        { key: key2, ...id2, durationSec: 1.5 },
      ],
      { kind: 'step-frame', ...id1, deltaFrames: 24, fps: 24 }, // +1.0s step
      'operator',
      1200
    );
    expect(states[key1].currentTimeSec).toBeCloseTo(2.25, 5);
    expect(states[key2].currentTimeSec).toBeCloseTo(1.5, 5); // 0.5 + 1.0 clamped cleanly at 1.5s
    expect(states[key2].commandSeq).toBe(2);
    expect(states[key2].lastCommandKind).toBe('step-frame');
  });

  it('4. shares refcounted Blob URLs across duplicate asset panes and revokes cleanly when the last consumer closes', () => {
    clearSharedMediaBlobUrlsForTest();
    let nextId = 1;
    const revoked: string[] = [];
    const origCreate = URL.createObjectURL;
    const origRevoke = URL.revokeObjectURL;
    (URL as unknown as { createObjectURL: (b: Blob) => string }).createObjectURL = () => `blob:test/${nextId++}`;
    (URL as unknown as { revokeObjectURL: (u: string) => void }).revokeObjectURL = (u: string) => {
      revoked.push(u);
    };

    try {
      const asset = {
        id: 'asset_echo_1',
        mimeType: 'video/mp4',
        fileName: 'echo.mp4',
        dataBase64: btoa('AAAA_FAKE_MP4_DATA_123456'),
      };
      const sig = `${asset.mimeType}|${asset.dataBase64.length}|${asset.dataBase64.slice(0, 24)}|${asset.dataBase64.slice(-24)}`;

      const url1 = acquireSharedMediaBlobUrl(asset);
      const url2 = acquireSharedMediaBlobUrl(asset);
      expect(url1).toBeTruthy();
      expect(url2).toBe(url1);
      expect(getActiveMediaBlobUrlCount()).toBe(1);

      // Releasing pane 1 keeps URL alive for pane 2
      releaseSharedMediaBlobUrl(asset.id, sig);
      expect(getActiveMediaBlobUrlCount()).toBe(1);
      expect(revoked).toHaveLength(0);

      // Releasing last consumer revokes Blob URL cleanly
      releaseSharedMediaBlobUrl(asset.id, sig);
      expect(getActiveMediaBlobUrlCount()).toBe(0);
      expect(revoked).toEqual([url1!]);
    } finally {
      URL.createObjectURL = origCreate;
      URL.revokeObjectURL = origRevoke;
      clearSharedMediaBlobUrlsForTest();
    }
  });

  it('5. migrates contextual video gesture settings safely and separates video, DICOM, and slide content routing', () => {
    const legacy = migrateAndValidateSettings({
      settingsVersion: 2,
      gestures: {
        enabled: true,
        twoFingerSwipeLeft: 'nextSlide',
        videoScrubEnabled: true,
        videoSwipeLeftAction: 'nextFrame',
        videoSwipeRightAction: 'prevFrame',
        videoFramesPerGesture: 120, // out of range -> clamps to 30
        videoScrubSensitivity: 0.05, // clamps to 0.25
      },
    });
    expect(legacy.gestures.videoFramesPerGesture).toBe(30);
    expect(legacy.gestures.videoScrubSensitivity).toBe(0.25);
    expect(DEFAULT_APP_SETTINGS.gestures.videoScrubEnabled).toBe(true);

    // Content kind disambiguation prevents DICOM, Video, and Slides from interfering
    const videoKind = resolvePaneContentKind(
      {
        sourceFormat: 'media',
        assets: { a1: { id: 'a1', mimeType: 'video/mp4', fileName: 'c.mp4', dataBase64: 'AAA=' } },
      },
      {
        elements: [
          {
            id: 'm1',
            type: 'media',
            mediaAssetId: 'a1',
            mediaKind: 'video',
            mimeType: 'video/mp4',
            label: 'Cine',
            x: 0,
            y: 0,
            width: 300,
            height: 200,
            rotation: 0,
            opacity: 1,
          },
        ],
      }
    );
    expect(videoKind).toBe('video');

    const dicomKind = resolvePaneContentKind(
      { sourceFormat: 'dicom', assets: {} },
      { elements: [], dicomMeta: undefined }
    );
    expect(dicomKind).toBe('dicom');

    const slideKind = resolvePaneContentKind(
      { sourceFormat: 'pptx', assets: {} },
      { elements: [] }
    );
    expect(slideKind).toBe('slide');
  });

  it('6. isolates shared Blob URL pool keys when distinct documents share an asset.id and safely rejects malformed base64 (Bug #8)', () => {
    clearSharedMediaBlobUrlsForTest();
    const origCreate = URL.createObjectURL;
    const origRevoke = URL.revokeObjectURL;
    let seq = 0;
    const revoked: string[] = [];
    URL.createObjectURL = () => `blob:slideflow-collision-${++seq}`;
    URL.revokeObjectURL = (u: string) => {
      revoked.push(u);
    };

    try {
      const assetDoc1 = {
        id: 'shared_media_id',
        mimeType: 'video/mp4',
        fileName: 'clip1.mp4',
        dataBase64: btoa('CLIP_ONE_BINARY_PAYLOAD_AAA'),
      };
      const assetDoc2 = {
        id: 'shared_media_id',
        mimeType: 'video/mp4',
        fileName: 'clip2.mp4',
        dataBase64: btoa('CLIP_TWO_DIFFERENT_PAYLOAD_BBB_EXTRA'),
      };
      const sig1 = `${assetDoc1.mimeType}|${assetDoc1.dataBase64.length}|${assetDoc1.dataBase64.slice(0, 24)}|${assetDoc1.dataBase64.slice(-24)}`;
      const sig2 = `${assetDoc2.mimeType}|${assetDoc2.dataBase64.length}|${assetDoc2.dataBase64.slice(0, 24)}|${assetDoc2.dataBase64.slice(-24)}`;

      const url1 = acquireSharedMediaBlobUrl(assetDoc1);
      const url2 = acquireSharedMediaBlobUrl(assetDoc2);
      expect(url1).toBeTruthy();
      expect(url2).toBeTruthy();
      expect(url2).not.toBe(url1);
      expect(getActiveMediaBlobUrlCount()).toBe(2);

      // Releasing assetDoc1 must NOT revoke or overwrite assetDoc2's Blob URL
      releaseSharedMediaBlobUrl(assetDoc1.id, sig1);
      expect(getActiveMediaBlobUrlCount()).toBe(1);
      expect(revoked).toEqual([url1!]);

      releaseSharedMediaBlobUrl(assetDoc2.id, sig2);
      expect(getActiveMediaBlobUrlCount()).toBe(0);
      expect(revoked).toEqual([url1!, url2!]);

      // Malformed base64 in sandboxed renderer (no Node Buffer, atob throws) returns null cleanly without crashing
      const origBuffer = (globalThis as { Buffer?: unknown }).Buffer;
      (globalThis as { Buffer?: unknown }).Buffer = undefined;
      try {
        const badAsset = {
          id: 'bad_media',
          mimeType: 'video/mp4',
          fileName: 'corrupt.mp4',
          dataBase64: '!!!not-valid-base64!!!',
        };
        expect(acquireSharedMediaBlobUrl(badAsset)).toBeNull();
        expect(getActiveMediaBlobUrlCount()).toBe(0);
      } finally {
        (globalThis as { Buffer?: unknown }).Buffer = origBuffer;
      }
    } finally {
      URL.createObjectURL = origCreate;
      URL.revokeObjectURL = origRevoke;
      clearSharedMediaBlobUrlsForTest();
    }
  });

  it('7. computes GPU-composited translate3d + scale + rotate transforms for smooth video pan/zoom', () => {
    const vp = {
      zoom: 2.5,
      panX: 120,
      panY: -40,
      viewportWidth: 1280,
      viewportHeight: 720,
    };
    const tf0 = computeMediaSurfaceTransform(vp, { x: 100, y: 80, rotation: 0 });
    expect(tf0).toBe('translate3d(370px, 160px, 0) scale(2.5)');

    const tfRot = computeMediaSurfaceTransform(vp, { x: 100, y: 80, rotation: 15 });
    expect(tfRot).toBe('translate3d(370px, 160px, 0) scale(2.5) rotate(15deg)');
  });
});
