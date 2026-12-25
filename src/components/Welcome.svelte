<script lang="ts">
  import { i18n } from '../lib/i18n.svelte';
  import { FolderOpen, History, Trash2, Undo2, X } from '@lucide/svelte';
  import { menu, type MenuEntry } from '../lib/contextMenu.svelte';
  import { recent, type RecentNotebook } from '../lib/recent.svelte';

  let { onOpen, dragging }: { onOpen: () => void; dragging: boolean } = $props();

  const STAR_COUNT = 170;
  const SPARKLE_SHARE = 0.22;
  /** Shares of stars tinted with the theme's yellow and blue; the rest take the text colour. */
  const WARM_SHARE = 0.1;
  const COOL_SHARE = 0.12;
  const TWINKLE_SHARE = 0.25;
  /** Sparkles lean up to this many degrees either way. */
  const MAX_SPARKLE_TILT = 12;
  /** Fixed seed: the same sky on every visit. */
  const SKY_SEED = 0x5eed;
  /**
   * A full four-pointed star with inward-curving sides, in a 2 by 2 box around the origin. Each
   * side passes about halfway between the centre and the tips, like StarNote's star.
   */
  const SPARKLE_PATH =
    'M0-1C.12-.45.45-.12 1 0C.45.12.12.45 0 1C-.12.45-.45.12-1 0C-.45-.12-.12-.45 0-1Z';

  /** Mulberry32: small, fast, deterministic random numbers in [0, 1). */
  function seededRandom(seed: number): () => number {
    let state = seed >>> 0;
    return () => {
      state = (state + 0x6d2b79f5) >>> 0;
      let mixed = Math.imul(state ^ (state >>> 15), state | 1);
      mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
      return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32;
    };
  }

  interface Star {
    /** Position in percent of the desk. */
    x: number;
    y: number;
    /** Size in CSS pixels. */
    size: number;
    opacity: number;
    isSparkle: boolean;
    tint: 'plain' | 'warm' | 'cool';
    /** Degrees. */
    tilt: number;
    /** Twinkle period in seconds, or 0 for a steady star. */
    twinklePeriod: number;
    twinkleDelay: number;
  }

  function makeSky(): Star[] {
    const random = seededRandom(SKY_SEED);
    const between = (low: number, high: number) => low + (high - low) * random();
    return Array.from({ length: STAR_COUNT }, () => {
      const isSparkle = random() < SPARKLE_SHARE;
      const tintDraw = random();
      return {
        x: between(0, 100),
        y: between(0, 100),
        size: isSparkle ? between(8, 20) : between(1.5, 3.5),
        opacity: between(0.3, 0.85),
        isSparkle,
        tint:
          tintDraw < WARM_SHARE ? 'warm' : tintDraw < WARM_SHARE + COOL_SHARE ? 'cool' : 'plain',
        tilt: isSparkle ? between(-MAX_SPARKLE_TILT, MAX_SPARKLE_TILT) : 0,
        twinklePeriod: random() < TWINKLE_SHARE ? between(3, 7) : 0,
        twinkleDelay: between(0, 7),
      };
    });
  }

  const sky = makeSky();

  const MS_PER_DAY = 86_400_000;

  /** Today's times as a clock time, yesterday by name, older ones as a date. */
  function when(ms: number): string {
    const date = new Date(ms);
    const startOfToday = new Date().setHours(0, 0, 0, 0);
    if (ms >= startOfToday) {
      return date.toLocaleTimeString(i18n.locale, { hour: '2-digit', minute: '2-digit' });
    }
    if (ms >= startOfToday - MS_PER_DAY) return i18n.m.welcome.yesterday;
    const isThisYear = date.getFullYear() === new Date().getFullYear();
    return date.toLocaleDateString(i18n.locale, {
      day: 'numeric',
      month: 'short',
      year: isThisYear ? undefined : 'numeric',
    });
  }

  function title(notebook: RecentNotebook): string {
    return notebook.fileName.replace(/\.note$/i, '');
  }

  /** Once the switch has been used, it stays in view even when the list is empty. */
  let hasChangedRemember = $state(false);
  function bookMenu(notebook: RecentNotebook): MenuEntry[] {
    const hasKept = notebook.keptAt !== null;
    return [
      {
        label: i18n.m.welcome.open,
        icon: FolderOpen,
        disabled: !notebook.hasOpenedFile,
        action: () => void recent.open(notebook.id, 'opened'),
      },
      {
        label: hasKept ? i18n.m.welcome.kept(when(notebook.keptAt ?? 0)) : i18n.m.welcome.noEdits,
        icon: History,
        disabled: !hasKept,
        action: () => void recent.open(notebook.id, 'kept'),
      },
      {
        label: i18n.m.welcome.discard,
        icon: Undo2,
        disabled: !hasKept,
        action: () => void recent.discardKept(notebook.id),
      },
      'separator',
      {
        label: i18n.m.welcome.forget,
        icon: Trash2,
        danger: true,
        action: () => void recent.forget(notebook.id),
      },
    ];
  }

  const showsRecent = $derived(
    recent.isAvailable && (recent.notebooks.length > 0 || !recent.remember || hasChangedRemember),
  );
  const hasShelf = $derived(recent.isAvailable && recent.notebooks.length > 0);

  /** Two rows of three: enough to find a recent notebook without the shelf outgrowing the sheet. */
  const SHELF_PREVIEW_COUNT = 6;
  let showsAllBooks = $state(false);
  const hasHiddenBooks = $derived(recent.notebooks.length > SHELF_PREVIEW_COUNT);
  const shelfBooks = $derived(
    showsAllBooks ? recent.notebooks : recent.notebooks.slice(0, SHELF_PREVIEW_COUNT),
  );
</script>

<section class="desk">
  <div class="sky" aria-hidden="true">
    {#each sky as star, index (index)}
      <svg
        class={['star', star.tint, star.twinklePeriod > 0 && 'twinkle']}
        style:left={`${star.x}%`}
        style:top={`${star.y}%`}
        style:rotate={`${star.tilt}deg`}
        style:--opacity={star.opacity}
        style:animation-duration={`${star.twinklePeriod}s`}
        style:animation-delay={`-${star.twinkleDelay}s`}
        width={star.size}
        height={star.size}
        viewBox="-1 -1 2 2"
      >
        {#if star.isSparkle}<path d={SPARKLE_PATH} />{:else}<circle r="1" />{/if}
      </svg>
    {/each}
  </div>
  <div class="column">
    <!-- The sheet is dotted paper, like a StarNote page, and every line of text sits on its grid. -->
    <div class={['sheet', dragging && 'is-target']}>
      <div class="intro">
        <h2>{i18n.m.welcome.title}</h2>
        <p class="muted">
          {i18n.m.welcome.intro}
        </p>
      </div>
      <div class="library">
        {#if hasShelf}
          <section aria-labelledby="recent-heading">
            <div class="shelf-heading">
              <h3 id="recent-heading">{i18n.m.welcome.recent}</h3>
              <span class="shelf-actions">
                {#if hasHiddenBooks}
                  <button
                    class="btn btn-ghost btn-sm"
                    onclick={() => (showsAllBooks = !showsAllBooks)}
                  >
                    {showsAllBooks
                      ? i18n.m.welcome.fewer
                      : i18n.m.welcome.all(recent.notebooks.length)}
                  </button>
                {/if}
                <button class="btn btn-ghost btn-sm" onclick={() => recent.forgetAll()}>
                  {i18n.m.welcome.forgetAll}
                </button>
              </span>
            </div>
            <ul class="shelf">
              {#each shelfBooks as notebook (notebook.id)}
                {@const cover = recent.coverUrl(notebook)}
                {@const hasKeptEdits = notebook.keptAt !== null && notebook.hasOpenedFile}
                <li class="book" {@attach menu(() => bookMenu(notebook))}>
                  <button
                    class="book-open"
                    title={i18n.m.welcome.openBook(notebook.fileName, notebook.pageCount)}
                    onclick={() =>
                      recent.open(notebook.id, notebook.hasOpenedFile ? 'opened' : 'kept')}
                  >
                    <span class="cover">
                      {#if cover}<img src={cover} alt="" />{/if}
                    </span>
                    <span class="name">{title(notebook)}</span>
                    {#if notebook.hasOpenedFile}
                      <span class="meta muted">{when(notebook.openedAt)}</span>
                    {:else}
                      <span class="meta muted" title={i18n.m.welcome.autosaved}>
                        {i18n.m.welcome.saved(when(notebook.keptAt ?? notebook.openedAt))}
                      </span>
                    {/if}
                  </button>
                  <!-- Controls sit on the cover, so every book on the shelf is the same height. -->
                  <span class="cover-controls">
                    <button
                      class="forget btn btn-circle btn-xs"
                      title={i18n.m.welcome.forgetOne}
                      aria-label={i18n.m.welcome.forgetBook(notebook.fileName)}
                      onclick={() => recent.forget(notebook.id)}
                    >
                      <X size={12} />
                    </button>
                    {#if hasKeptEdits}
                      <span class="kept">
                        <button
                          class="btn btn-primary btn-sm"
                          title={i18n.m.welcome.openCopy(when(notebook.keptAt ?? 0))}
                          onclick={() => recent.open(notebook.id, 'kept')}
                        >
                          {i18n.m.welcome.withEdits}
                        </button>
                        <button
                          class="btn btn-square btn-sm"
                          title={i18n.m.welcome.discardHint}
                          aria-label={i18n.m.welcome.discardCopy(notebook.fileName)}
                          onclick={() => recent.discardKept(notebook.id)}
                        >
                          <Undo2 size={14} />
                        </button>
                      </span>
                    {/if}
                  </span>
                </li>
              {/each}
            </ul>
          </section>
          <button class="btn btn-primary open" onclick={onOpen}>{i18n.m.welcome.choose}</button>
        {:else}
          <div class="drop">
            <p class="muted">{i18n.m.welcome.drop}</p>
            <button class="btn btn-primary open" onclick={onOpen}>{i18n.m.welcome.choose}</button>
          </div>
        {/if}
      </div>
      <div class="about">
        <section class="abilities" aria-label={i18n.m.welcome.abilities}>
          {#each i18n.m.welcome.groups as group (group.title)}
            <div>
              <h3>{group.title}</h3>
              <ul>
                {#each group.items as item (item)}
                  <li>{item}</li>
                {/each}
              </ul>
            </div>
          {/each}
        </section>
        {#if showsRecent}
          <label class="remember">
            <input
              type="checkbox"
              class="checkbox checkbox-primary checkbox-xs"
              checked={recent.remember}
              onchange={(event) => {
                hasChangedRemember = true;
                void recent.setRemember(event.currentTarget.checked);
              }}
            />
            <span class="muted">{i18n.m.welcome.remember}</span>
          </label>
        {/if}
      </div>
    </div>
    <p class="muted disclaimer">
      <span>{i18n.m.welcome.disclaimer}</span>
    </p>
  </div>
</section>

<style>
  /* Lets the dots fade to the accent colour while a file is dragged over the page. */
  @property --dot {
    syntax: '<color>';
    inherits: true;
    initial-value: transparent;
  }

  .desk {
    /* One grid row: the dot pitch and the line height of all text on the sheet. */
    --row: 1.75rem;
    position: relative;
    flex: 1;
    overflow: auto;
    display: grid;
    place-items: center;
    padding: 1.5rem 1rem;
    background: var(--color-base-300);
  }

  /* Stars scattered over the desk around the sheet. */
  .sky {
    position: absolute;
    inset: 0;
    overflow: hidden;
    pointer-events: none;
  }

  .star {
    position: absolute;
    translate: -50% -50%;
    fill: var(--color-base-content);
    opacity: var(--opacity);
  }

  .star.warm {
    fill: var(--color-warning);
  }

  .star.cool {
    fill: var(--color-secondary);
  }

  .star.twinkle {
    animation-name: twinkle;
    animation-timing-function: ease-in-out;
    animation-iteration-count: infinite;
  }

  @keyframes twinkle {
    50% {
      opacity: calc(var(--opacity) * 0.25);
    }
  }

  .column {
    position: relative;
    width: min(100%, 84rem);
    min-width: 0;
  }

  .sheet {
    --dot: color-mix(in srgb, var(--color-base-content) 20%, transparent);
    padding: calc(var(--row) * 2) calc(var(--row) * 2) calc(var(--row) * 3);
    border: 1px solid var(--line);
    border-radius: 0.375rem;
    background-color: var(--color-base-100);
    /* A dot in the middle of every row-sized cell, counted from the text's top-left corner. */
    background-image: radial-gradient(circle, var(--dot) 0.1rem, transparent 0.11rem);
    background-size: var(--row) var(--row);
    background-origin: content-box;
    font-size: 1.125rem;
    line-height: var(--row);
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    grid-template-areas: 'intro' 'library' 'abilities';
    gap: calc(var(--row) * 2);
    align-items: start;
    transition:
      --dot 200ms ease-out,
      border-color 200ms ease-out;
  }

  .sheet.is-target {
    --dot: var(--color-primary);
    border-color: var(--color-primary);
  }

  .intro {
    grid-area: intro;
  }

  .library {
    grid-area: library;
    align-self: stretch;
    display: flex;
    flex-direction: column;
  }

  .about {
    grid-area: abilities;
  }

  /* Wide windows: the introduction and abilities on the left, the notebooks on the right. */
  @media (min-width: 64rem) {
    .sheet {
      grid-template-columns: minmax(0, 7fr) minmax(0, 5fr);
      grid-template-rows: auto 1fr;
      grid-template-areas:
        'intro library'
        'abilities library';
    }

    /* A fixed three across, so the preview is always two full rows. */
    .library .shelf {
      grid-template-columns: repeat(3, minmax(0, 1fr));
    }
  }

  h2 {
    margin: 0 0 var(--row);
    font-size: 2.75rem;
    line-height: calc(var(--row) * 2);
    font-weight: 650;
    letter-spacing: -0.02em;
    text-wrap: balance;
    overflow-wrap: anywhere;
  }

  p {
    margin: 0;
    text-wrap: pretty;
  }

  .open {
    align-self: flex-start;
    height: calc(var(--row) * 2);
    padding-inline: 1.5rem;
    font-size: 1.125rem;
  }

  .shelf + .open,
  section + .open {
    margin-top: var(--row);
  }

  /* With nothing on the shelf, the column is a place to drop files. */
  .drop {
    display: grid;
    place-content: center;
    justify-items: center;
    gap: var(--row);
    flex: 1;
    min-height: calc(var(--row) * 9);
    padding: var(--row);
    border: 1px dashed var(--join-outline);
    border-radius: 0.375rem;
    text-align: center;
    transition: border-color 200ms ease-out;
  }

  .is-target .drop {
    border-color: var(--color-primary);
  }

  .shelf-heading {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 0 0.5rem;
  }

  .shelf-heading h3 {
    font-size: 1.375rem;
  }

  .shelf-actions {
    display: flex;
    gap: 0.25rem;
  }

  ul {
    margin: 0;
    padding: 0;
    list-style: none;
  }

  .abilities {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 16rem), 1fr));
    gap: var(--row) calc(var(--row) * 1.5);
  }

  /* One size down from the sheet's text, so each line fits its column without wrapping. */
  .abilities li {
    position: relative;
    padding-left: var(--row);
    font-size: 1rem;
  }

  /* The bullet is the grid dot at the start of the row, inked in. */
  .abilities li::before {
    content: '';
    position: absolute;
    left: calc(var(--row) / 2);
    top: calc(var(--row) / 2);
    width: 0.4375rem;
    height: 0.4375rem;
    border-radius: 50%;
    background: var(--color-base-content);
    translate: -50% -50%;
  }

  h3 {
    margin: 0;
    font-size: 1.125rem;
    font-weight: 600;
  }

  /* Covers stand on the grid like notebooks on a shelf: each one row apart, text on the rows. */
  .shelf {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(7.5rem, 1fr));
    gap: var(--row) 1.25rem;
    margin: calc(var(--row) / 2) 0 0;
  }

  .book {
    position: relative;
    display: flex;
    flex-direction: column;
    min-width: 0;
  }

  .book-open {
    display: flex;
    flex-direction: column;
    min-width: 0;
    padding: 0;
    border: 0;
    background: none;
    color: inherit;
    font: inherit;
    text-align: left;
    cursor: pointer;
  }

  .cover {
    display: block;
    aspect-ratio: 3 / 4;
    overflow: hidden;
    border: 1px solid var(--line);
    border-radius: 0.25rem;
    background: var(--color-base-200);
    box-shadow: 0 1px 0 var(--line);
    transition:
      translate 150ms ease-out,
      border-color 150ms ease-out;
  }

  .cover img {
    display: block;
    width: 100%;
    height: 100%;
    object-fit: cover;
    object-position: top;
  }

  .book-open:hover .cover,
  .book-open:focus-visible .cover {
    translate: 0 -0.25rem;
    border-color: var(--color-primary);
  }

  .book-open:focus-visible {
    outline: none;
  }

  .name {
    margin-top: 0.5rem;
    overflow: hidden;
    font-size: 1rem;
    font-weight: 550;
    line-height: 1.375rem;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .meta {
    overflow: hidden;
    line-height: 1.375rem;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  /* Laid over the cover: the same box as .cover, with clicks passing through to it. */
  .cover-controls {
    position: absolute;
    inset: 0 0 auto;
    aspect-ratio: 3 / 4;
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    justify-content: space-between;
    padding: 0.375rem;
    pointer-events: none;
  }

  .cover-controls > * {
    pointer-events: auto;
  }

  .kept {
    display: flex;
    gap: 0.25rem;
    align-self: stretch;
  }

  /* The sheet's tall line height would wrap a label this narrow. */
  .kept .btn {
    line-height: 1.25rem;
    white-space: nowrap;
  }

  .kept .btn-primary {
    flex: 1;
    padding-inline: 0.25rem;
  }

  .forget {
    opacity: 0;
    transition: opacity 150ms ease-out;
  }

  .book:hover .forget,
  .forget:focus-visible {
    opacity: 1;
  }

  /* Without hover, the button has to be visible to be found. */
  @media (hover: none) {
    .forget {
      opacity: 1;
    }
  }

  .remember {
    display: flex;
    margin-top: calc(var(--row) * 2);
    align-items: center;
    gap: 0.5rem;
    cursor: pointer;
  }

  .disclaimer {
    margin-top: 0.75rem;
  }

  /* Stars pass behind the text instead of through it. */
  .disclaimer span {
    background: var(--color-base-300);
    box-shadow: 0 0 0 0.375rem var(--color-base-300);
  }

  @media (max-width: 40rem) {
    .drop {
      padding-inline: 0.5rem;
    }

    .open {
      padding-inline: 0.75rem;
    }

    .sheet {
      padding: var(--row) var(--row) calc(var(--row) * 3);
    }

    h2 {
      font-size: 2rem;
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .sheet,
    .drop,
    .cover,
    .forget {
      transition: none;
    }

    .star.twinkle {
      animation: none;
    }
  }
</style>
