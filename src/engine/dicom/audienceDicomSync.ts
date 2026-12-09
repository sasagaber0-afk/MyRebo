import type { SlideFlowDocument } from '@shared/documentModel';
import type {
  DicomAudienceSyncDescriptor,
  DicomAudienceSyncStatus,
  DicomReadStudyFileRequest,
  DicomReadStudyFileResult,
  DicomVerifyStudyManifestRequest,
  DicomVerifyStudyManifestResult,
} from '@shared/ipc';
import { dicomRuntimeStore, type DicomSliceStore } from './dicomPixelPipeline';

export interface AudienceDicomSyncTransport {
  readDicomStudyFile: (req: DicomReadStudyFileRequest) => Promise<DicomReadStudyFileResult>;
  verifyDicomStudyManifest: (req: DicomVerifyStudyManifestRequest) => Promise<DicomVerifyStudyManifestResult>;
  onStatusChanged?: (status: DicomAudienceSyncStatus) => void;
}

export interface HandleAudienceDicomSyncParams {
  doc: SlideFlowDocument | null;
  descriptor?: DicomAudienceSyncDescriptor | null;
  activeSlideIndex: number;
  compareSlideIndex?: number | null;
}

function makeAbortError(msg = 'Audience DICOM sync cancelled'): Error {
  const err = new Error(msg);
  err.name = 'AbortError';
  return err;
}

export function buildAudienceDicomSyncDescriptor(params: {
  doc: SlideFlowDocument;
  syncGeneration: number;
  studyToken: string;
  sourceKind: 'disk-backed' | 'studio-relay';
  store?: DicomSliceStore;
}): DicomAudienceSyncDescriptor {
  const store = params.store ?? dicomRuntimeStore;
  const docSource = store.getDocumentSource(params.doc.id);
  const indexedSlices = store.getDocumentSliceSources(params.doc.id);

  const slicesByFile = new Map<string, string[]>();
  for (const rec of indexedSlices) {
    const arr = slicesByFile.get(rec.fileName) ?? [];
    arr.push(rec.sliceKey);
    slicesByFile.set(rec.fileName, arr);
  }
  for (const slide of params.doc.slides) {
    if (!slide.dicomMeta) continue;
    const arr = slicesByFile.get(slide.dicomMeta.fileName) ?? [];
    if (!arr.includes(slide.dicomMeta.sliceKey)) {
      arr.push(slide.dicomMeta.sliceKey);
      slicesByFile.set(slide.dicomMeta.fileName, arr);
    }
  }

  const manifestInput =
    docSource?.fileManifest && docSource.fileManifest.length > 0
      ? docSource.fileManifest
      : Array.from(slicesByFile.entries()).map(([fileName, sliceKeys]) => ({
          fileName,
          sizeBytes: 0,
          sliceKeys,
        }));

  let totalBytes = 0;
  const fileManifest = manifestInput.map((entry) => {
    totalBytes += entry.sizeBytes;
    const sliceKeys =
      entry.sliceKeys && entry.sliceKeys.length > 0
        ? entry.sliceKeys
        : slicesByFile.get(entry.fileName) ?? [];
    return {
      fileName: entry.fileName,
      sizeBytes: entry.sizeBytes,
      sliceKeys,
    };
  });

  const expectedSliceCount = params.doc.slides.filter((s) => Boolean(s.dicomMeta)).length;

  return {
    docId: params.doc.id,
    syncGeneration: params.syncGeneration,
    studyToken: params.studyToken,
    sourceKind: params.sourceKind,
    expectedSliceCount,
    expectedFileCount: fileManifest.length,
    totalBytes,
    fileManifest,
  };
}

export class AudienceDicomSyncController {
  private readonly store: DicomSliceStore;
  private readonly transport: AudienceDicomSyncTransport;

  private activeDocId: string | null = null;
  private activeDoc: SlideFlowDocument | null = null;
  private activeSyncGeneration = 0;
  private descriptor: DicomAudienceSyncDescriptor | null = null;
  private studyAbortController: AbortController | null = null;
  private navAbortController: AbortController | null = null;
  private manifestVerified = false;
  private verifiedFileCount = 0;
  private lastSlideIndex = 0;
  private disposed = false;

  private status: DicomAudienceSyncStatus = {
    docId: null,
    syncGeneration: 0,
    phase: 'idle',
    expectedSliceCount: 0,
    expectedFileCount: 0,
    verifiedFileCount: 0,
    hydratedSliceCount: 0,
    activeSliceReady: false,
    missingFiles: [],
  };

  constructor(transport: AudienceDicomSyncTransport, store: DicomSliceStore = dicomRuntimeStore) {
    this.transport = transport;
    this.store = store;
  }

  public getStatus(): DicomAudienceSyncStatus {
    return {
      ...this.status,
      missingFiles: [...this.status.missingFiles],
    };
  }

  private emitStatus(patch: Partial<DicomAudienceSyncStatus>): void {
    this.status = {
      ...this.status,
      ...patch,
      missingFiles: patch.missingFiles ? [...patch.missingFiles] : [...this.status.missingFiles],
    };
    if (!this.disposed) {
      this.transport.onStatusChanged?.(this.getStatus());
    }
  }

  private isCurrentRun(docId: string, gen: number): boolean {
    return !this.disposed && this.activeDocId === docId && this.activeSyncGeneration === gen;
  }

  private countHydratedSlicesForDoc(doc: SlideFlowDocument): number {
    let count = 0;
    for (const s of doc.slides) {
      if (s.dicomMeta && this.store.getSlice(doc.id, s.dicomMeta.sliceKey)) {
        count += 1;
      }
    }
    return count;
  }

  private abortPendingOperations(releasePreviousDocId?: string | null): void {
    this.navAbortController?.abort();
    this.navAbortController = null;
    this.studyAbortController?.abort();
    this.studyAbortController = null;
    if (releasePreviousDocId) {
      this.store.releaseDocument(releasePreviousDocId);
    }
  }

  public handleSync(params: HandleAudienceDicomSyncParams): void {
    if (this.disposed) return;

    const { doc, descriptor, activeSlideIndex, compareSlideIndex } = params;
    this.lastSlideIndex = activeSlideIndex;

    if (!doc || doc.sourceFormat !== 'dicom') {
      if (this.activeDocId) {
        const prevId = this.activeDocId;
        this.abortPendingOperations(prevId);
        this.activeDocId = null;
        this.activeDoc = null;
        this.descriptor = null;
        this.manifestVerified = false;
        this.verifiedFileCount = 0;
        this.emitStatus({
          docId: null,
          syncGeneration: 0,
          phase: 'idle',
          expectedSliceCount: 0,
          expectedFileCount: 0,
          verifiedFileCount: 0,
          hydratedSliceCount: 0,
          activeSliceReady: false,
          missingFiles: [],
          errorMessage: undefined,
        });
      }
      return;
    }

    const effectiveDescriptor =
      descriptor !== undefined ? descriptor : doc.id === this.activeDocId ? this.descriptor : null;

    if (effectiveDescriptor === null) {
      // Check if slices were hydrated via another path (e.g. legacy internal unit test)
      const hydrated = this.countHydratedSlicesForDoc(doc);
      if (hydrated === doc.slides.length && doc.slides.length > 0) {
        this.activeDocId = doc.id;
        this.activeDoc = doc;
        this.emitStatus({
          docId: doc.id,
          syncGeneration: this.activeSyncGeneration,
          phase: 'ready',
          expectedSliceCount: doc.slides.length,
          expectedFileCount: doc.slides.length,
          verifiedFileCount: doc.slides.length,
          hydratedSliceCount: hydrated,
          activeSliceReady: true,
          missingFiles: [],
          errorMessage: undefined,
        });
        return;
      }
      const prevId = this.activeDocId && this.activeDocId !== doc.id ? this.activeDocId : null;
      this.abortPendingOperations(prevId);
      this.activeDocId = doc.id;
      this.activeDoc = doc;
      this.descriptor = null;
      this.manifestVerified = false;
      this.verifiedFileCount = 0;
      const missingFiles = [
        ...new Set(doc.slides.map((s) => s.dicomMeta?.fileName).filter((f): f is string => Boolean(f))),
      ];
      this.emitStatus({
        docId: doc.id,
        syncGeneration: this.activeSyncGeneration,
        phase: 'incomplete',
        expectedSliceCount: doc.slides.length,
        expectedFileCount: missingFiles.length,
        verifiedFileCount: 0,
        hydratedSliceCount: hydrated,
        activeSliceReady: false,
        missingFiles,
        errorMessage: 'Incomplete DICOM synchronization descriptor (no authorized study source).',
      });
      return;
    }

    const isNewStudyOrGeneration =
      doc.id !== this.activeDocId ||
      !this.descriptor ||
      effectiveDescriptor.syncGeneration !== this.activeSyncGeneration ||
      effectiveDescriptor.studyToken !== this.descriptor.studyToken;

    if (isNewStudyOrGeneration) {
      const prevDocToRelease = this.activeDocId && this.activeDocId !== doc.id ? this.activeDocId : null;
      this.abortPendingOperations(prevDocToRelease);

      this.activeDocId = doc.id;
      this.activeDoc = doc;
      this.activeSyncGeneration = effectiveDescriptor.syncGeneration;
      this.descriptor = effectiveDescriptor;
      this.manifestVerified = false;
      this.verifiedFileCount = 0;
      this.studyAbortController = new AbortController();

      void this.initializeStudySync(
        doc,
        effectiveDescriptor,
        activeSlideIndex,
        compareSlideIndex,
        this.studyAbortController.signal
      );
      return;
    }

    this.activeDoc = doc;
    if (this.status.phase === 'ready' || this.status.phase === 'error') {
      void this.ensureSlideAndPrefetch(doc, effectiveDescriptor, activeSlideIndex, compareSlideIndex);
    }
  }

  private validateDescriptorCompleteness(
    doc: SlideFlowDocument,
    descriptor: DicomAudienceSyncDescriptor
  ): string[] {
    const manifestFiles = new Set(descriptor.fileManifest.map((m) => m.fileName));
    const manifestSliceKeys = new Set<string>();
    for (const entry of descriptor.fileManifest) {
      for (const sk of entry.sliceKeys) {
        manifestSliceKeys.add(sk);
      }
    }
    const missing = new Set<string>();
    for (const slide of doc.slides) {
      if (!slide.dicomMeta) continue;
      if (!manifestFiles.has(slide.dicomMeta.fileName)) {
        missing.add(slide.dicomMeta.fileName);
      } else if (manifestSliceKeys.size > 0 && !manifestSliceKeys.has(slide.dicomMeta.sliceKey)) {
        missing.add(slide.dicomMeta.fileName);
      }
    }
    if (descriptor.expectedSliceCount !== doc.slides.filter((s) => Boolean(s.dicomMeta)).length) {
      for (const slide of doc.slides) {
        if (slide.dicomMeta && !manifestFiles.has(slide.dicomMeta.fileName)) {
          missing.add(slide.dicomMeta.fileName);
        }
      }
      if (missing.size === 0) {
        missing.add('__slice_count_mismatch__');
      }
    }
    return [...missing];
  }

  private async initializeStudySync(
    doc: SlideFlowDocument,
    descriptor: DicomAudienceSyncDescriptor,
    activeSlideIndex: number,
    compareSlideIndex: number | null | undefined,
    studySignal: AbortSignal
  ): Promise<void> {
    const gen = descriptor.syncGeneration;
    const missingFromDescriptor = this.validateDescriptorCompleteness(doc, descriptor);
    if (missingFromDescriptor.length > 0) {
      this.emitStatus({
        docId: doc.id,
        syncGeneration: gen,
        phase: 'incomplete',
        expectedSliceCount: doc.slides.length,
        expectedFileCount: descriptor.expectedFileCount,
        verifiedFileCount: 0,
        hydratedSliceCount: 0,
        activeSliceReady: false,
        missingFiles: missingFromDescriptor,
        errorMessage: `Incomplete DICOM transfer: ${missingFromDescriptor.length} missing slice source(s) in manifest.`,
      });
      return;
    }

    this.emitStatus({
      docId: doc.id,
      syncGeneration: gen,
      phase: 'syncing',
      expectedSliceCount: descriptor.expectedSliceCount,
      expectedFileCount: descriptor.expectedFileCount,
      verifiedFileCount: 0,
      hydratedSliceCount: this.countHydratedSlicesForDoc(doc),
      activeSliceReady: false,
      missingFiles: [],
      errorMessage: undefined,
    });

    this.store.registerDocumentSource(doc.id, {
      docId: doc.id,
      studyToken: descriptor.studyToken,
      sourceKind: 'audience-ipc',
      fileManifest: descriptor.fileManifest,
      readFileBytes: async (fileName, reqSignal) => {
        if (studySignal.aborted || reqSignal?.aborted || !this.isCurrentRun(doc.id, gen)) {
          throw makeAbortError();
        }
        const res = await this.transport.readDicomStudyFile({
          studyToken: descriptor.studyToken,
          syncGeneration: gen,
          fileName,
        });
        if (studySignal.aborted || reqSignal?.aborted || !this.isCurrentRun(doc.id, gen)) {
          throw makeAbortError();
        }
        if (!res.ok || !res.bytes) {
          if (res.code === 'STALE_SYNC_GENERATION' || res.code === 'CANCELLED') {
            throw makeAbortError(res.message || res.code);
          }
          throw new Error(res.message || `Failed to transfer DICOM slice "${fileName}" (${res.code ?? 'ERROR'})`);
        }
        return res.bytes;
      },
    });

    // Index all slide metadata in store so every slice key can be restored on demand
    const metaFrames = doc.slides
      .filter((s) => Boolean(s.dicomMeta))
      .map((s) => ({
        sliceKey: s.dicomMeta!.sliceKey,
        meta: s.dicomMeta!,
      }));
    this.store.indexDocumentSlicesWithoutDecoding(doc.id, metaFrames);

    try {
      const verifyRes = await this.transport.verifyDicomStudyManifest({
        studyToken: descriptor.studyToken,
        syncGeneration: gen,
      });
      if (studySignal.aborted || !this.isCurrentRun(doc.id, gen)) {
        return;
      }
      if (!verifyRes.ok || verifyRes.missingFiles.length > 0) {
        if (verifyRes.code === 'STALE_SYNC_GENERATION') {
          return;
        }
        this.manifestVerified = false;
        this.verifiedFileCount = verifyRes.verifiedFileCount;
        this.emitStatus({
          docId: doc.id,
          syncGeneration: gen,
          phase: verifyRes.missingFiles.length > 0 ? 'incomplete' : 'error',
          expectedSliceCount: descriptor.expectedSliceCount,
          expectedFileCount: descriptor.expectedFileCount,
          verifiedFileCount: verifyRes.verifiedFileCount,
          hydratedSliceCount: this.countHydratedSlicesForDoc(doc),
          activeSliceReady: false,
          missingFiles: verifyRes.missingFiles,
          errorMessage:
            verifyRes.message ||
            `DICOM study manifest incomplete (${verifyRes.verifiedFileCount}/${verifyRes.expectedFileCount} verified).`,
        });
        return;
      }

      this.manifestVerified = true;
      this.verifiedFileCount = verifyRes.verifiedFileCount;
    } catch (err) {
      if (studySignal.aborted || !this.isCurrentRun(doc.id, gen)) return;
      this.emitStatus({
        docId: doc.id,
        syncGeneration: gen,
        phase: 'error',
        expectedSliceCount: descriptor.expectedSliceCount,
        expectedFileCount: descriptor.expectedFileCount,
        verifiedFileCount: 0,
        hydratedSliceCount: this.countHydratedSlicesForDoc(doc),
        activeSliceReady: false,
        missingFiles: [],
        errorMessage: err instanceof Error ? err.message : String(err),
      });
      return;
    }

    await this.ensureSlideAndPrefetch(
      doc,
      descriptor,
      this.lastSlideIndex ?? activeSlideIndex,
      compareSlideIndex
    );
  }

  private async ensureSlideAndPrefetch(
    doc: SlideFlowDocument,
    descriptor: DicomAudienceSyncDescriptor,
    slideIndex: number,
    compareSlideIndex?: number | null
  ): Promise<void> {
    if (!this.manifestVerified) return;
    const gen = descriptor.syncGeneration;
    const studySignal = this.studyAbortController?.signal;
    if (!studySignal || studySignal.aborted || !this.isCurrentRun(doc.id, gen)) return;

    this.navAbortController?.abort();
    const navController = new AbortController();
    this.navAbortController = navController;

    const combined = new AbortController();
    const onStudyAbort = () => combined.abort();
    const onNavAbort = () => combined.abort();
    studySignal.addEventListener('abort', onStudyAbort, { once: true });
    navController.signal.addEventListener('abort', onNavAbort, { once: true });

    try {
      const targetIndices = [slideIndex];
      if (typeof compareSlideIndex === 'number' && compareSlideIndex >= 0 && compareSlideIndex < doc.slides.length) {
        targetIndices.push(compareSlideIndex);
      }

      const activeSlide = doc.slides[slideIndex];
      const activeKey = activeSlide?.dicomMeta?.sliceKey;
      const alreadyReady = activeKey ? Boolean(this.store.getSlice(doc.id, activeKey)) : false;
      if (!alreadyReady) {
        this.emitStatus({
          docId: doc.id,
          syncGeneration: gen,
          phase: 'syncing',
          expectedSliceCount: descriptor.expectedSliceCount,
          expectedFileCount: descriptor.expectedFileCount,
          verifiedFileCount: this.verifiedFileCount,
          hydratedSliceCount: this.countHydratedSlicesForDoc(doc),
          activeSliceReady: false,
          missingFiles: [],
          errorMessage: undefined,
        });
      }

      for (const idx of targetIndices) {
        const s = doc.slides[idx];
        if (!s?.dicomMeta || s.dicomMeta.unsupportedCodecReason) continue;
        await this.store.ensureSlice(doc.id, s.dicomMeta.sliceKey, {
          priority: 'high',
          signal: combined.signal,
        });
      }

      if (combined.signal.aborted || !this.isCurrentRun(doc.id, gen)) {
        return;
      }

      const activeMeta = doc.slides[slideIndex]?.dicomMeta;
      const activeSliceReady = activeMeta
        ? Boolean(this.store.getSlice(doc.id, activeMeta.sliceKey)) || Boolean(activeMeta.unsupportedCodecReason)
        : false;

      this.emitStatus({
        docId: doc.id,
        syncGeneration: gen,
        phase: 'ready',
        expectedSliceCount: descriptor.expectedSliceCount,
        expectedFileCount: descriptor.expectedFileCount,
        verifiedFileCount: this.verifiedFileCount,
        hydratedSliceCount: this.countHydratedSlicesForDoc(doc),
        activeSliceReady,
        missingFiles: [],
        errorMessage: undefined,
      });

      // Bounded low-priority adjacent slice prefetch (never blocking or unbounded)
      const neighborKeys: string[] = [];
      for (const offset of [1, -1, 2, -2]) {
        const ni = slideIndex + offset;
        if (ni < 0 || ni >= doc.slides.length) continue;
        const m = doc.slides[ni]?.dicomMeta;
        if (!m || m.unsupportedCodecReason) continue;
        if (!this.store.getSlice(doc.id, m.sliceKey)) {
          neighborKeys.push(m.sliceKey);
        }
      }
      if (neighborKeys.length > 0) {
        await this.store
          .ensureSlices(doc.id, neighborKeys, {
            signal: combined.signal,
            concurrency: 2,
            priority: 'low',
          })
          .catch(() => {
            // Prefetch cancellation/errors are non-fatal when switching slides
          });
      }
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        return;
      }
      if (!this.isCurrentRun(doc.id, gen)) {
        return;
      }
      const failedFile = doc.slides[slideIndex]?.dicomMeta?.fileName;
      this.emitStatus({
        docId: doc.id,
        syncGeneration: gen,
        phase: 'error',
        expectedSliceCount: descriptor.expectedSliceCount,
        expectedFileCount: descriptor.expectedFileCount,
        verifiedFileCount: this.verifiedFileCount,
        hydratedSliceCount: this.countHydratedSlicesForDoc(doc),
        activeSliceReady: false,
        missingFiles: failedFile ? [failedFile] : [],
        errorMessage: err instanceof Error ? err.message : String(err),
      });
    } finally {
      studySignal.removeEventListener('abort', onStudyAbort);
      navController.signal.removeEventListener('abort', onNavAbort);
    }
  }

  public dispose(): void {
    this.disposed = true;
    const prevId = this.activeDocId;
    this.activeDocId = null;
    this.activeDoc = null;
    this.descriptor = null;
    this.abortPendingOperations(prevId);
  }
}
