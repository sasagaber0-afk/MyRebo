# SlideFlow Studio — Smart Board & Multi-Display Physical Hardware Verification Checklist

> **Honest Status Summary:** All core Smart Board UI, 5 Medical Touch Modes, 4 Palm/Stylus Policies, bounded `1200ms` stylus lease / `4000ms` stale-touch pruning / rAF pointer coalescing, `SLIDEFLOW_DIAGNOSTICS=1` Flight Recorder, Control Authority arbitration, Reach Dock placement, Multi-Display Sync & Reconnect, and Touch/Stylus pointer state machines were **verified in automated unit tests (`tests/smartBoardExperience.test.ts`, `tests/sharedControlSync.test.ts`, `tests/audienceSync.test.ts`, `tests/flightRecorder.test.ts`, `tests/smartBoardFreezeHardening.test.ts`) and live Electron Chromium CDP runs (`qa_full_product_ui.cjs` Group D, `qa_electron_ui.cjs`, and `qa_smartboard_soak.cjs --mode=smoke`)**.
>
> Physical Smart Board / Projector / 2-hour Windows venue checks below remain explicitly marked **`HARDWARE-BLOCKED`** until tested on the physical lecture-hall venue hardware.

---

## 1. Software / Emulated Checks Passed

| Check | Verification Method | Status |
|---|---|---|
| All 5 Medical Touch Modes (`navigate`, `ink`, `wl-drag`, `slice-scrub`, `touch-lock`) | Unit + live Electron CDP UI clicks (`qa_full_product_ui.cjs` D1) | PASS |
| All 4 Palm/Stylus policies (`auto`, `stylus-ink-finger-pan`, `touch-and-stylus`, `strict-stylus-only`) + Stylus eraser tail | Unit (`tests/smartBoardExperience.test.ts`) | PASS |
| Reach Dock Placement (`bottom`, `left`, `right`, `floating`) + sequential settings composition | Unit + live Electron CDP UI (`qa_full_product_ui.cjs` D1) | PASS |
| Control Authority (`shared`, `operator-priority`, `board-priority`) | Unit + Display Manager UI (`qa_full_product_ui.cjs` D1) | PASS |
| Audience Window open -> close -> reconnect & live document sync | Live Electron CDP (`qa_full_product_ui.cjs` D1 & `qa_electron_ui.cjs`) | PASS |
| Touch-emulated CT Slice Scrub (`Input.dispatchTouchEvent`) | Live Electron CDP GPU & Software (`qa_electron_ui.cjs`) | PASS |
| Bounded stylus hover lease (`1200ms`, active `pressure > 0`), `onLostPointerCapture`/`blur` reset, rAF pointer coalescing & WeakMap autosave deferral | Unit (`tests/smartBoardFreezeHardening.test.ts`, `tests/flightRecorder.test.ts`) + `qa_smartboard_soak.cjs --mode=smoke` (`0` stalls > 2s) | PASS |

---

## 2. Target Hardware Inventory Capture Sheet (Fill On-Site for Incident `SMARTBOARD-WIN-HANG-20261209-LECTURE-01`)

Before or immediately after running [`Run-SlideFlow-SmartBoard-Diagnostics.bat`](../scripts/qa/Run-SlideFlow-SmartBoard-Diagnostics.bat), record these exact environment details alongside the generated `SlideFlow-SmartBoard-Diagnostics-<timestamp>.zip`:

| Field | Observed Value (Fill On-Site) | Notes / Where to Find |
|---|---|---|
| Laptop / Desktop Model | _Pending physical hardware_ | Windows `msinfo32` (`System Model`) or `system_hardware_redacted.txt` inside diagnostics ZIP |
| Windows OS & Build | _Pending physical hardware_ | `winver` (e.g., Windows 10/11 Pro/Education Build number) |
| CPU & Total RAM | _Pending physical hardware_ | Task Manager -> Performance (`CPU`, `Memory GB`) |
| GPU Model & Driver Date | _Pending physical hardware_ | Device Manager -> Display Adapters |
| Interactive Smart Board Model & Touch HID Driver | _Pending physical hardware_ | Physical bezel label + Device Manager -> Human Interface Devices |
| Display Topology & Resolutions / DPI Scaling | _Pending physical hardware_ | Windows Display Settings (`100%` / `125%` / `150%` / `200%`, Extend vs Duplicate) |
| SlideFlow Studio Build / Commit | _Pending physical hardware_ | Settings -> About / Updater card (`2.1.1-beta.1`) |
| Lecture File Type, Slide Count & Size | _Pending physical hardware_ | `.pptx` / `.pdf` / `.dcm` size in MB & slide count |
| Exact Wall-Clock Timestamps of Any Freeze | _Pending physical hardware_ | Note HH:MM:SS or press **Mark Freeze Incident** in Settings |

---

## 3. On-Site Diagnostic Capture & Recovery Steps

Follow [`SMARTBOARD_DIAGNOSTICS_USER_GUIDE.md`](./SMARTBOARD_DIAGNOSTICS_USER_GUIDE.md) before the lecture:

1. Copy or launch `scripts/qa/Run-SlideFlow-SmartBoard-Diagnostics.bat` (auto-starts `capture_smartboard_session.ps1` + launches SlideFlow Studio with `SLIDEFLOW_DIAGNOSTICS=1` — zero admin privileges required and zero remote uploads).
2. During the lecture, **do not force-kill SlideFlow** if a freeze occurs; wait for self-recovery and click **Settings → General & Display → Mark Freeze Incident** when convenient (or note wall-clock time).
3. Close SlideFlow normally after the lecture to trigger `inspect_smartboard_windows_events.ps1` and save `%USERPROFILE%\Desktop\SlideFlow-SmartBoard-Diagnostics-<timestamp>.zip`.

---

## 4. Physical Hardware Checks (`HARDWARE-BLOCKED`)

Execute this checklist onsite when connected to the physical Smart Board & Lecture Projector before live conference/classroom use:

| # | Hardware Check | Acceptance Criteria | Current Status |
|---|---|---|---|
| HW-1 | Physical 3-Screen Topology (Laptop Presenter + Projector Audience + Interactive Smart Board) | `Display Manager` detects all 3 displays; Audience enabled on both Projector and Smart Board; `Smart Board Touch` enabled only on Smart Board | `HARDWARE-BLOCKED` (requires physical 3-display venue setup) |
| HW-2 | Physical Capacitive Multi-Touch & Hardware Active Stylus / Pen Eraser Tail | Finger pan vs stylus ink isolation feels responsive with `< 16ms` visual lag; flipping stylus tail erases strokes automatically | `HARDWARE-BLOCKED` (requires physical IFP / Smart Board digitizer) |
| HW-3 | Real-World Palm Rejection Under Prolonged Lecture Drawing | Resting palm on glass while writing notes produces zero stray strokes in `Auto` and `Stylus Ink · Finger Pan` modes | `HARDWARE-BLOCKED` (requires physical capacitive/IR board) |
| HW-4 | HDMI / USB-C Cable Hot-Plug & Reconnect Recovery | Unplugging and re-plugging secondary HDMI/USB-C display preserves active presentation, annotations, and DICOM/MPR state cleanly | `HARDWARE-BLOCKED` (requires physical display cable hot-plug) |
| HW-5 | Audio Output Over Venue HDMI / Conference Speakers | Embedded `.wav` / `.mp4` ultrasound audio plays cleanly through projector/room audio with Presenter mute/volume control | `HARDWARE-BLOCKED` (requires physical speaker/HDMI audio route) |
| HW-6 | Smart Board Resolution & HIDPI Scaling (`1920x1080` / `3840x2160` 4K Touch Panel) | Toolbar targets meet 44px/52px touch hit areas without clipping Reach Dock or DICOM W/L strip | `HARDWARE-BLOCKED` (requires physical 4K/1080p IFP panel) |
| HW-7 | Continuous 2-Hour Windows Lecture Soak Under Physical Smart Board (`Run-SlideFlow-SmartBoard-Diagnostics.bat`) | Zero freezes `>= 2.5s` (or full Flight Recorder + ETW/Windows Event Log capture `App Hang 1002` / `Display 4101` / `Resource 2004` inside `SlideFlow-SmartBoard-Diagnostics-*.zip` if any stall occurs) | `HARDWARE-BLOCKED` (requires 2-hour live physical lecture session) |

## Multi-pane & video items (Workstream B) — to verify on the real board
- [ ] 1×2 and 2×2: touch a pane focuses it; pinch/pan each pane independently; Link/Independent toggle.
- [ ] Pen/highlighter/eraser/undo affect only the touched pane when Link Annotations is off.
- [ ] Two-finger swipe over video steps frames; continuous scrub; no accidental slide change.
- [ ] Audience mirror shows the full layout; reconnect does not drop to a single slide.
