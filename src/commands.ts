import {
  activate, app, applySettings, closeOthers, closeTab, copySelection, current, exportText, forgetFile, isDark, lookup,
  pickAndOpen, reopenClosed, saveAs, setFullscreen, setPageColors, setPresenting, siblingFile,
  toast, trashCurrent, type SidePanel,
} from "./app.svelte.ts";
import { flushSync } from "svelte";
import { desktop, host, mac } from "./host.ts";
import { L } from "./i18n.ts";
import { canSpeak, pauseSpeech, speak, speech, stopSpeech } from "./speech.svelte.ts";
import { saveSettings, settings, store } from "./settings.svelte.ts";
import type { Tab } from "./tab.svelte.ts";
import type { Tool } from "./viewer/viewer.ts";

export interface Command {
  id: string;
  title: string;
  group: string;
  keys: string[];
  run(): void;
  enabled?: () => boolean;
}

const doc = () => current()?.status === "ready";
const pdf = () => doc() && !!current()!.info!.canAnnotate;
const withTab = (f: (t: Tab) => void) => () => {
  const t = current();
  if (t?.status === "ready") f(t);
};

export function togglePanel(p: SidePanel) {
  if (settings.sidebarOpen && app.panel === p) settings.sidebarOpen = false;
  else {
    app.panel = p;
    settings.sidebarOpen = true;
  }
  saveSettings();
}

function markOrTool(tool: Tool) {
  const t = current();
  if (!t?.info?.canAnnotate) return toast(L("Anmerkungen gibt es nur in PDF-Dateien.", "Annotations need a PDF file."));
  if (t.selection && ["Highlight", "Underline", "StrikeOut", "Squiggly"].includes(tool)) {
    void t.viewer!.markSelection(tool as "Highlight", settings.annotColor);
    t.selection = null;
  } else t.setTool(t.tool === tool ? "select" : tool);
}

async function insertImage() {
  const t = current();
  if (!t?.info?.canAnnotate) return;
  const [p] = await host.pickOpen(true);
  if (!p) return;
  const image = await host.read(p);
  const bmp = await createImageBitmap(new Blob([image]));
  const [pw, ph] = [t.info.sizes[t.page * 2], t.info.sizes[t.page * 2 + 1]];
  const w = Math.min(pw * 0.4, bmp.width * 0.75);
  const h = (w * bmp.height) / bmp.width;
  bmp.close();
  await t.addAnnot({ type: "Stamp", page: t.page, color: "#000000", image, rect: [(pw - w) / 2, (ph - h) / 2, (pw + w) / 2, (ph + h) / 2] });
}

export function openFind() {
  const t = current();
  if (t?.status !== "ready") return;
  // Sofort einhängen und fokussieren, sonst lösen schnell getippte Buchstaben Kürzel aus.
  flushSync(() => (t.find.open = true));
  const input = document.querySelector<HTMLInputElement>("#find-input");
  input?.focus();
  input?.select();
}

/** Titel sind Funktionen der Sprache, daher wird die Liste bei Bedarf gebaut. */
export function commands(): Command[] {
  const F = L("Datei", "File");
  const V = L("Ansicht", "View");
  const N = L("Navigation", "Navigation");
  const A = L("Anmerken", "Annotate");
  const T = L("Werkzeuge", "Tools");
  const list: (Omit<Command, "keys"> & { keys?: string[] })[] = [
    { id: "open", group: F, title: L("Datei öffnen …", "Open file…"), keys: ["mod+o"], run: () => void pickAndOpen() },
    { id: "close", group: F, title: L("Tab schließen", "Close tab"), keys: ["mod+w", "mod+f4"], run: () => { const t = current(); if (t) void closeTab(t); else if (desktop) void host.close(); } },
    { id: "closeOthers", group: F, title: L("Andere Tabs schließen", "Close other tabs"), enabled: () => app.tabs.length > 1, run: () => { const t = current(); if (t) void closeOthers(t); } },
    { id: "reopen", group: F, title: L("Geschlossenen Tab wieder öffnen", "Reopen closed tab"), keys: ["mod+shift+t"], enabled: () => app.closed.length > 0, run: reopenClosed },
    { id: "save", group: F, title: L("Anmerkungen speichern", "Save annotations"), keys: ["mod+s"], enabled: pdf, run: withTab((t) => (t.edit.dirty ? void t.save() : void 0)) },
    { id: "saveAs", group: F, title: L("Speichern unter …", "Save as…"), keys: ["mod+shift+s"], enabled: doc, run: () => void saveAs() },
    { id: "exportText", group: F, title: L("Als Text exportieren …", "Export as text…"), enabled: doc, run: () => void exportText() },
    { id: "print", group: F, title: L("Drucken …", "Print…"), keys: ["mod+p"], enabled: doc, run: () => { if (current()!.info!.canPrint) app.dialog = { kind: "print" }; else toast(L("Dieses Dokument erlaubt kein Drucken.", "This document does not allow printing.")); } },
    { id: "rename", group: F, title: L("Umbenennen …", "Rename…"), keys: ["f2"], enabled: () => doc() && desktop, run: () => (app.dialog = { kind: "rename" }) },
    { id: "trash", group: F, title: L("In den Papierkorb legen …", "Move to trash…"), enabled: () => doc() && desktop, run: () => void trashCurrent() },
    { id: "reveal", group: F, title: L("Im Ordner zeigen", "Show in folder"), enabled: () => !!current() && desktop, run: () => void host.reveal(current()!.path).catch((e) => toast(String(e))) },
    { id: "copyPath", group: F, title: L("Dateipfad kopieren", "Copy file path"), enabled: () => !!current(), run: () => void navigator.clipboard.writeText(current()!.path) },
    { id: "reload", group: F, title: L("Neu laden", "Reload"), keys: ["r"], enabled: () => !!current(), run: () => void current()!.reload() },
    { id: "nextFile", group: F, title: L("Nächste Datei im Ordner", "Next file in folder"), keys: ["mod+shift+arrowright"], enabled: doc, run: () => void siblingFile(1) },
    { id: "prevFile", group: F, title: L("Vorherige Datei im Ordner", "Previous file in folder"), keys: ["mod+shift+arrowleft"], enabled: doc, run: () => void siblingFile(-1) },
    { id: "properties", group: F, title: L("Dokumenteigenschaften", "Document properties"), keys: ["mod+d"], enabled: doc, run: () => (app.dialog = { kind: "properties" }) },

    { id: "zoomIn", group: V, title: L("Vergrößern", "Zoom in"), keys: ["mod++", "mod+=", "+", "="], enabled: doc, run: withTab((t) => t.zoomBy(1)) },
    { id: "zoomOut", group: V, title: L("Verkleinern", "Zoom out"), keys: ["mod+-", "-"], enabled: doc, run: withTab((t) => t.zoomBy(-1)) },
    { id: "fitPage", group: V, title: L("Ganze Seite", "Fit page"), keys: ["mod+0"], enabled: doc, run: withTab((t) => t.setZoom("page")) },
    { id: "actual", group: V, title: L("Originalgröße (100 %)", "Actual size (100%)"), keys: ["mod+1"], enabled: doc, run: withTab((t) => t.setZoom(1)) },
    { id: "fitWidth", group: V, title: L("Seitenbreite", "Fit width"), keys: ["mod+2"], enabled: doc, run: withTab((t) => t.setZoom("width")) },
    { id: "fitContent", group: V, title: L("Inhaltsbreite", "Fit content"), keys: ["mod+3"], enabled: doc, run: withTab((t) => t.setZoom("content")) },
    { id: "toggleFit", group: V, title: L("Zwischen Seite und Breite wechseln", "Toggle fit page / width"), keys: ["z"], enabled: doc, run: withTab((t) => t.setZoom(t.zoom === "page" ? "width" : "page")) },
    { id: "single", group: V, title: L("Einzelne Seiten", "Single pages"), keys: ["mod+6"], enabled: doc, run: withTab((t) => t.setSpread("single")) },
    { id: "facing", group: V, title: L("Doppelseiten", "Facing pages"), keys: ["mod+7"], enabled: doc, run: withTab((t) => t.setSpread("facing")) },
    { id: "book", group: V, title: L("Buchansicht (mit Titelseite)", "Book view (with cover)"), keys: ["mod+8"], enabled: doc, run: withTab((t) => t.setSpread("book")) },
    { id: "continuous", group: V, title: L("Fortlaufend scrollen an/aus", "Toggle continuous scrolling"), keys: ["c"], enabled: doc, run: withTab((t) => t.toggleContinuous()) },
    { id: "rtl", group: V, title: L("Manga-Modus (rechts nach links)", "Manga mode (right to left)"), enabled: doc, run: withTab((t) => t.toggleRtl()) },
    { id: "rotateRight", group: V, title: L("Nach rechts drehen", "Rotate right"), keys: ["]", "mod+shift++"], enabled: doc, run: withTab((t) => t.rotate(90)) },
    { id: "rotateLeft", group: V, title: L("Nach links drehen", "Rotate left"), keys: ["[", "mod+shift+-"], enabled: doc, run: withTab((t) => t.rotate(-90)) },
    { id: "present", group: V, title: L("Präsentation", "Presentation"), keys: ["f5", "mod+l"], enabled: doc, run: () => void setPresenting(!app.presenting) },
    { id: "fullscreen", group: V, title: L("Vollbild", "Full screen"), keys: mac ? ["ctrl+meta+f", "f11"] : ["f11"], run: () => void setFullscreen(!app.fullscreen) },
    { id: "colorsOriginal", group: V, title: L("Seitenfarben: Original", "Page colors: original"), run: () => setPageColors("original") },
    { id: "colorsSepia", group: V, title: L("Seitenfarben: Sepia", "Page colors: sepia"), run: () => setPageColors("sepia") },
    { id: "colorsDark", group: V, title: L("Seitenfarben: Dunkel", "Page colors: dark"), run: () => setPageColors("dark") },
    { id: "invert", group: V, title: L("Dunkle Seiten an/aus", "Toggle dark pages"), keys: ["i"], run: () => setPageColors(settings.pageColors === "dark" ? "original" : "dark") },
    { id: "theme", group: V, title: L("Helle / dunkle Oberfläche", "Light / dark interface"), keys: ["mod+shift+d"], run: () => { settings.theme = isDark() ? "light" : "dark"; applySettings(); } },
    { id: "links", group: V, title: L("Links hervorheben", "Highlight links"), enabled: doc, run: () => { settings.showLinks = !settings.showLinks; applySettings(); } },
    { id: "hideAnnots", group: V, title: L("Anmerkungen ein-/ausblenden", "Show / hide annotations"), enabled: pdf, run: withTab((t) => { t.hideAnnots = !t.hideAnnots; t.applyView(); }) },
    { id: "fontUp", group: V, title: L("E-Book: Schrift größer", "E-book: larger text"), keys: ["mod+shift+."], enabled: () => doc() && current()!.info!.kind === "reflow", run: withTab((t) => void t.setFontSize(t.fontSize + 1)) },
    { id: "fontDown", group: V, title: L("E-Book: Schrift kleiner", "E-book: smaller text"), keys: ["mod+shift+,"], enabled: () => doc() && current()!.info!.kind === "reflow", run: withTab((t) => void t.setFontSize(t.fontSize - 1)) },

    { id: "sidebar", group: N, title: L("Seitenleiste", "Sidebar"), keys: ["f12", "mod+b"], run: () => { settings.sidebarOpen = !settings.sidebarOpen; saveSettings(); } },
    { id: "outline", group: N, title: L("Inhaltsverzeichnis", "Table of contents"), run: () => togglePanel("outline") },
    { id: "pages", group: N, title: L("Seitenvorschau", "Page thumbnails"), run: () => togglePanel("pages") },
    { id: "favorites", group: N, title: L("Lesezeichen", "Bookmarks"), run: () => togglePanel("favorites") },
    { id: "annots", group: N, title: L("Anmerkungsliste", "Annotation list"), enabled: pdf, run: () => togglePanel("annots") },
    { id: "find", group: N, title: L("Suchen", "Find"), keys: ["mod+f", "/"], enabled: doc, run: openFind },
    { id: "findNext", group: N, title: L("Nächster Treffer", "Next match"), keys: ["f3", "mod+g"], enabled: doc, run: withTab((t) => (t.find.open ? t.findStep(1) : openFind())) },
    { id: "findPrev", group: N, title: L("Vorheriger Treffer", "Previous match"), keys: ["shift+f3", "mod+shift+g"], enabled: doc, run: withTab((t) => t.findStep(-1)) },
    { id: "goto", group: N, title: L("Gehe zu Seite …", "Go to page…"), keys: ["g"], enabled: doc, run: () => (document.querySelector("#page-input") as HTMLInputElement)?.select() },
    { id: "nextPage", group: N, title: L("Nächste Seite", "Next page"), keys: ["n", "mod+pagedown"], enabled: doc, run: withTab((t) => t.viewer!.step(1)) },
    { id: "prevPage", group: N, title: L("Vorherige Seite", "Previous page"), keys: ["p", "mod+pageup"], enabled: doc, run: withTab((t) => t.viewer!.step(-1)) },
    { id: "firstPage", group: N, title: L("Erste Seite", "First page"), keys: ["home", "mod+home"], enabled: doc, run: withTab((t) => t.viewer!.goTo(0, { jump: true })) },
    { id: "lastPage", group: N, title: L("Letzte Seite", "Last page"), keys: ["end", "mod+end"], enabled: doc, run: withTab((t) => t.viewer!.goTo(t.info!.pageCount - 1, { jump: true })) },
    { id: "back", group: N, title: L("Zurück", "Back"), keys: ["alt+arrowleft", "backspace"], enabled: () => !!current()?.back.length, run: withTab((t) => t.goBack()) },
    { id: "forward", group: N, title: L("Vorwärts", "Forward"), keys: ["alt+arrowright", "shift+backspace"], enabled: () => !!current()?.fwd.length, run: withTab((t) => t.goForward()) },
    { id: "bookmark", group: N, title: L("Lesezeichen setzen / entfernen", "Add / remove bookmark"), keys: ["b"], enabled: doc, run: withTab((t) => t.toggleFavorite()) },
    { id: "nextTab", group: N, title: L("Nächster Tab", "Next tab"), keys: ["ctrl+tab"], enabled: () => app.tabs.length > 0, run: () => activate((app.active + 1) % app.tabs.length) },
    { id: "prevTab", group: N, title: L("Vorheriger Tab", "Previous tab"), keys: ["ctrl+shift+tab"], enabled: () => app.tabs.length > 0, run: () => activate((app.active - 1 + app.tabs.length) % app.tabs.length) },
    { id: "home", group: N, title: L("Startseite", "Home"), keys: ["mod+t"], run: () => activate(-1) },

    { id: "highlight", group: A, title: L("Hervorheben", "Highlight"), keys: ["a"], enabled: pdf, run: () => markOrTool("Highlight") },
    { id: "underline", group: A, title: L("Unterstreichen", "Underline"), keys: ["u"], enabled: pdf, run: () => markOrTool("Underline") },
    { id: "strike", group: A, title: L("Durchstreichen", "Strike out"), keys: ["s"], enabled: pdf, run: () => markOrTool("StrikeOut") },
    { id: "squiggly", group: A, title: L("Unterschlängeln", "Squiggly underline"), enabled: pdf, run: () => markOrTool("Squiggly") },
    { id: "ink", group: A, title: L("Freihand zeichnen", "Draw freehand"), keys: ["d"], enabled: pdf, run: () => markOrTool("Ink") },
    { id: "freetext", group: A, title: L("Text einfügen", "Insert text"), keys: ["t"], enabled: pdf, run: () => markOrTool("FreeText") },
    { id: "note", group: A, title: L("Notiz einfügen", "Insert note"), enabled: pdf, run: () => markOrTool("Text") },
    { id: "rect", group: A, title: L("Rechteck", "Rectangle"), enabled: pdf, run: () => markOrTool("Square") },
    { id: "circle", group: A, title: L("Ellipse", "Ellipse"), enabled: pdf, run: () => markOrTool("Circle") },
    { id: "line", group: A, title: L("Linie", "Line"), enabled: pdf, run: () => markOrTool("Line") },
    { id: "arrow", group: A, title: L("Pfeil", "Arrow"), enabled: pdf, run: () => markOrTool("arrow") },
    { id: "image", group: A, title: L("Bild oder Unterschrift einfügen …", "Insert image or signature…"), enabled: pdf, run: () => void insertImage() },
    { id: "undo", group: A, title: L("Rückgängig", "Undo"), keys: ["mod+z"], enabled: () => !!current()?.edit.canUndo, run: withTab((t) => void t.undo()) },
    { id: "redo", group: A, title: L("Wiederholen", "Redo"), keys: ["mod+shift+z", "mod+y"], enabled: () => !!current()?.edit.canRedo, run: withTab((t) => void t.redo()) },
    { id: "deleteAnnot", group: A, title: L("Anmerkung löschen", "Delete annotation"), keys: mac ? ["delete", "mod+backspace"] : ["delete"], enabled: () => !!current()?.picked, run: withTab((t) => void t.deleteAnnot(t.picked!.annot)) },

    { id: "copy", group: T, title: L("Auswahl kopieren", "Copy selection"), keys: ["mod+c"], enabled: doc, run: () => void copySelection() },
    { id: "selectAll", group: T, title: L("Alles auswählen", "Select all"), keys: ["mod+a"], enabled: doc, run: withTab((t) => t.viewer!.selectAll()) },
    { id: "translate", group: T, title: L("Auswahl übersetzen", "Translate selection"), enabled: () => !!current()?.selection, run: withTab((t) => lookup(settings.translateUrl, t.selection!.text)) },
    { id: "websearch", group: T, title: L("Auswahl im Web suchen", "Search the web for selection"), enabled: () => !!current()?.selection, run: withTab((t) => lookup(settings.searchUrl, t.selection!.text)) },
    { id: "speak", group: T, title: L("Vorlesen", "Read aloud"), enabled: () => canSpeak && doc() && !speech.active, run: withTab((t) => void speak(t)) },
    { id: "speakPause", group: T, title: L("Vorlesen anhalten / fortsetzen", "Pause / resume reading"), enabled: () => speech.active, run: pauseSpeech },
    { id: "speakStop", group: T, title: L("Vorlesen beenden", "Stop reading"), enabled: () => speech.active, run: stopSpeech },
    { id: "palette", group: T, title: L("Befehle und Dateien durchsuchen", "Search commands and files"), keys: ["mod+k", "mod+shift+p"], run: () => { flushSync(() => { app.paletteText = ""; app.palette = !app.palette; }); document.querySelector<HTMLInputElement>(".palette-input input")?.focus(); } },
    { id: "settings", group: T, title: L("Einstellungen", "Settings"), keys: ["mod+,"], run: () => (app.dialog = { kind: "settings" }) },
    { id: "shortcuts", group: T, title: L("Tastenkürzel", "Keyboard shortcuts"), keys: ["f1", "?"], run: () => (app.dialog = { kind: "shortcuts" }) },
    { id: "clearHistory", group: T, title: L("Verlauf löschen", "Clear history"), enabled: () => store.files.length > 0, run: () => { for (const f of store.files.filter((x) => !x.pinned && !x.favorites.length)) forgetFile(f.path); } },
  ];
  return list.map((c) => ({ ...c, keys: settings.shortcuts[c.id] ?? c.keys ?? [] }));
}

export function comboOf(e: KeyboardEvent): string {
  let key = e.key.toLowerCase();
  if (key === " ") key = "space";
  if (["control", "shift", "alt", "meta", "dead", "altgraph"].includes(key)) return "";
  // AltGr liefert auf Windows Strg+Alt; das getippte Zeichen zählt (z. B. „[“).
  const altgr = e.getModifierState?.("AltGraph") || (e.ctrlKey && e.altKey && key.length === 1);
  const mod = !altgr && (mac ? e.metaKey : e.ctrlKey);
  let s = "";
  if (mac && e.ctrlKey) s += "ctrl+";
  if (mac && e.metaKey && e.ctrlKey) s += "meta+";
  else if (mod) s += key === "tab" && !mac ? "ctrl+" : "mod+";
  if (e.altKey && !altgr && !(mac && key.length === 1)) s += "alt+";
  // Bei Satzzeichen steckt Shift schon im Zeichen, außer zusammen mit Mod.
  if (e.shiftKey && (key.length > 1 || mod || /[a-z]/.test(key))) s += "shift+";
  return s + key;
}

export function prettyKey(k: string): string {
  const names: Record<string, string> = mac
    ? { mod: "⌘", shift: "⇧", alt: "⌥", ctrl: "⌃", meta: "⌘", arrowleft: "←", arrowright: "→", backspace: "⌫", delete: "⌦" }
    : {
        mod: L("Strg", "Ctrl"), ctrl: L("Strg", "Ctrl"), shift: L("Umschalt", "Shift"), alt: "Alt", arrowleft: "←", arrowright: "→",
        backspace: L("Rück", "Backspace"), delete: L("Entf", "Del"), pagedown: L("Bild ab", "PgDn"), pageup: L("Bild auf", "PgUp"),
        home: L("Pos1", "Home"), end: L("Ende", "End"), tab: "Tab",
      };
  const parts = k.endsWith("++") ? [...k.slice(0, -2).split("+"), "+"] : k === "+" ? ["+"] : k.split("+");
  return parts.map((p) => names[p] ?? (p.length === 1 ? p.toUpperCase() : p[0].toUpperCase() + p.slice(1))).join(mac ? "" : "+");
}

/** Zentrale Tastatursteuerung. */
export function handleKey(e: KeyboardEvent) {
  if (e.defaultPrevented || e.isComposing) return;
  const combo = comboOf(e);
  if (!combo) return;
  const el = e.target as HTMLElement;
  const typing = el.matches?.("input:not([type=checkbox]):not([type=range]), textarea, select, [contenteditable]");
  const tab = current();
  const plain = !/^(mod|ctrl|alt|meta)\+/.test(combo) && !/f\d+$/.test(combo);

  if (combo === "escape") return escape(tab);
  if (app.dialog.kind !== "none") return;
  if (typing && (plain || ["mod+c", "mod+a", "mod+z", "mod+y", "mod+shift+z", "mod+x", "mod+v", "alt+arrowleft", "alt+arrowright"].includes(combo))) return;
  if (app.palette && combo !== "mod+k") return;

  if (app.presenting && tab?.viewer) {
    if (combo === "." || combo === "w") {
      const c = combo === "." ? "black" : "white";
      app.curtain = app.curtain === c ? "" : c;
      return e.preventDefault();
    }
    const dir = { space: 1, enter: 1, arrowright: 1, arrowdown: 1, pagedown: 1, arrowleft: -1, arrowup: -1, pageup: -1, backspace: -1, "shift+space": -1 }[combo];
    if (dir) {
      app.curtain = "";
      tab.viewer.step(dir as 1);
      return e.preventDefault();
    }
  }
  const digit = /^mod\+shift\+([1-9])$/.exec(combo) ?? /^alt\+([1-9])$/.exec(combo);
  if (digit && app.tabs.length) {
    activate(Math.min(app.tabs.length, +digit[1] === 9 ? app.tabs.length : +digit[1]) - 1);
    return e.preventDefault();
  }
  const cmd = commands().find((c) => c.keys.includes(combo));
  if (cmd) {
    if (el.closest?.("button") && combo === "enter") return;
    e.preventDefault();
    if (!cmd.enabled || cmd.enabled()) cmd.run();
    return;
  }
  // Tasten des Webviews (Neu laden, Webseitensuche) unterdrücken.
  if (desktop && ["mod+r", "mod+shift+r", "f7", "mod+j", "mod+u"].includes(combo)) return e.preventDefault();
  const v = tab?.viewer;
  if (!v || tab.status !== "ready" || typing) return;
  const inSidebar = el.closest?.(".sidebar, [role=dialog]");
  if (inSidebar) return;
  const nav: Record<string, () => void> = {
    space: () => v.scrollScreen(1), "shift+space": () => v.scrollScreen(-1),
    pagedown: () => v.scrollScreen(1), pageup: () => v.scrollScreen(-1),
    j: () => v.scrollScreen(1, 0.12), k: () => v.scrollScreen(-1, 0.12),
    arrowdown: () => v.scrollScreen(1, 0.12), arrowup: () => v.scrollScreen(-1, 0.12),
    arrowright: () => (v.el.scrollWidth > v.el.clientWidth ? v.el.scrollBy({ left: 80 }) : v.step(tab.rtl ? -1 : 1)),
    arrowleft: () => (v.el.scrollWidth > v.el.clientWidth ? v.el.scrollBy({ left: -80 }) : v.step(tab.rtl ? 1 : -1)),
  };
  if (nav[combo] && !(el.closest?.("button") && combo === "space")) {
    e.preventDefault();
    nav[combo]();
  }
}

function escape(tab: Tab | null) {
  if (app.dialog.kind === "confirm") return app.dialog.answer("");
  if (app.dialog.kind !== "none") return void (app.dialog = { kind: "none" });
  if (app.palette) {
    app.palette = false;
    return tab?.viewer?.el.focus();
  }
  if (app.presenting) return void setPresenting(false);
  if (tab?.picked) return tab.viewer!.pickAnnot(null);
  if (tab?.area) return void (tab.area = null);
  if (tab && tab.tool !== "select") return tab.setTool("select");
  if (tab?.selection) return tab.viewer!.clearSelection();
  if (tab?.find.open) return tab.closeFind();
  if (app.fullscreen) return void setFullscreen(false);
  tab?.viewer?.el.focus();
}
