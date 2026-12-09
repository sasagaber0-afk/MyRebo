import type {
  AnnotationItem,
  ChartElement,
  FillStyle,
  HyperlinkRef,
  ImageElement,
  LineConnectorElement,
  MediaAsset,
  ShapeElement,
  SlideBackground,
  SlideElement,
  SlideFlowDocument,
  SlideModel,
  SmartArtElement,
  StrokeStyle,
  TableElement,
  TextElement,
  TextParagraph,
  TextRun,
} from '@shared/documentModel';
import type { WhiteboardState } from '@shared/ipc';
import {
  computeCobbAngleDeg,
  computeEllipseAreaPt2,
  computePolygonAreaPt2,
  formatClinicalArea,
} from '@shared/clinicalTools';
import { computeAngleDeg, computeDistancePt } from '@engine/annotations/annotationEngine';
import { ImagePyramidCache } from '@engine/zoom/imagePyramid';
import {
  getVisibleSlideBounds,
  isRectVisibleInBounds,
  type SlideBounds,
  type ViewportState,
} from '@engine/zoom/zoomEngine';

export interface RenderDiagnostics {
  renderMs: number;
  zoomPercent: number;
  elementsDrawn: number;
  elementsCulled: number;
  cachedImages: number;
  mipLevelsTotal: number;
}

export interface RenderOverlayState {
  laserPoint?: { x: number; y: number; active: boolean } | null;
  spotlightPoint?: { x: number; y: number; radius: number; dimOpacity?: number; active: boolean } | null;
  magnifierPoint?: { x: number; y: number; scale: number; radius: number; active: boolean } | null;
  showGrid?: boolean;
  gridSizePt?: number;
  editingElementId?: string | null;
  skipBaseBackdrop?: boolean;
  preserveCanvas?: boolean;
  pdfBackdropCanvas?: HTMLCanvasElement | null;
  hideAnnotations?: boolean;
  whiteboard?: WhiteboardState | null;
  interactive?: boolean;
  searchHighlight?: {
    elementIds: string[];
    activeElementId?: string | null;
  } | null;
}

export interface HyperlinkHit {
  elementId: string;
  hyperlink: HyperlinkRef;
}

export interface TextMeasureLike {
  font: string;
  measureText(text: string): {
    width: number;
    fontBoundingBoxAscent?: number;
    fontBoundingBoxDescent?: number;
    actualBoundingBoxAscent?: number;
  };
}

export interface PositionedTextSegment {
  run: TextRun;
  text: string;
  width: number;
  xOffset: number;
  x: number;
  effectiveFontSize: number;
}

export interface MeasuredLine {
  segments: PositionedTextSegment[];
  width: number;
  height: number;
  ascent: number;
  maxFontSize: number;
  isRtl: boolean;
  bulletText?: string;
  bulletX?: number;
  paragraph: TextParagraph;
  isFirstLineOfPara: boolean;
}

export interface ComputedTextBoxLayout {
  measuredLines: MeasuredLine[];
  totalContentHeight: number;
  startY: number;
}

const RTL_CHAR_RE = /[\u0590-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/;

const OFFICE_FONT_FALLBACKS: Record<string, string> = {
  calibri: '"Calibri", "Carlito", "Helvetica Neue", "Segoe UI", Arial, sans-serif',
  'calibri light': '"Calibri Light", "Calibri", "Carlito", "Helvetica Neue", "Segoe UI", Arial, sans-serif',
  aptos: '"Aptos", "Segoe UI", "Helvetica Neue", Arial, sans-serif',
  'aptos display': '"Aptos Display", "Aptos", "Segoe UI", "Helvetica Neue", Arial, sans-serif',
  arial: 'Arial, "Helvetica Neue", Helvetica, sans-serif',
  helvetica: '"Helvetica Neue", Helvetica, Arial, sans-serif',
  'times new roman': '"Times New Roman", "Liberation Serif", Georgia, serif',
  cambria: '"Cambria", "Caladea", Georgia, "Times New Roman", serif',
  georgia: 'Georgia, "Times New Roman", serif',
  tahoma: 'Tahoma, "Geeza Pro", "Segoe UI", Arial, sans-serif',
  'segoe ui': '"Segoe UI", "Helvetica Neue", Arial, sans-serif',
  consolas: 'Consolas, "SF Mono", "Courier New", monospace',
  'courier new': '"Courier New", Consolas, monospace',
};

export function buildFontString(run: Pick<TextRun, 'italic' | 'bold' | 'fontSize' | 'fontFamily' | 'text'>, fontScale = 1): string {
  const style = run.italic ? 'italic ' : '';
  const weight = run.bold ? '700 ' : '400 ';
  const size = Math.max(4, Math.round(run.fontSize * fontScale * 100) / 100);
  const rawFamily = (run.fontFamily || 'Inter').trim();
  const mapped = OFFICE_FONT_FALLBACKS[rawFamily.toLowerCase()];
  if (mapped) {
    return `${style}${weight}${size}px ${mapped}`;
  }
  const hasRtl = RTL_CHAR_RE.test(run.text || '');
  if (hasRtl) {
    return `${style}${weight}${size}px "${rawFamily}", "Tahoma", "Geeza Pro", "Segoe UI", Arial, sans-serif`;
  }
  return `${style}${weight}${size}px "${rawFamily}", "Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", Arial, sans-serif`;
}

function measureRunTextWidthAndAscent(
  ctx: TextMeasureLike,
  run: Pick<TextRun, 'italic' | 'bold' | 'fontSize' | 'fontFamily' | 'text'>,
  text: string,
  fontScale: number
): { width: number; ascent: number } {
  ctx.font = buildFontString({ ...run, text }, fontScale);
  const effSize = Math.max(4, run.fontSize * fontScale);
  const m = ctx.measureText(text);
  const measuredAscent = m.fontBoundingBoxAscent ?? m.actualBoundingBoxAscent;
  const ascent =
    measuredAscent && measuredAscent > effSize * 0.45 && measuredAscent < effSize * 1.35
      ? measuredAscent
      : effSize * 0.85;
  return { width: m.width, ascent };
}

function breakOversizedToken(
  ctx: TextMeasureLike,
  run: TextRun,
  word: string,
  availW: number,
  fontScale: number
): string[] {
  if (word.length <= 1) return [word];
  const out: string[] = [];
  let cur = '';
  for (const ch of word) {
    const candidate = cur + ch;
    const { width } = measureRunTextWidthAndAscent(ctx, run, candidate, fontScale);
    if (cur.length > 0 && width > availW) {
      out.push(cur);
      cur = ch;
    } else {
      cur = candidate;
    }
  }
  if (cur) out.push(cur);
  return out;
}

export function computeTextBoxLayout(
  ctx: TextMeasureLike,
  paragraphs: TextParagraph[],
  box: { x: number; y: number; width: number; height: number },
  options: {
    verticalAlign: 'top' | 'middle' | 'bottom';
    paddingLeft: number;
    paddingRight: number;
    paddingTop: number;
    paddingBottom: number;
    wrap?: boolean;
    boxRtl?: boolean;
    fontScale?: number;
    lnSpcReduction?: number;
  }
): ComputedTextBoxLayout {
  const {
    verticalAlign,
    paddingLeft: padL,
    paddingRight: padR,
    paddingTop: padT,
    paddingBottom: padB,
    wrap = true,
    boxRtl = false,
    fontScale = 1,
    lnSpcReduction = 0,
  } = options;
  const innerW = Math.max(12, box.width - padL - padR);
  const measuredLines: MeasuredLine[] = [];
  let numberIdx = 0;

  for (const para of paragraphs) {
    if (para.listType === 'number') numberIdx += 1;
    else numberIdx = 0;

    const paraPlainText = para.runs.map((r) => r.text).join('');
    const isRtl = para.rtl !== undefined ? para.rtl : boxRtl || RTL_CHAR_RE.test(paraPlainText);

    const hasCustomMargins = para.marginLeftPt !== undefined || para.indentPt !== undefined;
    const levelIndent = hasCustomMargins
      ? Math.max(0, (para.marginLeftPt ?? 0) + (para.indentPt ?? 0))
      : para.level * 18;
    const contentIndent = hasCustomMargins
      ? Math.max(0, para.marginLeftPt ?? 0)
      : para.level * 18 + (para.listType !== 'none' ? 18 : 0);

    const availW = Math.max(12, innerW - contentIndent);
    const bulletText =
      para.listType === 'bullet'
        ? para.bulletChar ?? '•'
        : para.listType === 'number'
        ? `${numberIdx}.`
        : undefined;

    const effLineSpacing = Math.max(0.65, para.lineSpacing - lnSpcReduction);

    // Split runs into word tokens while keeping run styling
    const rawTokens: Array<{ run: TextRun; word: string; isNewline: boolean }> = [];
    for (const run of para.runs) {
      const parts = run.text.split(/(\n|\s+)/);
      for (const p of parts) {
        if (p === '') continue;
        if (p === '\n') rawTokens.push({ run, word: '', isNewline: true });
        else rawTokens.push({ run, word: p, isNewline: false });
      }
    }

    const computeLineMetrics = (maxFs: number, maxAscent: number) => {
      const fs = maxFs > 0 ? maxFs : (para.runs[0]?.fontSize ?? 16) * fontScale;
      const asc = maxAscent > 0 ? maxAscent : fs * 0.85;
      const height = para.exactLineSpacingPt
        ? Math.max(fs * 1.02, para.exactLineSpacingPt * fontScale)
        : Math.max(fs * 1.08, fs * 1.15 * effLineSpacing);
      return { maxFontSize: fs, ascent: asc, height };
    };

    if (rawTokens.length === 0) {
      const fallbackRun: TextRun = para.runs[0] ?? {
        id: 'empty',
        text: '',
        fontFamily: 'Inter',
        fontSize: 16,
        color: '#0F172A',
      };
      const { maxFontSize, ascent, height } = computeLineMetrics(
        fallbackRun.fontSize * fontScale,
        fallbackRun.fontSize * fontScale * 0.85
      );
      measuredLines.push({
        segments: [],
        width: 0,
        height,
        ascent,
        maxFontSize,
        isRtl,
        bulletText,
        paragraph: para,
        isFirstLineOfPara: true,
      });
      continue;
    }

    // Break any single huge token wider than availW when wrapping is active
    const tokens: Array<{ run: TextRun; word: string; isNewline: boolean }> = [];
    for (const tok of rawTokens) {
      if (tok.isNewline || !wrap || tok.word.trim() === '') {
        tokens.push(tok);
        continue;
      }
      const { width: wCheck } = measureRunTextWidthAndAscent(ctx, tok.run, tok.word, fontScale);
      if (wCheck > availW) {
        const slices = breakOversizedToken(ctx, tok.run, tok.word, availW, fontScale);
        for (const s of slices) tokens.push({ run: tok.run, word: s, isNewline: false });
      } else {
        tokens.push(tok);
      }
    }

    let pendingPieces: Array<{ run: TextRun; text: string; effSize: number; ascent: number }> = [];
    let approxWidth = 0;
    let isFirst = true;

    const finalizeLine = () => {
      // Trim trailing whitespace pieces before layout so alignment is exact
      while (pendingPieces.length > 0 && pendingPieces[pendingPieces.length - 1].text.trim() === '') {
        pendingPieces.pop();
      }
      // Merge consecutive pieces sharing the exact same run reference so Arabic shaping & rendering stay continuous
      const merged: Array<{ run: TextRun; text: string; effSize: number; ascent: number }> = [];
      for (const pc of pendingPieces) {
        const prev = merged[merged.length - 1];
        if (prev && prev.run === pc.run) {
          prev.text += pc.text;
          prev.effSize = Math.max(prev.effSize, pc.effSize);
          prev.ascent = Math.max(prev.ascent, pc.ascent);
        } else {
          merged.push({ ...pc });
        }
      }

      let totalW = 0;
      let maxFs = 0;
      let maxAsc = 0;
      const segments: PositionedTextSegment[] = [];
      for (const m of merged) {
        const { width, ascent } = measureRunTextWidthAndAscent(ctx, m.run, m.text, fontScale);
        segments.push({
          run: m.run,
          text: m.text,
          width,
          xOffset: totalW,
          x: 0,
          effectiveFontSize: m.effSize,
        });
        totalW += width;
        if (m.effSize > maxFs) maxFs = m.effSize;
        if (ascent > maxAsc) maxAsc = ascent;
      }

      const { maxFontSize, ascent, height } = computeLineMetrics(maxFs, maxAsc);
      const contentLeft = box.x + padL + (isRtl ? 0 : contentIndent);
      const contentRight = box.x + box.width - padR - (isRtl ? contentIndent : 0);
      const contentW = Math.max(12, innerW - contentIndent);

      if (!isRtl) {
        let startX = contentLeft;
        if (para.align === 'center') startX = contentLeft + (contentW - totalW) / 2;
        else if (para.align === 'right') startX = contentLeft + (contentW - totalW);
        for (const seg of segments) {
          seg.x = startX + seg.xOffset;
        }
      } else {
        let endX = contentRight;
        if (para.align === 'center') endX = contentLeft + (contentW + totalW) / 2;
        else if (para.align === 'left') endX = contentLeft + totalW;
        // For RTL, first logical run sits at right edge (endX), subsequent runs proceed leftward
        let cursorRight = endX;
        for (const seg of segments) {
          seg.x = cursorRight - seg.width;
          cursorRight -= seg.width;
        }
      }

      const bulletX =
        isFirst && bulletText
          ? isRtl
            ? box.x + box.width - padR - levelIndent
            : box.x + padL + levelIndent
          : undefined;

      measuredLines.push({
        segments,
        width: totalW,
        height,
        ascent,
        maxFontSize,
        isRtl,
        bulletText: isFirst ? bulletText : undefined,
        bulletX,
        paragraph: para,
        isFirstLineOfPara: isFirst,
      });
      pendingPieces = [];
      approxWidth = 0;
      isFirst = false;
    };

    for (const tok of tokens) {
      if (tok.isNewline) {
        finalizeLine();
        continue;
      }
      const { width: wTok, ascent: ascTok } = measureRunTextWidthAndAscent(ctx, tok.run, tok.word, fontScale);
      if (wrap && pendingPieces.length > 0 && approxWidth + wTok > availW && tok.word.trim() !== '') {
        finalizeLine();
        if (tok.word.trim() === '') continue;
      }
      pendingPieces.push({
        run: tok.run,
        text: tok.word,
        effSize: tok.run.fontSize * fontScale,
        ascent: ascTok,
      });
      approxWidth += wTok;
    }
    if (pendingPieces.length > 0 || isFirst) {
      finalizeLine();
    }
  }

  let totalContentHeight = 0;
  measuredLines.forEach((line, i) => {
    if (line.isFirstLineOfPara && i > 0) totalContentHeight += line.paragraph.spaceBefore;
    totalContentHeight += line.height;
    const nextIsNewPara = i === measuredLines.length - 1 || measuredLines[i + 1]?.isFirstLineOfPara;
    if (nextIsNewPara) totalContentHeight += line.paragraph.spaceAfter;
  });

  const availH = Math.max(0, box.height - padT - padB);
  let startY = box.y + padT;
  if (verticalAlign === 'middle') startY += Math.max(0, (availH - totalContentHeight) / 2);
  else if (verticalAlign === 'bottom') startY += Math.max(0, availH - totalContentHeight);

  return { measuredLines, totalContentHeight, startY };
}

function applyStrokeStyle(ctx: CanvasRenderingContext2D, stroke?: StrokeStyle): boolean {
  if (!stroke || stroke.width <= 0 || stroke.color === 'transparent' || stroke.opacity === 0) {
    return false;
  }
  ctx.strokeStyle = stroke.color;
  ctx.lineWidth = stroke.width;
  if (stroke.dash === 'dashed') ctx.setLineDash([stroke.width * 3.2, stroke.width * 2]);
  else if (stroke.dash === 'dotted') ctx.setLineDash([stroke.width, stroke.width * 1.6]);
  else ctx.setLineDash([]);
  return true;
}

function createFillStyle(
  ctx: CanvasRenderingContext2D,
  fill: FillStyle | undefined,
  x: number,
  y: number,
  w: number,
  h: number
): string | CanvasGradient | null {
  if (!fill || fill.type === 'none') return null;
  if (fill.type === 'solid') return fill.color ?? '#3B82F6';
  if (fill.type === 'gradient' && fill.gradientStops && fill.gradientStops.length > 0) {
    const rad = ((fill.gradientAngle ?? 90) * Math.PI) / 180;
    const cx = x + w / 2;
    const cy = y + h / 2;
    const rx = (Math.cos(rad) * w) / 2;
    const ry = (Math.sin(rad) * h) / 2;
    const grad = ctx.createLinearGradient(cx - rx, cy - ry, cx + rx, cy + ry);
    for (const stop of fill.gradientStops) {
      grad.addColorStop(Math.max(0, Math.min(1, stop.offset)), stop.color);
    }
    return grad;
  }
  return fill.color ?? '#3B82F6';
}

function traceShapePath(ctx: CanvasRenderingContext2D, shape: ShapeElement): void {
  const { x, y, width: w, height: h } = shape;
  ctx.beginPath();
  switch (shape.shapeKind) {
    case 'roundRect': {
      const r = Math.min(shape.cornerRadius ?? 12, w / 2, h / 2);
      ctx.roundRect(x, y, w, h, r);
      break;
    }
    case 'circle':
    case 'ellipse': {
      ctx.ellipse(x + w / 2, y + h / 2, w / 2, h / 2, 0, 0, Math.PI * 2);
      break;
    }
    case 'triangle': {
      ctx.moveTo(x + w / 2, y);
      ctx.lineTo(x + w, y + h);
      ctx.lineTo(x, y + h);
      ctx.closePath();
      break;
    }
    case 'diamond': {
      ctx.moveTo(x + w / 2, y);
      ctx.lineTo(x + w, y + h / 2);
      ctx.lineTo(x + w / 2, y + h);
      ctx.lineTo(x, y + h / 2);
      ctx.closePath();
      break;
    }
    case 'pentagon':
    case 'hexagon': {
      const sides = shape.shapeKind === 'pentagon' ? 5 : 6;
      const cx = x + w / 2;
      const cy = y + h / 2;
      for (let i = 0; i < sides; i++) {
        const a = (i * 2 * Math.PI) / sides - Math.PI / 2;
        const px = cx + (w / 2) * Math.cos(a);
        const py = cy + (h / 2) * Math.sin(a);
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      break;
    }
    case 'star5': {
      const cx = x + w / 2;
      const cy = y + h / 2;
      for (let i = 0; i < 10; i++) {
        const a = (i * Math.PI) / 5 - Math.PI / 2;
        const factor = i % 2 === 0 ? 1 : 0.42;
        const px = cx + (w / 2) * factor * Math.cos(a);
        const py = cy + (h / 2) * factor * Math.sin(a);
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      break;
    }
    case 'rightArrow': {
      const shaftH = h * 0.46;
      const shaftTop = y + (h - shaftH) / 2;
      const headX = x + w * 0.65;
      ctx.moveTo(x, shaftTop);
      ctx.lineTo(headX, shaftTop);
      ctx.lineTo(headX, y);
      ctx.lineTo(x + w, y + h / 2);
      ctx.lineTo(headX, y + h);
      ctx.lineTo(headX, shaftTop + shaftH);
      ctx.lineTo(x, shaftTop + shaftH);
      ctx.closePath();
      break;
    }
    case 'leftArrow': {
      const shaftH = h * 0.46;
      const shaftTop = y + (h - shaftH) / 2;
      const headX = x + w * 0.35;
      ctx.moveTo(x + w, shaftTop);
      ctx.lineTo(headX, shaftTop);
      ctx.lineTo(headX, y);
      ctx.lineTo(x, y + h / 2);
      ctx.lineTo(headX, y + h);
      ctx.lineTo(headX, shaftTop + shaftH);
      ctx.lineTo(x + w, shaftTop + shaftH);
      ctx.closePath();
      break;
    }
    case 'upArrow': {
      const shaftW = w * 0.46;
      const shaftLeft = x + (w - shaftW) / 2;
      const headY = y + h * 0.35;
      ctx.moveTo(x + w / 2, y);
      ctx.lineTo(x + w, headY);
      ctx.lineTo(shaftLeft + shaftW, headY);
      ctx.lineTo(shaftLeft + shaftW, y + h);
      ctx.lineTo(shaftLeft, y + h);
      ctx.lineTo(shaftLeft, headY);
      ctx.lineTo(x, headY);
      ctx.closePath();
      break;
    }
    case 'downArrow': {
      const shaftW = w * 0.46;
      const shaftLeft = x + (w - shaftW) / 2;
      const headY = y + h * 0.65;
      ctx.moveTo(shaftLeft, y);
      ctx.lineTo(shaftLeft + shaftW, y);
      ctx.lineTo(shaftLeft + shaftW, headY);
      ctx.lineTo(x + w, headY);
      ctx.lineTo(x + w / 2, y + h);
      ctx.lineTo(x, headY);
      ctx.lineTo(shaftLeft, headY);
      ctx.closePath();
      break;
    }
    case 'doubleArrow': {
      const shaftH = h * 0.42;
      const shaftTop = y + (h - shaftH) / 2;
      const lx = x + w * 0.24;
      const rx = x + w * 0.76;
      ctx.moveTo(x, y + h / 2);
      ctx.lineTo(lx, y);
      ctx.lineTo(lx, shaftTop);
      ctx.lineTo(rx, shaftTop);
      ctx.lineTo(rx, y);
      ctx.lineTo(x + w, y + h / 2);
      ctx.lineTo(rx, y + h);
      ctx.lineTo(rx, shaftTop + shaftH);
      ctx.lineTo(lx, shaftTop + shaftH);
      ctx.lineTo(lx, y + h);
      ctx.closePath();
      break;
    }
    case 'callout': {
      const bodyH = h * 0.78;
      const r = Math.min(12, w / 4, bodyH / 4);
      ctx.roundRect(x, y, w, bodyH, r);
      ctx.moveTo(x + w * 0.24, y + bodyH);
      ctx.lineTo(x + w * 0.16, y + h);
      ctx.lineTo(x + w * 0.38, y + bodyH);
      break;
    }
    case 'cloud': {
      const cx = x + w / 2;
      const cy = y + h / 2;
      ctx.ellipse(cx - w * 0.22, cy + h * 0.05, w * 0.24, h * 0.28, 0, 0, Math.PI * 2);
      ctx.ellipse(cx + w * 0.22, cy + h * 0.05, w * 0.24, h * 0.28, 0, 0, Math.PI * 2);
      ctx.ellipse(cx, cy - h * 0.12, w * 0.28, h * 0.32, 0, 0, Math.PI * 2);
      ctx.rect(x + w * 0.18, cy, w * 0.64, h * 0.34);
      break;
    }
    case 'freeform': {
      const pts = shape.customPoints ?? [
        { x: 0, y: 1 },
        { x: 0.3, y: 0.2 },
        { x: 0.7, y: 0.6 },
        { x: 1, y: 0 },
      ];
      pts.forEach((pt, i) => {
        const px = x + pt.x * w;
        const py = y + pt.y * h;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      if (shape.closed !== false && pts.length >= 3) ctx.closePath();
      break;
    }
    case 'rect':
    default:
      ctx.rect(x, y, w, h);
      break;
  }
}

export class SlideRenderer {
  public readonly imageCache = new ImagePyramidCache();
  private textLayoutCache = new WeakMap<
    TextParagraph[],
    Map<string, ComputedTextBoxLayout>
  >();

  public renderAnnotationsOverlay(
    ctx: CanvasRenderingContext2D,
    doc: SlideFlowDocument,
    viewport: ViewportState,
    dpr: number,
    annotations: AnnotationItem[]
  ): void {
    if (!annotations || annotations.length === 0) return;
    ctx.save();
    ctx.setTransform(dpr * viewport.zoom, 0, 0, dpr * viewport.zoom, dpr * viewport.panX, dpr * viewport.panY);
    ctx.beginPath();
    ctx.rect(0, 0, doc.slideWidth, doc.slideHeight);
    ctx.clip();
    this.drawAnnotations(ctx, annotations, doc.slideWidth, doc.slideHeight, viewport.zoom);
    ctx.restore();
  }

  public renderSlideToCanvas(
    ctx: CanvasRenderingContext2D,
    doc: SlideFlowDocument,
    slide: SlideModel,
    viewport: ViewportState,
    dpr: number,
    overlay?: RenderOverlayState,
    annotations?: AnnotationItem[]
  ): RenderDiagnostics {
    const start = performance.now();
    const cssW = viewport.viewportWidth;
    const cssH = viewport.viewportHeight;

    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (!overlay?.preserveCanvas) {
      ctx.clearRect(0, 0, cssW, cssH);
    }

    // Transform into slide coordinate space (pt)
    ctx.setTransform(dpr * viewport.zoom, 0, 0, dpr * viewport.zoom, dpr * viewport.panX, dpr * viewport.panY);

    if (!overlay?.skipBaseBackdrop) {
      // Crisp solid slide backing rectangle (avoid expensive full-screen shadowBlur per frame)
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, doc.slideWidth, doc.slideHeight);
    }

    // Clip to slide frame
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, doc.slideWidth, doc.slideHeight);
    ctx.clip();

    const interactive = Boolean(overlay?.interactive);
    const visibleBounds = getVisibleSlideBounds(viewport, 80);
    let elementsDrawn = 0;
    let elementsCulled = 0;

    if (overlay?.whiteboard?.active) {
      const isDarkWb = overlay.whiteboard.theme === 'dark';
      ctx.fillStyle = isDarkWb ? '#090E1A' : '#FFFFFF';
      ctx.fillRect(0, 0, doc.slideWidth, doc.slideHeight);
      if (overlay.whiteboard.showGrid) {
        this.drawGridOverlay(ctx, doc.slideWidth, doc.slideHeight, 24, viewport.zoom);
      }
    } else {
      if (!overlay?.skipBaseBackdrop) {
        this.drawBackground(ctx, slide.background, doc.assets, doc.slideWidth, doc.slideHeight, viewport.zoom, interactive);
      }

      for (const el of slide.elements) {
        if (el.hidden) continue;
        if (overlay?.editingElementId && overlay.editingElementId === el.id) {
          // Still draw box fill/border while inline editor overlay handles active text
          if (el.type === 'text') {
            this.drawTextBoxChromeOnly(ctx, el);
            elementsDrawn += 1;
            continue;
          }
        }
        if (!isRectVisibleInBounds(el, visibleBounds)) {
          elementsCulled += 1;
          continue;
        }
        this.drawElement(ctx, el, doc.assets, viewport.zoom, dpr, visibleBounds, interactive);
        elementsDrawn += 1;
      }

      if (overlay?.showGrid) {
        this.drawGridOverlay(ctx, doc.slideWidth, doc.slideHeight, overlay.gridSizePt ?? 12, viewport.zoom);
      }
    }

    if (!overlay?.hideAnnotations && annotations && annotations.length > 0) {
      this.drawAnnotations(ctx, annotations, doc.slideWidth, doc.slideHeight, viewport.zoom);
    }

    if (overlay?.searchHighlight && overlay.searchHighlight.elementIds.length > 0) {
      const hlSet = new Set(overlay.searchHighlight.elementIds);
      const activeId = overlay.searchHighlight.activeElementId;
      for (const el of slide.elements) {
        if (el.hidden || !hlSet.has(el.id)) continue;
        const isPrimary = el.id === activeId;
        ctx.save();
        if (el.rotation) {
          const ecx = el.x + el.width / 2;
          const ecy = el.y + el.height / 2;
          ctx.translate(ecx, ecy);
          ctx.rotate((el.rotation * Math.PI) / 180);
          ctx.translate(-ecx, -ecy);
        }
        ctx.fillStyle = isPrimary ? 'rgba(245, 158, 11, 0.16)' : 'rgba(56, 189, 248, 0.10)';
        ctx.strokeStyle = isPrimary ? '#F59E0B' : '#38BDF8';
        ctx.lineWidth = (isPrimary ? 2.5 : 1.75) / Math.max(0.25, viewport.zoom);
        ctx.fillRect(el.x - 3, el.y - 3, el.width + 6, el.height + 6);
        ctx.strokeRect(el.x - 3, el.y - 3, el.width + 6, el.height + 6);
        ctx.restore();
      }
    }

    ctx.restore(); // end slide clip

    // Slide crisp border
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.35)';
    ctx.lineWidth = 1 / viewport.zoom;
    ctx.strokeRect(0, 0, doc.slideWidth, doc.slideHeight);

    // Pointer overlays (spotlight / laser / magnifier)
    if (overlay?.spotlightPoint?.active) {
      const sp = overlay.spotlightPoint;
      const dimAlpha = Math.min(0.92, Math.max(0.2, sp.dimOpacity ?? 0.72));
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, doc.slideWidth, doc.slideHeight);
      ctx.arc(sp.x, sp.y, sp.radius, 0, Math.PI * 2, true);
      ctx.fillStyle = `rgba(2, 6, 23, ${dimAlpha})`;
      ctx.fill('evenodd');
      ctx.beginPath();
      ctx.arc(sp.x, sp.y, sp.radius, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(255,255,255,0.72)';
      ctx.lineWidth = 2 / viewport.zoom;
      ctx.stroke();
      ctx.restore();
    }

    if (overlay?.laserPoint?.active) {
      const lp = overlay.laserPoint;
      ctx.save();
      const r = 7 / viewport.zoom;
      const glow = ctx.createRadialGradient(lp.x, lp.y, r * 0.2, lp.x, lp.y, r * 2.8);
      glow.addColorStop(0, 'rgba(239, 68, 68, 0.95)');
      glow.addColorStop(0.45, 'rgba(239, 68, 68, 0.45)');
      glow.addColorStop(1, 'rgba(239, 68, 68, 0)');
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(lp.x, lp.y, r * 2.8, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#FFFFFF';
      ctx.beginPath();
      ctx.arc(lp.x, lp.y, r * 0.45, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    if (overlay?.magnifierPoint?.active) {
      const mp = overlay.magnifierPoint;
      this.drawMagnifierLoupe(
        ctx,
        doc,
        slide,
        mp,
        viewport,
        dpr,
        overlay,
        overlay.hideAnnotations ? undefined : annotations
      );
    }

    ctx.restore();

    const cacheStats = this.imageCache.getStats();
    return {
      renderMs: Math.round((performance.now() - start) * 100) / 100,
      zoomPercent: Math.round(viewport.zoom * 1000) / 10,
      elementsDrawn,
      elementsCulled,
      cachedImages: cacheStats.cachedImages,
      mipLevelsTotal: cacheStats.mipLevelsTotal,
    };
  }

  public hitTestElementAtPoint(slide: SlideModel, slideX: number, slideY: number): SlideElement | null {
    for (let i = slide.elements.length - 1; i >= 0; i--) {
      const el = slide.elements[i];
      if (el.hidden) continue;
      if (this.pointInElement(el, slideX, slideY)) return el;
    }
    return null;
  }

  public hitTestHyperlink(slide: SlideModel, slideX: number, slideY: number): HyperlinkHit | null {
    for (let i = slide.elements.length - 1; i >= 0; i--) {
      const el = slide.elements[i];
      if (el.hidden || el.type !== 'text') continue;
      if (!this.pointInElement(el, slideX, slideY)) continue;
      for (const p of el.paragraphs) {
        for (const r of p.runs) {
          if (r.hyperlink) return { elementId: el.id, hyperlink: r.hyperlink };
        }
      }
    }
    return null;
  }

  private pointInElement(el: SlideElement, px: number, py: number): boolean {
    const cx = el.x + el.width / 2;
    const cy = el.y + el.height / 2;
    const rad = (-el.rotation * Math.PI) / 180;
    const dx = px - cx;
    const dy = py - cy;
    const lx = dx * Math.cos(rad) - dy * Math.sin(rad) + cx;
    const ly = dx * Math.sin(rad) + dy * Math.cos(rad) + cy;
    const pad = el.type === 'line' || el.type === 'connector' ? 8 : 0;
    return lx >= el.x - pad && lx <= el.x + el.width + pad && ly >= el.y - pad && ly <= el.y + el.height + pad;
  }

  private drawBackground(
    ctx: CanvasRenderingContext2D,
    bg: SlideBackground,
    assets: Record<string, MediaAsset>,
    w: number,
    h: number,
    zoom: number,
    interactive = false
  ): void {
    ctx.save();
    ctx.globalAlpha = bg.opacity ?? 1;
    if (bg.type === 'gradient' && bg.gradientStops && bg.gradientStops.length > 0) {
      const rad = ((bg.gradientAngle ?? 135) * Math.PI) / 180;
      const cx = w / 2;
      const cy = h / 2;
      const rx = (Math.cos(rad) * w) / 2;
      const ry = (Math.sin(rad) * h) / 2;
      const grad = ctx.createLinearGradient(cx - rx, cy - ry, cx + rx, cy + ry);
      for (const s of bg.gradientStops) grad.addColorStop(Math.max(0, Math.min(1, s.offset)), s.color);
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, w, h);
    } else if (bg.type === 'image' && bg.imageAssetId && assets[bg.imageAssetId]) {
      ctx.fillStyle = bg.color || '#FFFFFF';
      ctx.fillRect(0, 0, w, h);
      const entry = this.imageCache.getSync(assets[bg.imageAssetId]);
      if (entry) {
        const src = this.imageCache.selectSourceForTargetSize(entry, w * zoom, h * zoom);
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = interactive ? 'low' : 'high';
        ctx.drawImage(src, 0, 0, w, h);
      }
    } else {
      ctx.fillStyle = bg.color || '#FFFFFF';
      ctx.fillRect(0, 0, w, h);
    }
    ctx.restore();
  }

  private drawGridOverlay(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    step: number,
    zoom: number
  ): void {
    ctx.save();
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.22)';
    ctx.lineWidth = Math.max(0.4, 0.75 / zoom);
    ctx.setLineDash([2 / zoom, 3 / zoom]);
    ctx.beginPath();
    for (let x = step; x < w; x += step) {
      ctx.moveTo(x, 0);
      ctx.lineTo(x, h);
    }
    for (let y = step; y < h; y += step) {
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
    }
    ctx.stroke();
    ctx.restore();
  }

  private drawElement(
    ctx: CanvasRenderingContext2D,
    el: SlideElement,
    assets: Record<string, MediaAsset>,
    zoom: number,
    dpr: number,
    visibleBounds?: SlideBounds,
    interactive = false
  ): void {
    ctx.save();
    ctx.globalAlpha *= el.opacity ?? 1;

    if (el.rotation) {
      const cx = el.x + el.width / 2;
      const cy = el.y + el.height / 2;
      ctx.translate(cx, cy);
      ctx.rotate((el.rotation * Math.PI) / 180);
      ctx.translate(-cx, -cy);
    }

    switch (el.type) {
      case 'text':
        this.drawTextElement(ctx, el);
        break;
      case 'shape':
        this.drawShapeElement(ctx, el);
        break;
      case 'line':
      case 'connector':
        this.drawLineConnector(ctx, el);
        break;
      case 'image':
        this.drawImageElement(ctx, el, assets, zoom, dpr, visibleBounds, interactive);
        break;
      case 'table':
        this.drawTableElement(ctx, el);
        break;
      case 'chart':
        this.drawChartElement(ctx, el);
        break;
      case 'smartart':
        this.drawSmartArtElement(ctx, el);
        break;
      case 'group':
        for (const child of el.children) {
          this.drawElement(ctx, child, assets, zoom, dpr, visibleBounds, interactive);
        }
        break;
      case 'media':
      case 'unsupported':
        this.drawProtectedCard(ctx, el);
        break;
    }

    ctx.restore();
  }

  private drawTextBoxChromeOnly(ctx: CanvasRenderingContext2D, el: TextElement): void {
    ctx.save();
    const fill = createFillStyle(ctx, el.fill, el.x, el.y, el.width, el.height);
    if (fill) {
      ctx.fillStyle = fill;
      ctx.fillRect(el.x, el.y, el.width, el.height);
    }
    if (applyStrokeStyle(ctx, el.stroke)) {
      ctx.strokeRect(el.x, el.y, el.width, el.height);
    }
    ctx.restore();
  }

  private drawTextElement(ctx: CanvasRenderingContext2D, el: TextElement): void {
    this.drawTextBoxChromeOnly(ctx, el);
    this.drawParagraphsInBox(
      ctx,
      el.paragraphs,
      el.x,
      el.y,
      el.width,
      el.height,
      el.textStyle.verticalAlign,
      el.textStyle.paddingLeft,
      el.textStyle.paddingRight,
      el.textStyle.paddingTop,
      el.textStyle.paddingBottom,
      el.textStyle.direction === 'rtl',
      el.textStyle.wrap !== false,
      el.textStyle.fontScale ?? 1,
      el.textStyle.lnSpcReduction ?? 0
    );
  }

  private drawParagraphsInBox(
    ctx: CanvasRenderingContext2D,
    paragraphs: TextParagraph[],
    x: number,
    y: number,
    w: number,
    h: number,
    verticalAlign: 'top' | 'middle' | 'bottom',
    padL: number,
    padR: number,
    padT: number,
    padB: number,
    boxRtl: boolean,
    wrap = true,
    fontScale = 1,
    lnSpcReduction = 0
  ): void {
    const innerW = Math.max(12, w - padL - padR);
    const cacheKey = `${Math.round(x * 10)}:${Math.round(y * 10)}:${Math.round(innerW * 10)}:${Math.round(h * 10)}:${verticalAlign}:${padL}:${padR}:${padT}:${padB}:${boxRtl ? 1 : 0}:${wrap ? 1 : 0}:${Math.round(fontScale * 1000)}:${Math.round(lnSpcReduction * 1000)}`;
    let paraCache = this.textLayoutCache.get(paragraphs);
    let cachedLayout = paraCache?.get(cacheKey);

    if (!cachedLayout) {
      cachedLayout = computeTextBoxLayout(
        ctx,
        paragraphs,
        { x, y, width: w, height: h },
        {
          verticalAlign,
          paddingLeft: padL,
          paddingRight: padR,
          paddingTop: padT,
          paddingBottom: padB,
          wrap,
          boxRtl,
          fontScale,
          lnSpcReduction,
        }
      );
      if (!paraCache) {
        paraCache = new Map();
        this.textLayoutCache.set(paragraphs, paraCache);
      }
      if (paraCache.size > 16) paraCache.clear();
      paraCache.set(cacheKey, cachedLayout);
    }

    const { measuredLines, startY } = cachedLayout;
    let cursorY = startY;

    ctx.save();
    ctx.textBaseline = 'alphabetic';

    measuredLines.forEach((line, i) => {
      const para = line.paragraph;
      if (line.isFirstLineOfPara && i > 0) cursorY += para.spaceBefore;

      const extraLeading = Math.max(0, line.height - line.ascent * 1.15);
      const baselineY = cursorY + line.ascent + extraLeading * 0.35;

      if (line.bulletText && line.bulletX !== undefined) {
        const refRun = line.segments[0]?.run ?? para.runs[0];
        ctx.font = refRun ? buildFontString({ ...refRun, text: line.bulletText }, fontScale) : `16px Inter, sans-serif`;
        ctx.fillStyle = refRun?.color ?? '#0F172A';
        ctx.direction = line.isRtl ? 'rtl' : 'ltr';
        ctx.textAlign = line.isRtl ? 'right' : 'left';
        ctx.fillText(line.bulletText, line.bulletX, baselineY);
      }

      for (const seg of line.segments) {
        const segFs = seg.effectiveFontSize;
        if (seg.run.highlightColor) {
          ctx.fillStyle = seg.run.highlightColor;
          ctx.fillRect(seg.x, cursorY + 1, seg.width, segFs * 1.15);
        }
        ctx.font = buildFontString(seg.run, fontScale);
        ctx.fillStyle = seg.run.hyperlink ? '#2563EB' : seg.run.color;
        ctx.direction = line.isRtl || RTL_CHAR_RE.test(seg.text) ? 'rtl' : 'ltr';
        if (line.isRtl) {
          ctx.textAlign = 'right';
          ctx.fillText(seg.text, seg.x + seg.width, baselineY);
        } else {
          ctx.textAlign = 'left';
          ctx.fillText(seg.text, seg.x, baselineY);
        }

        if (seg.run.underline || seg.run.hyperlink) {
          ctx.strokeStyle = seg.run.hyperlink ? '#2563EB' : seg.run.color;
          ctx.lineWidth = Math.max(0.8, segFs * 0.06);
          ctx.beginPath();
          ctx.moveTo(seg.x, baselineY + segFs * 0.14);
          ctx.lineTo(seg.x + seg.width, baselineY + segFs * 0.14);
          ctx.stroke();
        }
        if (seg.run.strikethrough) {
          ctx.strokeStyle = seg.run.color;
          ctx.lineWidth = Math.max(0.8, segFs * 0.06);
          ctx.beginPath();
          ctx.moveTo(seg.x, baselineY - segFs * 0.3);
          ctx.lineTo(seg.x + seg.width, baselineY - segFs * 0.3);
          ctx.stroke();
        }
      }

      cursorY += line.height;
      const nextIsNewPara = i === measuredLines.length - 1 || measuredLines[i + 1]?.isFirstLineOfPara;
      if (nextIsNewPara) cursorY += para.spaceAfter;
    });
    ctx.restore();
  }

  private drawShapeElement(ctx: CanvasRenderingContext2D, shape: ShapeElement): void {
    if (
      (shape.shapeKind === 'diagramProcess' ||
        shape.shapeKind === 'diagramCycle' ||
        shape.shapeKind === 'diagramHierarchy') &&
      shape.diagramData
    ) {
      this.drawBasicDiagram(ctx, shape);
      return;
    }

    traceShapePath(ctx, shape);
    const fill = createFillStyle(ctx, shape.fill, shape.x, shape.y, shape.width, shape.height);
    if (fill) {
      ctx.fillStyle = fill;
      ctx.fill();
    }
    if (applyStrokeStyle(ctx, shape.stroke)) {
      ctx.stroke();
    }

    if (shape.paragraphs && shape.paragraphs.length > 0) {
      const ts = shape.textStyle;
      this.drawParagraphsInBox(
        ctx,
        shape.paragraphs,
        shape.x,
        shape.y,
        shape.width,
        shape.height,
        ts?.verticalAlign ?? 'middle',
        ts?.paddingLeft ?? 7.2,
        ts?.paddingRight ?? 7.2,
        ts?.paddingTop ?? 3.6,
        ts?.paddingBottom ?? 3.6,
        ts?.direction === 'rtl',
        ts?.wrap !== false,
        ts?.fontScale ?? 1,
        ts?.lnSpcReduction ?? 0
      );
    }
  }

  private drawBasicDiagram(ctx: CanvasRenderingContext2D, shape: ShapeElement): void {
    const data = shape.diagramData!;
    const nodes = data.nodes.length > 0 ? data.nodes : ['Node 1', 'Node 2', 'Node 3'];
    const accent = data.accentColor || shape.fill.color || '#3B82F6';
    const { x, y, width: w, height: h } = shape;

    ctx.save();
    if (data.kind === 'process') {
      const gap = 22;
      const boxW = Math.max(40, (w - gap * (nodes.length - 1)) / nodes.length);
      const boxH = Math.max(36, h * 0.72);
      const boxY = y + (h - boxH) / 2;
      nodes.forEach((label, idx) => {
        const bx = x + idx * (boxW + gap);
        ctx.fillStyle = accent;
        ctx.beginPath();
        ctx.roundRect(bx, boxY, boxW, boxH, 10);
        ctx.fill();
        ctx.fillStyle = '#FFFFFF';
        ctx.font = '600 13px Inter, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(label, bx + boxW / 2, boxY + boxH / 2, boxW - 14);

        if (idx < nodes.length - 1) {
          const ax1 = bx + boxW + 4;
          const ax2 = bx + boxW + gap - 4;
          const ay = boxY + boxH / 2;
          ctx.strokeStyle = '#64748B';
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.moveTo(ax1, ay);
          ctx.lineTo(ax2, ay);
          ctx.lineTo(ax2 - 6, ay - 5);
          ctx.moveTo(ax2, ay);
          ctx.lineTo(ax2 - 6, ay + 5);
          ctx.stroke();
        }
      });
    } else if (data.kind === 'hierarchy') {
      const topW = Math.min(w * 0.45, 180);
      const topH = Math.min(44, h * 0.32);
      const topX = x + (w - topW) / 2;
      const children = nodes.slice(1);
      const childCount = Math.max(1, children.length);
      const childGap = 14;
      const childW = (w - childGap * (childCount - 1)) / childCount;
      const childH = Math.min(44, h * 0.34);
      const childY = y + h - childH;

      ctx.strokeStyle = '#64748B';
      ctx.lineWidth = 2;
      const midY = y + topH + (childY - (y + topH)) / 2;
      ctx.beginPath();
      ctx.moveTo(x + w / 2, y + topH);
      ctx.lineTo(x + w / 2, midY);
      children.forEach((_, idx) => {
        const cx = x + idx * (childW + childGap) + childW / 2;
        ctx.moveTo(x + w / 2, midY);
        ctx.lineTo(cx, midY);
        ctx.lineTo(cx, childY);
      });
      ctx.stroke();

      ctx.fillStyle = accent;
      ctx.beginPath();
      ctx.roundRect(topX, y, topW, topH, 8);
      ctx.fill();
      ctx.fillStyle = '#FFFFFF';
      ctx.font = '600 13px Inter, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(nodes[0], topX + topW / 2, y + topH / 2, topW - 12);

      children.forEach((lbl, idx) => {
        const cx = x + idx * (childW + childGap);
        ctx.fillStyle = '#1E293B';
        ctx.beginPath();
        ctx.roundRect(cx, childY, childW, childH, 8);
        ctx.fill();
        ctx.fillStyle = '#F8FAFC';
        ctx.fillText(lbl, cx + childW / 2, childY + childH / 2, childW - 10);
      });
    } else {
      // cycle
      const cx = x + w / 2;
      const cy = y + h / 2;
      const ringR = Math.min(w, h) * 0.33;
      const nodeR = Math.min(46, Math.min(w, h) * 0.16);
      ctx.strokeStyle = '#94A3B8';
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.arc(cx, cy, ringR, 0, Math.PI * 2);
      ctx.stroke();
      nodes.forEach((lbl, idx) => {
        const a = (idx * 2 * Math.PI) / nodes.length - Math.PI / 2;
        const nx = cx + ringR * Math.cos(a);
        const ny = cy + ringR * Math.sin(a);
        ctx.fillStyle = accent;
        ctx.beginPath();
        ctx.arc(nx, ny, nodeR, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#FFFFFF';
        ctx.font = '600 11px Inter, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(lbl, nx, ny, nodeR * 1.7);
      });
    }
    ctx.restore();
  }

  private drawLineConnector(ctx: CanvasRenderingContext2D, line: LineConnectorElement): void {
    if (!applyStrokeStyle(ctx, line.stroke)) return;
    const { x1, y1, x2, y2, connectorKind } = line;
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    if (connectorKind === 'elbow') {
      const mx = (x1 + x2) / 2;
      ctx.lineTo(mx, y1);
      ctx.lineTo(mx, y2);
      ctx.lineTo(x2, y2);
    } else if (connectorKind === 'curved') {
      const mx = (x1 + x2) / 2;
      ctx.bezierCurveTo(mx, y1, mx, y2, x2, y2);
    } else {
      ctx.lineTo(x2, y2);
    }
    ctx.stroke();
    ctx.setLineDash([]);

    const drawMarker = (px: number, py: number, angle: number, marker: 'none' | 'arrow' | 'dot') => {
      if (marker === 'none') return;
      const size = Math.max(8, line.stroke.width * 3.4);
      ctx.fillStyle = line.stroke.color;
      if (marker === 'dot') {
        ctx.beginPath();
        ctx.arc(px, py, size * 0.4, 0, Math.PI * 2);
        ctx.fill();
        return;
      }
      ctx.beginPath();
      ctx.moveTo(px, py);
      ctx.lineTo(px - size * Math.cos(angle - Math.PI / 6), py - size * Math.sin(angle - Math.PI / 6));
      ctx.lineTo(px - size * Math.cos(angle + Math.PI / 6), py - size * Math.sin(angle + Math.PI / 6));
      ctx.closePath();
      ctx.fill();
    };

    const endAngle =
      connectorKind === 'elbow' || connectorKind === 'curved' ? (x2 >= x1 ? 0 : Math.PI) : Math.atan2(y2 - y1, x2 - x1);
    const startAngle = endAngle + Math.PI;
    drawMarker(x1, y1, startAngle, line.startArrow);
    drawMarker(x2, y2, endAngle, line.endArrow);
  }

  private drawImageElement(
    ctx: CanvasRenderingContext2D,
    imgEl: ImageElement,
    assets: Record<string, MediaAsset>,
    zoom: number,
    dpr: number,
    visibleBounds?: SlideBounds,
    interactive = false
  ): void {
    const asset = assets[imgEl.assetId];
    if (!asset) {
      ctx.fillStyle = '#E2E8F0';
      ctx.fillRect(imgEl.x, imgEl.y, imgEl.width, imgEl.height);
      return;
    }

    const entry = this.imageCache.getSync(asset);
    if (!entry) {
      ctx.fillStyle = 'rgba(148, 163, 184, 0.16)';
      ctx.fillRect(imgEl.x, imgEl.y, imgEl.width, imgEl.height);
      return;
    }

    const crop = imgEl.crop ?? { top: 0, right: 0, bottom: 0, left: 0 };
    const natW = entry.naturalWidth;
    const natH = entry.naturalHeight;
    const sx = crop.left * natW;
    const sy = crop.top * natH;
    const sw = Math.max(1, natW * (1 - crop.left - crop.right));
    const sh = Math.max(1, natH * (1 - crop.top - crop.bottom));

    const targetW = imgEl.width * zoom * dpr;
    const targetH = imgEl.height * zoom * dpr;

    ctx.save();
    if (imgEl.flipH || imgEl.flipV) {
      const cx = imgEl.x + imgEl.width / 2;
      const cy = imgEl.y + imgEl.height / 2;
      ctx.translate(cx, cy);
      ctx.scale(imgEl.flipH ? -1 : 1, imgEl.flipV ? -1 : 1);
      ctx.translate(-cx, -cy);
    }

    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = interactive ? 'low' : 'high';

    const hasCrop = crop.left > 0 || crop.top > 0 || crop.right > 0 || crop.bottom > 0;
    const src = hasCrop
      ? entry.image
      : this.imageCache.selectSourceForTargetSize(entry, targetW, targetH);

    // Viewport-cropped image sampling when unrotated & unflipped so zoomed CT/MRI slices only upload visible pixels
    const canSubRectCrop =
      visibleBounds &&
      Math.abs(imgEl.rotation ?? 0) < 0.01 &&
      !imgEl.flipH &&
      !imgEl.flipV &&
      imgEl.width > 0 &&
      imgEl.height > 0;

    if (canSubRectCrop) {
      const vx1 = Math.max(imgEl.x, visibleBounds.minX);
      const vy1 = Math.max(imgEl.y, visibleBounds.minY);
      const vx2 = Math.min(imgEl.x + imgEl.width, visibleBounds.maxX);
      const vy2 = Math.min(imgEl.y + imgEl.height, visibleBounds.maxY);

      if (vx2 <= vx1 || vy2 <= vy1) {
        ctx.restore();
        return;
      }

      const isPartiallyClipped =
        vx1 > imgEl.x + 0.5 ||
        vy1 > imgEl.y + 0.5 ||
        vx2 < imgEl.x + imgEl.width - 0.5 ||
        vy2 < imgEl.y + imgEl.height - 0.5;

      if (isPartiallyClipped || hasCrop) {
        const srcW = src instanceof HTMLImageElement ? natW : src.width;
        const srcH = src instanceof HTMLImageElement ? natH : src.height;
        const baseSx = hasCrop ? sx : 0;
        const baseSy = hasCrop ? sy : 0;
        const baseSw = hasCrop ? sw : srcW;
        const baseSh = hasCrop ? sh : srcH;

        const u1 = (vx1 - imgEl.x) / imgEl.width;
        const v1 = (vy1 - imgEl.y) / imgEl.height;
        const u2 = (vx2 - imgEl.x) / imgEl.width;
        const v2 = (vy2 - imgEl.y) / imgEl.height;

        const subSx = baseSx + u1 * baseSw;
        const subSy = baseSy + v1 * baseSh;
        const subSw = Math.max(0.5, (u2 - u1) * baseSw);
        const subSh = Math.max(0.5, (v2 - v1) * baseSh);

        ctx.drawImage(src, subSx, subSy, subSw, subSh, vx1, vy1, vx2 - vx1, vy2 - vy1);
        ctx.restore();
        if (applyStrokeStyle(ctx, imgEl.stroke)) {
          ctx.strokeRect(imgEl.x, imgEl.y, imgEl.width, imgEl.height);
        }
        return;
      }
    }

    if (!hasCrop) {
      ctx.drawImage(src, imgEl.x, imgEl.y, imgEl.width, imgEl.height);
    } else {
      ctx.drawImage(entry.image, sx, sy, sw, sh, imgEl.x, imgEl.y, imgEl.width, imgEl.height);
    }
    ctx.restore();

    if (applyStrokeStyle(ctx, imgEl.stroke)) {
      ctx.strokeRect(imgEl.x, imgEl.y, imgEl.width, imgEl.height);
    }
  }

  private drawTableElement(ctx: CanvasRenderingContext2D, table: TableElement): void {
    const { x, y, width: w, height: h, rows, colWidths, rowHeights } = table;
    const rowCount = rows.length;
    const colCount = colWidths.length;
    const covered = new Set<string>();

    let cy = y;
    for (let rIdx = 0; rIdx < rowCount; rIdx++) {
      const row = rows[rIdx] ?? [];
      const baseRh = h * (rowHeights[rIdx] ?? 1 / Math.max(1, rowCount));
      let cx = x;
      for (let cIdx = 0; cIdx < row.length; cIdx++) {
        const baseCw = w * (colWidths[cIdx] ?? 1 / Math.max(1, Math.max(colCount, row.length)));
        if (covered.has(`${rIdx}:${cIdx}`)) {
          cx += baseCw;
          continue;
        }
        const cell = row[cIdx];
        const colSpan = Math.max(1, cell.colSpan ?? 1);
        const rowSpan = Math.max(1, cell.rowSpan ?? 1);

        let cw = baseCw;
        for (let sc = 1; sc < colSpan && cIdx + sc < Math.max(colCount, row.length); sc++) {
          cw += w * (colWidths[cIdx + sc] ?? 1 / Math.max(1, row.length));
        }
        let rh = baseRh;
        for (let sr = 1; sr < rowSpan && rIdx + sr < rowCount; sr++) {
          rh += h * (rowHeights[rIdx + sr] ?? 1 / Math.max(1, rowCount));
        }
        for (let sr = 0; sr < rowSpan; sr++) {
          for (let sc = 0; sc < colSpan; sc++) {
            if (sr > 0 || sc > 0) covered.add(`${rIdx + sr}:${cIdx + sc}`);
          }
        }

        ctx.fillStyle = cell.fillColor ?? (rIdx === 0 ? '#E2E8F0' : '#FFFFFF');
        ctx.fillRect(cx, cy, cw, rh);
        ctx.strokeStyle = table.borderColor || '#CBD5E1';
        ctx.lineWidth = table.borderWidth || 1;
        ctx.strokeRect(cx, cy, cw, rh);

        if (cell.text) {
          ctx.save();
          ctx.beginPath();
          ctx.rect(cx + 1, cy + 1, Math.max(0, cw - 2), Math.max(0, rh - 2));
          ctx.clip();

          const isRtlCell = RTL_CHAR_RE.test(cell.text);
          const cellAlign: TextParagraph['align'] = cell.align ?? (isRtlCell ? 'right' : 'left');
          const cellParas: TextParagraph[] = cell.text.split('\n').map((lineTxt, li) => ({
            id: `tc-${rIdx}-${cIdx}-${li}`,
            align: cellAlign,
            listType: 'none',
            level: 0,
            lineSpacing: 1.1,
            spaceBefore: 0,
            spaceAfter: 0,
            rtl: isRtlCell,
            runs: [
              {
                id: `tcr-${rIdx}-${cIdx}-${li}`,
                text: lineTxt,
                fontFamily: isRtlCell ? 'Tahoma' : 'Calibri',
                fontSize: 12,
                bold: Boolean(cell.bold || rIdx === 0),
                color: cell.textColor ?? '#0F172A',
              },
            ],
          }));

          this.drawParagraphsInBox(ctx, cellParas, cx, cy, cw, rh, 'middle', 5, 5, 3, 3, isRtlCell, true, 1, 0);
          ctx.restore();
        }
        cx += baseCw;
      }
      cy += baseRh;
    }
  }

  private drawChartElement(ctx: CanvasRenderingContext2D, chart: ChartElement): void {
    const { x, y, width: w, height: h } = chart;
    ctx.save();
    ctx.fillStyle = '#FFFFFF';
    ctx.strokeStyle = '#E2E8F0';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, 8);
    ctx.fill();
    ctx.stroke();

    const titleH = chart.title ? 26 : 10;
    if (chart.title) {
      ctx.fillStyle = '#0F172A';
      ctx.font = '600 14px Inter, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillText(chart.title, x + w / 2, y + 8, w - 20);
    }

    const plotX = x + 38;
    const plotY = y + titleH + 8;
    const plotW = Math.max(40, w - 58);
    const plotH = Math.max(40, h - titleH - 42);

    const allVals = chart.series.flatMap((s) => s.values);
    const maxVal = Math.max(1, ...allVals);

    if (chart.chartKind === 'pie' || chart.chartKind === 'doughnut') {
      const vals = chart.series[0]?.values ?? [];
      const sum = vals.reduce((a, b) => a + Math.max(0, b), 0) || 1;
      const cx = x + w / 2;
      const cy = y + titleH + (h - titleH - 24) / 2;
      const rad = Math.max(16, Math.min(plotW, plotH) * 0.42);
      const colors = ['#3B82F6', '#06B6D4', '#10B981', '#F59E0B', '#8B5CF6', '#EC4899'];
      let ang = -Math.PI / 2;
      vals.forEach((v, i) => {
        const slice = (Math.max(0, v) / sum) * Math.PI * 2;
        ctx.fillStyle = colors[i % colors.length];
        ctx.beginPath();
        ctx.moveTo(cx, cy);
        ctx.arc(cx, cy, rad, ang, ang + slice);
        ctx.closePath();
        ctx.fill();
        ang += slice;
      });
      if (chart.chartKind === 'doughnut') {
        ctx.fillStyle = '#FFFFFF';
        ctx.beginPath();
        ctx.arc(cx, cy, rad * 0.5, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
      return;
    }

    // Axes & gridlines
    ctx.strokeStyle = '#E2E8F0';
    ctx.lineWidth = 1;
    for (let g = 0; g <= 4; g++) {
      const gy = plotY + (plotH * g) / 4;
      ctx.beginPath();
      ctx.moveTo(plotX, gy);
      ctx.lineTo(plotX + plotW, gy);
      ctx.stroke();
    }

    const catCount = Math.max(1, chart.categories.length);
    const serCount = Math.max(1, chart.series.length);

    if (chart.chartKind === 'line' || chart.chartKind === 'area') {
      chart.series.forEach((ser) => {
        ctx.strokeStyle = ser.color;
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        ser.values.forEach((v, i) => {
          const px = plotX + ((i + 0.5) / catCount) * plotW;
          const py = plotY + plotH - (v / maxVal) * plotH;
          if (i === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        });
        ctx.stroke();
      });
    } else {
      const groupW = plotW / catCount;
      const barW = Math.max(4, (groupW * 0.72) / serCount);
      chart.series.forEach((ser, sIdx) => {
        ctx.fillStyle = ser.color;
        ser.values.forEach((v, cIdx) => {
          const bh = (Math.max(0, v) / maxVal) * plotH;
          const bx = plotX + cIdx * groupW + groupW * 0.14 + sIdx * barW;
          const by = plotY + plotH - bh;
          ctx.fillRect(bx, by, barW - 1, bh);
        });
      });
    }

    ctx.fillStyle = '#64748B';
    ctx.font = '10px Inter, sans-serif';
    ctx.textAlign = 'center';
    chart.categories.forEach((cat, i) => {
      const cx = plotX + ((i + 0.5) / catCount) * plotW;
      ctx.fillText(cat, cx, plotY + plotH + 12, plotW / catCount - 4);
    });
    ctx.restore();
  }

  private drawSmartArtElement(ctx: CanvasRenderingContext2D, sa: SmartArtElement): void {
    const { x, y, width: w, height: h, nodes } = sa;
    ctx.save();
    ctx.fillStyle = 'rgba(248, 250, 252, 0.92)';
    ctx.strokeStyle = '#CBD5E1';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, 8);
    ctx.fill();
    ctx.stroke();

    const list = nodes.length > 0 ? nodes : [{ id: '1', text: sa.layoutName, level: 0, color: '#3B82F6' }];
    const cols = Math.min(4, list.length);
    const gap = 12;
    const cardW = (w - gap * (cols + 1)) / cols;
    const rows = Math.ceil(list.length / cols);
    const cardH = Math.max(28, (h - gap * (rows + 1)) / rows);

    list.forEach((n, idx) => {
      const r = Math.floor(idx / cols);
      const c = idx % cols;
      const cx = x + gap + c * (cardW + gap);
      const cy = y + gap + r * (cardH + gap);
      ctx.fillStyle = n.color || '#3B82F6';
      ctx.beginPath();
      ctx.roundRect(cx, cy, cardW, cardH, 6);
      ctx.fill();
      ctx.fillStyle = '#FFFFFF';
      ctx.font = '600 11px Inter, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(n.text, cx + cardW / 2, cy + cardH / 2, cardW - 10);
    });
    ctx.restore();
  }

  private drawProtectedCard(ctx: CanvasRenderingContext2D, el: SlideElement): void {
    ctx.save();
    ctx.fillStyle = '#F1F5F9';
    ctx.strokeStyle = '#94A3B8';
    ctx.setLineDash([4, 4]);
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.roundRect(el.x, el.y, el.width, el.height, 8);
    ctx.fill();
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = '#334155';
    ctx.font = '600 12px Inter, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const label = el.type === 'media' || el.type === 'unsupported' ? el.label : el.name ?? 'Protected Object';
    ctx.fillText(label, el.x + el.width / 2, el.y + el.height / 2, el.width - 16);
    ctx.restore();
  }

  private drawAnnotations(
    ctx: CanvasRenderingContext2D,
    annotations: AnnotationItem[],
    slideWidth = 960,
    slideHeight = 540,
    viewportZoom = 1,
    skipFocusDim = false
  ): void {
    const focusMasks: AnnotationItem[] = [];
    for (const ann of annotations) {
      if (ann.points.length === 0) continue;
      if (ann.kind === 'focusCircle' || ann.kind === 'focusRect' || ann.kind === 'focusFreehand') {
        focusMasks.push(ann);
        continue;
      }
      ctx.save();
      ctx.globalAlpha *= ann.opacity;
      ctx.strokeStyle = ann.color;
      ctx.fillStyle = ann.color;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';

      if (ann.kind === 'pen' || ann.kind === 'highlighter') {
        const pts = ann.points;
        if (pts.length === 1) {
          ctx.beginPath();
          ctx.arc(pts[0].x, pts[0].y, ann.thickness / 2, 0, Math.PI * 2);
          ctx.fill();
        } else {
          // Single continuous quadratic Bézier stroke prevents overlapping round-cap circles & dots
          let pressureSum = 0;
          let pressureCount = 0;
          for (const pt of pts) {
            if (typeof pt.pressure === 'number' && pt.pressure > 0) {
              pressureSum += pt.pressure;
              pressureCount += 1;
            }
          }
          const avgPressure = pressureCount > 0 ? pressureSum / pressureCount : 0.5;
          const pressureScale = ann.kind === 'pen' ? 0.65 + avgPressure * 0.7 : 1;
          ctx.lineWidth = ann.thickness * pressureScale;
          ctx.beginPath();
          ctx.moveTo(pts[0].x, pts[0].y);
          for (let i = 1; i < pts.length - 1; i++) {
            const mx = (pts[i].x + pts[i + 1].x) * 0.5;
            const my = (pts[i].y + pts[i + 1].y) * 0.5;
            ctx.quadraticCurveTo(pts[i].x, pts[i].y, mx, my);
          }
          const last = pts[pts.length - 1];
          ctx.lineTo(last.x, last.y);
          ctx.stroke();
        }
      } else if (ann.kind === 'ruler' && ann.points.length >= 2) {
        const p0 = ann.points[0];
        const p1 = ann.points[ann.points.length - 1];
        const z = Math.max(0.25, viewportZoom);
        const lw = Math.max(1.2, 1.8 / z);
        ctx.lineWidth = lw;
        ctx.beginPath();
        ctx.moveTo(p0.x, p0.y);
        ctx.lineTo(p1.x, p1.y);
        ctx.stroke();

        // Perpendicular caliper end ticks
        const ang = Math.atan2(p1.y - p0.y, p1.x - p0.x) + Math.PI / 2;
        const tick = 7 / z;
        ctx.beginPath();
        ctx.moveTo(p0.x - tick * Math.cos(ang), p0.y - tick * Math.sin(ang));
        ctx.lineTo(p0.x + tick * Math.cos(ang), p0.y + tick * Math.sin(ang));
        ctx.moveTo(p1.x - tick * Math.cos(ang), p1.y - tick * Math.sin(ang));
        ctx.lineTo(p1.x + tick * Math.cos(ang), p1.y + tick * Math.sin(ang));
        ctx.stroke();

        const distPt = computeDistancePt(p0, p1);
        const label =
          ann.mmPerPt && ann.mmPerPt > 0
            ? `${(distPt * ann.mmPerPt).toFixed(1)} mm`
            : `${Math.round(distPt)} pt`;
        const mx = (p0.x + p1.x) / 2;
        const my = (p0.y + p1.y) / 2 - 11 / z;
        const fs = 11 / z;
        ctx.font = `700 ${fs}px Inter, sans-serif`;
        const tw = ctx.measureText(label).width;
        const pw = tw + 10 / z;
        const ph = 16 / z;
        ctx.fillStyle = 'rgba(2, 6, 23, 0.88)';
        ctx.beginPath();
        ctx.roundRect(mx - pw / 2, my - ph / 2, pw, ph, 4 / z);
        ctx.fill();
        ctx.strokeStyle = ann.color;
        ctx.lineWidth = 1 / z;
        ctx.stroke();
        ctx.fillStyle = '#F8FAFC';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(label, mx, my);
      } else if (ann.kind === 'angle' && ann.points.length >= 2) {
        const z = Math.max(0.25, viewportZoom);
        const p0 = ann.points[0];
        const v = ann.points[1];
        const p2 = ann.points[2];
        ctx.lineWidth = Math.max(1.2, 1.8 / z);
        ctx.beginPath();
        ctx.moveTo(p0.x, p0.y);
        ctx.lineTo(v.x, v.y);
        if (p2) ctx.lineTo(p2.x, p2.y);
        ctx.stroke();

        ctx.beginPath();
        ctx.arc(v.x, v.y, 3.5 / z, 0, Math.PI * 2);
        ctx.fill();

        if (p2) {
          const deg = computeAngleDeg(p0, v, p2);
          const a1 = Math.atan2(p0.y - v.y, p0.x - v.x);
          const a2 = Math.atan2(p2.y - v.y, p2.x - v.x);
          let diff = a2 - a1;
          while (diff > Math.PI) diff -= Math.PI * 2;
          while (diff < -Math.PI) diff += Math.PI * 2;
          ctx.beginPath();
          ctx.arc(v.x, v.y, Math.min(24 / z, computeDistancePt(v, p0) * 0.45, computeDistancePt(v, p2) * 0.45), a1, a1 + diff, diff < 0);
          ctx.stroke();

          const label = `${deg.toFixed(1)}°`;
          const fs = 11 / z;
          ctx.font = `700 ${fs}px Inter, sans-serif`;
          const tw = ctx.measureText(label).width;
          const pw = tw + 10 / z;
          const ph = 16 / z;
          const lx = v.x + 16 / z;
          const ly = v.y - 14 / z;
          ctx.fillStyle = 'rgba(2, 6, 23, 0.88)';
          ctx.beginPath();
          ctx.roundRect(lx - pw / 2, ly - ph / 2, pw, ph, 4 / z);
          ctx.fill();
          ctx.strokeStyle = ann.color;
          ctx.lineWidth = 1 / z;
          ctx.stroke();
          ctx.fillStyle = '#F8FAFC';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(label, lx, ly);
        }
      } else if (ann.kind === 'cobbAngle' && ann.points.length >= 2) {
        const z = Math.max(0.25, viewportZoom);
        const p0 = ann.points[0];
        const p1 = ann.points[1];
        const p2 = ann.points[2];
        const p3 = ann.points[3];
        ctx.lineWidth = Math.max(1.2, 2 / z);
        ctx.beginPath();
        ctx.moveTo(p0.x, p0.y);
        ctx.lineTo(p1.x, p1.y);
        if (p2 && p3) {
          ctx.moveTo(p2.x, p2.y);
          ctx.lineTo(p3.x, p3.y);
        }
        ctx.stroke();

        // Endplate ticks
        for (const [a, b] of [
          [p0, p1],
          ...(p2 && p3 ? [[p2, p3] as const] : []),
        ]) {
          const ang = Math.atan2(b.y - a.y, b.x - a.x) + Math.PI / 2;
          const tk = 6 / z;
          ctx.beginPath();
          ctx.moveTo(a.x - tk * Math.cos(ang), a.y - tk * Math.sin(ang));
          ctx.lineTo(a.x + tk * Math.cos(ang), a.y + tk * Math.sin(ang));
          ctx.moveTo(b.x - tk * Math.cos(ang), b.y - tk * Math.sin(ang));
          ctx.lineTo(b.x + tk * Math.cos(ang), b.y + tk * Math.sin(ang));
          ctx.stroke();
        }

        if (p2 && p3) {
          ctx.save();
          ctx.setLineDash([4 / z, 4 / z]);
          ctx.lineWidth = Math.max(1, 1.2 / z);
          const m1x = (p0.x + p1.x) / 2;
          const m1y = (p0.y + p1.y) / 2;
          const m2x = (p2.x + p3.x) / 2;
          const m2y = (p2.y + p3.y) / 2;
          ctx.beginPath();
          ctx.moveTo(m1x, m1y);
          ctx.lineTo(m2x, m2y);
          ctx.stroke();
          ctx.restore();

          const deg = computeCobbAngleDeg(p0, p1, p2, p3);
          const label = `Cobb: ${deg.toFixed(1)}°`;
          const fs = 11 / z;
          ctx.font = `700 ${fs}px Inter, sans-serif`;
          const tw = ctx.measureText(label).width;
          const pw = tw + 12 / z;
          const ph = 18 / z;
          const lx = (m1x + m2x) / 2;
          const ly = (m1y + m2y) / 2;
          ctx.fillStyle = 'rgba(2, 6, 23, 0.9)';
          ctx.beginPath();
          ctx.roundRect(lx - pw / 2, ly - ph / 2, pw, ph, 4 / z);
          ctx.fill();
          ctx.strokeStyle = ann.color;
          ctx.lineWidth = 1 / z;
          ctx.stroke();
          ctx.fillStyle = '#F8FAFC';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(label, lx, ly);
        }
      } else if (ann.kind === 'roiEllipse' && ann.points.length >= 2) {
        const z = Math.max(0.25, viewportZoom);
        const p0 = ann.points[0];
        const p1 = ann.points[ann.points.length - 1];
        const cx = (p0.x + p1.x) / 2;
        const cy = (p0.y + p1.y) / 2;
        const rx = Math.max(2, Math.abs(p1.x - p0.x) / 2);
        const ry = Math.max(2, Math.abs(p1.y - p0.y) / 2);

        ctx.save();
        ctx.fillStyle = ann.color;
        ctx.globalAlpha = Math.min(0.22, ann.opacity * 0.2);
        ctx.beginPath();
        ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();

        ctx.lineWidth = Math.max(1.2, 1.8 / z);
        ctx.beginPath();
        ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
        ctx.stroke();

        const areaPt2 = ann.roiStats?.areaPt2 ?? computeEllipseAreaPt2(p0, p1);
        const areaText = formatClinicalArea(areaPt2, ann.mmPerPt);
        const statText =
          ann.roiStats?.mean !== undefined
            ? `Mean ${ann.roiStats.mean} ± ${ann.roiStats.stdDev ?? 0} ${ann.roiStats.unit ?? ''}`
            : null;
        const label = statText ? `${areaText} · ${statText}` : `ROI ${areaText}`;
        const fs = 10.5 / z;
        ctx.font = `700 ${fs}px Inter, sans-serif`;
        const tw = ctx.measureText(label).width;
        const pw = tw + 12 / z;
        const ph = 17 / z;
        const ly = cy - ry - 12 / z;
        ctx.fillStyle = 'rgba(2, 6, 23, 0.9)';
        ctx.beginPath();
        ctx.roundRect(cx - pw / 2, ly - ph / 2, pw, ph, 4 / z);
        ctx.fill();
        ctx.strokeStyle = ann.color;
        ctx.lineWidth = 1 / z;
        ctx.stroke();
        ctx.fillStyle = '#F8FAFC';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(label, cx, ly);
      } else if (ann.kind === 'roiPolygon' && ann.points.length >= 2) {
        const z = Math.max(0.25, viewportZoom);
        const closed = ann.points.length >= 3;
        ctx.lineWidth = Math.max(1.2, 1.8 / z);
        ctx.beginPath();
        ctx.moveTo(ann.points[0].x, ann.points[0].y);
        for (let i = 1; i < ann.points.length; i++) {
          ctx.lineTo(ann.points[i].x, ann.points[i].y);
        }
        if (closed) {
          ctx.closePath();
          ctx.save();
          ctx.fillStyle = ann.color;
          ctx.globalAlpha = Math.min(0.22, ann.opacity * 0.2);
          ctx.fill();
          ctx.restore();
        }
        ctx.stroke();

        let sumX = 0;
        let minY = Infinity;
        for (const p of ann.points) {
          sumX += p.x;
          if (p.y < minY) minY = p.y;
          ctx.beginPath();
          ctx.arc(p.x, p.y, 2.8 / z, 0, Math.PI * 2);
          ctx.fill();
        }
        if (closed) {
          const areaPt2 = ann.roiStats?.areaPt2 ?? computePolygonAreaPt2(ann.points);
          const areaText = formatClinicalArea(areaPt2, ann.mmPerPt);
          const statText =
            ann.roiStats?.mean !== undefined
              ? `Mean ${ann.roiStats.mean} ± ${ann.roiStats.stdDev ?? 0} ${ann.roiStats.unit ?? ''}`
              : null;
          const label = statText ? `${areaText} · ${statText}` : `ROI ${areaText}`;
          const fs = 10.5 / z;
          ctx.font = `700 ${fs}px Inter, sans-serif`;
          const tw = ctx.measureText(label).width;
          const pw = tw + 12 / z;
          const ph = 17 / z;
          const cx = sumX / ann.points.length;
          const ly = minY - 12 / z;
          ctx.fillStyle = 'rgba(2, 6, 23, 0.9)';
          ctx.beginPath();
          ctx.roundRect(cx - pw / 2, ly - ph / 2, pw, ph, 4 / z);
          ctx.fill();
          ctx.strokeStyle = ann.color;
          ctx.lineWidth = 1 / z;
          ctx.stroke();
          ctx.fillStyle = '#F8FAFC';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(label, cx, ly);
        }
      } else if (ann.kind === 'pin' && ann.points.length >= 1) {
        const z = Math.max(0.25, viewportZoom);
        const p = ann.points[0];
        const r = 10 / z;
        ctx.fillStyle = ann.color;
        ctx.beginPath();
        ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = '#FFFFFF';
        ctx.lineWidth = 1.6 / z;
        ctx.stroke();

        ctx.fillStyle = '#FFFFFF';
        ctx.font = `700 ${11 / z}px Inter, sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(String(ann.pinNumber ?? '?'), p.x, p.y + 0.5 / z);

        if (ann.revealed && ann.text) {
          const fs = 11 / z;
          ctx.font = `600 ${fs}px Inter, sans-serif`;
          const tw = ctx.measureText(ann.text).width;
          const pw = tw + 12 / z;
          const ph = 18 / z;
          const bx = p.x + r + 5 / z;
          const by = p.y - ph / 2;
          ctx.fillStyle = 'rgba(2, 6, 23, 0.9)';
          ctx.beginPath();
          ctx.roundRect(bx, by, pw, ph, 5 / z);
          ctx.fill();
          ctx.strokeStyle = ann.color;
          ctx.lineWidth = 1 / z;
          ctx.stroke();
          ctx.fillStyle = '#F8FAFC';
          ctx.textAlign = 'left';
          ctx.textBaseline = 'middle';
          ctx.fillText(ann.text, bx + 6 / z, p.y);
        }
      } else if (ann.kind === 'line' || ann.kind === 'arrow') {
        const p0 = ann.points[0];
        const p1 = ann.points[ann.points.length - 1];
        ctx.lineWidth = ann.thickness;
        ctx.beginPath();
        ctx.moveTo(p0.x, p0.y);
        ctx.lineTo(p1.x, p1.y);
        ctx.stroke();
        if (ann.kind === 'arrow') {
          const ang = Math.atan2(p1.y - p0.y, p1.x - p0.x);
          const sz = Math.max(10, ann.thickness * 3.5);
          ctx.beginPath();
          ctx.moveTo(p1.x, p1.y);
          ctx.lineTo(p1.x - sz * Math.cos(ang - Math.PI / 6), p1.y - sz * Math.sin(ang - Math.PI / 6));
          ctx.lineTo(p1.x - sz * Math.cos(ang + Math.PI / 6), p1.y - sz * Math.sin(ang + Math.PI / 6));
          ctx.closePath();
          ctx.fill();
        }
      } else if (ann.kind === 'rect' || ann.kind === 'circle') {
        const p0 = ann.points[0];
        const p1 = ann.points[ann.points.length - 1];
        const rx = Math.min(p0.x, p1.x);
        const ry = Math.min(p0.y, p1.y);
        const rw = Math.abs(p1.x - p0.x);
        const rh = Math.abs(p1.y - p0.y);
        ctx.lineWidth = ann.thickness;
        if (ann.kind === 'rect') ctx.strokeRect(rx, ry, rw, rh);
        else {
          ctx.beginPath();
          ctx.ellipse(rx + rw / 2, ry + rh / 2, rw / 2, rh / 2, 0, 0, Math.PI * 2);
          ctx.stroke();
        }
      } else if (ann.kind === 'text' && ann.text) {
        const p0 = ann.points[0];
        ctx.font = `600 ${Math.max(14, ann.thickness * 4)}px Inter, sans-serif`;
        ctx.fillText(ann.text, p0.x, p0.y);
      }
      ctx.restore();
    }

    // Unified Illuminated Focus Mask cutout shapes: everything inside shapes stays 100% lit, outside dims
    if (!skipFocusDim && focusMasks.length > 0) {
      const validMasks = focusMasks.filter((m) => m.points.length >= 2);
      if (validMasks.length > 0) {
        const dimAlpha = Math.max(0.2, Math.min(0.92, Math.max(...validMasks.map((m) => m.dimOpacity ?? 0.74))));
        ctx.save();
        ctx.beginPath();
        ctx.rect(0, 0, slideWidth, slideHeight);
        for (const mask of validMasks) {
          if (mask.kind === 'focusFreehand') {
            ctx.moveTo(mask.points[0].x, mask.points[0].y);
            for (let i = 1; i < mask.points.length; i++) {
              ctx.lineTo(mask.points[i].x, mask.points[i].y);
            }
            ctx.closePath();
          } else {
            const p0 = mask.points[0];
            const p1 = mask.points[mask.points.length - 1];
            const rx = Math.min(p0.x, p1.x);
            const ry = Math.min(p0.y, p1.y);
            const rw = Math.abs(p1.x - p0.x);
            const rh = Math.abs(p1.y - p0.y);
            if (mask.kind === 'focusRect') {
              if (rw > 1 && rh > 1) ctx.rect(rx, ry, rw, rh);
            } else {
              const ax = rw / 2;
              const ay = rh / 2;
              if (ax > 1 && ay > 1) {
                const cx = rx + ax;
                const cy = ry + ay;
                ctx.moveTo(cx + ax, cy);
                ctx.ellipse(cx, cy, ax, ay, 0, 0, Math.PI * 2);
              }
            }
          }
        }
        ctx.fillStyle = `rgba(2, 6, 23, ${dimAlpha})`;
        ctx.fill('evenodd');

        // Light dashed semi-transparent outline around every active focus shape
        const borderWidth = Math.max(1.1, 1.7 / Math.max(0.25, viewportZoom));
        for (const mask of validMasks) {
          ctx.save();
          ctx.beginPath();
          if (mask.kind === 'focusFreehand') {
            ctx.moveTo(mask.points[0].x, mask.points[0].y);
            for (let i = 1; i < mask.points.length; i++) {
              ctx.lineTo(mask.points[i].x, mask.points[i].y);
            }
            ctx.closePath();
          } else {
            const p0 = mask.points[0];
            const p1 = mask.points[mask.points.length - 1];
            const rx = Math.min(p0.x, p1.x);
            const ry = Math.min(p0.y, p1.y);
            const rw = Math.abs(p1.x - p0.x);
            const rh = Math.abs(p1.y - p0.y);
            if (mask.kind === 'focusRect') {
              ctx.rect(rx, ry, rw, rh);
            } else {
              ctx.ellipse(rx + rw / 2, ry + rh / 2, Math.max(1, rw / 2), Math.max(1, rh / 2), 0, 0, Math.PI * 2);
            }
          }
          ctx.globalAlpha = Math.max(0.1, Math.min(1, mask.borderOpacity ?? 0.65));
          if (mask.dashed !== false) {
            const z = Math.max(0.25, viewportZoom);
            ctx.setLineDash([6 / z, 4 / z]);
          }
          ctx.strokeStyle = mask.color || '#F59E0B';
          ctx.lineWidth = borderWidth;
          ctx.stroke();
          ctx.restore();
        }
        ctx.restore();
      }
    }
  }

  private drawMagnifierLoupe(
    ctx: CanvasRenderingContext2D,
    doc: SlideFlowDocument,
    slide: SlideModel,
    mp: { x: number; y: number; scale: number; radius: number },
    viewport: ViewportState,
    dpr: number,
    overlay?: RenderOverlayState,
    annotations?: AnnotationItem[]
  ): void {
    const viewportZoom = viewport.zoom;
    const loupeZoom = viewportZoom * mp.scale;
    const sampleRadius = mp.radius / Math.max(0.5, mp.scale);
    const loupeBounds: SlideBounds = {
      minX: mp.x - sampleRadius,
      minY: mp.y - sampleRadius,
      maxX: mp.x + sampleRadius,
      maxY: mp.y + sampleRadius,
    };

    ctx.save();
    ctx.beginPath();
    ctx.arc(mp.x, mp.y, mp.radius, 0, Math.PI * 2);
    ctx.clip();

    if (overlay?.whiteboard?.active) {
      const isDarkWb = overlay.whiteboard.theme === 'dark';
      ctx.fillStyle = isDarkWb ? '#090E1A' : '#FFFFFF';
      ctx.fillRect(mp.x - mp.radius, mp.y - mp.radius, mp.radius * 2, mp.radius * 2);
      ctx.translate(mp.x, mp.y);
      ctx.scale(mp.scale, mp.scale);
      ctx.translate(-mp.x, -mp.y);
      if (overlay.whiteboard.showGrid) {
        this.drawGridOverlay(ctx, doc.slideWidth, doc.slideHeight, 24, loupeZoom);
      }
      if (annotations && annotations.length > 0) {
        this.drawAnnotations(ctx, annotations, doc.slideWidth, doc.slideHeight, loupeZoom, true);
      }
    } else {
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(mp.x - mp.radius, mp.y - mp.radius, mp.radius * 2, mp.radius * 2);

      const hasPdfCanvas = Boolean(overlay?.pdfBackdropCanvas && overlay.skipBaseBackdrop && overlay.pdfBackdropCanvas.width > 0);
      if (hasPdfCanvas && overlay?.pdfBackdropCanvas) {
        const pdfCanvas = overlay.pdfBackdropCanvas;
        const sx = ((mp.x - sampleRadius) * viewport.zoom + viewport.panX) * dpr;
        const sy = ((mp.y - sampleRadius) * viewport.zoom + viewport.panY) * dpr;
        const sw = sampleRadius * 2 * viewport.zoom * dpr;
        const sh = sampleRadius * 2 * viewport.zoom * dpr;
        const destX = mp.x * viewport.zoom + viewport.panX - mp.radius * viewport.zoom;
        const destY = mp.y * viewport.zoom + viewport.panY - mp.radius * viewport.zoom;
        const destW = mp.radius * 2 * viewport.zoom;
        const destH = mp.radius * 2 * viewport.zoom;

        const csx = Math.max(0, sx);
        const csy = Math.max(0, sy);
        const cex = Math.min(pdfCanvas.width, sx + sw);
        const cey = Math.min(pdfCanvas.height, sy + sh);
        if (cex > csx && cey > csy && sw > 0 && sh > 0) {
          const rx0 = (csx - sx) / sw;
          const ry0 = (csy - sy) / sh;
          const rw = (cex - csx) / sw;
          const rh = (cey - csy) / sh;
          ctx.save();
          ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
          ctx.imageSmoothingEnabled = true;
          ctx.imageSmoothingQuality = 'high';
          ctx.drawImage(
            pdfCanvas,
            csx,
            csy,
            cex - csx,
            cey - csy,
            destX + rx0 * destW,
            destY + ry0 * destH,
            rw * destW,
            rh * destH
          );
          ctx.restore();
        }
      }

      ctx.translate(mp.x, mp.y);
      ctx.scale(mp.scale, mp.scale);
      ctx.translate(-mp.x, -mp.y);

      if (!hasPdfCanvas) {
        this.drawBackground(ctx, slide.background, doc.assets, doc.slideWidth, doc.slideHeight, loupeZoom);
      }
      for (const el of slide.elements) {
        if (!el.hidden && isRectVisibleInBounds(el, loupeBounds)) {
          this.drawElement(ctx, el, doc.assets, loupeZoom, dpr, loupeBounds);
        }
      }
      if (annotations && annotations.length > 0) {
        this.drawAnnotations(ctx, annotations, doc.slideWidth, doc.slideHeight, loupeZoom, true);
      }
    }
    ctx.restore();

    ctx.save();
    ctx.beginPath();
    ctx.arc(mp.x, mp.y, mp.radius, 0, Math.PI * 2);
    ctx.strokeStyle = '#38BDF8';
    ctx.lineWidth = 3 / Math.max(0.1, viewportZoom);
    ctx.stroke();
    ctx.restore();
  }
}
