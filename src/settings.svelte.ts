import { host } from "./host.ts";
import type { Rotation } from "./engine/types.ts";
import type { Spread } from "./viewer/geometry.ts";
import type { Zoom } from "./viewer/viewer.ts";

export const defaults = {
  language: "auto" as "auto" | "de" | "en",
  theme: "auto" as "auto" | "light" | "dark",
  /** Der Schreibtisch schimmert leicht durch den App-Hintergrund. */
  translucent: true,
  /** Seitenfarben: wie gedruckt, Sepia, dunkel oder passend zur Oberfläche. */
  pageColors: "original" as "original" | "sepia" | "dark" | "auto",
  defaultZoom: "width" as Zoom,
  defaultSpread: "single" as Spread,
  continuous: true,
  pageGap: 14,
  showLinks: false,
  restoreSession: true,
  rememberFiles: true,
  autoReload: true,
  sidebarOpen: true,
  sidebarWidth: 264,
  ebookFontSize: 12,
  ebookPageWidth: 480,
  ebookPageHeight: 680,
  author: "",
  annotColor: "#ffd84d",
  inkColor: "#d93a3a",
  inkWidth: 2,
  textSize: 14,
  translateUrl: "https://translate.google.com/?sl=auto&tl=de&op=translate&text=%s",
  searchUrl: "https://www.google.com/search?q=%s",
  /** Für die SyncTeX-Rückwärtssuche, z. B.: code -g "%f:%l" */
  editorCommand: "",
  speechRate: 1,
  shortcuts: {} as Record<string, string[]>,
};
export type Settings = typeof defaults;

export interface Favorite {
  page: number;
  name: string;
}
export interface FileState {
  path: string;
  title: string;
  opened: number;
  pinned?: boolean;
  page: number;
  pages: number;
  fy: number;
  zoom: Zoom;
  spread: Spread;
  continuous: boolean;
  rtl: boolean;
  rotation: Rotation;
  favorites: Favorite[];
}
interface AppState {
  files: FileState[];
  tabs: string[];
  active: number;
}

export const settings: Settings = $state(structuredClone(defaults));
export const store: AppState = $state({ files: [], tabs: [], active: -1 });
export const paths = $state({ settings: "" });

/** Übernimmt nur bekannte Schlüssel mit passendem Typ. */
function merge(target: any, src: any) {
  if (!src || typeof src !== "object") return;
  for (const k of Object.keys(target)) {
    const v = src[k];
    if (v === undefined || v === null) continue;
    if (typeof v === typeof target[k] || k === "defaultZoom") target[k] = v;
  }
}

export async function loadStores() {
  try {
    merge(settings, await host.loadStore("settings"));
  } catch (e) {
    console.warn("Einstellungen unlesbar, nutze Standardwerte", e);
  }
  try {
    merge(store, await host.loadStore("state"));
  } catch (e) {
    console.warn("Verlauf unlesbar", e);
  }
}

let timer: Record<string, number> = {};
function later(name: "settings" | "state", value: () => unknown) {
  clearTimeout(timer[name]);
  timer[name] = window.setTimeout(() => void flush(name, value), 400);
}
async function flush(name: "settings" | "state", value: () => unknown) {
  clearTimeout(timer[name]);
  delete timer[name];
  const p = await host.saveStore(name, value()).catch((e) => (console.error(e), ""));
  if (name === "settings") paths.settings = p;
}
export const saveSettings = () => later("settings", () => settings);
export const saveState = () => later("state", () => store);
export const flushStores = () => Promise.all([flush("settings", () => settings), flush("state", () => store)]);

export const fileState = (path: string) => store.files.find((f) => f.path === path);
export function rememberFile(f: FileState) {
  if (!settings.rememberFiles) return;
  const i = store.files.findIndex((x) => x.path === f.path);
  if (i >= 0) Object.assign(store.files[i], f);
  else store.files.unshift(f);
  if (store.files.length > 300) {
    const old = [...store.files].filter((x) => !x.pinned && !x.favorites.length).sort((a, b) => a.opened - b.opened)[0];
    if (old) store.files.splice(store.files.indexOf(old), 1);
  }
  saveState();
}
