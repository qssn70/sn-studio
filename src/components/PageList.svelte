<script lang="ts">
  import { i18n } from '../lib/i18n.svelte';
  import {
    ArrowDown,
    ArrowDownToLine,
    ArrowUp,
    ArrowUpToLine,
    Copy,
    Download,
    Eye,
    EyeOff,
    FileText,
    Film,
    ListChecks,
    Printer,
    RotateCcw,
    Save,
    Trash2,
    X,
  } from '@lucide/svelte';
  import { pageKey, studio, type PageRef } from '../lib/studio.svelte';
  import { menu, type MenuEntry } from '../lib/contextMenu.svelte';
  import { copyPageImage, exportOnly, printOnly, replay, saveNotebook } from './pageActions.svelte';
  import ResizablePanel from './ResizablePanel.svelte';
  import Thumbnail from './Thumbnail.svelte';

  let dragFrom = $state<number | null>(null);
  let dropTarget = $state<number | null>(null);
  /** Where a Shift+click range starts: the page last clicked without Shift. */
  let anchor = $state<string | null>(null);

  const includedCount = $derived(studio.pages.filter((ref) => ref.included).length);

  function pageLabel(index: number): string {
    return studio.pageLabel(studio.pages[index]);
  }

  function setAll(included: boolean) {
    for (const ref of studio.pages) ref.included = included;
  }

  function onDrop(index: number) {
    if (dragFrom !== null) studio.movePage(dragFrom, index);
    dragFrom = null;
    dropTarget = null;
  }

  /** Click shows a page; Ctrl+click adds or removes it, Shift+click picks a range. */
  function onPageClick(event: MouseEvent, index: number) {
    const key = pageKey(studio.pages[index]);
    const anchorIndex = anchor
      ? studio.pages.findIndex((ref) => pageKey(ref) === anchor)
      : studio.currentPage;
    if (event.shiftKey && anchorIndex >= 0) {
      const [first, last] = [Math.min(anchorIndex, index), Math.max(anchorIndex, index)];
      studio.pageSelection = new Set(studio.pages.slice(first, last + 1).map(pageKey));
    } else if (event.ctrlKey || event.metaKey) {
      const next = new Set(studio.pageSelection);
      const current = studio.pages[studio.currentPage];
      if (next.size === 0 && current) next.add(pageKey(current));
      if (next.has(key)) next.delete(key);
      else next.add(key);
      studio.pageSelection = next;
      anchor = key;
    } else {
      studio.pageSelection = new Set([key]);
      anchor = key;
    }
    studio.currentPage = index;
  }

  /** The pages a menu or key acts on: the picked ones, or the one under the pointer. */
  function targetKeys(ref: PageRef): ReadonlySet<string> {
    const key = pageKey(ref);
    if (studio.pageSelection.has(key)) return studio.pageSelection;
    studio.pageSelection = new Set([key]);
    anchor = key;
    return studio.pageSelection;
  }

  function deletePages(keys: ReadonlySet<string>) {
    if (!studio.deletePages(keys)) studio.report('info', () => i18n.m.pageList.atLeastOne);
  }

  function pageMenu(ref: PageRef): MenuEntry[] {
    const keys = targetKeys(ref);
    const count = keys.size;
    const isSingle = count === 1;
    const position = studio.pages.indexOf(ref);
    const picked = studio.pages.filter((candidate) => keys.has(pageKey(candidate)));
    const allIncluded = picked.every((candidate) => candidate.included);
    const singleOnly: MenuEntry[] = [
      { label: i18n.m.pageList.show, icon: Eye, action: () => (studio.currentPage = position) },
      {
        label: i18n.m.pageList.up,
        icon: ArrowUp,
        disabled: position === 0,
        action: () => studio.movePage(position, position - 1),
      },
      {
        label: i18n.m.pageList.down,
        icon: ArrowDown,
        disabled: position === studio.pages.length - 1,
        action: () => studio.movePage(position, position + 1),
      },
    ];
    const singleOutputs: MenuEntry[] = [
      { label: i18n.m.pageList.copy, icon: Copy, action: () => void copyPageImage(ref) },
      { label: i18n.m.pageList.replay, icon: Film, action: () => replay(ref) },
    ];
    return [
      ...(isSingle ? singleOnly : []),
      {
        label: i18n.m.pageList.top,
        icon: ArrowUpToLine,
        action: () => studio.movePagesTo(keys, 'top'),
      },
      {
        label: i18n.m.pageList.bottom,
        icon: ArrowDownToLine,
        action: () => studio.movePagesTo(keys, 'bottom'),
      },
      'separator',
      {
        label: allIncluded ? i18n.m.pageList.exclude : i18n.m.pageList.include,
        icon: allIncluded ? EyeOff : ListChecks,
        action: () => picked.forEach((candidate) => (candidate.included = !allIncluded)),
      },
      { label: i18n.m.pageList.export(count), icon: Download, action: () => exportOnly(keys) },
      { label: i18n.m.pageList.print(count), icon: Printer, action: () => printOnly(keys) },
      ...(isSingle ? singleOutputs : []),
      'separator',
      {
        label: isSingle ? i18n.m.pageList.delete : i18n.m.pageList.deleteMany(count),
        icon: Trash2,
        shortcut: 'Del',
        danger: true,
        disabled: count === studio.pages.length,
        action: () => deletePages(keys),
      },
    ];
  }

  function notebookMenu(noteKey: string, fileName: string): MenuEntry[] {
    const keys = new Set(studio.pages.filter((ref) => ref.noteKey === noteKey).map(pageKey));
    const deleted = studio.deletedPageCount(noteKey);
    return [
      {
        label: i18n.m.pageList.selectBook,
        icon: ListChecks,
        disabled: keys.size === 0,
        action: () => (studio.pageSelection = keys),
      },
      {
        label: i18n.m.pageList.exportBook,
        icon: Download,
        disabled: keys.size === 0,
        action: () => exportOnly(keys),
      },
      { label: i18n.m.app.saveMenu, icon: Save, shortcut: 'Ctrl+S', action: saveNotebook },
      {
        label: deleted ? i18n.m.pageList.restore(deleted) : i18n.m.pageList.noDeleted,
        icon: RotateCcw,
        disabled: deleted === 0,
        action: () => studio.restoreDeletedPages(noteKey),
      },
      'separator',
      { label: i18n.m.pageList.close(fileName), icon: X, action: () => studio.close(noteKey) },
    ];
  }

  function onListKeydown(event: KeyboardEvent) {
    const isDelete = event.key === 'Delete' || event.key === 'Backspace';
    const ref = studio.pages[studio.currentPage];
    if (!isDelete || !ref) return;
    event.preventDefault();
    deletePages(targetKeys(ref));
  }
</script>

<ResizablePanel
  panel="pageList"
  side="left"
  label={i18n.m.pageList.pages}
  class="border-r border-[var(--line)] bg-base-200"
>
  <div class="border-b border-[var(--line)] p-2">
    <h2 class="panel-heading">{i18n.m.pageList.notes}</h2>
    <ul class="space-y-1">
      {#each studio.notes as open (open.key)}
        {@const deleted = studio.deletedPageCount(open.key)}
        <li
          class="flex items-center gap-1"
          {@attach menu(() => notebookMenu(open.key, open.fileName))}
        >
          <FileText size={16} class="shrink-0" />
          <span class="min-w-0 flex-1 truncate" title={open.fileName}>{open.fileName}</span>
          {#if deleted}
            <button
              class="btn btn-ghost btn-xs gap-1 px-1"
              title={i18n.m.pageList.restore(deleted)}
              aria-label={i18n.m.pageList.restoreFrom(deleted, open.fileName)}
              onclick={() => studio.restoreDeletedPages(open.key)}
            >
              <RotateCcw size={12} />
              {deleted}
            </button>
          {/if}
          <button
            class="btn btn-ghost btn-xs btn-square"
            aria-label={i18n.m.pageList.close(open.fileName)}
            title={i18n.m.app.close}
            onclick={() => studio.close(open.key)}
          >
            <X size={14} />
          </button>
        </li>
      {/each}
    </ul>
  </div>
  <div class="px-2 pt-2">
    <span class="muted">{i18n.m.pageList.exportCount(includedCount, studio.pages.length)}</span>
  </div>
  <div class="flex flex-wrap items-center gap-1 px-2 pb-1">
    <button class="btn btn-ghost btn-xs" onclick={() => setAll(true)}>{i18n.m.pageList.all}</button>
    <button class="btn btn-ghost btn-xs" onclick={() => setAll(false)}
      >{i18n.m.pageList.none}</button
    >
    {#if studio.pageSelection.size > 1}
      <button
        class="btn btn-ghost btn-xs ml-auto gap-1 px-1"
        title={i18n.m.pageList.clear}
        onclick={() => (studio.pageSelection = new Set())}
      >
        {i18n.m.pageList.selected(studio.pageSelection.size)}
        <X size={12} />
      </button>
    {/if}
  </div>
  <!-- Delete removes the picked pages while focus is in the list. -->
  <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
  <ol
    class="@container min-h-0 flex-1 space-y-3 overflow-y-auto px-2 pb-4"
    aria-label={i18n.m.pageList.pages}
    onkeydown={onListKeydown}
  >
    {#each studio.pages as ref, index (pageKey(ref))}
      {@const isPicked = studio.pageSelection.size > 1 && studio.pageSelection.has(pageKey(ref))}
      <li
        class={[
          'rounded-md p-1.5 transition-colors',
          index === studio.currentPage
            ? 'bg-primary/20 ring-1 ring-primary'
            : isPicked
              ? 'bg-primary/10 ring-1 ring-primary/50'
              : 'hover:bg-base-300',
          dropTarget === index && dragFrom !== index && 'ring-2 ring-secondary',
          !ref.included && 'opacity-50',
        ]}
        draggable="true"
        {@attach menu(() => pageMenu(ref))}
        ondragstart={(event) => {
          dragFrom = index;
          event.dataTransfer?.setData('text/plain', String(index));
        }}
        ondragover={(event) => {
          if (dragFrom === null) return;
          event.preventDefault();
          event.stopPropagation();
          dropTarget = index;
        }}
        ondrop={(event) => {
          if (dragFrom === null) return;
          event.preventDefault();
          event.stopPropagation();
          onDrop(index);
        }}
        ondragend={() => {
          dragFrom = null;
          dropTarget = null;
        }}
      >
        <button
          class="block w-full cursor-pointer"
          onclick={(event) => onPageClick(event, index)}
          aria-label={i18n.m.pageList.showPage(pageLabel(index))}
          aria-current={index === studio.currentPage ? 'page' : undefined}
          aria-pressed={isPicked}
        >
          <Thumbnail pageRef={ref} />
        </button>
        <div class="mt-1 flex items-center gap-1">
          <input
            type="checkbox"
            class="checkbox checkbox-xs"
            bind:checked={ref.included}
            aria-label={i18n.m.pageList.includePage(pageLabel(index))}
            title={i18n.m.pageList.include}
          />
          <span class="min-w-0 flex-1 truncate" title={pageLabel(index)}>
            <span class="@[11rem]:hidden"
              >{studio.pageOf(ref)?.page.number ?? ref.pageIndex + 1}</span
            >
            <span class="hidden @[11rem]:inline">{pageLabel(index)}</span>
          </span>
          <button
            class="btn btn-ghost btn-xs btn-square"
            aria-label={i18n.m.pageList.up}
            disabled={index === 0}
            onclick={() => studio.movePage(index, index - 1)}
          >
            <ArrowUp size={14} />
          </button>
          <button
            class="btn btn-ghost btn-xs btn-square"
            aria-label={i18n.m.pageList.down}
            disabled={index === studio.pages.length - 1}
            onclick={() => studio.movePage(index, index + 1)}
          >
            <ArrowDown size={14} />
          </button>
        </div>
      </li>
    {/each}
  </ol>
</ResizablePanel>
