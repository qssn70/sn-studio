<script lang="ts">
  import { i18n } from '../lib/i18n.svelte';
  import { FileUp, TriangleAlert, X } from '@lucide/svelte';
  import { studio } from '../lib/studio.svelte';
  import { KNOWN_APP_VERSION, type FormatMarker } from '../lib/format/formatVersion';
  import { noteFonts, recordings, summarise, type RecordingInfo } from '../lib/edit/inventory';
  import type { OpenNote } from '../lib/render/scene';
  import { safeFileName } from '../lib/export';
  import { userFonts } from '../lib/userFonts.svelte';

  const openFonts = $derived(noteFonts(studio.notes.map((open) => open.note)));
  const sortedFonts = $derived(
    [...userFonts.entries].sort((first, second) =>
      first.name.localeCompare(second.name, i18n.locale),
    ),
  );
  let fontInput: HTMLInputElement;
  let pendingFontTarget = $state<string | undefined>(undefined);

  function pickFontFiles(targetName?: string) {
    pendingFontTarget = targetName;
    fontInput.multiple = targetName === undefined;
    fontInput.click();
  }

  const summaries = $derived(
    studio.notes.map((open) => ({
      open,
      summary: summarise(open.note),
      recordings: recordings(open.note),
    })),
  );

  const MS_PER_SECOND = 1000;
  const SECONDS_PER_MINUTE = 60;

  /** Audio players play from object URLs of the files in the note; they are released here. */
  const audioUrls = new Map<string, string>();
  $effect(() => () => {
    for (const url of audioUrls.values()) URL.revokeObjectURL(url);
    audioUrls.clear();
  });

  function audioUrl(open: OpenNote, recording: RecordingInfo): string | null {
    if (!recording.path) return null;
    const key = `${open.key}/${recording.path}`;
    const existing = audioUrls.get(key);
    if (existing) return existing;
    const bytes = open.note.files.get(recording.path);
    if (!bytes) return null;
    const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: audioType(recording) }));
    audioUrls.set(key, url);
    return url;
  }

  function audioType(recording: RecordingInfo): string {
    const extension = recording.path?.split('.').pop()?.toLowerCase();
    if (extension === 'm4a' || extension === 'aac') return 'audio/mp4';
    if (extension === 'wav') return 'audio/wav';
    if (extension === 'ogg' || extension === 'opus') return 'audio/ogg';
    return 'audio/mpeg';
  }

  function downloadName(recording: RecordingInfo): string {
    const extension = recording.path?.split('.').pop() ?? 'mp3';
    return `${safeFileName(recording.title)}.${extension}`;
  }

  function duration(ms: number): string {
    const seconds = Math.floor(ms / MS_PER_SECOND); // as audio players show it
    const minutes = Math.floor(seconds / SECONDS_PER_MINUTE);
    return `${minutes}:${String(seconds % SECONDS_PER_MINUTE).padStart(2, '0')}`;
  }

  /** Object kinds are many numbers; only new ones are worth listing. */
  function markerValues(marker: FormatMarker): string {
    if (marker.values.length === 0) return i18n.m.info.absent;
    if (marker.id === 'wrapper' && marker.values.length === 1 && marker.values[0] === 'none')
      return i18n.m.info.unwrapped;
    if (marker.id === 'objectKind') {
      const known = marker.values.length - marker.unknownValues.length;
      return marker.unknownValues.length
        ? i18n.m.info.changed(known, marker.unknownValues)
        : i18n.m.info.known(known);
    }
    return marker.values.join(i18n.m.messages.listSeparator);
  }

  function date(ms: number): string {
    return new Date(ms).toLocaleString(i18n.locale, { dateStyle: 'medium', timeStyle: 'short' });
  }
</script>

<section class="space-y-4 [overflow-wrap:anywhere]">
  <div>
    <h3 class="panel-heading normal-case">{i18n.m.info.fonts}</h3>
    <p class="muted">
      {i18n.m.info.fontHint}
    </p>
    <input
      bind:this={fontInput}
      type="file"
      accept=".ttf,.otf"
      class="hidden"
      onchange={(event) => {
        const files = event.currentTarget.files;
        if (files?.length) void userFonts.addFiles(files, pendingFontTarget);
        pendingFontTarget = undefined;
        event.currentTarget.value = '';
      }}
    />

    {#if openFonts.length}
      <ul class="mt-2 space-y-1.5">
        {#each openFonts as font (font.key)}
          {@const loaded = userFonts.has(font.key)}
          <li class="flex items-center justify-between gap-2">
            <span class="min-w-0 truncate">{font.name}</span>
            {#if loaded}
              <span class="text-success shrink-0">{i18n.m.info.loaded}</span>
            {:else}
              <button class="btn btn-xs shrink-0" onclick={() => pickFontFiles(font.name)}>
                {i18n.m.info.load}
              </button>
            {/if}
          </li>
        {/each}
      </ul>
    {/if}

    {#if sortedFonts.length}
      <h4 class="mt-3 mb-1 font-semibold">{i18n.m.info.saved}</h4>
      <ul class="space-y-1">
        {#each sortedFonts as entry (entry.key)}
          <li class="flex items-center justify-between gap-2">
            <span class="min-w-0 truncate" title={entry.fileName}>
              {entry.name}
              {#if entry.fileName !== `${entry.name}.ttf`}
                <span class="muted">({entry.fileName})</span>
              {/if}
            </span>
            <button
              class="btn btn-ghost btn-xs btn-square shrink-0"
              title={i18n.m.info.remove(entry.name)}
              aria-label={i18n.m.info.remove(entry.name)}
              onclick={() => void userFonts.remove(entry.key)}
            >
              <X size={14} />
            </button>
          </li>
        {/each}
      </ul>
    {/if}

    <div class="mt-2 flex flex-wrap gap-2">
      <button class="btn btn-sm" onclick={() => pickFontFiles()}>
        <FileUp size={16} />
        {i18n.m.info.add}
      </button>
      {#if sortedFonts.length}
        <button class="btn btn-ghost btn-sm" onclick={() => void userFonts.clear()}>
          {i18n.m.write.removeAll}
        </button>
      {/if}
    </div>
  </div>

  {#each summaries as { open, summary, recordings: voice } (open.key)}
    {@const format = open.note.format}
    <div>
      <h3 class="panel-heading normal-case">{open.fileName}</h3>
      <dl class="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-x-4 gap-y-1">
        <dt class="muted">{i18n.m.pageList.pages}</dt>
        <dd class="tabular-nums">{summary.pages.toLocaleString(i18n.locale)}</dd>
        <dt class="muted">{i18n.m.info.strokes}</dt>
        <dd class="tabular-nums">
          {summary.strokes.toLocaleString(i18n.locale)} ({i18n.m.info.points(summary.points)})
        </dd>
        {#each summary.byKind as kind (kind.name)}
          <dt class="muted pl-3">{kind.name}</dt>
          <dd class="tabular-nums">{kind.count.toLocaleString(i18n.locale)}</dd>
        {/each}
        <dt class="muted">{i18n.m.info.shapes}</dt>
        <dd class="tabular-nums">{summary.shapes.toLocaleString(i18n.locale)}</dd>
        <dt class="muted">{i18n.m.filter.pictures}</dt>
        <dd class="tabular-nums">{summary.images.toLocaleString(i18n.locale)}</dd>
        {#each summary.items as item (item.kind)}
          <dt class="muted">{item.name}</dt>
          <dd class="tabular-nums">{item.count.toLocaleString(i18n.locale)}</dd>
        {/each}
        {#if voice.length}
          <dt class="muted">{i18n.m.info.recordings}</dt>
          <dd class="tabular-nums">{voice.length.toLocaleString(i18n.locale)}</dd>
        {/if}
        <dt class="muted">{i18n.m.info.erased}</dt>
        <dd class="tabular-nums">{summary.erased.toLocaleString(i18n.locale)}</dd>
        <dt class="muted">{i18n.m.info.removed}</dt>
        <dd class="tabular-nums">{studio.removedFor(open.key).size.toLocaleString(i18n.locale)}</dd>
        {#if summary.written}
          <dt class="muted">{i18n.m.info.first}</dt>
          <dd>{date(summary.written.first)}</dd>
          <dt class="muted">{i18n.m.info.last}</dt>
          <dd>{date(summary.written.last)}</dd>
        {/if}
      </dl>

      {#if voice.length}
        <h4 class="mt-4 mb-2 font-semibold">{i18n.m.info.recordings}</h4>
        <ul class="space-y-3">
          {#each voice as recording (recording.uuid)}
            {@const url = audioUrl(open, recording)}
            <li class="space-y-1">
              <div class="flex items-baseline gap-2">
                <span class="flex-1 font-medium">{recording.title}</span>
                {#if recording.durationMs !== null}
                  <span class="muted tabular-nums">{duration(recording.durationMs)}</span>
                {/if}
              </div>
              {#if url}
                <audio class="w-full" controls preload="metadata" src={url}></audio>
                <a class="link" href={url} download={downloadName(recording)}>
                  {i18n.m.info.audio}
                </a>
              {:else}
                <p class="muted">{i18n.m.info.noAudio}</p>
              {/if}
              {#if recording.transcript}
                <p class="muted">
                  <span class="font-medium">{i18n.m.info.transcript}</span>
                  {recording.transcript}
                </p>
              {/if}
            </li>
          {/each}
        </ul>
      {/if}

      <h4 class="mt-4 mb-2 font-semibold">{i18n.m.info.format}</h4>
      {#if format.changed.length === 0}
        <p class="muted">
          {i18n.m.info.matches(KNOWN_APP_VERSION)}
        </p>
      {:else}
        <p class="flex gap-2">
          <TriangleAlert size={16} class="shrink-0 text-warning" aria-hidden="true" />
          <span>
            {i18n.m.info.newer(
              KNOWN_APP_VERSION,
              format.changed.map((marker) => marker.label.toLowerCase()),
              format.canSave,
            )}
          </span>
        </p>
      {/if}
      <details class="mt-1">
        <summary class="muted cursor-pointer">{i18n.m.info.markers}</summary>
        <dl class="mt-1 grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-x-4 gap-y-0.5">
          {#each format.markers as marker (marker.id)}
            <dt class="muted" title={marker.source}>{marker.label}</dt>
            <dd class={marker.unknownValues.length ? 'font-semibold text-warning' : ''}>
              {markerValues(marker)}
            </dd>
          {/each}
        </dl>
      </details>
    </div>
  {/each}
</section>
