<script lang="ts" module>
  import type { PrintMode } from '../lib/edit/color';
  import type { ExportFormat } from '../lib/export';

  /** Page formats draw the chosen pages; `note` writes whole notebooks back as `.note` files. */
  type PanelFormat = ExportFormat | 'note';

  // Kept at module level so the choices survive switching panel sections.
  const choices = $state({
    format: 'pdf' as PanelFormat,
    colorMode: 'colour' as PrintMode,
    dpi: 300,
    svgLayers: true,
    deleteHidden: false,
  });

  /** Open the panel on a format, as the write panel's "Save notebook" does. */
  export function chooseExportFormat(format: PanelFormat): void {
    choices.format = format;
  }

  /** Make sure a page format is chosen, for "Export these pages". */
  export function choosePageFormat(): void {
    if (choices.format === 'note') choices.format = 'pdf';
  }
</script>

<script lang="ts">
  import { i18n } from '../lib/i18n.svelte';
  import { Download, FolderDown, TriangleAlert } from '@lucide/svelte';
  import { studio } from '../lib/studio.svelte';
  import {
    exportFileKind,
    exportNoteFiles,
    exportPages,
    type ExportPage,
    type ExportResult,
  } from '../lib/export';
  import {
    askWhereToSaveHint,
    canChooseSaveLocation,
    chooseSaveLocation,
    download,
    writeToFile,
  } from '../lib/saveFile';
  import { planNoteEdits } from '../lib/edit/noteEdits';
  import { formatPageRange, PageRangeError, parsePageRange } from '../lib/pageRange';
  import { APP_SLUG } from '../lib/brand';
  import { KNOWN_APP_VERSION } from '../lib/format/formatVersion';
  import AutosaveControls from './AutosaveControls.svelte';

  const FORMATS: { format: PanelFormat; label: string; description: string }[] = $derived([
    {
      format: 'pdf',
      label: 'PDF',
      description: i18n.m.export.pdf,
    },
    {
      format: 'png',
      label: 'PNG',
      description: i18n.m.export.png,
    },
    { format: 'svg', label: 'SVG', description: i18n.m.export.svg },
    { format: 'json', label: 'JSON', description: i18n.m.export.json },
    {
      format: 'note',
      label: '.note',
      description: i18n.m.export.note,
    },
  ]);
  const COLOR_MODES: { mode: PrintMode; label: string; title: string }[] = $derived([
    { mode: 'colour', label: i18n.m.print.colour, title: i18n.m.print.asEdited },
    { mode: 'greyscale', label: i18n.m.print.grey, title: i18n.m.print.greyscale },
    { mode: 'print', label: i18n.m.app.print, title: i18n.m.export.printHint },
    { mode: 'black', label: i18n.m.print.black, title: i18n.m.print.blackHint },
  ]);
  const DPI_CHOICES = [150, 300, 600];
  const MIN_DPI = 36;
  const MAX_DPI = 1200;

  let baseName = $state(studio.notes[0]?.fileName.replace(/\.note$/i, '') ?? APP_SLUG);
  let rangeText = $state('');
  let rangeError = $state<(() => string) | null>(null);
  let busy = $state(false);
  let progress = $state(0);
  let stage = $state<() => string>(() => '');
  let problems = $state<(() => string)[]>([]);
  let finished = $state<(() => string) | null>(null);

  const selectedPositions = $derived(
    studio.pages.flatMap((ref, position) => (ref.included ? [position] : [])),
  );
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
  const description = $derived(FORMATS.find((option) => option.format === choices.format)!);
  const writesNotes = $derived(choices.format === 'note');
  /** Notebooks from a StarNote version whose format the writer has not been checked against. */
  const unsupportedNotes = $derived(studio.notes.filter((open) => !open.note.format.canSave));

  // What a .note export would write, previewed as the editor changes.
  const notePreview = $derived.by(() => {
    if (!writesNotes) return null;
    const settings = studio.settings;
    const total = (deleteHidden: boolean) =>
      studio.notes
        .map(
          (open) =>
            planNoteEdits(
              open.note,
              settings,
              studio.removedFor(open.key),
              { deleteHidden },
              studio.drawnFor(open.key),
            ).summary,
        )
        .reduce(
          (sum, summary) => ({
            added: sum.added + summary.added,
            deleted: sum.deleted + summary.deleted,
            recoloured: sum.recoloured + summary.recoloured,
            pagesRecoloured: sum.pagesRecoloured + summary.pagesRecoloured,
            objectsNotRecoloured: sum.objectsNotRecoloured + summary.objectsNotRecoloured,
          }),
          { added: 0, deleted: 0, recoloured: 0, pagesRecoloured: 0, objectsNotRecoloured: 0 },
        );
    const withoutHidden = total(false);
    const withHidden = total(true);
    return {
      chosen: choices.deleteHidden ? withHidden : withoutHidden,
      hiddenByFilters: withHidden.deleted - withoutHidden.deleted,
    };
  });

  /** Editor changes that are views of the notebook and are not written into it. */
  const notSaved = $derived.by(() => {
    const settings = studio.settings;
    // Deleted pages leave gaps; only pages out of their notebook order count as reordered.
    const reordered = studio.notes.some((open) => {
      const order = studio.pages
        .filter((ref) => ref.noteKey === open.key)
        .map((ref) => ref.pageIndex);
      return order.some((pageIndex, position) => position > 0 && pageIndex < order[position - 1]);
    });
    return [
      settings.template.mode !== 'original' && i18n.m.export.template,
      !settings.show.template && i18n.m.export.hiddenTemplate,
      !settings.show.pageColor && i18n.m.export.hiddenColour,
      !settings.show.pdf &&
        studio.notes.some((open) => open.note.pages.some((page) => page.pdf !== null)) &&
        i18n.m.export.hiddenPdf,
      settings.widthScale !== 1 && i18n.m.export.width,
      settings.crop.enabled && i18n.m.export.crop,
      reordered && i18n.m.export.order,
    ].filter((item): item is string => typeof item === 'string');
  });

  /** Pages deleted from the page list; the notebook keeps them. */
  const deletedPages = $derived(
    studio.notes.reduce((sum, open) => sum + studio.deletedPageCount(open.key), 0),
  );

  // Show the selection as range text whenever it changes (from here or the page list).
  $effect(() => {
    rangeText = formatPageRange(selectedPositions);
    rangeError = null;
  });

  function selectPositions(positions: Iterable<number>) {
    const wanted = new Set(positions);
    studio.pages.forEach((ref, position) => (ref.included = wanted.has(position)));
  }

  function applyRange() {
    try {
      selectPositions(parsePageRange(rangeText, studio.pages.length));
    } catch (error) {
      if (!(error instanceof PageRangeError)) throw error;
      rangeError = () =>
        error.code === 'invalid'
          ? i18n.m.pageRange.invalid(error.part ?? '')
          : error.code === 'outOfRange'
            ? i18n.m.pageRange.outOfRange(error.part ?? '', error.pageCount ?? studio.pages.length)
            : i18n.m.pageRange.empty;
    }
  }

  /** Writing is synchronous; a short pause first lets the progress bar appear. */
  async function saveNotes(settings: typeof studio.settings): Promise<ExportResult> {
    stage = () => i18n.m.export.writing;
    await new Promise((resolve) => setTimeout(resolve));
    return exportNoteFiles(
      studio.notes.map((open) => ({
        open,
        removed: studio.removedFor(open.key),
        drawn: studio.drawnFor(open.key),
      })),
      settings,
      { baseName, deleteHidden: choices.deleteHidden },
    );
  }

  function exportSelectedPages(settings: typeof studio.settings, format: ExportFormat) {
    return exportPages(
      studio.geometry,
      pages,
      { ...settings, color: { ...settings.color, printMode: choices.colorMode } },
      {
        format,
        dpi: Math.min(Math.max(choices.dpi, MIN_DPI), MAX_DPI),
        svgLayers: choices.svgLayers,
        baseName,
      },
      (fraction, text) => {
        progress = fraction;
        stage = text;
      },
    );
  }

  const canSaveAs = canChooseSaveLocation();
  /** Files the export makes: pages, or whole notebooks for .note. */
  const fileCount = $derived(writesNotes ? studio.notes.length : pages.length);
  const outputKind = $derived(exportFileKind(choices.format, fileCount));
  const canRun = $derived(
    !busy &&
      (writesNotes ? studio.notes.length > 0 && unsupportedNotes.length === 0 : pages.length > 0),
  );

  /**
   * Export, then download the file or, with `saveAs`, write it where the save dialog said. The
   * dialog comes first: browsers show it only straight after a click, not once the export is done.
   * Browsers without a save dialog for pages (Firefox, Safari) download in both cases.
   */
  async function run(saveAs: boolean) {
    const format = choices.format;
    const kind = exportFileKind(format, fileCount);
    let target: FileSystemFileHandle | null = null;
    if (saveAs && canSaveAs) {
      try {
        target = await chooseSaveLocation(`${baseName}.${kind.extension}`, kind);
      } catch (error) {
        problems = [() => i18n.m.errors.dialog((error as Error).message)];
        return;
      }
      if (!target) return;
    }
    busy = true;
    problems = [];
    finished = null;
    progress = 0;
    const settings = $state.snapshot(studio.settings);
    // The edits the notebooks hold when they are written, kept before any new stroke arrives.
    const savedRevisions = studio.notes.map((open): [string, number] => [
      open.key,
      studio.revisions[open.key] ?? 0,
    ]);
    try {
      const result =
        format === 'note' ? await saveNotes(settings) : await exportSelectedPages(settings, format);
      problems = result.problems;
      const megabytes = result.blob.size / 1e6;
      const size = () => `${i18n.decimal(megabytes, 1)} MB`;
      if (target) {
        const name = target.name;
        stage = () => i18n.m.export.saving(name);
        await writeToFile(target, result.blob);
        finished = () => i18n.m.export.saved(name, size());
      } else {
        download(result.blob, result.fileName);
        const name = result.fileName;
        finished = () => i18n.m.export.downloaded(name, size());
      }
      if (format === 'note') {
        for (const [noteKey, revision] of savedRevisions) studio.markSaved(noteKey, revision);
      }
    } catch (error) {
      problems = [() => i18n.m.export.failed((error as Error).message, target?.name)];
    } finally {
      busy = false;
    }
  }
</script>

<section class="flex min-h-full flex-col gap-5 [overflow-wrap:anywhere]">
  <fieldset disabled={busy}>
    <legend class="panel-heading">{i18n.m.export.format}</legend>
    <div class="join flex flex-wrap" role="radiogroup" aria-label={i18n.m.export.format}>
      {#each FORMATS as option (option.format)}
        <input
          type="radio"
          class="btn btn-sm join-item flex-auto whitespace-nowrap px-0.5"
          name="export-format"
          aria-label={option.label}
          value={option.format}
          bind:group={choices.format}
        />
      {/each}
    </div>
    <p class="muted mt-1.5">{description.description}</p>
  </fieldset>

  {#if writesNotes && notePreview}
    <fieldset disabled={busy}>
      <legend class="panel-heading">{i18n.m.export.changes}</legend>
      {#if unsupportedNotes.length}
        <p class="mb-3 flex gap-2">
          <TriangleAlert size={16} class="shrink-0 text-warning" aria-hidden="true" />
          <span>
            {i18n.m.export.unsupported(
              unsupportedNotes.map((open) => open.fileName),
              KNOWN_APP_VERSION,
            )}
          </span>
        </p>
      {/if}
      {#if notePreview.chosen.added + notePreview.chosen.deleted + notePreview.chosen.recoloured + notePreview.chosen.pagesRecoloured === 0}
        <p class="muted">
          {i18n.m.export.empty}
        </p>
      {:else}
        <ul class="list-disc space-y-0.5 pl-5">
          {#if notePreview.chosen.added}
            <li>{i18n.m.export.added(notePreview.chosen.added)}</li>
          {/if}
          {#if notePreview.chosen.deleted}
            <li>{i18n.m.export.deleted(notePreview.chosen.deleted)}</li>
          {/if}
          {#if notePreview.chosen.recoloured}
            <li>{i18n.m.export.recoloured(notePreview.chosen.recoloured)}</li>
          {/if}
          {#if notePreview.chosen.pagesRecoloured}
            <li>
              {i18n.m.export.pagesRecoloured(notePreview.chosen.pagesRecoloured)}
            </li>
          {/if}
        </ul>
      {/if}
      {#if notePreview.hiddenByFilters}
        <label class="mt-3 flex cursor-pointer items-start gap-2">
          <input
            type="checkbox"
            class="checkbox checkbox-primary checkbox-sm mt-0.5"
            bind:checked={choices.deleteHidden}
          />
          <span>
            {i18n.m.export.removeHidden(notePreview.hiddenByFilters)}
          </span>
        </label>
      {/if}
      {#if notePreview.chosen.objectsNotRecoloured}
        <p class="muted mt-3">
          {i18n.m.export.unchanged(notePreview.chosen.objectsNotRecoloured)}
        </p>
      {/if}
      {#if notSaved.length}
        <p class="muted mt-3">
          {i18n.m.export.notSaved(notSaved)}
        </p>
      {/if}
      {#if deletedPages}
        <p class="muted mt-3">
          {i18n.m.export.deletedPages(deletedPages)}
        </p>
      {/if}
      <p class="mt-3 flex gap-2">
        <TriangleAlert size={16} class="shrink-0 text-warning" aria-hidden="true" />
        <span>
          {i18n.m.export.backup}
        </span>
      </p>
    </fieldset>
  {/if}

  {#if writesNotes && studio.notes.length}
    <fieldset>
      <legend class="panel-heading">{i18n.m.autosave.title}</legend>
      <AutosaveControls noteKeys={studio.notes.map((open) => open.key)} />
    </fieldset>
  {/if}

  {#if !writesNotes}
    <fieldset disabled={busy}>
      <legend class="panel-heading">
        {i18n.m.pageList.pages}
        <span class="font-normal normal-case"
          >· {i18n.m.export.count(pages.length, studio.pages.length)}</span
        >
      </legend>
      <div class="mb-2 flex gap-1">
        <button class="btn btn-xs" onclick={() => selectPositions(studio.pages.keys())}
          >{i18n.m.pageList.all}</button
        >
        <button class="btn btn-xs" onclick={() => selectPositions([])}
          >{i18n.m.pageList.none}</button
        >
        <button class="btn btn-xs" onclick={() => selectPositions([studio.currentPage])}>
          {i18n.m.export.current}
        </button>
      </div>
      <input
        class={['input input-sm w-full', rangeError && 'input-error']}
        placeholder={i18n.m.export.example}
        aria-label={i18n.m.export.range}
        aria-invalid={rangeError !== null}
        bind:value={rangeText}
        onkeydown={(event) => event.key === 'Enter' && applyRange()}
        onblur={applyRange}
      />
      {#if rangeError}<p class="mt-1 text-error">{rangeError()}</p>{/if}
      <div class="mt-2 flex flex-wrap gap-1">
        {#each studio.pages as ref, position (`${ref.noteKey}/${ref.pageIndex}`)}
          <button
            class={[
              'btn btn-xs min-w-8 tabular-nums',
              ref.included ? 'btn-primary' : 'btn-ghost border-[var(--line)]',
              position === studio.currentPage && 'ring-1 ring-secondary',
            ]}
            title={studio.pageLabel(ref)}
            aria-label={i18n.m.export.page(studio.pageLabel(ref))}
            aria-pressed={ref.included}
            onclick={() => (ref.included = !ref.included)}
          >
            {position + 1}
          </button>
        {/each}
      </div>
    </fieldset>
  {/if}

  {#if choices.format !== 'json' && !writesNotes}
    <fieldset disabled={busy}>
      <legend class="panel-heading">{i18n.m.panels.colour}</legend>
      <div class="join flex" role="radiogroup" aria-label={i18n.m.panels.colour}>
        {#each COLOR_MODES as option (option.mode)}
          <input
            type="radio"
            class="btn btn-sm join-item flex-auto whitespace-nowrap px-0.5"
            name="export-colours"
            aria-label={option.label}
            title={option.title}
            value={option.mode}
            bind:group={choices.colorMode}
          />
        {/each}
      </div>
    </fieldset>
  {/if}

  {#if choices.format === 'png'}
    <fieldset disabled={busy}>
      <legend class="panel-heading">{i18n.m.export.resolution}</legend>
      <div class="flex items-center gap-2">
        <select
          class="select select-sm min-w-0 flex-1"
          aria-label={i18n.m.export.preset}
          value={DPI_CHOICES.includes(choices.dpi) ? String(choices.dpi) : 'custom'}
          onchange={(event) => {
            const value = event.currentTarget.value;
            if (value !== 'custom') choices.dpi = Number(value);
          }}
        >
          {#each DPI_CHOICES as choice (choice)}
            <option value={String(choice)}>{choice} dpi</option>
          {/each}
          <option value="custom">{i18n.m.export.other}</option>
        </select>
        <input
          type="number"
          class="input input-sm w-24"
          aria-label={i18n.m.export.dpi}
          min={MIN_DPI}
          max={MAX_DPI}
          step="1"
          bind:value={choices.dpi}
        />
        dpi
      </div>
    </fieldset>
  {/if}

  {#if choices.format === 'svg'}
    <label class="flex cursor-pointer items-center gap-2" title={i18n.m.export.layersHint}>
      <input
        type="checkbox"
        class="toggle toggle-primary toggle-sm"
        bind:checked={choices.svgLayers}
        disabled={busy}
      />
      {i18n.m.export.layers}
    </label>
  {/if}

  <label class="block">
    <span class="panel-heading block">{i18n.m.export.name}</span>
    <input class="input input-sm w-full" bind:value={baseName} disabled={busy} />
  </label>

  <div class="mt-auto space-y-2">
    {#if busy}
      <progress class="progress progress-primary w-full" value={progress} max="1"></progress>
      <p class="muted">{stage()}</p>
    {/if}
    {#if finished}<p class="text-success">{finished()}</p>{/if}
    {#if problems.length}
      <details class="" open={problems.length < 4}>
        <summary class="cursor-pointer text-warning">
          {i18n.m.messages.problems(problems.length)}
        </summary>
        <ul class="mt-1 max-h-40 list-disc overflow-y-auto pl-5">
          {#each problems as problem, index (index)}
            <li>{problem()}</li>
          {/each}
        </ul>
      </details>
    {/if}
    <div class="flex flex-wrap gap-1.5">
      <button
        class="btn btn-primary h-auto min-h-10 flex-auto whitespace-normal"
        onclick={() => run(false)}
        disabled={!canRun}
      >
        <Download size={18} />
        <span>
          {#if writesNotes}
            {i18n.m.export.notebooks(studio.notes.length)}
          {:else}
            {i18n.m.export.pages(pages.length)}
          {/if}
        </span>
      </button>
      <button
        class="btn flex-auto"
        onclick={() => run(true)}
        disabled={!canRun}
        title={canSaveAs ? i18n.m.export.choose : i18n.m.export.fallback}
      >
        <FolderDown size={18} />
        {i18n.m.export.saveAs}
      </button>
    </div>
    <p class="muted">
      {i18n.m.export.makes(outputKind.description, outputKind.extension)}
      {#if canSaveAs}
        {i18n.m.export.hint}
      {:else}
        {i18n.m.export.noPicker}
        {askWhereToSaveHint()}
      {/if}
    </p>
  </div>
</section>
