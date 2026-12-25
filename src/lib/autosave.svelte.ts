/**
 * Autosave, per notebook and off until turned on: the notebook, with the edits made here, is
 * saved as a `.note` file every few minutes while it has changes the saved copy does not hold.
 * Where the browser has the File System Access API (Chromium), the file goes to a place chosen
 * once in the save dialog. Elsewhere (Firefox, Safari) a page cannot write to a file again without
 * asking each time, so the copy is kept in this browser and the start page offers it. Autosave
 * lasts while the page is open, like the notebooks themselves.
 */
import { APP_SLUG } from './brand';
import { exportFileKind, exportNoteFiles } from './export';
import { canChooseSaveLocation, chooseSaveLocation, writeToFile } from './saveFile';
import { recent } from './recent.svelte';
import { studio } from './studio.svelte';

export const AUTOSAVE_INTERVALS_MINUTES = [1, 2, 5, 10, 15, 30] as const;
const DEFAULT_INTERVAL_MINUTES = 5;
const INTERVAL_STORAGE_KEY = `${APP_SLUG}.autosaveMinutes`;
/** How often notebooks are checked for a save that is due. */
const CHECK_INTERVAL_MS = 10_000;
/**
 * A due save waits until no stroke has been written for this long. Writing the file takes the
 * page's attention for a moment, which would show as a stutter in a stroke being written.
 */
const QUIET_BEFORE_SAVE_MS = 3_000;
const MS_PER_MINUTE = 60_000;

export interface NoteAutosave {
  /** The file written to, or null when the copy is kept in this browser. */
  file: FileSystemFileHandle | null;
  intervalMinutes: number;
  /** When the file was last written (Unix milliseconds), or null before the first save. */
  savedAt: number | null;
  /** When the last save started, written or not. */
  triedAt: number;
  /** The note's edit revision and colour settings the file holds; null before the first save. */
  savedRevision: number | null;
  savedColours: string | null;
  isSaving: boolean;
  error: string | null;
  /** What the last save could not keep, such as colours stored where this app does not write. */
  problems: (() => string)[];
}

function storedInterval(): number {
  try {
    const stored = Number(localStorage.getItem(INTERVAL_STORAGE_KEY));
    return (AUTOSAVE_INTERVALS_MINUTES as readonly number[]).includes(stored)
      ? stored
      : DEFAULT_INTERVAL_MINUTES;
  } catch {
    return DEFAULT_INTERVAL_MINUTES;
  }
}

/** The colour settings, which the saved notebook holds too, as text to compare. */
function colourFingerprint(): string {
  return JSON.stringify($state.snapshot(studio.settings.color));
}

class Autosave {
  /** noteKey -> autosave of that notebook; absent while it is off. */
  notes = $state.raw<Record<string, NoteAutosave>>({});
  /** The interval a newly turned on autosave starts with: the one chosen last. */
  defaultIntervalMinutes = $state(storedInterval());
  /** Whether autosave writes to a file; otherwise it keeps the copy in this browser. */
  readonly writesFiles = canChooseSaveLocation();
  readonly isAvailable = this.writesFiles || recent.isAvailable;
  private timer: ReturnType<typeof setInterval> | undefined;

  /**
   * Turn autosave on: ask where to save (where files can be written), then save at once. Returns
   * false when the dialog was closed. Call it straight from a click, as the save dialog needs one.
   */
  async enable(noteKey: string): Promise<boolean> {
    const open = studio.note(noteKey);
    if (!open || !this.isAvailable) return false;
    let file: FileSystemFileHandle | null = null;
    if (this.writesFiles) {
      const name = open.fileName.replace(/\.note$/i, '');
      file = await chooseSaveLocation(`${name}.note`, exportFileKind('note', 1));
      if (!file) return false;
    }
    this.update(noteKey, {
      file,
      intervalMinutes: this.defaultIntervalMinutes,
      savedAt: null,
      triedAt: 0,
      savedRevision: null,
      savedColours: null,
      isSaving: false,
      error: null,
      problems: [],
    });
    this.timer ??= setInterval(() => this.saveDue(), CHECK_INTERVAL_MS);
    await this.save(noteKey);
    return true;
  }

  disable(noteKey: string): void {
    const remaining = { ...this.notes };
    delete remaining[noteKey];
    this.notes = remaining;
    if (Object.keys(remaining).length === 0) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }

  setInterval(noteKey: string, intervalMinutes: number): void {
    const entry = this.notes[noteKey];
    if (entry) this.update(noteKey, { ...entry, intervalMinutes });
    this.defaultIntervalMinutes = intervalMinutes;
    try {
      localStorage.setItem(INTERVAL_STORAGE_KEY, String(intervalMinutes));
    } catch {
      // Only the remembered interval is lost.
    }
  }

  /** Whether the notebook has changes its autosave file does not hold yet. */
  isBehind(noteKey: string): boolean {
    const entry = this.notes[noteKey];
    if (!entry) return false;
    const revision = studio.revisions[noteKey] ?? 0;
    return entry.savedRevision !== revision || entry.savedColours !== colourFingerprint();
  }

  /** Write the notebook to its autosave file now. */
  async save(noteKey: string): Promise<void> {
    const entry = this.notes[noteKey];
    const open = studio.note(noteKey);
    if (!entry || entry.isSaving) return;
    if (!open) {
      this.disable(noteKey);
      return;
    }
    const revision = studio.revisions[noteKey] ?? 0;
    const colours = colourFingerprint();
    this.update(noteKey, { ...entry, isSaving: true, triedAt: Date.now() });
    try {
      const result = exportNoteFiles(
        [{ open, removed: studio.removedFor(noteKey), drawn: studio.drawnFor(noteKey) }],
        $state.snapshot(studio.settings),
        { baseName: open.fileName.replace(/\.note$/i, ''), deleteHidden: false },
      );
      if (entry.file) await writeToFile(entry.file, result.blob);
      else await recent.keep(open, new Uint8Array(await result.blob.arrayBuffer()));
      studio.markSaved(noteKey, revision);
      this.patch(noteKey, {
        savedAt: Date.now(),
        savedRevision: revision,
        savedColours: colours,
        error: null,
        problems: result.problems,
      });
    } catch (error) {
      this.patch(noteKey, { error: (error as Error).message });
    } finally {
      this.patch(noteKey, { isSaving: false });
    }
  }

  /** Save every notebook whose interval has passed and whose file is behind, once writing pauses. */
  private saveDue(): void {
    const now = Date.now();
    const isQuiet = now - studio.lastEditMs >= QUIET_BEFORE_SAVE_MS;
    if (!isQuiet) return;
    for (const [noteKey, entry] of Object.entries(this.notes)) {
      if (!studio.note(noteKey)) {
        this.disable(noteKey);
        continue;
      }
      const isDue = now - entry.triedAt >= entry.intervalMinutes * MS_PER_MINUTE;
      if (isDue && this.isBehind(noteKey)) void this.save(noteKey);
    }
  }

  private update(noteKey: string, entry: NoteAutosave): void {
    this.notes = { ...this.notes, [noteKey]: entry };
  }

  /** Change fields of an autosave that is still on (it may have been turned off meanwhile). */
  private patch(noteKey: string, fields: Partial<NoteAutosave>): void {
    const entry = this.notes[noteKey];
    if (entry) this.update(noteKey, { ...entry, ...fields });
  }
}

export const autosave = new Autosave();
