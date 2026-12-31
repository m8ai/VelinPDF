import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { findAll } from "../src/engine/textsearch.ts";
import { forward, inverse, readSyncTex } from "../src/engine/synctex.ts";
import * as g from "../src/viewer/geometry.ts";

const q = (text, o = {}) => ({ text, matchCase: false, wholeWord: false, ...o });
const hit = (src, query) => findAll(src, query).map(([a, b]) => src.slice(a, b));

test("Suche ignoriert Akzente, Umbrüche, Trennung und Ligaturen", () => {
  assert.deepEqual(hit("Die Größe zählt", q("grosse")), []);
  assert.deepEqual(hit("Café und cafe", q("cafe")), ["Café", "cafe"]);
  assert.deepEqual(hit("guter\nText", q("guter text")), ["guter\nText"]);
  assert.deepEqual(hit("Schrift-\nbild", q("schriftbild")), ["Schrift-\nbild"]);
  assert.deepEqual(hit("eﬃzient", q("effizient")), ["eﬃzient"]);
});
test("Groß-/Kleinschreibung und ganze Wörter", () => {
  assert.equal(hit("Text text TEXT", q("text", { matchCase: true })).length, 1);
  assert.equal(hit("Kontext Text textil", q("text", { wholeWord: true })).length, 1);
  assert.deepEqual(hit("abc", q("  ")), []);
});
test("Drehung ist umkehrbar", () => {
  for (const r of [0, 90, 180, 270]) assert.deepEqual(g.unrotatePoint(g.rotatePoint([3, 5], 100, 200, r), 100, 200, r), [3, 5]);
});
test("Seitenreihen", () => {
  assert.deepEqual(g.buildRows(5, "facing"), [[0, 1], [2, 3], [4]]);
  assert.deepEqual(g.buildRows(4, "book"), [[0], [1, 2], [3]]);
  assert.deepEqual(g.buildRows(0, "book"), []);
});
test("SyncTeX stimmt mit dem Referenzwerkzeug überein", async () => {
  const s = await readSyncTex(new Uint8Array(fs.readFileSync(new URL("fixtures/tex.synctex.gz", import.meta.url))).buffer);
  const f = forward(s, "/anderswo/m.tex", 4);
  assert.equal(f.page, 0);
  assert.ok(Math.abs(f.y - 139.8) < 1, `y=${f.y}`); // `synctex view`: v − H = 139,8
  assert.equal(forward(s, "m.tex", 9).page, 1);
  assert.equal(forward(s, "fremd.tex", 1), null);
  assert.match(inverse(s, 1, 150, 132).file, /m\.tex$/);
  assert.ok([9, 10].includes(inverse(s, 1, 150, 132).line));
});
