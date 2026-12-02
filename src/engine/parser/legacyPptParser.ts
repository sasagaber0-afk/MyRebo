import {
  createDefaultTheme,
  DEFAULT_SLIDE_HEIGHT,
  DEFAULT_SLIDE_WIDTH,
  type SlideFlowDocument,
  type SlideModel,
} from '@shared/documentModel';
import { createTextElement, makeId } from '@engine/document/documentFactory';

/**
 * Safe read-only binary `.ppt` (OLE2 CFBF) text-atom extractor.
 * Never executes macros or embedded OLE active scripts. Extracts UTF-16LE/ASCII text atoms
 * from the PowerPoint Document stream and displays a compatibility warning explaining binary `.ppt`
 * fidelity limitations and offering Save As `.pptx`.
 */
export function parseLegacyPptBuffer(
  bytes: Uint8Array,
  options?: { filePath?: string; fileName?: string }
): SlideFlowDocument {
  const extractedChunks: string[] = [];
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  // Scan for PowerPoint binary record headers: recVer/recInstance (2B), recType (2B), recLen (4B)
  // TextCharsAtom = 0x0FA0 (UTF-16LE), TextBytesAtom = 0x0FA8 (Latin-1)
  for (let offset = 0; offset + 8 < bytes.length; offset += 2) {
    const recType = view.getUint16(offset + 2, true);
    if (recType !== 0x0fa0 && recType !== 0x0fa8) continue;
    const recLen = view.getUint32(offset + 4, true);
    if (recLen === 0 || recLen > 32768 || offset + 8 + recLen > bytes.length) continue;

    if (recType === 0x0fa0 && recLen % 2 === 0) {
      let text = '';
      let valid = true;
      for (let i = 0; i < recLen; i += 2) {
        const code = view.getUint16(offset + 8 + i, true);
        if (code === 0x000b || code === 0x000d) {
          text += '\n';
        } else if (code >= 0x20 || code === 0x09) {
          text += String.fromCharCode(code);
        } else {
          valid = false;
          break;
        }
      }
      const trimmed = text.trim();
      if (valid && trimmed.length >= 2) {
        extractedChunks.push(trimmed);
      }
    } else if (recType === 0x0fa8) {
      let text = '';
      let printable = 0;
      for (let i = 0; i < recLen; i++) {
        const b = bytes[offset + 8 + i];
        if (b === 0x0d || b === 0x0b) {
          text += '\n';
          printable++;
        } else if (b >= 0x20 && b <= 0x7e) {
          text += String.fromCharCode(b);
          printable++;
        }
      }
      const trimmed = text.trim();
      if (trimmed.length >= 3 && printable / recLen > 0.85) {
        extractedChunks.push(trimmed);
      }
    }
  }

  const deduped: string[] = [];
  for (const chunk of extractedChunks) {
    if (!deduped.includes(chunk)) deduped.push(chunk);
  }

  const chunksPerSlide = 4;
  const slideCount = Math.max(1, Math.ceil(deduped.length / chunksPerSlide));
  const slides: SlideModel[] = [];

  for (let i = 0; i < slideCount; i++) {
    const slice = deduped.slice(i * chunksPerSlide, (i + 1) * chunksPerSlide);
    const titleText = slice[0]?.split('\n')[0] ?? `Slide ${i + 1}`;
    const bodyText = slice.slice(1).join('\n\n') || (slice.length === 0 ? 'Binary .ppt slide content (no plain text atoms detected).' : '');
    slides.push({
      id: makeId('slide'),
      index: i,
      title: titleText.slice(0, 64),
      layout: 'titleAndContent',
      hidden: false,
      background: { type: 'solid', color: '#FFFFFF', opacity: 1 },
      elements: [
        createTextElement(56, 44, DEFAULT_SLIDE_WIDTH - 112, 64, titleText, {
          fontSize: 30,
          bold: true,
          placeholderType: 'title',
        }),
        createTextElement(56, 126, DEFAULT_SLIDE_WIDTH - 112, DEFAULT_SLIDE_HEIGHT - 170, bodyText, {
          fontSize: 18,
          color: '#1E293B',
          placeholderType: 'body',
        }),
      ],
      notes: '',
      animationsCount: 0,
      dirty: false,
    });
  }

  return {
    id: makeId('doc'),
    title: (options?.fileName ?? 'Legacy Presentation').replace(/\.ppt$/i, ''),
    filePath: options?.filePath,
    sourceFormat: 'ppt',
    readOnlySource: true,
    hasMacros: false,
    slideWidth: DEFAULT_SLIDE_WIDTH,
    slideHeight: DEFAULT_SLIDE_HEIGHT,
    slides,
    sections: [],
    assets: {},
    theme: createDefaultTheme(),
    bookmarks: [],
    favorites: [],
    recentSlides: [0],
    warnings: [
      {
        code: 'LEGACY_PPT_BINARY',
        severity: 'warning',
        message:
          'Legacy binary .ppt opened in safe read-only text-recovery mode. Vector shapes/images inside binary .ppt require saving as .pptx in PowerPoint for full fidelity.',
      },
    ],
    dirty: false,
    lastModified: Date.now(),
  };
}
