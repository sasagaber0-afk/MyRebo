# SlideFlow Studio — Clinical DICOM & MPR Reliability Audit

- **Repository:** `/Users/tst/Downloads/SlideflowStudio`
- **Product Version:** `2.1.0`
- **Baseline Branch & Commit (Preserved Untouched):** `feat/windows-migration` @ `fb03dacd1a3a219b62e34695d17334a15507ed70`
- **Remediation Branch:** `fix/clinical-dicom-reliability`
- **Code & Test Commits Audited:** `f65450b`, `81fe6ad`, `6e21859`, `62c302d`
- **External Dependencies Added:** `0` (`package.json` and `package-lock.json` unchanged relative to `fb03dac`)

> **Disclaimer:** This audit covers engineering reliability hardening only. It does **not** constitute clinical validation, diagnostic readiness, or medical-device regulatory certification.

---

## 1. Baseline File SHA-256 Checksums (`feat/windows-migration` @ `fb03dac`)

| Baseline SHA-256 | File |
| --- | --- |
| `e9b544fd4a723cd1c86a9bbc3f756432d451798409fd922964b9508a1e6a2206` | `src/engine/dicom/dicomParser.ts` |
| `c02631928fcf4ce41d28f63adf5a08ff0294d0b148de3d3c43230d9b06ea2232` | `src/engine/dicom/dicomPixelPipeline.ts` |
| `51a43c7c07b0cbb38edf2f6432a10ab90acb5ffe284d042b79d5e8c8acbba155` | `src/engine/dicom/dicomSeries.ts` |
| `2fc00038c338c309ef8725fdd2336e0e485a13161405d7b5dbda9a09bd5d5e90` | `src/engine/dicom/mprVolume.ts` |
| `19666b1a5e6eeabb0ea3a022a7d02eed38ac49d4b0ef4858a2cb2981e1189711` | `src/shared/clinicalTools.ts` |
| `5645694c9fe3d07ee44c8b2da6f9d8f10e26a5330e05965a38212d6f016a3291` | `src/shared/dicomModel.ts` |
| `d022709a453c3c5b2d6272343ebab814e9660264b95475ff3a15a2b7a50f6caf` | `src/shared/dicomDir.ts` |

---

## 2. Original Findings (`A–G`) — Verdicts, Root Causes & Remediations

### Finding A — MPR Orientation Consistency
- **Verdict:** **Confirmed Defect**
- **Root Cause:** `src/engine/dicom/mprVolume.ts` previously allowed `Math.abs(...)` dot-product checks on row/column cosines, omitted vector norm and orthogonality checks, and lacked general handling/rejection across opposite row/column directions and oblique planes.
- **Fix Implemented (`81fe6ad`, `62c302d`):**
  - Enforced vector unit norms and mutual orthogonality within `MPR_GEOMETRY_TOLERANCES.ORTHOGONALITY_TOLERANCE = 1e-3`.
  - Replaced unsigned comparisons with signed dot products (`MIN_SIGNED_PARALLEL_DOT = 0.999`) for both row (`r`) and column (`c`) cosines across every slice so opposite row/column directions (`[-1,0,0,...]`, `[...,0,-1,0]`) within a series are rejected cleanly, while uniform flips across an entire acquisition propagate consistently into `getPlaneAxisSpec`, `extractMprPlaneRgba`, `mapPlaneClickToCursor`, and `stepMprCursorAlongPlane`.
  - Set `MPR_GEOMETRY_TOLERANCES.MIN_AXIS_ALIGNED_COMPONENT = 0.996` (~5.1° maximum angulation) so angulated oblique stacks are explicitly rejected rather than reconstructed onto a sheared orthogonal grid.
- **Files:** `src/engine/dicom/mprVolume.ts`, `src/renderer/components/MprViewer.tsx`.

### Finding B — MPR Spacing & Irregular Slice Geometry
- **Verdict:** **Confirmed Defect**
- **Root Cause:** Volume construction fell back to nominal `SliceThickness` / `1.0 mm` when inter-slice geometry was absent, did not reject duplicate/non-monotonic slices, missed missing-slice gaps or lateral gantry shear, and had comparator edge cases in slice sorting.
- **Fix Implemented (`81fe6ad`, `62c302d`):**
  - Eliminated silent `SliceThickness` / `1.0 mm` spacing substitution in `validateSeriesForMpr` and `buildMprVolumeFromSlices`.
  - Required per-slice `ImageOrientationPatient`, `ImagePositionPatient`, and consistent `PixelSpacing` across all slices.
  - Enforced minimum inter-slice step (`MIN_SLICE_STEP_MM = 1e-3`), uniform spacing regularity checks, monotonic stack ordering, and lateral shear rejection (gantry tilt).
  - Updated `sortDicomSlicesInPatientSpace` in `src/engine/dicom/dicomSeries.ts` with majority-voting `resolveSeriesReferenceNormal`, strict partitioning of IPP-present slices ahead of IPP-absent slices, and grouping by `sopInstanceUid` / `fileName` before `frameIndex`.
- **Files:** `src/engine/dicom/mprVolume.ts`, `src/engine/dicom/dicomSeries.ts`.

### Finding C — Pixel Value Representation & Modality Semantics
- **Verdict:** **Confirmed Defect**
- **Root Cause:**
  1. `DicomMprVolume` stored voxel values in `Int16Array`, silently clipping unsigned 16-bit values above `32767`, fractional `RescaleSlope` values, and large rescaled intensities.
  2. Non-CT modalities (such as `MR`) could be labeled `'HU'` in ROI/cursor/MPR readouts.
  3. 8-bit signed pixel representation (`PixelRepresentation = 1`, `BitsAllocated = 8`) lacked `Int8Array` decoding.
  4. In `2D` LUT rendering (`dicomPixelPipeline.ts`), window widths were clamped to `Math.max(1, ...)` and both 2D/MPR divided by `(ww - 1)` for `1 < ww < 2`, breaking narrow/fractional quantitative windows (such as MR ADC maps).
- **Fix Implemented (`f65450b`, `81fe6ad`, `62c302d`):**
  - Upgraded `DicomMprVolume.voxels` to `Float32Array`.
  - Added `resolveDicomValueUnit(meta)` in `src/shared/dicomModel.ts` returning `{ unit, isHounsfield }` (`CT` -> `'HU'` / `true`, `MR` -> `'SI'` / `false`, empty modality -> `'OT'` with `'val'` unless rescaled/specified otherwise) and wired it through `computeDicomRoiStats` (`src/shared/clinicalTools.ts`), `sampleDicomIntensityAt` / `samplePixelValueAt` (`src/engine/dicom/dicomPixelPipeline.ts`), and `buildMprVolumeFromSlices` / `sampleMprCursorValue` (`src/engine/dicom/mprVolume.ts`).
  - Added `Int8Array` decoding for uncompressed and RLE 8-bit signed pixels in `src/engine/dicom/dicomParser.ts`.
  - Unified 2D and 3D VOI LUT computation via exported `computeDicomVoiLutParams` (`LINEAR_EXACT` for `0 < ww < 2`, binary threshold only when `ww === 1 && isHounsfield`, standard `LINEAR` for `ww >= 2`) and preserved unrounded fractional `effectiveWw`/`effectiveWc` on Invert in `src/renderer/components/DicomToolbarStrip.tsx`.
- **Files:** `src/shared/dicomModel.ts`, `src/shared/clinicalTools.ts`, `src/engine/dicom/dicomParser.ts`, `src/engine/dicom/dicomPixelPipeline.ts`, `src/engine/dicom/mprVolume.ts`, `src/renderer/components/MprViewer.tsx`, `src/renderer/components/DicomToolbarStrip.tsx`.

### Finding D — Enhanced Multi-Frame Functional Groups Geometry
- **Verdict:** **Confirmed Defect**
- **Root Cause:** Enhanced multi-frame objects (`NumberOfFrames > 1`) inherited shared top-level geometry (or placeholder coordinates) across all frames without extracting `SharedFunctionalGroupsSequence (5200,9229)` and `PerFrameFunctionalGroupsSequence (5200,9230)`.
- **Fix Implemented (`f65450b`, `62c302d`):**
  - Parsed `5200,9229` and `5200,9230` items in `parseDicomPart10` (`src/engine/dicom/dicomParser.ts`), including single-frame `[0]` functional groups (`perFrameItems?.[0]`), nested `PlanePositionSequence`, `PlaneOrientationSequence`, `PixelMeasuresSequence`, `PixelValueTransformationSequence`, and `FrameVOILUTSequence` (with parenthesized `??` vs `!== undefined` precedence so `defaultWindowCenter = 0` is preserved).
  - Stripped top-level placeholder `imagePositionPatient` on multi-frame instances lacking per-frame geometry and tracked `DicomSliceMeta.multiFrameGeometryStatus` (`'per-frame'`, `'missing-per-frame'`, `'malformed-functional-groups'`).
  - Rejected multi-frame stacks with `'missing-per-frame'` or `'malformed-functional-groups'` from 3D MPR volume construction.
- **Files:** `src/shared/dicomModel.ts`, `src/engine/dicom/dicomParser.ts`, `src/engine/dicom/mprVolume.ts`.

### Finding E — Encapsulated Pixel Data & Frame Grouping
- **Verdict:** **Confirmed Defect**
- **Root Cause:** Multi-fragment encapsulated pixel streams fell back to splitting concatenated fragment bytes into equal-sized chunks when Basic Offset Table (BOT) entries were absent or fragment counts differed from `NumberOfFrames`.
- **Fix Implemented (`f65450b`, `62c302d`):**
  - Implemented explicit frame assembly in `resolveEncapsulatedFrames` using valid Basic Offset Table offsets relative to the first fragment item tag and Extended Offset Table `(7FE0,0001)` (capped at `DICOM_LIMITS.MAX_FRAMES` before array allocation).
  - Eliminated equal-byte guessing on empty BOT: allows single-frame fragment concatenation, 1:1 `fragments.length === numFrames`, JPEG Baseline SOI/EOI frame boundary detection with optional `0x00` odd-length pad, and fails closed (`unsupportedCodecReason`) when multi-fragment empty-BOT RLE or compressed boundaries are ambiguous.
  - Enforced `enc.malformedReason` checks including rejecting non-zero length on Sequence Delimitation Item `(FFFE,E0DD)` and truncated fragments.
- **Files:** `src/engine/dicom/dicomParser.ts`.

### Finding F — Malformed Input & Resource Exhaustion
- **Verdict:** **Confirmed Defect**
- **Root Cause:** Parser and RLE/MPR allocation paths lacked overflow-safe dimension multiplication, bounded element/fragment/EOT caps, truncation checks, and `SamplesPerPixel = 3` bit-depth validation.
- **Fix Implemented (`f65450b`, `81fe6ad`, `62c302d`):**
  - Added documented `DICOM_LIMITS`, division-based `safeMultiply`, sequence depth (`8`), sequence item (`16384`), fragment (`65536`), and `256 MB` byte caps plus `MAX_MPR_VOLUME_BYTES`.
  - Validated `Rows`, `Columns`, `NumberOfFrames` (supporting valid IS `+` prefix `/^\+?\d+$/`), `BitsAllocated` (`8`/`16`), `BitsStored`, `HighBit`, `SamplesPerPixel` (`1`/`3`, explicitly rejecting `samplesPerPixel === 3 && bitsAllocated !== 8`), RLE segment offsets/lengths, `highBit` right-shifting in `decodeDicomRleFrame`, truncated uncompressed/encapsulated streams, and empty DS components in `readNumberArray`.
- **Files:** `src/engine/dicom/dicomParser.ts`, `src/engine/dicom/mprVolume.ts`.

### Finding G — Unknown Transfer Syntax
- **Verdict:** **Confirmed Defect**
- **Root Cause:** Unrecognized Transfer Syntax UIDs silently fell back to Explicit VR Little Endian interpretation, potentially decoding compressed or foreign streams as corrupt pixels, and `scrubDicomMetadataBytes` could pass short unreadable tails or throw uncaught in the clinical export hook.
- **Fix Implemented (`f65450b`, `62c302d`):**
  - Added strict `describeTransferSyntax` whitelist: unknown, empty, Deflated Explicit VR LE, JPEG Extended (`1.2.840.10008.1.2.4.51`), JPEG 2000, and JPEG-LS return `supported: false` / structured `unsupportedCodecReason` rather than guessing Explicit VR LE.
  - Added end-of-loop `!metaSwitched` validation in `parseDatasetRange` and `scrubDicomMetadataBytes` for short unreadable Group `0002` tails.
  - Wrapped `scrubDicomMetadataBytes(raw)` in `try/catch` inside `handleExportAnonymizedDicom` (`src/renderer/hooks/useDicomClinicalState.ts`) to surface an actionable user toast instead of an unhandled promise rejection.
- **Files:** `src/engine/dicom/dicomParser.ts`, `src/renderer/hooks/useDicomClinicalState.ts`.

---

## 3. Phase 5 Independent Audit & Re-Audit Record

1. **Initial Independent Audit (`fb03dac..6e21859`):**
   - Executed by read-only subagent `Independent DICOM & MPR Auditor` (`3e44d9fc-6b58-4fcb-9f20-9cf9f763f02a`).
   - Reported **`0` Critical**, **`3` High (`H1–H3`)**, **`5` Medium (`M1–M5`)**, and **`6` Low (`L1–L6`)**:
     - `H1`: Fractional `windowWidth` clamping (`Math.max(1, ...)`) + `1/(ww-1)` singularity + `DicomToolbarStrip` Invert rounding.
     - `H2`: `??` vs `!== undefined` operator precedence dropping `defaultWindowCenter = 0` in Functional Groups.
     - `H3`: `MIN_AXIS_ALIGNED_COMPONENT = 0.9` permitting up to 25.8° oblique stacks in orthogonal MPR.
     - `M1`: `sortDicomSlicesInPatientSpace` non-transitive mixed-IPP comparator, multi-frame interleaving, and first-slice normal bias.
     - `M2`: Unhandled promise rejection in `handleExportAnonymizedDicom` when `scrubDicomMetadataBytes` throws.
     - `M3`: Single-frame Enhanced DICOM (`numFrames === 1`) ignoring `PerFrameFunctionalGroupsSequence[0]`.
     - `M4`: Silent corruption of 16-bit 3-channel RGB and missing `highBit` right-shift in `decodeDicomRleFrame`.
     - `M5`: Dead validation on non-zero `(FFFE,E0DD)` Sequence Delimitation Item length (`enc.malformedReason`).
     - `L1–L6`: Short Group `0002` TS tails (`L1`), empty `""` DS segments (`L2`), EOT pre-allocation before `MAX_FRAMES` check (`L3`), empty modality/`RescaleType="US"`/IS `+` prefix (`L4`), `0.05 mm` spacing tolerance floor (`L5`), Windows `\` path split & `findNearestSlideByPatientZ` (`L6`).
2. **Remediation & Re-Audit (`6e21859..62c302d`):**
   - Commit `62c302d` resolved **`H1–H3`**, **`M1–M5`**, **`L1–L3`**, **`L4`** (modality default `'OT'` + IS `+` prefix), and **`L6`** (`useDicomClinicalState.ts` `/[/\\]/` filename split).
   - Follow-up `send_message` to subagent `3e44d9fc-6b58-4fcb-9f20-9cf9f763f02a` failed at runtime with `RESOURCE_EXHAUSTED (code 429)` (quota limit reached).
   - Every diff hunk of `6e21859..62c302d` across `src/` and `tests/` was therefore audited line-by-line in read-only Plan Mode and verified with `npm run typecheck` (`0` errors) and `npm test` (`26/26` files, `204/204` tests passing): **`0` Critical / `0` High remaining**.

---

## 4. Remaining Limitations & Deferred Low Items

1. **Zero-Dependency Codec Boundaries (`src/engine/dicom/dicomParser.ts`):**
   - Supported pixel codecs are Uncompressed (Implicit VR LE, Explicit VR LE, Explicit VR BE), RLE Lossless (`PS3.5 Annex G`), and 8-bit Baseline JPEG (via browser `Blob`/`createImageBitmap`).
   - JPEG 2000, JPEG-LS, Lossless JPEG, JPEG Extended (12-bit), Deflated Explicit VR LE, and 16-bit 3-channel RGB intentionally fail closed with explicit errors rather than producing corrupt output.
2. **Orthogonal-Only MPR (`src/engine/dicom/mprVolume.ts`):**
   - Stacks angulated more than ~5.1° from patient LPS axes (`MIN_AXIS_ALIGNED_COMPONENT = 0.996`) are rejected cleanly with `2D` fallback instead of implementing oblique tri-linear reslicing.
3. **Deferred Low Items (Documented for Future Work):**
   - **`L4` (`src/shared/dicomModel.ts`):** DICOM standard `RescaleType = "US"` ("Unspecified", PS3.3 C.11.1.1.2) still renders as literal `"US"` instead of normalizing to `'HU'`/`'val'`.
   - **`L5` (`src/engine/dicom/mprVolume.ts`):** `SPACING_ABS_FLOOR_MM = 0.05` can mask a missing slice only in ultra-thin (`<= 0.05 mm` slice interval) micro-CT/CBCT volumes.
   - **`L6` (`src/shared/clinicalTools.ts`):** `findNearestSlideByPatientZ` for Cross-Doc Z-Lock computes per-slide normals independently (and defaults to `ipp[2]`), which is accurate within co-oriented series but can mismatch across opposite-normal or orthogonal series.
