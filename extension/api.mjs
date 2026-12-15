const origin = "http://127.0.0.1:8765";
const hosts = new Set(["www.youtube.com", "youtube.com", "m.youtube.com"]);

function youtubeURL(raw) {
  let url;
  try { url = new URL(raw); } catch { return null; }
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password || url.port) return null;
  return url;
}

export function watch(raw) {
  const url = youtubeURL(raw);
  if (!url) return null;
  const id = url.hostname === "youtu.be"
    ? url.pathname.slice(1)
    : hosts.has(url.hostname) && url.pathname === "/watch" && url.searchParams.getAll("v").length === 1
      ? url.searchParams.get("v") : "";
  return /^[\w-]{11}$/.test(id) ? "https://www.youtube.com/watch?v=" + id : null;
}

export function home(raw) {
  const url = youtubeURL(raw);
  return !!url && hosts.has(url.hostname) && url.pathname === "/" && url.protocol === "https:";
}

export async function api(token, path, body) {
  if (!token) throw Error("Enter your pairing token from Library settings.");
  let result;
  try {
    result = await fetch(origin + "/api/" + path, {
      method: body ? "POST" : "GET",
      credentials: "omit",
      redirect: "error",
      cache: "no-store",
      headers: {
        Authorization: "Bearer " + token,
        ...(body ? {"Content-Type": "application/json"} : {})
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(6000)
    });
  } catch {
    throw Error("Library disconnected. Start Outlier Library, then reconnect.");
  }
  if ([401, 403].includes(result.status)) throw Error("Pair again using the token in Library settings.");
  const data = await result.json().catch(() => null);
  if (!result.ok || !data) {
    throw Error(typeof data?.detail === "string" ? data.detail : "Unexpected response from library.");
  }
  return data;
}

export async function capture(token, tab) {
  const url = watch(tab?.url);
  if (!tab?.active || !url) throw Error("Open a YouTube watch page first.");
  const result = await api(token, "capture", {urls: [url], source: "extension"});
  if (result.added === 1) return "Saved to library";
  if (result.duplicates === 1) return "Already in library";
  throw Error("Could not add this URL. Check the video in your library.");
}
