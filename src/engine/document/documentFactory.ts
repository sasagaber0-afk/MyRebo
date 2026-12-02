import {
  createDefaultTheme,
  createEmptyTextStyle,
  DEFAULT_SLIDE_HEIGHT,
  DEFAULT_SLIDE_WIDTH,
  type LineConnectorElement,
  type ShapeElement,
  type ShapeKind,
  type SlideElement,
  type SlideFlowDocument,
  type SlideLayoutKind,
  type SlideModel,
  type TextElement,
  type TextParagraph,
} from '@shared/documentModel';

let idCounter = 1;

export function makeId(prefix = 'id'): string {
  idCounter += 1;
  return `${prefix}_${Date.now().toString(36)}_${idCounter.toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

export function createParagraph(
  text: string,
  opts?: {
    fontSize?: number;
    bold?: boolean;
    italic?: boolean;
    color?: string;
    fontFamily?: string;
    align?: TextParagraph['align'];
    listType?: TextParagraph['listType'];
    lineSpacing?: number;
    spaceAfter?: number;
    rtl?: boolean;
  }
): TextParagraph {
  return {
    id: makeId('p'),
    align: opts?.align ?? 'left',
    listType: opts?.listType ?? 'none',
    level: 0,
    lineSpacing: opts?.lineSpacing ?? 1.2,
    spaceBefore: 0,
    spaceAfter: opts?.spaceAfter ?? 6,
    rtl: opts?.rtl,
    runs: [
      {
        id: makeId('r'),
        text,
        fontFamily: opts?.fontFamily ?? 'Inter',
        fontSize: opts?.fontSize ?? 20,
        bold: opts?.bold ?? false,
        italic: opts?.italic ?? false,
        color: opts?.color ?? '#0F172A',
      },
    ],
  };
}

export function createTextElement(
  x: number,
  y: number,
  width: number,
  height: number,
  text = 'Double-click to edit text',
  opts?: {
    fontSize?: number;
    bold?: boolean;
    color?: string;
    align?: TextParagraph['align'];
    placeholderType?: string;
  }
): TextElement {
  return {
    id: makeId('txt'),
    type: 'text',
    name: 'Text Box',
    x,
    y,
    width,
    height,
    rotation: 0,
    opacity: 1,
    placeholderType: opts?.placeholderType,
    paragraphs: [
      createParagraph(text, {
        fontSize: opts?.fontSize ?? 22,
        bold: opts?.bold ?? false,
        color: opts?.color ?? '#0F172A',
        align: opts?.align ?? 'left',
      }),
    ],
    textStyle: createEmptyTextStyle(),
  };
}

export function createShapeElement(
  shapeKind: ShapeKind,
  x: number,
  y: number,
  width = 200,
  height = 120,
  fillColor = '#3B82F6',
  strokeColor = '#1D4ED8'
): ShapeElement {
  const isDiagram =
    shapeKind === 'diagramProcess' || shapeKind === 'diagramCycle' || shapeKind === 'diagramHierarchy';

  return {
    id: makeId('shp'),
    type: 'shape',
    name: `Shape (${shapeKind})`,
    shapeKind,
    x,
    y,
    width: isDiagram ? Math.max(width, 360) : width,
    height: isDiagram ? Math.max(height, 140) : height,
    rotation: 0,
    opacity: 1,
    cornerRadius: shapeKind === 'roundRect' ? 14 : 0,
    fill: {
      type: 'solid',
      color: fillColor,
      opacity: 1,
    },
    stroke: {
      color: strokeColor,
      width: 2,
      opacity: 1,
      dash: 'solid',
    },
    ...(isDiagram
      ? {
          diagramData: {
            kind:
              shapeKind === 'diagramProcess'
                ? 'process'
                : shapeKind === 'diagramCycle'
                ? 'cycle'
                : 'hierarchy',
            nodes: ['Step 1: Research', 'Step 2: Design', 'Step 3: Deliver'],
            accentColor: fillColor,
          },
        }
      : {}),
  };
}

export function createLineConnectorElement(
  kind: 'line' | 'connector',
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  opts?: {
    connectorKind?: 'straight' | 'elbow' | 'curved';
    startArrow?: 'none' | 'arrow' | 'dot';
    endArrow?: 'none' | 'arrow' | 'dot';
    color?: string;
    width?: number;
  }
): LineConnectorElement {
  const minX = Math.min(x1, x2);
  const minY = Math.min(y1, y2);
  const w = Math.max(4, Math.abs(x2 - x1));
  const h = Math.max(4, Math.abs(y2 - y1));
  return {
    id: makeId(kind),
    type: kind,
    name: kind === 'connector' ? 'Connector' : 'Line',
    x: minX,
    y: minY,
    width: w,
    height: h,
    rotation: 0,
    opacity: 1,
    x1,
    y1,
    x2,
    y2,
    connectorKind: opts?.connectorKind ?? 'straight',
    stroke: {
      color: opts?.color ?? '#1E293B',
      width: opts?.width ?? 3,
      opacity: 1,
      dash: 'solid',
    },
    startArrow: opts?.startArrow ?? 'none',
    endArrow: opts?.endArrow ?? 'none',
  };
}

export function createSlideFromLayout(
  layout: SlideLayoutKind,
  index: number,
  slideWidth = DEFAULT_SLIDE_WIDTH,
  slideHeight = DEFAULT_SLIDE_HEIGHT
): SlideModel {
  const elements: SlideElement[] = [];
  const pad = 56;
  const innerW = slideWidth - pad * 2;

  switch (layout) {
    case 'title':
      elements.push(
        createTextElement(pad, slideHeight * 0.28, innerW, 88, 'Presentation Title', {
          fontSize: 42,
          bold: true,
          align: 'center',
          placeholderType: 'ctrTitle',
        }),
        createTextElement(pad + 60, slideHeight * 0.52, innerW - 120, 56, 'Click to add subtitle', {
          fontSize: 22,
          color: '#475569',
          align: 'center',
          placeholderType: 'subTitle',
        })
      );
      break;
    case 'titleAndContent':
      elements.push(
        createTextElement(pad, 36, innerW, 64, 'Slide Title', {
          fontSize: 32,
          bold: true,
          placeholderType: 'title',
        }),
        {
          ...createTextElement(pad, 118, innerW, slideHeight - 166, '', {
            fontSize: 20,
            placeholderType: 'body',
          }),
          paragraphs: [
            createParagraph('Key point one', { fontSize: 22, listType: 'bullet' }),
            createParagraph('Key point two with supporting details', { fontSize: 22, listType: 'bullet' }),
            createParagraph('Key point three', { fontSize: 22, listType: 'bullet' }),
          ],
        }
      );
      break;
    case 'twoContent':
      elements.push(
        createTextElement(pad, 36, innerW, 64, 'Two Column Comparison', {
          fontSize: 32,
          bold: true,
          placeholderType: 'title',
        }),
        createTextElement(pad, 118, (innerW - 24) / 2, slideHeight - 166, 'Left column content', {
          fontSize: 20,
        }),
        createTextElement(pad + (innerW - 24) / 2 + 24, 118, (innerW - 24) / 2, slideHeight - 166, 'Right column content', {
          fontSize: 20,
        })
      );
      break;
    case 'sectionHeader':
      elements.push(
        createTextElement(pad, slideHeight * 0.36, innerW, 74, 'Section Header', {
          fontSize: 38,
          bold: true,
          color: '#1E293B',
          placeholderType: 'title',
        }),
        createTextElement(pad, slideHeight * 0.54, innerW, 48, 'Section overview subtitle', {
          fontSize: 20,
          color: '#64748B',
        })
      );
      break;
    case 'titleOnly':
      elements.push(
        createTextElement(pad, 36, innerW, 64, 'Slide Title', {
          fontSize: 32,
          bold: true,
          placeholderType: 'title',
        })
      );
      break;
    case 'comparison':
      elements.push(
        createTextElement(pad, 36, innerW, 60, 'Comparison', { fontSize: 32, bold: true }),
        createTextElement(pad, 110, (innerW - 24) / 2, 42, 'Option A', { fontSize: 22, bold: true, color: '#2563EB' }),
        createTextElement(pad + (innerW - 24) / 2 + 24, 110, (innerW - 24) / 2, 42, 'Option B', {
          fontSize: 22,
          bold: true,
          color: '#0D9488',
        }),
        createTextElement(pad, 162, (innerW - 24) / 2, slideHeight - 210, 'Details for Option A'),
        createTextElement(pad + (innerW - 24) / 2 + 24, 162, (innerW - 24) / 2, slideHeight - 210, 'Details for Option B')
      );
      break;
    case 'pictureWithCaption':
      elements.push(
        createTextElement(pad, 36, innerW * 0.44, 60, 'Visual Overview', { fontSize: 28, bold: true }),
        createTextElement(pad, 112, innerW * 0.44, slideHeight - 160, 'Add descriptive caption and context here.'),
        createShapeElement('roundRect', pad + innerW * 0.48, 48, innerW * 0.52, slideHeight - 96, '#E2E8F0', '#94A3B8')
      );
      break;
    case 'blank':
    default:
      break;
  }

  return {
    id: makeId('slide'),
    index,
    title: `Slide ${index + 1}`,
    layout,
    hidden: false,
    background: {
      type: 'solid',
      color: '#FFFFFF',
      opacity: 1,
    },
    elements,
    notes: '',
    animationsCount: 0,
    dirty: true,
  };
}

export function createBlankDocument(title = 'Untitled Presentation'): SlideFlowDocument {
  const firstSlide = createSlideFromLayout('title', 0);
  firstSlide.title = 'Title Slide';
  return {
    id: makeId('doc'),
    title,
    sourceFormat: 'new',
    readOnlySource: false,
    hasMacros: false,
    slideWidth: DEFAULT_SLIDE_WIDTH,
    slideHeight: DEFAULT_SLIDE_HEIGHT,
    slides: [firstSlide],
    sections: [],
    assets: {},
    theme: createDefaultTheme(),
    bookmarks: [],
    favorites: [],
    recentSlides: [0],
    warnings: [],
    dirty: false,
    lastModified: Date.now(),
  };
}

export function cloneElementWithNewIds(element: SlideElement, offsetPt = 16): SlideElement {
  const copy = structuredClone(element);
  const assignIds = (el: SlideElement, dx: number, dy: number): SlideElement => {
    el.id = makeId(el.type);
    el.pptxNodeId = undefined;
    el.pptxRawXml = undefined;
    el.x += dx;
    el.y += dy;
    if (el.type === 'line' || el.type === 'connector') {
      el.x1 += dx;
      el.y1 += dy;
      el.x2 += dx;
      el.y2 += dy;
    } else if (el.type === 'group') {
      el.children = el.children.map((c) => assignIds(c, dx, dy));
    } else if (el.type === 'text' || (el.type === 'shape' && el.paragraphs)) {
      if (el.paragraphs) {
        el.paragraphs = el.paragraphs.map((p) => ({
          ...p,
          id: makeId('p'),
          runs: p.runs.map((r) => ({ ...r, id: makeId('r') })),
        }));
      }
    }
    return el;
  };
  return assignIds(copy, offsetPt, offsetPt);
}

export function cloneSlideWithNewIds(slide: SlideModel, newIndex: number): SlideModel {
  const copy = structuredClone(slide);
  copy.id = makeId('slide');
  copy.index = newIndex;
  copy.pptxPartPath = undefined;
  copy.pptxRawSlideXml = undefined;
  copy.pptxNotesPath = undefined;
  copy.dirty = true;
  copy.elements = copy.elements.map((el) => cloneElementWithNewIds(el, 0));
  return copy;
}
