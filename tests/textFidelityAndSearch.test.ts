import fs from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import { createBlankDocument, createParagraph, createTextElement } from '@engine/document/documentFactory';
import { PresentationSearchIndex, normalizeSearchText } from '@engine/document/searchIndex';
import { searchPresentation } from '@engine/document/searchEngine';
import { parsePdfBuffer, reconstructPdfPageReadingOrder, releasePdfBundle } from '@engine/parser/pdfParser';
import { parsePptxBuffer } from '@engine/parser/pptxParser';
import { computeTextBoxLayout, type TextMeasureLike } from '@engine/renderer/slideRenderer';
import { matchesAction, resolveShortcuts } from '@shared/shortcuts';
import type { AnnotationItem } from '@shared/documentModel';

function makeMockCtx(): TextMeasureLike {
  let activeFontSize = 16;
  return {
    get font() {
      return `${activeFontSize}px sans-serif`;
    },
    set font(val: string) {
      const m = /(\d+(?:\.\d+)?)px/.exec(val);
      if (m) activeFontSize = Number(m[1]);
    },
    measureText(text: string) {
      return {
        width: text.length * activeFontSize * 0.55,
        fontBoundingBoxAscent: activeFontSize * 0.85,
        actualBoundingBoxAscent: activeFontSize * 0.82,
      };
    },
  };
}

async function buildInheritedPlaceholderPptx(): Promise<Uint8Array> {
  const zip = new JSZip();

  zip.file(
    '[Content_Types].xml',
    `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>
  <Override PartName="/ppt/slides/slide1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>
  <Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/>
  <Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/>
  <Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>
</Types>`
  );

  zip.file(
    '_rels/.rels',
    `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/>
</Relationships>`
  );

  zip.file(
    'ppt/presentation.xml',
    `<?xml version="1.0" encoding="UTF-8"?>
<p:presentation xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
                xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
                xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>
  <p:sldIdLst><p:sldId id="256" r:id="rId2"/></p:sldIdLst>
  <p:sldSz cx="12192000" cy="6858000"/>
</p:presentation>`
  );

  zip.file(
    'ppt/_rels/presentation.xml.rels',
    `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="slideMasters/slideMaster1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="theme/theme1.xml"/>
</Relationships>`
  );

  zip.file(
    'ppt/theme/theme1.xml',
    `<?xml version="1.0" encoding="UTF-8"?>
<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Office">
  <a:themeElements>
    <a:clrScheme name="Office">
      <a:dk1><a:srgbClr val="111827"/></a:dk1>
      <a:lt1><a:srgbClr val="FFFFFF"/></a:lt1>
      <a:dk2><a:srgbClr val="1F2937"/></a:dk2>
      <a:lt2><a:srgbClr val="F3F4F6"/></a:lt2>
      <a:accent1><a:srgbClr val="2563EB"/></a:accent1>
      <a:accent2><a:srgbClr val="D97706"/></a:accent2>
      <a:accent3><a:srgbClr val="059669"/></a:accent3>
      <a:accent4><a:srgbClr val="7C3AED"/></a:accent4>
      <a:accent5><a:srgbClr val="DB2777"/></a:accent5>
      <a:accent6><a:srgbClr val="0891B2"/></a:accent6>
      <a:hlink><a:srgbClr val="2563EB"/></a:hlink>
      <a:folHlink><a:srgbClr val="7C3AED"/></a:folHlink>
    </a:clrScheme>
    <a:fontScheme name="Office">
      <a:majorFont><a:latin typeface="Calibri"/><a:ea typeface=""/><a:cs typeface="Tahoma"/></a:majorFont>
      <a:minorFont><a:latin typeface="Calibri"/><a:ea typeface=""/><a:cs typeface="Tahoma"/></a:minorFont>
    </a:fontScheme>
    <a:fmtScheme name="Office"><a:fillStyleLst/><a:lnStyleLst/><a:effectStyleLst/><a:bgFillStyleLst/></a:fmtScheme>
  </a:themeElements>
</a:theme>`
  );

  zip.file(
    'ppt/slideMasters/slideMaster1.xml',
    `<?xml version="1.0" encoding="UTF-8"?>
<p:sldMaster xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
             xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
             xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld>
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr/>
    </p:spTree>
  </p:cSld>
  <p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>
  <p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst>
  <p:txStyles>
    <p:titleStyle>
      <a:lvl1pPr algn="ctr"><a:defRPr sz="4400" b="1"><a:solidFill><a:schemeClr val="accent1"/></a:solidFill></a:defRPr></a:lvl1pPr>
    </p:titleStyle>
    <p:bodyStyle>
      <a:lvl1pPr><a:defRPr sz="2400"/></a:lvl1pPr>
    </p:bodyStyle>
  </p:txStyles>
</p:sldMaster>`
  );

  zip.file(
    'ppt/slideMasters/_rels/slideMaster1.xml.rels',
    `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>
</Relationships>`
  );

  zip.file(
    'ppt/slideLayouts/slideLayout1.xml',
    `<?xml version="1.0" encoding="UTF-8"?>
<p:sldLayout xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
             xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"
             type="title">
  <p:cSld>
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr/>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="2" name="Center Title"/><p:cNvSpPr/><p:nvPr><p:ph type="ctrTitle"/></p:nvPr></p:nvSpPr>
        <p:spPr><a:xfrm><a:off x="914400" y="1200000"/><a:ext cx="10363200" cy="1800000"/></a:xfrm></p:spPr>
      </p:sp>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="3" name="Subtitle"/><p:cNvSpPr/><p:nvPr><p:ph type="subTitle" idx="1"/></p:nvPr></p:nvSpPr>
        <p:spPr><a:xfrm><a:off x="1200000" y="3400000"/><a:ext cx="9792000" cy="1400000"/></a:xfrm></p:spPr>
        <p:txBody>
          <a:bodyPr/>
          <a:lstStyle><a:lvl1pPr algn="ctr"><a:defRPr sz="2200"/></a:lvl1pPr></a:lstStyle>
          <a:p><a:endParaRPr/></a:p>
        </p:txBody>
      </p:sp>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="4" name="Footer"/><p:cNvSpPr/><p:nvPr><p:ph type="ftr" idx="11"/></p:nvPr></p:nvSpPr>
        <p:spPr><a:xfrm><a:off x="3000000" y="6200000"/><a:ext cx="6192000" cy="400000"/></a:xfrm></p:spPr>
      </p:sp>
    </p:spTree>
  </p:cSld>
</p:sldLayout>`
  );

  zip.file(
    'ppt/slideLayouts/_rels/slideLayout1.xml.rels',
    `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="../slideMasters/slideMaster1.xml"/>
</Relationships>`
  );

  // Slide 1 intentionally omits <a:xfrm> on all three placeholders and tests normAutofit, spcPts/spcPct, and nested grpSp
  zip.file(
    'ppt/slides/slide1.xml',
    `<?xml version="1.0" encoding="UTF-8"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
       xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld>
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr/>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="2" name="Title 1"/><p:cNvSpPr/><p:nvPr><p:ph type="ctrTitle"/></p:nvPr></p:nvSpPr>
        <p:spPr/>
        <p:txBody>
          <a:bodyPr><a:normAutofit fontScale="80000" lnSpcReduction="10000"/></a:bodyPr>
          <a:lstStyle/>
          <a:p><a:pPr><a:lnSpc><a:spcPct val="150000"/></a:lnSpc></a:pPr><a:r><a:t>Smart Classroom Title</a:t></a:r></a:p>
        </p:txBody>
      </p:sp>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="3" name="Subtitle 2"/><p:cNvSpPr/><p:nvPr><p:ph type="subTitle" idx="1"/></p:nvPr></p:nvSpPr>
        <p:spPr/>
        <p:txBody>
          <a:bodyPr/>
          <a:lstStyle/>
          <a:p><a:pPr><a:lnSpc><a:spcPts val="2600"/></a:lnSpc></a:pPr><a:r><a:t>Subtitle inherited geometry</a:t></a:r></a:p>
        </p:txBody>
      </p:sp>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="4" name="Footer 3"/><p:cNvSpPr/><p:nvPr><p:ph type="ftr" idx="11"/></p:nvPr></p:nvSpPr>
        <p:spPr/>
        <p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr sz="900"/><a:t>Small 9pt Footer</a:t></a:r></a:p></p:txBody>
      </p:sp>
      <p:grpSp>
        <p:nvGrpSpPr><p:cNvPr id="10" name="OuterGrp"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
        <p:grpSpPr><a:xfrm><a:off x="635000" y="5080000"/><a:ext cx="3810000" cy="635000"/><a:chOff x="0" y="0"/><a:chExt cx="3810000" cy="635000"/></a:xfrm></p:grpSpPr>
        <p:grpSp>
          <p:nvGrpSpPr><p:cNvPr id="11" name="InnerGrp"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
          <p:grpSpPr><a:xfrm><a:off x="635000" y="0"/><a:ext cx="2540000" cy="635000"/><a:chOff x="0" y="0"/><a:chExt cx="2540000" cy="635000"/></a:xfrm></p:grpSpPr>
          <p:sp>
            <p:nvSpPr><p:cNvPr id="12" name="Nested Label"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
            <p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="1270000" cy="317500"/></a:xfrm></p:spPr>
            <p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>Nested Group Text</a:t></a:r></a:p></p:txBody>
          </p:sp>
        </p:grpSp>
      </p:grpSp>
    </p:spTree>
  </p:cSld>
</p:sld>`
  );

  zip.file(
    'ppt/slides/_rels/slide1.xml.rels',
    `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>
</Relationships>`
  );

  return zip.generateAsync({ type: 'uint8array' });
}

describe('Task B — Text Fidelity, RTL/Arabic Layout & Global Search', () => {
  it('inherits placeholder geometry & styles on Slide 1 without overlapping at (0,0)', async () => {
    const bytes = await buildInheritedPlaceholderPptx();
    const doc = await parsePptxBuffer(bytes, { fileName: 'inherited.pptx' });
    const slide1 = doc.slides[0];

    const titleEl = slide1.elements.find((e) => e.name === 'Title 1');
    const subEl = slide1.elements.find((e) => e.name === 'Subtitle 2');
    const footerEl = slide1.elements.find((e) => e.name === 'Footer 3');

    expect(titleEl && titleEl.type === 'text').toBe(true);
    expect(subEl && subEl.type === 'text').toBe(true);
    expect(footerEl && footerEl.type === 'text').toBe(true);
    if (titleEl?.type !== 'text' || subEl?.type !== 'text' || footerEl?.type !== 'text') return;

    // Inherited distinct coordinates instead of stacked (0,0,100,40)
    expect(titleEl.y).toBeGreaterThan(50);
    expect(titleEl.y + titleEl.height).toBeLessThanOrEqual(subEl.y + 1);
    expect(subEl.y + subEl.height).toBeLessThanOrEqual(footerEl.y + 1);

    // Master txStyles inheritance & autofit & spacing
    expect(titleEl.paragraphs[0].runs[0].fontSize).toBe(44);
    expect(titleEl.paragraphs[0].runs[0].bold).toBe(true);
    expect(titleEl.paragraphs[0].lineSpacing).toBeCloseTo(1.5, 3);
    expect(titleEl.textStyle.fontScale).toBeCloseTo(0.8, 3);
    expect(titleEl.textStyle.lnSpcReduction).toBeCloseTo(0.1, 3);

    expect(subEl.paragraphs[0].runs[0].fontSize).toBe(22);
    expect(subEl.paragraphs[0].exactLineSpacingPt).toBeCloseTo(26, 3);
    expect(footerEl.paragraphs[0].runs[0].fontSize).toBe(9);

    // Nested grpSp recursion maps outer (50pt) + inner (50pt) = 100pt X
    const outerGrp = slide1.elements.find((e) => e.type === 'group');
    expect(outerGrp?.type).toBe('group');
    if (outerGrp?.type === 'group') {
      const innerGrp = outerGrp.children[0];
      expect(innerGrp?.type).toBe('group');
      if (innerGrp?.type === 'group') {
        expect(innerGrp.children[0].x).toBeCloseTo(100, 1);
      }
    }
  });

  it('lays out Arabic RTL visual runs, right bullets, and 9pt captions accurately without overlap', () => {
    const ctx = makeMockCtx();
    const para = createParagraph('أولاً ', {
      fontSize: 18,
      listType: 'bullet',
      rtl: true,
    });
    para.runs.push({
      id: 'r2',
      text: 'ثانياً',
      fontFamily: 'Tahoma',
      fontSize: 18,
      color: '#111827',
    });

    const layout = computeTextBoxLayout(
      ctx,
      [para],
      { x: 100, y: 50, width: 400, height: 120 },
      {
        verticalAlign: 'top',
        paddingLeft: 10,
        paddingRight: 10,
        paddingTop: 8,
        paddingBottom: 8,
        boxRtl: true,
      }
    );

    expect(layout.measuredLines.length).toBe(1);
    const line = layout.measuredLines[0];
    expect(line.isRtl).toBe(true);
    expect(line.bulletX).toBeGreaterThan(line.segments[0].x);
    // In RTL visual order, logical first run sits to the RIGHT of logical second run
    const segFirst = line.segments.find((s) => s.text.includes('أولاً'));
    const segSecond = line.segments.find((s) => s.text.includes('ثانياً'));
    expect(segFirst && segSecond).toBeTruthy();
    if (segFirst && segSecond) {
      expect(segFirst.x).toBeGreaterThan(segSecond.x);
    }

    // Small 9pt text does NOT get inflated to 12pt
    const capPara = createParagraph('Tiny 9pt caption', { fontSize: 9 });
    const capPara2 = createParagraph('Second line caption', { fontSize: 9 });
    const capLayout = computeTextBoxLayout(
      ctx,
      [capPara, capPara2],
      { x: 0, y: 0, width: 300, height: 100 },
      { verticalAlign: 'top', paddingLeft: 4, paddingRight: 4, paddingTop: 4, paddingBottom: 4 }
    );
    expect(capLayout.measuredLines[0].maxFontSize).toBe(9);
    expect(capLayout.measuredLines[0].height).toBeGreaterThanOrEqual(9 * 1.08);
  });

  it('normalizes Arabic text with index preservation and searches tables, groups, smartart, charts, notes & annotations', () => {
    const norm = normalizeSearchText('أَحْمَدُ في مستشفى مدرسة', { arabicNormalization: true });
    expect(norm.normalized).toBe('احمد في مستشفي مدرسه');
    expect(norm.indexMap.length).toBe(norm.normalized.length);

    const doc = createBlankDocument('Search Test');
    const slide1 = doc.slides[0];
    slide1.notes = 'ملاحظة: راجع حالة أَحْمَدُ في القسم';
    // Deliberately put bottom element first in elements array to test reading-order sort
    const bottomEl = createTextElement(40, 380, 300, 40, 'Bottom Element');
    const topEl = createTextElement(40, 40, 300, 40, 'Top أَحْمَدُ Element');
    slide1.elements = [
      bottomEl,
      topEl,
      {
        id: 'tbl-1',
        type: 'table',
        name: 'Vitals',
        x: 40,
        y: 120,
        width: 300,
        height: 80,
        rotation: 0,
        opacity: 1,
        rows: [[{ id: 'c1', text: 'HbA1c 7.2' }, { id: 'c2', text: 'مستشفى الجامعة' }]],
        colWidths: [0.5, 0.5],
        rowHeights: [1],
        borderColor: '#cbd5e1',
        borderWidth: 1,
      },
      {
        id: 'chart-1',
        type: 'chart',
        name: 'Scores',
        chartKind: 'bar',
        title: 'Outcome Metric Alpha',
        categories: ['Week1'],
        series: [{ name: 'CohortBeta', values: [12], color: '#2563eb' }],
        x: 40,
        y: 220,
        width: 240,
        height: 80,
        rotation: 0,
        opacity: 1,
      },
      {
        id: 'sa-1',
        type: 'smartart',
        name: 'Flow',
        layoutName: 'process',
        nodes: [{ id: 'n1', text: 'Diagnosis Step', level: 0 }],
        x: 360,
        y: 120,
        width: 200,
        height: 80,
        rotation: 0,
        opacity: 1,
      },
    ];

    const annotationsBySlide: Record<string, AnnotationItem[]> = {
      [slide1.id]: [
        {
          id: 'pin-1',
          slideId: slide1.id,
          kind: 'pin',
          pinNumber: 3,
          points: [{ x: 150, y: 150 }],
          text: 'Check school مدرسة follow-up',
          revealed: true,
          temporary: false,
          color: '#f59e0b',
          thickness: 2,
          opacity: 1,
          createdAt: Date.now(),
        },
      ],
    };

    const idx = new PresentationSearchIndex();
    const resArabic = idx.search(doc, 'احمد', {
      includeNotes: true,
      includeAnnotations: true,
      arabicNormalization: true,
      annotationsBySlide,
    });
    expect(resArabic.hits.length).toBe(2);
    expect(resArabic.hits[0].source).toBe('element');
    expect(resArabic.hits[0].snippet.slice(resArabic.hits[0].snippetHighlightStart, resArabic.hits[0].snippetHighlightEnd)).toContain('أَحْمَد');
    expect(resArabic.hits[1].source).toBe('notes');

    // Backward-compatible searchPresentation + Arabic normalization
    const compatHits = searchPresentation(doc, 'مستشفي');
    expect(compatHits.some((h) => h.elementId === 'tbl-1')).toBe(true);

    // Table, Chart, SmartArt, and Annotation hits
    expect(idx.search(doc, 'CohortBeta').hits[0].elementId).toBe('chart-1');
    expect(idx.search(doc, 'Diagnosis Step').hits[0].elementId).toBe('sa-1');
    expect(
      idx.search(doc, 'مدرسه', { includeAnnotations: true, annotationsBySlide }).hits.some(
        (h) => h.source === 'annotation'
      )
    ).toBe(true);

    // Turning Arabic normalization OFF prevents matching diacritized hamza
    const strict = idx.search(doc, 'احمد', { arabicNormalization: false });
    expect(strict.hits.length).toBe(0);

    // Exact phrase boundary check
    expect(idx.search(doc, 'Metric', { exactPhrase: true }).hits.length).toBe(1);
    expect(idx.search(doc, 'Metri', { exactPhrase: true }).hits.length).toBe(0);
  });

  it('indexes 120-slide deck asynchronously in non-blocking chunks', async () => {
    const samplePath = path.resolve(process.cwd(), 'samples', 'Large_120_Slides_Deck.pptx');
    const bytes = new Uint8Array(fs.readFileSync(samplePath));
    const doc = await parsePptxBuffer(bytes, { fileName: 'Large_120_Slides_Deck.pptx' });
    expect(doc.slides.length).toBe(120);

    const idx = new PresentationSearchIndex();
    const progressSteps: number[] = [];
    await idx.buildIndexAsync(doc, undefined, 0, (done) => {
      progressSteps.push(done);
    });

    expect(progressSteps.length).toBeGreaterThanOrEqual(4);
    expect(progressSteps[progressSteps.length - 1]).toBe(120);

    const res = idx.search(doc, 'Slide');
    expect(res.hits.length).toBeGreaterThan(0);
  });

  it('reconstructs PDF reading order and flags scanned image-only PDFs cleanly', async () => {
    const ordered = reconstructPdfPageReadingOrder([
      { str: 'World', transform: [1, 0, 0, 1, 140, 700] },
      { str: 'Footer note', transform: [1, 0, 0, 1, 72, 120] },
      { str: 'Hello', transform: [1, 0, 0, 1, 72, 701] },
      { str: 'Header Title', transform: [1, 0, 0, 1, 72, 760] },
    ]);
    expect(ordered).toBe('Header Title\nHello World\nFooter note');

    const pdf = await PDFDocument.create();
    pdf.addPage([612, 792]);
    const blankBytes = await pdf.save();
    const parsed = await parsePdfBuffer(blankBytes, { fileName: 'scanned-mock.pdf' });
    try {
      expect(parsed.slides[0].pdfHasSelectableText).toBe(false);
      expect(parsed.warnings.some((w) => w.code === 'PDF_NO_SELECTABLE_TEXT')).toBe(true);
    } finally {
      await releasePdfBundle(parsed.id);
    }
  });

  it('maps Cmd/Ctrl+F to findInPresentation without colliding with bare F toggleAllPanels', () => {
    const keymap = resolveShortcuts();
    const makeEvt = (opts: { code: string; metaKey?: boolean; ctrlKey?: boolean }) =>
      ({
        code: opts.code,
        key: opts.code.replace('Key', '').toLowerCase(),
        metaKey: Boolean(opts.metaKey),
        ctrlKey: Boolean(opts.ctrlKey),
        altKey: false,
        shiftKey: false,
      }) as KeyboardEvent;

    expect(matchesAction(makeEvt({ code: 'KeyF', ctrlKey: true }), 'findInPresentation', keymap)).toBe(true);
    expect(matchesAction(makeEvt({ code: 'KeyF', metaKey: true }), 'findInPresentation', keymap)).toBe(true);
    expect(matchesAction(makeEvt({ code: 'KeyF' }), 'findInPresentation', keymap)).toBe(false);

    expect(matchesAction(makeEvt({ code: 'KeyF' }), 'toggleAllPanels', keymap)).toBe(true);
    expect(matchesAction(makeEvt({ code: 'KeyF', ctrlKey: true }), 'toggleAllPanels', keymap)).toBe(false);
  });
});
