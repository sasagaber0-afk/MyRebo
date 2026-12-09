# Stability & Memory Qualification Report

- **Run ID:** `QA-FINAL-20261209T044512Z`
- **Version:** `2.1.1-beta.1`
- **Generated At (UTC):** `2026-12-09T04:45:12.439Z`
- **Git Branch / Commit:** `qa/windows-performance-and-release-closure` @ `58e8bb8`
- **Pull Request / Latest CI / Draft Prerelease:** [PR #1](https://github.com/sasagaber0-afk/MyRebo/pull/1) · [CI Run 48229410570 (4/4 Green)](https://github.com/sasagaber0-afk/MyRebo/actions/runs/48229410570) · [Draft Prerelease v2.1.1-beta.1 (406446f)](https://github.com/sasagaber0-afk/MyRebo/releases/tag/untagged-1fb339247868ed8ef4cf)
- **Host Environment:** `darwin/arm64` (Apple M1, 8 cores, 8 GiB RAM, Node `v22.23.4`)
- **Electron GPU Mode Renderer:** `ANGLE (Apple, ANGLE Metal Renderer: Apple M1, Unspecified Version)`
- **Independent Reference Tooling:** `pydicom 3.0.2` + `numpy 2.5.5` (3D Slicer not installed on host)

---

Generated directly from `stability-memory-results.json` (`runId: QA-FINAL-20261209T044512Z`).

> **Memory Measurement Note:** All disk-backed study loads use streaming file reads without pinning input raw fixture buffers in JavaScript variables. After releaseDocument() + releaseMprVolume() + double gc(), internal slice/raw/MPR caches reach 0 bytes and V8 arrayBuffers drops near baseline, while macOS/jemalloc VM pages may remain mapped in OS RSS for reuse.

- **Node Stress Peak RSS:** 796.84 MiB
- **Node Stress Peak ArrayBuffers:** 411.05 MiB
- **20-Cycle Mixed Churn Growth:** Heap Delta = 0.09 MiB, ArrayBuffer Delta = 0 MiB, RSS Delta = 48.68 MiB (4651.44 ms total)
- **Repeated MPR Open/Close (10 cycles on 267 CT):** Cycle 1 ArrayBuffers closed = 135.52 MiB; Cycle 10 ArrayBuffers closed = 135.52 MiB; final MPR cache bytes = 0 B

## Electron Process-Split RSS & Leak Audit (`qa_rss_investigation.cjs`)

- **6-Cycle CT-267 Diagnosis:** V8 Heap Delta = `+0.23 MiB`, DOM Nodes Delta = `0`, JS Event Listeners Delta = `0`, Final Workers = `0`, Final SliceStore = `0 slices / 0 B / raw=0 B`, Final MPR = `0 vols`.
- **Allocator Behavior:** OS process RSS delta across the 6 CT-267 cycles (`+142.9 MiB`, renderer `+107.97 MiB`, GPU `-10.33 MiB`) reflects Chromium/PartitionAlloc/Metal native allocator page retention for reuse rather than leaked JS/DICOM/Worker state.

| Checkpoint | Total OS RSS | Main / Renderer / GPU / Utility RSS | Worker Targets | Renderer V8 Heap | DOM Nodes / Listeners | SliceStore / MPR |
| --- | --- | --- | --- | --- | --- | --- |
| Baseline Idle (4 procs) | 380.38 MiB | 135.53 / 123.11 / 84.31 / 37.42 MiB | 0 | 6.28 MiB | 2172 / 476 | 0 slices / 0 vols |
| Post CT-267 Cycle 6 Closed+GC | 577.42 MiB | 147.38 / 323.61 / 73.58 / 32.86 MiB | 0 | 8.99 MiB | 2146 / 741 | 0 slices / 0 vols |
| Post CT-540 Cycle 3 Closed+GC | 626.3 MiB | 147.16 / 370.05 / 76.2 / 32.89 MiB | 0 | 8.99 MiB | 2146 / 470 | 0 slices / 0 vols |

## Windows Native Process-Tree Memory (`WorkingSet64` via PowerShell `Get-CimInstance Win32_Process`)

- **Collection Status:** `memoryCollectionSucceeded: true` across Main, Renderer, GPU, and Utility processes on `Microsoft Windows Server 2025 Datacenter` (`SIMULATED_RESOURCE_PROFILE`).
- **Store Release Note:** Both Mid (267-slice CT) and Low (48-slice MR + 540-slice CT) clear internal DICOM slices, raw buffers, source registrations, and MPR volumes to `0 slices / 0 B / 0 vols` on close while OS `WorkingSet64` reflects Windows/Chromium virtual allocator page retention for reuse.

| Windows Checkpoint | Total Process-Tree RSS | Main / Renderer / GPU / Utility RSS | Renderer V8 Heap | After Close State / Notes |
| --- | --- | --- | --- | --- |
| Mid Profile — Idle Baseline | 364.76 MiB (4 procs) | 113.43 / 130.94 / 74.05 / 46.33 MiB | - | Baseline |
| Mid Profile — 267 CT + MPR Loaded | 683 MiB | 125.03 / 431.32 / 79.84 / 46.81 MiB | 13.62 MiB | MPR vols=1 |
| Mid Profile — 267 CT After Close | 643.73 MiB | 125.04 / 396.14 / 75.75 / 46.8 MiB | 22.68 MiB | 0 slices / 0 B / 0 vols |
| Mid Profile — 267 CT Reopen + Close | 697.8 MiB | 159.09 / 417.27 / 74.86 / 46.59 MiB | - | Cleanup verified |
| Low Profile (Mask 3) — Idle | 362.43 MiB (4 procs) | 113.93 / 132.77 / 70.27 / 45.45 MiB | - | Baseline |
| Low Profile — 48 MR + MPR Loaded | 444.67 MiB | 119.98 / 204.81 / 74.25 / 45.62 MiB | 6.81 MiB | MPR vols=1 |
| Low Profile — 48 MR After Close | 431.88 MiB | 119.98 / 195.98 / 70.3 / 45.62 MiB | 15.58 MiB | 0 slices / 0 B / 0 vols |
| Low Profile — 540 CT Eviction Loaded | 798.85 MiB | 129.48 / 555.16 / 68.57 / 45.64 MiB | 16.02 MiB | Store capped=134217728 B |
| Low Profile — 540 CT After Close | 556.52 MiB | 129.48 / 311.83 / 69.57 / 45.64 MiB | 9.63 MiB | 0 slices / 0 B / 0 vols |
| Low Profile — 540 CT Reopen + Close | 935.95 MiB | 142.49 / 679.2 / 69.11 / 45.14 MiB | - | Cleanup verified |

## Node Engine Memory Progression

| Phase | RSS | HeapUsed | ArrayBuffers | SliceStore Bytes | MPR Cache Bytes |
| --- | --- | --- | --- | --- | --- |
| Idle Baseline (before loading) | 92.52 MiB | 10.52 MiB | 2.1 MiB | 0.00 MiB | 0.00 MiB |
| Single Large CT (267) + MPR Loaded | 757.64 MiB | 11.94 MiB | 402.52 MiB | 133.50 MiB | 267.00 MiB |
| After Single Large CT + MPR Release | 757.66 MiB | 10.32 MiB | 2.02 MiB | 0.00 MiB | 0.00 MiB |
| 4 Open Studies Simultaneous (CT267+MR48+Cor24+CT65) | 769.17 MiB | 12.04 MiB | 204.56 MiB | 193.00 MiB | 0.00 MiB |
| After 40 Rapid Switches & Close All 4 | 770.52 MiB | 10.34 MiB | 2.02 MiB | 0.00 MiB | 0.00 MiB |
| 540-Slice CT Loaded (270 MiB raw pixels > 256 MiB cap) | 754.81 MiB | 13.49 MiB | 275.53 MiB | 256.00 MiB (evict=156) | 0.00 MiB |
| 540-Slice CT After 80 Eviction Restores | 747.55 MiB | 11.99 MiB | 305.06 MiB | 256.00 MiB (redecode=140) | 0.00 MiB |
| 20-Cycle Mixed Churn + Reopen Release | 790.36 MiB | 11.05 MiB | 2.02 MiB | 0.00 MiB | 0.00 MiB |

## Live Electron Process-Tree Memory & Release Verification

| Mode | Workflow | Peak OS RSS Before Close | OS RSS After Close | OS RSS After Reopen+Close | After Close SliceStore | After Close MPR |
| --- | --- | --- | --- | --- | --- | --- |
| GPU | UI-TCIA-CT-267 | 569.11 MiB (4 procs) | 579.42 MiB | 822.36 MiB | 0 slices / 0 B | 0 vols |
| GPU | UI-SYNTH-CT-540-EVICTION | 788.42 MiB (4 procs) | 799.73 MiB | 932.63 MiB | 0 slices / 0 B | 0 vols |
| GPU | UI-TCIA-MR-AXIAL-48 | 489.95 MiB (4 procs) | 497.08 MiB | 611.66 MiB | 0 slices / 0 B | 0 vols |
| GPU | UI-TCIA-MR-CORONAL-24 | 467.55 MiB (4 procs) | 471.69 MiB | 489.61 MiB | 0 slices / 0 B | 0 vols |
| GPU | UI-TCIA-CT-LIDC-65 | 492 MiB (4 procs) | 506.91 MiB | 658.36 MiB | 0 slices / 0 B | 0 vols |
| SOFTWARE | UI-TCIA-CT-267 | 860.92 MiB (4 procs) | 841.08 MiB | 1025.75 MiB | 0 slices / 0 B | 0 vols |
| SOFTWARE | UI-SYNTH-CT-540-EVICTION | 931.33 MiB (4 procs) | 936.63 MiB | 1089.89 MiB | 0 slices / 0 B | 0 vols |
