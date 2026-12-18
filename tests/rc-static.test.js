const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");

const app = fs.readFileSync("app.js", "utf8");
const html = fs.readFileSync("index.html", "utf8");
const css = fs.readFileSync("style.css", "utf8");
const sw = fs.readFileSync("sw.js", "utf8");
const engine = fs.readFileSync("lyrics-engine.js", "utf8");
const lyricsEngine = require("../lyrics-engine.js");

test("recording controls are connected to the original recording functions", () => {
  assert.match(app, /click\("recordStart",\s*startKaraokeRecording\)/);
  assert.match(app, /click\("recordPauseResume"/);
  assert.match(app, /click\("recordStop",\s*stopKaraoke\)/);
  assert.match(app, /click\("recordExport",\s*exportRecordingToPhotos\)/);
});

test("next timed phrase remains visible throughout the current phrase", () => {
  assert.match(app, /function nextLyricPreview\(time,afterIndex\)/);
  assert.match(app, /line\.time>time\);/);
  assert.doesNotMatch(app, /line\.time-time<=leadSeconds/);
  assert.match(app, /nextLyricPreview\(time,last\?last\.lineIndex:-1\)/);
  assert.match(app, /nextLyricPreview\(Math\.max\(0,time-lyricsOffsetSeconds\),currentIndex\)/);
});

test("lyrics use the active music source clock and do not fabricate word end times", () => {
  assert.match(app, /function currentMusicTime\(\)/);
  assert.match(app, /window\.setInterval\(syncLyrics,\s*50\)/);
  assert.match(engine, /w\.end===null\?null/);
  assert.match(engine, /Number\.isFinite\(w\.end\)/);
});

test("canvas recording includes a video track and the selected audio path", () => {
  assert.match(app, /canvas\.captureStream\(30\)/);
  assert.match(app, /new MediaStream\(\[\.\.\.videoTracks, \.\.\.audioTracks\]\)/);
  assert.match(app, /sessionRecorder\.ondataavailable/);
  assert.match(app, /sessionRecorder\.onstop/);
  assert.match(app, /sessionRecorder\.start\(1000\)/);
});

test("final export becomes available only after a finalized recording URL exists", () => {
  assert.match(app, /ready=!!recordingUrl&&!finalizing/);
  assert.match(app, /if\(save\)save\.disabled=!ready/);
  assert.match(app, /new Blob\(sessionChunks/);
});

test("five tropical scenes and selfie segmentation are preserved", () => {
  assert.match(app, /const tropicalScenes = \[/);
  assert.match(app, /new SelfieSegmentation/);
  assert.match(app, /captureStream\(30\)/);
  const sceneBlock = app.match(/const tropicalScenes = \[([\s\S]*?)\n\];/);
  assert.ok(sceneBlock, "tropical scene array exists");
  assert.equal((sceneBlock[1].match(/sky1:/g) || []).length, 5);
});

test("top interface is present, advanced tools start closed, and German info box is absent", () => {
  for (const id of ["recordStart","recordPauseResume","recordStop","recordExport","watchPhotos","advancedToggle"]) {
    assert.match(html, new RegExp('id="' + id + '"'));
  }
  assert.match(html, /<details class="advanced-tools" id="advancedTools">/);
  assert.doesNotMatch(html, /Wichtig: Beim Start der Kamera/);
  assert.match(html, /UPDATE 0\.6\.27 RC/);
  assert.match(html, /app\.js\?v=128/);
  assert.match(sw, /green-karaoke-rc-128/);
  assert.match(css, /\.recording-main-actions/);
});

test("recording control IDs are unique", () => {
  const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map(m => m[1]);
  assert.equal(ids.length, new Set(ids).size, "duplicate HTML id found");
});

test("Enhanced LRC uses supplied word timestamps and does not invent the final word end", () => {
  const doc = lyricsEngine.parseEnhancedLrc(
    "[00:01.00]<00:01.00>Ciao <00:02.00>mondo\n" +
    "[00:04.00]<00:04.00>Come <00:05.00>stai"
  );
  assert.equal(doc.mode, "word");
  assert.equal(doc.lines.length, 2);
  assert.equal(lyricsEngine.activeState(doc, 1.5).lineIndex, 0);
  assert.equal(lyricsEngine.activeState(doc, 1.5).wordIndex, 0);
  assert.equal(doc.lines[0].words[1].end, null);
  assert.equal(lyricsEngine.activeState(doc, 2.5).wordIndex, -1);
  assert.equal(lyricsEngine.activeState(doc, 4.2).lineIndex, 1);
});

test("ordinary LRC remains line-synchronized and is not mislabeled word-synchronized", () => {
  const doc = lyricsEngine.parseEnhancedLrc(
    "[00:01.00]Prima frase\n[00:04.00]Seconda frase"
  );
  assert.equal(doc.mode, "line");
  assert.equal(doc.lines[0].words.length, 0);
  assert.equal(lyricsEngine.activeState(doc, 2).lineIndex, 0);
  assert.equal(lyricsEngine.activeState(doc, 4.2).lineIndex, 1);
});

test("YouTube link resolves metadata and automatically searches timed lyrics", () => {
  assert.match(app, /async function resolveYouTubeTrack\(rawUrl\)/);
  assert.match(app, /youtube\.com\/oembed\?format=json/);
  assert.match(app, /await autoLoadSyncedLyrics\(title\)/);
  assert.match(app, /async function autoLoadSyncedLyrics\(queryOverride = ""\)/);
  assert.match(app, /parseLyricsDocument\(content\)/);
  assert.match(app, /Non carico testi semplici o sincronizzazioni di un'altra versione/);
});
test("tropical scenes change every ten seconds against the music clock", () => {
  assert.match(app, /Math\.floor\(elapsed\/10\)%tropicalScenes\.length/);
  assert.doesNotMatch(app, /Math\.floor\(elapsed\/18\)%tropicalScenes\.length/);
});
test("microphone requests browser noise suppression and echo cancellation", () => {
  assert.match(app, /echoCancellation: true/);
  assert.match(app, /noiseSuppression: true/);
});

test("automatic lyrics search cleans karaoke channel suffixes and tries title-first queries", () => {
  assert.match(app, /const cleaned = rawQuery/);
  assert.match(app, /const trackHint = parts\.length > 1/);
  assert.match(app, /const queries = \[\.\.\.new Set\(\[trackHint/);
  assert.match(app, /academy.*italia/);
  assert.match(app, /const titleMatch =/);
  assert.match(app, /Testo caricato automaticamente: sincronizzazione per frase/);
});
