import type { DicomWindowLevel } from '../shared/dicomModel';
import type { AnnotationItem, SlideFlowDocument } from '../shared/documentModel';
import type { MediaPlaybackState } from '../shared/mediaPlayback';
import {
  applyAnnotationDeltaToMap,
  type AnnotationDeltaOp,
  type AudienceInputEvent,
  type AudienceSyncPayload,
  type ControlAuthorityMode,
  type ControlSourceRole,
  type DicomAudienceSyncDescriptor,
  type DicomAudienceSyncStatus,
  type LivePresenterState,
  type NormalizedAudienceViewport,
} from '../shared/ipc';

import {
  clonePaneState,
  cloneNormalizedViewport,
  type MultiPaneWorkspaceState,
} from '../shared/multiPane';

export { applyAnnotationDeltaToMap };

const VIEWPORT_POS_EPSILON = 0.5;
const VIEWPORT_ZOOM_EPSILON = 0.002;
const SHARED_LEASE_MS = 450;
const PRIORITY_LEASE_MS = 1500;

function viewportsDiffer(
  a?: NormalizedAudienceViewport | null,
  b?: NormalizedAudienceViewport | null
): boolean {
  if (!a && !b) return false;
  if (!a || !b) return true;
  return (
    Math.abs(a.centerSlideX - b.centerSlideX) > VIEWPORT_POS_EPSILON ||
    Math.abs(a.centerSlideY - b.centerSlideY) > VIEWPORT_POS_EPSILON ||
    Math.abs(a.relativeZoom - b.relativeZoom) > VIEWPORT_ZOOM_EPSILON
  );
}

export interface ProcessAudienceInputOptions {
  senderDisplayId: number;
  interactiveDisplayIds: number[];
  nowMs?: number;
}

export interface ProcessAudienceInputResult {
  accepted: boolean;
  reason?: string;
  event?: AudienceInputEvent;
}

export interface ProcessStudioSyncResult {
  outboundPayload: AudienceSyncPayload;
  viewportSuppressed: boolean;
}

/**
 * Deterministic single coordinator for multi-display presentation state, viewport
 * lease arbitration (eliminating tug-of-war between laptop and Smart Board),
 * annotation delta tracking, and late-join / hot-plug hydration.
 */
export class MultiDisplaySyncCoordinator {
  private controlAuthority: ControlAuthorityMode;
  private syncSeq = 0;
  private viewportOwner: ControlSourceRole | null = null;
  private viewportOwnerDisplayId: number | null = null;
  private viewportLeaseUntilMs = 0;
  private lastNormalizedViewport: NormalizedAudienceViewport | null = null;
  private cachedDoc: SlideFlowDocument | null = null;
  private cachedAdditionalDocs: Record<string, SlideFlowDocument> = {};
  private cachedAdditionalPdfBytes: Record<string, string> = {};
  private cachedAdditionalDicomSyncs: Record<string, DicomAudienceSyncDescriptor> = {};
  private lastPaneViewports: Record<string, NormalizedAudienceViewport> = {};
  private paneViewportOwners: Record<
    string,
    { owner: ControlSourceRole; displayId: number | null; leaseUntilMs: number }
  > = {};
  private cachedAnnotations: Record<string, AnnotationItem[]> | undefined = undefined;
  private cachedPdfBytesBase64: string | null | undefined = undefined;
  private cachedMediaStates: Record<string, MediaPlaybackState> | undefined = undefined;
  private cachedDicomSync: DicomAudienceSyncDescriptor | null | undefined = undefined;
  private cachedDicomSliceBuffers: Record<string, string> | undefined = undefined;
  private lastDicomSyncStatus: DicomAudienceSyncStatus | null = null;
  private cachedDicomWindowLevel: DicomWindowLevel | null | undefined = undefined;
  private cachedDicomPrivacyMask: boolean | undefined = undefined;
  private cachedPresenterState: LivePresenterState | null = null;

  constructor(initialAuthority: ControlAuthorityMode = 'shared') {
    this.controlAuthority = initialAuthority;
  }

  public getControlAuthority(): ControlAuthorityMode {
    return this.controlAuthority;
  }

  public setControlAuthority(mode: ControlAuthorityMode): void {
    this.controlAuthority = mode;
    if (mode === 'operator-priority' && this.viewportOwner === 'board') {
      this.viewportOwner = null;
      this.viewportOwnerDisplayId = null;
      this.viewportLeaseUntilMs = 0;
    } else if (mode === 'board-priority' && this.viewportOwner === 'operator') {
      this.viewportOwner = null;
      this.viewportOwnerDisplayId = null;
      this.viewportLeaseUntilMs = 0;
    }
  }

  public getSyncSeq(): number {
    return this.syncSeq;
  }

  public getViewportOwner(): ControlSourceRole | null {
    return this.viewportOwner;
  }

  public clearCachedState(): void {
    this.cachedDoc = null;
    this.cachedAdditionalDocs = {};
    this.cachedAdditionalPdfBytes = {};
    this.cachedAdditionalDicomSyncs = {};
    this.lastPaneViewports = {};
    this.paneViewportOwners = {};
    this.cachedAnnotations = undefined;
    this.cachedPdfBytesBase64 = undefined;
    this.cachedMediaStates = undefined;
    this.cachedDicomSync = undefined;
    this.cachedDicomSliceBuffers = undefined;
    this.lastDicomSyncStatus = null;
    this.cachedDicomWindowLevel = undefined;
    this.cachedDicomPrivacyMask = undefined;
    this.cachedPresenterState = null;
    this.viewportOwner = null;
    this.viewportOwnerDisplayId = null;
    this.viewportLeaseUntilMs = 0;
    this.lastNormalizedViewport = null;
  }

  public handleDisplayDisconnected(displayId: number): void {
    if (this.viewportOwner === 'board' && this.viewportOwnerDisplayId === displayId) {
      this.viewportOwner = null;
      this.viewportOwnerDisplayId = null;
      this.viewportLeaseUntilMs = 0;
    }
    for (const [paneId, entry] of Object.entries(this.paneViewportOwners)) {
      if (entry.owner === 'board' && entry.displayId === displayId) {
        delete this.paneViewportOwners[paneId];
      }
    }
  }

  public applyDelta(delta: AnnotationDeltaOp): void {
    this.cachedAnnotations = applyAnnotationDeltaToMap(this.cachedAnnotations ?? {}, delta);
  }

  public getActiveDicomSync(): DicomAudienceSyncDescriptor | null {
    return this.cachedDicomSync ?? null;
  }

  public getActiveDicomSyncForToken(studyToken: string): DicomAudienceSyncDescriptor | null {
    if (this.cachedDicomSync && this.cachedDicomSync.studyToken === studyToken) {
      return this.cachedDicomSync;
    }
    for (const desc of Object.values(this.cachedAdditionalDicomSyncs)) {
      if (desc.studyToken === studyToken) {
        return desc;
      }
    }
    return null;
  }

  public updateAudienceDicomSyncStatus(status: DicomAudienceSyncStatus): DicomAudienceSyncStatus | null {
    if (!this.cachedDicomSync) {
      return null;
    }
    // Discard stale status reports from earlier sync generations or switched studies
    if (
      status.syncGeneration < this.cachedDicomSync.syncGeneration ||
      (status.docId && status.docId !== this.cachedDicomSync.docId)
    ) {
      return null;
    }
    this.lastDicomSyncStatus = structuredClone(status);
    return this.lastDicomSyncStatus;
  }

  public getAudienceDicomSyncStatus(): DicomAudienceSyncStatus | null {
    return this.lastDicomSyncStatus ? structuredClone(this.lastDicomSyncStatus) : null;
  }

  public processStudioSync(
    payload: AudienceSyncPayload,
    nowMs = Date.now()
  ): ProcessStudioSyncResult {
    this.syncSeq += 1;

    if (payload.document !== undefined) {
      this.cachedDoc = payload.document ?? null;
      if (payload.document?.sourceFormat !== 'dicom') {
        this.cachedDicomSync = undefined;
        this.cachedDicomSliceBuffers = undefined;
        this.lastDicomSyncStatus = null;
        this.cachedDicomWindowLevel = undefined;
        this.cachedDicomPrivacyMask = undefined;
      }
    }
    if (payload.additionalDocuments !== undefined) {
      for (const [docId, docObj] of Object.entries(payload.additionalDocuments)) {
        this.cachedAdditionalDocs[docId] = docObj;
      }
    }
    if (payload.additionalPdfBytesBase64 !== undefined) {
      for (const [docId, b64] of Object.entries(payload.additionalPdfBytesBase64)) {
        this.cachedAdditionalPdfBytes[docId] = b64;
      }
    }
    if (payload.additionalDicomSyncs !== undefined) {
      for (const [docId, desc] of Object.entries(payload.additionalDicomSyncs)) {
        this.cachedAdditionalDicomSyncs[docId] = structuredClone(desc);
      }
    }
    if (payload.presenterState.multiPane) {
      const referencedDocIds = new Set(payload.presenterState.multiPane.panes.map((p) => p.documentId));
      if (this.cachedDoc?.id) referencedDocIds.add(this.cachedDoc.id);
      for (const docId of Object.keys(this.cachedAdditionalDocs)) {
        if (!referencedDocIds.has(docId)) {
          delete this.cachedAdditionalDocs[docId];
          delete this.cachedAdditionalPdfBytes[docId];
          delete this.cachedAdditionalDicomSyncs[docId];
        }
      }
    } else if (payload.presenterState.multiPane === null) {
      this.cachedAdditionalDocs = {};
      this.cachedAdditionalPdfBytes = {};
      this.cachedAdditionalDicomSyncs = {};
      this.lastPaneViewports = {};
      this.paneViewportOwners = {};
    }
    if (payload.pdfBytesBase64 !== undefined) {
      this.cachedPdfBytesBase64 = payload.pdfBytesBase64;
    }
    if (payload.dicomSync !== undefined) {
      this.cachedDicomSync = payload.dicomSync ? structuredClone(payload.dicomSync) : null;
      this.cachedDicomSliceBuffers = undefined;
      this.lastDicomSyncStatus = null;
    }
    if (payload.dicomSliceBuffers !== undefined && this.cachedDicomSync === undefined) {
      this.cachedDicomSliceBuffers = payload.dicomSliceBuffers;
    }
    if (payload.presenterState.dicomWindowLevel !== undefined) {
      this.cachedDicomWindowLevel = payload.presenterState.dicomWindowLevel
        ? { ...payload.presenterState.dicomWindowLevel }
        : null;
    }
    if (payload.presenterState.dicomPrivacyMask !== undefined) {
      this.cachedDicomPrivacyMask = payload.presenterState.dicomPrivacyMask;
    }
    if (payload.presenterState.mediaStates !== undefined) {
      this.cachedMediaStates = structuredClone(payload.presenterState.mediaStates);
    }
    if (payload.annotationDelta !== undefined) {
      this.applyDelta(payload.annotationDelta);
    } else if (payload.annotations !== undefined) {
      this.cachedAnnotations = structuredClone(payload.annotations);
    }

    const incomingVp = payload.presenterState.normalizedViewport;
    const boardLeaseActive =
      this.viewportOwner === 'board' &&
      nowMs < this.viewportLeaseUntilMs &&
      this.lastNormalizedViewport !== null;

    let viewportSuppressed = false;
    let effectiveVp = incomingVp;

    if (boardLeaseActive && this.controlAuthority !== 'operator-priority') {
      if (viewportsDiffer(incomingVp, this.lastNormalizedViewport)) {
        viewportSuppressed = true;
      }
      effectiveVp = this.lastNormalizedViewport ? { ...this.lastNormalizedViewport } : incomingVp;
    } else if (incomingVp && viewportsDiffer(incomingVp, this.lastNormalizedViewport)) {
      this.lastNormalizedViewport = { ...incomingVp };
      this.viewportOwner = 'operator';
      this.viewportOwnerDisplayId = null;
      const leaseDuration =
        this.controlAuthority === 'operator-priority'
          ? PRIORITY_LEASE_MS
          : this.controlAuthority === 'shared'
          ? SHARED_LEASE_MS
          : 0;
      this.viewportLeaseUntilMs = nowMs + leaseDuration;
    } else if (incomingVp && !this.lastNormalizedViewport) {
      this.lastNormalizedViewport = { ...incomingVp };
    }

    let effectiveMultiPane: MultiPaneWorkspaceState | null | undefined =
      payload.presenterState.multiPane !== undefined
        ? payload.presenterState.multiPane
          ? {
              ...payload.presenterState.multiPane,
              panes: payload.presenterState.multiPane.panes.map((p) => clonePaneState(p)),
              retainedPanes: Object.fromEntries(
                Object.entries(payload.presenterState.multiPane.retainedPanes).map(([k, v]) => [
                  k,
                  clonePaneState(v),
                ])
              ),
              sync: { ...payload.presenterState.multiPane.sync },
            }
          : null
        : this.cachedPresenterState?.multiPane;

    if (effectiveMultiPane) {
      const syncedPanes = effectiveMultiPane.panes.map((pane) => {
        const lease = this.paneViewportOwners[pane.paneId];
        const boardPaneLease =
          lease && lease.owner === 'board' && nowMs < lease.leaseUntilMs && this.lastPaneViewports[pane.paneId];
        if (boardPaneLease && this.controlAuthority !== 'operator-priority') {
          if (viewportsDiffer(pane.normalizedViewport, this.lastPaneViewports[pane.paneId])) {
            viewportSuppressed = true;
          }
          return {
            ...clonePaneState(pane),
            normalizedViewport: cloneNormalizedViewport(this.lastPaneViewports[pane.paneId]),
          };
        }
        if (viewportsDiffer(pane.normalizedViewport, this.lastPaneViewports[pane.paneId])) {
          this.lastPaneViewports[pane.paneId] = cloneNormalizedViewport(pane.normalizedViewport);
          const leaseDuration =
            this.controlAuthority === 'operator-priority'
              ? PRIORITY_LEASE_MS
              : this.controlAuthority === 'shared'
              ? SHARED_LEASE_MS
              : 0;
          this.paneViewportOwners[pane.paneId] = {
            owner: 'operator',
            displayId: null,
            leaseUntilMs: nowMs + leaseDuration,
          };
        } else if (!this.lastPaneViewports[pane.paneId]) {
          this.lastPaneViewports[pane.paneId] = cloneNormalizedViewport(pane.normalizedViewport);
        }
        return pane;
      });
      effectiveMultiPane = {
        ...effectiveMultiPane,
        panes: syncedPanes,
      };
    }

    const outboundPresenterState: LivePresenterState = {
      ...payload.presenterState,
      ...(effectiveVp !== undefined ? { normalizedViewport: effectiveVp } : {}),
      ...(effectiveMultiPane !== undefined ? { multiPane: effectiveMultiPane } : {}),
      ...(this.cachedMediaStates !== undefined && payload.presenterState.mediaStates === undefined
        ? { mediaStates: structuredClone(this.cachedMediaStates) }
        : {}),
      ...(this.cachedDicomWindowLevel !== undefined && payload.presenterState.dicomWindowLevel === undefined
        ? { dicomWindowLevel: this.cachedDicomWindowLevel ? { ...this.cachedDicomWindowLevel } : null }
        : {}),
      ...(this.cachedDicomPrivacyMask !== undefined && payload.presenterState.dicomPrivacyMask === undefined
        ? { dicomPrivacyMask: this.cachedDicomPrivacyMask }
        : {}),
      controlAuthority: this.controlAuthority,
    };
    this.cachedPresenterState = outboundPresenterState;

    const outboundPayload: AudienceSyncPayload = {
      ...payload,
      presenterState: outboundPresenterState,
      syncSeq: this.syncSeq,
      ...(this.viewportOwner ? { viewportOwner: this.viewportOwner } : {}),
    };

    return { outboundPayload, viewportSuppressed };
  }

  public processAudienceInput(
    ev: AudienceInputEvent,
    opts: ProcessAudienceInputOptions
  ): ProcessAudienceInputResult {
    const nowMs = opts.nowMs ?? Date.now();
    if (!opts.interactiveDisplayIds.includes(opts.senderDisplayId)) {
      return { accepted: false, reason: 'passive-display' };
    }

    if (
      this.controlAuthority === 'operator-priority' &&
      (ev.type === 'viewport' ||
        ev.type === 'slide-nav' ||
        ev.type === 'slide-jump' ||
        ev.type === 'pane-focus' ||
        ev.type === 'pointer' ||
        ev.type === 'whiteboard-toggle' ||
        ev.type === 'split-toggle' ||
        ev.type === 'media-command' ||
        ev.type === 'dicom-window-level' ||
        ev.type === 'dicom-privacy')
    ) {
      return { accepted: false, reason: 'operator-priority' };
    }

    if (ev.type === 'pane-focus' && this.cachedPresenterState?.multiPane) {
      const exists = this.cachedPresenterState.multiPane.panes.some((p) => p.paneId === ev.paneId);
      if (exists) {
        this.cachedPresenterState = {
          ...this.cachedPresenterState,
          multiPane: {
            ...this.cachedPresenterState.multiPane,
            activePaneId: ev.paneId,
          },
        };
      }
    }

    if (ev.type === 'viewport') {
      const targetPaneId = ev.paneId;
      const paneLease = targetPaneId ? this.paneViewportOwners[targetPaneId] : undefined;
      if (
        this.controlAuthority === 'shared' &&
        ((paneLease && paneLease.owner === 'operator' && nowMs < paneLease.leaseUntilMs) ||
          (!targetPaneId && this.viewportOwner === 'operator' && nowMs < this.viewportLeaseUntilMs))
      ) {
        return { accepted: false, reason: 'viewport-lease-held-by-operator' };
      }
      const leaseDuration =
        this.controlAuthority === 'board-priority' ? PRIORITY_LEASE_MS : SHARED_LEASE_MS;
      if (targetPaneId) {
        this.lastPaneViewports[targetPaneId] = cloneNormalizedViewport(ev.normalizedViewport);
        this.paneViewportOwners[targetPaneId] = {
          owner: 'board',
          displayId: opts.senderDisplayId,
          leaseUntilMs: nowMs + leaseDuration,
        };
      }
      const isPrimaryPane =
        !targetPaneId ||
        !this.cachedPresenterState?.multiPane?.panes.length ||
        this.cachedPresenterState.multiPane.panes[0].paneId === targetPaneId;
      if (isPrimaryPane) {
        this.viewportOwner = 'board';
        this.viewportOwnerDisplayId = opts.senderDisplayId;
        this.viewportLeaseUntilMs = nowMs + leaseDuration;
        this.lastNormalizedViewport = { ...ev.normalizedViewport };
      }
    }

    const taggedEvent: AudienceInputEvent =
      ev.type === 'annotation-add'
        ? {
            ...ev,
            item: { ...ev.item, author: 'board' },
            source: 'board',
          }
        : {
            ...ev,
            source: 'board',
          };

    return { accepted: true, event: taggedEvent };
  }

  public buildHydrationSnapshot(): AudienceSyncPayload | null {
    if (!this.cachedPresenterState) return null;
    const hydratedMultiPane = this.cachedPresenterState.multiPane
      ? {
          ...this.cachedPresenterState.multiPane,
          panes: this.cachedPresenterState.multiPane.panes.map((p) => {
            const latestVp = this.lastPaneViewports[p.paneId];
            return latestVp
              ? { ...clonePaneState(p), normalizedViewport: cloneNormalizedViewport(latestVp) }
              : clonePaneState(p);
          }),
          retainedPanes: Object.fromEntries(
            Object.entries(this.cachedPresenterState.multiPane.retainedPanes).map(([k, v]) => [
              k,
              clonePaneState(v),
            ])
          ),
          sync: { ...this.cachedPresenterState.multiPane.sync },
        }
      : this.cachedPresenterState.multiPane;

    const presenterState: LivePresenterState = {
      ...this.cachedPresenterState,
      ...(hydratedMultiPane !== undefined ? { multiPane: hydratedMultiPane } : {}),
      ...(this.lastNormalizedViewport
        ? { normalizedViewport: { ...this.lastNormalizedViewport } }
        : {}),
      ...(this.cachedMediaStates !== undefined ? { mediaStates: structuredClone(this.cachedMediaStates) } : {}),
      ...(this.cachedDicomWindowLevel !== undefined
        ? { dicomWindowLevel: this.cachedDicomWindowLevel ? { ...this.cachedDicomWindowLevel } : null }
        : {}),
      ...(this.cachedDicomPrivacyMask !== undefined ? { dicomPrivacyMask: this.cachedDicomPrivacyMask } : {}),
      controlAuthority: this.controlAuthority,
    };
    return {
      presenterState,
      document: this.cachedDoc,
      ...(Object.keys(this.cachedAdditionalDocs).length > 0
        ? { additionalDocuments: this.cachedAdditionalDocs }
        : {}),
      ...(Object.keys(this.cachedAdditionalPdfBytes).length > 0
        ? { additionalPdfBytesBase64: this.cachedAdditionalPdfBytes }
        : {}),
      ...(Object.keys(this.cachedAdditionalDicomSyncs).length > 0
        ? { additionalDicomSyncs: structuredClone(this.cachedAdditionalDicomSyncs) }
        : {}),
      annotations: this.cachedAnnotations,
      pdfBytesBase64: this.cachedPdfBytesBase64,
      ...(this.cachedDicomSync !== undefined ? { dicomSync: structuredClone(this.cachedDicomSync) } : {}),
      ...(this.cachedDicomSliceBuffers !== undefined ? { dicomSliceBuffers: this.cachedDicomSliceBuffers } : {}),
      syncSeq: this.syncSeq,
      ...(this.viewportOwner ? { viewportOwner: this.viewportOwner } : {}),
    };
  }
}
