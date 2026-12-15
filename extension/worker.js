import {api, capture} from "./api.mjs";
import {controller} from "./discovery.mjs";

const getToken = async () => (await chrome.storage.local.get("token")).token;
const discovery = controller(chrome, async body => api(await getToken(), "discovery", body));

// Serialize operations across popups, tab close events and session recovery.
let tail = Promise.resolve();
function serialize(task) {
  const result = tail.then(task);
  tail = result.catch(() => {});
  return result;
}

async function handle({action, token, tabId, sessionId}) {
  if (action === "pair") {
    await api(token, "discovery");
    await chrome.storage.local.set({token});
  } else if (action === "save") {
    return await capture(await getToken(), await chrome.tabs.get(tabId));
  } else if (["start","collect","pause","resume","stop"].includes(action)) {
    await discovery.run(action, tabId, sessionId);
  } else if (action !== "state") {
    throw Error("Unknown action.");
  }
  return await discovery.state(tabId);
}

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (sender.id !== chrome.runtime.id || sender.url !== chrome.runtime.getURL("popup.html")) return;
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
