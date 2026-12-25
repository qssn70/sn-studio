<script lang="ts">
  import { i18n } from './lib/i18n.svelte';
  import { onMount, untrack } from 'svelte';
  import { FileUp, Languages, Film, Download, Moon, Redo2, Save, Sun, Undo2 } from '@lucide/svelte';
  import { studio, type Workspace } from './lib/studio.svelte';
  import { recent } from './lib/recent.svelte';
  import { userFonts } from './lib/userFonts.svelte';
  import { APP_NAME, APP_SLUG } from './lib/brand';
  import PageList from './components/PageList.svelte';
  import PageView from './components/PageView.svelte';
  import SidePanel from './components/SidePanel.svelte';
  import Welcome from './components/Welcome.svelte';
  import Messages from './components/Messages.svelte';
  import ReplayDialog from './components/ReplayDialog.svelte';
  import PresetsMenu from './components/PresetsMenu.svelte';
  import PrintView from './components/PrintView.svelte';
  import PrintPanel from './components/PrintPanel.svelte';
  import { chooseExportFormat } from './components/ExportPanel.svelte';
  import { WRITING_PENS } from './lib/edit/drawing';
  import { contextMenu, type MenuEntry } from './lib/contextMenu.svelte';
  import ContextMenu from './components/ContextMenu.svelte';
  import Logo from './components/Logo.svelte';
  import StarSpinner from './components/StarSpinner.svelte';

  type Theme = 'mocha' | 'latte';
  const THEME_STORAGE_KEY = `${APP_SLUG}.theme`;
  const WORKSPACES: { id: Workspace; label: string }[] = $derived([
    { id: 'edit', label: i18n.m.app.edit },
    { id: 'print', label: i18n.m.app.print },
  ]);

  let theme = $state<Theme>('mocha');
  let fileInput: HTMLInputElement;
  let dragging = $state(false);

  onMount(() => {
    i18n.syncDocument();
    void recent.load();
    void userFonts.load();
    try {
      const stored = localStorage.getItem(THEME_STORAGE_KEY);
      if (stored === 'mocha' || stored === 'latte') theme = stored;
      else theme = matchMedia('(prefers-color-scheme: light)').matches ? 'latte' : 'mocha';
    } catch {
      theme = 'mocha';
    }
  });

  $effect(() => {
    document.documentElement.dataset.theme = theme;
  });

  // Picking up the pen (P, the toolbar) shows the pen's settings in the side panel.
  $effect(() => {
    if (studio.tool === 'pen') untrack(() => (studio.sidePanelSection = 'write'));
  });

  function toggleTheme() {
    theme = theme === 'mocha' ? 'latte' : 'mocha';
    try {
      localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // Only the remembered choice is lost.
    }
  }

  async function openFiles(files: FileList | null | undefined) {
    if (!files?.length) return;
    const all = [...files];
    const fonts = all.filter((file) => /\.(ttf|otf)$/i.test(file.name));
    const notes = all.filter((file) => !/\.(ttf|otf)$/i.test(file.name));
    if (fonts.length) {
      const added = await userFonts.addFiles(fonts);
      if (added.length) {
        studio.report('info', () => i18n.m.app.fontsAdded(added.map((font) => font.name)));
      }
    }
    if (notes.length) {
      const opened = await studio.showOpening(
        notes.map((file) => file.name),
        () => studio.open(notes),
      );
      await recent.add(opened);
    }
  }

  function onDrop(event: DragEvent) {
    if (!event.dataTransfer?.types.includes('Files')) return;
    event.preventDefault();
    dragging = false;
    openFiles(event.dataTransfer?.files);
  }

  function onKeydown(event: KeyboardEvent) {
    contextMenu.noteKeyboardMenu(event);
    // The open menu takes the keys; shortcuts wait until it closes.
    if (contextMenu.open) return;
    const target = event.target as HTMLElement;
    if (target.closest('input, textarea, select, dialog')) return;
    const withCommand = event.ctrlKey || event.metaKey;
    const key = event.key.toLowerCase();
    const isRedo = withCommand && ((key === 'z' && event.shiftKey) || key === 'y');
    const penNumber = Number(event.key);
    const isPenKey =
      !withCommand &&
      Number.isInteger(penNumber) &&
      penNumber >= 1 &&
      penNumber <= WRITING_PENS.length;
    if (isRedo) {
      event.preventDefault();
      studio.redo();
    } else if (withCommand && key === 'z') {
      event.preventDefault();
      studio.undo();
    } else if (withCommand && key === 's') {
      event.preventDefault();
      saveNotebook();
    } else if (withCommand) {
      return;
    } else if (isPenKey) {
      studio.tool = 'pen';
      studio.choosePen(WRITING_PENS[penNumber - 1].kind);
    } else if (event.key === '[' || event.key === ']') {
      studio.stepPenWidth(event.key === ']' ? 1 : -1);
    } else if (event.key === 'PageDown' || event.key === 'ArrowRight') {
      studio.currentPage = Math.min(studio.currentPage + 1, studio.pages.length - 1);
    } else if (event.key === 'PageUp' || event.key === 'ArrowLeft') {
      studio.currentPage = Math.max(studio.currentPage - 1, 0);
    } else if (event.key === 'v') studio.tool = 'pan';
    else if (event.key === 'p') studio.tool = 'pen';
    else if (event.key === 'e') studio.tool = 'erase';
    else if (event.key === 'l') studio.tool = 'select';
  }

  /** Export lives in the editor's side panel. */
  function openExport() {
    studio.workspace = 'edit';
    studio.sidePanelSection = 'export';
  }

  /** Ctrl+S: the export panel, ready to save the notebook as .note. */
  function saveNotebook() {
    if (!hasNotes) return;
    chooseExportFormat('note');
    openExport();
  }

  const hasNotes = $derived(studio.notes.length > 0);

  const openingLabel = $derived.by(() => {
    const names = studio.openingFileNames;
    if (names.length === 0) return null;
    return names.length === 1 ? i18n.m.app.opening(names[0]) : i18n.m.app.openingMany(names.length);
  });

  /** The menu everywhere without a menu of its own. */
  function appMenu(): MenuEntry[] {
    return [
      { label: i18n.m.app.openMenu, icon: FileUp, action: () => fileInput.click() },
      'separator',
      {
        label: i18n.m.app.undo,
        icon: Undo2,
        shortcut: 'Ctrl+Z',
        disabled: !studio.canUndo,
        action: () => studio.undo(),
      },
      {
        label: i18n.m.app.redo,
        icon: Redo2,
        shortcut: 'Ctrl+Shift+Z',
        disabled: !studio.canRedo,
        action: () => studio.redo(),
      },
      'separator',
      {
        label: i18n.m.app.saveMenu,
        icon: Save,
        shortcut: 'Ctrl+S',
        disabled: !hasNotes,
        action: saveNotebook,
      },
      { label: i18n.m.app.exportMenu, icon: Download, disabled: !hasNotes, action: openExport },
      'separator',
      {
        label: i18n.m.app.switchLanguage,
        icon: Languages,
        action: () => i18n.toggleLocale(),
      },
      {
        label: theme === 'mocha' ? i18n.m.app.light : i18n.m.app.dark,
        icon: theme === 'mocha' ? Sun : Moon,
        action: toggleTheme,
      },
    ];
  }

  function onContextMenu(event: MouseEvent) {
    if (event.defaultPrevented || contextMenu.wantsBrowserMenu(event)) return;
    // Open dialogs keep the browser's menu; the app's actions are behind them.
    if ((event.target as HTMLElement).closest('dialog')) return;
    event.preventDefault();
    contextMenu.showFor(event, event.target as HTMLElement, appMenu());
  }
</script>

<svelte:window
  bind:innerWidth={studio.windowWidth}
  onkeydown={onKeydown}
  oncontextmenu={onContextMenu}
  onbeforeunload={(event) => {
    // Strokes written or erased here live only in this page until a .note file holds them.
    if (studio.hasAnyUnsavedEdits) event.preventDefault();
  }}
  ondragover={(event) => {
    // Only files from outside; page reordering in the page list is a drag too.
    if (!event.dataTransfer?.types.includes('Files')) return;
    event.preventDefault();
    dragging = true;
  }}
  ondragleave={(event) => {
    if (!event.relatedTarget) dragging = false;
  }}
  ondrop={onDrop}
/>

<div class="flex h-full flex-col">
  <header
    class="flex flex-wrap items-center gap-2 max-lg:gap-1 max-lg:[&_.btn-sm:not(.btn-square)]:px-1.5 border-b border-[var(--line)] bg-base-200 px-3 py-2"
  >
    <Logo {theme} class="h-7 w-7 shrink-0" />
    <h1 class="mr-2 text-base font-semibold">{APP_NAME}</h1>
    {#if hasNotes}
      <!-- Before anything is open, the welcome page has its own button. -->
      <button class="btn btn-sm btn-primary" onclick={() => fileInput.click()}>
        <FileUp size={18} />
        {i18n.m.app.open}
      </button>
    {/if}
    <input
      bind:this={fileInput}
      type="file"
      accept=".note"
      multiple
      class="hidden"
      onchange={(event) => {
        openFiles(event.currentTarget.files);
        event.currentTarget.value = '';
      }}
    />
    {#if hasNotes}
      <div class="join ml-2" role="tablist" aria-label={i18n.m.app.workspace}>
        {#each WORKSPACES as workspace (workspace.id)}
          <button
            role="tab"
            class={[
              'btn btn-sm join-item',
              studio.workspace === workspace.id && 'btn-active btn-neutral',
            ]}
            aria-selected={studio.workspace === workspace.id}
            onclick={() => (studio.workspace = workspace.id)}
          >
            {workspace.label}
          </button>
        {/each}
      </div>
    {/if}
    <div class="flex-1"></div>
    {#if hasNotes}
      <PresetsMenu />
      <button
        class="btn btn-sm"
        onclick={() => (studio.isReplayOpen = true)}
        disabled={!studio.current}
      >
        <Film size={18} />
        {i18n.m.app.replay}
      </button>
      <button class="btn btn-sm btn-secondary" onclick={openExport}>
        <Download size={18} />
        {i18n.m.app.export}
      </button>
    {/if}
    <button
      class="btn btn-sm btn-ghost"
      title={i18n.m.app.switchLanguage}
      aria-label={i18n.m.app.switchLanguage}
      onclick={() => i18n.toggleLocale()}
    >
      <Languages size={18} />
      {i18n.m.app.language}
    </button>
    <button
      class="btn btn-sm btn-ghost btn-square"
      onclick={toggleTheme}
      aria-label={theme === 'mocha' ? i18n.m.app.light : i18n.m.app.dark}
      title={theme === 'mocha' ? i18n.m.app.light : i18n.m.app.dark}
    >
      {#if theme === 'mocha'}<Sun size={18} />{:else}<Moon size={18} />{/if}
    </button>
  </header>

  {#if hasNotes}
    <main class="flex min-h-0 flex-1 overflow-x-auto">
      <PageList />
      {#if studio.workspace === 'edit'}
        <PageView />
        <SidePanel />
      {:else}
        <PrintView />
        <PrintPanel />
      {/if}
    </main>
  {:else}
    <Welcome onOpen={() => fileInput.click()} {dragging} />
  {/if}

  {#if dragging && hasNotes}
    <div
      class="pointer-events-none fixed inset-0 z-50 grid place-items-center bg-base-300/70 text-lg font-semibold"
    >
      {i18n.m.app.drop}
    </div>
  {/if}

  {#if openingLabel}
    <!-- Takes the clicks too, so a notebook is not opened twice while it loads. -->
    <div
      class="fades-in-when-slow fixed inset-0 z-40 grid cursor-progress place-items-center bg-black/35 p-4"
    >
      <div
        class="flex max-w-md flex-col items-center gap-4 rounded-box bg-base-100 px-8 py-6 text-center shadow-lg"
      >
        <StarSpinner label={openingLabel} />
        <p class="[overflow-wrap:anywhere]" aria-hidden="true">{openingLabel}</p>
      </div>
    </div>
  {/if}

  <Messages />
  <ContextMenu />
  {#if studio.isReplayOpen}<ReplayDialog onClose={() => (studio.isReplayOpen = false)} />{/if}
</div>
