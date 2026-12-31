// Bedient die gebaute App (dist/) im echten Browser. Vorher: npm run build
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { preview } from "vite";
import { chromium } from "playwright";

const FIX = new URL("./fixtures/", import.meta.url).pathname;
let server, browser, url;
before(async () => {
  server = await preview({ preview: { port: 0 }, logLevel: "silent" });
  url = server.resolvedUrls.local[0];
  browser = await chromium.launch();
});
after(async () => {
  await browser?.close();
  await server?.close();
});

async function app(fn) {
  const ctx = await browser.newContext({ viewport: { width: 1200, height: 800 }, locale: "de-DE", acceptDownloads: true, permissions: ["clipboard-read", "clipboard-write"] });
  const p = await ctx.newPage();
  p.setDefaultTimeout(8000);
  const errors = [];
  p.on("pageerror", (e) => errors.push(e.message));
  await p.goto(url);
  await p.waitForSelector(".titlebar");
  const open = async (f, wait = true) => {
    const [fc] = await Promise.all([p.waitForEvent("filechooser"), p.click('.tabs [aria-label="Datei öffnen"]')]);
    await fc.setFiles(path.isAbsolute(f) ? f : FIX + f);
    if (wait) await p.waitForSelector(".stage-tab:not(.hidden) .page.ready");
  };
  const pager = () => p.locator(".pager").innerText().then(async (t) => `${await p.locator("#page-input").inputValue()}${t.replace(/\s/g, "")}`);
  const until = async (f, want, what = "") => {
    let v;
    for (let i = 0; i < 80; i++) {
      v = await f();
      if (typeof want === "function" ? want(v) : v === want) return v;
      await p.waitForTimeout(60);
    }
    assert.fail(`${what} erwartet ${want}, war ${JSON.stringify(v)}`);
  };
  /** Anteil dunkler Pixel und Mittelfarbe des ersten sichtbaren Seitenbilds. */
  const pixels = () => p.evaluate(() => {
    const c = document.querySelector(".stage-tab:not(.hidden) .page canvas.base");
    const d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
    let dark = 0;
    const mid = (Math.floor(c.height / 2) * c.width + Math.floor(c.width / 2)) * 4;
    for (let i = 0; i < d.length; i += 4) if (d[i] + d[i + 1] + d[i + 2] < 300) dark++;
    return { dark: dark / (d.length / 4), mid: [...d.slice(mid, mid + 3)], corner: [...d.slice(0, 3)] };
  });
  const line = (n) => p.evaluate((n) => {
    const r = document.querySelector(".stage-tab:not(.hidden) .page").getBoundingClientRect();
    const s = r.width / 595;
    return { x: r.left + 90 * s, y: r.top + n * s, s };
  }, n);
  const drag = async (x0, y0, x1, y1, mod) => {
    if (mod) await p.keyboard.down(mod);
    await p.mouse.move(x0, y0);
    await p.mouse.down();
    await p.mouse.move((x0 + x1) / 2, (y0 + y1) / 2, { steps: 4 });
    await p.mouse.move(x1, y1, { steps: 4 });
    await p.mouse.up();
    if (mod) await p.keyboard.up(mod);
  };
  try {
    await fn({ p, open, pager, until, pixels, line, drag });
    assert.deepEqual(errors, []);
  } finally {
    await ctx.close();
  }
}

// Jeder Fall hat einen eigenen Browser-Kontext und läuft daher gefahrlos parallel.
describe("App", { concurrency: 3, timeout: 90_000 }, () => {
for (const [file, pages, check] of [
  ["sample.pdf", 11], ["mixed.pdf", 3], ["buch.epub", (n) => n >= 6], ["buch.fb2", (n) => n >= 2], ["scan.djvu", 6],
  ["comic.cbz", 3, "comic"], ["comic.cbr", 3, "comic"], ["comic.cb7", 3, "comic"],
])
  test(`öffnet ${file}`, () => app(async ({ open, pager, pixels }) => {
    await open(file);
    const n = +(await pager()).split("/")[1];
    assert.ok(typeof pages === "function" ? pages(n) : n === pages, `${n} Seiten`);
    const px = await pixels();
    if (check) assert.ok(px.mid[0] > 150 && px.mid[2] < 100, `erste Seite ist rot: ${px.mid}`);
    else assert.ok(px.dark > 0.0002, "Seite ist nicht leer");
  }));

test("Passwort: falsch, dann richtig", () => app(async ({ p, open }) => {
  await open("locked.pdf", false);
  await p.fill("input[type=password]", "falsch");
  await p.keyboard.press("Enter");
  await p.waitForSelector(".error");
  await p.fill("input[type=password]", "geheim");
  await p.keyboard.press("Enter");
  await p.waitForSelector(".page.ready");
}));

test("Strg+O öffnet den Dateidialog", () => app(async ({ p }) => {
  await p.waitForTimeout(300); // Chromium verwirft Eingaben vor dem ersten Bild
  await Promise.all([p.waitForEvent("filechooser"), p.keyboard.press("Control+o")]);
}));

test("beschädigte Datei zeigt eine Fehlermeldung", () => app(async ({ p, open }) => {
  const f = path.join(os.tmpdir(), "kaputt.epub");
  fs.writeFileSync(f, "PK\x03\x04 kein Archiv");
  await open(f, false);
  await p.waitForSelector(".message h2");
}));

test("Suche: sofort tippen, alle Treffer, weiterspringen", () => app(async ({ p, open, until, pager }) => {
  await open("sample.pdf");
  await p.keyboard.press("Control+f");
  await p.keyboard.type("quittenmus");
  const count = () => p.locator(".find-count").innerText();
  await until(count, "1 / 6");
  assert.equal(await p.locator("#find-input").inputValue(), "quittenmus");
  const before = await pager();
  await p.keyboard.press("Enter");
  await until(count, "2 / 6");
  await until(pager, (v) => v !== before);
  await p.waitForSelector(".mark-hit.active");
  await p.keyboard.press("Shift+Enter");
  await p.keyboard.press("Shift+Enter");
  await until(count, "6 / 6");
}));

test("Navigation: Seitenzahl, Inhalt, Link, Zurück", () => app(async ({ p, open, until, pager, line }) => {
  await open("sample.pdf");
  await p.keyboard.press("g");
  await p.keyboard.type("7");
  await p.keyboard.press("Enter");
  await until(pager, "7/11");
  await p.keyboard.press("n");
  await until(pager, "8/11");
  await p.keyboard.press("End");
  await until(pager, "11/11");
  await p.keyboard.press("Home");
  await until(pager, "1/11");
  await p.getByRole("button", { name: /Papierformate/ }).click();
  await until(pager, "6/11");
  await p.keyboard.press("Alt+ArrowLeft");
  await until(pager, "1/11");
  await p.waitForTimeout(400);
  const l = await line(75); // interner Link auf Seite 3
  await p.mouse.click(l.x, l.y);
  await until(pager, "3/11");
}));

test("externer Link fragt vor dem Öffnen", () => app(async ({ p, open, line }) => {
  await open("sample.pdf");
  await p.keyboard.press("Control+0");
  await p.waitForTimeout(500);
  const l = await line(775);
  await p.mouse.click(l.x + 260 * l.s, l.y);
  await p.waitForSelector(".dialog.confirm");
  assert.match(await p.locator(".confirm-text").innerText(), /example\.com/);
}));

test("Text und Bildausschnitt kopieren", () => app(async ({ p, open, until, line, drag }) => {
  await open("sample.pdf");
  await p.waitForTimeout(500);
  const l = await line(158);
  await p.mouse.dblclick(l.x + 10, l.y);
  await p.waitForSelector(".pop");
  await p.keyboard.press("Control+c");
  await until(() => p.evaluate(() => navigator.clipboard.readText()), (t) => /^\p{L}+$/u.test(t.trim()), "ein Wort");
  await p.keyboard.press("Control+a");
  await p.keyboard.press("Control+c");
  await until(() => p.evaluate(() => navigator.clipboard.readText()), (t) => t.includes("Einleitung") && t.includes("Ausblick"), "ganzer Text");
  // Im selben Fall, weil sich parallele Fälle die Zwischenablage teilen.
  await drag(l.x, l.y, l.x + 200, l.y + 90, "Control");
  await p.getByRole("button", { name: "Als Bild kopieren" }).click();
  await until(() => p.evaluate(async () => (await navigator.clipboard.read())[0]?.types.join()), "image/png");
}));

test("Anmerkungen: hervorheben, zeichnen, rückgängig, speichern, wieder öffnen", () => app(async ({ p, open, until, line, drag }) => {
  await open("sample.pdf");
  await p.waitForTimeout(500);
  const l = await line(158);
  await drag(l.x, l.y, l.x + 300, l.y + 2);
  await p.waitForSelector(".pop");
  await p.locator(".pop .swatch").first().click();
  await p.waitForSelector(".tab .dirty");
  await p.keyboard.press("d");
  await drag(l.x, l.y + 100, l.x + 150, l.y + 160);
  await p.keyboard.press("Escape");
  await p.getByRole("tab", { name: "Anmerkungen", exact: true }).click();
  await until(() => p.locator(".item").count(), 2, "zwei Einträge");
  await p.keyboard.press("Control+z");
  await until(() => p.locator(".item").count(), 1, "nach Rückgängig");
  await p.keyboard.press("Control+y");
  await until(() => p.locator(".item").count(), 2, "nach Wiederholen");
  // Textfeld samt Umlauten
  await p.keyboard.press("t");
  await p.mouse.click(l.x + 40, l.y + 250);
  await p.locator(".pop textarea").fill("Größe prüfen");
  await p.keyboard.press("Tab");
  await until(() => p.locator(".item").count(), 3);
  await p.keyboard.press("Escape");
  const [dl] = await Promise.all([p.waitForEvent("download"), p.keyboard.press("Control+s")]);
  const f = path.join(os.tmpdir(), "gespeichert.pdf");
  await dl.saveAs(f);
  const orig = fs.readFileSync(FIX + "sample.pdf");
  assert.ok(fs.readFileSync(f).subarray(0, orig.length).equals(orig), "inkrementell gespeichert");
  await until(() => p.locator(".tab .dirty").count(), 0);
  const mupdf = await import("mupdf");
  const annots = mupdf.Document.openDocument(fs.readFileSync(f), "a.pdf").loadPage(0).getAnnotations();
  assert.deepEqual(annots.map((a) => a.getType()).sort(), ["FreeText", "Highlight", "Ink"]);
  assert.equal(annots.find((a) => a.getType() === "FreeText").getContents(), "Größe prüfen");
}));

test("Anmerkung verschieben und löschen", () => app(async ({ p, open, until, line, drag }) => {
  await open("sample.pdf");
  await p.waitForTimeout(400);
  await p.keyboard.press("Control+k");
  await p.keyboard.type("rechteck");
  await p.keyboard.press("Enter");
  const l = await line(300);
  await drag(l.x, l.y, l.x + 100, l.y + 60);
  await p.waitForSelector(".tab .dirty");
  await p.keyboard.press("Escape");
  await p.mouse.click(l.x + 50, l.y + 30);
  await p.waitForSelector(".mark-annot");
  const at = () => p.locator(".mark-annot").boundingBox().then((b) => Math.round(b?.x));
  const x = await at();
  await drag(l.x + 50, l.y + 30, l.x + 130, l.y + 30);
  await until(at, (v) => Math.abs(v - x - 80) <= 3, "verschoben");
  await p.keyboard.press("Delete");
  await until(() => p.locator(".mark-annot").count(), 0);
}));

test("ungespeicherte Änderungen: Schließen fragt nach", () => app(async ({ p, open, line, drag }) => {
  await open("sample.pdf");
  await p.waitForTimeout(400);
  await p.keyboard.press("d");
  const l = await line(300);
  await drag(l.x, l.y, l.x + 100, l.y + 60);
  await p.waitForSelector(".tab .dirty");
  await p.keyboard.press("Control+w");
  await p.waitForSelector(".dialog.confirm");
  await p.keyboard.press("Escape");
  assert.equal(await p.locator(".tab").count(), 1);
  await p.keyboard.press("Control+w");
  await p.getByRole("button", { name: "Verwerfen" }).click();
  await p.waitForSelector(".start");
}));

test("Zoom, Drehung, Layouts, Farben", () => app(async ({ p, open, until, pixels, pager }) => {
  await open("mixed.pdf");
  const box = () => p.locator(".stage-tab:not(.hidden) .page").first().boundingBox();
  await p.keyboard.press("Control+1");
  await until(async () => Math.round((await box()).width), 793);
  await p.keyboard.press("]");
  await until(async () => { const b = await box(); return b.width > b.height; }, true);
  await p.keyboard.press("[");
  await p.keyboard.press("Control+7");
  await p.keyboard.press("Control+0");
  await until(async () => (await p.locator(".page").count()) >= 2, true);
  const [a, b] = await Promise.all([p.locator(".page").nth(0).boundingBox(), p.locator(".page").nth(1).boundingBox()]);
  assert.ok(b.x > a.x + a.width - 1, "Seiten stehen nebeneinander");
  await p.keyboard.press("i");
  await until(async () => Math.max(...(await pixels()).corner), (v) => v < 45, "dunkle Seite");
  await p.keyboard.press("i");
  await p.keyboard.press("Control+6");
  await p.keyboard.press("c");
  await until(() => p.locator(".page").count(), 1, "nur eine Seite");
  await p.keyboard.press("PageDown");
  await until(pager, "2/3");
}));

test("starker Zoom rendert scharfe Details", () => app(async ({ p, open, until }) => {
  await open("sample.pdf");
  await p.locator(".zoom").click();
  await p.getByRole("menuitemradio", { name: "800 %" }).click();
  await p.waitForSelector("canvas.detail");
  await until(() => p.evaluate(() => { const c = document.querySelector("canvas.detail"); return Math.abs(c.width - c.getBoundingClientRect().width) < 2; }), true);
}));

test("Strg+Mausrad zoomt um den Mauszeiger", () => app(async ({ p, open, until }) => {
  await open("sample.pdf");
  await p.keyboard.press("Control+1");
  await p.waitForTimeout(200);
  const m = [700, 400];
  const rel = () => p.evaluate(([x, y]) => { const r = document.querySelector(".page").getBoundingClientRect(); return [(x - r.left) / r.width, (y - r.top) / r.height]; }, m);
  const a = await rel();
  await p.mouse.move(...m);
  await p.keyboard.down("Control");
  for (let i = 0; i < 4; i++) await p.mouse.wheel(0, -60);
  await p.keyboard.up("Control");
  await until(() => p.locator(".zoom").innerText(), (t) => parseInt(t) > 200);
  const b = await rel();
  assert.ok(Math.abs(a[0] - b[0]) < 0.01 && Math.abs(a[1] - b[1]) < 0.01, `${a} → ${b}`);
}));

test("Präsentation: Vorblättern, Schwarzbild, Beenden", () => app(async ({ p, open, until }) => {
  await open("sample.pdf");
  await p.keyboard.press("F5");
  await p.waitForSelector(".app.presenting");
  const label = () => p.locator(".page").first().getAttribute("aria-label");
  await p.keyboard.press("Space");
  await until(label, "2");
  await p.mouse.click(600, 400);
  await until(label, "3");
  await p.keyboard.press(".");
  await p.waitForSelector(".curtain.black");
  await p.keyboard.press(".");
  await p.keyboard.press("Escape");
  await p.waitForSelector(".dock");
  await until(() => p.locator("#page-input").inputValue(), "3");
}));

test("Lesestand, Lesezeichen und Tabs überleben einen Neustart", () => app(async ({ p, open, until, pager }) => {
  await open("sample.pdf");
  await open("buch.epub");
  assert.equal(await p.locator(".tab").count(), 2);
  await p.keyboard.press("Control+Shift+Tab");
  await until(pager, (v) => v.endsWith("/11"));
  await p.keyboard.press("g");
  await p.keyboard.type("5");
  await p.keyboard.press("Enter");
  await until(pager, "5/11");
  await p.keyboard.press("b");
  await p.waitForTimeout(1200);
  await p.reload();
  await until(() => p.locator(".tab").count(), 2);
  await p.locator('[aria-label="Startseite"]').click();
  const card = p.locator(".card", { hasText: "Vom Satz der Seite" });
  assert.match(await card.innerText(), /Seite 5 von 11/);
  await card.locator("img").waitFor();
  await p.keyboard.press("Control+w");
}));

test("E-Book-Inhaltsverzeichnis springt ins richtige Kapitel", () => app(async ({ p, open, until, pager }) => {
  await open("buch.epub");
  await p.getByRole("button", { name: /Werkzeuge/ }).click();
  await until(pager, (v) => parseInt(v) >= 6, "Seite des fünften Kapitels");
}));

test("E-Book-Schriftgröße bricht neu um", () => app(async ({ p, open, until, pager }) => {
  await open("buch.epub");
  const n = +(await pager()).split("/")[1];
  await p.locator('[aria-label="Darstellung"]').hover();
  await p.locator('[aria-label="Darstellung"]').click();
  for (let i = 0; i < 6; i++) await p.locator('[aria-label="Größer"]').click();
  await until(async () => +(await pager()).split("/")[1], (v) => v > n);
}));

test("Drucken bereitet die gewählten Seiten vor", () => app(async ({ p, open, until }) => {
  await p.evaluate(() => (window.print = () => (window.__printed = document.querySelectorAll("#print-root img").length)));
  await open("sample.pdf");
  await p.keyboard.press("Control+p");
  await p.getByRole("button", { name: "Auswahl", exact: true }).click();
  await p.fill('input[placeholder="1-3, 7, 10-"]', "2-3, 10-");
  await p.getByRole("button", { name: "4 Seiten drucken" }).click();
  await until(() => p.evaluate(() => window.__printed), 4);
  const pdf = await p.pdf({ preferCSSPageSize: false, format: "A4" });
  const mupdf = await import("mupdf");
  assert.equal(mupdf.Document.openDocument(pdf, "a.pdf").countPages(), 4, "ein Blatt je Seite");
}));

test("Kürzel lassen sich umbelegen", () => app(async ({ p, open, until }) => {
  await open("sample.pdf");
  await p.keyboard.press("F1");
  await p.fill('input[placeholder="Befehl suchen"]', "Präsentation");
  await p.locator(".key-edit").click();
  await p.keyboard.press("Control+m");
  await until(() => p.locator(".key-edit").innerText(), (t) => t.includes("M"));
  await p.keyboard.press("Escape");
  await p.keyboard.press("Control+m");
  await p.waitForSelector(".app.presenting");
}));
});
