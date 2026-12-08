import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { parsePptxBuffer } from '../src/engine/parser/pptxParser';
import { parsePdfBuffer, releasePdfBundle } from '../src/engine/parser/pdfParser';
import { searchPresentation } from '../src/engine/document/searchEngine';

describe('Sample PPTX Stress & PDF Vector Parsing Integration', () => {
  it('parses all generated sample PPTX decks including the 120-slide deck rapidly', async () => {
    const samplesDir = path.resolve(process.cwd(), 'samples');
    const showcaseBytes = fs.readFileSync(path.join(samplesDir, 'SlideFlow_Showcase.pptx'));
    const showcaseDoc = await parsePptxBuffer(showcaseBytes, {
      fileName: 'SlideFlow_Showcase.pptx',
      extension: 'pptx',
    });
    expect(showcaseDoc.slides).toHaveLength(3);
    expect(showcaseDoc.sections.map((s) => s.name)).toEqual(['Introduction', 'Core Capabilities']);
    expect(showcaseDoc.slides[2].hidden).toBe(true);

    const complexBytes = fs.readFileSync(path.join(samplesDir, 'Complex_Diagrams_And_Charts.pptx'));
    const complexDoc = await parsePptxBuffer(complexBytes, {
      fileName: 'Complex_Diagrams_And_Charts.pptx',
      extension: 'pptx',
    });
    expect(complexDoc.slides).toHaveLength(1);
    expect(Object.keys(complexDoc.assets).length).toBeGreaterThanOrEqual(1);
    expect(complexDoc.slides[0].elements.some((e) => e.type === 'table')).toBe(true);

    const largeBytes = fs.readFileSync(path.join(samplesDir, 'Large_120_Slides_Deck.pptx'));
    const start = performance.now();
    const largeDoc = await parsePptxBuffer(largeBytes, {
      fileName: 'Large_120_Slides_Deck.pptx',
      extension: 'pptx',
    });
    const parseMs = performance.now() - start;
    expect(largeDoc.slides).toHaveLength(120);
    expect(parseMs).toBeLessThan(5000);
  });

  it('loads real multi-page PDF via pdfjs-dist and extracts searchable text & dimensions', async () => {
    const pdf = await PDFDocument.create();
    const font = await pdf.embedFont(StandardFonts.Helvetica);
    const p1 = pdf.addPage([960, 540]);
    p1.drawText('SlideFlow Vector PDF Page One', { x: 60, y: 300, size: 28, font });
    const p2 = pdf.addPage([720, 540]);
    p2.drawText('Second Page Notes', { x: 60, y: 300, size: 24, font });
    const pdfBytes = await pdf.save();

    const doc = await parsePdfBuffer(pdfBytes, { fileName: 'Presentation.pdf' });
    try {
      expect(doc.sourceFormat).toBe('pdf');
      expect(doc.slides).toHaveLength(2);
      expect(doc.slideWidth).toBe(960);
      expect(doc.slideHeight).toBe(540);

      const hits = searchPresentation(doc, 'Vector PDF');
      expect(hits.length).toBeGreaterThan(0);
      expect(hits[0].slideIndex).toBe(0);
    } finally {
      await releasePdfBundle(doc.id);
    }
  });
});
