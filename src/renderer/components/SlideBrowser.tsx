import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CopyPlus,
  Eye,
  EyeOff,
  Grid,
  List,
  Maximize2,
  Rows3,
  Star,
} from 'lucide-react';
import type { AnnotationItem, SlideFlowDocument, SlideModel } from '@shared/documentModel';
import type { SlideRenderer } from '@engine/renderer/slideRenderer';
import { extractSlideTitle } from '@engine/document/searchEngine';
import { SlideThumbnail } from './SlideThumbnail';

export type SlideBrowserViewMode = 'grid' | 'filmstrip' | 'compact';
export type SlideBrowserSize = 'small' | 'medium' | 'large';

export interface VirtualWindowInput {
  totalItems: number;
  columns: number;
  scrollOffset: number;
  viewportExtent: number;
  itemMainExtent: number;
  overscanRows?: number;
}

export interface VirtualWindowResult {
  totalRows: number;
  startRow: number;
  endRow: number;
  startIndex: number;
  endIndex: number;
  offsetBeforePx: number;
  totalExtentPx: number;
}

/**
 * Pure windowed virtualization calculator for both vertical grids/lists and horizontal filmstrips.
 */
export function computeVirtualizedWindow(input: VirtualWindowInput): VirtualWindowResult {
  const total = Math.max(0, input.totalItems);
  const cols = Math.max(1, Math.floor(input.columns));
  const rowExtent = Math.max(16, input.itemMainExtent);
  const totalRows = Math.ceil(total / cols);
  if (total === 0 || totalRows === 0) {
    return {
      totalRows: 0,
      startRow: 0,
      endRow: -1,
      startIndex: 0,
      endIndex: -1,
      offsetBeforePx: 0,
      totalExtentPx: 0,
    };
  }
  const overscan = Math.max(1, input.overscanRows ?? 2);
  const visibleStartRow = Math.floor(Math.max(0, input.scrollOffset) / rowExtent);
  const visibleEndRow = Math.floor(
    Math.max(0, input.scrollOffset + Math.max(rowExtent, input.viewportExtent)) / rowExtent
  );
  const startRow = Math.max(0, visibleStartRow - overscan);
  const endRow = Math.min(totalRows - 1, visibleEndRow + overscan);
  const startIndex = startRow * cols;
  const endIndex = Math.min(total - 1, (endRow + 1) * cols - 1);
  return {
    totalRows,
    startRow,
    endRow,
    startIndex,
    endIndex,
    offsetBeforePx: startRow * rowExtent,
    totalExtentPx: totalRows * rowExtent,
  };
}

export function isSlideOrganizationAllowed(doc: SlideFlowDocument): {
  allowed: boolean;
  reason?: string;
} {
  if (doc.sourceFormat === 'pdf') {
    return { allowed: false, reason: 'PDF page order is read-only' };
  }
  if (doc.sourceFormat === 'ppt' || doc.sourceFormat === 'pptm') {
    return {
      allowed: false,
      reason: `Legacy ${doc.sourceFormat.toUpperCase()} structure is read-only`,
    };
  }
  return { allowed: true };
}

export interface SlideBrowserProps {
  doc: SlideFlowDocument;
  renderer: SlideRenderer;
  activeSlideIndex: number;
  previewSlideIndex?: number | null;
  selectedSlideIds?: string[];
  annotationsBySlide: Record<string, AnnotationItem[]>;
  viewMode?: SlideBrowserViewMode;
  onChangeViewMode?: (mode: SlideBrowserViewMode) => void;
  direction?: 'vertical' | 'horizontal';
  thumbnailSize?: SlideBrowserSize;
  onChangeThumbnailSize?: (size: SlideBrowserSize) => void;
  allowOrganize?: boolean;
  indices?: number[];
  searchMatchedIndices?: Set<number>;
  showControls?: boolean;
  onSelectLiveSlide: (index: number, multiMode?: 'single' | 'toggle' | 'range') => void;
  onPreviewSlide?: (index: number) => void;
  onSendPreviewLive?: (index: number) => void;
  onOpenFullScreenBrowser?: () => void;
  onReorderSlides?: (movingIds: string[], targetIndex: number) => void;
  onDuplicateSlides?: (slideIds: string[]) => void;
  onToggleHideSlides?: (slideIds: string[], hidden: boolean) => void;
  onToggleFavorite?: (slideId: string) => void;
}

const SIZE_WIDTH_MAP: Record<SlideBrowserSize, number> = {
  small: 112,
  medium: 164,
  large: 236,
};

export const SlideBrowser: React.FC<SlideBrowserProps> = React.memo(({
  doc,
  renderer,
  activeSlideIndex,
  previewSlideIndex = null,
  selectedSlideIds = [],
  annotationsBySlide,
  viewMode: controlledViewMode,
  onChangeViewMode,
  direction = 'vertical',
  thumbnailSize: controlledSize,
  onChangeThumbnailSize,
  allowOrganize = true,
  indices,
  searchMatchedIndices,
  showControls = true,
  onSelectLiveSlide,
  onPreviewSlide,
  onSendPreviewLive,
  onOpenFullScreenBrowser,
  onReorderSlides,
  onDuplicateSlides,
  onToggleHideSlides,
  onToggleFavorite,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [localViewMode, setLocalViewMode] = useState<SlideBrowserViewMode>(
    direction === 'horizontal' ? 'filmstrip' : 'grid'
  );
  const [localSize, setLocalSize] = useState<SlideBrowserSize>('medium');
  const viewMode = controlledViewMode ?? localViewMode;
  const thumbSize = controlledSize ?? localSize;

  const setViewMode = (m: SlideBrowserViewMode) => {
    setLocalViewMode(m);
    onChangeViewMode?.(m);
  };
  const setThumbSize = (s: SlideBrowserSize) => {
    setLocalSize(s);
    onChangeThumbnailSize?.(s);
  };

  const [containerRect, setContainerRect] = useState({ width: 320, height: 540 });
  const [scrollOffset, setScrollOffset] = useState(0);
  const [dragSlideId, setDragSlideId] = useState<string | null>(null);
  const [dropTargetIdx, setDropTargetIdx] = useState<number | null>(null);

  const visibleIndices = useMemo(
    () => indices ?? doc.slides.map((_, idx) => idx),
    [indices, doc.slides]
  );

  const orgGuard = useMemo(() => isSlideOrganizationAllowed(doc), [doc]);
  const canEditOrder = allowOrganize && orgGuard.allowed && !indices;

  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        setContainerRect({
          width: Math.max(120, Math.round(entry.contentRect.width)),
          height: Math.max(120, Math.round(entry.contentRect.height)),
        });
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const isHorizontalStrip = direction === 'horizontal' && viewMode === 'filmstrip';
  const aspect = doc.slideHeight / Math.max(1, doc.slideWidth);

  const thumbWidth = useMemo(() => {
    if (viewMode === 'filmstrip' && direction === 'vertical') {
      return Math.max(96, Math.min(240, containerRect.width - 28));
    }
    if (isHorizontalStrip) {
      return thumbSize === 'small' ? 112 : thumbSize === 'large' ? 196 : 148;
    }
    return SIZE_WIDTH_MAP[thumbSize];
  }, [viewMode, direction, containerRect.width, isHorizontalStrip, thumbSize]);

  const gap = 8;
  const cardWidth = thumbWidth + 12;
  const columns =
    viewMode === 'grid'
      ? Math.max(1, Math.floor((containerRect.width - 12) / (cardWidth + gap)))
      : 1;

  const actualGridThumbW =
    viewMode === 'grid' && columns >= 1
      ? Math.max(88, Math.floor((containerRect.width - 16 - (columns - 1) * gap) / columns) - 12)
      : thumbWidth;

  const itemMainExtent = useMemo(() => {
    if (viewMode === 'compact') return 42;
    if (isHorizontalStrip) return actualGridThumbW + 18;
    return Math.round(actualGridThumbW * aspect) + 42 + gap;
  }, [viewMode, isHorizontalStrip, actualGridThumbW, aspect]);

  const virt = useMemo(
    () =>
      computeVirtualizedWindow({
        totalItems: visibleIndices.length,
        columns,
        scrollOffset,
        viewportExtent: isHorizontalStrip ? containerRect.width : containerRect.height,
        itemMainExtent,
        overscanRows: 3,
      }),
    [
      visibleIndices.length,
      columns,
      scrollOffset,
      isHorizontalStrip,
      containerRect.width,
      containerRect.height,
      itemMainExtent,
    ]
  );

  const handleScroll = useCallback(
    (e: React.UIEvent<HTMLDivElement>) => {
      const target = e.currentTarget;
      setScrollOffset(isHorizontalStrip ? target.scrollLeft : target.scrollTop);
    },
    [isHorizontalStrip]
  );

  const renderCard = (slideIdx: number) => {
    const slide: SlideModel | undefined = doc.slides[slideIdx];
    if (!slide) return null;
    const isLive = slideIdx === activeSlideIndex;
    const isPreview = previewSlideIndex !== null && slideIdx === previewSlideIndex && !isLive;
    const isSelected = selectedSlideIds.includes(slide.id);
    const isMatch = searchMatchedIndices?.has(slideIdx) ?? false;
    const isFav = doc.favorites.includes(slide.id);
    const annCount = annotationsBySlide[slide.id]?.length ?? 0;
    const title = extractSlideTitle(slide);

    if (viewMode === 'compact') {
      return (
        <div
          key={slide.id}
          role="button"
          tabIndex={0}
          onClick={(e) => {
            if (onPreviewSlide && e.altKey) onPreviewSlide(slideIdx);
            else onSelectLiveSlide(slideIdx, e.metaKey || e.ctrlKey ? 'toggle' : e.shiftKey ? 'range' : 'single');
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              onSelectLiveSlide(slideIdx, 'single');
            }
          }}
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            padding: '6px 8px',
            minHeight: 36,
            borderRadius: 7,
            border: isLive
              ? '1.5px solid var(--accent-primary)'
              : isPreview
              ? '1.5px dashed #38bdf8'
              : isMatch
              ? '1px solid #f59e0b'
              : '1px solid var(--border-subtle)',
            background: isLive
              ? 'rgba(59, 130, 246, 0.16)'
              : isPreview
              ? 'rgba(56, 189, 248, 0.12)'
              : 'var(--bg-surface)',
            cursor: 'pointer',
            opacity: slide.hidden ? 0.55 : 1,
          }}
        >
          <span className="sf-tabular" style={{ fontSize: 11, fontWeight: 700, minWidth: 24 }}>
            {slideIdx + 1}
          </span>
          <span
            style={{
              flex: 1,
              minWidth: 0,
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
              fontSize: 12,
            }}
          >
            {title}
          </span>
          {annCount > 0 && (
            <span className="sf-badge sf-badge-accent sf-tabular" style={{ fontSize: 10 }}>
              {annCount}
            </span>
          )}
          {slide.hidden && <EyeOff size={12} aria-label="Hidden slide" />}
          {isFav && <Star size={12} fill="#f59e0b" color="#f59e0b" aria-label="Favorite slide" />}
        </div>
      );
    }

    return (
      <div
        key={slide.id}
        draggable={canEditOrder}
        onDragStart={(e) => {
          if (!canEditOrder) return;
          setDragSlideId(slide.id);
          e.dataTransfer.effectAllowed = 'move';
        }}
        onDragOver={(e) => {
          if (!canEditOrder || !dragSlideId) return;
          e.preventDefault();
          setDropTargetIdx(slideIdx);
        }}
        onDrop={(e) => {
          if (!canEditOrder || !dragSlideId || !onReorderSlides) return;
          e.preventDefault();
          onReorderSlides([dragSlideId], slideIdx);
          setDragSlideId(null);
          setDropTargetIdx(null);
        }}
        onDragEnd={() => {
          setDragSlideId(null);
          setDropTargetIdx(null);
        }}
        style={{
          position: 'relative',
          padding: 5,
          borderRadius: 8,
          border:
            dropTargetIdx === slideIdx
              ? '2px solid #22c55e'
              : isLive
              ? '2px solid var(--accent-primary)'
              : isPreview
              ? '2px dashed #38bdf8'
              : isSelected
              ? '1.5px solid var(--border-strong)'
              : isMatch
              ? '1.5px solid #f59e0b'
              : '1px solid var(--border-subtle)',
          background: isLive
            ? 'rgba(59, 130, 246, 0.14)'
            : isPreview
            ? 'rgba(56, 189, 248, 0.10)'
            : 'var(--bg-surface)',
          opacity: slide.hidden ? 0.56 : 1,
          cursor: 'pointer',
          display: 'flex',
          flexDirection: 'column',
          gap: 4,
          flexShrink: 0,
          width: isHorizontalStrip ? actualGridThumbW + 12 : undefined,
        }}
        onClick={(e) => {
          if (onPreviewSlide && e.altKey) {
            onPreviewSlide(slideIdx);
          } else {
            onSelectLiveSlide(
              slideIdx,
              e.metaKey || e.ctrlKey ? 'toggle' : e.shiftKey ? 'range' : 'single'
            );
          }
        }}
      >
        <div style={{ position: 'relative', display: 'flex', justifyContent: 'center' }}>
          <SlideThumbnail
            doc={doc}
            slide={slide}
            renderer={renderer}
            width={actualGridThumbW}
            annotations={annotationsBySlide[slide.id]}
          />
          {isLive && (
            <span
              style={{
                position: 'absolute',
                top: 4,
                left: 4,
                fontSize: 9.5,
                fontWeight: 700,
                padding: '1px 5px',
                borderRadius: 4,
                background: 'var(--accent-primary)',
                color: '#fff',
              }}
            >
              LIVE
            </span>
          )}
          {isPreview && (
            <span
              style={{
                position: 'absolute',
                top: 4,
                left: 4,
                fontSize: 9.5,
                fontWeight: 700,
                padding: '1px 5px',
                borderRadius: 4,
                background: '#0284c7',
                color: '#fff',
              }}
            >
              PREVIEW
            </span>
          )}
          {annCount > 0 && (
            <span
              className="sf-tabular"
              style={{
                position: 'absolute',
                top: 4,
                right: 4,
                fontSize: 9.5,
                fontWeight: 700,
                padding: '1px 5px',
                borderRadius: 4,
                background: 'rgba(15, 23, 42, 0.78)',
                color: '#f8fafc',
              }}
              title={`${annCount} annotation(s)`}
            >
              {annCount}
            </span>
          )}
        </div>

        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 4,
            fontSize: 11,
          }}
        >
          <span
            className="sf-tabular"
            style={{
              fontWeight: isLive ? 700 : 500,
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
            title={title}
          >
            {slideIdx + 1}. {title}
          </span>

          <div
            style={{ display: 'flex', alignItems: 'center', gap: 2, flexShrink: 0 }}
            onClick={(e) => e.stopPropagation()}
          >
            {onPreviewSlide && !isLive && (
              <button
                type="button"
                className="sf-btn sf-icon-btn"
                style={{ minHeight: 20, minWidth: 20, padding: 2 }}
                title="Preview slide without changing Live output"
                onClick={() => onPreviewSlide(slideIdx)}
                aria-label={`Preview slide ${slideIdx + 1}`}
              >
                <Eye size={11} aria-hidden="true" />
              </button>
            )}
            {isPreview && onSendPreviewLive && (
              <button
                type="button"
                className="sf-btn sf-btn-primary"
                style={{ fontSize: 9.5, padding: '1px 5px', minHeight: 20 }}
                onClick={() => onSendPreviewLive(slideIdx)}
              >
                Go Live
              </button>
            )}
            {onToggleFavorite && (
              <button
                type="button"
                className="sf-btn sf-icon-btn"
                style={{ minHeight: 20, minWidth: 20, padding: 2 }}
                title="Toggle favorite"
                onClick={() => onToggleFavorite(slide.id)}
                aria-label="Toggle favorite slide"
              >
                <Star
                  size={11}
                  fill={isFav ? '#f59e0b' : 'none'}
                  color={isFav ? '#f59e0b' : 'currentColor'}
                />
              </button>
            )}
            {canEditOrder && onDuplicateSlides && (
              <button
                type="button"
                className="sf-btn sf-icon-btn"
                style={{ minHeight: 20, minWidth: 20, padding: 2 }}
                title="Duplicate slide"
                onClick={() => onDuplicateSlides([slide.id])}
                aria-label={`Duplicate slide ${slideIdx + 1}`}
              >
                <CopyPlus size={11} aria-hidden="true" />
              </button>
            )}
            {canEditOrder && onToggleHideSlides && (
              <button
                type="button"
                className="sf-btn sf-icon-btn"
                style={{ minHeight: 20, minWidth: 20, padding: 2 }}
                title={slide.hidden ? 'Unhide slide' : 'Hide slide'}
                onClick={() => onToggleHideSlides([slide.id], !slide.hidden)}
                aria-label={slide.hidden ? 'Unhide slide' : 'Hide slide'}
              >
                <EyeOff size={11} aria-hidden="true" />
              </button>
            )}
          </div>
        </div>
      </div>
    );
  };

  const renderedSlice =
    virt.endIndex >= virt.startIndex
      ? visibleIndices.slice(virt.startIndex, virt.endIndex + 1)
      : [];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }}>
      {showControls && (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 4,
            padding: '4px 6px',
            borderBottom: '1px solid var(--border-hairline)',
          }}
        >
          <div className="sf-segmented">
            <button
              type="button"
              className={viewMode === 'filmstrip' ? 'active' : ''}
              onClick={() => setViewMode('filmstrip')}
              title="Filmstrip View"
              aria-label="Filmstrip View"
            >
              <Rows3 size={12} aria-hidden="true" />
            </button>
            <button
              type="button"
              className={viewMode === 'grid' ? 'active' : ''}
              onClick={() => setViewMode('grid')}
              title="Grid View"
              aria-label="Grid View"
            >
              <Grid size={12} aria-hidden="true" />
            </button>
            <button
              type="button"
              className={viewMode === 'compact' ? 'active' : ''}
              onClick={() => setViewMode('compact')}
              title="Compact List View"
              aria-label="Compact View"
            >
              <List size={12} aria-hidden="true" />
            </button>
          </div>

          {viewMode !== 'compact' && (
            <div className="sf-segmented" title="Thumbnail Size">
              {(['small', 'medium', 'large'] as SlideBrowserSize[]).map((sz) => (
                <button
                  key={sz}
                  type="button"
                  className={thumbSize === sz ? 'active' : ''}
                  onClick={() => setThumbSize(sz)}
                  style={{ fontSize: 10.5, padding: '1px 6px' }}
                >
                  {sz === 'small' ? 'S' : sz === 'medium' ? 'M' : 'L'}
                </button>
              ))}
            </div>
          )}

          {onOpenFullScreenBrowser && (
            <button
              type="button"
              className="sf-btn sf-icon-btn"
              onClick={onOpenFullScreenBrowser}
              title="Full-Screen Slide Browser (Shift+G)"
              aria-label="Full-Screen Slide Browser"
              style={{ minHeight: 24, minWidth: 24 }}
            >
              <Maximize2 size={12} aria-hidden="true" />
            </button>
          )}
        </div>
      )}

      {allowOrganize && !orgGuard.allowed && (
        <div
          style={{
            fontSize: 10.5,
            color: 'var(--text-muted)',
            padding: '4px 8px',
            borderBottom: '1px solid var(--border-hairline)',
          }}
        >
          {orgGuard.reason}
        </div>
      )}

      <div
        ref={containerRef}
        onScroll={handleScroll}
        style={{
          flex: 1,
          minHeight: 0,
          overflowX: isHorizontalStrip ? 'auto' : 'hidden',
          overflowY: isHorizontalStrip ? 'hidden' : 'auto',
          padding: 6,
          position: 'relative',
        }}
      >
        {isHorizontalStrip ? (
          <div
            style={{
              width: Math.max(virt.totalExtentPx, 100),
              height: '100%',
              position: 'relative',
              display: 'flex',
              alignItems: 'center',
            }}
          >
            <div
              style={{
                display: 'flex',
                gap,
                transform: `translateX(${virt.offsetBeforePx}px)`,
              }}
            >
              {renderedSlice.map((slideIdx) => renderCard(slideIdx))}
            </div>
          </div>
        ) : (
          <div style={{ height: Math.max(virt.totalExtentPx, 40), position: 'relative' }}>
            <div
              style={{
                transform: `translateY(${virt.offsetBeforePx}px)`,
                display: 'grid',
                gridTemplateColumns:
                  viewMode === 'grid' ? `repeat(${columns}, minmax(0, 1fr))` : 'minmax(0, 1fr)',
                gap,
              }}
            >
              {renderedSlice.map((slideIdx) => renderCard(slideIdx))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
});
