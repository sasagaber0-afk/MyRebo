# Stability & Memory Qualification Report

- **Run ID:** `QA-CLOSURE-20261208T200012Z`
- **Generated At (UTC):** `2026-12-08T20:00:12.826Z`
- **Git Branch / Commit:** `fix/dicom-scalability-and-audience-sync` @ `0f18cfb`
- **Host Environment:** `darwin/arm64` (Apple M1, 8 cores, 8 GiB RAM, Node `v22.23.4`)
- **Electron GPU Mode Renderer:** `ANGLE (Apple, ANGLE Metal Renderer: Apple M1, Unspecified Version)`
- **Independent Reference Tooling:** `pydicom 3.0.2` + `numpy 2.5.5` (3D Slicer not installed on host)

---

Generated directly from `stability-memory-results.json` (`runId: QA-CLOSURE-20261208T200012Z`).

> **Memory Measurement Note:** All disk-backed study loads use streaming file reads without pinning input raw fixture buffers in JavaScript variables. After releaseDocument() + releaseMprVolume() + double gc(), internal slice/raw/MPR caches reach 0 bytes and V8 arrayBuffers drops near baseline, while macOS/jemalloc VM pages may remain mapped in OS RSS for reuse.

- **Node Stress Peak RSS:** 753.39 MiB
- **Node Stress Peak ArrayBuffers:** 423.55 MiB
- **20-Cycle Mixed Churn Growth:** Heap Delta = 0.1 MiB, ArrayBuffer Delta = 0 MiB, RSS Delta = -9.97 MiB (4803.68 ms total)
- **Repeated MPR Open/Close (10 cycles on 267 CT):** Cycle 1 ArrayBuffers closed = 135.52 MiB; Cycle 10 ArrayBuffers closed = 135.52 MiB; final MPR cache bytes = 0 B

## Node Engine Memory Progression

| Phase | RSS | HeapUsed | ArrayBuffers | SliceStore Bytes | MPR Cache Bytes |
| --- | --- | --- | --- | --- | --- |
| Idle Baseline (before loading) | 93.03 MiB | 10.51 MiB | 2.1 MiB | 0.00 MiB | 0.00 MiB |
| Single Large CT (267) + MPR Loaded | 753.38 MiB | 11.86 MiB | 402.52 MiB | 133.50 MiB | 267.00 MiB |
| After Single Large CT + MPR Release | 753.39 MiB | 10.34 MiB | 2.02 MiB | 0.00 MiB | 0.00 MiB |
| 4 Open Studies Simultaneous (CT267+MR48+Cor24+CT65) | 710.56 MiB | 11.94 MiB | 198.04 MiB | 193.00 MiB | 0.00 MiB |
| After 40 Rapid Switches & Close All 4 | 720.69 MiB | 10.36 MiB | 2.02 MiB | 0.00 MiB | 0.00 MiB |
| 540-Slice CT Loaded (270 MiB raw pixels > 256 MiB cap) | 643.25 MiB | 13.54 MiB | 275.53 MiB | 256.00 MiB (evict=156) | 0.00 MiB |
| 540-Slice CT After 80 Eviction Restores | 654.33 MiB | 12.05 MiB | 306.06 MiB | 256.00 MiB (redecode=140) | 0.00 MiB |
| 20-Cycle Mixed Churn + Reopen Release | 582.81 MiB | 11.06 MiB | 2.02 MiB | 0.00 MiB | 0.00 MiB |

## Live Electron Process-Tree Memory & Release Verification

| Mode | Workflow | Peak OS RSS Before Close | OS RSS After Close | OS RSS After Reopen+Close | After Close SliceStore | After Close MPR |
| --- | --- | --- | --- | --- | --- | --- |
| GPU | UI-TCIA-CT-267 | 442.83 MiB (4 procs) | 414.09 MiB | 619.7 MiB | 0 slices / 0 B | 0 vols |
| GPU | UI-SYNTH-CT-540-EVICTION | 557.42 MiB (4 procs) | 574.16 MiB | 886.88 MiB | 0 slices / 0 B | 0 vols |
| GPU | UI-TCIA-MR-AXIAL-48 | 589.7 MiB (4 procs) | 590.52 MiB | 668.23 MiB | 0 slices / 0 B | 0 vols |
| GPU | UI-TCIA-MR-CORONAL-24 | 546.33 MiB (4 procs) | 552.94 MiB | 571.45 MiB | 0 slices / 0 B | 0 vols |
| GPU | UI-TCIA-CT-LIDC-65 | 602.05 MiB (4 procs) | 595.06 MiB | 705.41 MiB | 0 slices / 0 B | 0 vols |
| SOFTWARE | UI-TCIA-CT-267 | 500.55 MiB (4 procs) | 633.41 MiB | 734.23 MiB | 0 slices / 0 B | 0 vols |
| SOFTWARE | UI-SYNTH-CT-540-EVICTION | 668.08 MiB (4 procs) | 628.72 MiB | 741.02 MiB | 0 slices / 0 B | 0 vols |
