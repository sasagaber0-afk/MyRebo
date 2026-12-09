"""Controlled external DICOM QA corpus downloader (run outside app runtime)."""
import json
import os
import subprocess
import urllib.parse
import urllib.request
import zipfile
from datetime import datetime, timezone

QA_WORKSPACE = os.environ.get("SLIDEFLOW_QA_WORKSPACE", os.path.join(os.path.expanduser("~"), "Downloads", "SlideFlow_QA_Workspace"))
BASE_DIR = os.path.join(QA_WORKSPACE, "datasets")
META_OUT = os.path.join(QA_WORKSPACE, "reference", "download_log.json")
HEADERS = {"User-Agent": "SlideFlow-QA-Corpus-Fetcher/2.0"}


def fetch_json(url: str):
    req = urllib.request.Request(url, headers=HEADERS)
    with urllib.request.urlopen(req, timeout=20) as r:
        return json.loads(r.read().decode("utf-8"))


def download_file(url: str, dest_path: str) -> int:
    os.makedirs(os.path.dirname(dest_path), exist_ok=True)
    req = urllib.request.Request(url, headers=HEADERS)
    with urllib.request.urlopen(req, timeout=120) as r, open(dest_path, "wb") as f:
        while True:
            chunk = r.read(1024 * 256)
            if not chunk:
                break
            f.write(chunk)
    return os.path.getsize(dest_path)


def main():
    os.makedirs(BASE_DIR, exist_ok=True)
    os.makedirs(os.path.dirname(META_OUT), exist_ok=True)
    log = {
        "downloadedAt": datetime.now(timezone.utc).isoformat(),
        "workspace": QA_WORKSPACE,
        "tcia": [],
        "uavila": {},
        "pydicom_data": [],
        "gdcmdata": [],
    }

    tcia_targets = [
        {
            "folder": "tcia_lidc_ct_small_65",
            "collection": "LIDC-IDRI",
            "seriesUid": "1.3.6.1.4.1.14519.5.2.1.6279.6001.314917368146772872954571551463",
            "description": "LIDC-IDRI Small Thorax CT (65 slices)",
            "license": "Creative Commons Attribution 3.0 Unported (CC-BY 3.0)",
            "classification": "de-identified research data (public TCIA)",
        },
        {
            "folder": "tcia_sts_ct_large_267",
            "collection": "Soft-tissue-Sarcoma",
            "seriesUid": "1.3.6.1.4.1.14519.5.2.1.5168.1900.197754415891602187397505258429",
            "description": "Soft-tissue-Sarcoma Large CT (STS_010, 267 slices)",
            "license": "Creative Commons Attribution 3.0 Unported (CC-BY 3.0)",
            "classification": "de-identified research data (public TCIA)",
        },
        {
            "folder": "tcia_sts_mr_axial_48",
            "collection": "Soft-tissue-Sarcoma",
            "seriesUid": "1.3.6.1.4.1.14519.5.2.1.5168.1900.104193299251798317056218297018",
            "description": "Soft-tissue-Sarcoma Axial T1 MR (STS_010, 48 slices, paired CT patient)",
            "license": "Creative Commons Attribution 3.0 Unported (CC-BY 3.0)",
            "classification": "de-identified research data (public TCIA)",
        },
        {
            "folder": "tcia_prostate_mr_coronal_24",
            "collection": "PROSTATE-DIAGNOSIS",
            "seriesUid": "1.3.6.1.4.1.14519.5.2.1.4792.2002.115178120278427420002997506613",
            "description": "PROSTATE-DIAGNOSIS Coronal T2W TSE MR (24 slices)",
            "license": "Creative Commons Attribution 3.0 Unported (CC-BY 3.0)",
            "classification": "de-identified research data (public TCIA)",
        },
        {
            "folder": "tcia_rider_phantom_mri_70",
            "collection": "RIDER Phantom MRI",
            "seriesUid": "1.2.840.113619.2.176.3596.3311940.6866.1220205031.849",
            "description": "RIDER Phantom MRI MultiFlip T1 (70 slices)",
            "license": "Creative Commons Attribution 3.0 Unported (CC-BY 3.0)",
            "classification": "phantom (public TCIA RIDER Phantom MRI)",
        },
    ]

    for item in tcia_targets:
        dest_dir = os.path.join(BASE_DIR, "tcia", item["folder"])
        zip_path = dest_dir + ".zip"
        url = (
            "https://services.cancerimagingarchive.net/nbia-api/services/v1/getImage?SeriesInstanceUID="
            + urllib.parse.quote(item["seriesUid"])
        )
        if not (os.path.isdir(dest_dir) and len(os.listdir(dest_dir)) > 0):
            print(f"Downloading TCIA {item['folder']}...")
            download_file(url, zip_path)
            os.makedirs(dest_dir, exist_ok=True)
            with zipfile.ZipFile(zip_path, "r") as zf:
                zf.extractall(dest_dir)
            os.remove(zip_path)
        else:
            print(f"TCIA {item['folder']} already present ({len(os.listdir(dest_dir))} entries)")
        log["tcia"].append({**item, "sourceUrl": url, "fileCount": len([f for f in os.listdir(dest_dir) if f.endswith(".dcm")])})

    uavila_dir = os.path.join(BASE_DIR, "uavila_dicom_test_files")
    if not os.path.isdir(uavila_dir):
        subprocess.run(["git", "clone", "--depth", "1", "https://github.com/uavila/dicom-test-files.git", uavila_dir], check=True)
    log["uavila"] = {"sourceUrl": "https://github.com/uavila/dicom-test-files"}

    # pydicom/pydicom-data (MIT) & malaterre/gdcmData conformance files
    pydicom_dir = os.path.join(BASE_DIR, "pydicom_data_mit")
    if not (os.path.isdir(pydicom_dir) and len(os.listdir(pydicom_dir)) > 0):
        tree = fetch_json("https://api.github.com/repos/pydicom/pydicom-data/git/trees/main?recursive=1")
        all_blobs = [t for t in tree.get("tree", []) if t.get("type") == "blob" and t.get("path", "").startswith("data_store/data/") and t.get("path", "").endswith(".dcm")]
        want_names = [
            "CT_small.dcm", "MR_small.dcm", "MR_small_bigendian.dcm", "MR_small_expb.dcm",
            "MR_small_implicit.dcm", "MR_small_padded.dcm", "MR_small_RLE.dcm",
            "MR_small_jp2klossless.dcm", "MR_small_jpeg_ls_lossless.dcm", "SC_rgb.dcm",
            "SC_rgb_rle.dcm", "SC_rgb_gdcm2k_uncompressed.dcm", "JPEG-LL.dcm",
            "JPEG2000.dcm", "JPGExtended.dcm", "emri_small.dcm", "emri_small_big_endian.dcm",
            "emri_small_jpeg_2k_lossless.dcm", "emri_small_RLE.dcm", "eCT_Supplemental.dcm",
        ]
        by_base = {os.path.basename(b["path"]): b for b in all_blobs}
        for bn in want_names:
            blob = by_base.get(bn)
            if not blob:
                continue
            raw_url = f"https://raw.githubusercontent.com/pydicom/pydicom-data/main/{blob['path']}"
            dest = os.path.join(pydicom_dir, bn)
            if not os.path.exists(dest):
                download_file(raw_url, dest)
            log["pydicom_data"].append({"fileName": bn, "sourceUrl": raw_url, "sizeBytes": os.path.getsize(dest)})
    else:
        for bn in sorted(os.listdir(pydicom_dir)):
            if not bn.startswith("."):
                log["pydicom_data"].append({"fileName": bn, "sizeBytes": os.path.getsize(os.path.join(pydicom_dir, bn))})

    gdcm_dir = os.path.join(BASE_DIR, "gdcm_data_sample")
    if not (os.path.isdir(gdcm_dir) and len(os.listdir(gdcm_dir)) > 0):
        gtree = fetch_json("https://api.github.com/repos/malaterre/gdcmData/git/trees/master?recursive=1")
        gblobs = {os.path.basename(t["path"]): t for t in gtree.get("tree", []) if t.get("type") == "blob"}
        for name in [
            "CT-MONO2-16-ort.dcm", "CT-MONO2-12-lomb-an2.dcm", "MR-MONO2-16-head.dcm",
            "MR-MONO2-12-angio-an1.dcm", "DICOMDIR",
            "ExplicitVRforPublicElementsImplicitVRforShadowElements.dcm",
            "GE_DLX-8-MONO2-Multiframe.dcm", "SIEMENS_MAGNETOM-12-MONO2-FileSeq0.dcm",
            "IM-0001-0066.dcm", "LIBIDO-16-ACR_NEMA-Volume.dcm",
        ]:
            blob = gblobs.get(name)
            if not blob or (blob.get("size") or 0) > 5_000_000:
                continue
            raw_url = f"https://raw.githubusercontent.com/malaterre/gdcmData/master/{blob['path']}"
            dest = os.path.join(gdcm_dir, name)
            if not os.path.exists(dest):
                download_file(raw_url, dest)
            log["gdcmdata"].append({"fileName": name, "sourceUrl": raw_url, "sizeBytes": os.path.getsize(dest)})
    else:
        for name in sorted(os.listdir(gdcm_dir)):
            if not name.startswith("."):
                log["gdcmdata"].append({"fileName": name, "sizeBytes": os.path.getsize(os.path.join(gdcm_dir, name))})

    with open(META_OUT, "w") as f:
        json.dump(log, f, indent=2)
    print("Saved corpus download log:", META_OUT)


if __name__ == "__main__":
    main()
