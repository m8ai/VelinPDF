import type { PageText, Rect, Rotation } from "../engine/types.ts";

export type Pt = [number, number];

/** Seitenpunkt → Lage auf der gedrehten Seite (gleicher Maßstab). */
export function rotatePoint([x, y]: Pt, w: number, h: number, r: Rotation): Pt {
  if (r === 90) return [h - y, x];
  if (r === 180) return [w - x, h - y];
  if (r === 270) return [y, w - x];
  return [x, y];
}
export function unrotatePoint([x, y]: Pt, w: number, h: number, r: Rotation): Pt {
  if (r === 90) return [y, h - x];
  if (r === 180) return [w - x, h - y];
  if (r === 270) return [w - y, x];
  return [x, y];
}
export function rotateRect(b: Rect, w: number, h: number, r: Rotation): Rect {
  const [ax, ay] = rotatePoint([b[0], b[1]], w, h, r);
  const [bx, by] = rotatePoint([b[2], b[3]], w, h, r);
  return [Math.min(ax, bx), Math.min(ay, by), Math.max(ax, bx), Math.max(ay, by)];
}
export const normRect = (a: Pt, b: Pt): Rect => [
  Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1]),
];
export const inside = (r: Rect, [x, y]: Pt, pad = 0) =>
  x >= r[0] - pad && x <= r[2] + pad && y >= r[1] - pad && y <= r[3] + pad;

/** Zeichen genau unter dem Punkt oder -1. */
export function charAt(t: PageText, [x, y]: Pt, pad = 2): number {
  const b = t.boxes;
  for (let i = 0, k = 0; i < t.text.length; i++, k += 4) {
    if (t.text[i] === "\n") continue;
    if (x >= b[k] - pad && x <= b[k + 2] + pad && y >= b[k + 1] - pad && y <= b[k + 3] + pad) return i;
  }
  return -1;
}

/** Nächstgelegene Einfügemarke; Zeilen zählen mehr als Spalten. */
export function caretAt(t: PageText, [x, y]: Pt): number {
  const b = t.boxes;
  let best = 0;
  let bestD = Infinity;
  for (let i = 0, k = 0; i < t.text.length; i++, k += 4) {
    if (t.text[i] === "\n") continue;
    const dx = x < b[k] ? b[k] - x : x > b[k + 2] ? x - b[k + 2] : 0;
    const dy = y < b[k + 1] ? b[k + 1] - y : y > b[k + 3] ? y - b[k + 3] : 0;
    const d = dx + dy * 5;
    if (d < bestD) {
      bestD = d;
      best = x > (b[k] + b[k + 2]) / 2 ? i + 1 : i;
    }
  }
  return best;
}

/** Fasst einen Zeichenbereich zu einem Rechteck je Zeile zusammen. */
export function rangeRects(t: PageText, from: number, to: number): Rect[] {
  const out: Rect[] = [];
  let cur: Rect | null = null;
  const b = t.boxes;
  for (let i = from; i < to; i++) {
    if (t.text[i] === "\n") {
      cur = null;
      continue;
    }
    const k = i * 4;
    const [x0, y0, x1, y1] = [b[k], b[k + 1], b[k + 2], b[k + 3]];
    if (x1 <= x0 || y1 <= y0) continue;
    const mid = (y0 + y1) / 2;
    if (cur && mid > cur[1] && mid < cur[3] && x0 < cur[2] + (y1 - y0) * 3 && x0 > cur[0] - 1) {
      cur[1] = Math.min(cur[1], y0);
      cur[2] = Math.max(cur[2], x1);
      cur[3] = Math.max(cur[3], y1);
    } else {
      cur = [x0, y0, x1, y1];
      out.push(cur);
    }
  }
  return out;
}

const WORD = /[\p{L}\p{N}\p{M}_'’-]/u;
export function wordAt(text: string, i: number): [number, number] {
  if (!WORD.test(text[i] ?? "")) return [i, i + 1];
  let a = i;
  let b = i + 1;
  while (a > 0 && WORD.test(text[a - 1])) a--;
  while (b < text.length && WORD.test(text[b])) b++;
  return [a, b];
}
export function lineAt(text: string, i: number): [number, number] {
  const a = text.lastIndexOf("\n", i - 1) + 1;
  const b = text.indexOf("\n", i);
  return [a, b < 0 ? text.length : b];
}

export type Spread = "single" | "facing" | "book";

/** Ordnet Seiten zu Reihen; beim Buch steht die Titelseite allein. */
export function buildRows(count: number, spread: Spread): number[][] {
  const rows: number[][] = [];
  let i = 0;
  if (spread === "book" && count) rows.push([i++]);
  const n = spread === "single" ? 1 : 2;
  for (; i < count; i += n) rows.push(n === 2 && i + 1 < count ? [i, i + 1] : [i]);
  return rows;
}
