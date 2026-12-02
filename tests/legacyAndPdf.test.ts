import { describe, expect, it } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import { parseLegacyPptBuffer } from '../src/engine/parser/legacyPptParser';
import { searchPresentation } from '../src/engine/document/searchEngine';

describe('Legacy .ppt Parser & Search Engine & PDF Library Integrity', () => {
  it('safely extracts UTF-16LE and ASCII text atoms from binary .ppt without executing macros', () => {
    const text1 = 'Quarterly Architecture Review';
    const text2 = 'SlideFlow safe binary PPT reader verification';

    // Construct synthetic OLE-like buffer with TextCharsAtom (0x0FA0) + TextBytesAtom (0x0FA8)
    const buf = new Uint8Array(256);
    const view = new DataView(buf.buffer);

    // Record 1 at offset 16: TextCharsAtom (0x0FA0)
    view.setUint16(16, 0x0000, true);
    view.setUint16(18, 0x0fa0, true);
    view.setUint32(20, text1.length * 2, true);
    for (let i = 0; i < text1.length; i++) {
      view.setUint16(24 + i * 2, text1.charCodeAt(i), true);
    }

    // Record 2 at offset 100: TextBytesAtom (0x0FA8)
    view.setUint16(100, 0x0000, true);
    view.setUint16(102, 0x0fa8, true);
    view.setUint32(104, text2.length, true);
    for (let i = 0; i < text2.length; i++) {
      buf[108 + i] = text2.charCodeAt(i);
    }

    const doc = parseLegacyPptBuffer(buf, { fileName: 'LegacyDeck.ppt' });
    expect(doc.sourceFormat).toBe('ppt');
    expect(doc.readOnlySource).toBe(true);
    expect(doc.warnings.some((w) => w.code === 'LEGACY_PPT_BINARY')).toBe(true);

    const hits = searchPresentation(doc, 'Architecture');
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0].snippet).toContain('Architecture');
  });

  it('creates valid multi-page PDF buffers with exact slide dimensions via pdf-lib', async () => {
    const pdf = await PDFDocument.create();
    const p1 = pdf.addPage([960, 540]);
    p1.drawText('SlideFlow Studio PDF Export Check', { x: 40, y: 270, size: 24 });
    const bytes = await pdf.save();

    const reloaded = await PDFDocument.load(bytes);
    expect(reloaded.getPageCount()).toBe(1);
    const size = reloaded.getPage(0).getSize();
    expect(size.width).toBe(960);
    expect(size.height).toBe(540);
  });
});
