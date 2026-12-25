<script lang="ts">
  import { i18n } from '../lib/i18n.svelte';
  import { Download, Link, Printer, RotateCcw, Unlink } from '@lucide/svelte';
  import { studio } from '../lib/studio.svelte';
  import type { PrintMode } from '../lib/edit/color';
  import { download, exportPrintPdf, type ExportPage } from '../lib/export';
  import type { Margins, Orientation, PaperSize, Scaling } from '../lib/print/layout';
  import { APP_SLUG } from '../lib/brand';
  import PanelExpandButton from './PanelExpandButton.svelte';
  import ResizablePanel from './ResizablePanel.svelte';

  const PAPERS: { id: PaperSize; label: string }[] = $derived([
    { id: 'a4', label: 'A4' },
    { id: 'a5', label: 'A5' },
    { id: 'a3', label: 'A3' },
    { id: 'letter', label: i18n.m.print.letter },
    { id: 'legal', label: i18n.m.print.legal },
    { id: 'note', label: i18n.m.print.note },
  ]);
  const ORIENTATIONS: { id: Orientation; label: string }[] = $derived([
    { id: 'auto', label: i18n.m.colour.auto },
    { id: 'portrait', label: i18n.m.print.portrait },
    { id: 'landscape', label: i18n.m.print.landscape },
  ]);
  const SCALINGS: { id: Scaling; label: string; title: string }[] = $derived([
    { id: 'shrink', label: i18n.m.print.shrink, title: i18n.m.print.shrinkHint },
    { id: 'fit', label: i18n.m.print.fit, title: i18n.m.print.fitHint },
    { id: 'actual', label: '100%', title: i18n.m.print.actual },
  ]);
  const COLOR_MODES: { id: PrintMode; label: string; title: string }[] = $derived([
    { id: 'colour', label: i18n.m.print.colour, title: i18n.m.print.asEdited },
    { id: 'greyscale', label: i18n.m.print.grey, title: i18n.m.print.greyscale },
    { id: 'print', label: i18n.m.app.print, title: i18n.m.print.printHint },
    { id: 'black', label: i18n.m.print.black, title: i18n.m.print.blackHint },
  ]);
  const MARGIN_SIDES: { side: keyof Margins; label: string }[] = $derived([
    { side: 'top', label: i18n.m.print.top },
    { side: 'bottom', label: i18n.m.print.bottom },
    { side: 'left', label: i18n.m.print.left },
    { side: 'right', label: i18n.m.print.right },
  ]);
  const MAX_MARGIN = 60;
  /** Long enough for the PDF tab to load and stay printable. */
  const PDF_URL_LIFETIME_MS = 10 * 60_000;

  const initialMargins = Object.values(studio.print.margins);
  let linkMargins = $state(initialMargins.every((margin) => margin === initialMargins[0]));
  let busy = $state(false);
  let progress = $state(0);
  let stage = $state<() => string>(() => '');
  let problems = $state<(() => string)[]>([]);

  const pages = $derived(
    studio.pages
      .filter((ref) => ref.included)
      .flatMap((ref): ExportPage[] => {
        const open = studio.note(ref.noteKey);
        return open
          ? [{ open, pageIndex: ref.pageIndex, removed: studio.removedFor(ref.noteKey) }]
          : [];
      }),
  );
  const keepsPageColor = $derived(
    studio.print.colorMode === 'colour' || studio.print.colorMode === 'greyscale',
  );

  // Remember the settings for next time.
  $effect(() => {
    void $state.snapshot(studio.print);
    studio.storePrintSettings();
  });

  function setMargin(side: keyof Margins, value: number) {
    if (!Number.isFinite(value)) return;
    const clamped = Math.min(Math.max(value, 0), MAX_MARGIN);
    if (linkMargins) {
      studio.print.margins = { top: clamped, right: clamped, bottom: clamped, left: clamped };
    } else {
      studio.print.margins[side] = clamped;
    }
  }

  async function makePdf() {
    const baseName = studio.notes[0]?.fileName.replace(/\.note$/i, '') ?? APP_SLUG;
    return exportPrintPdf(
      studio.geometry,
      pages,
      $state.snapshot(studio.settings),
      $state.snapshot(studio.print),
      baseName,
      (fraction, text) => {
        progress = fraction;
        stage = text;
      },
    );
  }

  async function run(action: 'save' | 'open') {
    // Opened now, while the click still counts as a user action, so pop-up blockers allow it.
    const tab = action === 'open' ? window.open('', '_blank') : null;
    busy = true;
    problems = [];
    progress = 0;
    try {
      const result = await makePdf();
      problems = result.problems;
      if (tab) {
        const url = URL.createObjectURL(result.blob);
        tab.location.href = url;
        setTimeout(() => URL.revokeObjectURL(url), PDF_URL_LIFETIME_MS);
      } else {
        download(result.blob, result.fileName);
      }
    } catch (error) {
      tab?.close();
      problems = [() => i18n.m.print.failed((error as Error).message)];
    } finally {
      busy = false;
    }
  }
</script>

<ResizablePanel
  panel="sidePanel"
  side="right"
  label={i18n.m.print.settings}
  class="border-l border-[var(--line)] bg-base-200"
>
  <header class="flex h-10 shrink-0 items-center gap-1 px-3">
    <h2 class="flex-1 font-semibold">{i18n.m.app.print}</h2>
    <PanelExpandButton />
    <button
      class="btn btn-ghost btn-xs btn-square"
      title={i18n.m.print.reset}
      aria-label={i18n.m.print.reset}
      onclick={() => studio.resetPrintSettings()}
    >
      <RotateCcw size={14} />
    </button>
  </header>
  <div class="min-h-0 flex-1 space-y-4 overflow-y-auto px-3 pb-4">
    <div>
      <h3 class="panel-heading">{i18n.m.print.paper}</h3>
      <select
        class="select select-sm w-full"
        bind:value={studio.print.paper}
        aria-label={i18n.m.print.size}
      >
        {#each PAPERS as option (option.id)}
          <option value={option.id}>{option.label}</option>
        {/each}
      </select>
      {#if studio.print.paper !== 'note'}
        <div class="join mt-2 w-full" role="radiogroup" aria-label={i18n.m.print.orientation}>
          {#each ORIENTATIONS as option (option.id)}
            <input
              type="radio"
              class="btn btn-xs join-item flex-auto whitespace-nowrap px-1"
              name="orientation"
              aria-label={option.label}
              value={option.id}
              bind:group={studio.print.orientation}
            />
          {/each}
        </div>
        <div class="join mt-2 w-full" role="radiogroup" aria-label={i18n.m.print.scale}>
          {#each SCALINGS as option (option.id)}
            <input
              type="radio"
              class="btn btn-xs join-item flex-auto whitespace-nowrap px-1"
              name="scaling"
              aria-label={option.label}
              title={option.title}
              value={option.id}
              bind:group={studio.print.scaling}
            />
          {/each}
        </div>
      {/if}
    </div>

    <div>
      <div class="mb-2 flex items-center">
        <h3 class="panel-heading mb-0 flex-1">{i18n.m.print.margins}</h3>
        <button
          class={['btn btn-xs btn-square', linkMargins ? 'btn-primary' : 'btn-ghost']}
          title={linkMargins ? i18n.m.print.same : i18n.m.print.separate}
          aria-label={i18n.m.print.link}
          aria-pressed={linkMargins}
          onclick={() => (linkMargins = !linkMargins)}
        >
          {#if linkMargins}<Link size={14} />{:else}<Unlink size={14} />{/if}
        </button>
      </div>
      {#if linkMargins}
        <input
          type="number"
          class="input input-sm w-full"
          min="0"
          max={MAX_MARGIN}
          step="1"
          aria-label={i18n.m.print.margin}
          value={studio.print.margins.top}
          onchange={(event) => setMargin('top', event.currentTarget.valueAsNumber)}
        />
      {:else}
        <div class="grid grid-cols-2 gap-2">
          {#each MARGIN_SIDES as { side, label } (side)}
            <label class="flex items-center gap-2">
              <span class="min-w-fit">{label}</span>
              <input
                type="number"
                class="input input-sm min-w-0 flex-1"
                min="0"
                max={MAX_MARGIN}
                step="1"
                value={studio.print.margins[side]}
                onchange={(event) => setMargin(side, event.currentTarget.valueAsNumber)}
              />
            </label>
          {/each}
        </div>
      {/if}
    </div>

    <div>
      <h3 class="panel-heading">{i18n.m.panels.colour}</h3>
      <div class="join w-full" role="radiogroup" aria-label={i18n.m.panels.colour}>
        {#each COLOR_MODES as option (option.id)}
          <input
            type="radio"
            class="btn btn-xs join-item flex-auto whitespace-nowrap px-1"
            name="print-colours"
            aria-label={option.label}
            title={option.title}
            value={option.id}
            bind:group={studio.print.colorMode}
          />
        {/each}
      </div>
    </div>

    <div class="space-y-1">
      <h3 class="panel-heading">{i18n.m.print.include}</h3>
      <label class="flex cursor-pointer items-center gap-2">
        <input
          type="checkbox"
          class="toggle toggle-sm toggle-primary"
          bind:checked={studio.print.trim}
        />
        {i18n.m.print.trim}
      </label>
      <label
        class={['flex cursor-pointer items-center gap-2', !keepsPageColor && 'opacity-50']}
        title={keepsPageColor ? undefined : i18n.m.print.white}
      >
        <input
          type="checkbox"
          class="toggle toggle-sm toggle-primary"
          bind:checked={studio.print.pageColor}
          disabled={!keepsPageColor}
        />
        {i18n.m.filter.pageColour}
      </label>
      <label class="flex cursor-pointer items-center gap-2">
        <input
          type="checkbox"
          class="toggle toggle-sm toggle-primary"
          bind:checked={studio.print.template}
        />
        {i18n.m.colour.grid}
      </label>
      <label class="flex cursor-pointer items-center gap-2">
        <input
          type="checkbox"
          class="toggle toggle-sm toggle-primary"
          bind:checked={studio.print.pageNumbers}
        />
        {i18n.m.print.numbers}
      </label>
    </div>

    <div>
      <h3 class="panel-heading">{i18n.m.print.weight}</h3>
      <div class="flex items-center gap-2">
        <input
          type="range"
          class="range range-xs range-primary min-w-0 flex-1"
          min="0.5"
          max="3"
          step="0.05"
          bind:value={studio.print.inkScale}
          aria-label={i18n.m.print.weight}
        />
        <span class="shrink-0 text-right tabular-nums"
          >×{i18n.decimal(studio.print.inkScale, 2)}</span
        >
      </div>
    </div>
  </div>

  <div class="space-y-2 border-t border-[var(--line)] p-3">
    {#if busy}
      <progress class="progress progress-primary w-full" value={progress} max="1"></progress>
      <p class="muted">{stage()}</p>
    {/if}
    {#if problems.length}
      <details open={problems.length < 3}>
        <summary class="text-warning cursor-pointer">
          {i18n.m.messages.problems(problems.length)}
        </summary>
        <ul class="mt-1 max-h-32 [overflow-wrap:anywhere] list-disc overflow-y-auto pl-4">
          {#each problems as problem, index (index)}
            <li>{problem()}</li>
          {/each}
        </ul>
      </details>
    {/if}
    <div class="flex flex-wrap gap-2">
      <button
        class="btn btn-primary btn-sm flex-auto whitespace-nowrap px-2"
        onclick={() => run('save')}
        disabled={busy || pages.length === 0}
      >
        <Download size={16} />
        {i18n.m.print.save}
      </button>
      <button
        class="btn btn-sm flex-auto whitespace-nowrap px-2"
        title={i18n.m.print.open}
        onclick={() => run('open')}
        disabled={busy || pages.length === 0}
      >
        <Printer size={16} />
        {i18n.m.app.print}
      </button>
    </div>
  </div>
</ResizablePanel>
