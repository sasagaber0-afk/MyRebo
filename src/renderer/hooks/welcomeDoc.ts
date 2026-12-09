import type { SlideFlowDocument } from '@shared/documentModel';
import {
  createBlankDocument,
  createShapeElement,
  createTextElement,
  makeId,
} from '@engine/document/documentFactory';
import { HistoryManager } from '@engine/editor/historyManager';
import { addSlideAt } from '@engine/editor/slideOperations';

export interface OpenDocSession {
  doc: SlideFlowDocument;
  history: HistoryManager;
  activeSlideIndex: number;
  selectedSlideIds: string[];
  selectedElementIds: string[];
}

export function createWelcomeShowcaseDoc(): SlideFlowDocument {
  const doc = createBlankDocument('SlideFlow Studio Showcase');
  const s1 = doc.slides[0];
  s1.title = 'Welcome to SlideFlow Studio';
  s1.background = {
    type: 'gradient',
    color: '#0F172A',
    gradientAngle: 135,
    gradientStops: [
      { offset: 0, color: '#0F172A' },
      { offset: 1, color: '#1E3A8A' },
    ],
    opacity: 1,
  };
  s1.elements = [
    createTextElement(64, 130, 832, 86, 'SlideFlow Studio', {
      fontSize: 50,
      bold: true,
      color: '#FFFFFF',
      align: 'center',
      placeholderType: 'ctrTitle',
    }),
    createTextElement(
      110,
      236,
      740,
      74,
      'Professional PowerPoint Reader, 10%–3600% Vector Zoom, Smart Board, Multi-Display Presenter & Lightweight Editor',
      {
        fontSize: 20,
        color: '#BFDBFE',
        align: 'center',
        placeholderType: 'subTitle',
      }
    ),
    createShapeElement('roundRect', 320, 344, 320, 56, '#3B82F6', '#60A5FA'),
  ];
  const badgeShape = s1.elements[2];
  if (badgeShape.type === 'shape') {
    badgeShape.paragraphs = [
      {
        id: makeId('p'),
        align: 'center',
        listType: 'none',
        level: 0,
        lineSpacing: 1.2,
        spaceBefore: 0,
        spaceAfter: 0,
        runs: [
          {
            id: makeId('r'),
            text: 'Scroll / Pinch up to 3600% · Switch Modes Above',
            fontFamily: 'Inter',
            fontSize: 13,
            bold: true,
            color: '#FFFFFF',
          },
        ],
      },
    ];
  }
  s1.notes =
    'Welcome to SlideFlow Studio!\n\nTry zooming up to 3600% with the mouse wheel or trackpad pinch, or switch to Edit Mode, Smart Board Mode, or Presenter Mode.';

  const add2 = addSlideAt(doc, 'titleAndContent', 1);
  const s2 = add2.doc.slides[1];
  s2.title = 'Vector Precision & Architecture';
  s2.elements = [
    createTextElement(56, 36, 848, 56, 'Architecture & Vector Zoom Pipeline', {
      fontSize: 30,
      bold: true,
      placeholderType: 'title',
    }),
    createShapeElement('diagramProcess', 56, 120, 848, 160, '#2563EB', '#1D4ED8'),
    {
      id: makeId('cht'),
      type: 'chart',
      name: 'Zoom Clarity Benchmark',
      x: 56,
      y: 300,
      width: 480,
      height: 200,
      rotation: 0,
      opacity: 1,
      chartKind: 'column',
      title: 'Frame Time (ms) Across Zoom Levels',
      categories: ['10%', '100%', '800%', '2400%', '3600%'],
      series: [
        { name: 'Vector Viewport Engine', color: '#3B82F6', values: [2.1, 2.8, 3.0, 2.6, 2.4] },
      ],
    },
    createTextElement(560, 304, 344, 196, '• Viewport-clipped vector rendering\n• Image pyramid mipmap caching\n• Independent Audience Display\n• Non-destructive PPTX round-trip\n• Full Undo / Redo history', {
      fontSize: 16,
      color: '#1E293B',
    }),
  ];
  s2.notes = 'Slide 2 demonstrates vector diagrams, charts, and viewport-culled rendering.';
  add2.doc.dirty = false;
  return add2.doc;
}
