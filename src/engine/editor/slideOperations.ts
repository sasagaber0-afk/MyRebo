import type {
  SlideBackground,
  SlideFlowDocument,
  SlideLayoutKind,
  SlideModel,
} from '@shared/documentModel';
import {
  cloneSlideWithNewIds,
  createSlideFromLayout,
  makeId,
} from '@engine/document/documentFactory';

function reindexSlides(slides: SlideModel[]): SlideModel[] {
  return slides.map((s, idx) => ({ ...s, index: idx }));
}

export function addSlideAt(
  doc: SlideFlowDocument,
  layout: SlideLayoutKind,
  insertIndex: number
): { doc: SlideFlowDocument; newIndex: number } {
  const idx = Math.max(0, Math.min(doc.slides.length, insertIndex));
  const slide = createSlideFromLayout(layout, idx, doc.slideWidth, doc.slideHeight);
  const slides = [...doc.slides];
  slides.splice(idx, 0, slide);
  return {
    doc: { ...doc, slides: reindexSlides(slides), dirty: true, lastModified: Date.now() },
    newIndex: idx,
  };
}

export function deleteSlidesByIds(
  doc: SlideFlowDocument,
  slideIds: string[]
): { doc: SlideFlowDocument; nextActiveIndex: number } {
  if (doc.slides.length <= 1) {
    // Keep at least one slide by replacing with a clean blank slide if deleting all
    const replacement = createSlideFromLayout('blank', 0, doc.slideWidth, doc.slideHeight);
    return {
      doc: { ...doc, slides: [replacement], dirty: true, lastModified: Date.now() },
      nextActiveIndex: 0,
    };
  }
  const idSet = new Set(slideIds);
  const remaining = doc.slides.filter((s) => !idSet.has(s.id));
  const finalSlides =
    remaining.length > 0 ? remaining : [createSlideFromLayout('blank', 0, doc.slideWidth, doc.slideHeight)];
  return {
    doc: { ...doc, slides: reindexSlides(finalSlides), dirty: true, lastModified: Date.now() },
    nextActiveIndex: 0,
  };
}

export function duplicateSlidesByIds(
  doc: SlideFlowDocument,
  slideIds: string[]
): { doc: SlideFlowDocument; insertedIndices: number[] } {
  const idSet = new Set(slideIds);
  const out: SlideModel[] = [];
  const insertedIndices: number[] = [];

  for (const s of doc.slides) {
    out.push(s);
    if (idSet.has(s.id)) {
      const dup = cloneSlideWithNewIds(s, out.length);
      dup.title = `${s.title} (Copy)`;
      insertedIndices.push(out.length);
      out.push(dup);
    }
  }
  return {
    doc: { ...doc, slides: reindexSlides(out), dirty: true, lastModified: Date.now() },
    insertedIndices,
  };
}

export function reorderSlidesByIds(
  doc: SlideFlowDocument,
  movingIds: string[],
  targetIndex: number
): SlideFlowDocument {
  const idSet = new Set(movingIds);
  const moving = doc.slides.filter((s) => idSet.has(s.id));
  if (moving.length === 0) return doc;
  const staying = doc.slides.filter((s) => !idSet.has(s.id));

  // Adjust target index relative to remaining items
  const removedBefore = doc.slides.slice(0, targetIndex).filter((s) => idSet.has(s.id)).length;
  const insertAt = Math.max(0, Math.min(staying.length, targetIndex - removedBefore));
  staying.splice(insertAt, 0, ...moving);

  return {
    ...doc,
    slides: reindexSlides(staying),
    dirty: true,
    lastModified: Date.now(),
  };
}

export function insertClonedSlidesFromSource(
  targetDoc: SlideFlowDocument,
  sourceSlides: SlideModel[],
  sourceDoc: SlideFlowDocument,
  insertIndex: number
): { doc: SlideFlowDocument; insertedCount: number } {
  const idx = Math.max(0, Math.min(targetDoc.slides.length, insertIndex));
  const nextAssets = { ...targetDoc.assets };
  const assetRemap = new Map<string, string>();

  const copyAssetIfNeeded = (assetId?: string): string | undefined => {
    if (!assetId) return undefined;
    if (assetRemap.has(assetId)) return assetRemap.get(assetId);
    const srcAsset = sourceDoc.assets[assetId];
    if (!srcAsset) return assetId;
    const newId = makeId('asset');
    nextAssets[newId] = { ...structuredClone(srcAsset), id: newId };
    assetRemap.set(assetId, newId);
    return newId;
  };

  const clonedSlides = sourceSlides.map((s, offset) => {
    const copy = cloneSlideWithNewIds(s, idx + offset);
    if (copy.background.imageAssetId) {
      copy.background.imageAssetId = copyAssetIfNeeded(copy.background.imageAssetId);
    }
    const remapElAssets = (el: SlideModel['elements'][number]): SlideModel['elements'][number] => {
      if (el.type === 'image') {
        return { ...el, assetId: copyAssetIfNeeded(el.assetId) ?? el.assetId };
      }
      if (el.type === 'group') {
        return { ...el, children: el.children.map(remapElAssets) };
      }
      return el;
    };
    copy.elements = copy.elements.map(remapElAssets);
    return copy;
  });

  const nextSlides = [...targetDoc.slides];
  nextSlides.splice(idx, 0, ...clonedSlides);
  return {
    doc: {
      ...targetDoc,
      slides: reindexSlides(nextSlides),
      assets: nextAssets,
      dirty: true,
      lastModified: Date.now(),
    },
    insertedCount: clonedSlides.length,
  };
}

export function setSlideHidden(doc: SlideFlowDocument, slideIds: string[], hidden: boolean): SlideFlowDocument {
  const idSet = new Set(slideIds);
  return {
    ...doc,
    slides: doc.slides.map((s) => (idSet.has(s.id) ? { ...s, hidden, dirty: true } : s)),
    dirty: true,
    lastModified: Date.now(),
  };
}

export function renameSlide(doc: SlideFlowDocument, slideId: string, title: string): SlideFlowDocument {
  return {
    ...doc,
    slides: doc.slides.map((s) => (s.id === slideId ? { ...s, title: title.trim() || s.title, dirty: true } : s)),
    dirty: true,
    lastModified: Date.now(),
  };
}

export function changeSlideBackground(
  doc: SlideFlowDocument,
  slideIds: string[],
  background: SlideBackground
): SlideFlowDocument {
  const idSet = new Set(slideIds);
  return {
    ...doc,
    slides: doc.slides.map((s) =>
      idSet.has(s.id) ? { ...s, background: structuredClone(background), dirty: true } : s
    ),
    dirty: true,
    lastModified: Date.now(),
  };
}

export function changeSlideLayout(
  doc: SlideFlowDocument,
  slideId: string,
  layout: SlideLayoutKind
): SlideFlowDocument {
  const template = createSlideFromLayout(layout, 0, doc.slideWidth, doc.slideHeight);
  return {
    ...doc,
    slides: doc.slides.map((s) => {
      if (s.id !== slideId) return s;
      const nonPlaceholder = s.elements.filter((el) => el.type !== 'text' || !el.placeholderType);
      // Preserve existing title/body text if present when switching layouts
      const existingTitle = s.elements.find((e) => e.type === 'text' && (e.placeholderType === 'title' || e.placeholderType === 'ctrTitle'));
      const newElements = template.elements.map((tel) => {
        if (tel.type === 'text' && (tel.placeholderType === 'title' || tel.placeholderType === 'ctrTitle') && existingTitle?.type === 'text') {
          return { ...tel, paragraphs: structuredClone(existingTitle.paragraphs) };
        }
        return tel;
      });
      return {
        ...s,
        layout,
        elements: [...newElements, ...nonPlaceholder],
        dirty: true,
      };
    }),
    dirty: true,
    lastModified: Date.now(),
  };
}

export function changeSlideDimensions(
  doc: SlideFlowDocument,
  newWidth: number,
  newHeight: number,
  scaleContent = true
): SlideFlowDocument {
  const sx = newWidth / Math.max(1, doc.slideWidth);
  const sy = newHeight / Math.max(1, doc.slideHeight);
  if (!scaleContent) {
    return { ...doc, slideWidth: newWidth, slideHeight: newHeight, dirty: true, lastModified: Date.now() };
  }
  const scaleEl = (el: SlideModel['elements'][number]): SlideModel['elements'][number] => {
    const next = {
      ...structuredClone(el),
      x: el.x * sx,
      y: el.y * sy,
      width: el.width * sx,
      height: el.height * sy,
    };
    if (next.type === 'line' || next.type === 'connector') {
      next.x1 *= sx;
      next.y1 *= sy;
      next.x2 *= sx;
      next.y2 *= sy;
    } else if (next.type === 'group') {
      next.children = next.children.map(scaleEl);
    }
    return next;
  };
  return {
    ...doc,
    slideWidth: newWidth,
    slideHeight: newHeight,
    slides: doc.slides.map((s) => ({ ...s, elements: s.elements.map(scaleEl), dirty: true })),
    dirty: true,
    lastModified: Date.now(),
  };
}

export function createSectionAtSlide(
  doc: SlideFlowDocument,
  name: string,
  slideIds: string[]
): SlideFlowDocument {
  const sectionId = makeId('sec');
  const idSet = new Set(slideIds);
  return {
    ...doc,
    sections: [...doc.sections, { id: sectionId, name: name.trim() || 'New Section', collapsed: false }],
    slides: doc.slides.map((s) => (idSet.has(s.id) ? { ...s, sectionId, dirty: true } : s)),
    dirty: true,
    lastModified: Date.now(),
  };
}
