<script lang="ts">
  import { MIN_VIEW_WIDTH } from '../lib/layout';
  import { i18n } from '../lib/i18n.svelte';
  import {
    ChevronDown,
    ChevronLeft,
    ChevronRight,
    Copy,
    Download,
    Eraser,
    GalleryVertical,
    Hand,
    EyeOff,
    Lasso,
    Maximize,
    MousePointer2,
    MoveHorizontal,
    PenLine,
    Pipette,
    Redo2,
    RotateCcw,
    Scan,
    SquareDashed,
    Trash2,
    Undo2,
    X,
    ZoomIn,
    ZoomOut,
  } from '@lucide/svelte';
  import { untrack } from 'svelte';
  import { pageKey, studio, type PageRef, type SelectMode, type Tool } from '../lib/studio.svelte';
  import { userFonts } from '../lib/userFonts.svelte';
  import { menu, type MenuEntry } from '../lib/contextMenu.svelte';
  import { argbToRgba, rgbHex } from '../lib/edit/color';
  import { WRITING_PENS } from '../lib/edit/drawing';
  import { groupKey, widthMm, type ViewSettings } from '../lib/edit/settings';
  import { copyPageImage, copyText, exportOnly } from './pageActions.svelte';
  import {
    ObjectKind,
    type Brush,
    type InkPoint,
    type Page,
    type Point,
    type Rect,
  } from '../lib/format/note';
  import type { GeometryFailure } from '../lib/geometry/objects';
  import { liveOutline, type LivePoint } from '../lib/geometry/pens';
  import {
    inkPoint,
    noteBrush,
    strokeArgb,
    strokeObject,
    type PenChoice,
  } from '../lib/edit/drawing';
  import { cssColor, type Rgba } from '../lib/edit/color';
  import { drawOp, PENCIL_GRAIN_MEAN } from '../lib/render/canvas';
  import { objectAt, objectsAt, objectsInLasso } from '../lib/render/hit';
  import { LiveInkLayer, type InkTransform } from '../lib/render/liveInk';
  import {
    picturesFor,
    prefetchPdfPage,
    preparePdfPages,
    prepareScene,
    type SceneResult,
  } from '../lib/render/pipeline';
  import { pdfPagesOf } from '../lib/render/pdfPages';
  import { pdfPictureKey } from '../lib/render/canvas';
  import {
    pagePainter,
    type FillOp,
    type OpenNote,
    type PageScene,
    type PdfPageOp,
  } from '../lib/render/scene';
  import { sceneChange, type SceneInputs } from '../lib/render/sceneChange';
  import {
    mostVisiblePage,
    pageNearest,
    pagesWithin,
    stackPages,
    type PageSize,
    type PageStack,
  } from '../lib/render/pageLayout';
  import {
    CSS_PIXELS_PER_PAGE_UNIT,
    drawPaper,
    PageRenderer,
    pageTileBytes,
    startFrameBudget,
    TILE_MEMORY_BYTES,
    type FrameBudget,
    type ViewFrame,
  } from '../lib/render/view';
  import StarSpinner from './StarSpinner.svelte';

  const MIN_ZOOM = 0.05; // CSS pixels per page unit
  const MAX_ZOOM = 8;
  const ZOOM_STEP = 1.25;
  const WHEEL_ZOOM_RATE = 0.002; // per wheel pixel
  const FIT_PADDING = 24; // CSS pixels around the page when fitting
  const ERASER_TOLERANCE = 4; // CSS pixels
  /** A sharp page is rendered once the zoom has not changed for this long. */
  const ZOOM_SETTLE_MS = 150;
  /** Wheel deltas in lines (Firefox) and pages, converted to CSS pixels. */
  const WHEEL_LINE_PIXELS = 40;
  /**
   * Wheel steps at least this large come from notched mouse wheels and are eased; touchpads send
   * many small steps, which are applied directly so the page follows the fingers.
   */
  const NOTCHED_WHEEL_PIXELS = 50;
  /** Share of the remaining distance an eased scroll covers per 60 Hz frame. */
  const SCROLL_EASING = 0.3;
  const CLICK_CYCLE_TOLERANCE_PX = 8;
  const FRAME_MS = 1000 / 60;
  /** Space between pages scrolling continuously, in page units (6 mm). */
  const PAGE_GAP = 60;
  /**
   * Pages prepared and drawn ahead past the ones on screen in the direction the view last moved
   * (down the pages scrolling, or the way pages were turned), so they show finished.
   */
  const PREPARED_PAGES_AHEAD = 4;
  /** Pages prepared and drawn ahead on the other side. */
  const PREPARED_PAGES_BEHIND = 1;
  /** Pages kept past the prepared ones, on each side, so going back does not prepare them again. */
  const KEPT_MARGIN_PAGES = 4;
  /** Share of the tile memory (`TILE_MEMORY_BYTES`) that pages off screen may take when drawn ahead. */
  const PRERENDER_MEMORY_SHARE = 0.5;

  interface Offset {
    x: number;
    y: number;
  }

  /** The stroke under the pen. Its outline is drawn by the live ink layer. */
  interface InkStroke {
    /** `pageKey` of the page written on. */
    key: string;
    noteKey: string;
    pageIndex: number;
    /** The page's viewport when the stroke started, which points are measured from. */
    viewport: Rect;
    uuid: string;
    pen: PenChoice;
    brush: Brush;
    colour: Rgba;
    /** `PointerEvent.timeStamp` of the first point. */
    startMs: number;
    createdMs: number;
    points: InkPoint[];
    pointerId: number;
    /** Canvas position when the stroke started; the view does not move while writing. */
    bounds: DOMRect;
    /** Where the browser expects the pen to go next; drawn, never stored. */
    predicted: LivePoint[];
  }

  /** A written stroke shown on top of the page until a scene with it arrives. */
  interface WaitingStroke {
    noteKey: string;
    pageIndex: number;
    op: FillOp;
  }

  /** A page the view draws, or prepares a scene for. */
  interface PageSlot {
    ref: PageRef;
    renderer: PageRenderer;
    /** The scene on screen and what it was built from; null until the first one is ready. */
    shown: { inputs: SceneInputs; scene: PageScene } | null;
    /** What the latest scene asked for was built from, whether it is ready, pending or failed. */
    latest: SceneInputs | null;
    /** Counts the scenes asked for; one that finishes after a newer request is dropped. */
    generation: number;
    failures: GeometryFailure[];
    /** The latest scene could not be prepared. */
    hasFailed: boolean;
    pdfRequestsInFlight: number;
    /** The zoom its PDF pages were last rendered for, or null before. */
    pdfZoom: number | null;
    /**
     * The PDF pages the next scene waits for, while they render. A page prepared off screen asks
     * for them in the background; it asks again in front once it is on screen.
     */
    waitingPdf: { open: OpenNote; scene: PageScene; scale: number } | null;
  }

  /** The pages placed in the view, by `pageKey`, and their boxes. */
  interface ViewLayout {
    keys: string[];
    stack: PageStack;
  }

  /** A page under the pointer, with the scene it shows. */
  interface PageTarget {
    key: string;
    ref: PageRef;
    open: OpenNote;
    page: Page;
    scene: PageScene;
  }

  const EMPTY_LAYOUT: ViewLayout = { keys: [], stack: stackPages([], PAGE_GAP) };

  let container: HTMLDivElement;
  let canvas: HTMLCanvasElement;
  let inkGroup: HTMLDivElement;
  let settledInkCanvas: HTMLCanvasElement;
  let tailInkCanvas: HTMLCanvasElement;
  let liveInk: LiveInkLayer | null = null;
  let size = $state({ width: 0, height: 0 });
  let zoom = $state(0.3);
  /** CSS pixel of the top-left corner of the placed pages within the canvas. */
  let offset = $state<Offset>({ x: 0, y: 0 });
  /** Preparation progress of the pages being prepared, by `pageKey`. */
  let progress = $state<Record<string, number>>({});
  let hovered = $state<string | null>(null);
  /** The page `hovered` is on. */
  let hoveredKey: string | null = null;
  let lasso = $state.raw<Point[]>([]);
  /** The page the lasso or rectangle is drawn on. */
  let lassoKey: string | null = null;
  /** The page the selection was made on. */
  let selectionKey: string | null = null;
  let rectStart: Point | null = null;
  let lastSelectClick: { clientX: number; clientY: number } | null = null;
  let selectMenuOpen = $state(false);
  let selectMenuGroup: HTMLDivElement;
  let drag: { startX: number; startY: number; offsetX: number; offsetY: number } | null = null;
  /** One page at a time: the page last fitted to the view's width, with the crop setting. */
  let fittedPage = '';
  /** Continuous scrolling: the open notebooks the column was last fitted for. */
  let fittedDocument = '';
  let writing: InkStroke | null = null;
  /** The kind of pointer last pressed on the page, to tell a stylus long press from a click. */
  let lastPointerType = 'mouse';
  let waitingStrokes: WaitingStroke[] = [];
  /** A finished stroke moves from the live ink layer to the page canvas in the next paint. */
  let isInkHandoverPending = false;
  let isInkFrameQueued = false;
  const NO_PICTURES = new Map();

  /** Pages with a scene or one on the way, by `pageKey`. */
  const slots = new Map<string, PageSlot>();
  /** Counts changes to `slots`, for what is worked out from them. */
  let slotsRevision = $state(0);
  let layout = $state.raw<ViewLayout>(EMPTY_LAYOUT);
  /** One page at a time: the page on screen, which stays up while the next one is prepared. */
  let singleKey = $state<string | null>(null);
  /** Viewport sizes from pages' last scenes, to place pages that have none now (cropping). */
  const knownSizes = new Map<string, PageSize>();
  /** The crop settings `knownSizes` were measured with. */
  let knownSizesCrop = '';
  /**
   * Continuous scrolling: the page the view last made current, or scrolled to. The view scrolls to
   * the current page only when something else changes it.
   */
  let keyFromView: string | null = null;
  /** Continuous scrolling: the page showing the most of itself when the view last looked. */
  let lastMostVisibleKey: string | null = null;
  let isPaintQueued = false;
  let isPrerenderQueued = false;
  /** The `requestAnimationFrame` time of the last paint, which also drew pages ahead. */
  let lastPaintFrameTime = -1;
  /** 1 when the view last moved down the pages (scrolling, or turning pages), -1 when up. */
  let travel: 1 | -1 = 1;
  /** Where `travel` was last measured from: the view's top, or the current page one at a time. */
  let lastViewTop: number | null = null;
  let lastPreparedPage: number | null = null;
  let isZoomSettled = true;
  let zoomSettleTimer: ReturnType<typeof setTimeout> | undefined;
  let scrollTarget: Offset | null = null;
  let scrollFrame = 0;

  const tools: { id: Exclude<Tool, 'select'>; label: string; key: string; icon: typeof Hand }[] =
    $derived([
      { id: 'pan', label: i18n.m.pageView.move, key: 'V', icon: Hand },
      { id: 'pen', label: i18n.m.panels.write, key: 'P', icon: PenLine },
      { id: 'erase', label: i18n.m.pageView.erase, key: 'E', icon: Eraser },
    ]);
  const SELECT_MODES: { id: SelectMode; label: string; icon: typeof MousePointer2 }[] = $derived([
    { id: 'click', label: i18n.m.pageView.click, icon: MousePointer2 },
    { id: 'lasso', label: i18n.m.pageView.lasso, icon: Lasso },
    { id: 'rectangle', label: i18n.m.pageView.rectangle, icon: SquareDashed },
  ]);
  const activeSelectMode = $derived(
    SELECT_MODES.find((mode) => mode.id === studio.selectMode) ?? SELECT_MODES[0],
  );

  const currentPageKey = $derived.by(() => {
    const ref = studio.pages[studio.currentPage];
    return ref ? pageKey(ref) : null;
  });
  const documentKey = $derived(studio.notes.map((open) => open.key).join('|'));

  $effect(() => {
    void [studio.tool, studio.selectMode];
    // Scrolling continuously changes the current page, which must not end a lasso being drawn.
    if (!studio.continuousScroll) void studio.currentPage;
    lastSelectClick = null;
    rectStart = null;
    lasso = [];
    lassoKey = null;
  });

  $effect(() => {
    if (!selectMenuOpen) return;
    const onOutsideDown = (event: PointerEvent) => {
      if (!selectMenuGroup?.contains(event.target as Node)) selectMenuOpen = false;
    };
    const onEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') selectMenuOpen = false;
    };
    window.addEventListener('pointerdown', onOutsideDown);
    window.addEventListener('keydown', onEscape);
    return () => {
      window.removeEventListener('pointerdown', onOutsideDown);
      window.removeEventListener('keydown', onEscape);
    };
  });

  $effect(() => {
    // The toolbar above can wrap onto another row (the pen options, a selection's buttons); the
    // page stays where it is on screen instead of jumping with the view's top edge.
    let viewTop: number | null = null;
    const observer = new ResizeObserver(([entry]) => {
      size = { width: entry.contentRect.width, height: entry.contentRect.height };
      const top = container.getBoundingClientRect().top;
      const shift = viewTop === null ? 0 : top - viewTop;
      viewTop = top;
      if (scrollTarget) scrollTarget = { ...scrollTarget, y: scrollTarget.y - shift };
      offset = clampOffset({ x: offset.x, y: offset.y - shift });
    });
    observer.observe(container);
    liveInk = new LiveInkLayer(settledInkCanvas, tailInkCanvas, inkGroup);
    return () => {
      observer.disconnect();
      clearTimeout(zoomSettleTimer);
      cancelAnimationFrame(scrollFrame);
    };
  });

  $effect(() => () => {
    for (const slot of slots.values()) slot.renderer.release();
  });

  /**
   * Keep the pages in view like a document viewer: pages narrower (or shorter) than the view are
   * centred, larger ones can be scrolled up to `FIT_PADDING` past their edges.
   */
  function clampAxis(position: number, pageLength: number, viewLength: number): number {
    const fitsInView = pageLength + 2 * FIT_PADDING <= viewLength;
    if (fitsInView) return (viewLength - pageLength) / 2;
    return Math.min(FIT_PADDING, Math.max(viewLength - pageLength - FIT_PADDING, position));
  }

  function clampOffset(candidate: Offset, atZoom = zoom): Offset {
    const { stack } = layout;
    if (!layout.keys.length || !size.width) return candidate;
    return {
      x: clampAxis(candidate.x, stack.width * atZoom, size.width),
      y: clampAxis(candidate.y, stack.height * atZoom, size.height),
    };
  }

  function stopScrollAnimation() {
    cancelAnimationFrame(scrollFrame);
    scrollTarget = null;
  }

  function boxSize(box: Rect): PageSize {
    return { width: box.right - box.left, height: box.bottom - box.top };
  }

  function boxOf(placed: ViewLayout, key: string | null): Rect | null {
    if (key === null) return null;
    const index = placed.keys.indexOf(key);
    return index === -1 ? null : placed.stack.boxes[index];
  }

  /** The view in page units of the placed pages. */
  function viewRect(): Rect {
    return {
      left: -offset.x / zoom,
      top: -offset.y / zoom,
      right: (size.width - offset.x) / zoom,
      bottom: (size.height - offset.y) / zoom,
    };
  }

  /** Indices in the layout of the pages on screen. */
  function pagesOnScreen(): number[] {
    const view = viewRect();
    return pagesWithin(layout.stack, view.top, view.bottom);
  }

  /** The CSS pixel of a placed page's top-left corner within the canvas. */
  function pageOrigin(key: string): Offset {
    const box = boxOf(layout, key);
    if (!box) return offset;
    return { x: offset.x + box.left * zoom, y: offset.y + box.top * zoom };
  }

  /** A box of the layout in CSS pixels within the view, and its visible part's centre. */
  function screenBox(box: Rect) {
    const { width, height } = boxSize(box);
    const screen = {
      left: offset.x + box.left * zoom,
      top: offset.y + box.top * zoom,
      width: width * zoom,
      height: height * zoom,
    };
    const visibleLeft = Math.max(0, screen.left);
    const visibleTop = Math.max(0, screen.top);
    const visibleRight = Math.min(size.width, screen.left + screen.width);
    const visibleBottom = Math.min(size.height, screen.top + screen.height);
    return {
      ...screen,
      centreX: (visibleLeft + visibleRight) / 2,
      centreY: (visibleTop + visibleBottom) / 2,
    };
  }

  /** The page the view fits: the current page when scrolling continuously, else the one shown. */
  function fittedKey(): string | null {
    return studio.continuousScroll ? currentPageKey : singleKey;
  }

  function fit() {
    const key = fittedKey();
    const box = boxOf(layout, key);
    if (!key || !box || !size.width) return;
    stopScrollAnimation();
    const { width, height } = boxSize(box);
    const fitted = Math.min(
      (size.width - 2 * FIT_PADDING) / width,
      (size.height - 2 * FIT_PADDING) / height,
    );
    zoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, fitted));
    offset = clampOffset({ x: 0, y: (size.height - height * zoom) / 2 - box.top * zoom });
    noteScrolledTo(key);
  }

  /** The zoom at which `width` page units fill the view's width (the current zoom before layout). */
  function fitWidthZoom(width: number): number {
    if (!size.width) return zoom;
    return Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, (size.width - 2 * FIT_PADDING) / width));
  }

  /** Fit the widest page to the view's width, with the fitted page's top at the top. */
  function fitWidth() {
    const key = fittedKey();
    const box = boxOf(layout, key);
    if (!key || !box || !size.width) return;
    stopScrollAnimation();
    zoom = fitWidthZoom(layout.stack.width);
    offset = clampOffset({ x: 0, y: FIT_PADDING - box.top * zoom });
    noteScrolledTo(key);
  }

  /** Continuous scrolling: show a page's top at the top of the view. */
  function scrollToPage(key: string) {
    const box = boxOf(layout, key);
    if (!box) return;
    stopScrollAnimation();
    offset = clampOffset({ x: offset.x, y: FIT_PADDING - box.top * zoom });
    noteScrolledTo(key);
  }

  /**
   * Continuous scrolling: `key` is the current page now, even when another page shows more of
   * itself (the last pages cannot all scroll to the top). Scrolling on hands the choice back.
   */
  function noteScrolledTo(key: string) {
    keyFromView = key;
    const index = mostVisiblePage(layout.stack, viewRect());
    lastMostVisibleKey = index === null ? null : layout.keys[index];
  }

  /** The size a page takes in the view: its scene's viewport, or its last known size. */
  function placedSize(key: string, page: Page | undefined): PageSize {
    const scene = slots.get(key)?.shown?.scene;
    if (scene) return boxSize(scene.viewport);
    return knownSizes.get(key) ?? { width: page?.width ?? 0, height: page?.height ?? 0 };
  }

  /** Every page when scrolling continuously, else the page shown. */
  function buildLayout(): ViewLayout {
    if (!studio.continuousScroll) {
      const scene = singleKey ? slots.get(singleKey)?.shown?.scene : null;
      if (!singleKey || !scene) return EMPTY_LAYOUT;
      return { keys: [singleKey], stack: stackPages([boxSize(scene.viewport)], PAGE_GAP) };
    }
    const keys = studio.pages.map(pageKey);
    const sizes = studio.pages.map((ref, index) =>
      placedSize(keys[index], studio.pageOf(ref)?.page),
    );
    return { keys, stack: stackPages(sizes, PAGE_GAP) };
  }

  /**
   * Place the pages again. A page that is in both layouts, the current one first, stays where it
   * is on screen while pages above it change size or come and go.
   */
  function updateLayout() {
    untrack(() => {
      const next = buildLayout();
      const anchorKey = [currentPageKey, singleKey].find(
        (key) => boxOf(layout, key) && boxOf(next, key),
      );
      const before = boxOf(layout, anchorKey ?? null);
      const after = boxOf(next, anchorKey ?? null);
      layout = next;
      const shift =
        before && after
          ? { x: (before.left - after.left) * zoom, y: (before.top - after.top) * zoom }
          : { x: 0, y: 0 };
      offset = clampOffset({ x: offset.x + shift.x, y: offset.y + shift.y });
      // A drag and an eased scroll in progress move with the pages, or their next step undoes this.
      if (drag)
        drag = { ...drag, offsetX: drag.offsetX + shift.x, offsetY: drag.offsetY + shift.y };
      if (scrollTarget) scrollTarget = { x: scrollTarget.x + shift.x, y: scrollTarget.y + shift.y };
    });
  }

  $effect(() => {
    void [studio.continuousScroll, singleKey, slotsRevision, studio.notes];
    void studio.pages.map(pageKey);
    updateLayout();
  });

  /** Continuous scrolling: fit the column to the view's width when other notebooks open. */
  $effect(() => {
    const key = documentKey;
    if (!studio.continuousScroll || !size.width || !layout.keys.length) return;
    untrack(() => {
      if (key === fittedDocument) return;
      fittedDocument = key;
      fitWidth();
    });
  });

  /** Continuous scrolling: a page chosen elsewhere (page list, keys, menu) is scrolled to. */
  $effect(() => {
    const key = currentPageKey;
    void layout;
    if (!studio.continuousScroll || !key) return;
    untrack(() => {
      if (key !== keyFromView) scrollToPage(key);
    });
  });

  /** Continuous scrolling: the page showing the most of itself becomes the current page. */
  $effect(() => {
    if (!studio.continuousScroll) return;
    const index = mostVisiblePage(layout.stack, viewRect());
    if (index === null) return;
    const key = layout.keys[index];
    untrack(() => {
      if (key === lastMostVisibleKey) return;
      lastMostVisibleKey = key;
      keyFromView = key;
      studio.currentPage = index;
    });
  });

  /** Switch between continuous scrolling and one page at a time, keeping the current page put. */
  function setContinuousScroll(isContinuous: boolean) {
    const key = currentPageKey;
    // One page at a time, the page on screen can still be the last one while the current loads.
    const shownKey = singleKey;
    stopScrollAnimation();
    if (isContinuous) {
      fittedDocument = documentKey;
    } else {
      const hasScene = key !== null && slots.get(key)?.shown;
      singleKey = hasScene ? key : null;
      if (hasScene) fittedPage = `${key}/${studio.settings.crop.enabled}`;
    }
    studio.setContinuousScroll(isContinuous);
    updateLayout();
    if (!isContinuous || !key) return;
    if (key === shownKey) noteScrolledTo(key);
    else scrollToPage(key);
  }

  /** The pages to have scenes for, as "first:last" positions, which changes less than the view. */
  const preparedRange = $derived.by(() => {
    if (!studio.continuousScroll) {
      const current = studio.currentPage;
      if (lastPreparedPage !== null && current !== lastPreparedPage) {
        travel = current > lastPreparedPage ? 1 : -1;
      }
      lastPreparedPage = current;
      return rangeAround(current, current);
    }
    const view = viewRect();
    if (lastViewTop !== null && view.top !== lastViewTop) travel = view.top > lastViewTop ? 1 : -1;
    lastViewTop = view.top;
    const onScreen = pagesOnScreen();
    if (!onScreen.length) {
      const nearest = pageNearest(layout.stack, view.top);
      if (nearest === null) return '';
      onScreen.push(nearest);
    }
    return rangeAround(onScreen[0], onScreen.at(-1)!);
  });

  /** Positions `first` to `last` widened by the pages prepared ahead and behind, as "first:last". */
  function rangeAround(first: number, last: number): string {
    const before = travel > 0 ? PREPARED_PAGES_BEHIND : PREPARED_PAGES_AHEAD;
    const after = travel > 0 ? PREPARED_PAGES_AHEAD : PREPARED_PAGES_BEHIND;
    const end = studio.pages.length - 1;
    return `${Math.max(0, first - before)}:${Math.min(end, last + after)}`;
  }

  /** Order in which pages are prepared and drawn ahead: nearest the current page, ahead first. */
  function preparationRank(position: number, current: number): number {
    const steps = (position - current) * travel;
    return steps >= 0 ? steps : 0.5 - steps;
  }

  function rangePositions(range: string, margin: number): number[] {
    if (!range) return [];
    const [first, last] = range.split(':').map(Number);
    const positions: number[] = [];
    const end = Math.min(studio.pages.length - 1, last + margin);
    for (let position = Math.max(0, first - margin); position <= end; position++) {
      positions.push(position);
    }
    return positions;
  }

  /**
   * Whether a page's scene would come out the same. The erased objects are a set for the whole
   * notebook, so only the page's own objects are compared: erasing on one page leaves the others.
   */
  function sameInputs(first: SceneInputs, second: SceneInputs): boolean {
    const isSamePage =
      first.pageKey === second.pageKey &&
      first.settingsKey === second.settingsKey &&
      first.objects === second.objects;
    if (!isSamePage) return false;
    if (first.removed === second.removed) return true;
    return first.objects.every(
      (object) => first.removed.has(object.uuid) === second.removed.has(object.uuid),
    );
  }

  // Prepare the scenes of the pages on screen and next to them whenever a page, the settings or
  // the removals change; drop the scenes of pages scrolled far away.
  $effect(() => {
    const settings = $state.snapshot(studio.settings);
    const settingsKey = `${JSON.stringify(settings)}|fonts:${userFonts.revision}`;
    const cropKey = JSON.stringify(settings.crop);
    const range = preparedRange;
    const wanted = new Set<string>();
    const current = untrack(() => studio.currentPage);
    const positions = rangePositions(range, 0).sort(
      (first, second) => preparationRank(first, current) - preparationRank(second, current),
    );
    for (const position of positions) {
      const ref = studio.pages[position];
      const found = ref ? studio.pageOf(ref) : null;
      if (!ref || !found) continue;
      const key = pageKey(ref);
      wanted.add(key);
      const inputs: SceneInputs = {
        pageKey: key,
        settingsKey,
        removed: studio.removedFor(ref.noteKey),
        objects: found.page.objects,
      };
      untrack(() => prepare(key, ref, found.open, found.page, inputs, settings));
    }
    untrack(() => {
      if (cropKey !== knownSizesCrop) {
        knownSizes.clear();
        knownSizesCrop = cropKey;
      }
      const kept = new Set(
        rangePositions(range, KEPT_MARGIN_PAGES).map((position) => pageKey(studio.pages[position])),
      );
      dropSlots(kept);
      if (studio.continuousScroll || currentPageKey === null) return;
      const current = slots.get(currentPageKey);
      // The page turned to is not placed, so painting does not promote its PDF pages.
      if (current) promoteWaitingPdf(current);
      const isReady = current?.shown && current.latest === current.shown.inputs;
      if (isReady && singleKey !== currentPageKey) showSingle(currentPageKey, settings);
    });
  });

  /** Forget the scenes of pages not in `kept`, the page on screen and the page written on. */
  function dropSlots(kept: ReadonlySet<string>) {
    let droppedAny = false;
    for (const [key, slot] of slots) {
      const isOnScreen = !studio.continuousScroll && key === singleKey;
      if (kept.has(key) || isOnScreen || key === writing?.key) continue;
      slot.generation++;
      slot.renderer.release();
      slots.delete(key);
      delete progress[key];
      droppedAny = true;
    }
    if (droppedAny) slotsRevision++;
  }

  /** The zoom a newly prepared page will show at, for rendering its PDF page sharp enough. */
  function shownZoom(key: string, scene: PageScene): number {
    if (studio.continuousScroll) return zoom;
    const fitKey = `${key}/${studio.settings.crop.enabled}`;
    return fitKey === fittedPage ? zoom : fitWidthZoom(boxSize(scene.viewport).width);
  }

  /** Ask for a page's scene unless the one shown or on the way was built from the same inputs. */
  function prepare(
    key: string,
    ref: PageRef,
    open: OpenNote,
    page: Page,
    inputs: SceneInputs,
    settings: ViewSettings,
  ) {
    let slot = slots.get(key);
    if (!slot) {
      slot = {
        ref,
        renderer: new PageRenderer(requestPaint),
        shown: null,
        latest: null,
        generation: 0,
        failures: [],
        hasFailed: false,
        pdfRequestsInFlight: 0,
        pdfZoom: null,
        waitingPdf: null,
      };
      slots.set(key, slot);
    }
    slot.ref = ref;
    if (slot.latest && sameInputs(slot.latest, inputs)) return;
    const preparing = slot;
    const run = ++preparing.generation;
    preparing.latest = inputs;
    const isLatest = () => slots.get(key) === preparing && run === preparing.generation;
    progress[key] = 0;
    prepareScene(studio.geometry, open, page, settings, inputs.removed, 'pieces', {
      onProgress: (fraction) => {
        if (isLatest()) progress[key] = fraction;
      },
    })
      .then(async (result) => {
        if (!isLatest()) return;
        const ratio = window.devicePixelRatio || 1;
        // A page shows once its PDF page is ready, so it never shows its ink first and its PDF
        // page a moment later. One page at a time, the previous page stays up meanwhile.
        const pageZoom = shownZoom(key, result.scene);
        const scale = pageZoom * ratio;
        // Pages prepared ahead must not hold up the PDF pages of the one being looked at.
        const priority = isOnScreen(key) ? 'view' : 'background';
        preparing.waitingPdf = { open, scene: result.scene, scale };
        const pdfProblems = await preparePdfPages(open, result.scene, scale, {
          priority,
          matchWidth: true,
        });
        if (preparing.waitingPdf?.scene === result.scene) preparing.waitingPdf = null;
        if (!isLatest()) return;
        preparing.pdfZoom = pageZoom;
        showScene(key, preparing, inputs, result, pdfProblems, settings);
      })
      .catch((error: Error) => {
        if (!isLatest()) return;
        delete progress[key];
        preparing.hasFailed = true;
        slotsRevision++;
        studio.report('error', () =>
          i18n.m.pageView.drawFailed(studio.pageLabel(ref), error.message),
        );
      });
  }

  function showScene(
    key: string,
    slot: PageSlot,
    inputs: SceneInputs,
    result: SceneResult,
    pdfProblems: string[],
    settings: ViewSettings,
  ) {
    slot.renderer.setScene(result.scene, sceneChange(slot.shown, inputs, result.scene));
    slot.shown = { inputs, scene: result.scene };
    slot.failures = result.failures;
    slot.hasFailed = false;
    knownSizes.set(key, boxSize(result.scene.viewport));
    delete progress[key];
    const shownUuids = new Set(inputs.objects.map((object) => object.uuid));
    waitingStrokes = waitingStrokes.filter((stroke) => !shownUuids.has(stroke.op.uuid));
    const open = studio.note(slot.ref.noteKey);
    const fileName = open?.fileName ?? '';
    for (const path of result.missingPictures) {
      studio.report('error', () => i18n.m.pageView.picture(fileName, path));
    }
    for (const problem of pdfProblems)
      studio.report('error', () => i18n.m.pageView.pdf(fileName, problem));
    slotsRevision++;
    if (!studio.continuousScroll && key === currentPageKey) showSingle(key, settings);
    requestPaint();
  }

  /** One page at a time: show a prepared page, fitted to the width the first time it shows. */
  function showSingle(key: string, settings: ViewSettings) {
    const fitKey = `${key}/${settings.crop.enabled}`;
    singleKey = key;
    updateLayout();
    if (fitKey !== fittedPage) {
      fittedPage = fitKey;
      fitWidth();
    }
    prefetchNeighbourPdfPages(settings);
  }

  // Show a rescaled page while zooming and a sharp one once the zoom settles.
  $effect(() => {
    void zoom;
    isZoomSettled = false;
    clearTimeout(zoomSettleTimer);
    zoomSettleTimer = setTimeout(() => {
      isZoomSettled = true;
      requestPaint();
      for (const index of pagesOnScreen()) requestPdfPages(layout.keys[index]);
    }, ZOOM_SETTLE_MS);
  });

  // Any visual change asks for one paint in the next animation frame.
  $effect(() => {
    void [layout, slotsRevision, zoom, offset, size, hovered, lasso, studio.selection, studio.tool];
    requestPaint();
  });

  /**
   * One page at a time: render the PDF pages of the pages before and after the current one at the
   * zoom they open at (fitted to the view's width), so turning the page does not wait for them.
   * Cropped pages open a little larger and may still wait for a sharper rendering.
   */
  function prefetchNeighbourPdfPages(settings: ViewSettings) {
    const ratio = window.devicePixelRatio || 1;
    for (const index of [studio.currentPage + 1, studio.currentPage - 1]) {
      const ref = studio.pages[index];
      const found = ref ? studio.pageOf(ref) : null;
      if (!found?.page.pdf) continue;
      const scale = fitWidthZoom(found.page.width) * ratio;
      prefetchPdfPage(found.open, found.page, settings, scale);
    }
  }

  /**
   * Render a shown page's PDF page as sharp as the settled zoom needs, then redraw the page with
   * it. The scene's preparation reports problems; this runs again on every zoom.
   */
  function requestPdfPages(key: string) {
    const slot = slots.get(key);
    const shownScene = slot?.shown?.scene;
    const open = slot ? studio.note(slot.ref.noteKey) : undefined;
    if (!slot || !shownScene || !open) return;
    const ops = pdfPagesOf(shownScene);
    if (!ops.length) return;
    const pictures = picturesFor(open.key);
    const bitmapWidth = (op: PdfPageOp) =>
      pictures.get(pdfPictureKey(op.path, op.pageIndex))?.width ?? 0;
    const widthsBefore = ops.map(bitmapWidth);
    const scale = zoom * (window.devicePixelRatio || 1);
    slot.pdfZoom = zoom;
    slot.pdfRequestsInFlight++;
    void preparePdfPages(open, shownScene, scale, { priority: 'view', matchWidth: true }).then(
      () => {
        slot.pdfRequestsInFlight--;
        if (slot.shown?.scene !== shownScene) return;
        const sharper = ops.filter((op, index) => bitmapWidth(op) !== widthsBefore[index]);
        if (!sharper.length) return;
        slot.renderer.setScene(shownScene, {
          kind: 'objects',
          dirty: sharper.map((op) => op.rect),
        });
        requestPaint();
      },
    );
  }

  function requestPaint() {
    if (isPaintQueued) return;
    isPaintQueued = true;
    requestAnimationFrame((time) => {
      lastPaintFrameTime = time;
      paint();
    });
  }

  /** Go on drawing pages ahead in the next frame, without repainting the view. */
  function requestPrerender() {
    if (isPrerenderQueued) return;
    isPrerenderQueued = true;
    requestAnimationFrame((time) => {
      isPrerenderQueued = false;
      // A paint this frame drew pages ahead already, and asks again if it did not finish.
      if (time === lastPaintFrameTime || isPaintQueued) return;
      // One page at a time, a page turned to but not ready yet goes first; it paints when ready.
      const isTurnPending = !studio.continuousScroll && currentPageKey !== singleKey;
      if (isTurnPending) return;
      prerenderPages(startFrameBudget());
    });
  }

  /**
   * Draw the tiles of prepared pages off screen with the frame's time left, nearest the current
   * page first and ahead before behind, so they show finished when they come into view. Pages
   * drawn ahead take at most `PRERENDER_MEMORY_SHARE` of the tile memory with the pages on screen,
   * so they never push each other out.
   */
  function prerenderPages(budget: FrameBudget) {
    if (!isZoomSettled || writing) return;
    const { ratio } = devicePixels();
    const shownKeys = studio.continuousScroll
      ? pagesOnScreen().map((index) => layout.keys[index])
      : [singleKey];
    let bytes = 0;
    for (const key of shownKeys) {
      const scene = key ? slots.get(key)?.shown?.scene : undefined;
      if (scene) bytes += pageTileBytes(scene, zoom * ratio);
    }
    const current = studio.currentPage;
    const waiting: { slot: PageSlot; scene: PageScene; key: string; position: number }[] = [];
    for (const [key, slot] of slots) {
      const scene = slot.shown?.scene;
      if (!scene || shownKeys.includes(key)) continue;
      const position = studio.pages.findIndex((ref) => pageKey(ref) === key);
      if (position >= 0) waiting.push({ slot, scene, key, position });
    }
    waiting.sort(
      (first, second) =>
        preparationRank(first.position, current) - preparationRank(second.position, current),
    );
    for (const { slot, scene, key, position } of waiting) {
      const scale = (studio.continuousScroll ? zoom : shownZoom(key, scene)) * ratio;
      bytes += pageTileBytes(scene, scale);
      if (bytes > TILE_MEMORY_BYTES * PRERENDER_MEMORY_SHARE) return;
      const frame = { scene, pictures: picturesFor(slot.ref.noteKey), scale, budget };
      const isAbove = studio.continuousScroll && position < current;
      if (!slot.renderer.prerender(frame, isAbove)) {
        requestPrerender();
        return;
      }
    }
  }

  function devicePixels() {
    const ratio = window.devicePixelRatio || 1;
    return {
      ratio,
      width: Math.round(size.width * ratio),
      height: Math.round(size.height * ratio),
    };
  }

  /** A placed page's top-left corner in device pixels. Whole numbers keep the copy sharp. */
  function deviceOrigin(key: string, ratio: number): Offset {
    const origin = pageOrigin(key);
    return { x: Math.round(origin.x * ratio), y: Math.round(origin.y * ratio) };
  }

  /** Page units of a placed page to the canvases' device pixels, as the page renderer draws them. */
  function inkTransform(key: string, viewport: Rect): InkTransform {
    const { ratio } = devicePixels();
    const origin = deviceOrigin(key, ratio);
    const scale = zoom * ratio;
    return {
      scale,
      offsetX: origin.x - viewport.left * scale,
      offsetY: origin.y - viewport.top * scale,
    };
  }

  /** Render a page's waiting PDF pages ahead of those of pages prepared off screen. */
  function promoteWaitingPdf(slot: PageSlot) {
    if (!slot.waitingPdf) return;
    const { open, scene, scale } = slot.waitingPdf;
    void preparePdfPages(open, scene, scale, { priority: 'view', matchWidth: true });
  }

  /** Whether a page is on screen: placed in the view scrolling, or the current page one at a time. */
  function isOnScreen(key: string): boolean {
    if (!studio.continuousScroll) return key === currentPageKey;
    return pagesOnScreen().some((index) => layout.keys[index] === key);
  }

  /** Pages on screen, the one nearest the middle of the view first, as it renders first. */
  function pagesByDistance(): number[] {
    const view = viewRect();
    const middle = (view.top + view.bottom) / 2;
    const distance = (index: number) => {
      const box = layout.stack.boxes[index];
      return Math.abs((box.top + box.bottom) / 2 - middle);
    };
    return pagesOnScreen().sort((first, second) => distance(first) - distance(second));
  }

  function paint() {
    isPaintQueued = false;
    const { ratio, width, height } = devicePixels();
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    const context = canvas.getContext('2d')!;
    if (isInkHandoverPending) {
      // The page canvas shows the finished stroke from this frame on.
      isInkHandoverPending = false;
      if (!writing) liveInk?.clear();
    }
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.clearRect(0, 0, width, height);
    const budget = startFrameBudget();
    const nearestFirst = pagesByDistance();
    // Every sheet first, top to bottom, so no sheet's shadow falls on a neighbour's ink.
    for (const index of [...nearestFirst].sort((first, second) => first - second)) {
      const key = layout.keys[index];
      const scene = slots.get(key)?.shown?.scene;
      const placed = scene ? boxSize(scene.viewport) : boxSize(layout.stack.boxes[index]);
      const paper = { width: placed.width * zoom * ratio, height: placed.height * zoom * ratio };
      drawPaper(context, deviceOrigin(key, ratio), paper, ratio);
    }
    const painted: { renderer: PageRenderer; frame: ViewFrame }[] = [];
    // One page at a time, the page turned to shows once it is ready.
    let isScreenFinished = studio.continuousScroll || currentPageKey === singleKey;
    for (const index of nearestFirst) {
      const key = layout.keys[index];
      const origin = deviceOrigin(key, ratio);
      const slot = slots.get(key);
      const scene = slot?.shown?.scene;
      if (slot) promoteWaitingPdf(slot);
      if (!slot || !scene) {
        isScreenFinished = false;
        continue;
      }
      const pictures = picturesFor(slot.ref.noteKey);
      const pdfOps = pdfPagesOf(scene);
      const isPdfBitmapDropped = pdfOps.some(
        (op) => !pictures.has(pdfPictureKey(op.path, op.pageIndex)),
      );
      // A page off screen when the zoom settled still has PDF pages rendered for the old zoom.
      const isPdfForOtherZoom = pdfOps.length > 0 && isZoomSettled && slot.pdfZoom !== zoom;
      const needsPdfPages = isPdfBitmapDropped || isPdfForOtherZoom;
      if (needsPdfPages && slot.pdfRequestsInFlight === 0) requestPdfPages(key);
      const { noteKey, pageIndex } = slot.ref;
      const frame: ViewFrame = {
        scene,
        pictures,
        pixelRatio: ratio,
        scale: zoom * ratio,
        origin,
        highlighted: highlightedOn(key),
        lasso: key === lassoKey ? lasso : [],
        drawOverlay: (overlay) => drawWaiting(overlay, noteKey, pageIndex, scene),
        budget,
      };
      if (!slot.renderer.paint(context, frame, isZoomSettled)) isScreenFinished = false;
      painted.push({ renderer: slot.renderer, frame });
    }
    // Tiles outside the view only get the time every page's visible tiles left.
    for (const { renderer, frame } of painted) renderer.prepareMargin(frame);
    // Drawing ahead waits until the screen is finished, so it never holds up what is looked at
    // (a page jumped to, whose PDF pages are still rendering). A paint follows that finishing.
    if (isScreenFinished) prerenderPages(budget);
    // The view moved while writing (a wheel, a resize): the live stroke follows it.
    if (writing) drawLiveInk();
  }

  /** The objects outlined on a page: the selection made on it, and the stroke the eraser is over. */
  function highlightedOn(key: string): ReadonlySet<string> {
    const highlighted = new Set(key === selectionKey ? studio.selection : []);
    if (hovered && hoveredKey === key && studio.tool === 'erase') highlighted.add(hovered);
    return highlighted;
  }

  /** Written strokes the page does not have yet. */
  function drawWaiting(
    context: CanvasRenderingContext2D,
    noteKey: string,
    pageIndex: number,
    scene: PageScene,
  ) {
    for (const stroke of waitingStrokes) {
      if (stroke.noteKey !== noteKey || stroke.pageIndex !== pageIndex) continue;
      drawOp(context, stroke.op, { scale: zoom, pictures: NO_PICTURES }, scene);
    }
  }

  function requestInkFrame() {
    if (isInkFrameQueued) return;
    isInkFrameQueued = true;
    requestAnimationFrame(() => {
      isInkFrameQueued = false;
      drawLiveInk();
    });
  }

  function drawLiveInk() {
    if (!writing || !liveInk) return;
    const { width, height } = devicePixels();
    liveInk.draw(inkTransform(writing.key, writing.viewport), width, height, writing.predicted);
  }

  function samplePoint(event: PointerEvent, stroke: InkStroke): InkPoint {
    const origin = pageOrigin(stroke.key);
    const sample = {
      x: (event.clientX - stroke.bounds.left - origin.x) / zoom + stroke.viewport.left,
      y: (event.clientY - stroke.bounds.top - origin.y) / zoom + stroke.viewport.top,
      pressure: event.pressure,
      pointerType: event.pointerType,
      timeMs: event.timeStamp,
    };
    return inkPoint(sample, stroke.startMs, stroke.brush);
  }

  function addInkPoint(event: PointerEvent) {
    if (!writing) return;
    const point = samplePoint(event, writing);
    writing.points.push(point);
    liveInk?.add(point);
  }

  function startStroke(event: PointerEvent, target: PageTarget) {
    if (!liveInk) return;
    // A stroke finished this frame moves to the page canvas first, so it never blinks out.
    if (isInkHandoverPending) paint();
    const settings = $state.snapshot(studio.settings);
    const pen = $state.snapshot(studio.pen);
    const brush = noteBrush(target.open.source, target.open.note, pen.kind);
    const colour = pagePainter(target.page, settings)(strokeArgb(pen), 'ink');
    const isPencil = pen.kind === ObjectKind.Pencil;
    writing = {
      key: target.key,
      noteKey: target.ref.noteKey,
      pageIndex: target.ref.pageIndex,
      viewport: target.scene.viewport,
      uuid: crypto.randomUUID(),
      pen,
      brush,
      colour,
      startMs: event.timeStamp,
      createdMs: Date.now(),
      points: [],
      pointerId: event.pointerId,
      bounds: canvas.getBoundingClientRect(),
      predicted: [],
    };
    const first = samplePoint(event, writing);
    const template = strokeObject({
      uuid: writing.uuid,
      pen,
      brush,
      points: [first],
      createdMs: 0,
    });
    // Drawn opaque; the layer's opacity gives the ink's alpha (and the pencil's average grain).
    const opacity = colour.a * (isPencil ? PENCIL_GRAIN_MEAN : 1);
    liveInk.start(
      liveOutline(template, settings.widthScale),
      cssColor({ ...colour, a: 1 }),
      opacity,
    );
    writing.points.push(first);
    liveInk.add(first);
    requestInkFrame();
  }

  function finishStroke() {
    const stroke = writing;
    writing = null;
    const rings = liveInk?.finish();
    if (!stroke || !rings || stroke.points.length === 0) {
      liveInk?.clear();
      return;
    }
    const object = strokeObject({
      uuid: stroke.uuid,
      pen: stroke.pen,
      brush: stroke.brush,
      points: stroke.points,
      createdMs: stroke.createdMs,
    });
    waitingStrokes = [
      ...waitingStrokes,
      {
        noteKey: stroke.noteKey,
        pageIndex: stroke.pageIndex,
        op: {
          kind: 'fill',
          uuid: stroke.uuid,
          rings,
          color: stroke.colour,
          grain: object.kind === ObjectKind.Pencil,
          layer: '',
        },
      },
    ];
    isInkHandoverPending = true;
    requestPaint();
    studio.addStroke(stroke.noteKey, stroke.pageIndex, object);
  }

  /** A placed page with the scene it shows, or null while it has none. */
  function pageTarget(key: string | null): PageTarget | null {
    const slot = key === null ? undefined : slots.get(key);
    const scene = slot?.shown?.scene;
    const found = slot ? studio.pageOf(slot.ref) : null;
    if (key === null || !slot || !scene || !found) return null;
    return { key, ref: slot.ref, scene, ...found };
  }

  /** The page under the pointer, or the nearest one when the pointer is between pages. */
  function pageUnder(event: MouseEvent): PageTarget | null {
    const bounds = canvas.getBoundingClientRect();
    const index = pageNearest(layout.stack, (event.clientY - bounds.top - offset.y) / zoom);
    return index === null ? null : pageTarget(layout.keys[index]);
  }

  function toPage(event: MouseEvent, target: PageTarget): Point {
    const bounds = canvas.getBoundingClientRect();
    const origin = pageOrigin(target.key);
    const { viewport } = target.scene;
    return [
      (event.clientX - bounds.left - origin.x) / zoom + viewport.left,
      (event.clientY - bounds.top - origin.y) / zoom + viewport.top,
    ];
  }

  function zoomAt(factor: number, cssX: number, cssY: number) {
    stopScrollAnimation();
    const next = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, zoom * factor));
    const anchored = {
      x: cssX - ((cssX - offset.x) * next) / zoom,
      y: cssY - ((cssY - offset.y) * next) / zoom,
    };
    offset = clampOffset(anchored, next);
    zoom = next;
  }

  function wheelPixels(event: WheelEvent): Offset {
    const unit =
      event.deltaMode === WheelEvent.DOM_DELTA_LINE
        ? WHEEL_LINE_PIXELS
        : event.deltaMode === WheelEvent.DOM_DELTA_PAGE
          ? size.height
          : 1;
    // Shift turns a vertical wheel into horizontal scrolling, as in other apps.
    const isShiftScroll = event.shiftKey && event.deltaX === 0;
    return isShiftScroll
      ? { x: event.deltaY * unit, y: 0 }
      : { x: event.deltaX * unit, y: event.deltaY * unit };
  }

  function animateScroll() {
    cancelAnimationFrame(scrollFrame);
    let last = performance.now();
    const step = (now: number) => {
      if (!scrollTarget) return;
      const share = 1 - Math.pow(1 - SCROLL_EASING, (now - last) / FRAME_MS);
      last = now;
      const next = {
        x: offset.x + (scrollTarget.x - offset.x) * share,
        y: offset.y + (scrollTarget.y - offset.y) * share,
      };
      const isClose =
        Math.abs(scrollTarget.x - next.x) < 0.5 && Math.abs(scrollTarget.y - next.y) < 0.5;
      offset = isClose ? scrollTarget : next;
      if (isClose) scrollTarget = null;
      else scrollFrame = requestAnimationFrame(step);
    };
    scrollFrame = requestAnimationFrame(step);
  }

  function onWheel(event: WheelEvent) {
    event.preventDefault();
    const delta = wheelPixels(event);
    if (event.ctrlKey || event.metaKey) {
      // Touchpad pinches arrive as ctrl+wheel too.
      const bounds = canvas.getBoundingClientRect();
      zoomAt(
        Math.exp(-delta.y * WHEEL_ZOOM_RATE),
        event.clientX - bounds.left,
        event.clientY - bounds.top,
      );
      return;
    }
    const isNotched =
      event.deltaMode !== WheelEvent.DOM_DELTA_PIXEL ||
      Math.max(Math.abs(delta.x), Math.abs(delta.y)) >= NOTCHED_WHEEL_PIXELS;
    if (!isNotched) {
      stopScrollAnimation();
      offset = clampOffset({ x: offset.x - delta.x, y: offset.y - delta.y });
      return;
    }
    const start = scrollTarget ?? offset;
    scrollTarget = clampOffset({ x: start.x - delta.x, y: start.y - delta.y });
    animateScroll();
  }

  function selectAtPoint(event: PointerEvent, target: PageTarget) {
    const [x, y] = toPage(event, target);
    const hits = objectsAt(target.scene, x, y, ERASER_TOLERANCE / zoom);
    // A selection belongs to one page; picking on another page starts a new one.
    const selected = target.key === selectionKey ? studio.selection : new Set<string>();
    const isSameSpot =
      lastSelectClick !== null &&
      Math.hypot(
        event.clientX - lastSelectClick.clientX,
        event.clientY - lastSelectClick.clientY,
      ) <= CLICK_CYCLE_TOLERANCE_PX;
    if (event.shiftKey) {
      // Shift+click on nothing keeps the selection, and the page it belongs to.
      if (hits.length === 0) return;
      selectionKey = target.key;
      const next = new Set(selected);
      const picked = hits[0];
      if (next.has(picked)) next.delete(picked);
      else next.add(picked);
      studio.selection = next;
      lastSelectClick = { clientX: event.clientX, clientY: event.clientY };
      return;
    }
    selectionKey = target.key;
    if (hits.length === 0) {
      studio.selection = new Set();
      lastSelectClick = null;
      return;
    }
    let picked = hits[0];
    if (isSameSpot && selected.size === 1) {
      const [currentId] = selected;
      const index = hits.indexOf(currentId);
      if (index !== -1) picked = hits[(index + 1) % hits.length];
    }
    studio.selection = new Set([picked]);
    lastSelectClick = { clientX: event.clientX, clientY: event.clientY };
  }

  function onPointerDown(event: PointerEvent) {
    // A second pointer while writing (a palm, a finger) is ignored.
    if (writing) return;
    lastPointerType = event.pointerType;
    // The right button opens the menu; it must not erase, write or start a selection first.
    if (event.button === RIGHT_BUTTON) return;
    canvas.setPointerCapture(event.pointerId);
    // With the pen tool, a stylus or mouse writes; a finger moves the page unless fingers write.
    const fingerPans = event.pointerType === 'touch' && !studio.fingerWrites;
    const isWriting = studio.tool === 'pen' && !fingerPans && event.button === 0;
    const panning =
      studio.tool === 'pan' || event.button === 1 || (studio.tool === 'pen' && fingerPans);
    if (panning) {
      stopScrollAnimation();
      drag = { startX: event.clientX, startY: event.clientY, offsetX: offset.x, offsetY: offset.y };
      return;
    }
    // Writing, erasing and selecting act on the page under the pointer once it is drawn.
    const target = pageUnder(event);
    if (!target) return;
    if (isWriting) {
      startStroke(event, target);
    } else if (studio.tool === 'select') {
      if (studio.selectMode === 'click') {
        if (event.button === 0) selectAtPoint(event, target);
        return;
      }
      lassoKey = target.key;
      studio.selection = new Set();
      if (studio.selectMode === 'rectangle') {
        rectStart = toPage(event, target);
        lasso = [];
      } else {
        lasso = [toPage(event, target)];
      }
    } else if (studio.tool === 'erase') {
      const [x, y] = toPage(event, target);
      const uuid = objectAt(target.scene, x, y, ERASER_TOLERANCE / zoom);
      const object = uuid ? target.page.objects.find((o) => o.uuid === uuid) : undefined;
      if (object) studio.remove(target.ref.noteKey, [object]);
      hovered = null;
    }
  }

  function onPointerMove(event: PointerEvent) {
    if (writing) {
      if (event.pointerId !== writing.pointerId) return;
      // Coalesced events carry the stylus samples between frames, so curves stay smooth.
      const samples = event.getCoalescedEvents?.() ?? [];
      for (const sample of samples.length ? samples : [event]) addInkPoint(sample);
      // Drawing a little ahead of the pen hides some of the screen's latency.
      const stroke = writing;
      stroke.predicted = (event.getPredictedEvents?.() ?? []).map((sample) =>
        samplePoint(sample, stroke),
      );
      requestInkFrame();
    } else if (drag) {
      offset = clampOffset({
        x: drag.offsetX + event.clientX - drag.startX,
        y: drag.offsetY + event.clientY - drag.startY,
      });
    } else if (studio.tool === 'select' && event.buttons) {
      const target = pageTarget(lassoKey);
      if (!target) return;
      if (studio.selectMode === 'rectangle' && rectStart) {
        const [x0, y0] = rectStart;
        const [x1, y1] = toPage(event, target);
        lasso = [
          [x0, y0],
          [x1, y0],
          [x1, y1],
          [x0, y1],
        ];
      } else if (studio.selectMode === 'lasso' && lasso.length) {
        lasso = [...lasso, toPage(event, target)];
      }
    } else if (studio.tool === 'erase') {
      const target = pageUnder(event);
      if (!target) {
        hovered = null;
        return;
      }
      const [x, y] = toPage(event, target);
      hoveredKey = target.key;
      hovered = objectAt(target.scene, x, y, ERASER_TOLERANCE / zoom);
    }
  }

  function onPointerUp(event: PointerEvent) {
    if (writing) {
      if (event.pointerId === writing.pointerId) finishStroke();
      return;
    }
    drag = null;
    if (studio.tool !== 'select' || lassoKey === null) return;
    const target = pageTarget(lassoKey);
    if (target && studio.selectMode === 'rectangle' && rectStart) {
      studio.selection = lasso.length >= 4 ? objectsInLasso(target.scene, lasso) : new Set();
      selectionKey = lassoKey;
    } else if (target && studio.selectMode === 'lasso' && lasso.length) {
      studio.selection = objectsInLasso(target.scene, lasso);
      selectionKey = lassoKey;
    }
    rectStart = null;
    lasso = [];
    lassoKey = null;
  }

  const RGB_MASK = 0xffffff;
  const RIGHT_BUTTON = 2;

  /** Write with the pen, colour and width of a stroke on the page. */
  function writeLike(kind: number, argb: number, width: number) {
    studio.choosePen(kind);
    studio.choosePenColour((argb & RGB_MASK) >>> 0);
    studio.choosePenWidth(width);
    studio.tool = 'pen';
  }

  function hideLike(key: string) {
    if (!studio.settings.hiddenGroups.includes(key)) studio.settings.hiddenGroups.push(key);
  }

  /**
   * The page's menu: for the stroke or object under the pointer, the lasso selection, then the
   * page under the pointer. A long press with a stylus or finger while writing, erasing or
   * lassoing opens nothing.
   */
  function pageMenu(event: MouseEvent): MenuEntry[] | null {
    const isTouchGesture = lastPointerType !== 'mouse' && studio.tool !== 'pan';
    const target = pageUnder(event);
    const ref = target?.ref ?? studio.current?.ref;
    if (writing || isTouchGesture || !ref) return null;
    const [x, y] = target ? toPage(event, target) : [0, 0];
    const uuid = target ? objectAt(target.scene, x, y, ERASER_TOLERANCE / zoom) : null;
    const object = uuid ? target?.page.objects.find((candidate) => candidate.uuid === uuid) : null;
    const entries: MenuEntry[] = [];
    if (studio.selection.size) {
      entries.push(
        {
          label: i18n.m.pageView.remove(studio.selection.size),
          icon: Trash2,
          danger: true,
          action: removeSelection,
        },
        { label: i18n.m.pageView.clear, icon: X, action: () => (studio.selection = new Set()) },
        'separator',
      );
    }
    if (object) {
      const hex = rgbHex(argbToRgba(object.argb));
      const isWritingPen = WRITING_PENS.some((pen) => pen.kind === object.kind);
      entries.push(
        {
          label: i18n.m.pageView.eraseThis,
          icon: Eraser,
          action: () => studio.remove(ref.noteKey, [object]),
        },
        {
          label: i18n.m.pageView.write,
          icon: Pipette,
          disabled: !isWritingPen,
          action: () => writeLike(object.kind, object.argb, widthMm(object)),
        },
        {
          label: i18n.m.pageView.hide,
          icon: EyeOff,
          action: () => hideLike(groupKey(object)),
        },
        { label: i18n.m.pageView.copyColour(hex), icon: Copy, action: () => void copyText(hex) },
        'separator',
      );
    }
    const position = studio.currentPage;
    entries.push(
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
      { label: i18n.m.pageView.fit, icon: Maximize, action: fit },
      { label: i18n.m.pageView.width, icon: MoveHorizontal, action: fitWidth },
      {
        label: i18n.m.pageView.actual,
        icon: Scan,
        action: () => zoomAt(CSS_PIXELS_PER_PAGE_UNIT / zoom, size.width / 2, size.height / 2),
      },
      {
        label: i18n.m.pageView.prev,
        icon: ChevronLeft,
        shortcut: '←',
        disabled: position === 0,
        action: () => studio.currentPage--,
      },
      {
        label: i18n.m.pageView.next,
        icon: ChevronRight,
        shortcut: '→',
        disabled: position >= studio.pages.length - 1,
        action: () => studio.currentPage++,
      },
      'separator',
      {
        label: studio.continuousScroll ? i18n.m.pageView.single : i18n.m.pageView.continuous,
        icon: GalleryVertical,
        action: () => setContinuousScroll(!studio.continuousScroll),
      },
      'separator',
      { label: i18n.m.pageView.copy, icon: Copy, action: () => void copyPageImage(ref) },
      {
        label: i18n.m.pageView.export,
        icon: Download,
        action: () => exportOnly(new Set([pageKey(ref)])),
      },
      {
        label: i18n.m.pageList.delete,
        icon: Trash2,
        danger: true,
        disabled: studio.pages.length === 1,
        action: () => studio.deletePages(new Set([pageKey(ref)])),
      },
    );
    return entries;
  }

  /** Remove the selected objects from the page they were selected on. */
  function removeSelection() {
    const ref = studio.pages.find((candidate) => pageKey(candidate) === selectionKey);
    const found = ref ? studio.pageOf(ref) : null;
    if (!ref || !found) return;
    const objects = found.page.objects.filter((object) => studio.selection.has(object.uuid));
    studio.remove(ref.noteKey, objects);
  }

  /** One page at a time: the first page being prepared, or the next while the last stays up. */
  const singleLoading = $derived.by((): 'first' | 'turn' | null => {
    void slotsRevision;
    if (studio.continuousScroll || !currentPageKey || currentPageKey === singleKey) return null;
    if (slots.get(currentPageKey)?.hasFailed) return null;
    return singleKey === null ? 'first' : 'turn';
  });

  /** One page at a time: the page on screen, in CSS pixels. */
  const singleBox = $derived(
    !studio.continuousScroll && layout.stack.boxes.length ? screenBox(layout.stack.boxes[0]) : null,
  );

  /** Continuous scrolling: pages on screen still waiting for their first scene. */
  const loadingPages = $derived.by(() => {
    void slotsRevision;
    if (!studio.continuousScroll) return [];
    return pagesOnScreen()
      .filter((index) => {
        const slot = slots.get(layout.keys[index]);
        return !slot?.shown && !slot?.hasFailed;
      })
      .map((index) => ({
        key: layout.keys[index],
        position: index,
        box: screenBox(layout.stack.boxes[index]),
      }));
  });

  const currentProgress = $derived(currentPageKey ? (progress[currentPageKey] ?? null) : null);
  /** Objects of the current page, or the page on screen, that could not be drawn. */
  const failures = $derived.by(() => {
    void slotsRevision;
    const key = fittedKey();
    return (key && slots.get(key)?.failures) || [];
  });

  const cursor = $derived(
    studio.tool === 'pan'
      ? drag
        ? 'grabbing'
        : 'grab'
      : studio.tool === 'erase'
        ? 'pointer'
        : studio.tool === 'select' && studio.selectMode === 'click'
          ? 'default'
          : 'crosshair',
  );
</script>

<section class="flex flex-1 flex-col bg-base-300" style:min-width={`${MIN_VIEW_WIDTH}px`}>
  <div
    class="flex flex-wrap items-center gap-1 border-b border-[var(--line)] bg-base-200 px-2 py-1"
  >
    <div class="relative" bind:this={selectMenuGroup}>
      <div class="join">
        {#each tools as tool (tool.id)}
          <button
            class={['btn btn-sm join-item', studio.tool === tool.id && 'btn-active btn-primary']}
            onclick={() => (studio.tool = tool.id)}
            title={`${tool.label} (${tool.key})`}
            aria-label={tool.label}
            aria-pressed={studio.tool === tool.id}
          >
            <tool.icon size={18} />
          </button>
        {/each}
        <button
          class={['btn btn-sm join-item', studio.tool === 'select' && 'btn-active btn-primary']}
          onclick={() => (studio.tool = 'select')}
          title={`${activeSelectMode.label} (L)`}
          aria-label={activeSelectMode.label}
          aria-pressed={studio.tool === 'select'}
        >
          <activeSelectMode.icon size={18} />
        </button>
        <button
          class={[
            'btn btn-sm join-item px-1.5',
            studio.tool === 'select' && 'btn-active btn-primary',
          ]}
          onclick={() => (selectMenuOpen = !selectMenuOpen)}
          title={i18n.m.pageView.select}
          aria-label={i18n.m.pageView.choose}
          aria-haspopup="menu"
          aria-expanded={selectMenuOpen}
        >
          <ChevronDown size={14} />
        </button>
      </div>
      {#if selectMenuOpen}
        <ul
          class="menu absolute right-0 top-full z-30 mt-1 w-52 rounded-box border border-[var(--line)] bg-base-200 p-1 shadow-lg"
          role="menu"
          aria-label={i18n.m.pageView.select}
        >
          {#each SELECT_MODES as mode (mode.id)}
            <li role="none">
              <button
                role="menuitemradio"
                aria-checked={studio.selectMode === mode.id}
                class={[studio.selectMode === mode.id && 'menu-active']}
                onclick={() => {
                  studio.selectMode = mode.id;
                  studio.tool = 'select';
                  selectMenuOpen = false;
                }}
              >
                <mode.icon size={16} />
                <span>{mode.label}</span>
              </button>
            </li>
          {/each}
        </ul>
      {/if}
    </div>
    <div class="join">
      <button
        class="btn btn-sm join-item"
        onclick={() => studio.undo()}
        disabled={!studio.canUndo}
        title={i18n.m.pageView.undoHint}
        aria-label={i18n.m.app.undo}
      >
        <Undo2 size={18} />
      </button>
      <button
        class="btn btn-sm join-item"
        onclick={() => studio.redo()}
        disabled={!studio.canRedo}
        title={i18n.m.pageView.redoHint}
        aria-label={i18n.m.app.redo}
      >
        <Redo2 size={18} />
      </button>
    </div>
    {#if studio.removedCount}
      <button
        class="btn btn-sm btn-ghost"
        onclick={() => studio.restoreAll()}
        title={i18n.m.pageView.restoreHint}
      >
        <RotateCcw size={18} />
        {i18n.m.pageView.restore(studio.removedCount)}
      </button>
    {/if}
    {#if studio.selection.size}
      <button class="btn btn-sm btn-error" onclick={removeSelection}>
        {i18n.m.pageView.remove(studio.selection.size)}
      </button>
      <button class="btn btn-sm btn-ghost" onclick={() => (studio.selection = new Set())}
        >{i18n.m.app.cancel}</button
      >
    {/if}
    <div class="flex-1"></div>
    {#if currentProgress !== null}
      <progress class="progress progress-primary w-24" value={currentProgress} max="1"></progress>
    {/if}
    {#if failures.length}
      <span
        class="badge badge-warning"
        title={failures.map((failure) => `${failure.uuid}: ${failure.message}`).join('\n')}
      >
        {i18n.m.pageView.notDrawn(failures.length)}
      </span>
    {/if}
    <button
      class="btn btn-sm btn-ghost btn-square"
      aria-label={i18n.m.pageView.out}
      onclick={() => zoomAt(1 / ZOOM_STEP, size.width / 2, size.height / 2)}
    >
      <ZoomOut size={18} />
    </button>
    <span class="min-w-12 text-center tabular-nums"
      >{Math.round((zoom / CSS_PIXELS_PER_PAGE_UNIT) * 100)}%</span
    >
    <button
      class="btn btn-sm btn-ghost btn-square"
      aria-label={i18n.m.pageView.in}
      onclick={() => zoomAt(ZOOM_STEP, size.width / 2, size.height / 2)}
    >
      <ZoomIn size={18} />
    </button>
    <button
      class="btn btn-sm btn-ghost btn-square"
      aria-label={i18n.m.pageView.fit}
      title={i18n.m.pageView.fit}
      onclick={fit}
    >
      <Maximize size={18} />
    </button>
    <button
      class="btn btn-sm btn-ghost btn-square"
      aria-label={i18n.m.pageView.width}
      title={i18n.m.pageView.width}
      onclick={fitWidth}
    >
      <MoveHorizontal size={18} />
    </button>
    <button
      class={['btn btn-sm btn-ghost btn-square', studio.continuousScroll && 'btn-active']}
      aria-label={i18n.m.pageView.continuous}
      title={i18n.m.pageView.continuous}
      aria-pressed={studio.continuousScroll}
      onclick={() => setContinuousScroll(!studio.continuousScroll)}
    >
      <GalleryVertical size={18} />
    </button>
    <div class="join">
      <button
        class="btn btn-sm join-item"
        aria-label={i18n.m.pageView.prev}
        disabled={studio.currentPage === 0}
        onclick={() => studio.currentPage--}
      >
        <ChevronLeft size={18} />
      </button>
      <span class="join-item flex items-center bg-base-100 px-2 tabular-nums">
        {studio.currentPage + 1} / {studio.pages.length}
      </span>
      <button
        class="btn btn-sm join-item"
        aria-label={i18n.m.pageView.next}
        disabled={studio.currentPage >= studio.pages.length - 1}
        onclick={() => studio.currentPage++}
      >
        <ChevronRight size={18} />
      </button>
    </div>
  </div>
  <div bind:this={container} class="relative min-h-0 flex-1 overflow-hidden">
    <canvas
      bind:this={canvas}
      class="absolute inset-0 h-full w-full touch-none"
      style:cursor
      onwheel={onWheel}
      onpointerdown={onPointerDown}
      onpointermove={onPointerMove}
      onpointerup={onPointerUp}
      onpointercancel={onPointerUp}
      onpointerleave={() => (hovered = null)}
      {@attach menu(pageMenu)}
    ></canvas>
    <div bind:this={inkGroup} class="pointer-events-none absolute inset-0">
      <canvas bind:this={settledInkCanvas} class="absolute inset-0 h-full w-full"></canvas>
      <canvas bind:this={tailInkCanvas} class="absolute inset-0 h-full w-full"></canvas>
    </div>
    {#if singleLoading === 'first'}
      <!-- Shown at once: it takes over from the opening screen, and the view is empty meanwhile. -->
      <div class="page-loading grid place-items-center" aria-live="polite">
        <StarSpinner label={i18n.m.pageView.loading(studio.currentPage + 1)} />
      </div>
    {:else if singleLoading === 'turn' && singleBox}
      <div class="page-loading fades-in-when-slow" aria-live="polite">
        <div
          class="turning-page-shade"
          style:left={`${singleBox.left}px`}
          style:top={`${singleBox.top}px`}
          style:width={`${singleBox.width}px`}
          style:height={`${singleBox.height}px`}
        ></div>
        <div
          class="page-spinner"
          style:left={`${singleBox.centreX}px`}
          style:top={`${singleBox.centreY}px`}
        >
          <StarSpinner label={i18n.m.pageView.loading(studio.currentPage + 1)} />
        </div>
      </div>
    {/if}
    {#if loadingPages.length}
      <!-- Pages scrolled to show blank until their scenes are ready. -->
      <div class="page-loading" aria-live="polite">
        {#each loadingPages as loading (loading.key)}
          <div
            class="page-spinner fades-in-when-slow"
            style:left={`${loading.box.centreX}px`}
            style:top={`${loading.box.centreY}px`}
          >
            <StarSpinner label={i18n.m.pageView.loading(loading.position + 1)} />
          </div>
        {/each}
      </div>
    {/if}
  </div>
</section>

<style>
  /* The view stays usable underneath while a page loads. */
  .page-loading {
    position: absolute;
    inset: 0;
    pointer-events: none;
  }

  .turning-page-shade {
    position: absolute;
    background: rgb(0 0 0 / 0.35);
  }

  .page-spinner {
    position: absolute;
    translate: -50% -50%;
  }
</style>
