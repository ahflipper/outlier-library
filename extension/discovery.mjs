import {home} from "./api.mjs";

// Completing collection still leaves any shortlisted videos being analysed.
export const pendingAnalysis = session =>
  session?.status === "complete" && session.encountered > session.saved + session.skipped + session.failed;

// Serialized by executeScript; must be completely self-contained.
// Do not inspect page internals, cookies or off-screen metadata.
export function collectVisible(limit) {
  if (!["www.youtube.com","youtube.com","m.youtube.com"].includes(location.hostname)
      || location.protocol !== "https:" || location.port || location.pathname !== "/") return null;
  const picks = new Map();
  const cardSelector = "ytd-rich-item-renderer,ytd-video-renderer,yt-lockup-view-model,ytm-video-with-context-renderer";
  function visible(el) {
    if (el.checkVisibility && !el.checkVisibility({opacityProperty:true, visibilityProperty:true})) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth;
  }
  for (const a of document.querySelectorAll("a[href]")) {
    if (picks.size >= limit) break;
    if (!a.getAttribute("href").includes("/watch?")) continue;
    const card = a.closest(cardSelector);
    if (!card || !visible(a)) continue;
    if (a.closest("ytd-reel-shelf-renderer,ytm-shorts-lockup-view-model,ytd-ad-slot-renderer")
      || card.querySelector('a[href*="/shorts/"],[overlay-style="SHORTS"],[overlay-style="LIVE"],[overlay-style="UPCOMING"],.badge-style-type-live-now')) continue;
    let url;
    try { url = new URL(a.href); } catch { continue; }
    if (url.origin !== location.origin || url.pathname !== "/watch" || url.username || url.password
      || url.searchParams.has("list") || url.searchParams.getAll("v").length !== 1) continue;
    const id = url.searchParams.get("v");
    if (!/^[\w-]{11}$/.test(id) || picks.has(id)) continue;
    let views = null, days = null, blocked = false;
    for (const span of card.querySelectorAll("#metadata-line span,.yt-content-metadata-view-model__metadata-text,.inline-metadata-item")) {
      if (!visible(span)) continue;
      const label = span.innerText.trim();
      if (/\b(watching|live|scheduled|streamed|upcoming)\b/i.test(label)) blocked = true;
      const count = label.match(/^([\d,]+(?:\.\d+)?)\s*([KMB]?)\s+views?$/i);
      if (count) {
        const n = Number(count[1].replaceAll(",", "")) * ({"":1,K:1e3,M:1e6,B:1e9})[count[2].toUpperCase()];
        if (Number.isFinite(n) && n <= 1e12) views = Math.round(n);
      }
      const age = label.match(/^(\d+)\s+(second|minute|hour|day|week|month|year)s? ago$/i);
      if (age) {
        const n = Number(age[1]) * ({second:0,minute:0,hour:0,day:1,week:7,month:28,year:365})[age[2].toLowerCase()];
        if (Number.isFinite(n) && n <= 36500) days = n;
      }
    }
    if (!blocked) picks.set(id, {id, views, days});
  }
  return [...picks.values()];
}

export function controller(chrome, request) {
  const storage = chrome.storage.session;
  const binding = async () => (await storage.get("binding")).binding;
  async function state(tabId) {
    const {sessions, settings, queue} = await request();
    const open = sessions.find(s => ["active","paused"].includes(s.status));
    const link = await binding();
    const bound = !!open && link?.id === open.id && link.tabId === tabId;
    // A lost binding indicates a closed tab, browser restart or extension reload.
    if (open?.status === "active" && link?.id !== open.id) {
      Object.assign(open, await request({action:"pause", id:open.id}));
    }
    return {session:open || sessions[0], history:sessions.slice(0,5), settings, queue, bound};
  }
  async function closed(tabId) {
    const link = await binding();
    if (link?.tabId !== tabId) return;
    await storage.remove("binding");
    // On disconnect the next state call reconciles the unbound session.
    await request({action:"pause", id:link.id}).catch(() => {});
  }

  async function run(action, tabId, sessionId) {
    const {session, bound, settings} = await state(tabId);
    const open = session && ["active","paused"].includes(session.status);
    const allowStop = action === "stop" && pendingAnalysis(session);
    if (action === "start" ? open : !(open || allowStop) || session.id !== sessionId)
      throw Error("Session changed. Reconnect to see its current state.");
    if (["pause", "stop"].includes(action)) {
      const updated = await request({action, id:session.id});
      await storage.remove("binding");
      return updated;
    }
    if (action === "collect" && (!bound || session.status !== "active"))
      throw Error("Pause, then resume on this homepage to continue.");
    const tab = await chrome.tabs.get(tabId);
    if (!tab.active || !tab.incognito || !home(tab.url))
      throw Error("Open this extension on the YouTube homepage in Incognito.");
    if (action === "resume") {
      const updated = await request({action, id:session.id});
      await storage.set({binding:{id:updated.id, tabId}});
      return updated;
    }
    let items;
    try {
      [{result:items}] = await chrome.scripting.executeScript({
        target:{tabId}, func:collectVisible, args:[Math.min(settings.candidates,500)]
      });
    } catch {
      throw Error("Reopen the extension on the YouTube homepage to grant access.");
    }
    if (!items?.length) throw Error("No visible video cards. Scroll to video recommendations and try again.");
    let current = session;
    if (action === "start") {
      current = await request({action});
      await storage.set({binding:{id:current.id, tabId}});
    }
    const updated = await request({action:"collect", id:current.id, round:current.rounds+1, items});
    if (updated.status !== "active") await storage.remove("binding");
    return updated;
  }
  return {state,run,closed};
}
