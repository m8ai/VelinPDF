/// <reference lib="webworker" />
/** Ein Worker je Dokument: Ein Absturz reißt keine anderen Tabs mit, und
 *  Schließen gibt den gesamten Speicher frei. */
import { MuBackend, pdfFromJpegs } from "./mupdf-backend.ts";
import type { DocInfo, LayoutOptions, OpenResult, SearchQuery } from "./types.ts";
import type { Backend } from "./backend.ts";
import { findAll } from "./textsearch.ts";

let doc: Backend | null = null;

const api: Record<string, (...a: any[]) => unknown> = {
  async open(data: ArrayBuffer, name: string, layout: LayoutOptions): Promise<OpenResult> {
    const head = new TextDecoder("latin1").decode(new Uint8Array(data, 0, Math.min(8, data.byteLength)));
    if (head.startsWith("AT&TFORM")) {
      const { DjvuBackend } = await import("./djvu-backend.ts");
      doc = new DjvuBackend(data);
    } else {
      doc = new MuBackend(data, name, layout);
    }
    if (doc.needsPassword()) return { status: "password", wrong: false };
    return { status: "ok", info: doc.info() };
  },
  unlock(password: string): OpenResult {
    if (!doc!.unlock(password)) return { status: "password", wrong: true };
    return { status: "ok", info: doc!.info() };
  },
  relayout(layout: LayoutOptions): DocInfo {
    doc!.relayout(layout);
    return doc!.info();
  },
  search(page: number, query: SearchQuery) {
    return findAll(doc!.text(page).text, query);
  },
  async printPdf(pages: number[], dpi: number) {
    if (doc!.printPdf) return doc!.printPdf(pages);
    const images: ArrayBuffer[] = [];
    for (const p of pages) images.push(await doc!.jpeg(p, dpi));
    return pdfFromJpegs(images, dpi);
  },
};

self.onmessage = async (e: MessageEvent<{ id: number; method: string; args: any[] }>) => {
  const { id, method, args } = e.data;
  try {
    const fn = api[method] ?? (doc as any)?.[method]?.bind(doc);
    if (!fn) throw new Error(`Nicht unterstützt: ${method}`);
    const value: any = await fn(...args);
    const transfer: Transferable[] = [];
    if (value instanceof ArrayBuffer) transfer.push(value);
    else if (value?.pixels instanceof ArrayBuffer) transfer.push(value.pixels);
    self.postMessage({ id, value }, transfer);
  } catch (err) {
    self.postMessage({ id, error: err instanceof Error ? err.message : String(err) });
  }
};
self.postMessage({ ready: true });
