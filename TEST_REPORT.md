# Verification on Windows

Production build and integrated regression, 12 December 2026. Python reported Windows-10-10.0.26300-SP0, Python 3.11.9. Node 22.13.1, npm 11.4.2, Playwright 1.66.0, isolated headless Chromium 160.0.8195.19. Run in PowerShell from the project root with the app stopped and port 8765 free.

## Reproduce

```powershell
.\Setup.bat
.\.venv\Scripts\python.exe -m pip install -r requirements.lock
$env:PLAYWRIGHT_BROWSERS_PATH='0'
.\.venv\Scripts\python.exe -m playwright install chromium
Push-Location frontend
npm.cmd ci --no-fund --no-audit
npm.cmd run build
Pop-Location
node --test --test-reporter=spec extension_tests/*.test.mjs
.\.venv\Scripts\python.exe -m pytest -q -s test_backend.py extension_tests frontend --tb=short
.\.venv\Scripts\python.exe check_launch.py
```

Clean npm install, TypeScript check and Vite 6.4.6 production build succeeded. Build took 1.93 s for Vite, with 2,230 modules transformed. JS 257.70 kB (80.73 gzip), CSS 8.13 kB (2.72 gzip). Vite ignored two lucide-react client directives. Starlette issued a deprecation warning about its httpx test client. No runtime errors were observed by the frontend tests.

| Suite | Passed | Failed | Skipped |
| --- | ---: | ---: | ---: |
| Backend Python | 51 | 0 | 0 |
| MV3 Playwright | 3 | 0 | 0 |
| Frontend Playwright | 6 | 0 | 0 |
| Extension Node | 10 | 0 | 0 |
| Total | 70 | 0 | 0 |

Update, 13 December 2026: taskbar launcher and Close server button. Added test_shutdown (backend) and test_close_server (frontend); the full pytest command above passed 60 of 60 in 37.99 s and Node passed 10 of 10. A separate script started serve.py under .venv\Scripts\pythonw.exe on port 8765 without --launch. It confirmed no console was needed, a second launch exited 0 and reused the server, an extension-origin shutdown returned 403, the page shutdown returned 200 and the server exited 0, and data\server.log recorded the session. A yt-dlp-style child process under pythonw returned captured output. check_launch.py was not re-run; it needs a fresh online pip install. The physical taskbar pin, visible browser opening and error popups were not exercised.

Combined pytest run took 32.38 s. Node took 79.18 ms. Separately, check_launch.py passed the clean setup, production root response, duplicate launch and clean shutdown checks. It copies the runtime to a temporary workspace folder, installs production pins in a fresh venv, runs Start.bat --headless twice and adds a test-only shutdown signal to the copy. The visible browser handoff and physical double-click were intentionally excluded.

## Coverage

- Backend tests use disposable SQLite databases and injected clocks. URL and host rejection, auth, malformed JSON, exact qualification boundaries, unknowns and zero, Shorts/stream exclusions, listing evidence, smart age matching, cache expiry, thumbnail caching, timeout and access blocks, retries, circuit breaker, priority, pacing, queue restart, settings, manual capture and deduplication, discovery budgets and rejection, archived exclusion, all/selected/single refresh, skip override, cancel, no scheduler, snapshots and peaks, migrations and seven-copy backup rotation with restored integrity check.
- Three frontend tests use a real local FastAPI process and production client. They cover capture, retry, filtering, sorting, notes, used status, archive/restore, progress, pause/cancel, settings, simulated discovery, rejection, restart, disconnect/reconnect, keyboard controls and the large library. Two routed UI tests cover loading, pending, failure, long and untrusted text, extreme values, missing data and image failures.
- Extension tests exercise synthetic homepage DOM, MV3 manifest and permissions, parsing, limits, duplicate and Shorts handling, interruption, pause, stop, reconnect and service-worker recreation. Chromium loaded the unpacked extension in a disposable profile. A real local fixture API received one extension capture and two discoveries. Tab grants, Incognito context and script injection were simulated in the popup integration. The parser also ran on a synthetic routed page.

## Measured performance

Local single-run timings in milliseconds. From submit by Enter to three cards from four pasted URLs including a duplicate took **30 ms**. The 1,000-video fixture used one snapshot per video, placeholder thumbnails and 48 cards per page. Page 21 had 40 cards. No horizontal overflow or uncaught page errors were detected.

| Viewport | Navigation to 48 cards and total | Search to final ID |
| --- | ---: | ---: |
| 800 × 900 | 146 | 8 |
| 1280 × 900 | 52 | 7 |
| 1920 × 900 | 52 | 7 |

Fixture processing uses a 0.2 s gap. Production pacing was checked with fake clocks. These measurements exclude live metadata and thumbnail network cost. No live YouTube test was run. The adapter tests use simulated yt-dlp and thumbnail responses. No existing browser profile, real account, desktop interaction or native installer was used.

