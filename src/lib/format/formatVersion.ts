/**
 * Which version of the `.note` format a file uses, as far as the file says.
 *
 * StarNote does not write its own version into a notebook (1.5.4.1 appears nowhere in its files).
 * Instead several parts carry their own markers: the export wrapper, the points files, the
 * template JSON, the shape records, the text box HTML and a few notebook records. The decoder
 * records every value it meets (`FormatMarkers`), and `formatReport` compares them with the values
 * seen in notebooks from the StarNote version SN Studio was built against.
 *
 * A value outside that list means the app changed something. Reading carries on as well as it
 * can, and the report says what is new. Saving back to `.note` is refused while a marker that
 * guards the written parts is new, because writing into a layout that has not been checked could
 * damage the notebook. To support a new version, compare an export from it with one from the
 * known version, adapt the decoder and writer, and only then add its values here.
 */
import { i18n } from '../i18n.svelte';

/** The app version whose exports set the known values below. */
export const KNOWN_APP_VERSION = 'StarNote 1.5.4.1';

export type FormatMarkerId =
  | 'wrapper'
  | 'pointsFile'
  | 'notebookRecord'
  | 'extraRecord'
  | 'documentLayout'
  | 'template'
  | 'shapeAttributes'
  | 'shapeData'
  | 'shapeFeature'
  | 'textBox'
  | 'objectKind';

interface MarkerSpec {
  known: readonly string[];
  /** Whether a new value turns off saving to `.note`. */
  blocksSaving: boolean;
}

/** In the order the Info panel lists them. */
const MARKERS: Record<FormatMarkerId, MarkerSpec> = {
  wrapper: {
    known: ['none', '2'],
    blocksSaving: true,
  },
  pointsFile: {
    known: ['1'],
    blocksSaving: true,
  },
  notebookRecord: {
    known: ['5'],
    blocksSaving: true,
  },
  extraRecord: {
    known: ['1'],
    blocksSaving: true,
  },
  documentLayout: {
    known: ['0'],
    blocksSaving: true,
  },
  template: {
    known: ['1', '2'],
    blocksSaving: true,
  },
  shapeAttributes: {
    known: ['2'],
    blocksSaving: true,
  },
  shapeData: {
    known: ['4'],
    blocksSaving: true,
  },
  shapeFeature: {
    known: ['1'],
    blocksSaving: true,
  },
  textBox: {
    known: ['android 2'],
    // Text is only recoloured through field 4; its HTML is never rewritten.
    blocksSaving: false,
  },
  objectKind: {
    known: [],
    // Objects of a new kind are not drawn, and the writer copies them unchanged.
    blocksSaving: false,
  },
};

export interface FormatMarker {
  id: FormatMarkerId;
  label: string;
  source: string;
  /** Distinct values in the file, in the order first met. */
  values: string[];
  /** Values not seen in notebooks from `KNOWN_APP_VERSION`. */
  unknownValues: string[];
  blocksSaving: boolean;
}

export interface FormatReport {
  markers: FormatMarker[];
  /** Markers with at least one new value. */
  changed: FormatMarker[];
  /** False when a new value is in a part the `.note` writer depends on. */
  canSave: boolean;
}

/** Collects the marker values the decoder meets. */
export class FormatMarkers {
  private readonly values = new Map<FormatMarkerId, Set<string>>();

  record(id: FormatMarkerId, value: string | number): void {
    let set = this.values.get(id);
    if (!set) this.values.set(id, (set = new Set()));
    set.add(String(value));
  }

  /** Compare with the known values. `knownObjectKinds` is the decoder's list of kinds. */
  report(knownObjectKinds: Iterable<number>): FormatReport {
    const knownKinds = [...knownObjectKinds].map(String);
    const markers = (Object.keys(MARKERS) as FormatMarkerId[]).map((id): FormatMarker => {
      const spec = MARKERS[id];
      const known = new Set(id === 'objectKind' ? knownKinds : spec.known);
      const values = [...(this.values.get(id) ?? [])];
      return {
        id,
        get label() {
          return i18n.m.formatVersion[id].label;
        },
        get source() {
          return i18n.m.formatVersion[id].source;
        },
        values,
        unknownValues: values.filter((value) => !known.has(value)),
        blocksSaving: spec.blocksSaving,
      };
    });
    const changed = markers.filter((marker) => marker.unknownValues.length > 0);
    return { markers, changed, canSave: !changed.some((marker) => marker.blocksSaving) };
  }
}

/** One line naming the changed markers and their new values, for messages. */
export function describeChanges(report: FormatReport): string {
  return report.changed
    .map(
      (marker) =>
        `${marker.label.toLowerCase()} ${marker.unknownValues.join(i18n.m.messages.listSeparator)}`,
    )
    .join(i18n.m.messages.groupSeparator);
}

const TEXT_VERSION_TAG = /<version\b([^>]*)>/i;
const ATTRIBUTE = /([\w-]+)\s*=\s*"([^"]*)"/g;

/** The `<version>` tag of text box HTML as "client version", or null when it has none. */
export function textBoxVersion(html: string): string | null {
  const tag = TEXT_VERSION_TAG.exec(html);
  if (!tag) return null;
  const attributes = new Map([...tag[1].matchAll(ATTRIBUTE)].map((match) => [match[1], match[2]]));
  return `${attributes.get('data-client') ?? '?'} ${attributes.get('data-version') ?? '?'}`;
}
