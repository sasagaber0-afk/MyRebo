import JSZip from 'jszip';
import {
  ptToEmu,
  type FillStyle,
  type GroupElement,
  type ImageElement,
  type LineConnectorElement,
  type MediaAsset,
  type PptxRelEntry,
  type ShapeElement,
  type ShapeKind,
  type SlideElement,
  type SlideFlowDocument,
  type SlideModel,
  type StrokeStyle,
  type TableElement,
  type TextElement,
  type TextParagraph,
} from '@shared/documentModel';
import { findDescendants, getAttr, parseXml } from '@engine/parser/xmlUtils';
import { base64ToUint8Array, uint8ArrayToBase64 } from '@engine/parser/documentLoader';

function escXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function hex6(color?: string, fallback = '0F172A'): string {
  if (!color || color === 'transparent') return fallback;
  const clean = color.replace('#', '').toUpperCase();
  if (clean.length === 3) return clean.split('').map((c) => c + c).join('');
  return clean.slice(0, 6).padEnd(6, '0');
}

function extForMime(mime: string): string {
  if (mime.includes('jpeg') || mime.includes('jpg')) return 'jpg';
  if (mime.includes('svg')) return 'svg';
  if (mime.includes('webp')) return 'webp';
  if (mime.includes('gif')) return 'gif';
  return 'png';
}

function shapeKindToPreset(kind: ShapeKind): string {
  switch (kind) {
    case 'roundRect':
      return 'roundRect';
    case 'circle':
    case 'ellipse':
      return 'ellipse';
    case 'triangle':
      return 'triangle';
    case 'diamond':
      return 'diamond';
    case 'pentagon':
      return 'pentagon';
    case 'hexagon':
      return 'hexagon';
    case 'star5':
      return 'star5';
    case 'rightArrow':
      return 'rightArrow';
    case 'leftArrow':
      return 'leftArrow';
    case 'upArrow':
      return 'upArrow';
    case 'downArrow':
      return 'downArrow';
    case 'doubleArrow':
      return 'leftRightArrow';
    case 'callout':
      return 'wedgeRectCallout';
    case 'cloud':
      return 'cloud';
    default:
      return 'rect';
  }
}

function serializeFill(fill?: FillStyle): string {
  if (!fill || fill.type === 'none') return '<a:noFill/>';
  if (fill.type === 'gradient' && fill.gradientStops && fill.gradientStops.length >= 2) {
    const stops = fill.gradientStops
      .map(
        (s) =>
          `<a:gs pos="${Math.round(Math.max(0, Math.min(1, s.offset)) * 100000)}"><a:srgbClr val="${hex6(s.color)}"/></a:gs>`
      )
      .join('');
    const ang = Math.round(((fill.gradientAngle ?? 90) % 360) * 60000);
    return `<a:gradFill><a:gsLst>${stops}</a:gsLst><a:lin ang="${ang}" scaled="1"/></a:gradFill>`;
  }
  const alpha = fill.opacity !== undefined && fill.opacity < 1 ? `<a:alpha val="${Math.round(fill.opacity * 100000)}"/>` : '';
  return `<a:solidFill><a:srgbClr val="${hex6(fill.color, '3B82F6')}">${alpha}</a:srgbClr></a:solidFill>`;
}

function serializeStroke(stroke?: StrokeStyle): string {
  if (!stroke || stroke.width <= 0 || stroke.color === 'transparent' || stroke.opacity === 0) {
    return '<a:ln><a:noFill/></a:ln>';
  }
  const wEmu = Math.max(6350, ptToEmu(stroke.width));
  const alpha =
    stroke.opacity !== undefined && stroke.opacity < 1
      ? `<a:alpha val="${Math.round(stroke.opacity * 100000)}"/>`
      : '';
  const dash =
    stroke.dash === 'dotted'
      ? '<a:prstDash val="dot"/>'
      : stroke.dash === 'dashed'
      ? '<a:prstDash val="dash"/>'
      : '<a:prstDash val="solid"/>';
  return `<a:ln w="${wEmu}"><a:solidFill><a:srgbClr val="${hex6(stroke.color)}">${alpha}</a:srgbClr></a:solidFill>${dash}</a:ln>`;
}

function serializeParagraphs(
  paragraphs: TextParagraph[],
  verticalAlign: 'top' | 'middle' | 'bottom' = 'top',
  direction: 'ltr' | 'rtl' = 'ltr',
  ctx?: SlideSerializeContext
): string {
  const anchor = verticalAlign === 'middle' ? 'ctr' : verticalAlign === 'bottom' ? 'b' : 't';
  const rtlCol = direction === 'rtl' ? ' rtlCol="1"' : '';
  const pXml = paragraphs
    .map((p) => {
      const algn = p.align === 'center' ? 'ctr' : p.align === 'right' ? 'r' : p.align === 'justify' ? 'just' : 'l';
      const rtlAttr = p.rtl ? ' rtl="1"' : '';
      const bulletXml =
        p.listType === 'number'
          ? '<a:buAutoNum type="arabicPeriod"/>'
          : p.listType === 'bullet'
          ? `<a:buChar char="${escXml(p.bulletChar ?? '•')}"/>`
          : '<a:buNone/>';
      const lnSpc = `<a:lnSpc><a:spcPct val="${Math.round((p.lineSpacing || 1.2) * 100000)}"/></a:lnSpc>`;
      const spcBef = p.spaceBefore > 0 ? `<a:spcBef><a:spcPts val="${Math.round(p.spaceBefore * 100)}"/></a:spcBef>` : '';
      const spcAft = p.spaceAfter > 0 ? `<a:spcAft><a:spcPts val="${Math.round(p.spaceAfter * 100)}"/></a:spcAft>` : '';

      const runsXml = p.runs
        .map((r) => {
          const sz = Math.round((r.fontSize || 18) * 100);
          const b = r.bold ? ' b="1"' : '';
          const i = r.italic ? ' i="1"' : '';
          const u = r.underline ? ' u="sng"' : '';
          const strike = r.strikethrough ? ' strike="sngStrike"' : '';
          const highlight = r.highlightColor
            ? `<a:highlight><a:srgbClr val="${hex6(r.highlightColor, 'FEF08A')}"/></a:highlight>`
            : '';
          let hlinkXml = '';
          if (r.hyperlink && ctx) {
            const tooltipAttr = r.hyperlink.tooltip ? ` tooltip="${escXml(r.hyperlink.tooltip)}"` : '';
            if (r.hyperlink.type === 'url' && /^(https?:|mailto:)/i.test(r.hyperlink.target)) {
              const rid = ctx.addExternalRel(
                'http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink',
                r.hyperlink.target
              );
              hlinkXml = `<a:hlinkClick r:id="${rid}"${tooltipAttr}/>`;
            } else if (r.hyperlink.type === 'slide') {
              const targetRel = ctx.resolveSlideJumpTarget(r.hyperlink.target);
              if (targetRel) {
                const rid = ctx.addRel(
                  'http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide',
                  targetRel
                );
                hlinkXml = `<a:hlinkClick r:id="${rid}" action="ppaction://hlinksldjump"${tooltipAttr}/>`;
              }
            }
          }
          const face = escXml(r.fontFamily || 'Inter');
          return `<a:r><a:rPr lang="en-US" sz="${sz}"${b}${i}${u}${strike} dirty="0"><a:solidFill><a:srgbClr val="${hex6(r.color)}"/></a:solidFill>${highlight}<a:latin typeface="${face}"/>${hlinkXml}</a:rPr><a:t>${escXml(r.text)}</a:t></a:r>`;
        })
        .join('');

      return `<a:p><a:pPr algn="${algn}" lvl="${p.level}"${rtlAttr}>${lnSpc}${spcBef}${spcAft}${bulletXml}</a:pPr>${runsXml}</a:p>`;
    })
    .join('');

  return `<p:txBody><a:bodyPr wrap="square" anchor="${anchor}"${rtlCol}/><a:lstStyle/>${pXml}</p:txBody>`;
}

interface SlideRelItem {
  id: string;
  type: string;
  target: string;
  targetMode?: string;
}

class SlideSerializeContext {
  public rels: SlideRelItem[] = [];
  private relById = new Map<string, SlideRelItem>();
  private relSeq = 1;
  private nodeSeq = 2;

  constructor(
    private doc: SlideFlowDocument,
    private zip: JSZip,
    private assets: Record<string, MediaAsset>,
    private mediaPathByAssetId: Map<string, string>,
    private usedExtensions: Set<string>
  ) {}

  public nextNodeId(): number {
    this.nodeSeq += 1;
    return this.nodeSeq;
  }

  public reserveExactRel(id: string, type: string, target: string, targetMode?: string): void {
    if (!id || !target || this.relById.has(id)) return;
    const item: SlideRelItem = targetMode ? { id, type, target, targetMode } : { id, type, target };
    this.relById.set(id, item);
    this.rels.push(item);
    const match = /^rId(\d+)$/.exec(id);
    if (match) {
      this.relSeq = Math.max(this.relSeq, Number(match[1]) + 1);
    }
  }

  public addRel(type: string, target: string, targetMode?: string): string {
    while (this.relById.has(`rId${this.relSeq}`)) {
      this.relSeq += 1;
    }
    const id = `rId${this.relSeq++}`;
    const item: SlideRelItem = targetMode ? { id, type, target, targetMode } : { id, type, target };
    this.relById.set(id, item);
    this.rels.push(item);
    return id;
  }

  public addExternalRel(type: string, target: string): string {
    return this.addRel(type, target, 'External');
  }

  public resolveSlideJumpTarget(rawTarget: string): string | null {
    const clean = rawTarget.trim();
    if (!clean) return null;
    const byIdIdx = this.doc.slides.findIndex((s) => s.id === clean);
    if (byIdIdx >= 0) {
      return `slide${byIdIdx + 1}.xml`;
    }
    const m = /(?:^|\/)slide(\d+)\.xml$/i.exec(clean);
    if (m) {
      return `slide${m[1]}.xml`;
    }
    return null;
  }

  public registerAsset(assetId: string): string | null {
    const asset = this.assets[assetId];
    if (!asset) return null;
    let mediaPath = this.mediaPathByAssetId.get(assetId);
    if (!mediaPath) {
      const ext = extForMime(asset.mimeType);
      this.usedExtensions.add(ext);
      const index = this.mediaPathByAssetId.size + 1;
      mediaPath = `ppt/media/sf_media_${index}.${ext}`;
      this.zip.file(mediaPath, base64ToUint8Array(asset.dataBase64));
      this.mediaPathByAssetId.set(assetId, mediaPath);
    }
    const relTarget = `../media/${mediaPath.split('/').pop()}`;
    return this.addRel(
      'http://schemas.openxmlformats.org/officeDocument/2006/relationships/image',
      relTarget
    );
  }
}

function serializeXfrm(x: number, y: number, w: number, h: number, rot = 0, flipH = false, flipV = false): string {
  const rotAttr = rot ? ` rot="${Math.round(rot * 60000)}"` : '';
  const fhAttr = flipH ? ' flipH="1"' : '';
  const fvAttr = flipV ? ' flipV="1"' : '';
  return `<a:xfrm${rotAttr}${fhAttr}${fvAttr}><a:off x="${ptToEmu(x)}" y="${ptToEmu(y)}"/><a:ext cx="${Math.max(12700, ptToEmu(w))}" cy="${Math.max(12700, ptToEmu(h))}"/></a:xfrm>`;
}

function serializeElement(el: SlideElement, ctx: SlideSerializeContext): string {
  // Preserve protected unsupported XML verbatim if available!
  if (el.protectedUnsupported && el.pptxRawXml) {
    return el.pptxRawXml;
  }

  const nodeId = ctx.nextNodeId();
  const name = escXml(el.name ?? el.type);

  if (el.type === 'text') {
    const te = el as TextElement;
    const xfrm = serializeXfrm(te.x, te.y, te.width, te.height, te.rotation);
    const fill = serializeFill(te.fill);
    const stroke = serializeStroke(te.stroke);
    const txBody = serializeParagraphs(
      te.paragraphs,
      te.textStyle.verticalAlign,
      te.textStyle.direction ?? 'ltr',
      ctx
    );
    const ph = te.placeholderType ? `<p:nvPr><p:ph type="${escXml(te.placeholderType)}"/></p:nvPr>` : '<p:nvPr/>';
    return `<p:sp><p:nvSpPr><p:cNvPr id="${nodeId}" name="${name}"/><p:cNvSpPr txBox="1"/>${ph}</p:nvSpPr><p:spPr>${xfrm}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>${fill}${stroke}</p:spPr>${txBody}</p:sp>`;
  }

  if (el.type === 'shape') {
    const se = el as ShapeElement;
    if (se.diagramData) {
      // Serialize basic diagram nodes as a clean PPTX group of rectangles
      const nodes = se.diagramData.nodes;
      const boxW = Math.max(40, (se.width - 20 * (nodes.length - 1)) / Math.max(1, nodes.length));
      const items = nodes
        .map((label, idx) => {
          const bx = se.x + idx * (boxW + 20);
          const by = se.y + se.height * 0.14;
          const bh = se.height * 0.72;
          const sid = ctx.nextNodeId();
          return `<p:sp><p:nvSpPr><p:cNvPr id="${sid}" name="Diagram Node ${idx + 1}"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr>${serializeXfrm(bx, by, boxW, bh)}<a:prstGeom prst="roundRect"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="${hex6(se.diagramData!.accentColor)}"/></a:solidFill><a:ln><a:noFill/></a:ln></p:spPr>${serializeParagraphs([{ id: 'p', align: 'center', listType: 'none', level: 0, lineSpacing: 1.15, spaceBefore: 0, spaceAfter: 0, runs: [{ id: 'r', text: label, fontFamily: 'Inter', fontSize: 13, bold: true, color: '#FFFFFF' }] }], 'middle')}</p:sp>`;
        })
        .join('');
      return `<p:grpSp><p:nvGrpSpPr><p:cNvPr id="${nodeId}" name="${name}"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="${ptToEmu(se.x)}" y="${ptToEmu(se.y)}"/><a:ext cx="${ptToEmu(se.width)}" cy="${ptToEmu(se.height)}"/><a:chOff x="${ptToEmu(se.x)}" y="${ptToEmu(se.y)}"/><a:chExt cx="${ptToEmu(se.width)}" cy="${ptToEmu(se.height)}"/></a:xfrm></p:grpSpPr>${items}</p:grpSp>`;
    }

    const xfrm = serializeXfrm(se.x, se.y, se.width, se.height, se.rotation);
    let geomXml = `<a:prstGeom prst="${shapeKindToPreset(se.shapeKind)}"><a:avLst/></a:prstGeom>`;
    if (se.shapeKind === 'freeform' && se.customPoints && se.customPoints.length >= 2) {
      const pw = 10000;
      const ph = 10000;
      const cmds = se.customPoints
        .map((pt, i) => {
          const px = Math.round(pt.x * pw);
          const py = Math.round(pt.y * ph);
          return i === 0
            ? `<a:moveTo><a:pt x="${px}" y="${py}"/></a:moveTo>`
            : `<a:lnTo><a:pt x="${px}" y="${py}"/></a:lnTo>`;
        })
        .join('');
      const close = se.closed !== false ? '<a:close/>' : '';
      geomXml = `<a:custGeom><a:avLst/><a:gdLst/><a:ahLst/><a:cxnLst/><a:rect l="l" t="t" r="r" b="b"/><a:pathLst><a:path w="${pw}" h="${ph}">${cmds}${close}</a:path></a:pathLst></a:custGeom>`;
    }

    const fill = serializeFill({ ...se.fill, opacity: se.opacity });
    const stroke = serializeStroke(se.stroke);
    const txBody = se.paragraphs
      ? serializeParagraphs(
          se.paragraphs,
          se.textStyle?.verticalAlign ?? 'middle',
          se.textStyle?.direction ?? 'ltr',
          ctx
        )
      : '<p:txBody><a:bodyPr wrap="square" anchor="ctr"/><a:lstStyle/><a:p><a:endParaRPr lang="en-US"/></a:p></p:txBody>';

    return `<p:sp><p:nvSpPr><p:cNvPr id="${nodeId}" name="${name}"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr>${xfrm}${geomXml}${fill}${stroke}</p:spPr>${txBody}</p:sp>`;
  }

  if (el.type === 'line' || el.type === 'connector') {
    const le = el as LineConnectorElement;
    const minX = Math.min(le.x1, le.x2);
    const minY = Math.min(le.y1, le.y2);
    const w = Math.max(1, Math.abs(le.x2 - le.x1));
    const h = Math.max(1, Math.abs(le.y2 - le.y1));
    const flipH = le.x2 < le.x1;
    const flipV = le.y2 < le.y1;
    const prst = le.connectorKind === 'elbow' ? 'bentConnector3' : le.connectorKind === 'curved' ? 'curvedConnector3' : 'straightConnector1';
    const headEnd = le.startArrow !== 'none' ? '<a:headEnd type="triangle" w="med" len="med"/>' : '';
    const tailEnd = le.endArrow !== 'none' ? '<a:tailEnd type="triangle" w="med" len="med"/>' : '';
    const lnXml = `<a:ln w="${Math.max(12700, ptToEmu(le.stroke.width))}"><a:solidFill><a:srgbClr val="${hex6(le.stroke.color)}"/></a:solidFill>${headEnd}${tailEnd}</a:ln>`;
    return `<p:cxnSp><p:nvCxnSpPr><p:cNvPr id="${nodeId}" name="${name}"/><p:cNvCxnSpPr/><p:nvPr/></p:nvCxnSpPr><p:spPr>${serializeXfrm(minX, minY, w, h, 0, flipH, flipV)}<a:prstGeom prst="${prst}"><a:avLst/></a:prstGeom>${lnXml}</p:spPr></p:cxnSp>`;
  }

  if (el.type === 'image') {
    const ie = el as ImageElement;
    const rId = ctx.registerAsset(ie.assetId);
    if (!rId) return '';
    const lockAttr = ie.lockAspectRatio ? ' noChangeAspect="1"' : ' noChangeAspect="0"';
    const alpha = ie.opacity < 1 ? `<a:alphaModFix amt="${Math.round(ie.opacity * 100000)}"/>` : '';
    const crop = ie.crop ?? { top: 0, right: 0, bottom: 0, left: 0 };
    const srcRect = `<a:srcRect l="${Math.round(crop.left * 100000)}" t="${Math.round(crop.top * 100000)}" r="${Math.round(crop.right * 100000)}" b="${Math.round(crop.bottom * 100000)}"/>`;
    const xfrm = serializeXfrm(ie.x, ie.y, ie.width, ie.height, ie.rotation, ie.flipH, ie.flipV);
    const stroke = ie.stroke ? serializeStroke(ie.stroke) : '';
    const descr = ie.altText ? ` descr="${escXml(ie.altText)}"` : '';
    return `<p:pic><p:nvPicPr><p:cNvPr id="${nodeId}" name="${name}"${descr}/><p:cNvPicPr><a:picLocks${lockAttr}/></p:cNvPicPr><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="${rId}">${alpha}</a:blip>${srcRect}<a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr>${xfrm}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>${stroke}</p:spPr></p:pic>`;
  }

  if (el.type === 'table') {
    const te = el as TableElement;
    const colsXml = te.colWidths
      .map((cw) => `<a:gridCol w="${Math.max(12700, ptToEmu(cw * te.width))}"/>`)
      .join('');
    const rowsXml = te.rows
      .map((row, rIdx) => {
        const rh = Math.max(12700, ptToEmu((te.rowHeights[rIdx] ?? 1 / Math.max(1, te.rows.length)) * te.height));
        const cellsXml = row
          .map((cell) => {
            const fill = cell.fillColor
              ? `<a:solidFill><a:srgbClr val="${hex6(cell.fillColor)}"/></a:solidFill>`
              : '';
            const gridSpanAttr = (cell.colSpan ?? 1) > 1 ? ` gridSpan="${Math.round(cell.colSpan!)}"` : '';
            const rowSpanAttr = (cell.rowSpan ?? 1) > 1 ? ` rowSpan="${Math.round(cell.rowSpan!)}"` : '';
            const hMergeAttr = cell.hMerge ? ' hMerge="1"' : '';
            const vMergeAttr = cell.vMerge ? ' vMerge="1"' : '';
            const algn =
              cell.align === 'center' ? ' algn="ctr"' : cell.align === 'right' ? ' algn="r"' : ' algn="l"';
            const sz = Math.round((cell.fontSize || 12) * 100);
            return `<a:tc${gridSpanAttr}${rowSpanAttr}${hMergeAttr}${vMergeAttr}><a:txBody><a:bodyPr/><a:lstStyle/><a:p><a:pPr${algn}/><a:r><a:rPr lang="en-US" sz="${sz}"${cell.bold ? ' b="1"' : ''}><a:solidFill><a:srgbClr val="${hex6(cell.textColor)}"/></a:solidFill></a:rPr><a:t>${escXml(cell.text)}</a:t></a:r></a:p></a:txBody><a:tcPr>${fill}</a:tcPr></a:tc>`;
          })
          .join('');
        return `<a:tr h="${rh}">${cellsXml}</a:tr>`;
      })
      .join('');
    return `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="${nodeId}" name="${name}"/><p:cNvGraphicFramePr><a:graphicFrameLocks noGrp="1"/></p:cNvGraphicFramePr><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="${ptToEmu(te.x)}" y="${ptToEmu(te.y)}"/><a:ext cx="${ptToEmu(te.width)}" cy="${ptToEmu(te.height)}"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblPr/><a:tblGrid>${colsXml}</a:tblGrid>${rowsXml}</a:tbl></a:graphicData></a:graphic></p:graphicFrame>`;
  }

  if (el.type === 'group') {
    const ge = el as GroupElement;
    const childrenXml = ge.children.map((c) => serializeElement(c, ctx)).join('');
    return `<p:grpSp><p:nvGrpSpPr><p:cNvPr id="${nodeId}" name="${name}"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm${ge.rotation ? ` rot="${Math.round(ge.rotation * 60000)}"` : ''}><a:off x="${ptToEmu(ge.x)}" y="${ptToEmu(ge.y)}"/><a:ext cx="${ptToEmu(ge.width)}" cy="${ptToEmu(ge.height)}"/><a:chOff x="${ptToEmu(ge.x)}" y="${ptToEmu(ge.y)}"/><a:chExt cx="${ptToEmu(ge.width)}" cy="${ptToEmu(ge.height)}"/></a:xfrm></p:grpSpPr>${childrenXml}</p:grpSp>`;
  }

  if (el.pptxRawXml) {
    return el.pptxRawXml;
  }

  return '';
}

function serializeSlideBackground(slide: SlideModel, ctx: SlideSerializeContext): string {
  const bg = slide.background;
  if (bg.type === 'image' && bg.imageAssetId) {
    const rId = ctx.registerAsset(bg.imageAssetId);
    if (rId) {
      return `<p:bg><p:bgPr><a:blipFill><a:blip r:embed="${rId}"/><a:stretch><a:fillRect/></a:stretch></a:blipFill></p:bgPr></p:bg>`;
    }
  }
  if (bg.type === 'gradient' && bg.gradientStops && bg.gradientStops.length >= 2) {
    return `<p:bg><p:bgPr>${serializeFill({ type: 'gradient', gradientAngle: bg.gradientAngle, gradientStops: bg.gradientStops })}</p:bgPr></p:bg>`;
  }
  return `<p:bg><p:bgPr><a:solidFill><a:srgbClr val="${hex6(bg.color, 'FFFFFF')}"/></a:solidFill></p:bgPr></p:bg>`;
}

function createMinimalBaseZip(zip: JSZip): void {
  zip.file(
    '_rels/.rels',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/>
</Relationships>`
  );

  zip.file(
    'ppt/theme/theme1.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="SlideFlow Theme">
  <a:themeElements>
    <a:clrScheme name="SlideFlow">
      <a:dk1><a:srgbClr val="0F172A"/></a:dk1>
      <a:lt1><a:srgbClr val="FFFFFF"/></a:lt1>
      <a:dk2><a:srgbClr val="1E293B"/></a:dk2>
      <a:lt2><a:srgbClr val="F1F5F9"/></a:lt2>
      <a:accent1><a:srgbClr val="3B82F6"/></a:accent1>
      <a:accent2><a:srgbClr val="06B6D4"/></a:accent2>
      <a:accent3><a:srgbClr val="10B981"/></a:accent3>
      <a:accent4><a:srgbClr val="F59E0B"/></a:accent4>
      <a:accent5><a:srgbClr val="8B5CF6"/></a:accent5>
      <a:accent6><a:srgbClr val="EC4899"/></a:accent6>
      <a:hlink><a:srgbClr val="2563EB"/></a:hlink>
      <a:folHlink><a:srgbClr val="7C3AED"/></a:folHlink>
    </a:clrScheme>
    <a:fontScheme name="SlideFlow Fonts">
      <a:majorFont><a:latin typeface="Inter"/><a:ea typeface=""/><a:cs typeface=""/></a:majorFont>
      <a:minorFont><a:latin typeface="Inter"/><a:ea typeface=""/><a:cs typeface=""/></a:minorFont>
    </a:fontScheme>
    <a:fmtScheme name="SlideFlow Fmt">
      <a:fillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:fillStyleLst>
      <a:lnStyleLst><a:ln w="9525"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="19050"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="25400"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln></a:lnStyleLst>
      <a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst>
      <a:bgFillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:bgFillStyleLst>
    </a:fmtScheme>
  </a:themeElements>
</a:theme>`
  );

  zip.file(
    'ppt/slideMasters/slideMaster1.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sldMaster xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/></p:spTree></p:cSld>
  <p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>
  <p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst>
</p:sldMaster>`
  );

  zip.file(
    'ppt/slideMasters/_rels/slideMaster1.xml.rels',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="../theme/theme1.xml"/>
</Relationships>`
  );

  zip.file(
    'ppt/slideLayouts/slideLayout1.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sldLayout xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" type="blank" preserve="1">
  <p:cSld name="Blank"><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/></p:spTree></p:cSld>
</p:sldLayout>`
  );

  zip.file(
    'ppt/slideLayouts/_rels/slideLayout1.xml.rels',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="../slideMasters/slideMaster1.xml"/>
</Relationships>`
  );
}

function inferFallbackRelEntry(id: string, resolvedPath: string): PptxRelEntry | null {
  if (/^https?:|^mailto:/i.test(resolvedPath)) {
    return {
      id,
      type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink',
      target: resolvedPath,
      targetMode: 'External',
    };
  }
  const fileName = resolvedPath.split('/').pop();
  if (!fileName) return null;
  if (resolvedPath.includes('charts/')) {
    return {
      id,
      type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart',
      target: `../charts/${fileName}`,
    };
  }
  if (resolvedPath.includes('diagrams/')) {
    const type = fileName.startsWith('layout')
      ? 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/diagramLayout'
      : fileName.startsWith('quickStyle')
      ? 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/diagramQuickStyle'
      : fileName.startsWith('colors')
      ? 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/diagramColors'
      : fileName.startsWith('drawing')
      ? 'http://schemas.microsoft.com/office/2007/relationships/diagramDrawing'
      : 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/diagramData';
    return { id, type, target: `../diagrams/${fileName}` };
  }
  if (resolvedPath.includes('embeddings/')) {
    return {
      id,
      type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/oleObject',
      target: `../embeddings/${fileName}`,
    };
  }
  if (resolvedPath.includes('media/')) {
    return {
      id,
      type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/video',
      target: `../media/${fileName}`,
    };
  }
  return null;
}

function collectReferencedRelIds(slide: SlideModel): Set<string> {
  const ids = new Set<string>();
  const scanXml = (xml?: string) => {
    if (!xml) return;
    const re = /\br:[A-Za-z0-9_]+\s*=\s*"([^"]+)"/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(xml)) !== null) {
      if (m[1]) ids.add(m[1]);
    }
  };
  const walk = (list: SlideElement[]) => {
    for (const el of list) {
      if (el.pptxRawXml) {
        scanXml(el.pptxRawXml);
      }
      if (el.type === 'group') {
        walk(el.children);
      }
    }
  };
  walk(slide.elements);
  scanXml(slide.transition?.rawXml);
  scanXml(slide.animationsRawXml);
  return ids;
}

export async function exportDocumentToPptxBytes(doc: SlideFlowDocument): Promise<Uint8Array> {
  const zip = doc.originalPptxBase64
    ? await JSZip.loadAsync(base64ToUint8Array(doc.originalPptxBase64))
    : new JSZip();

  // Capture preserved custom Default/Override content types from original archive before regenerating
  const preservedDefaults = new Map<string, string>();
  const preservedOverrides = new Map<string, string>();
  const origContentTypes = zip.file('[Content_Types].xml');
  if (origContentTypes) {
    try {
      const ctDoc = parseXml(await origContentTypes.async('string'));
      for (const d of findDescendants(ctDoc, 'Default')) {
        const ext = getAttr(d, 'Extension');
        const contentType = getAttr(d, 'ContentType');
        if (ext && contentType) preservedDefaults.set(ext.toLowerCase(), contentType);
      }
      for (const o of findDescendants(ctDoc, 'Override')) {
        const partName = getAttr(o, 'PartName');
        const contentType = getAttr(o, 'ContentType');
        if (
          partName &&
          contentType &&
          !/^\/ppt\/(slides\/slide\d+\.xml|notesSlides\/notesSlide\d+\.xml|presentation\.xml)$/.test(partName)
        ) {
          preservedOverrides.set(partName, contentType);
        }
      }
    } catch {
      // Ignore malformed original [Content_Types].xml
    }
  }

  const hasBaseLayout = Boolean(zip.file('ppt/slideLayouts/slideLayout1.xml'));
  if (!hasBaseLayout) {
    createMinimalBaseZip(zip);
  }

  // Locate a valid slideLayout target for newly created/modified slides
  const availableLayouts = Object.keys(zip.files).filter((p) => /^ppt\/slideLayouts\/slideLayout\d+\.xml$/.test(p));
  const defaultLayoutPath = availableLayouts[0] ?? 'ppt/slideLayouts/slideLayout1.xml';
  const defaultLayoutRelTarget = `../slideLayouts/${defaultLayoutPath.split('/').pop()}`;

  const mediaPathByAssetId = new Map<string, string>();
  const usedExtensions = new Set<string>(['png', 'jpg', 'jpeg', 'svg', 'webp', 'gif']);

  // Remove old slide files that we will regenerate cleanly while keeping masters/layouts/theme/charts/diagrams intact
  for (const name of Object.keys(zip.files)) {
    if (/^ppt\/slides\/(_rels\/)?slide\d+\.xml(\.rels)?$/.test(name)) {
      zip.remove(name);
    }
    if (/^ppt\/notesSlides\/(_rels\/)?notesSlide\d+\.xml(\.rels)?$/.test(name)) {
      zip.remove(name);
    }
  }

  const slideOverrides: string[] = [];
  const notesOverrides: string[] = [];
  const presRels: string[] = [];
  const sldIdLstXml: string[] = [];
  const slideIdToNumeric = new Map<string, number>();

  // Preserve master & theme rels in presentation.xml.rels
  let nextPresRelId = 1;
  const masterFiles = Object.keys(zip.files).filter((p) => /^ppt\/slideMasters\/slideMaster\d+\.xml$/.test(p));
  const masterRelIds: string[] = [];
  for (const m of masterFiles) {
    const rid = `rId${nextPresRelId++}`;
    masterRelIds.push(rid);
    presRels.push(
      `<Relationship Id="${rid}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="slideMasters/${m.split('/').pop()}"/>`
    );
  }
  if (zip.file('ppt/theme/theme1.xml')) {
    presRels.push(
      `<Relationship Id="rId${nextPresRelId++}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="theme/theme1.xml"/>`
    );
  }

  for (let i = 0; i < doc.slides.length; i++) {
    const slide = doc.slides[i];
    const slideNum = i + 1;
    const slidePath = `ppt/slides/slide${slideNum}.xml`;
    const slideRelsPath = `ppt/slides/_rels/slide${slideNum}.xml.rels`;
    const presRelId = `rId${nextPresRelId++}`;
    const numericId = 256 + i;
    slideIdToNumeric.set(slide.id, numericId);

    presRels.push(
      `<Relationship Id="${presRelId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide${slideNum}.xml"/>`
    );
    sldIdLstXml.push(`<p:sldId id="${numericId}" r:id="${presRelId}"/>`);
    slideOverrides.push(
      `<Override PartName="/${slidePath}" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`
    );

    const ctx = new SlideSerializeContext(doc, zip, doc.assets, mediaPathByAssetId, usedExtensions);

    // Reserve exact original relationship IDs for protected charts, multi-part SmartArt, OLE, and media BEFORE allocating layout/new rels
    const referencedRelIds = collectReferencedRelIds(slide);
    const entryById = new Map<string, PptxRelEntry>();
    for (const entry of slide.pptxRelEntries ?? []) {
      entryById.set(entry.id, entry);
    }
    for (const relId of referencedRelIds) {
      const exact = entryById.get(relId);
      if (exact) {
        ctx.reserveExactRel(exact.id, exact.type, exact.target, exact.targetMode);
      } else if (slide.pptxRels?.[relId]) {
        const fallback = inferFallbackRelEntry(relId, slide.pptxRels[relId]);
        if (fallback) {
          ctx.reserveExactRel(fallback.id, fallback.type, fallback.target, fallback.targetMode);
        }
      }
    }

    const preferredLayout =
      slide.pptxLayoutPath && zip.file(slide.pptxLayoutPath)
        ? `../slideLayouts/${slide.pptxLayoutPath.split('/').pop()}`
        : defaultLayoutRelTarget;
    ctx.addRel(
      'http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout',
      preferredLayout
    );

    // Speaker notes
    if (slide.notes && slide.notes.trim().length > 0) {
      const notesPath = `ppt/notesSlides/notesSlide${slideNum}.xml`;
      const notesRelsPath = `ppt/notesSlides/_rels/notesSlide${slideNum}.xml.rels`;
      ctx.addRel(
        'http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide',
        `../notesSlides/notesSlide${slideNum}.xml`
      );
      notesOverrides.push(
        `<Override PartName="/${notesPath}" ContentType="application/vnd.openxmlformats-officedocument.presentationml.notesSlide+xml"/>`
      );
      const notesParas = slide.notes
        .split('\n')
        .map((line) => `<a:p><a:r><a:rPr lang="en-US"/><a:t>${escXml(line)}</a:t></a:r></a:p>`)
        .join('');
      zip.file(
        notesPath,
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:notes xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/><p:sp><p:nvSpPr><p:cNvPr id="2" name="Notes Placeholder"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/>${notesParas}</p:txBody></p:sp></p:spTree></p:cSld>
</p:notes>`
      );
      zip.file(
        notesRelsPath,
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="../slides/slide${slideNum}.xml"/>
</Relationships>`
      );
    }

    // If unedited original slide XML exists AND we kept slide order matching or unedited, still emit clean slide if dirty or missing
    const elementsXml = slide.elements.map((el) => serializeElement(el, ctx)).join('');
    const bgXml = serializeSlideBackground(slide, ctx);
    const showAttr = slide.hidden ? ' show="0"' : '';
    const transitionXml = slide.transition?.rawXml ?? '';
    const timingXml = slide.animationsRawXml ?? '';

    const slideXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"${showAttr}>
  <p:cSld name="${escXml(slide.title)}">
    ${bgXml}
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>
      ${elementsXml}
    </p:spTree>
  </p:cSld>
  <p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>
  ${transitionXml}
  ${timingXml}
</p:sld>`;

    zip.file(slidePath, slideXml);

    const relsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  ${ctx.rels
    .map(
      (r) =>
        `<Relationship Id="${r.id}" Type="${r.type}" Target="${escXml(r.target)}"${
          r.targetMode ? ` TargetMode="${escXml(r.targetMode)}"` : ''
        }/>`
    )
    .join('\n  ')}
</Relationships>`;
    zip.file(slideRelsPath, relsXml);
  }

  // Sections XML extension
  let sectionExtXml = '';
  if (doc.sections.length > 0) {
    const sectionsXml = doc.sections
      .map((sec) => {
        const refs = doc.slides
          .filter((s) => s.sectionId === sec.id)
          .map((s) => `<p14:sldId id="${slideIdToNumeric.get(s.id) ?? 256}"/>`)
          .join('');
        return `<p14:section name="${escXml(sec.name)}" id="{${escXml(sec.id)}}"><p14:sldIdLst>${refs}</p14:sldIdLst></p14:section>`;
      })
      .join('');
    sectionExtXml = `<p:extLst><p:ext uri="{521415D9-36F7-43E2-AB2F-B90AF26B5E84}"><p14:sectionLst xmlns:p14="http://schemas.microsoft.com/office/powerpoint/2010/main">${sectionsXml}</p14:sectionLst></p:ext></p:extLst>`;
  }

  const sldMasterIdsXml = masterRelIds
    .map((rid, idx) => `<p:sldMasterId id="${2147483648 + idx}" r:id="${rid}"/>`)
    .join('');

  zip.file(
    'ppt/presentation.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:presentation xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:sldMasterIdLst>${sldMasterIdsXml}</p:sldMasterIdLst>
  <p:sldIdLst>${sldIdLstXml.join('')}</p:sldIdLst>
  <p:sldSz cx="${ptToEmu(doc.slideWidth)}" cy="${ptToEmu(doc.slideHeight)}"/>
  <p:notesSz cx="6858000" cy="9144000"/>
  ${sectionExtXml}
</p:presentation>`
  );

  zip.file(
    'ppt/_rels/presentation.xml.rels',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  ${presRels.join('\n  ')}
</Relationships>`
  );

  const defaultExtMap = new Map<string, string>([
    ['rels', 'application/vnd.openxmlformats-package.relationships+xml'],
    ['xml', 'application/xml'],
    ['png', 'image/png'],
    ['jpg', 'image/jpeg'],
    ['jpeg', 'image/jpeg'],
    ['svg', 'image/svg+xml'],
    ['webp', 'image/webp'],
    ['gif', 'image/gif'],
  ]);
  for (const [ext, ct] of preservedDefaults.entries()) {
    if (!defaultExtMap.has(ext)) {
      defaultExtMap.set(ext, ct);
    }
  }

  const masterOverrides = masterFiles.map(
    (m) =>
      `<Override PartName="/${m}" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/>`
  );
  const layoutOverrides = availableLayouts.map(
    (l) =>
      `<Override PartName="/${l}" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/>`
  );
  const chartOverrides = Object.keys(zip.files)
    .filter((p) => /^ppt\/charts\/chart\d+\.xml$/.test(p))
    .map(
      (c) =>
        `<Override PartName="/${c}" ContentType="application/vnd.openxmlformats-officedocument.drawingml.chart+xml"/>`
    );
  const diagramOverrides: string[] = [];
  for (const p of Object.keys(zip.files)) {
    if (!/^ppt\/diagrams\/[^/]+\.xml$/.test(p)) continue;
    const base = p.split('/').pop() ?? '';
    const ct = base.startsWith('layout')
      ? 'application/vnd.openxmlformats-officedocument.drawingml.diagramLayout+xml'
      : base.startsWith('quickStyle')
      ? 'application/vnd.openxmlformats-officedocument.drawingml.diagramStyle+xml'
      : base.startsWith('colors')
      ? 'application/vnd.openxmlformats-officedocument.drawingml.diagramColors+xml'
      : base.startsWith('drawing')
      ? 'application/vnd.ms-office.drawingml.diagramDrawing+xml'
      : 'application/vnd.openxmlformats-officedocument.drawingml.diagramData+xml';
    diagramOverrides.push(`<Override PartName="/${p}" ContentType="${ct}"/>`);
  }

  const emittedPartNames = new Set<string>([
    '/ppt/presentation.xml',
    '/ppt/theme/theme1.xml',
    ...masterFiles.map((m) => `/${m}`),
    ...availableLayouts.map((l) => `/${l}`),
    ...doc.slides.map((_, idx) => `/ppt/slides/slide${idx + 1}.xml`),
    ...doc.slides.flatMap((s, idx) =>
      s.notes && s.notes.trim().length > 0 ? [`/ppt/notesSlides/notesSlide${idx + 1}.xml`] : []
    ),
    ...Object.keys(zip.files)
      .filter((p) => /^ppt\/charts\/chart\d+\.xml$/.test(p) || /^ppt\/diagrams\/[^/]+\.xml$/.test(p))
      .map((p) => `/${p}`),
  ]);
  const extraOverrides: string[] = [];
  for (const [partName, ct] of preservedOverrides.entries()) {
    const zipKey = partName.replace(/^\/+/, '');
    if (!emittedPartNames.has(partName) && zip.file(zipKey)) {
      extraOverrides.push(`<Override PartName="${escXml(partName)}" ContentType="${escXml(ct)}"/>`);
    }
  }

  const defaultTags = [...defaultExtMap.entries()]
    .map(([ext, ct]) => `<Default Extension="${escXml(ext)}" ContentType="${escXml(ct)}"/>`)
    .join('\n  ');

  zip.file(
    '[Content_Types].xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  ${defaultTags}
  <Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>
  <Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>
  ${masterOverrides.join('\n  ')}
  ${layoutOverrides.join('\n  ')}
  ${slideOverrides.join('\n  ')}
  ${notesOverrides.join('\n  ')}
  ${chartOverrides.join('\n  ')}
  ${diagramOverrides.join('\n  ')}
  ${extraOverrides.join('\n  ')}
</Types>`
  );

  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
}

export async function exportDocumentToPptxBase64(doc: SlideFlowDocument): Promise<string> {
  const bytes = await exportDocumentToPptxBytes(doc);
  return uint8ArrayToBase64(bytes);
}
