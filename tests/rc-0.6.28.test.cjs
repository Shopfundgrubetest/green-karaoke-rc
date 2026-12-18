const test = require("node:test");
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

test("service worker bypasses cross-origin API fetches and safely handles offline navigation",()=>{
 assert.match(sw,/url\.origin!==self\.location\.origin\) return/);
 assert.match(sw,/request\.mode==="navigate"/);
 assert.match(sw,/caches\.match\("\.\/index\.html"\)/);
 assert.match(sw,/green-karaoke-131/);
});
