# Medical Video Cine Engineering Report — Workstream B

- **Product / Version:** SlideFlow Studio `2.1.1-beta.1`
- **Branch:** `feat/multipane-independence-and-medical-cine`
- **Modules:** `src/shared/mediaPlayback.ts`, `src/renderer/components/MediaOverlayPlayer.tsx`, `src/renderer/hooks/useMediaPlayback.ts`, `src/shared/settings.ts`, `src/shared/multiPane.ts`, `src/renderer/components/SlideCanvas.tsx`, `src/renderer/components/Dialogs.tsx`
- **Verification Scripts:** `scripts/qa/generate_video_fixtures.cjs`, `scripts/qa/qa_multipane_and_cine_ui.cjs`

---

## 1. Architecture & Per-Pane Cine Controls

- **Frame-Accurate Stepping Model (`src/shared/mediaPlayback.ts`):**
  - Supports `STANDARD_VIDEO_FPS_PRESETS`: `23.976`, `24`, `25`, `29.97`, `30`, `50`, `59.94`, and `60` fps via `computeMediaFrameInfo(timeSec, durationSec, fps)` and `stepVideoByFrames(...)`.
  - Supports `Play/Pause`, `Freeze` (latching paused frame freeze state and cleanly unfreezing on subsequent step/seek/play), `-5f`, `-1f`, `+1f`, `+5f` stepping, Seek scrubber, `0.25x..2x` playback speed, Loop toggle, and Mute.
  - `stepSeq` counter + explicit `decideMediaClockSync(...)` rules bypass the `0.22s` continuous-playback drift suppression window on explicit frame steps (`-5f`/`-1f`/`+1f`/`+5f`) and freezes so Audience/Linked panes track exact single-frame transitions.
- **Per-Pane Clock Keys & Explicit Video Linking:**
  - Each media instance resolves by `(paneId, slideId, elementId)` (`buildMediaStateKey`) with legacy fallback support (`resolveMediaStateForPane`), isolating Play/Pause/Freeze/Time/FPS independently per pane even when two panes display the exact same video document and slide.
  - Enabling `Link Video Playback` in Multi-Pane Sync Options deliberately mirrors commands across target panes via `applyLinkedMediaCommand`.
- **Shared Ref-Counted Blob URL Pool (`MediaOverlayPlayer.tsx`):**
  - Keyed unconditionally by `buildPoolKey(asset.id, computeAssetSignature(asset))` (`${assetId}::${mimeType}|${len}|${head24}|${tail24}`), preventing asset ID collisions across documents from overwriting or prematurely revoking another document's Blob URL (`Bug #8`).
  - Wraps `base64ToUint8Array` + `Blob` allocation in `try/catch` to return `null` safely on corrupt payloads and renders inline `<audio>`/`<video>` decode error banners via React `onError` handlers rather than silent blank boxes (`Bug #20/#19`).
  - Automatically decrements refcounts on unmount and revokes `URL.createObjectURL` handles when the last consumer closes (`0` active Blob URLs after closing media tabs).

---

## 2. Keyboard, Mouse Wheel & Contextual Smart Board Video Gestures

- **Focused Media Transport Isolation (`[data-media-transport="1"]`):**
  - Clicking/focusing a pane's media transport strip allows `ArrowLeft`/`ArrowRight` (and `Shift+Arrow` for `±5f`) to step video frames directly without advancing presentation slides.
  - Pressing `Space` while `[data-media-transport="1"]` has focus toggles Play/Pause inside the transport bar (unless the focused element is a `<button>`/`<input>`/`<select>`/`<textarea>`, letting native controls keep their activation semantics) and is ignored by global slide-advance hotkey handling in `App.tsx`.
- **Contextual Gesture Disambiguation (`resolvePaneContentKind` & `settings.ts`):**
  - Video panes with `gestures.videoScrubEnabled` route horizontal 2-finger swipe (`videoSwipeLeftAction` / `videoSwipeRightAction`: `'nextFrame' | 'prevFrame' | 'none'`) and touch-drag scrubbing (`videoFramesPerGesture`, `videoScrubSensitivity`) exclusively to the focused video element, without triggering slide navigation or DICOM slice scrubbing.
  - Fixed `Dialogs.tsx` Gestures tab select values/defaults to match `DEFAULT_APP_SETTINGS.gestures` (`'nextFrame'` / `'prevFrame'`).

---

## 3. Measured Verification Results (Apple M1 macOS)

- **Unit Tests (`tests/medicalVideoCine.test.ts` — `6/6` tests PASS, `tests/multiPaneAnnotationIsolation.test.ts` #7 PASS):**
  - Verified all 8 CFR presets in `computeMediaFrameInfo` and drift-suppression bypass on explicit step/freeze.
  - Verified Freeze -> step unfreezes cleanly and accurate timecode formatting.
  - Verified independent per-pane clocks on identical `slideId`/`elementId` + deliberate cross-FPS linked playback.
  - Verified shared ref-counted Blob URL pooling (`1 -> 0` cleanup), same-ID multi-doc payload collision isolation (`Bug #8`), and corrupt base64 null-safe handling under sandboxed browser `atob`.
  - Verified settings migration clamping and `resolvePaneContentKind` disambiguation (`video` vs `dicom` vs `slide`).
- **Synthetic CFR Fixture Generation (`scripts/qa/generate_video_fixtures.cjs` — `ffmpeg` + `ffprobe` PASS):**
  - Generated and probed 8 intra-only (`-g 1`) VP8 WebM clips: `23.976fps` (`24000/1001`, 36 pkts), `24fps` (`24/1`, 48 pkts), `25fps` (`25/1`, 38 pkts), `29.97fps` (`30000/1001`, 45 pkts), `30fps` (`30/1`, 60 pkts), `50fps` (`50/1`, 50 pkts), `59.94fps` (`19001/317`, 60 pkts), and `60fps` (`60/1`, 60 pkts).
- **Real Electron `<video>` E2E (`scripts/qa/qa_multipane_and_cine_ui.cjs` W4 & W5 — PASS, `exceptions=0`):**
  - **W4 (`PASS`):**
    - `30 fps`: `t0 = 0`, `+1f -> t1 = 0.033333`, `+1f -> t2 = 0.066666`, `-1f -> tBack = 0.033333` (matching `s1` pixel hash!), `+5f -> t5 = 0.199999`; `hashChangedEveryStep = true` on rendered `<video>` frames via 48×48 canvas pixel hashing.
    - Play -> Freeze (`aria-pressed="true"`, `video.paused === true`) -> Unfreeze PASS.
    - Preset switch to `24 fps` -> `+1f` delta `0.0434 s` (~`1/24s`), `60 fps` clip + preset switch -> `+1f` delta `0.0167 s` (~`1/60s`) with pixel hash change.
    - Focused `[data-media-transport="1"]` `ArrowRight` stepped video without changing `slideIdx` (`0`).
  - **W5 (`PASS`):**
    - Same `cine_cfr_30fps` opened in both `pane-1` and `pane-2`: `initialSharedBlobCount = 1`, `sharedSameSrc = true`.
    - With `Link Video Playback` OFF: stepping `pane-1` `+5f` left `pane-2` unchanged at `0.451333 s`.
    - With `Link Video Playback` ON: stepping `pane-1` `+5f` advanced `pane-2` to `0.618 s`.
    - Closing `cine_cfr_30fps` dropped `activeMediaBlobUrlCount` to `0`.
- **Group E (`qa_full_product_ui.cjs` — PASS):** Verified MP4/WAV playback, `1x -> 1.5x` speed, Radiology Filter (`invert`/`grayscale`), and corrupt MP4 error code `4` rejection without UI crash.

---

## 4. FPS & Container Limitations (Honest Boundaries)

1. **Assumed Preset (`30*` default):** Chromium/Electron HTML5 `<video>` elements do not reliably expose exact container CFR metadata across all codecs; SlideFlow defaults new video elements to `30*` (marked with `*`) until a user selects another preset (`23.976`..`60`) or an optional `requestVideoFrameCallback` estimate updates display hints.
2. **VFR Clips Not Qualified:** Frame-stepping computes `timeSec +/- N / fps`. Variable Frame Rate (VFR) screen recordings or phone videos can step unevenly and are explicitly **NOT QUALIFIED** for exact frame-by-frame cine guarantees.
3. **Electron UI Rate Coverage:** Electron DOM pixel stepping directly exercised `30`, `24`, and `60` fps; `23.976`, `25`, `29.97`, `50`, and `59.94` fps are verified via unit frame math and `ffprobe` fixture verification rather than individual Electron runs.
4. **Physical Touch & Multi-Pane Video Load:** Contextual Smart Board video swipes were verified via settings/routing unit tests and `resolveSmartBoardPointerBehavior` integration; physical 2-finger Smart Board touch on Windows and simultaneous 4-pane video playback remain unmeasured/hardware-gated.
