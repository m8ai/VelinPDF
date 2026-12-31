import { defineConfig } from "vite";
import { svelte } from "@sveltejs/vite-plugin-svelte";

export default defineConfig({
  plugins: [svelte()],
  clearScreen: false,
  server: { port: 5173, strictPort: true, watch: { ignored: ["**/src-tauri/**"] } },
  // MuPDF lädt sein WASM relativ zur eigenen Datei und nutzt Top-Level-Await.
  optimizeDeps: { exclude: ["mupdf", "libarchive.js"] },
  worker: { format: "es", rollupOptions: { external: ["node:fs", "module"] } },
  build: { target: ["es2022", "safari15.4", "chrome105"], chunkSizeWarningLimit: 1500 },
});
