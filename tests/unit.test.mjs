import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { findAll } from "../src/engine/textsearch.ts";
import { forward, inverse, readSyncTex } from "../src/engine/synctex.ts";
import * as mupdf from "mupdf";
import { MuBackend, pdfFromJpegs } from "../src/engine/mupdf-backend.ts";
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

const fixture = (f) => new Uint8Array(fs.readFileSync(new URL(`fixtures/${f}`, import.meta.url))).buffer;
const layout = { width: 480, height: 680, em: 12 };
const textOf = (doc, i) => doc.loadPage(i).toStructuredText().asText();
test("Druck-PDF: gewählte Seiten in Originalgröße, Anmerkungen eingebrannt, Original unberührt", () => {
  const b = new MuBackend(fixture("sample.pdf"), "a.pdf", layout);
  b.addAnnot({ page: 2, type: "Highlight", color: "#ffd84d", lines: [[90, 90, 200, 110]] });
  const src = mupdf.Document.openDocument(fixture("sample.pdf"), "a.pdf");
  const out = mupdf.Document.openDocument(b.printPdf([2, 0]), "a.pdf");
  assert.equal(out.countPages(), 2);
  assert.deepEqual(out.loadPage(0).getBounds(), src.loadPage(2).getBounds());
  assert.equal(textOf(out, 0), textOf(src, 2));
  assert.equal(out.loadPage(0).getAnnotations().length, 0, "eingebrannt");
  assert.ok(b.editState().dirty, "Anmerkung gilt weiter als ungespeichert");
  const saved = mupdf.Document.openDocument(b.save(), "a.pdf");
  assert.equal(saved.countPages(), src.countPages());
  assert.ok(saved.loadPage(2).getAnnotations().some((a) => a.getType() === "Highlight"));
});
test("Mehrfaches Speichern behält alle Anmerkungen und bleibt lesbar", () => {
  for (const [file, pw, at] of [["sample.pdf", "", 2], ["locked.pdf", "geheim", 0]]) {
    const original = Buffer.from(fixture(file));
    const b = new MuBackend(fixture(file), "a.pdf", layout);
    if (pw) assert.ok(b.unlock(pw));
    const ids = [];
    for (let n = 1; n <= 4; n++) {
      const y = 60 + n * 40;
      ids.push(b.addAnnot({ page: at, type: "Highlight", color: "#ffd84d", lines: [[90, y, 200, y + 20]] }).id);
      if (n === 2) b.printPdf([0]);
      assert.ok(b.editState().dirty);
      const out = b.save();
      assert.ok(b.editState().dirty, "gilt bis zum Schreiben als ungespeichert");
      b.markSaved();
      assert.equal(b.editState().dirty, false);
      assert.ok(Buffer.from(out).subarray(0, original.length).equals(original), "Original bleibt erhalten");
      const d = mupdf.Document.openDocument(out, "a.pdf");
      if (pw) assert.ok(d.authenticatePassword(pw));
      assert.equal(d.loadPage(at).getAnnotations().filter((a) => a.getType() === "Highlight").length, n);
      assert.deepEqual(b.annots(at).filter((a) => a.type === "Highlight").map((a) => a.id), ids, "Kennungen bleiben");
    }
  }
});
test("Druck-PDF aus geschützter Datei ist unverschlüsselt", () => {
  const b = new MuBackend(fixture("locked.pdf"), "a.pdf", layout);
  assert.ok(b.unlock("geheim"));
  const out = mupdf.Document.openDocument(b.printPdf([0]), "a.pdf");
  assert.equal(out.needsPassword(), false);
  assert.equal(out.countPages(), 1);
});
test("Druck-PDF aus E-Book und Bildern", () => {
  const b = new MuBackend(fixture("buch.epub"), "a.epub", layout);
  const out = mupdf.Document.openDocument(b.printPdf([0, 1]), "a.pdf");
  assert.deepEqual(out.loadPage(1).getBounds(), [0, 0, 480, 680]);
  assert.ok(textOf(out, 0).trim().length > 5);
  const img = mupdf.Document.openDocument(pdfFromJpegs([b.jpeg(0, 144)], 144), "a.pdf");
  assert.deepEqual(img.loadPage(0).getBounds().map(Math.round), [0, 0, 480, 680]);
});
