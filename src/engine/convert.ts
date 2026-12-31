/** Bereitet Formate auf, die MuPDF nicht direkt liest: RAR/7z-Comics,
 *  gepackte FB2-Bücher sowie WebP/AVIF-Bilder. */
import { Archive } from "libarchive.js";
import ArchiveWorker from "libarchive.js/dist/worker-bundle.js?worker";

const IMAGE = /\.(jpe?g|png|gif|bmp|tiff?|webp|avif|jxr|jp2)$/i;
const TRANSCODE = /\.(webp|avif)$/i;

const crcTable = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n >>> 0;
});
function crc32(d: Uint8Array) {
  let c = 0xffffffff;
  for (let i = 0; i < d.length; i++) c = crcTable[(c ^ d[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** Unkomprimiertes ZIP; die Bilder darin sind bereits komprimiert. */
export function storeZip(files: { name: string; data: Uint8Array }[]): ArrayBuffer {
  const enc = new TextEncoder();
  const items = files.map((f) => ({ ...f, raw: enc.encode(f.name), crc: crc32(f.data), at: 0 }));
  const size = items.reduce((n, f) => n + 76 + 2 * f.raw.length + f.data.length, 22);
  const out = new Uint8Array(size);
  const v = new DataView(out.buffer);
  let p = 0;
  const common = (f: (typeof items)[0]) => {
    v.setUint16(p, 20, true);
    v.setUint16(p + 2, 0x800, true); // UTF-8-Namen
    v.setUint32(p + 10, f.crc, true);
    v.setUint32(p + 14, f.data.length, true);
    v.setUint32(p + 18, f.data.length, true);
    v.setUint16(p + 22, f.raw.length, true);
  };
  for (const f of items) {
    f.at = p;
    v.setUint32(p, 0x04034b50, true);
    p += 4;
    common(f);
    p += 26;
    out.set(f.raw, p);
    p += f.raw.length;
    out.set(f.data, p);
    p += f.data.length;
  }
  const dir = p;
  for (const f of items) {
    v.setUint32(p, 0x02014b50, true);
    v.setUint16(p + 4, 20, true);
    p += 6;
    common(f);
    v.setUint32(p + 36, f.at, true);
    p += 40;
    out.set(f.raw, p);
    p += f.raw.length;
  }
  v.setUint32(p, 0x06054b50, true);
  v.setUint16(p + 8, items.length, true);
  v.setUint16(p + 10, items.length, true);
  v.setUint32(p + 12, p - dir, true);
  v.setUint32(p + 16, dir, true);
  return out.buffer;
}

async function transcode(data: BlobPart, type: "image/png" | "image/jpeg"): Promise<ArrayBuffer> {
  const bmp = await createImageBitmap(new Blob([data]));
  const c = document.createElement("canvas");
  [c.width, c.height] = [bmp.width, bmp.height];
  c.getContext("2d")!.drawImage(bmp, 0, 0);
  bmp.close();
  const blob = await new Promise<Blob | null>((r) => c.toBlob(r, type, 0.93));
  if (!blob) throw new Error("Bild konnte nicht gelesen werden.");
  return blob.arrayBuffer();
}

async function unpack(data: ArrayBuffer, wanted: RegExp) {
  Archive.init({ getWorker: () => new ArchiveWorker() } as any);
  const timeout = new Promise<never>((_, rej) =>
    setTimeout(() => rej(new Error("Das Archiv konnte nicht gelesen werden.")), 60_000),
  );
  const run = async () => {
    const ar = await Archive.open(new File([data], "archive"));
    try {
      const list = (await (ar as any).client.extractFiles()) as { path: string; type: string; fileData: Uint8Array }[];
      return list.filter((f) => f.type === "FILE" && wanted.test(f.path) && !/(^|\/)(__MACOSX|\._)/.test(f.path));
    } finally {
      await ar.close();
    }
  };
  return Promise.race([run(), timeout]);
}

const latin1 = new TextDecoder("latin1");
const natural = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

export async function prepare(data: ArrayBuffer, name: string): Promise<{ data: ArrayBuffer; name: string }> {
  const head = latin1.decode(new Uint8Array(data, 0, Math.min(16, data.byteLength)));
  const ext = name.toLowerCase().split(".").pop() ?? "";

  if ((head.startsWith("RIFF") && head.slice(8, 12) === "WEBP") || head.slice(4, 12) === "ftypavif")
    return { data: await transcode(data, "image/png"), name: "bild.png" };

  if (ext === "fbz" || /\.fb2\.zip$/i.test(name)) {
    const [book] = await unpack(data, /\.fb2$/i);
    if (!book) throw new Error("Das Archiv enthält kein FB2-Buch.");
    return { data: new Uint8Array(book.fileData).buffer, name: "buch.fb2" };
  }

  const rar = head.startsWith("Rar!");
  const seven = head.startsWith("7z\xbc\xaf\x27\x1c");
  // MuPDF liest CBZ selbst, kennt aber kein WebP/AVIF.
  const webpZip = head.startsWith("PK") && ext === "cbz" && /\.(webp|avif)/i.test(latin1.decode(data.slice(-Math.min(data.byteLength, 1 << 20))));
  if (rar || seven || webpZip) {
    const files = await unpack(data, IMAGE);
    if (!files.length) throw new Error("Das Archiv enthält keine Bilder.");
    files.sort((a, b) => natural.compare(a.path, b.path));
    const out = [];
    for (const [i, f] of files.entries()) {
      const web = TRANSCODE.test(f.path);
      const bytes = web ? new Uint8Array(await transcode(f.fileData as BlobPart, "image/jpeg")) : f.fileData;
      const suffix = web ? "jpg" : f.path.split(".").pop()!.toLowerCase();
      out.push({ name: `${String(i + 1).padStart(5, "0")}.${suffix}`, data: bytes });
    }
    return { data: storeZip(out), name: "comic.cbz" };
  }
  return { data, name };
}
