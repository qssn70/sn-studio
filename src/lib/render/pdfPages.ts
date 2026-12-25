/**
 * Pages of PDFs held inside notes (StarNote's PDF import), rendered with pdf.js.
 *
 * A PDF page is rendered to a bitmap as sharp as a view asks for, rounded up to one of
 * `RASTER_WIDTHS`, and kept in the note's picture map under `pdfPictureKey`. The page view asks
 * for the exact width it shows instead (`RenderRequest.matchWidth`): drawing a bitmap scaled down
 * costs several times more than copying one of the right size. Every canvas drawing
 * path (page view tiles, thumbnails, print preview, replay, PNG export) then draws it like any
 * other picture. Bitmaps are dropped, least recently used first, once they hold more than
 * `PIXEL_BUDGET` pixels; a view that needs the page again asks for it again. Dropped bitmaps are
 * not closed, so a drawing that still holds one (a replay) keeps working; the browser frees them
 * once nothing does. Vector PDF export and printing do not use these bitmaps: they embed the
 * original PDF page.
 *
 * pdf.js is loaded on first use, and its helper files (image decoders, standard fonts, character
 * maps, colour profiles) are served from this app's own `pdfjs/` folder, never from another site.
 */
import { i18n } from '../i18n.svelte';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { Note } from '../format/note';
import { pdfPictureKey, type Picture } from './canvas';
import type { PageScene, PdfPageOp } from './scene';

/** Bitmap widths a PDF page is rendered at, in pixels. Requests round up to the next one. */
const RASTER_WIDTHS = [256, 512, 1024, 2048, 3072];
/** Pixels of PDF bitmaps kept across all notes (about 190 MB at 4 bytes a pixel). */
const PIXEL_BUDGET = 48_000_000;

/** Pages a view waits for are rendered before pages for thumbnails and previews. */
export type RenderPriority = 'view' | 'background';

export interface RenderRequest {
  priority: RenderPriority;
  /**
   * Render at exactly the needed width, past the largest raster width (for PNG export), instead
   * of rounding up to a raster width.
   */
  exact?: boolean;
  /**
   * Render at the needed width (up to the largest raster width) and replace a bitmap of another
   * width, so the page view copies it pixel for pixel instead of scaling it (see `drawOp`).
   */
  matchWidth?: boolean;
}

interface Raster {
  noteKey: string;
  pictures: Map<string, Picture>;
  pictureKey: string;
  width: number;
  pixels: number;
}

interface Job {
  noteKey: string;
  note: Note;
  pictures: Map<string, Picture>;
  op: PdfPageOp;
  width: number;
  /** Render even when a wider bitmap is kept (`RenderRequest.matchWidth`). */
  matchWidth: boolean;
  done: Promise<void>;
  resolve: () => void;
  reject: (error: Error) => void;
}

type PdfJs = typeof import('pdfjs-dist');

let pdfjs: Promise<PdfJs> | null = null;

/** pdf.js and its worker, loaded once. */
function loadPdfJs(): Promise<PdfJs> {
  pdfjs ??= Promise.all([
    import('pdfjs-dist'),
    import('pdfjs-dist/build/pdf.worker.min.mjs?url'),
  ]).then(([library, worker]) => {
    library.GlobalWorkerOptions.workerSrc = worker.default;
    return library;
  });
  return pdfjs;
}

/** A folder of pdf.js helper files, served next to the app (see `vite.config.ts`). */
function helperFolder(name: string): string {
  return new URL(`pdfjs/${name}/`, document.baseURI).href;
}

function rasterWidth(neededPixels: number, { exact = false, matchWidth = false }: RenderRequest) {
  const largest = RASTER_WIDTHS.at(-1)!;
  if (exact) return Math.max(1, Math.ceil(neededPixels));
  if (matchWidth) return Math.max(1, Math.min(largest, Math.ceil(neededPixels)));
  return RASTER_WIDTHS.find((width) => width >= neededPixels) ?? largest;
}

/** Whether a kept bitmap `keptWidth` pixels wide serves a request for `width`. */
function isWideEnough(keptWidth: number, width: number, matchWidth: boolean): boolean {
  return matchWidth ? keptWidth === width : keptWidth >= width;
}

/** The PDF page operations of a scene. */
export function pdfPagesOf(scene: PageScene): PdfPageOp[] {
  return scene.ops.filter((op): op is PdfPageOp => op.kind === 'pdfPage');
}

class PdfPages {
  private documents = new Map<string, Promise<PDFDocumentProxy>>();
  /** Documents that could not be opened, with the reason; they are not tried again. */
  private failures = new Map<string, () => string>();
  /** In order from least to most recently used. */
  private rasters = new Map<string, Raster>();
  private pending = new Map<string, Job>();
  private queue: Record<RenderPriority, Job[]> = { view: [], background: [] };
  private isRendering = false;

  /**
   * Render PDF pages at `pixelsPerUnit` output pixels per page unit into `pictures`.
   * Resolves with a problem for each page that could not be rendered. A bitmap is never dropped in
   * the same task that resolves this, so a caller that draws right after awaiting it finds the
   * bitmaps in `pictures`.
   */
  async prepare(
    noteKey: string,
    note: Note,
    pictures: Map<string, Picture>,
    ops: readonly PdfPageOp[],
    pixelsPerUnit: number,
    request: RenderRequest,
  ): Promise<string[]> {
    const matchWidth = request.matchWidth ?? false;
    const problems = await Promise.all(
      ops.map((op) => {
        const neededPixels = (op.rect.right - op.rect.left) * pixelsPerUnit;
        const width = rasterWidth(neededPixels, request);
        return this.request(noteKey, note, pictures, op, width, request.priority, matchWidth);
      }),
    );
    return problems.filter((problem): problem is string => problem !== null);
  }

  /** Close a note's PDFs and drop their bitmaps. */
  forget(noteKey: string): void {
    const prefix = `${noteKey}/`;
    for (const [key, documentPromise] of this.documents) {
      if (!key.startsWith(prefix)) continue;
      this.documents.delete(key);
      // A failed document has nothing to close.
      void documentPromise.then((pdf) => pdf.loadingTask.destroy()).catch(() => undefined);
    }
    for (const key of [...this.failures.keys()]) {
      if (key.startsWith(prefix)) this.failures.delete(key);
    }
    for (const [key, raster] of this.rasters) {
      if (raster.noteKey === noteKey) this.drop(key);
    }
    for (const priority of ['view', 'background'] as const) {
      this.queue[priority] = this.queue[priority].filter((job) => job.noteKey !== noteKey);
    }
  }

  private async request(
    noteKey: string,
    note: Note,
    pictures: Map<string, Picture>,
    op: PdfPageOp,
    width: number,
    priority: RenderPriority,
    matchWidth: boolean,
  ): Promise<string | null> {
    const problem = (message: string) =>
      i18n.m.errors.pdfPageProblem(op.pageIndex + 1, op.path, message);
    const failure = this.failures.get(`${noteKey}/${op.path}`);
    if (failure) return problem(failure());
    const key = `${noteKey}/${pdfPictureKey(op.path, op.pageIndex)}`;
    const existing = this.rasters.get(key);
    if (existing && isWideEnough(existing.width, width, matchWidth)) {
      this.touch(key);
      return null;
    }
    let job = this.pending.get(key);
    const isQueuedForBackground = job !== undefined && this.queue.background.includes(job);
    if (!job || !isWideEnough(job.width, width, matchWidth)) {
      let resolve!: () => void;
      let reject!: (error: Error) => void;
      const done = new Promise<void>((onDone, onError) => {
        resolve = onDone;
        reject = onError;
      });
      const replaced = job;
      job = { noteKey, note, pictures, op, width, matchWidth, done, resolve, reject };
      if (replaced) this.replace(replaced, job);
      this.pending.set(key, job);
      this.queue[priority].push(job);
      void this.pump();
    } else if (priority === 'view' && isQueuedForBackground) {
      this.queue.background.splice(this.queue.background.indexOf(job), 1);
      this.queue.view.push(job);
    }
    try {
      await job.done;
      return null;
    } catch (error) {
      return problem((error as Error).message);
    }
  }

  /**
   * A queued job for another width gives way to `next`: it leaves the queue, so it cannot render
   * after `next` and replace its bitmap, and its callers are served by `next`. A job already
   * rendering stays and settles on its own.
   */
  private replace(previous: Job, next: Job): void {
    for (const priority of ['view', 'background'] as const) {
      const index = this.queue[priority].indexOf(previous);
      if (index < 0) continue;
      this.queue[priority].splice(index, 1);
      next.done.then(previous.resolve, previous.reject);
    }
  }

  /** Render queued pages one at a time, pages a view waits for first. */
  private async pump(): Promise<void> {
    if (this.isRendering) return;
    this.isRendering = true;
    try {
      let job: Job | undefined;
      while ((job = this.queue.view.shift() ?? this.queue.background.shift())) {
        const key = `${job.noteKey}/${pdfPictureKey(job.op.path, job.op.pageIndex)}`;
        try {
          const existing = this.rasters.get(key);
          if (!existing || !isWideEnough(existing.width, job.width, job.matchWidth)) {
            const bitmap = await this.render(job);
            // A note closed while its page rendered keeps nothing.
            const isNoteOpen = this.documents.has(`${job.noteKey}/${job.op.path}`);
            if (isNoteOpen) this.store(key, job, bitmap);
          }
          job.resolve();
        } catch (error) {
          job.reject(error as Error);
        } finally {
          if (this.pending.get(key) === job) this.pending.delete(key);
        }
      }
    } finally {
      this.isRendering = false;
    }
  }

  private async render(job: Job): Promise<ImageBitmap> {
    const pdf = await this.open(job.noteKey, job.note, job.op.path);
    if (job.op.pageIndex >= pdf.numPages) {
      throw new Error(i18n.m.errors.pdfPageCount(pdf.numPages));
    }
    const page = await pdf.getPage(job.op.pageIndex + 1);
    try {
      const naturalWidth = page.getViewport({ scale: 1 }).width;
      const viewport = page.getViewport({ scale: job.width / naturalWidth });
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(viewport.width));
      canvas.height = Math.max(1, Math.round(viewport.height));
      await page.render({ canvas, viewport }).promise;
      const bitmap = await createImageBitmap(canvas);
      // Release the canvas's memory now rather than at garbage collection.
      canvas.width = 0;
      canvas.height = 0;
      return bitmap;
    } finally {
      page.cleanup();
    }
  }

  private open(noteKey: string, note: Note, path: string): Promise<PDFDocumentProxy> {
    const key = `${noteKey}/${path}`;
    const opened = this.documents.get(key);
    if (opened) return opened;
    const bytes = note.files.get(path);
    const documentPromise = bytes
      ? loadPdfJs().then(
          (library) =>
            library.getDocument({
              // pdf.js hands the buffer to its worker, which detaches it: pass a copy.
              data: bytes.slice(),
              wasmUrl: helperFolder('wasm'),
              standardFontDataUrl: helperFolder('standard_fonts'),
              cMapUrl: helperFolder('cmaps'),
              cMapPacked: true,
              iccUrl: helperFolder('iccs'),
            }).promise,
        )
      : Promise.reject(new Error(i18n.m.errors.pdfMissingFromNote));
    documentPromise.catch((error: Error) => {
      this.failures.set(key, bytes ? () => error.message : () => i18n.m.errors.pdfMissingFromNote);
      this.documents.delete(key);
    });
    this.documents.set(key, documentPromise);
    return documentPromise;
  }

  private store(key: string, job: Job, bitmap: ImageBitmap): void {
    const pictureKey = pdfPictureKey(job.op.path, job.op.pageIndex);
    job.pictures.set(pictureKey, bitmap);
    this.rasters.delete(key);
    this.rasters.set(key, {
      noteKey: job.noteKey,
      pictures: job.pictures,
      pictureKey,
      width: bitmap.width,
      pixels: bitmap.width * bitmap.height,
    });
    this.evict(key);
  }

  private touch(key: string): void {
    const raster = this.rasters.get(key);
    if (!raster) return;
    this.rasters.delete(key);
    this.rasters.set(key, raster);
  }

  /** Drop the least recently used bitmaps past the budget, keeping the one just stored. */
  private evict(keep: string): void {
    let total = 0;
    for (const raster of this.rasters.values()) total += raster.pixels;
    for (const [key, raster] of this.rasters) {
      if (total <= PIXEL_BUDGET) return;
      if (key === keep) continue;
      total -= raster.pixels;
      this.drop(key);
    }
  }

  private drop(key: string): void {
    const raster = this.rasters.get(key);
    if (!raster) return;
    this.rasters.delete(key);
    raster.pictures.delete(raster.pictureKey);
  }
}

export const pdfPages = new PdfPages();

/** A PDF page as a PNG `width` pixels wide, for SVG export. */
export async function pdfPagePng(
  noteKey: string,
  note: Note,
  pictures: Map<string, Picture>,
  op: PdfPageOp,
  width: number,
): Promise<Uint8Array> {
  const pixelsPerUnit = width / (op.rect.right - op.rect.left);
  const [problem] = await pdfPages.prepare(noteKey, note, pictures, [op], pixelsPerUnit, {
    priority: 'view',
    exact: true,
  });
  if (problem) throw new Error(problem);
  const bitmap = pictures.get(pdfPictureKey(op.path, op.pageIndex));
  if (!bitmap) throw new Error(i18n.m.errors.pdfPageNotKept(op.pageIndex + 1, op.path));
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0);
  const blob = await canvas.convertToBlob({ type: 'image/png' });
  return new Uint8Array(await blob.arrayBuffer());
}
