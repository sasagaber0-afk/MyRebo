# SlideFlow Studio — Known Issues & Limitations

- **Branch:** `qa/full-product-dicom-performance-qualification`
- **Evaluated Code Commit:** `0067c59`

---

## 1. Deliberate Architectural & Design Boundaries (Fail-Closed)

1. **Zero-Dependency DICOM Codec Scope:**
   - **Supported Offline Codecs:** Uncompressed Implicit VR LE (`1.2.840.10008.1.2`), Explicit VR LE (`1.2.840.10008.1.2.1`), Explicit VR BE (`1.2.840.10008.1.2.2`), RLE Lossless (`1.2.840.10008.1.2.5`, 8-bit 1/3-ch & 16-bit 1-ch), and 8-bit Baseline JPEG (`1.2.840.10008.1.2.4.50` via Chromium `createImageBitmap`).
   - **Rejected by Design (`15 / 15` corpus files verified):** JPEG 2000 (`.90`, `.91`), JPEG-LS (`.80`, `.81`), Lossless JPEG (`.57`, `.70`), JPEG Extended 12-bit (`.51`), Deflated Explicit VR LE (`.1.99`), 16-bit 3-channel RGB, and unrecognized UIDs fail closed with explicit user-visible codec notices rather than decoding corrupt imagery.
2. **Orthogonal-Only 3D MPR (`<= ~5.1°` Angulation):**
   - `MPR_GEOMETRY_TOLERANCES.MIN_AXIS_ALIGNED_COMPONENT = 0.996` restricts 3D MPR to near-orthogonal Axial, Coronal, and Sagittal stacks.
   - Angulated oblique scans (e.g., 20° AC-PC brain MRI), irregular slice gaps, duplicate positions (e.g., `tcia_rider_phantom_mri_70` MultiFlip T1 sharing positions), and tilted CT gantries are rejected cleanly back to 2D slice viewing instead of rendering sheared/misaligned crosshairs.

---

## 2. Known Resource, Conformance & Workflow Limitations

1. **`DicomSliceStore` 256 MB Decoded Pixel Cache Eviction (`src/engine/dicom/dicomPixelPipeline.ts`):**
   - `MAX_MPR_VOLUME_BYTES` now permits `512 MiB` Float32 3D volumes (`267`-slice `512×512` TCIA CT verified in `145.17 ms`), whereas `DicomSliceStore.maxBytes` remains `256 MB` (`~512` `512×512` 16-bit decoded frames).
   - Studies exceeding `256 MB` of decoded single-slice buffers (~513+ `512×512` slices) will evict the oldest slices from `DicomSliceStore`; `getSlice()` returns `null` rather than lazily re-parsing from `rawFiles`.
2. **Audience Window DICOM Sync Serialization (`180 MB` IPC Cap):**
   - When opening an external Audience window on large DICOM studies, `App.tsx` serializes up to `180 MB` of raw DICOM buffers to base64 over Electron IPC and `AudienceView.tsx` re-parses synchronously. Studies above `180 MB` raw disk size truncate remote slice buffers at `180 MB`.
3. **Cross-Series Z-Lock (`src/shared/clinicalTools.ts` `findNearestSlideByPatientZ`):**
   - Verified within `1.76 mm` across overlapping co-oriented patient `STS_010` CT and MR studies.
   - Computes each slide's normal vector independently; mixed opposite-normal or orthogonal Split-Compare pairings may not align identically without a shared series reference normal.
4. **Upstream Malformed Conformance Fixtures (`3` files in `gdcm_data_sample` / `uavila`):**
   - `gdcm_data_sample/DICOMDIR`: ASN.1 BER PKCS#7 encrypted `envelopedData` (`30 80 ...`) test sample (not a plaintext Part-10 `DICOMDIR`), returns `0` entries safely.
   - `gdcm_data_sample/IM-0001-0066.dcm`: Contains malformed proprietary trailer bytes past `(7FE0,0010)` PixelData causing safe truncation error (`Declared 1711302656 bytes exceeds remaining 8829`).
   - `gdcm_data_sample/ExplicitVRforPublicElementsImplicitVRforShadowElements.dcm`: Mixes Implicit VR inside private shadow tags in an Explicit VR LE stream (`pydicom` aborts early before offset `3990`; SlideFlow parses `RescaleSlope = 1.411233`).
   - `uavila_dicom_test_files/files/gdcm-CT-MONO2-8-abdo.dcm`: Nonstandard 3-component `PixelSpacing = "0.2\\0\\0.2"`; `getEffectivePixelSpacing` safely returns `null` rather than dividing by `0`.
5. **Legacy `.ppt` Fidelity (`DOC-02`):**
   - Binary OLE `.ppt` extracts text/slide outlines with warnings, not full Office vector shapes/animations.
6. **Unverified Windows & Physical Hardware Scope:**
   - Windows `package:win:dir`, NSIS installer, Explorer file associations (`SYS-03`), live GitHub Releases OTA installation (`SYS-04`), and physical multi-touch/stylus Smart Board panels (`SB-01`, `SB-02`) were not runnable on this macOS `arm64` host without external hardware/runners.
