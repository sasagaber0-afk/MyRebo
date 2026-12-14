import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Compass, Sparkles, X } from 'lucide-react';
import type { AppMode } from '@shared/documentModel';
import {
  computeTourPopoverPosition,
  getTourById,
  type RectLike,
  type TourId,
  type TourLang,
} from '../onboarding/tourDefinitions';

const HELP_LANG_STORAGE_KEY = 'slideflow.help.lang.v1';

export interface SpotlightTourOverlayProps {
  tourId: TourId;
  currentMode: AppMode;
  onSwitchMode?: (mode: AppMode) => void;
  onClose: () => void;
}

const MODE_LABELS: Record<AppMode, { en: string; ar: string }> = {
  reading: { en: 'Reading', ar: 'Reading (القراءة)' },
  presenter: { en: 'Presenter', ar: 'Presenter (المحاضر)' },
  smartboard: { en: 'Smart Board', ar: 'Smart Board (السبورة)' },
  edit: { en: 'Edit Mode', ar: 'Edit Mode (التعديل)' },
};

function clampRectToViewport(rect: RectLike, viewport: { width: number; height: number }): RectLike | null {
  const left = Math.max(2, Math.min(viewport.width - 10, rect.left - 5));
  const top = Math.max(2, Math.min(viewport.height - 10, rect.top - 5));
  const right = Math.min(viewport.width - 2, Math.max(left + 8, rect.right + 5));
  const bottom = Math.min(viewport.height - 2, Math.max(top + 8, rect.bottom + 5));
  if (right <= left || bottom <= top) return null;
  return {
    left,
    top,
    right,
    bottom,
    width: right - left,
    height: bottom - top,
  };
}

function measureTourTarget(targetTourId?: string, scrollIntoViewOnHit = false): RectLike | null {
  if (!targetTourId || typeof document === 'undefined') return null;
  const el = document.querySelector(`[data-tour-id="${targetTourId}"]`) as HTMLElement | null;
  if (!el) return null;
  if (scrollIntoViewOnHit && typeof el.scrollIntoView === 'function') {
    const pre = el.getBoundingClientRect();
    const outOfView =
      pre.top < 0 ||
      pre.left < 0 ||
      pre.bottom > window.innerHeight ||
      pre.right > window.innerWidth;
    if (outOfView) {
      el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  }
  const rect = el.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return null;
  return {
    left: rect.left,
    top: rect.top,
    width: rect.width,
    height: rect.height,
    right: rect.right,
    bottom: rect.bottom,
  };
}

export const SpotlightTourOverlay: React.FC<SpotlightTourOverlayProps> = ({
  tourId,
  currentMode,
  onSwitchMode,
  onClose,
}) => {
  const tour = getTourById(tourId);
  const [stepIndex, setStepIndex] = useState(0);
  const [lang, setLang] = useState<TourLang>(() => {
    try {
      const saved = window.localStorage.getItem(HELP_LANG_STORAGE_KEY);
      if (saved === 'ar' || saved === 'en') return saved;
    } catch {
      // ignore
    }
    return 'en';
  });
  const [targetRect, setTargetRect] = useState<RectLike | null>(null);
  const [cardSize, setCardSize] = useState<{ width: number; height: number }>({ width: 368, height: 235 });
  const cardRef = useRef<HTMLDivElement | null>(null);
  const [viewport, setViewport] = useState<{ width: number; height: number }>(() => ({
    width: typeof window !== 'undefined' ? window.innerWidth : 1280,
    height: typeof window !== 'undefined' ? window.innerHeight : 800,
  }));

  useEffect(() => {
    setStepIndex(0);
  }, [tourId]);

  const currentStep = tour?.steps[stepIndex] ?? null;

  const refreshMeasurement = useCallback(
    (scrollIntoView = false) => {
      setViewport({
        width: window.innerWidth,
        height: window.innerHeight,
      });
      setTargetRect(measureTourTarget(currentStep?.targetTourId, scrollIntoView));
    },
    [currentStep?.targetTourId]
  );

  useLayoutEffect(() => {
    refreshMeasurement(true);
    let rafId = 0;
    const scheduleRefresh = () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      rafId = window.requestAnimationFrame(() => {
        rafId = 0;
        refreshMeasurement(false);
      });
    };
    const settleTimer = window.setTimeout(() => refreshMeasurement(false), 120);
    window.addEventListener('resize', scheduleRefresh);
    window.addEventListener('scroll', scheduleRefresh, true);
    return () => {
      window.clearTimeout(settleTimer);
      if (rafId) window.cancelAnimationFrame(rafId);
      window.removeEventListener('resize', scheduleRefresh);
      window.removeEventListener('scroll', scheduleRefresh, true);
    };
  }, [refreshMeasurement, currentMode, stepIndex]);

  useLayoutEffect(() => {
    const cardEl = cardRef.current;
    if (!cardEl) return;
    const updateCardRect = () => {
      const r = cardEl.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) {
        setCardSize((prev) =>
          Math.abs(prev.width - r.width) < 1 && Math.abs(prev.height - r.height) < 1
            ? prev
            : { width: Math.round(r.width), height: Math.round(r.height) }
        );
      }
    };
    updateCardRect();
    if (typeof ResizeObserver !== 'undefined') {
      const obs = new ResizeObserver(updateCardRect);
      obs.observe(cardEl);
      return () => obs.disconnect();
    }
    return undefined;
  }, [stepIndex, lang, targetRect, currentMode]);

  useEffect(() => {
    if (!tour) {
      onClose();
      return;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
        return;
      }
      if (e.key === 'Enter') {
        const tag = (e.target as HTMLElement | null)?.tagName;
        if (tag === 'BUTTON') return;
        e.preventDefault();
        e.stopPropagation();
        setStepIndex((idx) => {
          if (idx >= tour.steps.length - 1) {
            onClose();
            return idx;
          }
          return idx + 1;
        });
        return;
      }
      const rtl = lang === 'ar';
      if (e.key === 'ArrowRight') {
        e.preventDefault();
        e.stopPropagation();
        setStepIndex((idx) =>
          rtl ? Math.max(0, idx - 1) : Math.min(tour.steps.length - 1, idx + 1)
        );
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        e.stopPropagation();
        setStepIndex((idx) =>
          rtl ? Math.min(tour.steps.length - 1, idx + 1) : Math.max(0, idx - 1)
        );
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [tour, lang, onClose]);

  if (!tour || !currentStep) return null;

  const isAr = lang === 'ar';
  const totalSteps = tour.steps.length;
  const isFirst = stepIndex === 0;
  const isLast = stepIndex >= totalSteps - 1;

  const toggleLanguage = (nextLang: TourLang) => {
    setLang(nextLang);
    try {
      window.localStorage.setItem(HELP_LANG_STORAGE_KEY, nextLang);
    } catch {
      // ignore
    }
  };

  const popoverW = 368;
  const paddedRect: RectLike | null = targetRect
    ? clampRectToViewport(targetRect, viewport)
    : null;

  const pos = computeTourPopoverPosition(
    paddedRect,
    viewport,
    { width: Math.min(popoverW, cardSize.width || popoverW), height: cardSize.height || 235 },
    currentStep.placement ?? 'bottom'
  );

  const showSwitchModeBtn =
    !targetRect &&
    currentStep.recommendedMode &&
    currentStep.recommendedMode !== currentMode &&
    Boolean(onSwitchMode);

  return (
    <div
      data-testid="spotlight-tour-overlay"
      data-tour-active={tour.id}
      data-tour-step={stepIndex}
      role="dialog"
      aria-modal="true"
      aria-label={isAr ? tour.titleAr : tour.titleEn}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 1300,
        pointerEvents: 'auto',
      }}
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      {/* Lightweight Spotlight Cutout or Full Scrim */}
      {paddedRect ? (
        <div
          aria-hidden="true"
          style={{
            position: 'fixed',
            left: paddedRect.left,
            top: paddedRect.top,
            width: paddedRect.width,
            height: paddedRect.height,
            borderRadius: 8,
            border: '2px solid var(--accent-primary)',
            boxShadow: '0 0 0 9999px rgba(2, 6, 23, 0.72), 0 0 0 4px rgba(59, 130, 246, 0.28)',
            pointerEvents: 'none',
            transition: 'left 140ms ease, top 140ms ease, width 140ms ease, height 140ms ease',
          }}
        />
      ) : (
        <div
          aria-hidden="true"
          onPointerDown={() => onClose()}
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(2, 6, 23, 0.72)',
          }}
        />
      )}

      {/* Spotlight Popover Card */}
      <div
        ref={cardRef}
        className="sf-dialog-card"
        dir={isAr ? 'rtl' : 'ltr'}
        onPointerDown={(e) => e.stopPropagation()}
        style={{
          position: 'fixed',
          left: pos.left,
          top: pos.top,
          width: Math.min(popoverW, Math.max(290, viewport.width - 28)),
          borderRadius: 12,
          border: '1px solid var(--accent-primary)',
          background: 'var(--bg-surface)',
          boxShadow: 'var(--shadow-lg)',
          padding: 15,
          display: 'flex',
          flexDirection: 'column',
          gap: 10,
          zIndex: 1301,
        }}
      >
        {/* Header */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <Sparkles size={15} color="var(--accent-primary)" aria-hidden="true" />
          <span
            style={{
              flex: 1,
              fontSize: 11.5,
              fontWeight: 600,
              color: 'var(--accent-primary)',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
          >
            {isAr ? tour.titleAr : tour.titleEn} ({stepIndex + 1}/{totalSteps})
          </span>

          <div className="sf-segmented" role="group" aria-label="Tour Language">
            <button
              type="button"
              className="sf-segmented-btn"
              aria-pressed={lang === 'en'}
              onClick={() => toggleLanguage('en')}
              style={{ fontSize: 10.5, padding: '1px 6px' }}
            >
              EN
            </button>
            <button
              type="button"
              className="sf-segmented-btn"
              aria-pressed={lang === 'ar'}
              onClick={() => toggleLanguage('ar')}
              style={{ fontSize: 10.5, padding: '1px 6px' }}
            >
              عربي
            </button>
          </div>

          <button
            type="button"
            className="sf-btn sf-icon-btn"
            aria-label={isAr ? 'إغلاق الجولة' : 'Close Spotlight Tour'}
            onClick={onClose}
            style={{ minWidth: 24, minHeight: 24 }}
          >
            <X size={14} aria-hidden="true" />
          </button>
        </div>

        {/* Title & Body */}
        <div>
          <h3 style={{ margin: 0, fontSize: 14.5, fontWeight: 700, color: 'var(--text-primary)' }}>
            {isAr ? currentStep.titleAr : currentStep.titleEn}
          </h3>
          <p style={{ margin: '6px 0 0', fontSize: 12.5, lineHeight: 1.55, color: 'var(--text-secondary)' }}>
            {isAr ? currentStep.bodyAr : currentStep.bodyEn}
          </p>
        </div>

        {/* Graceful Fallback Notice when target element isn't visible right now */}
        {!targetRect && (currentStep.fallbackHintEn || currentStep.fallbackHintAr || showSwitchModeBtn) && (
          <div
            data-testid="spotlight-fallback-hint"
            style={{
              padding: '8px 10px',
              borderRadius: 8,
              background: 'var(--bg-app)',
              border: '1px solid var(--border-hairline)',
              fontSize: 11.5,
              color: 'var(--text-secondary)',
              display: 'flex',
              flexDirection: 'column',
              gap: 7,
            }}
          >
            <div>
              {isAr
                ? currentStep.fallbackHintAr ?? 'هذا العنصر غير ظاهر حالياً في الشاشة الحالية.'
                : currentStep.fallbackHintEn ?? 'This control is not currently visible on screen.'}
            </div>
            {showSwitchModeBtn && currentStep.recommendedMode && (
              <button
                type="button"
                className="sf-btn sf-btn-primary"
                style={{ alignSelf: 'flex-start', fontSize: 11.5, minHeight: 26, padding: '2px 10px', gap: 5 }}
                onClick={() => onSwitchMode?.(currentStep.recommendedMode!)}
              >
                <Compass size={12} aria-hidden="true" />
                <span>
                  {isAr
                    ? `الانتقال إلى ${MODE_LABELS[currentStep.recommendedMode].ar}`
                    : `Switch to ${MODE_LABELS[currentStep.recommendedMode].en}`}
                </span>
              </button>
            )}
          </div>
        )}

        {/* Footer Controls */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            paddingTop: 4,
            borderTop: '1px solid var(--border-hairline)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
            {tour.steps.map((_, idx) => (
              <button
                key={idx}
                type="button"
                aria-label={`Step ${idx + 1}`}
                onClick={() => setStepIndex(idx)}
                style={{
                  width: idx === stepIndex ? 16 : 7,
                  height: 7,
                  borderRadius: 999,
                  border: 'none',
                  padding: 0,
                  cursor: 'pointer',
                  background: idx === stepIndex ? 'var(--accent-primary)' : 'var(--border-strong)',
                  transition: 'width 120ms ease',
                }}
              />
            ))}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <button
              type="button"
              className="sf-btn"
              data-testid="tour-skip-btn"
              onClick={onClose}
              style={{ fontSize: 11.5, minHeight: 28, padding: '2px 9px' }}
            >
              {isAr ? 'إنهاء' : 'Skip'}
            </button>

            <button
              type="button"
              className="sf-btn"
              data-testid="tour-back-btn"
              disabled={isFirst}
              onClick={() => setStepIndex((i) => Math.max(0, i - 1))}
              style={{ fontSize: 11.5, minHeight: 28, padding: '2px 9px', gap: 3 }}
            >
              {isAr ? <ChevronRight size={13} aria-hidden="true" /> : <ChevronLeft size={13} aria-hidden="true" />}
              <span>{isAr ? 'السابق' : 'Back'}</span>
            </button>

            <button
              type="button"
              className="sf-btn sf-btn-primary"
              data-testid="tour-next-btn"
              onClick={() => {
                if (isLast) {
                  onClose();
                } else {
                  setStepIndex((i) => Math.min(totalSteps - 1, i + 1));
                }
              }}
              style={{ fontSize: 11.5, minHeight: 28, padding: '2px 11px', gap: 3 }}
            >
              <span>{isLast ? (isAr ? 'تم' : 'Finish') : isAr ? 'التالي' : 'Next'}</span>
              {!isLast &&
                (isAr ? <ChevronLeft size={13} aria-hidden="true" /> : <ChevronRight size={13} aria-hidden="true" />)}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

export default SpotlightTourOverlay;
