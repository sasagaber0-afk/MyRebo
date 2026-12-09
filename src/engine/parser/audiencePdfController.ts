import type { SlideFlowDocument } from '@shared/documentModel';
import type { AudienceOutputState } from '@shared/ipc';
import type { SlideThumbnailService } from '@engine/renderer/thumbnailCache';
import {
  acquirePdfLease,
  getPdfBundle,
  registerPdfBundleWithLease,
  releaseAllPdfBundles,
  type PdfJsGetDocumentLike,
  type PdfLease,
} from './pdfParser';

export interface AudiencePdfSyncInput {
  currentDoc: SlideFlowDocument | null;
  hasDocumentUpdate: boolean;
  nextDocumentPayload?: SlideFlowDocument | null;
  frozenSnapshotDoc?: SlideFlowDocument | null;
  outputState: AudienceOutputState;
  prevOutputState: AudienceOutputState;
  pdfBytesBase64?: string | null;
  getDocumentOverride?: PdfJsGetDocumentLike;
  onPdfReady?: () => void;
}

/**
 * Owns exact PdfLease handles for an AudienceView instance, isolating React StrictMode
 * component unmounts (which release only component-owned leases) from actual renderer
 * beforeunload shutdown (which forces process-wide teardown).
 */
export class AudiencePdfLifecycleController {
  private active = false;
  private liveDocId: string | null = null;
  private liveLease: PdfLease | null = null;
  private pendingLiveLoad: { docId: string; abort: AbortController } | null = null;
  private pendingFrozenLoad: { docId: string; abort: AbortController } | null = null;
  private frozenDocId: string | null = null;
  private frozenIsPdf = false;
  private frozenLease: PdfLease | null = null;

  constructor(private readonly thumbnailService?: SlideThumbnailService) {}

  public activate(): void {
    this.active = true;
  }

  public getOwnedState(): {
    active: boolean;
    liveDocId: string | null;
    liveConsumerId: string | null;
    frozenDocId: string | null;
    frozenConsumerId: string | null;
    pendingDocId: string | null;
    pendingLiveDocId: string | null;
    pendingFrozenDocId: string | null;
  } {
    return {
      active: this.active,
      liveDocId: this.liveDocId,
      liveConsumerId: this.liveLease?.consumerId ?? null,
      frozenDocId: this.frozenDocId,
      frozenConsumerId: this.frozenLease?.consumerId ?? null,
      pendingDocId: this.pendingLiveLoad?.docId ?? this.pendingFrozenLoad?.docId ?? null,
      pendingLiveDocId: this.pendingLiveLoad?.docId ?? null,
      pendingFrozenDocId: this.pendingFrozenLoad?.docId ?? null,
    };
  }

  private releaseLiveLease(): void {
    if (!this.liveLease) return;
    const old = this.liveLease;
    this.liveLease = null;
    void old.release();
  }

  private releaseFrozenLease(nextLiveDocId?: string | null): void {
    const effectiveLiveDocId = nextLiveDocId !== undefined ? nextLiveDocId : this.liveDocId;
    if (this.pendingFrozenLoad) {
      if (
        this.pendingFrozenLoad.docId === effectiveLiveDocId &&
        !this.liveLease &&
        !this.pendingLiveLoad
      ) {
        this.pendingLiveLoad = this.pendingFrozenLoad;
        this.pendingFrozenLoad = null;
      } else {
        this.pendingFrozenLoad.abort.abort();
        this.pendingFrozenLoad = null;
      }
    }
    this.frozenDocId = null;
    this.frozenIsPdf = false;
    if (!this.frozenLease) return;
    const old = this.frozenLease;
    this.frozenLease = null;
    void old.release();
  }

  private promoteOrAbortPendingLiveLoad(): void {
    if (!this.pendingLiveLoad) return;
    if (
      this.pendingLiveLoad.docId === this.frozenDocId &&
      this.frozenIsPdf &&
      !this.frozenLease
    ) {
      if (this.pendingFrozenLoad && this.pendingFrozenLoad.docId !== this.pendingLiveLoad.docId) {
        this.pendingFrozenLoad.abort.abort();
      }
      this.pendingFrozenLoad = this.pendingLiveLoad;
    } else {
      this.pendingLiveLoad.abort.abort();
    }
    this.pendingLiveLoad = null;
  }

  public handleSync(input: AudiencePdfSyncInput): void {
    if (!this.active) return;

    const {
      currentDoc,
      hasDocumentUpdate,
      nextDocumentPayload,
      frozenSnapshotDoc,
      outputState,
      prevOutputState,
      pdfBytesBase64,
      getDocumentOverride,
      onPdfReady,
    } = input;

    const incomingDoc = hasDocumentUpdate ? (nextDocumentPayload ?? null) : currentDoc;
    const nextLiveDocId = hasDocumentUpdate ? (nextDocumentPayload?.id ?? null) : this.liveDocId;

    // 1. Track frozen snapshot ownership authoritatively (survives StrictMode replay when initially frozen)
    if (outputState === 'frozen') {
      let snapshotDocToApply: SlideFlowDocument | null | undefined;
      if (frozenSnapshotDoc !== undefined) {
        snapshotDocToApply = frozenSnapshotDoc;
      } else if (prevOutputState !== 'frozen' || this.frozenDocId === null) {
        snapshotDocToApply = currentDoc ?? incomingDoc;
      }

      if (snapshotDocToApply !== undefined) {
        const nextFrozenId = snapshotDocToApply?.id ?? null;
        const nextFrozenIsPdf = snapshotDocToApply?.sourceFormat === 'pdf';
        if (nextFrozenId !== this.frozenDocId || nextFrozenIsPdf !== this.frozenIsPdf) {
          this.releaseFrozenLease(nextLiveDocId);
          this.frozenDocId = nextFrozenId;
          this.frozenIsPdf = nextFrozenIsPdf;
        }
      }

      if (this.frozenIsPdf && this.frozenDocId && !this.frozenLease) {
        if (
          (this.liveLease && this.liveLease.docId === this.frozenDocId && !this.liveLease.bundle.isReleased()) ||
          getPdfBundle(this.frozenDocId)
        ) {
          this.frozenLease = acquirePdfLease(this.frozenDocId, 'audience-frozen');
        }
      }
    } else {
      this.releaseFrozenLease(nextLiveDocId);
    }

    // 2. Release prior live lease when switching away to a different document
    if (hasDocumentUpdate) {
      const prevDoc = currentDoc;
      const nextDoc = nextDocumentPayload ?? null;
      if (prevDoc && (!nextDoc || prevDoc.id !== nextDoc.id)) {
        this.promoteOrAbortPendingLiveLoad();
        this.releaseLiveLease();
        if (prevDoc.sourceFormat !== 'pdf' && this.frozenDocId !== prevDoc.id) {
          this.thumbnailService?.invalidateDoc(prevDoc.id);
        }
      }
      this.liveDocId = nextDoc?.id ?? null;
    }

    // 3. Ensure a single exact live lease for the current live PDF document
    const targetDoc = incomingDoc;
    if (!targetDoc || targetDoc.sourceFormat !== 'pdf') {
      return;
    }

    if (this.liveLease && this.liveLease.docId === targetDoc.id && !this.liveLease.bundle.isReleased()) {
      if (this.frozenIsPdf && this.frozenDocId === targetDoc.id && !this.frozenLease) {
        this.frozenLease = acquirePdfLease(targetDoc.id, 'audience-frozen');
      }
      return;
    }

    if (this.pendingLiveLoad?.docId === targetDoc.id || this.pendingFrozenLoad?.docId === targetDoc.id) {
      return;
    }

    const existingBundle = getPdfBundle(targetDoc.id);
    if (existingBundle && !existingBundle.isReleased()) {
      this.releaseLiveLease();
      this.liveLease = acquirePdfLease(targetDoc.id, 'audience-live');
      this.liveDocId = targetDoc.id;
      if (this.frozenIsPdf && this.frozenDocId === targetDoc.id && !this.frozenLease) {
        this.frozenLease = acquirePdfLease(targetDoc.id, 'audience-frozen');
      }
      onPdfReady?.();
      return;
    }

    if (!pdfBytesBase64) return;

    this.promoteOrAbortPendingLiveLoad();

    const ac = new AbortController();
    this.pendingLiveLoad = { docId: targetDoc.id, abort: ac };
    this.liveDocId = targetDoc.id;

    try {
      const bin = atob(pdfBytesBase64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) {
        bytes[i] = bin.charCodeAt(i);
      }
      void registerPdfBundleWithLease(targetDoc, bytes, {
        ownerId: 'audience-live',
        storeBase64: false,
        signal: ac.signal,
        getDocumentOverride,
      })
        .then((acquiredLease) => {
          if (this.pendingLiveLoad?.abort === ac) {
            this.pendingLiveLoad = null;
          }
          if (this.pendingFrozenLoad?.abort === ac) {
            this.pendingFrozenLoad = null;
          }

          if (!this.active || ac.signal.aborted) {
            void acquiredLease.release();
            return;
          }

          if (this.frozenIsPdf && this.frozenDocId === targetDoc.id && !this.frozenLease) {
            this.frozenLease = acquirePdfLease(targetDoc.id, 'audience-frozen');
          }

          if (this.liveDocId !== targetDoc.id) {
            void acquiredLease.release();
            if (this.frozenIsPdf && this.frozenDocId === targetDoc.id && this.frozenLease) {
              onPdfReady?.();
            }
            return;
          }

          this.releaseLiveLease();
          this.liveLease = acquiredLease;
          onPdfReady?.();
        })
        .catch(() => {
          if (this.pendingLiveLoad?.abort === ac) {
            this.pendingLiveLoad = null;
          }
          if (this.pendingFrozenLoad?.abort === ac) {
            this.pendingFrozenLoad = null;
          }
        });
    } catch {
      if (this.pendingLiveLoad?.abort === ac) {
        this.pendingLiveLoad = null;
      }
      if (this.pendingFrozenLoad?.abort === ac) {
        this.pendingFrozenLoad = null;
      }
    }
  }

  /**
   * Releases ONLY leases owned by this component (safe under React StrictMode replay).
   */
  public releaseOwnedResources(): void {
    this.active = false;
    if (this.pendingLiveLoad) {
      this.pendingLiveLoad.abort.abort();
      this.pendingLiveLoad = null;
    }
    if (this.pendingFrozenLoad) {
      this.pendingFrozenLoad.abort.abort();
      this.pendingFrozenLoad = null;
    }
    this.releaseFrozenLease();
    this.releaseLiveLease();
    this.liveDocId = null;
  }

  /**
   * Process-wide teardown triggered only by actual window/renderer unload.
   */
  public handleRendererShutdown(): Promise<void> {
    this.releaseOwnedResources();
    this.thumbnailService?.clear();
    return releaseAllPdfBundles({ force: true });
  }
}
