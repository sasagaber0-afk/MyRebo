# Bug Hunt & Fix Ledger — Workstream B

Targeted review only; not exhaustive.

| ID | Severity | Area | Finding | Evidence | Fix | Regression test | Status |
|---|---|---|---|---|---|---|---|
| B-01 | Medium | Annotations | "Reveal all pins" targeted `activeSlide.id`, ignoring the active pane's annotation scope when Link Annotations is OFF | `App.tsx` `handleRevealAllPins` | Uses `activeAnnotationScopeKeyRef` | covered by E2E scope tests (no dedicated unit test) | CONFIRMED AND FIXED |
| B-02 | Medium | Export | PDF/image export read only canonical slide ids, so pane-scoped ink was dropped | `App.tsx` export handlers | `mergePaneAnnotationsForExport` folds pane scopes of the exported doc onto slide ids | `multiPaneAnnotationIsolation.test.ts` "export merge" | CONFIRMED AND FIXED (code-level; no end-to-end export run) |
| B-03 | Low | E2E | Test assumed `pane-1` is the left pane after swap | QA script failure | Test selects by `data-split-pane` | E2E W2/W4 | TEST DEFECT FIXED |
| B-04 | Low | Pin toggle | Suspected scope mismatch | `SlideCanvas` passes `gestureScopeKeyRef` to `onTogglePin` | none needed | — | NOT REPRODUCED |

Not hunted / unverified: settings migration edge cases, mixed-DPI and display disconnect for multi-pane, four-pane DICOM worker scheduling, long-session memory in 4-pane mode, physical touch input.
