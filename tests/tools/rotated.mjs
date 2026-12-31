// Schreibt ein PDF mit gedrehten und beschnittenen Seiten für die Druckprobe.
import fs from "node:fs";
import * as mupdf from "mupdf";
const pdf = mupdf.Document.openDocument(fs.readFileSync(new URL("../fixtures/sample.pdf", import.meta.url)), "a.pdf").asPDF();
pdf.rearrangePages([0, 1, 2, 3]);
[90, 180, 270, 0].forEach((deg, i) => {
  const page = pdf.loadPage(i).getObject();
  page.put("Rotate", deg);
  if (i !== 1) page.put("CropBox", pdf.addObject([40, 30, 575, 812]));
});
fs.writeFileSync(process.argv[2], pdf.saveToBuffer("compress").asUint8Array());
