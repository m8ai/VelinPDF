// Vergleicht Lage und Größe des Textes in Original und gedrucktem PDF.
import fs from "node:fs";
import * as mupdf from "mupdf";
const box = (f) => {
  const d = mupdf.Document.openDocument(fs.readFileSync(f), "a.pdf");
  const p = d.loadPage(0);
  const b = [Infinity, Infinity, -Infinity, -Infinity];
  p.toStructuredText().walk({ onChar: (c, o, font, size, q) => {
    if (!c.trim()) return;
    for (let i = 0; i < 8; i += 2) {
      b[0] = Math.min(b[0], q[i]); b[2] = Math.max(b[2], q[i]);
      b[1] = Math.min(b[1], q[i + 1]); b[3] = Math.max(b[3], q[i + 1]);
    }
  } });
  console.log(f, "Seiten", d.countPages(), "Blatt", p.getBounds(), "Text", b.map(Math.round));
  return { b, n: d.countPages() };
};
const [a, b] = process.argv.slice(2).map(box);
if (a.n !== b.n) throw new Error("Seitenzahl weicht ab");
if (!a.b.every((v, i) => Math.abs(v - b.b[i]) < 6)) throw new Error("Druck ist verkleinert oder verschoben");
console.log("Druckgröße stimmt");
