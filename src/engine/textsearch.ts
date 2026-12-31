import type { SearchQuery } from "./types.ts";

interface Folded {
  text: string;
  /** Position im Original je Zeichen von `text`. */
  map: number[];
}

const WORD = /[\p{L}\p{N}_]/u;

/**
 * Vereinheitlicht Text für die Suche: Zeilenumbrüche werden zu Leerzeichen,
 * Trennstriche am Zeilenende verschwinden, ohne `matchCase` auch Groß-/
 * Kleinschreibung, Akzente und Ligaturen.
 */
export function fold(src: string, matchCase: boolean): Folded {
  let text = "";
  const map: number[] = [];
  for (let i = 0; i < src.length; ) {
    const cp = src.codePointAt(i)!;
    const ch = String.fromCodePoint(cp);
    const at = i;
    i += ch.length;
    if (cp === 0xad) continue;
    if (/\s/.test(ch)) {
      if (text !== "" && !text.endsWith(" ")) {
        text += " ";
        map.push(at);
      }
      continue;
    }
    if ((ch === "-" || ch === "‐") && src[i] === "\n" && at > 0 && /\p{L}/u.test(src[at - 1]) && /\p{Ll}/u.test(src[i + 1] ?? "")) {
      i++;
      continue;
    }
    let out = ch.normalize("NFKC");
    if (!matchCase) out = out.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
    if (out === "’" || out === "‘") out = "'";
    else if (out === "“" || out === "”" || out === "„") out = '"';
    for (let k = 0; k < out.length; k++) {
      text += out[k];
      map.push(at);
    }
  }
  return { text, map };
}

/** Liefert Treffer als [Start, Ende)-Paare im Originaltext. */
export function findAll(src: string, q: SearchQuery, limit = 5000): [number, number][] {
  const needle = fold(q.text.trim(), q.matchCase).text;
  if (!needle) return [];
  const hay = fold(src, q.matchCase);
  const out: [number, number][] = [];
  let from = 0;
  while (out.length < limit) {
    const at = hay.text.indexOf(needle, from);
    if (at < 0) break;
    const end = at + needle.length;
    from = end;
    if (q.wholeWord) {
      if (at > 0 && WORD.test(hay.text[at - 1])) continue;
      if (end < hay.text.length && WORD.test(hay.text[end])) continue;
    }
    out.push([hay.map[at], hay.map[end - 1] + 1]);
  }
  return out;
}
