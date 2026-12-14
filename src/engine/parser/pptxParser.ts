import JSZip from 'jszip';

export const PPTX_LIMITS = {
  MAX_SLIDES: 1000,
  MAX_XML_ENTRY_BYTES: 16 * 1024 * 1024, // 16 MiB
  MAX_IMAGE_ENTRY_BYTES: 48 * 1024 * 1024, // 48 MiB
  MAX_MEDIA_ENTRY_BYTES: 80 * 1024 * 1024, // 80 MiB
  MAX_CUMULATIVE_BYTES: 450 * 1024 * 1024, // 450 MiB
} as const;

interface ZipExtractionBudget {
  cumulativeBytes: number;
  maxCumulativeBytes: number;
}

const zipBudgets = new WeakMap<JSZip, ZipExtractionBudget>();
const utf8Decoder = new TextDecoder('utf-8');

function initZipBudget(zip: JSZip, maxCumulativeBytes = PPTX_LIMITS.MAX_CUMULATIVE_BYTES): ZipExtractionBudget {
  const budget: ZipExtractionBudget = { cumulativeBytes: 0, maxCumulativeBytes };
  zipBudgets.set(zip, budget);
  return budget;
}

function getZipBudget(zip: JSZip): ZipExtractionBudget {
  let b = zipBudgets.get(zip);
  if (!b) {
    b = initZipBudget(zip);
  }
  return b;
}

async function readZipEntryBytesBounded(
  zip: JSZip,
  entry: JSZip.JSZipObject,
  maxEntryBytes: number,
  label: string
): Promise<Uint8Array> {
  const budget = getZipBudget(zip);
  const rawHeaderSize = (entry as unknown as { _data?: { uncompressedSize?: unknown } })._data?.uncompressedSize;
  if (typeof rawHeaderSize === 'number' && Number.isFinite(rawHeaderSize) && rawHeaderSize >= 0) {
    if (rawHeaderSize > maxEntryBytes) {
      throw new Error(`PPTX entry "${label}" exceeds maximum size (${maxEntryBytes} bytes).`);
    }
    if (budget.cumulativeBytes + rawHeaderSize > budget.maxCumulativeBytes) {
      throw new Error(`PPTX decompressed archive exceeds maximum cumulative size (${budget.maxCumulativeBytes} bytes).`);
    }
  }
  const bytes = await entry.async('uint8array');
  if (bytes.byteLength > maxEntryBytes) {
    throw new Error(`PPTX entry "${label}" exceeds maximum size (${maxEntryBytes} bytes).`);
  }
  if (budget.cumulativeBytes + bytes.byteLength > budget.maxCumulativeBytes) {
    throw new Error(`PPTX decompressed archive exceeds maximum cumulative size (${budget.maxCumulativeBytes} bytes).`);
  }
  budget.cumulativeBytes += bytes.byteLength;
  return bytes;
}

async function readZipXmlBounded(
  zip: JSZip,
  entry: JSZip.JSZipObject,
  label: string
): Promise<string> {
  const bytes = await readZipEntryBytesBounded(zip, entry, PPTX_LIMITS.MAX_XML_ENTRY_BYTES, label);
  return utf8Decoder.decode(bytes);
}

function encodeUint8ToBase64(bytes: Uint8Array): string {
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
  type MediaElement,
  type PptxRelEntry,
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
import { inferMediaMimeType } from '@shared/mediaPlayback';
import {
  findDescendants,
  findFirstDescendant,
  getAttr,
  getChildElements,
  getFirstChild,
  getIntAttr,
  getLocalName,
  getOptionalIntAttr,
  parseOoxmlColorMap,
  parseXml,
  resolveOoxmlColor,
  resolveZipPath,
  serializeXml,
  type OoxmlColorMap,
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

async function parseRelEntries(zip: JSZip, partPath: string): Promise<PptxRelEntry[]> {
  const dir = partPath.includes('/') ? partPath.slice(0, partPath.lastIndexOf('/')) : '';
  const file = partPath.includes('/') ? partPath.slice(partPath.lastIndexOf('/') + 1) : partPath;
  const relsPath = dir ? `${dir}/_rels/${file}.rels` : `_rels/${file}.rels`;
  const entry = zip.file(relsPath);
  const list: PptxRelEntry[] = [];
  if (!entry) return list;
  const xml = parseXml(await readZipXmlBounded(zip, entry, relsPath));
  for (const rel of findDescendants(xml, 'Relationship')) {
    const id = getAttr(rel, 'Id');
    const type = getAttr(rel, 'Type') ?? '';
    const target = getAttr(rel, 'Target');
    const targetMode = getAttr(rel, 'TargetMode') ?? undefined;
    if (id && target) {
      list.push({ id, type, target, targetMode });
    }
  }
  return list;
}

async function parseRels(
  zip: JSZip,
  partPath: string,
  preloadedEntries?: PptxRelEntry[]
): Promise<Record<string, string>> {
  const entries = preloadedEntries ?? (await parseRelEntries(zip, partPath));
  const map: Record<string, string> = {};
  for (const rel of entries) {
    map[rel.id] = rel.targetMode === 'External' ? rel.target : resolveZipPath(partPath, rel.target);
  }
  return map;
}

interface ThemeParseResult {
  theme: PresentationTheme;
  majorCsFont: string;
  minorCsFont: string;
}

function extractScriptFont(fontGroup: Element | null, scriptName: string): string | null {
  if (!fontGroup) return null;
  for (const child of getChildElements(fontGroup)) {
    if (getLocalName(child) === 'script' && getAttr(child, 'script') === scriptName) {
      const tf = getAttr(child, 'typeface');
      if (tf) return tf;
    }
  }
  return null;
}

async function parseTheme(zip: JSZip): Promise<ThemeParseResult> {
  const theme = createDefaultTheme();
  let majorCsFont = 'Tahoma';
  let minorCsFont = 'Tahoma';
  const themeFile = zip.file('ppt/theme/theme1.xml');
  if (!themeFile) return { theme, majorCsFont, minorCsFont };
  const xml = parseXml(await readZipXmlBounded(zip, themeFile, 'ppt/theme/theme1.xml'));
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

  const mjCsAttr = major ? getAttr(getFirstChild(major, 'cs'), 'typeface') : null;
  const mnCsAttr = minor ? getAttr(getFirstChild(minor, 'cs'), 'typeface') : null;
  const mjArab = extractScriptFont(major, 'Arab');
  const mnArab = extractScriptFont(minor, 'Arab');
  if (mjArab) majorCsFont = mjArab;
  else if (mjCsAttr) majorCsFont = mjCsAttr;
  if (mnArab) minorCsFont = mnArab;
  else if (mnCsAttr) minorCsFont = mnCsAttr;

  return { theme, majorCsFont, minorCsFont };
}

function parseFill(spPr: Element | null, theme: PresentationTheme, clrMap?: OoxmlColorMap): FillStyle {
  if (!spPr) return { type: 'none' };
  if (getFirstChild(spPr, 'noFill')) return { type: 'none' };
  const solid = getFirstChild(spPr, 'solidFill');
  if (solid) {
    const { color, opacity } = resolveOoxmlColor(solid, theme, theme.colors.accent1, clrMap);
    return { type: 'solid', color, opacity };
  }
  const grad = getFirstChild(spPr, 'gradFill');
  if (grad) {
    const stops: Array<{ offset: number; color: string }> = [];
    for (const gs of findDescendants(grad, 'gs')) {
      const pos = getIntAttr(gs, 'pos', 0) / 100000;
      const { color } = resolveOoxmlColor(gs, theme, theme.colors.accent1, clrMap);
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

function parseStroke(spPr: Element | null, theme: PresentationTheme, clrMap?: OoxmlColorMap): StrokeStyle | undefined {
  if (!spPr) return undefined;
  const ln = getFirstChild(spPr, 'ln');
  if (!ln) return undefined;
  if (getFirstChild(ln, 'noFill')) return undefined;
  const wEmu = getIntAttr(ln, 'w', 12700);
  const width = Math.max(0.5, emuToPt(wEmu));
  const solid = getFirstChild(ln, 'solidFill');
  const { color, opacity } = resolveOoxmlColor(solid, theme, theme.colors.dk1, clrMap);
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

interface PartialXfrm {
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  rotation?: number;
  flipH?: boolean;
  flipV?: boolean;
}

interface ResolvedXfrm {
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
  flipH: boolean;
  flipV: boolean;
}

function parsePartialXfrm(spPr: Element | null): PartialXfrm | null {
  const xfrm = spPr ? getFirstChild(spPr, 'xfrm') : null;
  if (!xfrm) return null;
  const off = getFirstChild(xfrm, 'off');
  const ext = getFirstChild(xfrm, 'ext');
  const ox = getOptionalIntAttr(off, 'x');
  const oy = getOptionalIntAttr(off, 'y');
  const ecx = getOptionalIntAttr(ext, 'cx');
  const ecy = getOptionalIntAttr(ext, 'cy');
  const rotRaw = getOptionalIntAttr(xfrm, 'rot');
  const flipHAttr = getAttr(xfrm, 'flipH');
  const flipVAttr = getAttr(xfrm, 'flipV');
  return {
    x: ox !== undefined ? emuToPt(ox) : undefined,
    y: oy !== undefined ? emuToPt(oy) : undefined,
    width: ecx !== undefined ? Math.max(2, emuToPt(ecx)) : undefined,
    height: ecy !== undefined ? Math.max(2, emuToPt(ecy)) : undefined,
    rotation: rotRaw !== undefined ? ((rotRaw / 60000) % 360 + 360) % 360 : undefined,
    flipH: flipHAttr !== null ? flipHAttr === '1' : undefined,
    flipV: flipVAttr !== null ? flipVAttr === '1' : undefined,
  };
}

function parseXfrm(spPr: Element | null): ResolvedXfrm {
  const p = parsePartialXfrm(spPr);
  if (!p) return { x: 0, y: 0, width: 100, height: 40, rotation: 0, flipH: false, flipV: false };
  return {
    x: p.x ?? 0,
    y: p.y ?? 0,
    width: p.width ?? 100,
    height: p.height ?? 40,
    rotation: p.rotation ?? 0,
    flipH: p.flipH ?? false,
    flipV: p.flipV ?? false,
  };
}

function resolveInheritedXfrm(
  slideXfrm: PartialXfrm | null,
  layoutXfrm: PartialXfrm | null,
  masterXfrm: PartialXfrm | null,
  placeholderType?: string,
  slideWidth = DEFAULT_SLIDE_WIDTH,
  slideHeight = DEFAULT_SLIDE_HEIGHT
): ResolvedXfrm {
  const x = slideXfrm?.x ?? layoutXfrm?.x ?? masterXfrm?.x;
  const y = slideXfrm?.y ?? layoutXfrm?.y ?? masterXfrm?.y;
  const width = slideXfrm?.width ?? layoutXfrm?.width ?? masterXfrm?.width;
  const height = slideXfrm?.height ?? layoutXfrm?.height ?? masterXfrm?.height;
  const rotation = slideXfrm?.rotation ?? layoutXfrm?.rotation ?? masterXfrm?.rotation ?? 0;
  const flipH = slideXfrm?.flipH ?? layoutXfrm?.flipH ?? masterXfrm?.flipH ?? false;
  const flipV = slideXfrm?.flipV ?? layoutXfrm?.flipV ?? masterXfrm?.flipV ?? false;

  if (x !== undefined && y !== undefined && width !== undefined && height !== undefined) {
    return { x, y, width, height, rotation, flipH, flipV };
  }

  // Last-resort placeholder layout safety bounds ONLY if slide, layout, and master all lacked geometry
  let fallbackX = 56;
  let fallbackY = 48;
  let fallbackW = Math.max(200, slideWidth - 112);
  let fallbackH = 80;
  if (placeholderType === 'ctrTitle') {
    fallbackX = Math.round(slideWidth * 0.08);
    fallbackY = Math.round(slideHeight * 0.24);
    fallbackW = Math.round(slideWidth * 0.84);
    fallbackH = Math.round(slideHeight * 0.22);
  } else if (placeholderType === 'subTitle') {
    fallbackX = Math.round(slideWidth * 0.12);
    fallbackY = Math.round(slideHeight * 0.50);
    fallbackW = Math.round(slideWidth * 0.76);
    fallbackH = Math.round(slideHeight * 0.18);
  } else if (placeholderType === 'title') {
    fallbackX = 56;
    fallbackY = 32;
    fallbackW = Math.max(200, slideWidth - 112);
    fallbackH = 68;
  } else if (placeholderType === 'body' || placeholderType === 'obj') {
    fallbackX = 56;
    fallbackY = 116;
    fallbackW = Math.max(200, slideWidth - 112);
    fallbackH = Math.max(120, slideHeight - 164);
  } else if (placeholderType === 'dt') {
    fallbackX = 48;
    fallbackY = Math.max(24, slideHeight - 38);
    fallbackW = Math.round(slideWidth * 0.24);
    fallbackH = 26;
  } else if (placeholderType === 'ftr') {
    fallbackX = Math.round(slideWidth * 0.34);
    fallbackY = Math.max(24, slideHeight - 38);
    fallbackW = Math.round(slideWidth * 0.32);
    fallbackH = 26;
  } else if (placeholderType === 'sldNum') {
    fallbackX = Math.max(48, Math.round(slideWidth * 0.72));
    fallbackY = Math.max(24, slideHeight - 38);
    fallbackW = Math.round(slideWidth * 0.22);
    fallbackH = 26;
  }

  return {
    x: x ?? fallbackX,
    y: y ?? fallbackY,
    width: width ?? fallbackW,
    height: height ?? fallbackH,
    rotation,
    flipH,
    flipV,
  };
}

interface RawTextLevelStyle {
  align?: TextParagraph['align'];
  rtl?: boolean;
  listType?: TextParagraph['listType'];
  bulletChar?: string;
  lineSpacing?: number;
  exactLineSpacingPt?: number;
  spaceBefore?: number;
  spaceBeforePct?: number;
  spaceAfter?: number;
  spaceAfterPct?: number;
  marginLeftPt?: number;
  indentPt?: number;
  fontSize?: number;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strikethrough?: boolean;
  color?: string;
  fontFamily?: string;
  csFontFamily?: string;
  eaFontFamily?: string;
}

type LevelStyleMap = Record<number, RawTextLevelStyle>; // -1 = defPPr, 0..8 = lvl1..lvl9

function resolveTypefaceToken(
  raw: string | null,
  themeCtx: { theme: PresentationTheme; majorCsFont: string; minorCsFont: string },
  isCs = false
): string | undefined {
  if (!raw) return undefined;
  if (raw === '+mj-lt') return themeCtx.theme.majorFont;
  if (raw === '+mn-lt') return themeCtx.theme.minorFont;
  if (raw === '+mj-cs') return isCs ? themeCtx.majorCsFont : themeCtx.theme.majorFont;
  if (raw === '+mn-cs') return isCs ? themeCtx.minorCsFont : themeCtx.theme.minorFont;
  return raw;
}

function parseRPrFields(
  rPr: Element | null,
  themeCtx: ThemeParseResult,
  clrMap: OoxmlColorMap
): Partial<RawTextLevelStyle> {
  if (!rPr) return {};
  const out: Partial<RawTextLevelStyle> = {};
  const sz = getOptionalIntAttr(rPr, 'sz');
  if (sz !== undefined && sz > 0) out.fontSize = Math.max(6, sz / 100);
  const b = getAttr(rPr, 'b');
  if (b !== null) out.bold = b === '1';
  const i = getAttr(rPr, 'i');
  if (i !== null) out.italic = i === '1';
  const u = getAttr(rPr, 'u');
  if (u !== null) out.underline = u !== 'none';
  const strike = getAttr(rPr, 'strike');
  if (strike !== null) out.strikethrough = strike !== 'noStrike';

  const latin = getFirstChild(rPr, 'latin');
  const cs = getFirstChild(rPr, 'cs');
  const ea = getFirstChild(rPr, 'ea');
  const latinFace = resolveTypefaceToken(getAttr(latin, 'typeface'), themeCtx, false);
  const csFace = resolveTypefaceToken(getAttr(cs, 'typeface'), themeCtx, true);
  const eaFace = resolveTypefaceToken(getAttr(ea, 'typeface'), themeCtx, false);
  if (latinFace) out.fontFamily = latinFace;
  if (csFace) out.csFontFamily = csFace;
  if (eaFace) out.eaFontFamily = eaFace;

  const solid = getFirstChild(rPr, 'solidFill');
  if (solid) {
    out.color = resolveOoxmlColor(solid, themeCtx.theme, themeCtx.theme.colors.dk1, clrMap).color;
  }
  return out;
}

function parsePPrFields(
  pPr: Element | null,
  themeCtx: ThemeParseResult,
  clrMap: OoxmlColorMap
): RawTextLevelStyle {
  if (!pPr) return {};
  const out: RawTextLevelStyle = { ...parseRPrFields(getFirstChild(pPr, 'defRPr'), themeCtx, clrMap) };

  const algn = getAttr(pPr, 'algn');
  if (algn) {
    out.align = algn === 'ctr' ? 'center' : algn === 'r' ? 'right' : algn === 'just' ? 'justify' : 'left';
  }
  const rtlAttr = getAttr(pPr, 'rtl');
  if (rtlAttr !== null) out.rtl = rtlAttr === '1';

  const marL = getOptionalIntAttr(pPr, 'marL');
  if (marL !== undefined) out.marginLeftPt = Math.max(0, emuToPt(marL));
  const indent = getOptionalIntAttr(pPr, 'indent');
  if (indent !== undefined) out.indentPt = emuToPt(indent);

  if (getFirstChild(pPr, 'buAutoNum')) {
    out.listType = 'number';
  } else if (getFirstChild(pPr, 'buChar')) {
    out.listType = 'bullet';
    out.bulletChar = getAttr(getFirstChild(pPr, 'buChar'), 'char') ?? '•';
  } else if (getFirstChild(pPr, 'buNone')) {
    out.listType = 'none';
  }

  const lnSpc = getFirstChild(pPr, 'lnSpc');
  if (lnSpc) {
    const spcPct = getFirstChild(lnSpc, 'spcPct');
    const spcPts = getFirstChild(lnSpc, 'spcPts');
    if (spcPct) {
      out.lineSpacing = Math.max(0.65, getIntAttr(spcPct, 'val', 115000) / 100000);
      out.exactLineSpacingPt = undefined;
    } else if (spcPts) {
      out.exactLineSpacingPt = Math.max(6, getIntAttr(spcPts, 'val', 1400) / 100);
    }
  }

  const spcBef = getFirstChild(pPr, 'spcBef');
  if (spcBef) {
    const pts = getFirstChild(spcBef, 'spcPts');
    const pct = getFirstChild(spcBef, 'spcPct');
    if (pts) out.spaceBefore = Math.max(0, getIntAttr(pts, 'val', 0) / 100);
    else if (pct) out.spaceBeforePct = Math.max(0, getIntAttr(pct, 'val', 0) / 100000);
  }

  const spcAft = getFirstChild(pPr, 'spcAft');
  if (spcAft) {
    const pts = getFirstChild(spcAft, 'spcPts');
    const pct = getFirstChild(spcAft, 'spcPct');
    if (pts) out.spaceAfter = Math.max(0, getIntAttr(pts, 'val', 0) / 100);
    else if (pct) out.spaceAfterPct = Math.max(0, getIntAttr(pct, 'val', 0) / 100000);
  }

  return out;
}

function parseLstStyleMap(
  container: Element | null | undefined,
  themeCtx: ThemeParseResult,
  clrMap: OoxmlColorMap
): LevelStyleMap {
  const map: LevelStyleMap = {};
  if (!container) return map;
  const defPPr = getFirstChild(container, 'defPPr');
  if (defPPr) map[-1] = parsePPrFields(defPPr, themeCtx, clrMap);
  for (let lvl = 1; lvl <= 9; lvl++) {
    const lvlNode = getFirstChild(container, `lvl${lvl}pPr`);
    if (lvlNode) map[lvl - 1] = parsePPrFields(lvlNode, themeCtx, clrMap);
  }
  return map;
}

function mergeRawStyle(base: RawTextLevelStyle, override?: RawTextLevelStyle): RawTextLevelStyle {
  if (!override) return base;
  const out: RawTextLevelStyle = { ...base };
  for (const key of Object.keys(override) as Array<keyof RawTextLevelStyle>) {
    const val = override[key];
    if (val !== undefined) {
      (out as Record<string, unknown>)[key] = val;
    }
  }
  return out;
}

interface PartialBodyPr {
  verticalAlign?: 'top' | 'middle' | 'bottom';
  rtlCol?: boolean;
  wrap?: boolean;
  paddingLeft?: number;
  paddingRight?: number;
  paddingTop?: number;
  paddingBottom?: number;
  autoFit?: 'none' | 'normal' | 'shape';
  fontScale?: number;
  lnSpcReduction?: number;
}

function parsePartialBodyPr(txBody: Element | null): PartialBodyPr | null {
  if (!txBody) return null;
  const bodyPr = getFirstChild(txBody, 'bodyPr');
  if (!bodyPr) return null;
  const anchor = getAttr(bodyPr, 'anchor');
  const rtlColAttr = getAttr(bodyPr, 'rtlCol');
  const wrapAttr = getAttr(bodyPr, 'wrap');
  const lIns = getOptionalIntAttr(bodyPr, 'lIns');
  const rIns = getOptionalIntAttr(bodyPr, 'rIns');
  const tIns = getOptionalIntAttr(bodyPr, 'tIns');
  const bIns = getOptionalIntAttr(bodyPr, 'bIns');

  const normAutofit = getFirstChild(bodyPr, 'normAutofit');
  const spAutoFit = getFirstChild(bodyPr, 'spAutoFit');
  const noAutofit = getFirstChild(bodyPr, 'noAutofit');

  let autoFit: PartialBodyPr['autoFit'];
  let fontScale: number | undefined;
  let lnSpcReduction: number | undefined;
  if (normAutofit) {
    autoFit = 'normal';
    const fs = getOptionalIntAttr(normAutofit, 'fontScale');
    if (fs !== undefined) fontScale = Math.max(0.1, Math.min(1, fs / 100000));
    const lsr = getOptionalIntAttr(normAutofit, 'lnSpcReduction');
    if (lsr !== undefined) lnSpcReduction = Math.max(0, Math.min(0.6, lsr / 100000));
  } else if (spAutoFit) {
    autoFit = 'shape';
  } else if (noAutofit) {
    autoFit = 'none';
  }

  return {
    verticalAlign: anchor === 'ctr' ? 'middle' : anchor === 'b' ? 'bottom' : anchor === 't' ? 'top' : undefined,
    rtlCol: rtlColAttr !== null ? rtlColAttr === '1' : undefined,
    wrap: wrapAttr !== null ? wrapAttr !== 'none' : undefined,
    paddingLeft: lIns !== undefined ? Math.max(0, emuToPt(lIns)) : undefined,
    paddingRight: rIns !== undefined ? Math.max(0, emuToPt(rIns)) : undefined,
    paddingTop: tIns !== undefined ? Math.max(0, emuToPt(tIns)) : undefined,
    paddingBottom: bIns !== undefined ? Math.max(0, emuToPt(bIns)) : undefined,
    autoFit,
    fontScale,
    lnSpcReduction,
  };
}

interface ParsedPlaceholderDef {
  type?: string;
  idx?: string;
  xfrm: PartialXfrm | null;
  bodyPr: PartialBodyPr | null;
  lstStyle: LevelStyleMap;
  fill: FillStyle;
  hasExplicitNoFill: boolean;
  stroke?: StrokeStyle;
  fontRefColor?: string;
  fontRefFamily?: string;
}

interface ParsedMasterInfo {
  bg: SlideBackground | null;
  clrMap: OoxmlColorMap;
  placeholders: ParsedPlaceholderDef[];
  titleStyle: LevelStyleMap;
  bodyStyle: LevelStyleMap;
  otherStyle: LevelStyleMap;
}

interface ParsedLayoutInfo {
  layoutKind: SlideLayoutKind;
  layoutBg: SlideBackground | null;
  clrMap: OoxmlColorMap;
  masterRelPath?: string;
  placeholders: ParsedPlaceholderDef[];
}

function normalizePhTypeAlias(t?: string): string | undefined {
  if (!t) return undefined;
  if (t === 'ctrTitle') return 'title';
  if (t === 'subTitle' || t === 'obj') return 'body';
  return t;
}

function findMatchingPlaceholder(
  phType: string | undefined,
  phIdx: string | undefined,
  list: ParsedPlaceholderDef[]
): ParsedPlaceholderDef | undefined {
  if (list.length === 0) return undefined;
  if (phType && phIdx !== undefined) {
    const exactBoth = list.find((p) => p.type === phType && p.idx === phIdx);
    if (exactBoth) return exactBoth;
  }
  if (phIdx !== undefined) {
    const byIdxAndAlias = list.find(
      (p) =>
        p.idx === phIdx &&
        (!phType || !p.type || p.type === phType || normalizePhTypeAlias(p.type) === normalizePhTypeAlias(phType))
    );
    if (byIdxAndAlias) return byIdxAndAlias;
    const byIdxOnly = list.find((p) => p.idx === phIdx);
    if (byIdxOnly) return byIdxOnly;
  }
  if (phType) {
    const exactType = list.find((p) => p.type === phType);
    if (exactType) return exactType;
    const norm = normalizePhTypeAlias(phType);
    if (norm) {
      const aliasMatch = list.find((p) => normalizePhTypeAlias(p.type) === norm);
      if (aliasMatch) return aliasMatch;
    }
  }
  if (!phType && phIdx === undefined) {
    return list.find((p) => p.type === 'title' || p.type === 'ctrTitle' || p.idx === '0');
  }
  return undefined;
}

const RTL_CHAR_PATTERN = /[\u0590-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/;

function parseShapeStyleFontRef(
  spNode: Element,
  themeCtx: ThemeParseResult,
  clrMap: OoxmlColorMap
): { color?: string; fontFamily?: string } {
  const styleNode = getFirstChild(spNode, 'style');
  const fontRef = styleNode ? getFirstChild(styleNode, 'fontRef') : null;
  if (!fontRef) return {};
  const idx = getAttr(fontRef, 'idx');
  const fontFamily =
    idx === 'major' ? themeCtx.theme.majorFont : idx === 'minor' ? themeCtx.theme.minorFont : undefined;
  const hasClr =
    getFirstChild(fontRef, 'schemeClr') ||
    getFirstChild(fontRef, 'srgbClr') ||
    getFirstChild(fontRef, 'prstClr') ||
    getFirstChild(fontRef, 'sysClr');
  const color = hasClr ? resolveOoxmlColor(fontRef, themeCtx.theme, themeCtx.theme.colors.dk1, clrMap).color : undefined;
  return { color, fontFamily };
}

function collectPlaceholdersFromSpTree(
  rootXml: Document,
  themeCtx: ThemeParseResult,
  clrMap: OoxmlColorMap
): ParsedPlaceholderDef[] {
  const spTree = findFirstDescendant(rootXml, 'spTree');
  if (!spTree) return [];
  const defs: ParsedPlaceholderDef[] = [];
  for (const sp of getChildElements(spTree, 'sp')) {
    const nvSpPr = getFirstChild(sp, 'nvSpPr');
    const nvPr = nvSpPr ? getFirstChild(nvSpPr, 'nvPr') : null;
    const ph = nvPr ? getFirstChild(nvPr, 'ph') : null;
    if (!ph) continue;
    const spPr = getFirstChild(sp, 'spPr');
    const txBody = getFirstChild(sp, 'txBody');
    const lstStyle = txBody ? getFirstChild(txBody, 'lstStyle') : null;
    const fontRef = parseShapeStyleFontRef(sp, themeCtx, clrMap);
    defs.push({
      type: getAttr(ph, 'type') ?? undefined,
      idx: getAttr(ph, 'idx') ?? undefined,
      xfrm: parsePartialXfrm(spPr),
      bodyPr: parsePartialBodyPr(txBody),
      lstStyle: parseLstStyleMap(lstStyle, themeCtx, clrMap),
      fill: parseFill(spPr, themeCtx.theme, clrMap),
      hasExplicitNoFill: Boolean(spPr && getFirstChild(spPr, 'noFill')),
      stroke: parseStroke(spPr, themeCtx.theme, clrMap),
      fontRefColor: fontRef.color,
      fontRefFamily: fontRef.fontFamily,
    });
  }
  return defs;
}

interface TextCascadeContext {
  themeCtx: ThemeParseResult;
  clrMap: OoxmlColorMap;
  presDefaultStyle: LevelStyleMap;
  masterStyle?: LevelStyleMap;
  masterPhStyle?: LevelStyleMap;
  layoutPhStyle?: LevelStyleMap;
  shapeLstStyle?: LevelStyleMap;
  layoutBodyPr?: PartialBodyPr | null;
  masterBodyPr?: PartialBodyPr | null;
  defaultFontSize: number;
  defaultColor: string;
  defaultFontFamily?: string;
  defaultVerticalAlign?: 'top' | 'middle' | 'bottom';
}

function parseParagraphs(
  txBody: Element | null,
  ctx: TextCascadeContext,
  rels: Record<string, string>
): {
  paragraphs: TextParagraph[];
  verticalAlign: 'top' | 'middle' | 'bottom';
  direction: 'ltr' | 'rtl';
  paddingLeft: number;
  paddingRight: number;
  paddingTop: number;
  paddingBottom: number;
  wrap: boolean;
  autoFit: 'none' | 'normal' | 'shape';
  fontScale?: number;
  lnSpcReduction?: number;
} {
  const slideBody = parsePartialBodyPr(txBody);
  const verticalAlign =
    slideBody?.verticalAlign ??
    ctx.layoutBodyPr?.verticalAlign ??
    ctx.masterBodyPr?.verticalAlign ??
    ctx.defaultVerticalAlign ??
    'top';
  const bodyRtl = Boolean(slideBody?.rtlCol ?? ctx.layoutBodyPr?.rtlCol ?? ctx.masterBodyPr?.rtlCol ?? false);
  const wrap = slideBody?.wrap ?? ctx.layoutBodyPr?.wrap ?? ctx.masterBodyPr?.wrap ?? true;
  const paddingLeft = slideBody?.paddingLeft ?? ctx.layoutBodyPr?.paddingLeft ?? ctx.masterBodyPr?.paddingLeft ?? 7.2;
  const paddingRight = slideBody?.paddingRight ?? ctx.layoutBodyPr?.paddingRight ?? ctx.masterBodyPr?.paddingRight ?? 7.2;
  const paddingTop = slideBody?.paddingTop ?? ctx.layoutBodyPr?.paddingTop ?? ctx.masterBodyPr?.paddingTop ?? 3.6;
  const paddingBottom = slideBody?.paddingBottom ?? ctx.layoutBodyPr?.paddingBottom ?? ctx.masterBodyPr?.paddingBottom ?? 3.6;
  const autoFit = slideBody?.autoFit ?? ctx.layoutBodyPr?.autoFit ?? ctx.masterBodyPr?.autoFit ?? 'none';
  const fontScale = slideBody?.fontScale ?? ctx.layoutBodyPr?.fontScale ?? ctx.masterBodyPr?.fontScale;
  const lnSpcReduction = slideBody?.lnSpcReduction ?? ctx.layoutBodyPr?.lnSpcReduction ?? ctx.masterBodyPr?.lnSpcReduction;

  if (!txBody) {
    return {
      paragraphs: [],
      verticalAlign,
      direction: bodyRtl ? 'rtl' : 'ltr',
      paddingLeft,
      paddingRight,
      paddingTop,
      paddingBottom,
      wrap,
      autoFit,
      fontScale,
      lnSpcReduction,
    };
  }

  const shapeLst = parseLstStyleMap(getFirstChild(txBody, 'lstStyle'), ctx.themeCtx, ctx.clrMap);
  const { theme } = ctx.themeCtx;
  const baseFontFamily = ctx.defaultFontFamily ?? theme.minorFont;

  const resolveLevelStyle = (lvl: number): RawTextLevelStyle => {
    let acc: RawTextLevelStyle = {
      fontSize: ctx.defaultFontSize,
      color: ctx.defaultColor,
      fontFamily: baseFontFamily,
      lineSpacing: 1.15,
      spaceBefore: 0,
      spaceAfter: 0,
      listType: 'none',
    };
    acc = mergeRawStyle(acc, ctx.presDefaultStyle[-1]);
    acc = mergeRawStyle(acc, ctx.presDefaultStyle[lvl]);
    acc = mergeRawStyle(acc, ctx.masterStyle?.[-1]);
    acc = mergeRawStyle(acc, ctx.masterStyle?.[lvl]);
    acc = mergeRawStyle(acc, ctx.masterPhStyle?.[-1]);
    acc = mergeRawStyle(acc, ctx.masterPhStyle?.[lvl]);
    acc = mergeRawStyle(acc, ctx.layoutPhStyle?.[-1]);
    acc = mergeRawStyle(acc, ctx.layoutPhStyle?.[lvl]);
    acc = mergeRawStyle(acc, ctx.shapeLstStyle?.[-1]);
    acc = mergeRawStyle(acc, ctx.shapeLstStyle?.[lvl]);
    acc = mergeRawStyle(acc, shapeLst[-1]);
    acc = mergeRawStyle(acc, shapeLst[lvl]);
    return acc;
  };

  const paragraphs: TextParagraph[] = [];
  for (const pNode of getChildElements(txBody, 'p')) {
    const pPr = getFirstChild(pNode, 'pPr');
    const level = Math.max(0, Math.min(8, getIntAttr(pPr, 'lvl', 0)));
    const pStyle = mergeRawStyle(resolveLevelStyle(level), parsePPrFields(pPr, ctx.themeCtx, ctx.clrMap));
    const endParaRPr = getFirstChild(pNode, 'endParaRPr');
    const pDefaults = mergeRawStyle(pStyle, parseRPrFields(endParaRPr, ctx.themeCtx, ctx.clrMap));

    const rtl = pStyle.rtl ?? (bodyRtl ? true : undefined);
    const align: TextParagraph['align'] = pStyle.align ?? (rtl ? 'right' : 'left');
    const listType: TextParagraph['listType'] = pStyle.listType ?? 'none';
    const bulletChar = listType === 'bullet' ? pStyle.bulletChar ?? '•' : undefined;
    const lineSpacing = pStyle.lineSpacing ?? 1.15;
    const exactLineSpacingPt = pStyle.exactLineSpacingPt;
    const paraRefSize = pDefaults.fontSize ?? ctx.defaultFontSize;
    const spaceBefore = pStyle.spaceBefore ?? (pStyle.spaceBeforePct ? pStyle.spaceBeforePct * paraRefSize : 0);
    const spaceAfter = pStyle.spaceAfter ?? (pStyle.spaceAfterPct ? pStyle.spaceAfterPct * paraRefSize : 0);

    const runs: TextRun[] = [];
    for (const child of getChildElements(pNode)) {
      const tag = getLocalName(child);
      if (tag === 'r' || tag === 'fld') {
        const rPr = getFirstChild(child, 'rPr');
        const tNode = getFirstChild(child, 't');
        const text = tNode?.textContent ?? '';
        const mergedRun = mergeRawStyle(pStyle, parseRPrFields(rPr, ctx.themeCtx, ctx.clrMap));
        const fontSize = mergedRun.fontSize ?? ctx.defaultFontSize;
        const isRtlText = RTL_CHAR_PATTERN.test(text);
        const fontFamily =
          (isRtlText && mergedRun.csFontFamily) ||
          mergedRun.fontFamily ||
          mergedRun.csFontFamily ||
          baseFontFamily;

        const highlightNode = rPr ? getFirstChild(rPr, 'highlight') : null;
        const highlightColor = highlightNode
          ? resolveOoxmlColor(highlightNode, theme, '#FEF08A', ctx.clrMap).color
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
          bold: mergedRun.bold ?? false,
          italic: mergedRun.italic ?? false,
          underline: mergedRun.underline ?? false,
          strikethrough: mergedRun.strikethrough ?? false,
          color: mergedRun.color ?? ctx.defaultColor,
          highlightColor,
          hyperlink,
        });
      } else if (tag === 'br') {
        runs.push({
          id: makeId('r'),
          text: '\n',
          fontFamily: pDefaults.fontFamily ?? baseFontFamily,
          fontSize: pDefaults.fontSize ?? ctx.defaultFontSize,
          color: pDefaults.color ?? ctx.defaultColor,
        });
      }
    }

    if (runs.length === 0) {
      runs.push({
        id: makeId('r'),
        text: '',
        fontFamily: pDefaults.fontFamily ?? baseFontFamily,
        fontSize: pDefaults.fontSize ?? ctx.defaultFontSize,
        color: pDefaults.color ?? ctx.defaultColor,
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
      exactLineSpacingPt,
      spaceBefore,
      spaceAfter,
      marginLeftPt: pStyle.marginLeftPt,
      indentPt: pStyle.indentPt,
      rtl,
    });
  }

  return {
    paragraphs,
    verticalAlign,
    direction: bodyRtl ? 'rtl' : 'ltr',
    paddingLeft,
    paddingRight,
    paddingTop,
    paddingBottom,
    wrap,
    autoFit,
    fontScale,
    lnSpcReduction,
  };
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
  const bytes = await readZipEntryBytesBounded(zip, file, PPTX_LIMITS.MAX_IMAGE_ENTRY_BYTES, mediaPath);
  const base64 = encodeUint8ToBase64(bytes);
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

const MAX_EMBEDDED_MEDIA_BYTES = PPTX_LIMITS.MAX_MEDIA_ENTRY_BYTES;

async function ensureBinaryMediaAsset(
  zip: JSZip,
  mediaPath: string,
  assets: Record<string, MediaAsset>,
  pathToAssetId: Map<string, string>
): Promise<{ assetId: string; mimeType: string; mediaKind: 'video' | 'audio' } | null> {
  const inferred = inferMediaMimeType(mediaPath);
  if (!inferred) return null;
  const cacheKey = `media::${mediaPath}`;
  const existingId = pathToAssetId.get(cacheKey);
  if (existingId && assets[existingId]) {
    return { assetId: existingId, mimeType: assets[existingId].mimeType, mediaKind: inferred.mediaKind };
  }
  const file = zip.file(mediaPath);
  if (!file) return null;
  const bytes = await readZipEntryBytesBounded(zip, file, MAX_EMBEDDED_MEDIA_BYTES, mediaPath);
  if (bytes.byteLength === 0) {
    return null;
  }
  const base64 = encodeUint8ToBase64(bytes);
  const assetId = makeId('medasset');
  assets[assetId] = {
    id: assetId,
    fileName: mediaPath.split('/').pop() ?? 'media.mp4',
    mimeType: inferred.mimeType,
    dataBase64: base64,
  };
  pathToAssetId.set(cacheKey, assetId);
  return { assetId, mimeType: inferred.mimeType, mediaKind: inferred.mediaKind };
}

async function parseChartXml(zip: JSZip, chartPath: string, theme: PresentationTheme): Promise<Omit<ChartElement, keyof import('@shared/documentModel').BaseElement | 'type'> | null> {
  const file = zip.file(chartPath);
  if (!file) return null;
  const xml = parseXml(await readZipXmlBounded(zip, file, chartPath));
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
  const xml = parseXml(await readZipXmlBounded(zip, file, dataPath));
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

interface SpTreeParseContext {
  slideWidth: number;
  slideHeight: number;
  clrMap: OoxmlColorMap;
  presDefaultStyle: LevelStyleMap;
  layoutInfo: ParsedLayoutInfo | null;
  masterInfo: ParsedMasterInfo | null;
}

async function parseSpTreeChildren(
  spTree: Element,
  zip: JSZip,
  rels: Record<string, string>,
  themeCtx: ThemeParseResult,
  assets: Record<string, MediaAsset>,
  pathToAssetId: Map<string, string>,
  warnings: CompatibilityWarning[],
  slideIndex: number,
  parseCtx: SpTreeParseContext
): Promise<SlideElement[]> {
  const { theme } = themeCtx;
  const elements: SlideElement[] = [];

  for (const child of getChildElements(spTree)) {
    const tag = getLocalName(child);
    if (tag === 'sp') {
      const nvSpPr = getFirstChild(child, 'nvSpPr');
      const cNvPr = nvSpPr ? getFirstChild(nvSpPr, 'cNvPr') : null;
      const nvPr = nvSpPr ? getFirstChild(nvSpPr, 'nvPr') : null;
      const ph = nvPr ? getFirstChild(nvPr, 'ph') : null;
      const hasPhNode = Boolean(ph);
      const rawPhType = getAttr(ph, 'type') ?? undefined;
      const rawPhIdx = getAttr(ph, 'idx') ?? undefined;
      const pptxNodeId = getAttr(cNvPr, 'id') ?? undefined;
      const name = getAttr(cNvPr, 'name') ?? undefined;

      const layoutPh = hasPhNode
        ? findMatchingPlaceholder(rawPhType, rawPhIdx, parseCtx.layoutInfo?.placeholders ?? [])
        : undefined;
      const masterPh = hasPhNode
        ? findMatchingPlaceholder(
            rawPhType ?? layoutPh?.type,
            rawPhIdx ?? layoutPh?.idx,
            parseCtx.masterInfo?.placeholders ?? []
          )
        : undefined;
      const placeholderType = rawPhType ?? layoutPh?.type ?? masterPh?.type ?? (hasPhNode ? 'body' : undefined);

      const spPr = getFirstChild(child, 'spPr');
      const slideXfrm = parsePartialXfrm(spPr);
      const { x, y, width, height, rotation } = resolveInheritedXfrm(
        slideXfrm,
        layoutPh?.xfrm ?? null,
        masterPh?.xfrm ?? null,
        placeholderType,
        parseCtx.slideWidth,
        parseCtx.slideHeight
      );

      const txBody = getFirstChild(child, 'txBody');
      const prstGeom = spPr ? getFirstChild(spPr, 'prstGeom') : null;
      const custGeom = spPr ? getFirstChild(spPr, 'custGeom') : null;
      const prst = getAttr(prstGeom, 'prst');
      const hasSlideExplicitNoFill = Boolean(spPr && getFirstChild(spPr, 'noFill'));
      const slideFill = parseFill(spPr, theme, parseCtx.clrMap);
      const fill =
        slideFill.type !== 'none' || hasSlideExplicitNoFill
          ? slideFill
          : layoutPh && !layoutPh.hasExplicitNoFill && layoutPh.fill.type !== 'none'
          ? layoutPh.fill
          : masterPh && !masterPh.hasExplicitNoFill && masterPh.fill.type !== 'none'
          ? masterPh.fill
          : slideFill;
      const stroke = parseStroke(spPr, theme, parseCtx.clrMap) ?? layoutPh?.stroke ?? masterPh?.stroke;

      const fontRef = parseShapeStyleFontRef(child, themeCtx, parseCtx.clrMap);
      const effectiveFontRefColor = fontRef.color ?? layoutPh?.fontRefColor ?? masterPh?.fontRefColor;
      const effectiveFontRefFamily = fontRef.fontFamily ?? layoutPh?.fontRefFamily ?? masterPh?.fontRefFamily;

      const defaultSize =
        placeholderType === 'ctrTitle'
          ? 44
          : placeholderType === 'title'
          ? 32
          : placeholderType === 'subTitle'
          ? 22
          : 18;

      const masterTxStyle = hasPhNode
        ? placeholderType === 'title' || placeholderType === 'ctrTitle'
          ? parseCtx.masterInfo?.titleStyle
          : placeholderType === 'body' || placeholderType === 'subTitle' || placeholderType === 'obj'
          ? parseCtx.masterInfo?.bodyStyle
          : parseCtx.masterInfo?.otherStyle
        : undefined;

      const parsedText = parseParagraphs(
        txBody,
        {
          themeCtx,
          clrMap: parseCtx.clrMap,
          presDefaultStyle: parseCtx.presDefaultStyle,
          masterStyle: masterTxStyle,
          masterPhStyle: masterPh?.lstStyle,
          layoutPhStyle: layoutPh?.lstStyle,
          layoutBodyPr: layoutPh?.bodyPr ?? null,
          masterBodyPr: masterPh?.bodyPr ?? null,
          defaultFontSize: defaultSize,
          defaultColor: effectiveFontRefColor ?? resolveOoxmlColor(null, theme, theme.colors.dk1, parseCtx.clrMap).color,
          defaultFontFamily: effectiveFontRefFamily,
          defaultVerticalAlign:
            placeholderType === 'ctrTitle' || placeholderType === 'title'
              ? 'top'
              : prstGeom && !hasPhNode
              ? 'middle'
              : 'top',
        },
        rels
      );
      const hasTextContent = parsedText.paragraphs.some((p) => p.runs.some((r) => r.text.length > 0));

      const isTextOnly =
        (getAttr(nvSpPr ? getFirstChild(nvSpPr, 'cNvSpPr') : null, 'txBox') === '1' ||
          hasPhNode ||
          prst === 'rect') &&
        fill.type === 'none' &&
        !stroke &&
        !custGeom;

      const builtTextStyle = createEmptyTextStyle();
      builtTextStyle.verticalAlign = parsedText.verticalAlign;
      builtTextStyle.direction = parsedText.direction;
      builtTextStyle.paddingLeft = parsedText.paddingLeft;
      builtTextStyle.paddingRight = parsedText.paddingRight;
      builtTextStyle.paddingTop = parsedText.paddingTop;
      builtTextStyle.paddingBottom = parsedText.paddingBottom;
      builtTextStyle.wrap = parsedText.wrap;
      builtTextStyle.autoFit = parsedText.autoFit;
      if (parsedText.fontScale !== undefined) builtTextStyle.fontScale = parsedText.fontScale;
      if (parsedText.lnSpcReduction !== undefined) builtTextStyle.lnSpcReduction = parsedText.lnSpcReduction;

      if (isTextOnly || (txBody && !prstGeom && !custGeom)) {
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
                    lineSpacing: 1.15,
                    spaceBefore: 0,
                    spaceAfter: 0,
                    runs: [{ id: makeId('r'), text: '', fontFamily: theme.minorFont, fontSize: defaultSize, color: theme.colors.dk1 }],
                  },
                ],
          textStyle: builtTextStyle,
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
          textStyle: hasTextContent ? builtTextStyle : undefined,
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
      const nvPr = nvPicPr ? getFirstChild(nvPicPr, 'nvPr') : null;
      const videoRef = nvPr ? getFirstChild(nvPr, 'videoFile') : null;
      const audioRef = nvPr ? getFirstChild(nvPr, 'audioFile') : null;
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
      const stroke = parseStroke(spPr, theme, parseCtx.clrMap);

      if (videoRef || audioRef) {
        const p14Media = nvPr ? findFirstDescendant(nvPr, 'media') : null;
        const mediaRelId =
          getAttr(videoRef, 'link') ??
          getAttr(videoRef, 'embed') ??
          getAttr(audioRef, 'link') ??
          getAttr(audioRef, 'embed') ??
          (p14Media ? getAttr(p14Media, 'embed') ?? getAttr(p14Media, 'link') : null);
        const mediaTargetPath = mediaRelId ? rels[mediaRelId] : undefined;
        const resolvedMedia =
          mediaTargetPath && !/^https?:/i.test(mediaTargetPath)
            ? await ensureBinaryMediaAsset(zip, mediaTargetPath, assets, pathToAssetId)
            : null;
        const mediaKind: 'video' | 'audio' = videoRef ? 'video' : resolvedMedia?.mediaKind ?? 'audio';
        const mediaEl: MediaElement = {
          id: makeId('med'),
          type: 'media',
          name: getAttr(cNvPr, 'name') ?? (mediaKind === 'video' ? 'Video' : 'Audio'),
          label: getAttr(cNvPr, 'name') ?? (mediaKind === 'video' ? 'Embedded Video' : 'Embedded Audio'),
          mediaKind,
          assetId: resolved?.assetId,
          mediaAssetId: resolvedMedia?.assetId,
          mimeType: resolvedMedia?.mimeType,
          loop: mediaKind === 'video',
          x,
          y,
          width,
          height,
          rotation,
          opacity,
          protectedUnsupported: true,
          pptxNodeId: getAttr(cNvPr, 'id') ?? undefined,
          pptxRawXml: serializeXml(child),
        };
        elements.push(mediaEl);
        if (!resolvedMedia) {
          warnings.push({
            code: 'MEDIA_PLACEHOLDER',
            severity: 'info',
            slideIndex,
            message: `Slide ${slideIndex + 1}: Embedded ${mediaEl.mediaKind} "${mediaEl.label}" preserved non-destructively (external/unsupported stream).`,
          });
        }
      } else if (resolved) {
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
      const stroke = parseStroke(spPr, theme, parseCtx.clrMap) ?? { color: theme.colors.dk1, width: 2, opacity: 1 };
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
        themeCtx,
        assets,
        pathToAssetId,
        warnings,
        slideIndex,
        parseCtx
      );

      const mapChildCoords = (item: SlideElement): SlideElement => {
        const mapped: SlideElement = {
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
        } else if (mapped.type === 'group') {
          mapped.children = mapped.children.map(mapChildCoords);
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
            const parsed = parseParagraphs(
              txBody,
              {
                themeCtx,
                clrMap: parseCtx.clrMap,
                presDefaultStyle: parseCtx.presDefaultStyle,
                defaultFontSize: 13,
                defaultColor: theme.colors.dk1,
              },
              rels
            );
            const text = parsed.paragraphs.map((p) => p.runs.map((r) => r.text).join('')).join('\n');
            const tcPr = getFirstChild(tc, 'tcPr');
            const solid = tcPr ? getFirstChild(tcPr, 'solidFill') : null;
            const fillColor = solid ? resolveOoxmlColor(solid, theme, '#F8FAFC', parseCtx.clrMap).color : undefined;
            const firstRun = parsed.paragraphs[0]?.runs[0];
            return {
              id: makeId('cell'),
              text,
              fillColor,
              textColor: firstRun?.color ?? theme.colors.dk1,
              bold: firstRun?.bold,
              fontSize: firstRun?.fontSize,
              align: parsed.paragraphs[0]?.align === 'center' ? 'center' : parsed.paragraphs[0]?.align === 'right' ? 'right' : 'left',
              colSpan: getIntAttr(tc, 'gridSpan', 1),
              rowSpan: getIntAttr(tc, 'rowSpan', 1),
              hMerge: getAttr(tc, 'hMerge') === '1' || getAttr(tc, 'hMerge') === 'true' || undefined,
              vMerge: getAttr(tc, 'vMerge') === '1' || getAttr(tc, 'vMerge') === 'true' || undefined,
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
          const chartLabel = getAttr(cNvPr, 'name') ?? 'Chart';
          elements.push({
            id: makeId('unsup'),
            type: 'unsupported',
            name: chartLabel,
            label: chartLabel,
            reason: 'Complex PowerPoint chart preserved intact from original XML.',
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
  pathToAssetId: Map<string, string>,
  clrMap?: OoxmlColorMap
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
    const fill = parseFill(bgPr, theme, clrMap);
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
    const { color } = resolveOoxmlColor(bgRef, theme, '#FFFFFF', clrMap);
    return { type: 'solid', color, opacity: 1 };
  }
  return null;
}

export async function parsePptxBuffer(
  bytes: Uint8Array | ArrayBuffer,
  options?: { filePath?: string; fileName?: string; extension?: string; maxCumulativeBytes?: number }
): Promise<SlideFlowDocument> {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const zip = await JSZip.loadAsync(u8);
  initZipBudget(zip, options?.maxCumulativeBytes ?? PPTX_LIMITS.MAX_CUMULATIVE_BYTES);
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

  const themeCtx = await parseTheme(zip);
  const { theme } = themeCtx;
  const presEntry = zip.file('ppt/presentation.xml');
  const presXmlText = presEntry ? await readZipXmlBounded(zip, presEntry, 'ppt/presentation.xml') : null;
  if (!presXmlText) {
    throw new Error('Invalid PowerPoint package: missing ppt/presentation.xml');
  }
  const presXml = parseXml(presXmlText);
  const presRels = await parseRels(zip, 'ppt/presentation.xml');
  const defaultClrMap = parseOoxmlColorMap(null);
  const presDefaultStyle = parseLstStyleMap(findFirstDescendant(presXml, 'defaultTextStyle'), themeCtx, defaultClrMap);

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
  const layoutCache = new Map<string, ParsedLayoutInfo>();
  const masterCache = new Map<string, ParsedMasterInfo>();
  const slides: SlideModel[] = [];

  const sldIdLst = findFirstDescendant(presXml, 'sldIdLst');
  const sldIds = sldIdLst ? getChildElements(sldIdLst, 'sldId') : [];
  if (sldIds.length > PPTX_LIMITS.MAX_SLIDES) {
    throw new Error(`Presentation exceeds maximum supported slide count (${PPTX_LIMITS.MAX_SLIDES}).`);
  }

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

    const rawSlideXml = await readZipXmlBounded(zip, slideFile, slidePath);
    const slideXml = parseXml(rawSlideXml);
    const slideRelEntries = await parseRelEntries(zip, slidePath);
    const slideRels = await parseRels(zip, slidePath, slideRelEntries);

    // Check layout & master inheritance (cached per layout/master part path)
    let layoutInfo: ParsedLayoutInfo | null = null;
    let masterInfo: ParsedMasterInfo | null = null;

    const layoutRelPath = Object.values(slideRels).find((p) => p.includes('slideLayouts/'));
    if (layoutRelPath && zip.file(layoutRelPath)) {
      let cachedLayout = layoutCache.get(layoutRelPath);
      if (!cachedLayout) {
        const layoutXml = parseXml(await readZipXmlBounded(zip, zip.file(layoutRelPath)!, layoutRelPath));
        const layoutRels = await parseRels(zip, layoutRelPath);
        const masterRelPath = Object.values(layoutRels).find((p) => p.includes('slideMasters/'));
        let parentMasterClrMap = defaultClrMap;

        if (masterRelPath && zip.file(masterRelPath)) {
          if (!masterCache.has(masterRelPath)) {
            const masterXml = parseXml(await readZipXmlBounded(zip, zip.file(masterRelPath)!, masterRelPath));
            const masterRels = await parseRels(zip, masterRelPath);
            const masterClrMap = parseOoxmlColorMap(findFirstDescendant(masterXml, 'clrMap'), defaultClrMap);
            const txStyles = findFirstDescendant(masterXml, 'txStyles');
            masterCache.set(masterRelPath, {
              bg: await parseBackground(masterXml, zip, masterRels, theme, assets, pathToAssetId, masterClrMap),
              clrMap: masterClrMap,
              placeholders: collectPlaceholdersFromSpTree(masterXml, themeCtx, masterClrMap),
              titleStyle: parseLstStyleMap(txStyles ? getFirstChild(txStyles, 'titleStyle') : null, themeCtx, masterClrMap),
              bodyStyle: parseLstStyleMap(txStyles ? getFirstChild(txStyles, 'bodyStyle') : null, themeCtx, masterClrMap),
              otherStyle: parseLstStyleMap(txStyles ? getFirstChild(txStyles, 'otherStyle') : null, themeCtx, masterClrMap),
            });
          }
          parentMasterClrMap = masterCache.get(masterRelPath)?.clrMap ?? defaultClrMap;
        }

        const layoutClrOvr = findFirstDescendant(layoutXml, 'overrideClrMapping');
        const layoutClrMap = layoutClrOvr ? parseOoxmlColorMap(layoutClrOvr, parentMasterClrMap) : parentMasterClrMap;
        const cSld = findFirstDescendant(layoutXml, 'cSld');
        const layoutName = getAttr(cSld, 'name') ?? '';
        cachedLayout = {
          layoutKind: mapLayoutKind(layoutName),
          layoutBg: await parseBackground(layoutXml, zip, layoutRels, theme, assets, pathToAssetId, layoutClrMap),
          clrMap: layoutClrMap,
          masterRelPath,
          placeholders: collectPlaceholdersFromSpTree(layoutXml, themeCtx, layoutClrMap),
        };
        layoutCache.set(layoutRelPath, cachedLayout);
      }
      layoutInfo = cachedLayout;
      if (cachedLayout.masterRelPath) {
        masterInfo = masterCache.get(cachedLayout.masterRelPath) ?? null;
      }
    }

    const slideClrOvr = findFirstDescendant(slideXml, 'overrideClrMapping');
    const slideClrMap = slideClrOvr
      ? parseOoxmlColorMap(slideClrOvr, layoutInfo?.clrMap ?? masterInfo?.clrMap ?? defaultClrMap)
      : layoutInfo?.clrMap ?? masterInfo?.clrMap ?? defaultClrMap;

    const layoutKind: SlideLayoutKind = layoutInfo?.layoutKind ?? 'titleAndContent';
    const layoutBg: SlideBackground | null = layoutInfo?.layoutBg ?? null;
    const masterBg: SlideBackground | null = masterInfo?.bg ?? null;

    const slideBg =
      (await parseBackground(slideXml, zip, slideRels, theme, assets, pathToAssetId, slideClrMap)) ??
      layoutBg ??
      masterBg ?? { type: 'solid', color: '#FFFFFF', opacity: 1 };

    const spTree = findFirstDescendant(slideXml, 'spTree');
    const elements = spTree
      ? await parseSpTreeChildren(spTree, zip, slideRels, themeCtx, assets, pathToAssetId, warnings, i, {
          slideWidth,
          slideHeight,
          clrMap: slideClrMap,
          presDefaultStyle,
          layoutInfo,
          masterInfo,
        })
      : [];

    // Speaker notes
    let notes = '';
    const notesRelPath = Object.values(slideRels).find((p) => p.includes('notesSlides/'));
    if (notesRelPath && zip.file(notesRelPath)) {
      const notesXml = parseXml(await readZipXmlBounded(zip, zip.file(notesRelPath)!, notesRelPath));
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
      pptxLayoutPath: layoutRelPath,
      pptxRawSlideXml: rawSlideXml,
      pptxNotesPath: notesRelPath,
      pptxRels: slideRels,
      pptxRelEntries: slideRelEntries,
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
