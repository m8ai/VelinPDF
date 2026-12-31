import { Cancelled, Priority, type Engine } from "../engine/client.ts";
import type {
  Annot, AnnotKind, DocInfo, NewAnnot, PageLink, PageText, PageTint, Rect, Rotation,
} from "../engine/types.ts";
import {
  buildRows, caretAt, charAt, inside, lineAt, normRect, rangeRects, rotatePoint, rotateRect,
  unrotatePoint, wordAt, type Pt, type Spread,
} from "./geometry.ts";

export type Zoom = number | "page" | "width" | "content";
export type Tool = "select" | "arrow" | AnnotKind;

export interface ViewOptions {
  spread: Spread;
  continuous: boolean;
  rtl: boolean;
  zoom: Zoom;
  rotation: Rotation;
  tint: PageTint | null;
  gap: number;
  showLinks: boolean;
  hideAnnots: boolean;
}

export interface Location {
  page: number;
  fx: number; // Anteil der gedrehten Seite
  fy: number;
}

interface Caret {
  page: number;
  i: number;
}
export interface Selection {
  text: string;
  ranges: { page: number; from: number; to: number }[];
  /** Fensterkoordinaten der letzten Zeile, für das Kontextfeld. */
  anchor: DOMRect;
}

export interface ToolStyle {
  color: string;
  width: number;
  fontSize: number;
}

export interface ViewerEvents {
  moved(page: number, scale: number): void;
  selected(sel: Selection | null): void;
  areaSelected(page: number, rect: Rect, anchor: DOMRect): void;
  annotSelected(a: Annot | null, anchor: DOMRect | null): void;
  createAnnot(a: NewAnnot): Promise<void>;
  moveAnnot(a: Annot, change: { move?: Pt; rect?: Rect }): Promise<void>;
  link(l: PageLink): void;
  jumped(from: Location): void;
  zoomed(): void;
  doubleClick(page: number, p: Pt): boolean;
  background(e: PointerEvent): boolean;
  activity(): void;
}

interface PageView {
  page: number;
  el: HTMLDivElement;
  marks: HTMLDivElement;
  base: HTMLCanvasElement | null;
  detail: HTMLCanvasElement | null;
  baseKey: string;
  detailKey: string;
  baseJob: AbortController | null;
  detailJob: AbortController | null;
  text: PageText | null;
  links: PageLink[];
  annots: Annot[];
  loaded: boolean;
}

interface Row {
  pages: number[];
  y: number;
  h: number;
  w: number;
  scale: number; // CSS-Pixel je Punkt
}

const PX = 96 / 72;
const PAD = 20;
const MAX_BASE = 10e6; // Pixel je Grundbild; darüber übernimmt das Detailbild
const MAX_HEIGHT = 12e6; // Browser begrenzen die Höhe scrollbarer Flächen
export const MIN_ZOOM = 0.08;
export const MAX_ZOOM = 64;
const MARKUP: Tool[] = ["Highlight", "Underline", "StrikeOut", "Squiggly"];

const div = (cls: string) => {
  const d = document.createElement("div");
  d.className = cls;
  return d;
};

export class Viewer {
  readonly el = div("viewer");
  private content = div("viewer-content");
  private rows: Row[] = [];
  private rowOf: number[] = [];
  private views = new Map<number, PageView>();
  private contentBoxes = new Map<number, Rect>();
  private viewW = 0;
  private viewH = 0;
  private contentW = 0;
  private flat = false; // nur eine Reihe sichtbar
  private flatRow = 0;
  private current = 0;
  private holdCurrent = 0;
  private settleTimer = 0;
  private frame = 0;
  private rev = 0;
  private pageRev = new Map<number, number>();
  private ro: ResizeObserver;
  private disposed = false;
  private wheelAcc = 0;
  private wheelAt = 0;
  private lastDown = { t: 0, x: 0, y: 0, n: 0 };

  private selA: Caret | null = null;
  private selB: Caret | null = null;
  private hits = new Map<number, [number, number][]>();
  private activeHit: { page: number; i: number } | null = null;
  private spoken: { page: number; from: number; to: number } | null = null;
  private flash: { page: number; rect: Rect } | null = null;
  private pickedAnnot: { page: number; id: number } | null = null;

  tool: Tool = "select";
  style: ToolStyle = { color: "#ffd84d", width: 2, fontSize: 14 };
  editable = false;

  private engine: Engine;
  private info: DocInfo;
  opts: ViewOptions;
  private on: ViewerEvents;

  constructor(engine: Engine, info: DocInfo, opts: ViewOptions, on: ViewerEvents) {
    this.engine = engine;
    this.info = info;
    this.opts = opts;
    this.on = on;
    this.el.tabIndex = 0;
    this.el.append(this.content);
    this.el.addEventListener("scroll", this.onScroll, { passive: true });
    this.el.addEventListener("wheel", this.onWheel, { passive: false });
    this.el.addEventListener("pointerdown", this.onDown);
    this.el.addEventListener("pointermove", this.onHover);
    this.el.addEventListener("dblclick", this.onDouble);
    // Trackpad-Zoom in WKWebView (macOS) kommt als Gesture-Event.
    let base = 1;
    this.el.addEventListener("gesturestart", (e: any) => {
      e.preventDefault();
      base = this.scale;
    });
    this.el.addEventListener("gesturechange", (e: any) => {
      e.preventDefault();
      this.zoomTo(base * e.scale, e.clientX, e.clientY);
    });
    this.ro = new ResizeObserver(() => {
      const { clientWidth: w, clientHeight: h } = this.el;
      if (!w || !h || (w === this.viewW && h === this.viewH)) return;
      const loc = this.viewW ? this.location() : null;
      this.viewW = w;
      this.viewH = h;
      this.layout(loc);
      if (this.pending) {
        const p = this.pending;
        this.pending = null;
        p();
      }
    });
    this.ro.observe(this.el);
    void this.measureRest();
  }

  private pending: (() => void) | null = null;
  /** Führt `fn` aus, sobald die Ansicht eine Größe hat. */
  whenReady(fn: () => void) {
    if (this.viewW) fn();
    else this.pending = fn;
  }

  destroy() {
    this.disposed = true;
    this.ro.disconnect();
    clearTimeout(this.settleTimer);
    cancelAnimationFrame(this.frame);
    for (const v of this.views.values()) this.dropView(v);
    this.el.remove();
  }

  private async measureRest() {
    const { info } = this;
    const step = 150;
    let changed = false;
    for (let a = info.measured; a < info.pageCount; a += step) {
      const b = Math.min(info.pageCount, a + step);
      let part: Float32Array;
      try {
        part = await this.engine.measure(a, b);
      } catch {
        return;
      }
      if (this.disposed || this.info !== info) return;
      for (let i = 0; i < part.length; i++) if (Math.abs(info.sizes[a * 2 + i] - part[i]) > 0.5) changed = true;
      info.sizes.set(part, a * 2);
      info.measured = b;
    }
    if (changed) this.layout(this.location());
  }

  // ── Layout ───────────────────────────────────────────────────────────

  private dims(page: number): Pt {
    const w = this.info.sizes[page * 2];
    const h = this.info.sizes[page * 2 + 1];
    return this.opts.rotation % 180 ? [h, w] : [w, h];
  }

  private rowScale(pages: number[]): number {
    const { zoom } = this.opts;
    if (typeof zoom === "number") return zoom * PX;
    let w = 0;
    let h = 0;
    for (const p of pages) {
      const box = zoom === "content" ? this.contentBoxes.get(p) : null;
      const [pw, ph] = this.dims(p);
      if (box) {
        const r = rotateRect(box, this.info.sizes[p * 2], this.info.sizes[p * 2 + 1], this.opts.rotation);
        w += r[2] - r[0] + 8;
      } else w += pw;
      h = Math.max(h, ph);
    }
    const slim = this.opts.gap === 0 || this.presenting;
    const availW = this.viewW - (slim ? 0 : PAD * 2) - this.opts.gap * (pages.length - 1);
    const availH = this.viewH - (slim ? 0 : PAD * 2);
    const fitW = availW / w;
    const s = zoom === "page" ? Math.min(fitW, availH / h) : fitW;
    return Math.min(MAX_ZOOM * PX, Math.max(MIN_ZOOM * PX, s));
  }

  presenting = false;

  private layout(anchor: Location | null) {
    if (!this.viewW) return;
    const t = this.opts.tint;
    const paper = t ? (t.invert ? t.black : t.white) : 0xffffff;
    this.el.style.setProperty("--paper", `#${paper.toString(16).padStart(6, "0")}`);
    const groups = buildRows(this.info.pageCount, this.opts.spread);
    let y = this.presenting ? 0 : PAD;
    let maxW = 0;
    this.rowOf = [];
    this.rows = groups.map((pages, i) => {
      const scale = this.rowScale(pages);
      let w = this.opts.gap * (pages.length - 1);
      let h = 0;
      for (const p of pages) {
        this.rowOf[p] = i;
        const [pw, ph] = this.dims(p);
        w += pw * scale;
        h = Math.max(h, ph * scale);
      }
      const row = { pages, y, h, w, scale };
      y += h + this.opts.gap;
      maxW = Math.max(maxW, w);
      return row;
    });
    this.flat = !this.opts.continuous || y > MAX_HEIGHT;
    if (this.flat) {
      if (anchor) this.flatRow = this.rowOf[anchor.page] ?? 0;
      this.flatRow = Math.min(this.flatRow, this.rows.length - 1);
      const row = this.rows[this.flatRow];
      if (row) {
        const pad = this.presenting ? 0 : PAD;
        row.y = Math.max(pad, (this.viewH - row.h) / 2);
        y = row.y + row.h + pad;
        maxW = row.w;
      }
    } else y += PAD - this.opts.gap;
    this.contentW = Math.max(this.viewW, maxW + (this.presenting ? 0 : PAD * 2));
    this.content.style.width = `${this.contentW}px`;
    this.content.style.height = `${Math.max(y, this.viewH)}px`;
    if (anchor) this.scrollToLocation(anchor);
    else if (this.opts.zoom === "content") this.centerContent();
    this.update();
    this.settle();
  }

  /** Lage einer Seite in Inhaltskoordinaten. */
  private frameOf(page: number): Rect {
    const row = this.rows[this.rowOf[page]];
    const order = this.opts.rtl ? [...row.pages].reverse() : row.pages;
    let x = (this.contentW - row.w) / 2;
    for (const p of order) {
      const [w, h] = this.dims(p);
      if (p === page) {
        const top = row.y + (row.h - h * row.scale) / 2;
        return [x, top, x + w * row.scale, top + h * row.scale];
      }
      x += w * row.scale + this.opts.gap;
    }
    return [0, 0, 0, 0];
  }

  get scale(): number {
    return (this.rows[this.rowOf[this.current]]?.scale ?? PX) / PX;
  }
  get page(): number {
    return this.current;
  }

  /** Ort oben in der Mitte des Fensters. */
  location(): Location {
    return this.locate(this.viewW / 2, 0) ?? { page: this.current, fx: 0.5, fy: 0 };
  }

  /** Nächstgelegene Seitenstelle zu einem Punkt relativ zum Viewer. */
  private locate(vx: number, vy: number): Location | null {
    if (!this.rows.length) return null;
    const x = this.el.scrollLeft + vx;
    const y = this.el.scrollTop + vy;
    const row = this.rows[this.flat ? this.flatRow : this.rowAt(y)];
    let best: Location | null = null;
    let bestD = Infinity;
    for (const p of row.pages) {
      const f = this.frameOf(p);
      const d = x < f[0] ? f[0] - x : x > f[2] ? x - f[2] : 0;
      if (d < bestD) {
        bestD = d;
        best = { page: p, fx: (x - f[0]) / (f[2] - f[0]), fy: (y - f[1]) / (f[3] - f[1]) };
      }
    }
    return best;
  }

  private rowAt(y: number): number {
    let lo = 0;
    let hi = this.rows.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.rows[mid].y - this.opts.gap <= y) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }

  scrollToLocation(l: Location, vx = this.viewW / 2, vy = 0) {
    const row = this.rowOf[l.page];
    if (row === undefined) return;
    if (this.flat && row !== this.flatRow) {
      this.flatRow = row;
      this.layout(l);
      return;
    }
    this.holdCurrent = 0;
    const f = this.frameOf(l.page);
    this.el.scrollTo({
      left: f[0] + l.fx * (f[2] - f[0]) - vx,
      top: f[1] + l.fy * (f[3] - f[1]) - vy,
      behavior: "instant",
    });
  }

  setOptions(o: Partial<ViewOptions>) {
    const loc = this.location();
    Object.assign(this.opts, o);
    if (this.opts.zoom === "content") void this.loadContentBoxes();
    this.layout(loc);
    this.on.moved(this.current, this.scale);
  }

  setPresenting(on: boolean) {
    this.presenting = on;
    this.el.classList.toggle("presenting", on);
  }

  private async loadContentBoxes() {
    const row = this.rows[this.rowOf[this.current]];
    const need = (row?.pages ?? [this.current]).filter((p) => !this.contentBoxes.has(p));
    if (!need.length) return;
    try {
      for (const p of need) this.contentBoxes.set(p, await this.engine.contentBox(p));
    } catch {
      return;
    }
    if (!this.disposed && this.opts.zoom === "content") {
      this.layout(this.location());
      this.centerContent();
    }
  }
  private centerContent() {
    const box = this.contentBoxes.get(this.current);
    if (!box) return;
    const f = this.frameOf(this.current);
    const s = this.rows[this.rowOf[this.current]].scale;
    const r = rotateRect(box, this.info.sizes[this.current * 2], this.info.sizes[this.current * 2 + 1], this.opts.rotation);
    this.el.scrollLeft = f[0] + ((r[0] + r[2]) / 2) * s - this.viewW / 2;
  }

  /** Nach Neulayout eines E-Books: neue Seitenzahl, gleiche Stelle. */
  replaceInfo(info: DocInfo, loc: Location) {
    this.info = info;
    this.contentBoxes.clear();
    this.clearSelection();
    this.hits.clear();
    this.activeHit = null;
    this.rev++;
    for (const v of [...this.views.values()]) this.dropView(v);
    this.layout({ ...loc, page: Math.min(loc.page, info.pageCount - 1) });
    void this.measureRest();
  }

  zoomTo(z: Zoom, clientX?: number, clientY?: number) {
    const r = this.el.getBoundingClientRect();
    const vx = clientX === undefined ? this.viewW / 2 : clientX - r.left;
    const vy = clientY === undefined ? this.viewH / 2 : clientY - r.top;
    const at = this.locate(vx, vy);
    this.opts.zoom = typeof z === "number" ? Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z)) : z;
    if (z === "content") void this.loadContentBoxes();
    if (typeof z === "number" && at) {
      this.layout(null);
      this.scrollToLocation(at, vx, vy);
      this.update();
    } else this.layout(this.location());
    this.on.zoomed();
    this.on.moved(this.current, this.scale);
  }

  // ── Navigation ───────────────────────────────────────────────────────

  goTo(page: number, o: { y?: number; jump?: boolean; smooth?: boolean } = {}) {
    page = Math.min(this.info.pageCount - 1, Math.max(0, page));
    if (o.jump) this.on.jumped(this.location());
    const row = this.rowOf[page];
    if (row === undefined) return;
    if (this.flat && row !== this.flatRow) {
      this.flatRow = row;
      this.layout(null);
      this.el.scrollTop = 0;
    }
    const f = this.frameOf(page);
    let top = f[1] - (this.presenting ? 0 : Math.min(PAD, this.opts.gap || 0) / 2);
    if (o.y !== undefined) {
      const [w, h] = [this.info.sizes[page * 2], this.info.sizes[page * 2 + 1]];
      top = f[1] + rotatePoint([0, o.y], w, h, this.opts.rotation)[1] * this.rows[row].scale - 24;
    }
    this.current = page;
    this.holdCurrent = performance.now() + (o.smooth ? 600 : 120);
    this.el.scrollTo({ top, behavior: o.smooth ? "smooth" : "instant" });
    this.update();
    this.settle();
    this.on.moved(page, this.scale);
  }

  step(dir: 1 | -1) {
    const row = Math.min(this.rows.length - 1, Math.max(0, this.rowOf[this.current] + dir));
    this.goTo(this.rows[row].pages[0]);
  }

  /** Blättert um eine Fensterhöhe weiter, im Einzelseitenmodus auch umbrechend. */
  scrollScreen(dir: 1 | -1, amount = 0.9) {
    const max = this.el.scrollHeight - this.viewH;
    const at = this.el.scrollTop;
    if (this.flat && ((dir > 0 && at >= max - 2) || (dir < 0 && at <= 2))) {
      const before = this.flatRow;
      this.step(dir);
      if (dir < 0 && before !== this.flatRow) this.el.scrollTop = this.el.scrollHeight;
      return;
    }
    this.el.scrollBy({ top: dir * this.viewH * amount, behavior: "smooth" });
  }

  reveal(page: number, rect: Rect) {
    const f0 = this.frameOf(page);
    const cur = this.cssRect(page, rect);
    const top = f0[1] + cur[1];
    const visible =
      (!this.flat || this.rowOf[page] === this.flatRow) &&
      top > this.el.scrollTop + 60 && top + cur[3] - cur[1] < this.el.scrollTop + this.viewH - 100;
    if (visible) return;
    this.goTo(page);
    const f = this.frameOf(page);
    const r = this.cssRect(page, rect);
    this.el.scrollTo({ top: f[1] + r[1] - this.viewH / 3, behavior: "instant" });
    if (r[2] - r[0] < this.viewW) {
      const left = f[0] + r[0];
      if (left < this.el.scrollLeft || f[0] + r[2] > this.el.scrollLeft + this.viewW) this.el.scrollLeft = left - 80;
    }
    this.update();
  }

  flashRect(page: number, rect: Rect) {
    this.flash = { page, rect };
    this.reveal(page, rect);
    this.repaintMarks(page);
    setTimeout(() => {
      this.flash = null;
      this.repaintMarks(page);
    }, 1800);
  }

  private onScroll = () => {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.update();
      this.settle();
    });
  };

  private onWheel = (e: WheelEvent) => {
    this.on.activity();
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      const d = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
      this.zoomTo(this.scale * Math.exp(-Math.max(-60, Math.min(60, d)) * 0.005), e.clientX, e.clientY);
      return;
    }
    if (!this.flat || Math.abs(e.deltaY) < Math.abs(e.deltaX)) return;
    const max = this.el.scrollHeight - this.viewH;
    const edge = e.deltaY > 0 ? this.el.scrollTop >= max - 2 : this.el.scrollTop <= 2;
    if (!edge) {
      this.wheelAcc = 0;
      return;
    }
    e.preventDefault();
    const now = performance.now();
    if (now - this.wheelAt < 260) return; // Nachlauf des Trackpads schlucken
    this.wheelAcc += e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
    if (Math.abs(this.wheelAcc) < 50) return;
    const dir = this.wheelAcc > 0 ? 1 : -1;
    this.wheelAcc = 0;
    this.wheelAt = now;
    const before = this.flatRow;
    this.step(dir);
    if (dir < 0 && before !== this.flatRow) this.el.scrollTop = this.el.scrollHeight;
  };

  // ── Sichtbare Seiten und Rendern ─────────────────────────────────────

  private visibleRows(margin: number): [number, number] {
    if (!this.rows.length) return [0, -1];
    if (this.flat) return [this.flatRow, this.flatRow];
    const top = this.el.scrollTop - margin;
    const bottom = this.el.scrollTop + this.viewH + margin;
    const a = this.rowAt(Math.max(0, top));
    let b = a;
    while (b + 1 < this.rows.length && this.rows[b + 1].y < bottom) b++;
    return [a, b];
  }

  private update() {
    if (!this.viewW || this.disposed) return;
    const [a, b] = this.visibleRows(this.viewH * 0.8);
    const keep = new Set<number>();
    for (let r = a; r <= b; r++) for (const p of this.rows[r].pages) keep.add(p);
    for (const v of [...this.views.values()]) if (!keep.has(v.page)) this.dropView(v);
    for (const p of keep) {
      const v = this.views.get(p) ?? this.makeView(p);
      const f = this.frameOf(p);
      const s = v.el.style;
      s.transform = `translate(${f[0]}px, ${f[1]}px)`;
      const w = `${f[2] - f[0]}px`;
      const h = `${f[3] - f[1]}px`;
      if (s.width !== w || s.height !== h) {
        s.width = w;
        s.height = h;
        this.paintMarks(v);
      }
    }
    if (performance.now() > this.holdCurrent) {
      const max = this.el.scrollHeight - this.viewH;
      let row = this.flat ? this.flatRow : this.rowAt(this.el.scrollTop + this.viewH * 0.4);
      if (!this.flat && max > 0 && this.el.scrollTop >= max - 1) row = this.rows.length - 1;
      const pages = this.rows[row]?.pages ?? [0];
      if (!pages.includes(this.current)) {
        this.current = pages[0];
        this.on.moved(this.current, this.scale);
        if (this.opts.zoom === "content") void this.loadContentBoxes();
      }
    }
  }

  private makeView(page: number): PageView {
    const el = div("page");
    el.setAttribute("role", "img");
    el.setAttribute("aria-label", `${page + 1}`);
    const marks = div("marks");
    el.append(marks);
    const v: PageView = {
      page, el, marks, base: null, detail: null, baseKey: "", detailKey: "", baseJob: null,
      detailJob: null, text: null, links: [], annots: [], loaded: false,
    };
    this.views.set(page, v);
    this.content.append(el);
    return v;
  }

  private dropView(v: PageView) {
    v.baseJob?.abort();
    v.detailJob?.abort();
    // Größe 0 gibt den Bildspeicher sofort frei, statt auf die GC zu warten.
    for (const c of [v.base, v.detail]) if (c) c.width = c.height = 0;
    v.el.remove();
    this.views.delete(v.page);
  }

  private settle() {
    clearTimeout(this.settleTimer);
    this.settleTimer = window.setTimeout(() => this.renderVisible(), 50);
  }

  private renderVisible() {
    if (this.disposed) return;
    const [a, b] = this.visibleRows(0);
    const dpr = window.devicePixelRatio || 1;
    for (const v of this.views.values()) {
      const r = this.rowOf[v.page];
      const visible = r >= a && r <= b;
      this.renderBase(v, visible ? Priority.visible : Priority.nearby, dpr);
      if (visible) {
        this.renderDetail(v, dpr);
        if (!v.loaded) void this.loadExtras(v);
      }
    }
  }

  private keyFor(page: number) {
    const t = this.opts.tint;
    return `${this.opts.rotation}|${t ? `${t.invert}${t.black},${t.white}` : ""}|${this.rev}.${this.pageRev.get(page) ?? 0}|${this.opts.hideAnnots}`;
  }

  private renderBase(v: PageView, priority: number, dpr: number) {
    const [w, h] = this.dims(v.page);
    const want = this.rows[this.rowOf[v.page]].scale * dpr;
    const scale = Math.min(want, Math.sqrt(MAX_BASE / (w * h)));
    const key = `${scale.toFixed(4)}|${this.keyFor(v.page)}`;
    if (v.baseKey === key) return;
    v.baseJob?.abort();
    const job = (v.baseJob = new AbortController());
    v.baseKey = key;
    this.engine
      .render({ page: v.page, scale, rotation: this.opts.rotation, tint: this.opts.tint, hideAnnots: this.opts.hideAnnots }, priority, job.signal)
      .then((r) => {
        if (job.signal.aborted) return;
        const old = v.base;
        v.base = toCanvas(r.width, r.height, r.pixels, "base");
        v.el.prepend(v.base);
        if (old) {
          old.remove();
          old.width = old.height = 0;
        }
        v.el.classList.add("ready");
      })
      .catch((e) => {
        if (e instanceof Cancelled || job.signal.aborted) return;
        v.baseKey = "";
        v.el.classList.add("failed");
        console.error(e);
      });
  }

  private renderDetail(v: PageView, dpr: number) {
    const [w, h] = this.dims(v.page);
    const css = this.rows[this.rowOf[v.page]].scale;
    const scale = css * dpr;
    const dropDetail = () => {
      v.detailJob?.abort();
      v.detail?.remove();
      v.detail = null;
      v.detailKey = "";
    };
    if (scale <= Math.sqrt(MAX_BASE / (w * h)) + 1e-6) return dropDetail();
    const f = this.frameOf(v.page);
    const m = 160;
    const clip: Rect = [
      Math.floor(Math.max(0, this.el.scrollLeft - f[0] - m) * dpr),
      Math.floor(Math.max(0, this.el.scrollTop - f[1] - m) * dpr),
      Math.ceil(Math.min(f[2] - f[0], this.el.scrollLeft - f[0] + this.viewW + m) * dpr),
      Math.ceil(Math.min(f[3] - f[1], this.el.scrollTop - f[1] + this.viewH + m) * dpr),
    ];
    if (clip[2] <= clip[0] || clip[3] <= clip[1]) return dropDetail();
    const key = `${scale.toFixed(4)}|${clip}|${this.keyFor(v.page)}`;
    if (v.detailKey === key) return;
    v.detailJob?.abort();
    const job = (v.detailJob = new AbortController());
    v.detailKey = key;
    this.engine
      .render({ page: v.page, scale, rotation: this.opts.rotation, tint: this.opts.tint, clip, hideAnnots: this.opts.hideAnnots }, Priority.visible, job.signal)
      .then((r) => {
        if (job.signal.aborted) return;
        v.detail?.remove();
        const c = toCanvas(r.width, r.height, r.pixels, "detail");
        const W = f[2] - f[0];
        const H = f[3] - f[1];
        // In Prozent, damit das Bild beim Weiterzoomen mitwächst.
        c.style.left = `${(clip[0] / dpr / W) * 100}%`;
        c.style.top = `${(clip[1] / dpr / H) * 100}%`;
        c.style.width = `${(r.width / dpr / W) * 100}%`;
        c.style.height = `${(r.height / dpr / H) * 100}%`;
        v.detail = c;
        v.marks.before(c);
      })
      .catch(() => (v.detailKey = ""));
  }

  private async loadExtras(v: PageView) {
    v.loaded = true;
    try {
      const [text, links, annots] = await Promise.all([
        this.engine.text(v.page),
        this.engine.links(v.page),
        this.info.canAnnotate ? this.engine.annots(v.page) : [],
      ]);
      Object.assign(v, { text, links, annots });
      this.paintMarks(v);
    } catch (e) {
      if (!(e instanceof Cancelled)) console.warn(e);
    }
  }

  /** Nach Änderungen an Anmerkungen; ohne Seite: alles neu. */
  async refresh(page?: number) {
    if (page === undefined) this.rev++;
    else this.pageRev.set(page, (this.pageRev.get(page) ?? 0) + 1);
    for (const v of this.views.values()) {
      if (page !== undefined && v.page !== page) continue;
      if (this.info.canAnnotate) {
        v.annots = await this.engine.annots(v.page).catch(() => []);
        this.paintMarks(v);
      }
    }
    this.renderVisible();
  }

  // ── Markierungsebene ─────────────────────────────────────────────────

  private cssRect(page: number, r: Rect): Rect {
    const s = this.rows[this.rowOf[page]].scale;
    const t = rotateRect(r, this.info.sizes[page * 2], this.info.sizes[page * 2 + 1], this.opts.rotation);
    return [t[0] * s, t[1] * s, t[2] * s, t[3] * s];
  }

  private repaintMarks(page?: number) {
    for (const v of this.views.values()) if (page === undefined || v.page === page) this.paintMarks(v);
  }

  private paintMarks(v: PageView) {
    const frag = document.createDocumentFragment();
    const add = (r: Rect, cls: string) => {
      const c = this.cssRect(v.page, r);
      const d = div(cls);
      d.style.cssText = `left:${c[0]}px;top:${c[1]}px;width:${c[2] - c[0]}px;height:${c[3] - c[1]}px`;
      frag.append(d);
      return d;
    };
    if (this.opts.showLinks) for (const l of v.links) add(l.rect, "mark-link");
    if (v.text) {
      const t = v.text;
      const hits = this.hits.get(v.page) ?? [];
      hits.forEach(([a, b], i) => {
        const active = this.activeHit?.page === v.page && this.activeHit.i === i;
        for (const r of rangeRects(t, a, b)) add(r, active ? "mark-hit active" : "mark-hit");
      });
      const sel = this.rangeOn(v.page, t.text.length);
      if (sel) for (const r of rangeRects(t, sel[0], sel[1])) add(r, "mark-sel");
      if (this.spoken?.page === v.page)
        for (const r of rangeRects(t, this.spoken.from, this.spoken.to)) add(r, "mark-speech");
    }
    if (this.flash?.page === v.page) add(this.flash.rect, "mark-flash");
    if (this.pickedAnnot?.page === v.page) {
      const a = v.annots.find((x) => x.id === this.pickedAnnot!.id);
      if (a) {
        const box = add(a.rect, "mark-annot");
        if (a.resizable) box.append(div("handle"));
      }
    }
    v.marks.replaceChildren(frag);
  }

  setHits(hits: Map<number, [number, number][]>, active: { page: number; i: number } | null) {
    this.hits = hits;
    this.activeHit = active;
    this.repaintMarks();
  }
  async revealHit(page: number, range: [number, number]) {
    const t = await this.engine.text(page);
    const r = rangeRects(t, range[0], range[1])[0];
    if (r) this.reveal(page, r);
    else this.goTo(page);
  }
  setSpoken(s: { page: number; from: number; to: number } | null) {
    this.spoken = s;
    this.repaintMarks();
  }

  // ── Textauswahl ──────────────────────────────────────────────────────

  private ordered(): [Caret, Caret] | null {
    const { selA: a, selB: b } = this;
    if (!a || !b || (a.page === b.page && a.i === b.i)) return null;
    return a.page < b.page || (a.page === b.page && a.i < b.i) ? [a, b] : [b, a];
  }
  private rangeOn(page: number, len: number): [number, number] | null {
    const o = this.ordered();
    if (!o || page < o[0].page || page > o[1].page) return null;
    return [page === o[0].page ? o[0].i : 0, page === o[1].page ? Math.min(o[1].i, len) : len];
  }

  clearSelection() {
    if (!this.selA) return;
    this.selA = this.selB = null;
    this.repaintMarks();
    this.on.selected(null);
  }

  selectAll() {
    this.selA = { page: 0, i: 0 };
    this.selB = { page: this.info.pageCount - 1, i: Infinity };
    this.repaintMarks();
  }

  async selection(): Promise<Selection | null> {
    const o = this.ordered();
    if (!o) return null;
    const ranges = [];
    let text = "";
    for (let p = o[0].page; p <= o[1].page; p++) {
      const t = await this.engine.text(p);
      const [from, to] = this.rangeOn(p, t.text.length) ?? [0, 0];
      if (to > from) {
        ranges.push({ page: p, from, to });
        text += (text ? "\n" : "") + t.text.slice(from, to);
      }
    }
    if (!text.trim()) return null;
    let anchor = this.el.getBoundingClientRect();
    const marks = this.content.querySelectorAll<HTMLElement>(".mark-sel");
    if (marks.length) anchor = marks[marks.length - 1].getBoundingClientRect();
    return { text: text.replace(/\u00ad/g, ""), ranges, anchor };
  }

  /** Zeilenrechtecke der Auswahl, je Seite. */
  async selectionRects(): Promise<{ page: number; lines: Rect[] }[]> {
    const s = await this.selection();
    if (!s) return [];
    return Promise.all(
      s.ranges.map(async (r) => ({ page: r.page, lines: rangeRects(await this.engine.text(r.page), r.from, r.to) })),
    );
  }

  // ── Zeigereingaben ───────────────────────────────────────────────────

  private pointIn(v: PageView, x: number, y: number): Pt {
    const r = v.el.getBoundingClientRect();
    const s = this.rows[this.rowOf[v.page]].scale;
    return unrotatePoint(
      [(x - r.left) / s, (y - r.top) / s],
      this.info.sizes[v.page * 2], this.info.sizes[v.page * 2 + 1], this.opts.rotation,
    );
  }
  private viewAt(x: number, y: number, nearest = false): PageView | null {
    let best: PageView | null = null;
    let bestD = Infinity;
    for (const v of this.views.values()) {
      const r = v.el.getBoundingClientRect();
      const dx = x < r.left ? r.left - x : x > r.right ? x - r.right : 0;
      const dy = y < r.top ? r.top - y : y > r.bottom ? y - r.bottom : 0;
      if (dx + dy < bestD) {
        bestD = dx + dy;
        best = v;
      }
    }
    return nearest || bestD === 0 ? best : null;
  }

  private annotAt(v: PageView, p: Pt): Annot | null {
    const hits = v.annots.filter((a) => inside(a.rect, p, 3));
    // Bei Überlappung gewinnt die kleinste.
    const area = (a: Annot) => (a.rect[2] - a.rect[0]) * (a.rect[3] - a.rect[1]);
    return hits.sort((a, b) => area(a) - area(b))[0] ?? null;
  }

  pickAnnot(a: Annot | null) {
    this.pickedAnnot = a && { page: a.page, id: a.id };
    this.repaintMarks();
    let rect: DOMRect | null = null;
    if (a) rect = this.content.querySelector(".mark-annot")?.getBoundingClientRect() ?? null;
    this.on.annotSelected(a, rect);
  }
  annotAnchor(): DOMRect | null {
    return this.content.querySelector(".mark-annot")?.getBoundingClientRect() ?? null;
  }

  private onHover = (e: PointerEvent) => {
    this.on.activity();
    if (e.buttons) return;
    const v = this.viewAt(e.clientX, e.clientY);
    let cursor = "";
    let title = "";
    if (v) {
      const p = this.pointIn(v, e.clientX, e.clientY);
      const link = v.links.find((l) => inside(l.rect, p));
      if (this.tool !== "select" && !MARKUP.includes(this.tool)) cursor = this.tool === "FreeText" ? "text" : "crosshair";
      else if (this.editable && this.tool === "select" && this.annotAt(v, p)) {
        cursor = "pointer";
        title = this.annotAt(v, p)!.contents;
      } else if (link && this.tool === "select") {
        cursor = "pointer";
        title = link.uri ?? "";
      } else if (v.text && charAt(v.text, p) >= 0) cursor = "text";
    }
    this.el.style.cursor = cursor;
    if (this.el.title !== title) this.el.title = title;
  };

  private onDouble = (e: MouseEvent) => {
    if (this.tool !== "select") return;
    const v = this.viewAt(e.clientX, e.clientY);
    if (v && this.on.doubleClick(v.page, this.pointIn(v, e.clientX, e.clientY))) e.preventDefault();
  };

  /** `pointerdown` kennt keine Klickzahl, daher selbst zählen. */
  private countClicks(e: PointerEvent): number {
    const l = this.lastDown;
    const again = e.timeStamp - l.t < 450 && Math.hypot(e.clientX - l.x, e.clientY - l.y) < 6;
    this.lastDown = { t: e.timeStamp, x: e.clientX, y: e.clientY, n: again ? (l.n % 3) + 1 : 1 };
    return this.lastDown.n;
  }

  private onDown = (e: PointerEvent) => {
    this.on.activity();
    const clicks = this.countClicks(e);
    if (e.button !== 0) {
      if (e.button === 1) {
        e.preventDefault();
        this.pan(e);
      }
      return;
    }
    // Klick auf die Bildlaufleiste
    const box = this.el.getBoundingClientRect();
    if (e.clientX > box.left + this.el.clientWidth || e.clientY > box.top + this.el.clientHeight) return;
    this.el.focus({ preventScroll: true });
    if (this.on.background(e)) return;
    const v = this.viewAt(e.clientX, e.clientY);
    if (!v) {
      this.clearSelection();
      this.pickAnnot(null);
      if (e.pointerType !== "touch") this.pan(e);
      return;
    }
    const p = this.pointIn(v, e.clientX, e.clientY);
    if (this.tool !== "select" && !MARKUP.includes(this.tool)) return this.drawTool(e, v, p);

    if (this.tool === "select") {
      if (e.ctrlKey || e.metaKey) return this.areaSelect(e, v, p);
      const a = this.editable ? this.annotAt(v, p) : null;
      if (a) return this.dragAnnot(e, v, a, p);
      if (this.pickedAnnot) this.pickAnnot(null);
      const link = v.links.find((l) => inside(l.rect, p));
      if (link) {
        const up = (u: PointerEvent) => {
          if (Math.hypot(u.clientX - e.clientX, u.clientY - e.clientY) < 5) this.on.link(link);
        };
        window.addEventListener("pointerup", up, { once: true });
        return;
      }
    }
    const i = v.text ? charAt(v.text, p, 3) : -1;
    if (i < 0 && !(MARKUP.includes(this.tool) && v.text)) {
      this.clearSelection();
      if (e.pointerType !== "touch") this.pan(e);
      return;
    }
    if (e.pointerType === "touch" && clicks < 2) return;
    this.textSelect(e, v, p, i, clicks);
  };

  private track(e: PointerEvent, move: (e: PointerEvent) => void, up: (e: PointerEvent) => void) {
    e.preventDefault();
    this.el.setPointerCapture(e.pointerId);
    const end = (u: PointerEvent) => {
      this.el.removeEventListener("pointermove", move);
      this.el.removeEventListener("pointerup", end);
      this.el.removeEventListener("pointercancel", end);
      up(u);
    };
    this.el.addEventListener("pointermove", move);
    this.el.addEventListener("pointerup", end);
    this.el.addEventListener("pointercancel", end);
  }

  private pan(e: PointerEvent) {
    const { scrollLeft, scrollTop } = this.el;
    this.el.classList.add("panning");
    this.track(
      e,
      (m) => this.el.scrollTo({ left: scrollLeft - (m.clientX - e.clientX), top: scrollTop - (m.clientY - e.clientY), behavior: "instant" }),
      () => this.el.classList.remove("panning"),
    );
  }

  private textSelect(e: PointerEvent, v: PageView, p: Pt, i: number, clicks: number) {
    const t = v.text!;
    if (e.shiftKey && this.selA) this.selB = { page: v.page, i: caretAt(t, p) };
    else if (clicks >= 2 && i >= 0) {
      const [a, b] = clicks === 2 ? wordAt(t.text, i) : lineAt(t.text, i);
      this.selA = { page: v.page, i: a };
      this.selB = { page: v.page, i: b };
    } else {
      this.selA = this.selB = { page: v.page, i: caretAt(t, p) };
    }
    this.on.selected(null);
    this.repaintMarks();
    let last = e;
    let raf = 0;
    const extend = () => {
      raf = 0;
      const box = this.el.getBoundingClientRect();
      const over = last.clientY < box.top + 24 ? last.clientY - box.top - 24 : last.clientY > box.bottom - 24 ? last.clientY - box.bottom + 24 : 0;
      if (over && !this.flat) {
        this.el.scrollTop += over * 0.6;
        raf = requestAnimationFrame(extend);
      }
      const w = this.viewAt(last.clientX, last.clientY, true);
      if (!w?.text) return;
      this.selB = { page: w.page, i: caretAt(w.text, this.pointIn(w, last.clientX, last.clientY)) };
      this.repaintMarks();
    };
    this.track(
      e,
      (m) => {
        last = m;
        if (clicks < 2 && !raf) raf = requestAnimationFrame(extend);
      },
      async () => {
        cancelAnimationFrame(raf);
        if (raf) {
          raf = 0;
          extend();
          cancelAnimationFrame(raf);
        }
        const sel = await this.selection();
        if (!sel) {
          this.selA = this.selB = null;
          this.repaintMarks();
        } else if (MARKUP.includes(this.tool)) await this.markSelection(this.tool as AnnotKind, this.style.color);
        else this.on.selected(sel);
      },
    );
  }

  async markSelection(type: AnnotKind, color: string) {
    const parts = await this.selectionRects();
    this.clearSelection();
    for (const p of parts) if (p.lines.length) await this.on.createAnnot({ type, page: p.page, color, lines: p.lines });
  }

  private rubber(v: PageView, cls: string) {
    const d = div(cls);
    v.el.append(d);
    return (r: Rect) => {
      const c = this.cssRect(v.page, r);
      d.style.cssText = `left:${c[0]}px;top:${c[1]}px;width:${c[2] - c[0]}px;height:${c[3] - c[1]}px;border-color:${cls === "rubber" ? "" : this.style.color}`;
      return d;
    };
  }

  private clampTo(v: PageView, [x, y]: Pt): Pt {
    return [
      Math.min(this.info.sizes[v.page * 2], Math.max(0, x)),
      Math.min(this.info.sizes[v.page * 2 + 1], Math.max(0, y)),
    ];
  }

  private areaSelect(e: PointerEvent, v: PageView, p: Pt) {
    const draw = this.rubber(v, "rubber");
    let rect: Rect = [p[0], p[1], p[0], p[1]];
    const d = draw(rect);
    this.track(
      e,
      (m) => draw((rect = normRect(p, this.clampTo(v, this.pointIn(v, m.clientX, m.clientY))))),
      () => {
        const anchor = d.getBoundingClientRect();
        d.remove();
        if (rect[2] - rect[0] > 3 && rect[3] - rect[1] > 3) this.on.areaSelected(v.page, rect, anchor);
      },
    );
  }

  private dragAnnot(e: PointerEvent, v: PageView, a: Annot, p: Pt) {
    const handle = (e.target as HTMLElement).classList.contains("handle");
    const wasPicked = this.pickedAnnot?.id === a.id;
    if (!wasPicked) this.pickAnnot(a);
    const box = this.content.querySelector<HTMLElement>(".mark-annot");
    let d: Pt = [0, 0];
    this.track(
      e,
      (m) => {
        if (!a.movable) return;
        const q = this.clampTo(v, this.pointIn(v, m.clientX, m.clientY));
        d = [q[0] - p[0], q[1] - p[1]];
        const r: Rect = handle
          ? [a.rect[0], a.rect[1], Math.max(a.rect[0] + 8, a.rect[2] + d[0]), Math.max(a.rect[1] + 8, a.rect[3] + d[1])]
          : [a.rect[0] + d[0], a.rect[1] + d[1], a.rect[2] + d[0], a.rect[3] + d[1]];
        const c = this.cssRect(v.page, r);
        if (box) box.style.cssText = `left:${c[0]}px;top:${c[1]}px;width:${c[2] - c[0]}px;height:${c[3] - c[1]}px`;
      },
      async () => {
        if (Math.hypot(...d) * this.scale < 3) return;
        await this.on.moveAnnot(
          a,
          handle
            ? { rect: [a.rect[0], a.rect[1], Math.max(a.rect[0] + 8, a.rect[2] + d[0]), Math.max(a.rect[1] + 8, a.rect[3] + d[1])] }
            : { move: d },
        );
      },
    );
  }

  private drawTool(e: PointerEvent, v: PageView, p: Pt) {
    const { tool, style } = this;
    const base = { page: v.page, color: style.color };
    if (tool === "Text") {
      e.preventDefault();
      void this.on.createAnnot({ ...base, type: "Text", rect: [p[0], p[1], p[0] + 20, p[1] + 20] });
      return;
    }
    if (tool === "Ink" || tool === "Line" || tool === "arrow") {
      const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      svg.setAttribute("class", "ink");
      const line = document.createElementNS("http://www.w3.org/2000/svg", "polyline");
      const s = this.rows[this.rowOf[v.page]].scale;
      line.setAttribute("stroke", style.color);
      line.setAttribute("stroke-width", String(style.width * s));
      svg.append(line);
      v.el.append(svg);
      let pts: Pt[] = [p];
      const show = () =>
        line.setAttribute(
          "points",
          pts.map((q) => rotatePoint(q, this.info.sizes[v.page * 2], this.info.sizes[v.page * 2 + 1], this.opts.rotation).map((n) => n * s).join(",")).join(" "),
        );
      this.track(
        e,
        (m) => {
          const events = tool === "Ink" && m.getCoalescedEvents ? m.getCoalescedEvents() : [m];
          for (const c of events.length ? events : [m]) {
            const q = this.clampTo(v, this.pointIn(v, c.clientX, c.clientY));
            if (tool === "Ink") pts.push(q);
            else pts = [p, q];
          }
          show();
        },
        async () => {
          const len = Math.hypot(pts.at(-1)![0] - p[0], pts.at(-1)![1] - p[1]);
          if (pts.length > 1 && (tool === "Ink" || len > 3))
            await this.on.createAnnot(
              tool === "Ink"
                ? { ...base, type: "Ink", strokes: [pts], borderWidth: style.width }
                : { ...base, type: "Line", line: [...p, ...pts[1]] as [number, number, number, number], borderWidth: style.width, arrow: tool === "arrow" },
            );
          setTimeout(() => svg.remove(), 120);
        },
      );
      return;
    }
    const type = tool as AnnotKind;
    const draw = this.rubber(v, type === "Circle" ? "shape round" : "shape");
    let rect: Rect = [p[0], p[1], p[0], p[1]];
    const d = draw(rect);
    this.track(
      e,
      (m) => draw((rect = normRect(p, this.clampTo(v, this.pointIn(v, m.clientX, m.clientY))))),
      async () => {
        const small = rect[2] - rect[0] < 6 || rect[3] - rect[1] < 6;
        if (type === "FreeText") {
          const h = style.fontSize * 1.6;
          if (small) rect = [p[0], p[1] - h / 2, p[0] + 180, p[1] + h / 2];
          await this.on.createAnnot({ ...base, type, rect, fontSize: style.fontSize, contents: " ", borderWidth: 0 });
        } else if (!small) await this.on.createAnnot({ ...base, type, rect, borderWidth: style.width });
        d.remove();
      },
    );
  }
}

function toCanvas(w: number, h: number, pixels: ArrayBuffer, cls: string) {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  c.className = cls;
  c.getContext("2d", { alpha: false })!.putImageData(new ImageData(new Uint8ClampedArray(pixels), w, h), 0, 0);
  return c;
}
