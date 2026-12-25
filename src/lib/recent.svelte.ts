/**
 * Notebooks opened recently, kept in this browser's IndexedDB so the start page can open them
 * again: the file as opened, a small cover of its first page, and the copy with edits that
 * autosave keeps here in browsers that cannot write to a file (Firefox, Safari). Nothing leaves
 * the browser. Remembering opened notebooks can be turned off; copies kept by autosave are kept
 * until they are opened or discarded.
 */
import { i18n } from './i18n.svelte';
import { APP_SLUG } from './brand';
import { exportPages } from './export';
import type { OpenNote } from './render/scene';
import { studio } from './studio.svelte';

const DATABASE_NAME = APP_SLUG;
const DATABASE_VERSION = 1;
/** Everything the start page shows, small enough to load at once. */
const NOTEBOOKS = 'notebooks';
/** The notebook files, read only when one is opened: `<id>/opened` and `<id>/kept`. */
const FILES = 'files';
const REMEMBER_STORAGE_KEY = `${APP_SLUG}.recent`;
/** Older notebooks are forgotten beyond this many, those without a kept copy first. */
const MAX_RECENT = 12;
const COVER_WIDTH_PX = 240;
const PAGE_UNITS_PER_INCH = 254;
/** Covers are drawn a moment after opening, once the page itself is on screen. */
const COVER_DELAY_MS = 1_500;

export interface RecentNotebook {
  /** The notebook's ID, which edited copies keep, or its file name if it has none. */
  id: string;
  fileName: string;
  pageCount: number;
  /** When it was last opened (Unix milliseconds). */
  openedAt: number;
  /** Whether the file as opened is kept; false when only autosave's copy is. */
  hasOpenedFile: boolean;
  /** PNG of the first page. */
  cover: Uint8Array<ArrayBuffer> | null;
  /** When autosave last kept the notebook with its edits here, or null without such a copy. */
  keptAt: number | null;
}

export type RecentCopy = 'opened' | 'kept';

let database: Promise<IDBDatabase> | null = null;

function openDatabase(): Promise<IDBDatabase> {
  database ??= new Promise((resolve, reject) => {
    const opening = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
    opening.onupgradeneeded = () => {
      opening.result.createObjectStore(NOTEBOOKS, { keyPath: 'id' });
      opening.result.createObjectStore(FILES);
    };
    opening.onsuccess = () => resolve(opening.result);
    opening.onerror = () => reject(opening.error ?? new Error(i18n.m.errors.dbOpen));
  });
  return database;
}

/** Run requests in one transaction and wait until it has committed. */
async function transact<T>(
  stores: string[],
  mode: IDBTransactionMode,
  work: (transaction: IDBTransaction) => IDBRequest<T> | void,
): Promise<T | undefined> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(stores, mode);
    const request = work(transaction);
    transaction.oncomplete = () => resolve(request ? request.result : undefined);
    transaction.onerror = () => reject(transaction.error ?? new Error(i18n.m.errors.dbFailed));
    transaction.onabort = () => reject(transaction.error ?? new Error(i18n.m.errors.dbAborted));
  });
}

function fileKey(id: string, copy: RecentCopy): string {
  return `${id}/${copy}`;
}

function notebookId(open: OpenNote): string {
  return open.note.uuid || `file:${open.fileName}`;
}

function storedRemember(): boolean {
  try {
    const stored = JSON.parse(localStorage.getItem(REMEMBER_STORAGE_KEY) ?? 'null') as {
      remember?: unknown;
    } | null;
    return stored?.remember !== false;
  } catch {
    return true;
  }
}

class RecentNotebooks {
  /** Most recently opened first. */
  notebooks = $state.raw<RecentNotebook[]>([]);
  /** Whether notebooks opened here are remembered. */
  remember = $state(storedRemember());
  readonly isAvailable = typeof indexedDB !== 'undefined';
  private coverUrls = new Map<string, string>();

  /** Read the list; call once at start. */
  async load(): Promise<void> {
    if (!this.isAvailable) return;
    try {
      const stored = await transact<RecentNotebook[]>([NOTEBOOKS], 'readonly', (transaction) =>
        transaction.objectStore(NOTEBOOKS).getAll(),
      );
      this.notebooks = (stored ?? []).sort((first, second) => second.openedAt - first.openedAt);
    } catch (error) {
      studio.report('error', () => i18n.m.recent.list((error as Error).message));
    }
  }

  /** Remember notebooks just opened, with their files, and draw their covers soon after. */
  async add(opened: OpenNote[]): Promise<void> {
    if (!this.isAvailable || !this.remember) return;
    for (const open of opened) {
      const id = notebookId(open);
      const existing = this.notebooks.find((notebook) => notebook.id === id);
      const entry: RecentNotebook = {
        id,
        fileName: open.fileName,
        pageCount: open.note.pages.length,
        openedAt: Date.now(),
        hasOpenedFile: true,
        cover: existing?.cover ?? null,
        keptAt: existing?.keptAt ?? null,
      };
      try {
        await transact([NOTEBOOKS, FILES], 'readwrite', (transaction) => {
          transaction.objectStore(FILES).put(open.source, fileKey(id, 'opened'));
          transaction.objectStore(NOTEBOOKS).put(entry);
        });
        this.replace(entry);
        setTimeout(() => void this.drawCover(open, id), COVER_DELAY_MS);
      } catch (error) {
        studio.report('error', () =>
          i18n.m.recent.remember((error as Error).message, open.fileName),
        );
      }
    }
    await this.trim();
  }

  /** Keep the notebook with its edits (a whole `.note` file), as autosave does here. */
  async keep(open: OpenNote, file: Uint8Array): Promise<void> {
    if (!this.isAvailable) throw new Error(i18n.m.recent.noStorage);
    const id = notebookId(open);
    const existing = this.notebooks.find((notebook) => notebook.id === id);
    const entry: RecentNotebook = existing
      ? { ...existing, keptAt: Date.now() }
      : {
          id,
          fileName: open.fileName,
          pageCount: open.note.pages.length,
          openedAt: Date.now(),
          hasOpenedFile: false,
          cover: null,
          keptAt: Date.now(),
        };
    await transact([NOTEBOOKS, FILES], 'readwrite', (transaction) => {
      transaction.objectStore(FILES).put(file, fileKey(id, 'kept'));
      transaction.objectStore(NOTEBOOKS).put(entry);
    });
    this.replace(entry);
    if (!entry.cover) void this.drawCover(open, id);
  }

  /** Open a remembered notebook: the file as it was opened, or the copy autosave kept. */
  async open(id: string, copy: RecentCopy): Promise<void> {
    const entry = this.notebooks.find((notebook) => notebook.id === id);
    if (!entry) return;
    const opened = await studio.showOpening([entry.fileName], () => this.openCopy(entry, copy));
    if (!opened.length) return;
    // The kept copy is now the opened file, so it is no longer kept separately.
    if (copy === 'kept' && this.remember) await this.discardKept(id);
    await this.add(opened);
  }

  /** Read a remembered copy and open it; nothing opens when it cannot be read. */
  private async openCopy(entry: RecentNotebook, copy: RecentCopy): Promise<OpenNote[]> {
    let bytes: Uint8Array<ArrayBuffer> | undefined;
    try {
      bytes = await transact<Uint8Array<ArrayBuffer>>([FILES], 'readonly', (transaction) =>
        transaction.objectStore(FILES).get(fileKey(entry.id, copy)),
      );
    } catch (error) {
      studio.report('error', () => i18n.m.recent.read((error as Error).message, entry.fileName));
      return [];
    }
    if (!bytes) {
      studio.report('error', () => i18n.m.recent.gone(entry.fileName));
      await this.forget(entry.id);
      return [];
    }
    return studio.open([new File([bytes], entry.fileName)]);
  }

  async discardKept(id: string): Promise<void> {
    const entry = this.notebooks.find((notebook) => notebook.id === id);
    if (!entry) return;
    if (!entry.hasOpenedFile) {
      await this.forget(id);
      return;
    }
    const updated = { ...entry, keptAt: null };
    try {
      await transact([NOTEBOOKS, FILES], 'readwrite', (transaction) => {
        transaction.objectStore(FILES).delete(fileKey(id, 'kept'));
        transaction.objectStore(NOTEBOOKS).put(updated);
      });
      this.replace(updated);
    } catch (error) {
      studio.report('error', () => i18n.m.recent.discard((error as Error).message, entry.fileName));
    }
  }

  async forget(id: string): Promise<void> {
    try {
      await transact([NOTEBOOKS, FILES], 'readwrite', (transaction) => {
        transaction.objectStore(FILES).delete(fileKey(id, 'opened'));
        transaction.objectStore(FILES).delete(fileKey(id, 'kept'));
        transaction.objectStore(NOTEBOOKS).delete(id);
      });
      this.notebooks = this.notebooks.filter((notebook) => notebook.id !== id);
      this.dropCoverUrl(id);
    } catch (error) {
      studio.report('error', () => i18n.m.recent.forget((error as Error).message));
    }
  }

  /** Forget every notebook, kept copies included. */
  async forgetAll(): Promise<void> {
    for (const notebook of this.notebooks) await this.forget(notebook.id);
  }

  /**
   * Turn remembering on or off. Off forgets the opened files; copies autosave kept stay until
   * they are opened or discarded.
   */
  async setRemember(remember: boolean): Promise<void> {
    this.remember = remember;
    try {
      localStorage.setItem(REMEMBER_STORAGE_KEY, JSON.stringify({ remember }));
    } catch {
      // Only the remembered choice is lost.
    }
    if (remember) return;
    for (const notebook of this.notebooks) {
      if (notebook.keptAt === null) {
        await this.forget(notebook.id);
        continue;
      }
      const updated = { ...notebook, hasOpenedFile: false };
      try {
        await transact([NOTEBOOKS, FILES], 'readwrite', (transaction) => {
          transaction.objectStore(FILES).delete(fileKey(notebook.id, 'opened'));
          transaction.objectStore(NOTEBOOKS).put(updated);
        });
        this.replace(updated);
      } catch (error) {
        studio.report('error', () =>
          i18n.m.recent.forgetFile((error as Error).message, notebook.fileName),
        );
      }
    }
  }

  /** An object URL for the notebook's cover, made once and reused. */
  coverUrl(notebook: RecentNotebook): string | null {
    if (!notebook.cover) return null;
    let url = this.coverUrls.get(notebook.id);
    if (!url) {
      url = URL.createObjectURL(new Blob([notebook.cover], { type: 'image/png' }));
      this.coverUrls.set(notebook.id, url);
    }
    return url;
  }

  private async drawCover(open: OpenNote, id: string): Promise<void> {
    const page = open.note.pages[0];
    if (!page || !studio.note(open.key)) return;
    const dpi = COVER_WIDTH_PX / (page.width / PAGE_UNITS_PER_INCH);
    try {
      const result = await exportPages(
        studio.geometry,
        [{ open, pageIndex: 0, removed: studio.removedFor(open.key) }],
        $state.snapshot(studio.settings),
        { format: 'png', dpi, svgLayers: false, baseName: 'cover' },
        () => undefined,
      );
      const cover = new Uint8Array(await result.blob.arrayBuffer());
      const entry = this.notebooks.find((notebook) => notebook.id === id);
      if (!entry) return;
      const updated = { ...entry, cover };
      await transact([NOTEBOOKS], 'readwrite', (transaction) => {
        transaction.objectStore(NOTEBOOKS).put(updated);
      });
      this.dropCoverUrl(id);
      this.replace(updated);
    } catch (error) {
      // The list works without a cover; say why it is missing.
      console.warn(`No cover for ${open.fileName}:`, error);
    }
  }

  /** Forget the oldest notebooks beyond the limit, those without a kept copy first. */
  private async trim(): Promise<void> {
    const excess = this.notebooks.length - MAX_RECENT;
    if (excess <= 0) return;
    const oldestFirst = [...this.notebooks].reverse();
    const candidates = [
      ...oldestFirst.filter((notebook) => notebook.keptAt === null),
      ...oldestFirst.filter((notebook) => notebook.keptAt !== null),
    ];
    for (const notebook of candidates.slice(0, excess)) await this.forget(notebook.id);
  }

  private replace(entry: RecentNotebook): void {
    const others = this.notebooks.filter((notebook) => notebook.id !== entry.id);
    this.notebooks = [entry, ...others].sort((first, second) => second.openedAt - first.openedAt);
  }

  private dropCoverUrl(id: string): void {
    const url = this.coverUrls.get(id);
    if (url) URL.revokeObjectURL(url);
    this.coverUrls.delete(id);
  }
}

export const recent = new RecentNotebooks();
