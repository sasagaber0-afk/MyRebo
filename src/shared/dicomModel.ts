export interface DicomWindowLevel {
  windowWidth: number;
  windowCenter: number;
  invert?: boolean;
  presetId?: string;
}

export interface DicomWindowPreset {
  id: string;
  label: string;
  shortLabel: string;
  windowWidth: number;
  windowCenter: number;
  modalities?: string[];
}

export const DICOM_WINDOW_PRESETS: DicomWindowPreset[] = [
  { id: 'auto', label: 'Auto / File Default', shortLabel: 'Auto', windowWidth: 0, windowCenter: 0 },
  { id: 'soft-tissue', label: 'Soft Tissue (W:400 L:40)', shortLabel: 'Soft', windowWidth: 400, windowCenter: 40, modalities: ['CT'] },
  { id: 'lung', label: 'Lung (W:1500 L:-600)', shortLabel: 'Lung', windowWidth: 1500, windowCenter: -600, modalities: ['CT'] },
  { id: 'bone', label: 'Bone (W:2000 L:300)', shortLabel: 'Bone', windowWidth: 2000, windowCenter: 300, modalities: ['CT'] },
  { id: 'brain', label: 'Brain (W:80 L:40)', shortLabel: 'Brain', windowWidth: 80, windowCenter: 40, modalities: ['CT', 'MR'] },
  { id: 'liver', label: 'Liver (W:150 L:30)', shortLabel: 'Liver', windowWidth: 150, windowCenter: 30, modalities: ['CT'] },
  { id: 'mediastinum', label: 'Mediastinum (W:350 L:50)', shortLabel: 'Med', windowWidth: 350, windowCenter: 50, modalities: ['CT'] },
  { id: 'angio', label: 'Angio / PE (W:600 L:150)', shortLabel: 'Angio', windowWidth: 600, windowCenter: 150, modalities: ['CT'] },
];

export interface DicomSliceMeta {
  sliceKey: string;
  fileName: string;
  sopInstanceUid: string;
  studyInstanceUid: string;
  seriesInstanceUid: string;
  seriesDescription: string;
  studyDescription: string;
  seriesNumber: number;
  instanceNumber: number;
  frameIndex: number;
  totalFramesInInstance: number;
  frameTimeMs?: number;
  multiFrameGeometryStatus?: 'per-frame' | 'missing-per-frame' | 'malformed-functional-groups';
  modality: string;
  rows: number;
  columns: number;
  samplesPerPixel: number;
  photometricInterpretation: string;
  bitsAllocated: number;
  bitsStored: number;
  highBit: number;
  pixelRepresentation: 0 | 1;
  rescaleIntercept: number;
  rescaleSlope: number;
  rescaleType?: string;
  defaultWindowCenter?: number;
  defaultWindowWidth?: number;
  pixelSpacing?: [number, number]; // [rowSpacingMm, colSpacingMm]
  imagerPixelSpacing?: [number, number];
  sliceThicknessMm?: number;
  sliceLocation?: number;
  imagePositionPatient?: [number, number, number];
  imageOrientationPatient?: [number, number, number, number, number, number];
  transferSyntaxUid: string;
  transferSyntaxName: string;
  burnedInAnnotation?: string;
  patientName?: string;
  patientId?: string;
  patientBirthDate?: string;
  patientSex?: string;
  studyDate?: string;
  accessionNumber?: string;
  institutionName?: string;
  unsupportedCodecReason?: string;
}

export interface DicomSeriesSummary {
  seriesInstanceUid: string;
  seriesNumber: number;
  seriesDescription: string;
  modality: string;
  sliceCount: number;
  startSlideIndex: number;
}

export interface DicomCornerOverlayText {
  topLeft: string[];
  topRight: string[];
  bottomLeft: string[];
  bottomRight: string[];
}

export function resolveDicomValueUnit(
  meta?: Pick<DicomSliceMeta, 'modality' | 'rescaleType' | 'samplesPerPixel'> | null
): { unit: string; isHounsfield: boolean } {
  if (!meta) return { unit: 'val', isHounsfield: false };
  if (meta.samplesPerPixel === 3) return { unit: 'RGB', isHounsfield: false };
  const mod = (meta.modality || '').trim().toUpperCase();
  const rt = meta.rescaleType?.trim() || '';
  const rtUpper = rt.toUpperCase();

  if (mod === 'CT') {
    if (!rt || rtUpper === 'US' || rtUpper === 'HU' || rtUpper === 'H') {
      return { unit: 'HU', isHounsfield: true };
    }
    return { unit: rt, isHounsfield: false };
  }

  // Non-CT modalities (e.g. MR, US, PT, NM) must never mislabel raw/rescaled intensity values as CT Hounsfield Units.
  // DICOM PS3.3 C.11.1.1.2 defines RescaleType "US" as "Unspecified"; fall back to modality defaults instead of "US".
  if (rt && rtUpper !== 'US' && rtUpper !== 'HU' && rtUpper !== 'H' && rtUpper !== 'HOUNSFIELD') {
    return { unit: rt, isHounsfield: false };
  }
  if (mod === 'MR') {
    return { unit: 'SI', isHounsfield: false };
  }
  return { unit: 'val', isHounsfield: false };
}

export function getEffectivePixelSpacing(
  meta?: Pick<DicomSliceMeta, 'pixelSpacing' | 'imagerPixelSpacing'> | null
): [number, number] | null {
  if (!meta) return null;
  const sp = meta.pixelSpacing ?? meta.imagerPixelSpacing;
  if (!sp || !Number.isFinite(sp[0]) || !Number.isFinite(sp[1]) || sp[0] <= 0 || sp[1] <= 0) {
    return null;
  }
  return sp;
}

export function resolveDicomBurnInWarning(
  meta?: Pick<DicomSliceMeta, 'burnedInAnnotation' | 'modality'> | null
): boolean {
  if (!meta) return false;
  const flag = meta.burnedInAnnotation?.trim().toUpperCase();
  if (flag === 'YES') return true;
  const mod = meta.modality?.trim().toUpperCase();
  return mod === 'US' || mod === 'SC';
}

export function formatDicomOverlayText(
  meta: DicomSliceMeta,
  wl: DicomWindowLevel | null | undefined,
  maskPatientOverlay: boolean,
  slicePosInDoc?: { index: number; total: number }
): DicomCornerOverlayText {
  const topLeft: string[] = maskPatientOverlay
    ? ['ANONYMIZED — Teaching Mode']
    : [
        meta.patientName ? meta.patientName.replace(/\^+/g, ' ').trim() : 'Patient: Unknown',
        [
          meta.patientId ? `ID: ${meta.patientId}` : null,
          meta.patientSex ? meta.patientSex : null,
          meta.patientBirthDate ? `DOB: ${meta.patientBirthDate}` : null,
        ]
          .filter(Boolean)
          .join(' · '),
        meta.accessionNumber ? `Acc: ${meta.accessionNumber}` : '',
      ].filter((line) => line.length > 0);

  const topRight: string[] = [
    [meta.modality || 'DICOM', meta.seriesDescription || `Series ${meta.seriesNumber}`]
      .filter(Boolean)
      .join(' · '),
    !maskPatientOverlay && meta.institutionName ? meta.institutionName : '',
    !maskPatientOverlay && meta.studyDate ? `Study: ${meta.studyDate}` : '',
  ].filter((line) => line.length > 0);

  const spacing = getEffectivePixelSpacing(meta);
  const bottomLeft: string[] = [
    slicePosInDoc
      ? `Im: ${slicePosInDoc.index + 1}/${slicePosInDoc.total} (Inst ${meta.instanceNumber}${
          meta.totalFramesInInstance > 1 ? ` · F${meta.frameIndex + 1}` : ''
        })`
      : `Inst: ${meta.instanceNumber}`,
    [
      meta.sliceThicknessMm ? `Thk: ${meta.sliceThicknessMm.toFixed(1)}mm` : null,
      meta.sliceLocation !== undefined ? `Loc: ${meta.sliceLocation.toFixed(1)}` : null,
    ]
      .filter(Boolean)
      .join(' · '),
    spacing ? `Cal: ${spacing[1].toFixed(3)} mm/px` : 'Uncalibrated',
  ].filter((line) => line.length > 0);

  const ww = Math.round(wl?.windowWidth ?? meta.defaultWindowWidth ?? 400);
  const wc = Math.round(wl?.windowCenter ?? meta.defaultWindowCenter ?? 40);
  const bottomRight: string[] = [
    `${meta.columns}×${meta.rows} · ${meta.bitsStored}b`,
    `W: ${ww}  L: ${wc}${wl?.invert ? ' · INV' : ''}`,
    wl?.presetId && wl.presetId !== 'auto' ? `Preset: ${wl.presetId}` : '',
  ].filter((line) => line.length > 0);

  return { topLeft, topRight, bottomLeft, bottomRight };
}
