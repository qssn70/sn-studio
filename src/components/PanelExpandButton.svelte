<script lang="ts">
  import { i18n } from '../lib/i18n.svelte';
  import { Maximize2, Minimize2 } from '@lucide/svelte';
  import { studio } from '../lib/studio.svelte';

  const isExpanded = $derived(studio.layoutPreferences.sidePanelExpanded);
  const label = $derived(isExpanded ? i18n.m.panels.narrow : i18n.m.panels.widen);
</script>

<button
  class="btn btn-ghost btn-xs btn-square"
  title={label}
  aria-label={label}
  aria-pressed={isExpanded}
  onclick={() => studio.toggleSidePanelExpanded()}
>
  {#if isExpanded}<Minimize2 size={14} />{:else}<Maximize2 size={14} />{/if}
</button>
