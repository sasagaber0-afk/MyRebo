import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { AnnotationItem, SlideFlowDocument } from '@shared/documentModel';
import {
  PresentationSearchIndex,
  type SearchMatchHit,
} from '@engine/document/searchIndex';

export interface GlobalSearchBarProps {
  isOpen: boolean;
  focusTrigger: number;
  doc: SlideFlowDocument;
  activeSlideIndex: number;
  annotationsBySlide: Record<string, AnnotationItem[]>;
  annotationVersion: number;
  shortcutHint?: string;
  onClose: () => void;
  onJumpToHit: (hit: SearchMatchHit) => void;
  onMatchesChanged: (matches: SearchMatchHit[], activeIndex: number) => void;
}

function renderHighlightedSnippet(
  snippet: string,
  start: number,
  end: number
): React.ReactNode {
  if (start < 0 || end <= start || end > snippet.length) {
    return snippet;
  }
  const before = snippet.slice(0, start);
  const match = snippet.slice(start, end);
  const after = snippet.slice(end);
  return (
    <>
      {before}
      <mark
        style={{
          background: 'rgba(250, 204, 21, 0.36)',
          color: 'inherit',
          fontWeight: 700,
          borderRadius: 3,
          padding: '0 2px',
        }}
      >
        {match}
      </mark>
      {after}
    </>
  );
}

const SOURCE_LABEL: Record<SearchMatchHit['source'], string> = {
  title: 'Title',
  element: 'Slide',
  notes: 'Notes',
  annotation: 'Annotation',
};

export const GlobalSearchBar: React.FC<GlobalSearchBarProps> = ({
  isOpen,
  focusTrigger,
  doc,
  activeSlideIndex,
  annotationsBySlide,
  annotationVersion,
  shortcutHint = 'Ctrl+F',
  onClose,
  onJumpToHit,
  onMatchesChanged,
}) => {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const indexRef = useRef<PresentationSearchIndex>(new PresentationSearchIndex());

  const [rawQuery, setRawQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [scope, setScope] = useState<'all' | 'current'>('all');
  const [includeNotes, setIncludeNotes] = useState(true);
  const [includeAnnotations, setIncludeAnnotations] = useState(true);
  const [exactPhrase, setExactPhrase] = useState(false);
  const [arabicNorm, setArabicNorm] = useState(true);
  const [showList, setShowList] = useState(true);
  const [activeIdx, setActiveIdx] = useState(0);
  const [indexProgress, setIndexProgress] = useState<{ indexed: number; total: number } | null>(null);
  const [indexReadyVersion, setIndexReadyVersion] = useState(0);

  // Debounce typing for responsive search across large decks
  useEffect(() => {
    const id = window.setTimeout(() => {
      setDebouncedQuery(rawQuery);
    }, 85);
    return () => window.clearTimeout(id);
  }, [rawQuery]);

  // Focus & select search box whenever opened or re-triggered via Cmd/Ctrl+F
  useEffect(() => {
    if (!isOpen) return;
    const raf = window.requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    });
    return () => window.cancelAnimationFrame(raf);
  }, [isOpen, focusTrigger]);

  // Chunked asynchronous indexing for large presentations (>30 slides) when bar is open
  useEffect(() => {
    if (!isOpen) return;
    if (indexRef.current.isReadyFor(doc, annotationVersion)) {
      setIndexProgress(null);
      return;
    }
    if (doc.slides.length <= 30) {
      indexRef.current.ensureIndexedSync(doc, annotationsBySlide, annotationVersion);
      setIndexProgress(null);
      setIndexReadyVersion((v) => v + 1);
      return;
    }
    let cancelled = false;
    setIndexProgress({ indexed: 0, total: doc.slides.length });
    void indexRef.current
      .buildIndexAsync(doc, annotationsBySlide, annotationVersion, (indexed, total) => {
        if (!cancelled) {
          setIndexProgress(indexed < total ? { indexed, total } : null);
        }
      })
      .then(() => {
        if (!cancelled) {
          setIndexProgress(null);
          setIndexReadyVersion((v) => v + 1);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [isOpen, doc, annotationsBySlide, annotationVersion]);

  const { hits, totalOccurrences } = useMemo(() => {
    if (!isOpen || !debouncedQuery.trim()) {
      return { hits: [] as SearchMatchHit[], totalOccurrences: 0 };
    }
    return indexRef.current.search(
      doc,
      debouncedQuery,
      {
        slideIndexFilter: scope === 'current' ? activeSlideIndex : undefined,
        includeNotes,
        includeAnnotations,
        arabicNormalization: arabicNorm,
        exactPhrase,
        annotationsBySlide,
      },
      annotationVersion
    );
    // indexReadyVersion ensures re-run after async chunk completion
  }, [
    isOpen,
    debouncedQuery,
    doc,
    scope,
    activeSlideIndex,
    includeNotes,
    includeAnnotations,
    arabicNorm,
    exactPhrase,
    annotationsBySlide,
    annotationVersion,
    indexReadyVersion,
  ]);

  const distinctSlides = useMemo(() => {
    const s = new Set<number>();
    for (const h of hits) s.add(h.slideIndex);
    return s.size;
  }, [hits]);

  // Reset active index cleanly when result set changes
  useEffect(() => {
    if (hits.length === 0) {
      setActiveIdx(0);
      onMatchesChanged([], -1);
      return;
    }
    const clamped = Math.min(activeIdx, hits.length - 1);
    if (clamped !== activeIdx) setActiveIdx(clamped);
    onMatchesChanged(hits, clamped);
  }, [hits]); // eslint-disable-line react-hooks/exhaustive-deps

  const scannedPdfCount = useMemo(() => {
    if (doc.sourceFormat !== 'pdf') return 0;
    return doc.slides.filter((s) => s.pdfHasSelectableText === false).length;
  }, [doc]);

  const goToMatch = (nextIdx: number) => {
    if (hits.length === 0) return;
    const wrapped = ((nextIdx % hits.length) + hits.length) % hits.length;
    setActiveIdx(wrapped);
    onMatchesChanged(hits, wrapped);
    onJumpToHit(hits[wrapped]);
  };

  if (!isOpen) return null;

  return (
    <div
      role="search"
      aria-label="Global presentation search"
      style={{
        position: 'fixed',
        top: 58,
        right: 18,
        width: 'min(440px, calc(100vw - 24px))',
        zIndex: 95,
        background: 'var(--bg-elevated)',
        border: '1px solid var(--border-strong)',
        borderRadius: 12,
        boxShadow: '0 18px 42px rgba(0, 0, 0, 0.42)',
        padding: 10,
        display: 'flex',
        flexDirection: 'column',
        gap: 8,
        backdropFilter: 'blur(12px)',
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          onClose();
        }
      }}
    >
      {/* Top input row */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        <input
          ref={inputRef}
          type="search"
          className="sf-input"
          value={rawQuery}
          onChange={(e) => {
            setRawQuery(e.target.value);
            setActiveIdx(0);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              if (e.shiftKey) goToMatch(activeIdx - 1);
              else goToMatch(activeIdx + 1);
            }
          }}
          placeholder={`Find across slides, notes & Arabic text… (${shortcutHint})`}
          aria-label="Find in presentation"
          style={{ flex: 1, height: 34, fontSize: 13 }}
        />

        <span
          className="sf-tabular"
          style={{
            fontSize: 11,
            color: hits.length > 0 ? 'var(--text-primary)' : 'var(--text-muted)',
            minWidth: 54,
            textAlign: 'center',
            padding: '0 4px',
          }}
          title={
            hits.length > 0
              ? `${totalOccurrences} occurrences across ${distinctSlides} slides`
              : 'No matches'
          }
        >
          {rawQuery.trim()
            ? hits.length > 0
              ? `${activeIdx + 1}/${hits.length}`
              : '0/0'
            : ''}
        </span>

        <button
          type="button"
          className="sf-btn"
          style={{ padding: '4px 8px', height: 32 }}
          onClick={() => goToMatch(activeIdx - 1)}
          disabled={hits.length === 0}
          title="Previous match (Shift+Enter)"
          aria-label="Previous match"
        >
          ↑
        </button>
        <button
          type="button"
          className="sf-btn"
          style={{ padding: '4px 8px', height: 32 }}
          onClick={() => goToMatch(activeIdx + 1)}
          disabled={hits.length === 0}
          title="Next match (Enter)"
          aria-label="Next match"
        >
          ↓
        </button>
        <button
          type="button"
          className="sf-btn"
          style={{ padding: '4px 8px', height: 32 }}
          onClick={onClose}
          title="Close search (Esc)"
          aria-label="Close search"
        >
          ✕
        </button>
      </div>

      {/* Filter options row */}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, alignItems: 'center' }}>
        <div className="sf-segmented">
          <button
            type="button"
            className={scope === 'all' ? 'active' : ''}
            onClick={() => setScope('all')}
          >
            All ({doc.slides.length})
          </button>
          <button
            type="button"
            className={scope === 'current' ? 'active' : ''}
            onClick={() => setScope('current')}
          >
            Current
          </button>
        </div>

        <button
          type="button"
          className={`sf-btn ${includeNotes ? 'sf-btn-primary' : ''}`}
          style={{ fontSize: 11, padding: '3px 7px' }}
          onClick={() => setIncludeNotes((v) => !v)}
          aria-pressed={includeNotes}
        >
          Notes
        </button>
        <button
          type="button"
          className={`sf-btn ${includeAnnotations ? 'sf-btn-primary' : ''}`}
          style={{ fontSize: 11, padding: '3px 7px' }}
          onClick={() => setIncludeAnnotations((v) => !v)}
          aria-pressed={includeAnnotations}
        >
          Annotations
        </button>
        <button
          type="button"
          className={`sf-btn ${exactPhrase ? 'sf-btn-primary' : ''}`}
          style={{ fontSize: 11, padding: '3px 7px' }}
          onClick={() => setExactPhrase((v) => !v)}
          aria-pressed={exactPhrase}
          title="Match whole word/phrase boundaries"
        >
          Exact
        </button>
        <button
          type="button"
          className={`sf-btn ${arabicNorm ? 'sf-btn-primary' : ''}`}
          style={{ fontSize: 11, padding: '3px 7px' }}
          onClick={() => setArabicNorm((v) => !v)}
          aria-pressed={arabicNorm}
          title="Normalize Arabic hamza (أ/إ/آ→ا), diacritics, ة/ه and ى/ي"
        >
          عربي
        </button>

        {hits.length > 0 && (
          <button
            type="button"
            className="sf-btn"
            style={{ fontSize: 11, padding: '3px 7px', marginLeft: 'auto' }}
            onClick={() => setShowList((v) => !v)}
          >
            {showList ? 'Hide list' : `List (${hits.length})`}
          </button>
        )}
      </div>

      {/* Indexing status or scanned PDF warning */}
      {indexProgress && (
        <div style={{ fontSize: 11, color: 'var(--accent-primary)' }}>
          Indexing slides… {indexProgress.indexed}/{indexProgress.total}
        </div>
      )}

      {scannedPdfCount > 0 && (
        <div
          style={{
            fontSize: 11,
            color: '#fbbf24',
            background: 'rgba(251, 191, 36, 0.1)',
            border: '1px solid rgba(251, 191, 36, 0.25)',
            borderRadius: 6,
            padding: '5px 8px',
          }}
        >
          {scannedPdfCount === doc.slides.length
            ? 'This PDF appears to contain scanned/image-only pages with no selectable text layer (annotations & notes remain searchable).'
            : `${scannedPdfCount} PDF page(s) have no selectable text layer.`}
        </div>
      )}

      {/* Summary + Jump list */}
      {rawQuery.trim() && (
        <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
          {hits.length > 0
            ? `${totalOccurrences} match${totalOccurrences === 1 ? '' : 'es'} across ${distinctSlides} slide${distinctSlides === 1 ? '' : 's'}`
            : 'No matches found.'}
        </div>
      )}

      {showList && hits.length > 0 && (
        <div
          style={{
            maxHeight: 280,
            overflowY: 'auto',
            display: 'flex',
            flexDirection: 'column',
            gap: 4,
            paddingRight: 2,
          }}
        >
          {hits.map((hit, i) => {
            const isSelected = i === activeIdx;
            return (
              <button
                key={`${hit.slideId}-${hit.elementId ?? hit.source}-${i}`}
                type="button"
                onClick={() => goToMatch(i)}
                style={{
                  textAlign: 'left',
                  padding: '7px 9px',
                  borderRadius: 7,
                  border: isSelected
                    ? '1px solid var(--accent-primary)'
                    : '1px solid var(--border-subtle)',
                  background: isSelected ? 'rgba(59, 130, 246, 0.14)' : 'var(--bg-surface)',
                  color: 'inherit',
                  cursor: 'pointer',
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 6,
                    fontSize: 11,
                  }}
                >
                  <span className="sf-tabular" style={{ fontWeight: 600, color: 'var(--accent-primary)' }}>
                    Slide {hit.slideIndex + 1} · {hit.slideTitle}
                  </span>
                  <span
                    style={{
                      fontSize: 10,
                      padding: '1px 5px',
                      borderRadius: 4,
                      background: 'rgba(148, 163, 184, 0.15)',
                      color: 'var(--text-secondary)',
                      flexShrink: 0,
                    }}
                  >
                    {SOURCE_LABEL[hit.source]}
                    {hit.matchCount > 1 ? ` ×${hit.matchCount}` : ''}
                  </span>
                </div>
                <div
                  dir="auto"
                  style={{
                    fontSize: 12,
                    color: 'var(--text-secondary)',
                    marginTop: 3,
                    lineHeight: 1.4,
                    wordBreak: 'break-word',
                  }}
                >
                  {renderHighlightedSnippet(
                    hit.snippet,
                    hit.snippetHighlightStart,
                    hit.snippetHighlightEnd
                  )}
                </div>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
};
