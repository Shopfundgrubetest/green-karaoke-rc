const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const html = fs.readFileSync("index.html", "utf8");
const app = fs.readFileSync("app.js", "utf8");
const css = fs.readFileSync("style.css", "utf8");

test("main screen has unique control IDs", () => {
  const ids = [...html.matchAll(/\\bid="([^"]+)"/g)].map(m => m[1]);
  assert.equal(ids.length, new Set(ids).size);
});
test("primary recording controls are present once", () => {
  for (const id of ["recordStart","karaokePause","recordStop","recordExport","startCamera","enterStageMode","stageLyrics","musicLink","lyricsText"]) {
    assert.equal((html.match(new RegExp('id="' + id + '"', "g")) || []).length, 1, id);
  }
});
test("next lyric preview is not restricted to a 2.4 second lead window", () => {
  const fn = app.match(/function nextLyricPreview\\([\\s\\S]*?\\n}/)?.[0] || "";
  assert.match(fn, /i>afterIndex/);
  assert.doesNotMatch(fn, /time<=leadSeconds/);
});
test("tropical scenes follow the music clock in ten-second intervals", () => {
  assert.match(app, /Math\\.floor\\(musicTime\\/10\\)/);
});
test("recording, segmentation and iOS export paths remain present", () => {
  for (const token of ["captureStream(30)","new MediaRecorder","SelfieSegmentation","navigator.share","navigator.canShare"]) assert.ok(app.includes(token), token);
});
test("main karaoke overlay is prominent on mobile", () => {
  assert.match(css, /#stageLyrics\\{[^}]*top:20%/);
  assert.match(css, /stage-lyric-upcoming/);
});
test("advanced panel is removed from the interface", () => {
  assert.doesNotMatch(html, /<details|Opzioni avanzate/);
});
