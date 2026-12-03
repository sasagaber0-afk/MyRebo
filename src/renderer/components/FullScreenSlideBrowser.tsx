import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Eye, Play, Search, Star, X } from 'lucide-react';
import type { AnnotationItem, SlideFlowDocument } from '@shared/documentModel';
import type { SlideRenderer } from '@engine/renderer/slideRenderer';
import { extractSlideTitle, searchPresentation } from '@engine/document/searchEngine';
import { SlideBrowser, type SlideBrowserSize } from './SlideBrowser';
import { SlideThumbnail } from './SlideThumbnail';

export interface FullScreenSlideBrowserProps {
  isOpen: boolean;
  doc: SlideFlowDocument;
  renderer: SlideRenderer;
  activeSlideIndex: number;
  annotationsBySlide: Record<string, AnnotationItem[]>;
  onClose: () => void;
  onSelectLiveSlide: (index: number) => void;
  onToggleFavorite?: (slideId: string) => void;
  onDuplicateSlides?: (slideIds: string[]) => void;
  onReorderSlides?: (movingIds: string[], targetIndex: number) => void;
  onToggleHideSlides?: (slideIds: string[], hidden: boolean) => void;
}

export const FullScreenSlideBrowser: React.FC<FullScreenSlideBrowserProps> = ({
  isOpen,
  doc,
  renderer,
  activeSlideIndex,
  annotationsBySlide,
  onClose,
  onSelectLiveSlide,
  onToggleFavorite,
  onDuplicateSlides,
  onReorderSlides,
  onToggleHideSlides,
}) => {
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const [filterQuery, setFilterQuery] = useState('');
  const [filterKind, setFilterKind] = useState<'all' | 'favorites' | 'annotated'>('all');
  const [sectionId, setSectionId] = useState<string>('all');
  const [thumbSize, setThumbSize] = useState<SlideBrowserSize>('large');
  const [previewIdx, setPreviewIdx] = useState(activeSlideIndex);
  const [jumpInput, setJumpInput] = useState('');

  useEffect(() => {
    if (!isOpen) return;
    setPreviewIdx(activeSlideIndex);
    setJumpInput(String(activeSlideIndex + 1));
    const raf = window.requestAnimationFrame(() => {
      searchInputRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(raf);
  }, [isOpen, activeSlideIndex]);

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [isOpen, onClose]);

  const searchMatchedSet = useMemo(() => {
    const q = filterQuery.trim();
    if (!q) return null;
    const hits = searchPresentation(doc, q);
    return new Set(hits.map((h) => h.slideIndex));
  }, [doc, filterQuery]);

  const filteredIndices = useMemo(() => {
    const out: number[] = [];
    for (let i = 0; i < doc.slides.length; i++) {
      const slide = doc.slides[i];
      if (filterKind === 'favorites' && !doc.favorites.includes(slide.id)) continue;
      if (filterKind === 'annotated' && (annotationsBySlide[slide.id]?.length ?? 0) === 0) continue;
      if (sectionId !== 'all' && slide.sectionId !== sectionId) continue;
      if (searchMatchedSet && !searchMatchedSet.has(i)) continue;
      out.push(i);
    }
    return out;
  }, [doc, filterKind, sectionId, searchMatchedSet, annotationsBySlide]);

  if (!isOpen) return null;

  const clampedPreviewIdx = Math.max(0, Math.min(doc.slides.length - 1, previewIdx));
  const previewSlide = doc.slides[clampedPreviewIdx] ?? doc.slides[0];
  const previewTitle = previewSlide ? extractSlideTitle(previewSlide) : '';
  const previewAnnCount = previewSlide ? annotationsBySlide[previewSlide.id]?.length ?? 0 : 0;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Full-Screen Slide Browser"
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 130,
        background: 'rgba(10, 15, 28, 0.94)',
        backdropFilter: 'blur(14px)',
        color: 'var(--text-primary)',
        display: 'flex',
        flexDirection: 'column',
      }}
    >
      {/* Header Toolbar */}
      <header
        style={{
          display: 'flex',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: 10,
          padding: '10px 16px',
          borderBottom: '1px solid var(--border-strong)',
          background: 'var(--bg-surface)',
        }}
      >
        <div style={{ fontWeight: 700, fontSize: 14 }}>
          Slide Browser <span className="sf-tabular" style={{ color: 'var(--text-muted)', fontWeight: 500 }}>({filteredIndices.length}/{doc.slides.length})</span>
        </div>

        <div style={{ position: 'relative', flex: '1 1 240px', maxWidth: 340 }}>
          <Search
            size={13}
            style={{ position: 'absolute', left: 9, top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)' }}
            aria-hidden="true"
          />
          <input
            ref={searchInputRef}
            type="search"
            className="sf-input"
            value={filterQuery}
            onChange={(e) => setFilterQuery(e.target.value)}
            placeholder="Filter by slide title, text, or notes…"
            style={{ paddingLeft: 28, width: '100%' }}
            aria-label="Filter slides"
          />
        </div>

        <div className="sf-segmented">
          <button
            type="button"
            className={filterKind === 'all' ? 'active' : ''}
            onClick={() => setFilterKind('all')}
          >
            All
          </button>
          <button
            type="button"
            className={filterKind === 'favorites' ? 'active' : ''}
            onClick={() => setFilterKind('favorites')}
          >
            Favorites ({doc.favorites.length})
          </button>
          <button
            type="button"
            className={filterKind === 'annotated' ? 'active' : ''}
            onClick={() => setFilterKind('annotated')}
          >
            Annotated
          </button>
        </div>

        {doc.sections.length > 0 && (
          <select
            className="sf-select"
            value={sectionId}
            onChange={(e) => setSectionId(e.target.value)}
            aria-label="Filter by section"
          >
            <option value="all">All Sections</option>
            {doc.sections.map((sec) => (
              <option key={sec.id} value={sec.id}>
                {sec.name}
              </option>
            ))}
          </select>
        )}

        <div className="sf-segmented" title="Card size">
          {(['small', 'medium', 'large'] as SlideBrowserSize[]).map((sz) => (
            <button
              key={sz}
              type="button"
              className={thumbSize === sz ? 'active' : ''}
              onClick={() => setThumbSize(sz)}
            >
              {sz === 'small' ? 'Small' : sz === 'medium' ? 'Medium' : 'Large'}
            </button>
          ))}
        </div>

        <form
          style={{ display: 'flex', alignItems: 'center', gap: 4 }}
          onSubmit={(e) => {
            e.preventDefault();
            const n = parseInt(jumpInput, 10);
            if (!Number.isNaN(n)) {
              const target = Math.max(0, Math.min(doc.slides.length - 1, n - 1));
              onSelectLiveSlide(target);
              onClose();
            }
          }}
        >
          <input
            type="number"
            min={1}
            max={doc.slides.length}
            value={jumpInput}
            onChange={(e) => setJumpInput(e.target.value)}
            className="sf-input sf-tabular"
            style={{ width: 60 }}
            aria-label="Jump to slide number"
          />
          <button type="submit" className="sf-btn">
            Go
          </button>
        </form>

        <button
          type="button"
          className="sf-btn sf-btn-primary"
          style={{ marginLeft: 'auto', display: 'inline-flex', alignItems: 'center', gap: 5 }}
          onClick={onClose}
        >
          <X size={14} aria-hidden="true" />
          Return to Slide (Esc)
        </button>
      </header>

      {/* Main Split: Grid Browser + High-Res Preview Pane */}
      <div style={{ flex: 1, minHeight: 0, display: 'flex' }}>
        <div style={{ flex: 1, minWidth: 0, minHeight: 0 }}>
          <SlideBrowser
            doc={doc}
            renderer={renderer}
            activeSlideIndex={activeSlideIndex}
            previewSlideIndex={clampedPreviewIdx}
            annotationsBySlide={annotationsBySlide}
            viewMode="grid"
            thumbnailSize={thumbSize}
            showControls={false}
            indices={filteredIndices}
            allowOrganize={filterKind === 'all' && !filterQuery.trim() && sectionId === 'all'}
            searchMatchedIndices={searchMatchedSet ?? undefined}
            onSelectLiveSlide={(idx) => {
              onSelectLiveSlide(idx);
              onClose();
            }}
            onPreviewSlide={(idx) => {
              setPreviewIdx(idx);
              setJumpInput(String(idx + 1));
            }}
            onSendPreviewLive={(idx) => {
              onSelectLiveSlide(idx);
              onClose();
            }}
            onToggleFavorite={onToggleFavorite}
            onDuplicateSlides={onDuplicateSlides}
            onReorderSlides={onReorderSlides}
            onToggleHideSlides={onToggleHideSlides}
          />
        </div>

        {/* Right Large Preview Inspector */}
        {previewSlide && (
          <aside
            aria-label="Selected slide preview"
            style={{
              width: 340,
              flexShrink: 0,
              borderLeft: '1px solid var(--border-strong)',
              background: 'var(--bg-surface)',
              padding: 14,
              display: 'flex',
              flexDirection: 'column',
              gap: 12,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <span className="sf-tabular" style={{ fontSize: 12, fontWeight: 700, color: 'var(--accent-primary)' }}>
                Preview · Slide {clampedPreviewIdx + 1} of {doc.slides.length}
              </span>
              {onToggleFavorite && (
                <button
                  type="button"
                  className="sf-btn sf-icon-btn"
                  onClick={() => onToggleFavorite(previewSlide.id)}
                  title="Toggle favorite"
                >
                  <Star
                    size={13}
                    fill={doc.favorites.includes(previewSlide.id) ? '#f59e0b' : 'none'}
                    color={doc.favorites.includes(previewSlide.id) ? '#f59e0b' : 'currentColor'}
                  />
                </button>
              )}
            </div>

            <div
              style={{
                display: 'flex',
                justifyContent: 'center',
                padding: 8,
                borderRadius: 10,
                background: 'var(--bg-canvas)',
                border: '1px solid var(--border-subtle)',
              }}
            >
              <SlideThumbnail
                doc={doc}
                slide={previewSlide}
                renderer={renderer}
                width={296}
                annotations={annotationsBySlide[previewSlide.id]}
              />
            </div>

            <div style={{ fontWeight: 600, fontSize: 13.5 }} dir="auto">
              {previewTitle}
            </div>

            <div style={{ display: 'flex', gap: 8, fontSize: 11, color: 'var(--text-muted)' }}>
              <span>Elements: {previewSlide.elements.length}</span>
              <span>Annotations: {previewAnnCount}</span>
              {previewSlide.hidden && <span style={{ color: '#fbbf24' }}>Hidden</span>}
            </div>

            <div
              dir="auto"
              style={{
                flex: 1,
                minHeight: 60,
                overflowY: 'auto',
                padding: 10,
                borderRadius: 8,
                background: 'var(--bg-elevated)',
                fontSize: 12,
                color: 'var(--text-secondary)',
                whiteSpace: 'pre-wrap',
                lineHeight: 1.45,
              }}
            >
              {previewSlide.notes?.trim() || 'No speaker notes for this slide.'}
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <button
                type="button"
                className="sf-btn sf-btn-primary"
                style={{ width: '100%', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 6 }}
                onClick={() => {
                  onSelectLiveSlide(clampedPreviewIdx);
                  onClose();
                }}
              >
                <Play size={13} aria-hidden="true" />
                Switch to Slide {clampedPreviewIdx + 1} (Go Live)
              </button>
              <button
                type="button"
                className="sf-btn"
                style={{ width: '100%', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 6 }}
                onClick={onClose}
              >
                <Eye size={13} aria-hidden="true" />
                Keep Current Slide &amp; Close
              </button>
            </div>
          </aside>
        )}
      </div>
    </div>
  );
};
