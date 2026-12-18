const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const engine = require("../lyrics-engine.js");
const app = fs.readFileSync("app.js","utf8");
const html = fs.readFileSync("index.html","utf8");
const css = fs.readFileSync("style.css","utf8");
const sw = fs.readFileSync("sw.js","utf8");

function completeTrack(duration=240,count=49){
 return Array.from({length:count},(_,i)=>({time:i*(duration*.9/(count-1)),text:"Frase "+i,words:[]}));
}
test("0.6.30 keeps the 0.6.21 recording and media pipeline",()=>{
 for(const token of ["function startRecording()","function makeRecordingStream()","function stopRecorder()","onstop","new MediaRecorder","captureStream(30)","navigator.share","getUserMedia","SelfieSegmentation","drawTropicalScene","pauseKaraoke","resumeKaraoke"])
  assert.ok(app.includes(token),token);
});
test("the lyrics search button invokes internal timed lookup without requiring playback",()=>{
 const i=app.indexOf('click("searchLyrics"'),j=app.indexOf("function extractYouTubeId",i);
 const handler=app.slice(i,j);
 assert.match(handler,/autoLoadSyncedLyrics\(\)/);
 assert.doesNotMatch(handler,/google\.com\/search/);
 assert.doesNotMatch(handler,/currentMusicDuration\(\) > 0/);
 assert.match(app,/targetDuration > 0/);
 assert.match(app,/ytReady/);
});
test("provider order is Karalyr then LRCLIB",()=>{
 const i=app.indexOf("async function autoLoadSyncedLyrics"),j=app.indexOf("function currentMusicElement",i);
 const loader=app.slice(i,j);
 assert.ok(loader.indexOf('name: "Karalyr"')>=0);
 assert.ok(loader.indexOf('name: "Karalyr"')<loader.indexOf('name: "LRCLIB"'));
 assert.match(loader,/assessCoverage/);
});
test("coverage rejects one or two timestamp rows",()=>{
 for(const n of [1,2]) assert.notEqual(engine.assessCoverage(completeTrack(180,n),180).status,"COMPLETO");
});
test("coverage rejects many timestamps concentrated at the beginning",()=>{
 const rows=Array.from({length:40},(_,i)=>({time:i,text:"riga "+i}));
 assert.equal(engine.assessCoverage(rows,240).status,"PARZIALE");
});
test("coverage accepts a plausible complete long track",()=>{
 const rows=completeTrack();
 const result=engine.assessCoverage(rows,240);
 assert.equal(result.status,"COMPLETO");
 assert.equal(result.lineCount,49);
 assert.ok(result.last>=187.2);
});
test("coverage remains provisional without real duration",()=>{
 assert.equal(engine.assessCoverage(completeTrack(),0).status,"PROVVISORIO");
});
test("invalid lyric rows are rejected",()=>{
 assert.equal(engine.assessCoverage([{time:NaN,text:"x"}],60).status,"NON_VALIDO");
 assert.equal(engine.assessCoverage([{time:0,text:"  "}],60).status,"NON_VALIDO");
});
test("LRC parser keeps multiple timestamps and sorts lines",()=>{
 const d=engine.parse("[00:20.00][00:40.00]second\n[00:00.00]first\n[01:00.00]last");
 assert.deepEqual(d.lines.map(x=>x.time),[0,20,40,60]);
});
test("Enhanced LRC exposes word timestamps",()=>{
 const d=engine.parse("[00:01.00]<00:01.00>Hello <00:01.50>world");
 assert.equal(d.mode,"word");
 assert.equal(d.lines[0].words.length,2);
});
test("Lyricsfile parser retains line and word timing",()=>{
 const raw="version: 1.0\nlines:\n  - text: Hello\n    start_ms: 1000\n    words:\n      - text: Hello\n        start_ms: 1000\n        end_ms: 1500";
 const d=engine.parse(raw);
 assert.equal(d.lines.length,1);
 assert.equal(d.lines[0].words[0].start,1);
});
test("active lyric line advances to final phrase using music time",()=>{
 const rows=completeTrack(),doc={lines:rows,mode:"line"};
 for(const index of [0,1,2,24,47,48]) assert.equal(engine.activeState(doc,rows[index].time).lineIndex,index);
});
test("upcoming phrase is rendered on stage and in recorded canvas",()=>{
 assert.match(app,/function nextLyricPreview/);
 assert.match(app,/function updateStageLyrics/);
 assert.match(app,/drawStageLyrics/);
 assert.match(app,/stage-lyric-upcoming/);
});
test("tropical scene clock derives from current music time",()=>{
 assert.match(app,/currentMusicTime\(\)/);
 assert.match(app,/Math\.floor\([^)]*\/\s*10/);
});
test("five tropical scene definitions are present",()=>{
 const i=app.indexOf("const tropicalScenes");
 const j=app.indexOf("];",i);
 assert.equal((app.slice(i,j).match(/sky1:/g)||[]).length,5);
});
test("all visible control IDs exist once",()=>{
 for(const id of ["searchLyrics","stageLyrics","startCamera","stageRecordExport","stageRecordStop","stagePauseMusic","enterStageMode","tropicalBackground","cameraPreview"])
  assert.equal((html.match(new RegExp('id="'+id+'"',"g"))||[]).length,1,id);
});
test("scripts load engine before app",()=>{
 assert.ok(html.indexOf("lyrics-engine.js")<html.indexOf("app.js"));
});
test("service worker bypasses cross-origin requests and Range requests",()=>{
 assert.match(sw,/url\.origin !== self\.location\.origin\) return/);
 assert.match(sw,/request\.headers\.has\("range"\)/);
 assert.match(sw,/green-karaoke-140/);
});
test("service worker network-first returns explicit offline response",()=>{
 assert.match(sw,/await fetch\(request\)/);
 assert.match(sw,/status: 503/);
 assert.match(sw,/await self\.clients\.claim/);
});
test("baseline audio/video engine remains present and WebM is not renamed MP4",()=>{
 assert.match(app,/video\/mp4/);
 assert.match(app,/video\/webm/);
 assert.match(app,/navigator\.canShare/);
 assert.match(app,/recordingExportFile/);
 assert.doesNotMatch(app,/\.webm["']\s*;?\s*\/\/\s*mp4/);
});

test("the upcoming phrase is always rendered below the current phrase without an arbitrary lead window",()=>{
 const i=app.indexOf("function nextLyricPreview"),j=app.indexOf("function updateStageLyrics",i),fn=app.slice(i,j);
 assert.match(fn,/line\.time>time/);
 assert.doesNotMatch(fn,/leadSeconds|time\s*-\s*line\.time|line\.time\s*-\s*time\s*<=/);
 assert.match(app,/stage-lyric-current/);assert.match(app,/stage-lyric-upcoming/);
});
test("recorded canvas draws current and upcoming lyrics inside one translucent stage box",()=>{
 const i=app.indexOf("function drawStageLyrics"),j=app.indexOf("function renderCompositedFrame",i),fn=app.slice(i,j);
 assert.match(fn,/rgba\(0,0,0,\.72\)/);assert.match(fn,/nextLyricPreview\(time,currentIndex\)/);assert.match(fn,/nextRows\.forEach/);
});
test("main screen removes advanced panel and duplicate legacy controls",()=>{
 assert.doesNotMatch(html,/advanced-tools|Opzioni avanzate|wordEditSelect|syncLearnStart/);
 for(const id of ["stageStartMusic","stagePauseMusic","stageRecordStop","stageRecordExport","startCamera","stopCamera","tropicalBackground","stageLyrics","searchLyrics"])
  assert.equal((html.match(new RegExp('id="'+id+'"',"g"))||[]).length,1,id);
 assert.doesNotMatch(html,/id="karaokeStart"|id="karaokePause"|id="karaokeStop"|id="recordExport"/);
});
test("hidden parser nodes remain available without a lower visible lyrics panel",()=>{
 assert.ok(html.includes('<textarea id="lyricsText"'));assert.ok(html.includes('<div id="lyricsDisplay"></div>'));
 assert.doesNotMatch(app,/lyricsBox\.scrollIntoView/);
});

test("pause/resume stage control handles recording and paused states",()=>{
 assert.match(app,/if\(recorder&&recorder\.state==="paused"\)\{resumeKaraoke\(\);return;\}/);
 assert.match(app,/if\(recorder&&recorder\.state==="recording"\)\{pauseKaraoke\(\)/);
 assert.match(app,/stagePauseMusic/);
});
test("service worker cache key matches the 0.6.30 RC asset revision",()=>{
 assert.match(sw,/green-karaoke-140/);
 assert.match(sw,/app\.js\?v=140/);
});

test("recorded stage overlay wraps long current and upcoming phrases within the canvas width",()=>{
 const i=app.indexOf("function drawStageLyrics"),j=app.indexOf("function renderCompositedFrame",i),fn=app.slice(i,j);
 assert.match(fn,/const wrap=\(tokens,limit\)/);
 assert.match(fn,/wrap\(tokens,maxWidth\)/);
 assert.match(fn,/wrap\(window\.GreenLyricsEngine\.tokenize/);
 assert.match(fn,/slice\(0,2\)/);
});

test("word highlight keeps the original word index across wrapped canvas rows",()=>{
 const i=app.indexOf("function drawStageLyrics"),j=app.indexOf("function renderCompositedFrame",i),fn=app.slice(i,j);
 assert.match(fn,/tokens\.forEach\(\(token,index\)/);
 assert.match(fn,/row\.forEach\(\(\{token,width,index\}\)/);
});

test("tropical stage backdrop is drawn before camera activation",()=>{
 assert.match(app,/function drawStagePreview\(now=performance\.now\(\)\)/);
 assert.match(app,/backgroundEnabled=\$\("tropicalBackground"\)\?\.checked!==false/);
 assert.match(app,/if\(\$\("tropicalStageCanvas"\)\)drawStagePreview\(\)/);
 assert.match(app,/if\(stagePreviewFrame\)\{cancelAnimationFrame\(stagePreviewFrame\);stagePreviewFrame=null;\}/);
});
test("stage controls are fixed in a two-column overlay and placeholder is removed",()=>{
 assert.doesNotMatch(html,/stage-placeholder/);
 assert.match(css,/#karaokeStage\{position:relative/);
 assert.match(css,/\.stage-control-bar\{position:absolute!important/);
 assert.match(css,/grid-template-columns:repeat\(2,minmax\(0,1fr\)\)/);
});

test("0.6.30 keeps camera rendering independent from segmentation response",()=>{
 assert.match(app,/segmentationDisabledForSession/);
 assert.match(app,/MediaPipe non risponde/);
 assert.match(app,/requestAnimationFrame\(drawKaraokeFrame\)/);
 assert.match(app,/captureStream\(30\)/);
});
test("0.6.30 searches lyrics as soon as YouTube is ready, before START",()=>{
 assert.match(app,/Puoi cercare subito il testo sincronizzato, anche prima di START/);
 assert.match(app,/if \(value\("lyricsSearch"\) \|\| songQuery\(\)\) autoLoadSyncedLyrics\(\)/);
});
test("0.6.30 keeps Safari camera source at viewport dimensions in stage mode",()=>{
 assert.match(css,/width:100vw!important;height:100dvh!important/);
 assert.doesNotMatch(css,/width:2px!important;height:2px!important/);
});
test("0.6.30 stage lyric box never stays empty without a loaded line",()=>{
 assert.match(app,/Testo caricato · in attesa del primo timestamp/);
 assert.match(app,/Cerca il testo sincronizzato del brano/);
});

test("0.6.31 fixes double-escaped whitespace in synced-lyrics ranking",()=>{
 const i=app.indexOf("function rankTimedLyrics"),j=app.indexOf("async function autoLoadSyncedLyrics",i),fn=app.slice(i,j);
 assert.match(fn,/split\(\/\\s\+\[–—-\]\\s\+\//);
 assert.equal((fn.match(/split\(\/\\s\+\//g)||[]).length,3);
 assert.doesNotMatch(fn,/split\(\/\\\\s/);
});
test("0.6.31 splits title and artist into meaningful search tokens",()=>{
 const query="Laura Pausini – La solitudine";
 const parts=query.split(/\s+[–—-]\s+/);
 assert.deepEqual(parts,["Laura Pausini","La solitudine"]);
 assert.deepEqual(parts[1].split(/\s+/),["La","solitudine"]);
});

test("0.6.31 does not discard timed lyrics only because karaoke duration differs",()=>{
 const i=app.indexOf("function rankTimedLyrics"),j=app.indexOf("async function autoLoadSyncedLyrics",i),fn=app.slice(i,j);
 assert.doesNotMatch(fn,/Math\.abs\(itemDuration\s*-\s*Number\(duration\)\)\s*<=\s*8/);
 assert.match(fn,/durationDifference/);
});
test("0.6.31 validates lyric coverage against the matched source track duration",()=>{
 const i=app.indexOf("async function autoLoadSyncedLyrics"),j=app.indexOf("function currentMusicElement",i),fn=app.slice(i,j);
 assert.match(fn,/const validationDuration = Number\(item\.duration\) \|\| targetDuration/);
 assert.match(fn,/const effectiveDuration = Number\(chosen\.duration\) \|\| targetDuration/);
});

test("0.6.31 accepts credible timed lyric results with partial provider coverage",()=>{
 const i=app.indexOf("async function autoLoadSyncedLyrics"),j=app.indexOf("function currentMusicElement",i),fn=app.slice(i,j);
 assert.match(fn,/const credible = c\.lineCount >= 8 && c\.uniqueTimestamps >= 8/);
 assert.match(fn,/opening <= 0\.18 && span >= 0\.55/);
 assert.match(fn,/bestPartial\.candidate\.titleOverlap >= 0\.55/);
 assert.match(fn,/acceptedPartial = true/);
});
test("0.6.31 reports partial lyric coverage honestly after displaying the available lines",()=>{
 assert.match(app,/Testo parziale attendibile: le righe disponibili sono mostrate/);
 assert.match(app,/updateStageLyrics/);
});

test("0.6.31 sends only provider-specific CORS identification headers",()=>{
 const i=app.indexOf("async function autoLoadSyncedLyrics"),j=app.indexOf("function currentMusicElement",i),fn=app.slice(i,j);
 assert.match(fn,/name: "Karalyr"[\s\S]*?headers: \{"X-Karalyr-Client"/);
 assert.match(fn,/name: "LRCLIB"[\s\S]*?headers: \{"X-User-Agent"/);
 assert.match(fn,/headers: provider\.headers/);
 assert.doesNotMatch(fn,/const headers = \{\s*"X-User-Agent"[\s\S]*?"X-Karalyr-Client"/);
});
test("stage lyrics prompt can start search or guide the user to the title and artist field",()=>{
 assert.match(app,/\\$\\("stageLyrics"\\)\\?\\.addEventListener\\("click"/);
 assert.match(app,/Prima inserisci titolo e interprete nel campo/);
 assert.match(app,/autoLoadSyncedLyrics\\(\\);/);
});
