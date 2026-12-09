# SlideFlow Studio — Stability & Multi-Pane Qualification (Workstream A + B)

Version `2.1.1-beta.1`. Host used for all measurements: Apple M1 macOS (Electron dev build). **No physical Smart Board and no native Windows run were used for Workstream B.** All pointer input was CDP-injected.

## PR dependencies
- PR #2 (`fix/smartboard-freeze-and-performance` @ `4f3ed4d`): freeze hardening + diagnostics. Open, unmerged.
- PR #3 (`feat/multipane-independence-and-medical-cine`): stacked on PR #2; targets `fix/smartboard-freeze-and-performance`. Must not merge before PR #2.
- Workstream B commits: `e9f6a52` multi-pane model + annotation scopes, `bed151c` frame-accurate cine + video gestures, `3fe240d` App/SmartBoard/Settings wiring, `ae186b2` Audience multi-pane mirror, `07e6022` fixtures + Electron E2E, plus the follow-up fix commit and this documentation commit (see `git log`).

## Workstream A (freeze) — dispositions
| Item | Status |
|---|---|
| Autosave serialization on renderer thread | CONFIRMED AND FIXED in PR #2 (revision tracking, deferral during interaction, serialized writes) |
| Temp-ink pruning cost | CONFIRMED AND FIXED in PR #2 |
| Pointer/stylus lockout & lost capture | CONFIRMED AND FIXED in PR #2 |
| Audience viewport IPC flood | CONFIRMED AND FIXED in PR #2 (rAF coalescing); preserved in this branch |
| The original 20–30 s lecture freeze on the physical board | **HARDWARE-BLOCKED** — not proven fixed; needs telemetry from the real Windows PC + board (see `SMARTBOARD_PHYSICAL_HARDWARE_CHECKLIST.md`) |

## Workstream B — what was built
- **Multi-pane model** (`src/shared/multiPane.ts`): 1×1 / 1×2 / 2×2, four canonical panes, per-pane document, slide, normalized viewport, radiology state; Link Zoom/Pan, Link Annotations, Link Video, Link W/L, Z-Lock; swap, close, retained pane state.
- **Annotation isolation**: with Link Annotations OFF each pane writes to scope `pane::<paneId>::<docId>::<slideId>`; undo/redo/erase/clear/quick-ink/pins are routed to the active pane scope. Linked mode uses the canonical slide scope. Export folds pane scopes back onto their slide (`mergePaneAnnotationsForExport`).
- **Audience**: mirrors 1×1, 1×2, 2×2 including secondary documents (PDF leases, DICOM controllers) and frozen snapshots; interactive displays send `pane-focus` and pane-scoped input; passive displays stay `readOnly`.
- **Medical video cine**: frame step ±1/±5 by FPS preset (23.976–60), freeze, timecode/frame counter, per-pane state keys, deliberate linked playback, shared ref-counted Blob URL, two-finger swipe / continuous scrub gestures (settings in Gestures tab).

## Measured test results (this machine)
- `npm run typecheck`: exit 0.
- `npm test`: see final gate line in `EXECUTION_LOG.md` (35 files, 264 tests passing; includes new multipane, mirror, cine, export-merge and fps-math tests).
- Electron E2E `scripts/qa/qa_multipane_and_cine_ui.cjs` (real Chromium, `qa-reports/evidence/logs/multipane_cine_ui_results.json`): W1 independent/linked/unlink/swap/retained/cross-doc PASS; W2 duplicate-slide ink/highlighter/erase/undo isolation + link toggle PASS; W3 Audience 1×2/2×2 mirror + reconnect with no single-slide fallback PASS; W4 real `<video>` frame stepping PASS (30 fps: t = 0, 0.0333, 0.0667, back 0.0333, +5f 0.2; displayed-frame pixel hash changed on every step; 24 fps preset step ≈ 0.0397 s); W5 shared Blob URL count 1→0, unlinked vs linked video PASS.
- Screenshots: `qa-reports/evidence/screenshots/multipane_*.png`.

## FPS limitations
The browser does not expose container CFR metadata, so FPS is a user-selectable preset (default shown with `*` as assumed). Variable-frame-rate clips can drift from the assumed step; VFR behavior is **not qualified**. Tests used only CFR VP8/WebM synthetic clips (24/30/60 fps in Electron; 23.976–60 covered by math unit tests only).

## Remaining bugs / gaps (honest)
- Four simultaneous DICOM panes, four video panes, low/mid resource-tier timing, and long-duration multi-pane soak were **not measured**.
- Smart Board gestures in panes were tested by injected events only; physical touch, palm rejection and HID drops are **HARDWARE-BLOCKED**.
- Windows x64 / macOS CI for PR #3 is reported on the PR itself; the macOS ARM64 hosted runner has previously been cancelled in queue (not a pass).
- The bug hunt was targeted, not exhaustive. See `BUG_HUNT_AND_FIX_REPORT.md`.
