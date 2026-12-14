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
import { exportSlideToImageBytes, exportSlidesToPdfBytes } from '../src/engine/export/exportEngine';
import { addSlideAt, createSectionAtSlide } from '../src/engine/editor/slideOperations';
import { parsePptxBuffer, PPTX_LIMITS } from '../src/engine/parser/pptxParser';
import { exportDocumentToPptxBytes } from '../src/engine/serializer/pptxWriter';
import { buildRadiologyCssFilter } from '../src/shared/ipc';
import type { AnnotationItem, TableElement } from '../src/shared/documentModel';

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

  it('round-trips external URLs, mailto links, internal slide-jump links, and tooltips', async () => {
    let doc = createBlankDocument('Hyperlink Fidelity');
    doc = addSlideAt(doc, 'blank', 1).doc;
    doc.slides[1].title = 'Findings Page';

    const linkBox = createTextElement(80, 90, 620, 140, '');
    linkBox.paragraphs = [
      {
        ...createParagraph('', { fontSize: 18 }),
        runs: [
          {
            id: makeId('r'),
            text: 'Radiopaedia Reference',
            fontFamily: 'Inter',
            fontSize: 18,
            color: '#2563EB',
            underline: true,
            hyperlink: {
              type: 'url',
              target: 'https://radiopaedia.org/articles/pneumothorax',
              tooltip: 'Open Case Reference',
            },
          },
          {
            id: makeId('r'),
            text: ' | Contact Faculty',
            fontFamily: 'Inter',
            fontSize: 18,
            color: '#2563EB',
            hyperlink: {
              type: 'url',
              target: 'mailto:teaching@hospital.org',
              tooltip: 'Email Attending',
            },
          },
          {
            id: makeId('r'),
            text: ' | Jump to Findings',
            fontFamily: 'Inter',
            fontSize: 18,
            color: '#059669',
            hyperlink: {
              type: 'slide',
              target: doc.slides[1].id,
              tooltip: 'Go to Slide 2',
            },
          },
        ],
      },
    ];
    doc.slides[0].elements = [linkBox];

    const savedBytes = await exportDocumentToPptxBytes(doc);
    const reopened = await parsePptxBuffer(savedBytes, { fileName: 'Hyperlinks.pptx', extension: 'pptx' });
    const textEl = reopened.slides[0].elements.find((e) => e.type === 'text');
    expect(textEl?.type).toBe('text');
    if (textEl?.type === 'text') {
      const runs = textEl.paragraphs[0].runs;
      expect(runs).toHaveLength(3);
      expect(runs[0].hyperlink).toEqual({
        type: 'url',
        target: 'https://radiopaedia.org/articles/pneumothorax',
        tooltip: 'Open Case Reference',
      });
      expect(runs[1].hyperlink).toEqual({
        type: 'url',
        target: 'mailto:teaching@hospital.org',
        tooltip: 'Email Attending',
      });
      expect(runs[2].hyperlink).toEqual({
        type: 'slide',
        target: 'ppt/slides/slide2.xml',
        tooltip: 'Go to Slide 2',
      });
    }
  });

  it('round-trips merged table colSpan, rowSpan, hMerge, vMerge, alignment, fontSize, and fill', async () => {
    const doc = createBlankDocument('Table Fidelity');
    const tableEl: TableElement = {
      id: makeId('tbl'),
      type: 'table',
      name: 'Clinical Summary',
      x: 60,
      y: 80,
      width: 720,
      height: 260,
      rotation: 0,
      opacity: 1,
      colWidths: [0.35, 0.35, 0.3],
      rowHeights: [0.3, 0.35, 0.35],
      borderColor: '#CBD5E1',
      borderWidth: 1,
      rows: [
        [
          {
            id: 'c00',
            text: 'Imaging Findings',
            colSpan: 2,
            align: 'center',
            bold: true,
            fontSize: 16,
            fillColor: '#DBEAFE',
            textColor: '#1E3A8A',
          },
          { id: 'c01', text: '', hMerge: true },
          { id: 'c02', text: 'Notes', rowSpan: 2, align: 'right', fontSize: 14, fillColor: '#FEF3C7', textColor: '#78350F' },
        ],
        [
          { id: 'c10', text: 'Lobe', fontSize: 13 },
          { id: 'c11', text: 'Consolidation', align: 'center', fontSize: 13 },
          { id: 'c12', text: '', vMerge: true },
        ],
        [
          { id: 'c20', text: 'Effusion', fontSize: 13 },
          { id: 'c21', text: 'Minimal', fontSize: 13 },
          { id: 'c22', text: 'Follow-up CT', fontSize: 13 },
        ],
      ],
    };
    doc.slides[0].elements = [tableEl];

    const saved = await exportDocumentToPptxBytes(doc);
    const reopened = await parsePptxBuffer(saved, { fileName: 'MergedTable.pptx', extension: 'pptx' });
    const tbl = reopened.slides[0].elements.find((e) => e.type === 'table');
    expect(tbl?.type).toBe('table');
    if (tbl?.type === 'table') {
      expect(tbl.rows[0][0].colSpan).toBe(2);
      expect(tbl.rows[0][0].align).toBe('center');
      expect(tbl.rows[0][0].fontSize).toBe(16);
      expect(tbl.rows[0][0].fillColor).toBe('#DBEAFE');
      expect(tbl.rows[0][1].hMerge).toBe(true);
      expect(tbl.rows[0][2].rowSpan).toBe(2);
      expect(tbl.rows[0][2].align).toBe('right');
      expect(tbl.rows[1][2].vMerge).toBe(true);
    }
  });

  it('preserves exact rIds across Chart + multi-part SmartArt + unparsed Chart + Embedded Media + Image edits', async () => {
    const base = createBlankDocument('Complex Protected Fixture');
    const bytes = await exportDocumentToPptxBytes(base);
    const zip = await JSZip.loadAsync(bytes);

    zip.file(
      'ppt/diagrams/data1.xml',
      `<dgm:dataModel xmlns:dgm="http://schemas.openxmlformats.org/drawingml/2006/diagram" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><dgm:ptLst><dgm:pt modelId="1" type="node"><dgm:t><a:p><a:r><a:t>Triage</a:t></a:r></a:p></dgm:t></dgm:pt></dgm:ptLst></dgm:dataModel>`
    );
    zip.file('ppt/diagrams/layout1.xml', '<dgm:layoutDef xmlns:dgm="http://schemas.openxmlformats.org/drawingml/2006/diagram"/>');
    zip.file('ppt/diagrams/quickStyle1.xml', '<dgm:styleDef xmlns:dgm="http://schemas.openxmlformats.org/drawingml/2006/diagram"/>');
    zip.file('ppt/diagrams/colors1.xml', '<dgm:colorsDef xmlns:dgm="http://schemas.openxmlformats.org/drawingml/2006/diagram"/>');
    zip.file(
      'ppt/charts/chart1.xml',
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <c:chart><c:plotArea><c:barChart><c:ser><c:tx><c:v>Cases</c:v></c:tx><c:cat><c:strRef><c:strCache><c:pt idx="0"><c:v>Jan</c:v></c:pt></c:strCache></c:strRef></c:cat><c:val><c:numRef><c:numCache><c:pt idx="0"><c:v>14</c:v></c:pt></c:numCache></c:numRef></c:val></c:ser></c:barChart></c:plotArea></c:chart>
</c:chartSpace>`
    );
    zip.file(
      'ppt/slides/_rels/slide1.xml.rels',
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/diagramData" Target="../diagrams/data1.xml"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/diagramLayout" Target="../diagrams/layout1.xml"/>
  <Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/diagramQuickStyle" Target="../diagrams/quickStyle1.xml"/>
  <Relationship Id="rId5" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart" Target="../charts/chart1.xml"/>
  <Relationship Id="rId6" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/diagramColors" Target="../diagrams/colors1.xml"/>
  <Relationship Id="rId7" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/video" Target="../media/ultrasound_clip.mp4"/>
</Relationships>`
    );
    zip.file('ppt/media/ultrasound_clip.mp4', new Uint8Array([0, 0, 0, 24]));
    zip.file(
      'ppt/slides/slide1.xml',
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>
    <p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="10" name="SmartArt Multi"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="635000" y="635000"/><a:ext cx="3000000" cy="2000000"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/diagram"><dgm:relIds xmlns:dgm="http://schemas.openxmlformats.org/drawingml/2006/diagram" r:dm="rId2" r:lo="rId3" r:qs="rId4" r:cs="rId6"/></a:graphicData></a:graphic></p:graphicFrame>
    <p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="11" name="Chart One"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="4000000" y="635000"/><a:ext cx="3000000" cy="2000000"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" r:id="rId5"/></a:graphicData></a:graphic></p:graphicFrame>
    <p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="12" name="Missing Chart Fallback"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="635000" y="3000000"/><a:ext cx="2000000" cy="1200000"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" r:id="rId99"/></a:graphicData></a:graphic></p:graphicFrame>
    <p:pic><p:nvPicPr><p:cNvPr id="13" name="Echo Cine Clip"/><p:cNvPicPr/><p:nvPr><a:videoFile r:link="rId7"/></p:nvPr></p:nvPicPr><p:blipFill><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr><a:xfrm><a:off x="4000000" y="3000000"/><a:ext cx="2000000" cy="1200000"/></a:xfrm></p:spPr></p:pic>
  </p:spTree></p:cSld>
</p:sld>`
    );

    const parsed = await parsePptxBuffer(await zip.generateAsync({ type: 'uint8array' }), {
      fileName: 'ComplexProtected.pptx',
      extension: 'pptx',
    });

    expect(parsed.slides[0].elements.some((e) => e.type === 'smartart')).toBe(true);
    expect(parsed.slides[0].elements.some((e) => e.type === 'chart')).toBe(true);
    expect(parsed.slides[0].elements.some((e) => e.type === 'unsupported' && e.name === 'Missing Chart Fallback')).toBe(true);
    expect(parsed.slides[0].elements.some((e) => e.type === 'media' && e.protectedUnsupported)).toBe(true);

    // Add a new image asset on the same slide and re-save: exact protected rIds must not collide!
    parsed.assets['new_img'] = {
      id: 'new_img',
      fileName: 'new.png',
      mimeType: 'image/png',
      dataBase64: SAMPLE_PNG_BASE64,
      width: 2,
      height: 2,
    };
    parsed.slides[0].elements.push({
      id: makeId('img'),
      type: 'image',
      name: 'Added Overlay',
      x: 40,
      y: 40,
      width: 100,
      height: 80,
      rotation: 0,
      opacity: 1,
      assetId: 'new_img',
      mimeType: 'image/png',
      naturalWidth: 2,
      naturalHeight: 2,
      crop: { top: 0, right: 0, bottom: 0, left: 0 },
      flipH: false,
      flipV: false,
      lockAspectRatio: true,
    });

    const resavedBytes = await exportDocumentToPptxBytes(parsed);
    const resavedZip = await JSZip.loadAsync(resavedBytes);
    const resavedRels = await resavedZip.file('ppt/slides/_rels/slide1.xml.rels')!.async('string');
    const contentTypes = await resavedZip.file('[Content_Types].xml')!.async('string');

    expect(resavedRels).toContain('Id="rId2"');
    expect(resavedRels).toContain('Target="../diagrams/data1.xml"');
    expect(resavedRels).toContain('Id="rId3"');
    expect(resavedRels).toContain('Id="rId4"');
    expect(resavedRels).toContain('Id="rId5"');
    expect(resavedRels).toContain('Target="../charts/chart1.xml"');
    expect(resavedRels).toContain('Id="rId6"');
    expect(resavedRels).toContain('Id="rId7"');
    expect(contentTypes).toContain('PartName="/ppt/diagrams/layout1.xml"');
    expect(contentTypes).toContain('PartName="/ppt/charts/chart1.xml"');

    const reparsed = await parsePptxBuffer(resavedBytes, { fileName: 'ComplexSaved.pptx', extension: 'pptx' });
    expect(reparsed.slides[0].elements.some((e) => e.type === 'chart')).toBe(true);
    expect(reparsed.slides[0].elements.some((e) => e.type === 'smartart')).toBe(true);
    expect(reparsed.slides[0].elements.some((e) => e.type === 'media')).toBe(true);
    expect(reparsed.slides[0].elements.some((e) => e.type === 'image')).toBe(true);
    expect(reparsed.slides[0].elements.some((e) => e.type === 'unsupported')).toBe(true);
  });

  it('applies radiologyFilter cleanly to PNG/JPEG/PDF exports while keeping annotations sharp and preloading group images', async () => {
    expect(buildRadiologyCssFilter({ brightness: 1, contrast: 1, invert: false, grayscale: false })).toBeUndefined();
    expect(buildRadiologyCssFilter({ brightness: 1.3, contrast: 1.5, invert: true, grayscale: true })).toBe(
      'brightness(1.3) contrast(1.5) grayscale(1) invert(1)'
    );

    const drawEvents: Array<{ filterAtDraw: string; kind: string }> = [];
    const createdCanvases: HTMLCanvasElement[] = [];
    const origDoc = (globalThis as { document?: unknown }).document;
    (globalThis as { document: unknown }).document = {
      createElement: () => {
        let currentFilter = 'none';
        const ctx = {
          save: () => {},
          restore: () => {},
          setTransform: () => {},
          translate: () => {},
          rotate: () => {},
          clearRect: () => {},
          fillRect: () => {},
          strokeRect: () => {},
          beginPath: () => {},
          closePath: () => {},
          rect: () => {},
          clip: () => {},
          arc: () => {},
          moveTo: () => {},
          lineTo: () => {
            drawEvents.push({ filterAtDraw: currentFilter, kind: 'pen-line' });
          },
          stroke: () => {},
          fill: () => {},
          setLineDash: () => {},
          fillText: () => {},
          measureText: (txt: string) => ({ width: txt.length * 6 }),
          drawImage: () => {
            drawEvents.push({ filterAtDraw: currentFilter, kind: 'drawImage' });
          },
          get filter() {
            return currentFilter;
          },
          set filter(v: string) {
            currentFilter = v;
          },
          strokeStyle: '#000',
          fillStyle: '#000',
          lineWidth: 1,
          globalAlpha: 1,
          font: '12px sans-serif',
          textAlign: 'left',
          textBaseline: 'alphabetic',
          imageSmoothingEnabled: true,
          imageSmoothingQuality: 'high',
        } as unknown as CanvasRenderingContext2D;
        const c = {
          width: 100,
          height: 100,
          getContext: () => ctx,
          toBlob: (cb: (b: Blob | null) => void, mime = 'image/png') => {
            cb(new Blob([Uint8Array.from(atob(SAMPLE_PNG_BASE64), (ch) => ch.charCodeAt(0))], { type: mime }));
          },
        } as unknown as HTMLCanvasElement;
        createdCanvases.push(c);
        return c;
      },
    };

    try {
      const doc = createBlankDocument('Filtered Export');
      doc.assets['grp_img'] = {
        id: 'grp_img',
        fileName: 'lung.png',
        mimeType: 'image/png',
        dataBase64: SAMPLE_PNG_BASE64,
      };
      doc.slides[0].elements = [
        {
          id: 'grp1',
          type: 'group',
          x: 40,
          y: 40,
          width: 200,
          height: 150,
          rotation: 0,
          opacity: 1,
          children: [
            {
              id: 'nested_img',
              type: 'image',
              x: 40,
              y: 40,
              width: 200,
              height: 150,
              rotation: 0,
              opacity: 1,
              assetId: 'grp_img',
              mimeType: 'image/png',
              naturalWidth: 2,
              naturalHeight: 2,
              crop: { top: 0, right: 0, bottom: 0, left: 0 },
              flipH: false,
              flipV: false,
              lockAspectRatio: true,
            },
          ],
        },
      ];

      const anns: AnnotationItem[] = [
        {
          id: 'ann_1',
          slideId: doc.slides[0].id,
          kind: 'pen',
          color: '#EF4444',
          thickness: 3,
          opacity: 1,
          temporary: false,
          points: [
            { x: 50, y: 50 },
            { x: 120, y: 110 },
          ],
          createdAt: 1,
        },
      ];

      const pngBytes = await exportSlideToImageBytes(doc, 0, 'png', 2, anns, {
        radiologyFilter: { brightness: 1.2, contrast: 1.4, invert: true, grayscale: false },
      });
      expect(pngBytes.byteLength).toBeGreaterThan(0);
      expect(drawEvents.some((e) => e.kind === 'drawImage' && e.filterAtDraw === 'brightness(1.2) contrast(1.4) invert(1)')).toBe(true);
      expect(drawEvents.some((e) => e.kind === 'pen-line' && e.filterAtDraw === 'none')).toBe(true);
      expect(createdCanvases.every((c) => c.width === 0 && c.height === 0)).toBe(true);

      const pdfBytes = await exportSlidesToPdfBytes(doc, {
        slideIndices: [0],
        scaleFactor: 2,
        includeAnnotations: true,
        annotationsBySlide: { [doc.slides[0].id]: anns },
        radiologyFilter: { brightness: 1, contrast: 1, invert: false, grayscale: true },
      });
      expect(pdfBytes.byteLength).toBeGreaterThan(100);
    } finally {
      if (origDoc === undefined) {
        delete (globalThis as { document?: unknown }).document;
      } else {
        (globalThis as { document?: unknown }).document = origDoc;
      }
    }
  });

  it('[BUG-18] enforces decompressed slide count, cumulative archive size, and per-XML bounds against zip bombs', async () => {
    // 1) Slide count > PPTX_LIMITS.MAX_SLIDES
    const manyIds = Array.from(
      { length: PPTX_LIMITS.MAX_SLIDES + 1 },
      (_, idx) => `<p:sldId id="${256 + idx}" r:id="rId1"/>`
    ).join('');
    const oversizedSlidesZip = new JSZip();
    oversizedSlidesZip.file(
      'ppt/presentation.xml',
      `<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldIdLst>${manyIds}</p:sldIdLst></p:presentation>`
    );
    const oversizedSlidesBuf = await oversizedSlidesZip.generateAsync({ type: 'uint8array' });
    await expect(parsePptxBuffer(oversizedSlidesBuf)).rejects.toThrow(/maximum supported slide count/i);

    // 2) Cumulative decompressed archive size limit enforced cleanly before allocating huge XML/assets
    const doc = createBlankDocument('NormalSmall');
    const validBytes = await exportDocumentToPptxBytes(doc);
    await expect(
      parsePptxBuffer(validBytes, { maxCumulativeBytes: 256 })
    ).rejects.toThrow(/exceeds maximum cumulative size/i);
  });
});
