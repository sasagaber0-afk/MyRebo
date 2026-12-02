import { describe, expect, it } from 'vitest';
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
import { parsePptxBuffer } from '../src/engine/parser/pptxParser';
import { exportDocumentToPptxBytes } from '../src/engine/serializer/pptxWriter';

const SAMPLE_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEklEQVR42mP8z8BQzwAEjFAMAAY7AwX8f54RAAAAAElFTkSuQmCC';

describe('PPTX Parser & Non-Destructive Round-Trip Serializer', () => {
  it('round-trips slides, rich text, images (crop/flip), shapes, connectors, notes, and sections', async () => {
    let doc = createBlankDocument('RoundTrip Deck');
    doc.assets['img1'] = {
      id: 'img1',
      fileName: 'tiny.png',
      mimeType: 'image/png',
      dataBase64: SAMPLE_PNG_BASE64,
      width: 2,
      height: 2,
    };

    doc.slides[0].title = 'Intro Slide';
    doc.slides[0].notes = 'Important presenter note line 1\nLine 2';
    doc.slides[0].elements = [
      {
        ...createTextElement(60, 40, 420, 120, ''),
        paragraphs: [
          createParagraph('Bold Highlighted Title', {
            fontSize: 28,
            bold: true,
            italic: true,
            color: '#1D4ED8',
            align: 'center',
            listType: 'bullet',
            rtl: true,
          }),
        ],
      },
      createShapeElement('star5', 520, 80, 140, 140, '#F59E0B', '#B45309'),
      createLineConnectorElement('connector', 100, 240, 420, 320, {
        connectorKind: 'elbow',
        endArrow: 'arrow',
        color: '#0F172A',
        width: 2.5,
      }),
      {
        id: makeId('img'),
        type: 'image',
        name: 'Cropped Image',
        x: 520,
        y: 260,
        width: 200,
        height: 150,
        rotation: 15,
        opacity: 0.85,
        assetId: 'img1',
        mimeType: 'image/png',
        naturalWidth: 2,
        naturalHeight: 2,
        crop: { top: 0.1, right: 0.15, bottom: 0.05, left: 0.2 },
        flipH: true,
        flipV: false,
        lockAspectRatio: true,
      },
    ];

    doc = addSlideAt(doc, 'blank', 1).doc;
    doc.slides[1].hidden = true;
    doc = createSectionAtSlide(doc, 'Main Section', [doc.slides[0].id, doc.slides[1].id]);

    const pptxBytes = await exportDocumentToPptxBytes(doc);
    const reopened = await parsePptxBuffer(pptxBytes, { fileName: 'RoundTrip.pptx', extension: 'pptx' });

    expect(reopened.slides).toHaveLength(2);
    expect(reopened.slides[0].notes).toContain('Important presenter note line 1');
    expect(reopened.slides[1].hidden).toBe(true);
    expect(reopened.sections).toHaveLength(1);
    expect(reopened.sections[0].name).toBe('Main Section');

    const textEl = reopened.slides[0].elements.find((e) => e.type === 'text');
    expect(textEl?.type).toBe('text');
    if (textEl?.type === 'text') {
      expect(textEl.paragraphs[0].runs[0].text).toBe('Bold Highlighted Title');
      expect(textEl.paragraphs[0].runs[0].bold).toBe(true);
      expect(textEl.paragraphs[0].runs[0].italic).toBe(true);
      expect(textEl.paragraphs[0].align).toBe('center');
      expect(textEl.paragraphs[0].listType).toBe('bullet');
      expect(textEl.paragraphs[0].rtl).toBe(true);
    }

    const starEl = reopened.slides[0].elements.find((e) => e.type === 'shape');
    expect(starEl?.type).toBe('shape');
    if (starEl?.type === 'shape') {
      expect(starEl.shapeKind).toBe('star5');
    }

    const imgEl = reopened.slides[0].elements.find((e) => e.type === 'image');
    expect(imgEl?.type).toBe('image');
    if (imgEl?.type === 'image') {
      expect(imgEl.flipH).toBe(true);
      expect(imgEl.crop.left).toBeCloseTo(0.2, 2);
      expect(imgEl.crop.top).toBeCloseTo(0.1, 2);
      expect(reopened.assets[imgEl.assetId]?.dataBase64).toBe(SAMPLE_PNG_BASE64);
    }
  });

  it('preserves animations, transitions, SmartArt XML, and emits macro warning for .pptm', async () => {
    const base = createBlankDocument('Protected Test');
    const bytes = await exportDocumentToPptxBytes(base);
    const zip = await JSZip.loadAsync(bytes);

    // Inject PowerPoint transition, timing animation, SmartArt diagram, and vbaProject.bin
    zip.file(
      'ppt/diagrams/data1.xml',
      `<dgm:dataModel xmlns:dgm="http://schemas.openxmlformats.org/drawingml/2006/diagram" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><dgm:ptLst><dgm:pt modelId="1" type="node"><dgm:t><a:p><a:r><a:t>Node Alpha</a:t></a:r></a:p></dgm:t></dgm:pt></dgm:ptLst></dgm:dataModel>`
    );
    zip.file(
      'ppt/slides/_rels/slide1.xml.rels',
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/diagramData" Target="../diagrams/data1.xml"/>
</Relationships>`
    );
    zip.file(
      'ppt/slides/slide1.xml',
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>
    <p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="9" name="Diagram 1"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="635000" y="635000"/><a:ext cx="3810000" cy="2540000"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/diagram"><dgm:relIds xmlns:dgm="http://schemas.openxmlformats.org/drawingml/2006/diagram" r:dm="rId2"/></a:graphicData></a:graphic></p:graphicFrame>
  </p:spTree></p:cSld>
  <p:transition advTm="900"><p:fade/></p:transition>
  <p:timing><p:tnLst><p:par><p:cTn id="1"/></p:par></p:tnLst></p:timing>
</p:sld>`
    );
    zip.file('ppt/vbaProject.bin', new Uint8Array([1, 2, 3, 4]));

    const pptmBytes = await zip.generateAsync({ type: 'uint8array' });
    const parsed = await parsePptxBuffer(pptmBytes, { fileName: 'MacroDeck.pptm', extension: 'pptm' });

    expect(parsed.hasMacros).toBe(true);
    expect(parsed.readOnlySource).toBe(true);
    expect(parsed.warnings.some((w) => w.code === 'MACROS_DISABLED')).toBe(true);
    expect(parsed.warnings.some((w) => w.code === 'SMARTART_PROTECTED')).toBe(true);
    expect(parsed.slides[0].transition?.type).toBe('fade');
    expect(parsed.slides[0].animationsCount).toBe(1);

    const sa = parsed.slides[0].elements.find((e) => e.type === 'smartart');
    expect(sa?.type).toBe('smartart');
    expect(sa?.protectedUnsupported).toBe(true);

    // Edit slide & re-export: protected SmartArt, transition & animations XML must survive!
    parsed.slides[0].elements.push(createTextElement(100, 420, 300, 50, 'Added Annotation'));
    parsed.slides[0].dirty = true;
    const resaved = await exportDocumentToPptxBytes(parsed);
    const reparsed = await parsePptxBuffer(resaved, { fileName: 'SavedCopy.pptx', extension: 'pptx' });
    expect(reparsed.slides[0].transition?.type).toBe('fade');
    expect(reparsed.slides[0].animationsCount).toBe(1);
    expect(reparsed.slides[0].elements.some((e) => e.type === 'smartart')).toBe(true);
    expect(reparsed.slides[0].elements.some((e) => e.type === 'text')).toBe(true);
  });
});
