<script lang="ts">
  import { i18n } from '../lib/i18n.svelte';
  import type { Snippet } from 'svelte';
  import { studio } from '../lib/studio.svelte';
  import type { PanelName } from '../lib/layout';

  let {
    panel,
    side,
    label,
    class: className = '',
    children,
  }: {
    panel: PanelName;
    /** Which side of the window the panel is on; the drag handle is on its inner edge. */
    side: 'left' | 'right';
    label: string;
    class?: string;
    children: Snippet;
  } = $props();

  const KEY_STEP = 16; // CSS pixels

  let drag = $state<{ startX: number; startWidth: number } | null>(null);

  const width = $derived(studio.panelWidths[panel]);
  /** Moving the handle away from the window edge widens the panel. */
  const growDirection = $derived(side === 'left' ? 1 : -1);

  function startDrag(event: PointerEvent & { currentTarget: HTMLElement }) {
    if (event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    drag = { startX: event.clientX, startWidth: width };
  }

  function moveDrag(event: PointerEvent) {
    if (!drag) return;
    studio.resizePanel(panel, drag.startWidth + growDirection * (event.clientX - drag.startX));
  }

  function endDrag() {
    if (!drag) return;
    drag = null;
    studio.storeLayout();
  }

  function resizeWithKeys(event: KeyboardEvent) {
    const directions: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1 };
    const direction = directions[event.key];
    if (direction === undefined) return;
    event.preventDefault();
    studio.resizePanel(panel, width + growDirection * direction * KEY_STEP);
    studio.storeLayout();
  }
</script>

<aside
  class={['relative flex shrink-0 flex-col', className]}
  style:width={`${width}px`}
  aria-label={label}
>
  <!-- A focusable separator is the ARIA window splitter, an interactive widget:
       https://www.w3.org/WAI/ARIA/apg/patterns/windowsplitter/ -->
  <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
  <div
    role="separator"
    aria-orientation="vertical"
    aria-label={i18n.m.panels.width(label)}
    aria-valuenow={width}
    tabindex="0"
    title={i18n.m.panels.resize}
    class={[
      'group absolute inset-y-0 z-10 w-3 cursor-col-resize touch-none outline-none',
      side === 'left' ? '-right-1.5' : '-left-1.5',
    ]}
    onpointerdown={startDrag}
    onpointermove={moveDrag}
    onpointerup={endDrag}
    onpointercancel={endDrag}
    ondblclick={() => studio.resetPanel(panel)}
    onkeydown={resizeWithKeys}
  >
    <div
      class={[
        'mx-auto h-full w-0.5 transition-colors group-hover:bg-primary group-focus-visible:bg-primary',
        drag && 'bg-primary',
      ]}
    ></div>
  </div>
  {@render children()}
</aside>
