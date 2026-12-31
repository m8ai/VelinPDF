<script lang="ts">
  import { areaText, copyArea, copySelection, copyText, lookup } from "../app.svelte.ts";
  import type { AnnotKind } from "../engine/types.ts";
  import { L } from "../i18n.ts";
  import { settings } from "../settings.svelte.ts";
  import { canSpeak, speak } from "../speech.svelte.ts";
  import type { Tab } from "../tab.svelte.ts";
  import Icon from "./Icon.svelte";
  let { tab }: { tab: Tab } = $props();

  const COLORS = ["#ffd84d", "#7bd88f", "#6cb8ff", "#ff8fb3"];
  let el: HTMLElement | undefined = $state();
  let mode = $derived(tab.picked ? "annot" : tab.area ? "area" : tab.selection ? "text" : "");
  let pos = $state({ x: 0, y: 0, hidden: false });

  /** Hält das Feld über der Auswahl, auch beim Scrollen. */
  function place() {
    if (!el || !mode) return;
    const live = mode === "annot" ? tab.viewer?.annotAnchor() : mode === "text" ? [...tab.viewer!.el.querySelectorAll(".mark-sel")].at(-1)?.getBoundingClientRect() : tab.area?.anchor;
    const r = live ?? tab.picked?.anchor ?? tab.selection?.anchor;
    const stage = tab.viewer!.el.getBoundingClientRect();
    if (!r) return;
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    let y = r.bottom + 10;
    if (y + h > stage.bottom - 70) y = r.top - h - 10;
    pos = {
      x: Math.min(stage.right - w - 12, Math.max(stage.left + 12, r.left + r.width / 2 - w / 2)),
      y: Math.max(stage.top + 8, y),
      hidden: r.bottom < stage.top || r.top > stage.bottom,
    };
  }
  $effect(() => {
    void [tab.picked, tab.selection, tab.area, mode, tab.scale];
    place();
    const v = tab.viewer?.el;
    const onScroll = () => {
      if (mode === "area") tab.area = null;
      else requestAnimationFrame(place);
    };
    v?.addEventListener("scroll", onScroll);
    return () => v?.removeEventListener("scroll", onScroll);
  });

  const mark = (type: AnnotKind, color = settings.annotColor) => {
    void tab.viewer!.markSelection(type, color);
    tab.selection = null;
  };
  let a = $derived(tab.picked?.annot);
</script>

{#if mode}
  <div class="pop" class:wide={mode === "annot"} bind:this={el} style="left:{pos.x}px;top:{pos.y}px;visibility:{pos.hidden ? 'hidden' : 'visible'}" role="toolbar" tabindex="-1" aria-label={L("Auswahl", "Selection")}>
    {#if mode === "text"}
      {#if tab.info!.canAnnotate}
        {#each COLORS as c}<button class="swatch" style:background={c} title={L("Hervorheben", "Highlight")} aria-label="{L('Hervorheben', 'Highlight')} {c}" onclick={() => mark("Highlight", c)}></button>{/each}
        <button class="icon-btn" title={L("Unterstreichen", "Underline")} aria-label={L("Unterstreichen", "Underline")} onclick={() => mark("Underline")}><Icon name="underline" /></button>
        <button class="icon-btn" title={L("Durchstreichen", "Strike out")} aria-label={L("Durchstreichen", "Strike out")} onclick={() => mark("StrikeOut")}><Icon name="strikethrough" /></button>
        <span class="sep"></span>
      {/if}
      <button class="icon-btn" title={L("Kopieren", "Copy")} aria-label={L("Kopieren", "Copy")} onclick={() => void copySelection()}><Icon name="copy" /></button>
      <button class="icon-btn" title={L("Übersetzen", "Translate")} aria-label={L("Übersetzen", "Translate")} onclick={() => lookup(settings.translateUrl, tab.selection!.text)}><Icon name="languages" /></button>
      <button class="icon-btn" title={L("Im Web suchen", "Search the web")} aria-label={L("Im Web suchen", "Search the web")} onclick={() => lookup(settings.searchUrl, tab.selection!.text)}><Icon name="globe" /></button>
      {#if canSpeak}<button class="icon-btn" title={L("Vorlesen", "Read aloud")} aria-label={L("Vorlesen", "Read aloud")} onclick={() => void speak(tab)}><Icon name="volume-2" /></button>{/if}
    {:else if mode === "area"}
      <button class="btn slim" onclick={() => void copyArea()}><Icon name="image" size={16} />{L("Als Bild kopieren", "Copy as image")}</button>
      {#if tab.info!.canCopy}<button class="btn slim" onclick={async () => { const t = await areaText(); tab.area = null; await copyText(t); }}><Icon name="type" size={16} />{L("Text kopieren", "Copy text")}</button>{/if}
    {:else if a}
      {#key a.id}
        <!-- svelte-ignore a11y_autofocus -->
        <textarea
          rows={a.type === "FreeText" ? 2 : 3} autofocus={a.type === "FreeText" || a.type === "Text"}
          placeholder={a.type === "FreeText" ? L("Text eingeben", "Type text") : L("Kommentar hinzufügen", "Add a comment")}
          value={a.contents.trim()}
          onchange={(e) => { if (e.currentTarget.value !== a!.contents) void tab.patchAnnot(a!, { contents: e.currentTarget.value }); }}
        ></textarea>
      {/key}
      <div class="pop-row">
        {#if a.type !== "Stamp"}
          {#each [...COLORS, "#d93a3a", "#1f2a26"] as c}<button class="swatch" class:on={a.color === c} style:background={c} aria-label="{L('Farbe', 'Color')} {c}" onclick={() => void tab.patchAnnot(a!, { color: c })}></button>{/each}
        {/if}
        {#if a.type === "FreeText"}
          <input class="num" type="number" min="6" max="96" value={Math.round(a.fontSize)} aria-label={L("Schriftgröße", "Font size")} onchange={(e) => void tab.patchAnnot(a!, { fontSize: +e.currentTarget.value || 12 })} />
        {/if}
        <span class="grow"></span>
        <button class="icon-btn danger" title={L("Löschen", "Delete")} aria-label={L("Löschen", "Delete")} onclick={() => void tab.deleteAnnot(a!)}><Icon name="trash-2" /></button>
      </div>
    {/if}
  </div>
{/if}
