import {
  sanitizeTeachingCase,
  type RoiStatsSummary,
  type TeachingCaseData,
} from './clinicalTools';
import {
  DEFAULT_ANNOTATION_LAYER_ID,
  createDefaultAnnotationLayers,
  resolveAnnotationLayerId,
  type AnnotationItem,
  type AnnotationLayerId,
  type AnnotationLayerState,
  type SlideFlowDocument,
} from './documentModel';
import {
  DEFAULT_RADIOLOGY_FILTER,
  type CameraBookmark,
  type NormalizedAudienceViewport,
  type RadiologyFilter,
  type SplitCompareState,
  type WhiteboardState,
} from './ipc';
import {
  buildPaneAnnotationScopeKey,
  parsePaneAnnotationScopeKey,
  sanitizeMultiPaneWorkspaceState,
  type MultiPaneWorkspaceState,
} from './multiPane';

export const TEACHING_SESSION_SCHEMA_VERSION = 2;

export interface TeachingSessionDocumentLink {
  docId: string;
  title: string;
  sourceFormat: SlideFlowDocument['sourceFormat'];
  fileName?: string;
  slideCount: number;
  slideIds: string[];
}

export interface TeachingSessionV1 {
  schemaVersion: typeof TEACHING_SESSION_SCHEMA_VERSION;
  kind: 'slideflow-teaching-session';
  savedAt: number;
  document: TeachingSessionDocumentLink;
  activeSlideIndex: number;
  bookmarks: string[];
  cameraBookmarks: Record<string, CameraBookmark[]>;
  mmPerPt: number | null;
  calibrationsBySlide?: Record<string, number>;
  teachingCase?: TeachingCaseData;
  radiologyFilter: RadiologyFilter;
  splitCompare: SplitCompareState;
  multiPane?: MultiPaneWorkspaceState;
  whiteboard: WhiteboardState;
  annotationsVisible: boolean;
  activeLayerId: AnnotationLayerId;
  layers: AnnotationLayerState[];
  annotationsBySlide: Record<string, AnnotationItem[]>;
  paneAnnotationsByScope?: Record<string, AnnotationItem[]>;
}

export type TeachingSessionV2 = TeachingSessionV1;

export interface SerializeTeachingSessionInput {
  doc: Pick<SlideFlowDocument, 'id' | 'title' | 'sourceFormat' | 'filePath' | 'slides' | 'bookmarks'>;
  activeSlideIndex: number;
  cameraBookmarks?: Record<string, CameraBookmark[]>;
  mmPerPt?: number | null;
  calibrationsBySlide?: Record<string, number>;
  teachingCase?: TeachingCaseData;
  radiologyFilter?: RadiologyFilter;
  splitCompare?: SplitCompareState;
  multiPane?: MultiPaneWorkspaceState;
  whiteboard?: WhiteboardState;
  annotationsVisible?: boolean;
  activeLayerId?: AnnotationLayerId;
  layers?: AnnotationLayerState[];
  annotationsBySlide: Record<string, AnnotationItem[]>;
  paneAnnotationsByScope?: Record<string, AnnotationItem[]>;
  savedAt?: number;
}

export interface TeachingSessionMigrationResult {
  session: TeachingSessionV1;
  migratedFromVersion: number;
  warnings: string[];
}

export interface RemappedTeachingSessionData {
  annotationsBySlide: Record<string, AnnotationItem[]>;
  paneAnnotationsByScope?: Record<string, AnnotationItem[]>;
  bookmarks: string[];
  cameraBookmarks: Record<string, CameraBookmark[]>;
  calibrationsBySlide: Record<string, number>;
  activeSlideIndex: number;
  remappedSlides: number;
  unmatchedSlideIds: string[];
}

const VALID_LAYER_IDS = new Set<AnnotationLayerId>([
  'anatomy',
  'pathology',
  'teaching-notes',
  'quiz-answers',
  'live-ink',
]);

const VALID_TOOLS_KINDS = new Set<AnnotationItem['kind']>([
  'pen',
  'highlighter',
  'line',
  'arrow',
  'rect',
  'circle',
  'text',
  'focusCircle',
  'focusRect',
  'focusFreehand',
  'ruler',
  'angle',
  'cobbAngle',
  'roiEllipse',
  'roiPolygon',
  'pin',
]);

function clampNumber(value: unknown, min: number, max: number, fallback: number): { value: number; clamped: boolean } {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return { value: fallback, clamped: value !== undefined };
  }
  const c = Math.max(min, Math.min(max, value));
  return { value: c, clamped: c !== value };
}

export function sanitizeRadiologyFilter(
  filter: unknown,
  warnings?: string[]
): RadiologyFilter {
  const f = (filter && typeof filter === 'object' ? filter : {}) as Partial<RadiologyFilter>;
  const b = clampNumber(f.brightness, 0.3, 2.5, DEFAULT_RADIOLOGY_FILTER.brightness);
  const c = clampNumber(f.contrast, 0.3, 3.0, DEFAULT_RADIOLOGY_FILTER.contrast);
  if (warnings && b.clamped) {
    warnings.push(`Clamped radiologyFilter.brightness to ${b.value}.`);
  }
  if (warnings && c.clamped) {
    warnings.push(`Clamped radiologyFilter.contrast to ${c.value}.`);
  }
  return {
    brightness: b.value,
    contrast: c.value,
    invert: Boolean(f.invert),
    grayscale: Boolean(f.grayscale),
  };
}

function sanitizeAnnotationLayers(layers: unknown, warnings?: string[]): AnnotationLayerState[] {
  const defaults = createDefaultAnnotationLayers();
  if (!Array.isArray(layers)) {
    if (layers !== undefined && warnings) {
      warnings.push('Replaced invalid annotation layers with default 5 medical layers.');
    }
    return defaults;
  }
  const byId = new Map<AnnotationLayerId, Partial<AnnotationLayerState>>();
  for (const entry of layers) {
    if (!entry || typeof entry !== 'object') continue;
    const raw = entry as Partial<AnnotationLayerState>;
    if (raw.id && VALID_LAYER_IDS.has(raw.id)) {
      byId.set(raw.id, raw);
    }
  }
  return defaults.map((def) => {
    const found = byId.get(def.id);
    if (!found) return def;
    return {
      ...def,
      color: typeof found.color === 'string' && found.color.trim() ? found.color.trim().slice(0, 32) : def.color,
      visible: typeof found.visible === 'boolean' ? found.visible : def.visible,
      locked: typeof found.locked === 'boolean' ? found.locked : def.locked,
    };
  });
}

function sanitizeNormalizedViewport(raw: unknown): NormalizedAudienceViewport | null {
  if (!raw || typeof raw !== 'object') return null;
  const v = raw as Partial<NormalizedAudienceViewport>;
  if (
    typeof v.centerSlideX !== 'number' ||
    !Number.isFinite(v.centerSlideX) ||
    typeof v.centerSlideY !== 'number' ||
    !Number.isFinite(v.centerSlideY) ||
    typeof v.relativeZoom !== 'number' ||
    !Number.isFinite(v.relativeZoom)
  ) {
    return null;
  }
  return {
    centerSlideX: v.centerSlideX,
    centerSlideY: v.centerSlideY,
    relativeZoom: Math.max(0.05, Math.min(40, v.relativeZoom)),
  };
}

function sanitizeCameraBookmarks(
  raw: unknown,
  warnings?: string[]
): Record<string, CameraBookmark[]> {
  const out: Record<string, CameraBookmark[]> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [slideId, list] of Object.entries(raw as Record<string, unknown>)) {
    if (!slideId || !Array.isArray(list)) continue;
    const cleaned: CameraBookmark[] = [];
    const seenSlots = new Set<number>();
    for (const entry of list) {
      if (!entry || typeof entry !== 'object') continue;
      const bm = entry as Partial<CameraBookmark>;
      if (bm.slot !== 1 && bm.slot !== 2 && bm.slot !== 3 && bm.slot !== 4) {
        warnings?.push(`Skipped camera bookmark with invalid slot on slide "${slideId}".`);
        continue;
      }
      if (seenSlots.has(bm.slot)) continue;
      const vp = sanitizeNormalizedViewport(bm.viewport);
      if (!vp) continue;
      seenSlots.add(bm.slot);
      cleaned.push({
        slot: bm.slot,
        label: typeof bm.label === 'string' && bm.label.trim() ? bm.label.trim().slice(0, 64) : `Cam ${bm.slot}`,
        viewport: vp,
        ...(bm.filter ? { filter: sanitizeRadiologyFilter(bm.filter) } : {}),
      });
    }
    if (cleaned.length > 0) {
      out[slideId] = cleaned;
    }
  }
  return out;
}

function sanitizePersistentAnnotations(
  raw: unknown,
  warnings?: string[]
): Record<string, AnnotationItem[]> {
  const out: Record<string, AnnotationItem[]> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  let strippedTemporary = 0;

  for (const [slideId, list] of Object.entries(raw as Record<string, unknown>)) {
    if (!slideId || !Array.isArray(list)) continue;
    const cleaned: AnnotationItem[] = [];
    for (const item of list) {
      if (!item || typeof item !== 'object') continue;
      const ann = item as Partial<AnnotationItem>;
      if (ann.temporary) {
        strippedTemporary += 1;
        continue;
      }
      if (!ann.kind || !VALID_TOOLS_KINDS.has(ann.kind)) continue;
      if (!Array.isArray(ann.points) || ann.points.length === 0) continue;
      const validPoints = ann.points.filter(
        (p): p is AnnotationItem['points'][number] =>
          Boolean(p) &&
          typeof p.x === 'number' &&
          Number.isFinite(p.x) &&
          typeof p.y === 'number' &&
          Number.isFinite(p.y)
      );
      if (validPoints.length === 0) continue;

      const resolvedLayer =
        ann.layerId && VALID_LAYER_IDS.has(ann.layerId)
          ? ann.layerId
          : resolveAnnotationLayerId({ layerId: undefined, kind: ann.kind });

      cleaned.push({
        id: typeof ann.id === 'string' && ann.id ? ann.id : `ann_${slideId}_${cleaned.length + 1}`,
        slideId,
        layerId: resolvedLayer,
        author:
          ann.author === 'operator' || ann.author === 'board' || ann.author === 'imported'
            ? ann.author
            : 'operator',
        kind: ann.kind,
        color: typeof ann.color === 'string' && ann.color ? ann.color : '#EF4444',
        thickness:
          typeof ann.thickness === 'number' && Number.isFinite(ann.thickness) && ann.thickness > 0
            ? ann.thickness
            : 3.5,
        opacity: clampNumber(ann.opacity, 0.05, 1, 0.92).value,
        ...(typeof ann.dimOpacity === 'number' && Number.isFinite(ann.dimOpacity)
          ? { dimOpacity: clampNumber(ann.dimOpacity, 0, 0.95, 0.56).value }
          : {}),
        ...(typeof ann.borderOpacity === 'number' && Number.isFinite(ann.borderOpacity)
          ? { borderOpacity: clampNumber(ann.borderOpacity, 0, 1, 0.65).value }
          : {}),
        ...(typeof ann.dashed === 'boolean' ? { dashed: ann.dashed } : {}),
        ...(typeof ann.mmPerPt === 'number' && Number.isFinite(ann.mmPerPt) && ann.mmPerPt > 0
          ? { mmPerPt: ann.mmPerPt }
          : {}),
        ...(ann.roiStats && typeof ann.roiStats === 'object' && typeof ann.roiStats.areaPt2 === 'number'
          ? { roiStats: sanitizeRoiStats(ann.roiStats) }
          : {}),
        ...(typeof ann.pinNumber === 'number' && Number.isFinite(ann.pinNumber)
          ? { pinNumber: Math.max(1, Math.round(ann.pinNumber)) }
          : {}),
        ...(typeof ann.revealed === 'boolean' ? { revealed: ann.revealed } : {}),
        temporary: false,
        points: validPoints.map((p) =>
          typeof p.pressure === 'number' && Number.isFinite(p.pressure)
            ? { x: p.x, y: p.y, pressure: clampNumber(p.pressure, 0, 1, 0.5).value }
            : { x: p.x, y: p.y }
        ),
        ...(typeof ann.text === 'string' ? { text: ann.text } : {}),
        createdAt:
          typeof ann.createdAt === 'number' && Number.isFinite(ann.createdAt) ? ann.createdAt : Date.now(),
      });
    }
    if (cleaned.length > 0) {
      out[slideId] = cleaned;
    }
  }

  if (strippedTemporary > 0 && warnings) {
    warnings.push(`Excluded ${strippedTemporary} transient annotation(s) from persistent session.`);
  }
  return out;
}

export function buildTeachingSessionObject(input: SerializeTeachingSessionInput): TeachingSessionV1 {
  const slideCount = Math.max(0, input.doc.slides.length);
  const clampedActiveIndex =
    slideCount > 0 ? Math.max(0, Math.min(slideCount - 1, Math.round(input.activeSlideIndex))) : 0;
  const activeLayerId =
    input.activeLayerId && VALID_LAYER_IDS.has(input.activeLayerId)
      ? input.activeLayerId
      : DEFAULT_ANNOTATION_LAYER_ID;

  const baseFileName = input.doc.filePath ? input.doc.filePath.split(/[\\/]/).pop() : undefined;
  const mmPerPt =
    typeof input.mmPerPt === 'number' && Number.isFinite(input.mmPerPt) && input.mmPerPt > 0
      ? input.mmPerPt
      : null;

  const sc = input.splitCompare ?? { active: false, compareSlideIndex: 0, linkZoomPan: true };
  const wb = input.whiteboard ?? { active: false, theme: 'dark' as const, showGrid: true };
  const plainAnnotations: Record<string, AnnotationItem[]> = {};
  const rawPaneAnnotations: Record<string, AnnotationItem[]> = {
    ...(input.paneAnnotationsByScope ?? {}),
  };
  for (const [k, v] of Object.entries(input.annotationsBySlide)) {
    if (k.startsWith('pane::')) {
      if (!rawPaneAnnotations[k]) rawPaneAnnotations[k] = v;
    } else {
      plainAnnotations[k] = v;
    }
  }
  const cleanMultiPane = input.multiPane ? sanitizeMultiPaneWorkspaceState(input.multiPane) : null;
  const cleanPaneAnnotations = sanitizePersistentAnnotations(rawPaneAnnotations);

  return {
    schemaVersion: TEACHING_SESSION_SCHEMA_VERSION,
    kind: 'slideflow-teaching-session',
    savedAt: typeof input.savedAt === 'number' && Number.isFinite(input.savedAt) ? input.savedAt : Date.now(),
    document: {
      docId: input.doc.id,
      title: input.doc.title,
      sourceFormat: input.doc.sourceFormat,
      ...(baseFileName ? { fileName: baseFileName } : {}),
      slideCount,
      slideIds: input.doc.slides.map((s) => s.id),
    },
    activeSlideIndex: clampedActiveIndex,
    bookmarks: Array.isArray(input.doc.bookmarks) ? [...new Set(input.doc.bookmarks)] : [],
    cameraBookmarks: sanitizeCameraBookmarks(input.cameraBookmarks),
    mmPerPt,
    ...(input.calibrationsBySlide && Object.keys(input.calibrationsBySlide).length > 0
      ? { calibrationsBySlide: sanitizeCalibrationsBySlide(input.calibrationsBySlide) }
      : {}),
    ...(input.teachingCase ? { teachingCase: sanitizeTeachingCase(input.teachingCase) } : {}),
    radiologyFilter: sanitizeRadiologyFilter(input.radiologyFilter),
    splitCompare: {
      active: Boolean(sc.active),
      compareSlideIndex:
        slideCount > 0
          ? Math.max(0, Math.min(slideCount - 1, Math.round(sc.compareSlideIndex ?? 0)))
          : 0,
      linkZoomPan: Boolean(sc.linkZoomPan),
    },
    ...(cleanMultiPane ? { multiPane: cleanMultiPane } : {}),
    whiteboard: {
      active: Boolean(wb.active),
      theme: wb.theme === 'light' ? 'light' : 'dark',
      showGrid: wb.showGrid !== false,
    },
    annotationsVisible: input.annotationsVisible !== false,
    activeLayerId,
    layers: sanitizeAnnotationLayers(input.layers),
    annotationsBySlide: sanitizePersistentAnnotations(plainAnnotations),
    ...(Object.keys(cleanPaneAnnotations).length > 0
      ? { paneAnnotationsByScope: cleanPaneAnnotations }
      : {}),
  };
}

export function serializeTeachingSession(input: SerializeTeachingSessionInput): string {
  return JSON.stringify(buildTeachingSessionObject(input), null, 2);
}

export function migrateTeachingSession(raw: unknown): TeachingSessionMigrationResult {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Invalid teaching session: expected a JSON object.');
  }
  const obj = raw as Record<string, unknown>;
  const warnings: string[] = [];

  let migratedFromVersion = 0;
  if (obj.schemaVersion !== undefined) {
    if (
      typeof obj.schemaVersion !== 'number' ||
      !Number.isInteger(obj.schemaVersion) ||
      obj.schemaVersion < 0
    ) {
      throw new Error('Invalid teaching session schemaVersion.');
    }
    if (obj.schemaVersion > TEACHING_SESSION_SCHEMA_VERSION) {
      throw new Error(
        `Unsupported teaching session schemaVersion ${obj.schemaVersion} (max supported: ${TEACHING_SESSION_SCHEMA_VERSION}).`
      );
    }
    migratedFromVersion = obj.schemaVersion;
  } else {
    warnings.push('Migrated unversioned legacy teaching session (v0) to schema v1.');
  }

  if (obj.kind !== undefined && obj.kind !== 'slideflow-teaching-session') {
    throw new Error(`Unsupported teaching session kind: ${String(obj.kind)}`);
  }

  const rawDoc = (obj.document && typeof obj.document === 'object' ? obj.document : {}) as Partial<TeachingSessionDocumentLink>;
  const rawAnnotations =
    obj.annotationsBySlide !== undefined ? obj.annotationsBySlide : obj.annotations;
  const annotationsBySlide = sanitizePersistentAnnotations(rawAnnotations, warnings);

  const slideIds = Array.isArray(rawDoc.slideIds)
    ? rawDoc.slideIds.filter((s): s is string => typeof s === 'string' && s.length > 0)
    : Object.keys(annotationsBySlide).filter((id) => id !== '__whiteboard__');

  const sourceFormatRaw = rawDoc.sourceFormat;
  const sourceFormat: SlideFlowDocument['sourceFormat'] =
    sourceFormatRaw === 'pptx' ||
    sourceFormatRaw === 'pptm' ||
    sourceFormatRaw === 'ppsx' ||
    sourceFormatRaw === 'ppt' ||
    sourceFormatRaw === 'pdf' ||
    sourceFormatRaw === 'media' ||
    sourceFormatRaw === 'dicom' ||
    sourceFormatRaw === 'new'
      ? sourceFormatRaw
      : 'pptx';

  const slideCount =
    typeof rawDoc.slideCount === 'number' && Number.isInteger(rawDoc.slideCount) && rawDoc.slideCount >= 0
      ? rawDoc.slideCount
      : slideIds.length;

  let mmPerPt: number | null = null;
  if (obj.mmPerPt !== undefined && obj.mmPerPt !== null) {
    if (typeof obj.mmPerPt === 'number' && Number.isFinite(obj.mmPerPt) && obj.mmPerPt > 0) {
      mmPerPt = obj.mmPerPt;
    } else {
      warnings.push('Ignored non-positive or invalid mmPerPt calibration value.');
    }
  }

  const maxIdx = Math.max(0, slideCount - 1);
  const activeSlideIndex =
    typeof obj.activeSlideIndex === 'number' && Number.isFinite(obj.activeSlideIndex)
      ? Math.max(0, Math.min(maxIdx, Math.round(obj.activeSlideIndex)))
      : 0;

  const rawSc = (obj.splitCompare && typeof obj.splitCompare === 'object'
    ? obj.splitCompare
    : {}) as Partial<SplitCompareState>;
  const rawWb = (obj.whiteboard && typeof obj.whiteboard === 'object'
    ? obj.whiteboard
    : {}) as Partial<WhiteboardState>;

  const activeLayerId: AnnotationLayerId =
    typeof obj.activeLayerId === 'string' && VALID_LAYER_IDS.has(obj.activeLayerId as AnnotationLayerId)
      ? (obj.activeLayerId as AnnotationLayerId)
      : DEFAULT_ANNOTATION_LAYER_ID;

  const sanitizedCalibrations = sanitizeCalibrationsBySlide(obj.calibrationsBySlide);
  const sanitizedCase = sanitizeTeachingCase(obj.teachingCase);
  const sanitizedMultiPane = sanitizeMultiPaneWorkspaceState(obj.multiPane);
  const sanitizedPaneAnns = sanitizePersistentAnnotations(obj.paneAnnotationsByScope, warnings);

  const session: TeachingSessionV1 = {
    schemaVersion: TEACHING_SESSION_SCHEMA_VERSION,
    kind: 'slideflow-teaching-session',
    savedAt:
      typeof obj.savedAt === 'number' && Number.isFinite(obj.savedAt) && obj.savedAt >= 0
        ? obj.savedAt
        : Date.now(),
    document: {
      docId:
        typeof rawDoc.docId === 'string' && rawDoc.docId
          ? rawDoc.docId
          : typeof obj.docId === 'string' && obj.docId
          ? obj.docId
          : 'unknown-doc',
      title:
        typeof rawDoc.title === 'string' && rawDoc.title
          ? rawDoc.title
          : typeof obj.title === 'string' && obj.title
          ? obj.title
          : 'Teaching Session',
      ...(typeof rawDoc.fileName === 'string' && rawDoc.fileName ? { fileName: rawDoc.fileName } : {}),
      sourceFormat,
      slideCount,
      slideIds,
    },
    activeSlideIndex,
    bookmarks: Array.isArray(obj.bookmarks)
      ? [...new Set(obj.bookmarks.filter((b): b is string => typeof b === 'string' && b.length > 0))]
      : [],
    cameraBookmarks: sanitizeCameraBookmarks(obj.cameraBookmarks, warnings),
    mmPerPt,
    ...(Object.keys(sanitizedCalibrations).length > 0 ? { calibrationsBySlide: sanitizedCalibrations } : {}),
    ...(sanitizedCase ? { teachingCase: sanitizedCase } : {}),
    radiologyFilter: sanitizeRadiologyFilter(obj.radiologyFilter, warnings),
    splitCompare: {
      active: Boolean(rawSc.active),
      compareSlideIndex:
        typeof rawSc.compareSlideIndex === 'number' && Number.isFinite(rawSc.compareSlideIndex)
          ? Math.max(0, Math.min(maxIdx, Math.round(rawSc.compareSlideIndex)))
          : 0,
      linkZoomPan: rawSc.linkZoomPan !== undefined ? Boolean(rawSc.linkZoomPan) : true,
      ...(rawSc.layout === '2x2' || rawSc.layout === '1x2' ? { layout: rawSc.layout } : {}),
      ...(typeof rawSc.compareDocId === 'string' || rawSc.compareDocId === null
        ? { compareDocId: rawSc.compareDocId }
        : {}),
      ...(typeof rawSc.patientSpaceLock === 'boolean' ? { patientSpaceLock: rawSc.patientSpaceLock } : {}),
    },
    ...(sanitizedMultiPane ? { multiPane: sanitizedMultiPane } : {}),
    whiteboard: {
      active: Boolean(rawWb.active),
      theme: rawWb.theme === 'light' ? 'light' : 'dark',
      showGrid: rawWb.showGrid !== false,
    },
    annotationsVisible: obj.annotationsVisible !== false,
    activeLayerId,
    layers: sanitizeAnnotationLayers(obj.layers, warnings),
    annotationsBySlide,
    ...(Object.keys(sanitizedPaneAnns).length > 0 ? { paneAnnotationsByScope: sanitizedPaneAnns } : {}),
  };

  return { session, migratedFromVersion, warnings };
}

export function parseTeachingSessionJson(json: string): TeachingSessionMigrationResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch (err) {
    throw new Error(
      `Invalid teaching session JSON: ${err instanceof Error ? err.message : String(err)}`
    );
  }
  return migrateTeachingSession(parsed);
}

export function remapSessionAnnotationsToDocument(
  session: TeachingSessionV1,
  targetDoc: Pick<SlideFlowDocument, 'slides'> & { id?: string }
): RemappedTeachingSessionData {
  const targetSlideIdSet = new Set(targetDoc.slides.map((s) => s.id));
  const sessionIdxBySlideId = new Map<string, number>();
  session.document.slideIds.forEach((sid, idx) => {
    sessionIdxBySlideId.set(sid, idx);
  });

  const resolveTargetSlideId = (sourceSlideId: string): string | null => {
    if (sourceSlideId === '__whiteboard__') return '__whiteboard__';
    if (targetSlideIdSet.has(sourceSlideId)) return sourceSlideId;
    const oldIdx = sessionIdxBySlideId.get(sourceSlideId);
    if (oldIdx !== undefined && oldIdx >= 0 && oldIdx < targetDoc.slides.length) {
      return targetDoc.slides[oldIdx].id;
    }
    return null;
  };

  const annotationsBySlide: Record<string, AnnotationItem[]> = {};
  const unmatchedSlideIds: string[] = [];
  let remappedSlides = 0;

  for (const [sourceSlideId, items] of Object.entries(session.annotationsBySlide)) {
    const resolvedId = resolveTargetSlideId(sourceSlideId);
    if (!resolvedId) {
      unmatchedSlideIds.push(sourceSlideId);
      continue;
    }
    if (resolvedId !== sourceSlideId && sourceSlideId !== '__whiteboard__') {
      remappedSlides += 1;
    }
    const existing = annotationsBySlide[resolvedId] ?? [];
    for (const it of items) {
      existing.push({ ...it, slideId: resolvedId, temporary: false });
    }
    annotationsBySlide[resolvedId] = existing;
  }

  const bookmarkSet = new Set<string>();
  for (const bId of session.bookmarks) {
    const resolved = resolveTargetSlideId(bId);
    if (resolved && resolved !== '__whiteboard__') {
      bookmarkSet.add(resolved);
    }
  }

  const cameraBookmarks: Record<string, CameraBookmark[]> = {};
  for (const [sourceSlideId, list] of Object.entries(session.cameraBookmarks)) {
    const resolved = resolveTargetSlideId(sourceSlideId);
    if (!resolved || resolved === '__whiteboard__') continue;
    cameraBookmarks[resolved] = list.map((bm) => ({ ...bm }));
  }

  const calibrationsBySlide: Record<string, number> = {};
  if (session.calibrationsBySlide) {
    for (const [sourceSlideId, factor] of Object.entries(session.calibrationsBySlide)) {
      const resolved = resolveTargetSlideId(sourceSlideId);
      if (!resolved || resolved === '__whiteboard__') continue;
      if (typeof factor === 'number' && Number.isFinite(factor) && factor > 0) {
        calibrationsBySlide[resolved] = factor;
      }
    }
  }

  const paneAnnotationsByScope: Record<string, AnnotationItem[]> = {};
  if (session.paneAnnotationsByScope) {
    const linkAnns = Boolean(session.multiPane?.sync.linkAnnotations);
    const compActive = session.multiPane ? session.multiPane.layout !== '1x1' : true;
    for (const [scopeKey, items] of Object.entries(session.paneAnnotationsByScope)) {
      const parsedScope = parsePaneAnnotationScopeKey(scopeKey);
      if (parsedScope.isPaneScoped && parsedScope.paneId && parsedScope.documentId) {
        const matchesDoc = parsedScope.documentId === session.document.docId;
        const resolvedSlideId = matchesDoc
          ? resolveTargetSlideId(parsedScope.slideId)
          : parsedScope.slideId;
        if (!resolvedSlideId) continue;
        const targetDocId = matchesDoc && targetDoc.id ? targetDoc.id : parsedScope.documentId;
        const nextScopeKey = buildPaneAnnotationScopeKey(
          parsedScope.paneId,
          targetDocId,
          resolvedSlideId,
          { comparisonActive: compActive, linkAnnotations: linkAnns }
        );
        const existing = paneAnnotationsByScope[nextScopeKey] ?? [];
        for (const it of items) {
          existing.push({ ...it, slideId: nextScopeKey, temporary: false });
        }
        paneAnnotationsByScope[nextScopeKey] = existing;
      }
    }
  }

  const maxTargetIdx = Math.max(0, targetDoc.slides.length - 1);
  return {
    annotationsBySlide,
    ...(Object.keys(paneAnnotationsByScope).length > 0 ? { paneAnnotationsByScope } : {}),
    bookmarks: [...bookmarkSet],
    cameraBookmarks,
    calibrationsBySlide,
    activeSlideIndex: Math.max(0, Math.min(maxTargetIdx, session.activeSlideIndex)),
    remappedSlides,
    unmatchedSlideIds,
  };
}

function sanitizeRoiStats(raw: Partial<RoiStatsSummary>): RoiStatsSummary {
  const cleanNum = (v: unknown): number | undefined =>
    typeof v === 'number' && Number.isFinite(v) ? v : undefined;
  return {
    areaPt2: typeof raw.areaPt2 === 'number' && Number.isFinite(raw.areaPt2) && raw.areaPt2 >= 0 ? raw.areaPt2 : 0,
    ...(cleanNum(raw.areaMm2) !== undefined ? { areaMm2: cleanNum(raw.areaMm2) } : {}),
    ...(cleanNum(raw.perimeterPt) !== undefined ? { perimeterPt: cleanNum(raw.perimeterPt) } : {}),
    ...(cleanNum(raw.perimeterMm) !== undefined ? { perimeterMm: cleanNum(raw.perimeterMm) } : {}),
    ...(cleanNum(raw.sampleCount) !== undefined ? { sampleCount: cleanNum(raw.sampleCount) } : {}),
    ...(cleanNum(raw.mean) !== undefined ? { mean: cleanNum(raw.mean) } : {}),
    ...(cleanNum(raw.stdDev) !== undefined ? { stdDev: cleanNum(raw.stdDev) } : {}),
    ...(cleanNum(raw.min) !== undefined ? { min: cleanNum(raw.min) } : {}),
    ...(cleanNum(raw.max) !== undefined ? { max: cleanNum(raw.max) } : {}),
    ...(typeof raw.unit === 'string' && raw.unit ? { unit: raw.unit.slice(0, 16) } : {}),
  };
}

function sanitizeCalibrationsBySlide(raw: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [sid, val] of Object.entries(raw as Record<string, unknown>)) {
    if (sid && typeof val === 'number' && Number.isFinite(val) && val > 0) {
      out[sid] = val;
    }
  }
  return out;
}
