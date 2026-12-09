# Performance Benchmark Report

- **Run ID:** `QA-FINAL-20261209T044512Z`
- **Version:** `2.1.1-beta.1`
- **Generated At (UTC):** `2026-12-09T04:45:12.439Z`
- **Git Branch / Commit:** `qa/windows-performance-and-release-closure` @ `58e8bb8`
- **Pull Request / Latest CI / Draft Prerelease:** [PR #1](https://github.com/sasagaber0-afk/MyRebo/pull/1) · [CI Run 48229410570 (4/4 Green)](https://github.com/sasagaber0-afk/MyRebo/actions/runs/48229410570) · [Draft Prerelease v2.1.1-beta.1 (406446f)](https://github.com/sasagaber0-afk/MyRebo/releases/tag/untagged-1fb339247868ed8ef4cf)
- **Host Environment:** `darwin/arm64` (Apple M1, 8 cores, 8 GiB RAM, Node `v22.23.4`)
- **Electron GPU Mode Renderer:** `ANGLE (Apple, ANGLE Metal Renderer: Apple M1, Unspecified Version)`
- **Independent Reference Tooling:** `pydicom 3.0.2` + `numpy 2.5.5` (3D Slicer not installed on host)

---

Generated directly from `performance-results.json` (`runId: QA-FINAL-20261209T044512Z`).

- **GPU Cold Startup (P50 / P95 / Max):** 691 / 691 / 1177 ms
- **GPU Warm Startup (P50 / P95 / Max):** 655 / 655 / 695 ms
- **Software Cold Startup (P50 / P95 / Max):** 798 / 798 / 1528 ms
- **Software Warm Startup (P50 / P95 / Max):** 735 / 735 / 806 ms
- **540-Slice Eviction Restore + Render (80 evicted slices P50 / P95 / Max):** 2.551 / 4.915 / 7.215 ms (marker matches: 80/80)
- **40 Rapid Multi-Study Switches (4 open studies P50 / P95 / Max):** 2.522 / 3.16 / 3.868 ms
- **120-Slide PPTX Benchmark:** Parse=87.93 ms, Search Index=2.46 ms, Query="119 hits"=1.49 ms
- **Full Product UI Open Latencies (`qa_full_product_ui.cjs`, `packaged-release` `2.1.1-beta.1`):** PPTX (4-slide Arabic/English)=931.83 ms, Multipage Arabic PDF=1005.16 ms, Large 60-Page PDF=1023.68 ms

## Adaptive Resource Policy Before/After Benchmark (`540`-Slice 512x512 CT)

- **Workload:** `540x 512x512 16-bit synthetic CT (270 MiB raw pixels)`
- **Decoded Cache Cap Reduction:** `128 MiB` (`256 MiB -> 128 MiB`), `pixelMarkerIntegrityPreserved: true`.

| Configuration | Open Time | 80-Slice Restore P50 / P95 / Max | Peak Store | Evictions | Redecodes | Pixel Markers | After Close |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Before Fixed Baseline (256 MiB) | 1064.26 ms | 2.83 / 4.324 / 10.41 ms | 256 MiB | 109 | 81 | 80/80 | 0 slices / 0 B |
| After Adaptive Low Profile (128 MiB) | 934.1 ms | 2.674 / 4.15 / 11.135 ms | 128 MiB | 365 | 81 | 80/80 | 0 slices / 0 B |

## Windows Native CI Performance (`win32 x64`, `SOFTWARE_SWIFTSHADER`, Mid vs Low Simulated Profiles)

- **Runner Hardware (`windows-latest`):** `AMD EPYC 9V74 80-Core Processor` (2 physical / 4 logical CPUs, 15.99 GiB RAM, `Microsoft Windows Server 2025 Datacenter` Build 26100).
- **GPU Classification:** `SOFTWARE_SWIFTSHADER` (`ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)`), **Hardware GPU:** `HARDWARE-GATED (Not Verified)`.
- **Resource Profile Classification:** `SIMULATED_RESOURCE_PROFILE` (Low profile enforces `ProcessorAffinity = 3` + `1` worker / `128 MiB` decoded / `64 MiB` raw cap; Mid profile enforces `2` workers / `256 MiB` decoded / `128 MiB` raw cap).
- **Windows Startup & Single-File Opens:** Cold Mid=`2171.24 ms`, Warm Mid=`644.32 ms`, Cold Low=`644.4 ms`; PPTX=`253.46 ms`, PDF=`253.25 ms`, Single DICOM=`252.74 ms`.
- **Note on Initial rAF Tick:** Sample 0 delta in `rafFrameTimeMs.minMs` (`-5.01 ms` Mid / `-40.3 ms` Low) reflects `performance.now()` initialized slightly after the first `requestAnimationFrame` callback timestamp; `p50Ms` (`15.6 ms`) and `p95Ms` (`15.7 ms` Mid / `31.3 ms` Low) capture true Chromium frame pacing.

| Profile | Series Workload | Open (ms) | Scrub P50 / P95 / Max | rAF Frame P50 / P95 | Dropped >33ms | MPR / Eviction Verify | Audience Sync |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Mid Profile (4 vCPU, 256 MiB / 2 workers) | 267-slice CT (512x512) | 959.91 ms | 34.47 / 45.28 / 51.3 ms | 15.6 / 15.7 ms | 0 | MPR build=387.35 ms (270 canvases) | 904.37 ms (267/267) |
| Low Profile (Affinity Mask 3, 128 MiB / 1 worker) | 48-slice MR+MPR (256x256) | 387.44 ms | 23.86 / 41.48 / 54.77 ms | 15.6 / 15.7 ms | 0 | MPR build=333.41 ms (51 canvases) | 874.12 ms (48/48) |
| Low Profile (Affinity Mask 3, 128 MiB / 1 worker) | 540-slice CT Eviction (512x512) | 2374.5 ms | 70.55 / 116.05 / 132.1 ms | 15.6 / 31.3 ms | 4 (>50ms: 2) | Restore=254.61 ms (evict=300, redecode=16) | 1090.56 ms (540/540) |

## Electron UI Performance: GPU (Apple M1 Metal) vs Software Fallback

| Workflow | Slides | Open (GPU) | Open (SW) | Scrub P50/P95 (GPU) | Scrub P50/P95 (SW) | MPR Plane/Slab (GPU) | Audience Sync (GPU) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| UI-TCIA-CT-267 | 267 | 441.5 ms | 501.48 ms | 24.19 / 36.73 ms | 56.66 / 87.35 ms | 33.4 / 49.28 ms | 1094.29 ms |
| UI-SYNTH-CT-540-EVICTION | 540 | 721.19 ms | 928.34 ms | 32.75 / 62.07 ms | 75.11 / 109.17 ms | 2D Fallback | 977.27 ms |
| UI-TCIA-MR-AXIAL-48 | 48 | 109.59 ms | Not Run in SW | 12.34 / 23.28 ms | - | 33.22 / 33.14 ms | 793.65 ms |
| UI-TCIA-MR-CORONAL-24 | 24 | 129.17 ms | Not Run in SW | 13.27 / 16.34 ms | - | 33.21 / 32.55 ms | 783.43 ms |
| UI-TCIA-CT-LIDC-65 | 65 | 220.75 ms | Not Run in SW | 12.35 / 26.25 ms | - | 33.31 / 33.23 ms | 797.39 ms |

## Electron GPU Render Frame Pacing (`requestAnimationFrame`) & Worker State

| Workflow | rAF Samples | Frame Time P50 / P95 / Max | Frames > 33 ms | Frames > 50 ms | Final Worker Pool |
| --- | --- | --- | --- | --- | --- |
| UI-TCIA-CT-267 | 42 | 16.7 / 16.8 / 17.6 ms | 0 | 0 | 0 workers / 0 active |
| UI-SYNTH-CT-540-EVICTION | 57 | 16.7 / 17.6 / 17.7 ms | 0 | 0 | 0 workers / 0 active |
| UI-TCIA-MR-AXIAL-48 | 24 | 16.67 / 16.8 / 17.7 ms | 0 | 0 | 0 workers / 0 active |
| UI-TCIA-MR-CORONAL-24 | 22 | 16.7 / 17.3 / 17.5 ms | 0 | 0 | 0 workers / 0 active |
| UI-TCIA-CT-LIDC-65 | 26 | 16.7 / 16.8 / 17.6 ms | 0 | 0 | 0 workers / 0 active |

## Node Headless Engine Benchmarks

| Study | Slides | Disk Size | Dir Scan P50 | Parse & Sort | 1st Render | 200-Scrub P50/P95/Max | MPR Build | MPR Slice / MIP P50 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| small_ct_65 | 65 | 32.62 MiB | 3.21 ms | 91.757 ms | 6.007 ms | 2.803 / 3.254 / 4.352 ms | 36.651 ms | 0.504 / 1.65 ms |
| medium_mr_48 | 48 | 24.1 MiB | 2.017 ms | 69.119 ms | 5.753 ms | 2.106 / 2.508 / 3.215 ms | 29.63 ms | 0.398 / 1.47 ms |
| coronal_mr_24 | 24 | 3.08 MiB | 0.981 ms | 21.119 ms | 3.752 ms | 0.892 / 1.046 / 1.307 ms | 11.569 ms | 0.158 / 0.405 ms |
| large_ct_267 | 267 | 134.11 MiB | 9.92 ms | 308.466 ms | 4.31 ms | 1.304 / 1.639 / 2.451 ms | 140.241 ms | 1.449 / 4.316 ms |
| phantom_dup_70 | 70 | 35.71 MiB | 2.72 ms | 101.825 ms | 5.339 ms | 2.672 / 3.027 / 3.853 ms | Skip (Duplicate or coincident slice positions detected between slices 1 and 2.) | - |
| large_ct_540_eviction | 540 | 270.42 MiB | 23.788 ms | 802.986 ms | 8.392 ms | 1.482 / 3.867 / 4.578 ms | Skip (MPR 3D volume allocation (512×512×540×4 bytes) exceeds 512 MB limit.) | - |
