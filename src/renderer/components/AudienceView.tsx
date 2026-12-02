import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  CircleDot,
  Eraser,
  Highlighter,
  MousePointer,
  Pen,
  SlidersHorizontal,
  Sparkles,
  Sun,
  Trash2,
  Undo2,
  X,
} from 'lucide-react';
import type { AnnotationItem, AnnotationTool, SlideFlowDocument } from '@shared/documentModel';
import type { AudienceSyncPayload, LivePresenterState } from '@shared/ipc';
import { DEFAULT_APP_SETTINGS, type AppSettings } from '@shared/settings';
import { DEFAULT_ANNOTATION_SETTINGS, type AnnotationToolSettings } from '@engine/annotations/annotationEngine';
import { getPdfBundle, registerPdfBundleForDoc } from '@engine/parser/pdfParser';
import { SlideRenderer } from '@engine/renderer/slideRenderer';
import { fitSlide, fromNormalizedViewport, toNormalizedViewport, type ViewportState } from '@engine/zoom/zoomEngine';
import { SlideCanvas } from './SlideCanvas';

function parseAudienceHashParams(): { displayId: number; initialInteractive: boolean } {
  const hash = window.location.hash || '';
  const qIdx = hash.indexOf('?');
  if (qIdx < 0) return { displayId: 0, initialInteractive: false };
  const params = new URLSearchParams(hash.slice(qIdx + 1));
  const displayId = Number(params.get('displayId') ?? '0') || 0;
  const initialInteractive = params.get('interactive') === '1';
  return { displayId, initialInteractive };
}

/**
 * Audience-Facing Display Window.
 * Stays distraction-free on projectors, and supports live bi-directional Smart Board
 * ink, focus cutouts, zoom/pan, and slide control when enabled as an Interactive display.
 */
export const AudienceView: React.FC = () => {
  const [{ displayId, initialInteractive }] = useState(() => parseAudienceHashParams());
  const [doc, setDoc] = useState<SlideFlowDocument | null>(null);
  const [annotationsBySlide, setAnnotationsBySlide] = useState<Record<string, AnnotationItem[]>>({});
  const [pState, setPState] = useState<LivePresenterState | null>(null);
  const [smartBoardSettings, setSmartBoardSettings] = useState<AppSettings['smartBoard']>(DEFAULT_APP_SETTINGS.smartBoard);
  const [boardOpen, setBoardOpen] = useState(false);
  const [pdfReadyTick, setPdfReadyTick] = useState(0);
  const [annSettings, setAnnSettings] = useState<AnnotationToolSettings>(DEFAULT_ANNOTATION_SETTINGS);
  const [frozenSnapshot, setFrozenSnapshot] = useState<{
    doc: SlideFlowDocument | null;
    annotations: Record<string, AnnotationItem[]>;
    pState: LivePresenterState;
  } | null>(null);

  const renderer = useMemo(() => new SlideRenderer(), []);
  const [windowSize, setWindowSize] = useState(() => ({
    w: window.innerWidth || 1280,
    h: window.innerHeight || 720,
  }));

  const docRef = useRef<SlideFlowDocument | null>(null);
  const annotationsRef = useRef<Record<string, AnnotationItem[]>>({});
  const pStateRef = useRef<LivePresenterState | null>(null);
  const prevOutputRef = useRef<string>('normal');

  useEffect(() => {
    window.slideflow?.sendAudienceMetrics({ displayId, width: windowSize.w, height: windowSize.h });
  }, [displayId, windowSize.w, windowSize.h]);

  useEffect(() => {
    window.slideflow?.loadSettings().then((s) => {
      if (s?.smartBoard) setSmartBoardSettings(s.smartBoard);
    });
  }, []);

  useEffect(() => {
    const onResize = () => {
      setWindowSize({
        w: Math.max(100, window.innerWidth || 1280),
        h: Math.max(100, window.innerHeight || 720),
      });
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  useEffect(() => {
    const unsub = window.slideflow?.onAudienceSync((nextPayload: AudienceSyncPayload) => {
      const nextDoc = nextPayload.document !== undefined ? nextPayload.document : docRef.current;
      const nextAnns = nextPayload.annotations !== undefined ? nextPayload.annotations : annotationsRef.current;
      const nextOut = nextPayload.presenterState.outputState;

      if (nextOut === 'frozen' && prevOutputRef.current !== 'frozen') {
        setFrozenSnapshot({
          doc: docRef.current ?? nextDoc,
          annotations: annotationsRef.current ?? nextAnns,
          pState: pStateRef.current ?? nextPayload.presenterState,
        });
      } else if (nextOut !== 'frozen') {
        setFrozenSnapshot(null);
      }

      prevOutputRef.current = nextOut;
      if (nextPayload.document !== undefined) {
        docRef.current = nextPayload.document;
        setDoc(nextPayload.document);
      }
      if (
        nextDoc &&
        nextDoc.sourceFormat === 'pdf' &&
        nextPayload.pdfBytesBase64 &&
        !getPdfBundle(nextDoc.id)
      ) {
        try {
          const bin = atob(nextPayload.pdfBytesBase64);
          const bytes = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i++) {
            bytes[i] = bin.charCodeAt(i);
          }
          void registerPdfBundleForDoc(nextDoc, bytes).then(() => {
            setPdfReadyTick((t) => t + 1);
          });
        } catch {
          // Ignore malformed PDF transfer payload
        }
      }
      if (nextPayload.annotations !== undefined) {
        annotationsRef.current = nextPayload.annotations;
        setAnnotationsBySlide(nextPayload.annotations);
      }
      pStateRef.current = nextPayload.presenterState;
      setPState(nextPayload.presenterState);
    });
    window.slideflow?.notifyAudienceReady();
    return () => {
      unsub?.();
    };
  }, []);

  const isFrozen = pState?.outputState === 'frozen' && frozenSnapshot;
  const rawDoc = isFrozen ? frozenSnapshot.doc : doc;
  const effDoc = useMemo(
    () => (rawDoc && pdfReadyTick > 0 ? { ...rawDoc } : rawDoc),
    [rawDoc, pdfReadyTick]
  );
  const effAnns = isFrozen ? frozenSnapshot.annotations : annotationsBySlide;
  const effPState = isFrozen ? frozenSnapshot.pState : pState;

  const isInteractive = Boolean(
    !isFrozen &&
      (effPState?.interactiveDisplayIds
        ? effPState.interactiveDisplayIds.includes(displayId)
        : initialInteractive)
  );

  const isSplit = Boolean(effPState?.splitCompare?.active && !effPState?.whiteboard?.active);
  const paneW = isSplit ? Math.max(100, Math.floor(windowSize.w / 2)) : windowSize.w;

  const audienceViewport: ViewportState = useMemo(() => {
    if (!effDoc) {
      return fitSlide(paneW, windowSize.h, 960, 540, 0);
    }
    if (effPState?.mirrorMode && effPState.normalizedViewport) {
      return fromNormalizedViewport(
        effPState.normalizedViewport,
        paneW,
        windowSize.h,
        effDoc.slideWidth,
        effDoc.slideHeight,
        0
      );
    }
    return fitSlide(paneW, windowSize.h, effDoc.slideWidth, effDoc.slideHeight, 0);
  }, [effDoc, effPState?.mirrorMode, effPState?.normalizedViewport, paneW, windowSize.h]);

  const compareAudienceViewport: ViewportState = useMemo(() => {
    if (!effDoc) {
      return fitSlide(paneW, windowSize.h, 960, 540, 0);
    }
    if (effPState?.splitCompare?.linkZoomPan) {
      return audienceViewport;
    }
    if (effPState?.mirrorMode && effPState.compareNormalizedViewport) {
      return fromNormalizedViewport(
        effPState.compareNormalizedViewport,
        paneW,
        windowSize.h,
        effDoc.slideWidth,
        effDoc.slideHeight,
        0
      );
    }
    return fitSlide(paneW, windowSize.h, effDoc.slideWidth, effDoc.slideHeight, 0);
  }, [
    effDoc,
    effPState?.splitCompare?.linkZoomPan,
    effPState?.mirrorMode,
    effPState?.compareNormalizedViewport,
    audienceViewport,
    paneW,
    windowSize.h,
  ]);

  const sendLocalViewport = useCallback(
    (nextVp: ViewportState) => {
      if (!isInteractive || !effDoc) return;
      window.slideflow?.sendAudienceInput({
        type: 'viewport',
        normalizedViewport: toNormalizedViewport(nextVp, effDoc.slideWidth, effDoc.slideHeight, 0),
      });
    },
    [isInteractive, effDoc]
  );

  if (!effDoc || !effPState) {
    return (
      <div
        style={{
          width: '100vw',
          height: '100vh',
          background: 'var(--bg-canvas)',
          color: 'var(--text-muted)',
          display: 'grid',
          placeItems: 'center',
          fontSize: 14,
          fontWeight: 500,
          letterSpacing: '-0.01em',
        }}
      >
        SlideFlow Audience Display Ready
      </div>
    );
  }

  if (pState?.outputState === 'black') {
    return <div style={{ width: '100vw', height: '100vh', background: '#000000' }} />;
  }
  if (pState?.outputState === 'white') {
    return <div style={{ width: '100vw', height: '100vh', background: '#FFFFFF' }} />;
  }

  const slide = effDoc.slides[effPState.currentSlideIndex] ?? effDoc.slides[0];
  const wbActive = Boolean(effPState.whiteboard?.active);
  const annotations = wbActive ? (effAnns['__whiteboard__'] ?? []) : (effAnns[slide.id] ?? []);
  const cmpSlide = isSplit ? (effDoc.slides[effPState.splitCompare?.compareSlideIndex ?? 0] ?? slide) : null;
  const cmpAnnotations = cmpSlide ? (effAnns[cmpSlide.id] ?? []) : [];

  const boardTools: Array<{ id: AnnotationTool; label: string; icon: React.ReactNode }> = [
    { id: 'none', label: 'Pan', icon: <MousePointer size={16} /> },
    { id: 'laser', label: 'Laser', icon: <Sparkles size={16} /> },
    { id: 'spotlight', label: 'Spotlight', icon: <Sun size={16} /> },
    { id: 'focusCircle', label: 'Focus Circle', icon: <CircleDot size={16} /> },
    { id: 'pen', label: 'Pen', icon: <Pen size={16} /> },
    { id: 'highlighter', label: 'Highlighter', icon: <Highlighter size={16} /> },
    { id: 'eraser', label: 'Eraser', icon: <Eraser size={16} /> },
  ];

  return (
    <div
      style={{
        width: '100vw',
        height: '100vh',
        background: '#000000',
        cursor: effPState.showPointer ? 'default' : 'none',
        position: 'relative',
        display: 'flex',
      }}
    >
      <div style={{ flex: 1, minWidth: 0, height: '100%', position: 'relative' }}>
        <SlideCanvas
          doc={effDoc}
          slide={slide}
          mode="audience"
          renderer={renderer}
          viewport={audienceViewport}
          onViewportChange={sendLocalViewport}
          onLiveViewportChange={sendLocalViewport}
          annotations={annotations}
          annotationSettings={isInteractive ? annSettings : undefined}
          smartBoardSettings={smartBoardSettings}
          radiologyFilter={effPState.radiologyFilter}
          hideAnnotations={effPState.annotationsVisible === false}
          whiteboard={effPState.whiteboard ?? null}
          laserPoint={effPState.showPointer ? effPState.laserPoint : null}
          spotlightPoint={effPState.showPointer ? effPState.spotlightPoint : null}
          magnifierPoint={effPState.showPointer ? effPState.magnifierPoint : null}
          onPointerActivity={
            isInteractive ? (kind, pt) => window.slideflow?.sendAudienceInput({ type: 'pointer', kind, pt }) : undefined
          }
          onAnnotationAdded={
            isInteractive
              ? (item) => window.slideflow?.sendAudienceInput({ type: 'annotation-add', item })
              : undefined
          }
          onAnnotationErased={
            isInteractive
              ? (slideId, pt, radiusPt) =>
                  window.slideflow?.sendAudienceInput({ type: 'annotation-erase', slideId, pt, radiusPt })
              : undefined
          }
          onTogglePin={
            isInteractive
              ? (slideId, itemId) => window.slideflow?.sendAudienceInput({ type: 'pin-toggle', slideId, itemId })
              : undefined
          }
          onNextSlide={isInteractive ? () => window.slideflow?.sendAudienceInput({ type: 'slide-nav', delta: 1 }) : undefined}
          onPrevSlide={isInteractive ? () => window.slideflow?.sendAudienceInput({ type: 'slide-nav', delta: -1 }) : undefined}
          readOnly={!isInteractive}
        />
      </div>

      {cmpSlide && (
        <div style={{ flex: 1, minWidth: 0, height: '100%', position: 'relative', borderLeft: '1px solid var(--border-subtle)' }}>
          <SlideCanvas
            doc={effDoc}
            slide={cmpSlide}
            mode="audience"
            renderer={renderer}
            viewport={compareAudienceViewport}
            onViewportChange={() => {}}
            annotations={cmpAnnotations}
            radiologyFilter={effPState.radiologyFilter}
            hideAnnotations={effPState.annotationsVisible === false}
            readOnly
          />
        </div>
      )}

      {/* Discreet Smart Board Touch Dock shown ONLY on displays marked Smart Board Touch ✓ */}
      {isInteractive && (
        <div
          onPointerDown={(e) => e.stopPropagation()}
          style={{
            position: 'absolute',
            left: 14,
            bottom: 14,
            zIndex: 40,
            display: 'flex',
            alignItems: 'center',
            gap: 6,
          }}
        >
          {!boardOpen ? (
            <button
              type="button"
              className="sf-btn sf-dock"
              onClick={() => setBoardOpen(true)}
              style={{
                borderRadius: 99,
                minHeight: 38,
                padding: '6px 14px',
              }}
            >
              <SlidersHorizontal size={15} aria-hidden="true" />
              <span>Board Tools</span>
            </button>
          ) : (
            <div
              className="sf-dock sf-smartboard-large"
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 4,
                padding: '6px 10px',
                flexWrap: 'wrap',
              }}
            >
              <button
                type="button"
                className="sf-btn"
                onClick={() => window.slideflow?.sendAudienceInput({ type: 'slide-nav', delta: -1 })}
                title="Previous Slide"
              >
                <ChevronLeft size={16} />
              </button>
              <button
                type="button"
                className="sf-btn"
                onClick={() => window.slideflow?.sendAudienceInput({ type: 'slide-nav', delta: 1 })}
                title="Next Slide"
              >
                <ChevronRight size={16} />
              </button>
              <span className="sf-divider-v" />
              {boardTools.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  className="sf-btn"
                  aria-pressed={annSettings.tool === t.id}
                  onClick={() => setAnnSettings((s) => ({ ...s, tool: t.id }))}
                  title={t.label}
                >
                  {t.icon}
                </button>
              ))}
              <span className="sf-divider-v" />
              <button
                type="button"
                className="sf-btn"
                onClick={() => window.slideflow?.sendAudienceInput({ type: 'annotation-undo' })}
                title="Undo"
              >
                <Undo2 size={16} />
              </button>
              <button
                type="button"
                className="sf-btn sf-btn-danger"
                onClick={() =>
                  window.slideflow?.sendAudienceInput({
                    type: 'annotation-clear',
                    slideId: wbActive ? '__whiteboard__' : slide.id,
                  })
                }
                title="Clear Slide"
              >
                <Trash2 size={16} />
              </button>
              <button
                type="button"
                className="sf-btn"
                onClick={() => setBoardOpen(false)}
                title="Minimize Smart Board Dock"
              >
                <X size={16} />
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
