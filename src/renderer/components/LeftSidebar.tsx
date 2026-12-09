import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRightLeft,
  Bookmark,
  Check,
  ChevronDown,
  ChevronRight,
  ClipboardPaste,
  Columns2,
  Copy,
  CopyPlus,
  Eye,
  EyeOff,
  FileInput,
  FolderPlus,
  Grid,
  List,
  Maximize2,
  PanelLeftClose,
  Plus,
  Search,
  Star,
  Trash2,
} from 'lucide-react';
import type {
  AnnotationItem,
  AppMode,
  SlideFlowDocument,
  SlideLayoutKind,
} from '@shared/documentModel';
import { formatMenuShortcut } from '@shared/platform';
import { SlideRenderer } from '@engine/renderer/slideRenderer';
import { searchPresentation } from '@engine/document/searchEngine';
import { SlideThumbnail } from './SlideThumbnail';
import { SlideBrowser } from './SlideBrowser';

interface LeftSidebarProps {
  doc: SlideFlowDocument;
  otherOpenDocs: SlideFlowDocument[];
  mode: AppMode;
  renderer: SlideRenderer;
  activeSlideIndex: number;
  selectedSlideIds: string[];
  annotationsBySlide: Record<string, AnnotationItem[]>;
  onSelectSlide: (index: number, multiMode?: 'single' | 'toggle' | 'range') => void;
  onAddSlide: (layout: SlideLayoutKind) => void;
  onDeleteSlides: (slideIds: string[]) => void;
  onDuplicateSlides: (slideIds: string[]) => void;
  onReorderSlides: (movingIds: string[], targetIndex: number) => void;
  onToggleHideSlides: (slideIds: string[], hidden: boolean) => void;
  onCopySlides: (slideIds: string[]) => void;
  onPasteSlides: () => void;
  canPasteSlides: boolean;
  onMoveSlidesToDoc: (slideIds: string[], targetDocId: string) => void;
  onImportSlidesPrompt: () => void;
  onCreateSection: (name: string, slideIds: string[]) => void;
  onRenameSlide: (slideId: string, title: string) => void;
  onToggleBookmark: (slideId: string) => void;
  onToggleFavorite: (slideId: string) => void;
  favoritesOnlyNav?: boolean;
  onToggleFavoritesOnlyNav?: () => void;
  onCompareSlide?: (idx: number) => void;
  onOpenFullScreenBrowser?: () => void;
  width: number;
  onCollapse?: () => void;
}

type LeftTab = 'slides' | 'favorites' | 'sorter' | 'search' | 'outline';

export const LeftSidebar: React.FC<LeftSidebarProps> = React.memo(({
  doc,
  otherOpenDocs,
  mode,
  renderer,
  activeSlideIndex,
  selectedSlideIds,
  annotationsBySlide,
  onSelectSlide,
  onAddSlide,
  onDeleteSlides,
  onDuplicateSlides,
  onReorderSlides,
  onToggleHideSlides,
  onCopySlides,
  onPasteSlides,
  canPasteSlides,
  onMoveSlidesToDoc,
  onImportSlidesPrompt,
  onCreateSection,
  onRenameSlide,
  onToggleBookmark,
  onToggleFavorite,
  favoritesOnlyNav = false,
  onToggleFavoritesOnlyNav,
  onCompareSlide,
  onOpenFullScreenBrowser,
  width,
  onCollapse,
}) => {
  const [tab, setTab] = useState<LeftTab>('slides');
  const [searchQuery, setSearchQuery] = useState('');
  const [searchScope, setSearchScope] = useState<'all' | 'current'>('all');
  const [draggedIds, setDraggedIds] = useState<string[]>([]);
  const [dropTargetIndex, setDropTargetIndex] = useState<number | null>(null);
  const [sectionNameInput, setSectionNameInput] = useState('');
  const [collapsedSections, setCollapsedSections] = useState<Record<string, boolean>>({});
  const [moveTargetDocId, setMoveTargetDocId] = useState<string>('');
  const [renamingSlideId, setRenamingSlideId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; slideId: string; idx: number } | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportH, setViewportH] = useState(640);

  useEffect(() => {
    const el = scrollContainerRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    setViewportH(Math.max(200, el.clientHeight || 640));
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        if (entry.contentRect.height > 0) {
          setViewportH(entry.contentRect.height);
        }
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [tab]);

  const isEdit = mode === 'edit';

  const searchHits = useMemo(
    () =>
      searchPresentation(
        doc,
        searchQuery,
        searchScope === 'current' ? activeSlideIndex : undefined
      ),
    [doc, searchQuery, searchScope, activeSlideIndex]
  );

  const handleSlideClick = (idx: number, e: React.MouseEvent) => {
    if (e.shiftKey) onSelectSlide(idx, 'range');
    else if (e.metaKey || e.ctrlKey) onSelectSlide(idx, 'toggle');
    else onSelectSlide(idx, 'single');
  };

  const renderSectionHeader = (sectionId?: string) => {
    if (!sectionId) return null;
    const sec = doc.sections.find((s) => s.id === sectionId);
    if (!sec) return null;
    const collapsed = Boolean(collapsedSections[sec.id]);
    return (
      <button
        type="button"
        onClick={() => setCollapsedSections((prev) => ({ ...prev, [sec.id]: !collapsed }))}
        style={{
          width: '100%',
          display: 'flex',
          alignItems: 'center',
          gap: 6,
        padding: '4px 8px',
          background: 'var(--bg-surface-2)',
          border: '1px solid var(--border-hairline)',
          borderRadius: 'var(--radius-sm)',
          fontSize: 11,
          fontWeight: 600,
          color: 'var(--text-secondary)',
          cursor: 'pointer',
          marginBottom: 4,
        }}
      >
        {collapsed ? <ChevronRight size={13} aria-hidden="true" /> : <ChevronDown size={13} aria-hidden="true" />}
        <span>{sec.name}</span>
      </button>
    );
  };

  let lastSectionSeen: string | undefined;

  return (
    <aside
      aria-label="Slide navigation and sorter"
      style={{
        width,
        minWidth: 150,
        maxWidth: 460,
        background: 'var(--bg-surface)',
        borderRight: '1px solid var(--border-hairline)',
        display: 'flex',
        flexDirection: 'column',
        height: '100%',
        flexShrink: 0,
      }}
    >
      {/* Flat Underline Tab Strip */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          borderBottom: '1px solid var(--border-hairline)',
          paddingRight: onCollapse ? 6 : 0,
          flexShrink: 0,
        }}
      >
        <div role="tablist" aria-label="Sidebar views" className="sf-panel-tabs" style={{ flex: 1, borderBottom: 'none' }}>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'slides'}
            className={`sf-panel-tab ${tab === 'slides' ? 'active' : ''}`}
            onClick={() => setTab('slides')}
            title="All Slide Thumbnails"
          >
            <List size={13} strokeWidth={1.75} aria-hidden="true" />
            <span>Slides</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'favorites'}
            className={`sf-panel-tab sf-tabular ${tab === 'favorites' ? 'active' : ''}`}
            onClick={() => setTab('favorites')}
            title="Favorite / Shortlisted Slides"
          >
            <Star
              size={12}
              strokeWidth={1.75}
              fill={doc.favorites.length > 0 ? 'var(--accent-amber)' : 'none'}
              color={doc.favorites.length > 0 ? 'var(--accent-amber)' : 'currentColor'}
              aria-hidden="true"
            />
            <span>{doc.favorites.length}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'sorter'}
            className={`sf-panel-tab ${tab === 'sorter' ? 'active' : ''}`}
            onClick={() => setTab('sorter')}
            title="Slide Sorter"
          >
            <Grid size={13} strokeWidth={1.75} aria-hidden="true" />
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'search'}
            className={`sf-panel-tab ${tab === 'search' ? 'active' : ''}`}
            onClick={() => setTab('search')}
            title="Search Text"
          >
            <Search size={13} strokeWidth={1.75} aria-hidden="true" />
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'outline'}
            className={`sf-panel-tab ${tab === 'outline' ? 'active' : ''}`}
            onClick={() => setTab('outline')}
            title="Outline, Bookmarks & Sections"
          >
            <Bookmark size={13} strokeWidth={1.75} aria-hidden="true" />
          </button>
        </div>
        {onOpenFullScreenBrowser && (
          <button
            type="button"
            className="sf-btn sf-icon-btn"
            style={{ minWidth: 22, minHeight: 22, padding: 2, marginLeft: 2 }}
            onClick={onOpenFullScreenBrowser}
            title="Full-Screen Slide Browser (Shift+G)"
            aria-label="Open Full-Screen Slide Browser"
          >
            <Maximize2 size={12.5} strokeWidth={1.75} aria-hidden="true" />
          </button>
        )}
        {onCollapse && (
          <button
            type="button"
            className="sf-btn sf-icon-btn"
            style={{ minWidth: 22, minHeight: 22, padding: 2, marginLeft: 2 }}
            onClick={onCollapse}
            title={`Collapse Slides Panel (${formatMenuShortcut({ mod: true, key: '\\' })})`}
            aria-label="Collapse slides panel"
          >
            <PanelLeftClose size={13} strokeWidth={1.75} aria-hidden="true" />
          </button>
        )}
      </div>

      {/* Edit Mode Slide Actions Toolbar */}
      {isEdit && (tab === 'slides' || tab === 'sorter') && (
        <div
          role="toolbar"
          aria-label="Slide management actions"
          style={{
            display: 'flex',
            flexWrap: 'nowrap',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 2,
            padding: '5px 6px',
            borderBottom: '1px solid var(--border-hairline)',
            background: 'var(--bg-surface-2)',
            overflowX: 'auto',
          }}
        >
          <button
            type="button"
            className="sf-btn sf-btn-primary"
            style={{ minHeight: 24, padding: '2px 7px', fontSize: 11 }}
            onClick={() => onAddSlide('titleAndContent')}
            title="Add Slide"
          >
            <Plus size={12} strokeWidth={2} aria-hidden="true" />
            <span>Add</span>
          </button>
          <button
            type="button"
            className="sf-btn sf-icon-btn"
            style={{ minWidth: 24, minHeight: 24, padding: 2 }}
            onClick={() => onDuplicateSlides(selectedSlideIds)}
            title="Duplicate Selected Slide(s)"
            aria-label="Duplicate selected slides"
          >
            <CopyPlus size={13} strokeWidth={1.75} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="sf-btn sf-icon-btn"
            style={{ minWidth: 24, minHeight: 24, padding: 2 }}
            onClick={() => {
              const allHidden = doc.slides
                .filter((s) => selectedSlideIds.includes(s.id))
                .every((s) => s.hidden);
              onToggleHideSlides(selectedSlideIds, !allHidden);
            }}
            title="Hide / Unhide Slide(s)"
            aria-label="Toggle hide slide"
          >
            {doc.slides[activeSlideIndex]?.hidden ? (
              <Eye size={13} strokeWidth={1.75} aria-hidden="true" />
            ) : (
              <EyeOff size={13} strokeWidth={1.75} aria-hidden="true" />
            )}
          </button>
          <button
            type="button"
            className="sf-btn sf-icon-btn"
            style={{ minWidth: 24, minHeight: 24, padding: 2 }}
            onClick={() => onCopySlides(selectedSlideIds)}
            title="Copy Slide(s)"
            aria-label="Copy selected slides"
          >
            <Copy size={13} strokeWidth={1.75} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="sf-btn sf-icon-btn"
            style={{ minWidth: 24, minHeight: 24, padding: 2 }}
            disabled={!canPasteSlides}
            onClick={onPasteSlides}
            title="Paste Copied Slide(s)"
            aria-label="Paste slides"
          >
            <ClipboardPaste size={13} strokeWidth={1.75} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="sf-btn sf-icon-btn"
            style={{ minWidth: 24, minHeight: 24, padding: 2 }}
            onClick={onImportSlidesPrompt}
            title="Import Slides from Another PPTX"
            aria-label="Import slides"
          >
            <FileInput size={13} strokeWidth={1.75} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="sf-btn sf-icon-btn sf-btn-danger"
            style={{ minWidth: 24, minHeight: 24, padding: 2 }}
            onClick={() => onDeleteSlides(selectedSlideIds)}
            title="Delete Selected Slide(s)"
            aria-label="Delete selected slides"
          >
            <Trash2 size={13} strokeWidth={1.75} aria-hidden="true" />
          </button>
        </div>
      )}

      {/* Main Content */}
      {tab === 'sorter' ? (
        <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
          <SlideBrowser
            doc={doc}
            renderer={renderer}
            activeSlideIndex={activeSlideIndex}
            selectedSlideIds={selectedSlideIds}
            annotationsBySlide={annotationsBySlide}
            viewMode="grid"
            allowOrganize={isEdit}
            onSelectLiveSlide={onSelectSlide}
            onOpenFullScreenBrowser={onOpenFullScreenBrowser}
            onReorderSlides={onReorderSlides}
            onDuplicateSlides={onDuplicateSlides}
            onToggleHideSlides={onToggleHideSlides}
            onToggleFavorite={onToggleFavorite}
          />
        </div>
      ) : (
      <div
        ref={scrollContainerRef}
        className="sf-scroll"
        style={{ flex: 1, padding: 8 }}
        onScroll={(e) => {
          if (tab === 'slides' && doc.slides.length > 40) {
            setScrollTop(e.currentTarget.scrollTop);
          }
        }}
      >
        {tab === 'slides' && (() => {
          const thumbW = Math.max(120, width - 54);
          const thumbH = Math.max(48, Math.round(thumbW * (doc.slideHeight / Math.max(1, doc.slideWidth))));
          const itemStridePx = thumbH + 56;
          const canVirtualize = doc.slides.length > 40 && doc.sections.length === 0;
          let renderStart = 0;
          let renderEnd = doc.slides.length;
          if (canVirtualize) {
            const overscan = 6;
            renderStart = Math.max(0, Math.floor(scrollTop / itemStridePx) - overscan);
            renderEnd = Math.min(doc.slides.length, Math.ceil((scrollTop + viewportH) / itemStridePx) + overscan);
          }
          const topPadPx = canVirtualize ? renderStart * itemStridePx : 0;
          const bottomPadPx = canVirtualize ? Math.max(0, (doc.slides.length - renderEnd) * itemStridePx) : 0;
          const sliceIndices: number[] = [];
          for (let i = renderStart; i < renderEnd; i++) {
            sliceIndices.push(i);
          }

          return (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {topPadPx > 0 && <div aria-hidden="true" style={{ height: topPadPx, flexShrink: 0 }} />}
            {sliceIndices.map((idx) => {
              const slide = doc.slides[idx];
              if (!slide) return null;
              const isSelected = selectedSlideIds.includes(slide.id);
              const isActive = idx === activeSlideIndex;
              const isBookmarked = doc.bookmarks.includes(slide.id);
              const isFavorite = doc.favorites.includes(slide.id);

              const showSecHeader =
                Boolean(slide.sectionId) && slide.sectionId !== lastSectionSeen;
              if (slide.sectionId) lastSectionSeen = slide.sectionId;
              const isCollapsed =
                Boolean(slide.sectionId) && collapsedSections[slide.sectionId!] && !isActive;

              return (
                <React.Fragment key={slide.id}>
                  {showSecHeader && renderSectionHeader(slide.sectionId)}
                  {!isCollapsed && (
                    <div
                      draggable={isEdit}
                      onDragStart={(e) => {
                        if (!isEdit) return;
                        const moving = selectedSlideIds.includes(slide.id) ? selectedSlideIds : [slide.id];
                        setDraggedIds(moving);
                        e.dataTransfer.effectAllowed = 'move';
                        e.dataTransfer.setData('text/plain', moving.join(','));
                      }}
                      onDragOver={(e) => {
                        if (!isEdit || draggedIds.length === 0) return;
                        e.preventDefault();
                        setDropTargetIndex(idx);
                      }}
                      onDragLeave={() => {
                        if (dropTargetIndex === idx) setDropTargetIndex(null);
                      }}
                      onDrop={(e) => {
                        if (!isEdit) return;
                        e.preventDefault();
                        setDropTargetIndex(null);
                        if (draggedIds.length > 0) {
                          onReorderSlides(draggedIds, idx);
                        }
                        setDraggedIds([]);
                      }}
                      onClick={(e) => {
                        setContextMenu(null);
                        handleSlideClick(idx, e);
                      }}
                      onContextMenu={(e) => {
                        if (!isEdit) return;
                        e.preventDefault();
                        if (!selectedSlideIds.includes(slide.id)) onSelectSlide(idx, 'single');
                        setContextMenu({ x: e.clientX, y: e.clientY, slideId: slide.id, idx });
                      }}
                      className={`sf-thumb-card ${isActive ? 'active' : isSelected ? 'selected' : ''}`}
                      style={{
                        opacity: slide.hidden ? 0.45 : 1,
                        borderStyle: dropTargetIndex === idx ? 'dashed' : undefined,
                        borderColor: dropTargetIndex === idx ? 'var(--accent-amber)' : undefined,
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 11 }}>
                        <span
                          className="sf-tabular"
                          style={{
                            fontWeight: 600,
                            fontSize: 10.5,
                            color: isActive ? 'var(--accent-primary)' : 'var(--text-muted)',
                          }}
                        >
                          {idx + 1}
                          {slide.hidden ? ' · Hidden' : ''}
                        </span>
                        <div style={{ display: 'flex', gap: 2 }}>
                          {onCompareSlide && (
                            <button
                              type="button"
                              className="sf-btn sf-icon-btn"
                              style={{ minWidth: 19, minHeight: 19, padding: 2 }}
                              onClick={(e) => {
                                e.stopPropagation();
                                onCompareSlide(idx);
                              }}
                              title="Compare side-by-side in 1x2 view"
                              aria-label={`Compare slide ${idx + 1}`}
                            >
                              <Columns2 size={11} aria-hidden="true" />
                            </button>
                          )}
                          <button
                            type="button"
                            className="sf-btn sf-icon-btn"
                            style={{ minWidth: 19, minHeight: 19, padding: 2 }}
                            onClick={(e) => {
                              e.stopPropagation();
                              onToggleBookmark(slide.id);
                            }}
                            title="Bookmark slide"
                            aria-label={`Bookmark slide ${idx + 1}`}
                          >
                            <Bookmark
                              size={11}
                              fill={isBookmarked ? 'var(--accent-primary)' : 'none'}
                              color={isBookmarked ? 'var(--accent-primary)' : 'currentColor'}
                              aria-hidden="true"
                            />
                          </button>
                          <button
                            type="button"
                            className="sf-btn sf-icon-btn"
                            style={{ minWidth: 19, minHeight: 19, padding: 2 }}
                            onClick={(e) => {
                              e.stopPropagation();
                              onToggleFavorite(slide.id);
                            }}
                            title="Favorite slide"
                            aria-label={`Favorite slide ${idx + 1}`}
                          >
                            <Star
                              size={11}
                              fill={isFavorite ? 'var(--accent-amber)' : 'none'}
                              color={isFavorite ? 'var(--accent-amber)' : 'currentColor'}
                              aria-hidden="true"
                            />
                          </button>
                        </div>
                      </div>
                      <div className="sf-thumb-frame">
                        <SlideThumbnail
                          doc={doc}
                          slide={slide}
                          renderer={renderer}
                          width={thumbW}
                          annotations={annotationsBySlide[slide.id]}
                        />
                      </div>
                      {renamingSlideId === slide.id ? (
                        <input
                          autoFocus
                          className="sf-input"
                          style={{ fontSize: 11, minHeight: 22, padding: '1px 4px' }}
                          value={renameValue}
                          onClick={(e) => e.stopPropagation()}
                          onChange={(e) => setRenameValue(e.target.value)}
                          onBlur={() => {
                            onRenameSlide(slide.id, renameValue);
                            setRenamingSlideId(null);
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              onRenameSlide(slide.id, renameValue);
                              setRenamingSlideId(null);
                            } else if (e.key === 'Escape') {
                              setRenamingSlideId(null);
                            }
                          }}
                        />
                      ) : (
                        <span
                          onDoubleClick={(e) => {
                            if (!isEdit) return;
                            e.stopPropagation();
                            setRenamingSlideId(slide.id);
                            setRenameValue(slide.title);
                          }}
                          title={isEdit ? 'Double-click to rename slide' : slide.title}
                          style={{
                            fontSize: 11,
                            color: 'var(--text-secondary)',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {slide.title}
                        </span>
                      )}
                    </div>
                  )}
                </React.Fragment>
              );
            })}
            {bottomPadPx > 0 && <div aria-hidden="true" style={{ height: bottomPadPx, flexShrink: 0 }} />}
          </div>
          );
        })()}
        {tab === 'favorites' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 4, padding: '2px 2px 4px' }}>
              <span className="sf-section-title sf-tabular">
                Favorites ({doc.favorites.length})
              </span>
              {onToggleFavoritesOnlyNav && doc.favorites.length > 0 && (
                <button
                  type="button"
                  className="sf-btn sf-btn-outline"
                  aria-pressed={favoritesOnlyNav}
                  onClick={onToggleFavoritesOnlyNav}
                  style={{ minHeight: 22, padding: '1px 7px', fontSize: 10.5 }}
                  title="When active, Next/Prev arrows & Cine step only through Favorite slides"
                >
                  <Star
                    size={11}
                    strokeWidth={1.75}
                    fill={favoritesOnlyNav ? 'var(--accent-amber)' : 'none'}
                    color={favoritesOnlyNav ? 'var(--accent-amber)' : 'currentColor'}
                    aria-hidden="true"
                  />
                  <span>{favoritesOnlyNav ? 'Step Favorites' : 'Step Only'}</span>
                  {favoritesOnlyNav && <Check size={11} strokeWidth={2} aria-hidden="true" />}
                </button>
              )}
            </div>

            {doc.favorites.length === 0 ? (
              <div
                style={{
                  padding: 12,
                  borderRadius: 'var(--radius-md)',
                  background: 'var(--bg-surface-2)',
                  border: '1px dashed var(--border-subtle)',
                  fontSize: 11.5,
                  color: 'var(--text-muted)',
                  lineHeight: 1.5,
                }}
              >
                Click the Star icon on any slide thumbnail (or press <strong>Shift+S</strong>) to shortlist selected slides from large decks here.
              </div>
            ) : (
              doc.slides.map((slide, idx) => {
                if (!doc.favorites.includes(slide.id)) return null;
                const isActive = idx === activeSlideIndex;
                const thumbW = Math.max(108, width - 38);
                return (
                  <div
                    key={slide.id}
                    role="button"
                    tabIndex={0}
                    onClick={() => onSelectSlide(idx, 'single')}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') onSelectSlide(idx, 'single');
                    }}
                    className={`sf-thumb-card ${isActive ? 'active' : ''}`}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 11 }}>
                      <span
                        className="sf-tabular"
                        style={{ fontWeight: 600, fontSize: 10.5, color: isActive ? 'var(--accent-primary)' : 'var(--text-muted)' }}
                      >
                        #{idx + 1} · {slide.title}
                      </span>
                      <div style={{ display: 'flex', gap: 2 }}>
                        {onCompareSlide && (
                          <button
                            type="button"
                            className="sf-btn sf-icon-btn"
                            style={{ minWidth: 19, minHeight: 19, padding: 2 }}
                            onClick={(e) => {
                              e.stopPropagation();
                              onCompareSlide(idx);
                            }}
                            title="Open in Split Comparison (Right pane)"
                          >
                            <Columns2 size={11} aria-hidden="true" />
                          </button>
                        )}
                        <button
                          type="button"
                          className="sf-btn sf-icon-btn"
                          style={{ minWidth: 19, minHeight: 19, padding: 2 }}
                          onClick={(e) => {
                            e.stopPropagation();
                            onToggleFavorite(slide.id);
                          }}
                          title="Remove from Favorites"
                        >
                          <Star size={11} fill="var(--accent-amber)" color="var(--accent-amber)" aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                    <div className="sf-thumb-frame">
                      <SlideThumbnail
                        doc={doc}
                        slide={slide}
                        renderer={renderer}
                        width={thumbW}
                        annotations={annotationsBySlide[slide.id]}
                      />
                    </div>
                  </div>
                );
              })
            )}
          </div>
        )}

        {tab === 'search' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <input
              type="search"
              className="sf-input"
              placeholder="Search slides, notes & Arabic text…"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              aria-label="Search presentation text"
            />
            <div className="sf-segmented" style={{ width: '100%' }}>
              <button
                type="button"
                className="sf-segmented-btn"
                aria-pressed={searchScope === 'all'}
                onClick={() => setSearchScope('all')}
                style={{ flex: 1 }}
              >
                All Slides
              </button>
              <button
                type="button"
                className="sf-segmented-btn"
                aria-pressed={searchScope === 'current'}
                onClick={() => setSearchScope('current')}
                style={{ flex: 1 }}
              >
                Current Slide
              </button>
            </div>
            {searchQuery.trim() && (
              <div className="sf-tabular" style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                {searchHits.length} match{searchHits.length === 1 ? '' : 'es'}
              </div>
            )}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
              {searchHits.map((hit, i) => (
                <button
                  key={`${hit.slideId}-${i}`}
                  type="button"
                  onClick={() => onSelectSlide(hit.slideIndex, 'single')}
                  style={{
                    textAlign: 'left',
                    background: 'var(--bg-surface-2)',
                    border: '1px solid var(--border-hairline)',
                    borderRadius: 'var(--radius-sm)',
                    padding: '7px 9px',
                    cursor: 'pointer',
                  }}
                >
                  <div className="sf-tabular" style={{ fontSize: 11, fontWeight: 600, color: 'var(--accent-primary)' }}>
                    Slide {hit.slideIndex + 1} · {hit.slideTitle}
                  </div>
                  <div dir="auto" style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 2 }}>
                    {typeof hit.snippetHighlightStart === 'number' &&
                    typeof hit.snippetHighlightEnd === 'number' &&
                    hit.snippetHighlightEnd > hit.snippetHighlightStart ? (
                      <>
                        {hit.snippet.slice(0, hit.snippetHighlightStart)}
                        <mark
                          style={{
                            background: 'rgba(250, 204, 21, 0.34)',
                            color: 'inherit',
                            fontWeight: 700,
                            borderRadius: 2,
                            padding: '0 2px',
                          }}
                        >
                          {hit.snippet.slice(hit.snippetHighlightStart, hit.snippetHighlightEnd)}
                        </mark>
                        {hit.snippet.slice(hit.snippetHighlightEnd)}
                      </>
                    ) : (
                      hit.snippet
                    )}
                  </div>
                </button>
              ))}
            </div>
          </div>
        )}

        {tab === 'outline' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            {isEdit && (
              <div className="sf-dialog-card" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <span className="sf-section-title">Create Section</span>
                <div style={{ display: 'flex', gap: 4 }}>
                  <input
                    className="sf-input"
                    placeholder="Section name…"
                    value={sectionNameInput}
                    onChange={(e) => setSectionNameInput(e.target.value)}
                    style={{ flex: 1 }}
                  />
                  <button
                    type="button"
                    className="sf-btn sf-btn-primary"
                    onClick={() => {
                      onCreateSection(sectionNameInput || 'Section', selectedSlideIds);
                      setSectionNameInput('');
                    }}
                    title="Assign selected slides to new section"
                  >
                    <FolderPlus size={13} aria-hidden="true" />
                  </button>
                </div>
              </div>
            )}

            {isEdit && otherOpenDocs.length > 0 && (
              <div className="sf-dialog-card" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <span className="sf-section-title">Move Slides to Presentation</span>
                <select
                  className="sf-select"
                  value={moveTargetDocId}
                  onChange={(e) => setMoveTargetDocId(e.target.value)}
                >
                  <option value="">Choose open deck…</option>
                  {otherOpenDocs.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.title}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className="sf-btn sf-btn-outline"
                  disabled={!moveTargetDocId}
                  onClick={() => {
                    if (moveTargetDocId) onMoveSlidesToDoc(selectedSlideIds, moveTargetDocId);
                  }}
                >
                  <ArrowRightLeft size={13} aria-hidden="true" />
                  <span>Move {selectedSlideIds.length} Slide(s)</span>
                </button>
              </div>
            )}

            <div>
              <div className="sf-section-title" style={{ marginBottom: 6 }}>
                Bookmarks &amp; Favorites
              </div>
              {doc.slides
                .filter((s) => doc.bookmarks.includes(s.id) || doc.favorites.includes(s.id))
                .map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => onSelectSlide(s.index, 'single')}
                    className="sf-btn sf-tabular"
                    style={{ width: '100%', justifyContent: 'space-between', marginBottom: 2 }}
                  >
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
                      {s.index + 1}. {s.title}
                    </span>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                      {doc.bookmarks.includes(s.id) && (
                        <Bookmark size={11} fill="var(--accent-primary)" color="var(--accent-primary)" aria-hidden="true" />
                      )}
                      {doc.favorites.includes(s.id) && (
                        <Star size={11} fill="var(--accent-amber)" color="var(--accent-amber)" aria-hidden="true" />
                      )}
                    </span>
                  </button>
                ))}
            </div>

            <div>
              <div className="sf-section-title" style={{ marginBottom: 6 }}>
                Presentation Outline
              </div>
              {doc.slides.map((s, idx) => (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => onSelectSlide(idx, 'single')}
                  className={`sf-btn sf-tabular ${idx === activeSlideIndex ? 'active' : ''}`}
                  style={{ width: '100%', justifyContent: 'flex-start', marginBottom: 2 }}
                >
                  <span style={{ color: 'var(--text-muted)', width: 22, textAlign: 'left', flexShrink: 0 }}>{idx + 1}.</span>
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{s.title}</span>
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
      )}

      {contextMenu && (
        <div
          role="menu"
          aria-label="Slide actions"
          onMouseLeave={() => setContextMenu(null)}
          className="sf-menu"
          style={{
            position: 'fixed',
            left: contextMenu.x,
            top: contextMenu.y,
            minWidth: 176,
            zIndex: 90,
          }}
        >
          <button
            type="button"
            role="menuitem"
            className="sf-menu-item"
            onClick={() => {
              onAddSlide('titleAndContent');
              setContextMenu(null);
            }}
          >
            Add Slide After
          </button>
          <button
            type="button"
            role="menuitem"
            className="sf-menu-item"
            onClick={() => {
              onDuplicateSlides(selectedSlideIds);
              setContextMenu(null);
            }}
          >
            Duplicate Slide(s)
          </button>
          <button
            type="button"
            role="menuitem"
            className="sf-menu-item"
            onClick={() => {
              const target = doc.slides[contextMenu.idx];
              if (target) {
                setRenamingSlideId(target.id);
                setRenameValue(target.title);
              }
              setContextMenu(null);
            }}
          >
            Rename Slide
          </button>
          <button
            type="button"
            role="menuitem"
            className="sf-menu-item"
            onClick={() => {
              const allHidden = doc.slides
                .filter((s) => selectedSlideIds.includes(s.id))
                .every((s) => s.hidden);
              onToggleHideSlides(selectedSlideIds, !allHidden);
              setContextMenu(null);
            }}
          >
            Hide / Show Slide
          </button>
          <button
            type="button"
            role="menuitem"
            className="sf-menu-item"
            onClick={() => {
              onCopySlides(selectedSlideIds);
              setContextMenu(null);
            }}
          >
            Copy Slide(s)
          </button>
          {canPasteSlides && (
            <button
              type="button"
              role="menuitem"
              className="sf-menu-item"
              onClick={() => {
                onPasteSlides();
                setContextMenu(null);
              }}
            >
              Paste Slide(s)
            </button>
          )}
          <hr className="sf-menu-divider" />
          <button
            type="button"
            role="menuitem"
            className="sf-btn sf-btn-danger"
            style={{ justifyContent: 'flex-start', width: '100%' }}
            onClick={() => {
              onDeleteSlides(selectedSlideIds);
              setContextMenu(null);
            }}
          >
            Delete Slide(s)
          </button>
        </div>
      )}
    </aside>
  );
});
