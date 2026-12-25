<script lang="ts">
  import { i18n } from '../lib/i18n.svelte';
  import { Bookmark, FileDown, FileUp, Trash2 } from '@lucide/svelte';
  import { studio } from '../lib/studio.svelte';
  import { download } from '../lib/export';
  import { APP_SLUG } from '../lib/brand';

  let name = $state('');
  let importInput: HTMLInputElement;

  const names = $derived(
    Object.keys(studio.presets).sort((a, b) => a.localeCompare(b, i18n.locale)),
  );

  function save(event: SubmitEvent) {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) return;
    studio.savePreset(trimmed);
    name = '';
  }

  function exportPresets() {
    const json = JSON.stringify($state.snapshot(studio.presets), null, 2);
    download(new Blob([json], { type: 'application/json' }), `${APP_SLUG}-presets.json`);
  }

  async function importPresets(file: File | undefined) {
    if (!file) return;
    let text: string;
    try {
      text = await file.text();
    } catch (error) {
      studio.report('error', () => i18n.m.presets.failed(file.name, (error as Error).message));
      return;
    }
    try {
      studio.importPresets(text);
      studio.report('info', () => i18n.m.presets.imported(file.name));
    } catch {
      studio.report('error', () => i18n.m.presets.invalid(file.name));
    }
  }
</script>

<div class="dropdown dropdown-end">
  <button class="btn btn-sm" tabindex="0">
    <Bookmark size={18} />
    {i18n.m.presets.title}
  </button>
  <div
    class="dropdown-content z-30 mt-1 w-72 rounded-box border border-[var(--line)] bg-base-100 p-3 shadow-lg"
  >
    <p class="muted mb-2">
      {i18n.m.presets.hint}
    </p>
    {#if names.length}
      <ul class="mb-3 space-y-1">
        {#each names as preset (preset)}
          <li class="flex items-center gap-1">
            <button
              class="btn btn-ghost btn-sm flex-1 justify-start truncate"
              onclick={() => studio.applyPreset(preset)}
            >
              {preset}
            </button>
            <button
              class="btn btn-ghost btn-xs btn-square"
              aria-label={i18n.m.presets.remove(preset)}
              onclick={() => studio.deletePreset(preset)}
            >
              <Trash2 size={14} />
            </button>
          </li>
        {/each}
      </ul>
    {:else}
      <p class="muted mb-3">{i18n.m.presets.empty}</p>
    {/if}
    <form class="join mb-2 w-full" onsubmit={save}>
      <input
        class="input input-sm join-item flex-1"
        placeholder={i18n.m.presets.name}
        bind:value={name}
      />
      <button class="btn btn-sm btn-primary join-item" disabled={!name.trim()}
        >{i18n.m.presets.save}</button
      >
    </form>
    <div class="flex gap-1">
      <button class="btn btn-ghost btn-xs" onclick={exportPresets} disabled={!names.length}>
        <FileDown size={14} />
        {i18n.m.app.export}
      </button>
      <button class="btn btn-ghost btn-xs" onclick={() => importInput.click()}>
        <FileUp size={14} />
        {i18n.m.presets.import}
      </button>
      <input
        bind:this={importInput}
        type="file"
        accept=".json,application/json"
        class="hidden"
        onchange={(event) => {
          void importPresets(event.currentTarget.files?.[0]);
          event.currentTarget.value = '';
        }}
      />
    </div>
  </div>
</div>
