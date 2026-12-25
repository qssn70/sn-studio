<script lang="ts">
  import { MIN_VIEW_WIDTH } from '../lib/layout';
  import { i18n } from '../lib/i18n.svelte';
  import { studio } from '../lib/studio.svelte';
  import SheetPreview from './SheetPreview.svelte';

  const MAX_SHEET_WIDTH = 820; // CSS pixels
  const SIDE_PADDING = 48;

  let containerWidth = $state(0);
  let showGuides = $state(true);

  const sheets = $derived(studio.pages.filter((ref) => ref.included));
  const sheetWidth = $derived(
    Math.max(120, Math.min(MAX_SHEET_WIDTH, containerWidth - 2 * SIDE_PADDING)),
  );
</script>

<section class="flex flex-1 flex-col bg-base-300" style:min-width={`${MIN_VIEW_WIDTH}px`}>
  <div
    class="flex flex-wrap items-center gap-3 border-b border-[var(--line)] bg-base-200 px-3 py-1.5"
  >
    <span class="muted">{i18n.m.print.sheets(sheets.length)}</span>
    <div class="flex-1"></div>
    <label class="flex cursor-pointer items-center gap-2">
      <input type="checkbox" class="toggle toggle-primary toggle-xs" bind:checked={showGuides} />
      {i18n.m.print.guides}
    </label>
  </div>
  <div class="min-h-0 flex-1 overflow-y-auto py-6" bind:clientWidth={containerWidth}>
    {#if sheets.length === 0}
      <p class="muted mt-20 text-center">{i18n.m.print.empty}</p>
    {:else if containerWidth}
      <div class="space-y-6">
        {#each sheets as ref, index (`${ref.noteKey}/${ref.pageIndex}`)}
          <SheetPreview
            pageRef={ref}
            {index}
            count={sheets.length}
            width={sheetWidth}
            {showGuides}
          />
        {/each}
      </div>
    {/if}
  </div>
</section>
