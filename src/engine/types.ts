export type Rect = [number, number, number, number];
export type Rotation = 0 | 90 | 180 | 270;

export interface OutlineNode {
  title: string;
  page: number; // -1: kein Ziel im Dokument
  y?: number;
  uri?: string;
  children: OutlineNode[];
}

export interface DocInfo {
  pageCount: number;
  /** [Breite, Höhe] je Seite in Punkten; ab `measured` nur geschätzt. */
  sizes: Float32Array;
  measured: number;
  kind: "pdf" | "reflow" | "fixed" | "djvu";
  format: string;
  meta: Record<string, string>;
  outline: OutlineNode[];
  attachments: string[];
  canCopy: boolean;
  canPrint: boolean;
  canAnnotate: boolean;
}

export type OpenResult = { status: "ok"; info: DocInfo } | { status: "password"; wrong: boolean };

/** Farbumsetzung der Seite: `black` und `white` als 0xRRGGBB. */
export interface PageTint {
  invert: boolean;
  black: number;
  white: number;
}

export interface RenderRequest {
  page: number;
  scale: number; // Gerätepixel je Punkt
  rotation: Rotation;
  /** Ausschnitt in Gerätepixeln der (gedrehten) Seite. */
  clip?: Rect;
  tint?: PageTint | null;
  hideAnnots?: boolean;
}

export interface RenderResult {
  width: number;
  height: number;
  pixels: ArrayBuffer;
}

/** Seitentext; `boxes` enthält je UTF-16-Einheit x0,y0,x1,y1. */
export interface PageText {
  text: string;
  boxes: Float32Array;
}

export interface PageLink {
  rect: Rect;
  uri?: string;
  page?: number;
  y?: number;
}

export type AnnotKind =
  | "Highlight" | "Underline" | "StrikeOut" | "Squiggly"
  | "Text" | "FreeText" | "Ink" | "Square" | "Circle" | "Line" | "Stamp";

export interface Annot {
  id: number;
  page: number;
  type: string;
  rect: Rect;
  color: string | null;
  contents: string;
  author: string;
  opacity: number;
  borderWidth: number;
  fontSize: number;
  movable: boolean;
  resizable: boolean;
}

export interface NewAnnot {
  type: AnnotKind;
  page: number;
  color: string;
  contents?: string;
  author?: string;
  opacity?: number;
  borderWidth?: number;
  fontSize?: number;
  rect?: Rect;
  /** Zeilenrechtecke für Textmarkierungen. */
  lines?: Rect[];
  strokes?: [number, number][][];
  line?: [number, number, number, number];
  arrow?: boolean;
  image?: ArrayBuffer;
}

export interface AnnotPatch {
  color?: string;
  contents?: string;
  rect?: Rect;
  move?: [number, number];
  opacity?: number;
  borderWidth?: number;
  fontSize?: number;
}

export interface EditState {
  dirty: boolean;
  canUndo: boolean;
  canRedo: boolean;
}

export interface SearchQuery {
  text: string;
  matchCase: boolean;
  wholeWord: boolean;
}

export interface LayoutOptions {
  width: number;
  height: number;
  em: number;
}
