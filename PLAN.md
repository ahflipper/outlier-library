# Implementation plan

Maintain this file as a short working checklist. Update status and evidence after each milestone; adapt tasks to the actual toolchain. Do not mark work complete without evidence. SPEC.md is the source of product requirements; AGENTS.md governs execution.

- [x] M1 — Inspect workspace/toolchain; choose minimal architecture, define API/data contracts and test fixtures. Record decisions.
- [x] M2 — Vertical slice: URL capture, extractor abstraction, SQLite persistence, scoring, pending/error UI and library display. Verify with unit/integration tests.
- [x] M3 — Complete library controls, settings, archive, notes, backups and manual refresh queue (all/selected/individual, skip-recent, pacing, pause/cancel, restart recovery). Verify no automatic refresh.
- [x] M4 — Chrome extension capture and bounded homepage discovery, qualification, session recovery and compliant fallback. Verify fixture tests.
- [x] M5 — Integrate, run backend/frontend/extension suites and headless E2E, test 1,000-video library and viewport edge cases; fix regressions. Limited live smoke test only if permitted.
- [x] M6 — Production build, Windows launcher/setup, extension directory, README, TEST_REPORT.md and FINAL_REPORT.md. Native packaging only if practical. Check SPEC.md acceptance criteria and report any unmet items.

## Decisions / blockers
FastAPI + SQLite, production Vite, MV3 user-assisted rounds. API.md defines contracts. Separate frontend/ and extension/ owners.

## Verification evidence
M1 Python 3.11.9, Node 22.13.1, npm 11.4.2. Project venv installed, pip freeze in requirements.lock.


M2 .venv\Scripts\python -m pytest -q test_backend.py 20 passed. UI capture mocked production client 1 passed, build succeeded. Full HTTP verification follows.

M3 backend suite 41 passed including restart, pacing, restore, no scheduler, HTTP auth and refresh scope. UI integration under M5.

M4 backend 47 passed. Extension Node 10 and isolated Chromium 3 passed (mocked tab grants, local fixture backend).

M5 clean npm ci/build, integrated pytest 58 passed and Node 10 passed. 1,000 entries at 800/1280/1920 px in 146/52/52 ms. See TEST_REPORT.md.
M6 isolated check_launch.py passed clean setup, headless Start.bat, duplicate instance and shutdown. README, TEST_REPORT and FINAL_REPORT delivered. Live YouTube and user-granted Chrome steps unverified.
