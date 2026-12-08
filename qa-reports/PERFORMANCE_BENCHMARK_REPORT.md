# SlideFlow Studio — Performance Benchmark Report

- **Code Commit Benchmarked:** `0067c59` (`qa/full-product-dicom-performance-qualification`)
- **Machine-Readable Data:** [performance-results.json](performance-results.json)

---

## 1. Hardware & Software Test Environment

| Component | Measured Specification |
| --- | --- |
| **Model** | MacBook Air (`MacBookAir10,1`) |
| **CPU** | Apple M1 (`8` cores: `4` Performance + `4` Efficiency) |
| **Memory** | `8 GB` Unified LPDDR4 |
| **GPU** | Apple M1 Integrated (`7` GPU cores, Metal 4) |
| **Display** | `2560 × 1600` Retina |
| **OS** | macOS `27.2.1` (Build `26B131`, Darwin `27.2.0` `arm64`) |
| **Runtime** | Electron `35.7.5` / Node `v22.23.4` (`--expose-gc` for Node GC benchmarks) |

---

## 2. Startup & Large Presentation Latency (Electron CDP, `--disable-gpu --no-sandbox`)

| Workload | Runs | Min (ms) | p50 (ms) | p95 (ms) | Worst-Case Max (ms) | Established Target Budget | Status |
| --- | ---: | ---: | ---: | ---: | ---: | --- | --- |
| **Cold Startup (Fresh `userDataDir`, `SlideFlow_Showcase.pptx`)** | `3` | `583` | `722` | `722` | `1,743` *(1st Chromium profile cold init)* | `<= 2,500 ms` worst, `<= 1,000 ms` p50 | **Within Budget** |
| **Warm Startup (Primed `userDataDir`)** | `3` | `589` | `613` | `613` | `649` | `<= 1,000 ms` p50 | **Within Budget** |
| **Large 120-Slide PPTX Launch & Render in Electron** | `1` | `830` | `830` | `830` | `830` | `<= 2,000 ms` | **Within Budget** |
| **120-Slide PPTX Parse / Search Index / Query (Node)** | `1` | — | `317.79` / `2.27` / `2.69` | — | — | `< 1,000 ms` parse, `< 20 ms` index | **Within Budget** |

---

## 3. DICOM Series Load, Render & 200-Slice Scrubbing Latencies

| Study Dataset | Files / Dims | Scan p50 / p95 (ms) | Parse+Sort (ms) | First Render (ms) | 200× Scrub p50 / p95 / max (ms) | 100× W/L p50 / p95 / max (ms) |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| **`small_ct_65`** (`LIDC-IDRI`) | `65` × `512×512` (`16-bit`) | `3.60` / `4.54` | `44.25` *(56.8ms CPU)* | `5.18` | `3.07` / `4.06` / `4.96` | `2.14` / `2.41` / `4.90` |
| **`medium_mr_48`** (`STS Axial MR`) | `48` × `512×512` (`16-bit`) | `2.23` / `2.63` | `44.71` *(57.7ms CPU)* | `5.32` | `2.17` / `2.64` / `3.55` | `2.26` / `2.52` / `2.74` |
| **`coronal_mr_24`** (`Prostate MR`) | `24` × `256×256` (`16-bit`) | `1.14` / `1.24` | `5.34` *(6.0ms CPU)* | `3.21` | `0.90` / `0.99` / `1.25` | `0.60` / `0.78` / `0.87` |
| **`large_ct_267`** (`STS Large CT`) | `267` × `512×512` (`16-bit`) | `10.51` / `11.02` | `162.92` *(199.7ms CPU)* | `4.43` | `1.40` / `1.79` / `2.95` | `1.39` / `1.56` / `1.89` |
| **`phantom_dup_70`** (`RIDER MultiFlip`) | `70` × `512×512` (`16-bit`) | `2.65` / `3.25` | `65.84` *(86.8ms CPU)* | `5.09` | `2.70` / `3.34` / `4.51` | `2.88` / `3.13` / `3.22` |
| **`malformed_security`** (adversarial rejection) | `3` invalid files | — | `0.62` | — | — | — |

- **Observation on Target Budgets:** Interactive `60 fps` frame budget is `16.67 ms`. Across all tested studies up to `267` slices × `512×512`, `p95` single-slice scrub + LUT render is **`<= 4.06 ms`** (worst-case `4.96 ms`), well inside a `<= 16 ms` target budget on M1 hardware. Full `267`-slice parse & patient-space sort completed in **`162.92 ms`** (well below a `500 ms` study-open budget).

---

## 4. 3D Orthogonal MPR & Slab Extraction Performance

| Study Volume | Voxel Grid (`Float32Array`) | Volume Size | MPR Build (ms) | Single-Plane Cut `60×` p50 / p95 / max (ms) | 6mm Slab (`MIP`/`Avg`) `60×` p50 / p95 / max (ms) | Crosshair + Sample `60×` p50 / max (ms) |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| **`small_ct_65`** | `512 × 512 × 65` | `65.0 MB` | `43.08` | `0.50` / `2.85` / `9.07` | `1.64` / `3.93` / `7.85` | `0.005` / `0.151` |
| **`medium_mr_48`** | `512 × 512 × 48` | `48.0 MB` | `31.82` | `0.33` / `2.48` / `7.01` | `1.82` / `2.30` / `3.31` | `0.003` / `0.025` |
| **`coronal_mr_24`** | `256 × 256 × 24` | `6.0 MB` | `9.73` | `0.09` / `0.82` / `0.86` | `0.29` / `1.33` / `1.59` | `0.002` / `0.032` |
| **`large_ct_267`** | `512 × 512 × 267` | `267.0 MB` | `145.17` *(132.2ms CPU)* | **`1.47` / `1.83` / `16.92`** | **`2.57` / `8.82` / `9.07`** | `0.007` / `0.910` |
| **`phantom_dup_70`** | Rejected (`step = 0 mm`) | `0 MB` | Rejected safely | N/A | N/A | N/A |

---

## 5. Bottleneck Analysis

1. **Before Phase 8 Fix (`large_ct_267`):** `MAX_MPR_VOLUME_BYTES = 256 MB` was the primary functional bottleneck for real clinical CT MPR above 256 slices; resolved cleanly in `0067c59` (`512 MB` cap -> `145.17 ms` build).
2. **Main Remaining Scalability Bottleneck — IPC Audience Sync Base64 Serialization (`180 MB` ceiling):** When a `BrowserWindow` Audience display is active (`App.tsx:956`, `dicomPixelPipeline.ts:324`), `exportDocumentRawBuffers` base64-encodes up to `180 MB` of raw DICOM files across Electron IPC and `AudienceView.tsx` re-parses them synchronously. On multi-hundred-slice CT studies, initial Audience sync will exhibit a noticeable IPC serialization pause (tested at <= 250 MB IPC cap).
3. **Worst-Case MPR Plane Spike (`16.92 ms` on `large_ct_267`):** First Coronal/Sagittal strided cut on `267` slices touches cold pages across `267 MB` (`max = 16.92 ms` once, dropping immediately to **`1.47 ms` p50** and **`1.83 ms` p95**). Within interactive thresholds without needing unsafe approximation.
