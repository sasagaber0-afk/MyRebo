# SlideFlow Studio — Project Engineering Rules

All work in this repository is governed by the autonomous engineering system:

1. **Skill (HOW to work):** Read and follow [.agents/skills/slideflow-autonomous-engineering/SKILL.md](.agents/skills/slideflow-autonomous-engineering/SKILL.md) before modifying code.
2. **Roadmap (WHAT to build):** Consult [SLIDEFLOW_MASTER_ROADMAP.md](SLIDEFLOW_MASTER_ROADMAP.md) for verified current state, architecture, dependencies, and phase acceptance criteria.
3. **Journal (WHAT happened):** Update [EXECUTION_LOG.md](EXECUTION_LOG.md) after every milestone, verification pass, or session transition.

## Non-Negotiable Constraints
- Preserve all existing presentation, PDF/PPTX, annotation, Zoom (`10%–3600%`), Smart Board, Presenter, Audience, Export, and Updater functionality.
- Maintain `sandbox: true`, `contextIsolation: true`, `nodeIntegration: false`, capability-based file authorization, `IpcAuthorizationGuard` sender/role checks, CSP, and atomic `safeWriteFileAtomic` writes. Never reintroduce unrestricted path IPCs.
- Keep `FileCapabilityManager` decoupled from PDF/DICOM resource leases; maintain React StrictMode safety and deterministic cleanup.
- Distinguish verified code, automated tests, CI/Electron smoke runs, and physical hardware tests honestly; never push commits or publish releases without explicit authorization.
