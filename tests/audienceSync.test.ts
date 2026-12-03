import { describe, expect, it } from 'vitest';
import { AnnotationStore } from '@engine/annotations/annotationEngine';
import { resolveAudienceInteractiveCapabilities } from '@renderer/components/AudienceView';
import type { AnnotationItem } from '@shared/documentModel';
import type { AudienceInputEvent } from '@shared/ipc';

function dispatchAudienceInputToStore(
  ev: AudienceInputEvent,
  store: AnnotationStore,
  curSlideIndex: { value: number },
  totalSlides: number
): void {
  if (ev.type === 'annotation-add') {
    store.addItem(ev.item);
  } else if (ev.type === 'annotation-replace-slide') {
    store.replaceSlideItems(ev.slideId, ev.items, true);
  } else if (ev.type === 'annotation-undo') {
    store.undo();
  } else if (ev.type === 'annotation-redo') {
    store.redo();
  } else if (ev.type === 'annotation-clear') {
    store.clearSlide(ev.slideId);
  } else if (ev.type === 'slide-nav') {
    curSlideIndex.value = Math.max(0, Math.min(totalSlides - 1, curSlideIndex.value + ev.delta));
  } else if (ev.type === 'slide-jump') {
    curSlideIndex.value = Math.max(0, Math.min(totalSlides - 1, ev.index));
  }
}

describe('Task F — Interactive Audience View & Single-Source-of-Truth Sync', () => {
  it('hides slide browser and interactive docks on passive projectors and halted output states', () => {
    // Passive display never receives interactive UI
    const passive = resolveAudienceInteractiveCapabilities({
      isInteractiveDisplay: false,
      outputState: 'normal',
      panelEnabledInSettings: true,
      slidePanelOpen: true,
    });
    expect(passive.canInteract).toBe(false);
    expect(passive.showFloatingDock).toBe(false);
    expect(passive.showSlidePanel).toBe(false);

    // Interactive display on Black, White, or Frozen suppresses all interactive overlays cleanly
    for (const outputState of ['black', 'white', 'frozen'] as const) {
      const halted = resolveAudienceInteractiveCapabilities({
        isInteractiveDisplay: true,
        outputState,
        panelEnabledInSettings: true,
        slidePanelOpen: true,
      });
      expect(halted.canInteract).toBe(false);
      expect(halted.showFloatingDock).toBe(false);
      expect(halted.showSlidePanel).toBe(false);
    }

    // Interactive live normal output obeys panel setting & toggle state
    const liveWithPanelDisabled = resolveAudienceInteractiveCapabilities({
      isInteractiveDisplay: true,
      outputState: 'normal',
      panelEnabledInSettings: false,
      slidePanelOpen: true,
    });
    expect(liveWithPanelDisabled.canInteract).toBe(true);
    expect(liveWithPanelDisabled.showFloatingDock).toBe(true);
    expect(liveWithPanelDisabled.showSlidePanel).toBe(false);

    const liveFull = resolveAudienceInteractiveCapabilities({
      isInteractiveDisplay: true,
      outputState: 'normal',
      panelEnabledInSettings: true,
      slidePanelOpen: true,
    });
    expect(liveFull.showSlidePanel).toBe(true);
  });

  it('routes slide-jump and annotation-replace-slide edits back to central studio state cleanly with undo', () => {
    const centralStore = new AnnotationStore();
    const curSlideIndex = { value: 0 };

    const stroke: AnnotationItem = {
      id: 'aud-ink-1',
      slideId: 's3',
      kind: 'pen',
      color: '#3B82F6',
      thickness: 3,
      opacity: 1,
      temporary: false,
      points: [
        { x: 10, y: 10 },
        { x: 100, y: 10 },
      ],
      createdAt: 1,
    };

    dispatchAudienceInputToStore({ type: 'slide-jump', index: 2 }, centralStore, curSlideIndex, 10);
    expect(curSlideIndex.value).toBe(2);

    dispatchAudienceInputToStore({ type: 'annotation-add', item: stroke }, centralStore, curSlideIndex, 10);
    expect(centralStore.getForSlide('s3').length).toBe(1);

    // Interactive board performs partial ink erase split -> emits annotation-replace-slide
    const splitFragments: AnnotationItem[] = [
      { ...stroke, points: [{ x: 10, y: 10 }, { x: 40, y: 10 }] },
      { ...stroke, id: 'aud-ink-2', points: [{ x: 70, y: 10 }, { x: 100, y: 10 }] },
    ];
    dispatchAudienceInputToStore(
      { type: 'annotation-replace-slide', slideId: 's3', items: splitFragments },
      centralStore,
      curSlideIndex,
      10
    );
    expect(centralStore.getForSlide('s3').length).toBe(2);

    // Undo in central store cleanly restores pre-split single stroke!
    dispatchAudienceInputToStore({ type: 'annotation-undo' }, centralStore, curSlideIndex, 10);
    expect(centralStore.getForSlide('s3').length).toBe(1);
    expect(centralStore.getForSlide('s3')[0].points.length).toBe(2);
    expect(centralStore.getForSlide('s3')[0].points[1].x).toBe(100);
  });
});
