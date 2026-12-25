<script lang="ts">
  import { i18n } from '../lib/i18n.svelte';
  import { Circle, Pause, Play, Square, X } from '@lucide/svelte';
  import { studio } from '../lib/studio.svelte';
  import type { ObjectGeometry } from '../lib/geometry/objects';
  import { download, safeFileName } from '../lib/export';
  import { drawScene, loadPictures, picturePaths, type PictureMap } from '../lib/render/canvas';
  import { picturesFor, preparePdfPages } from '../lib/render/pipeline';
  import { buildTimeline, MAX_PAUSE_MS, sceneAt, type Timeline } from '../lib/render/replay';
  import { buildScene, objectsNeedingGeometry } from '../lib/render/scene';
  import StarSpinner from './StarSpinner.svelte';

  const { onClose }: { onClose: () => void } = $props();

  const SPEEDS = [1, 2, 4, 8, 16, 32, 64];
  const VIDEO_HEIGHTS = [720, 1080, 1440];
  const VIDEO_FPS = 30;
  const VIDEO_BITS_PER_SECOND = 8_000_000;
  const PREVIEW_MAX_HEIGHT = 0.7; // of the window height
  const VIDEO_TYPES = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm', 'video/mp4'];

  let dialog: HTMLDialogElement;
  let preview: HTMLCanvasElement;
  let videoCanvas: HTMLCanvasElement;
  let loading = $state(true);
  let error = $state<(() => string) | null>(null);
  let playing = $state(false);
  let time = $state(0);
  let speed = $state(8);
  let videoHeight = $state(1080);
  let recording = $state(false);
  let recordProgress = $state(0);

  // Captured once when the dialog opens: the replay shows the page as it was then.
  const current = studio.current;
  const settings = $state.snapshot(studio.settings);
  const removed = current ? studio.removedFor(current.ref.noteKey) : new Set<string>();
  let timeline = $state.raw<Timeline>({ entries: [], duration: 0 });
  let geometry: Map<string, ObjectGeometry> = new Map();
  let pictures: PictureMap = new Map();
  let frame = 0;
  let recorder: MediaRecorder | null = null;

  const supportedVideoType = VIDEO_TYPES.find(
    (type) => typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(type),
  );

  $effect(() => {
    dialog.showModal();
    void load();
    return () => {
      cancelAnimationFrame(frame);
      if (recorder?.state === 'recording') recorder.stop();
    };
  });

  async function load() {
    if (!current) {
      error = () => i18n.m.replay.empty;
      loading = false;
      return;
    }
    try {
      const objects = objectsNeedingGeometry(current.page, settings, removed);
      const batch = await studio.geometry.geometry(
        current.ref.noteKey,
        objects,
        settings.widthScale,
        'pieces',
      );
      geometry = batch.geometry;
      const fullScene = buildScene(current.page, settings, removed, geometry);
      await loadPictures(
        current.open.note,
        picturePaths(fullScene),
        picturesFor(current.ref.noteKey),
      );
      const { top, bottom } = fullScene.viewport;
      const tallestFrame = Math.max(previewHeight(), ...VIDEO_HEIGHTS);
      await preparePdfPages(current.open, fullScene, tallestFrame / (bottom - top), {
        priority: 'view',
      });
      // The note's PDF page bitmaps can be dropped while the replay runs; keep this page's.
      pictures = new Map(picturesFor(current.ref.noteKey));
      timeline = buildTimeline(current.page, settings, removed);
      time = timeline.duration;
      loading = false;
      draw(preview, time);
    } catch (caught) {
      error = () => i18n.m.replay.failed((caught as Error).message);
      loading = false;
    }
  }

  function draw(canvas: HTMLCanvasElement, at: number) {
    if (!current) return;
    const scene = sceneAt(current.page, settings, removed, geometry, timeline, at);
    const { left, top, right, bottom } = scene.viewport;
    const scale = canvas.height / (bottom - top);
    // Video encoders need even frame sizes.
    const width = 2 * Math.round(((right - left) * scale) / 2);
    if (canvas.width !== width) canvas.width = width;
    const context = canvas.getContext('2d')!;
    context.fillStyle = '#fff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    drawScene(context, scene, { scale, pictures });
  }

  function previewHeight(): number {
    return Math.round(window.innerHeight * PREVIEW_MAX_HEIGHT * (window.devicePixelRatio || 1));
  }

  /** Advance the replay in real time; `onFrame` draws, `onEnd` runs when the page is complete. */
  function animate(onFrame: (at: number) => void, onEnd: () => void) {
    let last = performance.now();
    const step = (now: number) => {
      time = Math.min(time + (now - last) * speed, timeline.duration);
      last = now;
      onFrame(time);
      if (time >= timeline.duration) onEnd();
      else frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
  }

  function play() {
    if (time >= timeline.duration) time = 0;
    playing = true;
    animate(
      (at) => draw(preview, at),
      () => (playing = false),
    );
  }

  function pause() {
    cancelAnimationFrame(frame);
    playing = false;
  }

  function scrub(value: number) {
    pause();
    time = value;
    draw(preview, time);
  }

  function record() {
    if (!supportedVideoType || !current) return;
    pause();
    videoCanvas.height = videoHeight;
    time = 0;
    draw(videoCanvas, 0);
    const stream = videoCanvas.captureStream(VIDEO_FPS);
    const chunks: Blob[] = [];
    recorder = new MediaRecorder(stream, {
      mimeType: supportedVideoType,
      videoBitsPerSecond: VIDEO_BITS_PER_SECOND,
    });
    recorder.ondataavailable = (event) => {
      if (event.data.size) chunks.push(event.data);
    };
    recorder.onstop = () => {
      recording = false;
      stream.getTracks().forEach((track) => track.stop());
      if (!chunks.length) return;
      const extension = supportedVideoType.startsWith('video/mp4') ? 'mp4' : 'webm';
      const name = `${safeFileName(current.open.fileName.replace(/\.note$/i, ''))}-p${current.page.number}-replay.${extension}`;
      download(new Blob(chunks, { type: supportedVideoType }), name);
    };
    recording = true;
    recorder.start();
    animate(
      (at) => {
        draw(videoCanvas, at);
        draw(preview, at);
        recordProgress = timeline.duration ? at / timeline.duration : 1;
      },
      // Hold the finished page for a moment so the video does not end on the last stroke.
      () => setTimeout(() => recorder?.stop(), 1000),
    );
  }

  function stopRecording() {
    cancelAnimationFrame(frame);
    recorder?.stop();
  }

  function clock(ms: number): string {
    const seconds = Math.floor(ms / 1000);
    return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
  }

  const videoLength = $derived(clock(timeline.duration / speed));
</script>

<dialog bind:this={dialog} class="modal" onclose={onClose}>
  <div class="modal-box flex max-h-[95vh] w-auto max-w-[95vw] flex-col">
    <div class="mb-3 flex items-center justify-between gap-4">
      <h2 class="text-lg font-semibold [overflow-wrap:anywhere]">
        {i18n.m.app.replay}
        {#if current}<span class="muted font-normal"
            >{i18n.m.replay.title(current.open.fileName, current.page.number)}</span
          >{/if}
      </h2>
      <button
        class="btn btn-ghost btn-sm btn-square"
        aria-label={i18n.m.app.close}
        onclick={() => dialog.close()}
      >
        <X size={18} />
      </button>
    </div>

    {#if error}
      <p class="text-error">{error()}</p>
    {/if}
    <div class="grid min-h-0 place-items-center">
      <canvas
        bind:this={preview}
        height={previewHeight()}
        class="checker max-h-[70vh] max-w-full rounded shadow"
        class:hidden={loading || !!error}
      ></canvas>
      {#if loading}
        <div class="fades-in-when-slow my-20">
          <StarSpinner label={i18n.m.replay.preparing} />
        </div>
      {/if}
    </div>
    <canvas bind:this={videoCanvas} class="hidden"></canvas>

    {#if !loading && !error}
      <div class="mt-3 flex items-center gap-2">
        {#if playing}
          <button
            class="btn btn-sm btn-square"
            aria-label={i18n.m.replay.pause}
            onclick={pause}
            disabled={recording}
          >
            <Pause size={18} />
          </button>
        {:else}
          <button
            class="btn btn-sm btn-square btn-primary"
            aria-label={i18n.m.replay.play}
            onclick={play}
            disabled={recording}
          >
            <Play size={18} />
          </button>
        {/if}
        <input
          type="range"
          class="range range-xs range-primary flex-1"
          min="0"
          max={timeline.duration}
          step="1"
          value={time}
          oninput={(event) => scrub(event.currentTarget.valueAsNumber)}
          disabled={recording}
          aria-label={i18n.m.replay.position}
        />
        <span class="muted shrink-0 text-right tabular-nums"
          >{clock(time)} / {clock(timeline.duration)}</span
        >
        <select
          class="select select-sm w-20"
          bind:value={speed}
          disabled={recording}
          aria-label={i18n.m.replay.speed}
        >
          {#each SPEEDS as choice (choice)}
            <option value={choice}>{choice}×</option>
          {/each}
        </select>
      </div>
      <p class="muted mt-1">
        {i18n.m.replay.summary(timeline.entries.length, i18n.decimal(MAX_PAUSE_MS / 1000, 1))}
      </p>

      <div class="mt-3 flex flex-wrap items-center gap-2 border-t border-[var(--line)] pt-3">
        {#if supportedVideoType}
          <span>{i18n.m.replay.video}</span>
          <select
            aria-label={i18n.m.replay.resolution}
            class="select select-sm w-24"
            bind:value={videoHeight}
            disabled={recording}
          >
            {#each VIDEO_HEIGHTS as height (height)}
              <option value={height}>{height}p</option>
            {/each}
          </select>
          <span class="muted">{i18n.m.replay.duration(videoLength, speed)}</span>
          <div class="flex-1"></div>
          {#if recording}
            <progress class="progress progress-error w-24" value={recordProgress} max="1"
            ></progress>
            <button class="btn btn-sm" onclick={stopRecording}
              ><Square size={16} /> {i18n.m.replay.stop}</button
            >
          {:else}
            <button class="btn btn-sm btn-error" onclick={record}
              ><Circle size={16} /> {i18n.m.replay.record}</button
            >
          {/if}
        {:else}
          <span class="muted">{i18n.m.replay.unsupported}</span>
        {/if}
      </div>
    {/if}
  </div>
  <form method="dialog" class="modal-backdrop">
    <button disabled={recording}>{i18n.m.app.close}</button>
  </form>
</dialog>
