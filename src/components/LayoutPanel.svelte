<script lang="ts">
  import { i18n } from '../lib/i18n.svelte';
  import { studio } from '../lib/studio.svelte';
  import { PAGE_UNITS_PER_MM, type TemplateMode } from '../lib/edit/settings';

  const TEMPLATE_MODES: { mode: TemplateMode; label: string }[] = $derived([
    { mode: 'original', label: i18n.m.layout.original },
    { mode: 'none', label: i18n.m.layout.none },
    { mode: 'dots', label: i18n.m.layout.dots },
    { mode: 'lines', label: i18n.m.layout.lines },
    { mode: 'grid', label: i18n.m.layout.grid },
  ]);
  /** The app's default dot spacing, used when the user first sets their own (page units). */
  const DEFAULT_SPACING = 49.82;
  const MIN_SPACING_MM = 2;
  const MAX_SPACING_MM = 30;
  const MAX_MARGIN_MM = 50;

  const usesOwnSpacing = $derived(studio.settings.template.spacing === null);

  function setSpacingMm(value: number) {
    if (!Number.isFinite(value)) return;
    const clamped = Math.min(Math.max(value, MIN_SPACING_MM), MAX_SPACING_MM);
    studio.settings.template.spacing = clamped * PAGE_UNITS_PER_MM;
  }

  function setMarginMm(value: number) {
    if (!Number.isFinite(value)) return;
    studio.settings.crop.margin = Math.min(Math.max(value, 0), MAX_MARGIN_MM) * PAGE_UNITS_PER_MM;
  }
</script>

<section class="space-y-4">
  <div>
    <h3 class="panel-heading">{i18n.m.colour.grid}</h3>
    <select class="select select-sm w-full" bind:value={studio.settings.template.mode}>
      {#each TEMPLATE_MODES as option (option.mode)}
        <option value={option.mode}>{option.label}</option>
      {/each}
    </select>
    <label class="mt-2 flex cursor-pointer items-center gap-2">
      <input
        type="checkbox"
        class="checkbox checkbox-sm"
        checked={usesOwnSpacing}
        onchange={(event) =>
          (studio.settings.template.spacing = event.currentTarget.checked ? null : DEFAULT_SPACING)}
      />
      {i18n.m.layout.originalSpacing}
    </label>
    {#if !usesOwnSpacing}
      <label class="mt-2 flex items-center gap-2">
        {i18n.m.layout.spacing}
        <input
          type="number"
          class="input input-sm w-20"
          min={MIN_SPACING_MM}
          max={MAX_SPACING_MM}
          step="0.1"
          value={(
            (studio.settings.template.spacing ?? DEFAULT_SPACING) / PAGE_UNITS_PER_MM
          ).toFixed(1)}
          onchange={(event) => setSpacingMm(event.currentTarget.valueAsNumber)}
        />
        mm
      </label>
    {/if}
  </div>

  <div>
    <h3 class="panel-heading">{i18n.m.layout.width}</h3>
    <div class="flex items-center gap-2">
      <input
        type="range"
        class="range range-xs range-primary flex-1"
        min="0.25"
        max="3"
        step="0.05"
        bind:value={studio.settings.widthScale}
        aria-label={i18n.m.layout.scale}
      />
      <span class="shrink-0 text-right tabular-nums"
        >×{i18n.decimal(studio.settings.widthScale, 2)}</span
      >
    </div>
    {#if studio.settings.widthScale !== 1}
      <button class="btn btn-ghost btn-xs mt-1" onclick={() => (studio.settings.widthScale = 1)}>
        {i18n.m.layout.reset}
      </button>
    {/if}
  </div>

  <div>
    <h3 class="panel-heading">{i18n.m.layout.crop}</h3>
    <label class="flex cursor-pointer items-center gap-2">
      <input
        type="checkbox"
        class="toggle toggle-sm toggle-primary"
        bind:checked={studio.settings.crop.enabled}
      />
      {i18n.m.layout.cropInk}
    </label>
    {#if studio.settings.crop.enabled}
      <label class="mt-2 flex items-center gap-2">
        {i18n.m.layout.margin}
        <input
          type="number"
          class="input input-sm w-20"
          min="0"
          max={MAX_MARGIN_MM}
          step="1"
          value={studio.settings.crop.margin / PAGE_UNITS_PER_MM}
          onchange={(event) => setMarginMm(event.currentTarget.valueAsNumber)}
        />
        mm
      </label>
    {/if}
  </div>
</section>
