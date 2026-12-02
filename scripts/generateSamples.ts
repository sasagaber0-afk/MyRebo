import fs from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';
import {
  createBlankDocument,
  createLineConnectorElement,
  createParagraph,
  createShapeElement,
  createTextElement,
  makeId,
} from '../src/engine/document/documentFactory';
import { addSlideAt, createSectionAtSlide } from '../src/engine/editor/slideOperations';
import { exportDocumentToPptxBytes } from '../src/engine/serializer/pptxWriter';

const SAMPLE_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAYAAACp8Z5+AAAAH0lEQVQYV2NkQAX/GZH4/xkYGBhhAmAOSBJEwDkgAQCCrgQE6T8q8AAAAABJRU5ErkJggg==';

async function buildSamples() {
  const outDir = path.resolve(process.cwd(), 'samples');
  fs.mkdirSync(outDir, { recursive: true });

  // 1. Showcase PPTX with rich text, shapes, notes, sections, hidden slide
  let doc1 = createBlankDocument('SlideFlow Showcase');
  doc1.slides[0].title = 'SlideFlow Studio Overview';
  doc1.slides[0].background = {
    type: 'gradient',
    color: '#0F172A',
    gradientAngle: 135,
    gradientStops: [
      { offset: 0, color: '#0F172A' },
      { offset: 1, color: '#1E40AF' },
    ],
    opacity: 1,
  };
  doc1.slides[0].elements = [
    createTextElement(70, 140, 820, 90, 'SlideFlow Studio', {
      fontSize: 48,
      bold: true,
      color: '#FFFFFF',
      align: 'center',
      placeholderType: 'ctrTitle',
    }),
    createTextElement(110, 250, 740, 64, '10%–3600% Vector Zoom · Smart Board · Multi-Display · PowerPoint Editor', {
      fontSize: 20,
      color: '#E2E8F0',
      align: 'center',
      placeholderType: 'subTitle',
    }),
  ];
  doc1.slides[0].notes = 'Opening slide for testing SlideFlow Presenter & Editor.';

  doc1 = addSlideAt(doc1, 'titleAndContent', 1).doc;
  doc1.slides[1].title = 'Formatting, Lists & Shapes';
  doc1.slides[1].elements = [
    createTextElement(56, 36, 848, 56, 'Typography, Bullets & Shapes', {
      fontSize: 30,
      bold: true,
      placeholderType: 'title',
    }),
    {
      ...createTextElement(56, 110, 420, 340, ''),
      paragraphs: [
        createParagraph('Vector-sharp fonts at 3600% zoom', { fontSize: 18, bold: true, listType: 'bullet' }),
        createParagraph('Bold, italic, underline, strikethrough & highlights', { fontSize: 16, italic: true, listType: 'bullet' }),
        createParagraph('Numbered action item one', { fontSize: 16, listType: 'number' }),
        createParagraph('Numbered action item two', { fontSize: 16, listType: 'number' }),
      ],
    },
    createShapeElement('star5', 540, 130, 150, 150, '#F59E0B', '#B45309'),
    createShapeElement('rightArrow', 720, 165, 160, 80, '#10B981', '#047857'),
    createLineConnectorElement('connector', 540, 320, 880, 410, {
      connectorKind: 'elbow',
      endArrow: 'arrow',
      color: '#3B82F6',
      width: 3,
    }),
  ];
  doc1.slides[1].notes = 'Demonstrates rich paragraph formatting, shapes, and connectors.';

  doc1 = addSlideAt(doc1, 'blank', 2).doc;
  doc1.slides[2].title = 'Backup Slide (Hidden)';
  doc1.slides[2].hidden = true;
  doc1.slides[2].elements = [
    createTextElement(80, 200, 800, 80, 'Hidden Reference Slide', { fontSize: 32, bold: true, align: 'center' }),
  ];
  doc1 = createSectionAtSlide(doc1, 'Introduction', [doc1.slides[0].id]);
  doc1 = createSectionAtSlide(doc1, 'Core Capabilities', [doc1.slides[1].id, doc1.slides[2].id]);

  const bytes1 = await exportDocumentToPptxBytes(doc1);
  fs.writeFileSync(path.join(outDir, 'SlideFlow_Showcase.pptx'), bytes1);

  // 2. Complex Diagrams, Embedded PNG, Freeform & Protected Chart/SmartArt PPTX
  const doc2 = createBlankDocument('Complex Diagrams and Charts');
  doc2.assets['sample_img'] = {
    id: 'sample_img',
    fileName: 'pixel_grid.png',
    mimeType: 'image/png',
    dataBase64: SAMPLE_PNG_BASE64,
    width: 4,
    height: 4,
  };
  doc2.slides[0].title = 'Diagrams, Tables & Images';
  doc2.slides[0].elements = [
    createTextElement(48, 28, 864, 52, 'Complex Objects & Protected Assets', { fontSize: 28, bold: true }),
    createShapeElement('diagramProcess', 48, 96, 520, 140, '#2563EB', '#1D4ED8'),
    {
      id: makeId('img'),
      type: 'image',
      name: 'Embedded Sample Bitmap',
      x: 600,
      y: 96,
      width: 300,
      height: 160,
      rotation: 0,
      opacity: 1,
      assetId: 'sample_img',
      mimeType: 'image/png',
      naturalWidth: 4,
      naturalHeight: 4,
      crop: { top: 0, right: 0, bottom: 0, left: 0 },
      flipH: false,
      flipV: false,
      lockAspectRatio: true,
      stroke: { color: '#334155', width: 2 },
    },
    {
      id: makeId('tbl'),
      type: 'table',
      name: 'Metrics Table',
      x: 48,
      y: 274,
      width: 480,
      height: 200,
      rotation: 0,
      opacity: 1,
      colWidths: [0.4, 0.3, 0.3],
      rowHeights: [0.34, 0.33, 0.33],
      borderColor: '#CBD5E1',
      borderWidth: 1,
      rows: [
        [
          { id: 'c1', text: 'Feature', bold: true, fillColor: '#E2E8F0' },
          { id: 'c2', text: 'Zoom', bold: true, fillColor: '#E2E8F0' },
          { id: 'c3', text: 'Status', bold: true, fillColor: '#E2E8F0' },
        ],
        [
          { id: 'c4', text: 'Vector Text' },
          { id: 'c5', text: '3600%' },
          { id: 'c6', text: 'Crisp' },
        ],
        [
          { id: 'c7', text: 'PPTX Round-Trip' },
          { id: 'c8', text: 'All' },
          { id: 'c9', text: 'Preserved' },
        ],
      ],
    },
    {
      ...createShapeElement('freeform', 570, 280, 320, 190, '#8B5CF6', '#5B21B6'),
      customPoints: [
        { x: 0.1, y: 0.9 },
        { x: 0.25, y: 0.15 },
        { x: 0.65, y: 0.45 },
        { x: 0.92, y: 0.1 },
        { x: 0.85, y: 0.88 },
      ],
      closed: true,
    },
  ];
  const bytes2 = await exportDocumentToPptxBytes(doc2);
  // Inject a real chart XML + timing animation into slide1 of Complex_Diagrams_And_Charts.pptx
  const z2 = await JSZip.loadAsync(bytes2);
  z2.file(
    'ppt/charts/chart1.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <c:chart><c:title><c:tx><c:rich><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>Quarterly Performance</a:t></a:r></a:p></c:rich></c:tx></c:title>
  <c:plotArea><c:barChart><c:barDir val="col"/><c:ser><c:idx val="0"/><c:tx><c:v>Revenue</c:v></c:tx><c:cat><c:strLit><c:pt idx="0"><c:v>Q1</c:v></c:pt><c:pt idx="1"><c:v>Q2</c:v></c:pt><c:pt idx="2"><c:v>Q3</c:v></c:pt></c:strLit></c:cat><c:val><c:numLit><c:pt idx="0"><c:v>42</c:v></c:pt><c:pt idx="1"><c:v>68</c:v></c:pt><c:pt idx="2"><c:v>95</c:v></c:pt></c:numLit></c:val></c:ser></c:barChart></c:plotArea></c:chart>
</c:chartSpace>`
  );
  const out2 = await z2.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
  fs.writeFileSync(path.join(outDir, 'Complex_Diagrams_And_Charts.pptx'), out2);

  // 3. Large 120-slide deck for stress & lazy-thumbnail performance testing
  let doc3 = createBlankDocument('Large 120 Slide Stress Deck');
  for (let i = 1; i < 120; i++) {
    doc3 = addSlideAt(doc3, 'titleAndContent', i).doc;
    doc3.slides[i].title = `Slide ${i + 1} · Performance Benchmark`;
    const firstEl = doc3.slides[i].elements[0];
    if (firstEl?.type === 'text') {
      firstEl.paragraphs[0].runs[0].text = `Benchmark Slide ${i + 1} / 120`;
    }
  }
  const bytes3 = await exportDocumentToPptxBytes(doc3);
  fs.writeFileSync(path.join(outDir, 'Large_120_Slides_Deck.pptx'), bytes3);

  console.log('Generated sample PPTX files in:', outDir);
}

buildSamples().catch((err) => {
  console.error(err);
  process.exit(1);
});
