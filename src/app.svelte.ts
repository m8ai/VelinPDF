import { basename, dirname, host, isSupported, joinPath, type OpenRequest } from "./host.ts";
import { L } from "./i18n.ts";
import { Cancelled } from "./engine/client.ts";
import type { PageLink, PageTint } from "./engine/types.ts";
import { flushStores, saveSettings, saveState, settings, store } from "./settings.svelte.ts";
import { Tab, type TabHooks } from "./tab.svelte.ts";
import { dropThumb } from "./thumbs.ts";
import { stopSpeech } from "./speech.svelte.ts";
import type { Zoom } from "./viewer/viewer.ts";

export type Dialog =
  | { kind: "none" }
  | { kind: "settings" } | { kind: "properties" } | { kind: "print" } | { kind: "shortcuts" }
  | { kind: "rename" }
  | { kind: "confirm"; title: string; text: string; buttons: { label: string; value: string; primary?: boolean; danger?: boolean }[]; answer(v: string): void };

export type SidePanel = "outline" | "pages" | "favorites" | "annots";

const media = matchMedia("(prefers-color-scheme: dark)");

export const app = $state({
  tabs: [] as Tab[],
  active: -1, // -1: Startseite
  dialog: { kind: "none" } as Dialog,
  palette: false,
  paletteText: "",
  panel: "outline" as SidePanel,
  dragging: false,
  fullscreen: false,
  presenting: false,
  tools: false,
  curtain: "" as "" | "black" | "white",
  idle: false,
  toast: null as null | { id: number; text: string; action?: { label: string; run(): void } },
  systemDark: media.matches,
  closed: [] as string[],
});
media.addEventListener("change", (e) => {
  app.systemDark = e.matches;
  for (const t of app.tabs) t.applyView();
});

export const current = (): Tab | null => app.tabs[app.active] ?? null;
export const isDark = () => (settings.theme === "auto" ? app.systemDark : settings.theme === "dark");

function tint(): PageTint | null {
  const mode = settings.pageColors === "auto" ? (isDark() ? "dark" : "original") : settings.pageColors;
  if (mode === "dark") return { invert: true, black: 0x1b201e, white: 0xe4eae7 };
  if (mode === "sepia") return { invert: false, black: 0x3b2f20, white: 0xf5ecd9 };
  return null;
}

let toastId = 0;
export function toast(text: string, action?: { label: string; run(): void }) {
  const id = ++toastId;
  app.toast = { id, text, action };
  setTimeout(() => app.toast?.id === id && (app.toast = null), action ? 9000 : 3200);
}

let idleTimer = 0;
export function activity() {
  if (app.idle) app.idle = false;
  clearTimeout(idleTimer);
  idleTimer = window.setTimeout(() => (app.idle = true), 2200);
}

export async function openLink(l: PageLink, tab: Tab) {
  if (l.page !== undefined) {
    tab.viewer?.goTo(l.page, { y: l.y, jump: true });
    return;
  }
  const uri = l.uri ?? "";
  if (/^(https?|mailto|tel):/i.test(uri)) {
    // Das Ziel steht im Dokument, nicht in unserer Hand: erst zeigen, dann öffnen.
    const v = await ask(L("Link öffnen?", "Open link?"), uri, [
      { label: L("Abbrechen", "Cancel"), value: "" },
      { label: L("Im Browser öffnen", "Open in browser"), value: "ok", primary: true },
    ]);
    if (v) await host.openUrl(uri).catch((e) => toast(String(e)));
    return;
  }
  const rel = decodeURIComponent(uri.replace(/^file:(\/\/)?/i, "")).split("#")[0];
  if (rel && isSupported(rel)) {
    const path = /^([a-z]:)?[\\/]/i.test(rel) ? rel : joinPath(dirname(tab.path), rel);
    if (await host.stat(path).catch(() => null)) return void openFiles([path]);
  }
  toast(L("Dieses Linkziel wird nicht unterstützt: ", "Unsupported link target: ") + uri);
}

const hooks: TabHooks = {
  tint,
  toast,
  link: (tab, l) => void openLink(l, tab),
  background: (tab) => {
    if (!app.presenting) return false;
    if (app.curtain) app.curtain = "";
    else tab.viewer?.step(1);
    return true;
  },
  activity,
};

export function ask(title: string, text: string, buttons: Extract<Dialog, { kind: "confirm" }>["buttons"]): Promise<string> {
  return new Promise((res) => {
    app.dialog = {
      kind: "confirm", title, text, buttons,
      answer: (v) => {
        app.dialog = { kind: "none" };
        res(v);
      },
    };
  });
}

function persistTabs() {
  store.tabs = app.tabs.map((t) => t.path);
  store.active = app.active;
  saveState();
}

export function activate(i: number) {
  if (i !== app.active) stopSpeech();
  app.active = i;
  void app.tabs[i]?.ensureOpen();
  persistTabs();
}

export async function openFiles(paths: string[], req?: Partial<OpenRequest>) {
  for (const path of paths) {
    let i = app.tabs.findIndex((t) => t.path === path);
    if (i < 0) {
      app.tabs.push(new Tab(path, hooks));
      i = app.tabs.length - 1;
    }
    activate(i);
  }
  const tab = current();
  if (!tab || !req || !paths.length) return;
  tab.whenOpen(() => {
    const views: Record<string, () => void> = {
      single: () => tab.setSpread("single"), "single page": () => tab.setSpread("single"),
      facing: () => tab.setSpread("facing"), "book view": () => tab.setSpread("book"), book: () => tab.setSpread("book"),
      continuous: () => !tab.continuous && tab.toggleContinuous(),
    };
    if (req.view) for (const w of req.view.toLowerCase().split(",")) views[w.trim()]?.();
    if (req.zoom) {
      const named: Record<string, Zoom> = { "fit page": "page", "fit width": "width", "fit content": "content", page: "page", width: "width", content: "content" };
      const z = named[req.zoom.toLowerCase()] ?? parseFloat(req.zoom) / 100;
      if (typeof z === "string" || z > 0) tab.setZoom(z);
    }
    if (req.page) tab.viewer!.goTo(req.page - 1);
    if (req.search) {
      tab.find.open = true;
      tab.find.text = req.search;
      void tab.runFind();
    }
    if (req.sourceFile && req.sourceLine) void tab.forwardSearch(req.sourceFile, req.sourceLine);
    if (req.presentation) void setPresenting(true);
    else if (req.fullscreen) void setFullscreen(true);
  });
}

export async function pickAndOpen() {
  await openFiles(await host.pickOpen());
}

async function mayClose(tab: Tab): Promise<boolean> {
  if (!tab.edit.dirty) return true;
  const v = await ask(L("Änderungen speichern?", "Save changes?"), L(`„${tab.name}“ enthält ungespeicherte Anmerkungen.`, `“${tab.name}” has unsaved annotations.`), [
    { label: L("Verwerfen", "Discard"), value: "discard", danger: true },
    { label: L("Abbrechen", "Cancel"), value: "" },
    { label: L("Speichern", "Save"), value: "save", primary: true },
  ]);
  if (v === "save") return tab.save();
  return v === "discard";
}

export async function closeTab(tab: Tab, force = false): Promise<boolean> {
  if (!force && !(await mayClose(tab))) return false;
  const i = app.tabs.indexOf(tab);
  if (i < 0) return true;
  stopSpeech();
  app.closed.push(tab.path);
  app.tabs.splice(i, 1);
  tab.destroy();
  if (app.active >= i) app.active = Math.max(app.tabs.length ? 0 : -1, app.active - (app.active > i || i === app.tabs.length ? 1 : 0));
  if (!app.tabs.length && app.presenting) void setPresenting(false);
  activate(app.active);
  return true;
}
export async function closeOthers(tab: Tab) {
  for (const t of [...app.tabs]) if (t !== tab && !(await closeTab(t))) return;
}
export function reopenClosed() {
  const p = app.closed.pop();
  if (p) void openFiles([p]);
}
export function moveTab(from: number, to: number) {
  const tab = current();
  const [t] = app.tabs.splice(from, 1);
  app.tabs.splice(to, 0, t);
  app.active = tab ? app.tabs.indexOf(tab) : -1;
  persistTabs();
}

export async function setFullscreen(on: boolean) {
  app.fullscreen = on;
  await host.setFullscreen(on).catch(() => {});
}

let before: { zoom: Zoom; continuous: boolean; fullscreen: boolean } | null = null;
export async function setPresenting(on: boolean) {
  const tab = current();
  if (on === app.presenting || (on && tab?.status !== "ready")) return;
  app.presenting = on;
  app.curtain = "";
  if (on && tab) {
    const page = tab.page;
    before = { zoom: tab.zoom, continuous: tab.continuous, fullscreen: app.fullscreen };
    tab.setTool("select");
    tab.viewer!.setPresenting(true);
    Object.assign(tab, { zoom: "page", continuous: false });
    tab.applyView();
    tab.viewer!.goTo(page);
    await setFullscreen(true);
  } else if (before) {
    const b = before;
    before = null;
    if (tab) {
      const page = tab.page;
      tab.viewer?.setPresenting(false);
      Object.assign(tab, { zoom: b.zoom, continuous: b.continuous });
      tab.applyView();
      tab.viewer?.goTo(page);
    }
    await setFullscreen(b.fullscreen);
  }
  tab?.viewer?.el.focus();
}

export function setPageColors(mode: typeof settings.pageColors) {
  settings.pageColors = mode;
  saveSettings();
  for (const t of app.tabs) t.applyView();
}
export function applySettings() {
  saveSettings();
  host.setTheme(settings.theme === "auto" ? null : settings.theme);
  for (const t of app.tabs) t.applyView();
}

const natural = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
/** Nächste oder vorherige Datei im selben Ordner, im selben Tab. */
export async function siblingFile(dir: 1 | -1) {
  const tab = current();
  if (!tab) return;
  const files = (await host.listDir(dirname(tab.path))).filter(isSupported).sort((a, b) => natural.compare(basename(a), basename(b)));
  const next = files[files.indexOf(tab.path) + dir];
  if (!next) return toast(L("Keine weitere Datei im Ordner.", "No more files in this folder."));
  const i = app.tabs.indexOf(tab);
  if (!(await mayClose(tab))) return;
  if (app.tabs.some((t) => t.path === next)) return void openFiles([next]);
  app.tabs[i] = new Tab(next, hooks);
  tab.destroy();
  activate(i);
}

export async function renameCurrent(name: string) {
  const tab = current();
  if (!tab || !name.trim() || name === tab.name) return;
  const to = joinPath(dirname(tab.path), name.trim());
  try {
    await host.rename(tab.path, to);
    const f = store.files.find((x) => x.path === tab.path);
    if (f) f.path = to;
    tab.path = to;
    persistTabs();
  } catch (e) {
    toast(String(e));
  }
}
export async function trashCurrent() {
  const tab = current();
  if (!tab) return;
  const v = await ask(L("In den Papierkorb legen?", "Move to trash?"), tab.name, [
    { label: L("Abbrechen", "Cancel"), value: "" },
    { label: L("In den Papierkorb", "Move to trash"), value: "ok", danger: true },
  ]);
  if (!v) return;
  try {
    await host.trash(tab.path);
    const path = tab.path;
    await closeTab(tab, true);
    app.closed.pop();
    forgetFile(path);
  } catch (e) {
    toast(String(e));
  }
}
export function forgetFile(path: string) {
  const i = store.files.findIndex((f) => f.path === path);
  if (i >= 0) store.files.splice(i, 1);
  void dropThumb(path);
  saveState();
}

export async function saveAs() {
  const tab = current();
  if (tab?.status !== "ready") return;
  const ext = tab.name.split(".").pop() ?? "pdf";
  const to = await host.pickSave(tab.path, ext);
  if (to) await tab.save(to);
}
export async function exportText() {
  const tab = current();
  if (tab?.status !== "ready") return;
  const to = await host.pickSave(tab.path.replace(/\.[^.\\/]+$/, "") + ".txt", "txt");
  if (!to) return;
  const parts: string[] = [];
  for (let p = 0; p < tab.info!.pageCount; p++) parts.push((await tab.engine!.text(p, 4)).text);
  try {
    await host.write(to, new TextEncoder().encode(parts.join("\n\f\n")).buffer as ArrayBuffer);
    toast(L("Text exportiert", "Text exported"));
  } catch (e) {
    toast(String(e));
  }
}

/** Kopiert einen Seitenausschnitt als Bild. */
export async function copyArea() {
  const tab = current();
  const a = tab?.area;
  if (!tab || !a) return;
  const scale = Math.max(2, (tab.scale * 96 * devicePixelRatio) / 72);
  const turned = tab.rotation;
  const make = async () => {
    const [w, h] = [tab.info!.sizes[a.page * 2], tab.info!.sizes[a.page * 2 + 1]];
    const { rotateRect } = await import("./viewer/geometry.ts");
    const clip = rotateRect(a.rect, w, h, turned).map((v) => Math.round(v * scale)) as [number, number, number, number];
    const r = await tab.engine!.render({ page: a.page, scale, rotation: turned, clip }, 0);
    const c = document.createElement("canvas");
    [c.width, c.height] = [r.width, r.height];
    c.getContext("2d")!.putImageData(new ImageData(new Uint8ClampedArray(r.pixels), r.width, r.height), 0, 0);
    return new Promise<Blob>((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error("PNG"))), "image/png"));
  };
  try {
    // WebKit verlangt das Promise direkt im ClipboardItem.
    await navigator.clipboard.write([new ClipboardItem({ "image/png": make() })]);
    toast(L("Bild kopiert", "Image copied"));
    tab.area = null;
  } catch (e) {
    toast(L("Kopieren fehlgeschlagen: ", "Copy failed: ") + (e as Error).message);
  }
}
export async function areaText(): Promise<string> {
  const tab = current();
  const a = tab?.area;
  if (!tab || !a) return "";
  const t = await tab.engine!.text(a.page);
  let out = "";
  for (let i = 0; i < t.text.length; i++) {
    if (t.text[i] === "\n") {
      if (out && !out.endsWith("\n")) out += "\n";
      continue;
    }
    const x = (t.boxes[i * 4] + t.boxes[i * 4 + 2]) / 2;
    const y = (t.boxes[i * 4 + 1] + t.boxes[i * 4 + 3]) / 2;
    if (x >= a.rect[0] && x <= a.rect[2] && y >= a.rect[1] && y <= a.rect[3]) out += t.text[i];
  }
  return out.trim();
}
export async function copyText(text: string) {
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
    toast(L("Kopiert", "Copied"));
  } catch (e) {
    toast(L("Kopieren fehlgeschlagen: ", "Copy failed: ") + (e as Error).message);
  }
}
export async function copySelection() {
  const tab = current();
  if (!tab) return;
  if (!tab.info?.canCopy) return toast(L("Dieses Dokument erlaubt kein Kopieren.", "This document does not allow copying."));
  if (tab.area) return copyArea();
  const s = await tab.viewer?.selection();
  if (s) await copyText(s.text);
}
export function lookup(template: string, text: string) {
  void host.openUrl(template.replace("%s", encodeURIComponent(text.replace(/\s+/g, " ").trim().slice(0, 1500)))).catch((e) => toast(String(e)));
}

export async function start() {
  window.addEventListener("unhandledrejection", (e) => {
    if (!(e.reason instanceof Cancelled)) toast(String(e.reason?.message ?? e.reason));
  });
  host.setTheme(settings.theme === "auto" ? null : settings.theme);
  if (settings.restoreSession) {
    for (const p of store.tabs) app.tabs.push(new Tab(p, hooks));
    if (app.tabs[store.active]) activate(store.active);
  }
  host.onOpenRequest((r) => void openFiles(r.files, r));
  for (const r of await host.ready()) if (r.files.length) await openFiles(r.files, r);
  host.onDrop((files) => void openFiles(files.filter(isSupported)), (on) => (app.dragging = on));
  host.onClose(async () => {
    for (const t of app.tabs) if (t.edit.dirty && !(await mayClose(t))) return false;
    persistTabs();
    await flushStores();
    return true;
  });
  setInterval(() => void current()?.checkReload(), 1500);
  activity();
}
