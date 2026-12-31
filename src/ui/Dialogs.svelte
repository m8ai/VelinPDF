<script lang="ts">
  import { app, applySettings, current, renameCurrent, toast } from "../app.svelte.ts";
  import { comboOf, commands, prettyKey } from "../commands.ts";
  import { Cancelled } from "../engine/client.ts";
  import { canGlass, host } from "../host.ts";
  import { L } from "../i18n.ts";
  import { parseRange, printDocument } from "../print.ts";
  import { paths, saveSettings, settings } from "../settings.svelte.ts";
  import Icon from "./Icon.svelte";

  let d = $derived(app.dialog);
  let tab = $derived(current());
  const close = () => {
    if (d.kind === "confirm") d.answer("");
    else app.dialog = { kind: "none" };
  };
  let title = $derived(
    { none: "", settings: L("Einstellungen", "Settings"), properties: L("Dokumenteigenschaften", "Document properties"), print: L("Drucken", "Print"),
      shortcuts: L("Tastenkürzel", "Keyboard shortcuts"), rename: L("Umbenennen", "Rename"), confirm: d.kind === "confirm" ? d.title : "" }[d.kind],
  );

  // Fokus im Dialog halten und danach zurückgeben.
  function modal(node: HTMLElement) {
    const before = document.activeElement as HTMLElement | null;
    const items = () => [...node.querySelectorAll<HTMLElement>("button, input, select, textarea")].filter((x) => !x.hasAttribute("disabled"));
    (node.querySelector<HTMLElement>("[data-focus]") ?? node).focus();
    const trap = (e: KeyboardEvent) => {
      if (e.key !== "Tab") return;
      const all = items();
      const edge = e.shiftKey ? all[0] : all.at(-1);
      if (document.activeElement === edge || document.activeElement === node) {
        e.preventDefault();
        (e.shiftKey ? all.at(-1) : all[0])?.focus();
      }
    };
    node.addEventListener("keydown", trap);
    return { destroy: () => before?.focus?.() };
  }

  let stat = $derived(d.kind === "properties" && tab ? host.stat(tab.path) : null);
  const size = (n: number) => (n > 1e6 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.ceil(n / 1024)} KB`);
  function pdfDate(s: string) {
    const m = /^D:(\d{4})(\d\d)?(\d\d)?(\d\d)?(\d\d)?/.exec(s);
    return m ? new Date(+m[1], +(m[2] ?? 1) - 1, +(m[3] ?? 1), +(m[4] ?? 0), +(m[5] ?? 0)).toLocaleString() : s;
  }
  let props = $derived.by((): [string, string][] => {
    const i = tab?.info;
    if (!i) return [];
    const m = i.meta;
    const p = tab!.page;
    const mm = (v: number) => Math.round((v / 72) * 25.4);
    return [
      [L("Titel", "Title"), m.title], [L("Autor", "Author"), m.author], [L("Thema", "Subject"), m.subject], [L("Stichwörter", "Keywords"), m.keywords],
      ["Format", i.format], [L("Seiten", "Pages"), String(i.pageCount)],
      [L("Seitengröße", "Page size"), `${mm(i.sizes[p * 2])} × ${mm(i.sizes[p * 2 + 1])} mm`],
      [L("Erstellt", "Created"), m.created && pdfDate(m.created)], [L("Geändert", "Modified"), m.modified && pdfDate(m.modified)],
      [L("Erstellt mit", "Creator"), m.creator], [L("PDF-Erzeuger", "PDF producer"), m.producer], [L("Verschlüsselung", "Encryption"), m.encryption],
      [L("Rechte", "Permissions"), [!i.canPrint && L("kein Drucken", "no printing"), !i.canCopy && L("kein Kopieren", "no copying")].filter(Boolean).join(", ")],
      [L("Pfad", "Path"), tab!.path],
    ].filter(([, v]) => v) as [string, string][];
  });

  let range: "all" | "current" | "custom" = $state("all");
  let custom = $state("");
  let subset: "all" | "odd" | "even" = $state("all");
  let scaling: "fit" | "actual" = $state("fit");
  let progress = $state(-1);
  let job: AbortController | null = null;
  let pages = $derived.by(() => {
    if (!tab?.info) return null;
    const n = tab.info.pageCount;
    const base = range === "all" ? Array.from({ length: n }, (_, i) => i) : range === "current" ? [tab.page] : parseRange(custom, n);
    return base?.filter((p) => subset === "all" || (p % 2 === 0) === (subset === "odd")) ?? null;
  });
  async function print() {
    if (!pages?.length || !tab) return;
    job = new AbortController();
    progress = 0;
    try {
      await printDocument(tab, { pages, scaling, dpi: pages.length > 80 ? 150 : 220 }, (p) => (progress = p), job.signal);
      app.dialog = { kind: "none" };
    } catch (e) {
      if (!(e instanceof Cancelled)) toast(String((e as Error).message ?? e));
    } finally {
      progress = -1;
    }
  }

  let recording = $state("");
  let keyFilter = $state("");
  function record(e: KeyboardEvent, id: string) {
    e.preventDefault();
    e.stopPropagation();
    if (e.key === "Escape") return void (recording = "");
    const combo = comboOf(e);
    if (!combo) return;
    const clash = commands().find((c) => c.id !== id && c.keys.includes(combo));
    if (clash) {
      settings.shortcuts[clash.id] = clash.keys.filter((k) => k !== combo);
      toast(L(`„${clash.title}“ hat dieses Kürzel abgegeben.`, `“${clash.title}” no longer uses this shortcut.`));
    }
    settings.shortcuts[id] = [combo];
    recording = "";
    saveSettings();
  }
  function rename(e: SubmitEvent) {
    e.preventDefault();
    const name = new FormData(e.currentTarget as HTMLFormElement).get("name") as string;
    if (/[\\/]/.test(name)) return toast(L("Der Name darf keinen Schrägstrich enthalten.", "The name can’t contain a slash."));
    app.dialog = { kind: "none" };
    void renameCurrent(name);
  }
</script>

{#snippet choice(label: string, key: "theme" | "language" | "pageColors" | "defaultSpread" | "defaultZoom", options: [string, string][])}
  <label class="field"><span>{label}</span>
    <select value={String(settings[key])} onchange={(e) => { (settings as any)[key] = e.currentTarget.value; applySettings(); }}>
      {#each options as [v, name]}<option value={v}>{name}</option>{/each}
    </select>
  </label>
{/snippet}
{#snippet toggle(label: string, key: "continuous" | "restoreSession" | "rememberFiles" | "autoReload" | "showLinks" | "translucent")}
  <label class="switch"><span>{label}</span><input type="checkbox" bind:checked={settings[key]} onchange={applySettings} /></label>
{/snippet}
{#snippet text(label: string, key: "author" | "translateUrl" | "searchUrl" | "editorCommand", placeholder = "")}
  <label class="field"><span>{label}</span><input type="text" {placeholder} bind:value={settings[key]} onchange={saveSettings} spellcheck="false" /></label>
{/snippet}

{#if d.kind !== "none"}
  <div class="overlay center-y" role="presentation" onpointerdown={(e) => { if (e.target === e.currentTarget && progress < 0) close(); }}>
    <div class="dialog {d.kind}" role="dialog" aria-modal="true" aria-label={title} tabindex="-1" use:modal>
      <header><h2>{title}</h2>{#if d.kind !== "confirm"}<button class="icon-btn" aria-label={L("Schließen", "Close")} onclick={() => { job?.abort(); close(); }}><Icon name="x" /></button>{/if}</header>

      {#if d.kind === "confirm"}
        <p class="confirm-text">{d.text}</p>
        <footer>{#each d.buttons as b}<button class="btn" class:primary={b.primary} class:danger={b.danger} data-focus={b.primary || undefined} onclick={() => app.dialog.kind === "confirm" && app.dialog.answer(b.value)}>{b.label}</button>{/each}</footer>

      {:else if d.kind === "rename"}
        <form onsubmit={rename}><input data-focus name="name" value={tab?.name} aria-label={L("Neuer Name", "New name")} /><footer><button type="button" class="btn" onclick={close}>{L("Abbrechen", "Cancel")}</button><button class="btn primary">{L("Umbenennen", "Rename")}</button></footer></form>

      {:else if d.kind === "properties"}
        <dl>{#each props as [k, v]}<dt>{k}</dt><dd>{v}</dd>{/each}{#await stat then s}{#if s}<dt>{L("Dateigröße", "File size")}</dt><dd>{size(s.size)}</dd>{/if}{/await}</dl>

      {:else if d.kind === "print"}
        <div class="form">
          <div class="field"><span>{L("Bereich", "Range")}</span>
            <div class="seg text">
              <button aria-pressed={range === "all"} onclick={() => (range = "all")}>{L("Alle", "All")}</button>
              <button aria-pressed={range === "current"} onclick={() => (range = "current")}>{L("Aktuelle", "Current")}</button>
              <button aria-pressed={range === "custom"} onclick={() => (range = "custom")}>{L("Auswahl", "Custom")}</button>
            </div>
          </div>
          {#if range === "custom"}<label class="field"><span>{L("Seiten", "Pages")}</span><input type="text" placeholder="1-3, 7, 10-" bind:value={custom} aria-invalid={!!custom && !pages} /></label>{/if}
          <label class="field"><span>{L("Davon", "Subset")}</span><select bind:value={subset}><option value="all">{L("Alle Seiten", "All pages")}</option><option value="odd">{L("Ungerade", "Odd")}</option><option value="even">{L("Gerade", "Even")}</option></select></label>
          <label class="field"><span>{L("Größe", "Scaling")}</span><select bind:value={scaling}><option value="fit">{L("An Papier anpassen", "Fit to paper")}</option><option value="actual">{L("Originalgröße", "Actual size")}</option></select></label>
          <p class="muted">{L("Drucker, Kopien und Papier wählst du im nächsten Schritt.", "Choose printer, copies and paper in the next step.")}</p>
          {#if progress >= 0}<div class="progress"><i style:width="{progress * 100}%"></i></div>{/if}
        </div>
        <footer>
          <button class="btn" onclick={() => { job?.abort(); close(); }}>{L("Abbrechen", "Cancel")}</button>
          <button class="btn primary" data-focus disabled={!pages?.length || progress >= 0} onclick={() => void print()}>{pages?.length ? L(`${pages.length} ${pages.length === 1 ? "Seite" : "Seiten"} drucken`, `Print ${pages.length} ${pages.length === 1 ? "page" : "pages"}`) : L("Drucken", "Print")}</button>
        </footer>

      {:else if d.kind === "shortcuts"}
        <input class="filter" type="search" data-focus placeholder={L("Befehl suchen", "Search commands")} bind:value={keyFilter} />
        <div class="keys">
          {#each commands().filter((c) => c.title.toLowerCase().includes(keyFilter.toLowerCase())) as c (c.id)}
            <div class="key-row"><span>{c.title}</span>
              <button class="key-edit" class:recording={recording === c.id} aria-label={L("Kürzel ändern", "Change shortcut")} onclick={() => (recording = c.id)} onkeydown={(e) => { if (recording === c.id) record(e, c.id); }} onblur={() => (recording = "")}>
                {#if recording === c.id}{L("Taste drücken …", "Press keys…")}{:else if c.keys.length}{#each c.keys as k}<kbd>{prettyKey(k)}</kbd>{/each}{:else}<span class="muted">{L("Festlegen", "Set")}</span>{/if}
              </button>
              {#if settings.shortcuts[c.id]}<button class="mini" title={L("Zurücksetzen", "Reset")} aria-label={L("Zurücksetzen", "Reset")} onclick={() => { delete settings.shortcuts[c.id]; saveSettings(); }}><Icon name="undo-2" size={14} /></button>{/if}
            </div>
          {/each}
        </div>

      {:else if d.kind === "settings"}
        <div class="form scroll">
          <h3>{L("Aussehen", "Appearance")}</h3>
          {@render choice(L("Oberfläche", "Interface"), "theme", [["auto", L("Wie das System", "Match system")], ["light", L("Hell", "Light")], ["dark", L("Dunkel", "Dark")]])}
          {#if canGlass}{@render toggle(L("Hintergrund leicht transparent", "Slightly translucent background"), "translucent")}{/if}
          {@render choice(L("Seitenfarben", "Page colors"), "pageColors", [["original", "Original"], ["sepia", "Sepia"], ["dark", L("Dunkel", "Dark")], ["auto", L("Wie die Oberfläche", "Match interface")]])}
          {@render choice(L("Sprache", "Language"), "language", [["auto", L("Wie das System", "Match system")], ["de", "Deutsch"], ["en", "English"]])}
          <label class="field"><span>{L("Abstand zwischen Seiten", "Gap between pages")}</span><input type="number" min="0" max="80" bind:value={settings.pageGap} onchange={() => { settings.pageGap = Math.max(0, settings.pageGap || 0); applySettings(); }} /></label>
          {@render toggle(L("Links hervorheben", "Highlight links"), "showLinks")}
          <h3>{L("Neue Dokumente", "New documents")}</h3>
          {@render choice(L("Zoom", "Zoom"), "defaultZoom", [["width", L("Seitenbreite", "Fit width")], ["page", L("Ganze Seite", "Fit page")], ["content", L("Inhaltsbreite", "Fit content")]])}
          {@render choice(L("Seitenlayout", "Page layout"), "defaultSpread", [["single", L("Einzeln", "Single")], ["facing", L("Doppelseiten", "Facing")], ["book", L("Buch", "Book")]])}
          {@render toggle(L("Fortlaufend scrollen", "Continuous scrolling"), "continuous")}
          <label class="field"><span>{L("Schriftgröße in E-Books", "E-book text size")}</span><input type="number" min="6" max="32" bind:value={settings.ebookFontSize} onchange={saveSettings} /></label>
          <h3>{L("Verhalten", "Behavior")}</h3>
          {@render toggle(L("Beim Start alte Tabs öffnen", "Restore tabs on launch"), "restoreSession")}
          {@render toggle(L("Zuletzt gelesene Dateien merken", "Remember recent files"), "rememberFiles")}
          {@render toggle(L("Geänderte Dateien neu laden", "Reload changed files"), "autoReload")}
          {@render text(L("Name in Anmerkungen", "Name on annotations"), "author")}
          <label class="field"><span>{L("Vorlesetempo", "Reading speed")}</span><input type="range" min="0.5" max="2" step="0.1" bind:value={settings.speechRate} onchange={saveSettings} /></label>
          <h3>{L("Externe Dienste und Programme", "External services and programs")}</h3>
          {@render text(L("Übersetzer", "Translator"), "translateUrl")}
          {@render text(L("Websuche", "Web search"), "searchUrl")}
          {@render text(L("LaTeX-Editor (SyncTeX)", "LaTeX editor (SyncTeX)"), "editorCommand", 'code -g "%f:%l"')}
          {#if paths.settings}<p class="muted path">{L("Gespeichert in", "Stored in")} {paths.settings}</p>{/if}
        </div>
      {/if}
    </div>
  </div>
{/if}
