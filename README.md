# Outlier Library

**Click Outlier Library on your taskbar.** The server starts with no console window and [your library](http://127.0.0.1:8765/) opens in your browser. Click **Close server** at the top right of the page to stop it. Clicking the taskbar button while it runs just reopens the page. Closing the browser tab alone leaves the server running.

One-time setup: double-click **Create Shortcut.bat**. It adds Outlier Library to this folder and your Start menu. Open Start, type Outlier, right-click it and choose **Pin to taskbar**. Run it again if you move this folder.

If the app cannot start, a popup explains why. Each session's server output goes to data\server.log. **Start.bat** still works and shows a console, which helps with troubleshooting; stop that one with Ctrl+C.

On another Windows computer, extract the entire folder first. Use Python 3.11 on PATH or the py launcher. Create Shortcut.bat and Start.bat run Setup.bat if needed. Setup needs internet for pinned packages and installs into this folder's .venv. The production frontend is included. No Node installation is needed to run it.

## Save and review

Paste one or more YouTube watch or youtu.be links and press Enter. Open a card for history, notes, used status, archive and individual refresh. Library offers selected and all-active refresh. By default the app skips successful updates from the past 24 hours. Pending entries appear before network processing. Retry failed videos after checking the cause. If the queue pauses, resolve the issue before resuming. There is no automatic refresh of saved videos.

## Share an idea

Open the idea and click **Copy to send**, then press Ctrl+V in a WhatsApp Web (or any chat) conversation and send it as a document. On the other computer, click the file in the chat so it downloads; Outlier shows **New idea received** at the top and imports it in one click. **Save as .idea** and **Import .idea file** do the same by hand. Outliers on their own can be sent as a short code from **Export** in the header.

## Chrome

1. Open chrome://extensions, enable Developer mode, select **Load unpacked** and choose the **extension** folder beside Start.bat. Pin Outlier Library. For discovery, open its Details and enable **Allow in Incognito**.
2. Copy the pairing token from the app’s Settings. Paste it into the extension popup and select **Pair**. Keep this token private.
3. On a YouTube watch page, click **Save video** or press **Ctrl+Shift+Y**. If unavailable, assign it at chrome://extensions/shortcuts.
4. For discovery, watch your seed in Incognito, return to YouTube Home, then open the popup and choose **Start auto-scan**. It keeps scrolling to the end of the feed so YouTube loads more, collecting every video it loads, until no new videos appear for three rounds or the Rounds/Candidates limits in Settings are reached; keep the tab open and in front (the popup can close). Pause, resume or stop as needed.
5. Outliers it finds wait in the app's **Discovery** tab (the number beside the tab) under **Review found outliers**. Choose **Add** to put one in your Library, or **Dismiss** so discovery never offers it again; **Select all** works for both. Incognito saves and session records persist locally.

## Maintenance

- Data lives in data\library.db. Startup and daily backups keep seven copies in data\backups. To restore, stop the app, rename the entire data folder to a spare name, create a new data folder and copy one backup into it as library.db. Copy the spare thumbs folder too if desired. Start and verify before discarding anything. Re-pair if the token changed.
- To update yt-dlp, stop the server. Pin the desired tested version in both requirements.txt and requirements.lock, run Setup.bat, then run the checks in [TEST_REPORT.md](TEST_REPORT.md). Revert both pins and run Setup again to roll back.
- To rebuild the frontend use Node 22, then run `npm.cmd ci` and `npm.cmd run build` in frontend. See [FINAL_REPORT.md](FINAL_REPORT.md) for scoring, limits and recovery.
