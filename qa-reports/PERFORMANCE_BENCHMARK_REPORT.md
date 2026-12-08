# Performance Benchmark Report

- **Run ID:** `QA-CLOSURE-20261208T200012Z`
- **Generated At (UTC):** `2026-12-08T20:00:12.826Z`
- **Git Branch / Commit:** `fix/dicom-scalability-and-audience-sync` @ `0f18cfb`
- **Host Environment:** `darwin/arm64` (Apple M1, 8 cores, 8 GiB RAM, Node `v22.23.4`)
- **Electron GPU Mode Renderer:** `ANGLE (Apple, ANGLE Metal Renderer: Apple M1, Unspecified Version)`
- **Independent Reference Tooling:** `pydicom 3.0.2` + `numpy 2.5.5` (3D Slicer not installed on host)

---

Generated directly from `performance-results.json` (`runId: QA-CLOSURE-20261208T200012Z`).

- **GPU Cold Startup (P50 / P95 / Max):** 716 / 716 / 1323 ms
- **GPU Warm Startup (P50 / P95 / Max):** 730 / 730 / 1009 ms
- **Software Cold Startup (P50 / P95 / Max):** 730 / 730 / 1155 ms
- **Software Warm Startup (P50 / P95 / Max):** 744 / 744 / 942 ms
- **540-Slice Eviction Restore + Render (80 evicted slices P50 / P95 / Max):** 2.174 / 4.283 / 7 ms (marker matches: 80/80)
- **40 Rapid Multi-Study Switches (4 open studies P50 / P95 / Max):** 2.524 / 3.051 / 3.517 ms
- **120-Slide PPTX Benchmark:** Parse=96.07 ms, Search Index=2.19 ms, Query="119 hits"=1.38 ms

## Electron UI Performance: GPU (Apple M1 Metal) vs Software Fallback

| Workflow | Slides | Open (GPU) | Open (SW) | Scrub P50/P95 (GPU) | Scrub P50/P95 (SW) | MPR Plane/Slab (GPU) | Audience Sync (GPU) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| UI-TCIA-CT-267 | 267 | 729.09 ms | 462.45 ms | 23.16 / 25.2 ms | 74.4 / 144.09 ms | 33.26 / 48.95 ms | 731.78 ms |
| UI-SYNTH-CT-540-EVICTION | 540 | 1164.63 ms | 1088.86 ms | 34.1 / 54.61 ms | 102.49 / 154.51 ms | 2D Fallback | 1094.34 ms |
| UI-TCIA-MR-AXIAL-48 | 48 | 207.67 ms | Not Run in SW | 12.56 / 23.56 ms | - | 33.31 / 33.3 ms | 648.45 ms |
| UI-TCIA-MR-CORONAL-24 | 24 | 103.62 ms | Not Run in SW | 12.83 / 13.84 ms | - | 33.35 / 33.23 ms | 630.8 ms |
| UI-TCIA-CT-LIDC-65 | 65 | 225.17 ms | Not Run in SW | 12.71 / 23.05 ms | - | 33.34 / 33.36 ms | 747.18 ms |

## Node Headless Engine Benchmarks

| Study | Slides | Disk Size | Dir Scan P50 | Parse & Sort | 1st Render | 200-Scrub P50/P95/Max | MPR Build | MPR Slice / MIP P50 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| small_ct_65 | 65 | 32.62 MiB | 3.505 ms | 87.88 ms | 5.606 ms | 2.875 / 3.29 / 4.966 ms | 38.923 ms | 0.512 / 1.464 ms |
| medium_mr_48 | 48 | 24.1 MiB | 2.125 ms | 67.489 ms | 5.455 ms | 2.135 / 2.633 / 64.921 ms | 29.97 ms | 0.332 / 1.645 ms |
| coronal_mr_24 | 24 | 3.08 MiB | 1.598 ms | 23.845 ms | 3.608 ms | 0.895 / 1.015 / 1.303 ms | 11.37 ms | 0.143 / 0.35 ms |
| large_ct_267 | 267 | 134.11 MiB | 13.474 ms | 290.586 ms | 4.58 ms | 1.302 / 1.843 / 3.511 ms | 138.877 ms | 1.449 / 4.292 ms |
| phantom_dup_70 | 70 | 35.71 MiB | 2.847 ms | 108.575 ms | 4.827 ms | 2.663 / 2.988 / 4.005 ms | Skip (Duplicate or coincident slice positions detected between slices 1 and 2.) | - |
| large_ct_540_eviction | 540 | 270.42 MiB | 20.146 ms | 676.307 ms | 6.87 ms | 1.557 / 3.829 / 4.709 ms | Skip (MPR 3D volume allocation (512×512×540×4 bytes) exceeds 512 MB limit.) | - |
