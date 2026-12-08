"""Generates deterministic synthetic DICOM adversarial and >256 MiB scalability fixtures."""
import os
import shutil
import struct
import numpy as np
import pydicom
from pydicom.dataset import Dataset, FileMetaDataset
from pydicom.sequence import Sequence
from pydicom.uid import (
    ExplicitVRLittleEndian,
    ImplicitVRLittleEndian,
    ExplicitVRBigEndian,
    EnhancedCTImageStorage,
    CTImageStorage,
    MRImageStorage,
    generate_uid,
)

QA_WORKSPACE = os.environ.get("SLIDEFLOW_QA_WORKSPACE", os.path.join(os.path.expanduser("~"), "Downloads", "SlideFlow_QA_Workspace"))
OUT_DIR = os.path.join(QA_WORKSPACE, "datasets", "synthetic_adversarial")


def deterministic_uid(seed_str: str) -> str:
    h = 0
    for ch in seed_str:
        h = (h * 131 + ord(ch)) % (10**12)
    return f"1.2.826.0.1.3680043.8.498.777.{h}"


def make_meta(sop_class_uid: str, sop_instance_uid: str, ts_uid: str) -> FileMetaDataset:
    fm = FileMetaDataset()
    fm.MediaStorageSOPClassUID = sop_class_uid
    fm.MediaStorageSOPInstanceUID = sop_instance_uid
    fm.TransferSyntaxUID = ts_uid
    fm.ImplementationClassUID = "1.2.826.0.1.3680043.8.498.1"
    return fm


def build_base_slice(
    series_uid: str,
    inst_num: int,
    ipp: list[float] | None,
    iop: list[float] | None,
    modality: str = "CT",
    rows: int = 32,
    cols: int = 32,
    pixel_spacing: list[float] | None = None,
    pixel_rep: int = 1,
    bits_alloc: int = 16,
    bits_stored: int = 16,
    high_bit: int = 15,
    slope: float = 1.0,
    intercept: float = -1024.0,
    photo: str = "MONOCHROME2",
    ts_uid: str = ExplicitVRLittleEndian,
    pixels: np.ndarray | None = None,
    sop_uid: str | None = None,
    study_uid: str | None = None,
) -> pydicom.FileDataset:
    sop_uid = sop_uid or generate_uid()
    sop_class = CTImageStorage if modality == "CT" else MRImageStorage
    ds = pydicom.FileDataset(None, {}, file_meta=make_meta(sop_class, sop_uid, ts_uid), preamble=b"\0" * 128)
    ds.is_little_endian = ts_uid != ExplicitVRBigEndian
    ds.is_implicit_VR = ts_uid == ImplicitVRLittleEndian
    ds.SOPClassUID = sop_class
    ds.SOPInstanceUID = sop_uid
    ds.StudyInstanceUID = study_uid or generate_uid()
    ds.SeriesInstanceUID = series_uid
    ds.Modality = modality
    ds.InstanceNumber = inst_num
    ds.Rows = rows
    ds.Columns = cols
    ds.SamplesPerPixel = 1
    ds.PhotometricInterpretation = photo
    ds.PixelRepresentation = pixel_rep
    ds.BitsAllocated = bits_alloc
    ds.BitsStored = bits_stored
    ds.HighBit = high_bit
    if pixel_spacing is not None:
        ds.PixelSpacing = pixel_spacing
    if iop is not None:
        ds.ImageOrientationPatient = iop
    if ipp is not None:
        ds.ImagePositionPatient = ipp
    ds.RescaleSlope = slope
    ds.RescaleIntercept = intercept
    if pixels is None:
        dtype = np.int16 if pixel_rep == 1 else np.uint16
        if bits_alloc == 8:
            dtype = np.int8 if pixel_rep == 1 else np.uint8
        arr = np.zeros((rows, cols), dtype=dtype)
        arr[rows // 2, cols // 2] = 100 if pixel_rep == 1 else 45000
        pixels = arr
    ds.PixelData = pixels.tobytes(order="C")
    return ds


def save_series_folder(sub: str, files: list[tuple[str, pydicom.FileDataset]]) -> None:
    d = os.path.join(OUT_DIR, sub)
    os.makedirs(d, exist_ok=True)
    for name, ds in files:
        ds.save_as(os.path.join(d, name), write_like_original=True)


def generate_540_slice_eviction_ct() -> None:
    """
    Deterministic 540-slice 512x512 signed 16-bit CT phantom:
    - Decoded slice size: 540 * 512 * 512 * 2 = 270.00 MiB (> 256 MiB DicomSliceStore LRU limit)
    - Raw file total: > 270 MiB (> 180 MiB legacy Audience IPC cap and > 128 MiB global raw limit)
    - MPR volume size: 540 * 512 * 512 * 4 = 540.00 MiB (> 512 MiB MPR cap -> tests clean 2D fallback)
    """
    target_dir = os.path.join(OUT_DIR, "large_ct_540_eviction")
    existing = [f for f in os.listdir(target_dir) if f.endswith(".dcm")] if os.path.isdir(target_dir) else []
    if len(existing) == 540:
        print("large_ct_540_eviction already present (540 slices)")
        return

    os.makedirs(target_dir, exist_ok=True)
    series_uid = deterministic_uid("large_ct_540_series")
    study_uid = deterministic_uid("large_ct_540_study")

    yy, xx = np.ogrid[:512, :512]
    body_mask = ((yy - 256) ** 2) / (165**2) + ((xx - 256) ** 2) / (210**2) <= 1.0
    spine_mask = ((yy - 320) ** 2 + (xx - 256) ** 2) <= 24**2
    lung_l_mask = ((yy - 235) ** 2) / (70**2) + ((xx - 175) ** 2) / (55**2) <= 1.0
    lung_r_mask = ((yy - 235) ** 2) / (70**2) + ((xx - 337) ** 2) / (55**2) <= 1.0

    base_img = np.full((512, 512), 24, dtype=np.int16)  # raw 24 -> -1000 HU (air)
    base_img[body_mask] = 1064  # +40 HU (soft tissue)
    base_img[lung_l_mask] = 224  # -800 HU (lung parenchyma)
    base_img[lung_r_mask] = 224
    base_img[spine_mask] = 1824  # +800 HU (cortical bone)

    for k in range(540):
        img = base_img.copy()
        # Deterministic slice-unique index marker + moving lesion nodule for visual scrub verification
        lesion_y = 200 + int(60 * np.sin(2 * np.pi * k / 540.0))
        lesion_x = 256 + int(70 * np.cos(2 * np.pi * k / 540.0))
        img[lesion_y - 10 : lesion_y + 10, lesion_x - 10 : lesion_x + 10] = 1424  # +400 HU
        img[32:64, 32:64] = 1024 + k  # exact slice index HU encoding (HU == k)

        sop_uid = f"1.2.826.0.1.3680043.8.498.540.{k + 1}"
        ds = build_base_slice(
            series_uid=series_uid,
            inst_num=k + 1,
            ipp=[-180.0, -180.0, -270.0 + k * 1.0],
            iop=[1.0, 0.0, 0.0, 0.0, 1.0, 0.0],
            modality="CT",
            rows=512,
            cols=512,
            pixel_spacing=[0.703125, 0.703125],
            pixel_rep=1,
            slope=1.0,
            intercept=-1024.0,
            ts_uid=ExplicitVRLittleEndian,
            pixels=img.astype("<i2"),
            sop_uid=sop_uid,
            study_uid=study_uid,
        )
        ds.SeriesDescription = "CT_540_CACHE_EVICTION_PHANTOM"
        ds.StudyDescription = "SlideFlow 540-Slice Eviction & Sync Qualification"
        ds.SliceThickness = 1.0
        ds.WindowCenter = 40.0
        ds.WindowWidth = 400.0
        ds.save_as(os.path.join(target_dir, f"im_{k + 1:04d}.dcm"), write_like_original=True)
    print("Generated 540-slice 512x512 CT phantom under:", target_dir)


def main():
    os.makedirs(OUT_DIR, exist_ok=True)
    # Remove any empty leftover folders
    empty_legacy = os.path.join(OUT_DIR, "sagittal_mr_big_endian")
    if os.path.isdir(empty_legacy) and len(os.listdir(empty_legacy)) == 0:
        shutil.rmtree(empty_legacy)

    # 1. Synthetic valid Enhanced Multi-Frame CT (8 frames, per-frame Functional Groups)
    enf_dir = os.path.join(OUT_DIR, "enhanced_multiframe_ct")
    os.makedirs(enf_dir, exist_ok=True)
    sop_uid = deterministic_uid("enh_ct_sop")
    series_uid = deterministic_uid("enh_ct_series")
    ds = pydicom.FileDataset(
        None,
        {},
        file_meta=make_meta(EnhancedCTImageStorage, sop_uid, ExplicitVRLittleEndian),
        preamble=b"\0" * 128,
    )
    ds.SOPClassUID = EnhancedCTImageStorage
    ds.SOPInstanceUID = sop_uid
    ds.StudyInstanceUID = deterministic_uid("enh_ct_study")
    ds.SeriesInstanceUID = series_uid
    ds.Modality = "CT"
    ds.Rows = 32
    ds.Columns = 32
    ds.NumberOfFrames = 8
    ds.SamplesPerPixel = 1
    ds.PhotometricInterpretation = "MONOCHROME2"
    ds.PixelRepresentation = 1
    ds.BitsAllocated = 16
    ds.BitsStored = 16
    ds.HighBit = 15

    shared = Dataset()
    po = Dataset()
    po.ImageOrientationPatient = [1.0, 0.0, 0.0, 0.0, 1.0, 0.0]
    shared.PlaneOrientationSequence = Sequence([po])
    pm = Dataset()
    pm.PixelSpacing = [0.75, 0.75]
    pm.SliceThickness = 2.0
    shared.PixelMeasuresSequence = Sequence([pm])
    pvt = Dataset()
    pvt.RescaleIntercept = -1024.0
    pvt.RescaleSlope = 1.0
    pvt.RescaleType = "HU"
    shared.PixelValueTransformationSequence = Sequence([pvt])
    ds.SharedFunctionalGroupsSequence = Sequence([shared])

    pf_items = []
    frames = np.zeros((8, 32, 32), dtype=np.int16)
    for k in range(8):
        pf = Dataset()
        pp = Dataset()
        pp.ImagePositionPatient = [-12.0, -12.0, -20.0 + k * 2.0]
        pf.PlanePositionSequence = Sequence([pp])
        fvoi = Dataset()
        fvoi.WindowCenter = 40.0
        fvoi.WindowWidth = 400.0
        pf.FrameVOILUTSequence = Sequence([fvoi])
        pf_items.append(pf)
        frames[k, :, :] = 1024
        frames[k, 16, 16] = 1824
        frames[k, k, k + 2] = 1524 + k * 10
    ds.PerFrameFunctionalGroupsSequence = Sequence(pf_items)
    ds.PixelData = frames.tobytes()
    ds.save_as(os.path.join(enf_dir, "enhanced_ct_8f.dcm"), write_like_original=False)

    # 2. Sagittal MR (5 slices)
    sag_be_series = deterministic_uid("sag_mr_series")
    sag_files = []
    for k in range(5):
        arr = np.full((24, 24), 1000 + k * 200, dtype=np.uint16)
        arr[12, 12] = 45000
        ds_sag = build_base_slice(
            sag_be_series,
            k + 1,
            ipp=[k * 3.0, -10.0, 20.0],
            iop=[0.0, 1.0, 0.0, 0.0, 0.0, -1.0],
            modality="MR",
            rows=24,
            cols=24,
            pixel_spacing=[0.8, 0.8],
            pixel_rep=0,
            slope=1.0,
            intercept=0.0,
            ts_uid=ExplicitVRLittleEndian,
            pixels=arr.astype("<u2"),
            sop_uid=deterministic_uid(f"sag_mr_{k}"),
        )
        sag_files.append((f"sag_mr_{k}.dcm", ds_sag))
    save_series_folder("sagittal_mr_5slices", sag_files)

    # 3. MONOCHROME1 CT single
    m1_dir = os.path.join(OUT_DIR, "monochrome1_single")
    os.makedirs(m1_dir, exist_ok=True)
    m1_arr = np.zeros((16, 16), dtype=np.int16)
    m1_arr[0, 0] = -1000
    m1_arr[8, 8] = 1000
    ds_m1 = build_base_slice(
        deterministic_uid("mono1_series"),
        1,
        ipp=[0.0, 0.0, 0.0],
        iop=[1.0, 0.0, 0.0, 0.0, 1.0, 0.0],
        modality="CT",
        rows=16,
        cols=16,
        pixel_spacing=[1.0, 1.0],
        pixel_rep=1,
        slope=1.0,
        intercept=0.0,
        photo="MONOCHROME1",
        ts_uid=ExplicitVRLittleEndian,
        pixels=m1_arr,
        sop_uid=deterministic_uid("mono1_sop"),
    )
    ds_m1.WindowCenter = 0.0
    ds_m1.WindowWidth = 2000.0
    ds_m1.save_as(os.path.join(m1_dir, "mono1_ct.dcm"), write_like_original=True)

    # 4. Adversarial geometry fixtures
    save_series_folder(
        "adversarial_irregular_spacing",
        [
            (f"slice_{i}.dcm", build_base_slice(deterministic_uid("irreg"), i + 1, [0.0, 0.0, z], [1, 0, 0, 0, 1, 0], pixel_spacing=[1.0, 1.0], sop_uid=deterministic_uid(f"irreg_{i}")))
            for i, z in enumerate([0.0, 2.0, 6.0, 8.0])
        ],
    )
    save_series_folder(
        "adversarial_duplicate_slice",
        [
            (f"slice_{i}.dcm", build_base_slice(deterministic_uid("dup"), i + 1, [0.0, 0.0, z], [1, 0, 0, 0, 1, 0], pixel_spacing=[1.0, 1.0], sop_uid=deterministic_uid(f"dup_{i}")))
            for i, z in enumerate([0.0, 2.0, 2.0, 4.0])
        ],
    )
    save_series_folder(
        "adversarial_missing_geometry",
        [
            (f"slice_{i}.dcm", build_base_slice(deterministic_uid("miss"), i + 1, None if i == 1 else [0.0, 0.0, i * 2.0], [1, 0, 0, 0, 1, 0], pixel_spacing=[1.0, 1.0], sop_uid=deterministic_uid(f"miss_{i}")))
            for i in range(4)
        ],
    )
    c20 = float(np.cos(np.deg2rad(20.0)))
    s20 = float(np.sin(np.deg2rad(20.0)))
    save_series_folder(
        "adversarial_oblique_20deg",
        [
            (f"slice_{i}.dcm", build_base_slice(deterministic_uid("obl"), i + 1, [0.0, -s20 * i * 2.0, c20 * i * 2.0], [1, 0, 0, 0, c20, s20], pixel_spacing=[1.0, 1.0], sop_uid=deterministic_uid(f"obl_{i}")))
            for i in range(4)
        ],
    )

    # 5. Malformed / Truncated / DoS fixtures
    mal_dir = os.path.join(OUT_DIR, "malformed_security")
    os.makedirs(mal_dir, exist_ok=True)
    valid_ds = build_base_slice(deterministic_uid("trunc_s"), 1, [0, 0, 0], [1, 0, 0, 0, 1, 0], rows=64, cols=64, pixel_spacing=[1, 1], pixels=np.zeros((64, 64), dtype=np.int16), sop_uid=deterministic_uid("trunc_sop"))
    valid_path = os.path.join(mal_dir, "_tmp_valid.dcm")
    valid_ds.save_as(valid_path, write_like_original=False)
    raw_bytes = open(valid_path, "rb").read()
    os.remove(valid_path)
    with open(os.path.join(mal_dir, "truncated_pixel_data.dcm"), "wb") as f:
        f.write(raw_bytes[: len(raw_bytes) - 200])

    p10 = b"\0" * 128 + b"DICM"
    ts_val = b"1.2.999.999.77.1"
    el_ts = struct.pack("<HH2sH", 0x0002, 0x0010, b"UI", len(ts_val)) + ts_val
    el_grp = struct.pack("<HH2sHI", 0x0002, 0x0000, b"UL", 4, len(el_ts))
    el_mod = struct.pack("<HH2sH", 0x0008, 0x0060, b"CS", 2) + b"CT"
    el_rows = struct.pack("<HH2sHH", 0x0028, 0x0010, b"US", 2, 4)
    el_cols = struct.pack("<HH2sHH", 0x0028, 0x0011, b"US", 2, 4)
    el_px = struct.pack("<HH2sHI", 0x7FE0, 0x0010, b"OW", 0, 32) + b"\0" * 32
    with open(os.path.join(mal_dir, "unknown_transfer_syntax.dcm"), "wb") as f:
        f.write(p10 + el_grp + el_ts + el_mod + el_rows + el_cols + el_px)

    el_ts_ok = struct.pack("<HH2sH", 0x0002, 0x0010, b"UI", 20) + b"1.2.840.10008.1.2.1\x00"
    el_grp_ok = struct.pack("<HH2sHI", 0x0002, 0x0000, b"UL", 4, len(el_ts_ok))
    el_huge_r = struct.pack("<HH2sHH", 0x0028, 0x0010, b"US", 2, 65000)
    el_huge_c = struct.pack("<HH2sHH", 0x0028, 0x0011, b"US", 2, 65000)
    with open(os.path.join(mal_dir, "dos_huge_dimensions.dcm"), "wb") as f:
        f.write(p10 + el_grp_ok + el_ts_ok + el_mod + el_huge_r + el_huge_c + struct.pack("<HH2sHH", 0x0028, 0x0100, b"US", 2, 16) + el_px)

    # 6. 540-slice 512x512 CT fixture (> 256 MiB cache limit & > 180 MiB Audience IPC limit)
    generate_540_slice_eviction_ct()

    print("Synthetic corpus complete under:", OUT_DIR)


if __name__ == "__main__":
    main()
