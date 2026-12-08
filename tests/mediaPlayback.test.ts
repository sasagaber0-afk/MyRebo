import { describe, expect, it } from 'vitest';
import JSZip from 'jszip';
import { createBlankDocument } from '../src/engine/document/documentFactory';
import { loadDocumentFromBytes } from '../src/engine/parser/documentLoader';
import { parsePptxBuffer } from '../src/engine/parser/pptxParser';
import { exportDocumentToPptxBytes } from '../src/engine/serializer/pptxWriter';
import { MultiDisplaySyncCoordinator } from '../src/main/syncCoordinator';
import { DEFAULT_RADIOLOGY_FILTER, type LivePresenterState } from '../src/shared/ipc';
import {
  applyMediaCommand,
  computeSyncedMediaTime,
  inferMediaMimeType,
  shouldResyncMediaClock,
  stepMediaFrameTime,
  type MediaPlaybackState,
} from '../src/shared/mediaPlayback';

const TINY_PNG_BYTES = Uint8Array.from(
  atob('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEklEQVR42mP8z8BQzwAEjFAMAAY7AwX8f54RAAAAAElFTkSuQmCC'),
  (ch) => ch.charCodeAt(0)
);
const FAKE_MP4_BYTES = new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32]);
const FAKE_WAV_BYTES = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x41, 0x56, 0x45]);

function makePresenterState(overrides: Partial<LivePresenterState> = {}): LivePresenterState {
  return {
    isPresenting: true,
    documentId: 'doc_media_1',
    currentSlideIndex: 0,
    totalSlides: 2,
    outputState: 'normal',
    showPointer: true,
    laserPoint: null,
    spotlightPoint: null,
    magnifierPoint: null,
    audienceDisplayId: 20,
    presenterDisplayId: 10,
    interactiveDisplayIds: [20],
    windowedAudience: false,
    mirrorMode: true,
    audienceConnected: true,
    audienceViewport: { zoom: 1, panX: 0, panY: 0 },
    normalizedViewport: { centerSlideX: 480, centerSlideY: 270, relativeZoom: 1 },
    radiologyFilter: DEFAULT_RADIOLOGY_FILTER,
    elapsedSeconds: 0,
    countdownSeconds: 900,
    timerRunning: false,
    hasPendingEdits: false,
    ...overrides,
  };
}

describe('Phase 6 — Embedded Media & Medical Cine Playback', () => {
  it('1. infers supported medical video/audio MIME types cleanly', () => {
    expect(inferMediaMimeType('ultrasound_loop.mp4')).toEqual({ mimeType: 'video/mp4', mediaKind: 'video' });
    expect(inferMediaMimeType('WEBM')).toEqual({ mimeType: 'video/webm', mediaKind: 'video' });
    expect(inferMediaMimeType('heart_murmur.wav')).toEqual({ mimeType: 'audio/wav', mediaKind: 'audio' });
    expect(inferMediaMimeType('voice_note.m4a')).toEqual({ mimeType: 'audio/mp4', mediaKind: 'audio' });
    expect(inferMediaMimeType('chest_xray.png')).toBeNull();
  });

  it('2. computes stepped frames, synced timestamps, drift resync threshold, and media commands', () => {
    expect(stepMediaFrameTime(1.0, 1, 25, 10)).toBeCloseTo(1.04, 5);
    expect(stepMediaFrameTime(0.01, -5, 30, 10)).toBe(0);
    expect(stepMediaFrameTime(9.98, 5, 30, 10)).toBe(10);

    const playingState: MediaPlaybackState = {
      elementId: 'med_1',
      slideId: 's_1',
      playing: true,
      currentTimeSec: 2,
      durationSec: 10,
      playbackRate: 2,
      loop: true,
      muted: false,
      frozen: false,
      updatedAtMs: 1000,
      source: 'operator',
    };
    expect(computeSyncedMediaTime(playingState, 2500)).toBeCloseTo(5.0, 5);
    expect(computeSyncedMediaTime(playingState, 6000)).toBeCloseTo(2.0, 5); // wrapped around 10s loop

    expect(shouldResyncMediaClock(5.0, 5.1, 0.22)).toBe(false);
    expect(shouldResyncMediaClock(5.0, 5.25, 0.22)).toBe(true);

    let state = applyMediaCommand(
      undefined,
      { kind: 'play', slideId: 's_1', elementId: 'med_1', currentTimeSec: 1, durationSec: 12 },
      'operator',
      1000
    );
    expect(state.playing).toBe(true);
    expect(state.frozen).toBe(false);

    state = applyMediaCommand(state, { kind: 'set-rate', slideId: 's_1', elementId: 'med_1', playbackRate: 1.5 }, 'board', 2000);
    expect(state.currentTimeSec).toBeCloseTo(2.0, 5);
    expect(state.playbackRate).toBe(1.5);

    state = applyMediaCommand(state, { kind: 'step-frame', slideId: 's_1', elementId: 'med_1', deltaFrames: 3, fps: 30 }, 'board', 2000);
    expect(state.playing).toBe(false);
    expect(state.currentTimeSec).toBeCloseTo(2.1, 5);

    state = applyMediaCommand(state, { kind: 'seek', slideId: 's_1', elementId: 'med_1', timeSec: 8 }, 'operator', 2500);
    expect(state.currentTimeSec).toBe(8);

    state = applyMediaCommand(state, { kind: 'set-loop', slideId: 's_1', elementId: 'med_1', loop: false }, 'operator', 2600);
    expect(state.loop).toBe(false);

    state = applyMediaCommand(state, { kind: 'set-muted', slideId: 's_1', elementId: 'med_1', muted: true }, 'operator', 2700);
    expect(state.muted).toBe(true);

    state = applyMediaCommand(state, { kind: 'play', slideId: 's_1', elementId: 'med_1' }, 'operator', 2800);
    state = applyMediaCommand(state, { kind: 'freeze', slideId: 's_1', elementId: 'med_1', frozen: true }, 'board', 3000);
    expect(state.frozen).toBe(true);
    expect(state.playing).toBe(false);

    state = applyMediaCommand(state, { kind: 'pause', slideId: 's_1', elementId: 'med_1', currentTimeSec: 4 }, 'operator', 3100);
    expect(state.playing).toBe(false);
    expect(state.currentTimeSec).toBe(4);
  });

  it('3. extracts embedded PPTX video & p14:media binaries with poster thumbnails and round-trips rIds intact', async () => {
    const base = createBlankDocument('Media PPTX Fixture');
    const baseBytes = await exportDocumentToPptxBytes(base);
    const zip = await JSZip.loadAsync(baseBytes);

    zip.file('ppt/media/poster1.png', TINY_PNG_BYTES);
    zip.file('ppt/media/echo_loop.mp4', FAKE_MP4_BYTES);
    zip.file('ppt/media/auscultation.wav', FAKE_WAV_BYTES);

    zip.file(
      'ppt/slides/_rels/slide1.xml.rels',
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/poster1.png"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/video" Target="../media/echo_loop.mp4"/>
  <Relationship Id="rId4" Type="http://schemas.microsoft.com/office/2007/relationships/media" Target="../media/auscultation.wav"/>
</Relationships>`
    );

    zip.file(
      'ppt/slides/slide1.xml',
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:p14="http://schemas.microsoft.com/office/powerpoint/2010/main">
  <p:cSld><p:spTree>
    <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>
    <p:pic>
      <p:nvPicPr><p:cNvPr id="7" name="Echo Cine Loop"/><p:cNvPicPr/><p:nvPr><a:videoFile r:link="rId3"/></p:nvPr></p:nvPicPr>
      <p:blipFill><a:blip r:embed="rId2"/><a:stretch><a:fillRect/></a:stretch></p:blipFill>
      <p:spPr><a:xfrm><a:off x="635000" y="635000"/><a:ext cx="3810000" cy="2540000"/></a:xfrm></p:spPr>
    </p:pic>
    <p:pic>
      <p:nvPicPr><p:cNvPr id="8" name="Heart Sound"/><p:cNvPicPr/><p:nvPr><a:audioFile/><p:extLst><p:ext uri="{DAA4B4D4-6D71-4841-9C94-3DE7FCFB9230}"><p14:media r:embed="rId4"/></p:ext></p:extLst></p:nvPr></p:nvPicPr>
      <p:blipFill><a:blip r:embed="rId2"/><a:stretch><a:fillRect/></a:stretch></p:blipFill>
      <p:spPr><a:xfrm><a:off x="5000000" y="635000"/><a:ext cx="1905000" cy="1270000"/></a:xfrm></p:spPr>
    </p:pic>
  </p:spTree></p:cSld>
</p:sld>`
    );

    const parsed = await parsePptxBuffer(await zip.generateAsync({ type: 'uint8array' }), {
      fileName: 'CardiologyMedia.pptx',
      extension: 'pptx',
    });

    const videoEl = parsed.slides[0].elements.find((e) => e.type === 'media' && e.name === 'Echo Cine Loop');
    const audioEl = parsed.slides[0].elements.find((e) => e.type === 'media' && e.name === 'Heart Sound');
    expect(videoEl?.type).toBe('media');
    expect(audioEl?.type).toBe('media');

    if (videoEl?.type === 'media') {
      expect(videoEl.mediaKind).toBe('video');
      expect(videoEl.mimeType).toBe('video/mp4');
      expect(videoEl.assetId).toBeTruthy();
      expect(videoEl.mediaAssetId).toBeTruthy();
      expect(parsed.assets[videoEl.mediaAssetId!]?.mimeType).toBe('video/mp4');
      expect(Buffer.from(parsed.assets[videoEl.mediaAssetId!]!.dataBase64, 'base64')).toEqual(Buffer.from(FAKE_MP4_BYTES));
    }

    if (audioEl?.type === 'media') {
      expect(audioEl.mediaKind).toBe('audio');
      expect(audioEl.mimeType).toBe('audio/wav');
      expect(audioEl.mediaAssetId).toBeTruthy();
      expect(parsed.assets[audioEl.mediaAssetId!]?.mimeType).toBe('audio/wav');
    }

    const exportedBytes = await exportDocumentToPptxBytes(parsed);
    const exportedZip = await JSZip.loadAsync(exportedBytes);
    const relsXml = await exportedZip.file('ppt/slides/_rels/slide1.xml.rels')!.async('string');
    expect(relsXml).toContain('Id="rId3"');
    expect(relsXml).toContain('Target="../media/echo_loop.mp4"');
    expect(relsXml).toContain('Id="rId4"');
    expect(relsXml).toContain('Target="../media/auscultation.wav"');
    expect(await exportedZip.file('ppt/media/echo_loop.mp4')!.async('uint8array')).toEqual(FAKE_MP4_BYTES);
    expect(await exportedZip.file('ppt/media/auscultation.wav')!.async('uint8array')).toEqual(FAKE_WAV_BYTES);
  });

  it('4. loads standalone video/audio files via loadDocumentFromBytes as sourceFormat media decks', async () => {
    const mp4Doc = await loadDocumentFromBytes(FAKE_MP4_BYTES, {
      fileName: 'RV_Strain_Cine.mp4',
      extension: 'mp4',
    });
    expect(mp4Doc.sourceFormat).toBe('media');
    expect(mp4Doc.readOnlySource).toBe(true);
    expect(mp4Doc.slides).toHaveLength(1);
    const clip = mp4Doc.slides[0].elements[0];
    expect(clip.type).toBe('media');
    if (clip.type === 'media') {
      expect(clip.mediaKind).toBe('video');
      expect(clip.mimeType).toBe('video/mp4');
      expect(clip.loop).toBe(true);
      expect(clip.mediaAssetId).toBeTruthy();
      expect(mp4Doc.assets[clip.mediaAssetId!]?.mimeType).toBe('video/mp4');
    }

    const webmDoc = await loadDocumentFromBytes(FAKE_MP4_BYTES, {
      fileName: 'Bronchoscopy_Clip.webm',
      extension: 'webm',
    });
    expect(webmDoc.sourceFormat).toBe('media');
    const webmClip = webmDoc.slides[0].elements[0];
    expect(webmClip.type).toBe('media');
    if (webmClip.type === 'media') {
      expect(webmClip.mimeType).toBe('video/webm');
    }
  });

  it('5. gates media-command authority and preserves mediaStates in hydration snapshots', () => {
    const coordinator = new MultiDisplaySyncCoordinator('shared');
    const doc = createBlankDocument('Media Sync');
    const cmd = { kind: 'play' as const, slideId: doc.slides[0].id, elementId: 'med_1', currentTimeSec: 3, durationSec: 12 };

    // Passive display is rejected
    expect(
      coordinator.processAudienceInput(
        { type: 'media-command', command: cmd },
        { senderDisplayId: 30, interactiveDisplayIds: [20], nowMs: 1000 }
      )
    ).toEqual({ accepted: false, reason: 'passive-display' });

    // Shared mode allows interactive board media command
    expect(
      coordinator.processAudienceInput(
        { type: 'media-command', command: cmd },
        { senderDisplayId: 20, interactiveDisplayIds: [20], nowMs: 1000 }
      )
    ).toMatchObject({ accepted: true, event: { type: 'media-command', command: cmd, source: 'board' } });

    // Operator Priority blocks board media control
    coordinator.setControlAuthority('operator-priority');
    expect(
      coordinator.processAudienceInput(
        { type: 'media-command', command: cmd },
        { senderDisplayId: 20, interactiveDisplayIds: [20], nowMs: 1200 }
      )
    ).toEqual({ accepted: false, reason: 'operator-priority' });

    // Hydration snapshot preserves cached mediaStates even if an incremental sync omits mediaStates
    const mediaState: MediaPlaybackState = {
      elementId: 'med_1',
      slideId: doc.slides[0].id,
      playing: true,
      currentTimeSec: 3,
      durationSec: 12,
      playbackRate: 1,
      loop: true,
      muted: false,
      frozen: false,
      updatedAtMs: 1000,
      source: 'operator',
    };
    coordinator.processStudioSync(
      {
        document: doc,
        presenterState: makePresenterState({ mediaStates: { med_1: mediaState } }),
      },
      1000
    );
    coordinator.processStudioSync(
      {
        presenterState: makePresenterState(),
      },
      1200
    );

    const snapshot = coordinator.buildHydrationSnapshot();
    expect(snapshot?.presenterState.mediaStates?.med_1).toEqual(mediaState);
  });
});
