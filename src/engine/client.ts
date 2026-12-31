import EngineWorker from "./worker.ts?worker";
import { prepare } from "./convert.ts";
import type {
  Annot, AnnotPatch, DocInfo, EditState, LayoutOptions, NewAnnot, OpenResult, PageLink, PageText,
  Rect, RenderRequest, RenderResult, SearchQuery,
} from "./types.ts";

export const Priority = { urgent: 0, visible: 1, nearby: 2, thumbnail: 3, background: 4 } as const;

interface Job {
  id: number;
  method: string;
  args: unknown[];
  transfer: Transferable[];
  priority: number;
  resolve(v: any): void;
  reject(e: Error): void;
}

export class Cancelled extends Error {}

/** Verwaltet den Worker eines Dokuments. Es ist immer nur ein Auftrag
 *  unterwegs, damit Sichtbares spätere Hintergrundarbeit überholen kann. */
export class Engine {
  private worker = new EngineWorker();
  private queue: Job[] = [];
  private active: Job | null = null;
  private ready = false;
  private nextId = 1;
  private dead: Error | null = null;

  constructor() {
    this.worker.onmessage = (e) => {
      if (e.data.ready) this.ready = true;
      else {
        const job = this.active!;
        this.active = null;
        if (e.data.error !== undefined) job.reject(new Error(e.data.error));
        else job.resolve(e.data.value);
      }
      this.pump();
    };
    this.worker.onerror = (e) => this.fail(new Error(e.message || "Die Anzeige-Engine ist abgestürzt."));
  }

  private fail(err: Error) {
    this.dead = err;
    this.active?.reject(err);
    this.active = null;
    for (const j of this.queue.splice(0)) j.reject(err);
  }

  private pump() {
    if (this.active || !this.ready || !this.queue.length) return;
    let best = 0;
    for (let i = 1; i < this.queue.length; i++) if (this.queue[i].priority < this.queue[best].priority) best = i;
    const job = this.queue.splice(best, 1)[0];
    this.active = job;
    this.worker.postMessage({ id: job.id, method: job.method, args: job.args }, job.transfer);
  }

  call<T>(method: string, args: unknown[] = [], priority: number = Priority.urgent, signal?: AbortSignal, transfer: Transferable[] = []): Promise<T> {
    if (this.dead) return Promise.reject(this.dead);
    return new Promise<T>((resolve, reject) => {
      if (signal?.aborted) return reject(new Cancelled());
      const job: Job = { id: this.nextId++, method, args, transfer, priority, resolve, reject };
      signal?.addEventListener("abort", () => {
        const i = this.queue.indexOf(job);
        if (i >= 0) this.queue.splice(i, 1);
        reject(new Cancelled());
      }, { once: true });
      this.queue.push(job);
      this.pump();
    });
  }

  async open(raw: ArrayBuffer, rawName: string, layout: LayoutOptions) {
    const { data, name } = await prepare(raw, rawName);
    return this.call<OpenResult>("open", [data, name, layout], 0, undefined, [data]);
  }
  unlock = (pw: string) => this.call<OpenResult>("unlock", [pw]);
  relayout = (l: LayoutOptions) => this.call<DocInfo>("relayout", [l]);
  measure = (a: number, b: number) => this.call<Float32Array>("measure", [a, b], Priority.nearby);
  render = (r: RenderRequest, priority: number, signal?: AbortSignal) => this.call<RenderResult>("render", [r], priority, signal);
  jpeg = (page: number, dpi: number, p: number = Priority.background, signal?: AbortSignal) => this.call<ArrayBuffer>("jpeg", [page, dpi], p, signal);
  text = (page: number, p: number = Priority.visible) => this.call<PageText>("text", [page], p);
  links = (page: number) => this.call<PageLink[]>("links", [page], Priority.visible);
  contentBox = (page: number) => this.call<Rect>("contentBox", [page]);
  search = (page: number, q: SearchQuery, signal?: AbortSignal) => this.call<[number, number][]>("search", [page, q], Priority.nearby, signal);
  annots = (page: number, p: number = Priority.visible) => this.call<Annot[]>("annots", [page], p);
  addAnnot = (a: NewAnnot) => this.call<Annot>("addAnnot", [a]);
  patchAnnot = (page: number, id: number, c: AnnotPatch) => this.call<Annot | null>("patchAnnot", [page, id, c]);
  deleteAnnot = (page: number, id: number) => this.call<void>("deleteAnnot", [page, id]);
  undo = () => this.call<void>("undo");
  redo = () => this.call<void>("redo");
  editState = () => this.call<EditState>("editState");
  save = () => this.call<ArrayBuffer>("save");
  markSaved = () => this.call<void>("markSaved");
  printPdf = (pages: number[], dpi: number, signal?: AbortSignal) => this.call<ArrayBuffer>("printPdf", [pages, dpi], Priority.urgent, signal);
  attachment = (name: string) => this.call<ArrayBuffer>("attachment", [name]);

  destroy() {
    this.fail(new Cancelled());
    this.worker.terminate();
  }
}
