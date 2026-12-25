<script lang="ts">
  import { i18n } from '../lib/i18n.svelte';
  import { untrack } from 'svelte';
  import { Copy, FileUp, Palette, PenLine, Pencil, Save, Trash2, X } from '@lucide/svelte';
  import { menu, type MenuEntry } from '../lib/contextMenu.svelte';
  import { copyText } from './pageActions.svelte';
  import { studio } from '../lib/studio.svelte';
  import { ObjectKind } from '../lib/format/note';
  import {
    clampPenWidthMm,
    MAX_PEN_WIDTH_MM,
    MAX_SAVED_INK_COLOURS,
    MIN_PEN_WIDTH_MM,
    noteBrush,
    noteInkColours,
    parseInkColours,
    WRITING_PENS,
  } from '../lib/edit/drawing';
  import { argbToRgba, rgbHex, type Rgba } from '../lib/edit/color';
  import { pageColour, pagePainter, type Paint } from '../lib/render/scene';
  import { CSS_PIXELS_PER_PAGE_UNIT } from '../lib/render/view';
  import { chooseExportFormat } from './ExportPanel.svelte';
  import PenSample from './PenSample.svelte';
  import AutosaveControls from './AutosaveControls.svelte';

  const SWATCH_COUNT = 10;
  const RGB_MASK = 0xffffff;
  const OPAQUE = 0xff000000;
  const HEX_RADIX = 16;
  const WIDTH_STEP_MM = 0.05;
  /** The width slider is logarithmic: equal steps multiply the width by the same factor. */
  const SLIDER_STEPS = 200;
  /** Pen buttons show each pen at this scale, larger than life so thin pens are visible. */
  const BUTTON_SAMPLE_PIXELS_PER_UNIT = 0.9;
  const BUTTON_SAMPLE_HEIGHT = 26;
  const PREVIEW_HEIGHT = 64;
  const WHITE: Rgba = { r: 255, g: 255, b: 255, a: 1 };

  const current = $derived(studio.current);

  // A note opened (or another one shown) before any pen was chosen: write in its ink.
  $effect(() => {
    if (current) untrack(() => studio.adoptNoteInk());
  });
  const pen = $derived(studio.pen);
  const isHighlighter = $derived(pen.kind === ObjectKind.Highlighter);

  /** Ink is shown as it will look on this page, with its colour settings. */
  const paint = $derived<Paint>(
    current ? pagePainter(current.page, studio.settings) : (argb) => argbToRgba(argb as number),
  );
  const paper = $derived(current ? pageColour(current.page, studio.settings) : WHITE);
  const brushOf = (kind: number) =>
    current ? noteBrush(current.open.source, current.open.note, kind) : null;

  const previewBrush = $derived(brushOf(pen.kind));
  /**
   * The note's colours for this kind of pen, and the pen's own colour if neither they nor your
   * colours have it.
   */
  const noteSwatches = $derived.by(() => {
    const offered = current ? noteInkColours(current.open.note, isHighlighter, SWATCH_COUNT) : [];
    const isOffered = offered.includes(pen.rgb) || studio.inkColours.includes(pen.rgb);
    return isOffered ? offered : [pen.rgb, ...offered.slice(0, -1)];
  });

  let isEditingColours = $state(false);
  let colourMessage = $state<(() => string) | null>(null);
  let colourImport: HTMLInputElement;

  /** Add colours found in `source` to yours and say what happened. */
  function addFound(found: number[], source: string) {
    if (found.length === 0) {
      colourMessage = () => i18n.m.write.empty(source);
      return;
    }
    const newCount = found.filter((rgb) => !studio.inkColours.includes(rgb)).length;
    const addedCount = studio.addInkColours(found);
    if (newCount === 0) {
      colourMessage = () => i18n.m.write.already(found.length, source);
    } else if (addedCount < newCount) {
      colourMessage = () => i18n.m.write.limit(addedCount, newCount, source, MAX_SAVED_INK_COLOURS);
    } else {
      colourMessage = () => i18n.m.write.added(addedCount, source);
    }
  }

  async function importColours(file: File | undefined) {
    if (!file) return;
    try {
      addFound(parseInkColours(await file.text()), file.name);
    } catch (error) {
      colourMessage = () => i18n.m.write.failed(file.name, (error as Error).message);
    }
  }

  /** A theme's colours, without the one it gives pages: that is paper, not ink. */
  function addThemeColours(themeId: string) {
    const theme = studio.themes.find((candidate) => candidate.id === themeId);
    if (!theme) return;
    const inks = theme.colors.filter((colour) => colour.name !== theme.page);
    addFound(parseInkColours(inks.map((colour) => colour.hex).join('\n')), theme.name);
  }

  function swatchMenu(rgb: number): MenuEntry[] {
    const isYours = studio.inkColours.includes(rgb);
    return [
      {
        label: i18n.m.colour.write,
        icon: PenLine,
        action: () => {
          studio.choosePenColour(rgb);
          studio.tool = 'pen';
        },
      },
      {
        label: i18n.m.colour.copy(storedHex(rgb)),
        icon: Copy,
        action: () => void copyText(storedHex(rgb)),
      },
      'separator',
      isYours
        ? {
            label: i18n.m.write.remove,
            icon: Trash2,
            danger: true,
            action: () => studio.removeInkColour(rgb),
          }
        : {
            label: i18n.m.write.add,
            icon: Palette,
            action: () => studio.addInkColours([rgb]),
          },
    ];
  }

  /** A colour from the picker is added to yours and written with at once. */
  function pickColour(hex: string) {
    const rgb = parseInt(hex.slice(1), HEX_RADIX) & RGB_MASK;
    studio.addInkColours([rgb]);
    studio.choosePenColour(rgb);
    colourMessage = null;
  }

  function shownColour(rgb: number): string {
    const shown = paint((OPAQUE | rgb) >>> 0, 'ink');
    return rgbHex({ ...shown, a: 1 });
  }

  function storedHex(rgb: number): string {
    return rgbHex(argbToRgba((OPAQUE | rgb) >>> 0));
  }

  /** The colour settings can show ink in another colour than the one saved in the note. */
  const isRecoloured = $derived(shownColour(pen.rgb) !== storedHex(pen.rgb));

  const sliderValue = $derived(
    (Math.log(pen.widthMm / MIN_PEN_WIDTH_MM) / Math.log(MAX_PEN_WIDTH_MM / MIN_PEN_WIDTH_MM)) *
      SLIDER_STEPS,
  );

  function widthFromSlider(value: number): number {
    const width =
      MIN_PEN_WIDTH_MM * (MAX_PEN_WIDTH_MM / MIN_PEN_WIDTH_MM) ** (value / SLIDER_STEPS);
    return clampPenWidthMm(Math.round(width / WIDTH_STEP_MM) * WIDTH_STEP_MM || MIN_PEN_WIDTH_MM);
  }

  function saveNotebook() {
    chooseExportFormat('note');
    studio.workspace = 'edit';
    studio.sidePanelSection = 'export';
  }

  const drawnHere = $derived(current ? studio.drawnFor(current.ref.noteKey).size : 0);
</script>

{#snippet swatch(rgb: number, removes: boolean)}
  <button
    class={[
      'relative h-7 w-7 rounded-full border border-[var(--line)]',
      !removes && pen.rgb === rgb && 'ring-2 ring-primary ring-offset-2 ring-offset-base-200',
    ]}
    style:background-color={shownColour(rgb)}
    title={removes ? i18n.m.write.removeHex(storedHex(rgb)) : storedHex(rgb)}
    aria-label={removes
      ? i18n.m.write.removeColour(storedHex(rgb))
      : i18n.m.write.hex(storedHex(rgb))}
    aria-pressed={removes ? undefined : pen.rgb === rgb}
    onclick={() => (removes ? studio.removeInkColour(rgb) : studio.choosePenColour(rgb))}
    {@attach menu(() => swatchMenu(rgb))}
  >
    {#if removes}
      <span
        class="absolute -right-1.5 -top-1.5 flex h-3.5 w-3.5 items-center justify-center rounded-full border border-[var(--line)] bg-base-100"
      >
        <X size={10} />
      </span>
    {/if}
  </button>
{/snippet}

<section class="flex min-h-full flex-col gap-6 [overflow-wrap:anywhere]">
  {#if studio.tool !== 'pen'}
    <button class="btn btn-primary btn-sm" onclick={() => (studio.tool = 'pen')}>
      <PenLine size={16} />
      {i18n.m.write.pick}
    </button>
  {/if}
  {#if previewBrush}
    <figure>
      <div class="overflow-hidden rounded border border-[var(--line)]">
        <PenSample
          {pen}
          brush={previewBrush}
          {paint}
          {paper}
          pixelsPerUnit={CSS_PIXELS_PER_PAGE_UNIT}
          height={PREVIEW_HEIGHT}
        />
      </div>
      <figcaption class="muted mt-1">
        {i18n.m.write.caption(
          WRITING_PENS.find((candidate) => candidate.kind === pen.kind)?.label ?? i18n.m.write.pen,
          i18n.decimal(pen.widthMm, 2),
        )}
      </figcaption>
    </figure>
  {/if}

  <fieldset>
    <legend class="panel-heading">{i18n.m.write.pen}</legend>
    <div class="grid grid-cols-2 gap-1.5 @[27rem]:grid-cols-3">
      {#each WRITING_PENS as option, index (option.kind)}
        {@const brush = brushOf(option.kind)}
        <button
          class={[
            'flex flex-col gap-1 rounded-md border p-1.5 text-left transition-colors',
            pen.kind === option.kind
              ? 'border-primary bg-base-100'
              : 'border-[var(--line)] hover:bg-base-100/60',
          ]}
          aria-pressed={pen.kind === option.kind}
          title={`${option.label} (${index + 1})`}
          onclick={() => studio.choosePen(option.kind)}
        >
          {#if brush}
            <span class="block overflow-hidden rounded-sm">
              <PenSample
                pen={studio.penFor(option.kind)}
                {brush}
                {paint}
                {paper}
                pixelsPerUnit={BUTTON_SAMPLE_PIXELS_PER_UNIT}
                height={BUTTON_SAMPLE_HEIGHT}
              />
            </span>
          {/if}
          <span
            class={[
              'flex justify-between',
              i18n.locale === 'en'
                ? 'flex-col items-start @[18rem]:flex-row @[18rem]:items-center'
                : 'items-center',
            ]}
          >
            {option.label}
            <kbd class="kbd muted">{index + 1}</kbd>
          </span>
        </button>
      {/each}
    </div>
  </fieldset>

  <section aria-labelledby="pen-colour-heading">
    <div class="mb-1 flex items-center gap-1">
      <h3 id="pen-colour-heading" class="panel-heading mb-0 flex-1">
        {isHighlighter ? i18n.m.write.highlighter : i18n.m.write.ink}
      </h3>
      {#if studio.inkColours.length}
        <button
          class={['btn btn-xs btn-square', isEditingColours ? 'btn-primary' : 'btn-ghost']}
          title={isEditingColours ? i18n.m.write.done : i18n.m.write.edit}
          aria-label={i18n.m.write.edit}
          aria-pressed={isEditingColours}
          onclick={() => (isEditingColours = !isEditingColours)}
        >
          <Pencil size={14} />
        </button>
      {/if}
      <button
        class="btn btn-ghost btn-xs btn-square"
        title={i18n.m.write.importHint}
        aria-label={i18n.m.write.import}
        onclick={() => colourImport.click()}
      >
        <FileUp size={14} />
      </button>
      <input
        bind:this={colourImport}
        type="file"
        accept=".toml,.json,.txt,.css,.gpl,application/json,text/plain,text/css"
        class="hidden"
        onchange={(event) => {
          void importColours(event.currentTarget.files?.[0]);
          event.currentTarget.value = '';
        }}
      />
    </div>

    {#if noteSwatches.length}
      <p class="muted mb-2">{i18n.m.write.here}</p>
      <div
        class="flex flex-wrap items-center gap-2"
        role="group"
        aria-label={i18n.m.write.notebook}
      >
        {#each noteSwatches as rgb (rgb)}
          {@render swatch(rgb, false)}
        {/each}
      </div>
    {/if}

    <p class="muted mb-2 mt-4">{i18n.m.write.mine}</p>
    <div class="flex flex-wrap items-center gap-2" role="group" aria-label={i18n.m.write.yours}>
      {#each studio.inkColours as rgb (rgb)}
        {@render swatch(rgb, isEditingColours)}
      {/each}
      {#if !isEditingColours}
        <label
          class="relative flex h-7 w-7 cursor-pointer items-center justify-center rounded-full border border-dashed border-[var(--line)]"
          title={i18n.m.write.addColour}
        >
          +
          <input
            type="color"
            class="absolute inset-0 h-full w-full cursor-pointer opacity-0"
            aria-label={i18n.m.write.addColour}
            value={storedHex(pen.rgb)}
            onchange={(event) => pickColour(event.currentTarget.value)}
          />
        </label>
      {/if}
    </div>
    {#if isEditingColours}
      <div class="mt-3 flex gap-2">
        <button
          class="btn btn-sm"
          onclick={() => {
            studio.clearInkColours();
            isEditingColours = false;
          }}
        >
          {i18n.m.write.removeAll}
        </button>
        <button class="btn btn-primary btn-sm" onclick={() => (isEditingColours = false)}>
          {i18n.m.write.finish}
        </button>
      </div>
    {:else}
      <select
        class="select select-sm mt-3 w-full"
        aria-label={i18n.m.write.theme}
        value=""
        onchange={(event) => {
          addThemeColours(event.currentTarget.value);
          event.currentTarget.value = '';
        }}
      >
        <option value="" disabled>{i18n.m.write.themeOption}</option>
        {#each studio.themes as theme (theme.id)}
          <option value={theme.id}>{theme.name}</option>
        {/each}
      </select>
    {/if}
    {#if colourMessage}<p class="muted mt-2" role="status">{colourMessage()}</p>{/if}
    {#if isRecoloured}
      <p class="muted mt-2">
        {i18n.m.write.shown(shownColour(pen.rgb), storedHex(pen.rgb))}
      </p>
    {/if}
  </section>

  <fieldset>
    <legend class="panel-heading">{i18n.m.write.width}</legend>
    <div class="flex items-center gap-3">
      <input
        type="range"
        class="range range-primary range-xs min-w-0 flex-1"
        min="0"
        max={SLIDER_STEPS}
        step="1"
        value={sliderValue}
        aria-label={i18n.m.write.penWidth}
        oninput={(event) =>
          studio.choosePenWidth(widthFromSlider(event.currentTarget.valueAsNumber))}
      />
      <label class="flex items-center gap-1.5">
        <input
          type="number"
          class="input input-sm w-24 tabular-nums"
          min={MIN_PEN_WIDTH_MM}
          max={MAX_PEN_WIDTH_MM}
          step={WIDTH_STEP_MM}
          value={pen.widthMm}
          aria-label={i18n.m.write.mm}
          oninput={(event) => {
            if (!/\.\d{3,}/.test(event.currentTarget.value)) return;
            studio.choosePenWidth(event.currentTarget.valueAsNumber);
            event.currentTarget.value = String(studio.pen.widthMm);
          }}
          onchange={(event) => {
            studio.choosePenWidth(event.currentTarget.valueAsNumber);
            event.currentTarget.value = String(studio.pen.widthMm);
          }}
        />
        mm
      </label>
    </div>
    <p class="muted mt-2.5">
      {i18n.m.write.shortcut} <kbd class="kbd">[</kbd>
      {i18n.m.write.and} <kbd class="kbd">]</kbd>
    </p>
  </fieldset>

  <label class="flex cursor-pointer items-start gap-2">
    <input
      type="checkbox"
      class="toggle toggle-primary toggle-sm mt-0.5"
      checked={studio.fingerWrites}
      onchange={(event) => studio.setFingerWrites(event.currentTarget.checked)}
    />
    <span>
      {i18n.m.write.finger}
      <span class="muted block">{i18n.m.write.hint}</span>
    </span>
  </label>

  <section class="mt-auto space-y-3 border-t border-[var(--line)] pt-4">
    <p class="muted">
      {#if drawnHere}
        {i18n.m.write.drawn(drawnHere)}
      {:else}
        {i18n.m.write.saved}
      {/if}
    </p>
    {#if current}
      <AutosaveControls noteKeys={[current.ref.noteKey]} />
    {/if}
    <button class="btn btn-sm w-full" onclick={saveNotebook}>
      <Save size={16} />
      {i18n.m.app.saveMenu}
    </button>
  </section>
</section>
