/**
 * A page as a flat list of draw operations in page units, after colours, filters, erased ink,
 * template choice and cropping have been applied. The canvas, PDF and SVG back ends all draw
 * from this list, so every output shows the same thing.
 */
import type { Messages } from '../locales/en';
import { i18n } from '../i18n.svelte';
import {
  ObjectKind,
  paintOrder,
  PEN_KINDS,
  strokeScale,
  type Note,
  type Page,
  type PageObject,
  type Point,
  type Rect,
} from '../format/note';
import { parseRichText, plainParagraphs, type TextAlign } from '../format/richText';
import { flatRings, type FlatRings, type ObjectGeometry } from '../geometry/objects';
import { argbHex, argbToRgba, resolveColor, type ColorRole, type Rgba } from '../edit/color';
import { groupKey, widthMm, type ViewSettings } from '../edit/settings';
import { resolveFont } from './fonts';
import type { StyledRun, TextOp } from './text';

export type { TextOp } from './text';

export interface BackgroundOp {
  kind: 'background';
  color: Rgba;
}
export interface DotsOp {
  kind: 'dots';
  /** x0 y0 x1 y1 ... */
  centres: Float32Array;
  radius: number;
  color: Rgba;
}
export interface LinesOp {
  kind: 'lines';
  /** x0 y0 x1 y1 per segment. */
  segments: Float32Array;
  width: number;
  color: Rgba;
}
export interface PictureOp {
  kind: 'picture';
  /** Archive path relative to the document root. */
  path: string;
  rect: Rect;
  role: 'template' | 'image';
  uuid: string | null;
}
/** A page of a PDF in the note, drawn under the ink like a template picture. */
export interface PdfPageOp {
  kind: 'pdfPage';
  /** Archive path of the PDF relative to the document root. */
  path: string;
  /** Zero-based page of the PDF. */
  pageIndex: number;
  rect: Rect;
}
export interface FillOp {
  kind: 'fill';
  uuid: string;
  rings: FlatRings;
  color: Rgba;
  /** Pencil strokes carry a grain texture. */
  grain: boolean;
  /** Layer label for SVG export, e.g. "Calligraphy #89B4FA 0.50 mm". */
  layer: string;
}
export type DrawOp = BackgroundOp | DotsOp | LinesOp | PictureOp | PdfPageOp | FillOp | TextOp;

export interface PageScene {
  width: number;
  height: number;
  /** The part of the page to output (the whole page unless cropping is on). */
  viewport: Rect;
  ops: DrawOp[];
  /** Fonts the page's text asks for that are not bundled; that text is drawn with Roboto. */
  missingFonts: string[];
}

/** The object an operation draws, or null for the page and its template. */
export function opObject(op: DrawOp): string | null {
  if (op.kind === 'fill' || op.kind === 'text') return op.uuid;
  if (op.kind === 'picture') return op.uuid;
  return null;
}

export interface OpenNote {
  /** Unique per opened file; geometry and removals are keyed by it. */
  key: string;
  fileName: string;
  note: Note;
  /** The file as opened, kept so edits can be written back into it. */
  source: Uint8Array;
}

export const KIND_NAMES: Record<number, string> = {
  [ObjectKind.Ballpoint]: 'Ballpoint',
  [ObjectKind.Fountain]: 'Fountain',
  [ObjectKind.Highlighter]: 'Highlighter',
  [ObjectKind.Image]: 'Image',
  [ObjectKind.Shape]: 'Shape',
  [ObjectKind.Pencil]: 'Pencil',
  [ObjectKind.Calligraphy]: 'Calligraphy',
  [ObjectKind.SoftPaint]: 'Soft paint',
  [ObjectKind.Text]: 'Text',
  [ObjectKind.Sticker]: 'Sticker',
  [ObjectKind.Table]: 'Table',
  [ObjectKind.Tag]: 'Tag',
  [ObjectKind.Tape]: 'Tape',
  [ObjectKind.Excerpt]: 'Excerpt',
  [ObjectKind.Recording]: 'Recording',
  [ObjectKind.Overflow]: 'Overflow',
};

/**
 * Dot grids by their positions. A scene is built again after every edit; the same array lets the
 * canvas reuse its path of the dots.
 */
const dotGrids = new Map<string, Float32Array>();
const MAX_DOT_GRIDS = 16;

function dotCentres(xs: readonly number[], ys: readonly number[]): Float32Array {
  const key = `${xs.join(',')};${ys.join(',')}`;
  const cached = dotGrids.get(key);
  if (cached) return cached;
  const centres = new Float32Array(xs.length * ys.length * 2);
  let offset = 0;
  for (const y of ys) {
    for (const x of xs) {
      centres[offset++] = x;
      centres[offset++] = y;
    }
  }
  if (dotGrids.size >= MAX_DOT_GRIDS) dotGrids.clear();
  dotGrids.set(key, centres);
  return centres;
}

/** Page items other than ink, shapes and pictures, which the filters show and hide by kind. */
export const ITEM_KINDS: readonly number[] = [
  ObjectKind.Text,
  ObjectKind.Sticker,
  ObjectKind.Table,
  ObjectKind.Tag,
  ObjectKind.Tape,
  ObjectKind.Excerpt,
];

export const ERASED_HIGHLIGHT: Rgba = { r: 255, g: 59, b: 48, a: 1 };
const DARK_THEME = 1;
const DEFAULT_TEMPLATE_SPACING = 49.82;
const DEFAULT_TEMPLATE_PADDING = 36.5;
const DEFAULT_DOT_RADIUS = 1.5;
const DEFAULT_GRID_ARGB = 0x61000000;
const TEMPLATE_LINE_WIDTH = 1.2; // page units (0.12 mm)
const WHITE_ARGB = 0xffffffff;

/**
 * Template colours with colorTransformMode 1 adapt to the page theme. On a dark page the app draws
 * the stored 0x61000000 dots as opaque white (measured on its export); on a light page the stored
 * colour is used.
 */
export function themeAdjusted(argb: number, transformMode: number, colorTheme: number): number {
  if (transformMode === 1 && colorTheme === DARK_THEME)
    return (0xff000000 | (~argb & 0xffffff)) >>> 0;
  return argb >>> 0;
}

/**
 * The dot grid is centred: as many whole intervals as fit inside the page minus the padding on
 * both sides, with the leftover split evenly (40 x 58 intervals from (53.6, 40.2) on A4).
 */
export function gridPositions(extent: number, spacing: number, padding: number): number[] {
  const intervals = Math.floor((extent - 2 * padding) / spacing);
  const start = (extent - intervals * spacing) / 2;
  return Array.from({ length: intervals + 1 }, (_, index) => start + index * spacing);
}

/** The page fill colour as stored, or null when the page has no fill (it is then white). */
export function storedPageColor(page: Page): number | null {
  const template = page.template;
  if (!template) return null;
  const props = template.properties;
  // Older templates carry a top-level `isEnableFill`; newer ones only `fillAttr.enableColor`.
  const fillEnabled = template.isEnableFill ?? props.fillAttr?.enableColor ?? false;
  return fillEnabled ? props.fillAttr.color >>> 0 : null;
}

export function storedGridColor(page: Page): number {
  const stroke = page.template?.properties.strokeAttr;
  return themeAdjusted(
    stroke?.color ?? DEFAULT_GRID_ARGB,
    stroke?.colorTransformMode ?? 1,
    page.colorTheme,
  );
}

export function isPenStroke(object: PageObject): boolean {
  return PEN_KINDS.has(object.kind) && (object.points?.length ?? 0) > 0;
}

/** Whether the user's filters keep an object (erased handling is separate). */
export function passesFilters(
  object: PageObject,
  settings: ViewSettings,
  removed: ReadonlySet<string>,
): boolean {
  if (removed.has(object.uuid)) return false;
  if (object.kind === ObjectKind.Image) return settings.show.images;
  if (object.kind === ObjectKind.Shape && !settings.show.shapes) return false;
  if (settings.hiddenKinds.includes(object.kind)) return false;
  return settings.hiddenGroups.length === 0 || !settings.hiddenGroups.includes(groupKey(object));
}

/** Objects to draw, in paint order, with whether each is drawn as erased ink. */
export function visibleObjects(
  page: Page,
  settings: ViewSettings,
  removed: ReadonlySet<string>,
): { object: PageObject; asErased: boolean }[] {
  const includeErased = settings.erased !== 'hide';
  const ordered = paintOrder(page, includeErased).filter((object) =>
    passesFilters(object, settings, removed),
  );
  if (settings.erased !== 'highlight') {
    return ordered.map((object) => ({ object, asErased: false }));
  }
  const live = ordered.filter((object) => !object.deleted);
  const erased = ordered.filter((object) => object.deleted && isPenStroke(object));
  return [
    ...live.map((object) => ({ object, asErased: false })),
    ...erased.map((object) => ({ object, asErased: true })),
  ];
}

/** Whether the page's own template is a picture (a cover, for example). */
export function hasTemplatePicture(page: Page): boolean {
  const props = page.template?.properties;
  return props?.layoutType === 'LayoutImage' && !!props.imageAttr;
}

/** Whether the page's template is a picture that will be drawn under the ink. */
function showsTemplatePicture(page: Page, settings: ViewSettings): boolean {
  return (
    hasTemplatePicture(page) && settings.show.template && settings.template.mode === 'original'
  );
}

/** Whether the page shows a PDF page under the ink. */
function showsPdfPage(page: Page, settings: ViewSettings): boolean {
  return page.pdf !== null && settings.show.pdf;
}

/**
 * The page's PDF page, if it shows one. It fills the page: the app sizes an imported page to the
 * PDF page's shape.
 */
export function pdfPageOpsOf(page: Page, settings: ViewSettings): PdfPageOp[] {
  if (!page.pdf || !showsPdfPage(page, settings)) return [];
  const rect = { left: 0, top: 0, right: page.width, bottom: page.height };
  return [{ kind: 'pdfPage', path: page.pdf.path, pageIndex: page.pdf.pageIndex, rect }];
}

function templateOps(
  page: Page,
  settings: ViewSettings,
  paint: (argb: number, role: ColorRole) => Rgba,
): DrawOp[] {
  const props = page.template?.properties;
  const mode = settings.template.mode;
  if (mode === 'none' || !settings.show.template) return [];
  if (showsTemplatePicture(page, settings) && props?.imageAttr) {
    const rect = { left: 0, top: 0, right: page.width, bottom: page.height };
    return [
      {
        kind: 'picture',
        path: props.imageAttr.relativePath.replace(/^\/+/, ''),
        rect,
        role: 'template',
        uuid: null,
      },
    ];
  }
  if (mode === 'original' && (!page.template || props?.layoutType !== 'LayoutDotted')) return [];

  const spacing = settings.template.spacing ?? page.template?.spacing ?? DEFAULT_TEMPLATE_SPACING;
  const padding = props?.pageMargins?.pagePaddingRect ?? {
    left: DEFAULT_TEMPLATE_PADDING,
    top: DEFAULT_TEMPLATE_PADDING,
    right: DEFAULT_TEMPLATE_PADDING,
    bottom: DEFAULT_TEMPLATE_PADDING,
  };
  const xs = gridPositions(page.width, spacing, padding.left);
  const ys = gridPositions(page.height, spacing, padding.top);
  const color = paint(storedGridColor(page), 'grid');
  const effectiveMode = mode === 'original' ? 'dots' : mode;
  if (effectiveMode === 'dots') {
    const centres = dotCentres(xs, ys);
    return [{ kind: 'dots', centres, radius: props?.radius ?? DEFAULT_DOT_RADIUS, color }];
  }
  const segments: number[] = [];
  const [x0, x1] = [xs[0], xs[xs.length - 1]];
  const [y0, y1] = [ys[0], ys[ys.length - 1]];
  for (const y of ys) segments.push(x0, y, x1, y);
  if (effectiveMode === 'grid') for (const x of xs) segments.push(x, y0, x, y1);
  return [
    { kind: 'lines', segments: new Float32Array(segments), width: TEMPLATE_LINE_WIDTH, color },
  ];
}

// Localised names are for the editor only. JSON and SVG use the stable English names above.
const KIND_KEYS = {
  [ObjectKind.Ballpoint]: 'ballpoint',
  [ObjectKind.Fountain]: 'fountain',
  [ObjectKind.Pencil]: 'pencil',
  [ObjectKind.Calligraphy]: 'calligraphy',
  [ObjectKind.SoftPaint]: 'softPaint',
  [ObjectKind.Highlighter]: 'highlighter',
  [ObjectKind.Image]: 'image',
  [ObjectKind.Shape]: 'shape',
  [ObjectKind.Text]: 'text',
  [ObjectKind.Sticker]: 'sticker',
  [ObjectKind.Table]: 'table',
  [ObjectKind.Tag]: 'tag',
  [ObjectKind.Tape]: 'tape',
  [ObjectKind.Excerpt]: 'excerpt',
  [ObjectKind.Recording]: 'recording',
  [ObjectKind.Overflow]: 'overflow',
} as const satisfies Record<ObjectKind, keyof Messages['kinds']>;

export function localizedKindName(kind: number): string {
  const key = KIND_KEYS[kind as ObjectKind];
  return key ? i18n.m.kinds[key] : i18n.m.kinds.unknown(kind);
}

export function localizedGroupLabel(object: PageObject): string {
  const style =
    ['', i18n.m.filter.dashed, i18n.m.filter.dotted][object.lineStyle] ??
    i18n.m.kinds.style(object.lineStyle);
  return [
    localizedKindName(object.kind),
    argbHex(object.argb),
    `${i18n.decimal(widthMm(object), 2)} mm`,
    style,
  ]
    .filter(Boolean)
    .join(' ');
}

const LINE_STYLE_NAMES = ['', 'dashed', 'dotted'];

/** "Calligraphy #FFCDD6F4 0.50 mm": what the app's pen menu would show for the object. */
const groupLabels = new WeakMap<PageObject, string>();

export function groupLabel(object: PageObject): string {
  const cached = groupLabels.get(object);
  if (cached !== undefined) return cached;
  const style = LINE_STYLE_NAMES[object.lineStyle] ?? `style ${object.lineStyle}`;
  const name = KIND_NAMES[object.kind] ?? `Kind ${object.kind}`;
  const label = [name, argbHex(object.argb), `${widthMm(object).toFixed(2)} mm`, style]
    .filter(Boolean)
    .join(' ');
  groupLabels.set(object, label);
  return label;
}

/** Content bounds (ink, shapes, pictures, text), or null for an empty page. */
export function contentBounds(ops: DrawOp[]): Rect | null {
  const bounds = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };
  const addRect = (rect: Rect) => {
    bounds.left = Math.min(bounds.left, rect.left);
    bounds.top = Math.min(bounds.top, rect.top);
    bounds.right = Math.max(bounds.right, rect.right);
    bounds.bottom = Math.max(bounds.bottom, rect.bottom);
  };
  for (const op of ops) {
    if (op.kind === 'fill') addRect(op.rings.bounds);
    if (op.kind === 'picture' && op.role === 'image') addRect(op.rect);
    if (op.kind === 'text') addRect(op.rect);
  }
  return Number.isFinite(bounds.left) ? bounds : null;
}

// ---------------------------------------------------------------------------
// Text boxes, tables, tags and excerpts
// ---------------------------------------------------------------------------

export type Paint = (argb: number, role: ColorRole) => Rgba;

const TEXT_ALIGN: Record<number, TextAlign> = { 0: 'left', 1: 'right', 2: 'center' };
/** Header cells are the fill colour darkened to this share, measured on the app's sample export. */
const TABLE_HEADER_SHADE = 0.816;
/** A tag chip is this share of its colour over white, with its label at `TAG_LABEL_SHADE`. */
const TAG_TINT = 0.3;
/** Share of white in a tape's hatch lines; see `hatchColor`. */
const TAPE_HATCH_WHITE = 0.47;
const TAG_LABEL_SHADE = 0.75;
/** The label's size as a share of the chip's height, measured on the sample export. */
const TAG_LABEL_SIZE = 0.54;
const TAG_ARC_SEGMENTS = 16;
/** Excerpt dot size in page units. No sample shows a live excerpt; a thin dotted outline was chosen. */
const EXCERPT_LINE_WIDTH = 4;
/** Excerpts get a dotted outline: square dots of the line width, this many widths apart. */
const EXCERPT_DOT_PITCH = 3;

function shade(color: Rgba, factor: number): Rgba {
  return { r: color.r * factor, g: color.g * factor, b: color.b * factor, a: color.a };
}

/**
 * A tape's hatch lines: its colour brightened until its strongest channel is full, then mixed with
 * white by `TAPE_HATCH_WHITE`. On the sample page this turns #90DEDD into the measured #CEFDFD.
 */
function hatchColor(body: Rgba): Rgba {
  const strongest = Math.max(body.r, body.g, body.b);
  const brighten = strongest > 0 ? 255 / strongest : 1;
  const mix = (channel: number) => {
    const bright = strongest > 0 ? channel * brighten : 255;
    return bright + (255 - bright) * TAPE_HATCH_WHITE;
  };
  return { r: mix(body.r), g: mix(body.g), b: mix(body.b), a: body.a };
}

function tint(color: Rgba, share: number): Rgba {
  const mix = (channel: number) => 255 + (channel - 255) * share;
  return { r: mix(color.r), g: mix(color.g), b: mix(color.b), a: 1 };
}

function pointRings(rings: Point[][]): FlatRings {
  const coords = new Float32Array(rings.reduce((sum, ring) => sum + ring.length * 2, 0));
  const lengths = new Uint32Array(rings.map((ring) => ring.length));
  let offset = 0;
  for (const ring of rings) {
    for (const [x, y] of ring) {
      coords[offset++] = x;
      coords[offset++] = y;
    }
  }
  return flatRings(coords, lengths);
}

/** Counter-clockwise on screen (positive area in y-down page units) or the reverse. */
function rectRing(rect: Rect, reversed = false): Point[] {
  const ring: Point[] = [
    [rect.left, rect.top],
    [rect.left, rect.bottom],
    [rect.right, rect.bottom],
    [rect.right, rect.top],
  ];
  return reversed ? ring.reverse() : ring;
}

function grow(rect: Rect, amount: number): Rect {
  return {
    left: rect.left - amount,
    top: rect.top - amount,
    right: rect.right + amount,
    bottom: rect.bottom + amount,
  };
}

/** The band of width `lineWidth` centred on the rectangle's edge, as an outer and a hole ring. */
function outlineRings(rect: Rect, lineWidth: number): Point[][] {
  return [rectRing(grow(rect, lineWidth / 2)), rectRing(grow(rect, -lineWidth / 2), true)];
}

export function textOp(object: PageObject, paint: Paint, missingFonts: Set<string>): TextOp | null {
  const box = object.text;
  if (!box) return null;
  const style = box.style;
  const paragraphs = box.html ? parseRichText(box.html) : plainParagraphs(box.plainText);
  if (paragraphs.every((paragraph) => paragraph.runs.length === 0)) return null;
  const scale = strokeScale(object.transform);
  const width = (style.textWidth ?? object.bounds.right - object.bounds.left) * scale;
  const boxAlign = TEXT_ALIGN[style.alignType ?? 0] ?? 'left';
  return {
    kind: 'text',
    uuid: object.uuid,
    rect: { ...object.bounds, right: object.bounds.left + width },
    size: style.textSize * scale,
    spacing: style.textSpacing ?? 1,
    vertical: 'top',
    layer: 'Text',
    paragraphs: paragraphs.map((paragraph) => ({
      align: paragraph.align ?? boxAlign,
      runs: paragraph.runs.map((run): StyledRun => {
        const font = resolveFont(style.fontFace, run.face);
        if (font.missing) missingFonts.add(font.missing);
        return {
          text: run.text,
          font: {
            family: font.family,
            bold: font.hasStyles && (run.bold || !!style.isTextBold),
            italic: font.hasStyles && (run.italic || !!style.isTextItalic),
          },
          color: paint(run.argb ?? object.argb, 'ink'),
          underline: run.underline || !!style.isTextUnderline,
          strikethrough: run.strikethrough,
        };
      }),
    })),
  };
}

/** Cell fills (header cells shaded) and the grid lines, as fill operations. */
function tableOps(object: PageObject, paint: Paint, erased: Rgba | null): FillOp[] {
  const table = object.table;
  if (!table) return [];
  const lineWidth = table.strokeWidth * strokeScale(object.transform);
  // The bounds hold the grid plus half a line on every side.
  const inner = grow(object.bounds, -lineWidth / 2);
  const edges = (sizes: number[], start: number, end: number) => {
    const total = sizes.reduce((sum, size) => sum + size, 0);
    const positions = [start];
    for (const size of sizes)
      positions.push(positions[positions.length - 1] + ((end - start) * size) / total);
    return positions;
  };
  const xs = edges(table.columnWidths, inner.left, inner.right);
  const ys = edges(table.rowHeights, inner.top, inner.bottom);
  const fills = new Map<string, { color: Rgba; rings: Point[][] }>();
  const borders: Point[][] = [];
  for (const cell of table.cells) {
    const isCovered = cell.merged && cell.rowSpan === 1 && cell.columnSpan === 1;
    if (isCovered) continue;
    const rect = {
      left: xs[cell.column],
      top: ys[cell.row],
      right: xs[cell.column + cell.columnSpan],
      bottom: ys[cell.row + cell.rowSpan],
    };
    borders.push(...outlineRings(rect, lineWidth));
    if (cell.fillArgb === null) continue;
    const isHeader =
      (table.headerRow && cell.row === 0) || (table.headerColumn && cell.column === 0);
    const base = erased ?? paint(cell.fillArgb, 'fill');
    const color = isHeader && !erased ? shade(base, TABLE_HEADER_SHADE) : base;
    const key = `${color.r},${color.g},${color.b},${color.a}`;
    const group = fills.get(key) ?? { color, rings: [] };
    group.rings.push(rectRing(rect));
    fills.set(key, group);
  }
  const ops: FillOp[] = [...fills.values()].map(({ color, rings }) => ({
    kind: 'fill',
    uuid: object.uuid,
    rings: pointRings(rings),
    color,
    grain: false,
    layer: 'Tables',
  }));
  ops.push({
    kind: 'fill',
    uuid: object.uuid,
    rings: pointRings(borders),
    color: erased ?? paint(table.strokeArgb, 'ink'),
    grain: false,
    layer: 'Tables',
  });
  return ops;
}

/**
 * The chip's page rectangle is its bounds (field 7). Its point segment also holds two corners, but
 * on the sample page they give a chip narrower than the app draws, while the bounds match it.
 */
function tagRect(object: PageObject): Rect | null {
  const { left, top, right, bottom } = object.bounds;
  return right > left && bottom > top ? object.bounds : null;
}

function pillRing(rect: Rect): Point[] {
  const radius = Math.min(rect.right - rect.left, rect.bottom - rect.top) / 2;
  const ring: Point[] = [];
  const arc = (cx: number, cy: number, from: number) => {
    for (let step = 0; step <= TAG_ARC_SEGMENTS; step++) {
      const angle = from + (Math.PI * step) / TAG_ARC_SEGMENTS;
      ring.push([cx + radius * Math.cos(angle), cy - radius * Math.sin(angle)]);
    }
  };
  const cy = (rect.top + rect.bottom) / 2;
  arc(rect.left + radius, cy, -Math.PI / 2 + Math.PI); // left end, from the top round to the bottom
  arc(rect.right - radius, cy, -Math.PI / 2); // right end, from the bottom round to the top
  return ring;
}

function tagOps(object: PageObject, paint: Paint, erased: Rgba | null): DrawOp[] {
  const labels = object.tags ?? [];
  const rect = tagRect(object);
  if (!rect || labels.length === 0) return [];
  const color = erased ?? paint(labels[0].argb, 'fill');
  const chip: FillOp = {
    kind: 'fill',
    uuid: object.uuid,
    rings: pointRings([pillRing(rect)]),
    color: tint(color, TAG_TINT),
    grain: false,
    layer: 'Tags',
  };
  const label: TextOp = {
    kind: 'text',
    uuid: object.uuid,
    rect,
    size: (rect.bottom - rect.top) * TAG_LABEL_SIZE,
    spacing: 1,
    vertical: 'middle',
    layer: 'Tags',
    paragraphs: [
      {
        align: 'center',
        runs: [
          {
            text: labels.map((tag) => `# ${tag.text}`).join('  '),
            font: { family: null, bold: false, italic: false },
            color: shade(color, TAG_LABEL_SHADE),
            underline: false,
            strikethrough: false,
          },
        ],
      },
    ],
  };
  return [chip, label];
}

/** Square dots of side `lineWidth` centred on the rectangle's edge, one on every corner. */
function dottedOutlineRings(rect: Rect, lineWidth: number, pitch: number): Point[][] {
  const corners: Point[] = [
    [rect.left, rect.top],
    [rect.right, rect.top],
    [rect.right, rect.bottom],
    [rect.left, rect.bottom],
  ];
  const half = lineWidth / 2;
  const dot = ([x, y]: Point) =>
    rectRing({ left: x - half, top: y - half, right: x + half, bottom: y + half });
  const rings: Point[][] = [];
  corners.forEach(([x0, y0], index) => {
    const [x1, y1] = corners[(index + 1) % corners.length];
    const length = Math.hypot(x1 - x0, y1 - y0);
    // Spread the dots evenly so the side ends exactly on the next corner's dot.
    const gaps = Math.max(1, Math.round(length / pitch));
    for (let step = 0; step < gaps; step++) {
      const share = step / gaps;
      rings.push(dot([x0 + (x1 - x0) * share, y0 + (y1 - y0) * share]));
    }
  });
  return rings;
}

function excerptOps(object: PageObject, paint: Paint, erased: Rgba | null): FillOp[] {
  const excerpt = object.excerpt;
  if (!excerpt || excerpt.rects.length === 0) return [];
  return [
    {
      kind: 'fill',
      uuid: object.uuid,
      rings: pointRings(
        excerpt.rects.flatMap((rect) =>
          dottedOutlineRings(rect, EXCERPT_LINE_WIDTH, EXCERPT_LINE_WIDTH * EXCERPT_DOT_PITCH),
        ),
      ),
      color: erased ?? paint(excerpt.argb, 'ink'),
      grain: false,
      layer: 'Excerpts',
    },
  ];
}

function picturePath(object: PageObject): string | null {
  const relativePath = object.resource?.relativePath;
  return relativePath ? `resource/data/${relativePath.replace(/^\/+/, '')}` : null;
}

/** The page colour as shown, before printing turns it white. */
function storedPageRgba(page: Page): Rgba {
  return argbToRgba(storedPageColor(page) ?? WHITE_ARGB);
}

/** How object colours on this page are shown under the settings. */
/** The page's fill as shown with these settings (white for an unfilled page). */
export function pageColour(page: Page, settings: ViewSettings): Rgba {
  return resolveColor(storedPageRgba(page), 'page', settings.color, null);
}

export function pagePainter(page: Page, settings: ViewSettings): Paint {
  const pageRgba = storedPageRgba(page);
  // Print modes invert ink written on a dark page, judged from the page as the user coloured it
  // (before printing turns it white). A template picture is never recoloured, so ink on it was
  // chosen against the picture and keeps its lightness. A PDF page is a picture in this sense.
  const overPicture = showsTemplatePicture(page, settings) || showsPdfPage(page, settings);
  const inkBackground = overPicture
    ? null
    : resolveColor(pageRgba, 'page', { ...settings.color, printMode: 'colour' }, null);
  return (argb: number, role: ColorRole) =>
    resolveColor(argbToRgba(argb), role, settings.color, inkBackground, overPicture);
}

/**
 * Build the draw list. `geometry` must hold every visible vector object (see `visibleObjects`);
 * objects without geometry (failed or not yet computed) are left out.
 */
export function buildScene(
  page: Page,
  settings: ViewSettings,
  removed: ReadonlySet<string>,
  geometry: ReadonlyMap<string, ObjectGeometry>,
): PageScene {
  const pageColor = pageColour(page, settings);
  const paint = pagePainter(page, settings);

  const ops: DrawOp[] = [];
  // An unfilled page is white, as in the app; hiding the page colour leaves it transparent.
  if (settings.show.pageColor) ops.push({ kind: 'background', color: pageColor });
  ops.push(...pdfPageOpsOf(page, settings));
  ops.push(...templateOps(page, settings, paint));

  const missingFonts = new Set<string>();
  for (const { object, asErased } of visibleObjects(page, settings, removed)) {
    const erased = asErased ? ERASED_HIGHLIGHT : null;
    switch (object.kind) {
      case ObjectKind.Image:
      case ObjectKind.Sticker: {
        const path = picturePath(object);
        if (path)
          ops.push({
            kind: 'picture',
            path,
            rect: object.bounds,
            role: 'image',
            uuid: object.uuid,
          });
        continue;
      }
      case ObjectKind.Text: {
        const op = textOp(object, erased ? () => erased : paint, missingFonts);
        if (op) ops.push(op);
        continue;
      }
      case ObjectKind.Table:
        ops.push(...tableOps(object, paint, erased));
        continue;
      case ObjectKind.Tag:
        ops.push(...tagOps(object, paint, erased));
        continue;
      case ObjectKind.Excerpt:
        ops.push(...excerptOps(object, paint, erased));
        continue;
    }
    const shape = geometry.get(object.uuid);
    if (!shape) continue;
    const layer = groupLabel(object);
    for (const fill of shape.fills) {
      const color = asErased ? ERASED_HIGHLIGHT : paint(fill.argb, 'fill');
      ops.push({ kind: 'fill', uuid: object.uuid, rings: fill.rings, color, grain: false, layer });
    }
    const mainRole: ColorRole = object.kind === ObjectKind.Tape ? 'fill' : 'ink';
    const color = asErased ? ERASED_HIGHLIGHT : paint(object.argb, mainRole);
    const grain = object.kind === ObjectKind.Pencil && !asErased;
    ops.push({ kind: 'fill', uuid: object.uuid, rings: shape.stroke, color, grain, layer });
    if (shape.hatch && !asErased) {
      const hatch = hatchColor(color);
      ops.push({ kind: 'fill', uuid: object.uuid, rings: shape.hatch, color: hatch, grain, layer });
    }
  }

  let viewport: Rect = { left: 0, top: 0, right: page.width, bottom: page.height };
  if (settings.crop.enabled) {
    const content = contentBounds(ops);
    if (content) {
      const margin = settings.crop.margin;
      viewport = {
        left: Math.max(content.left - margin, 0),
        top: Math.max(content.top - margin, 0),
        right: Math.min(content.right + margin, page.width),
        bottom: Math.min(content.bottom + margin, page.height),
      };
    }
  }
  return { width: page.width, height: page.height, viewport, ops, missingFonts: [...missingFonts] };
}

/** Pages' objects that need vector geometry under these settings. */
export function objectsNeedingGeometry(
  page: Page,
  settings: ViewSettings,
  removed: ReadonlySet<string>,
): PageObject[] {
  return visibleObjects(page, settings, removed)
    .map(({ object }) => object)
    .filter(
      (object) =>
        object.kind === ObjectKind.Shape || object.kind === ObjectKind.Tape || isPenStroke(object),
    );
}

/** Convenience for callers that have the note: every page's objects with a given kind. */
export function countByKind(note: Note): Map<number, number> {
  const counts = new Map<number, number>();
  for (const page of note.pages) {
    for (const object of page.objects) {
      if (object.deleted) continue;
      counts.set(object.kind, (counts.get(object.kind) ?? 0) + 1);
    }
  }
  return counts;
}
