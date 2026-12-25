<script lang="ts">
  import { i18n } from '../lib/i18n.svelte';
  import { studio, type PageRef } from '../lib/studio.svelte';
  import { userFonts } from '../lib/userFonts.svelte';
  import { picturesFor, preparePdfPages, prepareScene } from '../lib/render/pipeline';
  import { enqueuePreview } from '../lib/render/queue';
  import {
    pageLabel,
    pageLabelBaseline,
    printViewSettings,
    sheetLayout,
  } from '../lib/print/layout';
  import { drawSheet } from '../lib/print/preview';
  import { settled } from '../lib/settled.svelte';

  const {
    pageRef,
    index,
    count,
    width,
    showGuides,
  }: { pageRef: PageRef; index: number; count: number; width: number; showGuides: boolean } =
    $props();

  /** While the width keeps changing (a panel being dragged), the sheet is only rescaled. */
  const REDRAW_DELAY_MS = 150;

  let canvas: HTMLCanvasElement;
  const drawWidth = settled(() => width, REDRAW_DELAY_MS);
  let isVisible = $state(false);
  let failed = $state(false);
  let overflows = $state(false);
  let generation = 0;

  // Until the page is drawn, size the sheet as if the whole page were printed.
  const placeholderAspect = $derived.by(() => {
    const page = studio.pageOf(pageRef)?.page;
    if (!page) return Math.SQRT2;
    const layout = sheetLayout(
      { left: 0, top: 0, right: page.width, bottom: page.height },
      studio.print,
    );
    return layout.height / layout.width;
  });
  let aspect = $state<number | null>(null);

  $effect(() => {
    const observer = new IntersectionObserver(([entry]) => (isVisible = entry.isIntersecting), {
      rootMargin: '400px',
    });
    observer.observe(canvas);
    return () => observer.disconnect();
  });

  $effect(() => {
    if (!isVisible) return;
    const found = studio.pageOf(pageRef);
    if (!found) return;
    const print = $state.snapshot(studio.print);
    void userFonts.revision;
    const settings = printViewSettings($state.snapshot(studio.settings), print);
    const removed = studio.removedFor(pageRef.noteKey);
    const sheetWidth = drawWidth.current;
    const guides = showGuides ? print.margins : null;
    const run = ++generation;
    enqueuePreview(async () => {
      if (run !== generation) return;
      const { scene } = await prepareScene(
        studio.geometry,
        found.open,
        found.page,
        settings,
        removed,
        'pieces',
      );
      if (run !== generation) return;
      const layout = sheetLayout(scene.viewport, print);
      const ratio = window.devicePixelRatio || 1;
      const pixelsPerMm = (sheetWidth * ratio) / layout.width;
      await preparePdfPages(found.open, scene, layout.scale * pixelsPerMm, {
        priority: 'background',
      });
      if (run !== generation) return;
      canvas.width = Math.round(layout.width * pixelsPerMm);
      canvas.height = Math.round(layout.height * pixelsPerMm);
      drawSheet(canvas.getContext('2d')!, scene, layout, {
        pixelsPerMm,
        pixelRatio: ratio,
        pictures: picturesFor(pageRef.noteKey),
        label: print.pageNumbers ? pageLabel(index, count) : null,
        labelBaseline: pageLabelBaseline(layout, print),
        guides,
      });
      aspect = layout.height / layout.width;
      overflows = layout.overflows;
      failed = false;
    }).catch(() => {
      if (run === generation) failed = true;
    });
  });
</script>

<figure class="relative mx-auto" style:width={`${width}px`}>
  <canvas
    bind:this={canvas}
    class={['block w-full bg-white shadow-lg', failed && 'opacity-40']}
    style:aspect-ratio={`1 / ${aspect ?? placeholderAspect}`}
  ></canvas>
  <figcaption class="muted mt-1 flex justify-between">
    <span>{i18n.m.print.sheet(index + 1)}</span>
    {#if failed}
      <span class="text-error">{i18n.m.print.failedPage}</span>
    {:else if overflows}
      <span class="text-warning">{i18n.m.print.cut}</span>
    {/if}
  </figcaption>
</figure>
