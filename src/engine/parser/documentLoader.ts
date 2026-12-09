import type { MediaElement, SlideFlowDocument } from '@shared/documentModel';
import { inferMediaMimeType } from '@shared/mediaPlayback';
import { createBlankDocument, makeId } from '@engine/document/documentFactory';
import { isDicomMagic } from '@engine/dicom/dicomParser';
import { loadDicomFilesIntoDocument } from '@engine/dicom/dicomSeries';
import { parseLegacyPptBuffer } from './legacyPptParser';
import { parsePdfBuffer } from './pdfParser';
import { parsePptxBuffer } from './pptxParser';

export function base64ToUint8Array(base64: string): Uint8Array {
  if (typeof Buffer !== 'undefined') {
    return new Uint8Array(Buffer.from(base64, 'base64'));
  }
  const bin = atob(base64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

export function uint8ArrayToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes).toString('base64');
  }
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

export interface DicomSingleFileSourceOption {
  sourceKind: 'disk-backed' | 'blob-backed';
  studyToken?: string;
  readFileBytes: (fileName: string, signal?: AbortSignal) => Promise<Uint8Array | null>;
  onRelease?: () => void;
}

export async function loadDocumentFromBytes(
  bytes: Uint8Array,
  options: {
    filePath?: string;
    fileName: string;
    extension?: string;
    dicomStudySource?: DicomSingleFileSourceOption;
  }
): Promise<SlideFlowDocument> {
  const ext = (options.extension ?? options.fileName.split('.').pop() ?? 'pptx').toLowerCase();
  if (ext === 'pdf') {
    return parsePdfBuffer(bytes, options);
  }
  if (ext === 'ppt') {
    return parseLegacyPptBuffer(bytes, options);
  }
  if (ext === 'pptx' || ext === 'pptm' || ext === 'ppsx') {
    return parsePptxBuffer(bytes, { ...options, extension: ext });
  }
  if (ext === 'dcm' || ext === 'dicom' || ext === 'ima' || isDicomMagic(bytes)) {
    return loadDicomFilesIntoDocument([{ fileName: options.fileName, bytes }], {
      filePath: options.filePath,
      ...(options.dicomStudySource ? { blobSource: options.dicomStudySource } : {}),
    });
  }
  const mediaInfo = inferMediaMimeType(ext);
  if (mediaInfo) {
    const cleanTitle = options.fileName.replace(/\.[^.]+$/, '') || 'Medical Video Clip';
    const doc = createBlankDocument(cleanTitle);
    const assetId = makeId('medasset');
    doc.sourceFormat = 'media';
    doc.readOnlySource = true;
    doc.filePath = options.filePath;
    doc.dirty = false;
    doc.assets[assetId] = {
      id: assetId,
      fileName: options.fileName,
      mimeType: mediaInfo.mimeType,
      dataBase64: uint8ArrayToBase64(bytes),
    };
    const slide = doc.slides[0];
    slide.title = cleanTitle;
    slide.background = { type: 'solid', color: '#020617', opacity: 1 };
    const mediaEl: MediaElement = {
      id: makeId('med'),
      type: 'media',
      mediaKind: mediaInfo.mediaKind,
      mediaAssetId: assetId,
      mimeType: mediaInfo.mimeType,
      loop: mediaInfo.mediaKind === 'video',
      label: cleanTitle,
      name: cleanTitle,
      x: 0,
      y: 0,
      width: doc.slideWidth,
      height: doc.slideHeight,
      rotation: 0,
      opacity: 1,
    };
    slide.elements = [mediaEl];
    return doc;
  }
  throw new Error(`Unsupported presentation format: .${ext}`);
}

export async function loadDocumentFromBase64(
  base64: string,
  options: {
    filePath?: string;
    fileName: string;
    extension?: string;
    dicomStudySource?: DicomSingleFileSourceOption;
  }
): Promise<SlideFlowDocument> {
  return loadDocumentFromBytes(base64ToUint8Array(base64), options);
}
