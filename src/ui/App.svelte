<script lang="ts">
  import { activity, app, current, isDark } from "../app.svelte.ts";
  import { handleKey } from "../commands.ts";
  import { canGlass, host, mac } from "../host.ts";
  import { L, lang } from "../i18n.ts";
  import { settings } from "../settings.svelte.ts";
  import Dialogs from "./Dialogs.svelte";
  import Dock from "./Dock.svelte";
  import FindBar from "./FindBar.svelte";
  import Icon from "./Icon.svelte";
  import Palette from "./Palette.svelte";
  import SelectionBar from "./SelectionBar.svelte";
  import Sidebar from "./Sidebar.svelte";
  import Start from "./Start.svelte";
  import TitleBar from "./TitleBar.svelte";

  let tab = $derived(current());
  let password = $state("");

  $effect(() => {
    document.documentElement.dataset.theme = isDark() ? "dark" : "light";
    document.documentElement.lang = lang();
    document.documentElement.classList.toggle("glass", canGlass && settings.translucent);
  });
  $effect(() => void host.setLanguage(lang()));
  $effect(() => host.setTitle(tab ? `${tab.title} – VelinPDF` : "VelinPDF"));

  function attach(node: HTMLElement, holder: HTMLElement) {
    node.append(holder);
  }
  const showSide = $derived(!!tab && tab.status === "ready" && settings.sidebarOpen && !app.presenting && !app.fullscreen);
</script>

<svelte:window onkeydown={handleKey} onpointermove={activity} oncontextmenu={(e) => { if (!(e.target as HTMLElement).matches("input, textarea")) e.preventDefault(); }} />

<div class="app" class:mac class:presenting={app.presenting} class:full={app.fullscreen} class:idle={app.idle}>
  {#if !app.presenting && !app.fullscreen}<TitleBar />{/if}

  <main>
    {#if showSide && tab}{#key tab}<Sidebar {tab} />{/key}{/if}
    <section class="stage">
      {#each app.tabs as t (t.id)}
        <div class="stage-tab" class:hidden={t !== tab || t.status !== "ready"} use:attach={t.holder}></div>
      {/each}

      {#if !tab}
        <Start />
      {:else if tab.status === "loading" || tab.status === "idle"}
        <div class="center"><div class="spinner" role="status" aria-label={L("Wird geöffnet", "Opening")}></div></div>
      {:else if tab.status === "error"}
        <div class="center">
          <div class="message">
            <h2>{L("Die Datei lässt sich nicht öffnen", "This file can’t be opened")}</h2>
            <p>{tab.name}</p>
            <p class="muted">{tab.error}</p>
            <button class="btn primary" onclick={() => tab!.reload()}>{L("Erneut versuchen", "Try again")}</button>
          </div>
        </div>
      {:else if tab.status === "password"}
        <div class="center">
          <form class="message" onsubmit={(e) => { e.preventDefault(); void tab!.unlock(password); password = ""; }}>
            <Icon name="lock" size={28} />
            <h2>{L("Passwort erforderlich", "Password required")}</h2>
            <p class="muted">{tab.name}</p>
            <!-- svelte-ignore a11y_autofocus -->
            <input type="password" bind:value={password} autofocus aria-label={L("Passwort", "Password")} />
            {#if tab.wrongPassword}<p class="error" role="alert">{L("Das Passwort stimmt nicht.", "That password is wrong.")}</p>{/if}
            <button class="btn primary">{L("Öffnen", "Open")}</button>
          </form>
        </div>
      {:else}
        {#if tab.find.open && !app.presenting}<FindBar {tab} />{/if}
        {#if !app.presenting}<Dock {tab} /><SelectionBar {tab} />{/if}
      {/if}
    </section>
  </main>

  {#if app.curtain}
    <button class="curtain {app.curtain}" aria-label={L("Zurück zur Präsentation", "Back to presentation")} onclick={() => (app.curtain = "")}></button>
  {/if}
  {#if app.dragging}<div class="drop-hint"><span>{L("Zum Öffnen loslassen", "Drop to open")}</span></div>{/if}
  {#if app.palette}<Palette />{/if}
  <Dialogs />
  {#if app.toast}
    <div class="toast" role="status">
      {app.toast.text}
      {#if app.toast.action}
        <button onclick={() => { app.toast?.action?.run(); app.toast = null; }}>{app.toast.action.label}</button>
      {/if}
    </div>
  {/if}
</div>
