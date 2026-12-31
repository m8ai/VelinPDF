<script lang="ts">
  import { app, openLink, toast, type SidePanel } from "../app.svelte.ts";
  import type { Annot, OutlineNode } from "../engine/types.ts";
  import { host } from "../host.ts";
  import { L } from "../i18n.ts";
  import { saveSettings, settings } from "../settings.svelte.ts";
  import type { Tab } from "../tab.svelte.ts";
  import Icon from "./Icon.svelte";
  import type { IconName } from "./icons.ts";
  import OutlineTree from "./OutlineTree.svelte";
  import Thumb from "./Thumb.svelte";
  let { tab }: { tab: Tab } = $props();

  let filter = $state("");
  let editing = $state(-1);
  const panels = $derived(
    [
      ["outline", "list-tree", L("Inhalt", "Contents")],
      ["pages", "layout-grid", L("Seiten", "Pages")],
      ["favorites", "bookmark", L("Lesezeichen", "Bookmarks")],
      ["annots", "highlighter", L("Anmerkungen", "Annotations")],
    ].filter(([id]) => id !== "annots" || tab.info?.canAnnotate) as [SidePanel, IconName, string][],
  );
  // svelte-ignore state_referenced_locally
  if (app.panel === "outline" && !tab.info?.outline.length) app.panel = "pages";
  // svelte-ignore state_referenced_locally
  if (app.panel === "annots" && !tab.info?.canAnnotate) app.panel = "pages";

  let activeNode = $derived.by(() => {
    let best: OutlineNode | null = null;
    const walk = (ns: OutlineNode[]) => {
      for (const n of ns) {
        if (n.page >= 0 && n.page <= tab.page && (!best || n.page >= best.page)) best = n;
        walk(n.children);
      }
    };
    walk(tab.info?.outline ?? []);
    return best as OutlineNode | null;
  });

  function go(n: OutlineNode) {
    if (n.page >= 0) tab.viewer!.goTo(n.page, { y: n.y, jump: true });
    else if (n.uri) void openLink({ rect: [0, 0, 0, 0], uri: n.uri }, tab);
  }

  // Seitenvorschau: nur sichtbare Zellen existieren im DOM.
  const CELL = 196;
  let box: HTMLElement | undefined = $state();
  let top = $state(0);
  let boxH = $state(600);
  let cols = $derived(Math.max(1, Math.floor((settings.sidebarWidth - 20) / 160)));
  let total = $derived(tab.info?.pageCount ?? 0);
  let first = $derived(Math.max(0, Math.floor(top / CELL) - 1) * cols);
  let last = $derived(Math.min(total, (Math.ceil((top + boxH) / CELL) + 1) * cols));
  $effect(() => {
    if (app.panel !== "pages" || !box) return;
    const y = Math.floor(tab.page / cols) * CELL;
    if (y < box.scrollTop || y + CELL > box.scrollTop + box.clientHeight) box.scrollTop = y - box.clientHeight / 2 + CELL / 2;
  });

  let annots: Annot[] = $state.raw([]);
  $effect(() => {
    if (app.panel !== "annots") return;
    void tab.annotRev;
    let stop = false;
    (async () => {
      const out: Annot[] = [];
      for (let p = 0; p < total && !stop; p++) {
        out.push(...(await tab.engine!.annots(p, 4).catch(() => [])));
        if (p % 25 === 0 && !stop) annots = [...out];
      }
      if (!stop) annots = out;
    })();
    return () => (stop = true);
  });
  const typeName = (t: string) =>
    ({
      Highlight: L("Hervorhebung", "Highlight"), Underline: L("Unterstrichen", "Underline"), StrikeOut: L("Durchgestrichen", "Strikeout"),
      Squiggly: L("Unterschlängelt", "Squiggly"), Text: L("Notiz", "Note"), FreeText: "Text", Ink: L("Zeichnung", "Drawing"),
      Square: L("Rechteck", "Rectangle"), Circle: L("Ellipse", "Ellipse"), Line: L("Linie", "Line"), Stamp: L("Bild", "Image"),
    })[t] ?? t;

  function resize(e: PointerEvent) {
    const start = settings.sidebarWidth;
    const el = e.currentTarget as HTMLElement;
    el.setPointerCapture(e.pointerId);
    const move = (m: PointerEvent) => (settings.sidebarWidth = Math.min(560, Math.max(200, start + m.clientX - e.clientX)));
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", () => { el.removeEventListener("pointermove", move); saveSettings(); }, { once: true });
  }
  async function saveAttachment(name: string) {
    const to = await host.pickSave(name.replace(/[\\/:*?"<>|]/g, "_"), name.split(".").pop() || "bin");
    if (!to) return;
    try {
      await host.write(to, await tab.engine!.attachment(name));
      toast(L("Anhang gespeichert", "Attachment saved"));
    } catch (e) {
      toast(String((e as Error).message ?? e));
    }
  }
</script>

<aside class="sidebar" style:width="{settings.sidebarWidth}px">
  <div class="seg" role="tablist">
    {#each panels as [id, icon, name]}
      <button role="tab" aria-selected={app.panel === id} title={name} aria-label={name} onclick={() => (app.panel = id)}><Icon name={icon} size={17} /></button>
    {/each}
  </div>

  {#if app.panel === "outline"}
    {#if tab.info!.outline.length}
      <input class="filter" type="search" placeholder={L("Kapitel filtern", "Filter chapters")} bind:value={filter} />
      <div class="side-scroll"><OutlineTree nodes={tab.info!.outline} {activeNode} {filter} {go} /></div>
    {:else}
      <p class="side-empty">{L("Dieses Dokument hat kein Inhaltsverzeichnis.", "This document has no table of contents.")}</p>
    {/if}
    {#if tab.info!.attachments.length}
      <div class="attachments">
        <h3>{L("Anhänge", "Attachments")}</h3>
        {#each tab.info!.attachments as a}
          <button onclick={() => void saveAttachment(a)}><Icon name="paperclip" size={14} /><span>{a}</span></button>
        {/each}
      </div>
    {/if}
  {:else if app.panel === "pages"}
    <div class="side-scroll" bind:this={box} bind:clientHeight={boxH} onscroll={() => (top = box!.scrollTop)}>
      <div class="thumbs" style:height="{Math.ceil(total / cols) * CELL}px">
        {#each { length: Math.max(0, last - first) } as _, k (first + k)}
          {@const p = first + k}
          <button
            class="thumb" class:active={p === tab.page} aria-label="{L('Seite', 'Page')} {p + 1}"
            style="top:{Math.floor(p / cols) * CELL}px;left:{((p % cols) * 100) / cols}%;width:{100 / cols}%;height:{CELL}px"
            onclick={() => tab.viewer!.goTo(p, { jump: true })}>
            <span class="thumb-img"><Thumb {tab} page={p} height={156} /></span>
            <span class="thumb-no">{p + 1}</span>
          </button>
        {/each}
      </div>
    </div>
  {:else if app.panel === "favorites"}
    <div class="side-scroll list">
      {#each tab.favorites as f, i (f)}
        <div class="item">
          {#if editing === i}
            <!-- svelte-ignore a11y_autofocus -->
            <input autofocus value={f.name} onblur={(e) => { tab.renameFavorite(f, e.currentTarget.value); editing = -1; }}
              onkeydown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }} />
          {:else}
            <button class="item-main" onclick={() => tab.viewer!.goTo(f.page, { jump: true })} ondblclick={() => (editing = i)}>
              <strong>{f.name}</strong><small>{L("Seite", "Page")} {f.page + 1}</small>
            </button>
            <button class="mini" title={L("Umbenennen", "Rename")} aria-label={L("Umbenennen", "Rename")} onclick={() => (editing = i)}><Icon name="pen-line" size={14} /></button>
            <button class="mini" title={L("Entfernen", "Remove")} aria-label={L("Entfernen", "Remove")} onclick={() => tab.toggleFavorite(f.page)}><Icon name="x" size={14} /></button>
          {/if}
        </div>
      {:else}
        <p class="side-empty">{L("Noch keine Lesezeichen in diesem Dokument.", "No bookmarks in this document yet.")}</p>
      {/each}
      <button class="btn wide" onclick={() => tab.toggleFavorite()}>
        {tab.favorites.some((f) => f.page === tab.page) ? L("Lesezeichen entfernen", "Remove bookmark") : L(`Seite ${tab.page + 1} merken`, `Bookmark page ${tab.page + 1}`)}
      </button>
    </div>
  {:else}
    <div class="side-scroll list">
      {#each annots as a (a.page + ":" + a.id)}
        <div class="item">
          <button class="item-main" onclick={() => { tab.viewer!.reveal(a.page, a.rect); setTimeout(() => tab.viewer!.pickAnnot(a), 150); }}>
            <strong><i class="dot" style:background={a.color ?? "var(--muted)"}></i>{a.contents.trim() || typeName(a.type)}</strong>
            <small>{typeName(a.type)} · {L("Seite", "Page")} {a.page + 1}{a.author ? ` · ${a.author}` : ""}</small>
          </button>
          <button class="mini" title={L("Löschen", "Delete")} aria-label={L("Löschen", "Delete")} onclick={() => void tab.deleteAnnot(a)}><Icon name="trash-2" size={14} /></button>
        </div>
      {:else}
        <p class="side-empty">{L("Markiere Text auf der Seite, um ihn hervorzuheben.", "Select text on the page to highlight it.")}</p>
      {/each}
    </div>
  {/if}
  <div class="resizer" onpointerdown={resize} role="separator" aria-orientation="vertical"></div>
</aside>
