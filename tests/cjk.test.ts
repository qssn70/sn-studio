import { describe, expect, it } from 'vitest';
import { PageRangeError, parsePageRange } from '../src/lib/pageRange';
import { customFontRef, normaliseFontKey } from '../src/lib/render/fonts';
import { layoutText, type TextOp } from '../src/lib/render/text';

describe('custom font names', () => {
  it('matches Chinese file names to distinct font keys, keeping their display names', () => {
    expect(customFontRef('/data/app/font/思源黑体.ttf')).toEqual({
      key: '思源黑体',
      name: '思源黑体',
    });
    expect(customFontRef('思源宋体.OTF')?.key).toBe('思源宋体');
    expect(customFontRef('方正楷体_GBK.otf')).toEqual({
      key: '方正楷体gbk',
      name: '方正楷体_GBK',
    });
    expect(normaliseFontKey('方正楷体 ＧＢＫ－１２')).toBe('方正楷体gbk12');
  });

  it('keeps ASCII keys and system font aliases', () => {
    expect(normaliseFontKey('Libre Baskerville')).toBe('librebaskerville');
    expect(customFontRef('LIBRE-Baskerville.ttf')?.key).toBe('librebaskerville');
    for (const face of ['', 'Default', 'Default Font', 'SYSTEM', 'sans-serif']) {
      expect(customFontRef(face)).toBeNull();
    }
  });
});

/** One unit per code point. Each argument after the width starts a new style. */
function layout(width: number, ...texts: string[]) {
  const op: TextOp = {
    kind: 'text',
    uuid: 'text',
    rect: { left: 0, top: 0, right: width, bottom: 10 },
    size: 1,
    spacing: 1,
    vertical: 'middle',
    layer: 'Text',
    paragraphs: [
      {
        align: 'center',
        runs: texts.map((text, index) => ({
          text,
          font: { family: null, bold: index === 0, italic: false },
          color: { r: 0, g: 0, b: 0, a: 1 },
          underline: false,
          strikethrough: false,
        })),
      },
    ],
  };
  return layoutText(op, (text) => Array.from(text).length);
}

function lines(width: number, ...texts: string[]) {
  return layout(width, ...texts).map((line) => line.runs.map((run) => run.text).join(''));
}

describe('CJK line breaks', () => {
  it('wraps Han, kana and Hangul by character and merges each line for drawing', () => {
    expect(layout(3, '一二三四五六').map((line) => line.runs.map((run) => run.text))).toEqual([
      ['一二三'],
      ['四五六'],
    ]);
    expect(lines(3, '𠮷あア한글文')).toEqual(['𠮷あア', '한글文']);
    expect(lines(1, '《か\u3099》')).toEqual(['《', 'か\u3099', '》']);
    expect(lines(2, '文か\u3099字')).toEqual(['文', 'か\u3099', '字']);
  });

  it('fills the space after a styled run or a Latin prefix', () => {
    const [first, second] = layout(5, '标题', '一二三四五');
    expect(first.runs).toMatchObject([
      { text: '标题', x: 0, font: { bold: true } },
      { text: '一二三', x: 2, font: { bold: false } },
    ]);
    expect(second.runs).toMatchObject([{ text: '四五', x: 1.5 }]);
    expect(lines(5, 'SN一二三四五六')).toEqual(['SN一二三', '四五六']);
  });

  it('keeps Latin words and numbers whole unless wider than a line', () => {
    expect(lines(5, '中文Note2笔记')).toEqual(['中文', 'Note2', '笔记']);
    expect(lines(5, '中文No', 'te2笔记')).toEqual(['中文', 'Note2', '笔记']);
    expect(lines(4, '第3.14版')).toEqual(['第', '3.14', '版']);
    expect(lines(5, '中文it’s')).toEqual(['中文', 'it’s']);
    expect(lines(4, '中abcdef文')).toEqual(['中', 'abcd', 'ef文']);
  });

  it('preserves space-based wrapping and long-word splitting in English', () => {
    expect(lines(5, 'test foo(bar)')).toEqual(['test', 'foo(b', 'ar)']);
    expect(lines(5, 'a it’s')).toEqual(['a', 'it’s']);
  });

  it('keeps internal full-width spaces but ignores trailing ones for alignment', () => {
    expect(lines(5, '甲\u3000乙')).toEqual(['甲\u3000乙']);
    expect(layout(3, 'AB\u3000CD')[0].runs).toMatchObject([{ text: 'AB', x: 0.5 }]);
    expect(lines(3, 'AB\u3000CD')).toEqual(['AB', 'CD']);
    expect(lines(3, '甲乙丙\u3000丁')).toEqual(['甲乙丙', '丁']);
  });

  it('keeps closing punctuation off the next line and opening punctuation off the end', () => {
    expect(lines(3, '甲乙丙，丁戊己。')).toEqual(['甲乙', '丙，丁', '戊己。']);
    expect(lines(3, '甲乙《书》')).toEqual(['甲乙', '《书》']);
    expect(lines(4, '甲乙SN!文')).toEqual(['甲乙', 'SN!文']);
    expect(lines(3, '甲乙丙', '。丁')).toEqual(['甲乙', '丙。丁']);
    expect(lines(3, '甲乙「', '丙」')).toEqual(['甲乙', '「丙」']);
  });

  it('splits even a punctuation group when it cannot fit on an empty line', () => {
    expect(lines(1, '《书》甲')).toEqual(['《', '书', '》', '甲']);
  });
});

describe('page ranges from a Chinese input method', () => {
  it('accepts full-width digits, separators and open ranges', () => {
    expect(parsePageRange('１～３，５、７—９, １０', 10)).toEqual([0, 1, 2, 4, 6, 7, 8, 9]);
    expect(parsePageRange('８－、～２，３~４', 10)).toEqual([0, 1, 2, 3, 7, 8, 9]);
  });

  it.each([
    [' ，、 ', 'empty', undefined, undefined],
    ['１、 ２～三 ', 'invalid', '２～三', undefined],
    ['２，６－７', 'outOfRange', '６－７', 5],
  ] as const)('reports structured errors for "%s"', (input, code, part, pageCount) => {
    const parse = () => parsePageRange(input, 5);
    expect(parse).toThrow(PageRangeError);
    expect(parse).toThrow(expect.objectContaining({ code, part, pageCount }));
  });
});
