<script lang="ts">
  import type { OutlineNode } from "../engine/types.ts";
  import Icon from "./Icon.svelte";
  import Self from "./OutlineTree.svelte";
  let { nodes, activeNode, filter, go, depth = 0 }: {
    nodes: OutlineNode[]; activeNode: OutlineNode | null; filter: string; go(n: OutlineNode): void; depth?: number;
  } = $props();

  const has = (n: OutlineNode, f: (n: OutlineNode) => boolean): boolean => f(n) || n.children.some((c) => has(c, f));
  const match = (n: OutlineNode) => n.title.toLowerCase().includes(filter.toLowerCase());
  let manual = $state(new Map<OutlineNode, boolean>());
  const isOpen = (n: OutlineNode) =>
    filter !== "" || (manual.get(n) ?? (nodes.length === 1 || (activeNode !== null && n !== activeNode && has(n, (x) => x === activeNode))));
</script>

<ul class="outline" role={depth ? "group" : "tree"}>
  {#each nodes as n}
    {#if !filter || has(n, match)}
      <li role="treeitem" aria-selected={n === activeNode} aria-expanded={n.children.length ? isOpen(n) : undefined}>
        <div class="outline-row" class:active={n === activeNode} style:padding-left="{depth * 14 + 4}px">
          {#if n.children.length}
            <button class="twist" class:open={isOpen(n)} aria-label="±" onclick={() => { manual = new Map(manual).set(n, !isOpen(n)); }}><Icon name="chevron-right" size={14} /></button>
          {:else}<span class="twist"></span>{/if}
          <button class="outline-link" title={n.title} onclick={() => go(n)}>
            <span>{n.title}</span>{#if n.page >= 0}<small>{n.page + 1}</small>{/if}
          </button>
        </div>
        {#if n.children.length && isOpen(n)}<Self nodes={n.children} {activeNode} {filter} {go} depth={depth + 1} />{/if}
      </li>
    {/if}
  {/each}
</ul>
