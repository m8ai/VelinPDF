<script lang="ts">
  import { icons, type IconName } from "./icons.ts";
  let { name, size = 18 }: { name: IconName; size?: number } = $props();
</script>

<!-- Quelle sind ausschließlich die mitgelieferten Lucide-Dateien. -->
<span class="icon" style:--s="{size}px" aria-hidden="true">{@html icons[name]}</span>
