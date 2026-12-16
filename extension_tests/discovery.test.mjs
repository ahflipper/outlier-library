import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {controller, collectVisible, scanner, scrollDown} from "../extension/discovery.mjs";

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
        case "finish": s.status = "complete"; break;
        case "collect":
          assert.equal(body.round, s.rounds + 1);
          s.rounds++;
          s.encountered = (s.encountered ?? 0) + (state.fresh ? state.fresh(s.rounds) : body.items.length);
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
  assert.deepEqual(scripts,[{target:{tabId:42},func:collectVisible,args:[1000,true]}]);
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

const serial = () => { let tail = Promise.resolve(); return task => { const r = tail.then(task); tail = r.catch(() => {}); return r; }; };

test("auto-scan scrolls, waits and collects every round until the session completes", async () => {
  const {newWorker, calls, scripts, state} = fixture();
  state.settings.rounds = 4;
  const worker = newWorker(), waits = [];
  const scans = scanner({scripting:{executeScript:spec => { scripts.push(spec); return spec.func === scrollDown ? [{result:true}] : [{result:state.cards}]; }}},
    worker, serial(), async ms => { waits.push(ms); });
  const {id} = await worker.run("start", 7);
  await scans.scan(7, id);
  assert.equal(state.session.status, "complete");
  assert.deepEqual(calls.map(c => c.round ?? c.action), ["start", 1, 2, 3, 4]);
  assert.equal(scripts.filter(s => s.func === scrollDown).length, 3);
  assert.ok(waits.length === 3 && waits.every(ms => ms >= 2500 && ms <= 3500));
  assert.equal(scans.scanning(7), false);
  assert.equal(scans.error(7), "");
});

test("auto-scan stops when paused, and pauses itself if the tab is no longer usable", async () => {
  const {newWorker, state} = fixture();
  state.settings.rounds = 9;
  const worker = newWorker();
  let rounds = 0;
  const scans = scanner({scripting:{executeScript:async () => [{result:true}]}}, worker, serial(), async () => {
    if (++rounds === 2) await worker.run("pause", 1, state.session.id);
  });
  const {id} = await worker.run("start", 1);
  await scans.scan(1, id);
  assert.equal(state.session.status, "paused");
  assert.equal(state.session.rounds, 2);  // the paused round is not collected
  assert.equal(scans.error(1), "");  // pausing yourself is not an error
  await worker.run("resume", 1, id);
  state.tab = {...state.tab, active:false};
  await scans.scan(1, id);
  assert.equal(state.session.status, "paused");
  assert.match(scans.error(1), /keep the YouTube Home tab open/);
});

test("auto-scan skips up to two empty screens, then reports the third", async () => {
  const {newWorker, state} = fixture();
  state.settings.rounds = 9;
  const worker = newWorker();
  const scans = scanner({scripting:{executeScript:async () => [{result:true}]}}, worker, serial(), async () => {});
  const {id} = await worker.run("start", 1);
  state.cards = [];
  await scans.scan(1, id);
  assert.equal(state.session.rounds, 1);
  assert.match(scans.error(1), /No visible/);
  assert.equal(state.session.status, "paused");
});

test("auto-scan finishes by itself once the feed stops loading new videos", async () => {
  const {newWorker, calls, state} = fixture();
  state.settings.rounds = 50;
  state.fresh = round => round <= 3 ? 20 : 0;  // the feed runs dry after three rounds
  const worker = newWorker();
  const scans = scanner({scripting:{executeScript:async () => [{result:1}]}}, worker, serial(), async () => {});
  const {id} = await worker.run("start", 1);
  await scans.scan(1, id);
  assert.equal(state.session.status, "complete");
  assert.equal(state.session.rounds, 6);  // three productive rounds, then three with nothing new
  assert.equal(calls.at(-1).action, "finish");
  assert.equal(scans.error(1), "");
});
