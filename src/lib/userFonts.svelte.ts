/**
 * User-supplied `.ttf`/`.otf` font files, stored in this browser's IndexedDB so notes that name
 * custom font files render in those fonts across sessions without bundling any font files.
 */
import { i18n } from './i18n.svelte';
import { APP_NAME, APP_SLUG } from './brand';
import {
  clearUserFonts,
  fontStem,
  normaliseFontKey,
  parseFontFile,
  registerUserFont,
  unregisterUserFont,
  type UserFont,
} from './render/fonts';
import { studio } from './studio.svelte';

const DATABASE_NAME = `${APP_SLUG}-fonts`;
const DATABASE_VERSION = 1;
const STORE = 'fonts';

export interface StoredFontRecord {
  key: string;
  name: string;
  fileName: string;
  bytes: Uint8Array<ArrayBuffer>;
  addedAt: number;
}

export interface UserFontEntry {
  key: string;
  name: string;
  fileName: string;
  addedAt: number;
}

function fontEntry({ key, name, fileName, addedAt }: StoredFontRecord): UserFontEntry {
  return {
    key,
    fileName,
    addedAt,
    get name() {
      return name || i18n.m.userFonts.custom;
    },
  };
}

let database: Promise<IDBDatabase> | null = null;
let faceGeneration = 0;

function openDatabase(): Promise<IDBDatabase> {
  database ??= new Promise((resolve, reject) => {
    const opening = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
    opening.onupgradeneeded = () => {
      opening.result.createObjectStore(STORE, { keyPath: 'key' });
    };
    opening.onsuccess = () => resolve(opening.result);
    opening.onerror = () => reject(opening.error ?? new Error(i18n.m.errors.dbOpen));
  });
  return database;
}

async function transact<T>(
  mode: IDBTransactionMode,
  work: (store: IDBObjectStore) => IDBRequest<T> | void,
): Promise<T | undefined> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction([STORE], mode);
    const request = work(transaction.objectStore(STORE));
    transaction.oncomplete = () => resolve(request ? request.result : undefined);
    transaction.onerror = () => reject(transaction.error ?? new Error(i18n.m.errors.dbFailed));
    transaction.onabort = () => reject(transaction.error ?? new Error(i18n.m.errors.dbAborted));
  });
}

async function activateRecord(record: StoredFontRecord): Promise<void> {
  const parsed = parseFontFile(record.bytes);
  const cssFamily = `${APP_NAME} User ${record.key} ${++faceGeneration}`;
  let face: FontFace | undefined;
  if (typeof FontFace !== 'undefined' && typeof document !== 'undefined') {
    face = new FontFace(cssFamily, record.bytes);
    await face.load();
    document.fonts.add(face);
  }
  const font: UserFont = {
    key: record.key,
    name: record.name,
    fileName: record.fileName,
    cssFamily,
    metrics: parsed.metrics,
    bytes: record.bytes,
    subsetInPdf: parsed.subsetInPdf,
  };
  registerUserFont(font, face);
}

class UserFonts {
  entries = $state.raw<UserFontEntry[]>([]);
  /** Bumped whenever stored fonts load, change or are removed, so views redraw. */
  revision = $state(0);
  readonly isAvailable = typeof indexedDB !== 'undefined';

  has(key: string): boolean {
    return this.entries.some((entry) => entry.key === key);
  }

  /** Load saved font files from IndexedDB; call once at start. */
  async load(): Promise<void> {
    if (!this.isAvailable) return;
    try {
      const records =
        (await transact<StoredFontRecord[]>('readonly', (store) => store.getAll())) ?? [];
      const loaded: UserFontEntry[] = [];
      for (const record of records) {
        try {
          await activateRecord(record);
          loaded.push(fontEntry(record));
        } catch (error) {
          studio.report('error', () =>
            i18n.m.userFonts.loadSaved((error as Error).message, record.fileName),
          );
        }
      }
      this.entries = loaded.sort((first, second) => first.name.localeCompare(second.name));
      if (loaded.length) this.revision++;
    } catch (error) {
      studio.report('error', () => i18n.m.userFonts.read((error as Error).message));
    }
  }

  /**
   * Add `.ttf`/`.otf` files. When `targetName` is given (e.g. from a missing-font button), the
   * font is registered under that name regardless of the file's own name.
   */
  async addFiles(files: Iterable<File>, targetName?: string): Promise<UserFontEntry[]> {
    const added: UserFontEntry[] = [];
    for (const file of files) {
      try {
        const buffer = await file.arrayBuffer();
        const bytes = new Uint8Array(buffer);
        const parsed = parseFontFile(bytes);
        const name = targetName?.trim() || parsed.familyName || fontStem(file.name);
        // A translated fallback must never become the font's lookup key.
        const key = name ? normaliseFontKey(name) : 'customfont';
        if (!key) throw new Error(i18n.m.userFonts.noName);
        const record: StoredFontRecord = {
          key,
          name,
          fileName: file.name,
          bytes,
          addedAt: Date.now(),
        };
        await activateRecord(record);
        if (this.isAvailable) {
          await transact('readwrite', (store) => {
            store.put(record);
          });
        }
        const entry = fontEntry(record);
        this.entries = [...this.entries.filter((existing) => existing.key !== key), entry].sort(
          (first, second) => first.name.localeCompare(second.name),
        );
        added.push(entry);
      } catch (error) {
        studio.report('error', () => i18n.m.userFonts.load((error as Error).message, file.name));
      }
    }
    if (added.length) this.revision++;
    return added;
  }

  async remove(key: string): Promise<void> {
    unregisterUserFont(key);
    this.entries = this.entries.filter((entry) => entry.key !== key);
    this.revision++;
    if (!this.isAvailable) return;
    try {
      await transact('readwrite', (store) => {
        store.delete(key);
      });
    } catch (error) {
      studio.report('error', () => i18n.m.userFonts.remove((error as Error).message));
    }
  }

  async clear(): Promise<void> {
    clearUserFonts();
    this.entries = [];
    this.revision++;
    if (!this.isAvailable) return;
    try {
      await transact('readwrite', (store) => {
        store.clear();
      });
    } catch (error) {
      studio.report('error', () => i18n.m.userFonts.clear((error as Error).message));
    }
  }
}

export const userFonts = new UserFonts();
