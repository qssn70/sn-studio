/**
 * Saving exports: to the downloads folder, or, where the browser offers it (the File System
 * Access API in Chromium browsers), to a place and name chosen in the system's save dialog.
 */
import { i18n } from './i18n.svelte';

/** What an export will produce, known before it runs so the save dialog can filter for it. */
export interface FileKind {
  extension: string;
  mime: string;
  description: string;
}

interface SaveFilePickerOptions {
  suggestedName?: string;
  types?: { description: string; accept: Record<string, string[]> }[];
}

type SaveFilePicker = (options: SaveFilePickerOptions) => Promise<FileSystemFileHandle>;

function saveFilePicker(): SaveFilePicker | null {
  const picker = (globalThis as { showSaveFilePicker?: SaveFilePicker }).showSaveFilePicker;
  return typeof picker === 'function' ? picker.bind(globalThis) : null;
}

/** Whether this browser can ask where to save a file. */
export function canChooseSaveLocation(): boolean {
  return saveFilePicker() !== null;
}

/**
 * Ask where to save a file named like `suggestedName`. Returns null when the dialog is closed.
 * Must be called straight from a click: browsers show the dialog only in answer to one.
 */
export async function chooseSaveLocation(
  suggestedName: string,
  kind: FileKind,
): Promise<FileSystemFileHandle | null> {
  const picker = saveFilePicker();
  if (!picker) throw new Error(i18n.m.files.unsupported);
  try {
    return await picker({
      suggestedName,
      types: [{ description: kind.description, accept: { [kind.mime]: [`.${kind.extension}`] } }],
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') return null;
    throw error;
  }
}

/** Write `blob` into the chosen file, replacing what it held. */
export async function writeToFile(handle: FileSystemFileHandle, blob: Blob): Promise<void> {
  const writable = await handle.createWritable();
  try {
    await writable.write(blob);
    await writable.close();
  } catch (error) {
    await writable.abort().catch(() => undefined);
    throw error;
  }
}

/**
 * How to make this browser ask where to save downloads, for browsers without a save dialog for
 * pages. Firefox has no File System Access API, so its own download setting is the only way.
 */
export function askWhereToSaveHint(): string {
  const isFirefox = /\bFirefox\//.test(navigator.userAgent);
  return isFirefox ? i18n.m.files.firefox : i18n.m.files.hint;
}

/** Save `blob` to the browser's downloads. */
export function download(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  anchor.click();
  // Give the browser time to start the download before the URL is revoked.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
