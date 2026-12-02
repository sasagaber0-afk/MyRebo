import type { SlideElement, SlideFlowDocument, SlideModel } from '@shared/documentModel';

export interface SearchHit {
  slideIndex: number;
  slideId: string;
  slideTitle: string;
  elementId?: string;
  source: 'title' | 'element' | 'notes';
  snippet: string;
  matchCount: number;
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

export function searchPresentation(
  doc: SlideFlowDocument,
  query: string,
  slideIndexFilter?: number
): SearchHit[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const hits: SearchHit[] = [];

  for (let i = 0; i < doc.slides.length; i++) {
    if (slideIndexFilter !== undefined && i !== slideIndexFilter) continue;
    const slide = doc.slides[i];
    const slideTitle = extractSlideTitle(slide);

    for (const el of slide.elements) {
      const txt = extractElementPlainText(el);
      if (!txt) continue;
      const lower = txt.toLowerCase();
      let idx = lower.indexOf(q);
      if (idx !== -1) {
        let count = 0;
        let searchFrom = 0;
        while (idx !== -1) {
          count += 1;
          searchFrom = idx + q.length;
          idx = lower.indexOf(q, searchFrom);
        }
        const firstIdx = lower.indexOf(q);
        const start = Math.max(0, firstIdx - 28);
        const end = Math.min(txt.length, firstIdx + q.length + 48);
        hits.push({
          slideIndex: i,
          slideId: slide.id,
          slideTitle,
          elementId: el.id,
          source: 'element',
          snippet: (start > 0 ? '…' : '') + txt.slice(start, end).replace(/\s+/g, ' ') + (end < txt.length ? '…' : ''),
          matchCount: count,
        });
      }
    }

    if (slide.notes) {
      const lowerNotes = slide.notes.toLowerCase();
      const idx = lowerNotes.indexOf(q);
      if (idx !== -1) {
        const start = Math.max(0, idx - 24);
        const end = Math.min(slide.notes.length, idx + q.length + 48);
        hits.push({
          slideIndex: i,
          slideId: slide.id,
          slideTitle,
          source: 'notes',
          snippet: 'Notes: ' + slide.notes.slice(start, end).replace(/\s+/g, ' '),
          matchCount: 1,
        });
      }
    }
  }

  return hits;
}
