/**
 * SVG export. Units are millimetres on the outside and page units (0.1 mm) in the view box. With
 * `layers` on, strokes are grouped into Inkscape layers per pen (kind, colour, width, style);
 * strokes keep their order within a layer, but layers stack in order of first use, so translucent
 * highlighters can mix differently where they overlap other ink. With `layers` off the page keeps
 * the exact paint order. A page imported from a PDF shows that PDF page as a PNG image, rendered
 * beforehand, since SVG cannot hold a PDF.
 */
import { i18n } from '../i18n.svelte';
import type { Note } from '../format/note';
import type { FlatRings } from '../geometry/objects';
import { rgbHex, type Rgba } from '../edit/color';
import { PAGE_UNITS_PER_MM } from '../edit/settings';
import { isSvg, pdfPictureKey, PENCIL_GRAIN_MEAN, textLines } from './canvas';
import { getUserFont } from './fonts';
import { number } from './numbers';
import type { DrawOp, PageScene, TextOp } from './scene';
import { decorationBars } from './text';

function escapeXml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function paint(color: Rgba, opacityFactor = 1): string {
  const opacity = color.a * opacityFactor;
  const translucent = opacity < 1 ? ` fill-opacity="${opacity.toFixed(3)}"` : '';
  return `fill="${rgbHex(color)}"${translucent}`;
}

function ringsData(rings: FlatRings): string {
  const parts: string[] = [];
  let offset = 0;
  for (const length of rings.lengths) {
    if (length > 0) {
      parts.push(`M${number(rings.coords[offset])} ${number(rings.coords[offset + 1])}`);
      for (let vertex = 1; vertex < length; vertex++) {
        const x = rings.coords[offset + 2 * vertex];
        const y = rings.coords[offset + 2 * vertex + 1];
        parts.push(`L${number(x)} ${number(y)}`);
      }
      parts.push('Z');
    }
    offset += 2 * length;
  }
  return parts.join('');
}

function base64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let start = 0; start < bytes.length; start += chunk) {
    binary += String.fromCharCode(...bytes.subarray(start, start + chunk));
  }
  return btoa(binary);
}

function mimeType(bytes: Uint8Array): string {
  if (bytes[0] === 0x89 && bytes[1] === 0x50) return 'image/png';
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return 'image/jpeg';
  if (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[8] === 0x57) return 'image/webp';
  if (isSvg(bytes)) return 'image/svg+xml';
  return 'application/octet-stream';
}

function rectElement(
  rect: { left: number; top: number; right: number; bottom: number },
  fill: string,
) {
  return `<rect x="${number(rect.left)}" y="${number(rect.top)}" width="${number(rect.right - rect.left)}" height="${number(rect.bottom - rect.top)}" ${fill}/>`;
}

/**
 * Each run is a `<text>` at the position the app's layout gives it. User-supplied fonts name
 * themselves before `sans-serif`; viewers without them fall back to `sans-serif`.
 */
function textElements(op: TextOp): string {
  const parts: string[] = [];
  for (const line of textLines(op)) {
    for (const run of line.runs) {
      const userFont = getUserFont(run.font.family);
      const fontFamily = userFont ? `'${userFont.name}', sans-serif` : 'sans-serif';
      const style = [
        run.font.bold ? ' font-weight="bold"' : '',
        run.font.italic ? ' font-style="italic"' : '',
      ].join('');
      parts.push(
        `<text x="${number(run.x)}" y="${number(line.baseline)}" font-family="${escapeXml(fontFamily)}" font-size="${number(op.size)}"${style} ${paint(run.color)} xml:space="preserve">${escapeXml(run.text)}</text>`,
      );
      for (const bar of decorationBars(run, line.baseline, op.size)) {
        parts.push(rectElement(bar, paint(run.color)));
      }
    }
  }
  return parts.join('');
}

/** PNG renderings of PDF pages, keyed by `pdfPictureKey`. */
export type PdfPagePngs = ReadonlyMap<string, Uint8Array>;

function imageElement(rect: PageScene['viewport'], bytes: Uint8Array): string {
  const { left, top, right, bottom } = rect;
  return `<image x="${number(left)}" y="${number(top)}" width="${number(right - left)}" height="${number(bottom - top)}" preserveAspectRatio="none" href="data:${mimeType(bytes)};base64,${base64(bytes)}"/>`;
}

function opElement(op: DrawOp, scene: PageScene, note: Note, pdfPngs: PdfPagePngs): string {
  switch (op.kind) {
    case 'background': {
      const { left, top, right, bottom } = scene.viewport;
      return `<rect x="${number(left)}" y="${number(top)}" width="${number(right - left)}" height="${number(bottom - top)}" ${paint(op.color)}/>`;
    }
    case 'dots': {
      const r = number(op.radius);
      const d = [];
      for (let index = 0; index < op.centres.length; index += 2) {
        const x = op.centres[index] + op.radius;
        d.push(
          `M${number(x)} ${number(op.centres[index + 1])}a${r} ${r} 0 1 0 -${number(2 * op.radius)} 0a${r} ${r} 0 1 0 ${number(2 * op.radius)} 0`,
        );
      }
      return `<path d="${d.join('')}" ${paint(op.color)}/>`;
    }
    case 'lines': {
      const d = [];
      for (let index = 0; index < op.segments.length; index += 4) {
        d.push(
          `M${number(op.segments[index])} ${number(op.segments[index + 1])}L${number(op.segments[index + 2])} ${number(op.segments[index + 3])}`,
        );
      }
      const opacity = op.color.a < 1 ? ` stroke-opacity="${op.color.a.toFixed(3)}"` : '';
      return `<path d="${d.join('')}" fill="none" stroke="${rgbHex(op.color)}"${opacity} stroke-width="${number(op.width)}"/>`;
    }
    case 'picture': {
      const bytes = note.files.get(op.path);
      if (!bytes) throw new Error(i18n.m.errors.missingPicture(op.path, note.title));
      return imageElement(op.rect, bytes);
    }
    case 'pdfPage': {
      const png = pdfPngs.get(pdfPictureKey(op.path, op.pageIndex));
      if (!png) throw new Error(i18n.m.errors.pdfPageNotRendered(op.pageIndex + 1, op.path));
      return imageElement(op.rect, png);
    }
    case 'fill':
      return `<path d="${ringsData(op.rings)}" ${paint(op.color, op.grain ? PENCIL_GRAIN_MEAN : 1)}/>`;
    case 'text':
      return textElements(op);
  }
}

export function sceneToSvg(
  scene: PageScene,
  note: Note,
  layers: boolean,
  pdfPngs: PdfPagePngs = new Map(),
): string {
  const { left, top, right, bottom } = scene.viewport;
  const width = right - left;
  const height = bottom - top;
  const body: string[] = [];
  if (!layers) {
    for (const op of scene.ops) body.push(opElement(op, scene, note, pdfPngs));
  } else {
    const groups = new Map<string, string[]>();
    const add = (label: string, element: string) => {
      const group = groups.get(label);
      if (group) group.push(element);
      else groups.set(label, [element]);
    };
    for (const op of scene.ops) {
      const label =
        op.kind === 'fill' || op.kind === 'text'
          ? op.layer
          : op.kind === 'picture' && op.role === 'image'
            ? 'Images'
            : op.kind === 'background'
              ? 'Page'
              : op.kind === 'pdfPage'
                ? 'PDF page'
                : 'Template';
      add(label, opElement(op, scene, note, pdfPngs));
    }
    let index = 0;
    for (const [label, elements] of groups) {
      index++;
      body.push(
        `<g id="layer${index}" inkscape:groupmode="layer" inkscape:label="${escapeXml(label)}">${elements.join('')}</g>`,
      );
    }
  }
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<svg xmlns="http://www.w3.org/2000/svg" xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape" width="${number(width / PAGE_UNITS_PER_MM)}mm" height="${number(height / PAGE_UNITS_PER_MM)}mm" viewBox="${number(left)} ${number(top)} ${number(width)} ${number(height)}" fill-rule="nonzero">`,
    ...body,
    '</svg>',
  ].join('\n');
}
