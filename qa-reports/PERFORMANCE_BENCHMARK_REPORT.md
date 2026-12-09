# Performance Benchmark Report

- **Run ID:** `QA-FINAL-20261209T034709Z`
- **Version:** `2.1.1-beta.1`
- **Generated At (UTC):** `2026-12-09T03:47:09.029Z`
- **Git Branch / Commit:** `fix/qa-final-stability-and-reproducibility` @ `406446f`
- **Pull Request / CI / Draft Prerelease:** [PR #1](https://github.com/sasagaber0-afk/MyRebo/pull/1) · [CI Run 48171120439](https://github.com/sasagaber0-afk/MyRebo/actions/runs/48171120439) · [Draft Prerelease v2.1.1-beta.1](https://github.com/sasagaber0-afk/MyRebo/releases/tag/untagged-1fb339247868ed8ef4cf)
- **Host Environment:** `darwin/arm64` (Apple M1, 8 cores, 8 GiB RAM, Node `v22.23.4`)
- **Electron GPU Mode Renderer:** `ANGLE (Apple, ANGLE Metal Renderer: Apple M1, Unspecified Version)`
- **Independent Reference Tooling:** `pydicom 3.0.2` + `numpy 2.5.5` (3D Slicer not installed on host)

---

Generated directly from `performance-results.json` (`runId: QA-FINAL-20261209T034709Z`).

- **GPU Cold Startup (P50 / P95 / Max):** 691 / 691 / 1177 ms
- **GPU Warm Startup (P50 / P95 / Max):** 655 / 655 / 695 ms
- **Software Cold Startup (P50 / P95 / Max):** 798 / 798 / 1528 ms
- **Software Warm Startup (P50 / P95 / Max):** 735 / 735 / 806 ms
- **540-Slice Eviction Restore + Render (80 evicted slices P50 / P95 / Max):** 2.551 / 4.915 / 7.215 ms (marker matches: 80/80)
- **40 Rapid Multi-Study Switches (4 open studies P50 / P95 / Max):** 2.522 / 3.16 / 3.868 ms
- **120-Slide PPTX Benchmark:** Parse=87.93 ms, Search Index=2.46 ms, Query="119 hits"=1.49 ms
- **Full Product UI Open Latencies (`qa_full_product_ui.cjs`):** PPTX (4-slide Arabic/English)=404.11 ms, Multipage Arabic PDF=418.21 ms, Large 60-Page PDF=393.9 ms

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
