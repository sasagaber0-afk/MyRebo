# SlideFlow Studio — Stability, Memory & Resource Management Report

- **Code Commit Tested:** `0067c59` (`qa/full-product-dicom-performance-qualification`)
- **Host RAM:** `8 GB` Apple M1 (macOS `27.2.1` `arm64`, Node `v22.23.4 --expose-gc`)
- **Machine-Readable Traces:** [performance-results.json](performance-results.json) & [ui_qa_results](evidence/logs/showcase_ui.log.json)

---

## 1. Memory Footprint Profile Across Study Sizes

| State | RSS (MB) | V8 Heap Used (MB) | External / `ArrayBuffer` (MB) | `DicomSliceStore` Cache (MB) | `MPR Volume` (MB) |
| --- | ---: | ---: | ---: | ---: | ---: |
| **Idle Baseline (post-GC)** | `92.47` | `10.25` | `4.21` / `2.07` | `0` | `0` |
| **Small CT Loaded + MPR (`65` × `512×512`)** | `287.80` | `9.92` | `150.92` / `147.74` | `32.50` (`65` slices) | `65.0` |
| **Medium Axial MR Loaded + MPR (`48` × `512×512`)** | `365.17` | `9.77` | `115.78` / `112.61` | `24.00` (`48` slices) | `48.0` |
| **Coronal MR Loaded + MPR (`24` × `256×256`)** | `373.25` | `11.07` | `88.45` / `86.27` | `3.00` (`24` slices) | `6.0` |
| **Large Clinical CT Loaded + MPR (`267` × `512×512`) — Peak** | **`753.70`** | `10.65` | `588.40` / `586.23` | `133.50` (`267` slices) | `267.0` |
| **Post-15-Cycle Alternating Churn (post-release + GC)** | `631.45` *(retained OS pages, down from `641.33` pre-churn)* | **`10.02`** | `532.79` / **`530.61`** *(identical to pre-churn `530.61`)* | **`0`** (`0` slices, `0` rawFiles) | **`0`** (`0` volumes) |

*(Note: In the churn harness, the 3 pre-loaded immutable raw test corpora `churnRawSmallCt`, `churnRawMedMr`, and `churnRawLargeCt` accounted for the constant `~530.61 MB` baseline `ArrayBuffer`/external footprint before and after the 15 open/render/MPR/release cycles.)*

---

## 2. 15-Cycle Alternating Study Stress Churn (`3.94 s` total)

Cycles alternated **`small_ct_65`** -> **`medium_mr_48`** -> **`large_ct_267` (`267 MiB` Float32 MPR build + Coronal MIP extraction)** every 5th cycle, calling `releaseMprVolume(docId)`, `dicomRuntimeStore.releaseDocument(docId)`, and `global.gc()` on every cycle:

- **Cycles `1..15` Post-Release `ArrayBuffer` Footprint:** `530.61 MB` on Cycle 1 through `530.61 MB` on Cycle 15 (**`0.00 MB` drift**, `0.00 MB` leaked buffers).
- **Net V8 Heap Growth (`Cycle 1` -> `Cycle 15`):** `9.89 MB` -> `10.02 MB` (**`+0.13 MB`**).
- **Net RSS Delta (`Before Churn` -> `Cycle 15`):** `641.33 MB` -> `631.45 MB` (**`-9.88 MB`**).
- **`DicomSliceStore` & `MPR` Cache Post-Release State:** `sliceCount = 0`, `rawFileCount = 0`, `totalBytes = 0`, `mprVolumeCacheCount = 0` after every single cycle.

---

## 3. UI & Renderer Stability Audits

1. **Zero Uncaught Renderer Exceptions Across `14` Electron CDP Sessions:**
   - Verified via `Runtime.exceptionThrown` listeners across PPTX Showcase, 120-slide PPTX, Teaching Case, Edit Mode, Smart Board Mode, Presenter + Audience dual windows, Enhanced Multi-Frame CT 2D + 3D MPR, TCIA Real CT & Coronal MR, and rejected JPEG 2000 / Truncated DICOM inputs (`0` exceptions in all `14` workflows).
2. **JPEG Baseline `ImageBitmap` Leak Fixed (`0067c59`):**
   - `SlideCanvas.tsx` previously stored decoded `ImageBitmap` frames in `dicomBitmapCacheRef` without an eviction bound; capped at **`32` entries** with `.close?.()` disposal on eviction and unmount.
3. **DICOM Thumbnail Offscreen Canvas Hygiene (`0067c59`):**
   - `SlideThumbnail.tsx` explicitly resets temporary offscreen `<canvas>` dimensions to `0 × 0` immediately after drawing and closes async `ImageBitmap` handles after draw.
4. **PDF Proxy/Worker Lifecycle & Canvas Listeners:**
   - Audited via existing `tests/pdfLifecycle.test.ts` (`15 / 15` pass) and `tests/performanceAndLeaks.test.ts` (`4 / 4` pass: 8-doc DICOM/MPR open-close churn + `LRUBitmapCache` capacity eviction & prefix cleanup).
5. **Remaining Memory Capacity Boundary (`DicomSliceStore`):**
   - `DicomSliceStore` enforces a `256 MB` decoded-pixel LRU cap (`268,435,456` bytes), which accommodates ~512 single-frame `512×512` `16-bit` slices cleanly. On hypothetical >512-slice stacks (>256 MB decoded pixels), oldest decoded frames are evicted without automatic lazy re-decode from `rawFiles` in `getSlice()` — documented as a known capacity boundary in [KNOWN_ISSUES_AND_LIMITATIONS.md](KNOWN_ISSUES_AND_LIMITATIONS.md).
