import React, { useState } from 'react';
import { BookmarkPlus, CheckCircle2, ClipboardList, Plus, Trash2, X } from 'lucide-react';
import type { TeachingCaseData, TeachingCaseStage } from '@shared/clinicalTools';

interface TeachingCasePanelProps {
  teachingCase: TeachingCaseData;
  currentSlideIndex: number;
  onChange: (next: TeachingCaseData) => void;
  onCaptureSnapshot: (label: string) => void;
  onJumpToSnapshot: (snapshotId: string) => void;
  onClose: () => void;
}

const STAGES: Array<{ id: TeachingCaseStage; label: string }> = [
  { id: 'vignette', label: '1. Vignette' },
  { id: 'findings', label: '2. Findings' },
  { id: 'differential', label: '3. Diff Dx' },
  { id: 'diagnosis', label: '4. Diagnosis' },
];

export const TeachingCasePanel: React.FC<TeachingCasePanelProps> = ({
  teachingCase,
  currentSlideIndex,
  onChange,
  onCaptureSnapshot,
  onJumpToSnapshot,
  onClose,
}) => {
  const [newDiff, setNewDiff] = useState('');
  const [snapLabel, setSnapLabel] = useState('');

  const stageIdx = STAGES.findIndex((s) => s.id === teachingCase.activeStage);

  return (
    <aside
      aria-label="Teaching Case Organizer"
      style={{
        width: 310,
        minWidth: 270,
        borderLeft: '1px solid var(--border-subtle)',
        background: 'var(--bg-surface-1)',
        display: 'flex',
        flexDirection: 'column',
        minHeight: 0,
        overflow: 'hidden',
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '8px 10px',
          borderBottom: '1px solid var(--border-hairline)',
          background: 'var(--bg-surface-2)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 700 }}>
          <ClipboardList size={14} style={{ color: 'var(--accent-primary)' }} />
          <span>Teaching Case</span>
        </div>
        <button
          type="button"
          className="sf-btn sf-icon-btn"
          style={{ minWidth: 24, minHeight: 24 }}
          onClick={onClose}
          title="Close Teaching Case Panel"
        >
          <X size={13} />
        </button>
      </div>

      {/* Progressive Reveal Stage Pills */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(4, minmax(0, 1fr))',
          gap: 4,
          padding: '8px 10px',
          borderBottom: '1px solid var(--border-hairline)',
        }}
      >
        {STAGES.map((st, idx) => {
          const active = teachingCase.activeStage === st.id;
          const unlocked = idx <= stageIdx;
          return (
            <button
              key={st.id}
              type="button"
              className="sf-btn"
              aria-pressed={active}
              onClick={() => onChange({ ...teachingCase, activeStage: st.id })}
              style={{
                minHeight: 26,
                padding: '2px 4px',
                fontSize: 10.5,
                fontWeight: active ? 700 : 500,
                border: active
                  ? '1px solid var(--accent-primary)'
                  : unlocked
                  ? '1px solid var(--border-subtle)'
                  : '1px dashed var(--border-hairline)',
                background: active ? 'rgba(59,130,246,0.18)' : undefined,
              }}
            >
              {st.label}
            </button>
          );
        })}
      </div>

      <div style={{ flex: 1, overflowY: 'auto', padding: 10, display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div>
          <label style={{ fontSize: 11, fontWeight: 600, display: 'block', marginBottom: 4 }}>
            Case Title
          </label>
          <input
            className="sf-input"
            value={teachingCase.title}
            onChange={(e) => onChange({ ...teachingCase, title: e.target.value })}
            placeholder="e.g. Acute Pulmonary Embolism CTPA"
          />
        </div>

        {stageIdx >= 0 && (
          <div>
            <label style={{ fontSize: 11, fontWeight: 600, display: 'block', marginBottom: 4 }}>
              Clinical Vignette / History
            </label>
            <textarea
              className="sf-input"
              rows={3}
              value={teachingCase.clinicalVignette}
              onChange={(e) => onChange({ ...teachingCase, clinicalVignette: e.target.value })}
              placeholder="Age, presentation, vitals, clinical question..."
              style={{ resize: 'vertical', minHeight: 58, fontFamily: 'inherit', padding: 6 }}
            />
          </div>
        )}

        {stageIdx >= 1 && (
          <div>
            <label style={{ fontSize: 11, fontWeight: 600, display: 'block', marginBottom: 4 }}>
              Key Imaging Findings
            </label>
            <textarea
              className="sf-input"
              rows={3}
              value={teachingCase.findings}
              onChange={(e) => onChange({ ...teachingCase, findings: e.target.value })}
              placeholder="Saddle filling defect, RV strain, measurements..."
              style={{ resize: 'vertical', minHeight: 58, fontFamily: 'inherit', padding: 6 }}
            />
          </div>
        )}

        {stageIdx >= 2 && (
          <div>
            <label style={{ fontSize: 11, fontWeight: 600, display: 'block', marginBottom: 4 }}>
              Differential Diagnosis
            </label>
            <div style={{ display: 'flex', gap: 4, marginBottom: 6 }}>
              <input
                className="sf-input"
                value={newDiff}
                onChange={(e) => setNewDiff(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && newDiff.trim()) {
                    onChange({
                      ...teachingCase,
                      differentialDiagnosis: [...teachingCase.differentialDiagnosis, newDiff.trim()],
                    });
                    setNewDiff('');
                  }
                }}
                placeholder="Add differential..."
                style={{ flex: 1 }}
              />
              <button
                type="button"
                className="sf-btn sf-btn-outline"
                onClick={() => {
                  if (!newDiff.trim()) return;
                  onChange({
                    ...teachingCase,
                    differentialDiagnosis: [...teachingCase.differentialDiagnosis, newDiff.trim()],
                  });
                  setNewDiff('');
                }}
                style={{ minHeight: 28, padding: '0 8px' }}
              >
                <Plus size={12} />
              </button>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              {teachingCase.differentialDiagnosis.map((item, idx) => (
                <div
                  key={`${item}_${idx}`}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 6,
                    padding: '4px 8px',
                    borderRadius: 6,
                    background: 'var(--bg-surface-2)',
                    fontSize: 11,
                  }}
                >
                  <span>{idx + 1}. {item}</span>
                  <button
                    type="button"
                    className="sf-btn sf-icon-btn"
                    style={{ minWidth: 20, minHeight: 20 }}
                    onClick={() =>
                      onChange({
                        ...teachingCase,
                        differentialDiagnosis: teachingCase.differentialDiagnosis.filter((_, i) => i !== idx),
                      })
                    }
                  >
                    <Trash2 size={11} />
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        {stageIdx >= 3 && (
          <>
            <div>
              <label style={{ fontSize: 11, fontWeight: 600, display: 'flex', alignItems: 'center', gap: 4, marginBottom: 4 }}>
                <CheckCircle2 size={12} style={{ color: '#10B981' }} /> Final Diagnosis
              </label>
              <input
                className="sf-input"
                value={teachingCase.finalDiagnosis}
                onChange={(e) => onChange({ ...teachingCase, finalDiagnosis: e.target.value })}
                placeholder="Confirmed diagnosis..."
              />
            </div>
            <div>
              <label style={{ fontSize: 11, fontWeight: 600, display: 'block', marginBottom: 4 }}>
                Teaching Pearls
              </label>
              <textarea
                className="sf-input"
                rows={2}
                value={teachingCase.teachingPearls}
                onChange={(e) => onChange({ ...teachingCase, teachingPearls: e.target.value })}
                placeholder="Take-home clinical points..."
                style={{ resize: 'vertical', minHeight: 48, fontFamily: 'inherit', padding: 6 }}
              />
            </div>
          </>
        )}

        {/* Key Image Snapshots */}
        <div style={{ borderTop: '1px solid var(--border-hairline)', paddingTop: 8 }}>
          <div style={{ fontSize: 11, fontWeight: 600, marginBottom: 6 }}>
            Key Finding Snapshots (Slide {currentSlideIndex + 1})
          </div>
          <div style={{ display: 'flex', gap: 4, marginBottom: 6 }}>
            <input
              className="sf-input"
              value={snapLabel}
              onChange={(e) => setSnapLabel(e.target.value)}
              placeholder={`Key View #${teachingCase.snapshots.length + 1}`}
              style={{ flex: 1 }}
            />
            <button
              type="button"
              className="sf-btn sf-btn-primary"
              style={{ minHeight: 28, padding: '0 8px', fontSize: 11 }}
              onClick={() => {
                onCaptureSnapshot(snapLabel.trim() || `Slice ${currentSlideIndex + 1}`);
                setSnapLabel('');
              }}
            >
              <BookmarkPlus size={12} /> Save
            </button>
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
            {teachingCase.snapshots.map((snap) => (
              <button
                key={snap.id}
                type="button"
                className="sf-btn sf-btn-outline"
                style={{ minHeight: 24, padding: '2px 8px', fontSize: 11 }}
                onClick={() => onJumpToSnapshot(snap.id)}
              >
                {snap.label} (#{snap.slideIndex + 1})
              </button>
            ))}
          </div>
        </div>
      </div>
    </aside>
  );
};
