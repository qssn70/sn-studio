<script lang="ts">
  import { i18n } from '../lib/i18n.svelte';
  import { Download, Eye, Info, LayoutTemplate, Palette, PenLine, RotateCcw } from '@lucide/svelte';
  import { studio, type SidePanelSection } from '../lib/studio.svelte';
  import ColourPanel from './ColourPanel.svelte';
  import FilterPanel from './FilterPanel.svelte';
  import LayoutPanel from './LayoutPanel.svelte';
  import InfoPanel from './InfoPanel.svelte';
  import ExportPanel from './ExportPanel.svelte';
  import WritePanel from './WritePanel.svelte';
  import PanelExpandButton from './PanelExpandButton.svelte';
  import ResizablePanel from './ResizablePanel.svelte';

  const sections: { id: SidePanelSection; label: string; icon: typeof Info }[] = $derived([
    { id: 'colour', label: i18n.m.panels.colour, icon: Palette },
    { id: 'pens', label: i18n.m.panels.pens, icon: Eye },
    { id: 'page', label: i18n.m.panels.page, icon: LayoutTemplate },
    { id: 'write', label: i18n.m.panels.write, icon: PenLine },
    { id: 'export', label: i18n.m.app.export, icon: Download },
    { id: 'info', label: i18n.m.panels.info, icon: Info },
  ]);
  /** Sections whose settings the reset button restores. */
  const VIEW_SETTING_SECTIONS: SidePanelSection[] = ['colour', 'pens', 'page'];

  const active = $derived(studio.sidePanelSection);
  const activeSection = $derived(sections.find((section) => section.id === active));

  /** Clicking the open section again folds the panel away. Opening Write picks up the pen. */
  function choose(section: SidePanelSection) {
    studio.sidePanelSection = active === section ? null : section;
    if (studio.sidePanelSection === 'write') studio.tool = 'pen';
  }
</script>

<div class="flex shrink-0 border-l border-[var(--line)] bg-base-200">
  {#if activeSection}
    <ResizablePanel panel="sidePanel" side="right" label={activeSection.label}>
      <header class="flex h-10 shrink-0 items-center gap-1 px-3">
        <h2 class="flex-1 font-semibold">{activeSection.label}</h2>
        <PanelExpandButton />
        {#if active && VIEW_SETTING_SECTIONS.includes(active)}
          <button
            class="btn btn-ghost btn-xs btn-square"
            title={i18n.m.panels.reset}
            aria-label={i18n.m.panels.reset}
            onclick={() => studio.resetSettings()}
          >
            <RotateCcw size={14} />
          </button>
        {/if}
      </header>
      <div class="@container min-h-0 flex-1 overflow-y-auto px-3 pb-4">
        {#if active === 'colour'}
          <ColourPanel />
        {:else if active === 'pens'}
          <FilterPanel />
        {:else if active === 'page'}
          <LayoutPanel />
        {:else if active === 'write'}
          <WritePanel />
        {:else if active === 'export'}
          <ExportPanel />
        {:else}
          <InfoPanel />
        {/if}
      </div>
    </ResizablePanel>
  {/if}
  <nav class="flex w-11 flex-col items-center gap-1 border-l border-[var(--line)] py-2">
    {#each sections as section (section.id)}
      <button
        class={['btn btn-sm btn-square', active === section.id ? 'btn-primary' : 'btn-ghost']}
        title={section.label}
        aria-label={section.label}
        aria-pressed={active === section.id}
        onclick={() => choose(section.id)}
      >
        <section.icon size={18} />
      </button>
    {/each}
  </nav>
</div>
