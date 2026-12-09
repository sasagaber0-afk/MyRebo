# SlideFlow Studio — Smart Board & Multi-Display Physical Hardware Verification Checklist

> **Honest Status Summary:** All core Smart Board UI, 5 Medical Touch Modes, 4 Palm/Stylus Policies, Control Authority arbitration, Reach Dock placement, Multi-Display Sync & Reconnect, and Touch/Stylus pointer state machines were **verified in automated unit tests (`tests/smartBoardExperience.test.ts`, `tests/sharedControlSync.test.ts`, `tests/audienceSync.test.ts`) and live Electron Chromium CDP runs (`qa_full_product_ui.cjs` Group D & `qa_electron_ui.cjs`)**.
>
> Physical Smart Board / Projector hardware checks below are explicitly marked **`HARDWARE-BLOCKED`** until tested on the physical lecture-hall venue hardware.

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

---

## 2. Physical Hardware Checks (`HARDWARE-BLOCKED`)

Execute this checklist onsite when connected to the physical Smart Board & Lecture Projector before live conference/classroom use:

| # | Hardware Check | Acceptance Criteria | Current Status |
|---|---|---|---|
| HW-1 | Physical 3-Screen Topology (Laptop Presenter + Projector Audience + Interactive Smart Board) | `Display Manager` detects all 3 displays; Audience enabled on both Projector and Smart Board; `Smart Board Touch` enabled only on Smart Board | `HARDWARE-BLOCKED` (requires physical 3-display venue setup) |
| HW-2 | Physical Capacitive Multi-Touch & Hardware Active Stylus / Pen Eraser Tail | Finger pan vs stylus ink isolation feels responsive with `< 16ms` visual lag; flipping stylus tail erases strokes automatically | `HARDWARE-BLOCKED` (requires physical IFP / Smart Board digitizer) |
| HW-3 | Real-World Palm Rejection Under Prolonged Lecture Drawing | Resting palm on glass while writing notes produces zero stray strokes in `Auto` and `Stylus Ink · Finger Pan` modes | `HARDWARE-BLOCKED` (requires physical capacitive/IR board) |
| HW-4 | HDMI / USB-C Cable Hot-Plug & Reconnect Recovery | Unplugging and re-plugging secondary HDMI/USB-C display preserves active presentation, annotations, and DICOM/MPR state cleanly | `HARDWARE-BLOCKED` (requires physical display cable hot-plug) |
| HW-5 | Audio Output Over Venue HDMI / Conference Speakers | Embedded `.wav` / `.mp4` ultrasound audio plays cleanly through projector/room audio with Presenter mute/volume control | `HARDWARE-BLOCKED` (requires physical speaker/HDMI audio route) |
| HW-6 | Smart Board Resolution & HIDPI Scaling (`1920x1080` / `3840x2160` 4K Touch Panel) | Toolbar targets meet 44px/52px touch hit areas without clipping Reach Dock or DICOM W/L strip | `HARDWARE-BLOCKED` (requires physical 4K/1080p IFP panel) |
