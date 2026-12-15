import test from "node:test";
import assert from "node:assert/strict";
import {capture, watch, home} from "../extension/api.mjs";

const id = "Ab-Cdef_012";
const url = "https://www.youtube.com/watch?v=" + id;
const tab = {url: url + "&ab_channel=untrusted&t=13", active: true};

test("only canonical video URLs are submitted", async t => {
  const network = t.mock.method(globalThis, "fetch", async (path, init) => {
    assert.equal(path, "http://127.0.0.1:8765/api/capture");
    assert.equal(init.method, "POST");
    assert.deepEqual(JSON.parse(init.body), {urls: [url], source: "extension"});
    assert.equal(init.headers.Authorization, "Bearer fixture");
    assert.equal(init.credentials, "omit");
    assert.equal(init.redirect, "error");
    return Response.json({added: 1});
  });
  assert.equal(await capture("fixture", tab), "Saved to library");
  assert.equal(watch("https://youtu.be/" + id + "?si=discard"), url);
  assert.equal(watch("https://m.youtube.com/watch?v=" + id), url);
  for (const bad of ["https://youtube.com.foo/watch?v=" + id, url + "&v=2",
      "https://evil@youtube.com/watch?v=" + id, "http://youtu.be/" + id + "a",
      "ftp://youtu.be/" + id, "https://youtube.com/shorts/" + id, "https://www.youtube.com/", undefined]) {
    assert.equal(watch(bad), null);
  }
  await assert.rejects(capture("fixture", {...tab, active:false}), /watch page/);
  await assert.rejects(capture(null, tab), /pairing token/);
  assert.equal(network.mock.callCount(), 1);
});

test("capture reports duplicate, auth, disconnect and malformed responses", async t => {
  const fetchMock = t.mock.method(globalThis, "fetch", async () => Response.json({duplicates: 1}));
  assert.equal(await capture("fixture", tab), "Already in library");
  fetchMock.mock.mockImplementation(async () => Response.json({}, {status:401}));
  await assert.rejects(capture("fixture", tab), /Pair again/);
  fetchMock.mock.mockImplementation(async () => { throw Error("offline"); });
  await assert.rejects(capture("fixture", tab), /disconnected/);
  fetchMock.mock.mockImplementation(async () => new Response(""));
  await assert.rejects(capture("fixture", tab), /Unexpected response/);
});

test("strict homepage checks", () => {
  assert.equal(home("https://www.youtube.com/?app=desktop"), true);
  for (const bad of [url, "https://www.youtube.com/feed", "https://youtube.com.test/", null]) {
    assert.equal(home(bad), false);
  }
});
