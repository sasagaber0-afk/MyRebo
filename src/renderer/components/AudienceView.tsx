import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  LayoutGrid,
  Maximize2,
  X,
} from 'lucide-react';
import type { AnnotationItem, SlideFlowDocument } from '@shared/documentModel';
import type {
  DicomAudienceSyncDescriptor,
  DicomAudienceSyncStatus,
  AudienceOutputState,
  AudienceSyncPayload,
  LivePresenterState,
  NormalizedAudienceViewport,
} from '@shared/ipc';
import { resolveSlideMmPerPt } from '@shared/clinicalTools';
import { AudienceDicomSyncController } from '@engine/dicom/audienceDicomSync';
import { applyAnnotationDeltaToMap } from '@shared/ipc';
import { resolveAdaptiveResourcePolicy, type AdaptiveResourcePolicy } from '@shared/resourcePolicy';
import { startRendererDiagnostics } from '../diagnosticsClient';
import { DEFAULT_APP_SETTINGS, type AppSettings, type GestureActionId } from '@shared/settings';
import {
  computeReachDockPlacement,
  type MedicalTouchMode,
  type PalmStylusPolicy,
  type ReachDockPreset,
} from '@shared/smartBoardTouch';
import type { ToolboxPlacementState } from '@engine/ui/toolboxLayout';
import {
  AnnotationStore,
  DEFAULT_ANNOTATION_SETTINGS,
  type AnnotationToolSettings,
} from '@engine/annotations/annotationEngine';
import { AudiencePdfLifecycleController } from '@engine/parser/audiencePdfController';
import { base64ToUint8Array } from '@engine/parser/documentLoader';
import { registerPdfBundleWithLease, type PdfLease } from '@engine/parser/pdfParser';
import { dicomRuntimeStore } from '@engine/dicom/dicomPixelPipeline';
import { dicomWorkerPool } from '@engine/dicom/dicomWorkerPool';
import { SlideRenderer } from '@engine/renderer/slideRenderer';
import { sharedThumbnailService } from '@engine/renderer/thumbnailCache';
import {
  buildPaneAnnotationScopeKey,
  type MultiPaneLayoutMode,
  type PaneState,
} from '@shared/multiPane';
import {
  fitSlide,
  fromNormalizedViewport,
  toNormalizedViewport,
  type ViewportState,
} from '@engine/zoom/zoomEngine';
import { FloatingAnnotationDock } from './AnnotationToolbar';
import { FullScreenSlideBrowser } from './FullScreenSlideBrowser';
import { getActiveMediaBlobUrlCount } from './MediaOverlayPlayer';
import { SlideBrowser, type SlideBrowserViewMode } from './SlideBrowser';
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

export interface AudienceCapabilities {
  canInteract: boolean;
  showFloatingDock: boolean;
  showSlidePanelButton: boolean;
  showSlidePanel: boolean;
}

/**
 * Pure gating helper enforcing that passive projectors and halted output states (black/white/frozen)
 * remain strictly clean without interactive controls or slide panels.
 */
export function resolveAudienceInteractiveCapabilities(params: {
  isInteractiveDisplay: boolean;
  outputState?: AudienceOutputState;
  panelEnabledInSettings: boolean;
  slidePanelOpen: boolean;
}): AudienceCapabilities {
  const outputBlocked =
    params.outputState === 'black' ||
    params.outputState === 'white' ||
    params.outputState === 'frozen';
  const canInteract = params.isInteractiveDisplay && !outputBlocked;
  return {
    canInteract,
    showFloatingDock: canInteract,
    showSlidePanelButton: canInteract && params.panelEnabledInSettings,
    showSlidePanel: canInteract && params.panelEnabledInSettings && params.slidePanelOpen,
  };
}

/**
 * Audience-Facing Display Window.
 * Stays distraction-free on passive projectors, and supports full live bi-directional Smart Board
 * ink, partial eraser, annotation selection, multi-touch gestures, and Slide Browser when enabled
 * as an Interactive display.
 */
export const AudienceView: React.FC = () => {
  const [{ displayId, initialInteractive }] = useState(() => parseAudienceHashParams());
  const [doc, setDoc] = useState<SlideFlowDocument | null>(null);
  const [additionalDocs, setAdditionalDocs] = useState<Record<string, SlideFlowDocument>>({});
  const [annotationsBySlide, setAnnotationsBySlide] = useState<Record<string, AnnotationItem[]>>({});
  const [pState, setPState] = useState<LivePresenterState | null>(null);
  const [appSettings, setAppSettings] = useState<AppSettings>(DEFAULT_APP_SETTINGS);
  const [toolbarVisible, setToolbarVisible] = useState(true);
  const [slidePanelOpen, setSlidePanelOpen] = useState(false);
  const [slidePanelMode, setSlidePanelMode] = useState<SlideBrowserViewMode>('filmstrip');
  const [fullScreenBrowserOpen, setFullScreenBrowserOpen] = useState(false);
  const [pdfReadyTick, setPdfReadyTick] = useState(0);
  const [annSettings, setAnnSettings] = useState<AnnotationToolSettings>(DEFAULT_ANNOTATION_SETTINGS);
  const [reachDockPreset, setReachDockPreset] = useState<ReachDockPreset>(
    DEFAULT_APP_SETTINGS.smartBoard.reachDockPreset ?? 'bottom'
  );
  const [medicalTouchMode, setMedicalTouchMode] = useState<MedicalTouchMode>(
    DEFAULT_APP_SETTINGS.smartBoard.medicalTouchMode ?? 'navigate'
  );
  const [palmStylusPolicy, setPalmStylusPolicy] = useState<PalmStylusPolicy>(
    DEFAULT_APP_SETTINGS.smartBoard.palmStylusPolicy ?? 'auto'
  );
  const [dockPlacement, setDockPlacement] = useState<ToolboxPlacementState>(() =>
    computeReachDockPlacement('bottom', {
      width: typeof window !== 'undefined' ? window.innerWidth || 1280 : 1280,
      height: typeof window !== 'undefined' ? window.innerHeight || 720 : 720,
    })
  );
  const [localMirrorTick, setLocalMirrorTick] = useState(0);
  const [dicomSyncStatus, setDicomSyncStatus] = useState<DicomAudienceSyncStatus | null>(null);
  const [secondaryDicomSyncStatuses, setSecondaryDicomSyncStatuses] = useState<
    Record<string, DicomAudienceSyncStatus>
  >({});
  const [frozenSnapshot, setFrozenSnapshot] = useState<{
    doc: SlideFlowDocument | null;
    additionalDocs: Record<string, SlideFlowDocument>;
    annotations: Record<string, AnnotationItem[]>;
    pState: LivePresenterState;
  } | null>(null);

  const renderer = useMemo(() => new SlideRenderer(), []);
  const mirrorStore = useMemo(() => new AnnotationStore(), []);
  const pdfController = useMemo(() => new AudiencePdfLifecycleController(sharedThumbnailService), []);
  const dicomSyncController = useMemo(
    () =>
      new AudienceDicomSyncController(
        {
          readDicomStudyFile: async (req) => {
            if (!window.slideflow?.readDicomStudyFile) {
              return { ok: false, fileName: req.fileName, code: 'UNAUTHORIZED', message: 'IPC bridge unavailable.' };
            }
            return window.slideflow.readDicomStudyFile(req);
          },
          verifyDicomStudyManifest: async (req) => {
            if (!window.slideflow?.verifyDicomStudyManifest) {
              return {
                ok: false,
                expectedFileCount: 0,
                verifiedFileCount: 0,
                missingFiles: [],
                totalBytes: 0,
                code: 'UNAUTHORIZED',
                message: 'IPC bridge unavailable.',
              };
            }
            return window.slideflow.verifyDicomStudyManifest(req);
          },
          onStatusChanged: (nextStatus) => {
            setDicomSyncStatus(nextStatus);
            window.slideflow?.sendAudienceDicomSyncStatus?.(nextStatus);
          },
        },
        dicomRuntimeStore
      ),
    []
  );
  const [windowSize, setWindowSize] = useState(() => ({
    w: window.innerWidth || 1280,
    h: window.innerHeight || 720,
  }));

  const docRef = useRef<SlideFlowDocument | null>(null);
  const additionalDocsRef = useRef<Record<string, SlideFlowDocument>>({});
  const secondaryPdfLeasesRef = useRef<Map<string, PdfLease>>(new Map());
  const secondaryPdfLoadingRef = useRef<Map<string, AbortController>>(new Map());
  const secondaryDicomControllersRef = useRef<Map<string, AudienceDicomSyncController>>(new Map());
  const annotationsRef = useRef<Record<string, AnnotationItem[]>>({});
  const pStateRef = useRef<LivePresenterState | null>(null);
  const lastLocalViewportSentAtRef = useRef<number>(0);
  const lastLocalDraggedPaneRef = useRef<{
    paneId: string;
    normalizedViewport: NormalizedAudienceViewport;
    at: number;
  } | null>(null);
  const prevOutputRef = useRef<AudienceOutputState>('normal');
  const resourcePolicyRef = useRef<AdaptiveResourcePolicy | null>(null);
  const frozenSnapshotRef = useRef<{
    doc: SlideFlowDocument | null;
    additionalDocs: Record<string, SlideFlowDocument>;
    annotations: Record<string, AnnotationItem[]>;
    pState: LivePresenterState;
  } | null>(null);
  const pendingDicomSyncWhileFrozenRef = useRef<{
    docId: string;
    descriptor?: DicomAudienceSyncDescriptor | null;
  } | null>(null);

  useEffect(() => {
    window.slideflow?.sendAudienceMetrics({ displayId, width: windowSize.w, height: windowSize.h });
  }, [displayId, windowSize.w, windowSize.h]);

  useEffect(() => {
    const api = window.slideflow;
    if (!api) return;
    let stopDiag: (() => void) | null = null;
    let disposed = false;
    void api.getAppInfo?.().then((info) => {
      const policy = resolveAdaptiveResourcePolicy({
        cpuCores: info.cpuCores,
        totalMemoryBytes: info.totalMemoryBytes,
        freeMemoryBytes: info.freeMemoryBytes,
        activeDocCount: 1,
        profileOverride: info.resourceProfileOverride,
      });
      resourcePolicyRef.current = policy;
      dicomWorkerPool.setMaxWorkers(policy.maxWorkers);
      dicomRuntimeStore.configureBudgets({
        maxDecodedBytes: policy.maxDecodedBytes,
        maxRawBytes: policy.maxRawBytes,
        maxRawBytesPerDoc: policy.maxRawBytesPerDoc,
        prefetchOffsets: policy.prefetchOffsets,
        maxEnsureConcurrency: policy.maxEnsureConcurrency,
      });
      if (!disposed && info.diagnosticsEnabled) {
        const ctrl = startRendererDiagnostics({
          windowRole: 'audience',
          getContextStats: () => {
            const storeStats = dicomRuntimeStore.getStats();
            const workerStats = dicomWorkerPool.getWorkerStats();
            return {
              activeFormat: docRef.current?.sourceFormat ?? null,
              slideCount: docRef.current?.slides.length ?? 0,
              activeSlideIndex: pStateRef.current?.currentSlideIndex ?? 0,
              dicomStoreBytes: storeStats.totalBytes,
              dicomRawBytes: storeStats.rawBytesTotal,
              workerQueued: workerStats.queuedJobs,
              workerActive: workerStats.activeJobs,
            };
          },
          onHeartbeat: (hb) => {
            api.sendDiagnosticHeartbeat?.(hb);
          },
        });
        stopDiag = () => ctrl.stop();
      }
    });
    void api.loadSettings().then((s) => {
      if (!s) return;
      setAppSettings(s);
      setSlidePanelOpen(s.audiencePanel.defaultOpen);
      setSlidePanelMode(s.audiencePanel.defaultMode);
      const nextPreset = s.smartBoard.reachDockPreset ?? 'bottom';
      setReachDockPreset(nextPreset);
      setMedicalTouchMode(s.smartBoard.medicalTouchMode ?? 'navigate');
      setPalmStylusPolicy(s.smartBoard.palmStylusPolicy ?? 'auto');
      setDockPlacement(
        computeReachDockPlacement(nextPreset, {
          width: window.innerWidth || 1280,
          height: window.innerHeight || 720,
        })
      );
      setAnnSettings((prev) => ({
        ...prev,
        eraserMode: s.toolbox.defaultEraserMode,
        eraserSizePt: s.toolbox.defaultEraserSizePt,
      }));
    });
    const unsubSettings = api.onSettingsChanged?.((updated) => {
      setAppSettings(updated);
      if (updated.smartBoard.medicalTouchMode) {
        setMedicalTouchMode(updated.smartBoard.medicalTouchMode);
      }
      if (updated.smartBoard.palmStylusPolicy) {
        setPalmStylusPolicy(updated.smartBoard.palmStylusPolicy);
      }
    });
    return () => {
      disposed = true;
      stopDiag?.();
      unsubSettings?.();
    };
  }, []);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', appSettings.theme);
  }, [appSettings.theme]);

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
    pdfController.activate();
    const unsub = window.slideflow?.onAudienceSync((nextPayload: AudienceSyncPayload) => {
      const prevDoc = docRef.current;
      const nextDoc = nextPayload.document !== undefined ? nextPayload.document : docRef.current;
      const nextAnns = nextPayload.annotations !== undefined ? nextPayload.annotations : annotationsRef.current;
      const nextOut = nextPayload.presenterState.outputState;
      const prevOut = prevOutputRef.current;

      if (nextPayload.additionalDocuments !== undefined) {
        const nextAddMap: Record<string, SlideFlowDocument> = { ...nextPayload.additionalDocuments };
        additionalDocsRef.current = nextAddMap;
        setAdditionalDocs(nextAddMap);
      }

      if (nextOut === 'frozen') {
        if (prevOut !== 'frozen' || !frozenSnapshotRef.current) {
          const isInitialSync = prevDoc === null && pStateRef.current === null;
          const snap = {
            doc: prevDoc ?? nextDoc,
            additionalDocs: {
              ...(isInitialSync ? nextPayload.additionalDocuments ?? {} : additionalDocsRef.current),
            },
            annotations: isInitialSync ? nextAnns : annotationsRef.current ?? nextAnns,
            pState: pStateRef.current ?? nextPayload.presenterState,
          };
          frozenSnapshotRef.current = snap;
          setFrozenSnapshot(snap);
        }
      } else {
        frozenSnapshotRef.current = null;
        setFrozenSnapshot(null);
      }

      pdfController.handleSync({
        currentDoc: prevDoc,
        hasDocumentUpdate: nextPayload.document !== undefined,
        nextDocumentPayload: nextPayload.document,
        frozenSnapshotDoc: nextOut === 'frozen' ? (frozenSnapshotRef.current?.doc ?? prevDoc ?? nextDoc) : null,
        outputState: nextOut,
        prevOutputState: prevOut,
        pdfBytesBase64: nextPayload.pdfBytesBase64,
        onPdfReady: () => setPdfReadyTick((t) => t + 1),
      });

      // Reconcile secondary PDF leases for additional comparison documents
      const liveDocId = (nextPayload.document !== undefined ? nextPayload.document?.id : prevDoc?.id) ?? null;
      const frozenAddDocs = nextOut === 'frozen' ? frozenSnapshotRef.current?.additionalDocs ?? {} : {};
      const neededPdfDocs = new Map<string, SlideFlowDocument>();
      for (const sd of Object.values(additionalDocsRef.current)) {
        if (sd.sourceFormat === 'pdf' && sd.id !== liveDocId) {
          neededPdfDocs.set(sd.id, sd);
        }
      }
      for (const sd of Object.values(frozenAddDocs)) {
        if (sd.sourceFormat === 'pdf' && sd.id !== liveDocId && !neededPdfDocs.has(sd.id)) {
          neededPdfDocs.set(sd.id, sd);
        }
      }
      for (const [secDocId, lease] of secondaryPdfLeasesRef.current.entries()) {
        if (!neededPdfDocs.has(secDocId)) {
          secondaryPdfLeasesRef.current.delete(secDocId);
          void lease.release();
          if (secDocId !== liveDocId) {
            sharedThumbnailService.invalidateDoc(secDocId);
          }
        }
      }
      for (const [secDocId, ac] of secondaryPdfLoadingRef.current.entries()) {
        if (!neededPdfDocs.has(secDocId)) {
          ac.abort();
          secondaryPdfLoadingRef.current.delete(secDocId);
        }
      }
      if (nextPayload.additionalPdfBytesBase64) {
        for (const [secDocId, b64] of Object.entries(nextPayload.additionalPdfBytesBase64)) {
          const secDoc = neededPdfDocs.get(secDocId);
          if (
            !secDoc ||
            secondaryPdfLeasesRef.current.has(secDocId) ||
            secondaryPdfLoadingRef.current.has(secDocId) ||
            !b64
          ) {
            continue;
          }
          const ac = new AbortController();
          secondaryPdfLoadingRef.current.set(secDocId, ac);
          const bytes = base64ToUint8Array(b64);
          void registerPdfBundleWithLease(secDoc, bytes, {
            ownerId: 'audience-secondary',
            signal: ac.signal,
          })
            .then((lease) => {
              secondaryPdfLoadingRef.current.delete(secDocId);
              if (ac.signal.aborted) {
                void lease.release();
                return;
              }
              secondaryPdfLeasesRef.current.set(secDocId, lease);
              setPdfReadyTick((t) => t + 1);
            })
            .catch(() => {
              secondaryPdfLoadingRef.current.delete(secDocId);
            });
        }
      }

      prevOutputRef.current = nextOut;
      const effectiveDoc = nextPayload.document !== undefined ? nextPayload.document : docRef.current;
      const frozenDocId = nextOut === 'frozen' ? frozenSnapshotRef.current?.doc?.id ?? null : null;
      if (nextPayload.document !== undefined) {
        if (
          prevDoc &&
          prevDoc.id !== nextPayload.document?.id &&
          prevDoc.id !== frozenDocId &&
          prevDoc.sourceFormat === 'dicom'
        ) {
          dicomRuntimeStore.releaseDocument(prevDoc.id);
        }
        if (
          nextPayload.document?.sourceFormat === 'dicom' &&
          !nextPayload.dicomSync &&
          nextPayload.dicomSliceBuffers &&
          Object.keys(nextPayload.dicomSliceBuffers).length > 0
        ) {
          dicomRuntimeStore.hydrateDocumentRawBuffers(nextPayload.document.id, nextPayload.dicomSliceBuffers);
        }
        docRef.current = nextPayload.document;
        setDoc(nextPayload.document);
      }

      if (nextOut === 'frozen' && frozenDocId && effectiveDoc?.id !== frozenDocId) {
        if (effectiveDoc) {
          pendingDicomSyncWhileFrozenRef.current = {
            docId: effectiveDoc.id,
            descriptor:
              nextPayload.dicomSync !== undefined
                ? nextPayload.dicomSync
                : pendingDicomSyncWhileFrozenRef.current?.docId === effectiveDoc.id
                ? pendingDicomSyncWhileFrozenRef.current.descriptor
                : undefined,
          };
        }
      } else {
        const pendingWhileFrozen = pendingDicomSyncWhileFrozenRef.current;
        pendingDicomSyncWhileFrozenRef.current = null;
        const resolvedDescriptor =
          nextPayload.dicomSync !== undefined
            ? nextPayload.dicomSync
            : pendingWhileFrozen && pendingWhileFrozen.docId === effectiveDoc?.id
            ? pendingWhileFrozen.descriptor
            : undefined;
        if (prevOut === 'frozen' && frozenSnapshotRef.current === null && prevDoc?.sourceFormat === 'dicom' && prevDoc.id !== effectiveDoc?.id) {
          dicomRuntimeStore.releaseDocument(prevDoc.id);
        }
        dicomSyncController.handleSync({
          doc: effectiveDoc ?? null,
          descriptor: resolvedDescriptor,
          activeSlideIndex: nextPayload.presenterState.currentSlideIndex,
          compareSlideIndex: nextPayload.presenterState.splitCompare?.active
            ? nextPayload.presenterState.splitCompare.compareSlideIndex
            : null,
        });
      }

      // Reconcile secondary DICOM controllers when additional comparison documents include DICOM
      const neededDicomDocIds = new Set<string>();
      for (const sd of Object.values(additionalDocsRef.current)) {
        if (sd.sourceFormat === 'dicom' && sd.id !== effectiveDoc?.id) {
          neededDicomDocIds.add(sd.id);
        }
      }
      if (nextOut === 'frozen' && frozenSnapshotRef.current?.additionalDocs) {
        for (const sd of Object.values(frozenSnapshotRef.current.additionalDocs)) {
          if (sd.sourceFormat === 'dicom' && sd.id !== effectiveDoc?.id) {
            neededDicomDocIds.add(sd.id);
          }
        }
      }
      for (const [secDocId, ctrl] of secondaryDicomControllersRef.current.entries()) {
        if (!neededDicomDocIds.has(secDocId)) {
          ctrl.dispose();
          secondaryDicomControllersRef.current.delete(secDocId);
          setSecondaryDicomSyncStatuses((prev) => {
            if (!(secDocId in prev)) return prev;
            const next = { ...prev };
            delete next[secDocId];
            return next;
          });
          if (secDocId !== effectiveDoc?.id && secDocId !== frozenDocId) {
            dicomRuntimeStore.releaseDocument(secDocId);
          }
        }
      }
      if (nextPayload.additionalDicomSyncs) {
        for (const desc of Object.values(nextPayload.additionalDicomSyncs)) {
          const secDoc = additionalDocsRef.current[desc.docId];
          if (!secDoc || secDoc.id === effectiveDoc?.id) continue;
          let ctrl = secondaryDicomControllersRef.current.get(desc.docId);
          if (!ctrl) {
            ctrl = new AudienceDicomSyncController(
              {
                readDicomStudyFile: async (req) => {
                  if (!window.slideflow?.readDicomStudyFile) {
                    return { ok: false, fileName: req.fileName, code: 'UNAUTHORIZED', message: 'IPC bridge unavailable.' };
                  }
                  return window.slideflow.readDicomStudyFile(req);
                },
                verifyDicomStudyManifest: async (req) => {
                  if (!window.slideflow?.verifyDicomStudyManifest) {
                    return {
                      ok: false,
                      expectedFileCount: 0,
                      verifiedFileCount: 0,
                      missingFiles: [],
                      totalBytes: 0,
                      code: 'UNAUTHORIZED',
                      message: 'IPC bridge unavailable.',
                    };
                  }
                  return window.slideflow.verifyDicomStudyManifest(req);
                },
                onStatusChanged: (nextStatus) => {
                  setSecondaryDicomSyncStatuses((prev) => ({
                    ...prev,
                    [desc.docId]: nextStatus,
                  }));
                },
              },
              dicomRuntimeStore
            );
            secondaryDicomControllersRef.current.set(desc.docId, ctrl);
          }
          const matchingPane = nextPayload.presenterState.multiPane?.panes.find(
            (p) => p.documentId === desc.docId
          );
          ctrl.handleSync({
            doc: secDoc,
            descriptor: desc,
            activeSlideIndex: matchingPane?.slideIndex ?? 0,
          });
        }
      }
      if (nextOut !== 'frozen') {
        for (const [secDocId, ctrl] of secondaryDicomControllersRef.current.entries()) {
          if (nextPayload.additionalDicomSyncs?.[secDocId]) continue;
          const secDoc = additionalDocsRef.current[secDocId];
          if (!secDoc) continue;
          const matchingPane = nextPayload.presenterState.multiPane?.panes.find(
            (p) => p.documentId === secDocId
          );
          if (matchingPane) {
            ctrl.handleSync({
              doc: secDoc,
              activeSlideIndex: matchingPane.slideIndex,
            });
          }
        }
      }
      if (nextPayload.annotations !== undefined) {
        const nextAnns = structuredClone(nextPayload.annotations);
        const existingSlideIds = Object.keys(mirrorStore.getAll());
        for (const sid of existingSlideIds) {
          if (!nextAnns[sid]) {
            mirrorStore.replaceSlideItems(sid, [], false);
          }
        }
        for (const [sid, list] of Object.entries(nextAnns)) {
          mirrorStore.replaceSlideItems(sid, list, false);
        }
        annotationsRef.current = nextAnns;
        setAnnotationsBySlide(nextAnns);
        setLocalMirrorTick((t) => t + 1);
      } else if (nextPayload.annotationDelta !== undefined) {
        const delta = nextPayload.annotationDelta;
        const nextAnns = applyAnnotationDeltaToMap(annotationsRef.current, delta);
        annotationsRef.current = nextAnns;
        setAnnotationsBySlide(nextAnns);
        if (delta.kind === 'full-sync') {
          const allIds = new Set([...Object.keys(mirrorStore.getAll()), ...Object.keys(nextAnns)]);
          for (const sid of allIds) {
            mirrorStore.replaceSlideItems(sid, nextAnns[sid] ?? [], false);
          }
        } else {
          mirrorStore.replaceSlideItems(delta.slideId, nextAnns[delta.slideId] ?? [], false);
        }
        setLocalMirrorTick((t) => t + 1);
      }
      // Prevent stale echoed presenter viewport from fighting active local Smart Board pan/zoom
      const recentlyDraggedLocally =
        Date.now() - lastLocalViewportSentAtRef.current < 350 &&
        !(
          nextPayload.presenterState.controlAuthority === 'operator-priority' &&
          nextPayload.viewportOwner === 'operator'
        );
      let effectiveIncomingState = nextPayload.presenterState;
      if (recentlyDraggedLocally && pStateRef.current?.normalizedViewport) {
        const localDrag = lastLocalDraggedPaneRef.current;
        const incomingMp = nextPayload.presenterState.multiPane;
        const patchedMp =
          incomingMp && localDrag && Date.now() - localDrag.at < 350
            ? {
                ...incomingMp,
                panes: incomingMp.panes.map((p) =>
                  p.paneId === localDrag.paneId
                    ? { ...p, normalizedViewport: localDrag.normalizedViewport }
                    : p
                ),
              }
            : incomingMp;
        effectiveIncomingState = {
          ...nextPayload.presenterState,
          normalizedViewport: pStateRef.current.normalizedViewport,
          ...(patchedMp ? { multiPane: patchedMp } : {}),
        };
      }
      pStateRef.current = effectiveIncomingState;
      setPState(effectiveIncomingState);
    });
    window.slideflow?.notifyAudienceReady();

    const onBeforeUnload = () => {
      dicomSyncController.dispose();
      for (const ctrl of secondaryDicomControllersRef.current.values()) {
        ctrl.dispose();
      }
      secondaryDicomControllersRef.current.clear();
      if (docRef.current?.sourceFormat === 'dicom') {
        dicomRuntimeStore.releaseDocument(docRef.current.id);
      }
      for (const sd of Object.values(additionalDocsRef.current)) {
        if (sd.sourceFormat === 'dicom') {
          dicomRuntimeStore.releaseDocument(sd.id);
        }
      }
      for (const ac of secondaryPdfLoadingRef.current.values()) {
        ac.abort();
      }
      secondaryPdfLoadingRef.current.clear();
      for (const lease of secondaryPdfLeasesRef.current.values()) {
        void lease.release();
      }
      secondaryPdfLeasesRef.current.clear();
      pdfController.handleRendererShutdown();
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    (window as unknown as Record<string, unknown>).__slideflowReadTelemetry = () => ({
      role: 'audience',
      docId: docRef.current?.id ?? null,
      store: dicomRuntimeStore.getStats(),
      worker: dicomWorkerPool.getWorkerStats(),
      dicomSync: dicomSyncController.getStatus(),
      resourcePolicy: resourcePolicyRef.current,
    });
    (window as unknown as Record<string, unknown>).__slideflowReadAudienceMultiPaneState = () => {
      const snap = pStateRef.current;
      const mp = snap?.multiPane ?? null;
      return {
        layout: mp?.layout ?? (snap?.splitCompare?.active ? '1x2' : '1x1'),
        activePaneId: mp?.activePaneId ?? 'pane-1',
        renderedPaneIds: mp ? mp.panes.map((p) => p.paneId) : ['pane-1'],
        panes: mp ? mp.panes : [],
        additionalDocIds: Object.keys(additionalDocsRef.current),
        activeMediaBlobUrlCount: getActiveMediaBlobUrlCount(),
      };
    };
    return () => {
      delete (window as unknown as Record<string, unknown>).__slideflowReadTelemetry;
      delete (window as unknown as Record<string, unknown>).__slideflowReadAudienceMultiPaneState;
      window.removeEventListener('beforeunload', onBeforeUnload);
      unsub?.();
      dicomSyncController.dispose();
      for (const ctrl of secondaryDicomControllersRef.current.values()) {
        ctrl.dispose();
      }
      secondaryDicomControllersRef.current.clear();
      if (docRef.current?.sourceFormat === 'dicom') {
        dicomRuntimeStore.releaseDocument(docRef.current.id);
      }
      for (const sd of Object.values(additionalDocsRef.current)) {
        if (sd.sourceFormat === 'dicom') {
          dicomRuntimeStore.releaseDocument(sd.id);
        }
      }
      for (const ac of secondaryPdfLoadingRef.current.values()) {
        ac.abort();
      }
      secondaryPdfLoadingRef.current.clear();
      for (const lease of secondaryPdfLeasesRef.current.values()) {
        void lease.release();
      }
      secondaryPdfLeasesRef.current.clear();
      pdfController.releaseOwnedResources();
    };
  }, [mirrorStore, pdfController, dicomSyncController]);

  const isFrozen = pState?.outputState === 'frozen' && frozenSnapshot;
  const rawDoc = isFrozen ? frozenSnapshot.doc : doc;
  const effDoc = useMemo(
    () => (rawDoc && pdfReadyTick > 0 ? { ...rawDoc } : rawDoc),
    [rawDoc, pdfReadyTick]
  );
  const rawAdditionalDocs = isFrozen ? frozenSnapshot.additionalDocs : additionalDocs;
  const effAdditionalDocs = useMemo(() => {
    if (pdfReadyTick <= 0) return rawAdditionalDocs;
    const cloned: Record<string, SlideFlowDocument> = {};
    for (const [k, d] of Object.entries(rawAdditionalDocs)) {
      cloned[k] = { ...d };
    }
    return cloned;
  }, [rawAdditionalDocs, pdfReadyTick]);
  const effAnns = isFrozen ? frozenSnapshot.annotations : annotationsBySlide;
  const effPState = isFrozen ? frozenSnapshot.pState : pState;

  const isInteractiveDisplay = Boolean(
    effPState?.interactiveDisplayIds
      ? effPState.interactiveDisplayIds.includes(displayId)
      : initialInteractive
  );

  const caps = resolveAudienceInteractiveCapabilities({
    isInteractiveDisplay,
    outputState: pState?.outputState,
    panelEnabledInSettings: appSettings.audiencePanel.enabledOnInteractive,
    slidePanelOpen,
  });

  const panelPosition = appSettings.audiencePanel.position;
  const panelBreadth =
    panelPosition === 'bottom'
      ? Math.min(200, Math.max(124, Math.round(windowSize.h * 0.25)))
      : Math.min(280, Math.max(180, Math.round(windowSize.w * 0.22)));

  const stageW =
    caps.showSlidePanel && (panelPosition === 'left' || panelPosition === 'right')
      ? Math.max(200, windowSize.w - panelBreadth)
      : windowSize.w;
  const stageH =
    caps.showSlidePanel && panelPosition === 'bottom'
      ? Math.max(200, windowSize.h - panelBreadth)
      : windowSize.h;

  const wbActiveState = Boolean(effPState?.whiteboard?.active);
  const incomingMp = effPState?.multiPane ?? null;
  const effLayout: MultiPaneLayoutMode = wbActiveState
    ? '1x1'
    : incomingMp
    ? incomingMp.layout
    : effPState?.splitCompare?.active
    ? effPState.splitCompare.layout === '2x2'
      ? '2x2'
      : '1x2'
    : '1x1';
  const splitRatio = incomingMp?.splitRatio ?? 0.5;
  const isSplit = effLayout !== '1x1';
  const paneW =
    effLayout === '2x2'
      ? Math.max(100, Math.floor(stageW / 2))
      : effLayout === '1x2'
      ? Math.max(100, Math.floor(stageW * splitRatio))
      : stageW;
  const paneH =
    effLayout === '2x2'
      ? Math.max(100, Math.floor(stageH / 2))
      : stageH;

  const effectiveSmartBoardSettings = useMemo(
    () => ({
      ...appSettings.smartBoard,
      medicalTouchMode,
      palmStylusPolicy,
      reachDockPreset,
      touchLock: medicalTouchMode === 'touch-lock' || appSettings.smartBoard.touchLock,
    }),
    [appSettings.smartBoard, medicalTouchMode, palmStylusPolicy, reachDockPreset]
  );

  const cycleReachDockPreset = useCallback(() => {
    const order: ReachDockPreset[] = ['bottom', 'left', 'right', 'floating'];
    const next = order[(order.indexOf(reachDockPreset) + 1) % order.length];
    setReachDockPreset(next);
    setDockPlacement(computeReachDockPlacement(next, { width: windowSize.w, height: windowSize.h }));
  }, [reachDockPreset, windowSize.h, windowSize.w]);

  const audienceViewport: ViewportState = useMemo(() => {
    if (!effDoc) {
      return fitSlide(paneW, paneH, 960, 540, 0);
    }
    if (effPState?.mirrorMode && effPState.normalizedViewport) {
      return fromNormalizedViewport(
        effPState.normalizedViewport,
        paneW,
        paneH,
        effDoc.slideWidth,
        effDoc.slideHeight,
        0
      );
    }
    return fitSlide(paneW, paneH, effDoc.slideWidth, effDoc.slideHeight, 0);
  }, [effDoc, effPState?.mirrorMode, effPState?.normalizedViewport, paneW, paneH]);

  const sendLocalViewport = useCallback(
    (nextVp: ViewportState, paneId?: string, paneDocOverride?: SlideFlowDocument) => {
      const targetDoc = paneDocOverride ?? effDoc;
      if (!caps.canInteract || !targetDoc) return;
      if (effPState?.controlAuthority === 'operator-priority') return;
      const norm = toNormalizedViewport(nextVp, targetDoc.slideWidth, targetDoc.slideHeight, 0);
      const now = Date.now();
      lastLocalViewportSentAtRef.current = now;
      lastLocalDraggedPaneRef.current = {
        paneId: paneId ?? effPState?.multiPane?.activePaneId ?? 'pane-1',
        normalizedViewport: norm,
        at: now,
      };
      window.slideflow?.sendAudienceInput({
        type: 'viewport',
        paneId,
        normalizedViewport: norm,
        source: 'board',
      });
    },
    [caps.canInteract, effDoc, effPState?.controlAuthority, effPState?.multiPane?.activePaneId]
  );

  const handleAudienceGesture = useCallback(
    (actionId: GestureActionId) => {
      if (!caps.canInteract) return;
      const activePaneId = effPState?.multiPane?.activePaneId;
      switch (actionId) {
        case 'prevSlide':
          window.slideflow?.sendAudienceInput({ type: 'slide-nav', delta: -1, paneId: activePaneId });
          break;
        case 'nextSlide':
          window.slideflow?.sendAudienceInput({ type: 'slide-nav', delta: 1, paneId: activePaneId });
          break;
        case 'zoomReset':
          if (effDoc) {
            sendLocalViewport(fitSlide(paneW, paneH, effDoc.slideWidth, effDoc.slideHeight, 0), activePaneId);
          }
          break;
        case 'toggleToolbox':
          setToolbarVisible((v) => !v);
          break;
        case 'toggleSlideBrowser':
          if (caps.showSlidePanelButton) setFullScreenBrowserOpen((v) => !v);
          break;
        case 'togglePanels':
          if (caps.showSlidePanelButton) setSlidePanelOpen((v) => !v);
          break;
        default:
          break;
      }
    },
    [caps.canInteract, caps.showSlidePanelButton, effDoc, effPState?.multiPane?.activePaneId, paneW, paneH, sendLocalViewport]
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
  const linkAnnotations = incomingMp ? incomingMp.sync.linkAnnotations : true;
  const linkRadiology = incomingMp ? incomingMp.sync.linkRadiology : true;
  const renderedPanes: PaneState[] = (() => {
    if (wbActive) {
      return [
        {
          paneId: incomingMp?.panes[0]?.paneId ?? 'pane-1',
          documentId: effDoc.id,
          slideIndex: effPState.currentSlideIndex,
          slideId: slide.id,
          normalizedViewport:
            effPState.normalizedViewport ??
            toNormalizedViewport(audienceViewport, effDoc.slideWidth, effDoc.slideHeight, 0),
          annotationScopeKey: incomingMp?.panes[0]?.annotationScopeKey ?? '__whiteboard__',
        },
      ];
    }
    if (incomingMp && incomingMp.panes.length > 0) {
      return incomingMp.panes;
    }
    const baseScope = buildPaneAnnotationScopeKey('pane-1', effDoc.id, slide.id, {
      comparisonActive: isSplit,
      linkAnnotations: true,
    });
    const list: PaneState[] = [
      {
        paneId: 'pane-1',
        documentId: effDoc.id,
        slideIndex: effPState.currentSlideIndex,
        slideId: slide.id,
        normalizedViewport:
          effPState.normalizedViewport ??
          toNormalizedViewport(audienceViewport, effDoc.slideWidth, effDoc.slideHeight, 0),
        annotationScopeKey: baseScope,
      },
    ];
    if (isSplit) {
      const cmpIdx = Math.max(0, Math.min(effDoc.slides.length - 1, effPState.splitCompare?.compareSlideIndex ?? 0));
      const cSlide = effDoc.slides[cmpIdx] ?? slide;
      list.push({
        paneId: 'pane-2',
        documentId: effDoc.id,
        slideIndex: cmpIdx,
        slideId: cSlide.id,
        normalizedViewport: effPState.compareNormalizedViewport ?? list[0].normalizedViewport,
        annotationScopeKey: buildPaneAnnotationScopeKey('pane-2', effDoc.id, cSlide.id, {
          comparisonActive: true,
          linkAnnotations,
        }),
      });
    }
    return list;
  })();

  const activeAudiencePane =
    renderedPanes.find((p) => p.paneId === incomingMp?.activePaneId) ?? renderedPanes[0];
  const activeTargetSlideId = activeAudiencePane.annotationScopeKey;
  // Consume localMirrorTick to ensure immediate 60fps local ink/partial-erase updates while awaiting Studio echo
  void localMirrorTick;

  const slidePanelElement = caps.showSlidePanel ? (
    <aside
      aria-label="Interactive audience slide browser"
      onPointerDown={(e) => e.stopPropagation()}
      style={{
        width: panelPosition === 'bottom' ? '100%' : panelBreadth,
        height: panelPosition === 'bottom' ? panelBreadth : '100%',
        flexShrink: 0,
        background: 'var(--bg-surface)',
        borderTop: panelPosition === 'bottom' ? '1px solid var(--border-strong)' : undefined,
        borderRight: panelPosition === 'left' ? '1px solid var(--border-strong)' : undefined,
        borderLeft: panelPosition === 'right' ? '1px solid var(--border-strong)' : undefined,
        display: 'flex',
        flexDirection: 'column',
        zIndex: 45,
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '4px 8px',
          borderBottom: '1px solid var(--border-hairline)',
          gap: 6,
        }}
      >
        <span className="sf-tabular" style={{ fontSize: 11.5, fontWeight: 600 }}>
          Slides · {effPState.currentSlideIndex + 1}/{effDoc.slides.length}
        </span>
        <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          <button
            type="button"
            className="sf-btn sf-icon-btn"
            style={{ minHeight: 26, minWidth: 26 }}
            onClick={() => setFullScreenBrowserOpen(true)}
            title="Expand Full-Screen Slide Browser"
            aria-label="Expand Full-Screen Slide Browser"
          >
            <Maximize2 size={13} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="sf-btn sf-icon-btn"
            style={{ minHeight: 26, minWidth: 26 }}
            onClick={() => setSlidePanelOpen(false)}
            title="Hide Slide Strip"
            aria-label="Hide slide strip"
          >
            <X size={13} aria-hidden="true" />
          </button>
        </div>
      </div>
      <div style={{ flex: 1, minHeight: 0 }}>
        <SlideBrowser
          doc={effDoc}
          renderer={renderer}
          activeSlideIndex={effPState.currentSlideIndex}
          annotationsBySlide={effAnns}
          viewMode={slidePanelMode}
          onChangeViewMode={setSlidePanelMode}
          direction={panelPosition === 'bottom' ? 'horizontal' : 'vertical'}
          allowOrganize={false}
          onSelectLiveSlide={(idx) => window.slideflow?.sendAudienceInput({ type: 'slide-jump', index: idx })}
          onOpenFullScreenBrowser={() => setFullScreenBrowserOpen(true)}
        />
      </div>
    </aside>
  ) : null;

  return (
    <div
      data-audience-root="1"
      data-audience-doc-id={effDoc.id}
      data-audience-slide-count={effDoc.slides.length}
      data-audience-slide-index={effPState.currentSlideIndex}
      data-audience-dicom-phase={dicomSyncStatus?.phase ?? 'idle'}
      data-audience-verified-files={dicomSyncStatus?.verifiedFileCount ?? 0}
      data-audience-expected-files={dicomSyncStatus?.expectedFileCount ?? 0}
      data-audience-active-ready={dicomSyncStatus?.activeSliceReady ? '1' : '0'}
      style={{
        width: '100vw',
        height: '100vh',
        background: '#000000',
        cursor: effPState.showPointer ? 'default' : 'none',
        position: 'relative',
        display: 'flex',
        flexDirection: panelPosition === 'bottom' ? 'column' : 'row',
        overflow: 'hidden',
      }}
    >
      {panelPosition === 'left' && slidePanelElement}

      <div
        data-audience-layout={effLayout}
        style={{
          flex: 1,
          minWidth: 0,
          minHeight: 0,
          position: 'relative',
          display: effLayout === '2x2' ? 'grid' : 'flex',
          ...(effLayout === '2x2'
            ? {
                gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)',
                gridTemplateRows:
                  renderedPanes.length > 2 ? 'minmax(0, 1fr) minmax(0, 1fr)' : 'minmax(0, 1fr)',
                gap: 2,
                background: 'var(--border-subtle)',
              }
            : {}),
        }}
      >
        {renderedPanes.map((pane, idx, list) => {
          const isPrimarySlot = idx === 0;
          const paneDoc =
            pane.documentId === effDoc.id
              ? effDoc
              : effAdditionalDocs[pane.documentId] ?? effDoc;
          const paneSlideIdx = Math.max(
            0,
            Math.min(Math.max(0, paneDoc.slides.length - 1), pane.slideIndex)
          );
          const paneSlide = paneDoc.slides[paneSlideIdx] ?? slide;
          const cellW =
            effLayout === '2x2'
              ? Math.max(100, Math.floor(stageW / 2))
              : effLayout === '1x2'
              ? isPrimarySlot
                ? Math.max(100, Math.floor(stageW * splitRatio))
                : Math.max(100, Math.floor(stageW * (1 - splitRatio)))
              : stageW;
          const cellH = effLayout === '2x2' ? Math.max(100, Math.floor(stageH / 2)) : stageH;
          const paneVp = effPState.mirrorMode
            ? fromNormalizedViewport(
                pane.normalizedViewport,
                cellW,
                cellH,
                paneDoc.slideWidth,
                paneDoc.slideHeight,
                0
              )
            : fitSlide(cellW, cellH, paneDoc.slideWidth, paneDoc.slideHeight, 0);
          const paneScopeKey = pane.annotationScopeKey;
          const paneAnns = caps.canInteract
            ? mirrorStore.getForSlide(paneScopeKey)
            : effAnns[paneScopeKey] ?? [];
          const effRad = linkRadiology
            ? effPState.radiologyFilter
            : pane.radiologyFilter ?? effPState.radiologyFilter;
          const effWl = linkRadiology
            ? effPState.dicomWindowLevel
            : pane.dicomWindowLevel !== undefined
            ? pane.dicomWindowLevel
            : effPState.dicomWindowLevel;
          const effMask = linkRadiology
            ? effPState.dicomPrivacyMask
            : pane.dicomPrivacyMask ?? effPState.dicomPrivacyMask;
          const isPaneActive = activeAudiencePane.paneId === pane.paneId;

          return (
            <div
              key={pane.paneId}
              data-audience-pane={pane.paneId}
              data-pane-id={pane.paneId}
              data-pane-doc-id={paneDoc.id}
              data-pane-slide-index={paneSlideIdx}
              data-pane-active={isPaneActive ? 'true' : 'false'}
              onPointerDownCapture={
                caps.canInteract
                  ? () => window.slideflow?.sendAudienceInput({ type: 'pane-focus', paneId: pane.paneId })
                  : undefined
              }
              className={caps.canInteract && list.length > 1 && isPaneActive ? 'sf-pane-active-ring' : undefined}
              style={{
                ...(effLayout === '1x2'
                  ? {
                      flex: isPrimarySlot ? '0 0 auto' : 1,
                      width: isPrimarySlot ? `${splitRatio * 100}%` : undefined,
                      height: '100%',
                    }
                  : effLayout === '2x2'
                  ? { minWidth: 0, minHeight: 0 }
                  : { flex: 1, minWidth: 0, height: '100%' }),
                position: 'relative',
                display: 'flex',
                borderLeft: effLayout === '1x2' && idx > 0 ? '1px solid var(--border-subtle)' : undefined,
              }}
            >
              <SlideCanvas
                doc={paneDoc}
                slide={paneSlide}
                mode="audience"
                paneId={pane.paneId}
                annotationScopeKey={paneScopeKey}
                renderer={renderer}
                viewport={paneVp}
                onViewportChange={
                  caps.canInteract
                    ? (nextVp) => sendLocalViewport(nextVp, pane.paneId, paneDoc)
                    : () => {}
                }
                onLiveViewportChange={
                  caps.canInteract
                    ? (nextVp) => sendLocalViewport(nextVp, pane.paneId, paneDoc)
                    : undefined
                }
                annotations={paneAnns}
                annotationStore={caps.canInteract ? mirrorStore : undefined}
                annotationSettings={
                  caps.canInteract
                    ? {
                        ...annSettings,
                        mmPerPt:
                          paneDoc.sourceFormat === 'dicom'
                            ? resolveSlideMmPerPt(paneDoc, paneSlide)
                            : annSettings.mmPerPt,
                      }
                    : undefined
                }
                onAnnotationsChanged={
                  caps.canInteract
                    ? () => {
                        setLocalMirrorTick((t) => t + 1);
                        window.slideflow?.sendAudienceInput({
                          type: 'annotation-replace-slide',
                          slideId: paneScopeKey,
                          paneId: pane.paneId,
                          items: structuredClone(mirrorStore.getForSlide(paneScopeKey)),
                        });
                      }
                    : undefined
                }
                onPaneFocus={
                  caps.canInteract
                    ? () => window.slideflow?.sendAudienceInput({ type: 'pane-focus', paneId: pane.paneId })
                    : undefined
                }
                smartBoardSettings={effectiveSmartBoardSettings}
                gestureSettings={appSettings.gestures}
                onGestureAction={caps.canInteract ? handleAudienceGesture : undefined}
                radiologyFilter={effRad}
                onRadiologyFilterChange={
                  caps.canInteract
                    ? (nextFilter) =>
                        window.slideflow?.sendAudienceInput({
                          type: 'radiology-filter',
                          filter: nextFilter,
                          paneId: pane.paneId,
                        })
                    : undefined
                }
                dicomWindowLevel={effWl}
                onDicomWindowLevelChange={
                  caps.canInteract
                    ? (windowLevel) =>
                        window.slideflow?.sendAudienceInput({
                          type: 'dicom-window-level',
                          windowLevel,
                          paneId: pane.paneId,
                        })
                    : undefined
                }
                dicomPrivacyMask={effMask}
                hideAnnotations={effPState.annotationsVisible === false}
                whiteboard={isPrimarySlot ? effPState.whiteboard ?? null : null}
                laserPoint={
                  effPState.showPointer && (effPState.pointerPaneId ?? renderedPanes[0]?.paneId) === pane.paneId
                    ? effPState.laserPoint
                    : null
                }
                spotlightPoint={
                  effPState.showPointer && (effPState.pointerPaneId ?? renderedPanes[0]?.paneId) === pane.paneId
                    ? effPState.spotlightPoint
                    : null
                }
                magnifierPoint={
                  effPState.showPointer && (effPState.pointerPaneId ?? renderedPanes[0]?.paneId) === pane.paneId
                    ? effPState.magnifierPoint
                    : null
                }
                onPointerActivity={
                  caps.canInteract
                    ? (kind, pt) =>
                        window.slideflow?.sendAudienceInput({
                          type: 'pointer',
                          kind,
                          pt,
                          paneId: pane.paneId,
                        })
                    : undefined
                }
                onTogglePin={
                  caps.canInteract
                    ? (slideId, itemId) =>
                        window.slideflow?.sendAudienceInput({
                          type: 'pin-toggle',
                          slideId,
                          itemId,
                          paneId: pane.paneId,
                        })
                    : undefined
                }
                onNextSlide={
                  caps.canInteract
                    ? () => window.slideflow?.sendAudienceInput({ type: 'slide-nav', delta: 1, paneId: pane.paneId })
                    : undefined
                }
                onPrevSlide={
                  caps.canInteract
                    ? () => window.slideflow?.sendAudienceInput({ type: 'slide-nav', delta: -1, paneId: pane.paneId })
                    : undefined
                }
                mediaStates={effPState.mediaStates}
                onMediaCommand={
                  caps.canInteract
                    ? (command) =>
                        window.slideflow?.sendAudienceInput({
                          type: 'media-command',
                          command,
                          paneId: pane.paneId,
                        })
                    : undefined
                }
                readOnly={!caps.canInteract}
              />
            </div>
          );
        })}
      </div>

      {panelPosition === 'right' && slidePanelElement}
      {panelPosition === 'bottom' && slidePanelElement}

      {(() => {
        const primaryBanner =
          effDoc.sourceFormat === 'dicom' &&
          dicomSyncStatus &&
          dicomSyncStatus.docId === effDoc.id &&
          (dicomSyncStatus.phase === 'incomplete' ||
            dicomSyncStatus.phase === 'error' ||
            (dicomSyncStatus.phase === 'syncing' && !dicomSyncStatus.activeSliceReady))
            ? dicomSyncStatus
            : null;
        const secondaryBanner = !primaryBanner
          ? Object.values(secondaryDicomSyncStatuses).find(
              (st) =>
                renderedPanes.some((p) => p.documentId === st.docId) &&
                (st.phase === 'incomplete' || st.phase === 'error' || (st.phase === 'syncing' && !st.activeSliceReady))
            ) ?? null
          : null;
        const bannerStatus = primaryBanner ?? secondaryBanner;
        if (!bannerStatus) return null;
        return (
          <div
            role="status"
            data-testid="audience-dicom-sync-status"
            data-sync-phase={bannerStatus.phase}
            data-sync-doc-id={bannerStatus.docId}
            style={{
              position: 'fixed',
              top: 14,
              left: '50%',
              transform: 'translateX(-50%)',
              zIndex: 95,
              padding: '8px 14px',
              borderRadius: 8,
              background:
                bannerStatus.phase === 'syncing'
                  ? 'rgba(15, 23, 42, 0.88)'
                  : 'rgba(127, 29, 29, 0.94)',
              border:
                bannerStatus.phase === 'syncing'
                  ? '1px solid rgba(56, 189, 248, 0.5)'
                  : '1px solid rgba(248, 113, 113, 0.75)',
              color: '#F8FAFC',
              fontSize: 12,
              fontWeight: 600,
              maxWidth: '80vw',
              textAlign: 'center',
              pointerEvents: 'none',
            }}
          >
            {bannerStatus.phase === 'syncing'
              ? `Syncing DICOM slice (${bannerStatus.verifiedFileCount}/${bannerStatus.expectedFileCount} verified)…`
              : bannerStatus.errorMessage ||
                `DICOM Sync ${bannerStatus.phase.toUpperCase()}: ${bannerStatus.missingFiles.length} missing slice(s).`}
          </div>
        );
      })()}

      {/* Ergonomic Lower-Reach Interactive Board Pill ONLY on interactive displays */}
      {caps.canInteract && (
        <div
          onPointerDown={(e) => e.stopPropagation()}
          style={{
            position: 'fixed',
            bottom: toolbarVisible && reachDockPreset === 'bottom' ? 84 : 16,
            ...(reachDockPreset === 'left' ? { right: 14 } : { left: 14 }),
            zIndex: 80,
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            gap: 6,
            maxWidth: 'calc(100vw - 28px)',
          }}
        >
          <div className="sf-dock sf-smartboard-large" style={{ padding: '4px 8px', display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
            <button
              type="button"
              className="sf-btn sf-icon-btn"
              onClick={() => window.slideflow?.sendAudienceInput({ type: 'slide-nav', delta: -1 })}
              disabled={effPState.currentSlideIndex <= 0}
              title="Previous Slide"
              aria-label="Previous slide"
            >
              <ChevronLeft size={16} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="sf-btn"
              onClick={() => {
                if (caps.showSlidePanelButton) setSlidePanelOpen((v) => !v);
              }}
              aria-pressed={slidePanelOpen}
              style={{ fontSize: 12, fontWeight: 600, padding: '4px 10px', gap: 5 }}
              title="Toggle Slide Browser Strip"
            >
              <LayoutGrid size={14} aria-hidden="true" />
              <span className="sf-tabular">
                {effPState.currentSlideIndex + 1} / {effDoc.slides.length}
              </span>
            </button>
            <button
              type="button"
              className="sf-btn sf-icon-btn"
              onClick={() => window.slideflow?.sendAudienceInput({ type: 'slide-nav', delta: 1 })}
              disabled={effPState.currentSlideIndex >= effDoc.slides.length - 1}
              title="Next Slide"
              aria-label="Next slide"
            >
              <ChevronRight size={16} aria-hidden="true" />
            </button>

            <span className="sf-divider-v" />

            {(
              [
                ['navigate', 'Nav'],
                ['ink', 'Ink'],
                ['wl-drag', 'W/L'],
                ['slice-scrub', 'Scrub'],
                ['touch-lock', 'Lock'],
              ] as Array<[MedicalTouchMode, string]>
            ).map(([m, label]) => (
              <button
                key={m}
                type="button"
                className="sf-btn"
                aria-pressed={medicalTouchMode === m}
                onClick={() => setMedicalTouchMode(m)}
                style={{ fontSize: 11, padding: '3px 7px' }}
                title={`Medical Touch Mode: ${m}`}
              >
                {label}
              </button>
            ))}

            <button
              type="button"
              className="sf-btn sf-btn-outline"
              onClick={cycleReachDockPreset}
              style={{ fontSize: 11, padding: '3px 7px' }}
              title="Cycle Ergonomic Reach Dock Position"
            >
              Dock: {reachDockPreset}
            </button>

            {effPState.controlAuthority && effPState.controlAuthority !== 'shared' && (
              <span
                className="sf-hud-pill"
                style={{ fontSize: 10.5, padding: '2px 7px' }}
                title={
                  effPState.controlAuthority === 'operator-priority'
                    ? 'Operator controls navigation/camera; board ink still syncs'
                    : 'Smart Board has priority control'
                }
              >
                {effPState.controlAuthority === 'operator-priority'
                  ? 'Operator Priority · Ink Active'
                  : 'Board Priority'}
              </span>
            )}
          </div>
        </div>
      )}

      {/* Full-Workspace Movable Floating Dock ONLY on interactive displays */}
      {caps.showFloatingDock && (
        <FloatingAnnotationDock
          visible={toolbarVisible}
          onToggleVisible={() => setToolbarVisible((v) => !v)}
          defaultBottomPx={20}
          placement={dockPlacement}
          onChangePlacement={setDockPlacement}
          smartBoardMode
          smartBoardSettings={effectiveSmartBoardSettings}
          onChangeSmartBoardSettings={(patch) => {
            if (patch.touchLock !== undefined) {
              setMedicalTouchMode(patch.touchLock ? 'touch-lock' : 'navigate');
            }
          }}
          settings={annSettings}
          onChange={setAnnSettings}
          canUndo
          canRedo
          onUndo={() =>
            window.slideflow?.sendAudienceInput({
              type: 'annotation-undo',
              paneId: activeAudiencePane.paneId,
              scopeKey: activeTargetSlideId,
            })
          }
          onRedo={() =>
            window.slideflow?.sendAudienceInput({
              type: 'annotation-redo',
              paneId: activeAudiencePane.paneId,
              scopeKey: activeTargetSlideId,
            })
          }
          onClearSlide={() =>
            window.slideflow?.sendAudienceInput({
              type: 'annotation-clear',
              slideId: activeTargetSlideId,
              paneId: activeAudiencePane.paneId,
            })
          }
          radiologyFilter={effPState.radiologyFilter}
          onRadiologyFilterChange={(nextFilter) =>
            window.slideflow?.sendAudienceInput({
              type: 'radiology-filter',
              filter: nextFilter,
              paneId: activeAudiencePane.paneId,
            })
          }
          annotationsVisible={effPState.annotationsVisible !== false}
          onToggleAnnotationsVisible={() =>
            window.slideflow?.sendAudienceInput({
              type: 'annotations-visible',
              visible: effPState.annotationsVisible === false,
            })
          }
          whiteboard={effPState.whiteboard}
          onToggleWhiteboard={() => window.slideflow?.sendAudienceInput({ type: 'whiteboard-toggle' })}
          splitActive={Boolean(effPState.splitCompare?.active)}
          onToggleSplitCompare={() => window.slideflow?.sendAudienceInput({ type: 'split-toggle' })}
          onRevealAllPins={(revealed) =>
            window.slideflow?.sendAudienceInput({ type: 'pins-reveal-all', revealed })
          }
        />
      )}

      {caps.showSlidePanelButton && (
        <FullScreenSlideBrowser
          isOpen={fullScreenBrowserOpen}
          doc={effDoc}
          renderer={renderer}
          activeSlideIndex={effPState.currentSlideIndex}
          annotationsBySlide={effAnns}
          onClose={() => setFullScreenBrowserOpen(false)}
          onSelectLiveSlide={(idx) => window.slideflow?.sendAudienceInput({ type: 'slide-jump', index: idx })}
        />
      )}
    </div>
  );
};
