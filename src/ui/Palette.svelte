<script lang="ts">
  import { activate, app, current, openFiles } from "../app.svelte.ts";
  import { commands, prettyKey } from "../commands.ts";
  import type { OutlineNode } from "../engine/types.ts";
  import { basename, dirname } from "../host.ts";
  import { L } from "../i18n.ts";
  import { store } from "../settings.svelte.ts";
  import Icon from "./Icon.svelte";
  import type { IconName } from "./icons.ts";

  interface Entry { icon: IconName; title: string; hint: string; key?: string; run(): void }
  let index = $state(0);
  let list: HTMLElement | undefined = $state();

  const all: Entry[] = [
    ...app.tabs.map((t, i) => ({ icon: "file-text" as const, title: t.title, hint: L("Offener Tab", "Open tab"), run: () => activate(i) })),
    ...commands().filter((c) => c.id !== "palette" && (!c.enabled || c.enabled())).map((c) => ({ icon: "command" as const, title: c.title, hint: c.group, key: c.keys[0], run: () => c.run() })),
    ...store.files.filter((f) => !app.tabs.some((t) => t.path === f.path)).sort((a, b) => b.opened - a.opened).map((f) => ({ icon: "folder-open" as const, title: basename(f.path), hint: dirname(f.path), run: () => void openFiles([f.path]) })),
  ];
  const tab = current();
  const walk = (ns: OutlineNode[]) => {
    for (const n of ns) {
      if (n.page >= 0) all.push({ icon: "list-tree", title: n.title, hint: `${L("Seite", "Page")} ${n.page + 1}`, run: () => tab!.viewer!.goTo(n.page, { y: n.y, jump: true }) });
      walk(n.children);
    }
  };
  if (tab?.status === "ready") walk(tab.info!.outline);

  /** Alle Wörter müssen vorkommen; Wortanfänge zählen mehr. */
  function score(e: Entry, words: string[]) {
    const t = e.title.toLowerCase();
    let s = 0;
    for (const w of words) {
      const i = t.indexOf(w);
      if (i < 0) {
        if (!e.hint.toLowerCase().includes(w)) return 0;
        s += 1;
      } else s += i === 0 ? 10 : /\s|\W/.test(t[i - 1]) ? 6 : 3;
    }
    return s;
  }
  let shown = $derived.by(() => {
    const words = app.paletteText.toLowerCase().split(/\s+/).filter(Boolean);
    const num = tab?.status === "ready" ? parseInt(app.paletteText) : NaN;
    const hits = words.length
      ? all.map((e) => ({ e, s: score(e, words) })).filter((x) => x.s).sort((a, b) => b.s - a.s).map((x) => x.e)
      : all;
    if (num >= 1 && num <= tab!.info!.pageCount)
      hits.unshift({ icon: "arrow-right", title: L(`Gehe zu Seite ${num}`, `Go to page ${num}`), hint: "", run: () => tab!.viewer!.goTo(num - 1, { jump: true }) });
    return hits.slice(0, 80);
  });
  function run(e?: Entry) {
    app.palette = false;
    tab?.viewer?.el.focus();
    e?.run();
  }
  function key(e: KeyboardEvent) {
    const d = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
    if (d) {
      e.preventDefault();
      index = (index + d + shown.length) % Math.max(1, shown.length);
      requestAnimationFrame(() => list?.querySelector(".active")?.scrollIntoView({ block: "nearest" }));
    } else if (e.key === "Enter") {
      e.preventDefault();
      run(shown[index]);
    }
  }
</script>

<div class="overlay" role="presentation" onpointerdown={(e) => { if (e.target === e.currentTarget) app.palette = false; }}>
  <div class="palette" role="dialog" aria-label={L("Befehle und Dateien", "Commands and files")}>
    <div class="palette-input">
      <Icon name="search" />
      <!-- svelte-ignore a11y_autofocus -->
      <input autofocus placeholder={L("Befehl, Datei, Kapitel oder Seitenzahl", "Command, file, chapter or page number")} bind:value={app.paletteText} oninput={() => (index = 0)} onkeydown={key} />
    </div>
    <div class="palette-list" bind:this={list} role="listbox">
      {#each shown as e, i}
        <button role="option" aria-selected={i === index} class:active={i === index} onpointermove={() => (index = i)} onclick={() => run(e)}>
          <Icon name={e.icon} size={16} /><span class="p-title">{e.title}</span><span class="p-hint">{e.hint}</span>{#if e.key}<kbd>{prettyKey(e.key)}</kbd>{/if}
        </button>
      {:else}<p class="side-empty">{L("Nichts gefunden", "Nothing found")}</p>{/each}
    </div>
  </div>
</div>
