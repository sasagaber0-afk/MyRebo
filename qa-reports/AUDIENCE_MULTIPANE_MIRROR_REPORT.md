# Audience Multi-Pane Mirror Report — Workstream B

- **Product / Version:** SlideFlow Studio `2.1.1-beta.1`
- **Branch:** `feat/multipane-independence-and-medical-cine`
- **Modules:** `src/renderer/components/AudienceView.tsx`, `src/main/syncCoordinator.ts`, `src/main/dicomStudyBroker.ts`, `src/main/index.ts`, `src/renderer/App.tsx`, `src/shared/ipc.ts`, `src/main/security/ipcAuthorization.ts`

---

## 1. Multi-Pane Mirroring & Secondary Document Lifecycle

- **Full Layout Mirroring (`1x1`, `1x2`, `2x2`):**
  - `AudienceView.tsx` reads `effectivePresenterState.multiPane` (falling back cleanly to legacy single/split state only when `multiPane` is absent), renders matching CSS grid tracks (`1` / `2` / `2x2`), sets `[data-audience-layout]` and `[data-audience-pane]` attributes, and passes each pane's own `paneId`, `annotationScopeKey`, `normalizedViewport`, `radiologyFilter`, `dicomWindowLevel`, `dicomPrivacyMask`, and `mediaStates`.
  - When secondary panes show different open documents (`StudyB` in Pane 3 alongside `StudyA` in Panes 1/2), `App.tsx` attaches `additionalDocuments` and `additionalDicomSyncs` to the synced `AudienceSyncPayload`.
- **Secondary PDF Lease & Thumbnail Cleanup:**
  - `AudienceView.tsx` maintains per-document `secondaryPdfLeasesRef` (`owner: 'audience-sec-...'`), releasing stale leases on document removal and guarding `sharedThumbnailService.invalidateDoc(secDocId)` (`secDocId !== liveDocId`) so removing a secondary pane never invalidates thumbnails belonging to a PDF still active in the primary pane.
- **Secondary DICOM Relay Protection & Synchronization (`src/main/dicomStudyBroker.ts`, `src/main/index.ts`):**
  - `App.tsx` populates `additionalDicomSyncs` and `syncCoordinator.ts` stores/hydrates both primary and secondary study descriptors.
  - `DicomStudyBroker.cancelPendingRelayRequests()` accepts `excludeStudyTokens?: ReadonlySet<string>`; `src/main/index.ts` processes `syncCoordinator.processStudioSync()` first, collects active secondary study tokens from `syncCoordinator.buildHydrationSnapshot()`, and excludes them so primary navigation never cancels active secondary DICOM relays (`Bug #5`).
  - `AudienceView.tsx` keeps secondary `AudienceDicomSyncController` `activeSlideIndex` updated even during non-descriptor updates and guards `dicomRuntimeStore.releaseDocument(secDocId)` when `secDocId` is still held by `effectiveDoc?.id` or `frozenDocId`.
- **Frozen Screen Multi-Pane Snapshot Safety:**
  - Incoming `additionalDocuments` update `additionalDocsRef.current` before snapshot capture, and initial-freeze mounts (`prevDoc === null && pStateRef.current === null`) capture `nextAnns` and `nextPayload.additionalDocuments` immediately (`Bug #13`), preventing blank secondary panes when Presenter enters Frozen output on connect.

---

## 2. Interactive Smart Board vs. Passive Display Authority

- **Pane Focus & Anti-Echo Viewport Arbitration:**
  - Clicking/interacting inside any pane on an interactive Audience/Smart Board display emits `{ type: 'pane-focus', paneId }` (strictly validated in `src/main/security/ipcAuthorization.ts`) and per-pane `viewport`, `radiology-filter`, `dicom-window-level`, `dicom-privacy` (now carrying optional `paneId` in `src/shared/ipc.ts` & `App.tsx`), `annotation-add`, `annotation-erase`, `annotation-undo`, `annotation-redo`, `annotation-clear`, and `media-command`.
  - `AudienceView.tsx` tracks `lastLocalDraggedPaneRef` (`paneId` + `normalizedViewport`) and patches only that pane when `recentlyDraggedLocally` echoes back (`Bug #14`), preventing stale Studio echoes from snapping the board's local drag back while letting peer panes continue syncing.
  - Whiteboard mode targets `incomingMp?.panes[0]?.annotationScopeKey ?? '__whiteboard__'` so board ink stays aligned with Studio's scoped whiteboard (`Bug #6`).
- **Passive Projector Isolation:**
  - Passive displays remain strictly `readOnly`, suppressing interactive pane badges, toolbars, floating docks, and outbound `sendAudienceInput` mutations.
- **Reconnect Hydration Without Single-Slide Fallback:**
  - Closing and reopening the Audience window rehydrates directly from `syncCoordinator.buildHydrationSnapshot()`, restoring `2x2` layout, `additionalDocuments`, `additionalDicomSyncs`, scoped annotations, and viewports on initial frame render.

---

## 3. Verified Results

- **Unit & Integration (`tests/audienceMultiPaneMirror.test.ts` `2/2`, `tests/dicomScalabilityAndAudienceSync.test.ts` #7b `PASS`):**
  - Verified `MultiDisplaySyncCoordinator` hydration across `1x2`/`2x2` switching, `additionalDocuments`, `additionalDicomSyncs`, `pane-focus` routing under `shared` vs `operator-priority` vs `board-priority`, reconnect snapshot fidelity, and `cancelPendingRelayRequests` `excludeStudyTokens` preservation (`Bug #5`).
- **Electron Live Dual-Window E2E (`scripts/qa/qa_multipane_and_cine_ui.cjs` `W3_Audience_MultiPane_Mirror_And_Reconnect` — `PASS`, `exceptions=0`):**
  - Opened real Audience window while Studio was in `2x2` (`StudyB_MR` on Pane 3), verified `[data-audience-layout="2x2"]`, `4` visible `[data-audience-pane]` slots, and isolated Pane 1 vs Pane 2 canvas ink; switched Studio to `1x2`, verified Audience dropped cleanly to `2` panes without stale DOM slots; returned to `2x2`, closed and reopened Audience window, and confirmed direct `2x2` hydration (`4` panes, `p3DocId` matching `StudyB_MR`) with screenshot `qa-reports/evidence/screenshots/multipane_w3_audience_2x2.png`.
- **Full Product UI (`Group D` `aud1Open: true`, `aud2ReconnectNonBlank: true` — `PASS`).**
- **Hardware / Physical Display Limits:** Physical external HDMI projector + touch Smart Board hot-plugging, mixed OS DPI scaling (`100%` + `150%`/`200%`), and 2+ hour venue multi-display soak remain **HARDWARE-BLOCKED**.
