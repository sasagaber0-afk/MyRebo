import type { SlideFlowDocument } from '@shared/documentModel';
import {
  extractElementPlainText,
  extractSlideTitle,
  PresentationSearchIndex,
  type SearchMatchHit,
  type SearchQueryOptions,
} from './searchIndex';

export { extractElementPlainText, extractSlideTitle };

export interface SearchHit {
  slideIndex: number;
  slideId: string;
  slideTitle: string;
  elementId?: string;
  source: 'title' | 'element' | 'notes' | 'annotation';
  snippet: string;
  snippetHighlightStart?: number;
  snippetHighlightEnd?: number;
  matchCount: number;
}

const defaultSearchIndex = new PresentationSearchIndex();

export function getSharedSearchIndex(): PresentationSearchIndex {
  return defaultSearchIndex;
}

export function searchPresentationAdvanced(
  doc: SlideFlowDocument,
  query: string,
  options: SearchQueryOptions = {},
  annVersion = 0
): { hits: SearchMatchHit[]; totalOccurrences: number } {
  return defaultSearchIndex.search(doc, query, options, annVersion);
}

/**
 * Backward-compatible synchronous presentation search over slide titles, text/table/group/chart
 * elements (in reading order), and speaker notes with Arabic normalization enabled by default.
 */
export function searchPresentation(
  doc: SlideFlowDocument,
  query: string,
  slideIndexFilter?: number
): SearchHit[] {
  const { hits } = defaultSearchIndex.search(doc, query, {
    slideIndexFilter,
    includeNotes: true,
    includeAnnotations: false,
    arabicNormalization: true,
    exactPhrase: false,
  });
  return hits;
}
