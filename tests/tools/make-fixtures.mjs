// Erzeugt die Testdokumente in tests/fixtures. Aufruf: node tests/tools/make-fixtures.mjs
// CBR/CB7 brauchen zusätzlich `rar` und `7z` im PATH.
import * as mupdf from "mupdf";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

const out = new URL("../fixtures/", import.meta.url).pathname;
const put = (name, data) => fs.writeFileSync(path.join(out, name), data);

function story(html, file, mediabox = [0, 0, 595, 842]) {
  const doc = mupdf.Document.openDocument(new TextEncoder().encode(html), "text/html");
  doc.layout(mediabox[2] - 100, mediabox[3] - 120, 11);
  const pdf = new mupdf.PDFDocument();
  for (let i = 0; i < doc.countPages(); i++) {
    const buf = new mupdf.Buffer();
    const w = new mupdf.DocumentWriter(buf, "pdf", "");
    const dev = w.beginPage(mediabox);
    doc.loadPage(i).run(dev, [1, 0, 0, 1, 50, 60]);
    w.endPage();
    w.close();
    pdf.graftPage(-1, mupdf.Document.openDocument(buf, "application/pdf"), 0);
  }
  return pdf;
}

const chapters = ["Einleitung", "Grundlagen", "Schriftsatz", "Papierformate", "Werkzeuge", "Ausblick"];
const para = "Ein gutes Schriftbild tritt zurück und lässt den Text sprechen. Größe, Zeilenabstand und Satzspiegel bestimmen, wie leicht das Auge der Zeile folgt. Schon kleine Abweichungen verändern den Rhythmus einer Seite spürbar. ";
let html = "<html><body style='font-family:serif;text-align:justify'>";
chapters.forEach((c, i) => {
  html += `<h1 style="page-break-before:${i ? "always" : "auto"};font-family:sans-serif">${i + 1} ${c}</h1>`;
  for (let k = 0; k < 14; k++) html += `<p>${para.repeat(1 + (k % 3))}${k === 3 ? "Hier steht das Suchwort Quittenmus." : ""}</p>`;
});
const pdf = story(html + "</body></html>");
const n = pdf.countPages();
const it = pdf.outlineIterator();
let last = -1;
for (let p = 0; p < n; p++) {
  const t = pdf.loadPage(p).toStructuredText("").asText();
  const i = chapters.findIndex((c, k) => t.includes(`${k + 1} ${c}`));
  if (i > last) {
    it.insert({ title: chapters[i], uri: `#page=${p + 1}`, open: true });
    last = i;
  }
}
pdf.setMetaData("info:Title", "Vom Satz der Seite");
pdf.setMetaData("info:Author", "VelinPDF Testdaten");
const p0 = pdf.loadPage(0);
p0.createLink([50, 60, 200, 90], "#page=3");
p0.createLink([300, 760, 545, 790], "https://example.com/");
p0.update();
pdf.insertEmbeddedFile("notiz.txt", pdf.addEmbeddedFile("notiz.txt", "text/plain", "Angehängte Notiz", new Date(0), new Date(0)));
put("sample.pdf", pdf.saveToBuffer("compress").asUint8Array());
put("locked.pdf", pdf.saveToBuffer("compress,encrypt=aes-256,user-password=geheim,owner-password=chef").asUint8Array());

const mixed = story("<h1>Hoch</h1><p>Seite</p>");
mixed.graftPage(-1, story("<h1>Quer</h1>", "", [0, 0, 842, 595]), 0);
mixed.graftPage(-1, story("<h1>Klein</h1>", "", [0, 0, 300, 300]), 0);
put("mixed.pdf", mixed.saveToBuffer("compress").asUint8Array());

// Comics: drei nummerierte Farbflächen
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "velinpdf-"));
const names = [];
for (const [i, c] of [[1, [0.8, 0.3, 0.2]], [2, [0.2, 0.5, 0.8]], [10, [0.2, 0.6, 0.4]]]) {
  const px = new mupdf.Pixmap(mupdf.ColorSpace.DeviceRGB, [0, 0, 400, 600], false);
  px.clear(255);
  const dev = new mupdf.DrawDevice(mupdf.Matrix.identity, px);
  const r = new mupdf.Path();
  r.rect(30, 30, 370, 570);
  dev.fillPath(r, false, mupdf.Matrix.identity, mupdf.ColorSpace.DeviceRGB, c, 1);
  dev.close();
  fs.writeFileSync(path.join(tmp, `seite${i}.png`), px.asPNG());
  names.push(`seite${i}.png`);
}
const run = (cmd, args) => execFileSync(cmd, args, { cwd: tmp, stdio: "ignore" });
for (const [f, cmd, args] of [["comic.cbr", "rar", ["a", "-ma5"]], ["comic.cb7", "7z", ["a", "-t7z"]], ["comic.cbz", "7z", ["a", "-tzip"]]]) {
  fs.rmSync(path.join(out, f), { force: true });
  try {
    run(cmd, [...args, path.join(tmp, f + (cmd === "rar" ? ".rar" : "")), ...names]);
    fs.copyFileSync(path.join(tmp, f + (cmd === "rar" ? ".rar" : "")), path.join(out, f));
  } catch (e) {
    console.warn(`${f}: ${cmd} schlug fehl (${e.message.split("\n")[0]})`);
  }
}

put("buch.fb2", `<?xml version="1.0" encoding="utf-8"?><FictionBook xmlns="http://www.gribuser.ru/xml/fictionbook/2.0"><description><title-info><book-title>Das kleine Buch</book-title></title-info></description><body><section><title><p>Kapitel Eins</p></title>${`<p>${para}</p>`.repeat(20)}</section></body></FictionBook>`);
fs.mkdirSync(path.join(tmp, "e/META-INF"), { recursive: true });
fs.writeFileSync(path.join(tmp, "e/mimetype"), "application/epub+zip");
fs.writeFileSync(path.join(tmp, "e/META-INF/container.xml"), `<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="b.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`);
fs.writeFileSync(path.join(tmp, "e/b.opf"), `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="2.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>EPUB-Probe</dc:title></metadata><manifest><item id="n" href="t.ncx" media-type="application/x-dtbncx+xml"/>${chapters.map((_, i) => `<item id="c${i}" href="c${i}.xhtml" media-type="application/xhtml+xml"/>`).join("")}</manifest><spine toc="n">${chapters.map((_, i) => `<itemref idref="c${i}"/>`).join("")}</spine></package>`);
fs.writeFileSync(path.join(tmp, "e/t.ncx"), `<?xml version="1.0"?><ncx xmlns="http://www.daisy.org/z3986/2005/ncx/"><navMap>${chapters.map((c, i) => `<navPoint id="n${i}"><navLabel><text>${c}</text></navLabel><content src="c${i}.xhtml"/></navPoint>`).join("")}</navMap></ncx>`);
chapters.forEach((c, i) => fs.writeFileSync(path.join(tmp, `e/c${i}.xhtml`), `<html xmlns="http://www.w3.org/1999/xhtml"><body><h1>${c}</h1>${`<p>${para}</p>`.repeat(15)}</body></html>`));
execFileSync("7z", ["a", "-tzip", path.join(tmp, "buch.epub"), "mimetype", "META-INF", "b.opf", "t.ncx", ...chapters.map((_, i) => `c${i}.xhtml`)], { cwd: path.join(tmp, "e"), stdio: "ignore" });
fs.copyFileSync(path.join(tmp, "buch.epub"), path.join(out, "buch.epub"));
fs.rmSync(tmp, { recursive: true });
console.log("ok", n, "Seiten");
