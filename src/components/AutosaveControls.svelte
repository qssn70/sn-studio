<script lang="ts">
  import { i18n } from '../lib/i18n.svelte';
  import { autosave, AUTOSAVE_INTERVALS_MINUTES } from '../lib/autosave.svelte';
  import { studio } from '../lib/studio.svelte';

  const { noteKeys }: { noteKeys: string[] } = $props();

  /** The notebook whose save dialog is open. */
  let starting = $state<string | null>(null);
  let startError = $state('');

  function clockTime(ms: number): string {
    return new Date(ms).toLocaleTimeString(i18n.locale, { hour: '2-digit', minute: '2-digit' });
  }

  async function toggle(noteKey: string, checkbox: HTMLInputElement) {
    startError = '';
    if (!checkbox.checked) {
      autosave.disable(noteKey);
      return;
    }
    starting = noteKey;
    try {
      await autosave.enable(noteKey);
    } catch (error) {
      startError = (error as Error).message;
    } finally {
      starting = null;
      // Closing the dialog leaves autosave off; the switch shows that again.
      checkbox.checked = noteKey in autosave.notes;
    }
  }
</script>

{#if !autosave.isAvailable}
  <p class="muted">
    {i18n.m.autosave.unavailable}
  </p>
{:else}
  <ul class="space-y-3">
    {#each noteKeys as noteKey (noteKey)}
      {@const open = studio.note(noteKey)}
      {@const entry = autosave.notes[noteKey]}
      {#if open}
        <li>
          <label class="flex cursor-pointer items-start gap-2">
            <input
              type="checkbox"
              class="toggle toggle-primary toggle-sm mt-0.5 shrink-0"
              checked={Boolean(entry)}
              disabled={!open.note.format.canSave || starting === noteKey}
              onchange={(event) => toggle(noteKey, event.currentTarget)}
            />
            <span class="min-w-0">
              {i18n.m.autosave.title} <span class="break-all font-medium">{open.fileName}</span>
              <span class="muted block">
                {#if !open.note.format.canSave}
                  {i18n.m.autosave.newer}
                {:else if !entry && autosave.writesFiles}
                  {i18n.m.autosave.off}
                {:else if !entry}
                  {i18n.m.autosave.browser}
                {:else if entry.isSaving}
                  {i18n.m.autosave.saving(entry.file?.name)}
                {:else if entry.error}
                  <span class="text-error"
                    >{i18n.m.autosave.failed(entry.error, entry.file?.name)}</span
                  >
                {:else if entry.savedAt !== null}
                  {i18n.m.autosave.saved(clockTime(entry.savedAt), entry.file?.name)}
                  {autosave.isBehind(noteKey)
                    ? i18n.m.autosave.pending(entry.intervalMinutes)
                    : i18n.m.autosave.current}
                {/if}
              </span>
            </span>
          </label>
          {#if entry}
            <div class="mt-2 flex flex-wrap items-center gap-2 pl-11">
              <select
                class="select select-sm w-auto"
                aria-label={i18n.m.autosave.frequency(open.fileName)}
                value={String(entry.intervalMinutes)}
                onchange={(event) =>
                  autosave.setInterval(noteKey, Number(event.currentTarget.value))}
              >
                {#each AUTOSAVE_INTERVALS_MINUTES as minutes (minutes)}
                  <option value={String(minutes)}>{i18n.m.autosave.interval(minutes)}</option>
                {/each}
              </select>
              <button
                class="btn btn-sm"
                disabled={entry.isSaving}
                onclick={() => autosave.save(noteKey)}
              >
                {i18n.m.autosave.now}
              </button>
            </div>
            {#if entry.problems.length}
              <details class="mt-1 pl-11">
                <summary class="cursor-pointer text-warning">
                  {i18n.m.autosave.problems(entry.problems.length)}
                </summary>
                <ul class="mt-1 list-disc pl-5">
                  {#each entry.problems as problem, index (index)}
                    <li>{problem()}</li>
                  {/each}
                </ul>
              </details>
            {/if}
          {/if}
        </li>
      {/if}
    {/each}
  </ul>
  {#if startError}<p class="mt-1 text-error">{i18n.m.errors.dialog(startError)}</p>{/if}
{/if}
