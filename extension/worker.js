import {api, capture} from "./api.mjs";
import {controller, scanner} from "./discovery.mjs";

const getToken = async () => (await chrome.storage.local.get("token")).token;
const discovery = controller(chrome, async body => api(await getToken(), "discovery", body));

// Serialize operations across popups, tab close events and session recovery.
let tail = Promise.resolve();
function serialize(task) {
  const result = tail.then(task);
  tail = result.catch(() => {});
  return result;
}
const scans = scanner(chrome, discovery, serialize);

async function handle({action, token, tabId, sessionId}) {
  if (action === "pair") {
    await api(token, "discovery");
    await chrome.storage.local.set({token});
  } else if (action === "save") {
    return await capture(await getToken(), await chrome.tabs.get(tabId));
  } else if (["start","collect","pause","resume","stop"].includes(action)) {
    const session = await discovery.run(action, tabId, sessionId);
    // Start and Resume hand over to auto-scan, which keeps scrolling after the popup closes.
    if (["start","resume"].includes(action) && session?.status === "active") void scans.scan(tabId, session.id);
  } else if (action === "scan") {
    const {session, bound} = await discovery.state(tabId);
    if (!bound || session?.status !== "active" || session.id !== sessionId) throw Error("Session changed. Reconnect to see its current state.");
    void scans.scan(tabId, session.id);
  } else if (action !== "state") {
    throw Error("Unknown action.");
  }
  return {...await discovery.state(tabId), scanning:scans.scanning(tabId), scanError:scans.error(tabId)};
}

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (sender.id !== chrome.runtime.id || sender.url !== chrome.runtime.getURL("popup.html")) return;
  // Auto-scan is started after the serialized step returns, so it never blocks the queue it uses.
  serialize(() => handle(message)).then(data => reply({data}), e => reply({error:e.message}));
  return true;
});

chrome.tabs.onRemoved.addListener(tabId => {
  void serialize(() => discovery.closed(tabId));
});

chrome.commands.onCommand.addListener(async (command, tab) => {
  if (command !== "save-video" || tab?.id == null) return;
  let text, title;
  try {
    title = await capture(await getToken(), tab);
    text = title.startsWith("Saved") ? "OK" : "DUP";
  } catch (e) {
    text = "!";
    title = e.message;
  }
  const tabId = tab.id;
  await Promise.all([
    chrome.action.setBadgeBackgroundColor({tabId, color:text === "!" ? "#a22d28" : "#225a49"}),
    chrome.action.setBadgeText({tabId, text}),
    chrome.action.setTitle({tabId, title})
  ]).catch(() => {}); // Tab may have closed.
});
