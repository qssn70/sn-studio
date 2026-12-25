/**
 * Fonts for text boxes and tags. By default text uses the browser's `sans-serif` font (and
 * standard Helvetica in PDFs) with Android's default line-height metrics. Users can also supply
 * `.ttf` or `.otf` files in the browser; those are parsed for their vertical metrics and
 * registered as CSS `FontFace`s and PDF fonts.
 */
import { i18n } from '../i18n.svelte';

/**
 * Vertical metrics in ems, as Android lays out a line: `ascent` and `descent` set the line height;
 * with font padding on, the first line starts `top` above its baseline and the last ends `bottom`
 * below it.
 */
export interface FontMetrics {
  ascent: number;
  descent: number;
  top: number;
  bottom: number;
  /** Distance of the underline's centre below the baseline, and its thickness. */
  underlineOffset: number;
  underlineThickness: number;
}

export const DEFAULT_FONT_METRICS: FontMetrics = {
  ascent: 1900 / 2048,
  descent: 500 / 2048,
  top: 2163 / 2048,
  bottom: 555 / 2048,
  underlineOffset: 150 / 2048 + 50 / 2048,
  underlineThickness: 100 / 2048,
};

export interface ParsedFontFile {
  familyName: string | null;
  metrics: FontMetrics;
  /**
   * Whether PDF export may embed only the glyphs it uses. fontkit 1.1.1 writes a subset with a
   * short offset table, which cannot point at a glyph of odd length; such a font is embedded whole.
   */
  subsetInPdf: boolean;
}

export interface UserFont {
  /** Normalised font key, e.g. 'librebaskerville'. */
  key: string;
  /** Display name, e.g. 'Libre Baskerville'. */
  name: string;
  /** Original uploaded file name. */
  fileName: string;
  /** Unique CSS font-family name registered in `document.fonts`. */
  cssFamily: string;
  metrics: FontMetrics;
  bytes: Uint8Array<ArrayBuffer>;
  subsetInPdf: boolean;
}

/** A font choice: `family` is a normalised user-font key, or null for the default sans-serif. */
export interface FontChoice {
  family: string | null;
  bold: boolean;
  italic: boolean;
}

export interface ResolvedFont {
  family: string | null;
  /** The system font has bold and italic faces; custom font files in notes use one style. */
  hasStyles: boolean;
  /** The app's name for a custom font file not supplied by the user, else null. */
  missing: string | null;
}

const SYSTEM_FONT_NAMES = new Set(['', 'default', 'defaultfont', 'system', 'sansserif']);

const VALID_SFNT_VERSIONS = new Set([0x00010000, 0x74727565 /* true */, 0x4f54544f /* OTTO */]);

/** Strip folder path and `.ttf`/`.otf` extension: `.../font/Libre Baskerville.ttf` -> `Libre Baskerville`. */
export function fontStem(face: string): string {
  const base = face.split('/').pop() ?? face;
  return base.replace(/\.(ttf|otf)$/i, '').trim();
}

export function normaliseFontKey(name: string): string {
  return name
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, '');
}

/**
 * Extract `{ key, name }` for a custom font reference, or null when it names the system/default font.
 */
export function customFontRef(face: string): { key: string; name: string } | null {
  const name = fontStem(face);
  const key = normaliseFontKey(name);
  if (!key || SYSTEM_FONT_NAMES.has(key)) return null;
  return { key, name };
}

interface SfntTable {
  offset: number;
  length: number;
}

function readSfntTables(view: DataView): Map<string, SfntTable> {
  if (view.byteLength < 12) throw new Error(i18n.m.errors.fontTooSmall);
  const version = view.getUint32(0);
  if (!VALID_SFNT_VERSIONS.has(version)) throw new Error(i18n.m.errors.invalidFontType);
  const tableCount = view.getUint16(4);
  if (12 + tableCount * 16 > view.byteLength) throw new Error(i18n.m.errors.truncatedFontDirectory);
  const tables = new Map<string, SfntTable>();
  for (let index = 0; index < tableCount; index++) {
    const record = 12 + index * 16;
    const tag = String.fromCharCode(...[0, 1, 2, 3].map((byte) => view.getUint8(record + byte)));
    const offset = view.getUint32(record + 8);
    const length = view.getUint32(record + 12);
    if (offset + length <= view.byteLength) tables.set(tag, { offset, length });
  }
  return tables;
}

function oddLengthGlyphs(
  view: DataView,
  head: SfntTable,
  maxp: SfntTable,
  loca: SfntTable,
): number {
  const isLongLoca = view.getInt16(head.offset + 50) === 1;
  const glyphCount = view.getUint16(maxp.offset + 4);
  const entryBytes = isLongLoca ? 4 : 2;
  if ((glyphCount + 1) * entryBytes > loca.length) return 0;
  const offset = (index: number) =>
    isLongLoca
      ? view.getUint32(loca.offset + index * 4)
      : view.getUint16(loca.offset + index * 2) * 2;
  let odd = 0;
  for (let index = 0; index < glyphCount; index++) {
    if ((offset(index + 1) - offset(index)) % 2 !== 0) odd++;
  }
  return odd;
}

function decodeNameString(
  view: DataView,
  start: number,
  length: number,
  platformId: number,
): string | null {
  if (start < 0 || start + length > view.byteLength) return null;
  if (platformId === 3 || platformId === 0) {
    let text = '';
    for (let offset = 0; offset + 1 < length; offset += 2) {
      text += String.fromCharCode(view.getUint16(start + offset));
    }
    return text.trim() || null;
  }
  if (platformId === 1) {
    let text = '';
    for (let offset = 0; offset < length; offset++) {
      text += String.fromCharCode(view.getUint8(start + offset));
    }
    return text.trim() || null;
  }
  return null;
}

function readFamilyName(view: DataView, nameTable: SfntTable | undefined): string | null {
  if (!nameTable || nameTable.length < 6) return null;
  const count = view.getUint16(nameTable.offset + 2);
  const storageOffset = nameTable.offset + view.getUint16(nameTable.offset + 4);
  if (nameTable.offset + 6 + count * 12 > view.byteLength) return null;

  // Prefer Typographic Family (16) over Font Family (1), and Windows Unicode (3) over Mac (1).
  let bestScore = -1;
  let bestName: string | null = null;
  for (let index = 0; index < count; index++) {
    const record = nameTable.offset + 6 + index * 12;
    const platformId = view.getUint16(record);
    const nameId = view.getUint16(record + 6);
    if (nameId !== 1 && nameId !== 16) continue;
    const length = view.getUint16(record + 8);
    const offset = storageOffset + view.getUint16(record + 10);
    const decoded = decodeNameString(view, offset, length, platformId);
    if (!decoded) continue;
    const score = (nameId === 16 ? 10 : 0) + (platformId === 3 ? 3 : platformId === 0 ? 2 : 1);
    if (score > bestScore) {
      bestScore = score;
      bestName = decoded;
    }
  }
  return bestName;
}

/** Validate a `.ttf` or `.otf` font file and extract its vertical metrics, family name and PDF subsetting safety. */
export function parseFontFile(bytes: Uint8Array): ParsedFontFile {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tables = readSfntTables(view);
  const head = tables.get('head');
  const hhea = tables.get('hhea');
  if (!head || head.length < 54 || !hhea || hhea.length < 36) {
    throw new Error(i18n.m.errors.missingFontMetrics);
  }
  const unitsPerEm = view.getUint16(head.offset + 18);
  if (unitsPerEm === 0) throw new Error(i18n.m.errors.invalidUnitsPerEm);
  const yMin = view.getInt16(head.offset + 38);
  const yMax = view.getInt16(head.offset + 42);
  const hheaAscent = view.getInt16(hhea.offset + 4);
  const hheaDescent = view.getInt16(hhea.offset + 6);

  const ascent = Math.max(0, hheaAscent / unitsPerEm);
  const descent = Math.max(0, -hheaDescent / unitsPerEm);
  const top = Math.max(ascent, yMax / unitsPerEm);
  const bottom = Math.max(descent, -yMin / unitsPerEm);

  const post = tables.get('post');
  const underlineThicknessRaw = post && post.length >= 12 ? view.getInt16(post.offset + 10) : 0;
  const underlinePositionRaw = post && post.length >= 12 ? view.getInt16(post.offset + 8) : 0;
  const underlineThickness =
    underlineThicknessRaw > 0
      ? underlineThicknessRaw / unitsPerEm
      : DEFAULT_FONT_METRICS.underlineThickness;
  const underlineOffset =
    underlinePositionRaw < 0
      ? -underlinePositionRaw / unitsPerEm + underlineThickness / 2
      : DEFAULT_FONT_METRICS.underlineOffset;

  const maxp = tables.get('maxp');
  const loca = tables.get('loca');
  const subsetInPdf =
    maxp && maxp.length >= 6 && loca ? oddLengthGlyphs(view, head, maxp, loca) === 0 : true;

  return {
    familyName: readFamilyName(view, tables.get('name')),
    metrics: { ascent, descent, top, bottom, underlineOffset, underlineThickness },
    subsetInPdf,
  };
}

// ---------------------------------------------------------------------------
// User-supplied font registry & browser measurement
// ---------------------------------------------------------------------------

const registeredFonts = new Map<string, UserFont>();
const loadedFaceInstances = new Map<string, FontFace>();
const widthCache = new Map<string, number>();

export function registerUserFont(font: UserFont, face?: FontFace): void {
  const previousFace = loadedFaceInstances.get(font.key);
  if (previousFace && typeof document !== 'undefined') document.fonts?.delete(previousFace);
  registeredFonts.set(font.key, font);
  if (face) loadedFaceInstances.set(font.key, face);
  else loadedFaceInstances.delete(font.key);
  widthCache.clear();
}

export function unregisterUserFont(key: string): void {
  const previousFace = loadedFaceInstances.get(key);
  if (previousFace && typeof document !== 'undefined') document.fonts?.delete(previousFace);
  loadedFaceInstances.delete(key);
  registeredFonts.delete(key);
  widthCache.clear();
}

export function clearUserFonts(): void {
  if (typeof document !== 'undefined') {
    for (const face of loadedFaceInstances.values()) document.fonts?.delete(face);
  }
  loadedFaceInstances.clear();
  registeredFonts.clear();
  widthCache.clear();
}

export function getUserFont(key: string | null): UserFont | undefined {
  return key ? registeredFonts.get(key) : undefined;
}

export function fontMetrics(family: string | null): FontMetrics {
  return getUserFont(family)?.metrics ?? DEFAULT_FONT_METRICS;
}

/**
 * Resolve the font for a run: its `<font face>` if it names one, else the box's `fontFace`.
 * Custom font files use a user-supplied font when present, or fall back to the default font and
 * report through `missing`.
 */
export function resolveFont(boxFace: string | undefined, runFace: string | null): ResolvedFont {
  const face = runFace ?? boxFace ?? '';
  const ref = customFontRef(face);
  if (!ref) return { family: null, hasStyles: true, missing: null };
  if (registeredFonts.has(ref.key)) return { family: ref.key, hasStyles: false, missing: null };
  return { family: null, hasStyles: false, missing: ref.name };
}

export function fontKey(choice: FontChoice): string {
  return `${choice.family ?? 'default'}|${choice.bold ? 'bold' : 'regular'}|${choice.italic ? 'italic' : 'upright'}`;
}

/** CSS `font` shorthand for canvas text at `size` pixels. */
export function cssFont(choice: FontChoice, size: number): string {
  const style = choice.italic ? 'italic' : 'normal';
  const weight = choice.bold ? 700 : 400;
  const userFont = getUserFont(choice.family);
  if (userFont) return `${style} ${weight} ${size}px "${userFont.cssFamily}", sans-serif`;
  return `${style} ${weight} ${size}px sans-serif`;
}

/** Text is measured at this size and scaled, so widths do not depend on hinting. */
const MEASURE_SIZE = 100;
let measureContext: OffscreenCanvasRenderingContext2D | null = null;

/** Advance width of `text` in ems, measured by the browser with the active font. */
export function measureEm(text: string, choice: FontChoice): number {
  const faceKey = fontKey(choice);
  const key = `${faceKey}\u0000${text}`;
  const cached = widthCache.get(key);
  if (cached !== undefined) return cached;
  measureContext ??= new OffscreenCanvas(1, 1).getContext('2d')!;
  measureContext.font = cssFont(choice, MEASURE_SIZE);
  const width = measureContext.measureText(text).width / MEASURE_SIZE;
  widthCache.set(key, width);
  return width;
}
