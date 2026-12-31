<script lang="ts">
  import { app, setPageColors, setPresenting } from "../app.svelte.ts";
  import { commands, prettyKey } from "../commands.ts";
  import { L, lang } from "../i18n.ts";
  import { saveSettings, settings } from "../settings.svelte.ts";
  import { pauseSpeech, speech, stopSpeech } from "../speech.svelte.ts";
  import type { Tab } from "../tab.svelte.ts";
  import type { Tool, Zoom } from "../viewer/viewer.ts";
  import Icon from "./Icon.svelte";
  import type { IconName } from "./icons.ts";
  let { tab }: { tab: Tab } = $props();

  let open: "" | "zoom" | "view" = $state("");
  let hover = $state(false);
  let focus = $state(false);
  let pageText = $state("");
  let editingPage = $state(false);
  let toolsOpen = $derived(!!tab.info?.canAnnotate && (app.tools || tab.tool !== "select" || tab.edit.dirty));
  let compact = $derived(app.idle && !hover && !focus && !open && !toolsOpen && !speech.active);

  const COLORS = ["#ffd84d", "#7bd88f", "#6cb8ff", "#ff8fb3", "#ff9f45", "#d93a3a", "#1f2a26"];
  const markup = (t: Tool) => ["select", "Highlight", "Underline", "StrikeOut", "Squiggly", "Text"].includes(t);
  let color = $derived(markup(tab.tool) ? settings.annotColor : settings.inkColor);
  const tools: { id: string; tool: Tool; icon: IconName }[] = [
    { id: "", tool: "select", icon: "mouse-pointer-2" },
    { id: "highlight", tool: "Highlight", icon: "highlighter" },
    { id: "underline", tool: "Underline", icon: "underline" },
    { id: "strike", tool: "StrikeOut", icon: "strikethrough" },
    { id: "squiggly", tool: "Squiggly", icon: "spline" },
    { id: "ink", tool: "Ink", icon: "pen-line" },
    { id: "freetext", tool: "FreeText", icon: "type" },
    { id: "note", tool: "Text", icon: "sticky-note" },
    { id: "rect", tool: "Square", icon: "square" },
    { id: "circle", tool: "Circle", icon: "circle" },
    { id: "line", tool: "Line", icon: "slash" },
    { id: "arrow", tool: "arrow", icon: "move-up-right" },
  ];
  let byId = $derived((void lang(), new Map(commands().map((c) => [c.id, c]))));
  const label = (id: string) => {
    const c = byId.get(id)!;
    return c.title + (c.keys[0] ? ` (${prettyKey(c.keys[0])})` : "");
  };
  const run = (id: string) => byId.get(id)!.run();

  function setColor(c: string) {
    if (markup(tab.tool)) settings.annotColor = c;
    else settings.inkColor = c;
    saveSettings();
    tab.setTool(tab.tool);
  }
  const zooms: [Zoom, string][] = $derived([
    ["page", L("Ganze Seite", "Fit page")], ["width", L("Seitenbreite", "Fit width")], ["content", L("Inhaltsbreite", "Fit content")],
    [0.5, "50 %"], [0.75, "75 %"], [1, "100 %"], [1.25, "125 %"], [1.5, "150 %"], [2, "200 %"], [4, "400 %"], [8, "800 %"],
  ]);
</script>

<svelte:window onpointerdown={(e) => { if (open && !(e.target as HTMLElement).closest(".dock")) open = ""; }} />

<div
  class="dock-wrap" role="toolbar" tabindex="-1" aria-label={L("Ansicht und Werkzeuge", "View and tools")}
  onpointerenter={() => (hover = true)} onpointerleave={() => (hover = false)}
  onfocusin={(e) => (focus = (e.target as HTMLElement).matches(":focus-visible"))} onfocusout={() => (focus = false)}
>
  {#if speech.active}
    <div class="dock small">
      <Icon name="volume-2" size={16} /><span class="dock-text">{L("Liest vor", "Reading")}</span>
      <button class="icon-btn" aria-label={speech.paused ? L("Fortsetzen", "Resume") : L("Anhalten", "Pause")} onclick={pauseSpeech}><Icon name={speech.paused ? "play" : "pause"} /></button>
      <button class="icon-btn" aria-label={L("Beenden", "Stop")} onclick={stopSpeech}><Icon name="x" /></button>
    </div>
  {/if}

  {#if toolsOpen}
    <div class="dock tools">
      {#each tools as t}
        {@const name = t.id ? label(t.id) : L("Auswählen (Esc)", "Select (Esc)")}
        <button class="icon-btn" class:on={tab.tool === t.tool} title={name} aria-label={name} aria-pressed={tab.tool === t.tool} onclick={() => tab.setTool(t.tool)}><Icon name={t.icon} /></button>
      {/each}
      <button class="icon-btn" title={label("image")} aria-label={label("image")} onclick={() => run("image")}><Icon name="image" /></button>
      <span class="sep"></span>
      <div class="swatches">
        {#each COLORS as c}
          <button class="swatch" class:on={c === color} style:background={c} aria-label="{L('Farbe', 'Color')} {c}" onclick={() => setColor(c)}></button>
        {/each}
        <input type="color" value={color} aria-label={L("Eigene Farbe", "Custom color")} onchange={(e) => setColor(e.currentTarget.value)} />
      </div>
      {#if ["Ink", "Square", "Circle", "Line", "arrow"].includes(tab.tool)}
        <input class="range" type="range" min="0.5" max="12" step="0.5" bind:value={settings.inkWidth} aria-label={L("Strichstärke", "Stroke width")} onchange={() => { saveSettings(); tab.setTool(tab.tool); }} />
      {/if}
      {#if tab.tool === "FreeText"}
        <input class="num" type="number" min="6" max="96" bind:value={settings.textSize} aria-label={L("Schriftgröße", "Font size")} onchange={() => { saveSettings(); tab.setTool(tab.tool); }} />
      {/if}
      <span class="sep"></span>
      <button class="icon-btn" disabled={!tab.edit.canUndo} title={label("undo")} aria-label={label("undo")} onclick={() => void tab.undo()}><Icon name="undo-2" /></button>
      <button class="icon-btn" disabled={!tab.edit.canRedo} title={label("redo")} aria-label={label("redo")} onclick={() => void tab.redo()}><Icon name="redo-2" /></button>
      <button class="btn primary slim" disabled={!tab.edit.dirty} onclick={() => void tab.save()}>{L("Speichern", "Save")}</button>
    </div>
  {/if}

  <div class="dock" class:compact>
    <div class="fold"><button class="icon-btn" title={label("prevPage")} aria-label={label("prevPage")} disabled={tab.page === 0} onclick={() => tab.viewer!.step(-1)}><Icon name="chevron-left" /></button></div>
    <form class="pager" onsubmit={(e) => { e.preventDefault(); const n = parseInt(pageText); if (n) tab.viewer!.goTo(n - 1, { jump: true }); tab.viewer!.el.focus(); }}>
      <input
        id="page-input" inputmode="numeric" aria-label={L("Seite", "Page")} style:width="{Math.max(2, String(tab.info!.pageCount).length) + 1}ch"
        value={editingPage ? pageText : tab.page + 1}
        onfocus={(e) => { editingPage = true; pageText = String(tab.page + 1); const el = e.currentTarget, before = pageText; el.select(); requestAnimationFrame(() => { if (document.activeElement === el && pageText === before) el.select(); }); }}
        oninput={(e) => (pageText = e.currentTarget.value)}
        onblur={() => (editingPage = false)} />
      <span>/ {tab.info!.pageCount}</span>
    </form>
    <div class="fold">
      <button class="icon-btn" title={label("nextPage")} aria-label={label("nextPage")} disabled={tab.page >= tab.info!.pageCount - 1} onclick={() => tab.viewer!.step(1)}><Icon name="chevron-right" /></button>
      <span class="sep"></span>
      <button class="icon-btn" title={label("zoomOut")} aria-label={label("zoomOut")} onclick={() => tab.zoomBy(-1)}><Icon name="minus" /></button>
      <button class="zoom" aria-haspopup="menu" aria-expanded={open === "zoom"} onclick={() => (open = open === "zoom" ? "" : "zoom")}>{Math.round(tab.scale * 100)} %</button>
      <button class="icon-btn" title={label("zoomIn")} aria-label={label("zoomIn")} onclick={() => tab.zoomBy(1)}><Icon name="plus" /></button>
      <span class="sep"></span>
      <button class="icon-btn" class:on={open === "view"} title={L("Darstellung", "Display")} aria-label={L("Darstellung", "Display")} aria-expanded={open === "view"} onclick={() => (open = open === "view" ? "" : "view")}><Icon name="book-open" /></button>
      {#if tab.info!.canAnnotate}
        <button class="icon-btn" class:on={toolsOpen} title={L("Anmerken", "Annotate")} aria-label={L("Anmerken", "Annotate")} aria-pressed={toolsOpen} onclick={() => { app.tools = !toolsOpen; tab.setTool("select"); }}><Icon name="highlighter" /></button>
      {/if}
      <button class="icon-btn" title={label("find")} aria-label={label("find")} onclick={() => run("find")}><Icon name="search" /></button>
      <button class="icon-btn" title={label("present")} aria-label={label("present")} onclick={() => void setPresenting(true)}><Icon name="presentation" /></button>
    </div>

    {#if open === "zoom"}
      <div class="menu up" role="menu">
        {#each zooms as [z, name], i}
          {#if i === 3}<hr />{/if}
          <button role="menuitemradio" aria-checked={tab.zoom === z} onclick={() => { tab.setZoom(z); open = ""; }}><span>{name}</span></button>
        {/each}
      </div>
    {:else if open === "view"}
      <div class="menu up view-menu" role="menu">
        <h3>{L("Seiten", "Pages")}</h3>
        <div class="seg text">
          <button aria-pressed={tab.spread === "single"} onclick={() => tab.setSpread("single")}>{L("Einzeln", "Single")}</button>
          <button aria-pressed={tab.spread === "facing"} onclick={() => tab.setSpread("facing")}>{L("Doppelt", "Facing")}</button>
          <button aria-pressed={tab.spread === "book"} onclick={() => tab.setSpread("book")}>{L("Buch", "Book")}</button>
        </div>
        <label class="switch"><span>{L("Fortlaufend scrollen", "Continuous scrolling")}</span><input type="checkbox" checked={tab.continuous} onchange={() => tab.toggleContinuous()} /></label>
        <label class="switch"><span>{L("Rechts nach links", "Right to left")}</span><input type="checkbox" checked={tab.rtl} onchange={() => tab.toggleRtl()} /></label>
        <h3>{L("Seitenfarben", "Page colors")}</h3>
        <div class="papers">
          {#each [["original", L("Original", "Original")], ["sepia", "Sepia"], ["dark", L("Dunkel", "Dark")], ["auto", "Auto"]] as [m, name]}
            <button class="paper {m}" aria-pressed={settings.pageColors === m} onclick={() => setPageColors(m as "original")}><i>Aa</i>{name}</button>
          {/each}
        </div>
        {#if tab.info!.kind === "reflow"}
          <h3>{L("Schriftgröße", "Text size")}</h3>
          <div class="stepper">
            <button class="icon-btn" aria-label={L("Kleiner", "Smaller")} onclick={() => void tab.setFontSize(tab.fontSize - 1)}><Icon name="minus" /></button>
            <span>{tab.fontSize} pt</span>
            <button class="icon-btn" aria-label={L("Größer", "Larger")} onclick={() => void tab.setFontSize(tab.fontSize + 1)}><Icon name="plus" /></button>
          </div>
        {/if}
        <hr />
        <button role="menuitem" onclick={() => tab.rotate(90)}><span>{L("Nach rechts drehen", "Rotate right")}</span><Icon name="rotate-cw" size={16} /></button>
      </div>
    {/if}
  </div>
</div>
