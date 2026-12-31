import { mount } from "svelte";
import "./style.css";
import App from "./ui/App.svelte";
import { start } from "./app.svelte.ts";
import { loadStores } from "./settings.svelte.ts";

await loadStores();
mount(App, { target: document.getElementById("app")! });
await start();
