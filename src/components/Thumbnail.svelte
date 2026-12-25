<script lang="ts">
  import { i18n } from '../lib/i18n.svelte';
  import { untrack } from 'svelte';
  import { studio, type PageRef } from '../lib/studio.svelte';
  import { userFonts } from '../lib/userFonts.svelte';
  import { drawScene } from '../lib/render/canvas';
  import { picturesFor, preparePdfPages, prepareScene } from '../lib/render/pipeline';
  import { enqueuePreview } from '../lib/render/queue';
  import { settled } from '../lib/settled.svelte';

  const { pageRef }: { pageRef: PageRef } = $props();

  /** While the page list is being resized, thumbnails are only rescaled. */
  const REDRAW_DELAY_MS = 150;
  /** While someone writes or erases, the thumbnail waits for a pause rather than redraw per stroke. */
  const EDIT_REDRAW_DELAY_MS = 1000;

  let canvas: HTMLCanvasElement;
  /** CSS width the thumbnail fills, measured. */
  let cssWidth = $state(0);
  const width = settled(() => cssWidth, REDRAW_DELAY_MS);
  let isVisible = $state(false);
  let failed = $state(false);
  let generation = 0;

  // The drawing depends on the page itself, its erased objects and the settings. Each is derived
  // on its own so that erasing on one page does not redraw the thumbnails of the others.
  // The page list keys thumbnails by page, so a new page object here is always an edit.
  const settledPage = settled(() => studio.pageOf(pageRef)?.page, EDIT_REDRAW_DELAY_MS);
  const page = $derived(settledPage.current);
  const erasedHere = $derived.by(() => {
    const removed = studio.removedFor(pageRef.noteKey);
    return (page?.objects ?? [])
      .filter((object) => removed.has(object.uuid))
      .map((object) => object.uuid)
      .join(',');
  });
  const settingsKey = $derived(JSON.stringify(studio.settings));

  $effect(() => {
    const observer = new IntersectionObserver(([entry]) => (isVisible = entry.isIntersecting), {
      rootMargin: '200px',
    });
    observer.observe(canvas);
    return () => observer.disconnect();
  });

  $effect(() => {
    if (!isVisible || width.current === 0 || !page) return;
    const drawWidth = width.current;
    void [erasedHere, settingsKey, userFonts.revision];
    const { found, settings, removed } = untrack(() => ({
      found: studio.pageOf(pageRef),
      settings: $state.snapshot(studio.settings),
      removed: studio.removedFor(pageRef.noteKey),
    }));
    if (!found) return;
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
      const ratio = window.devicePixelRatio || 1;
      const { left, top, right, bottom } = scene.viewport;
      const scale = (drawWidth * ratio) / (right - left);
      await preparePdfPages(found.open, scene, scale, { priority: 'background' });
      if (run !== generation) return;
      canvas.width = Math.round(drawWidth * ratio);
      canvas.height = Math.round((bottom - top) * scale);
      const context = canvas.getContext('2d')!;
      context.fillStyle = '#fff';
      context.fillRect(0, 0, canvas.width, canvas.height);
      drawScene(context, scene, { scale, pictures: picturesFor(pageRef.noteKey) });
      failed = false;
    }).catch(() => {
      if (run === generation) failed = true;
    });
  });

  const aspect = $derived.by(() => {
    const page = studio.pageOf(pageRef)?.page;
    return page ? page.height / page.width : Math.SQRT2;
  });
</script>

<div bind:clientWidth={cssWidth}>
  <canvas
    bind:this={canvas}
    class={['checker block w-full rounded-sm shadow', failed && 'opacity-40']}
    style:aspect-ratio={studio.settings.crop.enabled ? undefined : `1 / ${aspect}`}
    title={failed ? i18n.m.pageView.failed : undefined}
  ></canvas>
</div>
