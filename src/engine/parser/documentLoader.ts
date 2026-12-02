import type { SlideFlowDocument } from '@shared/documentModel';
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

export async function loadDocumentFromBytes(
  bytes: Uint8Array,
  options: { filePath?: string; fileName: string; extension?: string }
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
  throw new Error(`Unsupported presentation format: .${ext}`);
}

export async function loadDocumentFromBase64(
  base64: string,
  options: { filePath?: string; fileName: string; extension?: string }
): Promise<SlideFlowDocument> {
  return loadDocumentFromBytes(base64ToUint8Array(base64), options);
}
