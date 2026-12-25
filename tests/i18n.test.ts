import { afterEach, describe, expect, it, vi } from 'vitest';
import { detectLocale, i18n, LOCALE_STORAGE_KEY } from '../src/lib/i18n.svelte';
import { en } from '../src/lib/locales/en';
import { zhCN } from '../src/lib/locales/zh-CN';
import { newThemeTemplate, parseTheme, THEME_TEMPLATE } from '../src/lib/edit/themes';
import { defaultPen, strokeObject, WRITING_PENS } from '../src/lib/edit/drawing';
import { describeChanges, FormatMarkers } from '../src/lib/format/formatVersion';
import { ObjectKind } from '../src/lib/format/note';
import {
  groupLabel,
  localizedGroupLabel,
  KIND_NAMES,
  localizedKindName,
} from '../src/lib/render/scene';
import { parseFontFile } from '../src/lib/render/fonts';
import { pageLabel } from '../src/lib/print/layout';
import { exportFileKind } from '../src/lib/export';

afterEach(() => {
  i18n.setLocale('en');
  vi.unstubAllGlobals();
});

describe('interface language', () => {
  it('defaults to English in Node, even with Chinese browser preferences', async () => {
    expect(i18n.locale).toBe('en');
    vi.stubGlobal('navigator', { languages: ['zh-CN'] });
    vi.stubGlobal('localStorage', { getItem: () => 'zh-CN' });
    vi.resetModules();
    const fresh = await import('../src/lib/i18n.svelte');
    expect(fresh.i18n.locale).toBe('en');
  });

  it.each([
    [['zh-CN'], 'zh-CN'],
    [['zh-Hans'], 'zh-CN'],
    [['zh-TW'], 'zh-CN'],
    [['en-US'], 'en'],
    [['en-US', 'zh-CN'], 'en'],
    [['', 'fr-FR', 'ZH-hant', 'en'], 'zh-CN'],
    [['fr-FR'], 'en'],
    [[], 'en'],
  ] as const)('uses the first supported language in %j', (languages, expected) => {
    expect(detectLocale(languages)).toBe(expected);
  });

  it('persists both directions and synchronises browser metadata', () => {
    const setItem = vi.fn();
    const description = { content: '' };
    const documentElement = { lang: '' };
    vi.stubGlobal('localStorage', { setItem });
    vi.stubGlobal('document', { documentElement, querySelector: () => description });
    expect(LOCALE_STORAGE_KEY).toBe('sn-studio.locale');
    i18n.setLocale('zh-CN');
    expect(i18n.m).toBe(zhCN);
    expect(documentElement.lang).toBe('zh-CN');
    expect(description.content).toBe(zhCN.app.description);
    expect(setItem).toHaveBeenLastCalledWith(LOCALE_STORAGE_KEY, 'zh-CN');
    i18n.toggleLocale();
    expect(i18n.m).toBe(en);
    expect(documentElement.lang).toBe('en');
    expect(description.content).toBe(en.app.description);
    expect(setItem).toHaveBeenLastCalledWith(LOCALE_STORAGE_KEY, 'en');
  });

  it('prefers a valid saved choice and falls back when storage is unavailable', async () => {
    vi.stubGlobal('document', { documentElement: {}, querySelector: () => null });
    vi.stubGlobal('navigator', { languages: [], language: 'zh-Hans' });
    const blocked = () => {
      throw new Error('blocked');
    };
    for (const [getItem, expected] of [
      [() => 'en', 'en'],
      [() => 'unsupported', 'zh-CN'],
      [blocked, 'zh-CN'],
    ] as const) {
      vi.stubGlobal('localStorage', { getItem, setItem: blocked });
      vi.resetModules();
      const fresh = await import('../src/lib/i18n.svelte');
      expect(fresh.i18n.locale).toBe(expected);
      fresh.i18n.toggleLocale();
      expect(fresh.i18n.locale).not.toBe(expected);
    }
  });

  it('has matching keys, parameter counts and non-empty strings throughout', () => {
    function structure(value: unknown): unknown {
      if (typeof value === 'function') return ['function', value.length];
      if (Array.isArray(value)) return value.map(structure);
      if (value && typeof value === 'object') {
        return Object.fromEntries(
          Object.entries(value).map(([key, child]) => [key, structure(child)]),
        );
      }
      expect(value).toBeTypeOf('string');
      expect(String(value).trim()).not.toBe('');
      return 'string';
    }
    expect(structure(zhCN)).toEqual(structure(en));
  });

  it('keeps the SVG layer name independent of the displayed pen group', () => {
    const stroke = strokeObject({
      uuid: 'sample',
      pen: defaultPen(),
      brush: {},
      createdMs: 0,
      points: [{ x: 0, y: 0, tiltX: 0, tiltY: 0, pressure: 1, timeMs: 0 }],
    });
    i18n.setLocale('zh-CN');
    expect(localizedGroupLabel(stroke)).toMatch(/^圆珠笔 /);
    expect(groupLabel(stroke)).toMatch(/^Ballpoint /);
    i18n.setLocale('en');
    expect(localizedGroupLabel(stroke)).toBe(groupLabel(stroke));
  });

  it('updates existing labels, reports and validation without changing export identifiers', () => {
    const markers = new FormatMarkers();
    markers.record('wrapper', 99);
    const report = markers.report([]);
    const kind = exportFileKind('pdf', 1);
    i18n.setLocale('zh-CN');
    expect(() => parseFontFile(new Uint8Array(0))).toThrow('文件太小，无法识别为字体');
    expect(() => parseTheme('')).toThrow('主题内容为空');
    expect(parseTheme(newThemeTemplate()).name).toBe('我的主题');
    expect(parseTheme(THEME_TEMPLATE).name).toBe('My theme');
    expect(describeChanges(report)).toBe('导出封装 99');
    expect(report.changed[0].source).toContain('版本');
    expect(i18n.m.pageList.exportCount(1, 3)).toBe('导出 1 / 3 页');
    expect(i18n.m.pageRange.invalid('x')).toContain('页码');
    expect(kind.description).toBe('PDF 文档');
    expect(WRITING_PENS.map((pen) => pen.label)).toEqual([
      '圆珠笔',
      '钢笔',
      '铅笔',
      '书法笔',
      '软画笔',
      '荧光笔',
    ]);
    expect(localizedKindName(ObjectKind.Ballpoint)).toBe('圆珠笔');
    expect(KIND_NAMES[ObjectKind.Ballpoint]).toBe('Ballpoint');
    expect(pageLabel(0, 12)).toBe('1 / 12');
    i18n.setLocale('en');
    expect(() => parseFontFile(new Uint8Array(0))).toThrow('the file is too small to be a font');
    expect(() => parseTheme('')).toThrow('The theme is empty');
    expect(describeChanges(report)).toBe('export wrapper 99');
    expect(kind.description).toBe('PDF document');
    expect(WRITING_PENS[0].label).toBe('Ballpoint');
    expect(i18n.m.export.pages(1)).toBe('Download 1 page');
    expect(i18n.m.export.pages(2)).toBe('Download 2 pages');
  });
});
