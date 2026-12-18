const test = require("node:test");
const vm = require("node:vm");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const engine = require("../lyrics-engine.js");
const html = fs.readFileSync("index.html", "utf8");
const app = fs.readFileSync("app.js", "utf8");
const css = fs.readFileSync("style.css", "utf8");
const sw = fs.readFileSync("sw.js", "utf8");

function track(duration=180,count=31){
 const lines=[];
 for(let i=0;i<count;i++) lines.push({time:i*(duration*.9/(count-1)),text:"Lyric line "+i,words:[]});
 return lines;
}
test("one and two timestamp fragments are never complete",()=>{
 for(const count of [1,2]) assert.notEqual(engine.assessCoverage(track(180,count),180).status,"COMPLETO");
});
test("three lines are judged by duration coverage, not count alone",()=>{
 assert.equal(engine.assessCoverage(track(180,3),180).status,"PARZIALE");
});
test("many lines concentrated at the beginning are partial",()=>{
 const rows=Array.from({length:40},(_,i)=>({time:i*1.2,text:"line "+i}));
 assert.equal(engine.assessCoverage(rows,240).status,"PARZIALE");
});
test("complete long track spans the full song and is accepted",()=>{
 const rows=track(240,49),result=engine.assessCoverage(rows,240);
 assert.equal(result.status,"COMPLETO");assert.equal(result.lineCount,49);
 assert.ok(result.first<=36);assert.ok(result.last>=187.2);assert.ok(result.coverage>=.72);
});
test("without actual duration coverage remains provisional",()=>{
 assert.equal(engine.assessCoverage(track(),0).status,"PROVVISORIO");
});
test("invalid timestamp or empty text is rejected",()=>{
 assert.equal(engine.assessCoverage([{time:NaN,text:"x"}],60).status,"NON_VALIDO");
 assert.equal(engine.assessCoverage([{time:0,text:" "},{time:20,text:"x"}],60).status,"NON_VALIDO");
});
test("LRC multiple timestamps are preserved and chronologically ordered",()=>{
 const parsed=engine.parse("[00:20.00][00:40.00]second\n[00:00.00]first\n[01:00.00]last");
 assert.deepEqual(parsed.lines.map(x=>x.time),[0,20,40,60]);
});
test("stage advances through first, middle and last line using music time",()=>{
 const doc={lines:track(240,49),mode:"line"};
 for(const i of [0,1,2,24,47,48]){
  const state=engine.activeState(doc,doc.lines[i].time);
  assert.equal(state.lineIndex,i);
  const next=doc.lines.findIndex((line,j)=>j>state.lineIndex&&line.time>doc.lines[i].time);
  assert.equal(next,i===48?-1:i+1);
 }
});
test("pause/resume derives lyric state from unchanged music position",()=>{
 const doc={lines:track(240,49),mode:"line"},pausedAt=doc.lines[24].time;
 const paused=engine.activeState(doc,pausedAt);
 const resumed=engine.activeState(doc,pausedAt);
 assert.equal(resumed.lineIndex,paused.lineIndex);
 assert.match(app,/currentMusicTime\(\)/);
});
test("source selection rejects incomplete results and continues to LRCLIB",()=>{
 assert.match(app,/assessCoverage\(parsedCandidate\.lines, targetDuration\)/);
 assert.match(app,/if \(chosen && chosenProvider === provider\.name\) break/);
 assert.ok(app.indexOf('name: "Karalyr"')<app.indexOf('name: "LRCLIB"'));
});
test("no arbitrary two-line acceptance remains",()=>{
 assert.doesNotMatch(app,/parsed\.lines\.length < 2/);
 assert.match(app,/verifiedCoverage\.status !== "COMPLETO"/);
});
test("recording, audio, camera, segmentation and export paths are untouched and present",()=>{
 for(const token of ["new MediaRecorder","captureStream(30)","SelfieSegmentation","navigator.share","currentMusicTime()","createMediaElementSource"]) assert.ok(app.includes(token),token);
});
test("mobile stage layout remains intact",()=>{
 assert.match(css,/#stageLyrics\{[^}]*top:20%/);assert.match(css,/stage-lyric-upcoming/);
 assert.equal((html.match(/id="stageLyrics"/g)||[]).length,1);
});

test("service worker uses same-origin network-first cache and explicit offline fallback",()=>{
 assert.match(sw,/url\.origin !== self\.location\.origin\) return/);
 assert.match(sw,/request\.headers\.has\("range"\)/);
 assert.match(sw,/const CACHE_NAME = "green-karaoke-132"/);
 assert.match(sw,/await fetch\(request\)/);
 assert.match(sw,/status: 503/);
});

test("lyrics search button invokes internal timed lookup, not Google navigation",()=>{
 const start=app.indexOf('click("searchLyrics"');
 const end=app.indexOf('function extractYouTubeId',start);
 const handler=app.slice(start,end);
 assert.match(handler,/currentMusicDuration\(\) > 0/);
 assert.match(handler,/await autoLoadSyncedLyrics\(\)/);
 assert.doesNotMatch(handler,/google\.com\/search/);
});

test("service worker does not intercept cross-origin requests",()=>{
 const listeners={};
 const fakeSelf={location:{origin:"https://example.test"},addEventListener:(name,fn)=>listeners[name]=fn};
 vm.runInNewContext(sw,{self:fakeSelf,URL,Response,caches:{},fetch});
 let handled=false;
 listeners.fetch({request:{method:"GET",url:"https://lrclib.net/api/search?q=test",headers:new Headers()},respondWith(){handled=true;}});
 assert.equal(handled,false);
});

test("service worker returns a resolved 503 instead of rejecting respondWith on offline cache miss",async()=>{
 const listeners={};
 const store=new Map();
 const cache={
  addAll:async()=>{},
  match:async key=>store.get(typeof key==="string"?key:key.url),
  put:async(key,value)=>store.set(typeof key==="string"?key:key.url,value)
 };
 const fakeCaches={open:async()=>cache,keys:async()=>[],delete:async()=>true};
 const fakeSelf={location:{origin:"https://example.test"},clients:{claim:async()=>{}},skipWaiting:async()=>{},addEventListener:(name,fn)=>listeners[name]=fn};
 vm.runInNewContext(sw,{self:fakeSelf,URL,Response,Headers,caches:fakeCaches,fetch:async()=>{throw new TypeError("Load failed");}});
 let responsePromise;
 listeners.fetch({request:{method:"GET",url:"https://example.test/missing.js",mode:"cors",headers:new Headers()},respondWith:p=>responsePromise=p});
 const response=await responsePromise;
 assert.equal(response.status,503);
 assert.match(await response.text(),/Risorsa non disponibile/);
});

test("service worker prefers network and falls back to cached app shell offline",async()=>{
 const listeners={},store=new Map();
 const shell=new Response("<html>cached</html>",{status:200});
 store.set("./index.html",shell);
 const cache={match:async key=>store.get(typeof key==="string"?key:key.url),put:async(key,value)=>store.set(typeof key==="string"?key:key.url,value)};
 const fakeCaches={open:async()=>cache};
 const fakeSelf={location:{origin:"https://example.test"},addEventListener:(name,fn)=>listeners[name]=fn};
 vm.runInNewContext(sw,{self:fakeSelf,URL,Response,Headers,caches:fakeCaches,fetch:async()=>{throw new TypeError("offline");}});
 let responsePromise;
 listeners.fetch({request:{method:"GET",url:"https://example.test/",mode:"navigate",headers:new Headers()},respondWith:p=>responsePromise=p});
 const response=await responsePromise;
 assert.equal(response.status,200);
 assert.match(await response.text(),/cached/);
});
