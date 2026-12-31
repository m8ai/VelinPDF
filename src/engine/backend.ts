import type {
  Annot, AnnotPatch, DocInfo, EditState, LayoutOptions, NewAnnot, PageLink, PageText,
  Rect, RenderRequest, RenderResult,
} from "./types.ts";

export interface Backend {
  needsPassword(): boolean;
  unlock(password: string): boolean;
  info(): DocInfo;
  relayout(layout: LayoutOptions): void;
  measure(from: number, to: number): Float32Array;
  render(req: RenderRequest): RenderResult | Promise<RenderResult>;
  jpeg(page: number, dpi: number): ArrayBuffer | Promise<ArrayBuffer>;
  text(page: number): PageText;
  links(page: number): PageLink[];
  contentBox(page: number): Rect;
  annots?(page: number): Annot[];
  addAnnot?(a: NewAnnot): Annot;
  patchAnnot?(page: number, id: number, p: AnnotPatch): Annot | null;
  deleteAnnot?(page: number, id: number): void;
  undo?(): void;
  redo?(): void;
  editState?(): EditState;
  save?(): ArrayBuffer;
  markSaved?(): void;
  /** Druckfertiges PDF der gewählten Seiten; ohne eigene Umsetzung aus Bildern gebaut. */
  printPdf?(pages: number[]): ArrayBuffer;
  attachment?(name: string): ArrayBuffer;
}
