import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {controller, collectVisible} from "../extension/discovery.mjs";

test("unpacked MV3 package has no persistent page access or unrelated permissions", async () => {
  const manifest = JSON.parse(await readFile(new URL("../extension/manifest.json", import.meta.url)));
  assert.equal(manifest.manifest_version, 3);
  assert.deepEqual(manifest.permissions.sort(), ["activeTab","scripting","storage"]);
  assert.deepEqual(manifest.host_permissions, ["http://127.0.0.1/*"]);
  assert.ok(!manifest.content_scripts && !manifest.web_accessible_resources);
  assert.equal(manifest.background.type, "module");
  assert.ok(manifest.commands["save-video"]);
});

function fixture() {
  const calls = [], scripts = [];
  const state = {
    tab:{active:true,incognito:true,url:"https://www.youtube.com/"},
    cards:[{id:"AbCdEfghI_0", views:40000, days:20}],
    settings:{candidates:19,rounds:2},
    online:true
  };
  const storage = {};
  const chrome = {
    storage:{session:{
      get:async key => ({[key]:storage[key]}),
      set:async record => Object.assign(storage,record),
      remove:async key => delete storage[key]
    }},
    tabs:{get:async id => ({...state.tab,id})},
    scripting:{executeScript:async spec => {
      scripts.push(spec);
      return [{result:state.cards}];
    }}
  };
  async function request(body) {
    if (!state.online) throw Error("disconnected");
    let s = state.session;
    if (!body) return structuredClone({sessions:s ? [s] : [], settings:state.settings,queue:{}});
    calls.push(body);
    if (body.action === "start") s = state.session = {status:"active",id:"abc",rounds:0};
    else {
      assert.equal(body.id, s.id);
      switch (body.action) {
        case "pause": s.status = "paused"; break;
        case "resume": s.status = "active"; break;
        case "stop": s.status = "stopped"; break;
        case "collect":
          assert.equal(body.round, s.rounds + 1);
          s.rounds++;
          if (s.rounds === state.settings.rounds) s.status = "complete";
          break;
        default: throw Error("Unknown action");
      }
    }
    return structuredClone(s);
  }
  return {newWorker:() => controller(chrome,request), calls,scripts,state,storage};
}

test("only active Incognito homepage, no empty rounds, no session started for denied access", async () => {
  const {newWorker, calls,scripts,state} = fixture();
  const worker = newWorker();
  for (const patch of [{active:false},{incognito:false},{url:"https://www.youtube.com/watch?v=AbCdEfghI_0"}]) {
    const initial = state.tab;
    state.tab = {...initial,...patch};
    await assert.rejects(worker.run("start",1), /homepage/);
    state.tab = initial;
  }
  assert.equal(scripts.length,0);
  state.cards = [];
  await assert.rejects(worker.run("start",1), /No visible/);
  assert.equal(calls.length,0);
});

test("one bounded injection per explicit round, service worker recreation retains binding", async () => {
  const {newWorker, calls,scripts,state} = fixture();
  const worker = newWorker();
  const {id} = await worker.run("start",42);
  assert.deepEqual(calls,[{action:"start"},{action:"collect",id,round:1,items:state.cards}]);
  assert.deepEqual(scripts,[{target:{tabId:42},func:collectVisible,args:[19]}]);
  const revived = newWorker();
  assert.equal((await revived.state(42)).bound,true);
  assert.equal((await revived.state(43)).bound,false);
  await assert.rejects(revived.run("collect",43,id), /resume/);
  await assert.rejects(revived.run("collect",42,"stale"), /Session changed/);
  const final = await revived.run("collect",42,id);
  assert.equal(final.status,"complete");
  await assert.rejects(revived.run("collect",42,id), /Session changed/);
  assert.equal(scripts.length,2);
});

test("pause, switch tabs, resume, stop and no further reads", async () => {
  const {newWorker, scripts} = fixture();
  const worker = newWorker();
  const {id} = await worker.run("start",1);
  assert.equal((await worker.run("pause",1,id)).status,"paused");
  await assert.rejects(worker.run("collect",1,id), /resume/);
  assert.equal((await worker.run("resume",2,id)).status,"active");
  assert.equal((await worker.state(2)).bound,true);
  assert.equal((await worker.run("stop",2,id)).status,"stopped");
  await assert.rejects(worker.run("resume",2,id), /Session changed/);
  assert.equal(scripts.length,1);
});

test("tab closure pauses linked session only, reconnect reconciles disconnects", async () => {
  const {newWorker,state,calls,scripts} = fixture();
  const worker = newWorker();
  const {id} = await worker.run("start",1);
  await worker.closed(2);
  assert.equal(calls.length,2);
  state.online = false;
  await assert.rejects(worker.run("collect",1,id), /disconnected/);
  await worker.closed(1);
  assert.equal(scripts.length,1);
  state.online = true;
  assert.equal((await newWorker().state(2)).session.status,"paused");
  await worker.run("resume",2,id);
  await worker.closed(2);
  assert.equal(state.session.status,"paused");
});

test("lost browser session binding does not silently resume", async () => {
  const {newWorker,storage,scripts} = fixture();
  await newWorker().run("start",1);
  delete storage.binding;
  const status = await newWorker().state(1);
  assert.equal(status.session.status,"paused");
  assert.equal(status.bound,false);
  assert.equal(scripts.length,1);
});

test("stop outstanding analyses after collecting the final round", async () => {
  const {newWorker, state, scripts} = fixture();
  state.settings.rounds = 1;
  const worker = newWorker();
  const {id} = await worker.run("start",1);
  Object.assign(state.session, {encountered:1,shortlisted:1,analysed:0,saved:0,skipped:0,failed:0});
  assert.equal(state.session.status,"complete");
  await assert.rejects(worker.run("collect",1,id), /Session changed/);
  assert.equal((await worker.run("stop",1,id)).status,"stopped");
  assert.equal(scripts.length,1);
});
