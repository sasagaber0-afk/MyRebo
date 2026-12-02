import React from 'react';
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  AlertTriangle,
  Bold,
  Crop,
  FlipHorizontal,
  FlipVertical,
  Group,
  ImagePlus,
  Italic,
  Layers,
  Lock,
  PanelRightClose,
  Play,
  ShieldAlert,
  Strikethrough,
  Trash2,
  Underline,
  Ungroup,
  Unlock,
} from 'lucide-react';
import type {
  AppMode,
  ImageElement,
  LineConnectorElement,
  ShapeElement,
  SlideBackground,
  SlideElement,
  SlideFlowDocument,
  SlideLayoutKind,
  SlideModel,
  TextElement,
  TextParagraph,
  TextRun,
} from '@shared/documentModel';
import { formatMenuShortcut } from '@shared/platform';
import type { AlignMode } from '@engine/editor/selectionEngine';

interface RightInspectorProps {
  doc: SlideFlowDocument;
  slide: SlideModel;
  mode: AppMode;
  selectedElements: SlideElement[];
  onStartPresentation: (fromCurrent: boolean) => void;
  onUpdateSlideMeta: (patch: Partial<SlideModel>, label: string) => void;
  onUpdateSlideLayout: (layout: SlideLayoutKind) => void;
  onUpdateSlideBackground: (bg: SlideBackground) => void;
  onChangeDimensions: (w: number, h: number) => void;
  onUpdateSelectedElements: (updater: (el: SlideElement) => SlideElement, label: string) => void;
  onDeleteSelectedElements: () => void;
  onDuplicateSelectedElements: () => void;
  onGroup: () => void;
  onUngroup: () => void;
  onAlign: (align: AlignMode) => void;
  onDistribute: (axis: 'horizontal' | 'vertical') => void;
  onReorderZ: (action: 'forward' | 'backward' | 'front' | 'back') => void;
  onReplaceImage: (elementId: string) => void;
  onToggleCropMode: () => void;
  isCropMode: boolean;
  onOpenWarnings: () => void;
  width: number;
  onCollapse?: () => void;
}

const FONT_FAMILIES = ['Inter', 'Arial', 'Helvetica', 'Georgia', 'Times New Roman', 'Courier New', 'Verdana'];

const LAYOUT_OPTIONS: Array<{ value: SlideLayoutKind; label: string }> = [
  { value: 'title', label: 'Title Slide' },
  { value: 'titleAndContent', label: 'Title & Content' },
  { value: 'sectionHeader', label: 'Section Header' },
  { value: 'twoContent', label: 'Two Content' },
  { value: 'comparison', label: 'Comparison' },
  { value: 'titleOnly', label: 'Title Only' },
  { value: 'pictureWithCaption', label: 'Picture + Caption' },
  { value: 'blank', label: 'Blank' },
];

export const RightInspector: React.FC<RightInspectorProps> = ({
  doc,
  slide,
  mode,
  selectedElements,
  onStartPresentation,
  onUpdateSlideMeta,
  onUpdateSlideLayout,
  onUpdateSlideBackground,
  onChangeDimensions,
  onUpdateSelectedElements,
  onDeleteSelectedElements,
  onDuplicateSelectedElements,
  onGroup,
  onUngroup,
  onAlign,
  onDistribute,
  onReorderZ,
  onReplaceImage,
  onToggleCropMode,
  isCropMode,
  onOpenWarnings,
  width,
  onCollapse,
}) => {
  const isEdit = mode === 'edit';
  const primary = selectedElements[0];

  const updateParagraphs = (mutator: (p: TextParagraph) => TextParagraph, label: string) => {
    onUpdateSelectedElements((el) => {
      if (el.type === 'text') {
        return { ...el, paragraphs: el.paragraphs.map(mutator) };
      }
      if (el.type === 'shape' && el.paragraphs) {
        return { ...el, paragraphs: el.paragraphs.map(mutator) };
      }
      return el;
    }, label);
  };

  const updateRuns = (mutator: (r: TextRun) => TextRun, label: string) => {
    updateParagraphs((p) => ({ ...p, runs: p.runs.map(mutator) }), label);
  };

  const primaryTextPara: TextParagraph | undefined =
    primary?.type === 'text'
      ? primary.paragraphs[0]
      : primary?.type === 'shape'
      ? primary.paragraphs?.[0]
      : undefined;
  const primaryRun: TextRun | undefined = primaryTextPara?.runs[0];

  return (
    <aside
      aria-label="Slide information and inspector"
      style={{
        width,
        minWidth: 190,
        maxWidth: 480,
        background: 'var(--bg-surface)',
        borderLeft: '1px solid var(--border-hairline)',
        display: 'flex',
        flexDirection: 'column',
        height: '100%',
        flexShrink: 0,
      }}
    >
      <div className="sf-panel-header">
        <span>{isEdit ? (primary ? `Inspector — ${primary.type}` : 'Slide Properties') : 'Slide Info & Notes'}</span>
        <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          {doc.warnings.length > 0 && (
            <button
              type="button"
              className="sf-btn"
              style={{ padding: '1px 6px', minHeight: 22, fontSize: 11, color: 'var(--accent-amber)' }}
              onClick={onOpenWarnings}
              title="View compatibility warnings"
            >
              <AlertTriangle size={12} aria-hidden="true" />
              <span className="sf-tabular">{doc.warnings.length}</span>
            </button>
          )}
          {onCollapse && (
            <button
              type="button"
              className="sf-btn sf-icon-btn"
              style={{ minWidth: 22, minHeight: 22, padding: 2 }}
              onClick={onCollapse}
              title={`Collapse Inspector Panel (${formatMenuShortcut({ mod: true, shift: true, key: '\\' })})`}
              aria-label="Collapse inspector panel"
            >
              <PanelRightClose size={13} aria-hidden="true" />
            </button>
          )}
        </div>
      </div>

      <div className="sf-scroll" style={{ flex: 1, display: 'flex', flexDirection: 'column' }}>
        {/* READING MODE PANEL */}
        {!isEdit && (
          <>
            <div className="sf-section">
              <span className="sf-section-title">Presentation</span>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <button type="button" className="sf-btn sf-btn-outline" onClick={() => onStartPresentation(false)}>
                  <Play size={13} color="var(--accent-primary)" strokeWidth={1.75} aria-hidden="true" />
                  <span>Present from Beginning</span>
                </button>
                <button type="button" className="sf-btn sf-btn-outline" onClick={() => onStartPresentation(true)}>
                  <Play size={13} strokeWidth={1.75} aria-hidden="true" />
                  <span>Present from Slide {slide.index + 1}</span>
                </button>
              </div>
            </div>

            <div className="sf-section" style={{ fontSize: 12 }}>
              <span className="sf-section-title">Slide Details</span>
              <div style={{ fontWeight: 600, color: 'var(--text-primary)' }}>{slide.title}</div>
              <div
                className="sf-tabular"
                style={{
                  color: 'var(--text-muted)',
                  display: 'grid',
                  gridTemplateColumns: 'auto 1fr',
                  gap: '5px 14px',
                  fontSize: 11.5,
                }}
              >
                <span>Dimensions</span>
                <span style={{ textAlign: 'right', color: 'var(--text-secondary)' }}>
                  {Math.round(doc.slideWidth)} × {Math.round(doc.slideHeight)} pt
                </span>
                <span>Layout</span>
                <span style={{ textAlign: 'right', color: 'var(--text-secondary)' }}>{slide.layout}</span>
                <span>Objects</span>
                <span style={{ textAlign: 'right', color: 'var(--text-secondary)' }}>{slide.elements.length}</span>
                <span>Animations</span>
                <span style={{ textAlign: 'right', color: 'var(--text-secondary)' }}>{slide.animationsCount}</span>
              </div>
            </div>

            <div className="sf-section" style={{ flex: 1 }}>
              <span className="sf-section-title">Speaker Notes</span>
              <div
                style={{
                  flex: 1,
                  background: 'var(--bg-surface-2)',
                  border: '1px solid var(--border-hairline)',
                  borderRadius: 'var(--radius-md)',
                  padding: '10px 12px',
                  minHeight: 160,
                  fontSize: 12.5,
                  lineHeight: 1.55,
                  whiteSpace: 'pre-wrap',
                  color: slide.notes ? 'var(--text-primary)' : 'var(--text-muted)',
                }}
              >
                {slide.notes || 'No speaker notes for this slide.'}
              </div>
            </div>
          </>
        )}

        {/* EDIT MODE: SLIDE PROPERTIES (NO OBJECT SELECTED) */}
        {isEdit && !primary && (
          <>
            <div className="sf-section">
              <label className="sf-section-title">Slide Title</label>
              <input
                className="sf-input"
                value={slide.title}
                onChange={(e) => onUpdateSlideMeta({ title: e.target.value }, 'Rename Slide')}
              />
            </div>

            <div className="sf-section">
              <label className="sf-section-title">Slide Layout</label>
              <select
                className="sf-select"
                value={slide.layout}
                onChange={(e) => onUpdateSlideLayout(e.target.value as SlideLayoutKind)}
              >
                {LAYOUT_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="sf-section">
              <label className="sf-section-title">Background</label>
              <div className="sf-segmented" style={{ width: '100%' }}>
                <button
                  type="button"
                  className="sf-segmented-btn"
                  aria-pressed={slide.background.type === 'solid'}
                  onClick={() => onUpdateSlideBackground({ type: 'solid', color: slide.background.color || '#FFFFFF', opacity: 1 })}
                  style={{ flex: 1 }}
                >
                  Solid
                </button>
                <button
                  type="button"
                  className="sf-segmented-btn"
                  aria-pressed={slide.background.type === 'gradient'}
                  onClick={() =>
                    onUpdateSlideBackground({
                      type: 'gradient',
                      color: slide.background.color || '#0F172A',
                      gradientAngle: 135,
                      gradientStops: [
                        { offset: 0, color: '#0F172A' },
                        { offset: 1, color: '#1E3A8A' },
                      ],
                      opacity: 1,
                    })
                  }
                  style={{ flex: 1 }}
                >
                  Gradient
                </button>
              </div>
              {slide.background.type === 'solid' && (
                <input
                  type="color"
                  value={slide.background.color || '#FFFFFF'}
                  onChange={(e) =>
                    onUpdateSlideBackground({ ...slide.background, type: 'solid', color: e.target.value })
                  }
                  aria-label="Slide background color"
                  style={{ width: '100%', height: 28 }}
                />
              )}
              {slide.background.type === 'gradient' && (
                <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                  <input
                    type="color"
                    value={slide.background.gradientStops?.[0]?.color ?? '#0F172A'}
                    onChange={(e) =>
                      onUpdateSlideBackground({
                        ...slide.background,
                        gradientStops: [
                          { offset: 0, color: e.target.value },
                          slide.background.gradientStops?.[1] ?? { offset: 1, color: '#1E3A8A' },
                        ],
                      })
                    }
                    aria-label="Gradient start color"
                    style={{ width: 32, height: 26 }}
                  />
                  <input
                    type="color"
                    value={slide.background.gradientStops?.[1]?.color ?? '#1E3A8A'}
                    onChange={(e) =>
                      onUpdateSlideBackground({
                        ...slide.background,
                        gradientStops: [
                          slide.background.gradientStops?.[0] ?? { offset: 0, color: '#0F172A' },
                          { offset: 1, color: e.target.value },
                        ],
                      })
                    }
                    aria-label="Gradient end color"
                    style={{ width: 32, height: 26 }}
                  />
                </div>
              )}
            </div>

            <div className="sf-section">
              <label className="sf-section-title">Slide Dimensions</label>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 5 }}>
                <button type="button" className="sf-btn sf-btn-outline" onClick={() => onChangeDimensions(960, 540)}>
                  16:9 Wide
                </button>
                <button type="button" className="sf-btn sf-btn-outline" onClick={() => onChangeDimensions(720, 540)}>
                  4:3 Standard
                </button>
                <button type="button" className="sf-btn sf-btn-outline" onClick={() => onChangeDimensions(864, 540)}>
                  16:10 Display
                </button>
                <button type="button" className="sf-btn sf-btn-outline" onClick={() => onChangeDimensions(842, 595)}>
                  A4 Landscape
                </button>
              </div>
              <div className="sf-tabular" style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, color: 'var(--text-muted)' }}>
                <span>Current</span>
                <span>
                  {Math.round(doc.slideWidth)} × {Math.round(doc.slideHeight)} pt
                </span>
              </div>
            </div>

            <div className="sf-section">
              <label className="sf-section-title">Speaker Notes</label>
              <textarea
                className="sf-input"
                rows={6}
                value={slide.notes}
                onChange={(e) => onUpdateSlideMeta({ notes: e.target.value }, 'Edit Speaker Notes')}
                placeholder="Write speaker notes for Presenter Mode…"
                style={{ resize: 'vertical', lineHeight: 1.45 }}
              />
            </div>
          </>
        )}

        {/* EDIT MODE: OBJECT PROPERTIES */}
        {isEdit && primary && (
          <>
            {primary.protectedUnsupported && (
              <div className="sf-section">
                <div
                  style={{
                    padding: '8px 10px',
                    borderRadius: 'var(--radius-sm)',
                    background: 'var(--accent-amber-bg)',
                    border: '1px solid var(--accent-amber-border)',
                    display: 'flex',
                    gap: 8,
                    fontSize: 11,
                    color: 'var(--text-secondary)',
                  }}
                >
                  <ShieldAlert size={15} color="var(--accent-amber)" style={{ flexShrink: 0 }} aria-hidden="true" />
                  <span>
                    Protected PowerPoint object ({primary.type}). Original XML is preserved safely on save; you can move, resize, or remove it without corrupting charts/SmartArt.
                  </span>
                </div>
              </div>
            )}

            {/* Quick Lock / Duplicate / Delete / Group */}
            <div className="sf-section">
              <span className="sf-section-title">Actions</span>
              <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className={`sf-btn ${primary.locked ? 'active' : 'sf-btn-outline'}`}
                  onClick={() =>
                    onUpdateSelectedElements((el) => ({ ...el, locked: !el.locked }), primary.locked ? 'Unlock' : 'Lock')
                  }
                >
                  {primary.locked ? <Lock size={12} aria-hidden="true" /> : <Unlock size={12} aria-hidden="true" />}
                  <span>{primary.locked ? 'Unlock' : 'Lock'}</span>
                </button>
                <button type="button" className="sf-btn sf-btn-outline" onClick={onDuplicateSelectedElements}>
                  Duplicate
                </button>
                {selectedElements.length >= 2 && (
                  <button type="button" className="sf-btn sf-btn-outline" onClick={onGroup}>
                    <Group size={12} aria-hidden="true" />
                    <span>Group</span>
                  </button>
                )}
                {primary.type === 'group' && (
                  <button type="button" className="sf-btn sf-btn-outline" onClick={onUngroup}>
                    <Ungroup size={12} aria-hidden="true" />
                    <span>Ungroup</span>
                  </button>
                )}
                <button type="button" className="sf-btn sf-btn-danger" onClick={onDeleteSelectedElements} aria-label="Delete selected elements">
                  <Trash2 size={12} aria-hidden="true" />
                </button>
              </div>
            </div>

            {/* Position, Size, Rotation, Transparency */}
            <div className="sf-section sf-tabular">
              <span className="sf-section-title">Position &amp; Size</span>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                <label style={{ fontSize: 10.5, color: 'var(--text-muted)', display: 'flex', flexDirection: 'column', gap: 3 }}>
                  X (pt)
                  <input
                    type="number"
                    className="sf-input"
                    style={{ width: '100%' }}
                    value={Math.round(primary.x)}
                    disabled={primary.locked}
                    onChange={(e) => {
                      const v = Number(e.target.value);
                      if (Number.isFinite(v)) onUpdateSelectedElements((el) => ({ ...el, x: v }), 'Move X');
                    }}
                  />
                </label>
                <label style={{ fontSize: 10.5, color: 'var(--text-muted)', display: 'flex', flexDirection: 'column', gap: 3 }}>
                  Y (pt)
                  <input
                    type="number"
                    className="sf-input"
                    style={{ width: '100%' }}
                    value={Math.round(primary.y)}
                    disabled={primary.locked}
                    onChange={(e) => {
                      const v = Number(e.target.value);
                      if (Number.isFinite(v)) onUpdateSelectedElements((el) => ({ ...el, y: v }), 'Move Y');
                    }}
                  />
                </label>
                <label style={{ fontSize: 10.5, color: 'var(--text-muted)', display: 'flex', flexDirection: 'column', gap: 3 }}>
                  Width
                  <input
                    type="number"
                    className="sf-input"
                    style={{ width: '100%' }}
                    min={8}
                    value={Math.round(primary.width)}
                    disabled={primary.locked}
                    onChange={(e) => {
                      const v = Number(e.target.value);
                      if (Number.isFinite(v)) {
                        onUpdateSelectedElements((el) => ({ ...el, width: Math.max(8, v) }), 'Resize Width');
                      }
                    }}
                  />
                </label>
                <label style={{ fontSize: 10.5, color: 'var(--text-muted)', display: 'flex', flexDirection: 'column', gap: 3 }}>
                  Height
                  <input
                    type="number"
                    className="sf-input"
                    style={{ width: '100%' }}
                    min={8}
                    value={Math.round(primary.height)}
                    disabled={primary.locked}
                    onChange={(e) => {
                      const v = Number(e.target.value);
                      if (Number.isFinite(v)) {
                        onUpdateSelectedElements((el) => ({ ...el, height: Math.max(8, v) }), 'Resize Height');
                      }
                    }}
                  />
                </label>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6, marginTop: 2 }}>
                <label style={{ fontSize: 10.5, color: 'var(--text-muted)', display: 'flex', flexDirection: 'column', gap: 3 }}>
                  Rotation (°)
                  <input
                    type="number"
                    className="sf-input"
                    style={{ width: '100%' }}
                    value={Math.round(primary.rotation)}
                    disabled={primary.locked}
                    onChange={(e) => {
                      const v = Number(e.target.value);
                      if (Number.isFinite(v)) {
                        onUpdateSelectedElements((el) => ({ ...el, rotation: ((v % 360) + 360) % 360 }), 'Rotate');
                      }
                    }}
                  />
                </label>
                <label style={{ fontSize: 10.5, color: 'var(--text-muted)', display: 'flex', flexDirection: 'column', gap: 6 }}>
                  Opacity ({Math.round(primary.opacity * 100)}%)
                  <input
                    type="range"
                    min={5}
                    max={100}
                    value={Math.round(primary.opacity * 100)}
                    onChange={(e) =>
                      onUpdateSelectedElements((el) => ({ ...el, opacity: Number(e.target.value) / 100 }), 'Opacity')
                    }
                    style={{ width: '100%' }}
                  />
                </label>
              </div>
            </div>

            {/* Alignment & Z-Order */}
            <div className="sf-section">
              <span className="sf-section-title">Align &amp; Arrange</span>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 4 }}>
                {(['left', 'center', 'right', 'top', 'middle', 'bottom'] as AlignMode[]).map((a) => (
                  <button key={a} type="button" className="sf-btn sf-btn-outline" onClick={() => onAlign(a)}>
                    {a}
                  </button>
                ))}
              </div>
              {selectedElements.length >= 3 && (
                <div style={{ display: 'flex', gap: 4 }}>
                  <button type="button" className="sf-btn sf-btn-outline" style={{ flex: 1 }} onClick={() => onDistribute('horizontal')}>
                    Distribute H
                  </button>
                  <button type="button" className="sf-btn sf-btn-outline" style={{ flex: 1 }} onClick={() => onDistribute('vertical')}>
                    Distribute V
                  </button>
                </div>
              )}
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: 4 }}>
                <button type="button" className="sf-btn sf-btn-outline" onClick={() => onReorderZ('forward')}>
                  <Layers size={12} aria-hidden="true" /> Forward
                </button>
                <button type="button" className="sf-btn sf-btn-outline" onClick={() => onReorderZ('backward')}>
                  <Layers size={12} aria-hidden="true" /> Backward
                </button>
                <button type="button" className="sf-btn sf-btn-outline" onClick={() => onReorderZ('front')}>
                  To Front
                </button>
                <button type="button" className="sf-btn sf-btn-outline" onClick={() => onReorderZ('back')}>
                  To Back
                </button>
              </div>
            </div>

            {/* Text Formatting */}
            {(primary.type === 'text' || (primary.type === 'shape' && primary.paragraphs)) && primaryRun && (
              <div className="sf-section sf-tabular">
                <span className="sf-section-title">Typography</span>
                <div style={{ display: 'flex', gap: 5 }}>
                  <select
                    className="sf-select"
                    style={{ flex: 1 }}
                    value={primaryRun.fontFamily}
                    onChange={(e) => updateRuns((r) => ({ ...r, fontFamily: e.target.value }), 'Font Family')}
                  >
                    {FONT_FAMILIES.map((f) => (
                      <option key={f} value={f}>
                        {f}
                      </option>
                    ))}
                  </select>
                  <input
                    type="number"
                    className="sf-input"
                    style={{ width: 58 }}
                    min={6}
                    max={200}
                    value={Math.round(primaryRun.fontSize)}
                    onChange={(e) => {
                      const v = Number(e.target.value);
                      if (Number.isFinite(v)) updateRuns((r) => ({ ...r, fontSize: Math.max(6, Math.min(200, v)) }), 'Font Size');
                    }}
                  />
                </div>

                <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', alignItems: 'center' }}>
                  <button
                    type="button"
                    className="sf-btn sf-icon-btn"
                    aria-pressed={Boolean(primaryRun.bold)}
                    onClick={() => updateRuns((r) => ({ ...r, bold: !r.bold }), 'Toggle Bold')}
                    title="Bold"
                  >
                    <Bold size={13} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    className="sf-btn sf-icon-btn"
                    aria-pressed={Boolean(primaryRun.italic)}
                    onClick={() => updateRuns((r) => ({ ...r, italic: !r.italic }), 'Toggle Italic')}
                    title="Italic"
                  >
                    <Italic size={13} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    className="sf-btn sf-icon-btn"
                    aria-pressed={Boolean(primaryRun.underline)}
                    onClick={() => updateRuns((r) => ({ ...r, underline: !r.underline }), 'Toggle Underline')}
                    title="Underline"
                  >
                    <Underline size={13} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    className="sf-btn sf-icon-btn"
                    aria-pressed={Boolean(primaryRun.strikethrough)}
                    onClick={() => updateRuns((r) => ({ ...r, strikethrough: !r.strikethrough }), 'Toggle Strikethrough')}
                    title="Strikethrough"
                  >
                    <Strikethrough size={13} aria-hidden="true" />
                  </button>
                  <input
                    type="color"
                    value={primaryRun.color || '#0F172A'}
                    onChange={(e) => updateRuns((r) => ({ ...r, color: e.target.value }), 'Text Color')}
                    title="Text Color"
                    style={{ width: 26, height: 26 }}
                  />
                  <input
                    type="color"
                    value={primaryRun.highlightColor || '#FEF08A'}
                    onChange={(e) => updateRuns((r) => ({ ...r, highlightColor: e.target.value }), 'Highlight')}
                    title="Highlight Color"
                    style={{ width: 26, height: 26 }}
                  />
                  <button
                    type="button"
                    className="sf-btn"
                    onClick={() => updateRuns((r) => ({ ...r, highlightColor: undefined }), 'Clear Highlight')}
                    style={{ fontSize: 10.5 }}
                  >
                    No HL
                  </button>
                </div>

                <div style={{ display: 'flex', gap: 4 }}>
                  <button
                    type="button"
                    className="sf-btn sf-icon-btn"
                    aria-pressed={primaryTextPara?.align === 'left'}
                    onClick={() => updateParagraphs((p) => ({ ...p, align: 'left' }), 'Align Left')}
                  >
                    <AlignLeft size={13} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    className="sf-btn sf-icon-btn"
                    aria-pressed={primaryTextPara?.align === 'center'}
                    onClick={() => updateParagraphs((p) => ({ ...p, align: 'center' }), 'Align Center')}
                  >
                    <AlignCenter size={13} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    className="sf-btn sf-icon-btn"
                    aria-pressed={primaryTextPara?.align === 'right'}
                    onClick={() => updateParagraphs((p) => ({ ...p, align: 'right' }), 'Align Right')}
                  >
                    <AlignRight size={13} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    className="sf-btn"
                    aria-pressed={primaryTextPara?.listType === 'bullet'}
                    onClick={() =>
                      updateParagraphs(
                        (p) => ({ ...p, listType: p.listType === 'bullet' ? 'none' : 'bullet' }),
                        'Bullets'
                      )
                    }
                  >
                    • List
                  </button>
                  <button
                    type="button"
                    className="sf-btn"
                    aria-pressed={primaryTextPara?.listType === 'number'}
                    onClick={() =>
                      updateParagraphs(
                        (p) => ({ ...p, listType: p.listType === 'number' ? 'none' : 'number' }),
                        'Numbered List'
                      )
                    }
                  >
                    1. List
                  </button>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 5 }}>
                  <label style={{ fontSize: 10, color: 'var(--text-muted)', display: 'flex', flexDirection: 'column', gap: 3 }}>
                    Line Spc
                    <input
                      type="number"
                      step={0.1}
                      min={0.8}
                      max={3}
                      className="sf-input"
                      style={{ width: '100%' }}
                      value={primaryTextPara?.lineSpacing ?? 1.2}
                      onChange={(e) => {
                        const v = Number(e.target.value);
                        if (Number.isFinite(v)) updateParagraphs((p) => ({ ...p, lineSpacing: Math.max(0.8, Math.min(3, v)) }), 'Line Spacing');
                      }}
                    />
                  </label>
                  <label style={{ fontSize: 10, color: 'var(--text-muted)', display: 'flex', flexDirection: 'column', gap: 3 }}>
                    Para After
                    <input
                      type="number"
                      min={0}
                      max={40}
                      className="sf-input"
                      style={{ width: '100%' }}
                      value={primaryTextPara?.spaceAfter ?? 4}
                      onChange={(e) => {
                        const v = Number(e.target.value);
                        if (Number.isFinite(v)) updateParagraphs((p) => ({ ...p, spaceAfter: Math.max(0, v) }), 'Paragraph Spacing');
                      }}
                    />
                  </label>
                  <label style={{ fontSize: 10, color: 'var(--text-muted)', display: 'flex', flexDirection: 'column', gap: 3 }}>
                    Dir
                    <select
                      className="sf-select"
                      style={{ width: '100%' }}
                      value={primaryTextPara?.rtl ? 'rtl' : 'ltr'}
                      onChange={(e) => {
                        const rtl = e.target.value === 'rtl';
                        onUpdateSelectedElements((el) => {
                          if (el.type === 'text') {
                            return {
                              ...el,
                              textStyle: { ...el.textStyle, direction: rtl ? 'rtl' : 'ltr' },
                              paragraphs: el.paragraphs.map((p) => ({ ...p, rtl })),
                            };
                          }
                          if (el.type === 'shape' && el.paragraphs) {
                            return {
                              ...el,
                              textStyle: el.textStyle ? { ...el.textStyle, direction: rtl ? 'rtl' : 'ltr' } : undefined,
                              paragraphs: el.paragraphs.map((p) => ({ ...p, rtl })),
                            };
                          }
                          return el;
                        }, 'Text Direction');
                      }}
                    >
                      <option value="ltr">LTR</option>
                      <option value="rtl">RTL</option>
                    </select>
                  </label>
                </div>
              </div>
            )}

            {/* Image Properties */}
            {primary.type === 'image' && (
              <div className="sf-section sf-tabular">
                <span className="sf-section-title">Image</span>
                <div style={{ display: 'flex', gap: 5 }}>
                  <button
                    type="button"
                    className="sf-btn sf-btn-outline"
                    style={{ flex: 1 }}
                    onClick={() => onReplaceImage(primary.id)}
                  >
                    <ImagePlus size={12} aria-hidden="true" />
                    <span>Replace</span>
                  </button>
                  <button
                    type="button"
                    className={`sf-btn ${isCropMode ? 'active' : 'sf-btn-outline'}`}
                    style={{ flex: 1 }}
                    onClick={onToggleCropMode}
                  >
                    <Crop size={12} aria-hidden="true" />
                    <span>Crop</span>
                  </button>
                </div>
                <div style={{ display: 'flex', gap: 5 }}>
                  <button
                    type="button"
                    className={`sf-btn ${(primary as ImageElement).flipH ? 'active' : 'sf-btn-outline'}`}
                    style={{ flex: 1 }}
                    onClick={() =>
                      onUpdateSelectedElements(
                        (el) => (el.type === 'image' ? { ...el, flipH: !el.flipH } : el),
                        'Flip Horizontal'
                      )
                    }
                  >
                    <FlipHorizontal size={12} aria-hidden="true" /> Flip H
                  </button>
                  <button
                    type="button"
                    className={`sf-btn ${(primary as ImageElement).flipV ? 'active' : 'sf-btn-outline'}`}
                    style={{ flex: 1 }}
                    onClick={() =>
                      onUpdateSelectedElements(
                        (el) => (el.type === 'image' ? { ...el, flipV: !el.flipV } : el),
                        'Flip Vertical'
                      )
                    }
                  >
                    <FlipVertical size={12} aria-hidden="true" /> Flip V
                  </button>
                </div>
                <label style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 12 }}>
                  <input
                    type="checkbox"
                    checked={(primary as ImageElement).lockAspectRatio}
                    onChange={(e) =>
                      onUpdateSelectedElements(
                        (el) => (el.type === 'image' ? { ...el, lockAspectRatio: e.target.checked } : el),
                        'Aspect Ratio Lock'
                      )
                    }
                  />
                  <span>Lock Aspect Ratio</span>
                </label>
                <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                  <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>Border</span>
                  <input
                    type="color"
                    value={(primary as ImageElement).stroke?.color ?? '#0F172A'}
                    onChange={(e) =>
                      onUpdateSelectedElements(
                        (el) =>
                          el.type === 'image'
                            ? {
                                ...el,
                                stroke: {
                                  color: e.target.value,
                                  width: el.stroke?.width || 2,
                                  opacity: 1,
                                },
                              }
                            : el,
                        'Image Border Color'
                      )
                    }
                    style={{ width: 26, height: 26 }}
                  />
                  <input
                    type="number"
                    min={0}
                    max={24}
                    className="sf-input"
                    style={{ width: 64 }}
                    value={(primary as ImageElement).stroke?.width ?? 0}
                    onChange={(e) => {
                      const v = Number(e.target.value);
                      if (!Number.isFinite(v)) return;
                      onUpdateSelectedElements(
                        (el) =>
                          el.type === 'image'
                            ? {
                                ...el,
                                stroke: {
                                  color: el.stroke?.color ?? '#0F172A',
                                  width: Math.max(0, v),
                                  opacity: 1,
                                },
                              }
                            : el,
                        'Image Border Width'
                      );
                    }}
                  />
                </div>
              </div>
            )}

            {/* Shape & Line Fill / Border Properties */}
            {(primary.type === 'shape' || primary.type === 'line' || primary.type === 'connector') && (
              <div className="sf-section sf-tabular">
                <span className="sf-section-title">Fill &amp; Stroke</span>
                {primary.type === 'shape' && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <span style={{ fontSize: 11.5, color: 'var(--text-muted)', minWidth: 42 }}>Fill</span>
                    <input
                      type="color"
                      value={(primary as ShapeElement).fill.color ?? '#3B82F6'}
                      onChange={(e) =>
                        onUpdateSelectedElements(
                          (el) =>
                            el.type === 'shape'
                              ? { ...el, fill: { ...el.fill, type: 'solid', color: e.target.value } }
                              : el,
                          'Shape Fill'
                        )
                      }
                      style={{ width: 26, height: 26 }}
                    />
                    <button
                      type="button"
                      className="sf-btn sf-btn-outline"
                      onClick={() =>
                        onUpdateSelectedElements(
                          (el) => (el.type === 'shape' ? { ...el, fill: { type: 'none' } } : el),
                          'No Fill'
                        )
                      }
                    >
                      No Fill
                    </button>
                  </div>
                )}
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <span style={{ fontSize: 11.5, color: 'var(--text-muted)', minWidth: 42 }}>Border</span>
                  <input
                    type="color"
                    value={
                      primary.type === 'shape'
                        ? (primary as ShapeElement).stroke.color
                        : (primary as LineConnectorElement).stroke.color
                    }
                    onChange={(e) =>
                      onUpdateSelectedElements((el) => {
                        if (el.type === 'shape' || el.type === 'line' || el.type === 'connector') {
                          return { ...el, stroke: { ...el.stroke, color: e.target.value } };
                        }
                        return el;
                      }, 'Border Color')
                    }
                    style={{ width: 26, height: 26 }}
                  />
                  <input
                    type="number"
                    min={0}
                    max={30}
                    className="sf-input"
                    style={{ width: 64 }}
                    value={
                      primary.type === 'shape'
                        ? (primary as ShapeElement).stroke.width
                        : (primary as LineConnectorElement).stroke.width
                    }
                    onChange={(e) => {
                      const v = Number(e.target.value);
                      if (!Number.isFinite(v)) return;
                      onUpdateSelectedElements((el) => {
                        if (el.type === 'shape' || el.type === 'line' || el.type === 'connector') {
                          return { ...el, stroke: { ...el.stroke, width: Math.max(0, v) } };
                        }
                        return el;
                      }, 'Border Width');
                    }}
                  />
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </aside>
  );
};
