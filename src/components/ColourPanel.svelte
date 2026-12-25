<script lang="ts">
  import { i18n } from '../lib/i18n.svelte';
  import {
    Contrast,
    Copy,
    FileUp,
    Palette,
    PenLine,
    Pencil,
    Plus,
    RotateCcw,
  } from '@lucide/svelte';
  import { studio } from '../lib/studio.svelte';
  import { invertLightness, rgbHex, type ColorRole } from '../lib/edit/color';
  import { palette, type PaletteEntry } from '../lib/edit/inventory';
  import {
    BUILT_IN_THEMES,
    isDarkTheme,
    matchTheme,
    newThemeTemplate,
    themeToToml,
    type InvertMode,
    type Theme,
  } from '../lib/edit/themes';
  import ThemeEditor from './ThemeEditor.svelte';
  import { menu, type MenuEntry } from '../lib/contextMenu.svelte';
  import { copyText } from './pageActions.svelte';

  const ROLE_NAMES: Record<ColorRole, string> = $derived({
    page: i18n.m.panels.page,
    grid: i18n.m.colour.grid,
    ink: i18n.m.colour.ink,
    fill: i18n.m.colour.fill,
  });

  let themeId = $state(studio.themes[0].id);
  let invert = $state<InvertMode>('auto');
  const INVERT_MODES: { id: InvertMode; label: string; title: string }[] = $derived([
    {
      id: 'auto',
      label: i18n.m.colour.auto,
      title: i18n.m.colour.autoHint,
    },
    { id: 'swap', label: i18n.m.colour.swap, title: i18n.m.colour.swapHint },
    { id: 'keep', label: i18n.m.colour.keep, title: i18n.m.colour.keepHint },
  ]);
  /** The palette entry whose replacement is being picked. */
  let editing = $state<string | null>(null);
  /** Text and theme for the open theme editor. */
  let editor = $state<{ text: string; theme: Theme | null } | null>(null);
  let importInput: HTMLInputElement;

  const builtInSorted = [...BUILT_IN_THEMES].sort((first, second) =>
    first.name.localeCompare(second.name),
  );
  const BUILT_IN_GROUPS = $derived([
    {
      label: i18n.m.colour.light,
      themes: builtInSorted.filter((option) => isDarkTheme(option) === false),
    },
    {
      label: i18n.m.colour.dark,
      themes: builtInSorted.filter((option) => isDarkTheme(option) === true),
    },
  ]);

  const theme = $derived(
    studio.themes.find((candidate) => candidate.id === themeId) ?? studio.themes[0],
  );
  const entries = $derived(palette(studio.notes.map((open) => open.note)));
  const roles = $derived(
    (['page', 'grid', 'ink', 'fill'] as ColorRole[])
      .map((role) => ({ role, entries: entries.filter((entry) => entry.role === role) }))
      .filter((group) => group.entries.length > 0),
  );
  const remapCount = $derived(Object.keys(studio.settings.color.remap).length);

  function currentHex(entry: PaletteEntry): string {
    return studio.settings.color.remap[entry.key] ?? rgbHex(entry.color);
  }

  function setColour(entry: PaletteEntry, hex: string) {
    const normalised = hex.toLowerCase();
    if (normalised === rgbHex(entry.color)) delete studio.settings.color.remap[entry.key];
    else studio.settings.color.remap[entry.key] = normalised;
  }

  function entryRgb(entry: PaletteEntry): number {
    return (entry.color.r << 16) | (entry.color.g << 8) | entry.color.b;
  }

  function entryMenu(entry: PaletteEntry): MenuEntry[] {
    const isChanged = entry.key in studio.settings.color.remap;
    const isInk = entry.role === 'ink';
    return [
      { label: i18n.m.colour.change, icon: Pencil, action: () => (editing = entry.key) },
      {
        label: i18n.m.colour.restore,
        icon: RotateCcw,
        disabled: !isChanged,
        action: () => delete studio.settings.color.remap[entry.key],
      },
      {
        label: i18n.m.colour.invert,
        icon: Contrast,
        action: () => setColour(entry, rgbHex(invertLightness(entry.color))),
      },
      {
        label: i18n.m.colour.copy(currentHex(entry)),
        icon: Copy,
        action: () => void copyText(currentHex(entry)),
      },
      ...(isInk
        ? ([
            'separator',
            {
              label: i18n.m.colour.write,
              icon: PenLine,
              action: () => {
                studio.choosePenColour(entryRgb(entry));
                studio.tool = 'pen';
              },
            },
            {
              label: i18n.m.colour.add,
              icon: Palette,
              disabled: studio.inkColours.includes(entryRgb(entry)),
              action: () => studio.addInkColours([entryRgb(entry)]),
            },
          ] satisfies MenuEntry[])
        : []),
    ];
  }

  function applyTheme() {
    studio.settings.color.remap = matchTheme(entries, theme, studio.themes, { invert });
  }

  function invertAll() {
    for (const entry of entries) setColour(entry, rgbHex(invertLightness(entry.color)));
  }

  function editTheme() {
    if (theme.builtIn) {
      const copy = { ...theme, name: i18n.m.colour.copyName(theme.name) };
      editor = { text: themeToToml(copy), theme: null };
    } else {
      editor = { text: themeToToml(theme), theme };
    }
  }

  async function importTheme(file: File | undefined) {
    if (!file) return;
    editor = { text: await file.text(), theme: null };
  }
</script>

<section class="space-y-5">
  <div class="space-y-2">
    <div class="flex flex-wrap justify-end gap-1">
      <select
        class="select select-sm min-w-0 flex-auto basis-full @[20rem]:basis-44"
        bind:value={themeId}
        title={theme.name}
        aria-label={i18n.m.colour.theme}
      >
        {#each BUILT_IN_GROUPS as group (group.label)}
          <optgroup label={group.label}>
            {#each group.themes as option (option.id)}
              <option value={option.id}>{option.name}</option>
            {/each}
          </optgroup>
        {/each}
        {#if studio.customThemes.length}
          <optgroup label={i18n.m.colour.yours}>
            {#each studio.customThemes as option (option.id)}
              <option value={option.id}>{option.name}</option>
            {/each}
          </optgroup>
        {/if}
      </select>
      <button
        class="btn btn-ghost btn-sm btn-square"
        title={theme.builtIn ? i18n.m.colour.copyEdit : i18n.m.colour.edit}
        aria-label={theme.builtIn ? i18n.m.colour.copyTheme : i18n.m.colour.edit}
        onclick={editTheme}
      >
        <Pencil size={16} />
      </button>
      <button
        class="btn btn-ghost btn-sm btn-square"
        title={i18n.m.colour.create}
        aria-label={i18n.m.colour.create}
        onclick={() => (editor = { text: newThemeTemplate(), theme: null })}
      >
        <Plus size={16} />
      </button>
      <button
        class="btn btn-ghost btn-sm btn-square"
        title={i18n.m.colour.importHint}
        aria-label={i18n.m.colour.import}
        onclick={() => importInput.click()}
      >
        <FileUp size={16} />
      </button>
      <input
        bind:this={importInput}
        type="file"
        accept=".toml,.json,.txt,application/json"
        class="hidden"
        onchange={(event) => {
          void importTheme(event.currentTarget.files?.[0]);
          event.currentTarget.value = '';
        }}
      />
    </div>
    <div class="flex flex-wrap gap-1">
      {#each theme.colors as color (color.name)}
        <span
          class="h-4 w-4 rounded-sm border border-[var(--line)]"
          style:background={color.hex}
          title={`${color.name} ${color.hex}`}
        ></span>
      {/each}
    </div>
    <div class="flex flex-wrap items-center gap-1">
      <div class="join" role="radiogroup" aria-label={i18n.m.colour.lightness}>
        {#each INVERT_MODES as option (option.id)}
          <input
            type="radio"
            class="btn btn-xs join-item"
            name="theme-invert"
            aria-label={option.label}
            title={option.title}
            value={option.id}
            bind:group={invert}
          />
        {/each}
      </div>
      <div class="flex-1"></div>
      <button class="btn btn-primary btn-xs" onclick={applyTheme}>{i18n.m.colour.apply}</button>
    </div>
  </div>

  <div>
    <div class="mb-1 flex items-center gap-1">
      <h3 class="panel-heading mb-0 flex-1">{i18n.m.panels.colour}</h3>
      <button
        class="btn btn-ghost btn-xs btn-square"
        title={i18n.m.colour.invertAll}
        aria-label={i18n.m.colour.invertAll}
        onclick={invertAll}
      >
        <Contrast size={14} />
      </button>
      <button
        class="btn btn-ghost btn-xs btn-square"
        title={i18n.m.colour.restoreAll}
        aria-label={i18n.m.colour.restoreAll}
        disabled={remapCount === 0}
        onclick={() => (studio.settings.color.remap = {})}
      >
        <RotateCcw size={14} />
      </button>
    </div>
    {#each roles as group (group.role)}
      <p class="muted mb-1 mt-3">{ROLE_NAMES[group.role]}</p>
      <ul class="grid gap-x-6 gap-y-0.5 @xl:grid-cols-2">
        {#each group.entries as entry (entry.key)}
          {@const isChanged = entry.key in studio.settings.color.remap}
          {@const isEditing = editing === entry.key}
          <li {@attach menu(() => entryMenu(entry))}>
            <div class="flex flex-wrap items-center gap-1">
              <span
                class="h-5 w-5 shrink-0 rounded border border-[var(--line)]"
                style:background={rgbHex(entry.color)}
                title={i18n.m.colour.original(rgbHex(entry.color))}
              ></span>
              <span class="muted" aria-hidden="true">→</span>
              <button
                class={[
                  'h-5 w-8 shrink-0 cursor-pointer rounded border',
                  isEditing ? 'border-primary ring-1 ring-primary' : 'border-[var(--line)]',
                ]}
                style:background={currentHex(entry)}
                aria-label={i18n.m.colour.changeHex(rgbHex(entry.color))}
                aria-expanded={isEditing}
                onclick={() => (editing = isEditing ? null : entry.key)}
              ></button>
              <code class="flex-1">{currentHex(entry)}</code>
              <span class="muted tabular-nums" title={i18n.m.colour.uses}
                >{entry.count.toLocaleString(i18n.locale)}</span
              >
              <button
                class={['btn btn-ghost btn-xs btn-square', !isChanged && 'invisible']}
                aria-label={i18n.m.colour.restore}
                title={i18n.m.colour.restore}
                onclick={() => delete studio.settings.color.remap[entry.key]}
              >
                <RotateCcw size={14} />
              </button>
            </div>
            {#if isEditing}
              <div class="my-2 rounded-md bg-base-100 p-2">
                <div class="flex flex-wrap gap-1">
                  {#each theme.colors as color (color.name)}
                    <button
                      class={[
                        'h-5 w-5 cursor-pointer rounded-sm border',
                        currentHex(entry) === color.hex
                          ? 'border-primary ring-1 ring-primary'
                          : 'border-[var(--line)]',
                      ]}
                      style:background={color.hex}
                      title={`${color.name} ${color.hex}`}
                      aria-label={color.name}
                      onclick={() => setColour(entry, color.hex)}
                    ></button>
                  {/each}
                </div>
                <label class="mt-2 flex items-center gap-2">
                  {i18n.m.colour.any}
                  <input
                    type="color"
                    class="h-6 w-10 cursor-pointer rounded border border-[var(--line)] bg-transparent p-0"
                    value={currentHex(entry)}
                    oninput={(event) => setColour(entry, event.currentTarget.value)}
                  />
                </label>
              </div>
            {/if}
          </li>
        {/each}
      </ul>
    {/each}
  </div>
</section>

{#if editor}
  <ThemeEditor
    initialText={editor.text}
    existing={editor.theme}
    onSaved={(saved) => (themeId = saved.id)}
    onClose={() => (editor = null)}
  />
{/if}
