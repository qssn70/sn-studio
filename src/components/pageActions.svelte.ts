/**
 * Actions on pages shared by the right-click menus of the page list and the page view.
 */
import { i18n } from '../lib/i18n.svelte';
import { studio, pageKey, type PageRef } from '../lib/studio.svelte';
import { exportPages } from '../lib/export';
import { chooseExportFormat, choosePageFormat } from './ExportPanel.svelte';

/** Copied page images are about this wide, enough to paste into documents. */
const COPY_WIDTH_PX = 1600;
const PAGE_UNITS_PER_INCH = 254;

/** Mark only these pages for export. */
function includeOnly(keys: ReadonlySet<string>): void {
  for (const ref of studio.pages) ref.included = keys.has(pageKey(ref));
}

/** Open the Export section with only these pages chosen. */
export function exportOnly(keys: ReadonlySet<string>): void {
  includeOnly(keys);
  choosePageFormat();
  studio.workspace = 'edit';
  studio.sidePanelSection = 'export';
}

/** Open printing with only these pages. */
export function printOnly(keys: ReadonlySet<string>): void {
  includeOnly(keys);
  studio.workspace = 'print';
}

/** Open the Export section ready to save the notebook as `.note`. */
export function saveNotebook(): void {
  chooseExportFormat('note');
  studio.workspace = 'edit';
  studio.sidePanelSection = 'export';
}

export function replay(ref: PageRef): void {
  const position = studio.pages.indexOf(ref);
  if (position >= 0) studio.currentPage = position;
  studio.isReplayOpen = true;
}

/** Put text, such as a colour code, on the clipboard and say so. */
export async function copyText(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    studio.report('info', () => i18n.m.contextMenu.copied(text));
  } catch (error) {
    studio.report('error', () => i18n.m.contextMenu.failed(text, (error as Error).message));
  }
}

/** Copy the page, as it is shown, to the clipboard as a PNG. */
export async function copyPageImage(ref: PageRef): Promise<void> {
  const found = studio.pageOf(ref);
  if (!found) return;
  const label = () => studio.pageLabel(ref);
  if (typeof ClipboardItem === 'undefined') {
    studio.report('error', () =>
      i18n.m.contextMenu.failed(label(), i18n.m.contextMenu.unsupported),
    );
    return;
  }
  const dpi = COPY_WIDTH_PX / (found.page.width / PAGE_UNITS_PER_INCH);
  const image = exportPages(
    studio.geometry,
    [{ open: found.open, pageIndex: ref.pageIndex, removed: studio.removedFor(ref.noteKey) }],
    $state.snapshot(studio.settings),
    { format: 'png', dpi, svgLayers: false, baseName: 'page' },
    () => undefined,
  ).then((result) => result.blob);
  try {
    // The item gets the image still being drawn: Safari only allows clipboard writes that start
    // straight after the click.
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': image })]);
    studio.report('info', () => i18n.m.contextMenu.image(label()));
  } catch (error) {
    studio.report('error', () => i18n.m.contextMenu.failed(label(), (error as Error).message));
  }
}
