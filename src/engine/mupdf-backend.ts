import * as mupdf from "mupdf";
import type { Backend } from "./backend.ts";
import type {
  Annot, AnnotPatch, DocInfo, EditState, LayoutOptions, NewAnnot, OutlineNode, PageLink,
  PageText, Rect, RenderRequest, RenderResult,
} from "./types.ts";

const { Matrix } = mupdf;
type Mat = mupdf.Matrix;

const MEASURE_FIRST = 24;
const CACHE = 10;

const hexToRgb = (h: string): [number, number, number] => {
  const n = parseInt(h.slice(1), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
};
const hex2 = (v: number) => Math.round(Math.min(1, Math.max(0, v)) * 255).toString(16).padStart(2, "0");
function colorToHex(c: mupdf.AnnotColor): string | null {
  if (c.length === 1) return `#${hex2(c[0]).repeat(3)}`;
  if (c.length === 3) return `#${c.map(hex2).join("")}`;
  if (c.length === 4) return `#${[0, 1, 2].map((i) => hex2((1 - c[i]!) * (1 - c[3]!))).join("")}`;
  return null;
}
const rectToQuad = ([a, b, c, d]: Rect): mupdf.Quad => [a, b, c, b, a, d, c, d];

/** Kleiner LRU-Cache, der verdrängte MuPDF-Objekte sofort freigibt. */
class Lru<T extends { destroy(): void }> {
  private map = new Map<number, T>();
  private max: number;
  constructor(max: number) {
    this.max = max;
  }
  get(k: number, make: () => T): T {
    let v = this.map.get(k);
    if (v) this.map.delete(k);
    else v = make();
    this.map.set(k, v);
    if (this.map.size > this.max) this.drop(this.map.keys().next().value!);
    return v;
  }
  drop(k: number) {
    this.map.get(k)?.destroy();
    this.map.delete(k);
  }
  clear() {
    for (const k of [...this.map.keys()]) this.drop(k);
  }
}

export class MuBackend implements Backend {
  private doc: mupdf.Document;
  private pdf: mupdf.PDFDocument | null = null;
  private pages = new Lru<mupdf.Page>(CACHE);
  private lists = new Lru<mupdf.DisplayList>(CACHE);
  private texts = new Map<number, PageText>();
  private locked: boolean;
  private count = 0;
  private reflow = false;
  private layoutOpts: LayoutOptions;
  private savedAt = 0;
  /** Änderungen stecken schon im Grunddokument, aber noch nicht in der Datei. */
  private unsaved = false;
  private password = "";

  constructor(data: ArrayBuffer, name: string, layout: LayoutOptions) {
    this.layoutOpts = layout;
    this.doc = mupdf.Document.openDocument(data, name.toLowerCase());
    this.locked = this.doc.needsPassword();
    if (!this.locked) this.init();
  }

  private init() {
    this.pdf = this.doc.asPDF();
    this.reflow = !this.pdf && this.probeReflow();
    if (this.pdf) {
      this.pdf.disableJS(); // Dokument-Skripte werden nie ausgeführt.
      this.pdf.enableJournal();
    }
    this.count = this.doc.countPages();
  }

  /** `isReflowable()` gibt in mupdf.js nichts zurück; umbrechbar ist, was dem Layout folgt. */
  private probeReflow() {
    const { width, height, em } = this.layoutOpts;
    this.doc.layout(width + 0.375, height, em);
    if (!this.doc.countPages()) return false;
    const p = this.doc.loadPage(0);
    const b = p.getBounds();
    p.destroy();
    if (Math.abs(b[2] - b[0] - width - 0.375) > 0.01) return false;
    this.doc.layout(width, height, em);
    return true;
  }

  needsPassword() {
    return this.locked;
  }
  unlock(password: string) {
    if (!this.doc.authenticatePassword(password)) return false;
    this.locked = false;
    this.password = password;
    this.init();
    return true;
  }

  private page(i: number) {
    return this.pages.get(i, () => this.doc.loadPage(i));
  }
  private list(i: number) {
    return this.lists.get(i, () => this.page(i).toDisplayList(true));
  }

  info(): DocInfo {
    const measured = Math.min(this.count, MEASURE_FIRST);
    const sizes = new Float32Array(this.count * 2);
    sizes.set(this.measure(0, measured));
    for (let i = measured; i < this.count; i++) {
      sizes[i * 2] = sizes[0];
      sizes[i * 2 + 1] = sizes[1];
    }
    const meta: Record<string, string> = {};
    for (const [k, key] of Object.entries({
      title: "info:Title", author: "info:Author", subject: "info:Subject", keywords: "info:Keywords",
      creator: "info:Creator", producer: "info:Producer", created: "info:CreationDate",
      modified: "info:ModDate", encryption: "encryption",
    })) {
      try {
        const v = this.doc.getMetaData(key);
        if (v && v !== "None") meta[k] = v;
      } catch {
        /* Feld fehlt */
      }
    }
    let attachments: string[] = [];
    try {
      if (this.pdf) attachments = Object.keys(this.pdf.getEmbeddedFiles());
    } catch {
      /* defekter Namensbaum */
    }
    return {
      pageCount: this.count,
      sizes,
      measured,
      kind: this.pdf ? "pdf" : this.reflow ? "reflow" : "fixed",
      format: this.doc.getMetaData("format") ?? "",
      meta,
      outline: this.outline(),
      attachments,
      canCopy: this.doc.hasPermission("copy"),
      canPrint: this.doc.hasPermission("print"),
      canAnnotate: !!this.pdf && this.doc.hasPermission("annotate"),
    };
  }

  private outline(): OutlineNode[] {
    const conv = (items: any[]): OutlineNode[] =>
      items.map((o) => {
        const node: OutlineNode = { title: (o.title ?? "").trim() || "–", page: -1, children: conv(o.down ?? []) };
        if (typeof o.page === "number" && o.page >= 0) node.page = o.page;
        if (o.uri) {
          if (/^[a-z][a-z0-9+.-]+:/i.test(o.uri)) node.uri = o.uri;
          else {
            const d = this.dest(o.uri);
            if (d) Object.assign(node, d);
          }
        }
        return node;
      });
    try {
      return conv(this.doc.loadOutline() ?? []);
    } catch {
      return [];
    }
  }

  private dest(uri: string | mupdf.Link): { page: number; y?: number } | null {
    try {
      const d: any = this.doc.resolveLinkDestination(uri as any);
      // `d.page` zählt in E-Books je Kapitel, `resolveLink` über das ganze Buch.
      const page = this.doc.resolveLink(uri as any);
      if (!d || page < 0) return null;
      return { page, y: Number.isFinite(d.y) && d.y > 0 ? d.y : undefined };
    } catch {
      return null;
    }
  }

  relayout(layout: LayoutOptions) {
    this.layoutOpts = layout;
    if (!this.reflow) return;
    this.pages.clear();
    this.lists.clear();
    this.texts.clear();
    this.doc.layout(layout.width, layout.height, layout.em);
    this.count = this.doc.countPages();
  }

  measure(from: number, to: number) {
    const out = new Float32Array((to - from) * 2);
    for (let i = from; i < to; i++) {
      let w = 612;
      let h = 792;
      try {
        const p = this.doc.loadPage(i);
        const b = p.getBounds();
        p.destroy();
        if (b[2] - b[0] > 0 && b[3] - b[1] > 0) [w, h] = [b[2] - b[0], b[3] - b[1]];
      } catch {
        /* defekte Seite bekommt Standardmaß */
      }
      out.set([w, h], (i - from) * 2);
    }
    return out;
  }

  /** Seitenraum → Gerätepixel, Ursprung oben links der gedrehten Seite. */
  private matrix(b: Rect, scale: number, rotation: number): { m: Mat; w: number; h: number } {
    const w = (b[2] - b[0]) * scale;
    const h = (b[3] - b[1]) * scale;
    const base = Matrix.concat(Matrix.translate(-b[0], -b[1]), Matrix.scale(scale, scale));
    if (rotation === 90) return { m: Matrix.concat(base, [0, 1, -1, 0, h, 0]), w: h, h: w };
    if (rotation === 180) return { m: Matrix.concat(base, [-1, 0, 0, -1, w, h]), w, h };
    if (rotation === 270) return { m: Matrix.concat(base, [0, -1, 1, 0, 0, w]), w: h, h: w };
    return { m: base, w, h };
  }

  private draw(page: number, m: Mat, bbox: Rect, hideAnnots = false) {
    const pix = new mupdf.Pixmap(mupdf.ColorSpace.DeviceRGB, bbox, true);
    pix.clear(255);
    const dev = new mupdf.DrawDevice(Matrix.identity, pix);
    try {
      if (hideAnnots) this.page(page).runPageContents(dev, m);
      else this.list(page).run(dev, m);
      dev.close();
    } catch (e) {
      // Teilweise defekte Seiten zeigen, was sich zeichnen ließ.
      console.warn(`Seite ${page + 1}:`, e);
    } finally {
      dev.destroy();
    }
    return pix;
  }

  render(r: RenderRequest): RenderResult {
    const { m, w, h } = this.matrix(this.page(r.page).getBounds(), r.scale, r.rotation);
    const full: Rect = [0, 0, Math.max(1, Math.round(w)), Math.max(1, Math.round(h))];
    const c = r.clip ?? full;
    const box: Rect = [Math.max(0, c[0]), Math.max(0, c[1]), Math.min(full[2], c[2]), Math.min(full[3], c[3])];
    const pix = this.draw(r.page, m, box, r.hideAnnots);
    if (r.tint) {
      if (r.tint.invert) pix.invertLuminance();
      pix.tint(r.tint.black, r.tint.white);
    }
    const width = pix.getWidth();
    const height = pix.getHeight();
    const pixels = pix.getPixels().slice().buffer as ArrayBuffer;
    pix.destroy();
    return { width, height, pixels };
  }

  jpeg(page: number, dpi: number): ArrayBuffer {
    const { m, w, h } = this.matrix(this.page(page).getBounds(), dpi / 72, 0);
    const pix = new mupdf.Pixmap(mupdf.ColorSpace.DeviceRGB, [0, 0, Math.ceil(w), Math.ceil(h)], false);
    pix.clear(255);
    const dev = new mupdf.DrawDevice(Matrix.identity, pix);
    this.list(page).run(dev, m);
    dev.close();
    dev.destroy();
    const out = pix.asJPEG(90, false).slice().buffer as ArrayBuffer;
    pix.destroy();
    return out;
  }

  text(page: number): PageText {
    const hit = this.texts.get(page);
    if (hit) return hit;
    const st = this.page(page).toStructuredText("preserve-whitespace");
    const b = this.page(page).getBounds();
    let text = "";
    const boxes: number[] = [];
    st.walk({
      onChar(c: string, _o: unknown, _f: unknown, _s: number, q: mupdf.Quad) {
        const box = [
          Math.min(q[0], q[2], q[4], q[6]) - b[0], Math.min(q[1], q[3], q[5], q[7]) - b[1],
          Math.max(q[0], q[2], q[4], q[6]) - b[0], Math.max(q[1], q[3], q[5], q[7]) - b[1],
        ];
        text += c;
        for (let i = 0; i < c.length; i++) boxes.push(...box);
      },
      endLine() {
        const n = boxes.length;
        text += "\n";
        // Umbruch bekommt eine Null-Breite am Zeilenende.
        if (n) boxes.push(boxes[n - 2], boxes[n - 3], boxes[n - 2], boxes[n - 1]);
        else boxes.push(0, 0, 0, 0);
      },
    } as any);
    st.destroy();
    const res = { text, boxes: new Float32Array(boxes) };
    this.texts.set(page, res);
    if (this.texts.size > 400) this.texts.delete(this.texts.keys().next().value!);
    return res;
  }

  links(page: number): PageLink[] {
    const p = this.page(page);
    const b = p.getBounds();
    const out: PageLink[] = [];
    for (const l of p.getLinks()) {
      const r = l.getBounds();
      const rect: Rect = [r[0] - b[0], r[1] - b[1], r[2] - b[0], r[3] - b[1]];
      if (l.isExternal()) out.push({ rect, uri: l.getURI() });
      else {
        const d = this.dest(l);
        if (d) out.push({ rect, ...d });
      }
      l.destroy();
    }
    return out;
  }

  contentBox(page: number): Rect {
    const b = this.page(page).getBounds();
    const scale = Math.min(1, 400 / Math.max(b[2] - b[0], b[3] - b[1]));
    const { m, w, h } = this.matrix(b, scale, 0);
    const pix = this.draw(page, m, [0, 0, Math.ceil(w), Math.ceil(h)]);
    const px = pix.getPixels();
    const W = pix.getWidth();
    const H = pix.getHeight();
    let [x0, y0, x1, y1] = [W, H, 0, 0];
    for (let y = 0; y < H; y++)
      for (let x = 0; x < W; x++) {
        const i = (y * W + x) * 4;
        if (px[i] < 245 || px[i + 1] < 245 || px[i + 2] < 245) {
          if (x < x0) x0 = x;
          if (x > x1) x1 = x;
          if (y < y0) y0 = y;
          if (y > y1) y1 = y;
        }
      }
    pix.destroy();
    if (x1 <= x0 || y1 <= y0) return [0, 0, b[2] - b[0], b[3] - b[1]];
    return [x0 / scale, y0 / scale, (x1 + 1) / scale, (y1 + 1) / scale];
  }

  // ── Anmerkungen ──────────────────────────────────────────────────────

  private pdfPage(i: number) {
    if (!this.pdf) throw new Error("Anmerkungen gibt es nur in PDF-Dateien.");
    return this.page(i) as mupdf.PDFPage;
  }

  private describe(page: number, a: mupdf.PDFAnnotation, b: Rect): Annot {
    const type = a.getType();
    const r = a.getBounds();
    const quiet = <T>(f: () => T, d: T) => {
      try {
        return f();
      } catch {
        return d;
      }
    };
    const da = type === "FreeText" ? quiet(() => a.getDefaultAppearance(), null) : null;
    return {
      id: a.getObject().asIndirect(),
      page,
      type,
      rect: [r[0] - b[0], r[1] - b[1], r[2] - b[0], r[3] - b[1]],
      color: colorToHex(da ? da.color : quiet(() => a.getColor(), [])),
      contents: a.getContents(),
      author: a.hasAuthor() ? a.getAuthor() : "",
      opacity: quiet(() => a.getOpacity(), 1),
      borderWidth: a.hasBorder() ? quiet(() => a.getBorderWidth(), 1) : 0,
      fontSize: da?.size ?? 0,
      movable: ["Text", "FreeText", "Ink", "Square", "Circle", "Line", "Stamp"].includes(type),
      resizable: ["FreeText", "Square", "Circle", "Stamp"].includes(type),
    };
  }

  annots(page: number): Annot[] {
    if (!this.pdf) return [];
    const p = this.pdfPage(page);
    const b = p.getBounds();
    return p
      .getAnnotations()
      .filter((a) => a.getType() !== "Popup" && a.getType() !== "Link")
      .map((a) => this.describe(page, a, b));
  }

  private find(page: number, id: number) {
    return this.pdfPage(page).getAnnotations().find((a) => a.getObject().asIndirect() === id);
  }

  private edit<T>(name: string, page: number, fn: () => T): T {
    this.pdf!.beginOperation(name);
    let r: T;
    try {
      r = fn();
      this.pdf!.endOperation();
    } catch (e) {
      this.pdf!.abandonOperation();
      this.pages.drop(page);
      throw e;
    } finally {
      this.lists.drop(page);
    }
    return r;
  }

  addAnnot(n: NewAnnot): Annot {
    const p = this.pdfPage(n.page);
    const b = p.getBounds();
    const [ox, oy] = b;
    return this.edit(n.type, n.page, () => {
      const a = p.createAnnotation(n.type);
      const rgb = hexToRgb(n.color);
      const shift = (r: Rect): Rect => [r[0] + ox, r[1] + oy, r[2] + ox, r[3] + oy];
      if (n.type === "FreeText") a.setDefaultAppearance("Helv", n.fontSize ?? 12, rgb);
      else if (n.type !== "Stamp") a.setColor(rgb);
      if (n.lines) a.setQuadPoints(n.lines.map((r) => rectToQuad(shift(r))));
      if (n.rect) a.setRect(shift(n.rect));
      if (n.strokes) a.setInkList(n.strokes.map((s) => s.map(([x, y]) => [x + ox, y + oy])));
      if (n.line) {
        const [x0, y0, x1, y1] = n.line;
        a.setLine([x0 + ox, y0 + oy], [x1 + ox, y1 + oy]);
        if (n.arrow) a.setLineEndingStyles("None", "ClosedArrow");
      }
      if (n.image) a.setStampImage(new mupdf.Image(n.image));
      if (n.borderWidth !== undefined && a.hasBorder()) a.setBorderWidth(n.borderWidth);
      if (n.opacity !== undefined && n.opacity < 1) a.setOpacity(n.opacity);
      if (n.contents) a.setContents(n.contents);
      if (n.author && a.hasAuthor()) a.setAuthor(n.author);
      const now = new Date();
      a.setCreationDate(now);
      a.setModificationDate(now);
      a.update();
      return this.describe(n.page, a, b);
    });
  }

  patchAnnot(page: number, id: number, c: AnnotPatch): Annot | null {
    const p = this.pdfPage(page);
    const b = p.getBounds();
    const [ox, oy] = b;
    const a = this.find(page, id);
    if (!a) return null;
    return this.edit("Ändern", page, () => {
      const type = a.getType();
      if (type === "FreeText" && (c.color || c.fontSize)) {
        const da = a.getDefaultAppearance();
        a.setDefaultAppearance(da.font, c.fontSize ?? da.size, c.color ? hexToRgb(c.color) : da.color);
      } else if (c.color) a.setColor(hexToRgb(c.color));
      if (c.contents !== undefined) a.setContents(c.contents);
      if (c.opacity !== undefined) a.setOpacity(c.opacity);
      if (c.borderWidth !== undefined && a.hasBorder()) a.setBorderWidth(c.borderWidth);
      if (c.rect && a.hasRect()) a.setRect([c.rect[0] + ox, c.rect[1] + oy, c.rect[2] + ox, c.rect[3] + oy]);
      if (c.move) {
        const [dx, dy] = c.move;
        if (type === "Ink") a.setInkList(a.getInkList().map((s) => s.map(([x, y]) => [x + dx, y + dy])));
        else if (type === "Line") {
          const [s, e] = a.getLine();
          a.setLine([s[0] + dx, s[1] + dy], [e[0] + dx, e[1] + dy]);
        } else if (a.hasRect()) {
          const r = a.getRect();
          a.setRect([r[0] + dx, r[1] + dy, r[2] + dx, r[3] + dy]);
        }
      }
      a.setModificationDate(new Date());
      a.update();
      return this.describe(page, a, b);
    });
  }

  deleteAnnot(page: number, id: number) {
    const a = this.find(page, id);
    if (a) this.edit("Löschen", page, () => this.pdfPage(page).deleteAnnotation(a));
  }

  private afterTimeTravel() {
    this.lists.clear();
    this.pages.clear();
  }
  undo() {
    if (!this.pdf?.canUndo()) return;
    this.pages.clear();
    this.pdf.undo();
    this.afterTimeTravel();
  }
  redo() {
    if (!this.pdf?.canRedo()) return;
    this.pages.clear();
    this.pdf.redo();
    this.afterTimeTravel();
  }

  editState(): EditState {
    if (!this.pdf) return { dirty: false, canUndo: false, canRedo: false };
    return {
      dirty: this.unsaved || this.pdf.getJournal().position !== this.savedAt,
      canUndo: this.pdf.canUndo(),
      canRedo: this.pdf.canRedo(),
    };
  }

  /** Aktueller Stand als Datei. MuPDF kann ein Dokument nur einmal fehlerfrei
   *  inkrementell schreiben: Ein zweiter Lauf verlöre Änderungen oder ergäbe eine
   *  defekte Datei. Deshalb geht es danach mit dem frisch geschriebenen Stand weiter. */
  private snapshot(): ArrayBuffer {
    if (!this.pdf) throw new Error("Nur PDF-Dateien lassen sich speichern.");
    const dirty = this.editState().dirty;
    // Inkrementell bleibt das Original samt Signaturen Byte für Byte erhalten.
    const out = take(this.pdf.saveToBuffer(this.pdf.canBeSavedIncrementally() ? "incremental" : "compress"));
    const next = mupdf.Document.openDocument(out, "application/pdf");
    if (next.needsPassword() && !next.authenticatePassword(this.password)) {
      next.destroy();
      throw new Error("Die geschriebene Datei ließ sich nicht prüfen.");
    }
    if (next.countPages() !== this.count) {
      next.destroy();
      throw new Error("Die geschriebene Datei ist unvollständig.");
    }
    this.lists.clear();
    this.pages.clear();
    this.doc.destroy();
    this.doc = next;
    this.init();
    this.savedAt = this.pdf!.getJournal().position;
    this.unsaved = dirty;
    return out;
  }
  save(): ArrayBuffer {
    return this.snapshot();
  }
  /** Erst nach erfolgreichem Schreiben auf die Platte aufrufen. */
  markSaved() {
    this.unsaved = false;
  }

  /** Wie angezeigt, auch mit ungespeicherten Anmerkungen; das Original bleibt unberührt. */
  printPdf(pages: number[]): ArrayBuffer {
    if (!this.pdf) return this.writePdf(pages);
    const copy = mupdf.Document.openDocument(this.snapshot(), "application/pdf").asPDF()!;
    try {
      if (copy.needsPassword()) copy.authenticatePassword(this.password);
      copy.disableJS();
      copy.rearrangePages(pages);
      copy.bake(true, true);
      return take(copy.saveToBuffer("garbage,compress,encrypt=none"));
    } finally {
      copy.destroy();
    }
  }
  private writePdf(pages: number[]): ArrayBuffer {
    const buf = new mupdf.Buffer();
    const out = new mupdf.DocumentWriter(buf, "pdf", "compress");
    for (const i of pages) {
      const page = this.page(i);
      const dev = out.beginPage(page.getBounds());
      page.run(dev, mupdf.Matrix.identity);
      out.endPage();
    }
    out.close();
    return take(buf);
  }

  attachment(name: string): ArrayBuffer {
    const ref = this.pdf?.getEmbeddedFiles()[name];
    const buf = ref && this.pdf!.getEmbeddedFileContents(ref);
    if (!buf) throw new Error("Anhang nicht lesbar.");
    return buf.asUint8Array().slice().buffer as ArrayBuffer;
  }
}

function take(buf: mupdf.Buffer): ArrayBuffer {
  const out = buf.asUint8Array().slice().buffer as ArrayBuffer;
  buf.destroy();
  return out;
}

/** Baut ein PDF aus fertigen Seitenbildern (DjVu). */
export function pdfFromJpegs(images: ArrayBuffer[], dpi: number): ArrayBuffer {
  const pdf = new mupdf.PDFDocument();
  for (const data of images) {
    const img = new mupdf.Image(data);
    const [w, h] = [(img.getWidth() * 72) / dpi, (img.getHeight() * 72) / dpi];
    const res = pdf.newDictionary();
    const xo = pdf.newDictionary();
    xo.put("I", pdf.addImage(img));
    res.put("XObject", xo);
    pdf.insertPage(-1, pdf.addPage([0, 0, w, h], 0, res, `q ${w} 0 0 ${h} 0 0 cm /I Do Q`));
    img.destroy();
  }
  return take(pdf.saveToBuffer("compress"));
}
