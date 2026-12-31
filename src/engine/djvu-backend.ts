import DjVuDocument from "../vendor/djvu/DjVuDocument.js";
import type { Backend } from "./backend.ts";
import type { DocInfo, OutlineNode, PageLink, PageText, Rect, RenderRequest, RenderResult } from "./types.ts";

interface Zone {
  x: number;
  y: number;
  width: number;
  height: number;
  text: string;
}

export class DjvuBackend implements Backend {
  private doc: any;
  private dims: { width: number; height: number; dpi: number }[];
  private cache = new Map<number, OffscreenCanvas>();

  constructor(data: ArrayBuffer) {
    this.doc = new (DjVuDocument as any)(data);
    if (!this.doc.isBundled()) throw new Error("Mehrteilige (indirekte) DjVu-Dateien werden nicht unterstützt.");
    this.dims = this.doc.getPagesSizes();
  }
  needsPassword() {
    return false;
  }
  unlock() {
    return true;
  }
  relayout() {}

  measure(from: number, to: number) {
    const out = new Float32Array((to - from) * 2);
    for (let i = from; i < to; i++) {
      const d = this.dims[i];
      const k = 72 / (d.dpi || 300);
      out.set([d.width * k, d.height * k], (i - from) * 2);
    }
    return out;
  }

  info(): DocInfo {
    const n = this.dims.length;
    const conv = (items: any[] | null): OutlineNode[] =>
      (items ?? []).map((o) => ({
        title: o.description || "–",
        page: (this.doc.getPageNumberByUrl(o.url) ?? 0) - 1,
        children: conv(o.children),
      }));
    let outline: OutlineNode[] = [];
    try {
      outline = conv(this.doc.getContents());
    } catch {
      /* defektes Verzeichnis */
    }
    return {
      pageCount: n, sizes: this.measure(0, n), measured: n, kind: "djvu", format: "DjVu", meta: {},
      outline, attachments: [], canCopy: true, canPrint: true, canAnnotate: false,
    };
  }

  private image(page: number): OffscreenCanvas {
    const hit = this.cache.get(page);
    if (hit) return hit;
    const p = this.doc.getPageUnsafe(page + 1);
    const img: ImageData = p.getImageData();
    p.reset();
    const c = new OffscreenCanvas(img.width, img.height);
    c.getContext("2d")!.putImageData(img, 0, 0);
    this.cache.set(page, c);
    if (this.cache.size > 4) this.cache.delete(this.cache.keys().next().value!);
    return c;
  }

  private draw(r: RenderRequest) {
    const src = this.image(r.page);
    const [pw, ph] = this.measure(r.page, r.page + 1);
    const w = pw * r.scale;
    const h = ph * r.scale;
    const turned = r.rotation % 180 !== 0;
    const full = [0, 0, Math.max(1, Math.round(turned ? h : w)), Math.max(1, Math.round(turned ? w : h))];
    const c = r.clip ?? full;
    const x0 = Math.max(0, Math.floor(c[0]));
    const y0 = Math.max(0, Math.floor(c[1]));
    const out = new OffscreenCanvas(
      Math.max(1, Math.min(full[2], Math.ceil(c[2])) - x0),
      Math.max(1, Math.min(full[3], Math.ceil(c[3])) - y0),
    );
    const g = out.getContext("2d")!;
    g.fillStyle = "#fff";
    g.fillRect(0, 0, out.width, out.height);
    g.imageSmoothingQuality = "high";
    g.translate(-x0, -y0);
    if (r.rotation === 90) g.transform(0, 1, -1, 0, h, 0);
    else if (r.rotation === 180) g.transform(-1, 0, 0, -1, w, h);
    else if (r.rotation === 270) g.transform(0, -1, 1, 0, 0, w);
    g.drawImage(src, 0, 0, w, h);
    return out;
  }

  render(r: RenderRequest): RenderResult {
    const c = this.draw(r);
    const img = c.getContext("2d")!.getImageData(0, 0, c.width, c.height);
    if (r.tint) {
      const { black, white, invert } = r.tint;
      const px = img.data;
      for (let ch = 0; ch < 3; ch++) {
        const sh = 16 - ch * 8;
        const lo = (black >> sh) & 255;
        const hi = (white >> sh) & 255;
        const lut = Uint8ClampedArray.from({ length: 256 }, (_, v) => lo + ((hi - lo) * (invert ? 255 - v : v)) / 255);
        for (let i = ch; i < px.length; i += 4) px[i] = lut[px[i]];
      }
    }
    return { width: c.width, height: c.height, pixels: img.data.buffer as ArrayBuffer };
  }

  async jpeg(page: number, dpi: number) {
    const c = this.draw({ page, scale: dpi / 72, rotation: 0 });
    return (await c.convertToBlob({ type: "image/jpeg", quality: 0.9 })).arrayBuffer();
  }

  text(page: number): PageText {
    const p = this.doc.getPageUnsafe(page + 1);
    let zones: Zone[] = [];
    try {
      zones = p.getNormalizedTextZones() ?? [];
    } catch {
      /* ohne Textebene */
    }
    const k = 72 / (this.dims[page].dpi || 300);
    let text = "";
    const boxes: number[] = [];
    let last: Zone | null = null;
    for (const z of zones) {
      if (last) {
        const newLine = z.y > last.y + last.height * 0.6 || z.x < last.x;
        text += newLine ? "\n" : " ";
        boxes.push((last.x + last.width) * k, last.y * k, (newLine ? last.x + last.width : z.x) * k, (last.y + last.height) * k);
      }
      const t = z.text.replace(/\s+$/, "");
      const step = z.width / Math.max(1, t.length);
      for (let i = 0; i < t.length; i++)
        boxes.push((z.x + i * step) * k, z.y * k, (z.x + (i + 1) * step) * k, (z.y + z.height) * k);
      text += t;
      last = z;
    }
    p.reset();
    return { text, boxes: new Float32Array(boxes) };
  }

  links(): PageLink[] {
    return [];
  }

  contentBox(page: number): Rect {
    const [w, h] = this.measure(page, page + 1);
    return [0, 0, w, h];
  }
}
