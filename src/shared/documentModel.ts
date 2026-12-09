import type { RoiStatsSummary } from './clinicalTools';
import type { DicomSeriesSummary, DicomSliceMeta } from './dicomModel';

export type SourceFormat = 'pptx' | 'pptm' | 'ppsx' | 'ppt' | 'pdf' | 'media' | 'dicom' | 'new';

export type SlideLayoutKind =
  | 'title'
  | 'titleAndContent'
  | 'sectionHeader'
  | 'twoContent'
  | 'comparison'
  | 'titleOnly'
  | 'blank'
  | 'pictureWithCaption';

export interface GradientStop {
  offset: number; // 0..1
  color: string;
}

export interface FillStyle {
  type: 'none' | 'solid' | 'gradient';
  color?: string;
  opacity?: number; // 0..1
  gradientAngle?: number; // degrees
  gradientStops?: GradientStop[];
}

export interface StrokeStyle {
  color: string;
  width: number; // pt
  opacity?: number; // 0..1
  dash?: 'solid' | 'dashed' | 'dotted';
}

export interface SlideBackground {
  type: 'solid' | 'gradient' | 'image';
  color: string;
  gradientAngle?: number;
  gradientStops?: GradientStop[];
  imageAssetId?: string;
  opacity?: number;
}

export interface HyperlinkRef {
  type: 'url' | 'slide';
  target: string; // URL or slide index/id
  tooltip?: string;
}

export interface TextRun {
  id: string;
  text: string;
  fontFamily: string;
  fontSize: number; // pt
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strikethrough?: boolean;
  color: string;
  highlightColor?: string;
  hyperlink?: HyperlinkRef;
}

export interface TextParagraph {
  id: string;
  runs: TextRun[];
  align: 'left' | 'center' | 'right' | 'justify';
  listType: 'none' | 'bullet' | 'number';
  bulletChar?: string;
  level: number;
  lineSpacing: number; // multiplier (e.g. 1.2)
  exactLineSpacingPt?: number; // fixed leading in pt when OOXML uses a:spcPts
  spaceBefore: number; // pt
  spaceAfter: number; // pt
  marginLeftPt?: number; // OOXML pPr/@marL in pt
  indentPt?: number; // OOXML pPr/@indent in pt (hanging indent if negative)
  rtl?: boolean;
}

export interface TextBoxStyle {
  verticalAlign: 'top' | 'middle' | 'bottom';
  paddingTop: number;
  paddingRight: number;
  paddingBottom: number;
  paddingLeft: number;
  wrap: boolean;
  direction?: 'ltr' | 'rtl';
  autoFit?: 'none' | 'normal' | 'shape';
  fontScale?: number; // 0.1 .. 1.0 from OOXML a:normAutofit/@fontScale
  lnSpcReduction?: number; // 0 .. 0.5 fraction from OOXML a:normAutofit/@lnSpcReduction
}

export interface BaseElement {
  id: string;
  name?: string;
  x: number; // pt
  y: number; // pt
  width: number; // pt
  height: number; // pt
  rotation: number; // degrees clockwise
  opacity: number; // 0..1
  locked?: boolean;
  hidden?: boolean;
  pptxNodeId?: string;
  pptxRawXml?: string;
  protectedUnsupported?: boolean;
}

export interface TextElement extends BaseElement {
  type: 'text';
  paragraphs: TextParagraph[];
  textStyle: TextBoxStyle;
  fill?: FillStyle;
  stroke?: StrokeStyle;
  placeholderType?: string;
}

export type ShapeKind =
  | 'rect'
  | 'roundRect'
  | 'circle'
  | 'ellipse'
  | 'triangle'
  | 'diamond'
  | 'pentagon'
  | 'hexagon'
  | 'star5'
  | 'rightArrow'
  | 'leftArrow'
  | 'upArrow'
  | 'downArrow'
  | 'doubleArrow'
  | 'callout'
  | 'cloud'
  | 'freeform'
  | 'diagramProcess'
  | 'diagramCycle'
  | 'diagramHierarchy';

export interface DiagramData {
  kind: 'process' | 'cycle' | 'hierarchy';
  nodes: string[];
  accentColor: string;
}

export interface ShapeElement extends BaseElement {
  type: 'shape';
  shapeKind: ShapeKind;
  cornerRadius?: number;
  fill: FillStyle;
  stroke: StrokeStyle;
  paragraphs?: TextParagraph[];
  textStyle?: TextBoxStyle;
  customPoints?: Array<{ x: number; y: number }>; // normalized 0..1 inside width/height
  closed?: boolean;
  diagramData?: DiagramData;
}

export interface LineConnectorElement extends BaseElement {
  type: 'line' | 'connector';
  // Relative endpoints inside bounding box or direct slide coordinates normalized on serialize
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  connectorKind: 'straight' | 'elbow' | 'curved';
  stroke: StrokeStyle;
  startArrow: 'none' | 'arrow' | 'dot';
  endArrow: 'none' | 'arrow' | 'dot';
  startElementId?: string;
  endElementId?: string;
}

export interface ImageCrop {
  top: number; // 0..0.45 fraction
  right: number;
  bottom: number;
  left: number;
}

export interface ImageElement extends BaseElement {
  type: 'image';
  assetId: string;
  mimeType: string;
  naturalWidth: number;
  naturalHeight: number;
  crop: ImageCrop;
  flipH: boolean;
  flipV: boolean;
  lockAspectRatio: boolean;
  stroke?: StrokeStyle;
  altText?: string;
}

export interface TableCell {
  id: string;
  text: string;
  fillColor?: string;
  textColor?: string;
  bold?: boolean;
  align?: 'left' | 'center' | 'right';
  fontSize?: number;
  colSpan?: number;
  rowSpan?: number;
  hMerge?: boolean;
  vMerge?: boolean;
}

export interface TableElement extends BaseElement {
  type: 'table';
  rows: TableCell[][];
  colWidths: number[]; // fractions summing to 1
  rowHeights: number[]; // fractions summing to 1
  borderColor: string;
  borderWidth: number;
}

export interface ChartSeries {
  name: string;
  color: string;
  values: number[];
}

export interface ChartElement extends BaseElement {
  type: 'chart';
  chartKind: 'bar' | 'column' | 'line' | 'pie' | 'doughnut' | 'area' | 'scatter';
  title?: string;
  categories: string[];
  series: ChartSeries[];
  pptxChartPath?: string;
}

export interface SmartArtNode {
  id: string;
  text: string;
  level: number;
  color?: string;
}

export interface SmartArtElement extends BaseElement {
  type: 'smartart';
  layoutName: string;
  nodes: SmartArtNode[];
  pptxDiagramPath?: string;
}

export interface GroupElement extends BaseElement {
  type: 'group';
  children: SlideElement[];
}

export interface MediaElement extends BaseElement {
  type: 'media';
  mediaKind: 'video' | 'audio';
  assetId?: string;
  mediaAssetId?: string;
  mimeType?: string;
  loop?: boolean;
  muted?: boolean;
  autoplay?: boolean;
  label: string;
}

export interface UnsupportedElement extends BaseElement {
  type: 'unsupported';
  label: string;
  reason: string;
}

export type SlideElement =
  | TextElement
  | ShapeElement
  | LineConnectorElement
  | ImageElement
  | TableElement
  | ChartElement
  | SmartArtElement
  | GroupElement
  | MediaElement
  | UnsupportedElement;

export interface SlideTransition {
  type: string;
  durationMs: number;
  rawXml?: string;
}

export interface PptxRelEntry {
  id: string;
  type: string;
  target: string;
  targetMode?: string;
}

export interface SlideModel {
  id: string;
  index: number;
  title: string;
  layout: SlideLayoutKind;
  hidden: boolean;
  sectionId?: string;
  background: SlideBackground;
  elements: SlideElement[];
  notes: string;
  transition?: SlideTransition;
  animationsCount: number;
  animationsRawXml?: string;
  pptxPartPath?: string;
  pptxLayoutPath?: string;
  pptxRawSlideXml?: string;
  pptxNotesPath?: string;
  pptxRels?: Record<string, string>;
  pptxRelEntries?: PptxRelEntry[];
  pdfPageIndex?: number;
  pdfHasSelectableText?: boolean;
  dicomMeta?: DicomSliceMeta;
  dirty?: boolean;
}

export interface SlideSection {
  id: string;
  name: string;
  collapsed?: boolean;
}

export interface MediaAsset {
  id: string;
  fileName: string;
  mimeType: string;
  dataBase64: string;
  width?: number;
  height?: number;
}

export interface CompatibilityWarning {
  code: string;
  severity: 'info' | 'warning';
  slideIndex?: number;
  message: string;
}

export interface PresentationTheme {
  name: string;
  colors: {
    dk1: string;
    lt1: string;
    dk2: string;
    lt2: string;
    accent1: string;
    accent2: string;
    accent3: string;
    accent4: string;
    accent5: string;
    accent6: string;
  };
  majorFont: string;
  minorFont: string;
}

export interface SlideFlowDocument {
  id: string;
  title: string;
  filePath?: string;
  fileToken?: string;
  sourceFormat: SourceFormat;
  readOnlySource: boolean;
  hasMacros: boolean;
  slideWidth: number; // pt (default 960 for 16:9)
  slideHeight: number; // pt (default 540 for 16:9)
  slides: SlideModel[];
  sections: SlideSection[];
  assets: Record<string, MediaAsset>;
  theme: PresentationTheme;
  bookmarks: string[];
  favorites: string[];
  recentSlides: number[];
  warnings: CompatibilityWarning[];
  dicomSeries?: DicomSeriesSummary[];
  originalPptxBase64?: string;
  dirty: boolean;
  lastModified: number;
}

// Annotation model (kept separate from SlideFlowDocument for non-destructive live presenting)
export type AnnotationTool =
  | 'none'
  | 'pan'
  | 'select'
  | 'laser'
  | 'spotlight'
  | 'magnifier'
  | 'focusCircle'
  | 'focusRect'
  | 'focusFreehand'
  | 'ruler'
  | 'angle'
  | 'cobbAngle'
  | 'roiEllipse'
  | 'roiPolygon'
  | 'pin'
  | 'arrow'
  | 'pen'
  | 'highlighter'
  | 'line'
  | 'rect'
  | 'circle'
  | 'text'
  | 'eraser';

export type AnnotationLayerId =
  | 'anatomy'
  | 'pathology'
  | 'teaching-notes'
  | 'quiz-answers'
  | 'live-ink';

export interface AnnotationLayerState {
  id: AnnotationLayerId;
  name: string;
  color: string;
  visible: boolean;
  locked: boolean;
}

export const DEFAULT_ANNOTATION_LAYER_ID: AnnotationLayerId = 'live-ink';

export function createDefaultAnnotationLayers(): AnnotationLayerState[] {
  return [
    { id: 'anatomy', name: 'Anatomy', color: '#38BDF8', visible: true, locked: false },
    { id: 'pathology', name: 'Pathology', color: '#EF4444', visible: true, locked: false },
    { id: 'teaching-notes', name: 'Teaching Notes', color: '#F59E0B', visible: true, locked: false },
    { id: 'quiz-answers', name: 'Quiz Answers', color: '#10B981', visible: true, locked: false },
    { id: 'live-ink', name: 'Live Ink', color: '#A855F7', visible: true, locked: false },
  ];
}

export interface AnnotationPoint {
  x: number; // canonical slide pt
  y: number; // canonical slide pt
  pressure?: number; // 0..1
}

export interface AnnotationItem {
  id: string;
  slideId: string;
  layerId?: AnnotationLayerId;
  author?: 'operator' | 'board' | 'imported';
  kind:
    | 'pen'
    | 'highlighter'
    | 'line'
    | 'arrow'
    | 'rect'
    | 'circle'
    | 'text'
    | 'focusCircle'
    | 'focusRect'
    | 'focusFreehand'
    | 'ruler'
    | 'angle'
    | 'cobbAngle'
    | 'roiEllipse'
    | 'roiPolygon'
    | 'pin';
  color: string;
  thickness: number; // pt
  opacity: number; // 0..1
  dimOpacity?: number; // 0..0.95 for focus masks
  borderOpacity?: number; // 0..1 for focus shape perimeter
  dashed?: boolean; // dashed outline for focus cutouts
  mmPerPt?: number; // calibrated radiology ruler factor
  roiStats?: RoiStatsSummary;
  pinNumber?: number; // numbered anatomical pin (1, 2, 3...)
  revealed?: boolean; // quiz pin label reveal toggle
  temporary: boolean;
  points: AnnotationPoint[];
  text?: string;
  createdAt: number;
}

export function resolveAnnotationLayerId(
  item: Pick<AnnotationItem, 'layerId' | 'kind'>
): AnnotationLayerId {
  if (item.layerId) return item.layerId;
  return item.kind === 'pin' ? 'quiz-answers' : DEFAULT_ANNOTATION_LAYER_ID;
}

export type AppMode = 'reading' | 'presenter' | 'smartboard' | 'edit';

export const EMU_PER_POINT = 12700;
export const DEFAULT_SLIDE_WIDTH = 960; // 13.333 in * 72 pt/in
export const DEFAULT_SLIDE_HEIGHT = 540; // 7.5 in * 72 pt/in

export function emuToPt(emu: number): number {
  return emu / EMU_PER_POINT;
}

export function ptToEmu(pt: number): number {
  return Math.round(pt * EMU_PER_POINT);
}

export function createDefaultTheme(): PresentationTheme {
  return {
    name: 'SlideFlow Studio Default',
    colors: {
      dk1: '#0F172A',
      lt1: '#FFFFFF',
      dk2: '#1E293B',
      lt2: '#F1F5F9',
      accent1: '#3B82F6',
      accent2: '#06B6D4',
      accent3: '#10B981',
      accent4: '#F59E0B',
      accent5: '#8B5CF6',
      accent6: '#EC4899',
    },
    majorFont: 'Inter',
    minorFont: 'Inter',
  };
}

export function createEmptyTextStyle(): TextBoxStyle {
  return {
    verticalAlign: 'top',
    paddingTop: 6,
    paddingRight: 8,
    paddingBottom: 6,
    paddingLeft: 8,
    wrap: true,
    direction: 'ltr',
  };
}
