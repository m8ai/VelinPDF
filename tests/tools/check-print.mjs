// Prüft jede gedruckte Seite: Text muss genau dort liegen, wo er eingepasst und
// zentriert auf dem Blatt hingehört. Querseiten dürfen um 90° gedreht sein.
import fs from "node:fs";
import * as mupdf from "mupdf";
const read = (f) => {
  const d = mupdf.Document.openDocument(fs.readFileSync(f), "a.pdf");
  return Array.from({ length: d.countPages() }, (_, i) => {
    const p = d.loadPage(i);
    const [x0, y0, x1, y1] = p.getBounds();
    const b = [Infinity, Infinity, -Infinity, -Infinity];
    p.toStructuredText().walk({ onChar: (c, o, font, size, q) => {
      if (!c.trim()) return;
      for (let k = 0; k < 8; k += 2) {
        b[0] = Math.min(b[0], q[k] - x0); b[2] = Math.max(b[2], q[k] - x0);
        b[1] = Math.min(b[1], q[k + 1] - y0); b[3] = Math.max(b[3], q[k + 1] - y0);
      }
    } });
    return { w: x1 - x0, h: y1 - y0, b };
  });
};
const [src, out] = process.argv.slice(2).map(read);
let bad = src.length === out.length ? 0 : 1;
src.forEach((s, i) => {
  const o = out[i];
  if (!o) return;
  const turned = s.w > s.h !== o.w > o.h && s.w !== s.h;
  const [w, h, b] = turned ? [s.h, s.w, [s.b[1], s.w - s.b[2], s.b[3], s.w - s.b[0]]] : [s.w, s.h, s.b];
  const k = Math.min(o.w / w, o.h / h);
  const [dx, dy] = [(o.w - w * k) / 2, (o.h - h * k) / 2];
  const want = [b[0] * k + dx, b[1] * k + dy, b[2] * k + dx, b[3] * k + dy];
  const ok = !Number.isFinite(s.b[0]) || want.every((v, j) => Math.abs(v - o.b[j]) < 4);
  if (!ok) bad++;
  console.log(ok ? "ok    " : "FALSCH", i + 1, `Quelle ${s.w}×${s.h}`, `Blatt ${o.w}×${o.h}`, "soll", want.map(Math.round), "ist", o.b.map(Math.round));
});
if (bad) throw new Error("Druck ist verkleinert, verschoben oder unvollständig");
