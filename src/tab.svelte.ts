import { Cancelled, Engine, Priority } from "./engine/client.ts";
import { forward, inverse, readSyncTex, type SyncTex } from "./engine/synctex.ts";
import type { Annot, AnnotPatch, DocInfo, EditState, NewAnnot, OpenResult, PageLink, PageTint, Rect } from "./engine/types.ts";
import { basename, host } from "./host.ts";
import { L } from "./i18n.ts";
import { fileState, rememberFile, settings, type Favorite } from "./settings.svelte.ts";
import { putThumb } from "./thumbs.ts";
import type { Spread } from "./viewer/geometry.ts";
import { Viewer, type Location, type Selection, type Tool, type ViewOptions, type Zoom } from "./viewer/viewer.ts";

export interface TabHooks {
  tint(): PageTint | null;
  toast(text: string, action?: { label: string; run(): void }): void;
  link(tab: Tab, l: PageLink): void;
  background(tab: Tab, e: PointerEvent): boolean;
  activity(): void;
}

export interface FindState {
  open: boolean;
  text: string;
  matchCase: boolean;
  wholeWord: boolean;
  count: number;
  index: number;
  progress: number; // 0…1, 1 = fertig
}

let nextId = 1;

export class Tab {
  readonly id = nextId++;
  path = $state("");
  status: "idle" | "loading" | "password" | "ready" | "error" = $state("idle");
  error = $state("");
  wrongPassword = $state(false);
  info: DocInfo | null = $state.raw(null);
  page = $state(0);
  scale = $state(1);
  zoom: Zoom = $state("width");
  spread: Spread = $state("single");
  continuous = $state(true);
  rtl = $state(false);
  rotation: 0 | 90 | 180 | 270 = $state(0);
  tool: Tool = $state("select");
  hideAnnots = $state(false);
  selection: Selection | null = $state.raw(null);
  area: { page: number; rect: Rect; anchor: DOMRect } | null = $state.raw(null);
  picked: { annot: Annot; anchor: DOMRect } | null = $state.raw(null);
  edit: EditState = $state.raw({ dirty: false, canUndo: false, canRedo: false });
  annotRev = $state(0);
  favorites: Favorite[] = $state([]);
  find: FindState = $state({ open: false, text: "", matchCase: false, wholeWord: false, count: 0, index: -1, progress: 1 });
  back: Location[] = $state.raw([]);
  fwd: Location[] = $state.raw([]);
  hasSyncTex = $state(false);
  fontSize = $state(settings.ebookFontSize);

  engine: Engine | null = null;
  viewer: Viewer | null = null;
  readonly holder = document.createElement("div");
  private password: string | null = null;
  private mtime = 0;
  private hits = new Map<number, [number, number][]>();
  private order: { page: number; i: number }[] = [];
  private findJob: AbortController | null = null;
  private sync: SyncTex | null = null;
  private opening: Promise<void> | null = null;
  private saveTimer = 0;
  private hooks: TabHooks;
  private afterOpen: (() => void)[] = [];

  constructor(path: string, hooks: TabHooks) {
    this.path = path;
    this.hooks = hooks;
    this.holder.className = "viewer-holder";
    const s = fileState(path);
    this.zoom = s?.zoom ?? settings.defaultZoom;
    this.spread = s?.spread ?? settings.defaultSpread;
    this.continuous = s?.continuous ?? settings.continuous;
    this.rtl = s?.rtl ?? false;
    this.rotation = s?.rotation ?? 0;
    this.favorites = s ? $state.snapshot(s.favorites) : [];
    this.page = s?.page ?? 0;
  }

  get title() {
    return this.info?.meta.title?.trim() || basename(this.path);
  }
  get name() {
    return basename(this.path);
  }

  /** Startet das Laden beim ersten Anzeigen; wiederhergestellte Tabs kosten vorher nichts. */
  ensureOpen(): Promise<void> {
    return (this.opening ??= this.load());
  }
  whenOpen(fn: () => void) {
    if (this.status === "ready") this.viewer!.whenReady(fn);
    else this.afterOpen.push(fn);
  }

  private layoutOpts() {
    return { width: settings.ebookPageWidth, height: settings.ebookPageHeight, em: this.fontSize };
  }
  private viewOptions(): ViewOptions {
    return {
      spread: this.spread, continuous: this.continuous, rtl: this.rtl, zoom: this.zoom, rotation: this.rotation,
      tint: this.hooks.tint(), gap: settings.pageGap, showLinks: settings.showLinks, hideAnnots: this.hideAnnots,
    };
  }

  private async load(at?: Location) {
    this.status = "loading";
    const engine = new Engine();
    try {
      const stat = await host.stat(this.path);
      if (!stat) throw new Error(L("Die Datei wurde nicht gefunden.", "The file could not be found."));
      this.mtime = stat.mtime;
      const data = await host.read(this.path);
      let res = await engine.open(data, this.name, this.layoutOpts());
      if (res.status === "password" && this.password !== null) res = await engine.unlock(this.password);
      this.engine?.destroy();
      this.engine = engine;
      if (res.status === "password") {
        this.status = "password";
        this.pendingLoc = at ?? null;
        return;
      }
      this.show(res, at);
    } catch (e) {
      engine.destroy();
      if (e instanceof Cancelled) return;
      this.status = "error";
      this.error = e instanceof Error ? e.message : String(e);
      this.opening = null;
    }
  }
  private pendingLoc: Location | null = null;

  async unlock(password: string) {
    const res = await this.engine!.unlock(password);
    if (res.status === "password") {
      this.wrongPassword = true;
      return;
    }
    this.password = password;
    this.wrongPassword = false;
    this.show(res, this.pendingLoc ?? undefined);
  }

  private show(res: Extract<OpenResult, { status: "ok" }>, at?: Location) {
    const old = this.viewer;
    this.info = res.info;
    const saved = fileState(this.path);
    const target: Location = at ?? { page: saved?.page ?? this.page, fx: 0.5, fy: saved?.fy ?? 0 };
    target.page = Math.min(target.page, res.info.pageCount - 1);
    this.viewer = new Viewer(this.engine!, res.info, this.viewOptions(), {
      moved: (p, s) => {
        this.page = p;
        this.scale = s;
        this.remember();
      },
      selected: (s) => {
        this.selection = s;
        this.area = null;
      },
      areaSelected: (page, rect, anchor) => (this.area = { page, rect, anchor }),
      annotSelected: (a, anchor) => (this.picked = a && anchor ? { annot: a, anchor } : null),
      createAnnot: (a) => this.addAnnot(a),
      moveAnnot: (a, c) => this.patchAnnot(a, c.rect ? { rect: c.rect } : { move: c.move }),
      link: (l) => this.hooks.link(this, l),
      jumped: (from) => {
        this.back = [...this.back.slice(-49), from];
        this.fwd = [];
      },
      zoomed: () => {
        this.zoom = this.viewer!.opts.zoom;
        this.selection = null;
        this.remember();
      },
      doubleClick: (page, p) => this.inverseSearch(page, p[0], p[1]),
      background: (e) => {
        this.area = null;
        return this.hooks.background(this, e);
      },
      activity: () => this.hooks.activity(),
    });
    this.viewer.editable = res.info.canAnnotate;
    this.holder.append(this.viewer.el);
    old?.destroy();
    this.status = "ready";
    this.selection = this.picked = this.area = null;
    this.setTool("select");
    this.viewer.whenReady(() => {
      this.viewer!.goTo(target.page);
      if (target.fy > 0) this.viewer!.scrollToLocation(target);
      for (const f of this.afterOpen.splice(0)) f();
    });
    this.remember(true);
    void this.syncEdit();
    void this.makeThumb();
    void this.loadSyncTex();
    if (this.find.text) void this.runFind(false);
  }

  private remember(now = false) {
    clearTimeout(this.saveTimer);
    const run = () => {
      if (this.status !== "ready" || !this.viewer) return;
      const loc = this.viewer.location();
      rememberFile({
        path: this.path, title: this.title, opened: now ? Date.now() : (fileState(this.path)?.opened ?? Date.now()),
        page: this.page, pages: this.info!.pageCount, fy: loc.page === this.page ? Math.max(0, loc.fy) : 0,
        zoom: this.zoom, spread: this.spread, continuous: this.continuous, rtl: this.rtl, rotation: this.rotation,
        favorites: $state.snapshot(this.favorites),
      });
    };
    if (now) run();
    else this.saveTimer = window.setTimeout(run, 500);
  }

  private async makeThumb() {
    try {
      const [w] = this.info!.sizes;
      const r = await this.engine!.render({ page: 0, scale: 360 / w, rotation: 0 }, Priority.background);
      const c = document.createElement("canvas");
      c.width = r.width;
      c.height = Math.min(r.height, r.width * 1.5);
      c.getContext("2d")!.putImageData(new ImageData(new Uint8ClampedArray(r.pixels), r.width, r.height), 0, 0);
      if (settings.rememberFiles) await putThumb(this.path, c.toDataURL("image/jpeg", 0.82));
    } catch {
      /* ohne Vorschau */
    }
  }

  /** Prüft auf Änderungen durch andere Programme (z. B. einen LaTeX-Lauf). */
  async checkReload() {
    if (this.status !== "ready" || !settings.autoReload) return;
    const s = await host.stat(this.path).catch(() => null);
    if (!s || s.mtime === this.mtime) return;
    // Erst laden, wenn der Schreibvorgang abgeschlossen ist.
    await new Promise((r) => setTimeout(r, 350));
    const t = await host.stat(this.path).catch(() => null);
    if (!t || t.mtime !== s.mtime || t.size !== s.size || !t.size) return;
    if (this.edit.dirty) {
      this.mtime = t.mtime;
      this.hooks.toast(L("Die Datei wurde außerhalb geändert.", "The file changed on disk."), {
        label: L("Verwerfen & neu laden", "Discard & reload"),
        run: () => void this.reload(),
      });
    } else await this.reload();
  }

  async reload() {
    const loc = this.viewer?.location();
    if (this.status === "ready") {
      // Alte Ansicht bleibt stehen, bis die neue da ist; Fehler verwerfen nichts.
      const before = { engine: this.engine, status: this.status };
      const engine = new Engine();
      try {
        const stat = await host.stat(this.path);
        const res0 = await engine.open(await host.read(this.path), this.name, this.layoutOpts());
        const res = res0.status === "password" && this.password !== null ? await engine.unlock(this.password) : res0;
        if (res.status !== "ok") throw new Error(L("Passwort hat sich geändert.", "The password changed."));
        this.mtime = stat?.mtime ?? 0;
        this.engine = engine;
        this.show(res, loc);
        before.engine?.destroy();
      } catch (e) {
        engine.destroy();
        this.hooks.toast(L("Neu laden fehlgeschlagen: ", "Reload failed: ") + (e as Error).message);
      }
      return;
    }
    this.opening = this.load(loc);
    await this.opening;
  }

  destroy() {
    clearTimeout(this.saveTimer);
    this.findJob?.abort();
    this.viewer?.destroy();
    this.engine?.destroy();
    this.holder.remove();
  }

  // ── Ansicht ──────────────────────────────────────────────────────────

  applyView() {
    this.viewer?.setOptions(this.viewOptions());
    this.remember();
  }
  setSpread(s: Spread) {
    this.spread = s;
    this.applyView();
  }
  toggleContinuous() {
    this.continuous = !this.continuous;
    this.applyView();
  }
  toggleRtl() {
    this.rtl = !this.rtl;
    this.applyView();
  }
  rotate(d: 90 | -90) {
    this.rotation = ((this.rotation + d + 360) % 360) as 0;
    this.applyView();
  }
  setZoom(z: Zoom) {
    this.viewer?.zoomTo(z);
  }
  zoomBy(dir: 1 | -1) {
    const steps = [0.08, 0.125, 0.18, 0.25, 0.33, 0.5, 0.67, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5, 6, 8, 12, 16, 24, 32, 48, 64];
    const s = this.scale;
    const next = dir > 0 ? steps.find((x) => x > s * 1.01) : steps.findLast((x) => x < s * 0.99);
    if (next) this.setZoom(next);
  }
  setTool(t: Tool) {
    this.tool = t;
    if (!this.viewer) return;
    this.viewer.tool = t;
    const markup = ["Highlight", "Underline", "StrikeOut", "Squiggly", "Text"].includes(t);
    this.viewer.style = { color: markup ? settings.annotColor : settings.inkColor, width: settings.inkWidth, fontSize: settings.textSize };
    if (t !== "select") this.viewer.pickAnnot(null);
  }
  goBack() {
    const to = this.back.at(-1);
    if (!to || !this.viewer) return;
    this.fwd = [...this.fwd, this.viewer.location()];
    this.back = this.back.slice(0, -1);
    this.viewer.scrollToLocation(to);
  }
  goForward() {
    const to = this.fwd.at(-1);
    if (!to || !this.viewer) return;
    this.back = [...this.back, this.viewer.location()];
    this.fwd = this.fwd.slice(0, -1);
    this.viewer.scrollToLocation(to);
  }

  async setFontSize(size: number) {
    if (this.info?.kind !== "reflow" || !this.engine) return;
    const loc = this.viewer!.location();
    const share = (loc.page + loc.fy) / this.info.pageCount;
    this.fontSize = settings.ebookFontSize = Math.min(32, Math.max(6, size));
    const info = await this.engine.relayout(this.layoutOpts());
    this.info = info;
    this.viewer!.replaceInfo(info, { page: Math.floor(share * info.pageCount), fx: 0.5, fy: 0 });
    if (this.find.text) void this.runFind(false);
  }

  toggleFavorite(page = this.page, name = "") {
    const i = this.favorites.findIndex((f) => f.page === page);
    if (i >= 0) this.favorites.splice(i, 1);
    else {
      this.favorites.push({ page, name: name || this.chapterOf(page) || `${L("Seite", "Page")} ${page + 1}` });
      this.favorites.sort((a, b) => a.page - b.page);
    }
    this.remember(true);
  }
  renameFavorite(f: Favorite, name: string) {
    if (name.trim()) f.name = name.trim();
    this.remember(true);
  }
  chapterOf(page: number): string {
    let best = "";
    let at = -1;
    const walk = (nodes: DocInfo["outline"]) => {
      for (const n of nodes) {
        if (n.page >= 0 && n.page <= page && n.page >= at) {
          best = n.title;
          at = n.page;
        }
        walk(n.children);
      }
    };
    walk(this.info?.outline ?? []);
    return best;
  }

  // ── Suche ────────────────────────────────────────────────────────────

  /** Durchsucht ab der aktuellen Seite reihum das ganze Dokument. */
  async runFind(jump = true) {
    this.findJob?.abort();
    const job = (this.findJob = new AbortController());
    const f = this.find;
    this.hits = new Map();
    this.order = [];
    Object.assign(f, { count: 0, index: -1, progress: f.text.trim() ? 0 : 1 });
    this.viewer?.setHits(this.hits, null);
    if (!f.text.trim() || !this.engine || !this.info) return;
    const q = { text: f.text, matchCase: f.matchCase, wholeWord: f.wholeWord };
    const n = this.info.pageCount;
    const start = this.page;
    let current: { page: number; i: number } | null = null;
    for (let k = 0; k < n; k++) {
      const page = (start + k) % n;
      let found: [number, number][];
      try {
        found = await this.engine.search(page, q, job.signal);
      } catch (e) {
        if (e instanceof Cancelled || job.signal.aborted) return;
        continue;
      }
      if (job.signal.aborted) return;
      if (found.length) {
        this.hits.set(page, found);
        this.order.push(...found.map((_, i) => ({ page, i })));
        this.order.sort((a, b) => a.page - b.page || a.i - b.i);
        f.count = this.order.length;
        if (!current) {
          current = { page, i: 0 };
          if (jump) void this.viewer?.revealHit(page, found[0]);
        }
        f.index = this.order.findIndex((o) => o.page === current!.page && o.i === current!.i);
        this.viewer?.setHits(this.hits, current);
      }
      if (k % 20 === 0) f.progress = k / n;
    }
    f.progress = 1;
  }
  findStep(dir: 1 | -1) {
    if (!this.order.length) return;
    const n = this.order.length;
    this.find.index = (this.find.index + dir + n) % n;
    const o = this.order[this.find.index];
    this.viewer?.setHits(this.hits, o);
    void this.viewer?.revealHit(o.page, this.hits.get(o.page)![o.i]);
  }
  closeFind() {
    this.findJob?.abort();
    this.find.open = false;
    this.find.progress = 1;
    this.hits = new Map();
    this.order = [];
    this.find.count = 0;
    this.find.index = -1;
    this.viewer?.setHits(this.hits, null);
    this.viewer?.el.focus();
  }

  // ── Anmerkungen ──────────────────────────────────────────────────────

  async syncEdit() {
    if (!this.info?.canAnnotate) return;
    this.edit = await this.engine!.editState();
    this.annotRev++;
  }

  async addAnnot(a: NewAnnot) {
    try {
      const made = await this.engine!.addAnnot({ ...a, author: settings.author || undefined });
      await this.syncEdit();
      await this.viewer!.refresh(a.page);
      if (a.type === "FreeText" || a.type === "Text" || a.type === "Stamp") {
        this.setTool("select");
        this.viewer!.pickAnnot(made);
      }
    } catch (e) {
      this.hooks.toast((e as Error).message);
    }
  }
  async patchAnnot(a: Annot, p: AnnotPatch) {
    const next = await this.engine!.patchAnnot(a.page, a.id, p);
    await this.syncEdit();
    await this.viewer!.refresh(a.page);
    if (next && this.picked?.annot.id === a.id) {
      this.viewer!.pickAnnot(next);
    }
  }
  async deleteAnnot(a: Annot) {
    await this.engine!.deleteAnnot(a.page, a.id);
    this.viewer!.pickAnnot(null);
    await this.syncEdit();
    await this.viewer!.refresh(a.page);
  }
  async undo() {
    if (!this.edit.canUndo) return;
    this.viewer!.pickAnnot(null);
    await this.engine!.undo();
    await this.syncEdit();
    await this.viewer!.refresh();
  }
  async redo() {
    if (!this.edit.canRedo) return;
    this.viewer!.pickAnnot(null);
    await this.engine!.redo();
    await this.syncEdit();
    await this.viewer!.refresh();
  }

  async save(target = this.path): Promise<boolean> {
    if (!this.engine) return false;
    try {
      const data = this.info?.kind === "pdf" ? await this.engine.save() : await host.read(this.path);
      await host.write(target, data);
      if (this.info?.kind === "pdf") await this.engine.markSaved();
      if (target !== this.path) {
        this.path = target;
        this.remember(true);
      }
      this.mtime = (await host.stat(this.path))?.mtime ?? 0;
      await this.syncEdit();
      this.hooks.toast(L("Gespeichert", "Saved"));
      return true;
    } catch (e) {
      await this.syncEdit();
      this.hooks.toast(L("Speichern fehlgeschlagen: ", "Saving failed: ") + String((e as Error).message ?? e));
      return false;
    }
  }

  // ── SyncTeX ──────────────────────────────────────────────────────────

  private async loadSyncTex() {
    this.sync = null;
    this.hasSyncTex = false;
    if (!/\.pdf$/i.test(this.path)) return;
    const base = this.path.replace(/\.pdf$/i, "");
    for (const p of [`${base}.synctex.gz`, `${base}.synctex`]) {
      try {
        if (!(await host.stat(p))) continue;
        this.sync = await readSyncTex(await host.read(p));
        this.hasSyncTex = true;
        return;
      } catch (e) {
        console.warn("SyncTeX", e);
      }
    }
  }
  private inverseSearch(page: number, x: number, y: number): boolean {
    if (!this.sync || !settings.editorCommand) return false;
    const hit = inverse(this.sync, page, x, y);
    if (!hit) return false;
    host.openEditor(settings.editorCommand, hit.file, hit.line).catch((e) => this.hooks.toast(String(e)));
    return true;
  }
  async forwardSearch(file: string, line: number) {
    if (!this.sync) await this.loadSyncTex();
    const hit = this.sync && forward(this.sync, file, line);
    if (!hit) {
      this.hooks.toast(L("Keine passende Stelle gefunden.", "No matching location found."));
      return;
    }
    const w = this.info!.sizes[hit.page * 2];
    this.viewer!.flashRect(hit.page, [Math.max(0, hit.x - 4), hit.y - 2, Math.min(w, w - hit.x / 2), hit.y + Math.max(10, hit.h) + 2]);
  }
}
