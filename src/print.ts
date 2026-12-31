import { host } from "./host.ts";
import type { Tab } from "./tab.svelte.ts";

export interface PrintJob {
  pages: number[];
  scaling: "fit" | "actual";
  dpi: number;
}

/** „1-3, 7, 10-“ → Seitenindizes; null bei Unsinn. */
export function parseRange(s: string, count: number): number[] | null {
  const out = new Set<number>();
  for (const part of s.split(/[,;]/)) {
    const m = /^\s*(\d*)\s*(?:([-–])\s*(\d*))?\s*$/.exec(part);
    if (!m || (!m[1] && !m[3])) return null;
    const a = m[1] ? +m[1] : 1;
    const b = m[2] ? (m[3] ? +m[3] : count) : a;
    if (a < 1 || b < a || a > count) return null;
    for (let i = a; i <= Math.min(b, count); i++) out.add(i - 1);
  }
  return out.size ? [...out].sort((x, y) => x - y) : null;
}

export async function printDocument(tab: Tab, job: PrintJob, progress: (share: number) => void, signal: AbortSignal) {
  if (host.printsPdf) {
    const data = await tab.engine!.printPdf(job.pages, job.dpi, signal);
    await tab.syncEdit();
    return host.printPdf(data, tab.title, job.scaling);
  }
  const root = document.getElementById("print-root")!;
  root.replaceChildren();
  const urls: string[] = [];
  const cleanup = () => {
    root.replaceChildren();
    urls.forEach((u) => URL.revokeObjectURL(u));
  };
  try {
    for (const [k, p] of job.pages.entries()) {
      const data = await tab.engine!.jpeg(p, job.dpi, 1, signal);
      const url = URL.createObjectURL(new Blob([data], { type: "image/jpeg" }));
      urls.push(url);
      const [w, h] = [tab.info!.sizes[p * 2], tab.info!.sizes[p * 2 + 1]];
      const sheet = document.createElement("div");
      sheet.className = `sheet ${job.scaling}${w > h ? " landscape" : ""}`;
      const img = new Image();
      img.src = url;
      if (job.scaling === "actual") {
        img.style.width = `${w}pt`;
        img.style.height = `${h}pt`;
      }
      sheet.append(img);
      root.append(sheet);
      await img.decode();
      progress((k + 1) / job.pages.length);
    }
  } catch (e) {
    cleanup();
    throw e;
  }
  // Der native Dialog blockiert nicht überall; Bilder bis zum nächsten Druck behalten.
  window.addEventListener("afterprint", () => setTimeout(cleanup, 60_000), { once: true });
  await host.print();
}
