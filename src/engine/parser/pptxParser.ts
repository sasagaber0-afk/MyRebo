import JSZip from 'jszip';
import {
  createDefaultTheme,
  createEmptyTextStyle,
  DEFAULT_SLIDE_HEIGHT,
  DEFAULT_SLIDE_WIDTH,
  emuToPt,
  type ChartElement,
  type CompatibilityWarning,
  type FillStyle,
  type GroupElement,
  type ImageElement,
  type LineConnectorElement,
  type MediaAsset,
  type PresentationTheme,
  type ShapeElement,
  type ShapeKind,
  type SlideBackground,
  type SlideElement,
  type SlideFlowDocument,
  type SlideLayoutKind,
  type SlideModel,
  type SlideSection,
  type SmartArtElement,
  type SourceFormat,
  type StrokeStyle,
  type TableCell,
  type TableElement,
  type TextElement,
  type TextParagraph,
  type TextRun,
} from '@shared/documentModel';
import { makeId } from '@engine/document/documentFactory';
import { extractSlideTitle } from '@engine/document/searchEngine';
import {
  findDescendants,
  findFirstDescendant,
  getAttr,
  getChildElements,
  getFirstChild,
  getIntAttr,
  getLocalName,
  parseXml,
  resolveOoxmlColor,
  resolveZipPath,
  serializeXml,
} from './xmlUtils';

const MIME_BY_EXT: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  svg: 'image/svg+xml',
  webp: 'image/webp',
  gif: 'image/gif',
  bmp: 'image/bmp',
};

function mapPresetGeometry(prst: string | null): ShapeKind {
  switch (prst) {
    case 'roundRect':
    case 'snip1Rect':
    case 'round1Rect':
    case 'round2SameRect':
      return 'roundRect';
    case 'ellipse':
      return 'ellipse';
    case 'triangle':
    case 'rtTriangle':
      return 'triangle';
    case 'diamond':
      return 'diamond';
    case 'pentagon':
    case 'homePlate':
      return 'pentagon';
    case 'hexagon':
      return 'hexagon';
    case 'star5':
    case 'star4':
    case 'star6':
      return 'star5';
    case 'rightArrow':
      return 'rightArrow';
    case 'leftArrow':
      return 'leftArrow';
    case 'upArrow':
      return 'upArrow';
    case 'downArrow':
      return 'downArrow';
    case 'leftRightArrow':
      return 'doubleArrow';
    case 'wedgeRectCallout':
    case 'wedgeRoundRectCallout':
    case 'wedgeEllipseCallout':
      return 'callout';
    case 'cloud':
    case 'cloudCallout':
      return 'cloud';
    default:
      return 'rect';
  }
}

function mapLayoutKind(layoutName: string): SlideLayoutKind {
  const lower = layoutName.toLowerCase();
  if (lower.includes('title slide') || lower === 'title') return 'title';
  if (lower.includes('section')) return 'sectionHeader';
  if (lower.includes('two content')) return 'twoContent';
  if (lower.includes('comparison')) return 'comparison';
  if (lower.includes('title only')) return 'titleOnly';
  if (lower.includes('picture')) return 'pictureWithCaption';
  if (lower.includes('blank')) return 'blank';
  return 'titleAndContent';
}

async function parseRels(zip: JSZip, partPath: string): Promise<Record<string, string>> {
  const dir = partPath.includes('/') ? partPath.slice(0, partPath.lastIndexOf('/')) : '';
  const file = partPath.includes('/') ? partPath.slice(partPath.lastIndexOf('/') + 1) : partPath;
  const relsPath = dir ? `${dir}/_rels/${file}.rels` : `_rels/${file}.rels`;
  const entry = zip.file(relsPath);
  const map: Record<string, string> = {};
  if (!entry) return map;
  const xml = parseXml(await entry.async('string'));
  for (const rel of findDescendants(xml, 'Relationship')) {
    const id = getAttr(rel, 'Id');
    const target = getAttr(rel, 'Target');
    if (id && target) {
      map[id] = getAttr(rel, 'TargetMode') === 'External' ? target : resolveZipPath(partPath, target);
    }
  }
  return map;
}

async function parseTheme(zip: JSZip): Promise<PresentationTheme> {
  const theme = createDefaultTheme();
  const themeFile = zip.file('ppt/theme/theme1.xml');
  if (!themeFile) return theme;
  const xml = parseXml(await themeFile.async('string'));
  const clrScheme = findFirstDescendant(xml, 'clrScheme');
  if (clrScheme) {
    const name = getAttr(clrScheme, 'name');
    if (name) theme.name = name;
    const keys: Array<keyof PresentationTheme['colors']> = [
      'dk1',
      'lt1',
      'dk2',
      'lt2',
      'accent1',
      'accent2',
      'accent3',
      'accent4',
      'accent5',
      'accent6',
    ];
    for (const k of keys) {
      const node = getFirstChild(clrScheme, k);
      if (node) {
        const srgb = getFirstChild(node, 'srgbClr');
        const sys = getFirstChild(node, 'sysClr');
        const val = getAttr(srgb, 'val') ?? getAttr(sys, 'lastClr');
        if (val) theme.colors[k] = `#${val.toUpperCase()}`;
      }
    }
  }
  const major = findFirstDescendant(xml, 'majorFont');
  const minor = findFirstDescendant(xml, 'minorFont');
  const majorLatin = major ? getFirstChild(major, 'latin') : null;
  const minorLatin = minor ? getFirstChild(minor, 'latin') : null;
  const mjFace = getAttr(majorLatin, 'typeface');
  const mnFace = getAttr(minorLatin, 'typeface');
  if (mjFace) theme.majorFont = mjFace;
  if (mnFace) theme.minorFont = mnFace;
  return theme;
}

function parseFill(spPr: Element | null, theme: PresentationTheme): FillStyle {
  if (!spPr) return { type: 'none' };
  if (getFirstChild(spPr, 'noFill')) return { type: 'none' };
  const solid = getFirstChild(spPr, 'solidFill');
  if (solid) {
    const { color, opacity } = resolveOoxmlColor(solid, theme, theme.colors.accent1);
    return { type: 'solid', color, opacity };
  }
  const grad = getFirstChild(spPr, 'gradFill');
  if (grad) {
    const stops: Array<{ offset: number; color: string }> = [];
    for (const gs of findDescendants(grad, 'gs')) {
      const pos = getIntAttr(gs, 'pos', 0) / 100000;
      const { color } = resolveOoxmlColor(gs, theme, theme.colors.accent1);
      stops.push({ offset: pos, color });
    }
    const lin = getFirstChild(grad, 'lin');
    const angle = lin ? Math.round(getIntAttr(lin, 'ang', 0) / 60000) : 90;
    return {
      type: 'gradient',
      color: stops[0]?.color ?? theme.colors.accent1,
      gradientAngle: angle,
      gradientStops: stops.length >= 2 ? stops : [{ offset: 0, color: theme.colors.accent1 }, { offset: 1, color: theme.colors.lt1 }],
      opacity: 1,
    };
  }
  return { type: 'none' };
}

function parseStroke(spPr: Element | null, theme: PresentationTheme): StrokeStyle | undefined {
  if (!spPr) return undefined;
  const ln = getFirstChild(spPr, 'ln');
  if (!ln) return undefined;
  if (getFirstChild(ln, 'noFill')) return undefined;
  const wEmu = getIntAttr(ln, 'w', 12700);
  const width = Math.max(0.5, emuToPt(wEmu));
  const solid = getFirstChild(ln, 'solidFill');
  const { color, opacity } = resolveOoxmlColor(solid, theme, theme.colors.dk1);
  const prstDash = getFirstChild(ln, 'prstDash');
  const dashVal = getAttr(prstDash, 'val');
  const dash: StrokeStyle['dash'] =
    dashVal === 'dot' || dashVal === 'sysDot'
      ? 'dotted'
      : dashVal && dashVal !== 'solid'
      ? 'dashed'
      : 'solid';
  return { color, width, opacity, dash };
}

function parseXfrm(spPr: Element | null): {
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
  flipH: boolean;
  flipV: boolean;
} {
  const xfrm = spPr ? getFirstChild(spPr, 'xfrm') : null;
  if (!xfrm) return { x: 0, y: 0, width: 100, height: 40, rotation: 0, flipH: false, flipV: false };
  const off = getFirstChild(xfrm, 'off');
  const ext = getFirstChild(xfrm, 'ext');
  const x = emuToPt(getIntAttr(off, 'x', 0));
  const y = emuToPt(getIntAttr(off, 'y', 0));
  const width = Math.max(2, emuToPt(getIntAttr(ext, 'cx', 1270000)));
  const height = Math.max(2, emuToPt(getIntAttr(ext, 'cy', 508000)));
  const rotRaw = getIntAttr(xfrm, 'rot', 0);
  const rotation = ((rotRaw / 60000) % 360 + 360) % 360;
  const flipH = getAttr(xfrm, 'flipH') === '1';
  const flipV = getAttr(xfrm, 'flipV') === '1';
  return { x, y, width, height, rotation, flipH, flipV };
}

function parseParagraphs(
  txBody: Element | null,
  theme: PresentationTheme,
  rels: Record<string, string>,
  defaultFontSize = 18,
  defaultColor = '#0F172A'
): { paragraphs: TextParagraph[]; verticalAlign: 'top' | 'middle' | 'bottom'; direction: 'ltr' | 'rtl' } {
  if (!txBody) {
    return { paragraphs: [], verticalAlign: 'top', direction: 'ltr' };
  }
  const bodyPr = getFirstChild(txBody, 'bodyPr');
  const anchor = getAttr(bodyPr, 'anchor');
  const verticalAlign: 'top' | 'middle' | 'bottom' =
    anchor === 'ctr' ? 'middle' : anchor === 'b' ? 'bottom' : 'top';
  const bodyRtl = getAttr(bodyPr, 'rtlCol') === '1';

  const paragraphs: TextParagraph[] = [];
  for (const pNode of getChildElements(txBody, 'p')) {
    const pPr = getFirstChild(pNode, 'pPr');
    const algn = getAttr(pPr, 'algn');
    const align: TextParagraph['align'] =
      algn === 'ctr' ? 'center' : algn === 'r' ? 'right' : algn === 'just' ? 'justify' : 'left';
    const level = getIntAttr(pPr, 'lvl', 0);
    const rtl = getAttr(pPr, 'rtl') === '1' || bodyRtl;

    let listType: TextParagraph['listType'] = 'none';
    let bulletChar: string | undefined;
    if (pPr) {
      if (getFirstChild(pPr, 'buAutoNum')) listType = 'number';
      else if (getFirstChild(pPr, 'buChar')) {
        listType = 'bullet';
        bulletChar = getAttr(getFirstChild(pPr, 'buChar'), 'char') ?? '•';
      } else if (getFirstChild(pPr, 'buNone')) {
        listType = 'none';
      }
    }

    let lineSpacing = 1.2;
    const lnSpc = pPr ? getFirstChild(pPr, 'lnSpc') : null;
    const spcPct = lnSpc ? getFirstChild(lnSpc, 'spcPct') : null;
    if (spcPct) {
      lineSpacing = Math.max(0.8, getIntAttr(spcPct, 'val', 120000) / 100000);
    }

    let spaceBefore = 0;
    const spcBef = pPr ? getFirstChild(pPr, 'spcBef') : null;
    const befPts = spcBef ? getFirstChild(spcBef, 'spcPts') : null;
    if (befPts) spaceBefore = getIntAttr(befPts, 'val', 0) / 100;

    let spaceAfter = 4;
    const spcAft = pPr ? getFirstChild(pPr, 'spcAft') : null;
    const aftPts = spcAft ? getFirstChild(spcAft, 'spcPts') : null;
    if (aftPts) spaceAfter = getIntAttr(aftPts, 'val', 400) / 100;

    const runs: TextRun[] = [];
    for (const child of getChildElements(pNode)) {
      const tag = getLocalName(child);
      if (tag === 'r' || tag === 'fld') {
        const rPr = getFirstChild(child, 'rPr');
        const tNode = getFirstChild(child, 't');
        const text = tNode?.textContent ?? '';
        const sz = getIntAttr(rPr, 'sz', defaultFontSize * 100);
        const fontSize = Math.max(6, sz / 100);
        const bold = getAttr(rPr, 'b') === '1';
        const italic = getAttr(rPr, 'i') === '1';
        const uAttr = getAttr(rPr, 'u');
        const underline = Boolean(uAttr && uAttr !== 'none');
        const strikeAttr = getAttr(rPr, 'strike');
        const strikethrough = Boolean(strikeAttr && strikeAttr !== 'noStrike');

        const latin = rPr ? getFirstChild(rPr, 'latin') : null;
        let fontFamily = getAttr(latin, 'typeface') ?? theme.minorFont;
        if (fontFamily === '+mj-lt') fontFamily = theme.majorFont;
        if (fontFamily === '+mn-lt') fontFamily = theme.minorFont;

        const solid = rPr ? getFirstChild(rPr, 'solidFill') : null;
        const { color } = solid
          ? resolveOoxmlColor(solid, theme, defaultColor)
          : { color: defaultColor };

        const highlightNode = rPr ? getFirstChild(rPr, 'highlight') : null;
        const highlightColor = highlightNode
          ? resolveOoxmlColor(highlightNode, theme, '#FEF08A').color
          : undefined;

        let hyperlink: TextRun['hyperlink'];
        const hlinkClick = rPr ? getFirstChild(rPr, 'hlinkClick') : null;
        if (hlinkClick) {
          const rId = getAttr(hlinkClick, 'id');
          const action = getAttr(hlinkClick, 'action') ?? '';
          const target = rId ? rels[rId] : undefined;
          if (action.includes('hlinksldjump') && target) {
            hyperlink = { type: 'slide', target, tooltip: getAttr(hlinkClick, 'tooltip') ?? undefined };
          } else if (target && /^https?:|^mailto:/i.test(target)) {
            hyperlink = { type: 'url', target, tooltip: getAttr(hlinkClick, 'tooltip') ?? undefined };
          }
        }

        runs.push({
          id: makeId('r'),
          text,
          fontFamily,
          fontSize,
          bold,
          italic,
          underline,
          strikethrough,
          color,
          highlightColor,
          hyperlink,
        });
      } else if (tag === 'br') {
        runs.push({
          id: makeId('r'),
          text: '\n',
          fontFamily: theme.minorFont,
          fontSize: defaultFontSize,
          color: defaultColor,
        });
      }
    }

    if (runs.length === 0) {
      runs.push({
        id: makeId('r'),
        text: '',
        fontFamily: theme.minorFont,
        fontSize: defaultFontSize,
        color: defaultColor,
      });
    }

    paragraphs.push({
      id: makeId('p'),
      runs,
      align,
      listType,
      bulletChar,
      level,
      lineSpacing,
      spaceBefore,
      spaceAfter,
      rtl,
    });
  }

  return { paragraphs, verticalAlign, direction: bodyRtl ? 'rtl' : 'ltr' };
}

async function ensureImageAsset(
  zip: JSZip,
  mediaPath: string,
  assets: Record<string, MediaAsset>,
  pathToAssetId: Map<string, string>
): Promise<{ assetId: string; mimeType: string } | null> {
  const existingId = pathToAssetId.get(mediaPath);
  if (existingId && assets[existingId]) {
    return { assetId: existingId, mimeType: assets[existingId].mimeType };
  }
  const file = zip.file(mediaPath);
  if (!file) return null;
  const ext = mediaPath.split('.').pop()?.toLowerCase() ?? 'png';
  const mimeType = MIME_BY_EXT[ext] ?? 'image/png';
  const base64 = await file.async('base64');
  const assetId = makeId('asset');
  assets[assetId] = {
    id: assetId,
    fileName: mediaPath.split('/').pop() ?? 'image.png',
    mimeType,
    dataBase64: base64,
  };
  pathToAssetId.set(mediaPath, assetId);
  return { assetId, mimeType };
}

async function parseChartXml(zip: JSZip, chartPath: string, theme: PresentationTheme): Promise<Omit<ChartElement, keyof import('@shared/documentModel').BaseElement | 'type'> | null> {
  const file = zip.file(chartPath);
  if (!file) return null;
  const xml = parseXml(await file.async('string'));
  const plotArea = findFirstDescendant(xml, 'plotArea');
  if (!plotArea) return null;

  let chartKind: ChartElement['chartKind'] = 'column';
  let chartNode: Element | null = null;
  const map: Array<[string, ChartElement['chartKind']]> = [
    ['barChart', 'column'],
    ['bar3DChart', 'column'],
    ['lineChart', 'line'],
    ['pieChart', 'pie'],
    ['pie3DChart', 'pie'],
    ['doughnutChart', 'doughnut'],
    ['areaChart', 'area'],
    ['scatterChart', 'scatter'],
  ];
  for (const [tag, kind] of map) {
    const found = getFirstChild(plotArea, tag);
    if (found) {
      chartNode = found;
      chartKind = kind;
      break;
    }
  }
  if (chartNode && getLocalName(chartNode).startsWith('bar')) {
    const barDir = getFirstChild(chartNode, 'barDir');
    if (getAttr(barDir, 'val') === 'bar') chartKind = 'bar';
  }
  if (!chartNode) return null;

  const titleEl = findFirstDescendant(xml, 'title');
  const titleTexts = titleEl ? findDescendants(titleEl, 't').map((n) => n.textContent ?? '') : [];
  const title = titleTexts.join('').trim() || undefined;

  const palette = [
    theme.colors.accent1,
    theme.colors.accent2,
    theme.colors.accent3,
    theme.colors.accent4,
    theme.colors.accent5,
    theme.colors.accent6,
  ];
  let categories: string[] = [];
  const series: ChartElement['series'] = [];

  const serNodes = getChildElements(chartNode, 'ser');
  serNodes.forEach((ser, idx) => {
    const tx = getFirstChild(ser, 'tx');
    const serName = tx ? findDescendants(tx, 'v').map((v) => v.textContent ?? '').join('') : `Series ${idx + 1}`;
    const cat = getFirstChild(ser, 'cat');
    if (cat && categories.length === 0) {
      categories = findDescendants(cat, 'v').map((v) => v.textContent ?? '');
    }
    const val = getFirstChild(ser, 'val') ?? getFirstChild(ser, 'yVal');
    const values = val ? findDescendants(val, 'v').map((v) => parseFloat(v.textContent ?? '0') || 0) : [];
    series.push({
      name: serName || `Series ${idx + 1}`,
      color: palette[idx % palette.length],
      values,
    });
  });

  if (categories.length === 0 && series[0]) {
    categories = series[0].values.map((_, i) => `Item ${i + 1}`);
  }

  return {
    chartKind,
    title,
    categories,
    series,
    pptxChartPath: chartPath,
  };
}

async function parseSmartArtXml(zip: JSZip, dataPath: string, theme: PresentationTheme): Promise<{ layoutName: string; nodes: SmartArtElement['nodes'] }> {
  const file = zip.file(dataPath);
  if (!file) return { layoutName: 'SmartArt Diagram', nodes: [] };
  const xml = parseXml(await file.async('string'));
  const nodes: SmartArtElement['nodes'] = [];
  const pts = findDescendants(xml, 'pt');
  const palette = [theme.colors.accent1, theme.colors.accent2, theme.colors.accent3, theme.colors.accent4];
  pts.forEach((pt, idx) => {
    const type = getAttr(pt, 'type');
    if (type === 'doc' || type === 'sibTrans' || type === 'parTrans') return;
    const texts = findDescendants(pt, 't').map((n) => n.textContent ?? '').join(' ').trim();
    if (texts) {
      nodes.push({
        id: getAttr(pt, 'modelId') ?? makeId('sa'),
        text: texts,
        level: 0,
        color: palette[idx % palette.length],
      });
    }
  });
  return { layoutName: 'SmartArt Graphic', nodes };
}

async function parseSpTreeChildren(
  spTree: Element,
  zip: JSZip,
  rels: Record<string, string>,
  theme: PresentationTheme,
  assets: Record<string, MediaAsset>,
  pathToAssetId: Map<string, string>,
  warnings: CompatibilityWarning[],
  slideIndex: number
): Promise<SlideElement[]> {
  const elements: SlideElement[] = [];

  for (const child of getChildElements(spTree)) {
    const tag = getLocalName(child);
    if (tag === 'sp') {
      const nvSpPr = getFirstChild(child, 'nvSpPr');
      const cNvPr = nvSpPr ? getFirstChild(nvSpPr, 'cNvPr') : null;
      const nvPr = nvSpPr ? getFirstChild(nvSpPr, 'nvPr') : null;
      const ph = nvPr ? getFirstChild(nvPr, 'ph') : null;
      const placeholderType = getAttr(ph, 'type') ?? undefined;
      const pptxNodeId = getAttr(cNvPr, 'id') ?? undefined;
      const name = getAttr(cNvPr, 'name') ?? undefined;

      const spPr = getFirstChild(child, 'spPr');
      const { x, y, width, height, rotation } = parseXfrm(spPr);
      const txBody = getFirstChild(child, 'txBody');
      const prstGeom = spPr ? getFirstChild(spPr, 'prstGeom') : null;
      const custGeom = spPr ? getFirstChild(spPr, 'custGeom') : null;
      const prst = getAttr(prstGeom, 'prst');
      const fill = parseFill(spPr, theme);
      const stroke = parseStroke(spPr, theme);

      const defaultSize = placeholderType === 'ctrTitle' ? 40 : placeholderType === 'title' ? 30 : 18;
      const parsedText = parseParagraphs(txBody, theme, rels, defaultSize, theme.colors.dk1);
      const hasTextContent = parsedText.paragraphs.some((p) => p.runs.some((r) => r.text.length > 0));

      const isTextOnly =
        (getAttr(nvSpPr ? getFirstChild(nvSpPr, 'cNvSpPr') : null, 'txBox') === '1' ||
          Boolean(placeholderType) ||
          prst === 'rect') &&
        fill.type === 'none' &&
        !stroke &&
        !custGeom;

      if (isTextOnly || (txBody && !prstGeom && !custGeom)) {
        const textStyle = createEmptyTextStyle();
        textStyle.verticalAlign = parsedText.verticalAlign;
        textStyle.direction = parsedText.direction;
        const el: TextElement = {
          id: makeId('txt'),
          type: 'text',
          name: name ?? 'Text Box',
          x,
          y,
          width,
          height,
          rotation,
          opacity: 1,
          pptxNodeId,
          placeholderType,
          paragraphs:
            parsedText.paragraphs.length > 0
              ? parsedText.paragraphs
              : [
                  {
                    id: makeId('p'),
                    align: 'left',
                    listType: 'none',
                    level: 0,
                    lineSpacing: 1.2,
                    spaceBefore: 0,
                    spaceAfter: 4,
                    runs: [{ id: makeId('r'), text: '', fontFamily: theme.minorFont, fontSize: 18, color: theme.colors.dk1 }],
                  },
                ],
          textStyle,
          fill: fill.type !== 'none' ? fill : undefined,
          stroke,
        };
        elements.push(el);
      } else {
        let customPoints: ShapeElement['customPoints'];
        if (custGeom) {
          const pathLst = getFirstChild(custGeom, 'pathLst');
          const firstPath = pathLst ? getFirstChild(pathLst, 'path') : null;
          if (firstPath) {
            const pw = Math.max(1, getIntAttr(firstPath, 'w', 100));
            const phVal = Math.max(1, getIntAttr(firstPath, 'h', 100));
            const pts: Array<{ x: number; y: number }> = [];
            for (const cmd of getChildElements(firstPath)) {
              const cmdName = getLocalName(cmd);
              if (cmdName === 'moveTo' || cmdName === 'lnTo') {
                const pt = getFirstChild(cmd, 'pt');
                if (pt) {
                  pts.push({
                    x: getIntAttr(pt, 'x', 0) / pw,
                    y: getIntAttr(pt, 'y', 0) / phVal,
                  });
                }
              }
            }
            if (pts.length >= 2) customPoints = pts;
          }
        }
        const shapeKind: ShapeKind = custGeom ? 'freeform' : mapPresetGeometry(prst);
        const textStyle = createEmptyTextStyle();
        textStyle.verticalAlign = parsedText.verticalAlign;
        textStyle.direction = parsedText.direction;

        const el: ShapeElement = {
          id: makeId('shp'),
          type: 'shape',
          name: name ?? `Shape (${shapeKind})`,
          shapeKind,
          x,
          y,
          width,
          height,
          rotation,
          opacity: fill.opacity ?? 1,
          cornerRadius: shapeKind === 'roundRect' ? 12 : 0,
          fill: fill.type === 'none' && !stroke ? { type: 'solid', color: theme.colors.accent1, opacity: 1 } : fill,
          stroke: stroke ?? { color: 'transparent', width: 0, opacity: 0 },
          paragraphs: hasTextContent ? parsedText.paragraphs : undefined,
          textStyle: hasTextContent ? textStyle : undefined,
          customPoints,
          closed: true,
          pptxNodeId,
        };
        elements.push(el);
      }
    } else if (tag === 'pic') {
      const nvPicPr = getFirstChild(child, 'nvPicPr');
      const cNvPr = nvPicPr ? getFirstChild(nvPicPr, 'cNvPr') : null;
      const cNvPicPr = nvPicPr ? getFirstChild(nvPicPr, 'cNvPicPr') : null;
      const picLocks = cNvPicPr ? getFirstChild(cNvPicPr, 'picLocks') : null;
      const lockAspectRatio = getAttr(picLocks, 'noChangeAspect') !== '0';

      const blipFill = getFirstChild(child, 'blipFill');
      const blip = blipFill ? getFirstChild(blipFill, 'blip') : null;
      const embedId = getAttr(blip, 'embed');
      const mediaPath = embedId ? rels[embedId] : undefined;
      const resolved = mediaPath ? await ensureImageAsset(zip, mediaPath, assets, pathToAssetId) : null;

      const srcRect = blipFill ? getFirstChild(blipFill, 'srcRect') : null;
      const crop = {
        left: Math.max(0, Math.min(0.45, getIntAttr(srcRect, 'l', 0) / 100000)),
        top: Math.max(0, Math.min(0.45, getIntAttr(srcRect, 't', 0) / 100000)),
        right: Math.max(0, Math.min(0.45, getIntAttr(srcRect, 'r', 0) / 100000)),
        bottom: Math.max(0, Math.min(0.45, getIntAttr(srcRect, 'b', 0) / 100000)),
      };

      const alphaMod = blip ? getFirstChild(blip, 'alphaModFix') : null;
      const opacity = alphaMod ? Math.max(0, Math.min(1, getIntAttr(alphaMod, 'amt', 100000) / 100000)) : 1;

      const spPr = getFirstChild(child, 'spPr');
      const { x, y, width, height, rotation, flipH, flipV } = parseXfrm(spPr);
      const stroke = parseStroke(spPr, theme);

      if (resolved) {
        const el: ImageElement = {
          id: makeId('img'),
          type: 'image',
          name: getAttr(cNvPr, 'name') ?? 'Image',
          altText: getAttr(cNvPr, 'descr') ?? undefined,
          x,
          y,
          width,
          height,
          rotation,
          opacity,
          assetId: resolved.assetId,
          mimeType: resolved.mimeType,
          naturalWidth: Math.round(width),
          naturalHeight: Math.round(height),
          crop,
          flipH,
          flipV,
          lockAspectRatio,
          stroke,
          pptxNodeId: getAttr(cNvPr, 'id') ?? undefined,
        };
        elements.push(el);
      }
    } else if (tag === 'cxnSp') {
      const nvCxn = getFirstChild(child, 'nvCxnSpPr');
      const cNvPr = nvCxn ? getFirstChild(nvCxn, 'cNvPr') : null;
      const spPr = getFirstChild(child, 'spPr');
      const { x, y, width, height, rotation, flipH, flipV } = parseXfrm(spPr);
      const prstGeom = spPr ? getFirstChild(spPr, 'prstGeom') : null;
      const prst = getAttr(prstGeom, 'prst') ?? 'straightConnector1';
      const stroke = parseStroke(spPr, theme) ?? { color: theme.colors.dk1, width: 2, opacity: 1 };
      const ln = spPr ? getFirstChild(spPr, 'ln') : null;
      const headEnd = ln ? getFirstChild(ln, 'headEnd') : null;
      const tailEnd = ln ? getFirstChild(ln, 'tailEnd') : null;
      const startArrow = getAttr(headEnd, 'type') && getAttr(headEnd, 'type') !== 'none' ? 'arrow' : 'none';
      const endArrow = getAttr(tailEnd, 'type') && getAttr(tailEnd, 'type') !== 'none' ? 'arrow' : 'none';

      const x1 = flipH ? x + width : x;
      const x2 = flipH ? x : x + width;
      const y1 = flipV ? y + height : y;
      const y2 = flipV ? y : y + height;

      const el: LineConnectorElement = {
        id: makeId('conn'),
        type: 'connector',
        name: getAttr(cNvPr, 'name') ?? 'Connector',
        x,
        y,
        width,
        height,
        rotation,
        opacity: stroke.opacity ?? 1,
        x1,
        y1,
        x2,
        y2,
        connectorKind: prst.includes('bent') ? 'elbow' : prst.includes('curved') ? 'curved' : 'straight',
        stroke,
        startArrow,
        endArrow,
        pptxNodeId: getAttr(cNvPr, 'id') ?? undefined,
      };
      elements.push(el);
    } else if (tag === 'grpSp') {
      const nvGrp = getFirstChild(child, 'nvGrpSpPr');
      const cNvPr = nvGrp ? getFirstChild(nvGrp, 'cNvPr') : null;
      const grpSpPr = getFirstChild(child, 'grpSpPr');
      const xfrm = grpSpPr ? getFirstChild(grpSpPr, 'xfrm') : null;
      const off = xfrm ? getFirstChild(xfrm, 'off') : null;
      const ext = xfrm ? getFirstChild(xfrm, 'ext') : null;
      const chOff = xfrm ? getFirstChild(xfrm, 'chOff') : null;
      const chExt = xfrm ? getFirstChild(xfrm, 'chExt') : null;

      const gx = emuToPt(getIntAttr(off, 'x', 0));
      const gy = emuToPt(getIntAttr(off, 'y', 0));
      const gw = Math.max(4, emuToPt(getIntAttr(ext, 'cx', 1270000)));
      const gh = Math.max(4, emuToPt(getIntAttr(ext, 'cy', 1270000)));

      const cx = emuToPt(getIntAttr(chOff, 'x', 0));
      const cy = emuToPt(getIntAttr(chOff, 'y', 0));
      const cw = Math.max(1, emuToPt(getIntAttr(chExt, 'cx', 1270000)));
      const ch = Math.max(1, emuToPt(getIntAttr(chExt, 'cy', 1270000)));

      const sx = gw / cw;
      const sy = gh / ch;

      const rawChildren = await parseSpTreeChildren(
        child,
        zip,
        rels,
        theme,
        assets,
        pathToAssetId,
        warnings,
        slideIndex
      );

      const mapChildCoords = (item: SlideElement): SlideElement => {
        const mapped = {
          ...item,
          x: gx + (item.x - cx) * sx,
          y: gy + (item.y - cy) * sy,
          width: item.width * sx,
          height: item.height * sy,
        };
        if (mapped.type === 'line' || mapped.type === 'connector') {
          mapped.x1 = gx + (mapped.x1 - cx) * sx;
          mapped.y1 = gy + (mapped.y1 - cy) * sy;
          mapped.x2 = gx + (mapped.x2 - cx) * sx;
          mapped.y2 = gy + (mapped.y2 - cy) * sy;
        }
        return mapped;
      };

      const grp: GroupElement = {
        id: makeId('grp'),
        type: 'group',
        name: getAttr(cNvPr, 'name') ?? 'Group',
        x: gx,
        y: gy,
        width: gw,
        height: gh,
        rotation: ((getIntAttr(xfrm, 'rot', 0) / 60000) % 360 + 360) % 360,
        opacity: 1,
        children: rawChildren.map(mapChildCoords),
        pptxNodeId: getAttr(cNvPr, 'id') ?? undefined,
      };
      elements.push(grp);
    } else if (tag === 'graphicFrame') {
      const nvGf = getFirstChild(child, 'nvGraphicFramePr');
      const cNvPr = nvGf ? getFirstChild(nvGf, 'cNvPr') : null;
      const xfrm = getFirstChild(child, 'xfrm');
      const off = xfrm ? getFirstChild(xfrm, 'off') : null;
      const ext = xfrm ? getFirstChild(xfrm, 'ext') : null;
      const x = emuToPt(getIntAttr(off, 'x', 0));
      const y = emuToPt(getIntAttr(off, 'y', 0));
      const width = Math.max(40, emuToPt(getIntAttr(ext, 'cx', 2540000)));
      const height = Math.max(30, emuToPt(getIntAttr(ext, 'cy', 1524000)));

      const tbl = findFirstDescendant(child, 'tbl');
      const chartRef = findFirstDescendant(child, 'chart');
      const dgmRel = findFirstDescendant(child, 'relIds');

      if (tbl) {
        const tblGrid = getFirstChild(tbl, 'tblGrid');
        const gridCols = tblGrid ? getChildElements(tblGrid, 'gridCol') : [];
        const rawColW = gridCols.map((c) => Math.max(10, emuToPt(getIntAttr(c, 'w', 1270000))));
        const sumCol = rawColW.reduce((a, b) => a + b, 0) || 1;
        const colWidths = rawColW.map((w) => w / sumCol);

        const trNodes = getChildElements(tbl, 'tr');
        const rawRowH = trNodes.map((r) => Math.max(14, emuToPt(getIntAttr(r, 'h', 381000))));
        const sumRow = rawRowH.reduce((a, b) => a + b, 0) || 1;
        const rowHeights = rawRowH.map((h) => h / sumRow);

        const rows: TableCell[][] = trNodes.map((tr) =>
          getChildElements(tr, 'tc').map((tc) => {
            const txBody = getFirstChild(tc, 'txBody');
            const parsed = parseParagraphs(txBody, theme, rels, 14, theme.colors.dk1);
            const text = parsed.paragraphs.map((p) => p.runs.map((r) => r.text).join('')).join('\n');
            const tcPr = getFirstChild(tc, 'tcPr');
            const solid = tcPr ? getFirstChild(tcPr, 'solidFill') : null;
            const fillColor = solid ? resolveOoxmlColor(solid, theme, '#F8FAFC').color : undefined;
            const firstRun = parsed.paragraphs[0]?.runs[0];
            return {
              id: makeId('cell'),
              text,
              fillColor,
              textColor: firstRun?.color ?? theme.colors.dk1,
              bold: firstRun?.bold,
              align: parsed.paragraphs[0]?.align === 'center' ? 'center' : parsed.paragraphs[0]?.align === 'right' ? 'right' : 'left',
              colSpan: getIntAttr(tc, 'gridSpan', 1),
              rowSpan: getIntAttr(tc, 'rowSpan', 1),
            };
          })
        );

        const tableEl: TableElement = {
          id: makeId('tbl'),
          type: 'table',
          name: getAttr(cNvPr, 'name') ?? 'Table',
          x,
          y,
          width,
          height,
          rotation: 0,
          opacity: 1,
          rows,
          colWidths: colWidths.length ? colWidths : [1],
          rowHeights: rowHeights.length ? rowHeights : [1],
          borderColor: '#CBD5E1',
          borderWidth: 1,
          pptxNodeId: getAttr(cNvPr, 'id') ?? undefined,
        };
        elements.push(tableEl);
      } else if (chartRef) {
        const rId = getAttr(chartRef, 'id');
        const chartPath = rId ? rels[rId] : undefined;
        const parsedChart = chartPath ? await parseChartXml(zip, chartPath, theme) : null;
        if (parsedChart) {
          const chartEl: ChartElement = {
            id: makeId('cht'),
            type: 'chart',
            name: getAttr(cNvPr, 'name') ?? 'Chart',
            x,
            y,
            width,
            height,
            rotation: 0,
            opacity: 1,
            protectedUnsupported: true,
            pptxNodeId: getAttr(cNvPr, 'id') ?? undefined,
            pptxRawXml: serializeXml(child),
            ...parsedChart,
          };
          elements.push(chartEl);
        } else {
          warnings.push({
            code: 'CHART_FALLBACK',
            severity: 'info',
            slideIndex,
            message: `Slide ${slideIndex + 1}: Chart XML preserved in protected mode.`,
          });
        }
      } else if (dgmRel) {
        const dmId = getAttr(dgmRel, 'dm');
        const dataPath = dmId ? rels[dmId] : undefined;
        const sa = dataPath
          ? await parseSmartArtXml(zip, dataPath, theme)
          : { layoutName: 'SmartArt', nodes: [] };
        const smartEl: SmartArtElement = {
          id: makeId('sa'),
          type: 'smartart',
          name: getAttr(cNvPr, 'name') ?? 'SmartArt',
          x,
          y,
          width,
          height,
          rotation: 0,
          opacity: 1,
          protectedUnsupported: true,
          layoutName: sa.layoutName,
          nodes: sa.nodes,
          pptxDiagramPath: dataPath,
          pptxNodeId: getAttr(cNvPr, 'id') ?? undefined,
          pptxRawXml: serializeXml(child),
        };
        elements.push(smartEl);
        warnings.push({
          code: 'SMARTART_PROTECTED',
          severity: 'info',
          slideIndex,
          message: `Slide ${slideIndex + 1}: SmartArt diagram is rendered cleanly and protected from accidental XML corruption on save.`,
        });
      } else {
        const label = getAttr(cNvPr, 'name') ?? 'Embedded Object';
        elements.push({
          id: makeId('unsup'),
          type: 'unsupported',
          name: label,
          label,
          reason: 'Embedded OLE/graphic object preserved intact from original PowerPoint.',
          x,
          y,
          width,
          height,
          rotation: 0,
          opacity: 1,
          protectedUnsupported: true,
          pptxNodeId: getAttr(cNvPr, 'id') ?? undefined,
          pptxRawXml: serializeXml(child),
        });
        warnings.push({
          code: 'EMBEDDED_OBJECT_PROTECTED',
          severity: 'warning',
          slideIndex,
          message: `Slide ${slideIndex + 1}: Embedded object "${label}" preserved non-destructively.`,
        });
      }
    }
  }

  return elements;
}

async function parseBackground(
  rootXml: Document | Element,
  zip: JSZip,
  rels: Record<string, string>,
  theme: PresentationTheme,
  assets: Record<string, MediaAsset>,
  pathToAssetId: Map<string, string>
): Promise<SlideBackground | null> {
  const bg = findFirstDescendant(rootXml, 'bg');
  if (!bg) return null;
  const bgPr = getFirstChild(bg, 'bgPr');
  if (bgPr) {
    const blipFill = getFirstChild(bgPr, 'blipFill');
    if (blipFill) {
      const blip = getFirstChild(blipFill, 'blip');
      const embed = getAttr(blip, 'embed');
      const target = embed ? rels[embed] : undefined;
      if (target) {
        const resolved = await ensureImageAsset(zip, target, assets, pathToAssetId);
        if (resolved) {
          return { type: 'image', color: '#FFFFFF', imageAssetId: resolved.assetId, opacity: 1 };
        }
      }
    }
    const fill = parseFill(bgPr, theme);
    if (fill.type === 'solid') {
      return { type: 'solid', color: fill.color ?? '#FFFFFF', opacity: fill.opacity ?? 1 };
    }
    if (fill.type === 'gradient') {
      return {
        type: 'gradient',
        color: fill.color ?? '#FFFFFF',
        gradientAngle: fill.gradientAngle,
        gradientStops: fill.gradientStops,
        opacity: 1,
      };
    }
  }
  const bgRef = getFirstChild(bg, 'bgRef');
  if (bgRef) {
    const { color } = resolveOoxmlColor(bgRef, theme, '#FFFFFF');
    return { type: 'solid', color, opacity: 1 };
  }
  return null;
}

export async function parsePptxBuffer(
  bytes: Uint8Array | ArrayBuffer,
  options?: { filePath?: string; fileName?: string; extension?: string }
): Promise<SlideFlowDocument> {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const zip = await JSZip.loadAsync(u8);
  const ext = (options?.extension ?? 'pptx').toLowerCase();
  const sourceFormat: SourceFormat = ext === 'pptm' ? 'pptm' : ext === 'ppsx' ? 'ppsx' : 'pptx';
  const hasMacros = sourceFormat === 'pptm' || Boolean(zip.file('ppt/vbaProject.bin'));

  const warnings: CompatibilityWarning[] = [];
  if (hasMacros) {
    warnings.push({
      code: 'MACROS_DISABLED',
      severity: 'warning',
      message: 'Macro-enabled presentation (.pptm / VBA) opened in safe read-only macro mode. Macros are never executed.',
    });
  }

  const theme = await parseTheme(zip);
  const presXmlText = await zip.file('ppt/presentation.xml')?.async('string');
  if (!presXmlText) {
    throw new Error('Invalid PowerPoint package: missing ppt/presentation.xml');
  }
  const presXml = parseXml(presXmlText);
  const presRels = await parseRels(zip, 'ppt/presentation.xml');

  const sldSz = findFirstDescendant(presXml, 'sldSz');
  const slideWidth = sldSz ? Math.max(200, emuToPt(getIntAttr(sldSz, 'cx', 12192000))) : DEFAULT_SLIDE_WIDTH;
  const slideHeight = sldSz ? Math.max(150, emuToPt(getIntAttr(sldSz, 'cy', 6858000))) : DEFAULT_SLIDE_HEIGHT;

  // Parse sections if present
  const sections: SlideSection[] = [];
  const slideIdToSectionId = new Map<string, string>();
  for (const secEl of findDescendants(presXml, 'section')) {
    const secId = getAttr(secEl, 'id') ?? makeId('sec');
    const secName = getAttr(secEl, 'name') ?? 'Section';
    sections.push({ id: secId, name: secName });
    for (const sldRef of findDescendants(secEl, 'sldId')) {
      const refId = getAttr(sldRef, 'id');
      if (refId) slideIdToSectionId.set(refId, secId);
    }
  }

  const assets: Record<string, MediaAsset> = {};
  const pathToAssetId = new Map<string, string>();
  const layoutCache = new Map<
    string,
    { layoutKind: SlideLayoutKind; layoutBg: SlideBackground | null; masterRelPath?: string }
  >();
  const masterBgCache = new Map<string, SlideBackground | null>();
  const slides: SlideModel[] = [];

  const sldIdLst = findFirstDescendant(presXml, 'sldIdLst');
  const sldIds = sldIdLst ? getChildElements(sldIdLst, 'sldId') : [];

  for (let i = 0; i < sldIds.length; i++) {
    const sldIdNode = sldIds[i];
    const numericSlideId = getAttr(sldIdNode, 'id') ?? String(i + 1);
    const rId = getAttr(sldIdNode, 'id') && getAttr(sldIdNode, 'r:id') ? getAttr(sldIdNode, 'r:id') : null;
    // Handle r:id specifically since id also exists on sldId
    let relId = rId;
    if (!relId && sldIdNode.attributes) {
      for (let a = 0; a < sldIdNode.attributes.length; a++) {
        if (sldIdNode.attributes[a].name.endsWith(':id')) {
          relId = sldIdNode.attributes[a].value;
          break;
        }
      }
    }

    const slidePath = relId ? presRels[relId] : `ppt/slides/slide${i + 1}.xml`;
    const slideFile = slidePath ? zip.file(slidePath) : null;
    if (!slideFile || !slidePath) continue;

    const rawSlideXml = await slideFile.async('string');
    const slideXml = parseXml(rawSlideXml);
    const slideRels = await parseRels(zip, slidePath);

    // Check layout & master background fallback (cached per layout/master part path)
    let layoutKind: SlideLayoutKind = 'titleAndContent';
    let layoutBg: SlideBackground | null = null;
    let masterBg: SlideBackground | null = null;

    const layoutRelPath = Object.values(slideRels).find((p) => p.includes('slideLayouts/'));
    if (layoutRelPath && zip.file(layoutRelPath)) {
      let cachedLayout = layoutCache.get(layoutRelPath);
      if (!cachedLayout) {
        const layoutXml = parseXml(await zip.file(layoutRelPath)!.async('string'));
        const layoutRels = await parseRels(zip, layoutRelPath);
        const cSld = findFirstDescendant(layoutXml, 'cSld');
        const layoutName = getAttr(cSld, 'name') ?? '';
        cachedLayout = {
          layoutKind: mapLayoutKind(layoutName),
          layoutBg: await parseBackground(layoutXml, zip, layoutRels, theme, assets, pathToAssetId),
          masterRelPath: Object.values(layoutRels).find((p) => p.includes('slideMasters/')),
        };
        layoutCache.set(layoutRelPath, cachedLayout);
      }
      layoutKind = cachedLayout.layoutKind;
      layoutBg = cachedLayout.layoutBg;

      const masterRelPath = cachedLayout.masterRelPath;
      if (masterRelPath && zip.file(masterRelPath)) {
        if (!masterBgCache.has(masterRelPath)) {
          const masterXml = parseXml(await zip.file(masterRelPath)!.async('string'));
          const masterRels = await parseRels(zip, masterRelPath);
          masterBgCache.set(
            masterRelPath,
            await parseBackground(masterXml, zip, masterRels, theme, assets, pathToAssetId)
          );
        }
        masterBg = masterBgCache.get(masterRelPath) ?? null;
      }
    }

    const slideBg =
      (await parseBackground(slideXml, zip, slideRels, theme, assets, pathToAssetId)) ??
      layoutBg ??
      masterBg ?? { type: 'solid', color: '#FFFFFF', opacity: 1 };

    const spTree = findFirstDescendant(slideXml, 'spTree');
    const elements = spTree
      ? await parseSpTreeChildren(spTree, zip, slideRels, theme, assets, pathToAssetId, warnings, i)
      : [];

    // Speaker notes
    let notes = '';
    const notesRelPath = Object.values(slideRels).find((p) => p.includes('notesSlides/'));
    if (notesRelPath && zip.file(notesRelPath)) {
      const notesXml = parseXml(await zip.file(notesRelPath)!.async('string'));
      const noteTexts: string[] = [];
      for (const sp of findDescendants(notesXml, 'sp')) {
        const ph = findFirstDescendant(sp, 'ph');
        const phType = getAttr(ph, 'type');
        if (phType === 'sldNum') continue;
        const txBody = getFirstChild(sp, 'txBody');
        if (txBody) {
          for (const p of getChildElements(txBody, 'p')) {
            const line = findDescendants(p, 't')
              .map((t) => t.textContent ?? '')
              .join('');
            if (line.trim()) noteTexts.push(line);
          }
        }
      }
      notes = noteTexts.join('\n');
    }

    const hidden = getAttr(slideXml.documentElement, 'show') === '0';
    const timingNode = findFirstDescendant(slideXml, 'timing');
    const animationsRawXml = timingNode ? serializeXml(timingNode) : undefined;
    const animationsCount = timingNode ? findDescendants(timingNode, 'par').length : 0;

    const transitionNode = findFirstDescendant(slideXml, 'transition');
    let transition: SlideModel['transition'];
    if (transitionNode) {
      const firstType = getChildElements(transitionNode)[0];
      transition = {
        type: firstType ? getLocalName(firstType) : 'fade',
        durationMs: getIntAttr(transitionNode, 'advTm', 600),
        rawXml: serializeXml(transitionNode),
      };
    }

    const slideModel: SlideModel = {
      id: makeId('slide'),
      index: i,
      title: `Slide ${i + 1}`,
      layout: layoutKind,
      hidden,
      sectionId: slideIdToSectionId.get(numericSlideId),
      background: slideBg,
      elements,
      notes,
      transition,
      animationsCount,
      animationsRawXml,
      pptxPartPath: slidePath,
      pptxRawSlideXml: rawSlideXml,
      pptxNotesPath: notesRelPath,
      pptxRels: slideRels,
      dirty: false,
    };
    slideModel.title = extractSlideTitle(slideModel);
    slides.push(slideModel);
  }

  let originalBase64: string | undefined;
  if (typeof Buffer !== 'undefined') {
    originalBase64 = Buffer.from(u8).toString('base64');
  } else {
    let bin = '';
    const chunk = 0x8000;
    for (let i = 0; i < u8.length; i += chunk) {
      bin += String.fromCharCode(...u8.subarray(i, i + chunk));
    }
    originalBase64 = btoa(bin);
  }

  const baseTitle = (options?.fileName ?? 'Presentation').replace(/\.(pptx|pptm|ppsx)$/i, '');

  return {
    id: makeId('doc'),
    title: baseTitle,
    filePath: options?.filePath,
    sourceFormat,
    readOnlySource: hasMacros,
    hasMacros,
    slideWidth,
    slideHeight,
    slides,
    sections,
    assets,
    theme,
    bookmarks: [],
    favorites: [],
    recentSlides: slides.length > 0 ? [0] : [],
    warnings,
    originalPptxBase64: originalBase64,
    dirty: false,
    lastModified: Date.now(),
  };
}
