# VelinPDF

Moderner, leichtgewichtiger Dokumentenbetrachter für Windows und macOS. Er orientiert sich am Funktionsumfang von SumatraPDF und nutzt dieselbe Engine (MuPDF).

**Formate:** PDF, EPUB, MOBI, FB2, XPS, CBZ/CBR/CB7/CBT, DjVu, CHM, SVG, TXT und Bilder (inkl. WebP, AVIF, TIFF, PSD)

## Bedienung

| | Windows | macOS |
|---|---|---|
| Befehle, Dateien, Kapitel, Seitenzahl | Strg+K | ⌘K |
| Suchen · Treffer weiter/zurück | Strg+F · F3 / Umschalt+F3 | ⌘F · ⌘G / ⇧⌘G |
| Seite · 100 % · Breite · Inhalt | Strg+0 / 1 / 2 / 3 | ⌘0 / 1 / 2 / 3 |
| Einzeln · Doppelt · Buch · fortlaufend | Strg+6 / 7 / 8 · C | ⌘6 / 7 / 8 · C |
| Hervorheben · Unterstreichen · Zeichnen · Text | A · U · D · T | A · U · D · T |
| Bereich als Bild oder Text kopieren | Strg+Ziehen | ⌘+Ziehen |
| Präsentation (`.` schwarz, `W` weiß) | F5 | F5 |
| Alle Kürzel ansehen und ändern | F1 | F1 |

## Kommandozeile

    velinpdf [-page N] [-zoom "fit width"|150] [-view facing,continuous] [-search "Text"]
          [-fullscreen] [-presentation] [-forward-search datei.tex zeile] datei.pdf

**LaTeX:** Editor in den Einstellungen eintragen (z. B. `code -g "%f:%l"`). Ein Doppelklick ins PDF springt dann zur Quellzeile.

**Portabel (Windows):** Einen Ordner `velinpdf-portable` neben die EXE legen; Einstellungen und Verlauf landen dort. Vorschaubilder verbleiben im WebView-Profil des Nutzers.

## Entwicklung

    npm install
    npm run tauri dev                 # App starten
    npm run build && npm test         # Oberfläche im echten Browser testen
    cargo test --lib --manifest-path src-tauri/Cargo.toml
    npm run tauri build               # Installer für das aktuelle System

Der Workflow in `.github/workflows/build.yml` baut Installer für Windows und macOS (Intel + Apple Silicon).

| Ordner | Inhalt |
|---|---|
| `src/engine` | Worker je Dokument: MuPDF (WASM), DjVu, Suche, SyncTeX, Archive |
| `src/viewer` | Layout, Rendern, Auswahl, Anmerkungswerkzeuge |
| `src/ui` | Svelte-Oberfläche |
| `src-tauri` | Fenster, Dateizugriff, Kommandozeile, CHM-Konverter |

## Lizenz

AGPL-3.0-or-later, vorgegeben durch MuPDF. `src/vendor/djvu` stammt aus [DjVu.js](https://github.com/RussCoder/djvujs) (GPL-2.0-or-later, angepasst). Symbole: Lucide (ISC). Archive: libarchive.
