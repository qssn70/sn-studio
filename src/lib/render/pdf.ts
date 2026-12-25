/**
 * Vector PDF export. Each page's content stream is written directly (Flate-compressed): ink and
 * shapes are filled paths with the nonzero rule, pictures are the note's original image files, and
 * the grid is drawn as vector dots or lines. Text is real text using the standard PDF sans-serif
 * font, or any `.ttf`/`.otf` font files the user supplied (embedded on demand), so it can be
 * selected and searched. Pages imported from a PDF keep that PDF page as vectors: it is embedded
 * as a form XObject. Only three things are rasterised: SVG stickers, which PDF cannot hold, a text
 * box with characters the active font lacks (emoji, other scripts), which is drawn as an image at
 * `RASTER_DPI` so those characters still print, and a PDF page that cannot be copied (an encrypted
 * PDF), which is drawn with pdf.js at `PDF_FALLBACK_DPI`.
 */
import { i18n } from '../i18n.svelte';
import {
  PDFDocument,
  PDFName,
  StandardFonts,
  type PDFEmbeddedPage,
  type PDFFont,
  type PDFImage,
  type PDFPage,
  type PDFRef,
} from 'pdf-lib';
import { APP_NAME } from '../brand';
import { PAGE_LABEL_SIZE_MM, type SheetLayout } from '../print/layout';
import { number } from './numbers';
import type { Note } from '../format/note';
import type { FlatRings } from '../geometry/objects';
import type { Rgba } from '../edit/color';
import { decodeSvg, drawScene, isSvg, pdfPictureKey, PENCIL_GRAIN_MEAN, textLines } from './canvas';
import { fontKey, fontMetrics, getUserFont, type FontChoice } from './fonts';
import { pdfPagePng, pdfPagesOf } from './pdfPages';
import { picturesFor } from './pipeline';
import type { DrawOp, PageScene, PdfPageOp, TextOp } from './scene';
import { decorationBars } from './text';
import { PAGE_UNITS_PER_MM } from '../edit/settings';

const POINTS_PER_MM = 72 / 25.4;
const POINTS_PER_UNIT = POINTS_PER_MM / PAGE_UNITS_PER_MM;
/** Cubic Bezier handle length for a quarter circle. */
const CIRCLE_KAPPA = 0.5522847498;

export interface PdfPage {
  scene: PageScene;
  note: Note;
  /** Identifies the note so a picture used on several pages is embedded once. */
  noteKey: string;
  /** Print the page on a sheet of paper; without it the PDF page is the viewport's size. */
  sheet?: { layout: SheetLayout; label: string | null; labelBaseline: number };
}

const PAGE_LABEL_GREY = 0.45;

/** Colour channels need four decimals: two would shift 8-bit values by up to 1.3 levels. */
function channel(value: number): string {
  return (value / 255).toFixed(4).replace(/\.?0+$/, '') || '0';
}

function colorOperands(color: Rgba): string {
  return `${channel(color.r)} ${channel(color.g)} ${channel(color.b)}`;
}

function ringsPath(rings: FlatRings, out: string[]): void {
  let offset = 0;
  for (const length of rings.lengths) {
    if (length > 0) {
      out.push(`${number(rings.coords[offset])} ${number(rings.coords[offset + 1])} m`);
      for (let vertex = 1; vertex < length; vertex++) {
        const x = rings.coords[offset + 2 * vertex];
        const y = rings.coords[offset + 2 * vertex + 1];
        out.push(`${number(x)} ${number(y)} l`);
      }
      out.push('h');
    }
    offset += 2 * length;
  }
}

function circlePath(cx: number, cy: number, r: number, out: string[]): void {
  const k = r * CIRCLE_KAPPA;
  out.push(
    `${number(cx + r)} ${number(cy)} m`,
    `${number(cx + r)} ${number(cy + k)} ${number(cx + k)} ${number(cy + r)} ${number(cx)} ${number(cy + r)} c`,
    `${number(cx - k)} ${number(cy + r)} ${number(cx - r)} ${number(cy + k)} ${number(cx - r)} ${number(cy)} c`,
    `${number(cx - r)} ${number(cy - k)} ${number(cx - k)} ${number(cy - r)} ${number(cx)} ${number(cy - r)} c`,
    `${number(cx + k)} ${number(cy - r)} ${number(cx + r)} ${number(cy - k)} ${number(cx + r)} ${number(cy)} c`,
    'h',
  );
}

function isPng(bytes: Uint8Array): boolean {
  return bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
}

function isJpeg(bytes: Uint8Array): boolean {
  return bytes[0] === 0xff && bytes[1] === 0xd8;
}

/** Longest side, in pixels, of a rasterised SVG sticker. */
const SVG_RASTER_PIXELS = 2048;
const RASTER_DPI = 600;
/** Resolution of a PDF page that cannot be embedded as vectors. */
const PDF_FALLBACK_DPI = 300;
const MM_PER_INCH = 25.4;

async function canvasPng(canvas: OffscreenCanvas): Promise<Uint8Array> {
  const png = await canvas.convertToBlob({ type: 'image/png' });
  return new Uint8Array(await png.arrayBuffer());
}

/**
 * PDF embeds PNG and JPEG directly; SVG is rasterised and anything else (e.g. WebP) is converted to
 * PNG losslessly.
 */
async function embedPicture(document: PDFDocument, bytes: Uint8Array): Promise<PDFImage> {
  if (isJpeg(bytes)) return document.embedJpg(bytes);
  if (isPng(bytes)) return document.embedPng(bytes);
  if (isSvg(bytes)) {
    const image = await decodeSvg(bytes);
    const aspect = image.width && image.height ? image.width / image.height : 1;
    const width = Math.round(aspect >= 1 ? SVG_RASTER_PIXELS : SVG_RASTER_PIXELS * aspect);
    const height = Math.round(aspect >= 1 ? SVG_RASTER_PIXELS / aspect : SVG_RASTER_PIXELS);
    const canvas = new OffscreenCanvas(width, height);
    canvas.getContext('2d')!.drawImage(image, 0, 0, width, height);
    return document.embedPng(await canvasPng(canvas));
  }
  const bitmap = await createImageBitmap(new Blob([bytes as BlobPart]));
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0);
  return document.embedPng(await canvasPng(canvas));
}

/** Page-unit box around every glyph of a text operation, for rasterising it. */
function textExtent(op: TextOp): { left: number; top: number; right: number; bottom: number } {
  const extent = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };
  for (const line of textLines(op)) {
    for (const run of line.runs) {
      const metrics = fontMetrics(run.font.family);
      // Italic overhang and fallback glyphs can reach past the advance; leave half an em.
      extent.left = Math.min(extent.left, run.x - op.size / 2);
      extent.right = Math.max(extent.right, run.x + run.width + op.size / 2);
      extent.top = Math.min(extent.top, line.baseline - metrics.top * op.size * 1.5);
      extent.bottom = Math.max(extent.bottom, line.baseline + metrics.bottom * op.size * 1.5);
    }
  }
  return extent;
}

/** The text operation drawn by the browser, which has fonts for every character, as a PNG. */
async function rasterText(op: TextOp) {
  const extent = textExtent(op);
  const scale = RASTER_DPI / MM_PER_INCH / PAGE_UNITS_PER_MM;
  const canvas = new OffscreenCanvas(
    Math.max(1, Math.ceil((extent.right - extent.left) * scale)),
    Math.max(1, Math.ceil((extent.bottom - extent.top) * scale)),
  );
  const scene: PageScene = {
    width: extent.right,
    height: extent.bottom,
    viewport: extent,
    ops: [op],
    missingFonts: [],
  };
  drawScene(canvas.getContext('2d')!, scene, { scale, pictures: new Map() });
  return { png: await canvasPng(canvas), rect: extent };
}

/** Whether every character of the operation's runs is in its embedded font. */
function fontsCover(op: TextOp, fonts: Map<string, PDFFont>): boolean {
  for (const line of textLines(op)) {
    for (const run of line.runs) {
      const covered = new Set(fonts.get(fontKey(run.font))!.getCharacterSet());
      for (const character of run.text) {
        if (character !== ' ' && !covered.has(character.codePointAt(0)!)) return false;
      }
    }
  }
  return true;
}

class PageWriter {
  private alphaStates = new Map<number, string>();
  private xObjectNames = new Map<PDFRef, string>();
  private fontNames = new Map<PDFFont, string>();
  readonly out: string[] = [];

  constructor(
    private readonly document: PDFDocument,
    private readonly page: PDFPage,
  ) {}

  alpha(alpha: number): string {
    const rounded = Math.round(alpha * 10000) / 10000;
    const existing = this.alphaStates.get(rounded);
    if (existing) return existing;
    const state = this.document.context.obj({ Type: 'ExtGState', ca: rounded, CA: rounded });
    const name = this.page.node.newExtGState('GS', state).asString();
    this.alphaStates.set(rounded, name);
    return name;
  }

  /** The page's resource name of an image or an embedded PDF page. */
  xObject(object: PDFImage | PDFEmbeddedPage): string {
    const existing = this.xObjectNames.get(object.ref);
    if (existing) return existing;
    const name = this.page.node.newXObject('X', object.ref).asString();
    this.xObjectNames.set(object.ref, name);
    return name;
  }

  font(font: PDFFont): string {
    const existing = this.fontNames.get(font);
    if (existing) return existing;
    const name = this.page.node.newFontDictionary('F', font.ref).asString();
    this.fontNames.set(font, name);
    return name;
  }

  paint(color: Rgba, opacityFactor = 1): void {
    this.out.push(`${this.alpha(color.a * opacityFactor)} gs`, `${colorOperands(color)} rg`);
  }
}

/** A PDF page as embedded: its vectors, or an image when it could not be copied. */
type EmbeddedPdfPage =
  { kind: 'vector'; page: PDFEmbeddedPage; rotation: number } | { kind: 'raster'; image: PDFImage };

interface Resources {
  picture: (path: string) => Promise<PDFImage | null>;
  pdfPage: (op: PdfPageOp) => EmbeddedPdfPage;
  /** The embedded fonts of a text operation, loaded on first use. */
  fonts: (op: TextOp) => Promise<Map<string, PDFFont>>;
  /** An image of a text operation, for text the embedded fonts cannot show. */
  rasterText: (op: TextOp) => Promise<{ image: PDFImage; rect: PageScene['viewport'] }>;
}

function placeImage(writer: PageWriter, image: PDFImage, rect: PageScene['viewport']): void {
  const { left, top, right, bottom } = rect;
  const width = right - left;
  const height = bottom - top;
  // Image space is the unit square, y up; flip it into the page's y-down units.
  writer.out.push(
    'q',
    `${writer.alpha(1)} gs`,
    `${number(width)} 0 0 ${number(-height)} ${number(left)} ${number(top + height)} cm`,
    `${writer.xObject(image)} Do`,
    'Q',
  );
}

/**
 * Draw an embedded PDF page into `rect`. The form XObject spans `width` × `height` points, y up;
 * the PDF's `/Rotate` (clockwise, in steps of 90°) turns it before it is fitted to the rectangle.
 */
function placePdfPage(writer: PageWriter, embedded: EmbeddedPdfPage, rect: PageScene['viewport']) {
  if (embedded.kind === 'raster') {
    placeImage(writer, embedded.image, rect);
    return;
  }
  const { page, rotation } = embedded;
  const { left, top, right, bottom } = rect;
  const isTurned = rotation === 90 || rotation === 270;
  const shownWidth = isTurned ? page.height : page.width;
  const shownHeight = isTurned ? page.width : page.height;
  const kx = (right - left) / shownWidth;
  const ky = (bottom - top) / shownHeight;
  // Form space (u, v) to page units (x, y) as [a b c d e f]: x = a·u + c·v + e, y = b·u + d·v + f.
  const matrices: Record<number, number[]> = {
    0: [kx, 0, 0, -ky, left, top + ky * page.height],
    90: [0, ky, kx, 0, left, top],
    180: [-kx, 0, 0, ky, left + kx * page.width, top],
    270: [0, -ky, -kx, 0, left + kx * page.height, top + ky * page.width],
  };
  writer.out.push(
    'q',
    // A form inherits the graphics state; the PDF page was made for the initial one (black, opaque,
    // 1 pt solid lines), not for the colours the scene set before it.
    `${writer.alpha(1)} gs`,
    INITIAL_GRAPHICS_STATE,
    `${matrices[rotation].map((value) => number(value, 6)).join(' ')} cm`,
    `${writer.xObject(page)} Do`,
    'Q',
  );
}

/** PDF's initial fill and stroke colour, line width, caps, joins, miter limit and dash. */
const INITIAL_GRAPHICS_STATE = '0 g 0 G 1 w 0 J 0 j 10 M [] 0 d';

/** A `/Rotate` value as 0, 90, 180 or 270. */
function quarterTurns(angle: number): number {
  return (((Math.round(angle / 90) * 90) % 360) + 360) % 360;
}

/**
 * Embed every PDF page the scenes show, copying each source PDF once so pages that share fonts and
 * images share them in the output too. A PDF that pdf-lib cannot copy is rendered with pdf.js
 * instead. Throws if a PDF is missing from its note or pdf.js cannot draw it either.
 */
async function embedPdfPages(
  document: PDFDocument,
  pages: PdfPage[],
  onProblem?: (problem: string, message: () => string) => void,
): Promise<Map<string, EmbeddedPdfPage>> {
  const sources = new Map<
    string,
    { note: Note; noteKey: string; path: string; ops: PdfPageOp[] }
  >();
  for (const { scene, note, noteKey } of pages) {
    for (const op of pdfPagesOf(scene)) {
      const sourceKey = `${noteKey}/${op.path}`;
      let source = sources.get(sourceKey);
      if (!source) {
        source = { note, noteKey, path: op.path, ops: [] };
        sources.set(sourceKey, source);
      }
      if (!source.ops.some((known) => known.pageIndex === op.pageIndex)) source.ops.push(op);
    }
  }
  const embedded = new Map<string, EmbeddedPdfPage>();
  for (const { note, noteKey, path, ops } of sources.values()) {
    const bytes = note.files.get(path);
    if (!bytes) throw new Error(i18n.m.errors.missingPdf(path, note.title));
    const keyOf = (op: PdfPageOp) => `${noteKey}/${pdfPictureKey(op.path, op.pageIndex)}`;
    try {
      const sourceDocument = await PDFDocument.load(bytes, { updateMetadata: false });
      const sourcePages = ops.map((op) => sourceDocument.getPage(op.pageIndex));
      const boxes = sourcePages.map((page) => {
        const crop = page.getCropBox();
        return {
          left: crop.x,
          bottom: crop.y,
          right: crop.x + crop.width,
          top: crop.y + crop.height,
        };
      });
      const copies = await document.embedPages(sourcePages, boxes);
      ops.forEach((op, index) => {
        const rotation = quarterTurns(sourcePages[index].getRotation().angle);
        embedded.set(keyOf(op), { kind: 'vector', page: copies[index], rotation });
      });
    } catch (error) {
      const title = note.title;
      const reason = (error as Error).message;
      const message = () => i18n.m.errors.pdfFallback(title, path, reason, PDF_FALLBACK_DPI);
      onProblem?.(message(), message);
      const pictures = picturesFor(noteKey);
      for (const op of ops) {
        const unitsWide = op.rect.right - op.rect.left;
        const width = Math.ceil((unitsWide * PDF_FALLBACK_DPI) / MM_PER_INCH / PAGE_UNITS_PER_MM);
        const png = await pdfPagePng(noteKey, note, pictures, op, width);
        embedded.set(keyOf(op), { kind: 'raster', image: await document.embedPng(png) });
      }
    }
  }
  return embedded;
}

async function writeText(writer: PageWriter, op: TextOp, resources: Resources): Promise<void> {
  const fonts = await resources.fonts(op);
  if (!fontsCover(op, fonts)) {
    const { image, rect } = await resources.rasterText(op);
    placeImage(writer, image, rect);
    return;
  }
  const out = writer.out;
  for (const line of textLines(op)) {
    for (const run of line.runs) {
      const font = fonts.get(fontKey(run.font))!;
      writer.paint(run.color);
      // The page space is y-down; the text matrix flips glyphs upright again.
      out.push(
        'BT',
        `${writer.font(font)} ${number(op.size)} Tf`,
        `1 0 0 -1 ${number(run.x)} ${number(line.baseline)} Tm`,
        `${font.encodeText(run.text).toString()} Tj`,
        'ET',
      );
      for (const bar of decorationBars(run, line.baseline, op.size)) {
        out.push(
          `${number(bar.left)} ${number(bar.top)} ${number(bar.right - bar.left)} ${number(bar.bottom - bar.top)} re f`,
        );
      }
    }
  }
}

async function writeOp(
  writer: PageWriter,
  op: DrawOp,
  scene: PageScene,
  resources: Resources,
): Promise<void> {
  const out = writer.out;
  switch (op.kind) {
    case 'background': {
      const { left, top, right, bottom } = scene.viewport;
      writer.paint(op.color);
      out.push(
        `${number(left)} ${number(top)} ${number(right - left)} ${number(bottom - top)} re f`,
      );
      return;
    }
    case 'dots': {
      writer.paint(op.color);
      for (let index = 0; index < op.centres.length; index += 2) {
        circlePath(op.centres[index], op.centres[index + 1], op.radius, out);
      }
      out.push('f');
      return;
    }
    case 'lines': {
      out.push(
        `${writer.alpha(op.color.a)} gs`,
        `${colorOperands(op.color)} RG`,
        `${number(op.width)} w`,
      );
      for (let index = 0; index < op.segments.length; index += 4) {
        out.push(
          `${number(op.segments[index])} ${number(op.segments[index + 1])} m`,
          `${number(op.segments[index + 2])} ${number(op.segments[index + 3])} l`,
        );
      }
      out.push('S');
      return;
    }
    case 'picture': {
      const image = await resources.picture(op.path);
      if (image) placeImage(writer, image, op.rect);
      return;
    }
    case 'pdfPage':
      placePdfPage(writer, resources.pdfPage(op), op.rect);
      return;
    case 'fill': {
      // Pencil grain is a raster texture; in vector output it becomes its mean opacity.
      writer.paint(op.color, op.grain ? PENCIL_GRAIN_MEAN : 1);
      ringsPath(op.rings, out);
      out.push('f');
      return;
    }
    case 'text':
      await writeText(writer, op, resources);
  }
}

function escapePdfText(text: string): string {
  return text.replace(/[\\()]/g, (character) => `\\${character}`);
}

function writeLabel(
  page: PDFPage,
  font: PDFFont,
  text: string,
  centreX: number,
  baselineFromTop: number,
  pageHeight: number,
  out: string[],
): void {
  const fontName = page.node.newFontDictionary('F', font.ref).asString();
  const size = PAGE_LABEL_SIZE_MM * POINTS_PER_MM;
  const x = centreX - font.widthOfTextAtSize(text, size) / 2;
  const y = pageHeight - baselineFromTop;
  out.push(
    'BT',
    `${fontName} ${number(size)} Tf`,
    `${PAGE_LABEL_GREY} g`,
    `${number(x)} ${number(y)} Td`,
    `(${escapePdfText(text)}) Tj`,
    'ET',
  );
}

/**
 * Build a PDF with one page per scene: sized to its viewport, or a sheet of paper when the page
 * has a print layout. Throws if a picture or PDF the scene references is missing from its note.
 */
export async function scenesToPdf(
  pages: PdfPage[],
  title: string,
  hooks: {
    onProgress?: (fraction: number) => void;
    /** A problem that did not stop the export, such as a PDF page drawn as an image. */
    onProblem?: (problem: string, message: () => string) => void;
  } = {},
): Promise<Uint8Array> {
  const document = await PDFDocument.create();
  document.setTitle(title);
  document.setCreator(APP_NAME);
  document.setProducer(`${APP_NAME} (pdf-lib)`);
  const embedded = new Map<string, Promise<PDFImage>>();
  const embeddedFonts = new Map<string, Promise<PDFFont>>();
  const rasterised = new WeakMap<
    TextOp,
    Promise<{ image: PDFImage; rect: PageScene['viewport'] }>
  >();
  let fontkitRegistered: Promise<void> | null = null;
  let labelFont: PDFFont | null = null;
  const embeddedPdfPages = await embedPdfPages(document, pages, hooks.onProblem);

  const standardFont = (choice: FontChoice): StandardFonts => {
    if (choice.bold && choice.italic) return StandardFonts.HelveticaBoldOblique;
    if (choice.bold) return StandardFonts.HelveticaBold;
    if (choice.italic) return StandardFonts.HelveticaOblique;
    return StandardFonts.Helvetica;
  };

  const embedFont = (choice: FontChoice) => {
    const key = fontKey(choice);
    let font = embeddedFonts.get(key);
    if (!font) {
      const userFont = getUserFont(choice.family);
      if (userFont) {
        fontkitRegistered ??= import('@pdf-lib/fontkit').then(({ default: fontkit }) =>
          document.registerFontkit(fontkit),
        );
        font = fontkitRegistered.then(() =>
          document.embedFont(userFont.bytes, { subset: userFont.subsetInPdf }),
        );
      } else {
        font = document.embedFont(standardFont(choice));
      }
      embeddedFonts.set(key, font);
    }
    return font;
  };
  const fonts = async (op: TextOp) => {
    const byKey = new Map<string, PDFFont>();
    for (const paragraph of op.paragraphs) {
      for (const run of paragraph.runs) byKey.set(fontKey(run.font), await embedFont(run.font));
    }
    return byKey;
  };
  const rasterTextImage = (op: TextOp) => {
    let image = rasterised.get(op);
    if (!image) {
      image = rasterText(op).then(async ({ png, rect }) => ({
        image: await document.embedPng(png),
        rect,
      }));
      rasterised.set(op, image);
    }
    return image;
  };

  for (const [index, { scene, note, noteKey, sheet }] of pages.entries()) {
    const { left, top, right, bottom } = scene.viewport;
    const widthPoints = sheet
      ? sheet.layout.width * POINTS_PER_MM
      : (right - left) * POINTS_PER_UNIT;
    const heightPoints = sheet
      ? sheet.layout.height * POINTS_PER_MM
      : (bottom - top) * POINTS_PER_UNIT;
    const page = document.addPage([widthPoints, heightPoints]);
    const writer = new PageWriter(document, page);
    const picture = async (path: string) => {
      const key = `${noteKey}/${path}`;
      if (!embedded.has(key)) {
        const bytes = note.files.get(path);
        if (!bytes) throw new Error(i18n.m.errors.missingPicture(path, note.title));
        embedded.set(key, embedPicture(document, bytes));
      }
      return embedded.get(key)!;
    };
    // Page units (0.1 mm, y down) to PDF points (y up), with the viewport's corner at the sheet
    // position (or the PDF page's corner).
    const s = sheet ? sheet.layout.scale * POINTS_PER_MM : POINTS_PER_UNIT;
    const cornerX = sheet ? sheet.layout.x * POINTS_PER_MM : 0;
    const cornerFromTop = sheet ? sheet.layout.y * POINTS_PER_MM : 0;
    writer.out.push(
      'q',
      `${number(s, 6)} 0 0 ${number(-s, 6)} ${number(cornerX - left * s)} ${number(heightPoints - cornerFromTop + top * s)} cm`,
      // Pictures and strokes can reach past a trimmed viewport; the sheet shows only the viewport.
      `${number(left)} ${number(top)} ${number(right - left)} ${number(bottom - top)} re W n`,
    );
    const pdfPage = (op: PdfPageOp) =>
      embeddedPdfPages.get(`${noteKey}/${pdfPictureKey(op.path, op.pageIndex)}`)!;
    const resources: Resources = { picture, pdfPage, fonts, rasterText: rasterTextImage };
    for (const op of scene.ops) await writeOp(writer, op, scene, resources);
    writer.out.push('Q');
    if (sheet?.label) {
      labelFont ??= await document.embedFont(StandardFonts.Helvetica);
      writeLabel(
        page,
        labelFont,
        sheet.label,
        widthPoints / 2,
        sheet.labelBaseline * POINTS_PER_MM,
        heightPoints,
        writer.out,
      );
    }
    const stream = document.context.flateStream(writer.out.join('\n'));
    page.node.set(PDFName.of('Contents'), document.context.register(stream));
    hooks.onProgress?.((index + 1) / pages.length);
  }
  return document.save();
}
