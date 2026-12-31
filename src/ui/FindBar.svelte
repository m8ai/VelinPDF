<script lang="ts">
  import { L } from "../i18n.ts";
  import type { Tab } from "../tab.svelte.ts";
  import Icon from "./Icon.svelte";
  let { tab }: { tab: Tab } = $props();
  let timer = 0;
  const later = () => {
    clearTimeout(timer);
    timer = window.setTimeout(() => void tab.runFind(), 180);
  };
</script>

<div class="findbar" role="search">
  <Icon name="search" size={16} />
  <!-- svelte-ignore a11y_autofocus -->
  <input
    id="find-input" autofocus placeholder={L("Im Dokument suchen", "Find in document")} aria-label={L("Im Dokument suchen", "Find in document")}
    bind:value={tab.find.text} oninput={later}
    onkeydown={(e) => {
      if (e.key !== "Enter") return;
      e.preventDefault();
      tab.findStep(e.shiftKey ? -1 : 1);
    }} />
  <span class="find-count" class:none={tab.find.text && tab.find.progress === 1 && !tab.find.count} aria-live="polite">
    {#if tab.find.count}{tab.find.index + 1} / {tab.find.count}{tab.find.progress < 1 ? "+" : ""}
    {:else if tab.find.text && tab.find.progress === 1}{L("Keine Treffer", "No matches")}
    {:else if tab.find.text}{Math.round(tab.find.progress * 100)} %{/if}
  </span>
  <button class="icon-btn" class:on={tab.find.matchCase} aria-pressed={tab.find.matchCase} title={L("Groß-/Kleinschreibung", "Match case")} aria-label={L("Groß-/Kleinschreibung", "Match case")} onclick={() => { tab.find.matchCase = !tab.find.matchCase; void tab.runFind(); }}><Icon name="case-sensitive" /></button>
  <button class="icon-btn" class:on={tab.find.wholeWord} aria-pressed={tab.find.wholeWord} title={L("Ganze Wörter", "Whole words")} aria-label={L("Ganze Wörter", "Whole words")} onclick={() => { tab.find.wholeWord = !tab.find.wholeWord; void tab.runFind(); }}><Icon name="whole-word" /></button>
  <span class="sep"></span>
  <button class="icon-btn" aria-label={L("Vorheriger Treffer", "Previous match")} disabled={!tab.find.count} onclick={() => tab.findStep(-1)}><Icon name="chevron-up" /></button>
  <button class="icon-btn" aria-label={L("Nächster Treffer", "Next match")} disabled={!tab.find.count} onclick={() => tab.findStep(1)}><Icon name="chevron-down" /></button>
  <button class="icon-btn" aria-label={L("Suche schließen", "Close search")} onclick={() => tab.closeFind()}><Icon name="x" /></button>
  {#if tab.find.progress < 1}<i class="find-progress" style:width="{tab.find.progress * 100}%"></i>{/if}
</div>
