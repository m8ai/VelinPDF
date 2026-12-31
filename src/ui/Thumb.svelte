<script lang="ts">
  import { Priority } from "../engine/client.ts";
  import type { Tab } from "../tab.svelte.ts";
  let { tab, page, height }: { tab: Tab; page: number; height: number } = $props();
  let canvas: HTMLCanvasElement;

  $effect(() => {
    const engine = tab.engine;
    void tab.annotRev;
    const job = new AbortController();
    const [w, h] = [tab.info!.sizes[page * 2], tab.info!.sizes[page * 2 + 1]];
    const scale = (Math.min(height / h, 150 / w) * devicePixelRatio);
    engine
      ?.render({ page, scale, rotation: 0 }, Priority.thumbnail, job.signal)
      .then((r) => {
        if (job.signal.aborted || !canvas) return;
        [canvas.width, canvas.height] = [r.width, r.height];
        canvas.style.width = `${r.width / devicePixelRatio}px`;
        canvas.getContext("2d")!.putImageData(new ImageData(new Uint8ClampedArray(r.pixels), r.width, r.height), 0, 0);
      })
      .catch(() => {});
    return () => job.abort();
  });
</script>

<canvas bind:this={canvas}></canvas>
