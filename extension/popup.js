import {watch, home} from "./api.mjs";
import {pendingAnalysis} from "./discovery.mjs";

const el = id => document.getElementById(id);
const [tab] = await chrome.tabs.query({active:true, currentWindow:true});
const tabId = tab?.id;
const canCollect = tab?.incognito && home(tab.url);
const canSave = !!watch(tab?.url);
if (tabId != null) {
  await chrome.action.setBadgeText({tabId, text:""});
  await chrome.action.setTitle({tabId, title:"Outlier Library"});
}
const command = (await chrome.commands.getAll()).find(c => c.name === "save-video");
el("shortcut").textContent = command?.shortcut || "";
let busy = false;
let current = null;

function feedback(text, error = false) {
  el("feedback").textContent = text;
  el("feedback").classList.toggle("error", error);
}

function render() {
  const {session,settings,history,queue,bound,scanning,scanError} = current || {};
  el("connection").textContent = current ? "Connected" : "Disconnected";
  el("connection").classList.toggle("online", !!current);
  el("state").hidden = !!current;
  el("save").disabled = !current || !canSave;
  el("save").title = canSave ? "Save this video" : "Open a YouTube watch page first";
  const active = session?.status === "active";
  const paused = session?.status === "paused";
  const open = active || paused;
  el("instructions").textContent = !canCollect
    ? "Open YouTube Home in Incognito after watching a seed video."
    : paused ? "Resume to keep scanning in this tab."
    : active ? bound ? scanning ? "Scanning: scrolling YouTube for you. Keep this tab open and in front; you can close this popup."
      : "Auto-scan is not running in this tab. Continue to keep scrolling."
    : "Another tab owns this session. Pause to switch tabs."
    : "Auto-scan keeps scrolling YouTube Home until no new videos load (up to " + (settings?.rounds ?? 20)
      + " rounds). Found outliers wait in the app's Discovery tab for you to review.";
  if (scanError) feedback(scanError, true);
  el("start").hidden = open;
  el("scan").hidden = !active || !bound || !!scanning;
  el("resume").hidden = !paused;
  for (const name of ["start","scan","resume"]) el(name).disabled = !current || !canCollect;
  el("pause").hidden = !active;
  el("stop").hidden = !open && !pendingAnalysis(session);
  el("stop").textContent = pendingAnalysis(session) ? "Stop analysis" : "Stop";
  el("queue").textContent = queue?.paused ? "Extraction paused. Check the library queue." : "";
  el("progress").textContent = session
    ? "Rounds " + session.rounds + (open ? " / " + settings.rounds : "") + " · "
      + (scanning ? "scanning" : pendingAnalysis(session) ? "analysing" : session.status) : "";
  el("counts").replaceChildren();
  if (session) {
    for (const [field, key] of [["Seen","encountered"],["Checking","shortlisted"],["Analysed","analysed"],
        ["Found","saved"],["Skipped","skipped"],["Failed","failed"]]) {
      const cell = document.createElement("div");
      const label = document.createElement("dt");
      label.textContent = field;
      const value = document.createElement("dd");
      value.textContent = session[key];
      cell.append(label, value);
      el("counts").append(cell);
    }
  }
  el("history").hidden = !history?.length;
  el("sessions").replaceChildren(...(history || []).map(s => {
    const line = document.createElement("li");
    line.textContent = new Date(s.started * 1000).toLocaleString() + " · " + s.status + " · " + s.saved + " found";
    return line;
  }));
}

async function send(action, poll = false) {
  if (busy) return;
  busy = true;
  if (!poll) feedback("");
  try {
    const response = await chrome.runtime.sendMessage({
      action, tabId, sessionId:current?.session?.id,
      token: action === "pair" ? el("token").value.trim() : undefined
    });
    if (response.error) {
      if (action === "state" || action === "pair" || /disconnected|Pair again/.test(response.error)) current = null;
      if (!current && !/disconnected/.test(response.error)) el("pairing").open = true;
      feedback(response.error, true);
    } else if (action === "save") {
      feedback(response.data);
    } else {
      current = response.data;
      if (action === "pair") {
        el("token").value = "";
        el("pairing").open = false;
        feedback("Paired with local library.");
      }
    }
  } catch {
    current = null;
    feedback("Extension unavailable. Reopen the popup.", true);
  } finally {
    render();
    busy = false;
  }
}
for (const name of ["save","state","start","scan","pause","resume","stop"]) {
  el(name).addEventListener("click", () => send(name));
}
document.querySelector("form").addEventListener("submit", event => {
  event.preventDefault();
  send("pair");
});
await send("state");
setInterval(() => { if (current) send("state", true); }, 4000);
