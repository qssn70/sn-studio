/**
 * What is in the open notes: pen groups for the filter panel and colours for the palette panel.
 */
import { i18n } from '../i18n.svelte';
import { ObjectKind, pagePoints, type Note, type PageObject } from '../format/note';
import { parseRichText } from '../format/richText';
import { argbToRgba, remapKey, rgbHex, type ColorRole, type Rgba } from './color';
import { groupKey, widthMm } from './settings';
import { customFontRef } from '../render/fonts';
import {
  localizedGroupLabel,
  isPenStroke,
  ITEM_KINDS,
  localizedKindName,
  storedGridColor,
  storedPageColor,
} from '../render/scene';

/** Custom font files named by text boxes across `notes`, sorted by display name. */
export function noteFonts(notes: Note[]): { key: string; name: string }[] {
  const found = new Map<string, string>();
  const add = (face: string | null | undefined) => {
    if (!face) return;
    const ref = customFontRef(face);
    if (ref && !found.has(ref.key)) found.set(ref.key, ref.name);
  };
  for (const note of notes) {
    for (const page of note.pages) {
      for (const object of page.objects) {
        if (object.deleted || !object.text) continue;
        add(object.text.style.fontFace);
        if (!object.text.html) continue;
        for (const paragraph of parseRichText(object.text.html)) {
          for (const run of paragraph.runs) add(run.face);
        }
      }
    }
  }
  return [...found.entries()]
    .map(([key, name]) => ({ key, name }))
    .sort((first, second) => first.name.localeCompare(second.name, i18n.locale));
}

export interface PenGroup {
  key: string;
  label: string;
  kind: number;
  kindName: string;
  argb: number;
  widthMm: number;
  lineStyle: number;
  count: number;
}

export interface PaletteEntry {
  /** The remap key, `${role}:${#rrggbb}`. */
  key: string;
  role: ColorRole;
  color: Rgba;
  count: number;
}

const WHITE_ARGB = 0xffffffff;

export function penGroups(notes: Note[]): PenGroup[] {
  const groups = new Map<string, PenGroup>();
  for (const note of notes) {
    for (const page of note.pages) {
      for (const object of page.objects) {
        if (object.deleted) continue;
        const isDrawable = isPenStroke(object) || object.kind === ObjectKind.Shape;
        if (!isDrawable) continue;
        const key = groupKey(object);
        const existing = groups.get(key);
        if (existing) {
          existing.count++;
          continue;
        }
        groups.set(key, {
          key,
          label: localizedGroupLabel(object),
          kind: object.kind,
          kindName: localizedKindName(object.kind),
          argb: object.argb,
          widthMm: widthMm(object),
          lineStyle: object.lineStyle,
          count: 1,
        });
      }
    }
  }
  return [...groups.values()].sort((a, b) => a.kind - b.kind || b.count - a.count);
}

/**
 * The colours an object is drawn with, by role. Overflow pieces repeat their source object's
 * colours and add none.
 */
export function objectColours(object: PageObject): { role: ColorRole; argb: number }[] {
  if (object.overflow) return [];
  const colours: { role: ColorRole; argb: number }[] = [];
  if (isPenStroke(object) || object.kind === ObjectKind.Shape) {
    colours.push({ role: 'ink', argb: object.argb });
    for (const feature of object.featureCollection?.features ?? []) {
      const fill = feature.properties?.fillAttr;
      if (fill?.enableColor) colours.push({ role: 'fill', argb: fill.color >>> 0 });
    }
  }
  if (object.text) {
    colours.push({ role: 'ink', argb: object.argb });
    const paragraphs = object.text.html ? parseRichText(object.text.html) : [];
    for (const run of paragraphs.flatMap((paragraph) => paragraph.runs)) {
      if (run.argb !== null) colours.push({ role: 'ink', argb: run.argb });
    }
  }
  if (object.table) {
    colours.push({ role: 'ink', argb: object.table.strokeArgb });
    for (const cell of object.table.cells) {
      if (cell.fillArgb !== null) colours.push({ role: 'fill', argb: cell.fillArgb });
    }
  }
  for (const tag of object.tags ?? []) colours.push({ role: 'fill', argb: tag.argb });
  if (object.kind === ObjectKind.Tape) colours.push({ role: 'fill', argb: object.argb });
  if (object.excerpt) colours.push({ role: 'ink', argb: object.excerpt.argb });
  return colours;
}

export function palette(notes: Note[]): PaletteEntry[] {
  const entries = new Map<string, PaletteEntry>();
  const add = (role: ColorRole, argb: number) => {
    const color = { ...argbToRgba(argb), a: 1 };
    const key = remapKey(role, color);
    const existing = entries.get(key);
    if (existing) existing.count++;
    else entries.set(key, { key, role, color, count: 1 });
  };
  for (const note of notes) {
    for (const page of note.pages) {
      add('page', storedPageColor(page) ?? WHITE_ARGB);
      if (page.template?.properties.layoutType === 'LayoutDotted')
        add('grid', storedGridColor(page));
      for (const object of page.objects) {
        if (object.deleted) continue;
        for (const { role, argb } of objectColours(object)) add(role, argb);
      }
    }
  }
  const roleOrder: ColorRole[] = ['page', 'grid', 'ink', 'fill'];
  return [...entries.values()].sort(
    (a, b) => roleOrder.indexOf(a.role) - roleOrder.indexOf(b.role) || b.count - a.count,
  );
}

export interface NoteSummary {
  pages: number;
  strokes: number;
  erased: number;
  shapes: number;
  images: number;
  points: number;
  byKind: { name: string; count: number }[];
  /** Text boxes, stickers, tables, tags, tape and excerpts that are not erased. */
  items: { kind: number; name: string; count: number }[];
  written: { first: number; last: number } | null;
}

export interface RecordingInfo {
  uuid: string;
  title: string;
  durationMs: number | null;
  /** Archive path of the audio file, or null when the note does not say where it is. */
  path: string | null;
  transcript: string | null;
  createdMs: number;
}

/** Voice recordings that are not erased, filed under the notebook or a page, oldest first. */
export function recordings(note: Note): RecordingInfo[] {
  const objects = [...note.notebookObjects, ...note.pages.flatMap((page) => page.objects)];
  return objects
    .filter((object) => object.kind === ObjectKind.Recording && !object.deleted)
    .map((object) => {
      const relativePath = object.resource?.relativePath?.replace(/^\/+/, '');
      return {
        uuid: object.uuid,
        title: object.resource?.title ?? i18n.m.kinds.recording,
        durationMs: object.resource?.audioDuration ?? null,
        path: relativePath ? `resource/data/${relativePath}` : null,
        transcript: object.transcript,
        createdMs: object.createdMs,
      };
    })
    .sort((first, second) => first.createdMs - second.createdMs);
}

/** Plural labels for the filter and info panels. */
export const ITEM_NAMES: Record<number, string> = {
  get [ObjectKind.Text]() {
    return i18n.m.items.text;
  },
  get [ObjectKind.Sticker]() {
    return i18n.m.items.sticker;
  },
  get [ObjectKind.Table]() {
    return i18n.m.items.table;
  },
  get [ObjectKind.Tag]() {
    return i18n.m.items.tag;
  },
  get [ObjectKind.Tape]() {
    return i18n.m.items.tape;
  },
  get [ObjectKind.Excerpt]() {
    return i18n.m.items.excerpt;
  },
};

/** Live page items of each kind in the notes, for the filter panel. */
export function itemCounts(notes: Note[]): { kind: number; name: string; count: number }[] {
  const counts = new Map<number, number>();
  for (const note of notes) {
    for (const page of note.pages) {
      for (const object of page.objects) {
        const isItem = ITEM_KINDS.includes(object.kind) && !object.deleted && !object.overflow;
        if (isItem) counts.set(object.kind, (counts.get(object.kind) ?? 0) + 1);
      }
    }
  }
  return ITEM_KINDS.filter((kind) => counts.has(kind)).map((kind) => ({
    kind,
    name: ITEM_NAMES[kind],
    count: counts.get(kind)!,
  }));
}

export function summarise(note: Note): NoteSummary {
  const byKind = new Map<string, number>();
  let strokes = 0;
  let erased = 0;
  let shapes = 0;
  let images = 0;
  let points = 0;
  let first = Infinity;
  let last = -Infinity;
  for (const page of note.pages) {
    for (const object of page.objects) {
      if (object.deleted) {
        erased++;
        continue;
      }
      first = Math.min(first, object.createdMs);
      last = Math.max(last, object.modifiedMs);
      if (object.kind === ObjectKind.Shape) shapes++;
      else if (object.kind === ObjectKind.Image) images++;
      else if (isPenStroke(object)) {
        strokes++;
        points += pagePoints(object).length;
        const name = localizedKindName(object.kind);
        byKind.set(name, (byKind.get(name) ?? 0) + 1);
      }
    }
  }
  return {
    pages: note.pages.length,
    strokes,
    erased,
    shapes,
    images,
    points,
    byKind: [...byKind].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count),
    items: itemCounts([note]),
    written: Number.isFinite(first) ? { first, last } : null,
  };
}

export function swatch(color: Rgba): string {
  return rgbHex(color);
}
