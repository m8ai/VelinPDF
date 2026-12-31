<script lang="ts">
  import { activate, app, closeTab, moveTab, pickAndOpen } from "../app.svelte.ts";
  import { commands, prettyKey, type Command } from "../commands.ts";
  import { desktop, host, mac } from "../host.ts";
  import { L } from "../i18n.ts";
  import { saveSettings, settings } from "../settings.svelte.ts";
  import Icon from "./Icon.svelte";

  let menu = $state(false);
  let dragFrom = -1;
  const MENU: (string | null)[] = [
    "open", "save", "saveAs", "exportText", "print", null, "present", "fullscreen", "theme", null,
    "rename", "reveal", "properties", "trash", null, "speak", "palette", "shortcuts", "settings",
  ];
  let entries = $derived.by(() => {
    if (!menu) return [];
    const all = new Map(commands().map((c) => [c.id, c]));
    return MENU.map((id) => (id ? all.get(id)! : null)) as (Command | null)[];
  });
</script>

<svelte:window onpointerdown={(e) => { if (menu && !(e.target as HTMLElement).closest(".app-menu, .menu-toggle")) menu = false; }} />

<header class="titlebar" data-tauri-drag-region>
  <button
    class="icon-btn" class:on={app.active === -1} title={L("Startseite", "Home")} aria-label={L("Startseite", "Home")}
    onclick={() => activate(-1)}><Icon name="house" /></button>
  <button
    class="icon-btn" title={L("Seitenleiste", "Sidebar")} aria-label={L("Seitenleiste", "Sidebar")} aria-pressed={settings.sidebarOpen}
    disabled={app.active < 0}
    onclick={() => { settings.sidebarOpen = !settings.sidebarOpen; saveSettings(); }}><Icon name="panel-left" /></button>

  <div class="tabs" role="tablist" data-tauri-drag-region>
    {#each app.tabs as t, i (t.id)}
      <div
        class="tab" class:active={i === app.active} role="tab" tabindex="0" aria-selected={i === app.active} title={t.path}
        draggable={!desktop}
        ondragstart={() => (dragFrom = i)}
        ondragover={(e) => e.preventDefault()}
        ondrop={(e) => { if (dragFrom >= 0) { e.stopPropagation(); moveTab(dragFrom, i); dragFrom = -1; } }}
        onclick={() => activate(i)}
        onkeydown={(e) => { if (e.key === "Enter") activate(i); }}
        onauxclick={(e) => { if (e.button === 1) void closeTab(t); }}
      >
        <span class="tab-title">{t.title}</span>
        {#if t.edit.dirty}<span class="dirty" title={L("Ungespeicherte Anmerkungen", "Unsaved annotations")}></span>{/if}
        <button class="tab-close" aria-label={L("Tab schließen", "Close tab")} onclick={(e) => { e.stopPropagation(); void closeTab(t); }}>
          <Icon name="x" size={14} />
        </button>
      </div>
    {/each}
    <button class="icon-btn" title={L("Datei öffnen", "Open file")} aria-label={L("Datei öffnen", "Open file")} onclick={() => void pickAndOpen()}><Icon name="plus" /></button>
  </div>

  <button class="search-btn" onclick={() => { app.paletteText = ""; app.palette = true; }}>
    <Icon name="search" size={15} /><span>{L("Befehl oder Datei", "Command or file")}</span><kbd>{prettyKey("mod+k")}</kbd>
  </button>
  <button class="icon-btn menu-toggle" title={L("Menü", "Menu")} aria-label={L("Menü", "Menu")} aria-expanded={menu} onclick={() => (menu = !menu)}><Icon name="ellipsis" /></button>

  {#if menu}
    <div class="menu app-menu" role="menu">
      {#each entries as c}
        {#if c}
          <button role="menuitem" disabled={c.enabled && !c.enabled()} onclick={() => { menu = false; c.run(); }}>
            <span>{c.title}</span>{#if c.keys[0]}<kbd>{prettyKey(c.keys[0])}</kbd>{/if}
          </button>
        {:else}<hr />{/if}
      {/each}
    </div>
  {/if}

  {#if desktop && !mac}
    <div class="win-controls">
      <button aria-label={L("Minimieren", "Minimize")} onclick={() => void host.minimize()}><svg viewBox="0 0 10 10"><path d="M0 5h10" /></svg></button>
      <button aria-label={L("Maximieren", "Maximize")} onclick={() => void host.toggleMaximize()}><svg viewBox="0 0 10 10"><rect x=".5" y=".5" width="9" height="9" rx="1.5" /></svg></button>
      <button class="close" aria-label={L("Schließen", "Close")} onclick={() => void host.close()}><svg viewBox="0 0 10 10"><path d="M0 0l10 10M10 0L0 10" /></svg></button>
    </div>
  {/if}
</header>
