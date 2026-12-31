/** Kleiner SyncTeX-Leser für Vorwärts- und Rückwärtssuche. */

const SP_PER_BP = 65781.76; // skalierte Punkte je PDF-Punkt

interface Node {
  file: number;
  line: number;
  page: number;
  x: number;
  y: number;
  w: number;
  h: number;
  d: number;
}

export interface SyncTex {
  files: Map<number, string>;
  nodes: Node[];
}

export function parseSyncTex(text: string): SyncTex {
  const files = new Map<number, string>();
  const nodes: Node[] = [];
  let unit = 1;
  let mag = 1000;
  let xOff = 0;
  let yOff = 0;
  let page = 0;
  let inContent = false;
  const conv = (v: string) => (Number(v) * unit * mag) / 1000 / SP_PER_BP;
  for (const line of text.split("\n")) {
    if (line.startsWith("Input:")) {
      const m = /^Input:(\d+):(.*)$/.exec(line);
      if (m) files.set(+m[1], m[2]);
    } else if (!inContent) {
      const [key, value] = [line.slice(0, line.indexOf(":")), line.slice(line.indexOf(":") + 1)];
      if (key === "Unit") unit = +value || 1;
      else if (key === "Magnification") mag = +value || 1000;
      else if (key === "X Offset") xOff = +value || 0;
      else if (key === "Y Offset") yOff = +value || 0;
      else if (key === "Content" || line === "Content:") inContent = true;
    } else if (line[0] === "{") {
      page = +line.slice(1) - 1;
    } else if ("[(hvxkg$".includes(line[0] ?? "~")) {
      const m = /^.(\d+),(\d+)(?:,-?\d+)?:(-?\d+),(-?\d+)(?::(-?\d+)(?:,(-?\d+),(-?\d+))?)?/.exec(line);
      if (!m) continue;
      nodes.push({
        file: +m[1],
        line: +m[2],
        page,
        x: conv(m[3]) + xOff / SP_PER_BP,
        y: conv(m[4]) + yOff / SP_PER_BP,
        w: conv(m[5] ?? "0"),
        h: conv(m[6] ?? "0"),
        d: conv(m[7] ?? "0"),
      });
    }
  }
  return { files, nodes };
}

/** Rückwärts: Punkt auf der Seite → Quelldatei und Zeile. */
export function inverse(s: SyncTex, page: number, x: number, y: number) {
  let best: Node | null = null;
  let bestScore = Infinity;
  for (const n of s.nodes) {
    if (n.page !== page || !s.files.has(n.file)) continue;
    const top = n.y - n.h;
    const bottom = n.y + n.d;
    const dy = y < top ? top - y : y > bottom ? y - bottom : 0;
    const dx = x < n.x ? n.x - x : x > n.x + n.w ? x - n.x - n.w : 0;
    // Bei gleichem Abstand gewinnt die kleinere Box, also der genauere Ort.
    const score = dy * 4 + dx + n.w * n.h * 1e-6 + (n.h + n.d) * 1e-3;
    if (score < bestScore) {
      bestScore = score;
      best = n;
    }
  }
  return best && { file: s.files.get(best.file)!, line: best.line };
}

const norm = (p: string) => p.replace(/\\/g, "/").replace(/\/\.\//g, "/").toLowerCase();

/** Vorwärts: Quelldatei und Zeile → Ort im Dokument. */
export function forward(s: SyncTex, file: string, line: number) {
  const want = norm(file);
  const base = want.slice(want.lastIndexOf("/") + 1);
  let ids = [...s.files].filter(([, f]) => norm(f) === want).map(([i]) => i);
  if (!ids.length) ids = [...s.files].filter(([, f]) => norm(f).split("/").pop() === base).map(([i]) => i);
  let best: Node | null = null;
  for (const n of s.nodes) {
    if (!ids.includes(n.file)) continue;
    if (!best || Math.abs(n.line - line) < Math.abs(best.line - line)) best = n;
  }
  if (!best) return null;
  const at = best;
  // Glue und Kerning haben keine Höhe; dann liefert die umgebende Zeilenbox den Ort.
  let box: Node = at;
  if (at.h + at.d < 1)
    for (const n of s.nodes)
      if (n.page === at.page && n.h + n.d >= 1 && at.x >= n.x - 1 && at.x <= n.x + n.w + 1 && at.y >= n.y - n.h - 0.1 && at.y <= n.y + n.d + 0.1)
        if (box === at || n.h + n.d < box.h + box.d) box = n;
  return { page: at.page, x: box.x, y: box.y - box.h, h: box.h + box.d };
}

export async function readSyncTex(data: ArrayBuffer): Promise<SyncTex> {
  const b = new Uint8Array(data);
  if (b[0] !== 0x1f || b[1] !== 0x8b) return parseSyncTex(new TextDecoder().decode(b));
  const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream("gzip"));
  return parseSyncTex(await new Response(stream).text());
}
