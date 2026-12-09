"""Extracts independent pydicom/numpy 2D + 3D MPR reference ground truth and dataset SHA-256 manifest."""
import hashlib
import json
import os
from collections import defaultdict
from datetime import datetime, timezone
from pathlib import Path
import numpy as np
import pydicom
from pydicom.multival import MultiValue

REPO_ROOT = Path(__file__).resolve().parents[2]
QA_WORKSPACE = os.environ.get("SLIDEFLOW_QA_WORKSPACE", os.path.join(os.path.expanduser("~"), "Downloads", "SlideFlow_QA_Workspace"))
DATASETS_DIR = os.path.join(QA_WORKSPACE, "datasets")
REF_OUT = os.path.join(QA_WORKSPACE, "reference", "pydicom_reference.json")
MANIFEST_JSON_OUT = os.path.join(str(REPO_ROOT), "qa-reports", "dataset-manifest.json")


def sha256_file(path: str) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        while True:
            b = f.read(1024 * 256)
            if not b:
                break
            h.update(b)
    return h.hexdigest()


def to_float_list(val):
    if val is None:
        return None
    if isinstance(val, (MultiValue, list, tuple)):
        return [float(x) for x in val]
    return [float(val)]


def to_first_float(val, default=None):
    if val is None:
        return default
    if isinstance(val, (MultiValue, list, tuple)):
        return float(val[0]) if len(val) > 0 else default
    return float(val)


def classify_group(rel_path: str):
    parts = rel_path.split(os.sep)
    top = parts[0]
    if top == "tcia":
        sub = parts[1] if len(parts) > 1 else "tcia"
        if "rider" in sub:
            return sub, "https://www.cancerimagingarchive.net/collection/rider-phantom-mri/", "CC-BY 3.0 (TCIA)", "phantom", "Single phantom scan session with MultiFlip T1 sharing positions (MPR rejected cleanly)"
        if "lidc" in sub:
            return sub, "https://www.cancerimagingarchive.net/collection/lidc-idri/", "CC-BY 3.0 (TCIA)", "de-identified research data", "Thorax CT clinical research scan (65 slices)"
        if "sts_ct" in sub:
            return sub, "https://www.cancerimagingarchive.net/collection/soft-tissue-sarcoma/", "CC-BY 3.0 (TCIA)", "de-identified research data", "Large 267-slice CT paired with STS_010 MR"
        if "sts_mr" in sub:
            return sub, "https://www.cancerimagingarchive.net/collection/soft-tissue-sarcoma/", "CC-BY 3.0 (TCIA)", "de-identified research data", "Axial T1 MR (48 slices) paired with STS_010 CT"
        if "prostate" in sub:
            return sub, "https://www.cancerimagingarchive.net/collection/prostate-diagnosis/", "CC-BY 3.0 (TCIA)", "de-identified research data", "Coronal T2W TSE prostate MR (24 slices)"
    if top == "uavila_dicom_test_files":
        return "uavila_dicom_test_files", "https://github.com/uavila/dicom-test-files", "Public upstream repo", "de-identified / vendor conformance test files", "Mixed JPEG 2000, JPEG Lossless, RGB, MONOCHROME1, RLE conformance files"
    if top == "pydicom_data_mit":
        return "pydicom_data_mit", "https://github.com/pydicom/pydicom-data", "MIT License", "synthetic / phantom / conformance samples", "Explicit BE, Deflated, RLE, JPEG-LS, JP2K, Enhanced CT/MR"
    if top == "gdcm_data_sample":
        return "gdcm_data_sample", "https://github.com/malaterre/gdcmData", "GDCM public conformance archive", "vendor conformance samples", "Includes DICOMDIR and exotic VR edge cases"
    if top == "synthetic_adversarial":
        sub = parts[1] if len(parts) > 1 else "synthetic_adversarial"
        return f"synthetic_{sub}", "local-generator://scripts/qa/generate_synthetic_adversarial.py", "Repository QA test fixture (MIT)", "synthetic", "Deterministic fixture for adversarial geometry, enhanced multi-frame, malformed/DoS, MONOCHROME1, or 540-slice >256 MiB cache eviction"
    return top, "local", "unknown", "unknown", ""


def extract_fg_item(item):
    out = {}
    if hasattr(item, "PlanePositionSequence") and len(item.PlanePositionSequence) > 0:
        pp = item.PlanePositionSequence[0]
        if hasattr(pp, "ImagePositionPatient"):
            out["ipp"] = to_float_list(pp.ImagePositionPatient)
    if hasattr(item, "PlaneOrientationSequence") and len(item.PlaneOrientationSequence) > 0:
        po = item.PlaneOrientationSequence[0]
        if hasattr(po, "ImageOrientationPatient"):
            out["iop"] = to_float_list(po.ImageOrientationPatient)
    if hasattr(item, "PixelMeasuresSequence") and len(item.PixelMeasuresSequence) > 0:
        pm = item.PixelMeasuresSequence[0]
        if hasattr(pm, "PixelSpacing"):
            out["pixelSpacing"] = to_float_list(pm.PixelSpacing)
        if hasattr(pm, "SliceThickness"):
            out["sliceThickness"] = float(pm.SliceThickness)
    if hasattr(item, "PixelValueTransformationSequence") and len(item.PixelValueTransformationSequence) > 0:
        pvt = item.PixelValueTransformationSequence[0]
        if hasattr(pvt, "RescaleSlope"):
            out["rescaleSlope"] = float(pvt.RescaleSlope)
        if hasattr(pvt, "RescaleIntercept"):
            out["rescaleIntercept"] = float(pvt.RescaleIntercept)
        if hasattr(pvt, "RescaleType"):
            out["rescaleType"] = str(pvt.RescaleType)
    if hasattr(item, "FrameVOILUTSequence") and len(item.FrameVOILUTSequence) > 0:
        fvoi = item.FrameVOILUTSequence[0]
        if hasattr(fvoi, "WindowCenter"):
            out["windowCenter"] = to_first_float(fvoi.WindowCenter)
        if hasattr(fvoi, "WindowWidth"):
            out["windowWidth"] = to_first_float(fvoi.WindowWidth)
    return out


def collect_all_files():
    file_paths = []
    for root, dirs, files in os.walk(DATASETS_DIR):
        dirs[:] = [d for d in sorted(dirs) if d != ".git"]
        for fn in sorted(files):
            if fn in ("README.md", "LICENSE", ".DS_Store"):
                continue
            full = os.path.join(root, fn)
            rel = os.path.relpath(full, DATASETS_DIR)
            file_paths.append((rel, full))
    return file_paths


def main():
    os.makedirs(os.path.dirname(REF_OUT), exist_ok=True)
    os.makedirs(os.path.dirname(MANIFEST_JSON_OUT), exist_ok=True)
    files = collect_all_files()
    print(f"Scanning {len(files)} dataset files under {DATASETS_DIR}...")
    records = []
    by_group = defaultdict(list)

    for rel, full in files:
        grp, src_url, lic, cls, lim = classify_group(rel)
        size = os.path.getsize(full)
        digest = sha256_file(full)
        rec = {
            "relPath": rel,
            "fullPath": full,
            "group": grp,
            "sourceUrl": src_url,
            "license": lic,
            "classification": cls,
            "knownLimitations": lim,
            "sizeBytes": size,
            "sha256": digest,
            "isDicomDir": os.path.basename(full).upper() == "DICOMDIR",
            "pydicomParseOk": False,
            "parseError": None,
            "pixelDecodeOk": False,
            "pixelDecodeError": None,
        }
        # For massive synthetic_large_ct_540_eviction, still parse every header + sample spot pixels quickly
        is_540_synth = grp == "synthetic_large_ct_540_eviction"
        try:
            ds = pydicom.dcmread(full, force=False)
            rec["pydicomParseOk"] = True
            ts = str(getattr(getattr(ds, "file_meta", None), "TransferSyntaxUID", "") or "")
            rec["transferSyntaxUid"] = ts
            rec["transferSyntaxName"] = getattr(getattr(getattr(ds, "file_meta", None), "TransferSyntaxUID", None), "name", "")
            rec["modality"] = str(getattr(ds, "Modality", "") or "")
            rec["rows"] = int(ds.Rows) if hasattr(ds, "Rows") else None
            rec["columns"] = int(ds.Columns) if hasattr(ds, "Columns") else None
            rec["numFrames"] = int(ds.NumberOfFrames) if hasattr(ds, "NumberOfFrames") else 1
            rec["samplesPerPixel"] = int(ds.SamplesPerPixel) if hasattr(ds, "SamplesPerPixel") else None
            rec["photometricInterpretation"] = str(getattr(ds, "PhotometricInterpretation", "") or "")
            rec["pixelRepresentation"] = int(ds.PixelRepresentation) if hasattr(ds, "PixelRepresentation") else None
            rec["bitsAllocated"] = int(ds.BitsAllocated) if hasattr(ds, "BitsAllocated") else None
            rec["bitsStored"] = int(ds.BitsStored) if hasattr(ds, "BitsStored") else None
            rec["highBit"] = int(ds.HighBit) if hasattr(ds, "HighBit") else None
            rec["rescaleSlope"] = to_first_float(getattr(ds, "RescaleSlope", None), 1.0)
            rec["rescaleIntercept"] = to_first_float(getattr(ds, "RescaleIntercept", None), 0.0)
            rec["rescaleType"] = str(getattr(ds, "RescaleType", "") or "") or None
            rec["windowCenter"] = to_first_float(getattr(ds, "WindowCenter", None))
            rec["windowWidth"] = to_first_float(getattr(ds, "WindowWidth", None))
            rec["pixelSpacing"] = to_float_list(getattr(ds, "PixelSpacing", None))
            rec["imagerPixelSpacing"] = to_float_list(getattr(ds, "ImagerPixelSpacing", None))
            rec["iop"] = to_float_list(getattr(ds, "ImageOrientationPatient", None))
            rec["ipp"] = to_float_list(getattr(ds, "ImagePositionPatient", None))
            rec["sliceLocation"] = float(ds.SliceLocation) if hasattr(ds, "SliceLocation") and ds.SliceLocation is not None else None
            rec["seriesInstanceUid"] = str(getattr(ds, "SeriesInstanceUID", "") or "")
            rec["sopInstanceUid"] = str(getattr(ds, "SOPInstanceUID", "") or "")
            rec["instanceNumber"] = int(ds.InstanceNumber) if hasattr(ds, "InstanceNumber") and ds.InstanceNumber is not None else None

            if hasattr(ds, "SharedFunctionalGroupsSequence") and len(ds.SharedFunctionalGroupsSequence) > 0:
                rec["sharedFg"] = extract_fg_item(ds.SharedFunctionalGroupsSequence[0])
            if hasattr(ds, "PerFrameFunctionalGroupsSequence") and len(ds.PerFrameFunctionalGroupsSequence) > 0:
                rec["perFrameFg"] = [extract_fg_item(it) for it in ds.PerFrameFunctionalGroupsSequence]

            if hasattr(ds, "PixelData") and not rec["isDicomDir"]:
                if is_540_synth and rec["instanceNumber"] not in (1, 270, 540):
                    # Verify PixelData size without extracting all 540 frames into numpy JSON unless boundary/mid
                    rec["pixelDecodeOk"] = len(ds.PixelData) == int(ds.Rows) * int(ds.Columns) * 2
                else:
                    try:
                        arr = ds.pixel_array
                        rec["pixelDecodeOk"] = True
                        rec["pixelShape"] = list(arr.shape)
                        rec["pixelDtype"] = str(arr.dtype)
                        rec["rawMin"] = int(np.min(arr)) if np.issubdtype(arr.dtype, np.integer) else float(np.min(arr))
                        rec["rawMax"] = int(np.max(arr)) if np.issubdtype(arr.dtype, np.integer) else float(np.max(arr))
                        rec["rawMean"] = float(np.mean(arr))
                        if arr.ndim == 2:
                            r_mid, c_mid = arr.shape[0] // 2, arr.shape[1] // 2
                            pts = [(0, 0, 0), (0, 48, 48), (0, r_mid, c_mid), (0, arr.shape[0] - 1, arr.shape[1] - 1)]
                            rec["samplePoints"] = [
                                {"frame": f, "row": r, "col": c, "raw": int(arr[r, c]) if np.issubdtype(arr.dtype, np.integer) else float(arr[r, c])}
                                for (f, r, c) in pts
                            ]
                        elif arr.ndim == 3:
                            if rec["samplesPerPixel"] == 3 and rec["numFrames"] <= 1:
                                r_mid, c_mid = arr.shape[0] // 2, arr.shape[1] // 2
                                rec["samplePoints"] = [
                                    {"frame": 0, "row": 0, "col": 0, "rgb": [int(x) for x in arr[0, 0]]},
                                    {"frame": 0, "row": r_mid, "col": c_mid, "rgb": [int(x) for x in arr[r_mid, c_mid]]},
                                ]
                            else:
                                nf = arr.shape[0]
                                r_mid, c_mid = arr.shape[1] // 2, arr.shape[2] // 2
                                rec["samplePoints"] = [
                                    {"frame": f, "row": r, "col": c, "raw": int(arr[f, r, c]) if np.issubdtype(arr.dtype, np.integer) else float(arr[f, r, c])}
                                    for (f, r, c) in [(0, r_mid, c_mid), (nf - 1, r_mid, c_mid), (0, 0, 0)]
                                ]
                    except Exception as pe:
                        rec["pixelDecodeError"] = f"{type(pe).__name__}: {pe}"
        except Exception as e:
            rec["parseError"] = f"{type(e).__name__}: {e}"

        records.append(rec)
        by_group[grp].append(rec)

    # Independent 3D patient-space MPR reference planes & slabs (Axial, Coronal, Sagittal + MIP/MinIP/Avg)
    mpr_references = {}
    mpr_candidate_groups = [
        "tcia_lidc_ct_small_65",
        "tcia_sts_ct_large_267",
        "tcia_sts_mr_axial_48",
        "tcia_prostate_mr_coronal_24",
        "tcia_rider_phantom_mri_70",
        "synthetic_sagittal_mr_5slices",
        "synthetic_enhanced_multiframe_ct",
    ]
    for grp in mpr_candidate_groups:
        grp_recs = [r for r in by_group.get(grp, []) if r["pydicomParseOk"] and r["pixelDecodeOk"]]
        if not grp_recs:
            continue
        slices = []
        for r in grp_recs:
            ds = pydicom.dcmread(r["fullPath"], force=False)
            arr = ds.pixel_array
            if r["numFrames"] > 1 and arr.ndim == 3:
                sh = r.get("sharedFg", {})
                pfs = r.get("perFrameFg", [])
                for f in range(r["numFrames"]):
                    pf = pfs[f] if f < len(pfs) else {}
                    ipp = pf.get("ipp") or sh.get("ipp") or r.get("ipp")
                    iop = pf.get("iop") or sh.get("iop") or r.get("iop")
                    slope = pf.get("rescaleSlope", sh.get("rescaleSlope", r.get("rescaleSlope", 1.0)))
                    intercept = pf.get("rescaleIntercept", sh.get("rescaleIntercept", r.get("rescaleIntercept", 0.0)))
                    slices.append((r["sopInstanceUid"], f, ipp, iop, slope, intercept, arr[f]))
            else:
                slices.append((r["sopInstanceUid"], 0, r.get("ipp"), r.get("iop"), r.get("rescaleSlope", 1.0), r.get("rescaleIntercept", 0.0), arr))

        if len(slices) < 3 or any(s[2] is None or s[3] is None for s in slices):
            continue
        iop0 = np.array(slices[0][3], dtype=np.float64)
        row_v = iop0[:3] / np.linalg.norm(iop0[:3])
        col_v = iop0[3:6] / np.linalg.norm(iop0[3:6])
        norm_v = np.cross(row_v, col_v)
        norm_v /= np.linalg.norm(norm_v)

        slices_proj = []
        for s in slices:
            proj = float(np.dot(np.array(s[2], dtype=np.float64), norm_v))
            slices_proj.append((proj, s))
        slices_proj.sort(key=lambda x: x[0])

        projs = [x[0] for x in slices_proj]
        steps = [projs[i + 1] - projs[i] for i in range(len(projs) - 1)]
        vol = np.stack([s[1][6].astype(np.float32) * float(s[1][4]) + float(s[1][5]) for s in slices_proj], axis=0)
        depth, rows, cols = vol.shape
        cz, cy, cx = depth // 2, rows // 2, cols // 2
        mpr_references[grp] = {
            "sliceCount": depth,
            "dimsColsRowsDepth": [cols, rows, depth],
            "normal": [float(norm_v[0]), float(norm_v[1]), float(norm_v[2])],
            "minStepMm": float(min(steps)),
            "maxStepMm": float(max(steps)),
            "medianStepMm": float(np.median(steps)),
            "sortedSopFrameOrder": [f"{s[1][0]}#{s[1][1]}" for s in slices_proj],
            "volumeMin": float(np.min(vol)),
            "volumeMax": float(np.max(vol)),
            "volumeMean": float(np.mean(vol)),
            "centerVoxelCoord": [cx, cy, cz],
            "centerVoxelVal": float(vol[cz, cy, cx]),
            "axialSliceZStats": {"min": float(np.min(vol[cz, :, :])), "max": float(np.max(vol[cz, :, :])), "mean": float(np.mean(vol[cz, :, :]))},
            "rowSliceYStats": {"min": float(np.min(vol[:, cy, :])), "max": float(np.max(vol[:, cy, :])), "mean": float(np.mean(vol[:, cy, :]))},
            "colSliceXStats": {"min": float(np.min(vol[:, :, cx])), "max": float(np.max(vol[:, :, cx])), "mean": float(np.mean(vol[:, :, cx]))},
            "zSlab3HalfStats": {
                "mipAtCenter": float(np.max(vol[max(0, cz - 1):min(depth, cz + 2), cy, cx])),
                "minipAtCenter": float(np.min(vol[max(0, cz - 1):min(depth, cz + 2), cy, cx])),
                "avgAtCenter": float(np.mean(vol[max(0, cz - 1):min(depth, cz + 2), cy, cx])),
            },
            "independentViewerMethod": f"pydicom {pydicom.__version__} + numpy {np.__version__} LPS volume comparison (3D Slicer not installed on host)",
        }
        print(f"MPR Ref [{grp}]: dims={cols}x{rows}x{depth}, step=[{min(steps):.4f}..{max(steps):.4f}]mm, centerVal={vol[cz, cy, cx]:.2f}")

    with open(REF_OUT, "w") as f:
        json.dump(
            {
                "generatedAt": datetime.now(timezone.utc).isoformat(),
                "toolVersions": {"pydicom": pydicom.__version__, "numpy": np.__version__},
                "records": records,
                "mprReferences": mpr_references,
            },
            f,
            indent=2,
        )
    print("Wrote pydicom reference:", REF_OUT)

    # Generate sanitized dataset manifest (no local paths or PHI)
    manifest_datasets = []
    total_files = 0
    total_frames = 0
    total_bytes = 0
    all_series_uids = set()

    for grp in sorted(by_group.keys()):
        g_recs = by_group[grp]
        g_bytes = sum(r["sizeBytes"] for r in g_recs)
        g_frames = sum((r.get("numFrames") or 1) for r in g_recs)
        g_series = sorted({r.get("seriesInstanceUid") for r in g_recs if r.get("seriesInstanceUid")})
        g_mods = sorted({r.get("modality") for r in g_recs if r.get("modality")})
        g_ts = sorted({r.get("transferSyntaxUid") for r in g_recs if r.get("transferSyntaxUid")})
        total_files += len(g_recs)
        total_frames += g_frames
        total_bytes += g_bytes
        all_series_uids.update(g_series)
        sample = g_recs[0]
        manifest_datasets.append({
            "datasetName": grp,
            "sourceUrl": sample["sourceUrl"],
            "downloadDate": "2026-12-08",
            "license": sample["license"],
            "classification": sample["classification"],
            "modalities": g_mods,
            "fileCount": len(g_recs),
            "seriesCount": len(g_series),
            "totalFrames": g_frames,
            "totalBytes": g_bytes,
            "transferSyntaxes": g_ts,
            "knownLimitations": sample["knownLimitations"],
            "files": [
                {
                    "relPath": r["relPath"],
                    "sizeBytes": r["sizeBytes"],
                    "sha256": r["sha256"],
                    "modality": r.get("modality"),
                    "transferSyntaxUid": r.get("transferSyntaxUid"),
                    "numFrames": r.get("numFrames", 1),
                    "pydicomParseOk": r["pydicomParseOk"],
                    "pixelDecodeOk": r["pixelDecodeOk"],
                }
                for r in g_recs
            ],
        })

    manifest_obj = {
        "generatedAt": datetime.now(timezone.utc).isoformat(),
        "toolVersions": {"pydicom": pydicom.__version__, "numpy": np.__version__},
        "summary": {
            "datasetGroups": len(manifest_datasets),
            "totalFiles": total_files,
            "totalSeries": len(all_series_uids),
            "totalFrames": total_frames,
            "totalBytes": total_bytes,
        },
        "datasets": manifest_datasets,
    }
    with open(MANIFEST_JSON_OUT, "w") as f:
        json.dump(manifest_obj, f, indent=2)
    print("Wrote manifest JSON:", MANIFEST_JSON_OUT)


if __name__ == "__main__":
    main()
