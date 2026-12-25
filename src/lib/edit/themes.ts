/**
 * Colour themes: named colour sets that a note's colours can be mapped onto.
 *
 * A theme file is TOML or JSON:
 *
 *     name = "Nord"
 *     page = "polar-night-0"     # optional: the colour pages get
 *
 *     [colors]
 *     polar-night-0 = "#2e3440"
 *     frost-2 = "#81a1c1"
 *
 * Mapping a note onto a theme is a best effort. A colour that belongs to another known theme is
 * replaced by the target theme's colour of the same name (Catppuccin Mocha "blue" becomes Latte
 * "blue"); any other colour goes to the nearest theme colour by Euclidean distance in OKLab, a
 * perceptual colour space, optionally after swapping light and dark. Pages take the theme's page
 * colour when it names one, and ink is never mapped onto the page colour so it stays visible.
 */
import { i18n } from '../i18n.svelte';
import { parse as parseToml, TomlError } from 'smol-toml';
import { isDark, oklab, parseHex, rgbHex, type ColorRole, type Rgba } from './color';

export interface ThemeColor {
  name: string;
  /** `#rrggbb`, lower case. */
  hex: string;
}

export interface Theme {
  /** `builtin:<slug>` or `custom:<name>`. */
  id: string;
  name: string;
  colors: ThemeColor[];
  /** Name of the colour pages get, if the theme sets one. */
  page: string | null;
  builtIn: boolean;
}

export class ThemeError extends Error {}

const MAX_NAME_LENGTH = 60;
const HEX_PATTERN = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i;
const BARE_KEY_PATTERN = /^[A-Za-z0-9_-]+$/;

function normaliseHex(value: string, where: string): string {
  const trimmed = value.trim();
  if (!HEX_PATTERN.test(trimmed)) {
    throw new ThemeError(i18n.m.themeErrors.hex(where, value));
  }
  const digits = trimmed.slice(1).toLowerCase();
  const full = digits.length === 3 ? [...digits].map((digit) => digit + digit).join('') : digits;
  return `#${full}`;
}

function parseText(text: string): unknown {
  const trimmed = text.trim();
  if (!trimmed) throw new ThemeError(i18n.m.themeErrors.empty);
  if (trimmed.startsWith('{')) {
    try {
      return JSON.parse(trimmed);
    } catch (error) {
      throw new ThemeError(i18n.m.themeErrors.json((error as Error).message));
    }
  }
  try {
    return parseToml(trimmed);
  } catch (error) {
    if (error instanceof TomlError) {
      throw new ThemeError(i18n.m.themeErrors.toml(error.line, error.column));
    }
    throw error;
  }
}

/** Read a theme file (TOML or JSON). Throws `ThemeError` with a readable reason. */
export function parseTheme(text: string): Theme {
  const data = parseText(text);
  if (typeof data !== 'object' || data === null || Array.isArray(data)) {
    throw new ThemeError(i18n.m.themeErrors.structure);
  }
  const { name, page, colors } = data as Record<string, unknown>;
  if (typeof name !== 'string' || !name.trim()) throw new ThemeError(i18n.m.themeErrors.name);
  if (name.trim().length > MAX_NAME_LENGTH) {
    throw new ThemeError(i18n.m.themeErrors.long(MAX_NAME_LENGTH));
  }
  if (typeof colors !== 'object' || colors === null || Array.isArray(colors)) {
    throw new ThemeError(i18n.m.themeErrors.colors);
  }
  const entries = Object.entries(colors as Record<string, unknown>);
  if (entries.length === 0) throw new ThemeError(i18n.m.themeErrors.emptyColors);
  const themeColors = entries.map(([colorName, value]) => {
    if (typeof value !== 'string') throw new ThemeError(i18n.m.themeErrors.string(colorName));
    return { name: colorName, hex: normaliseHex(value, `colors.${colorName}`) };
  });
  if (page !== undefined && typeof page !== 'string') {
    throw new ThemeError(i18n.m.themeErrors.page);
  }
  if (page !== undefined && !themeColors.some((color) => color.name === page)) {
    throw new ThemeError(i18n.m.themeErrors.unknown(page));
  }
  return {
    id: `custom:${name.trim()}`,
    name: name.trim(),
    colors: themeColors,
    page: page ?? null,
    builtIn: false,
  };
}

function tomlKey(key: string): string {
  return BARE_KEY_PATTERN.test(key) ? key : JSON.stringify(key);
}

/** The theme as a TOML file, for editing and export. */
export function themeToToml(theme: Pick<Theme, 'name' | 'colors' | 'page'>): string {
  const lines = [`name = ${JSON.stringify(theme.name)}`];
  if (theme.page) lines.push(`page = ${JSON.stringify(theme.page)}`);
  lines.push('', '[colors]');
  for (const color of theme.colors) lines.push(`${tomlKey(color.name)} = "${color.hex}"`);
  return `${lines.join('\n')}\n`;
}

// ---------------------------------------------------------------------------
// Mapping

export interface MappableColor {
  /** The remap key, `${role}:${#rrggbb}`. */
  key: string;
  role: ColorRole;
  color: Rgba;
}

/**
 * Whether to swap light and dark before choosing the nearest colour. `auto` swaps when the theme's
 * page colour turns a dark page light or a light page dark, so ink keeps its contrast.
 */
export type InvertMode = 'auto' | 'swap' | 'keep';

export interface MatchOptions {
  invert: InvertMode;
}

function shouldInvert(colors: MappableColor[], pageColor: ThemeColor | null, mode: InvertMode) {
  if (mode !== 'auto') return mode === 'swap';
  if (!pageColor) return false;
  const pageIsDark = isDark(parseHex(pageColor.hex));
  return colors.some((entry) => entry.role === 'page' && isDark(entry.color) !== pageIsDark);
}

/**
 * OKLab chroma below which a colour reads as text, grey, black or white rather than as a colour.
 * Theme text colours are often tinted, so this is generous.
 */
const NEUTRAL_CHROMA = 0.06;
/**
 * How much lightness counts when matching coloured ink. Coloured ink is matched mainly by hue,
 * because a theme's accents are already made to read on its own page.
 */
const ACCENT_LIGHTNESS_WEIGHT = 0.25;

type Lab = [number, number, number];

function weightedDistance(first: Lab, second: Lab, lightnessWeight: number): number {
  return Math.hypot(
    lightnessWeight * (first[0] - second[0]),
    first[1] - second[1],
    first[2] - second[2],
  );
}

/**
 * The candidate nearest to `color` in OKLab. Text, greys, black and white swap lightness when
 * inverting and are matched on all three axes; coloured ink keeps its lightness and is matched
 * mostly by hue, so a pastel on a dark page does not turn into the dark text colour.
 */
function nearest(color: Rgba, candidates: ThemeColor[], invert: boolean): ThemeColor {
  const [lightness, a, b] = oklab(color);
  const isNeutral = Math.hypot(a, b) < NEUTRAL_CHROMA;
  const target: Lab = isNeutral && invert ? [1 - lightness, a, b] : [lightness, a, b];
  const lightnessWeight = isNeutral ? 1 : ACCENT_LIGHTNESS_WEIGHT;
  let best = candidates[0];
  let bestDistance = Infinity;
  for (const candidate of candidates) {
    const candidateDistance = weightedDistance(
      target,
      oklab(parseHex(candidate.hex)),
      lightnessWeight,
    );
    if (candidateDistance < bestDistance) {
      best = candidate;
      bestDistance = candidateDistance;
    }
  }
  return best;
}

/**
 * The candidate of the same name, when `hex` is a named colour of another known theme. Only
 * candidates count, so a name match never puts ink onto the page colour.
 */
function sameNamedColor(
  hex: string,
  target: Theme,
  known: Theme[],
  candidates: ThemeColor[],
): ThemeColor | null {
  for (const source of known) {
    if (source.id === target.id) continue;
    const sourceColor = source.colors.find((color) => color.hex === hex);
    const targetColor = sourceColor && candidates.find((color) => color.name === sourceColor.name);
    if (targetColor) return targetColor;
  }
  return null;
}

/**
 * Replacement colours (remap key -> `#rrggbb`) that move every colour onto the theme. Colours that
 * already have the chosen value are left out, so the result only holds changes.
 */
export function matchTheme(
  colors: MappableColor[],
  theme: Theme,
  known: Theme[],
  options: MatchOptions,
): Record<string, string> {
  const remap: Record<string, string> = {};
  const pageColor = theme.page ? theme.colors.find((color) => color.name === theme.page)! : null;
  const invert = shouldInvert(colors, pageColor, options.invert);
  const choose = (entry: MappableColor, candidates: ThemeColor[]): string => {
    const original = rgbHex(entry.color);
    const named = sameNamedColor(original, theme, known, candidates);
    if (named) return named.hex;
    return nearest(entry.color, candidates, invert).hex;
  };

  const pageTargets = new Set<string>();
  for (const entry of colors.filter((candidate) => candidate.role === 'page')) {
    const hex = pageColor ? pageColor.hex : choose(entry, theme.colors);
    pageTargets.add(hex);
    remap[entry.key] = hex;
  }
  // Ink, template and fills avoid the page colours so nothing disappears into the page.
  const visibleOnPage = theme.colors.filter((color) => !pageTargets.has(color.hex));
  const candidates = visibleOnPage.length ? visibleOnPage : theme.colors;
  for (const entry of colors.filter((candidate) => candidate.role !== 'page')) {
    remap[entry.key] = choose(entry, candidates);
  }
  for (const entry of colors) {
    if (remap[entry.key] === rgbHex(entry.color)) delete remap[entry.key];
  }
  return remap;
}

// ---------------------------------------------------------------------------
// Built-in themes

function builtIn(
  slug: string,
  name: string,
  page: string | null,
  colors: Record<string, string>,
): Theme {
  return {
    id: `builtin:${slug}`,
    name,
    page,
    builtIn: true,
    colors: Object.entries(colors).map(([colorName, hex]) => ({ name: colorName, hex })),
  };
}

// https://catppuccin.com/palette
const CATPPUCCIN_ACCENTS = [
  'rosewater',
  'flamingo',
  'pink',
  'mauve',
  'red',
  'maroon',
  'peach',
  'yellow',
  'green',
  'teal',
  'sky',
  'sapphire',
  'blue',
  'lavender',
  'text',
  'subtext1',
  'subtext0',
  'overlay2',
  'overlay1',
  'overlay0',
  'surface2',
  'surface1',
  'surface0',
  'base',
  'mantle',
  'crust',
];

function catppuccin(slug: string, name: string, hexes: string[]): Theme {
  const colors = Object.fromEntries(
    CATPPUCCIN_ACCENTS.map((accent, index) => [accent, hexes[index]]),
  );
  return builtIn(slug, name, 'base', colors);
}

// https://ethanschoonover.com/solarized/
const SOLARIZED = {
  base03: '#002b36',
  base02: '#073642',
  base01: '#586e75',
  base00: '#657b83',
  base0: '#839496',
  base1: '#93a1a1',
  base2: '#eee8d5',
  base3: '#fdf6e3',
  yellow: '#b58900',
  orange: '#cb4b16',
  red: '#dc322f',
  magenta: '#d33682',
  violet: '#6c71c4',
  blue: '#268bd2',
  cyan: '#2aa198',
  green: '#859900',
};

export const BUILT_IN_THEMES: Theme[] = [
  catppuccin('catppuccin-mocha', 'Catppuccin Mocha', [
    '#f5e0dc',
    '#f2cdcd',
    '#f5c2e7',
    '#cba6f7',
    '#f38ba8',
    '#eba0ac',
    '#fab387',
    '#f9e2af',
    '#a6e3a1',
    '#94e2d5',
    '#89dceb',
    '#74c7ec',
    '#89b4fa',
    '#b4befe',
    '#cdd6f4',
    '#bac2de',
    '#a6adc8',
    '#9399b2',
    '#7f849c',
    '#6c7086',
    '#585b70',
    '#45475a',
    '#313244',
    '#1e1e2e',
    '#181825',
    '#11111b',
  ]),
  catppuccin('catppuccin-latte', 'Catppuccin Latte', [
    '#dc8a78',
    '#dd7878',
    '#ea76cb',
    '#8839ef',
    '#d20f39',
    '#e64553',
    '#fe640b',
    '#df8e1d',
    '#40a02b',
    '#179299',
    '#04a5e5',
    '#209fb5',
    '#1e66f5',
    '#7287fd',
    '#4c4f69',
    '#5c5f77',
    '#6c6f85',
    '#7c7f93',
    '#8c8fa1',
    '#9ca0b0',
    '#acb0be',
    '#bcc0cc',
    '#ccd0da',
    '#eff1f5',
    '#e6e9ef',
    '#dce0e8',
  ]),
  // https://www.nordtheme.com/docs/colors-and-palettes
  builtIn('nord', 'Nord', 'nord0', {
    nord0: '#2e3440',
    nord1: '#3b4252',
    nord2: '#434c5e',
    nord3: '#4c566a',
    nord4: '#d8dee9',
    nord5: '#e5e9f0',
    nord6: '#eceff4',
    nord7: '#8fbcbb',
    nord8: '#88c0d0',
    nord9: '#81a1c1',
    nord10: '#5e81ac',
    nord11: '#bf616a',
    nord12: '#d08770',
    nord13: '#ebcb8b',
    nord14: '#a3be8c',
    nord15: '#b48ead',
  }),
  builtIn('solarized-dark', 'Solarized Dark', 'base03', SOLARIZED),
  builtIn('solarized-light', 'Solarized Light', 'base3', SOLARIZED),
  // https://github.com/morhetz/gruvbox
  builtIn('gruvbox-dark', 'Gruvbox Dark', 'bg', {
    bg: '#282828',
    fg: '#ebdbb2',
    gray: '#928374',
    red: '#fb4934',
    green: '#b8bb26',
    yellow: '#fabd2f',
    blue: '#83a598',
    purple: '#d3869b',
    aqua: '#8ec07c',
    orange: '#fe8019',
  }),
  builtIn('gruvbox-light', 'Gruvbox Light', 'bg', {
    bg: '#fbf1c7',
    fg: '#3c3836',
    gray: '#928374',
    red: '#9d0006',
    green: '#79740e',
    yellow: '#b57614',
    blue: '#076678',
    purple: '#8f3f71',
    aqua: '#427b58',
    orange: '#af3a03',
  }),
  builtIn('paper', 'Paper', 'paper', {
    paper: '#ffffff',
    ink: '#1a1a1a',
    grey: '#7a7a7a',
    'light-grey': '#c8c8c8',
    blue: '#1f4fbf',
    red: '#c0272d',
    green: '#2b7a3d',
    orange: '#d9730d',
    purple: '#6b3fa0',
    highlight: '#ffe066',
  }),
  catppuccin('catppuccin-frappe', 'Catppuccin Frappé', [
    '#f2d5cf',
    '#eebebe',
    '#f4b8e4',
    '#ca9ee6',
    '#e78284',
    '#ea999c',
    '#ef9f76',
    '#e5c890',
    '#a6d189',
    '#81c8be',
    '#99d1db',
    '#85c1dc',
    '#8caaee',
    '#babbf1',
    '#c6d0f5',
    '#b5bfe2',
    '#a5adce',
    '#949cbb',
    '#838ba7',
    '#737994',
    '#626880',
    '#51576d',
    '#414559',
    '#303446',
    '#292c3c',
    '#232634',
  ]),
  catppuccin('catppuccin-macchiato', 'Catppuccin Macchiato', [
    '#f4dbd6',
    '#f0c6c6',
    '#f5bde6',
    '#c6a0f6',
    '#ed8796',
    '#ee99a0',
    '#f5a97f',
    '#eed49f',
    '#a6da95',
    '#8bd5ca',
    '#91d7e3',
    '#7dc4e4',
    '#8aadf4',
    '#b7bdf8',
    '#cad3f5',
    '#b8c0e0',
    '#a5adcb',
    '#939ab7',
    '#8087a2',
    '#6e738d',
    '#5b6078',
    '#494d64',
    '#363a4f',
    '#24273a',
    '#1e2030',
    '#181926',
  ]),
  // https://draculatheme.com/contribute
  builtIn('dracula', 'Dracula', 'background', {
    background: '#282a36',
    'current-line': '#44475a',
    text: '#f8f8f2',
    comment: '#6272a4',
    red: '#ff5555',
    orange: '#ffb86c',
    yellow: '#f1fa8c',
    green: '#50fa7b',
    cyan: '#8be9fd',
    purple: '#bd93f9',
    pink: '#ff79c6',
  }),
  // https://github.com/folke/tokyonight.nvim
  builtIn('tokyo-night', 'Tokyo Night', 'background', {
    background: '#1a1b26',
    text: '#c0caf5',
    comment: '#565f89',
    red: '#f7768e',
    orange: '#ff9e64',
    yellow: '#e0af68',
    green: '#9ece6a',
    teal: '#73daca',
    cyan: '#7dcfff',
    blue: '#7aa2f7',
    purple: '#bb9af7',
  }),
  builtIn('tokyo-night-storm', 'Tokyo Night Storm', 'background', {
    background: '#24283b',
    text: '#c0caf5',
    comment: '#565f89',
    red: '#f7768e',
    orange: '#ff9e64',
    yellow: '#e0af68',
    green: '#9ece6a',
    teal: '#73daca',
    cyan: '#7dcfff',
    blue: '#7aa2f7',
    purple: '#bb9af7',
  }),
  builtIn('tokyo-night-day', 'Tokyo Night Day', 'background', {
    background: '#e1e2e7',
    text: '#3760bf',
    comment: '#848cb5',
    red: '#f52a65',
    orange: '#b15c00',
    yellow: '#8c6c3e',
    green: '#587539',
    teal: '#118c74',
    cyan: '#007197',
    blue: '#2e7de9',
    purple: '#9854f1',
  }),
  // https://rosepinetheme.com/palette/
  builtIn('rose-pine', 'Rosé Pine', 'base', {
    base: '#191724',
    surface: '#1f1d2e',
    overlay: '#26233a',
    muted: '#6e6a86',
    subtle: '#908caa',
    text: '#e0def4',
    love: '#eb6f92',
    gold: '#f6c177',
    rose: '#ebbcba',
    pine: '#31748f',
    foam: '#9ccfd8',
    iris: '#c4a7e7',
  }),
  builtIn('rose-pine-moon', 'Rosé Pine Moon', 'base', {
    base: '#232136',
    surface: '#2a273f',
    overlay: '#393552',
    muted: '#6e6a86',
    subtle: '#908caa',
    text: '#e0def4',
    love: '#eb6f92',
    gold: '#f6c177',
    rose: '#ea9a97',
    pine: '#3e8fb0',
    foam: '#9ccfd8',
    iris: '#c4a7e7',
  }),
  builtIn('rose-pine-dawn', 'Rosé Pine Dawn', 'base', {
    base: '#faf4ed',
    surface: '#fffaf3',
    overlay: '#f2e9e1',
    muted: '#9893a5',
    subtle: '#797593',
    text: '#575279',
    love: '#b4637a',
    gold: '#ea9d34',
    rose: '#d7827e',
    pine: '#286983',
    foam: '#56949f',
    iris: '#907aa9',
  }),
  // https://github.com/atom/atom/tree/master/packages/one-dark-syntax
  builtIn('one-dark', 'One Dark', 'background', {
    background: '#282c34',
    text: '#abb2bf',
    comment: '#5c6370',
    red: '#e06c75',
    orange: '#d19a66',
    yellow: '#e5c07b',
    green: '#98c379',
    cyan: '#56b6c2',
    blue: '#61afef',
    purple: '#c678dd',
  }),
  builtIn('one-light', 'One Light', 'background', {
    background: '#fafafa',
    text: '#383a42',
    comment: '#a0a1a7',
    red: '#e45649',
    orange: '#986801',
    yellow: '#c18401',
    green: '#50a14f',
    cyan: '#0184bc',
    blue: '#4078f2',
    purple: '#a626a4',
  }),
  // https://github.com/sainnhe/everforest (medium contrast)
  builtIn('everforest-dark', 'Everforest Dark', 'background', {
    background: '#2d353b',
    text: '#d3c6aa',
    grey: '#859289',
    red: '#e67e80',
    orange: '#e69875',
    yellow: '#dbbc7f',
    green: '#a7c080',
    aqua: '#83c092',
    blue: '#7fbbb3',
    purple: '#d699b6',
  }),
  builtIn('everforest-light', 'Everforest Light', 'background', {
    background: '#fdf6e3',
    text: '#5c6a72',
    grey: '#939f91',
    red: '#f85552',
    orange: '#f57d26',
    yellow: '#dfa000',
    green: '#8da101',
    aqua: '#35a77c',
    blue: '#3a94c5',
    purple: '#df69ba',
  }),
  // https://github.com/rebelot/kanagawa.nvim
  builtIn('kanagawa-wave', 'Kanagawa Wave', 'background', {
    background: '#1f1f28',
    text: '#dcd7ba',
    grey: '#727169',
    red: '#c34043',
    'bright-red': '#e82424',
    orange: '#ffa066',
    yellow: '#e6c384',
    green: '#98bb6c',
    aqua: '#7aa89f',
    blue: '#7e9cd8',
    'light-blue': '#7fb4ca',
    violet: '#957fb8',
    pink: '#d27e99',
  }),
  builtIn('kanagawa-lotus', 'Kanagawa Lotus', 'background', {
    background: '#f2ecbc',
    text: '#545464',
    grey: '#8a8980',
    red: '#c84053',
    orange: '#cc6d00',
    yellow: '#77713f',
    green: '#6f894e',
    aqua: '#597b75',
    blue: '#4d699b',
    violet: '#624c83',
    pink: '#b35b79',
  }),
  // https://monokai.pro (the classic palette)
  builtIn('monokai', 'Monokai', 'background', {
    background: '#272822',
    text: '#f8f8f2',
    comment: '#75715e',
    pink: '#f92672',
    orange: '#fd971f',
    yellow: '#e6db74',
    green: '#a6e22e',
    blue: '#66d9ef',
    purple: '#ae81ff',
  }),
  // Palettes made for handwriting and print.
  builtIn('high-contrast-light', 'High Contrast Light', 'background', {
    background: '#ffffff',
    text: '#000000',
    red: '#c40000',
    orange: '#d35400',
    green: '#00701a',
    blue: '#0038b8',
    purple: '#6a0dad',
    highlight: '#fff176',
  }),
  builtIn('high-contrast-dark', 'High Contrast Dark', 'background', {
    background: '#000000',
    text: '#ffffff',
    red: '#ff5c5c',
    orange: '#ffa94d',
    yellow: '#ffe14d',
    green: '#5ce65c',
    blue: '#5cadff',
    purple: '#c98bff',
  }),
  builtIn('sepia', 'Sepia', 'paper', {
    paper: '#f4ecd8',
    text: '#3b2f2f',
    faded: '#8b7d6b',
    rule: '#d8c9a8',
    red: '#a63d40',
    ochre: '#b8860b',
    green: '#4f7942',
    blue: '#2f5d8a',
  }),
  builtIn('fountain-pen', 'Fountain Pen', 'cream', {
    cream: '#fbf8f1',
    text: '#1c1c1c',
    'blue-black': '#1d2a4d',
    'royal-blue': '#2445a8',
    turquoise: '#1f8a8a',
    green: '#2e5e3a',
    oxblood: '#6b1f2a',
    brown: '#6b4423',
    purple: '#5b2a86',
  }),
  builtIn('chalkboard', 'Chalkboard', 'board', {
    board: '#263a2f',
    text: '#f0f0e8',
    faded: '#a9b8ad',
    yellow: '#f7e48b',
    orange: '#f6b97a',
    pink: '#f4a6c0',
    blue: '#9fd3f0',
    green: '#b5e3a1',
  }),
  builtIn('blueprint', 'Blueprint', 'background', {
    background: '#10386b',
    text: '#e8f1ff',
    line: '#5c8fd1',
    faded: '#9bb8e0',
    yellow: '#ffe066',
    red: '#ff8a80',
    cyan: '#84ffff',
  }),
];

/** Whether the theme's pages are dark; null for a theme without a page colour. */
export function isDarkTheme(theme: Theme): boolean | null {
  const pageColor = theme.colors.find((color) => color.name === theme.page);
  return pageColor ? isDark(parseHex(pageColor.hex)) : null;
}

/** A starting point for a new theme. */
const TEMPLATE = {
  name: 'My theme',
  page: 'background',
  colors: [
    { name: 'background', hex: '#fdfdf8' },
    { name: 'text', hex: '#202124' },
    { name: 'red', hex: '#c62828' },
    { name: 'blue', hex: '#1565c0' },
    { name: 'green', hex: '#2e7d32' },
    { name: 'yellow', hex: '#f9a825' },
  ],
};

export const THEME_TEMPLATE = themeToToml(TEMPLATE);

export function newThemeTemplate(): string {
  return themeToToml({ ...TEMPLATE, name: i18n.m.themeEditor.defaultName });
}
