import type { AnnotationItem, SlideElement, SlideFlowDocument, SlideModel } from '@shared/documentModel';

export interface SearchNormalizeOptions {
  arabicNormalization?: boolean;
  caseSensitive?: boolean;
}

export interface NormalizedTextResult {
  normalized: string;
  /** Maps normalized char index `i` -> original character index in source string */
  indexMap: number[];
}

const ARABIC_DIACRITICS_RE = /[\u064B-\u065F\u0670\u0640]/;
const ARABIC_CHAR_MAP: Record<string, string> = {
  'أ': 'ا',
  'إ': 'ا',
  'آ': 'ا',
  'ٱ': 'ا',
  'ى': 'ي',
  'ة': 'ه',
};

/**
 * Normalizes text for multilingual search while maintaining an exact index map back to the
 * original string so highlighted snippets display original characters and diacritics cleanly.
 */
export function normalizeSearchText(
  raw: string,
  opts: SearchNormalizeOptions = {}
): NormalizedTextResult {
  const arabicNorm = opts.arabicNormalization ?? true;
  const caseSensitive = opts.caseSensitive ?? false;
  let normalized = '';
  const indexMap: number[] = [];

  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (arabicNorm && ARABIC_DIACRITICS_RE.test(ch)) {
      continue;
    }
    let mapped = ch;
    if (arabicNorm && ARABIC_CHAR_MAP[ch]) {
      mapped = ARABIC_CHAR_MAP[ch];
    } else if (!caseSensitive) {
      mapped = ch.toLowerCase();
    }
    for (let k = 0; k < mapped.length; k++) {
      normalized += mapped[k];
      indexMap.push(i);
    }
  }

  return { normalized, indexMap };
}

export function extractElementPlainText(el: SlideElement): string {
  switch (el.type) {
    case 'text':
      return el.paragraphs.map((p) => p.runs.map((r) => r.text).join('')).join('\n');
    case 'shape':
      if (el.diagramData) return el.diagramData.nodes.join(' • ');
      return (el.paragraphs ?? []).map((p) => p.runs.map((r) => r.text).join('')).join('\n');
    case 'table':
      return el.rows.map((r) => r.map((c) => c.text).join(' | ')).join('\n');
    case 'chart':
      return [el.title ?? '', ...el.categories, ...el.series.map((s) => s.name)].filter(Boolean).join(' ');
    case 'smartart':
      return el.nodes.map((n) => n.text).join('\n');
    case 'group':
      return el.children.map(extractElementPlainText).filter(Boolean).join('\n');
    case 'media':
    case 'unsupported':
      return el.label;
    default:
      return '';
  }
}

export function extractSlideTitle(slide: SlideModel): string {
  for (const el of slide.elements) {
    if (el.type === 'text' && (el.placeholderType === 'title' || el.placeholderType === 'ctrTitle')) {
      const txt = extractElementPlainText(el).trim().split('\n')[0];
      if (txt) return txt;
    }
  }
  for (const el of slide.elements) {
    if (el.type === 'text') {
      const txt = extractElementPlainText(el).trim().split('\n')[0];
      if (txt) return txt.slice(0, 80);
    }
  }
  return slide.title || `Slide ${slide.index + 1}`;
}

export interface IndexedTextBlock {
  source: 'title' | 'element' | 'notes' | 'annotation';
  elementId?: string;
  rawText: string;
  normalizedDefault: NormalizedTextResult;
}

export interface IndexedSlideEntry {
  slideIndex: number;
  slideId: string;
  slideTitle: string;
  blocks: IndexedTextBlock[];
}

export interface SearchMatchHit {
  slideIndex: number;
  slideId: string;
  slideTitle: string;
  elementId?: string;
  source: 'title' | 'element' | 'notes' | 'annotation';
  snippet: string;
  snippetHighlightStart: number;
  snippetHighlightEnd: number;
  matchCount: number;
}

export interface SearchQueryOptions {
  slideIndexFilter?: number;
  includeNotes?: boolean;
  includeAnnotations?: boolean;
  arabicNormalization?: boolean;
  exactPhrase?: boolean;
  annotationsBySlide?: Record<string, AnnotationItem[]>;
}

const RTL_TEXT_RE = /[\u0590-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/;

function sortElementsInReadingOrder(elements: SlideElement[]): SlideElement[] {
  const visible = [...elements].filter(
    (el) => !el.hidden || el.name === 'PDF Searchable Text'
  );
  visible.sort((a, b) => {
    const bandA = Math.round(a.y / 18);
    const bandB = Math.round(b.y / 18);
    if (bandA !== bandB) return bandA - bandB;
    const isRtl =
      (a.type === 'text' && (a.textStyle.direction === 'rtl' || RTL_TEXT_RE.test(extractElementPlainText(a)))) ||
      (b.type === 'text' && (b.textStyle.direction === 'rtl' || RTL_TEXT_RE.test(extractElementPlainText(b))));
    return isRtl ? b.x - a.x : a.x - b.x;
  });
  return visible;
}

function extractElementBlocks(el: SlideElement, topElementId?: string): IndexedTextBlock[] {
  const ownerId = topElementId ?? el.id;
  if (el.type === 'group') {
    const orderedChildren = sortElementsInReadingOrder(el.children);
    const blocks: IndexedTextBlock[] = [];
    for (const child of orderedChildren) {
      blocks.push(...extractElementBlocks(child, ownerId));
    }
    return blocks;
  }
  const rawText = extractElementPlainText(el);
  if (!rawText.trim()) return [];
  const isTitle =
    el.type === 'text' && (el.placeholderType === 'title' || el.placeholderType === 'ctrTitle');
  return [
    {
      source: isTitle ? 'title' : 'element',
      elementId: ownerId,
      rawText,
      normalizedDefault: normalizeSearchText(rawText, { arabicNormalization: true }),
    },
  ];
}

export function indexSingleSlide(
  slide: SlideModel,
  annotations?: AnnotationItem[]
): IndexedSlideEntry {
  const slideTitle = extractSlideTitle(slide);
  const blocks: IndexedTextBlock[] = [];
  const ordered = sortElementsInReadingOrder(slide.elements);

  for (const el of ordered) {
    blocks.push(...extractElementBlocks(el));
  }

  if (slide.notes?.trim()) {
    blocks.push({
      source: 'notes',
      rawText: slide.notes,
      normalizedDefault: normalizeSearchText(slide.notes, { arabicNormalization: true }),
    });
  }

  if (annotations && annotations.length > 0) {
    for (const ann of annotations) {
      if ((ann.kind === 'text' || ann.kind === 'pin') && ann.text?.trim()) {
        const rawText = ann.kind === 'pin' && ann.pinNumber ? `#${ann.pinNumber} ${ann.text}` : ann.text;
        blocks.push({
          source: 'annotation',
          rawText,
          normalizedDefault: normalizeSearchText(rawText, { arabicNormalization: true }),
        });
      }
    }
  }

  return {
    slideIndex: slide.index,
    slideId: slide.id,
    slideTitle,
    blocks,
  };
}

function buildSnippetWithHighlight(
  rawText: string,
  origMatchStart: number,
  origMatchEnd: number,
  prefixNote = false
): { snippet: string; highlightStart: number; highlightEnd: number } {
  const contextBefore = 28;
  const contextAfter = 48;
  const winStart = Math.max(0, origMatchStart - contextBefore);
  const winEnd = Math.min(rawText.length, origMatchEnd + contextAfter);

  const prefix = (prefixNote ? 'Notes: ' : '') + (winStart > 0 ? '…' : '');
  const suffix = winEnd < rawText.length ? '…' : '';

  // Collapse whitespace carefully while preserving exact offset of the highlighted span
  const beforeStr = rawText.slice(winStart, origMatchStart).replace(/\s+/g, ' ');
  const matchStr = rawText.slice(origMatchStart, origMatchEnd).replace(/\s+/g, ' ');
  const afterStr = rawText.slice(origMatchEnd, winEnd).replace(/\s+/g, ' ');

  const snippet = `${prefix}${beforeStr}${matchStr}${afterStr}${suffix}`;
  const highlightStart = prefix.length + beforeStr.length;
  const highlightEnd = highlightStart + matchStr.length;
  return { snippet, highlightStart, highlightEnd };
}

function isWholePhraseBoundary(text: string, start: number, end: number): boolean {
  const isWordChar = (c: string) => /[\p{L}\p{N}_]/u.test(c);
  if (start > 0 && isWordChar(text[start - 1])) return false;
  if (end < text.length && isWordChar(text[end])) return false;
  return true;
}

export class PresentationSearchIndex {
  private docId: string | null = null;
  private docModified = -1;
  private annVersion = -1;
  private entries: IndexedSlideEntry[] = [];
  private activeAsyncToken = 0;

  public getIndexedSlideCount(): number {
    return this.entries.length;
  }

  public isReadyFor(doc: SlideFlowDocument, annVersion = 0): boolean {
    return (
      this.docId === doc.id &&
      this.docModified === doc.lastModified &&
      this.annVersion === annVersion &&
      this.entries.length === doc.slides.length
    );
  }

  public ensureIndexedSync(
    doc: SlideFlowDocument,
    annotationsBySlide?: Record<string, AnnotationItem[]>,
    annVersion = 0
  ): IndexedSlideEntry[] {
    if (this.isReadyFor(doc, annVersion)) {
      return this.entries;
    }
    this.activeAsyncToken += 1;
    this.entries = doc.slides.map((slide) =>
      indexSingleSlide(slide, annotationsBySlide?.[slide.id])
    );
    this.docId = doc.id;
    this.docModified = doc.lastModified;
    this.annVersion = annVersion;
    return this.entries;
  }

  public buildIndexAsync(
    doc: SlideFlowDocument,
    annotationsBySlide?: Record<string, AnnotationItem[]>,
    annVersion = 0,
    onProgress?: (indexed: number, total: number) => void
  ): Promise<IndexedSlideEntry[]> {
    if (this.isReadyFor(doc, annVersion)) {
      onProgress?.(doc.slides.length, doc.slides.length);
      return Promise.resolve(this.entries);
    }

    const token = ++this.activeAsyncToken;
    const total = doc.slides.length;
    const out: IndexedSlideEntry[] = new Array(total);
    const chunkSize = 25;
    let cursor = 0;

    return new Promise((resolve) => {
      const step = () => {
        if (token !== this.activeAsyncToken) {
          resolve(this.entries);
          return;
        }
        const limit = Math.min(total, cursor + chunkSize);
        for (; cursor < limit; cursor++) {
          const slide = doc.slides[cursor];
          out[cursor] = indexSingleSlide(slide, annotationsBySlide?.[slide.id]);
        }
        onProgress?.(cursor, total);
        if (cursor < total) {
          setTimeout(step, 0);
        } else {
          this.entries = out;
          this.docId = doc.id;
          this.docModified = doc.lastModified;
          this.annVersion = annVersion;
          resolve(out);
        }
      };
      step();
    });
  }

  public search(
    doc: SlideFlowDocument,
    query: string,
    opts: SearchQueryOptions = {},
    annVersion = 0
  ): { hits: SearchMatchHit[]; totalOccurrences: number } {
    const trimmed = query.trim();
    if (!trimmed) return { hits: [], totalOccurrences: 0 };

    const arabicNorm = opts.arabicNormalization ?? true;
    const includeNotes = opts.includeNotes ?? true;
    const includeAnnotations = opts.includeAnnotations ?? true;
    const exactPhrase = opts.exactPhrase ?? false;

    const normQuery = normalizeSearchText(trimmed, { arabicNormalization: arabicNorm }).normalized;
    if (!normQuery) return { hits: [], totalOccurrences: 0 };

    const slides = this.ensureIndexedSync(doc, opts.annotationsBySlide, annVersion);
    const hits: SearchMatchHit[] = [];
    let totalOccurrences = 0;

    for (const entry of slides) {
      if (opts.slideIndexFilter !== undefined && entry.slideIndex !== opts.slideIndexFilter) {
        continue;
      }

      for (const block of entry.blocks) {
        if (!includeNotes && block.source === 'notes') continue;
        if (!includeAnnotations && block.source === 'annotation') continue;

        const normObj = arabicNorm
          ? block.normalizedDefault
          : normalizeSearchText(block.rawText, { arabicNormalization: false });
        const hay = normObj.normalized;
        const map = normObj.indexMap;

        let idx = hay.indexOf(normQuery);
        let firstValidStart = -1;
        let firstValidEnd = -1;
        let count = 0;

        while (idx !== -1) {
          const endIdx = idx + normQuery.length;
          const valid = !exactPhrase || isWholePhraseBoundary(hay, idx, endIdx);
          if (valid) {
            count += 1;
            if (firstValidStart === -1) {
              firstValidStart = idx;
              firstValidEnd = endIdx;
            }
          }
          idx = hay.indexOf(normQuery, idx + Math.max(1, normQuery.length));
        }

        if (count > 0 && firstValidStart >= 0 && firstValidEnd > firstValidStart) {
          const origStart = map[firstValidStart] ?? 0;
          const lastNormPos = Math.min(map.length - 1, firstValidEnd - 1);
          let origEnd = (map[lastNormPos] ?? origStart) + 1;
          // Extend past trailing Arabic diacritics attached to the last matched letter
          while (origEnd < block.rawText.length && ARABIC_DIACRITICS_RE.test(block.rawText[origEnd])) {
            origEnd += 1;
          }

          const { snippet, highlightStart, highlightEnd } = buildSnippetWithHighlight(
            block.rawText,
            origStart,
            origEnd,
            block.source === 'notes'
          );

          totalOccurrences += count;
          hits.push({
            slideIndex: entry.slideIndex,
            slideId: entry.slideId,
            slideTitle: entry.slideTitle,
            elementId: block.elementId,
            source: block.source,
            snippet,
            snippetHighlightStart: highlightStart,
            snippetHighlightEnd: highlightEnd,
            matchCount: count,
          });
        }
      }
    }

    return { hits, totalOccurrences };
  }

  public invalidate(): void {
    this.docId = null;
    this.docModified = -1;
    this.annVersion = -1;
    this.entries = [];
  }
}
