# Outlier Library delivery

## Start and stop

Double-click **Start.bat** beside this report. It uses one local FastAPI process serving the built React app at http://127.0.0.1:8765/ and opens the default browser. On a clean machine, extract the full ZIP first, with Python 3.11 available. The first launch runs **Setup.bat** as needed. Keep the server console open. Stop with Ctrl+C in that console. The next launch pauses unfinished refresh work for an explicit resume.

## Chrome setup

1. Visit chrome://extensions in Chrome, enable Developer mode, choose **Load unpacked** and select the **extension** directory. Pin the extension. Open its Details and enable **Allow in Incognito** yourself for discovery.
2. In Library → Settings, copy the pairing token into the extension popup and select **Pair**. Save from a YouTube watch page using **Save video** or **Ctrl+Shift+Y**. Check chrome://extensions/shortcuts if Chrome did not assign it.
3. For discovery, watch a seed in Incognito, return to YouTube Home and select **Start with visible videos**. Scroll or refresh manually, then choose **Collect visible** for each further round. The extension reads visible cards in the tab you authorize on each action. No automated scrolling, refresh, related-page traversal, cookies or browsing history. The app persists Incognito captures and discovery records on disk.

## Delivered

- **serve.py**, **domain.py**, **store.py**, **extract.py** implement loopback serving, token pairing, validated capture, SQLite migrations, job persistence, metadata extraction, thumbnail caching and rotating backups. Production dependencies are pinned in **requirements.txt** and the full test environment in **requirements.lock**.
- **frontend/** contains React/TypeScript source and npm lockfile. **frontend/dist/** is ready to serve. Library supports paste and bulk capture, duplicate suppression, pending/error/retry, compact paged browsing, combined filters and sorting, detail history, notes, used status, random outlier, archive/restore, discovery markers and rejection. Random chooses from filtered results above 1×. Rising is the views/day change between the latest two known observations. Stale starts at 24 hours.
- **extension/** is the unpacked MV3 extension. **extension_tests/**, **test_backend.py**, **frontend/test_*.py** and **check_launch.py** contain verification. See **TEST_REPORT.md** for the 68 passing tests, performance and separate launcher checks.
- **data/library.db**, **data/thumbs/** and **data/backups/** are created locally. Keep the database and backups private because they include your pairing token. Restore and extractor update instructions are in **README.md**. No production seed data is included.

## How to interpret scores

Raw multiplier divides current views by the median of the newest eligible uploads in the channel Videos listing, excluding the candidate and duplicates. The extractor examines up to 40 entries to find up to 20 eligible samples. It stores mean, median, sample count and peak separately. Shorts, upcoming/live or previous streams and unavailable items are excluded on available evidence. Format evidence includes the Videos listing, explicit metadata or landscape formats for a non-live video. Duration alone cannot establish eligibility. A zero or missing median or candidate view count gives no multiplier. A small sample is low confidence. Channel changes, different upload ages, public view-count rounding and cached listings can skew the result.

Smart score uses the nearest locally recorded view count per eligible same-channel peer at a comparable publication age, within 10% or one day, whichever is larger. It divides current views by the median of up to the configured sample count, requiring the configured minimum. A dash means unavailable. No pre-collection history is inferred. Raw alone controls automatic saving.

Discovery starts at 2×, 20,000 views, 90 days, five valid samples, six rounds, 100 candidates and 25 detailed jobs. Settings are frozen per session. Visible English ages/views are approximate shortlist hints. Unrecognized hints can go to extraction. Unknown final eligibility cannot auto-save. Rejected IDs stay excluded from discovery. Manual capture bypasses these gates.

## Queue and recovery

One persistent worker handles capture, discovery and explicit refresh. Three consecutive captures allow a waiting non-capture job a turn. Channel results are reused for 24 hours by default. Jobs start at least 15 seconds apart by default. Refresh batches of 20 or more target at least roughly 20 minutes when the configured pace allows. Smaller jobs can finish sooner and 1,000 jobs at default spacing alone take over four hours. An extraction can involve multiple requests. ETA is approximate and excludes network delays, retries and intervening jobs.

Refresh all omits archived entries. The 24-hour skip can be overridden. Pause affects the shared queue. Cancel discards outstanding refresh work. An in-flight network call can finish before the worker is free. No scheduled video refresh runs. New captures and already submitted discovery jobs can process automatically. Active collection pauses on server restart. Finished collection can still have pending analyses. Resume from the extension to bind a replacement tab.

Metadata subprocesses have a 55-second timeout per call. Transient errors default to two retries after 60 and 120 seconds. Three consecutive final failures pause processing. Recognized access restrictions pause immediately without automatic retry. Resolve the cause before resuming and retry failed videos explicitly. Errors preserve the last successful record and history.

## Scope and verification limits

Windows local web delivery with a batch launcher was chosen. No native package, global desktop shortcut or startup changes. Discovery uses the user-assisted fallback. Chrome installation, Incognito permission, pairing and seed selection are manual. The physical shortcut, default browser launch, real Chrome permission prompts, live YouTube pages and public yt-dlp extraction were not exercised. Site changes, access restrictions or missing public fields may prevent extraction or qualification. No unresolved local build or test blocker remains.

