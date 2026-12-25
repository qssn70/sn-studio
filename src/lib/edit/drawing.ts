/**
 * Strokes written in SN Studio. A new stroke is a page object like the app's own: points in page
 * units (its transform is the identity), a width, a colour and the pen-engine record (`brush`) the
 * outline is computed from. They are drawn, exported and saved like any other stroke.
 */
import { i18n } from '../i18n.svelte';
import {
  IDENTITY,
  LineStyle,
  ObjectKind,
  type Brush,
  type InkPoint,
  type Note,
  type PageObject,
  type Rect,
} from '../format/note';
import { PAGE_UNITS_PER_WIDTH_MM } from './settings';

export interface PenKind {
  kind: number;
  label: string;
  /** The app's default width for the pen, in its menu's millimetres. */
  defaultWidthMm: number;
}

/** The pens that can write, with widths seen in the app's own notes. */
export const WRITING_PENS: readonly PenKind[] = [
  {
    kind: ObjectKind.Ballpoint,
    get label() {
      return i18n.m.kinds.ballpoint;
    },
    defaultWidthMm: 0.4,
  },
  {
    kind: ObjectKind.Fountain,
    get label() {
      return i18n.m.kinds.fountain;
    },
    defaultWidthMm: 0.35,
  },
  {
    kind: ObjectKind.Pencil,
    get label() {
      return i18n.m.kinds.pencil;
    },
    defaultWidthMm: 0.8,
  },
  {
    kind: ObjectKind.Calligraphy,
    get label() {
      return i18n.m.kinds.calligraphy;
    },
    defaultWidthMm: 0.5,
  },
  {
    kind: ObjectKind.SoftPaint,
    get label() {
      return i18n.m.kinds.softPaint;
    },
    defaultWidthMm: 0.5,
  },
  {
    kind: ObjectKind.Highlighter,
    get label() {
      return i18n.m.kinds.highlighter;
    },
    defaultWidthMm: 5,
  },
];

export const MIN_PEN_WIDTH_MM = 0.1;
export const MAX_PEN_WIDTH_MM = 10;

export interface PenChoice {
  kind: number;
  /** Opaque RGB; highlighters get their translucency from `strokeArgb`. */
  rgb: number;
  /** In the app's menu millimetres (`PAGE_UNITS_PER_WIDTH_MM`). */
  widthMm: number;
}

export function defaultPen(): PenChoice {
  return { kind: ObjectKind.Ballpoint, rgb: 0x000000, widthMm: 0.4 };
}

/** Ink starts black; a highlighter starts yellow. */
const DEFAULT_INK_RGB = 0x000000;
const DEFAULT_HIGHLIGHTER_RGB = 0xffd60a;

/**
 * A pen as first picked: its default width, in `rgb` (the note's own ink, say), else black (yellow
 * for the highlighter).
 */
export function defaultPenFor(kind: number, rgb?: number): PenChoice {
  const pen = WRITING_PENS.find((candidate) => candidate.kind === kind) ?? WRITING_PENS[0];
  const fallback = pen.kind === ObjectKind.Highlighter ? DEFAULT_HIGHLIGHTER_RGB : DEFAULT_INK_RGB;
  return { kind: pen.kind, rgb: rgb ?? fallback, widthMm: pen.defaultWidthMm };
}

/** The colour and width last used with each pen, by kind. */
export type PenMemory = Record<number, PenChoice>;

/** Bring stored pen memory back to valid choices; unknown pens are dropped. */
export function normalisePenMemory(value: unknown): PenMemory {
  if (typeof value !== 'object' || value === null) return {};
  const memory: PenMemory = {};
  for (const stored of Object.values(value)) {
    const pen = normalisePen(stored);
    const isKnown = WRITING_PENS.some(
      (candidate) => candidate.kind === (stored as PenChoice)?.kind,
    );
    if (isKnown) memory[pen.kind] = pen;
  }
  return memory;
}

/**
 * Switch to the pen `kind`, keeping the current pen's colour and width for when it comes back. A
 * pen never used before is `fresh`.
 */
export function switchPen(
  current: PenChoice,
  memory: PenMemory,
  fresh: PenChoice,
): { pen: PenChoice; memory: PenMemory } {
  const remembered = { ...memory, [current.kind]: current };
  return { pen: remembered[fresh.kind] ?? fresh, memory: remembered };
}

/** Width steps for the keyboard: a fixed ratio, rounded to the menu's 0.05 mm. */
const WIDTH_STEP_RATIO = 1.25;
const WIDTH_ROUNDING_MM = 0.05;

/** Clamp `widthMm` to the pen limits and round to two decimal places. */
export function clampPenWidthMm(widthMm: number): number {
  const clamped = Math.min(MAX_PEN_WIDTH_MM, Math.max(MIN_PEN_WIDTH_MM, widthMm));
  return Number(clamped.toFixed(2));
}

/** The next width up (`direction` 1) or down (-1), within the pen limits. */
export function steppedWidth(widthMm: number, direction: 1 | -1): number {
  const scaled = direction > 0 ? widthMm * WIDTH_STEP_RATIO : widthMm / WIDTH_STEP_RATIO;
  let rounded = Math.round(scaled / WIDTH_ROUNDING_MM) * WIDTH_ROUNDING_MM;
  // Small widths round back to where they were; move at least one step.
  if (Math.abs(rounded - widthMm) < WIDTH_ROUNDING_MM / 2) {
    rounded = widthMm + direction * WIDTH_ROUNDING_MM;
  }
  return clampPenWidthMm(rounded);
}

/** The app stores highlighter ink at half opacity (alpha 0x7F in every sample). */
const HIGHLIGHTER_ALPHA = 0x7f;
const OPAQUE_ALPHA = 0xff;
const RGB_MASK = 0xffffff;

export function strokeArgb(pen: PenChoice): number {
  const alpha = pen.kind === ObjectKind.Highlighter ? HIGHLIGHTER_ALPHA : OPAQUE_ALPHA;
  return ((alpha << 24) | (pen.rgb & RGB_MASK)) >>> 0;
}

/** Bring a stored pen choice back to a valid one. */
export function normalisePen(value: unknown): PenChoice {
  const fallback = defaultPen();
  if (typeof value !== 'object' || value === null) return fallback;
  const stored = value as Partial<PenChoice>;
  const pen = WRITING_PENS.find((candidate) => candidate.kind === stored.kind);
  const widthMm = Number(stored.widthMm);
  return {
    kind: pen?.kind ?? fallback.kind,
    rgb: Number.isInteger(stored.rgb) ? (stored.rgb! & RGB_MASK) >>> 0 : fallback.rgb,
    widthMm: Number.isFinite(widthMm)
      ? clampPenWidthMm(widthMm)
      : (pen?.defaultWidthMm ?? fallback.widthMm),
  };
}

/**
 * The pen-engine record of the app's own strokes (every sample note): full pressure is 32767 and
 * the pencil draws 2.5% darker. `displayScale` and `dpi` describe the tablet's screen; strokes
 * written here borrow them from the note when it has a stroke, as the fountain pen's speed rule
 * uses them.
 */
const DEFAULT_BRUSH: Brush = {
  alphaFactor: 1,
  brushShape: 1,
  directionEnabled: true,
  displayScale: 1.005,
  dpi: 228.178,
  maxPressure: 32767,
  pressureSensitivity: 0.375,
  smoothLevel: 0.2,
  velocityAmplifier: 0,
  velocityIgnoreThreshold: 0,
  velocityLowerBound: 0,
  velocitySensitivity: 0,
  velocityUpperBound: 0,
};
const PENCIL_ALPHA_FACTOR = 1.025;

/** The brush of the newest stroke of `kind` in the note, else the app's default for that pen. */
export function brushFor(note: Note, kind: number): Brush {
  let newestOfKind: PageObject | null = null;
  let newestAny: PageObject | null = null;
  for (const page of note.pages) {
    for (const object of page.objects) {
      if (!object.brush?.maxPressure || !object.points?.length) continue;
      if (!newestAny || object.createdMs > newestAny.createdMs) newestAny = object;
      if (object.kind === kind && (!newestOfKind || object.createdMs > newestOfKind.createdMs)) {
        newestOfKind = object;
      }
    }
  }
  if (newestOfKind?.brush) return { ...newestOfKind.brush };
  const screen = newestAny?.brush
    ? { displayScale: newestAny.brush.displayScale, dpi: newestAny.brush.dpi }
    : {};
  const alphaFactor = kind === ObjectKind.Pencil ? PENCIL_ALPHA_FACTOR : 1;
  return { ...DEFAULT_BRUSH, ...screen, alphaFactor };
}

/** Brushes by note (its source bytes, which edits keep) and pen kind. */
const noteBrushes = new WeakMap<Uint8Array, Map<number, Brush>>();

/**
 * `brushFor`, looked up once per note and pen: it reads every stroke of the note, and strokes
 * written here copy the brush they were given, so the answer does not change.
 */
export function noteBrush(source: Uint8Array, note: Note, kind: number): Brush {
  let byKind = noteBrushes.get(source);
  if (!byKind) {
    byKind = new Map();
    noteBrushes.set(source, byKind);
  }
  let brush = byKind.get(kind);
  if (!brush) {
    brush = brushFor(note, kind);
    byKind.set(kind, brush);
  }
  return brush;
}

/** Colours (RGB) of a page's highlighters and of its other ink, with how often each is used. */
interface PageInk {
  highlighter: Map<number, number>;
  ink: Map<number, number>;
}

/** Pages keep their object list until edited, so counts are kept per list. */
const pageInk = new WeakMap<readonly PageObject[], PageInk>();

function countPageInk(objects: readonly PageObject[]): PageInk {
  const cached = pageInk.get(objects);
  if (cached) return cached;
  const counts: PageInk = { highlighter: new Map(), ink: new Map() };
  for (const object of objects) {
    if (object.deleted || !WRITING_PENS.some((pen) => pen.kind === object.kind)) continue;
    const target = object.kind === ObjectKind.Highlighter ? counts.highlighter : counts.ink;
    const rgb = (object.argb & RGB_MASK) >>> 0;
    target.set(rgb, (target.get(rgb) ?? 0) + 1);
  }
  pageInk.set(objects, counts);
  return counts;
}

/** A few colours to start from when a note has little ink of its own. */
const STARTER_INK: readonly number[] = [0x000000, 0x1e66f5, 0xd20f39, 0x40a02b, 0x8839ef];
const STARTER_HIGHLIGHTER: readonly number[] = [0xffd60a, 0x7ee787, 0xff8fc7, 0x79c0ff, 0xffa657];

/**
 * Colours to offer for a pen: the note's own for that kind of pen (highlighter or ink), most used
 * first, then (unless `withStarters` is false) starter colours, `limit` in all.
 */
export function noteInkColours(
  note: Note,
  highlighter: boolean,
  limit: number,
  withStarters = true,
): number[] {
  const totals = new Map<number, number>();
  for (const page of note.pages) {
    const counts = countPageInk(page.objects);
    for (const [rgb, count] of highlighter ? counts.highlighter : counts.ink) {
      totals.set(rgb, (totals.get(rgb) ?? 0) + count);
    }
  }
  const used = [...totals].sort((first, second) => second[1] - first[1]).map(([rgb]) => rgb);
  const starters = withStarters ? (highlighter ? STARTER_HIGHLIGHTER : STARTER_INK) : [];
  return [...new Set([...used, ...starters])].slice(0, limit);
}

/** Your own pen colours are kept up to this many; more are not added. */
export const MAX_SAVED_INK_COLOURS = 48;
const MAX_RGB = 0xffffff;
const MAX_CHANNEL = 255;
const HEX_RADIX = 16;
const BITS_PER_CHANNEL = 8;

/** The valid, distinct `0xRRGGBB` colours of a stored palette, in order. */
export function normaliseInkColours(value: unknown): number[] {
  if (!Array.isArray(value)) return [];
  const valid = value.filter(
    (rgb): rgb is number => Number.isInteger(rgb) && rgb >= 0 && rgb <= MAX_RGB,
  );
  return [...new Set(valid)].slice(0, MAX_SAVED_INK_COLOURS);
}

/** `#rgb`, `#rrggbb` or CSS `#rrggbbaa` (alpha ignored), not followed by more hex digits. */
const HEX_COLOUR = /#([0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3})(?![0-9a-f])/gi;
/** A colour row of a GIMP palette (.gpl): red, green and blue from 0 to 255, then a name. */
const GIMP_PALETTE_ROW = /^\s*(\d{1,3})\s+(\d{1,3})\s+(\d{1,3})(?:\s|$)/;

function hexCodeRgb(code: string): number {
  const digits = code.length === 3 ? [...code].map((digit) => digit + digit).join('') : code;
  return parseInt(digits.slice(0, 6), HEX_RADIX);
}

/**
 * The colours in a palette or theme file, in order and each once, as `0xRRGGBB`: hex codes
 * anywhere in the text (TOML and JSON themes, CSS, plain lists) and the rows of a GIMP palette.
 */
export function parseInkColours(text: string): number[] {
  const found: number[] = [];
  for (const line of text.split(/\r?\n/)) {
    const row = GIMP_PALETTE_ROW.exec(line);
    if (row) {
      const channels = row.slice(1, 4).map(Number);
      if (channels.every((channel) => channel <= MAX_CHANNEL)) {
        const [red, green, blue] = channels;
        found.push((red << (2 * BITS_PER_CHANNEL)) | (green << BITS_PER_CHANNEL) | blue);
      }
      continue;
    }
    for (const match of line.matchAll(HEX_COLOUR)) found.push(hexCodeRgb(match[1]));
  }
  return [...new Set(found)];
}

// ---------------------------------------------------------------------------
// Points
// ---------------------------------------------------------------------------

/**
 * The app's strokes sit at full pressure for most of their length (median 32767 in the samples), so
 * a stylus reaches full pressure at half of its range; lighter touches draw thinner. A mouse has no
 * pressure and writes at full pressure.
 */
const STYLUS_PRESSURE_GAIN = 2;
/** Some styluses report 0 on the first contact; a stroke never starts thinner than this share. */
const MIN_PRESSURE_SHARE = 0.1;
/**
 * The tilt bytes the app records, typical of the samples. Rendering does not use them and the
 * browser's tilt angles have no known mapping to them, so new strokes store these.
 */
const TYPICAL_TILT_X = 33;
const TYPICAL_TILT_Y = 12;

export interface PointerSample {
  /** Page units. */
  x: number;
  y: number;
  /** 0 to 1, as `PointerEvent.pressure`. */
  pressure: number;
  /** `PointerEvent.pointerType`. */
  pointerType: string;
  /** Milliseconds, any origin. */
  timeMs: number;
}

/** A point of a stroke that started at `startMs`, pressure scaled to the brush. */
export function inkPoint(sample: PointerSample, startMs: number, brush: Brush): InkPoint {
  const maxPressure = brush.maxPressure ?? DEFAULT_BRUSH.maxPressure!;
  const share =
    sample.pointerType === 'pen'
      ? Math.min(1, Math.max(MIN_PRESSURE_SHARE, sample.pressure * STYLUS_PRESSURE_GAIN))
      : 1;
  return {
    x: sample.x,
    y: sample.y,
    tiltX: TYPICAL_TILT_X,
    tiltY: TYPICAL_TILT_Y,
    pressure: Math.round(share * maxPressure),
    timeMs: Math.max(0, Math.round(sample.timeMs - startMs)),
  };
}

function strokeBounds(points: readonly InkPoint[], width: number): Rect {
  const half = width / 2;
  // A loop, not Math.min(...xs): a long stroke has more points than a call takes arguments.
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (const { x, y } of points) {
    left = Math.min(left, x);
    top = Math.min(top, y);
    right = Math.max(right, x);
    bottom = Math.max(bottom, y);
  }
  return { left: left - half, top: top - half, right: right + half, bottom: bottom + half };
}

export interface NewStroke {
  uuid: string;
  pen: PenChoice;
  brush: Brush;
  points: InkPoint[];
  /** Wall-clock time of the first point (Unix milliseconds). */
  createdMs: number;
}

/** The page object of a stroke written here. Its points file is chosen when the note is saved. */
export function strokeObject(stroke: NewStroke): PageObject {
  if (stroke.points.length === 0) throw new Error('a stroke needs at least one point');
  const width = stroke.pen.widthMm * PAGE_UNITS_PER_WIDTH_MM;
  const lastPoint = stroke.points[stroke.points.length - 1];
  return {
    uuid: stroke.uuid,
    kind: stroke.pen.kind,
    createdMs: stroke.createdMs,
    modifiedMs: stroke.createdMs + lastPoint.timeMs,
    argb: strokeArgb(stroke.pen),
    width,
    bounds: strokeBounds(stroke.points, width),
    transform: { ...IDENTITY },
    deleted: false,
    // The app keeps every highlighter under the other ink (`KEY_BOTTOM` in all samples).
    drawAtBottom: stroke.pen.kind === ObjectKind.Highlighter,
    roundCorner: true,
    lineStyle: LineStyle.Solid,
    brush: stroke.brush,
    pointsFileId: null,
    featureCollection: null,
    resource: null,
    shapeFillArgb: null,
    points: stroke.points,
    text: null,
    table: null,
    tags: null,
    tape: null,
    excerpt: null,
    transcript: null,
    overflow: null,
  };
}
