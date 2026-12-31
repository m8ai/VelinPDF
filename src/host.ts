/** Zugriff aufs Betriebssystem. Im Browser (Entwicklung, Tests) springt ein
 *  einfacher Ersatz mit Datei-Dialog und localStorage ein. */
import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { open as openDialog, save as saveDialog } from "@tauri-apps/plugin-dialog";
import { openUrl, revealItemInDir } from "@tauri-apps/plugin-opener";

export interface OpenRequest {
  files: string[];
  page: number | null;
  zoom: string | null;
  view: string | null;
  search: string | null;
  fullscreen: boolean;
  presentation: boolean;
  sourceFile: string | null;
  sourceLine: number | null;
}

export const desktop = isTauri();
export const mac = /Mac/.test(navigator.platform);
/** Fenster, die einen durchscheinenden Hintergrund haben (siehe tauri.*.conf.json). */
export const canGlass = desktop && (mac || /Win/.test(navigator.platform));
export const EXTENSIONS = [
  "pdf", "epub", "mobi", "prc", "azw", "fb2", "fbz", "xps", "oxps", "cbz", "cbr", "cb7", "cbt", "djvu", "djv",
  "chm", "svg", "txt", "png", "jpg", "jpeg", "gif", "bmp", "tif", "tiff", "webp", "avif", "jp2", "jxr", "psd",
];

/** Header dürfen nur ASCII enthalten, daher alles andere als \u-Escape. */
const asHeader = (s: string) => JSON.stringify(s).replace(/[\u007f-\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);

const memory = new Map<string, File>();

export function basename(p: string) {
  return p.split(/[\\/]/).pop() || p;
}
export function dirname(p: string) {
  return p.slice(0, Math.max(0, p.length - basename(p).length - 1)) || "/";
}
export function joinPath(dir: string, name: string) {
  const sep = dir.includes("\\") ? "\\" : "/";
  return dir.endsWith(sep) ? dir + name : dir + sep + name;
}
export const isSupported = (p: string) => EXTENSIONS.includes(p.toLowerCase().split(".").pop() ?? "");

function download(name: string, data: ArrayBuffer | Blob) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(data instanceof Blob ? data : new Blob([data]));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}

function addBrowserFiles(files: Iterable<File>) {
  return [...files].map((f) => {
    memory.set(`/browser/${f.name}`, f);
    return `/browser/${f.name}`;
  });
}

export const host = {
  async ready(): Promise<OpenRequest[]> {
    return desktop ? invoke("frontend_ready") : [];
  },
  onOpenRequest(cb: (r: OpenRequest) => void) {
    if (desktop) void listen<OpenRequest>("open-request", (e) => cb(e.payload));
  },
  onDrop(cb: (files: string[]) => void, hover: (on: boolean) => void) {
    if (desktop) {
      void getCurrentWebview().onDragDropEvent(({ payload: p }) => {
        hover(p.type === "enter" || p.type === "over");
        if (p.type === "drop") cb(p.paths);
      });
      return;
    }
    window.addEventListener("dragover", (e) => {
      e.preventDefault();
      hover(true);
    });
    window.addEventListener("dragleave", (e) => !e.relatedTarget && hover(false));
    window.addEventListener("drop", (e) => {
      e.preventDefault();
      hover(false);
      cb(addBrowserFiles(e.dataTransfer?.files ?? []));
    });
  },
  async read(path: string): Promise<ArrayBuffer> {
    if (desktop) return invoke<ArrayBuffer>("read_document", { path });
    const f = memory.get(path);
    if (!f) throw new Error("Datei nicht mehr verfügbar.");
    return f.arrayBuffer();
  },
  async write(path: string, data: ArrayBuffer) {
    if (desktop) {
      await invoke("write_document", new Uint8Array(data), { headers: { "x-path": asHeader(path) } });
    } else {
      memory.set(path, new File([data], basename(path)));
      download(basename(path), data);
    }
  },
  async stat(path: string): Promise<{ size: number; mtime: number } | null> {
    if (desktop) return invoke("stat_file", { path });
    const f = memory.get(path);
    return f ? { size: f.size, mtime: f.lastModified } : null;
  },
  async listDir(path: string): Promise<string[]> {
    return desktop ? invoke("list_dir", { path }) : [...memory.keys()];
  },
  rename: (from: string, to: string) => invoke<void>("rename_file", { from, to }),
  trash: (path: string) => invoke<void>("trash_file", { path }),
  reveal: (path: string) => revealItemInDir(path),
  openEditor: (command: string, file: string, line: number) => invoke<void>("open_in_editor", { command, file, line }),
  async openUrl(url: string) {
    if (desktop) await openUrl(url);
    else window.open(url, "_blank", "noopener");
  },
  async loadStore(name: "settings" | "state"): Promise<any> {
    const s = desktop ? await invoke<string | null>("load_store", { name }) : localStorage.getItem(`velinpdf.${name}`);
    return s ? JSON.parse(s) : null;
  },
  async saveStore(name: "settings" | "state", value: unknown): Promise<string> {
    const json = JSON.stringify(value, null, 2);
    if (desktop) return invoke("save_store", { name, json });
    localStorage.setItem(`velinpdf.${name}`, json);
    return "";
  },
  async pickOpen(images = false): Promise<string[]> {
    const ext = images ? ["png", "jpg", "jpeg", "gif", "bmp"] : EXTENSIONS;
    if (desktop) {
      const r = await openDialog({ multiple: !images, filters: [{ name: images ? "Bilder" : "Dokumente", extensions: ext }] });
      return r === null ? [] : Array.isArray(r) ? r : [r];
    }
    return new Promise((res) => {
      const i = document.createElement("input");
      i.type = "file";
      i.multiple = !images;
      i.accept = ext.map((e) => `.${e}`).join(",");
      i.onchange = () => res(addBrowserFiles(i.files ?? []));
      i.oncancel = () => res([]);
      i.click();
    });
  },
  async pickSave(suggested: string, ext: string): Promise<string | null> {
    if (desktop) return saveDialog({ defaultPath: suggested, filters: [{ name: ext.toUpperCase(), extensions: [ext] }] });
    return `/browser/${basename(suggested)}`;
  },
  async print() {
    if (desktop) await invoke("print_window");
    else window.print();
  },
  /** macOS druckt fertige PDFs über PDFKit statt über die Web-Ansicht. */
  printsPdf: desktop && mac,
  printPdf: (data: ArrayBuffer, title: string, scaling: string) =>
    invoke<void>("print_pdf", new Uint8Array(data), { headers: { "x-title": asHeader(title), "x-scaling": asHeader(scaling) } }),
  async setLanguage(lang: "de" | "en") {
    if (desktop) await invoke("set_menu_language", { german: lang === "de" });
  },
  async setFullscreen(on: boolean) {
    if (desktop) await getCurrentWindow().setFullscreen(on);
    else if (on) await document.documentElement.requestFullscreen?.().catch(() => {});
    else if (document.fullscreenElement) await document.exitFullscreen();
  },
  setTitle(t: string) {
    document.title = t;
    if (desktop) void getCurrentWindow().setTitle(t);
  },
  setTheme(t: "light" | "dark" | null) {
    if (desktop) void getCurrentWindow().setTheme(t);
  },
  minimize: () => getCurrentWindow().minimize(),
  toggleMaximize: () => getCurrentWindow().toggleMaximize(),
  close: () => getCurrentWindow().close(),
  destroyWindow: () => getCurrentWindow().destroy(),
  onClose(cb: () => Promise<boolean>) {
    if (desktop)
      void getCurrentWindow().onCloseRequested(async (e) => {
        if (!(await cb())) e.preventDefault();
      });
    else window.addEventListener("beforeunload", () => void cb());
  },
};
