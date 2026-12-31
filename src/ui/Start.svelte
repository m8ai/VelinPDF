<script lang="ts">
  import { forgetFile, openFiles, pickAndOpen } from "../app.svelte.ts";
  import { prettyKey } from "../commands.ts";
  import { basename, dirname } from "../host.ts";
  import { L } from "../i18n.ts";
  import { saveState, store, type FileState } from "../settings.svelte.ts";
  import { getThumb } from "../thumbs.ts";
  import Icon from "./Icon.svelte";

  let q = $state("");
  let files = $derived(
    store.files
      .filter((f) => (f.title + f.path).toLowerCase().includes(q.toLowerCase()))
      .sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned) || b.opened - a.opened)
      .slice(0, 60),
  );
  function pin(f: FileState) {
    f.pinned = !f.pinned;
    saveState();
  }
  const share = (f: FileState) => (f.pages > 1 ? Math.round((f.page / (f.pages - 1)) * 100) : 100);
</script>

<div class="start">
  {#if store.files.length}
    <div class="start-head">
      <h1>{L("Weiterlesen", "Continue reading")}</h1>
      {#if store.files.length > 6}<input class="filter" type="search" placeholder={L("Dateien filtern", "Filter files")} bind:value={q} />{/if}
      <button class="btn primary" onclick={() => void pickAndOpen()}><Icon name="folder-open" size={16} />{L("Datei öffnen", "Open file")}</button>
    </div>
    <div class="cards">
      {#each files as f (f.path)}
        <div class="card">
          <button class="card-main" title={f.path} onclick={() => void openFiles([f.path])}>
            <span class="cover">
              {#await getThumb(f.path) then t}
                {#if t}<img src={t} alt="" />{:else}<Icon name="file-text" size={32} />{/if}
              {/await}
            </span>
            <span class="bar"><i style:width="{share(f)}%"></i></span>
            <strong>{f.title || basename(f.path)}</strong>
            <small>{L("Seite", "Page")} {f.page + 1} {L("von", "of")} {f.pages} · {basename(dirname(f.path))}</small>
          </button>
          <div class="card-tools">
            <button aria-label={f.pinned ? L("Lösen", "Unpin") : L("Anheften", "Pin")} title={f.pinned ? L("Lösen", "Unpin") : L("Anheften", "Pin")} class:on={f.pinned} onclick={() => pin(f)}><Icon name={f.pinned ? "pin-off" : "pin"} size={14} /></button>
            <button aria-label={L("Aus Verlauf entfernen", "Remove from history")} title={L("Aus Verlauf entfernen", "Remove from history")} onclick={() => forgetFile(f.path)}><Icon name="x" size={14} /></button>
          </div>
        </div>
      {/each}
    </div>
  {:else}
    <button class="empty" onclick={() => void pickAndOpen()}>
      <svg viewBox="0 0 96 96" width="88" height="88" aria-hidden="true"><path class="leaf" d="M22 10h34l22 22v46a8 8 0 0 1-8 8H22a8 8 0 0 1-8-8V18a8 8 0 0 1 8-8z" /><path class="fold-c" d="M56 10l22 22H64a8 8 0 0 1-8-8z" /></svg>
      <h1>{L("Dokument hier ablegen", "Drop a document here")}</h1>
      <p>{L("oder klicken, um eine Datei auszuwählen", "or click to choose a file")} <kbd>{prettyKey("mod+o")}</kbd></p>
      <p class="muted">PDF, EPUB, MOBI, FB2, CBZ, CBR, DjVu, XPS, CHM {L("und Bilder", "and images")}</p>
    </button>
  {/if}
</div>
